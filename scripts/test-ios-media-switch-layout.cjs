const { chromium, webkit } = require('playwright');
const { startTestServer } = require('../server/testSupport');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');

(async () => {
  const server = await startTestServer({ withWeb: true }); let browser, viewerBrowser;
  const engine = process.env.MYCLASS_WEBKIT ? 'webkit' : 'edge';
  const output = path.join(os.tmpdir(), 'myclass-media-switch-' + engine);
  try {
    await fs.mkdir(output, { recursive: true });
    const movie = path.join(output, 'switch.mp4');
    execFileSync(process.env.FFMPEG_PATH || 'C:/ffmpeg/bin/ffmpeg.exe', ['-y', '-v', 'error', '-f', 'lavfi',
      '-i', 'color=c=blue:s=320x180:r=15', '-t', '30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', movie]);
    const bytes = await fs.readFile(movie);
    browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'msedge', headless: true });
    viewerBrowser = engine === 'webkit' ? await chromium.launch({ channel: 'msedge', headless: true }) : browser;
    const viewer = await viewerBrowser.newPage();
    await viewer.route('**/switch.mp4', r => r.fulfill({ contentType: 'video/mp4', body: bytes }));
    await viewer.goto(server.base + '/'); await viewer.waitForFunction(() => !!state.roomCode);
    const code = await viewer.evaluate(() => state.roomCode);
    const phone = await browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: true, serviceWorkers: 'block' });
    const errors = []; phone.on('pageerror', e => errors.push(e.message));
    await phone.addInitScript(() => localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token')));
    const source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
    await phone.route('**/ios/js/app.js?*', r => r.fulfill({ contentType: 'application/javascript', body: source +
      '\nwindow.mediaProbe={state,switchToReadyMediaItem,layoutRect};' }));
    await phone.goto(server.base + '/ios/');
    await phone.locator('#roomCodeInput').fill(code); await phone.locator('#connectButton').click();
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    const png = await phone.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 960; c.height = 540;
      const x = c.getContext('2d'); x.fillStyle = '#def'; x.fillRect(0, 0, 960, 540);
      x.fillStyle = '#234'; x.font = '48px sans-serif'; x.fillText('图片 → 图片 → 视频', 100, 150);
      return c.toDataURL().split(',')[1];
    });
    for (const page of [phone, viewer]) await page.route('**/switch-*.png', r => r.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') }));
    await phone.evaluate(base => {
      mediaProbe.state.media.queue = [
        { kind: 'image', url: base + '/switch-1.png', title: '图片 1', status: 'ready', scale: 1 },
        { kind: 'image', url: base + '/switch-2.png', title: '图片 2', status: 'ready', scale: 1 },
        { kind: 'video', url: base + '/switch.mp4', title: '测试视频', status: 'ready' }
      ];
      mediaProbe.switchToReadyMediaItem(0);
    }, server.base);
    const controls = ['mediaPlayToggle', 'mediaSeekBack', 'mediaSeekForward', 'mediaSeek', 'mediaTime', 'mediaMute', 'mediaVolume'];
    for (const size of [{ width: 844, height: 390 }, { width: 568, height: 280 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
      await phone.setViewportSize(size);
      await phone.waitForFunction(() => document.getElementById('mediaPreview').naturalWidth === 960);
      await phone.locator('#mediaNext').click();
      await phone.waitForFunction(() => mediaProbe.state.media.index === 1 && document.getElementById('mediaPreview').naturalWidth === 960);
      await phone.locator('#mediaNext').click();
      await phone.waitForFunction(() => mediaProbe.state.media.index === 2 && mediaProbe.state.video.duration > 0);
      const geometry = await phone.evaluate(ids => {
        const r = el => mediaProbe.layoutRect(el), host = r(document.getElementById('mediaPreviewBox'));
        const rects = ids.map(id => ({ id, ...r(document.getElementById(id)) }));
        return { viewportDisplay: getComputedStyle(document.getElementById('mediaViewport')).display, host,
          panel: r(document.getElementById('mediaVideoPanel')),
          clipped: rects.filter(b => b.left < host.left - 1 || b.right > host.right + 1 || b.top < host.top - 1 || b.bottom > host.bottom + 1),
          overlaps: rects.flatMap((a, i) => rects.slice(i + 1).filter(b => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1).map(b => [a.id, b.id])) };
      }, controls);
      await phone.screenshot({ path: path.join(output, `video-${size.width}x${size.height}.png`) });
      assert.equal(geometry.viewportDisplay, 'none', 'previous image viewport must release its layout space: ' + JSON.stringify(geometry));
      assert.ok(geometry.panel.width >= geometry.host.width - 2, 'video controls use available width');
      assert.deepEqual(geometry.overlaps, [], 'video controls must not overlap');
      assert.deepEqual(geometry.clipped, [], 'video controls must fit within the stage');
      await phone.locator('#mediaPlayToggle').click();
      await phone.waitForFunction(() => !mediaProbe.state.video.playing);
      await phone.locator('#mediaSeekForward').click();
      await phone.waitForFunction(() => mediaProbe.state.video.position >= 9);
      const wasMuted = await phone.evaluate(() => mediaProbe.state.video.muted);
      await phone.locator('#mediaMute').click();
      await phone.waitForFunction(previous => mediaProbe.state.video.muted !== previous, wasMuted);
      await phone.locator('#mediaPrev').click();
      await phone.waitForFunction(() => mediaProbe.state.media.index === 1 && document.getElementById('mediaPreview').naturalWidth === 960);
      assert.equal(await phone.locator('#mediaVideoPanel').isVisible(), false);
      assert.equal(await phone.locator('#mediaViewport').isVisible(), true);
      await phone.locator('#mediaPrev').click();
      await phone.waitForFunction(() => mediaProbe.state.media.index === 0);
      if (size.width < size.height) {
        await phone.locator('#displayOrientation').click(); await phone.locator('[data-display-mode="landscape"]').click();
        await phone.locator('#mediaPrev').click(); // wrap from image 1 back to video
        await phone.waitForFunction(() => mediaProbe.state.media.index === 2 && mediaProbe.state.video.duration > 0);
        const widths = await phone.evaluate(() => ({ stage: mediaProbe.layoutRect(document.getElementById('mediaPreviewBox')).width,
          panel: mediaProbe.layoutRect(document.getElementById('mediaVideoPanel')).width }));
        assert.ok(widths.panel >= widths.stage - 2, 'forced landscape also releases the image viewport');
        await phone.screenshot({ path: path.join(output, 'video-forced-landscape.png') });
      }
    }
    assert.deepEqual(errors, []);
    console.log('PASS image/image/video switching, visible controls without overlap, playback/seek/mute, image restoration and forced landscape. ' + output);
  } finally {
    if (viewerBrowser !== browser) await viewerBrowser?.close();
    await browser?.close(); await server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
