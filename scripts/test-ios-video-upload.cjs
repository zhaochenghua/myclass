// iOS 相册/文件选择器可能返回没有扩展名的临时视频（如 name="video", type="video/quicktime"）。
// 浏览器端上传前按 MIME 补后缀，服务端也会按 multipart 类型兜底；验证该视频能完成上传并入库。
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true });
  let browser;
  const engine = process.env.MYCLASS_WEBKIT ? 'webkit' : 'chromium';
  const output = path.join(os.tmpdir(), `myclass-ios-video-upload-${engine}`);
  try {
    await fs.mkdir(output, { recursive: true });
    browser = engine === 'webkit' ? await webkit.launch({ headless: true })
      : await chromium.launch({ channel: 'msedge', headless: true });

    const viewerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const viewer = await viewerContext.newPage();
    await viewer.goto(server.base + '/');
    await viewer.waitForFunction(() => typeof state !== 'undefined' && Boolean(state.roomCode));
    const code = await viewer.evaluate(() => state.roomCode);

    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block'
    });
    const errors = [];
    context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
    await context.addInitScript(() => {
      try { localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token')); } catch { /* 空白文档 */ }
    });
    const source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
    await context.route('**/ios/js/app.js?*', (route) => route.fulfill({
      contentType: 'application/javascript',
      body: source + '\nwindow.mediaUploadProbe={state};'
    }));
    const phone = await context.newPage();
    await phone.goto(server.base + '/ios/');
    await phone.waitForFunction(() => !document.getElementById('viewHome').hidden);
    await phone.locator('#roomCodeInput').fill(code);
    await phone.locator('#connectButton').click();
    await phone.locator('#viewMenu').waitFor({ state: 'visible', timeout: 10000 });
    await phone.locator('#menuMedia').click();
    await phone.locator('#viewMediaSource').waitFor({ state: 'visible' });

    const payload = Buffer.from('ios-extensionless-video-bytes');
    const chooserPromise = phone.waitForEvent('filechooser');
    await phone.locator('#mediaLocalButton').click();
    const chooser = await chooserPromise;
    await chooser.setFiles({ name: 'video', mimeType: 'video/quicktime', buffer: payload });

    await phone.waitForFunction(() => {
      const state = window.mediaUploadProbe?.state;
      const item = state?.media?.queue?.[0];
      return item?.status === 'ready' && state.screen === 'MediaCast';
    }, null, { timeout: 15000 });

    const uploaded = await phone.evaluate(() => {
      const state = window.mediaUploadProbe.state;
      const item = state.media.queue[0];
      return { status: item.status, kind: item.kind, title: item.title, url: item.url, id: item.id, toast: document.getElementById('toast').textContent };
    });
    assert.equal(uploaded.status, 'ready');
    assert.equal(uploaded.kind, 'video');
    assert.equal(uploaded.title, 'video');
    assert.match(uploaded.url, /\.mov$/i, '无扩展名 iOS 视频应补成 .mov 后入库');
    assert.ok(uploaded.id, '上传结果应带服务端课件 id');
    assert.doesNotMatch(uploaded.toast, /失败/);

    const stored = await fetch(new URL(uploaded.url, server.base).href);
    assert.equal(stored.status, 200);
    assert.deepEqual(Buffer.from(await stored.arrayBuffer()), payload);
    await phone.screenshot({ path: path.join(output, 'video-uploaded.png') });
    assert.deepEqual(errors, [], `页面脚本报错：${errors.join(' | ')}`);
    console.log(`PASS ${engine}: iOS 无扩展名视频按 MIME 补成 .mov 并上传成功。Screenshot: ${output}`);
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
