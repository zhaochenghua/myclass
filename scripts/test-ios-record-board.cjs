const { chromium, webkit } = require('playwright');
const { PDFDocument, rgb } = require('../server/node_modules/pdf-lib');
const { startTestServer } = require('../server/testSupport');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
(async () => {
  const server = await startTestServer({ withWeb: true }); let browser;
  const output = path.join(os.tmpdir(), 'myclass-record-board-' + (process.env.MYCLASS_WEBKIT ? 'webkit' : 'edge'));
  try {
    await fs.mkdir(output, { recursive: true });
    browser = process.env.MYCLASS_WEBKIT ? await webkit.launch() : await chromium.launch({ channel: 'msedge', headless: true,
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
    const phone = await browser.newPage({ viewport: { width: 844, height: 390 }, serviceWorkers: 'block' });
    const errors = []; phone.on('pageerror', e => errors.push(e.message));
    await phone.addInitScript(() => localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token')));
    let source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
    if (process.env.MYCLASS_WEBKIT) source = source.replace('if (!microLessonRecordingSupported()) {', 'if (false) {');
    await phone.route('**/ios/js/app.js?*', r => r.fulfill({ contentType: 'application/javascript', body: source +
      '\nwindow.probe={recordSession,startMicroLesson,drawRecordFrame,recordFrameRect};' }));
    const pdf = await PDFDocument.create(); pdf.addPage([960, 540]).drawRectangle({ x: 0, y: 0, width: 960, height: 540, color: rgb(.1, .4, .8) });
    const pdfBytes = Buffer.from(await pdf.save());
    await phone.route('**/board.pdf', r => r.fulfill({ contentType: 'application/pdf', body: pdfBytes }));
    await phone.goto(server.base + '/ios/');
    await phone.waitForFunction(() => !!window.__myclassApp);
    const png = await phone.evaluate(() => { const c = document.createElement('canvas'); c.width = 640; c.height = 360;
      const x = c.getContext('2d'); x.fillStyle = '#1980c8'; x.fillRect(0, 0, 640, 360); return c.toDataURL().split(',')[1]; });
    const bytes = Buffer.from(png, 'base64');
    await phone.route('**/board.png', r => r.fulfill({ contentType: 'image/png', body: bytes }));
    const item = { url: server.base + '/board.png', title: '白板插图测试' };
    await phone.route('**/api/courseware', r => r.fulfill({ json: { items: [item] } }));
    await phone.locator('#userManageButton').click(); await phone.locator('#userMenuRecord').click();
    await phone.locator('#recordListBody .cw-item-main').first().waitFor();
    await phone.evaluate(() => probe.startMicroLesson(null));
    await phone.locator('#recordInfiniteCanvas').waitFor({ state: 'visible' });
    const stroke = async () => phone.evaluate(() => {
      const c = document.getElementById('recordInfiniteCanvas'), r = c.getBoundingClientRect();
      for (const [type, x] of [['pointerdown', .3], ['pointermove', .4], ['pointerup', .5]]) c.dispatchEvent(new PointerEvent(type,
        { pointerId: 81, pointerType: 'pen', buttons: type === 'pointerup' ? 0 : 1, pressure: .5, bubbles: true,
          clientX: r.left + r.width * x, clientY: r.top + r.height * .4 }));
    });
    await stroke();
    await phone.locator('#recordPenButton').click();
    const stage = await phone.locator('#recordStage').boundingBox();
    for (let i = 0; i < 4; i++) {
      await phone.mouse.move(stage.x + stage.width * .8, stage.y + stage.height * .5); await phone.mouse.down();
      await phone.mouse.move(stage.x + stage.width * .15, stage.y + stage.height * .5, { steps: 8 }); await phone.mouse.up();
    }
    await phone.locator('#recordPenButton').click(); await stroke();
    const ink = await phone.evaluate(() => probe.recordSession.board.currentStrokes());
    assert.equal(ink.length, 2); assert.ok(ink[1].points[0].x > 1, 'ink continues outside the original board bounds');
    await phone.locator('#recordUndoButton').click();
    assert.equal(await phone.evaluate(() => probe.recordSession.board.count), 1);
    await phone.locator('#recordResetBoard').click();
    assert.equal(await phone.evaluate(() => probe.recordSession.board.panX), 0);
    await phone.locator('#recordImageInput').setInputFiles({ name: 'insert.png', mimeType: 'image/png', buffer: bytes });
    await phone.waitForFunction(() => probe.recordSession.board.images.length === 1);
    const before = await phone.evaluate(() => { const i = probe.recordSession.board.selected; return { x: i.x, w: i.w }; });
    await phone.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2); await phone.mouse.down();
    await phone.mouse.move(stage.x + stage.width / 2 + 50, stage.y + stage.height / 2, { steps: 4 }); await phone.mouse.up();
    await phone.locator('#recordImageLarger').click();
    const after = await phone.evaluate(() => { const i = probe.recordSession.board.selected; return { x: i.x, w: i.w }; });
    assert.ok(after.w > before.w); assert.notEqual(after.x, before.x);
    await phone.locator('#recordImageDone').click(); await stroke();
    // The recording frame must contain both the inserted blue picture and red ink.
    const pixels = await phone.evaluate(() => {
      const s = probe.recordSession; s.compose = document.createElement('canvas'); s.compose.width = 960; s.compose.height = 540;
      s.composeCtx = s.compose.getContext('2d'); probe.drawRecordFrame();
      const data = s.composeCtx.getImageData(0, 0, 960, 540).data; let blue = 0, red = 0;
      for (let i = 0; i < data.length; i += 4) { if (data[i + 2] > 150 && data[i] < 80) blue++; if (data[i] > 140 && data[i + 1] < 80) red++; }
      return { blue, red };
    });
    assert.ok(pixels.blue > 5000 && pixels.red > 50, JSON.stringify(pixels));
    for (const size of [{ width: 568, height: 280 }, { width: 844, height: 390 }]) {
      await phone.setViewportSize(size); await phone.waitForTimeout(100);
      for (const button of await phone.locator('#viewRecord button:visible').all()) {
        const r = await button.boundingBox(); assert.ok(r && r.x >= -1 && r.y >= -1 && r.x + r.width <= size.width + 1 && r.y + r.height <= size.height + 1, await button.textContent());
      }
      await phone.screenshot({ path: path.join(output, `board-${size.width}.png`) });
    }
    for (const sourceItem of [item, { url: server.base + '/board.pdf', title: 'PDF 转白板' }]) {
      await phone.evaluate(i => probe.startMicroLesson(i), sourceItem);
      await phone.waitForFunction(() => !probe.recordSession.rendering && document.getElementById('recordWhiteboardButton').disabled === false);
      await phone.evaluate(() => {
        const b = probe.recordSession.board;
        b.setPenMode(true);
        const c = document.getElementById('recordAnnotationCanvas'), r = c.getBoundingClientRect();
        for (const [type, x] of [['pointerdown', .3], ['pointermove', .4], ['pointerup', .5]]) c.dispatchEvent(new PointerEvent(type,
          { pointerId: 82, pointerType: 'pen', buttons: type === 'pointerup' ? 0 : 1, pressure: .5, bubbles: true,
            clientX: r.left + r.width * x, clientY: r.top + r.height * .4 }));
      });
      const sourceInk = await phone.evaluate(() => probe.recordSession.board.currentStrokes());
      assert.equal(sourceInk.length, 1);
      if (!process.env.MYCLASS_WEBKIT) { await phone.locator('#recordToggle').click(); await phone.waitForFunction(() => probe.recordSession.recorder?.recording); }
      await phone.locator('#recordWhiteboardButton').click();
      await phone.waitForFunction(() => probe.recordSession.whiteboardActive && probe.recordSession.board.images.length === 1);
      assert.equal(await phone.locator('#recordPageRow').isVisible(), false);
      await phone.locator('#recordImageDone').click(); await stroke();
      await phone.locator('#recordWhiteboardButton').click();
      assert.equal(await phone.evaluate(() => probe.recordSession.whiteboardActive), false);
      assert.equal(await phone.evaluate(() => probe.recordSession.board.penMode), true, 'source pen mode survives whiteboard switch');
      assert.deepEqual(await phone.evaluate(() => probe.recordSession.board.currentStrokes()), sourceInk, 'source ink survives whiteboard switch');
      if (!process.env.MYCLASS_WEBKIT) {
        assert.equal(await phone.evaluate(() => probe.recordSession.recorder.recording), true, 'switching keeps the same recording running');
        await phone.evaluate(() => { probe.recordSession.recorder.cancel(); probe.recordSession.recorder = null; });
      }
      await phone.locator('#recordWhiteboardButton').click();
      assert.equal(await phone.evaluate(() => probe.recordSession.board.count), 1, 'whiteboard ink survives return to source');
      assert.equal(await phone.evaluate(() => probe.recordSession.board.images.length), 2, 'a later source snapshot adds to the existing board');
    }
    assert.deepEqual(errors, []); console.log('PASS infinite recording board, file import, picture move/resize, recorded ink/picture pixels, PDF/image conversion and uninterrupted recorder. ' + output);
  } finally { await browser?.close(); await server.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
