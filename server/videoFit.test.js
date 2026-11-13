// 教师端“强制全屏 / 保持比例”开关：客户端把模式通过信令下发给大屏。
// 这里用真实 WebSocket 走一遍白名单、转发和字段归一化。
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { WebSocket } = require('ws');
const setupWebSocket = require('./websocket');

function startServer() {
  const server = http.createServer();
  const wss = setupWebSocket(server, {
    pathPrefix: '/myclass',
    isAllowedHost: () => true,
    isAllowedOrigin: () => true
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, wss, port: server.address().port }));
  });
}

function connect(port) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/myclass/ws`);
  return new Promise((resolve, reject) => {
    socket.once('open', () => resolve(socket));
    socket.once('error', reject);
  });
}

function nextMessage(socket, type, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('message', onMessage);
      reject(new Error(`等待 ${type} 超时`));
    }, timeoutMs);
    function onMessage(raw) {
      const message = JSON.parse(raw.toString());
      if (message.type !== type) return;
      clearTimeout(timer);
      socket.off('message', onMessage);
      resolve(message);
    }
    socket.on('message', onMessage);
  });
}

function send(socket, message) {
  socket.send(JSON.stringify(message));
}

test('teacher video-fit reaches the viewer and is normalised to fit or stretch', async (t) => {
  const { server, wss, port } = await startServer();
  t.after(() => {
    for (const client of wss.clients) client.terminate();
    wss.close();
    server.close();
  });

  const viewer = await connect(port);
  send(viewer, { type: 'viewer.join' });
  const { code } = await nextMessage(viewer, 'room.created');

  const teacher = await connect(port);
  send(teacher, { type: 'teacher.join', code });
  await nextMessage(teacher, 'join.accepted');

  send(teacher, { type: 'teacher.video-fit', mode: 'stretch' });
  assert.deepEqual(await nextMessage(viewer, 'teacher.video-fit'), {
    type: 'teacher.video-fit',
    mode: 'stretch'
  });

  // 非法取值一律退回“保持比例”，避免把任意字段透传给大屏。
  send(teacher, { type: 'teacher.video-fit', mode: 'squash' });
  assert.equal((await nextMessage(viewer, 'teacher.video-fit')).mode, 'fit');
});

test('viewer cannot push a video-fit mode of its own', async (t) => {
  const { server, wss, port } = await startServer();
  t.after(() => {
    for (const client of wss.clients) client.terminate();
    wss.close();
    server.close();
  });

  const viewer = await connect(port);
  send(viewer, { type: 'viewer.join' });
  await nextMessage(viewer, 'room.created');

  send(viewer, { type: 'teacher.video-fit', mode: 'stretch' });
  assert.match((await nextMessage(viewer, 'error')).message, /只有教师端/);
});
