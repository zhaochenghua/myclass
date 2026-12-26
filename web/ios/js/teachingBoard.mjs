// Temporary teaching sheet: fixed document coordinates, disposable input handlers.
import getStroke from './perfect-freehand.mjs';
import { canWrite } from './stylusInput.mjs?v=20261118';
import { layoutPoint, layoutRect } from './orientation.mjs?v=20261221-fs1';
import { notePenEvent, stylusBusy } from './strokeInput.mjs?v=20261224-wacomkeys3';

export class TeachingBoard {
  constructor({ canvas, emit, onChange, onHover = () => {}, control = () => {} }) {
    Object.assign(this, { canvas, emit, onChange, onHover, strokes: [], color: '#D00000', eraser: false, panMode: false, width: 6, zoom: 1, panX: 0, panY: 0 });
    this.pointers = new Map();
    this.stylusPointers = new Set();
    this.touchPen = null;
    this.penContact = null;
    this.penType = 'pen';
    this.straightenTimer = 0;
    this.straightenAnchor = null;
    this.hoverAnnounced = false;
    this.hoverBlockPoint = null;
    this.straightLastEmitAt = 0;
    this.control=control;this.page=0;this.ready=false;this.remoteLive=[];this.completed=[];this.pendingLocal=new Map();
    this.abort = new AbortController();
    this.ink = document.createElement('canvas');
    const doc = canvas.ownerDocument || document;
    const win = doc.defaultView || window;
    // 落笔监听在画布；移动 / 抬笔 / 取消放到 window 冒泡阶段兜底，
    // 这样指针捕获丢失或手指划出画布也能继续写、正常收笔，
    // 同时允许画布捕获阶段的笔侧键监听先消费按键事件。
    canvas.addEventListener('pointerdown', e => this.input(e), { signal: this.abort.signal });
    for (const type of ['pointermove', 'pointerup', 'pointercancel']) {
      win.addEventListener(type, e => this.input(e), { passive: false, signal: this.abort.signal });
    }
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
      canvas.addEventListener(type, e => this.touchInput(e), { passive: false, signal: this.abort.signal });
    }
    canvas.addEventListener('pointerleave', e => {
      if (e.pointerType !== 'touch') this.clearHover();
    }, { signal: this.abort.signal });
    // Wacom 上侧键默认「平移/卷动」会向浏览器发送 wheel 事件（触控板双指与鼠标滚轮同理）：
    // 直接平移无限白板画布（按住 Ctrl 时以指针为中心缩放），无需老师改 Wacom 设置。
    canvas.addEventListener('wheel', e => this.wheelInput(e), { passive: false, signal: this.abort.signal });
    const interrupt = () => {
      if (this.active) this.finish();
      this.pointers.clear();
      this.stylusPointers.clear();
      this.touchPen = null;
      this.penContact = null;
      this.navigating = false;
      this.clearHover();
    };
    win.addEventListener('blur', interrupt, { signal: this.abort.signal });
    doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'hidden') interrupt(); }, { signal: this.abort.signal });
    this.observer = new ResizeObserver(() => { if(this.viewport)this.applyViewport(this.viewport);this.draw(); });
    this.observer.observe(canvas);
  }
  geometry() {
    const r = layoutRect(this.canvas);
    const scale = Math.max(.001, Math.min(r.width / 1600, r.height / 900)) * this.zoom;
    return { r, scale, x: (r.width - 1600 * scale) / 2 + this.panX, y: (r.height - 900 * scale) / 2 + this.panY };
  }
  point(e) {
    const { r, scale, x, y } = this.geometry();
    const point = layoutPoint(e);
    return { x: (point.x-r.left-x)/scale/1600, y: (point.y-r.top-y)/scale/900, t: Math.max(0, e.timeStamp - this.start), p: e.pointerType === 'pen' && Number.isFinite(e.pressure) && e.pressure > 0 ? e.pressure : .5 };
  }
  clearStraightenHold() {
    if (this.straightenTimer) clearTimeout(this.straightenTimer);
    this.straightenTimer = 0;
    this.straightenAnchor = null;
  }
  noteTailHold(clientX, clientY) {
    const stroke = this.active;
    if (!stroke || stroke.isEraser || stroke.straightened) return;
    const anchor = this.straightenAnchor;
    if (anchor && Math.hypot(clientX - anchor.x, clientY - anchor.y) <= 6) return;
    this.straightenAnchor = { x: clientX, y: clientY };
    if (this.straightenTimer) clearTimeout(this.straightenTimer);
    this.straightenTimer = setTimeout(() => {
      this.straightenTimer = 0;
      this.straightenAnchor = null;
      this.maybeStraightenActive();
    }, 650);
  }
  maybeStraightenActive() {
    const stroke = this.active;
    if (!stroke || stroke.isEraser || stroke.straightened) return;
    const points = stroke.points;
    if (!points || points.length < 2) return;
    const g = this.geometry();
    const first = points[0], last = points[points.length - 1];
    const dx = (last.x - first.x) * 1600 * g.scale;
    const dy = (last.y - first.y) * 900 * g.scale;
    const length = Math.hypot(dx, dy);
    if (length < 36) return;
    let maxDeviation = 0;
    for (let i = 1; i < points.length - 1; i += 1) {
      const px = (points[i].x - first.x) * 1600 * g.scale;
      const py = (points[i].y - first.y) * 900 * g.scale;
      const deviation = Math.abs(dx * py - dy * px) / length;
      if (deviation > maxDeviation) maxDeviation = deviation;
    }
    if (maxDeviation > Math.max(5, length * 0.12)) return;
    this.clearStraightenHold();
    stroke.points = [first, last];
    stroke.lineMode = true;
    stroke.straightened = true;
    this.pending = [];
    this.straightLastEmitAt = performance.now();
    this.emit({ action: 'straight', strokeId: this.id, lineMode: true, points: [first, last].map(p => ({ x:p.x, y:p.y, t:p.t || 0, p:Number.isFinite(p.p) ? p.p : .5 })) });
    this.draw();
  }
  moveStraightTail(e, forceEmit = false) {
    const stroke = this.active;
    if (!stroke?.straightened) return;
    const point = this.point(e);
    const start = stroke.points[0];
    stroke.points = [start, point];
    const now = performance.now();
    if (forceEmit || now - this.straightLastEmitAt >= 60) {
      this.straightLastEmitAt = now;
      this.emit({ action: 'straight', strokeId: this.id, lineMode: true, points: [start, point].map(p => ({
        x: p.x, y: p.y, t: p.t || 0, p: Number.isFinite(p.p) ? p.p : .5
      })) });
    }
  }
  touchStrokeEvent(event, touch) {
    const force = Number(touch.force);
    const fallback = Number(this.touchPen?.pointerPressure) > 0 ? this.touchPen.pointerPressure : 0.5;
    return {
      pointerType: 'pen',
      pointerId: touch.identifier,
      touchId: touch.identifier,
      clientX: touch.clientX,
      clientY: touch.clientY,
      pressure: Number.isFinite(force) && force > 0 ? Math.min(1, force) : fallback,
      timeStamp: event.timeStamp,
      cancelable: event.cancelable,
      preventDefault() { if (event.cancelable) event.preventDefault(); }
    };
  }
  touchInput(e) {
    if (!this.ready) return;
    if (e.type === 'touchstart') {
      const changed = Array.from(e.changedTouches || []);
      const touch = changed.find(t => t.touchType === 'stylus' && Number.isFinite(t.clientX) && Number.isFinite(t.clientY));
      if (!touch) return; // 手指继续走 pointer 通道，保留多指平移/缩放
      if (this.panMode || this.editImages) return;
      e.preventDefault();
      notePenEvent(touch);
      const now = performance.now();
      if (this.touchPen) {
        if (this.touchPen.id === touch.identifier) return;
        this.finish();
        this.touchPen = null;
      }
      // 同一支笔的 pointerdown 先到：接管现有笔画，不重复起笔
      if (this.active?.pen && this.penContact &&
          now - this.penContact.lastEventAt <= 180 &&
          Math.hypot(touch.clientX - this.penContact.lastX, touch.clientY - this.penContact.lastY) <= 80) {
        const pid = this.penContact.pointerId;
        const pointerPressure = this.penContact.pressure || null;
        this.pointers.delete(pid);
        this.stylusPointers.delete(pid);
        try { if (this.canvas.hasPointerCapture?.(pid)) this.canvas.releasePointerCapture(pid); } catch {}
        this.penContact = null;
        this.navigating = false;
        this.touchPen = { id: touch.identifier, startedAt: now, lastEventAt: now, lastX: touch.clientX, lastY: touch.clientY, pointerPressure };
        return;
      }
      if (this.active) {
        if (!this.begun) { this.active = null; this.pending = []; }
        else this.finish();
      }
      for (const id of [...this.pointers.keys()]) {
        try { if (this.canvas.hasPointerCapture?.(id)) this.canvas.releasePointerCapture(id); } catch {}
      }
      this.pointers.clear();
      this.stylusPointers.clear();
      this.navigating = false;
      const payload = this.touchStrokeEvent(e, touch);
      notePenEvent(payload);
      this.start = e.timeStamp;
      this.id = `${Date.now()}-t${touch.identifier}`;
      this.active = { id:'phone:'+this.id, points: [this.point(payload)], colorHex: this.color, width: this.eraser ? 40 : this.width, isEraser: this.eraser, mode: this.eraser || this.penType === 'pen' ? 'solid' : this.penType, lineMode: false, pen: true };
      this.pending = [];
      this.sentAt = e.timeStamp;
      this.begun = false;
      this.touchPen = { id: touch.identifier, startedAt: now, lastEventAt: now, lastX: touch.clientX, lastY: touch.clientY, pointerPressure: null };
      this.setHover(payload);
      this.draw();
      return;
    }
    if (!this.touchPen) return;
    const touch = Array.from(e.changedTouches || []).find(t => t.identifier === this.touchPen.id);
    if (!touch) return;
    if (e.type === 'touchmove') {
      e.preventDefault();
      const payload = this.touchStrokeEvent(e, touch);
      notePenEvent(payload);
      this.touchPen.lastEventAt = performance.now();
      this.touchPen.lastX = touch.clientX;
      this.touchPen.lastY = touch.clientY;
      if (!this.active) return;
      this.setHover(payload);
      if (this.active.straightened) this.moveStraightTail(payload);
      else { this.append(payload); this.noteTailHold(touch.clientX, touch.clientY); }
      this.draw();
      return;
    }
    if (e.type === 'touchend' || e.type === 'touchcancel') {
      e.preventDefault();
      const payload = this.touchStrokeEvent(e, touch);
      notePenEvent(payload);
      if (e.type === 'touchend' && this.active) {
        if (this.active.straightened) this.moveStraightTail(payload, true);
        else this.append(payload);
      }
      this.finish();
      this.touchPen = null;
      if (e.type === 'touchend') this.hideHoverAfterPen(payload);
      else this.clearHover();
    }
  }
  input(e) {
    if(!this.ready)return;
    notePenEvent(e);
    if (e.pointerType === 'pen' && this.touchPen) {
      if (e.type === 'pointermove') {
        if (Number.isFinite(e.pressure) && e.pressure > 0) this.touchPen.pointerPressure = e.pressure;
        return;
      }
      if (e.type !== 'pointerdown') return;
      if (performance.now() - this.touchPen.lastEventAt <= 60 &&
          Math.hypot(e.clientX - this.touchPen.lastX, e.clientY - this.touchPen.lastY) <= 45) {
        if (Number.isFinite(e.pressure) && e.pressure > 0) this.touchPen.pointerPressure = e.pressure;
        return;
      }
      this.finish();
      this.touchPen = null;
    }
    if (e.type === 'pointermove' && !this.pointers.has(e.pointerId)) {
      if (e.pointerType === 'pen' && e.buttons === 0) {
        if (this.isOverCanvas(e)) this.setHover(e);
        else this.clearHover();
      }
      return;
    }
    const point = layoutPoint(e);
    if (e.type === 'pointerdown') {
      const isPanButton = (e.pointerType === 'mouse' || e.pointerType === 'pen') &&
        (e.button === 1 || ((e.buttons || 0) & 68) !== 0);
      if ((e.pointerType === 'mouse' || e.pointerType === 'pen') && e.button > 0 && !isPanButton) return;
      const isPen = e.pointerType === 'pen';
      if (isPen) {
        // 手写笔优先：清掉先落下的掌托 / 手指触点，立即进入书写
        if (this.active) {
          if (!this.begun) { this.active = null; this.pending = []; }
          else this.finish();
        }
        if (this.pointers.size) {
          for (const id of [...this.pointers.keys()]) {
            try { if (this.canvas.hasPointerCapture?.(id)) this.canvas.releasePointerCapture(id); } catch {}
          }
          this.pointers.clear();
          this.stylusPointers.clear();
          this.navigating = false;
        }
      } else {
        // 手写笔正在写 / 悬停 / 刚抬笔：忽略掌托与手指，不抢占活动指针
        if (this.stylusPointers.size || this.touchPen || this.active?.pen) return;
        if (e.pointerType === 'touch' && stylusBusy()) return;
      }
      e.preventDefault();
      try { this.canvas.setPointerCapture(e.pointerId); } catch {}
      this.pointers.set(e.pointerId, point);
      if (isPen) this.stylusPointers.add(e.pointerId);
      if (this.pointers.size > 1) { this.clearHover(); if (!this.begun) this.active = null; this.finish(); this.navigating = true; return; }
      this.navigating = isPanButton || this.panMode || !canWrite(e);
      if (isPen) this.setHover(e);
      else this.clearHover();
      if (this.navigating) return;
      this.start = e.timeStamp;
      this.id = `${Date.now()}-${e.pointerId}`;
      this.active = { id:'phone:'+this.id, points: [this.point(e)], colorHex: this.color, width: this.eraser ? 40 : this.width, isEraser: this.eraser, mode: this.eraser || this.penType === 'pen' ? 'solid' : this.penType, lineMode: false, pen: isPen };
      this.pending = []; this.sentAt = e.timeStamp;
      this.begun = false;
      if (isPen) this.penContact = { pointerId: e.pointerId, lastEventAt: performance.now(), lastX: e.clientX, lastY: e.clientY, pressure: Number.isFinite(e.pressure) && e.pressure > 0 ? e.pressure : null };
      this.draw();
      return;
    }
    if (e.type === 'pointermove') {
      const previous = this.pointers.get(e.pointerId);
      if (!previous) return;
      if (e.cancelable) e.preventDefault();
      if (e.pointerType === 'pen' && this.penContact?.pointerId === e.pointerId) {
        this.penContact.lastEventAt = performance.now();
        this.penContact.lastX = e.clientX;
        this.penContact.lastY = e.clientY;
        if (Number.isFinite(e.pressure) && e.pressure > 0) this.penContact.pressure = e.pressure;
      }
      if (this.navigating) {
        if (e.pointerType === 'pen') this.setHover(e);
        const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)?.[1];
        if (other) {
          const oldDistance = Math.hypot(previous.x-other.x, previous.y-other.y);
          const newDistance = Math.hypot(point.x-other.x, point.y-other.y);
          const g = this.geometry();
          const oldX = (previous.x+other.x)/2-g.r.left, oldY = (previous.y+other.y)/2-g.r.top;
          const worldX = (oldX-g.x)/g.scale, worldY = (oldY-g.y)/g.scale;
          this.zoom = Math.max(.1, Math.min(8, this.zoom * newDistance/Math.max(1,oldDistance)));
          const next = this.geometry();
          this.panX += (point.x+other.x)/2-g.r.left-next.x-worldX*next.scale;
          this.panY += (point.y+other.y)/2-g.r.top-next.y-worldY*next.scale;
        } else { this.panX += point.x-previous.x; this.panY += point.y-previous.y; }
        this.notifyViewport();
      } else if (this.active) {
        if (e.pointerType === 'pen') this.setHover(e);
        if (this.active.straightened) this.moveStraightTail(e);
        else {
          this.append(e);
          this.noteTailHold(e.clientX, e.clientY);
        }
      }
      this.pointers.set(e.pointerId, point);
    } else {
      if (!this.pointers.has(e.pointerId)) return;
      if (e.cancelable) e.preventDefault();
      if (e.pointerType === 'pen' && e.type !== 'pointercancel') this.hideHoverAfterPen(e);
      else if (e.pointerType === 'pen' || e.type === 'pointercancel') this.clearHover();
      if (e.type === 'pointerup' && this.active) {
        if (this.active.straightened) this.moveStraightTail(e, true);
        else this.append(e);
      }
      this.finish(); this.pointers.delete(e.pointerId); this.stylusPointers.delete(e.pointerId);
      if (e.pointerType === 'pen' && this.penContact?.pointerId === e.pointerId) this.penContact = null;
      if(this.navigating)this.notifyViewport();
      try { if (this.canvas.hasPointerCapture?.(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId); } catch {}
    }
    this.draw();
  }
  wheelInput(e) {
    if (!this.ready) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1;
    let dx = (Number(e.deltaX) || 0) * unit;
    let dy = (Number(e.deltaY) || 0) * unit;
    if (!dx && !dy) return;
    if (e.ctrlKey || e.metaKey) {
      const g = this.geometry();
      const pt = layoutPoint(e);
      const cx = pt.x - g.r.left;
      const cy = pt.y - g.r.top;
      const worldX = (cx - g.x) / g.scale;
      const worldY = (cy - g.y) / g.scale;
      const factor = Math.exp(-dy * 0.0025);
      this.zoom = Math.max(.1, Math.min(8, this.zoom * factor));
      const next = this.geometry();
      this.panX += cx - next.x - worldX * next.scale;
      this.panY += cy - next.y - worldY * next.scale;
    } else {
      if (e.shiftKey && !dx) { dx = dy; dy = 0; }
      this.panX -= dx;
      this.panY -= dy;
    }
    this.notifyViewport();
    this.draw();
  }
  isOverCanvas(e) {
    if (!e || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return false;
    const rect = this.canvas.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    return e.clientX >= rect.left && e.clientX <= rect.right &&
      e.clientY >= rect.top && e.clientY <= rect.bottom;
  }
  hideHoverAfterPen() {
    this.hoverBlockPoint = null;
    this.hoverBlockUntil = 0;
    if (this.hoverIdleTimer) clearTimeout(this.hoverIdleTimer);
    // 提笔后若笔尖仍在 Wacom 悬停感应区则保持稳定显示，800ms 无新悬停事件时再淡出，避免每笔之间闪烁
    this.hoverIdleTimer = setTimeout(() => {
      this.hoverIdleTimer = 0;
      this.fadeOutHover(280);
    }, 800);
  }
  cancelHoverFade() {
    if (this.hoverFadeFrame) cancelAnimationFrame(this.hoverFadeFrame);
    this.hoverFadeFrame = 0;
  }
  fadeOutHover(durationMs = 280) {
    if (this.hoverFrame) cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = 0; this.pendingHover = null;
    if (this.hoverIdleTimer) clearTimeout(this.hoverIdleTimer);
    this.hoverIdleTimer = 0;
    if (this.hoverAnnounced) {
      this.hoverAnnounced = false;
      this.onHover(null);
    }
    if (!this.hoverPoint || (this.hoverAlpha ?? 1) <= 0.01) {
      this.cancelHoverFade();
      this.hoverPoint = null;
      this.hoverAlpha = 0;
      this.draw();
      return;
    }
    this.cancelHoverFade();
    const startAlpha = this.hoverAlpha ?? 1;
    const startedAt = performance.now();
    const step = (now) => {
      const progress = Math.min(1, (now - startedAt) / durationMs);
      if (progress >= 1 || !this.hoverPoint) {
        this.hoverFadeFrame = 0;
        this.hoverPoint = null;
        this.hoverAlpha = 0;
        this.draw();
        return;
      }
      this.hoverAlpha = startAlpha * (1 - progress);
      this.draw();
      this.hoverFadeFrame = requestAnimationFrame(step);
    };
    this.hoverFadeFrame = requestAnimationFrame(step);
  }
  setHover(e) {
    const touching = (e.buttons || 0) > 0 || Boolean(this.active);
    if (!touching && this.hoverBlockPoint) {
      const moved = Math.hypot(e.clientX - this.hoverBlockPoint.x, e.clientY - this.hoverBlockPoint.y);
      const inGuard = performance.now() < (this.hoverBlockUntil || 0);
      if ((inGuard && moved < 28) || moved < 14) return;
      this.hoverBlockPoint = null;
      this.hoverBlockUntil = 0;
    }
    const { r, scale, x, y } = this.geometry();
    const point = layoutPoint(e);
    const px = point.x - r.left, py = point.y - r.top;
    const nx = (px - x) / (scale * 1600), ny = (py - y) / (scale * 900);
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) { this.fadeOutHover(220); return; }
    this.cancelHoverFade();
    this.hoverPoint = { x: nx, y: ny, radius: 10 / (scale * 1600) };
    this.hoverAlpha = 1;
    this.queueHover(this.hoverPoint);
    if (this.hoverIdleTimer) clearTimeout(this.hoverIdleTimer);
    this.hoverIdleTimer = 0;
    if (!touching) {
      this.hoverIdleTimer = setTimeout(() => {
        this.hoverIdleTimer = 0;
        this.fadeOutHover(280);
      }, 650);
    }
    this.draw();
  }
  queueHover(position) {
    this.pendingHover = position;
    if (this.hoverFrame) return;
    this.hoverFrame = requestAnimationFrame(() => {
      this.hoverFrame = 0;
      if (this.pendingHover) {
        this.hoverAnnounced = true;
        this.onHover(this.pendingHover);
      }
      this.pendingHover = null;
    });
  }
  clearHover() {
    this.cancelHoverFade();
    if (this.hoverFrame) cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = 0; this.pendingHover = null;
    if (this.hoverIdleTimer) clearTimeout(this.hoverIdleTimer);
    this.hoverIdleTimer = 0;
    const hadHover = Boolean(this.hoverPoint) || this.hoverAnnounced;
    this.hoverPoint = null;
    this.hoverAlpha = 0;
    this.hoverAnnounced = false;
    if (!hadHover) return;
    this.onHover(null); this.draw();
  }
  append(e) {
    const point = this.point(e), last = this.active.points.at(-1);
    if (Math.hypot((point.x-last.x)*1600, (point.y-last.y)*900) < .2) return;
    this.begin();
    this.active.points.push(point); this.pending.push(point);
    if (e.timeStamp-this.sentAt >= 40 || this.pending.length >= 64) { this.flush(); this.sentAt = e.timeStamp; }
  }
  begin() {
    if (this.begun) return;
    this.begun = true;
    this.emit({ action: 'begin', strokeId: this.id, ...this.active, points: this.active.points.slice(0,1), width: this.active.width / 900, aspect: 1600 / 900 });
  }
  flush() { if (this.pending?.length) this.emit({ action: 'points', strokeId: this.id, points: this.pending }); this.pending = []; }
  finish() {
    this.clearStraightenHold();
    if (!this.active) return;
    this.begin(); this.flush(); this.strokes.push(this.active); this.pendingLocal.set(this.active.id,this.active); this.active = null;
    this.emit({ action: 'end', strokeId: this.id }); this.onChange?.(); this.draw();
  }
  setPenType(type) { this.finish(); this.penType = ['pen', 'calligraphy', 'highlighter'].includes(type) ? type : 'pen'; this.eraser = false; }
  undo() { if(this.ready) { this.finish();this.emit({action:'undo'}); } }
  clear() { if(this.ready) { this.finish();this.emit({action:'clear'}); } }
  resetViewport() { this.finish(); this.zoom = 1; this.panX = this.panY = 0; this.notifyViewport();this.draw(); }
  notifyViewport() {
    const {scale}=this.geometry();
    this.viewport={x:.5-this.panX/(1600*scale),y:.5-this.panY/(900*scale),zoom:this.zoom};
    if(this.ready)this.control('viewport',{viewport:this.viewport});
  }
  applyViewport(v) {
    if(this.pointers.size || !v || ![v.x,v.y,v.zoom].every(Number.isFinite))return;
    this.viewport=v;this.zoom=Math.max(.1,Math.min(8,v.zoom));const {scale}=this.geometry();
    this.panX=(.5-v.x)*1600*scale;this.panY=(.5-v.y)*900*scale;this.draw();
  }
  receive(message) {
    if(message.action==='viewport'){this.applyViewport(message.viewport);return;}
    if(message.action==='reset') {
      this.batch=message.batch;this.nextPage=message.page;this.incoming=new Map();this.liveIds=new Set();
      if(message.keep && this.page===message.page)for(const s of this.completed)this.incoming.set(s.id,s);
      for(const id of message.acknowledged||[])this.pendingLocal.delete(id);
    } else if(message.batch===this.batch && this.incoming) {
      if(message.action==='ink') {
        if(message.start)this.incoming.set(message.id,{...message,colorHex:message.color,width:message.width*900,points:[]});
        const s=this.incoming.get(message.id);if(!s)return;s.points.push(...message.points);
        if(message.live)this.liveIds.add(message.id);
      } else if(message.action==='commit') {
        if(this.page!==this.nextPage){this.clearHover();this.active=null;this.pending=[];this.pendingLocal.clear();this.pointers.clear();}
        this.page=this.nextPage;
        this.completed=[...this.incoming.values()].filter(s=>!this.liveIds.has(s.id));
        for(const s of this.completed)this.pendingLocal.delete(s.id);
        this.strokes=[...this.completed,...this.pendingLocal.values()];
        this.remoteLive=[...this.incoming.values()].filter(s=>this.liveIds.has(s.id)&&s.id!==this.active?.id&&!this.pendingLocal.has(s.id));
        this.ready=true;this.draw();this.onChange?.();
      }
    }
  }
  suspend() {
    this.clearStraightenHold();
    this.clearHover();
    this.ready=false;this.active=null;this.pending=[];this.pendingLocal.clear();this.pointers.clear();this.stylusPointers.clear();this.touchPen=null;this.penContact=null;this.navigating=false;this.onChange?.();
  }
  setEnabled(enabled) { if (!enabled) this.destroy(); }
  destroy() { this.clearStraightenHold(); this.clearHover(); this.finish(); this.abort.abort(); this.observer.disconnect(); this.pointers.clear(); this.stylusPointers.clear(); this.touchPen=null; this.penContact=null; }
  draw() {
    const { r, scale, x, y } = this.geometry(), dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(r.width*dpr)), h = Math.max(1, Math.round(r.height*dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.ink.width = w; this.ink.height = h;
    const ctx = this.canvas.getContext('2d'), ink = this.ink.getContext('2d');
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.fillStyle = this.light ? '#ffffff' : '#2c2f36';ctx.fillRect(0,0,r.width,r.height);
    this.drawBackground?.(ctx, { r, scale, x, y });
    ink.setTransform(dpr*scale,0,0,dpr*scale,x*dpr,y*dpr);
    for (const stroke of [...this.strokes, ...this.remoteLive, ...(this.active ? [this.active] : [])]) {
      ink.globalCompositeOperation = stroke.isEraser ? 'destination-out' : 'source-over';
      ink.strokeStyle = ink.fillStyle = stroke.colorHex; ink.lineWidth = stroke.width; ink.lineCap = ink.lineJoin = 'round';
      ink.globalAlpha=stroke.mode==='highlighter'?.45:1;
      ink.setLineDash(stroke.mode==='dashed'?[stroke.width*3.4,stroke.width*2.2]:stroke.mode==='dashdot'?[stroke.width*6.5,stroke.width*2.2,stroke.width*1.1,stroke.width*2.2]:[]);
      if(stroke.mode==='dashed'||stroke.mode==='dashdot')ink.lineCap='butt';
      if(stroke.mode==='highlighter')ink.lineWidth*=5;
      if (!stroke.isEraser && stroke.mode === 'calligraphy') {
        const pts = stroke.points.map(p => ({ x: p.x * 1600, y: p.y * 900 }));
        if (globalThis.InkRenderer?.fillCalligraphy) {
          ink.save(); ink.globalAlpha = 1; ink.fillStyle = stroke.colorHex;
          globalThis.InkRenderer.fillCalligraphy(ink, pts, stroke.width);
          ink.restore();
        } else if (pts.length > 1) {
          ink.beginPath(); pts.forEach((p, i) => i ? ink.lineTo(p.x, p.y) : ink.moveTo(p.x, p.y)); ink.stroke();
        } else if (pts.length === 1) {
          ink.beginPath(); ink.arc(pts[0].x, pts[0].y, Math.max(stroke.width / 2, 1), 0, Math.PI * 2); ink.fill();
        }
        continue;
      }
      if(stroke.isEraser && stroke.squareEraser) {
        const side=stroke.width;let last=null;
        for(const p of stroke.points){const x=p.x*1600,y=p.y*900;const steps=last?Math.min(10000,Math.max(1,Math.ceil(Math.hypot(x-last.x,y-last.y)/Math.max(1,side*.4)))):1;
          for(let i=1;i<=steps;i++){const sx=last?last.x+(x-last.x)*i/steps:x,sy=last?last.y+(y-last.y)*i/steps:y;ink.fillRect(sx-side/2,sy-side/2,side,side);}last={x,y};}continue;
      }
      const solidInk = !stroke.isEraser && !stroke.lineMode && (!stroke.mode || stroke.mode==='solid');
      if (solidInk && stroke.points.length > 1 && globalThis.InkRenderer) {
        const prepared = globalThis.InkRenderer.prepare(stroke.points.map(p => ({
          x: p.x * 1600,
          y: p.y * 900,
          p: Number.isFinite(p.p) ? p.p : .5,
          t: Number.isFinite(p.t) ? p.t : 0
        })), stroke.width);
        if (prepared?.points?.length === 1) {
          const only = prepared.points[0];
          ink.beginPath();
          ink.arc(only.x, only.y, Math.max(prepared.size / 2, 0.8), 0, Math.PI * 2);
          ink.fill();
          continue;
        }
        if (prepared?.points?.length > 1) {
          const outline = getStroke(prepared.points, {
            size: prepared.size,
            thinning: globalThis.InkRenderer.constants.THINNING,
            smoothing: .5,
            streamline: .5,
            simulatePressure: false,
            start: { taper: 0, cap: true },
            end: { taper: 0, cap: true },
            last: true
          });
          if (outline.length > 1) {
            ink.beginPath();
            outline.forEach(([x, y], i) => i ? ink.lineTo(x, y) : ink.moveTo(x, y));
            ink.closePath();
            ink.fill();
            continue;
          }
        }
      }
      ink.beginPath();
      stroke.points.forEach((p,i) => i ? ink.lineTo(p.x*1600,p.y*900) : ink.moveTo(p.x*1600,p.y*900));
      if (stroke.points.length === 1) {
        const p = stroke.points[0];
        const dotWidth = solidInk && globalThis.InkRenderer?.initialWidth
          ? globalThis.InkRenderer.initialWidth(p, stroke.width)
          : ink.lineWidth;
        ink.arc(p.x*1600,p.y*900,Math.max(dotWidth/2, 0.8),0,Math.PI*2);
        ink.fill();
      } else ink.stroke();
    }
    ctx.setTransform(1,0,0,1,0,0); ctx.drawImage(this.ink,0,0);
    const showLocalHover = !document.documentElement.classList.contains('has-global-stylus-cursor')
      || document.getElementById('recordToggle')?.classList.contains('is-recording');
    if (showLocalHover && this.hoverPoint && (this.hoverAlpha ?? 1) > 0.01) {
      const alpha = this.hoverAlpha ?? 1;
      const hx = x + this.hoverPoint.x * 1600 * scale;
      const hy = y + this.hoverPoint.y * 900 * scale;
      const hr = this.hoverPoint.radius * 1600 * scale;
      ctx.setTransform(dpr,0,0,dpr,0,0);
      ctx.fillStyle = `rgba(239,35,60,${(0.24 * alpha).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(hx, hy, hr, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(190,18,42,${(0.88 * alpha).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(hx, hy, Math.max(2.2, hr * 0.24), 0, Math.PI * 2);
      ctx.fill();
    }
    this.onRender?.();
  }
}
