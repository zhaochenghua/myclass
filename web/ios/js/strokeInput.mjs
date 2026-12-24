// 可靠的 iOS 书写输入层（Apple Pencil / 手指 / 鼠标通用）。
//
// 为什么同时处理 touch 与 pointer：
//   * iPadOS Safari 存在 Apple Pencil 快速连点时丢失 pointerdown/pointerup 的已知问题，
//     但对应的 touchstart/touchend 仍会到达；只监听 pointer 会出现“隔一笔丢一笔”。
//   * WebKit 上 pointer 与 touch 可能都不可靠地缺一部分，因此同一笔以先到者起笔、
//     后到者接管/补齐，并做短时间窗口去重，确保两种通道都能把笔迹送到画板。
//   * pen 永远优先：笔落下时结束掌托/手指占位；笔悬停、书写和刚抬笔时忽略掌托触点。
//   * 不以 lostpointercapture 作为抬笔；移动/抬起/取消由 window 冒泡阶段兜底，
//     画布外松手也能正常收笔，且不抢在画布捕获阶段的笔侧键监听之前消费事件。
//   * 页面失焦、切后台自动收尾，避免残留活动触点锁死后续书写。

const STYLUS_GUARD_MS = 500;
const SAME_CONTACT_MS = 25;
const SAME_CONTACT_DIST = 15;
const HANDOFF_MS = 180;
const HANDOFF_DIST = 80;

let stylusActiveUntil = 0;
let lastInputDevice = '';
let lastInputAt = 0;

/** 手写笔是否仍在书写或刚抬笔的屏蔽期内 */
export function stylusBusy() {
  return performance.now() < stylusActiveUntil;
}

function markStylus() {
  stylusActiveUntil = performance.now() + STYLUS_GUARD_MS;
  lastInputDevice = 'pen';
  lastInputAt = performance.now();
}

/** 刷新手写笔活跃时间（含悬停、落笔、移动、抬笔） */
export function notePenEvent(event) {
  if (!event) return;
  if (event.pointerType === 'pen' || event.touchType === 'stylus') markStylus();
}

/** 刷新普通鼠标活跃时间；最后活动的设备决定滚轮归属（Wacom 侧键 vs 鼠标滚轮） */
export function noteMouseEvent(event) {
  if (!event || event.pointerType !== 'mouse') return;
  lastInputDevice = 'mouse';
  lastInputAt = performance.now();
}

/** 滚轮是否来自 Wacom 笔身键（笔仍在感应区且鼠标未接管） */
export function isStylusWheel() {
  return lastInputDevice === 'pen' && performance.now() - lastInputAt < 1200;
}

if (typeof window !== 'undefined') {
  for (const type of ['pointermove', 'pointerdown']) {
    window.addEventListener(type, noteMouseEvent, { capture: true, passive: true });
  }
}

function isFinitePoint(event) {
  return (
    event &&
    Number.isFinite(event.clientX) &&
    Number.isFinite(event.clientY) &&
    event.pointerId !== undefined
  );
}

function isFiniteTouch(touch) {
  return (
    touch &&
    Number.isFinite(touch.clientX) &&
    Number.isFinite(touch.clientY) &&
    touch.identifier !== undefined
  );
}

function touchKind(touch) {
  return touch && touch.touchType === 'stylus' ? 'pen' : 'touch';
}

function touchPayload(event, touch, type, fallbackPressure = 0) {
  const force = Number(touch.force);
  const known = Number.isFinite(force) && force > 0;
  const fallback = Number.isFinite(fallbackPressure) && fallbackPressure > 0 ? fallbackPressure : 0.5;
  return {
    pointerType: type,
    pointerId: touch.identifier,
    touchId: touch.identifier,
    clientX: touch.clientX,
    clientY: touch.clientY,
    pressure: known ? Math.min(1, force) : fallback,
    hasPressure: known,
    timeStamp: event.timeStamp,
    cancelable: event.cancelable,
    source: 'touch',
    preventDefault() {
      if (event.cancelable) event.preventDefault();
    }
  };
}

