// Real browser regression for WeChat's locked viewport and fullscreen fallback.
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true });
  let browser, viewerBrowser;
  const output = process.env.MYCLASS_DISPLAY_PROOF || path.join(os.tmpdir(), 'myclass-ios-display');
  await fs.mkdir(output, { recursive: true });
  try {
    browser = process.env.MYCLASS_WEBKIT ? await webkit.launch({ headless: true })
      : await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.60' });
    const errors = [];
    context.on('page', page => page.on('pageerror', error => errors.push(error.stack)));
    await context.addInitScript(() => {
      try { localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token')); } catch {}
      // iPhone WeChat has no element fullscreen. Separate context tests native API.
      Element.prototype.requestFullscreen = undefined;
      Element.prototype.webkitRequestFullscreen = undefined;
    });
    const source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
    await context.route('**/ios/js/app.js?*', route => route.fulfill({ contentType: 'application/javascript',
      body: source + '\nwindow.displayProbe={state,openCourseware,openBoard,closeBoard,get boardSession(){return boardSession;}};' }));
    // Use Edge for the viewer even in WebKit runs (Windows WebKit lacks WebRTC).
    viewerBrowser = process.env.MYCLASS_WEBKIT ? await chromium.launch({ channel: 'msedge', headless: true }) : browser;
    const viewerContext = await viewerBrowser.newContext({ viewport: { width: 1280, height: 800 } });
    const viewer = await viewerContext.newPage();
    await viewer.goto(server.base + '/');
    await viewer.waitForFunction(() => !!state.roomCode);
    const code = await viewer.evaluate(() => state.roomCode);
    const phone = await context.newPage();
    await phone.goto(server.base + '/ios/');
    await phone.waitForFunction(() => window.displayProbe?.state.screen === 'Connect');
    await phone.locator('#roomCodeInput').fill(code);
    await phone.locator('#connectButton').click();
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    const mode = async value => {
      if (!await phone.locator('#displayOrientation').isVisible()) await phone.locator('.lesson-tools-toggle').click();
      await phone.locator('#displayOrientation').click();
      await phone.locator(`[data-display-mode="${value}"]`).click();
      if (await phone.locator('.lesson-tools').isVisible()) await phone.getByRole('button', { name: '收起课件工具', exact: true }).click();
      await phone.waitForTimeout(120);
    };
    await mode('landscape');
    assert.equal(await phone.locator('#orientationRoot').getAttribute('data-rotated'), 'true');
    assert.equal(await phone.locator('#viewMenu .panel').evaluate(el => getComputedStyle(el).flexDirection), 'row');
    assert.equal(await phone.locator('.presenter-overlay').evaluate(el => !!el.closest('#displayContent')), true);
    assert.equal(await phone.locator('.embedded-overlay').evaluate(el => !!el.closest('#displayContent')), true);
    assert.equal(await phone.locator('.presenter-body').evaluate(el => getComputedStyle(el).flexDirection), 'row');
    for (const id of ['menuCamera', 'menuCourseware', 'menuDisconnect', 'displayFullscreen']) {
      const r = await phone.locator('#' + id).boundingBox();
      assert.ok(r && r.x >= -1 && r.y >= -1 && r.x + r.width <= 391 && r.y + r.height <= 845, `${id} clipped: ${JSON.stringify(r)}`);
    }
    await phone.screenshot({ path: path.join(output, 'forced-landscape.png') });
    await phone.reload();
    await phone.locator('#viewConnect').waitFor({ state: 'visible' });
    await phone.locator('#roomCodeInput').fill(code);
    await phone.locator('#connectButton').click();
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    assert.equal(await phone.locator('#displayOrientation').textContent(), '横屏', 'saved preference');
    await phone.setViewportSize({ width: 844, height: 390 });
    await phone.waitForFunction(() => document.getElementById('orientationRoot').dataset.rotated === 'false');
    assert.equal(await phone.locator('#viewMenu .panel').evaluate(el => getComputedStyle(el).flexDirection), 'row');
    await mode('portrait');
    assert.equal(await phone.locator('#orientationRoot').getAttribute('data-rotated'), 'true');
    assert.equal(await phone.locator('#viewMenu .panel').evaluate(el => getComputedStyle(el).flexDirection), 'column');
    await mode('auto');
    assert.equal(await phone.locator('#orientationRoot').getAttribute('data-rotated'), 'false');
    await phone.setViewportSize({ width: 390, height: 844 });
    await mode('landscape');
    await phone.locator('#displayFullscreen').click();
    assert.equal(await phone.locator('#displayFullscreen').textContent(), '退出铺满');
    assert.match(await phone.locator('#toast').textContent(), /微信/);
    await phone.locator('#displayFullscreen').click();
    assert.equal(await phone.locator('#orientationRoot').getAttribute('data-immersive'), 'false');

    const png = await viewer.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 1600; c.height = 900;
      const x = c.getContext('2d'); x.fillStyle = '#ffffff'; x.fillRect(0, 0, 1600, 900);
      return c.toDataURL();
    });
    await context.route('**/display-test.png', r => r.fulfill({ contentType: 'image/png', body: Buffer.from(png.split(',')[1], 'base64') }));
    await phone.evaluate(url => displayProbe.openCourseware({ url, title: '横屏书写测试' }), server.base + '/display-test.png');
    await phone.waitForFunction(() => displayProbe.state.cwBoard.enabled);
    assert.equal(await phone.locator('#viewCoursewarePlay').evaluate(el => el.classList.contains('has-lesson-rail')), true);
    await phone.locator('#cwPenButton').click();
    // Dispatch a stroke at the same document position in both UI orientations.
    const stroke = () => phone.evaluate(async () => {
      const { layoutRect } = await import('./js/orientation.mjs?v=20261123-micfullscreen');
      const surface = document.getElementById('cwPageImage'), canvas = document.getElementById('cwAnnotationCanvas');
      const r = layoutRect(surface), root = document.getElementById('orientationRoot');
      const physical = (x, y) => root.dataset.rotated === 'true'
        ? { clientX: root.getBoundingClientRect().right - y, clientY: root.getBoundingClientRect().top + x }
        : { clientX: x, clientY: y };
      for (const [type, fraction] of [['pointerdown', .3], ['pointermove', .4], ['pointermove', .5], ['pointerup', .6]]) {
        canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'pen', button: 0,
          buttons: type === 'pointerup' ? 0 : 1, pressure: .5, ...physical(r.left + r.width * fraction, r.top + r.height * .45) }));
      }
      return displayProbe.state.cwBoard.strokes.at(-1).points.map(p => ({ x: p.x, y: p.y }));
    });
    const a = await stroke();
    assert.ok(a.length >= 2);
    await mode('auto');
    const b = await stroke();
    assert.ok(Math.abs(a[0].x - b[0].x) < .002 && Math.abs(a[0].y - b[0].y) < .002, 'annotation normalized position changed after rotation');
    await mode('landscape');
    await phone.evaluate(() => displayProbe.openBoard('dark'));
    await phone.waitForFunction(() => displayProbe.boardSession?.board.ready);
    const ink = await phone.evaluate(async () => {
      const { layoutRect } = await import('./js/orientation.mjs?v=20261123-micfullscreen');
      const canvas = document.getElementById('boardCanvas'), root = document.getElementById('orientationRoot').getBoundingClientRect();
      const r = layoutRect(canvas), board = displayProbe.boardSession.board;
      const g = board.geometry(), x = r.left + g.x + 1600 * g.scale * .35, y = r.top + g.y + 900 * g.scale * .4;
      for (const [type, dx] of [['pointerdown', 0], ['pointermove', 20], ['pointerup', 40]])
        canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'pen', button: 0,
          buttons: type === 'pointerup' ? 0 : 1, clientX: root.right - y, clientY: root.top + x + dx, pressure: .5 }));
      return board.strokes.at(-1).points[0];
    });
    assert.ok(Math.abs(ink.x - .35) < .002 && Math.abs(ink.y - .4) < .002, 'teaching board pen offset');
    const pan = await phone.evaluate(() => {
      const canvas = document.getElementById('boardCanvas'), root = document.getElementById('orientationRoot').getBoundingClientRect();
      const board = displayProbe.boardSession.board, x = board.panX, y = board.panY;
      board.panMode = true;
      for (const [type, dx, dy] of [['pointerdown', 0, 0], ['pointermove', 25, 15], ['pointerup', 25, 15]])
        canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 10, pointerType: 'touch', button: 0,
          buttons: type === 'pointerup' ? 0 : 1, clientX: root.right - 150 - dy, clientY: root.top + 300 + dx }));
      board.panMode = false;
      return { x: board.panX - x, y: board.panY - y };
    });
    assert.ok(Math.abs(pan.x - 25) < .01 && Math.abs(pan.y - 15) < .01, 'board gesture axes not rotated');
    await phone.screenshot({ path: path.join(output, 'forced-landscape-board.png') });
    assert.deepEqual(errors, []);

    const nativeContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const native = await nativeContext.newPage();
    await native.goto(server.base + '/ios/');
    await native.waitForFunction(() => !!window.__myclassApp);
    const supported = await native.evaluate(() => !!document.documentElement.requestFullscreen);
    if (supported) {
      await native.locator('#displayFullscreen').click();
      await native.waitForFunction(() => !!document.fullscreenElement);
      assert.equal(await native.locator('#displayFullscreen').textContent(), '退出全屏');
      await native.evaluate(() => document.exitFullscreen());
      await native.waitForFunction(() => !document.fullscreenElement && document.getElementById('displayFullscreen').textContent === '全屏');
    }
    await native.evaluate(() => {
      document.documentElement.requestFullscreen = () => Promise.reject(new DOMException('Blocked', 'NotAllowedError'));
    });
    await native.locator('#displayFullscreen').click();
    assert.equal(await native.locator('#displayFullscreen').textContent(), '重试全屏');
    await nativeContext.close();
    await viewerContext.close();
    console.log('PASS: manual/automatic orientation, preference restore, landscape toolbar, annotation and board coordinates, fullscreen entry/exit and unsupported/rejected fallbacks. Evidence: ' + output);
  } finally {
    if (viewerBrowser !== browser) await viewerBrowser?.close();
    await browser?.close(); await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
