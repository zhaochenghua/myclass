const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { WebSocket } = require('ws');
const QRCode = require('qrcode');
const { startTestServer } = require('./testSupport');
const { createGuestAccounts } = require('./guestAccounts');
const { createUserStore } = require('./userStore');
const http = require('node:http');
const { RoomManager } = require('./roomManager');
const setupWebSocket = require('./websocket');

function message(socket, type) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off('message', receive); reject(new Error(`Waiting for ${type}`)); }, 4000);
    function receive(raw) {
      const value = JSON.parse(raw);
      if (value.type !== type) return;
      clearTimeout(timer); socket.off('message', receive); resolve(value);
    }
    socket.on('message', receive);
  });
}
async function eventually(check) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await check()) return;
    await delay(25);
  }
  assert.fail('Cleanup did not complete');
}
async function fixture(t, env = {}, seed) {
  const server = await startTestServer({ env, seed });
  const sockets = [];
  t.after(async () => { sockets.forEach(socket => socket.terminate()); await server.close(); });
  async function connect() {
    const socket = new WebSocket(server.base.replace('http:', 'ws:') + '/ws');
    sockets.push(socket); await once(socket, 'open'); return socket;
  }
  async function classroom() {
    const viewer = await connect();
    const created = message(viewer, 'room.created');
    viewer.send(JSON.stringify({ type: 'viewer.join', supportsRecovery: true }));
    return { viewer, ...await created };
  }
  async function request(route, token, method = 'GET', body) {
    return fetch(server.base + '/api' + route, { method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }
  const guest = async room => {
    const response = await request('/auth/guest', null, 'POST', { code: room.code, entry: room.entryKey });
    assert.equal(response.status, 200); return response.json();
  };
  async function join(room, token, extra = {}) {
    const socket = await connect();
    const joined = message(socket, 'join.accepted');
    socket.send(JSON.stringify({ type: 'teacher.join', code: room.code, token, entryKey: room.entryKey, ...extra }));
    await joined; return socket;
  }
  return { ...server, connect, classroom, request, guest, join };
}

test('QR uses public HTTPS with room identity; guest cannot cross rooms, share files, or retain data after class', async t => {
  const f = await fixture(t);
  const room = await f.classroom();
  assert.match(room.entryKey, /^[a-f0-9]{48}$/);
  assert.notEqual(room.entryKey, room.recoveryKey);
  const qrRoute = `/classroom-qrcode.svg?code=${room.code}&entry=${room.entryKey}`;
  const qr = await f.request(qrRoute);
  assert.equal(qr.status, 200);
  assert.equal(qr.headers.get('cache-control'), 'no-store');
  const expected = await QRCode.toString(`https://myclass.imst.xyz/myclass/ios/?code=${room.code}&entry=${room.entryKey}`,
    { type: 'svg', margin: 3, width: 360 });
  assert.equal(await qr.text(), expected);
  assert.equal((await f.request('/auth/guest', null, 'POST', { code: room.code, entry: 'bad' })).status, 410);
  const guest = await f.guest(room);
  const me = await (await f.request('/auth/me', guest.token)).json();
  assert.equal(me.temporary, true);
  const teacher = await f.join(room, guest.token);
  const otherRoom = await f.classroom();
  const wrong = await f.connect();
  const rejected = message(wrong, 'join.rejected');
  wrong.send(JSON.stringify({ type: 'teacher.join', code: otherRoom.code, token: guest.token, entryKey: otherRoom.entryKey }));
  assert.match((await rejected).message, /登录已过期/);
  assert.equal((await f.request('/auth/profile', guest.token, 'PUT', { username: 'keep_account' })).status, 403);

  const form = new FormData(); form.append('share', 'true');
  form.append('file', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jV1sAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' }), 'private.png');
  const upload = await fetch(f.base + '/api/courseware', { method: 'POST', headers: { Authorization: `Bearer ${guest.token}` }, body: form });
  assert.equal(upload.status, 200);
  const item = await upload.json();
  assert.equal(item.userId, me.id);
  const opened = message(teacher, 'annotations.snapshot');
  teacher.send(JSON.stringify({ type: 'courseware.open', url: item.url, title: '临时图片', page: 1 }));
  await opened;
  for (const action of ['begin', 'points', 'end']) {
    const saved = message(teacher, 'annotations.saved');
    teacher.send(JSON.stringify({ type: 'courseware.annotation', action, strokeId: 'guest-private-ink', page: 1,
      points: [{ x: .2, y: .3 }], color: '#ff0000', width: 4 }));
    await saved;
  }
  const root = path.join(f.directory, 'courseware');
  const journal = path.join(root, '.annotations', item.id + '.jsonl');
  await fs.access(journal);
  // Persisted companion artifacts must be reclaimed along with the original.
  const notes = path.join(root, '.notes', item.id), revisions = path.join(root, '.adjustments', item.id);
  await fs.mkdir(notes, { recursive: true }); await fs.mkdir(revisions, { recursive: true });
  await fs.writeFile(path.join(notes, me.id + '.json'), '{"1":"private note"}');
  await fs.writeFile(path.join(revisions, 'private.pdf'), 'private adjusted PDF');
  assert.equal((await (await f.request('/courseware', 'bob-test-token')).json()).items.some(row => row.id === item.id), false);
  assert.equal((await f.request('/classes', guest.token, 'POST', { name: '临时班级' })).status, 201);
  const link = await f.request('/courseware/link', guest.token, 'POST', { title: '临时链接', url: 'https://example.com/lesson' });
  assert.equal(link.status, 200);
  const ended = message(room.viewer, 'lesson.ended');
  teacher.send(JSON.stringify({ type: 'lesson.end' }));
  const after = await ended;
  assert.notEqual(after.entryKey, room.entryKey);
  assert.equal((await f.request('/auth/me', guest.token)).status, 401);
  assert.equal((await f.request(qrRoute)).status, 410);
  assert.equal((await f.request('/auth/guest', null, 'POST', { code: room.code, entry: room.entryKey })).status, 410);
  await eventually(async () => !(await fs.readFile(path.join(f.directory, 'server/data/users.json'), 'utf8')).includes(me.id));
  assert.equal((await fs.readFile(path.join(root, 'index.json'), 'utf8')).includes(me.id), false);
  assert.equal((await fs.readFile(path.join(f.directory, 'server/data/classes.json'), 'utf8')).includes(me.id), false);
  assert.equal((await fetch(new URL(item.url, f.base))).status, 404);
  for (const file of [journal, notes, revisions]) await assert.rejects(fs.access(file), { code: 'ENOENT' });
  const remaining = await fs.readdir(path.join(root, '.objects'), { recursive: true, withFileTypes: true });
  assert.equal(remaining.some(entry => entry.isFile()), false);
  const usage = path.join(f.directory, 'server/data/usage');
  for (const file of await fs.readdir(usage)) assert.equal((await fs.readFile(path.join(usage, file), 'utf8')).includes(me.id), false);
});

test('saved regular token logs in again, survives class end, and invalid tokens cannot join anonymously', async t => {
  const f = await fixture(t);
  const room = await f.classroom();
  const credentials = { username: 'alice_test', password: 'test1234' };
  const first = await (await f.request('/auth/login', null, 'POST', credentials)).json();
  const link = await (await f.request('/courseware/link', first.token, 'POST', { title: '保留的课件', url: 'https://example.com/keep' })).json();
  const teacher = await f.join(room, first.token);
  const ended = message(room.viewer, 'lesson.ended');
  teacher.send(JSON.stringify({ type: 'lesson.end' }));
  const next = await ended;
  assert.equal((await f.request('/auth/me', first.token)).status, 200);
  assert.equal((await (await f.request('/courseware', first.token)).json()).items.some(item => item.id === link.id), true);
  const second = await (await f.request('/auth/login', null, 'POST', credentials)).json();
  assert.equal(second.token, first.token);
  await f.join({ ...room, entryKey: next.entryKey }, first.token);
  const bad = await f.connect();
  const rejected = message(bad, 'join.rejected');
  bad.send(JSON.stringify({ type: 'teacher.join', code: room.code, token: 'invalid' }));
  assert.match((await rejected).message, /登录已过期/);
});

test('temporary account survives reconnect and is reclaimed on replacement or viewer grace expiry', async t => {
  const f = await fixture(t, { VIEWER_GRACE_MS: '80' });
  const room = await f.classroom();
  const guest = await f.guest(room);
  const teacher = await f.join(room, guest.token);
  const offline = message(room.viewer, 'teacher.offline'); teacher.close(); await offline;
  assert.equal((await f.request('/auth/me', guest.token)).status, 200);
  await f.join(room, guest.token);
  await f.join(room, 'alice-test-token');
  assert.equal((await f.request('/auth/me', guest.token)).status, 401);
  const next = await f.classroom();
  const expiring = await f.guest(next);
  await f.join(next, expiring.token);
  next.viewer.close();
  await eventually(async () => (await f.request('/auth/me', expiring.token)).status === 401);
});

test('revocation precedes in-flight writes; recovery deletes persisted guests but preserves regular users', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-guests-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createUserStore(path.join(directory, 'users.json'));
  const initial = await store.readUsers(); initial.push({ id: 'alice', username: 'alice' }); await store.writeUsers(initial);
  const deleted = [];
  const guests = createGuestAccounts({ ...store, removeData: async id => deleted.push(id) });
  const user = await guests.create({ entryKey: 'room' });
  const release = guests.hold(user.token);
  let complete = false;
  const cleanup = guests.destroy([user.id]).then(() => { complete = true; });
  assert.equal(guests.get(user.token), null);
  assert.equal(guests.hold(user.token), null);
  await delay(10); assert.equal(complete, false);
  release(); await cleanup;
  assert.deepEqual(deleted, [user.id]);
  const orphan = await guests.create({ entryKey: 'crashed-room' });
  const recovered = createGuestAccounts({ ...store, removeData: async id => deleted.push(id) });
  await recovered.ready;
  assert.equal(recovered.get(orphan.token), null);
  assert.deepEqual((await store.readUsers()).map(user => user.id), ['alice']);
  assert.ok(deleted.includes(orphan.id));
});

test('ending a lesson during token verification rejects the old scanned room', async t => {
  const manager = new RoomManager();
  const server = http.createServer();
  let release, started;
  const verification = new Promise(resolve => { release = resolve; });
  const verifying = new Promise(resolve => { started = resolve; });
  const wss = setupWebSocket(server, { pathPrefix: '/myclass', roomManager: manager,
    isAllowedHost: () => true, isAllowedOrigin: () => true,
    verifyTeacherToken: () => { started(); return verification; } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    for (const socket of wss.clients) socket.terminate();
    await new Promise(resolve => wss.close(resolve));
    await new Promise(resolve => server.close(resolve));
  });
  async function connect() {
    const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/myclass/ws`);
    sockets.push(socket); await once(socket, 'open'); return socket;
  }
  const viewer = await connect(), created = message(viewer, 'room.created');
  viewer.send(JSON.stringify({ type: 'viewer.join' }));
  const room = await created;
  const teacher = await connect();
  teacher.send(JSON.stringify({ type: 'teacher.join', code: room.code, entryKey: room.entryKey, token: 'alice-token' }));
  await verifying;
  const ended = message(viewer, 'lesson.ended');
  viewer.send(JSON.stringify({ type: 'lesson.end' })); await ended;
  const rejected = message(teacher, 'join.rejected');
  release({ id: 'alice', username: 'Alice', token: 'alice-token' });
  assert.match((await rejected).message, /二维码已失效/);
  assert.equal(manager.rooms.get(room.code).teacherSocket, null);
});