function near(a, b, limit) {
  const bx = Number.isFinite(b.x) ? b.x : b.clientX;
  const by = Number.isFinite(b.y) ? b.y : b.clientY;
  return Math.hypot(a.x - bx, a.y - by) <= limit;
}

/**
 * 绑定单画笔输入。
 * handlers:
 *   onStart(event, pointerType) => boolean  返回 false 表示不接收（如未开启画笔或落点在内容外）
 *   onMove(event)   活动触点移动
 *   onEnd(event, { cancelled, pointerType }) 活动触点抬起 / 取消 / 失焦
 *   onHover(event)  手写笔未接触时的悬停
 *   onLeave(event)  手写笔离开画布
 * 返回 { reset() } 供画板外部主动结束当前输入时清理状态。
 */
export function bindStrokePointerInput(canvas, handlers = {}) {
  const doc = canvas.ownerDocument || document;
  const win = doc.defaultView || window;
  // active: 同一时间只跟踪一个书写触点，可来自 pointer 或 touch 任一通道
  let active = null;
  let lastPointerEnd = null;
  let lastTouchEnd = null;
  const now = () => performance.now();

  const releaseCapture = (pointerId) => {
    if (pointerId === null || pointerId === undefined) return;
    try {
      if (canvas.hasPointerCapture?.(pointerId)) canvas.releasePointerCapture(pointerId);
    } catch {
      /* 某些浏览器不支持捕获，忽略 */
    }
  };

  const startActive = (source, type, payload, ids = {}) => {
    if (handlers.onStart?.(payload, type) === false) return false;
    active = {
      source,
      type,
      pointerId: ids.pointerId ?? null,
      touchId: ids.touchId ?? null,
      startedAt: now(),
      lastEventAt: now(),
      startX: payload.clientX,
      startY: payload.clientY,
      lastX: payload.clientX,
      lastY: payload.clientY,
      pointerPressure: source === 'pointer' && type === 'pen' && Number.isFinite(payload.pressure) && payload.pressure > 0
        ? payload.pressure
        : null
    };
    return true;
  };

  const touchPosition = (payload) => {
    if (!active) return;
    active.lastEventAt = now();
    active.lastX = payload.clientX;
    active.lastY = payload.clientY;
  };

  const endActive = (event, cancelled) => {
    if (!active) return;
    const current = active;
    active = null;
    if (current.source === 'pointer') releaseCapture(current.pointerId);
    const x = event && Number.isFinite(event.clientX) ? event.clientX : current.lastX;
    const y = event && Number.isFinite(event.clientY) ? event.clientY : current.lastY;
    const ended = { type: current.type, at: now(), x, y };
    if (current.source === 'pointer') lastPointerEnd = ended;
    else lastTouchEnd = ended;
    handlers.onEnd?.(event, {
      cancelled: Boolean(cancelled),
      pointerId: current.pointerId ?? current.touchId,
      pointerType: current.type
    });
  };

  const isOverCanvas = (event) => {
    if (!event || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return false;
    const rect = canvas.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    return event.clientX >= rect.left && event.clientX <= rect.right &&
      event.clientY >= rect.top && event.clientY <= rect.bottom;
  };

  const recentEnd = (record, type, payload, windowMs = SAME_CONTACT_MS) => {
    if (!record || record.type !== type) return false;
    if (now() - record.at > windowMs) return false;
    return near(record, payload, SAME_CONTACT_DIST);
  };

  const sameActiveContact = (payload, type, windowMs = SAME_CONTACT_MS) => {
    if (!active || active.type !== type) return false;
    if (now() - active.lastEventAt > windowMs) return false;
    return near({ x: active.lastX, y: active.lastY }, payload, SAME_CONTACT_DIST);
  };

  const handoffPointerToTouch = (payload, type, touchId) => {
    if (!active || active.source !== 'pointer' || active.type !== type) return false;
    if (now() - active.lastEventAt > HANDOFF_MS) return false;
    if (!near({ x: active.lastX, y: active.lastY }, payload, HANDOFF_DIST)) return false;
    releaseCapture(active.pointerId);
    active = {
      ...active,
      source: 'touch',
      pointerId: null,
      touchId,
      lastEventAt: now(),
      lastX: payload.clientX,
      lastY: payload.clientY
    };
    return true;
  };

  const onPointerDown = (event) => {
    if (!isFinitePoint(event)) return;
    notePenEvent(event);
    const type = event.pointerType || 'mouse';
    if ((type === 'mouse' || type === 'pen') && event.button > 0) return;
    if (type === 'mouse') {
      if (active) return;
      if (!startActive('pointer', 'mouse', event, { pointerId: event.pointerId })) return;
      if (event.cancelable) event.preventDefault();
      try { canvas.setPointerCapture?.(event.pointerId); } catch {}
      return;
    }
    if (active) {
      if (active.source === 'touch') {
        // touchstart 先到，随后同一触点的 pointerdown 是兼容重复事件；
        // 顺带取 pointer 的压力，作为 touch.force 不可用时的后备
        if (active.type === type && sameActiveContact(event, type)) {
          if (type === 'pen' && Number.isFinite(event.pressure) && event.pressure > 0) active.pointerPressure = event.pressure;
          return;
        }
        if (type === 'pen') endActive(event, true);
        else return;
      } else {
        // 已有活动指针：新笔落笔接管；其它附加触点忽略，交给手势层
        if (type === 'pen' && active.type === 'pen') endActive(event, true);
        else if (type === 'pen' && active.type !== 'pen') endActive(event, true);
        else return;
      }
    }
    if (type === 'touch' && stylusBusy()) return;
    if (recentEnd(lastTouchEnd, type, event)) return;
    if (!startActive('pointer', type, event, { pointerId: event.pointerId })) return;
    if (event.cancelable) event.preventDefault();
    try { canvas.setPointerCapture?.(event.pointerId); } catch {}
  };

  const onPointerMove = (event) => {
    notePenEvent(event);
    if (!active) {
      if (event.pointerType === 'pen') {
        if (isOverCanvas(event)) handlers.onHover?.(event);
        else handlers.onLeave?.(event);
      }
      return;
    }
    if (active.source === 'touch') {
      if (active.type === 'pen' && Number.isFinite(event.pressure) && event.pressure > 0) {
        active.pointerPressure = event.pressure;
      }
      return;
    }
    if (event.pointerId !== active.pointerId || !isFinitePoint(event)) return;
    if (event.cancelable) event.preventDefault();
    active.lastEventAt = now();
    active.lastX = event.clientX;
    active.lastY = event.clientY;
    if (active.type === 'pen' && Number.isFinite(event.pressure) && event.pressure > 0) active.pointerPressure = event.pressure;
    handlers.onMove?.(event);
  };

  const onPointerEnd = (event) => {
    notePenEvent(event);
    if (!active) {
      if (event.pointerType === 'pen' && (event.type === 'pointerup' || event.type === 'pointercancel')) {
        handlers.onPenUp?.(event);
      }
      return;
    }
    if (active.source !== 'pointer' || event.pointerId !== active.pointerId) return;
    if (event.cancelable) event.preventDefault();
    endActive(event, event.type === 'pointercancel');
  };

  const onTouchStart = (event) => {
    // 阻止 Safari 把快速连点/滑动当作页面手势，也是规避 Scribble 吞指针事件的关键
    if (event.cancelable) event.preventDefault();
    const changed = Array.from(event.changedTouches || []);
    if (!changed.length) return;
    const stylus = changed.find(touch => touchKind(touch) === 'pen' && isFiniteTouch(touch));
    if (stylus) {
      markStylus();
      handleTouchStart(event, stylus, 'pen');
      return;
    }
    const touch = changed.find(isFiniteTouch);
    if (!touch) return;
    // 多根手指同时落下属于缩放手势；笔正在用/刚抬笔时视为掌托
    if ((event.touches?.length || 0) > 1) return;
    if (stylusBusy()) return;
    handleTouchStart(event, touch, 'touch');
  };

  const handleTouchStart = (event, touch, type) => {
    const payload = touchPayload(event, touch, type);
    if (active) {
      if (active.source === 'pointer') {
        if (handoffPointerToTouch(payload, type, touch.identifier)) return;
        if (type === 'pen') endActive(payload, true);
        else return;
      } else {
        if (active.type === 'pen' && type === 'pen') {
          if (active.touchId === touch.identifier) return;
          endActive(payload, true);
        } else if (type === 'pen' && active.type !== 'pen') {
          endActive(payload, true);
        } else {
          return;
        }
      }
    }
    if (active) return;
    if (type !== 'pen') {
      if ((event.touches?.length || 0) > 1) return;
      if (stylusBusy()) return;
    }
    if (recentEnd(lastPointerEnd, type, payload)) return;
    if (!startActive('touch', type, payload, { touchId: touch.identifier })) return;
  };

  const onTouchMove = (event) => {
    if (event.cancelable) event.preventDefault();
    if (!active) return;
    const changed = Array.from(event.changedTouches || []);
    if (!changed.length) return;
    if (active.source === 'pointer') {
      if (active.type === 'mouse') return;
      const touch = changed.find(item => touchKind(item) === active.type && isFiniteTouch(item));
      if (!touch) return;
      const payload = touchPayload(event, touch, active.type, active.pointerPressure || 0);
      if (!handoffPointerToTouch(payload, active.type, touch.identifier)) return;
      if (active.type === 'pen') markStylus();
      touchPosition(payload);
      handlers.onMove?.(payload);
      return;
    }
    const touch = changed.find(item => item.identifier === active.touchId && isFiniteTouch(item));
    if (!touch) return;
    const type = active.type;
    const payload = touchPayload(event, touch, type, active.pointerPressure || 0);
    if (type === 'pen' || touch.touchType === 'stylus') markStylus();
    touchPosition(payload);
    handlers.onMove?.(payload);
  };

  const onTouchEnd = (event) => {
    if (event.cancelable) event.preventDefault();
    if (!active) return;
    const changed = Array.from(event.changedTouches || []);
    if (active.source === 'touch') {
      const touch = changed.find(item => item.identifier === active.touchId && isFiniteTouch(item));
      if (!touch) return;
      const type = active.type;
      const payload = touchPayload(event, touch, type, active.pointerPressure || 0);
      if (type === 'pen' || touch.touchType === 'stylus') markStylus();
      endActive(payload, event.type === 'touchcancel');
      return;
    }
    if (active.source === 'pointer' && active.type !== 'mouse') {
      const touch = changed.find(item => touchKind(item) === active.type && isFiniteTouch(item));
      if (!touch) return;
      const payload = touchPayload(event, touch, active.type, active.pointerPressure || 0);
      if (!handoffPointerToTouch(payload, active.type, touch.identifier)) return;
      // 当前 pointer 抬笔丢失时，用同一触点的 touchend 收笔
      if (active.type === 'pen') markStylus();
      endActive(payload, event.type === 'touchcancel');
    }
  };

  const onPageInterrupted = (event) => {
    if (active) endActive(event, true);
  };

  canvas.addEventListener('pointerdown', onPointerDown, { passive: false });
  // 冒泡阶段兜底：即使指针捕获丢失、手指划出画布或滑动到工具栏，也能继续收到移动与收笔；
  // 同时不抢在画布捕获阶段的笔侧键监听之前处理事件
  win.addEventListener('pointermove', onPointerMove, { passive: false });
  win.addEventListener('pointerup', onPointerEnd, { passive: false });
  win.addEventListener('pointercancel', onPointerEnd, { passive: false });
  // touch 通道用于覆盖 iPadOS Safari 快速连点丢失 pointer 事件的问题
  canvas.addEventListener('touchstart', onTouchStart, { passive: false });
  canvas.addEventListener('touchmove', onTouchMove, { passive: false });
  canvas.addEventListener('touchend', onTouchEnd, { passive: false });
  canvas.addEventListener('touchcancel', onTouchEnd, { passive: false });
  win.addEventListener('blur', onPageInterrupted);
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'hidden') onPageInterrupted();
  });
  canvas.addEventListener('pointerleave', (event) => {
    if (!active && event.pointerType !== 'touch') handlers.onLeave?.(event);
  });

  return {
    /** 画板主动结束当前笔画 / 切换模式时清理输入占用，不回调 onEnd */
    reset() {
      if (!active) return;
      const current = active;
      active = null;
      if (current.source === 'pointer') releaseCapture(current.pointerId);
    }
  };
}
