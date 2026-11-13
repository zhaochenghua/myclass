// Windows 客户端自动更新的纯逻辑测试：版本比较、安装包下载、检查分支。
// 主进程依赖 electron，这里把函数源码抽到 vm 里跑，避免启动真实窗口。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const mainSource = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');

function extract(name, context) {
  const asyncStart = mainSource.indexOf(`async function ${name}(`);
  const start = asyncStart > 0 ? asyncStart : mainSource.indexOf(`function ${name}(`);
  assert.ok(start > 0, `main.js 里找不到函数 ${name}`);
  // 下一个顶层函数可能是 async 的，两种前缀都要找，否则会把后面的函数一起吞进来
  const endings = [mainSource.indexOf('\nfunction ', start + 1), mainSource.indexOf('\nasync function ', start + 1)]
    .filter(index => index > 0);
  const end = endings.length ? Math.min(...endings) : -1;
  vm.runInContext(mainSource.slice(start, end < 0 ? undefined : end), context);
}

function versionContext(current = '0.2.4') {
  const context = vm.createContext({
    fs,
    http,
    https,
    path,
    URL,
    app: { getVersion: () => current },
    UPDATE_DOWNLOAD_TIMEOUT_MS: 10000
  });
  for (const name of ['versionNumbers', 'isNewerVersion', 'downloadInstaller']) extract(name, context);
  return context;
}

function updateFlowContext({ current = '0.2.3', latest = '0.2.4', url = 'http://example/setup.exe', response = 0, projecting = false } = {}) {
  const dialogs = [];
  const installs = [];
  const messages = [];
  const retries = [];
  const context = vm.createContext({
    app: { getVersion: () => current },
    updateDownloading: false,
    updateCheckInFlight: false,
    updateSkippedVersion: '',
    signaling: projecting ? { socket: {} } : null,
    UPDATE_PROJECTING_RETRY_MS: 15 * 60 * 1000,
    fetchWindowsRelease: async () => ({ version: latest, url }),
    showMessageBox: async options => { dialogs.push(options); return { response }; },
    showMessage: async message => { messages.push(message); },
    installUpdate: async payload => { installs.push(payload); return true; },
    scheduleUpdateRetry: delay => retries.push(delay),
    console
  });
  for (const name of ['versionNumbers', 'isNewerVersion', 'checkForUpdates']) extract(name, context);
  return { c: context, dialogs, installs, messages, retries };
}

test('only a higher server version counts as an update', () => {
  const c = versionContext();
  assert.equal(c.isNewerVersion('0.2.4', '0.2.3'), true);
  assert.equal(c.isNewerVersion('0.2.3', '0.2.4'), false);
  assert.equal(c.isNewerVersion('0.2.3', '0.2.3'), false);
  assert.equal(c.isNewerVersion('v0.10.0', '0.9.9'), true);
  assert.equal(c.isNewerVersion('1.0', '0.9.9'), true);
  assert.equal(c.isNewerVersion('', '0.2.3'), false);
});

test('installer download reports progress, follows redirects and cleans up on failure', async () => {
  const c = versionContext();
  const payload = Buffer.alloc(1024 * 64, 7);
  const server = http.createServer((request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(302, { Location: '/setup.exe' });
      response.end();
      return;
    }
    if (request.url === '/setup.exe') {
      response.writeHead(200, { 'Content-Length': payload.length, 'Content-Type': 'application/octet-stream' });
      response.end(payload);
      return;
    }
    response.writeHead(404);
    response.end('not found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myclass-update-'));
  try {
    const progress = [];
    const target = path.join(dir, 'MyClass-Setup-0.2.4.exe');
    await c.downloadInstaller(`${base}/redirect`, target, value => progress.push(value));
    assert.deepEqual(fs.readFileSync(target), payload);
    assert.equal(progress.at(-1), 100);

    await assert.rejects(() => c.downloadInstaller(`${base}/missing`, path.join(dir, 'broken.exe'), () => {}),
      /HTTP 404/);
    assert.equal(fs.existsSync(path.join(dir, 'broken.exe')), false);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('确认升级后下载对应版本的安装包', async () => {
  const flow = updateFlowContext();
  const result = await flow.c.checkForUpdates();
  assert.equal(flow.dialogs.length, 1);
  assert.match(flow.dialogs[0].message, /0\.2\.4/);
  assert.deepEqual({ ...flow.installs[0] }, { version: '0.2.4', url: 'http://example/setup.exe' });
  assert.equal(result.hasUpdate, true);
  assert.equal(result.installing, true);
});

test('选择稍后之后，静默检查不再重复弹窗', async () => {
  const flow = updateFlowContext({ response: 1 });
  assert.equal((await flow.c.checkForUpdates()).deferred, true);
  assert.equal(flow.installs.length, 0);
  // 同一个版本第二次自动检查直接跳过
  assert.equal((await flow.c.checkForUpdates()).deferred, true);
  assert.equal(flow.dialogs.length, 1);
  // 老师主动点「检查更新」时仍然提示
  await flow.c.checkForUpdates({ manual: true });
  assert.equal(flow.dialogs.length, 2);
});

test('投屏中不弹框打断课堂，改为延后重试', async () => {
  const flow = updateFlowContext({ projecting: true });
  const result = await flow.c.checkForUpdates();
  assert.equal(flow.dialogs.length, 0);
  assert.equal(result.deferred, true);
  assert.deepEqual(flow.retries, [15 * 60 * 1000]);
});

test('已是最新时不弹升级框，手动检查给出提示', async () => {
  const flow = updateFlowContext({ latest: '0.2.3' });
  const auto = await flow.c.checkForUpdates();
  assert.equal(auto.hasUpdate, false);
  assert.equal(flow.dialogs.length, 0);
  await flow.c.checkForUpdates({ manual: true });
  assert.match(flow.messages[0], /最新版本/);
});

test('服务器没给安装包地址时不下载', async () => {
  const flow = updateFlowContext({ url: '' });
  const result = await flow.c.checkForUpdates({ manual: true });
  assert.equal(result.hasUpdate, false);
  assert.equal(flow.installs.length, 0);
  assert.match(flow.messages.at(-1), /安装包地址/);
});
