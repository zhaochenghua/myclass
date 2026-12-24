const crypto = require('crypto');
const { PresentationState } = require('./presentationState');
const { normalizeAnnotation } = require('./annotationStore');

const SOCKET_OPEN = 1;
const DEFAULT_ROOM_TTL_MS = 2 * 60 * 60 * 1000;
// 手写笔悬停只关心“最新位置”：手机端约每 16ms 发一帧，网络卡顿时 TCP 会把积压的
// 旧坐标在恢复后一次性送到。中转时按这个间隔合并，只转最新一条，旧点直接丢弃，
// 免得大屏把一段滞后的轨迹重新补放一遍。
const HOVER_MIN_INTERVAL_MS = 16;
// 教室端（大屏）断开后房间的保留宽限期。
// 这段时间内大屏重连（携带原连接码）会复用同一个房间和连接码，教师端无感知，
// 从而避免网络抖动 / 页面刷新导致大屏连接码变化、教师反复重连。
const DEFAULT_VIEWER_GRACE_MS = 5 * 60 * 1000;

function isOpen(socket) {
  return socket && socket.readyState === SOCKET_OPEN;
}

function sendJson(socket, payload) {
  if (!isOpen(socket)) {
    return false;
  }
  socket.send(JSON.stringify(payload));
  return true;
}

function sameCoursewarePath(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try {
    return new URL(String(a), 'http://local').pathname === new URL(String(b), 'http://local').pathname;
  } catch {
    return false;
  }
}

class RoomManager {
  constructor(options = {}) {
    this.roomTtlMs = options.roomTtlMs || DEFAULT_ROOM_TTL_MS;
    this.viewerGraceMs = options.viewerGraceMs || DEFAULT_VIEWER_GRACE_MS;
    this.savePlayback = options.savePlayback;
    this.fileNotes = options.fileNotes;
    this.recordUsage = options.recordUsage;
    this.onLessonEnd = options.onLessonEnd;
    this.rooms = new Map();
    this.socketIndex = new Map();
  }

  /**
   * 教室端加入课堂。requestedCode 为断线重连时带回的原连接码，
   * 命中处于宽限期的房间则复用原码（返回 resumed=true），否则新建房间。
   */
  createRoom(viewerSocket, requestedCode = null, recoveryKey = null) {
    const resumed = this.#resumeRoom(viewerSocket, requestedCode, recoveryKey);
    if (resumed) {
      return resumed;
    }

    const now = Date.now();
    const code = this.#createUniqueCode();
    const room = {
      code,
      recoveryKey: crypto.randomBytes(24).toString('hex'),
      entryKey: crypto.randomBytes(24).toString('hex'),
      guestIds: [],
      viewerSocket,
      teacherSocket: null,
      teacherInfo: null,
      // 当前课堂确认的任教班级；空字符串表示“不选择班级”，沿用通用进度。
      classId: '',
      presentation: new PresentationState(),
      presentationRevision: 0,
      createdAt: now,
      expiresAt: now + this.roomTtlMs,
      disconnectedAt: null,
      graceTimer: null
    };

    this.rooms.set(code, room);
    this.socketIndex.set(viewerSocket, { code, role: 'viewer' });

    return { room, resumed: false };
  }

  #resumeRoom(viewerSocket, requestedCode, recoveryKey) {
    if (!requestedCode) {
      return null;
    }

    const code = String(requestedCode).trim();
    if (!/^\d{4}$/.test(code)) {
      return null;
    }

    const room = this.rooms.get(code);
    // 仅接管“大屏已断开且处于宽限期”的房间，防止在线的大屏被他人抢占。
    if (!room || this.#isExpired(room)) {
      return null;
    }
    // Only the same browser tab may replace a half-open connection immediately.
    if (room.viewerSocket) {
      if (!recoveryKey || recoveryKey !== room.recoveryKey) return null;
      const previous = room.viewerSocket;
      this.socketIndex.delete(previous);
      previous.close(4000, 'viewer reconnected');
    } else if (!room.disconnectedAt) return null;

