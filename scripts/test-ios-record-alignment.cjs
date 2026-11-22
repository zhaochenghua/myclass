// Compare every incremental pen-down frame with a full composition of the same ink.
const { chromium, webkit } = require('playwright');
const { startTestServer } = require('../server/testSupport');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path');

(async () => {
  const server = await startTestServer({ withWeb: true });
  let browser;
  try {
    browser = process.env.MYCLASS_WEBKIT ? await webkit.launch({ headless: true })
      : await chromium.launch({ channel: 'msedge', headless: true });
    let source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
    // Windows WebKit lacks media capture. Test its real canvas compositor without encoding.
    if (process.env.MYCLASS_WEBKIT) source = source.replace('if (!microLessonRecordingSupported()) {', 'if (false) {');
    for (const scenario of [
      { name: 'landscape', width: 844, height: 390, dpr: 1 },
      { name: 'portrait-retina', width: 390, height: 844, dpr: 3 },
      { name: 'forced-landscape', width: 390, height: 844, dpr: 3, forced: true },
      { name: 'tablet-fractional-scale', width: 1023, height: 767, dpr: 2 }
    ]) {
      const phone = await browser.newPage({ viewport: { width: scenario.width, height: scenario.height },
        deviceScaleFactor: scenario.dpr, serviceWorkers: 'block' });
      const errors = []; phone.on('pageerror', e => errors.push(e.message));
      await phone.addInitScript(forced => {
        localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token'));
        if (forced) localStorage.setItem('myclass.ios.displayOrientation', 'landscape');
      }, Boolean(scenario.forced));
      await phone.route('**/ios/js/app.js?*', r => r.fulfill({ contentType: 'application/javascript',
        body: source + '\nwindow.inkProbe={recordSession,drawRecordFrame,recordFrameSize,layoutRect};' }));
      await phone.goto(server.base + '/ios/');
      await phone.locator('#userManageButton').click(); await phone.locator('#userMenuRecord').click();
      await phone.locator('#recordListBody .cw-item-main').filter({ hasText: '白板' }).first().click();
      await phone.waitForFunction(() => window.inkProbe?.recordSession.board?.enabled);
      const result = await phone.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const { recordSession: session, drawRecordFrame, recordFrameSize, layoutRect } = inkProbe;
        const annotation = document.getElementById('recordAnnotationCanvas');
        const rect = layoutRect(annotation), size = recordFrameSize(rect.width, rect.height);
        session.compose = document.createElement('canvas');
        Object.assign(session.compose, size);
        session.composeCtx = session.compose.getContext('2d', { alpha: false, willReadFrequently: true });
        session.baseDirty = true; session.baseFullDraw = true;
        drawRecordFrame();
        // A patterned background makes incomplete patch restoration visible too.
        const base = session.baseCanvas.getContext('2d');
        for (let y = 0; y < size.height; y += 13) {
          base.fillStyle = y % 2 ? '#dae6f1' : '#fcf4df'; base.fillRect(0, y, size.width, 6);
        }
        session.baseFullDraw = true; drawRecordFrame();
        const reference = document.createElement('canvas'); Object.assign(reference, size);
        const ref = reference.getContext('2d', { alpha: false, willReadFrequently: true });
        let frames = 0, worstPixels = 0, maxChannelError = 0, firstMismatch = null;
        const check = label => {
          drawRecordFrame();
          ref.drawImage(session.baseCanvas, 0, 0, size.width, size.height);
          ref.drawImage(annotation, 0, 0, size.width, size.height);
          const actual = session.composeCtx.getImageData(0, 0, size.width, size.height).data;
          const expected = ref.getImageData(0, 0, size.width, size.height).data;
          let pixels = 0, minX = size.width, maxX = 0, minY = size.height, maxY = 0;
          for (let i = 0; i < actual.length; i += 4) {
            maxChannelError = Math.max(maxChannelError, Math.abs(actual[i] - expected[i]),
              Math.abs(actual[i + 1] - expected[i + 1]), Math.abs(actual[i + 2] - expected[i + 2]));
            if (Math.abs(actual[i] - expected[i]) > 1 || Math.abs(actual[i + 1] - expected[i + 1]) > 1
                || Math.abs(actual[i + 2] - expected[i + 2]) > 1) {
              pixels++;
              const x = (i / 4) % size.width, y = Math.floor(i / 4 / size.width);
              minX = Math.min(minX, x); maxX = Math.max(maxX, x);
              minY = Math.min(minY, y); maxY = Math.max(maxY, y);
            }
          }
          if (pixels && !firstMismatch) firstMismatch = { label, pixels, minX, maxX, minY, maxY };
          worstPixels = Math.max(worstPixels, pixels); frames++;
        };
        const root = document.getElementById('orientationRoot');
        let timestamp = performance.now();
        const send = (type, x, y, pressure = .6, buttons = type === 'pointerup' ? 0 : 1) => {
          x = rect.left + x * rect.width; y = rect.top + y * rect.height;
          const physical = root.dataset.rotated === 'true'
            ? { clientX: root.getBoundingClientRect().right - y, clientY: root.getBoundingClientRect().top + x }
            : { clientX: x, clientY: y };
          const event = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 41,
            pointerType: 'pen', isPrimary: true, button: 0, buttons,
            pressure, ...physical });
          Object.defineProperty(event, 'timeStamp', { value: timestamp += 16.67 });
          annotation.dispatchEvent(event);
        };
        const strokes = [
          Array.from({ length: 61 }, (_, i) => [.2 + i / 100, .5 + .12 * Math.sin(i / 6)]),
          Array.from({ length: 61 }, (_, i) => [.001 + i / 100, .003]),
          Array.from({ length: 61 }, (_, i) => [.999 - i / 100, .997]),
          Array.from({ length: 61 }, (_, i) => [.002, .2 + i / 100]),
          Array.from({ length: 61 }, (_, i) => [.998, .8 - i / 100]),
          [[.1, .2], [.8, .7], [.2, .8], [.9, .2]], // sparse, fast input
          Array.from({ length: 41 }, (_, i) => [.3 + i / 100, .5, i < 30 ? .6 : .9])
        ];
        for (const [index, points] of strokes.entries()) {
          send('pointerdown', ...points[0]); check(`stroke ${index} down`);
          if (!session.board.hoverPoint) throw new Error('Position circle disappeared on pen down');
          for (let i = 1; i < points.length; i++) {
            send('pointermove', ...points[i]); check(`stroke ${index} move ${i}`);
          }
          send('pointerup', ...points.at(-1)); check(`stroke ${index} up`);
        }
        send('pointerdown', .75, .25); send('pointerup', .75, .25); check('tap dot');
        session.board.setEraser(true);
        send('pointerdown', .3, .5); send('pointermove', .6, .5); check('erase down');
        send('pointerup', .6, .5); check('erase up');
        session.board.undo(); check('undo');
        session.board.clear(); check('clear');
        // Hover-only movement must update both old and new circles, including a large jump.
        for (const [x, y] of [[.1, .2], [.11, .21], [.9, .8], [.001, .001], [.999, .999]]) {
          send('pointermove', x, y, 0, 0); check(`hover ${x},${y}`);
        }
        if (session.board.count !== 0) throw new Error('Position circle was stored as ink');
        send('pointerleave', .999, .999, 0, 0); check('pointer leaves');
        if (session.board.hoverPoint) throw new Error('Position circle did not clear on leave');
        send('pointermove', .5, .5, 0, 0); check('hover returns');
        session.board.setPenMode(false); check('exit pen mode');
        return { frames, worstPixels, maxChannelError, firstMismatch, size, rotated: root.dataset.rotated };
      });
      console.log(JSON.stringify({ scenario: scenario.name, ...result }));
      assert.deepEqual(errors, []);
      // Clipped resampling can differ by a few edge pixels across raster backends.
      assert.ok(result.worstPixels <= result.size.width * result.size.height * .0001 && result.maxChannelError <= 16,
        `${scenario.name}: incremental ink must match full composition during writing`);
      if (scenario.forced) assert.equal(result.rotated, 'true');
      await phone.close();
    }
  } finally { await browser?.close(); await server.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
