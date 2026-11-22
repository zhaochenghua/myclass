// Real phone/viewer playback and destructive actions under a CSS orientation lock.
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { PDFDocument } = require('../server/node_modules/pdf-lib');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true, seed: async ({ coursewareRoot }) => {
    await fs.mkdir(coursewareRoot, { recursive: true });
    const pdf = await PDFDocument.create();
    for (let page = 1; page <= 4; page++) pdf.addPage([960, 540]).drawText(`Page ${page}`, { x: 80, y: 400, size: 50 });
    await fs.writeFile(path.join(coursewareRoot, 'lesson.pdf'), await pdf.save());
    await fs.writeFile(path.join(coursewareRoot, 'index.json'), JSON.stringify([{ id: 'lesson', userId: 'alice',
      title: '横屏弹窗测试', url: '/myclass/public/courseware/lesson.pdf',
      playbackByUser: { alice: { page: 3, pageCount: 4 } } }]));
  } });
  let browser, viewerBrowser;
  const engine = process.env.MYCLASS_WEBKIT ? 'webkit' : 'edge';
  const output = process.env.MYCLASS_DIALOG_PROOF || path.join(os.tmpdir(), 'myclass-ios-dialogs');
  await fs.mkdir(output, { recursive: true });
  try {
    browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'msedge', headless: true });
    viewerBrowser = engine === 'webkit' ? await chromium.launch({ channel: 'msedge', headless: true }) : browser;
    const viewer = await viewerBrowser.newPage();
    await viewer.goto(server.base + '/'); await viewer.waitForFunction(() => !!state.roomCode);
    const code = await viewer.evaluate(() => state.roomCode);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.60' });
    await context.addInitScript(() => {
      localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token'));
      Element.prototype.requestFullscreen = undefined;
    });
    const source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
    await context.route('**/ios/js/app.js?*', route => route.fulfill({ contentType: 'application/javascript', body: source +
      '\nwindow.dialogProbe={state,openCourseware,showMenu,confirmDeleteCourseware,confirmDeleteMedia,showAppDialog};' }));
    const phone = await context.newPage(), errors = [], nativeDialogs = [];
    phone.on('pageerror', e => errors.push(e.stack));
    phone.on('dialog', async d => { nativeDialogs.push(d.message()); await d.dismiss(); });
    await phone.goto(server.base + '/ios/');
    await phone.waitForFunction(() => window.dialogProbe?.state.screen === 'Connect');
    await phone.locator('#roomCodeInput').fill(code); await phone.locator('#connectButton').click();
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    const mode = async value => {
      await phone.locator('#displayOrientation').click();
      await phone.locator(`[data-display-mode="${value}"]`).click();
    };
    const bounds = async () => {
      assert.equal(await phone.locator('.app-dialog').evaluate(el => !!el.closest('#displayContent')), true);
      const size = phone.viewportSize();
      for (const selector of ['.app-dialog', '.app-dialog-confirm', '.app-dialog-close']) {
        const r = await phone.locator(selector).boundingBox();
        assert.ok(r && r.x >= -1 && r.y >= -1 && r.x + r.width <= size.width + 1 && r.y + r.height <= size.height + 1,
          `${selector} clipped: ${JSON.stringify({ r, size })}`);
      }
    };
    await mode('landscape');
    await phone.locator('#menuCourseware').click(); await phone.locator('#cwServerButton').click();
    await phone.waitForFunction(() => document.querySelector('#cwListBody .file-thumbnail img')?.naturalWidth > 0);
    await phone.locator('#cwListBody .cw-item-main').first().click();
    assert.match(await phone.locator('.app-dialog-message').textContent(), /上次播放到第 3 页/);
    assert.equal(await phone.locator('#orientationRoot').getAttribute('data-rotated'), 'true');
    await bounds(); await phone.screenshot({ path: path.join(output, `${engine}-resume-landscape.png`) });
    await phone.getByRole('button', { name: '继续播放', exact: true }).click();
    await phone.waitForFunction(() => dialogProbe.state.courseware?.page === 3 && dialogProbe.state.cwPdf?.doc);
    await viewer.waitForFunction(() => state.courseware?.page === 3);
    const item = (await (await server.api('/courseware')).json()).items[0];
    item.playbackProgress = { page: 3, pageCount: 4 };
    const open = () => phone.evaluate(item => { void dialogProbe.openCourseware(item); }, item);
    await open(); await phone.getByRole('button', { name: '从第一页开始', exact: true }).click();
    await viewer.waitForFunction(() => state.courseware?.page === 1);
    await open(); await phone.locator('.app-dialog').waitFor(); await phone.keyboard.press('Escape');
    assert.equal(await phone.locator('.app-dialog').count(), 0);
    assert.equal(await phone.evaluate(() => dialogProbe.state.courseware.page), 1);
    await open(); await phone.locator('.app-dialog').waitFor(); await phone.evaluate(() => dialogProbe.showMenu());
    assert.equal(await phone.locator('.app-dialog').count(), 0);
    assert.equal(await phone.locator('#viewMenu').evaluate(el => !!el.closest('[inert]')), false);

    let deletes = 0;
    phone.on('request', request => { if (request.method() === 'DELETE' && request.url().includes('/courseware/')) deletes++; });
    const longName = '<img src=x onerror=alert(1)>' + '这是较长的课件名称'.repeat(80);
    for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 568, height: 320 }, { width: 1024, height: 768 }]) {
      await phone.setViewportSize(size);
      await phone.waitForFunction(({ width, height }) => {
        const root = document.getElementById('orientationRoot');
        return root.clientWidth === Math.max(width, height) && root.clientHeight === Math.min(width, height);
      }, size);
      await phone.evaluate(({ item, longName }) => { void dialogProbe.confirmDeleteCourseware({ ...item, title: longName }); }, { item, longName });
      await phone.locator('.app-dialog').waitFor(); await bounds();
      assert.equal(await phone.locator('.app-dialog img').count(), 0, 'filenames must be rendered as text');
      assert.equal(await phone.locator('.app-dialog-cancel').evaluate(el => el === document.activeElement), true);
      await phone.keyboard.press('Shift+Tab'); await phone.keyboard.press('Tab');
      assert.equal(await phone.locator('.app-dialog').evaluate(el => el.contains(document.activeElement)), true);
      await phone.locator('.app-dialog-cancel').click();
    }
    assert.equal(deletes, 0);
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.locator('#stylusOnlyButton').focus();
    await phone.locator('#stylusOnlyButton').press('Enter');
    await bounds(); await mode('portrait'); await bounds(); await mode('landscape'); await bounds();
    await phone.screenshot({ path: path.join(output, `${engine}-stylus-landscape.png`) });
    await phone.getByRole('button', { name: '知道了', exact: true }).click();
    assert.equal(await phone.locator('#stylusOnlyButton').evaluate(el => el === document.activeElement), true);
    // A second action must not stack a destructive dialog over an existing one.
    await open(); await phone.locator('.app-dialog').waitFor();
    await phone.evaluate(item => dialogProbe.confirmDeleteCourseware(item), item);
    assert.equal(await phone.locator('.app-dialog').count(), 1); assert.equal(deletes, 0);
    await phone.locator('.app-dialog-close').click();
    await phone.evaluate(item => { void dialogProbe.confirmDeleteCourseware(item); }, item);
    await phone.locator('.app-dialog-confirm').click();
    await phone.waitForFunction(() => !document.querySelector('#cwListBody .cw-item'));
    assert.equal(deletes, 1);
    assert.equal((await (await server.api('/courseware')).json()).items.length, 0);
    // Lesson end dismisses pending UI, including an account-bound destructive choice.
    await phone.evaluate(item => { void dialogProbe.confirmDeleteMedia(item); }, item);
    await phone.locator('.app-dialog').waitFor();
    await viewer.evaluate(() => state.socket.send(JSON.stringify({ type: 'lesson.end' })));
    await phone.locator('#viewConnect').waitFor({ state: 'visible' });
    assert.equal(await phone.locator('.app-dialog').count(), 0); assert.equal(deletes, 1);
    assert.deepEqual(nativeDialogs, []); assert.deepEqual(errors, []);
    console.log(`PASS ${engine}: rotated resume/restart/dismiss, real viewer pages, all viewport bounds, focus, safe deletion, navigation/lesson-end cleanup. ${output}`);
  } finally {
    if (viewerBrowser !== browser) await viewerBrowser?.close();
    await browser?.close(); await server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
