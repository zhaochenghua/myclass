const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const WebSocket = require('ws');
const setupWebSocket = require('./websocket');
const { RoomManager } = require('./roomManager');

async function fixture(t) {
  const server = http.createServer();
  const manager = new RoomManager();
  const wss = setupWebSocket(server, { pathPrefix: '/myclass', roomManager: manager,
    isAllowedOrigin: () => true, isAllowedHost: () => true });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const clients = [];
  t.after(() => { clients.forEach(s => s.terminate()); wss.clients.forEach(s => s.terminate()); wss.close(); server.close(); });
  async function connect() {
    const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/myclass/ws`);
    clients.push(ws);
    ws.messages = [];
    ws.on('message', raw => ws.messages.push(JSON.parse(raw)));
    await once(ws, 'open');
    ws.sendJson = data => ws.send(JSON.stringify(data));
    ws.take = async type => {
      for (let i = 0; i < 200; i++) {
        const index = ws.messages.findIndex(m => m.type === type);
        if (index >= 0) return ws.messages.splice(index, 1)[0];
        await new Promise(r => setTimeout(r, 5));
      }
      throw new Error(`timeout waiting for ${type}`);
    };
    return ws;
  }
  const viewer = await connect();
  viewer.sendJson({ type: 'viewer.join', supportsRecovery: true });
  const room = await viewer.take('room.created');
  const teacher = await connect();
  teacher.sendJson({ type: 'teacher.join', code: room.code });
  await teacher.take('join.accepted');
  const send = payload => teacher.sendJson(payload);
  const barrier = async () => { send({ type: 'client.ping' }); await teacher.take('server.pong'); };
  const annotation = (action, page, id, points = []) => send({ type: 'courseware.annotation', action, page, strokeId: id, points });
  return { connect, viewer, teacher, room, manager, send, barrier, annotation };
}

test('stylus hover forwards transient positions without writing notes or recovery ink', async t => {
  const f = await fixture(t);
  f.send({ type: 'courseware.open', url: '/test.png', page: 1 });
  await f.viewer.take('courseware.open');
  f.manager.fileNotes = async () => { throw new Error('Hover must never access saved notes'); };
  const pointer = { type: 'teacher.pointer', target: 'courseware', page: 1, url: '/test.png',
    visible: true, x: .4, y: .6, radius: .01 };
  f.send({ ...pointer, points: ['discard'], color: 'discard' });
  assert.deepEqual(await f.viewer.take('teacher.pointer'), pointer);
  f.send({ type: 'teacher.pointer', target: 'courseware', page: 1, url: '/test.png', visible: false });
  assert.equal((await f.viewer.take('teacher.pointer')).visible, false);
  f.send({ ...pointer, target: 'board', page: 0, x: -2, y: 3 });
  const board = await f.viewer.take('teacher.pointer');
  assert.equal(board.x, -2);
  assert.equal(board.url, undefined);
  f.viewer.sendJson(pointer);
  assert.match((await f.viewer.take('error')).message, /教师端/);
  for (const change of [{ x: -1 }, { x: '0.5' }, { url: '/wrong.png' }, { radius: 0 }, { target: 'wrong' }]) {
    f.send({ ...pointer, ...change });
  }
  await f.barrier();
  assert.equal(f.viewer.messages.some(m => m.type === 'teacher.pointer'), false);
  assert.equal(f.manager.rooms.get(f.room.code).presentation.strokes.length, 0);
  assert.equal(f.manager.rooms.get(f.room.code).presentation.active.size, 0);
});

test('stylus hover bursts keep only the newest position instead of replaying stale dots', async t => {
  const f = await fixture(t);
  f.send({ type: 'courseware.open', url: '/test.png', page: 1 });
  await f.viewer.take('courseware.open');
  const pointer = { type: 'teacher.pointer', target: 'courseware', page: 1, url: '/test.png',
    visible: true, radius: .01 };
  // 网络卡顿恢复后 TCP 会把积压的 20 帧一次性补放到服务端。
  for (let i = 1; i <= 20; i += 1) f.send({ ...pointer, x: i / 20, y: .5 });
  await f.barrier();
  await new Promise(resolve => setTimeout(resolve, 80));
  const received = f.viewer.messages.filter(m => m.type === 'teacher.pointer');
  assert.ok(received.length <= 3, `expected a coalesced burst, forwarded ${received.length} positions`);
  assert.equal(received.at(-1).x, 1);
  const xs = received.map(m => m.x);
  assert.deepEqual(xs, [...xs].sort((a, b) => a - b), 'positions must not be replayed out of order');
});

test('only the teacher may request a draw and only the viewer may report its result', async t => {
  const f = await fixture(t);
  f.viewer.sendJson({ type: 'student.roll', requestId: 'invalid-role' });
  assert.match((await f.viewer.take('error')).message, /教师端/);
  f.send({ type: 'student.roll', requestId: 'draw-1', students: ['untrusted'] });
  assert.deepEqual(await f.viewer.take('student.roll'), { type: 'student.roll', requestId: 'draw-1' });
  f.send({ type: 'student.roll.result', requestId: 'draw-1', status: 'done' });
  assert.match((await f.teacher.take('error')).message, /教室端/);
  f.viewer.sendJson({ type: 'student.roll.result', requestId: 'draw-1', status: 'done', message: '抽中：张三', extra: 'discard' });
  assert.deepEqual(await f.teacher.take('student.roll.result'), {
    type: 'student.roll.result', requestId: 'draw-1', status: 'done', message: '抽中：张三'
  });
  f.send({ type: 'student.roll', requestId: '<bad>' });
  assert.match((await f.teacher.take('error')).message, /无效/);
  f.viewer.close();
  await f.teacher.take('viewer.reconnecting');
  f.send({ type: 'student.roll', requestId: 'offline' });
  assert.equal((await f.teacher.take('student.roll.result')).status, 'error');
});

test('phone classroom selection enforces roles, validates fields, and reports offline viewers', async t => {
  const f = await fixture(t);
  const selection = { type: 'student.selection.set', requestId: 'selection-1', classId: 'class-1', mode: 'name', count: 50 };
  f.viewer.sendJson(selection);
  assert.match((await f.viewer.take('error')).message, /教师端/);
  f.send({ ...selection, students: ['discard'] });
  assert.deepEqual(await f.viewer.take('student.selection.set'), selection);
  f.send({ ...selection, count: 0 });
  assert.match((await f.teacher.take('error')).message, /无效/);
  f.send({ ...selection, mode: 'invalid' });
  assert.match((await f.teacher.take('error')).message, /无效/);
  const response = { ...selection, type: 'student.selection.state', confirmed: true, error: '' };
  f.send(response);
  assert.match((await f.teacher.take('error')).message, /教室端/);
  f.viewer.sendJson(response);
  assert.deepEqual(await f.teacher.take('student.selection.state'), response);
  f.send({ type: 'student.selection.get', requestId: '' });
  assert.deepEqual(await f.viewer.take('student.selection.get'), { type: 'student.selection.get', requestId: '' });
  f.viewer.close();
  await f.teacher.take('viewer.reconnecting');
  f.send(selection);
  assert.match((await f.teacher.take('student.selection.state')).error, /未连接/);
});

test('viewer recovery restores offline page, zoom and unfinished ink; continuing the stroke does not duplicate it', async t => {
  const f = await fixture(t);
  f.send({ type: 'courseware.open', url: '/slides.pdf', page: 1 });
  await f.viewer.take('courseware.open');
  f.viewer.close();
  await f.teacher.take('viewer.reconnecting');
  f.send({ type: 'courseware.page', page: 3 });
  f.send({ type: 'courseware.image.viewport', page: 3, scale: 2, centerX: .7 });
  f.annotation('begin', 3, 'ink', [{ x: .1, y: .2 }]);
  f.annotation('points', 3, 'ink', [{ x: .3, y: .4 }]);
  await f.barrier();
  const next = await f.connect();
  next.sendJson({ type: 'viewer.join', roomCode: f.room.code, recoveryKey: f.room.recoveryKey, supportsRecovery: true });
  assert.equal((await next.take('room.created')).resumed, true);
  const snapshot = (await next.take('room.snapshot')).presentation;
  assert.equal(snapshot.open.page, 3);
  assert.equal(snapshot.viewport.scale, 2);
  assert.equal(snapshot.active[0].points.length, 2);
  f.annotation('points', 3, 'ink', [{ x: .5, y: .6 }]);
  f.annotation('end', 3, 'ink');
  await f.barrier();
  const saved = f.manager.rooms.get(f.room.code).presentation.snapshot();
  assert.equal(saved.strokes.length, 1);
  assert.equal(saved.strokes[0].points.length, 3);
  assert.equal(saved.active.length, 0);
});

test('a recovery key can replace a half-open viewer; knowing the four-digit code cannot', async t => {
  const f = await fixture(t);
  const stranger = await f.connect();
  stranger.sendJson({ type: 'viewer.join', roomCode: f.room.code, recoveryKey: 'wrong' });
  assert.notEqual((await stranger.take('room.created')).code, f.room.code);
  const next = await f.connect();
  next.sendJson({ type: 'viewer.join', roomCode: f.room.code, recoveryKey: f.room.recoveryKey, supportsRecovery: true });
  assert.equal((await next.take('room.created')).code, f.room.code);
  await next.take('room.snapshot');
  assert(f.manager.rooms.get(f.room.code).teacherSocket);
});

test('a fresh page returns home when the phone is offline, clearing the previous lesson', async t => {
  const f = await fixture(t);
  f.send({ type: 'courseware.open', url: '/previous.pdf', page: 2 });
  await f.viewer.take('courseware.open');
  f.annotation('begin', 2, 'old-ink', [{ x: .1, y: .2 }]);
  f.annotation('end', 2, 'old-ink');
  await f.barrier();
  f.teacher.close();
  await f.viewer.take('teacher.offline');
  const room = f.manager.rooms.get(f.room.code);
  room.teacherInfo = { username: 'previous', token: 'previous-token' };
  const revision = room.presentationRevision;
  const next = await f.connect();
  next.sendJson({ type: 'viewer.join', roomCode: f.room.code, recoveryKey: f.room.recoveryKey,
    supportsRecovery: true, freshPage: true });
  assert.equal((await next.take('room.created')).code, f.room.code);
  assert.equal((await next.take('room.snapshot')).presentation, null);
  assert.equal(room.teacherInfo, null);
  assert.equal(room.presentationRevision, revision + 1);
  assert.equal(room.presentation.snapshot(), null);
});

test('reopening a disconnected viewer goes home without requiring a session recovery key', async t => {
  const f = await fixture(t);
  f.send({ type: 'courseware.open', url: '/previous.pdf', page: 2 });
  await f.viewer.take('courseware.open');
  f.teacher.close();
  await f.viewer.take('teacher.offline');
  f.viewer.close();
  await once(f.viewer, 'close');
  for (let i = 0; i < 100 && f.manager.rooms.get(f.room.code).viewerSocket; i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const next = await f.connect();
  next.sendJson({ type: 'viewer.join', roomCode: f.room.code, supportsRecovery: true, freshPage: true });
  assert.equal((await next.take('room.created')).code, f.room.code);
  assert.equal((await next.take('room.snapshot')).presentation, null);
});

test('fresh page with an online phone and automatic reconnect with an offline phone both preserve lessons', async t => {
  const f = await fixture(t);
  f.send({ type: 'courseware.open', url: '/current.pdf', page: 3 });
  await f.viewer.take('courseware.open');
  const next = await f.connect();
  next.sendJson({ type: 'viewer.join', roomCode: f.room.code, recoveryKey: f.room.recoveryKey,
    supportsRecovery: true, freshPage: true });
  await next.take('room.created');
  await next.take('teacher.online');
  assert.equal((await next.take('room.snapshot')).presentation.open.page, 3);
  f.teacher.close();
  await next.take('teacher.offline');
  const reconnect = await f.connect();
  reconnect.sendJson({ type: 'viewer.join', roomCode: f.room.code, recoveryKey: f.room.recoveryKey,
    supportsRecovery: true, freshPage: false });
  await reconnect.take('room.created');
  assert.equal((await reconnect.take('room.snapshot')).presentation.open.page, 3);
});

test('clear and undo respect explicit pages; a delayed render acknowledgement cannot roll back the page', async t => {
  const f = await fixture(t);
  f.send({ type: 'courseware.open', url: '/slides.pdf', page: 1 });
  const opened = await f.viewer.take('courseware.open');
  for (const [page, id] of [[1, 'a'], [2, 'b'], [2, 'c']]) {
    f.annotation('begin', page, id, [{ x: .1, y: .1 }]); f.annotation('end', page, id);
  }
  f.send({ type: 'courseware.page', page: 2 });
  await f.viewer.take('courseware.page');
  f.viewer.sendJson({ type: 'courseware.state', page: 1, pageCount: 10, presentationRevision: opened.presentationRevision });
  f.annotation('undo', 2);
  f.annotation('clear', 1);
  await f.barrier();
  const room = f.manager.rooms.get(f.room.code);
  assert.equal(room.presentation.page, 2);
  assert.deepEqual(room.presentation.strokes.map(s => s.strokeId), ['b']);
  f.send({ type: 'courseware.close' }); await f.barrier();
  assert.equal(room.presentation.snapshot(), null);
});

test('active classrooms do not expire at the original two-hour deadline', async t => {
  const f = await fixture(t);
  const room = f.manager.rooms.get(f.room.code);
  room.expiresAt = Date.now() - 1;
  f.manager.cleanupExpiredRooms();
  assert(f.manager.rooms.has(room.code));
  assert(room.expiresAt > Date.now());
});


test('viewer viewport reports validate geometry, roles and presentation revision', async t => {
  const f = await fixture(t);
  f.send({ type: 'courseware.open', url: '/myclass/test.pdf', page: 1 });
  const opened = await f.viewer.take('courseware.open');
  const report = { type: 'viewer.courseware.viewport', width: 1600, height: 900,
    left: 0, top: 0.2, right: 1, bottom: 0.6, page: 1, url: opened.url,
    presentationRevision: opened.presentationRevision };
  f.send(report);
  assert.match((await f.teacher.take('error')).message, /教室端/);
  f.viewer.sendJson(report);
  assert.deepEqual(await f.teacher.take(report.type), report);
  const imageReport={...report,imageView:{scale:3,centerX:.65,centerY:.4,rotation:90}};
  f.viewer.sendJson(imageReport);
  assert.deepEqual(await f.teacher.take(report.type),imageReport);
  f.viewer.sendJson({...imageReport,imageView:{...imageReport.imageView,scale:Infinity}});
  assert.deepEqual(await f.teacher.take(report.type),report,'invalid image transform is omitted');
  f.viewer.sendJson({ ...report, left: -1 });
  f.viewer.sendJson({ ...report, bottom: 0.1 });
  f.viewer.sendJson({ ...report, width: 0 });
  f.viewer.sendJson({ ...report, presentationRevision: opened.presentationRevision - 1 });
  f.viewer.sendJson({ type: 'client.ping' });
  await f.viewer.take('server.pong');
  await f.barrier();
  assert.equal(f.teacher.messages.some(m => m.type === report.type), false);
});


test('progress persistence uses the authenticated teacher and rejects stale viewer state', async t => {
  const f=await fixture(t), saved=[];
  f.manager.savePlayback=(...args)=>{saved.push(args);return Promise.resolve(true)};
  f.manager.rooms.get(f.room.code).teacherInfo={id:'alice',username:'alice'};
  f.send({type:'courseware.open',url:'/myclass/book.pdf',page:1});
  const opened=await f.viewer.take('courseware.open');
  const state={type:'courseware.state',url:opened.url,page:4,pageCount:30,presentationRevision:opened.presentationRevision};
  f.viewer.sendJson(state);
  await f.teacher.take('courseware.state');
  assert.deepEqual(saved,[['alice',opened.url,4,30,'']]);
  f.viewer.sendJson({...state,page:1,presentationRevision:opened.presentationRevision-1});
  f.viewer.sendJson({type:'client.ping'});
  await f.viewer.take('server.pong');
  assert.equal(saved.length,1);
});

test('confirmed classroom selection scopes saved progress to that class until it is cleared', async t => {
  const f = await fixture(t), saved = [];
  f.manager.savePlayback = (...args) => { saved.push(args); return Promise.resolve(true); };
  f.manager.rooms.get(f.room.code).teacherInfo = { id: 'alice', username: 'alice' };
  f.send({ type: 'courseware.open', url: '/myclass/class-book.pdf', page: 1 });
  const opened = await f.viewer.take('courseware.open');
  const selection = { type: 'student.selection.state', requestId: '', classId: 'class-1',
    mode: 'name', count: 50, confirmed: true };
  f.viewer.sendJson(selection);
  await f.teacher.take('student.selection.state');
  const state = { type: 'courseware.state', url: opened.url, page: 7, pageCount: 30,
    presentationRevision: opened.presentationRevision };
  f.viewer.sendJson(state);
  await f.teacher.take('courseware.state');
  assert.deepEqual(saved.at(-1), ['alice', opened.url, 7, 30, 'class-1']);
  // Selecting "no class" (or an unconfirmed selection) returns to the shared progress.
  f.viewer.sendJson({ ...selection, classId: '', confirmed: true });
  await f.teacher.take('student.selection.state');
  f.viewer.sendJson({ ...state, page: 8 });
  await f.teacher.take('courseware.state');
  assert.deepEqual(saved.at(-1), ['alice', opened.url, 8, 30, '']);
  f.viewer.sendJson({ ...selection, confirmed: false, error: '大屏未确认' });
  await f.teacher.take('student.selection.state');
  f.viewer.sendJson({ ...state, page: 9 });
  await f.teacher.take('courseware.state');
  assert.deepEqual(saved.at(-1), ['alice', opened.url, 9, 30, '']);
});

test('the shared range report never overwrites the teacher zoom and works after a legacy-shaped rejoin', async t => {
  const f = await fixture(t);
  f.send({ type: 'courseware.open', url: '/zoom.pdf', page: 1 });
  const opened = await f.viewer.take('courseware.open');
  const zoom = { type: 'courseware.image.viewport', scale: 1.5,
    centerX: 0.2, centerY: 0.4, rotation: 0, page: 1, progress: true };
  f.send(zoom);
  await f.viewer.take(zoom.type);
  const report = { type: 'viewer.courseware.viewport', url: opened.url, page: 1,
    presentationRevision: opened.presentationRevision, width: 1600, height: 900,
    left: 0.2, top: 0.3, right: 0.6, bottom: 0.5 };
  f.viewer.sendJson(report);
  assert.deepEqual(await f.teacher.take(report.type), report);
  const room = f.manager.rooms.get(f.room.code);
  assert.equal(room.presentation.snapshot().viewport.scale, zoom.scale);
  f.teacher.close();
  await f.viewer.take('teacher.offline');
  const next = await f.connect();
  next.sendJson({ type: 'teacher.join', code: f.room.code, supportsStudentSelection: true });
  await next.take('join.accepted');
  f.viewer.sendJson(report);
  assert.deepEqual(await next.take(report.type), report);
  assert.equal(room.presentation.snapshot().viewport.scale, zoom.scale);
});
