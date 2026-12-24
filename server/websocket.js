const { WebSocketServer } = require('ws');
const { cleanBoardMessage } = require('./boardProtocol');
const {
  RoomManager,
  sendJson,
  DEFAULT_ROOM_TTL_MS,
  DEFAULT_VIEWER_GRACE_MS
} = require('./roomManager');

// 心跳：15 秒一次 ping，连续 3 次收不到 pong（约 45~60 秒）才判定连接死亡。
// 原先 30 秒一次、一次未响应即 terminate，对投屏大屏（可能息屏/被节流）过于激进，
// 一次网络抖动就会掐断大屏并导致重连后连接码变化。
const HEARTBEAT_INTERVAL_MS = 15 * 1000;
const MAX_MISSED_PONGS = 3;

function logWs(message) {
  // 用本地时间（服务器为东八区），避免排查时还要做时区换算
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  console.log(`[${stamp}] [WS] ${message}`);
}

const TEACHER_ONLY_MESSAGE_TYPES = new Set([
  'teacher.pointer',
  'courseware.embedded-video',
  'courseware.annotation',
  'courseware.close',
  'courseware.html.reload',
  'courseware.html.window',
  'courseware.image.viewport',
  'courseware.navigate',
  'courseware.open',
  'courseware.page',
  'courseware.video.control',
  'blackboard.state',
  'board.annotation',
  'board.control',
  'webrtc.offer',
  'teacher.orientation',
  'teacher.video-fit',
  'student.roll',
  'student.selection.set',
  'student.selection.get',
  'teacher.stop'
]);

// 仅允许大屏端（viewer）发送，用于把大屏本地画笔回传给教师手机端
const VIEWER_ONLY_MESSAGE_TYPES = new Set([
  'viewer.board.sync',
  'viewer.embedded-video',
  'viewer.annotation',
  'student.roll.result',
  'student.selection.state',
  'viewer.courseware.open',
  'viewer.courseware.close',
  'viewer.courseware.viewport',
  'viewer.blackboard.state'
]);

