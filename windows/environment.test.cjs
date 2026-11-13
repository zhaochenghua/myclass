const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');

function loadFunctions(file, names, globals) {
  const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
  const context = vm.createContext(globals);
  for (const name of names) {
    const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
    assert.ok(start >= 0, name);
    const rest = source.slice(start + 1);
    const end = rest.search(/^(?:async )?function /m);
    vm.runInContext(source.slice(start, end < 0 ? undefined : start + 1 + end), context);
  }
  return context;
}

test('API deadline covers stalled headers and stalled bodies; later requests still work', async () => {
  const server = http.createServer((request, response) => {
    if (request.url === '/headers') return;
    if (request.url === '/body') { response.writeHead(200); response.write('{'); return; }
    if (request.url === '/portal') { response.end('<html>Sign in to Wi-Fi</html>'); return; }
    if (request.url === '/denied') { response.writeHead(401); response.end('{"error":"登录已过期"}'); return; }
    response.end('{"wsPath":"/class/ws"}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const c = loadFunctions('main.js', ['requestJson', 'fetchServerConfig', 'normalizeBaseUrl', 'toWebSocketUrl'], {
    fetch, AbortController, AbortSignal, TypeError, setTimeout, clearTimeout, URL,
    API_REQUEST_TIMEOUT_MS: 200, DEFAULT_SERVER_URL: base
  });
  try {
    for (const route of ['/headers', '/body']) {
      await assert.rejects(c.requestJson(base + route), /请求超时/);
    }
    await assert.rejects(c.requestJson(base + '/portal'), /完成网络登录/);
    await assert.rejects(c.requestJson(base + '/denied'), error => error.status === 401 && /登录已过期/.test(error.message));
    const config = await c.fetchServerConfig(base);
    assert.equal(config.wsUrl, base.replace('http:', 'ws:') + '/class/ws');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('capture handler refuses a disappeared source and respects video-only requests', async () => {
  let handler;
  const sources = [{ id: 'screen:1:0' }, { id: 'window:2:0' }];
  const c = loadFunctions('main.js', ['installDisplayMediaHandler'], {
    session: { defaultSession: { setDisplayMediaRequestHandler: fn => { handler = fn; } } },
    desktopCapturer: { getSources: async () => sources },
    process: { platform: 'win32' }, selectedSourceId: 'window:missing:0'
  });
  c.installDisplayMediaHandler();
  const capture = audioRequested => new Promise(resolve => handler({ audioRequested }, resolve));
  assert.deepEqual(Object.keys(await capture(true)), []);
  c.selectedSourceId = 'screen:1:0';
  assert.equal((await capture(false)).audio, undefined);
  assert.equal((await capture(true)).audio, 'loopback');
  c.selectedSourceId = 'window:2:0';
  assert.equal((await capture(false)).video, sources[1]);
});

test('loopback failures fall back once to video, but permission denial never retries', async () => {
  for (const name of ['NotReadableError', 'AbortError', 'NotFoundError', 'NotAllowedError']) {
    const requests = [];
    const track = { addEventListener() {} };
    const stream = { getVideoTracks: () => [track] };
    const failure = Object.assign(new Error('capture unavailable'), { name });
    const c = loadFunctions('renderer/renderer.js', ['requestScreenStream'], {
      navigator: { mediaDevices: { getDisplayMedia: async options => {
        requests.push(options);
        if (requests.length === 1) throw failure;
        return stream;
      } } }, state: { captureSourceType: 'screen' }
    });
    if (name === 'NotAllowedError') {
      await assert.rejects(c.requestScreenStream(), error => error === failure);
      assert.equal(requests.length, 1);
    } else {
      assert.equal(await c.requestScreenStream(), stream);
      assert.deepEqual(requests.map(item => item.audio), [true, false]);
      assert.equal(track.contentHint, 'text');
    }
  }
});

test('failed video-only retry is surfaced instead of retrying forever', async () => {
  let calls = 0;
  const c = loadFunctions('renderer/renderer.js', ['requestScreenStream'], {
    navigator: { mediaDevices: { getDisplayMedia: async () => {
      calls++;
      throw Object.assign(new Error('source gone'), { name: 'NotReadableError' });
    } } }
  });
  await assert.rejects(c.requestScreenStream(), /source gone/);
  assert.equal(calls, 2);
});

test('small/high-DPI work areas and removed monitors keep the entire panel accessible', () => {
  let bounds = { x: 2300, y: -600, width: 360, height: 650 };
  let minimum = [340, 540];
  let area = { x: 0, y: 0, width: 800, height: 440 };
  const window = {
    isDestroyed: () => false, isMaximized: () => false, isFullScreen: () => false,
    getBounds: () => ({ ...bounds }), getContentSize: () => [bounds.width - 16, bounds.height - 39],
    setMinimumSize: (w, h) => { minimum = [w, h]; },
    setBounds: rect => { bounds = { ...bounds, ...rect }; },
    setContentSize: (w, h) => { bounds.width = Math.max(w + 16, minimum[0]); bounds.height = Math.max(h + 39, minimum[1]); }
  };
  const c = loadFunctions('main.js', ['keepWindowOnScreen', 'fitWindowToContentHeight'], {
    mainWindow: window, screen: { getDisplayMatching: () => ({ workArea: area }) },
    MIN_WINDOW_HEIGHT: 540, MIN_CONTENT_HEIGHT: 480
  });
  const assertVisible = () => {
    assert.ok(bounds.x >= area.x && bounds.y >= area.y);
    assert.ok(bounds.x + bounds.width <= area.x + area.width);
    assert.ok(bounds.y + bounds.height <= area.y + area.height);
  };
  c.fitWindowToContentHeight(900);
  assertVisible();
  assert.equal(minimum[1], 440);
  area = { x: -1200, y: -300, width: 1000, height: 700 };
  c.keepWindowOnScreen();
  assertVisible();
  assert.equal(minimum[1], 540);
  bounds.y = -1000;
  c.keepWindowOnScreen();
  assertVisible();
});
