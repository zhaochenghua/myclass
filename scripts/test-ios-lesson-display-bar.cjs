const { chromium, webkit } = require('playwright');
const { startTestServer } = require('../server/testSupport');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');

(async () => {
  const server = await startTestServer({ withWeb: true }); let browser, viewerBrowser;
  const engine = process.env.MYCLASS_WEBKIT ? 'webkit' : 'edge';
  const output = path.join(os.tmpdir(), 'myclass-lesson-display-' + engine);
  try {
    await fs.mkdir(output, { recursive: true });
    browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'msedge', headless: true });
    viewerBrowser = engine === 'webkit' ? await chromium.launch({ channel: 'msedge', headless: true }) : browser;
    const viewer = await viewerBrowser.newPage(); await viewer.goto(server.base + '/');
    await viewer.waitForFunction(() => !!state.roomCode); const code = await viewer.evaluate(() => state.roomCode);
    const phone = await browser.newPage({ viewport: { width: 844, height: 501 }, serviceWorkers: 'block',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.60' });
    const errors = []; phone.on('pageerror', e => errors.push(e.message));
    await phone.addInitScript(() => {
      localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token'));
      Element.prototype.requestFullscreen = undefined;
      Element.prototype.webkitRequestFullscreen = undefined;
    });
    let source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
    // Windows WebKit lacks MediaRecorder; exercise the recording layout only.
    if (engine === 'webkit') source = source.replace('if (!microLessonRecordingSupported()) {', 'if (false) {');
    await phone.route('**/ios/js/app.js?*', r => r.fulfill({ contentType: 'application/javascript', body: source +
      '\nwindow.barProbe={state,openCourseware,switchToReadyMediaItem,startMicroLesson,showMenu,showView,layoutRect};' }));
    if (process.env.MYCLASS_BASELINE_TOOLBAR) {
      const old = require('node:child_process').execFileSync('git', ['show', 'HEAD:web/ios/js/narrowToolbar.mjs'], { encoding: 'utf8' });
      await phone.route('**/ios/js/narrowToolbar.mjs?*', r => r.fulfill({ contentType: 'application/javascript', body: old }));
    }
    await phone.goto(server.base + '/ios/');
    await phone.locator('#roomCodeInput').fill(code); await phone.locator('#connectButton').click();
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    const png = await phone.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 960; c.height = 540;
      const x = c.getContext('2d'); x.fillStyle = '#e5f3ee'; x.fillRect(0, 0, 960, 540);
      x.fillStyle = '#123456'; x.font = '48px sans-serif'; x.fillText('横屏课件 · 顶部不再占位', 100, 180);
      return c.toDataURL().split(',')[1];
    });
    await phone.route('**/bar-layout.png', r => r.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') }));
    const item = { url: server.base + '/bar-layout.png', title: '横屏课件' };
    const chooseMode = async value => {
      if (!await phone.locator('#displayOrientation').isVisible()) await phone.locator('.lesson-tools-toggle').click();
      await phone.locator('#displayOrientation').click(); await phone.locator(`[data-display-mode="${value}"]`).click();
      if (await phone.locator('.lesson-tools').isVisible()) await phone.getByRole('button', { name: '收起课件工具', exact: true }).click();
    };
    for (const size of [{ width: 844, height: 501 }, { width: 844, height: 390 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
      await phone.setViewportSize(size);
      await chooseMode('landscape');
      for (const screen of ['CoursewarePlay', 'Record', 'MediaCast', 'Live', 'CoursewarePlay']) {
        await phone.evaluate(async ({ screen, item }) => {
          if (screen === 'CoursewarePlay') await barProbe.openCourseware(item);
          else if (screen === 'Record') await barProbe.startMicroLesson(null);
          else if (screen === 'MediaCast') {
            barProbe.state.media.queue = [{ ...item, kind: 'image', status: 'ready', scale: 1 }];
            barProbe.switchToReadyMediaItem(0);
          } else { barProbe.state.screen = screen; barProbe.showView(screen); }
        }, { screen, item });
        await phone.waitForTimeout(150);
        if (screen === 'Record') assert.equal(await phone.locator('#recordInfiniteCanvas').isVisible(), true);
        assert.equal(await phone.locator('#displayHint').isVisible(), false, screen + ' must not show the WeChat hint');
        assert.equal(await phone.locator('#orientationRoot > .display-bar').count(), 0, screen + ' must not reserve a top row');
        const gap = await phone.evaluate(() => {
          const a = barProbe.layoutRect(document.getElementById('orientationRoot'));
          const b = barProbe.layoutRect(document.getElementById('displayContent'));
          return Math.abs(a.height - b.height);
        });
        assert.ok(gap < 1, screen + ' lost height to display controls: ' + gap);
        if (!await phone.locator('#displayOrientation').isVisible()) await phone.locator('.lesson-tools-toggle').click();
        for (const id of ['displayOrientation', 'displayFullscreen']) {
          const r = await phone.locator('#' + id).boundingBox();
          assert.ok(r && r.x >= -1 && r.y >= -1 && r.x + r.width <= size.width + 1 && r.y + r.height <= size.height + 1, screen + ' clipped ' + id);
        }
        await phone.locator('#displayOrientation').click();
        for (const b of await phone.locator('[data-display-mode]').all()) {
          const r = await b.boundingBox();
          assert.ok(r && r.x >= -1 && r.y >= -1 && r.x + r.width <= size.width + 1 && r.y + r.height <= size.height + 1, screen + ' orientation menu clipped');
        }
        await phone.locator('[data-display-mode="landscape"]').click();
        await phone.locator('#displayFullscreen').click();
        assert.equal(await phone.locator('#displayFullscreen').textContent(), '退出铺满');
        await phone.locator('#displayFullscreen').click();
        if (await phone.locator('.lesson-tools').isVisible()) await phone.getByRole('button', { name: '收起课件工具', exact: true }).click();
        await phone.locator('#toast').waitFor({ state: 'hidden' });
        await phone.screenshot({ path: path.join(output, `${screen}-${size.width}x${size.height}.png`) });
      }
      await phone.evaluate(() => barProbe.showMenu());
      await phone.waitForFunction(() => document.querySelector('#orientationRoot > .display-bar'));
      assert.equal(await phone.locator('#displayHint').isVisible(), true, 'menu restores normal display bar');
    }
    await chooseMode('auto');
    await phone.evaluate(item => barProbe.openCourseware(item), item);
    await phone.waitForFunction(() => document.querySelector('#orientationRoot > .display-bar'));
    assert.equal(await phone.locator('#displayOrientation').isVisible(), true, 'portrait restores display controls');
    assert.deepEqual(errors, []);
    console.log('PASS landscape lesson display bar: courseware, recording, media, camera layout, 500px boundary, forced rotation, fullscreen and restoration. ' + output);
  } finally {
    if (viewerBrowser !== browser) await viewerBrowser?.close();
    await browser?.close(); await server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
