const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true }); let browser;
  try {
    browser = process.env.MYCLASS_WEBKIT ? await webkit.launch() : await chromium.launch({ channel: 'msedge',
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
    const page = await browser.newPage();
    const errors = []; page.on('pageerror', e => { errors.push(e.message); console.error('PAGE ERROR',e.message); });
    await page.route('**/ios/fullscreen-test', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
      <div id="orientationRoot"><div class="display-bar">
        <button id="displayOrientation">方向</button><div id="displayOptions" hidden></div>
        <button id="displayFullscreen">全屏</button><span id="displayHint"></span>
      </div><button id="start">录制</button><canvas width="320" height="180"></canvas></div>
      <script type="module">
        import { setupDisplayControls } from './js/orientation.mjs?v=20261123-micfullscreen';
        import { MicroLessonRecorder, microLessonRecordingSupported } from './js/microLesson.js?v=20261123-micfullscreen';
        import { prepareMicrophoneFullscreen, microphoneFullscreenSettled } from './js/fullscreen.mjs?v=20261123-micfullscreen';
        window.probe = { started: false, recorder: null, gumCalls: 0, rejectMic: false };
        if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => null } });
        const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async options => {
          probe.gumCalls++;
          if (document.fullscreenElement || document.webkitFullscreenElement) throw Error('Permission opened before fullscreen exited');
          await new Promise(resolve => setTimeout(resolve, 80));
          if (probe.rejectMic) throw new DOMException('Denied', 'NotAllowedError');
          return microLessonRecordingSupported() ? gum(options) : null;
        };
        Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: 'prompt' }) } });
        setupDisplayControls({ toast: () => {} });
        document.getElementById('start').onclick = async () => {
          probe.started = false;
          if (microLessonRecordingSupported()) {
            const canvas = document.querySelector('canvas');
            probe.recorder = new MicroLessonRecorder({ canvas, stream: canvas.captureStream(30), fps: 30,
              drawFrame: () => { const c = canvas.getContext('2d'); c.fillStyle = '#1980c8'; c.fillRect(0, 0, 320, 180); } });
            probe.audio = await probe.recorder.start();
          } else {
            // Windows WebKit cannot encode video; exercise the permission/fullscreen lifecycle.
            const was = await prepareMicrophoneFullscreen();
            try { await navigator.mediaDevices.getUserMedia({ audio: true }); }
            catch {} finally { microphoneFullscreenSettled(was); }
          }
          probe.started = true;
        };
      </script>` }));
    await page.goto(server.base + '/ios/fullscreen-test');
    await page.waitForFunction(() => typeof document.getElementById('start').onclick === 'function');
    const button = page.locator('#displayFullscreen');

    // Native browser + real MediaRecorder: permission exit must not stop later re-entry.
    if (!process.env.MYCLASS_WEBKIT) {
      await button.click(); await page.waitForFunction(() => !!document.fullscreenElement);
      await page.locator('#start').click(); await page.waitForFunction(() => probe.started);
      assert.equal(await button.textContent(), '全屏');
      assert.equal(await page.evaluate(() => probe.audio), true);
      await button.click(); await page.waitForFunction(() => !!document.fullscreenElement);
      assert.equal(await page.evaluate(() => probe.recorder.recording), true);
      await page.evaluate(() => probe.recorder.cancel());
      await button.click(); await page.waitForFunction(() => !document.fullscreenElement);
    }

    // Model iOS's asynchronous void-returning API, including a lost exit event.
    await page.evaluate(() => {
      window.mock = { active: false, requests: 0, reject: false, hang: false };
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
      Object.defineProperty(document, 'webkitFullscreenElement', { configurable: true, get: () => mock.active ? document.documentElement : null });
      document.documentElement.requestFullscreen = undefined;
      document.documentElement.webkitRequestFullscreen = () => {
        mock.requests++;
        if (mock.reject) throw new DOMException('Blocked', 'NotAllowedError');
        if (mock.hang) return;
        setTimeout(() => { mock.active = true; document.dispatchEvent(new Event('webkitfullscreenchange')); }, 90);
      };
      document.exitFullscreen = undefined;
      document.webkitExitFullscreen = () => { setTimeout(() => { mock.active = false; }, 90); };
    });
    for (const deny of [false, true]) {
      await button.click(); await page.waitForFunction(() => mock.active).catch(async e => { console.error(await page.evaluate(() => ({mock, button:document.getElementById('displayFullscreen').textContent,request:String(document.documentElement.requestFullscreen),webkit:String(document.documentElement.webkitRequestFullscreen)}))); throw e; });
      await page.waitForFunction(() => document.getElementById('displayFullscreen').textContent === '退出全屏');
      assert.equal(await page.locator('#orientationRoot').getAttribute('data-immersive'), 'false');
      await page.evaluate(value => { probe.rejectMic = value; }, deny);
      await page.locator('#start').click(); await page.waitForFunction(() => probe.started && !mock.active);
      assert.equal(await button.textContent(), '全屏');
      await button.click(); await page.waitForFunction(() => mock.active);
      if (!process.env.MYCLASS_WEBKIT) {
        assert.equal(await page.evaluate(() => probe.recorder.recording), true);
        assert.equal(await page.evaluate(() => probe.audio), !deny);
        await page.evaluate(() => probe.recorder.cancel());
      }
      await button.click(); await page.waitForFunction(() => !mock.active && document.getElementById('displayFullscreen').textContent === '全屏');
    }
    // A rejection or missing event must not leave the control stuck or toggle only CSS.
    for (const failure of ['reject', 'hang']) {
      await page.evaluate(key => { mock[key] = true; }, failure);
      await button.click();
      await page.waitForFunction(() => document.getElementById('displayFullscreen').textContent === '重试全屏');
      const calls = await page.evaluate(() => mock.requests);
      await page.evaluate(key => { mock[key] = false; }, failure);
      await button.click(); await page.waitForFunction(() => mock.active);
      assert.equal(await page.evaluate(() => mock.requests), calls + 1);
      await button.click(); await page.waitForFunction(() => !mock.active && document.getElementById('displayFullscreen').textContent === '全屏');
    }
    assert.deepEqual(errors, []);
    console.log('PASS microphone grant/denial, fullscreen re-entry, asynchronous WebKit API, lost events, rejection/timeout retry' +
      (process.env.MYCLASS_WEBKIT ? ' (WebKit display lifecycle)' : ' and uninterrupted real MediaRecorder'));
  } finally { await browser?.close(); await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
