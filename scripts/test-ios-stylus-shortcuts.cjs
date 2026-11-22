const { chromium, webkit } = require('playwright');
const { startTestServer } = require('../server/testSupport');
const fs = require('node:fs/promises'), path = require('node:path');
const assert = require('node:assert/strict');
(async () => {
  const server = await startTestServer({ withWeb: true }); let browser, viewerBrowser;
  try {
    browser = process.env.MYCLASS_WEBKIT ? await webkit.launch() : await chromium.launch({ channel: 'msedge', headless: true });
    viewerBrowser = process.env.MYCLASS_WEBKIT ? await chromium.launch({ channel: 'msedge', headless: true }) : browser;
    const viewer = await viewerBrowser.newPage(); await viewer.goto(server.base + '/');
    await viewer.waitForFunction(() => !!state.roomCode); const code = await viewer.evaluate(() => state.roomCode);
    const phone = await browser.newPage({ viewport: { width: 844, height: 390 }, serviceWorkers: 'block' });
    const errors = []; phone.on('pageerror', e => errors.push(e.message));
    await phone.addInitScript(() => localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token')));
    let source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
    if (process.env.MYCLASS_WEBKIT) source = source.replace('if (!microLessonRecordingSupported()) {', 'if (false) {');
    await phone.route('**/ios/js/app.js?*', r => r.fulfill({ contentType: 'application/javascript', body: source +
      '\nwindow.penProbe={state,openCourseware,switchToReadyMediaItem,startMicroLesson,recordSession,openBoard,closeBoard,get board(){return boardSession?.board;}};' }));
    await phone.goto(server.base + '/ios/');
    await phone.locator('#roomCodeInput').fill(code); await phone.locator('#connectButton').click();
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    const png = await phone.evaluate(() => { const c = document.createElement('canvas'); c.width = 960; c.height = 540; return c.toDataURL().split(',')[1]; });
    for (const page of [phone, viewer]) await page.route('**/pen.png', r => r.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') }));
    for (const context of ['cw', 'media', 'record', 'board']) {
      await phone.evaluate(async ({ context, url }) => {
        if (context === 'cw') await penProbe.openCourseware({ url, title: '笔侧键' });
        if (context === 'media') { penProbe.state.media.queue = [{ url, kind: 'image', title: '图片', status: 'ready', scale: 1 }]; penProbe.switchToReadyMediaItem(0); }
        if (context === 'record') await penProbe.startMicroLesson(null);
        if (context === 'board') await penProbe.openBoard('light');
      }, { context, url: server.base + '/pen.png' });
      if (context === 'board') await phone.waitForFunction(() => penProbe.board?.ready);
      else if (context === 'cw') await phone.waitForFunction(() => penProbe.state.cwBoard?.enabled);
      else if (context === 'media') await phone.waitForFunction(() => document.getElementById('mediaPreview').naturalWidth === 960);
      if (['cw', 'media'].includes(context)) await phone.locator('#' + context + 'PenButton').click();
      await phone.evaluate(context => {
        window.shortcutBoard = context === 'cw' ? penProbe.state.cwBoard : context === 'media' ? penProbe.state.mediaBoard :
          context === 'record' ? penProbe.recordSession.board : penProbe.board;
        const board = shortcutBoard, send = board.emit;
        window.penEvents = [];
        board.emit = message => { penEvents.push(message); send(message); };
        window.penCanvas = document.getElementById(context === 'board' ? 'boardCanvas' : context === 'record' ? 'recordInfiniteCanvas' : context + 'AnnotationCanvas');
        window.penEvent = (type, buttons, x = .5, pointerType = 'pen') => {
          const r = penCanvas.getBoundingClientRect();
          penCanvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 91, pointerType,
            buttons, button: buttons & 2 ? 2 : buttons & 4 ? 1 : 0, pressure: buttons & 1 ? .6 : 0,
            clientX: r.left + r.width * x, clientY: r.top + r.height * .5 }));
        };
        window.penStroke = () => { penEvent('pointerdown', 1, .3); penEvent('pointermove', 1, .4); penEvent('pointerup', 0, .45); };
        penStroke(); penStroke();
      }, context);
      // Hover button press, hold, release: exactly one undo, no accidental stroke.
      const first = await phone.evaluate(() => {
        penEvents.length = 0;
        penEvent('pointerdown', 2); for (let i = 0; i < 20; i++) penEvent('pointermove', 2);
        penEvent('pointerup', 0);
        return penEvents.map(e => e.action);
      });
      assert.deepEqual(first, ['undo'], context + ': held side key must undo once');
      const before = await phone.evaluate(() => shortcutBoard.color);
      const after = await phone.evaluate(() => {
        penEvents.length = 0;
        penEvent('pointerdown', 4); for (let i = 0; i < 20; i++) penEvent('pointermove', 4); penEvent('pointerup', 0);
        return { color: shortcutBoard.color, events: penEvents.map(e => e.action) };
      });
      assert.notEqual(after.color, before); assert.deepEqual(after.events, [], context + ': color key must not draw');
      // Press during a stroke, release button while tip stays down: finish once, no continuation artifacts.
      const during = await phone.evaluate(() => {
        penEvents.length = 0;
        penEvent('pointerdown', 1, .3); penEvent('pointermove', 1, .4);
        penEvent('pointermove', 5, .45); penEvent('pointermove', 1, .5); penEvent('pointerup', 0, .55);
        const actions = penEvents.map(e => e.action); penEvents.length = 0; penStroke();
        return { actions, next: penEvents.map(e => e.action), color: penEvents.find(e => e.action === 'begin')?.colorHex };
      });
      assert.equal(during.actions.filter(a => a === 'begin').length, 1);
      assert.equal(during.actions.filter(a => a === 'end').length, 1);
      assert.equal(during.next.filter(a => a === 'begin').length, 1, context + ': writing resumes after lifting tip');
      assert.notEqual(during.color, after.color, context + ': next stroke uses new color');
      const ordinary = await phone.evaluate(() => {
        const color = shortcutBoard.color;
        penEvent('pointerdown', 2, .5, 'mouse'); penEvent('pointerup', 0, .5, 'mouse');
        return { color, after: shortcutBoard.color };
      });
      assert.equal(ordinary.color, ordinary.after);
      if (context === 'board') await phone.evaluate(() => penProbe.closeBoard());
    }
    assert.deepEqual(errors, []);
    console.log('PASS stylus shortcuts: courseware/image/recording/board, hold suppression, hover/contact, stroke completion and next-stroke color.');
  } finally { if (viewerBrowser !== browser) await viewerBrowser?.close(); await browser?.close(); await server.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