    clearTimeout(room.graceTimer);
    room.graceTimer = null;
    room.disconnectedAt = null;
    room.viewerSocket = viewerSocket;
    room.expiresAt = Date.now() + this.roomTtlMs;
    this.socketIndex.set(viewerSocket, { code, role: 'viewer' });

    return { room, resumed: true };
  }

  restoreViewer(room, { freshPage = false } = {}) {
    // A deliberate new page with no phone connected starts at the home screen.
    // Keep the room/code, but do not carry the previous teacher's lesson forward.
    // Automatic network recovery still preserves an offline teacher's lesson.
    if (freshPage && !isOpen(room.teacherSocket)) {
      this.#retireGuests(room);
      room.presentation.reset();
      room.presentationRevision++;
      room.teacherInfo = null;
      room.classId = '';
    }
    if (isOpen(room.teacherSocket)) {
      sendJson(room.viewerSocket, { type: 'teacher.online', ...room.teacherInfo });
    }
    if (room.viewerSocket?.supportsRecovery) {
      sendJson(room.viewerSocket, { type: 'room.snapshot', presentation: room.presentation.snapshot(), presentationRevision: room.presentationRevision });
    }
    sendJson(room.teacherSocket, { type: 'viewer.online', message: '教室端已恢复连接' });
  }

  joinAsTeacher(code, teacherSocket, teacherInfo = null) {
    const room = this.rooms.get(code);
    if (!room || this.#isExpired(room)) {
      if (room) {
        this.#closeRoom(room, 'room.expired', '连接码已过期');
      }
      return { ok: false, reason: '连接码错误' };
    }

    // 当前版本一个课堂只允许一个教师设备，新设备会替换旧设备。
    if (isOpen(room.teacherSocket) && room.teacherSocket !== teacherSocket) {
      sendJson(room.teacherSocket, {
        type: 'teacher.kicked',
        message: '已有新设备连接，本设备已下线'
      });
      room.teacherSocket.close(4002, 'teacher replaced');
      this.socketIndex.delete(room.teacherSocket);
    }

    if (room.teacherInfo?.username !== teacherInfo?.username) {
      this.#retireGuests(room, teacherInfo?.id);
      room.presentation.reset();
      room.classId = '';
    }
    room.teacherSocket = teacherSocket;
    room.teacherInfo = teacherInfo ? { id: teacherInfo.id, username: teacherInfo.username, token: teacherInfo.token,
      temporary: teacherInfo.temporary === true,
      supportsStudentSelection: teacherInfo.supportsStudentSelection === true } : null;
    this.socketIndex.set(teacherSocket, { code, role: 'teacher' });

    // 通知大屏端教师上线，携带用户信息用于同步登录
    const onlineMsg = { type: 'teacher.online' };
    if (teacherInfo) {
      onlineMsg.username = teacherInfo.username;
      onlineMsg.token = teacherInfo.token;
      onlineMsg.temporary = teacherInfo.temporary === true;
      onlineMsg.supportsStudentSelection = teacherInfo.supportsStudentSelection === true;
    }
    sendJson(room.viewerSocket, onlineMsg);
    sendJson(teacherSocket, { type: isOpen(room.viewerSocket) ? 'viewer.online' : 'viewer.reconnecting' });

    this.#recordUsage(teacherInfo, 'connections');

    return { ok: true, room };
  }

  endLesson(socket) {
    const binding = this.getBinding(socket);
    const room = binding && this.rooms.get(binding.code);
    if (!room) return false;
    const teacher = room.teacherSocket;
    this.socketIndex.delete(teacher);
    room.teacherSocket = null;
    room.teacherInfo = null;
    room.notesUserId = null;
    room.classId = '';
    room.presentation.reset();
    room.presentationRevision++;
    room.entryKey = crypto.randomBytes(24).toString('hex');
    this.#retireGuests(room);
    sendJson(teacher, { type: 'lesson.ended', message: '已下课，临时账户已失效，正在清除资料' });
    sendJson(room.viewerSocket, { type: 'lesson.ended', entryKey: room.entryKey, message: '已下课，等待下一次连接' });
    if (isOpen(teacher)) teacher.close(4000, 'lesson ended');
    return true;
  }

  #retireGuests(room, keepId) {
    const ids = room.guestIds.filter(id => id !== keepId);
    room.guestIds = room.guestIds.filter(id => id === keepId);
    if (ids.length) {
      Promise.resolve(this.onLessonEnd?.(ids, room.operations))
        .catch(error => console.error('Temporary account cleanup failed:', error.message));
    }
  }

  forward(senderSocket, payload, directUser = null) {
    if (!this.fileNotes) return this.forwardNow(senderSocket, payload);
    const binding = this.socketIndex.get(senderSocket);
    const room = binding && this.rooms.get(binding.code);
    if (!room) return Promise.resolve(false);
    const pending = (room.operations || Promise.resolve()).then(async () => {
      if (this.socketIndex.get(senderSocket) !== binding) return false;
      const opening = ['courseware.open', 'viewer.courseware.open'].includes(payload.type);
      const annotating = ['courseware.annotation', 'viewer.annotation'].includes(payload.type);
      let notes = null;
      if (opening) {
        const userId = binding.role === 'teacher' ? room.teacherInfo?.id : directUser?.id;
        notes = await this.fileNotes(userId, payload.url);
        room.notesUserId = notes ? userId : null;
        // Prefix active stroke IDs by connection to avoid reusing v1/t1 after
        // browser reloads and to allow two classrooms to annotate one file.
      } else if (annotating && room.notesUserId && room.presentation.open) {
        if (payload.url && new URL(payload.url, 'http://local').pathname !== new URL(room.presentation.open.url, 'http://local').pathname) return false;
        const normalized = normalizeAnnotation(payload, room.presentation.page);
        senderSocket.annotationSession ||= crypto.randomUUID();
        const persisted = { ...normalized };
        if (persisted.strokeId) persisted.strokeId = senderSocket.annotationSession + ':' + persisted.strokeId;
        notes = await this.fileNotes(room.notesUserId, room.presentation.open.url, persisted, binding.role);
        payload = { ...normalized, type: payload.type };
        if (!notes) throw new Error('文件已删除或无权保存笔记');
      }
      const sent = this.forwardNow(senderSocket, payload, opening ? notes : null);
      if (opening && notes) {
        const snapshot = { type: 'annotations.snapshot', url: payload.url, presentationRevision: room.presentationRevision, ...notes };
        sendJson(room.viewerSocket, snapshot);
        sendJson(room.teacherSocket, snapshot);
      }
      if (annotating && notes) {
        // The journal is authoritative even when two classrooms share a file.
        // Do not replace a live canvas here: the sender may already be drawing
        // its next stroke. Reopening restores the complete saved document.
        sendJson(senderSocket, { type: 'annotations.saved', url: room.presentation.open.url });
      }
      return sent;
    }).catch(error => {
      console.error('File annotation operation failed:', error.message);
      sendJson(senderSocket, { type: 'error', message: '笔记保存或恢复失败，请勿关闭页面：' + error.message });
      return false;
    });
    room.operations = pending;
    return pending;
  }

  forwardNow(senderSocket, payload, savedNotes = null) {
    const binding = this.socketIndex.get(senderSocket);
    if (!binding) {
      return false;
    }

    const room = this.rooms.get(binding.code);
    if (!room) {
      return false;
    }

    const target =
      binding.role === 'teacher' ? room.viewerSocket : room.teacherSocket;
    room.expiresAt = Date.now() + this.roomTtlMs;
    if (['courseware.state', 'viewer.courseware.viewport'].includes(payload.type) && payload.presentationRevision != null &&
        payload.presentationRevision !== room.presentationRevision) return false;
    if (['courseware.open', 'courseware.page', 'courseware.navigate', 'viewer.courseware.open'].includes(payload.type)) {
      room.presentationRevision += 1;
      payload = { ...payload, presentationRevision: room.presentationRevision };
    }
    const samePresentation = payload.type === 'courseware.open' && room.presentation.open?.url === payload.url;
    room.presentation.apply(payload, binding.role);
    // The big screen is authoritative for the selected class. It reports the
    // confirmation (or "no class") through student.selection.state, so progress
    // saved below always belongs to the class actually used for this lesson.
    if (payload.type === 'student.selection.state' && binding.role === 'viewer') {
      room.classId = payload.confirmed === true && typeof payload.classId === 'string' &&
        /^[A-Za-z0-9_-]{1,64}$/.test(payload.classId) ? payload.classId : '';
    }
    if (savedNotes) {
      room.presentation.maxPoints = Infinity;
      room.presentation.strokes = [...savedNotes.strokes, ...savedNotes.active];
      room.presentation.cleared = savedNotes.cleared || {};
      room.presentation.active.clear();
      room.presentation.recount();
    }
    // Persist viewer-confirmed page AND teacher page flips (when pageCount is already known),
    // matching URLs by pathname so http/https or relative/absolute differences never drop progress.
    if (binding.role === 'viewer' && payload.type === 'courseware.state' &&
        room.teacherInfo?.id && sameCoursewarePath(room.presentation.open?.url, payload.url) && this.savePlayback) {
      Promise.resolve(this.savePlayback(room.teacherInfo.id, payload.url, payload.page, payload.pageCount, room.classId))
        .catch(error => console.error('Failed to save courseware progress:', error.message));
    } else if (binding.role === 'teacher' && payload.type === 'courseware.page' &&
        room.teacherInfo?.id && room.presentation.open?.url && room.presentation.pageCount > 0 && this.savePlayback) {
      const targetPage = Math.min(room.presentation.pageCount, Math.max(1, Math.floor(Number(payload.page) || 1)));
      Promise.resolve(this.savePlayback(room.teacherInfo.id, room.presentation.open.url, targetPage, room.presentation.pageCount, room.classId))
        .catch(error => console.error('Failed to save courseware progress:', error.message));
    }
    const sent = samePresentation && room.viewerSocket?.supportsRecovery
      ? sendJson(target, { type: 'room.snapshot', presentation: room.presentation.snapshot(), presentationRevision: room.presentationRevision })
      : sendJson(target, payload);
    if (sent) {
      if (['courseware.open', 'viewer.courseware.open'].includes(payload.type) && typeof payload.url === 'string' && payload.url) {
        this.#recordUsage(room.teacherInfo, 'presentations');
      } else if (payload.type === 'webrtc.offer' && binding.role === 'teacher') {
        this.#recordUsage(room.teacherInfo, 'realtime');
      } else if (payload.type === 'student.roll.result' && binding.role === 'viewer' && payload.status === 'done') {
        this.#recordUsage(room.teacherInfo, 'rolls', { uniqueId: `${room.recoveryKey}:${payload.requestId}` });
      }
    }
    return sent;
  }

  /**
   * 转发手写笔悬停位置，只保留最新一条。
   * 网络正常时直通（不加延迟）；一旦出现突发补包，间隔内的旧坐标会被覆盖丢弃，
   * 由定时器在窗口结束时只把最后一帧发出去。
   */
  forwardHoverLatest(senderSocket, payload) {
    const binding = this.socketIndex.get(senderSocket);
    const room = binding && this.rooms.get(binding.code);
    if (!room) return false;
    const now = Date.now();
    const wait = HOVER_MIN_INTERVAL_MS - (now - (room.hoverSentAt || 0));
    if (wait <= 0) {
      clearTimeout(room.hoverTimer);
      room.hoverTimer = null;
      room.hoverPending = null;
      room.hoverSentAt = now;
      return this.forwardNow(senderSocket, payload);
    }
    room.hoverPending = { senderSocket, payload };
    if (!room.hoverTimer) {
      room.hoverTimer = setTimeout(() => {
        room.hoverTimer = null;
        const pending = room.hoverPending;
        room.hoverPending = null;
        if (!pending) return;
        room.hoverSentAt = Date.now();
        this.forwardNow(pending.senderSocket, pending.payload);
      }, wait);
      // 悬停定时器不应该拖住进程退出
      room.hoverTimer.unref?.();
    }
    return true;
  }

  #recordUsage(user, metric, details) {    try {
      Promise.resolve(this.recordUsage?.(user, metric, details))
        .catch(error => console.error('Usage recording failed:', error.message));
    } catch (error) { console.error('Usage recording failed:', error.message); }
  }

  getBinding(socket) {
    return this.socketIndex.get(socket) || null;
  }

  removeSocket(socket) {
    const binding = this.socketIndex.get(socket);
    if (!binding) {
      return null;
    }

    const room = this.rooms.get(binding.code);
    this.socketIndex.delete(socket);

    if (!room) {
      return binding;
    }

    if (binding.role === 'viewer') {
      // 房间可能已被重连的新连接接管，此时不能再销毁房间。
      if (room.viewerSocket !== socket) {
        return binding;
      }

      // 教室端断开后先保留房间一个宽限期（教师端保持在线），
      // 大屏在此期间重连即复用原连接码；超过宽限期才真正销毁课堂。
      room.viewerSocket = null;
      room.disconnectedAt = Date.now();
      sendJson(room.teacherSocket, {
        type: 'viewer.reconnecting',
        message: '教室端已断开，正在等待自动恢复'
      });

      clearTimeout(room.graceTimer);
      room.graceTimer = setTimeout(() => {
        this.#closeRoom(room, 'viewer.disconnected', '教室端已断开，请重新输入连接码');
      }, this.viewerGraceMs);
      if (typeof room.graceTimer.unref === 'function') {
        room.graceTimer.unref();
      }
      return binding;
    }

    if (binding.role === 'teacher' && room.teacherSocket === socket) {
      room.teacherSocket = null;
      sendJson(room.viewerSocket, {
        type: 'teacher.offline',
        message: '教师设备已断开'
      });
    }

    return binding;
  }

  cleanupExpiredRooms() {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      if (isOpen(room.teacherSocket)) {
        room.expiresAt = now + this.roomTtlMs;
        continue;
      }
      if (room.expiresAt <= now) {
        this.#closeRoom(room, 'room.expired', '连接码已过期');
      }
    }
  }

  #closeRoom(room, type, message) {
    this.#retireGuests(room);
    clearTimeout(room.graceTimer);
    room.graceTimer = null;
    clearTimeout(room.hoverTimer);
    room.hoverTimer = null;
    room.hoverPending = null;

    sendJson(room.viewerSocket, { type, message });
    sendJson(room.teacherSocket, { type, message });

    if (isOpen(room.viewerSocket)) {
      room.viewerSocket.close(4004, 'room expired');
    }
    if (isOpen(room.teacherSocket)) {
      room.teacherSocket.close(4004, 'room expired');
    }

    this.socketIndex.delete(room.viewerSocket);
    this.socketIndex.delete(room.teacherSocket);
    this.rooms.delete(room.code);
  }

  #isExpired(room) {
    return room.expiresAt <= Date.now();
  }

  #createUniqueCode() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const code = String(crypto.randomInt(1000, 10000));
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    throw new Error('无法生成唯一连接码，请稍后重试');
  }
}

module.exports = {
  RoomManager,
  sendJson,
  isOpen,
  DEFAULT_ROOM_TTL_MS,
  DEFAULT_VIEWER_GRACE_MS
};