function setupWebSocket(server, options) {
  // HTTPS 与 HTTP 监听必须共享同一个 RoomManager，
  // 否则大屏端（http）和 iPhone 网页端（https，摄像头需要安全上下文）会进入不同的房间池。
  const roomManager =
    options.roomManager ||
    new RoomManager({
      roomTtlMs: options.roomTtlMs || DEFAULT_ROOM_TTL_MS,
      viewerGraceMs: options.viewerGraceMs || DEFAULT_VIEWER_GRACE_MS
    });

  const wss = new WebSocketServer({
    server,
    path: `${options.pathPrefix}/ws`,
    verifyClient(info, done) {
      const originAllowed = options.isAllowedOrigin(info.origin);
      const hostAllowed = options.isAllowedHost(info.req.headers.host);
      done(originAllowed && hostAllowed, originAllowed && hostAllowed ? 200 : 403);
    }
  });

  wss.on('connection', (socket, request) => {
    socket.remoteAddress = request.headers['x-real-ip'] || request?.socket?.remoteAddress || '?';
    socket.on('error', error => logWs(`socket error from=${socket.remoteAddress} message=${error.message}`));
    socket.isAlive = true;
    socket.missedPongs = 0;
    socket.on('pong', () => {
      socket.isAlive = true;
      socket.missedPongs = 0;
    });

    socket.on('message', (rawMessage) => {
      socket.incoming = (socket.incoming || Promise.resolve())
        .then(() => handleMessage(socket, rawMessage, roomManager, options))
        .catch(error => { logWs('message failed: ' + error.message); sendJson(socket, { type: 'error', message: '操作失败，请重试' }); });
    });

    socket.on('close', (closeCode, reason) => {
      const binding = roomManager.removeSocket(socket);
      logWs(
        `close role=${binding?.role || '?'} code=${binding?.code || '-'} ` +
          `closeCode=${closeCode} reason=${reason ? reason.toString() : ''} from=${socket.remoteAddress}`
      );
    });
  });

  // 定时清理过期连接码，同时用 ping/pong 发现异常断开的客户端。
  const interval = setInterval(() => {
    roomManager.cleanupExpiredRooms();
    for (const socket of wss.clients) {
      if (socket.missedPongs >= MAX_MISSED_PONGS) {
        logWs(`heartbeat timeout, terminate from=${socket.remoteAddress}`);
        socket.terminate();
        continue;
      }
      if (!socket.isAlive) {
        socket.missedPongs += 1;
      }
      socket.isAlive = false;
      socket.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);

  wss.on('close', () => {
    clearInterval(interval);
  });

  return wss;
}

function handleMessage(socket, rawMessage, roomManager, options) {
  const message = parseJson(rawMessage);
  if (!message || typeof message.type !== 'string') {
    sendJson(socket, { type: 'error', message: '消息格式错误' });
    return;
  }

  const binding = roomManager.getBinding(socket);
  if (message.type === 'courseware.close' || message.type === 'teacher.stop') {
    console.log(`[WS] ${binding?.role || '?'} → ${message.type}`);
  }

  switch (message.type) {
    case 'client.ping':
      sendJson(socket, { type: 'server.pong', at: message.at });
      break;
    case 'viewer.join':
      handleViewerJoin(socket, message, roomManager, options);
      break;
    case 'teacher.join':
      return handleTeacherJoin(socket, message, roomManager, options);
    case 'lesson.end':
      roomManager.endLesson(socket);
      break;
    case 'webrtc.offer':
    case 'webrtc.answer':
    case 'webrtc.ice-candidate':
    case 'courseware.close':
    case 'courseware.embedded-video':
    case 'courseware.html.reload':
    case 'courseware.html.window':
    case 'viewer.embedded-video':
    case 'courseware.annotation':
    case 'courseware.image.viewport':
    case 'courseware.navigate':
    case 'courseware.open':
    case 'courseware.page':
    case 'courseware.state':
    case 'courseware.video.control':
    case 'courseware.video.state':
    case 'blackboard.state':
    case 'board.annotation':
    case 'board.control':
    case 'viewer.board.sync':
    case 'viewer.blackboard.state':
    case 'teacher.orientation':
    case 'teacher.pointer':
    case 'teacher.video-fit':
    case 'teacher.stop':
    case 'viewer.courseware.open':
    case 'viewer.courseware.close':
    case 'viewer.courseware.viewport':
    case 'viewer.annotation':
    case 'student.roll':
    case 'student.roll.result':
    case 'student.selection.set':
    case 'student.selection.get':
    case 'student.selection.state':
      return handleForward(socket, message, roomManager, options);
    default:
      sendJson(socket, {
        type: 'error',
        message: `不支持的消息类型：${message.type}`
      });
  }
}

function handleViewerJoin(socket, message, roomManager, options) {
  const existing = roomManager.getBinding(socket);
  if (existing) {
    sendJson(socket, { type: 'error', message: '教室端已加入课堂' });
    return;
  }

  // 断线重连时大屏会带上次的连接码，命中处于宽限期的房间则复用，避免教师端重连。
  const requestedCode = typeof message.roomCode === 'string' ? message.roomCode : null;
  socket.supportsRecovery = message.supportsRecovery === true;
  const { room, resumed } = roomManager.createRoom(socket, requestedCode, message.recoveryKey);
  logWs(
    `room.${resumed ? 'resumed' : 'created'} code=${room.code} ` +
      `requested=${requestedCode || '-'} from=${socket.remoteAddress}`
  );

  sendJson(socket, {
    type: 'room.created',
    code: room.code,
    recoveryKey: room.recoveryKey,
    entryKey: room.entryKey,
    resumed,
    expiresAt: room.expiresAt,
    ttlSeconds: Math.floor((room.expiresAt - Date.now()) / 1000),
    apkUrl: options.apkUrl
  });
  if (resumed) roomManager.restoreViewer(room, { freshPage: message.freshPage === true });
}

async function handleTeacherJoin(socket, message, roomManager, options) {
  const code = String(message.code || '').trim();
  if (!/^\d{4}$/.test(code)) {
    sendJson(socket, {
      type: 'join.rejected',
      message: '连接码错误'
    });
    return;
  }

  const room = roomManager.rooms.get(code);
  if (message.entryKey !== undefined && (!room || message.entryKey !== room.entryKey)) {
    sendJson(socket, { type: 'join.rejected', message: '二维码已失效，请重新扫描大屏二维码' });
    return;
  }

  // 如果教师手机端已登录，验证 token 并获取用户信息用于大屏同步登录
  let teacherInfo = null;
  if (typeof message.token === 'string' && message.token && typeof options.verifyTeacherToken === 'function') {
    teacherInfo = await options.verifyTeacherToken(message.token);
    if (!teacherInfo || (teacherInfo.temporary && teacherInfo.roomKey !== room?.entryKey)) {
      sendJson(socket, { type: 'join.rejected', message: '登录已过期，请重新登录或重新扫码' });
      return;
    }
    if (teacherInfo) teacherInfo = { ...teacherInfo, supportsStudentSelection: message.supportsStudentSelection === true };
  }

  // Credential lookup can yield while the viewer ends this lesson. Validate
  // the scanned room again after that await, before it can replace a teacher.
  if (message.entryKey !== undefined &&
      (roomManager.rooms.get(code) !== room || message.entryKey !== room?.entryKey)) {
    sendJson(socket, { type: 'join.rejected', message: '二维码已失效，请重新扫描大屏二维码' });
    return;
  }
  const result = roomManager.joinAsTeacher(code, socket, teacherInfo);
  logWs(
    `teacher.join code=${code} ok=${result.ok} reason=${result.reason || '-'} ` +
      `from=${socket.remoteAddress}`
  );
  if (!result.ok) {
    sendJson(socket, {
      type: 'join.rejected',
      message: result.reason
    });
    return;
  }

  sendJson(socket, {
    type: 'join.accepted',
    code,
    message: '连接成功'
  });
}

async function handleForward(socket, message, roomManager, options) {
  const binding = roomManager.getBinding(socket);
  if (!binding) {
    sendJson(socket, { type: 'error', message: '尚未加入课堂' });
    return;
  }

  if (TEACHER_ONLY_MESSAGE_TYPES.has(message.type) && binding.role !== 'teacher') {
    sendJson(socket, { type: 'error', message: '只有教师端可以发送该消息' });
    return;
  }

  if (message.type === 'webrtc.answer' && binding.role !== 'viewer') {
    sendJson(socket, { type: 'error', message: '只有教室端可以返回 answer' });
    return;
  }

  // viewer.* 仅允许大屏端发送
  if (VIEWER_ONLY_MESSAGE_TYPES.has(message.type) && binding.role !== 'viewer') {
    sendJson(socket, { type: 'error', message: '只有教室端可以发送该消息' });
    return;
  }

  if (message.type === 'teacher.pointer') {
    if (!['courseware', 'board'].includes(message.target) || typeof message.visible !== 'boolean' ||
        !Number.isInteger(message.page) || message.page < 0) return;
    const payload = { type: message.type, target: message.target, page: message.page, visible: message.visible };
    if (message.target === 'courseware') {
      const open = roomManager.rooms.get(binding.code)?.presentation.open;
      if (!open || typeof message.url !== 'string') return;
      try { if (new URL(message.url, 'http://local').pathname !== new URL(open.url, 'http://local').pathname) return; }
      catch { return; }
      payload.url = open.url;
    }
    if (message.visible) {
      const limit = message.target === 'board' ? 1e6 : 1;
      if (![message.x, message.y, message.radius].every(Number.isFinite) ||
          Math.abs(message.x) > limit || Math.abs(message.y) > limit ||
          message.radius <= 0 || message.radius > 1 ||
          (message.target === 'courseware' && (message.x < 0 || message.y < 0))) return;
      Object.assign(payload, { x: message.x, y: message.y, radius: message.radius });
    }
    // A hover is transient: bypass the file-note journal and recovery snapshot queue.
    // The relay keeps only the newest position inside a 16ms window, so a stalled
    // link cannot replay stale dots after it recovers.
    roomManager.forwardHoverLatest(socket, payload);
    return;
  }

  if (message.type.startsWith('student.selection.')) {
    if (typeof message.requestId !== 'string' || !/^[a-zA-Z0-9-]{0,64}$/.test(message.requestId)) return;
    const payload = { type: message.type, requestId: message.requestId };
    if (message.type !== 'student.selection.get') {
      if (typeof message.classId !== 'string' || !/^[a-zA-Z0-9-]{0,64}$/.test(message.classId) ||
          !['name', 'number'].includes(message.mode) || !Number.isInteger(message.count) || message.count < 1 || message.count > 80) {
        sendJson(socket, { type: 'error', message: '无效的班级设置' });
        return;
      }
      Object.assign(payload, { classId: message.classId, mode: message.mode, count: message.count });
    }
    if (message.type === 'student.selection.state') {
      payload.confirmed = message.confirmed === true;
      payload.error = String(message.error || '').slice(0, 160);
    }
    if (!(await roomManager.forward(socket, payload)) && binding.role === 'teacher') {
      sendJson(socket, { type: 'student.selection.state', requestId: message.requestId, classId: '', mode: 'name', count: 50,
        confirmed: false, error: '大屏暂时未连接，请恢复连接后重试' });
    }
    return;
  }

  if (message.type === 'viewer.courseware.viewport') {
    const width = Number(message.width);
    const height = Number(message.height);
    const page = Number(message.page);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width > 100000 || height > 100000) {
      return;
    }
    const { left, top, right, bottom, url, presentationRevision } = message;
    if (![left, top, right, bottom].every(v => Number.isFinite(v) && v >= 0 && v <= 1) ||
        right <= left || bottom <= top || typeof url !== 'string' || url.length > 4096 ||
        !Number.isInteger(page) || page < 1 || !Number.isInteger(presentationRevision)) return;
    const imageView = message.imageView;
    message = { type: message.type, width, height, page, left, top, right, bottom, url, presentationRevision };
    if (imageView && Number.isFinite(imageView.scale) && imageView.scale >= 1 && imageView.scale <= 8 &&
        [imageView.centerX, imageView.centerY].every(v => Number.isFinite(v) && v >= 0 && v <= 1) &&
        [0, 90, 180, 270].includes(imageView.rotation)) {
      message.imageView = {scale:imageView.scale,centerX:imageView.centerX,centerY:imageView.centerY,rotation:imageView.rotation};
    }
  }

  if (message.type === 'student.roll' || message.type === 'student.roll.result') {
    if (typeof message.requestId !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(message.requestId)) {
      sendJson(socket, { type: 'error', message: '无效的抽学生请求' });
      return;
    }
    const payload = { type: message.type, requestId: message.requestId };
    if (message.type === 'student.roll.result') {
      if (!['started', 'done', 'busy', 'needs-setup', 'error'].includes(message.status)) return;
      payload.status = message.status;
      payload.message = String(message.message || '').slice(0, 160);
    }
    if (!(await roomManager.forward(socket, payload)) && binding.role === 'teacher') {
      sendJson(socket, { type: 'student.roll.result', requestId: message.requestId,
        status: 'error', message: '大屏暂时未连接，请稍后重试' });
    }
    return;
  }

  if (['courseware.embedded-video', 'viewer.embedded-video'].includes(message.type)) {
    const room = roomManager.rooms.get(binding.code);
    const allowedActions = ['open', 'close', 'play', 'pause', 'back', 'forward', 'seek', 'volume', 'state'];
    if (!room?.presentation.open || typeof message.url !== 'string' ||
        !allowedActions.includes(message.action) ||
        (message.action !== 'close' && (!Number.isInteger(message.index) || message.index < 0 || message.index > 199))) return;
    try { if (new URL(message.url, 'http://local').pathname !== new URL(room.presentation.open.url, 'http://local').pathname) return; }
    catch { return; }
    const cleaned = { type: message.type, action: message.action, url: room.presentation.open.url, index: message.index };
    if (message.position != null && message.position !== '' && Number.isFinite(Number(message.position))) {
      cleaned.position = Math.max(0, Math.min(86400, Number(message.position)));
    }
    if (message.duration != null && message.duration !== '' && Number.isFinite(Number(message.duration))) {
      cleaned.duration = Math.max(0, Math.min(86400, Number(message.duration)));
    }
    if (typeof message.paused === 'boolean') cleaned.paused = message.paused;
    if (message.volume != null && message.volume !== '' && Number.isFinite(Number(message.volume))) {
      cleaned.volume = Math.max(0, Math.min(1, Number(message.volume)));
    }
    if (typeof message.muted === 'boolean') cleaned.muted = message.muted;
    message = cleaned;
  }

  if (message.type === 'board.control' || message.type === 'viewer.board.sync') {
    message = cleanBoardMessage(message);
    if (!message) return;
  }

  // Infinite board coordinates retain positions beyond the initial page.
  if (message.type === 'board.annotation') {
    const action = message.action;
    if (!['begin', 'points', 'straight', 'end', 'undo', 'clear'].includes(action)) return;
    const payload = { type: 'board.annotation', action, strokeId: String(message.strokeId || '').slice(0, 64) };
    if (Number.isInteger(message.page) && message.page >= 0) payload.page = message.page;
    if (action === 'undo' || action === 'clear') {
      message = payload;
    } else {
      const points = Array.isArray(message.points) ? message.points.slice(0, 512) : [];
      const cleaned = points
        .map(p => ({ x: Number(p?.x), y: Number(p?.y), t: Number(p?.t) || 0, p: Number(p?.p) || 0.5 }))
        .filter(p => Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) <= 1e6 && Math.abs(p.y) <= 1e6);
      if ((action === 'begin' || action === 'straight') && cleaned.length === 0) return;
      payload.points = cleaned;
      payload.color = /^#[0-9a-fA-F]{6}$/.test(String(message.color)) ? message.color : '#D00000';
      payload.width = Math.min(0.2, Math.max(0.0005, Number(message.width) || 0.006));
      if (Number.isFinite(message.aspect) && message.aspect >= 0.25 && message.aspect <= 4) payload.aspect = message.aspect;
      payload.isEraser = message.isEraser === true;
      payload.mode = ['solid', 'calligraphy', 'dashed', 'dashdot', 'highlighter'].includes(message.mode) ? message.mode : 'solid';
      payload.lineMode = message.lineMode === true;
      message = payload;
    }
  }

  // 黑板/白板开关：只透传两个字段，避免任意字段进入大屏。
  if (message.type === 'blackboard.state' || message.type === 'viewer.blackboard.state') {
    message = {
      type: message.type,
      active: message.active === true,
      background: message.background === 'light' ? 'light' : 'dark'
    };
  }

  // 大屏画面适配：只接受两个合法取值，避免把任意字段透传给大屏。
  if (message.type === 'teacher.video-fit') {
    message = { type: 'teacher.video-fit', mode: message.mode === 'stretch' ? 'stretch' : 'fit' };
  }

  // 先同步转发消息，确保课件立即打开
  let directUser = null;
  if (message.type === 'viewer.courseware.open') {
    directUser = await options.verifyTeacherToken?.(message.token);
    const { token, ...safeMessage } = message;
    message = safeMessage;
  }
  await roomManager.forward(socket, message, directUser);

  // 异步查找原始文件下载地址，通过 courseware.original 消息发送
  if (message.type === 'courseware.open' && typeof message.url === 'string') {
    sendOriginalUrl(socket, message, roomManager, options);
  }
}

