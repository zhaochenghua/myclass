// Real Electron/IPC checks; network and monitor failures are injected locally.
// No production server, account, audio mute, or physical display setting is used.
const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const root = path.resolve(__dirname, '..');
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-environment-proof-'));
  const userData = path.join(output, 'user-data');
  const server = http.createServer((request, response) => {
    if (request.url.startsWith('/slow/')) { response.writeHead(200); response.write('{'); return; }
    if (request.url.startsWith('/portal/')) { response.end('<html>Network login</html>'); return; }
    response.setHeader('Content-Type', 'application/json');
    response.end('{"wsPath":"/myclass/ws"}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let desktop, panel;
  try {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    desktop = await _electron.launch({
      executablePath: path.join(root, 'windows/node_modules/electron/dist/electron.exe'),
      args: [path.join(root, 'windows'), `--user-data-dir=${userData}`], env
    });
    panel = await desktop.firstWindow();
    const errors = [];
    panel.on('pageerror', error => errors.push(error.message));
    await panel.waitForFunction(() => typeof state !== 'undefined' && sourcePicker.value);
    await panel.evaluate(base => { state.serverUrl = base; api.setServerUrl(base); }, base);
    const portalError = await panel.evaluate(base => api.getServerConfig(base + '/portal').then(() => '', e => e.message), base);
    assert.match(portalError, /完成网络登录/);
    const began = Date.now();
    const timeoutError = await panel.evaluate(base => api.getServerConfig(base + '/slow').then(() => '', e => e.message), base);
    assert.match(timeoutError, /请求超时/);
    assert.ok(Date.now() - began < 22000, 'API exceeded its bounded deadline');
    assert.equal((await panel.evaluate(base => api.getServerConfig(base), base)).wsUrl, base.replace('http:', 'ws:') + '/myclass/ws');
    console.log('PASS: real IPC rejects captive portal and stalled response body, then reconnects successfully');

    const geometry = await desktop.evaluate(({ BrowserWindow, screen }) => {
      const window = BrowserWindow.getAllWindows()[0];
      const primary = screen.getPrimaryDisplay();
      const workArea = { x: primary.workArea.x, y: primary.workArea.y, width: 360, height: 440 };
      globalThis.environmentOriginalDisplayMatching = screen.getDisplayMatching;
      screen.getDisplayMatching = () => ({ ...primary, workArea });
      window.setBounds({ x: workArea.x + 1000, y: workArea.y - 600, width: 360, height: 600 });
      screen.emit('display-removed', {}, primary);
      const bounds = window.getBounds();
      const minimum = window.getMinimumSize();
      return { bounds, minimum, workArea };
    });
    assert.equal(geometry.minimum[1], 440);
    assert.ok(geometry.bounds.x >= geometry.workArea.x && geometry.bounds.y >= geometry.workArea.y);
    assert.ok(geometry.bounds.x + geometry.bounds.width <= geometry.workArea.x + geometry.workArea.width);
    assert.ok(geometry.bounds.y + geometry.bounds.height <= geometry.workArea.y + geometry.workArea.height);
    await panel.screenshot({ path: path.join(output, 'small-work-area.png') });
    await panel.locator('#startButton').scrollIntoViewIfNeeded();
    assert.ok(await panel.locator('#startButton').evaluate(element => {
      const rect = element.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight;
    }));
    assert.ok(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds().height <= 440));
    await panel.screenshot({ path: path.join(output, 'small-work-area-scrolled.png') });
    await desktop.evaluate(({ BrowserWindow, screen }) => {
      screen.getDisplayMatching = globalThis.environmentOriginalDisplayMatching;
      delete globalThis.environmentOriginalDisplayMatching;
      screen.emit('display-metrics-changed', {}, screen.getPrimaryDisplay(), ['workArea']);
      BrowserWindow.getAllWindows()[0].minimize();
    });
    await panel.waitForTimeout(250);
    await desktop.evaluate(({ app }) => app.emit('activate'));
    await panel.waitForTimeout(250);
    assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()), false);
    console.log('PASS: native window fits simulated 440-DIP work area after monitor removal; minimized panel restores');

    await desktop.evaluate(async ({ BrowserWindow }) => {
      const lesson = new BrowserWindow({ width: 640, height: 480, title: 'MyClass environment test lesson' });
      await lesson.loadURL('data:text/html,' + encodeURIComponent('<title>MyClass environment test lesson</title><body style="background:#e1f3e8"><h1>MyClass capture test</h1><p>Isolated test content</p></body>'));
    });
    const source = await panel.evaluate(async () => (await api.listSources()).sources.find(s => s.name === 'MyClass environment test lesson'));
    assert.ok(source, 'Test lesson window must be capturable');
    const capture = await panel.evaluate(async source => {
      await api.selectSource(source);
      state.captureSourceType = 'window';
      const media = navigator.mediaDevices;
      const original = media.getDisplayMedia;
      const requests = [];
      let stream, video;
      try {
        media.getDisplayMedia = async constraints => {
          requests.push(constraints.audio);
          if (requests.length === 1) throw new DOMException('Simulated unavailable audio endpoint', 'NotReadableError');
          return original.call(media, constraints);
        };
        stream = await requestScreenStream();
        video = document.createElement('video'); video.muted = true; video.srcObject = stream;
        await video.play();
        await new Promise(resolve => setTimeout(resolve, 300));
        return { requests, audioTracks: stream.getAudioTracks().length,
          width: video.videoWidth, frames: video.getVideoPlaybackQuality().totalVideoFrames };
      } finally {
        media.getDisplayMedia = original;
        stream?.getTracks().forEach(track => track.stop());
        if (video) { video.pause(); video.srcObject = null; }
      }
    }, source);
    assert.deepEqual(capture.requests, [true, false]);
    assert.equal(capture.audioTracks, 0);
    assert.ok(capture.width > 0 && capture.frames > 0);
    const missing = await panel.evaluate(async () => {
      await api.selectSource({ id: 'window:999999999:0', type: 'window' });
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        stream.getTracks().forEach(track => track.stop());
        return false;
      } catch { return true; }
    });
    assert.equal(missing, true, 'Missing window must not fall back to a desktop capture');
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ geometry, capture, missing, pageErrors: errors }, null, 2));
    console.log('PASS: injected loopback failure falls back to real window video frames; missing source refuses capture');
    console.log(`Evidence: ${output}`);
  } catch (error) {
    await panel?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    console.error(`Failure evidence: ${output}`);
    throw error;
  } finally {
    await desktop?.evaluate(({ app }) => app.quit()).catch(() => {});
    await desktop?.close().catch(() => {});
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
