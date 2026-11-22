// Real app, continuous pen input, MediaRecorder and decoded output timestamps.
const { chromium } = require('playwright');
const { startTestServer } = require('../server/testSupport');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { execFileSync } = require('node:child_process');
const FFPROBE = process.env.FFPROBE_PATH || 'C:\\ffmpeg\\bin\\ffprobe.exe';
const FFMPEG = process.env.FFMPEG_PATH || 'C:\\ffmpeg\\bin\\ffmpeg.exe';
(async () => {
  const server = await startTestServer({ withWeb: true });
  const output = process.env.MYCLASS_FPS_PROOF || path.join(os.tmpdir(), 'myclass-record-fps');
  let browser;
  try {
    await fs.mkdir(output, { recursive: true });
    browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
    const phone = await browser.newPage({ viewport: { width: 844, height: 390 }, permissions: ['microphone'], serviceWorkers: 'block' });
    await phone.addInitScript(() => localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token')));
    const errors = []; phone.on('pageerror', e => errors.push(e.message));
    const source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
    await phone.route('**/ios/js/app.js?*', r => r.fulfill({ contentType: 'application/javascript', body: source + `
      window.fpsProbe={recordSession};
      const originalDraw=drawRecordFrame;
      drawRecordFrame=()=>{
        if(window.slowFramePending && window.composeTimes.length>=20){
          window.slowFramePending=false;const end=performance.now()+65;while(performance.now()<end){}
        }
        window.composeTimes.push(performance.now());return originalDraw();
      };
      window.composeTimes=[];
    ` }));
    await phone.goto(server.base + '/ios/');
    await phone.locator('#userManageButton').click(); await phone.locator('#userMenuRecord').click();
    await phone.locator('#recordListBody .cw-item-main').filter({ hasText: '白板' }).first().click();
    await phone.locator('#recordToggle').click();
    await phone.waitForFunction(() => fpsProbe.recordSession.recorder?.recording);
    await phone.evaluate(slow => { window.slowFramePending = slow; }, Boolean(process.env.MYCLASS_FPS_SLOW_FRAME));
    const result = await phone.evaluate(async hoverOnly => {
      const recorder = fpsProbe.recordSession.recorder;
      const canvas = document.getElementById('recordAnnotationCanvas'), r = canvas.getBoundingClientRect();
      const send = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 51,
        pointerType: 'pen', isPrimary: true, button: 0, buttons: hoverOnly || type === 'pointerup' ? 0 : 1, pressure: .6,
        clientX: r.left + r.width * x, clientY: r.top + r.height * y }));
      const started = performance.now(); window.composeTimes = [];
      if (!hoverOnly) send('pointerdown', .1, .5);
      await new Promise(resolve => {
        const tick = now => {
          const t = Math.min(1, (now - started) / 4000);
          send('pointermove', .1 + .8 * t, .5 + .25 * Math.sin(t * Math.PI * 12));
          if (t < 1) requestAnimationFrame(tick); else { if (!hoverOnly) send('pointerup', .9, .5); resolve(); }
        };
        requestAnimationFrame(tick);
      });
      const movingDraws = window.composeTimes.length;
      const strokeCount = fpsProbe.recordSession.board.count;
      const pointerVisible = Boolean(fpsProbe.recordSession.board.hoverPoint);
      await new Promise(resolve => setTimeout(resolve, 1000));
      recorder.pause(); const beforePause = recorder.durationMs;
      await new Promise(resolve => setTimeout(resolve, 500));
      const pauseDelta = recorder.durationMs - beforePause;
      recorder.resume();
      await new Promise(resolve => setTimeout(resolve, 1000));
      const result = await recorder.stop(); fpsProbe.recordSession.recorder = null;
      if (!result?.blob?.size) throw new Error(`Empty recording: draws=${movingDraws}, mime=${result?.mimeType}`);
      const base64 = await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result.split(';base64,')[1]); reader.readAsDataURL(result.blob); });
      return { base64, bytes: result.blob.size, mimeType: result.mimeType, durationMs: result.durationMs,
        movingDraws, pauseDelta, audioEnabled: result.audioEnabled, strokeCount, pointerVisible, hoverOnly };
    }, Boolean(process.env.MYCLASS_FPS_HOVER));
    const file = path.join(output, `continuous-${result.hoverOnly ? 'pointer' : 'ink'}.${result.mimeType.includes('mp4') ? 'mp4' : 'webm'}`);
    await fs.writeFile(file, Buffer.from(result.base64, 'base64')); delete result.base64;
    const probe = JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_frames', '-show_entries',
      'frame=best_effort_timestamp_time:stream=avg_frame_rate,nb_frames:format=duration', '-of', 'json', file], { encoding: 'utf8', windowsHide: true }));
    const times = probe.frames.map(f => Number(f.best_effort_timestamp_time));
    const moving = times.filter(t => t >= .3 && t <= 3.8);
    result.movingFps = moving.length / 3.5;
    result.maxMovingGap = Math.max(...moving.slice(1).map((t, i) => t - moving[i]));
    result.encodedFrames = times.length;
    const hashes = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-map', '0:v:0', '-an', '-f', 'framemd5', '-'],
      { encoding: 'utf8', windowsHide: true }).split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => line.split(',').at(-1).trim());
    result.distinctMovingFrames = new Set(hashes.filter((_, i) => times[i] >= .3 && times[i] <= 3.8)).size;
    result.videoDuration = Number(probe.format.duration);
    result.file = file;
    await fs.writeFile(path.join(output, 'measurements.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
    assert.deepEqual(errors, []); assert.equal(result.audioEnabled, true); assert.ok(Math.abs(result.pauseDelta) < 20);
    assert.equal(result.pointerVisible, true, 'position circle stays visible during hover and handwriting');
    assert.equal(result.strokeCount, result.hoverOnly ? 0 : 1, 'moving the position circle alone must not create ink');
    assert.ok(Math.abs(result.videoDuration - result.durationMs / 1000) < .6, 'audio/video duration follows active time');
    if (!process.env.MYCLASS_FPS_BASELINE) {
      assert.ok(result.movingFps >= 24, 'continuous ink should record at least 24 fps on this machine');
      assert.ok(result.maxMovingGap < .2, 'continuous ink must not freeze for 400 ms');
      assert.ok(result.distinctMovingFrames >= 70, 'frames must contain progressing ink, not repeated old pixels');
    }
  } finally { await browser?.close(); await server.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