async function sendOriginalUrl(socket, message, roomManager, options) {
  if (typeof options.readCoursewareIndex !== 'function') {
    return;
  }
  try {
    const items = await options.readCoursewareIndex();
    const connUrl = message.url;

    // 匹配 PDF / ZIP 文件
    const pdfMatch = connUrl.match(/\/([a-f0-9-]+)\.pdf$/i);
    const zipMatch = connUrl.match(/\/([a-f0-9-]+)\.zip$/i);
    const match = pdfMatch || zipMatch;
    if (!match) {
      return;
    }
    const id = match[1];
    const item = items.find((c) => c.id === id);

    // ZIP 文件：直接用 url 作为下载链接
    if (zipMatch) {
      roomManager.forward(socket, {
        type: 'courseware.original',
        id,
        originalUrl: item?.url || connUrl
      });
      return;
    }

    // PDF 课件：发送原始文件链接
    if (item?.originalUrl && item.originalUrl !== item.url) {
      roomManager.forward(socket, {
        type: 'courseware.original',
        id,
        originalUrl: item.originalUrl
      });
    }
  } catch (error) {
    // 静默失败，不影响主流程
  }
}

function parseJson(rawMessage) {
  try {
    return JSON.parse(rawMessage.toString());
  } catch (error) {
    return null;
  }
}

module.exports = setupWebSocket;
