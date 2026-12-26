import { TeachingBoard } from './teachingBoard.mjs?v=20261224-wacompan2';
import { layoutPoint } from './orientation.mjs?v=20261221-fs1';
import { drawInfiniteWhiteboardPattern, getWhiteboardPattern } from './whiteboardPatterns.mjs?v=20261226-wbpat2';
import { ArcToolSession } from './arcTool.mjs?v=20261226-arc2';
import { canWrite } from './stylusInput.mjs?v=20261118';

function canvasToDataUrl(source) {
  if (typeof source?.toDataURL === 'function') {
    try { return source.toDataURL('image/jpeg', 0.86); } catch { /* fallback */ }
  }
  const w = source?.naturalWidth || source?.width || 1;
  const h = source?.naturalHeight || source?.height || 1;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.86);
}

// The classroom board's world coordinates and gestures, with a local document
// instead of the classroom's authoritative websocket document.
export class RecordingBoard extends TeachingBoard {
  constructor(canvas, changed) {
    super({ canvas, emit: () => {}, onChange: changed, onHover: changed });
    this.ready = true;
    this.light = true;
    this.patternId = 'blank';
    this.images = [];
    this.editImages = false;
    this.redoStack = [];
    this.emit = () => { this.pendingLocal.clear(); };
    this.onRender = changed;
    this.imageSeq = 0;
    this.onArcStatusChange = () => {};
    this.arcTool = new ArcToolSession({
      onStatusChange: (text, mode, step) => {
        this.onArcStatusChange(text, mode, step);
        this.draw();
      }
    });
  }

  get enabled() { return this.ready; }
  get penMode() { return !this.panMode && !this.editImages; }
  get count() { return this.strokes.length + (this.active ? 1 : 0); }
  get canRedo() { return this.redoStack.length > 0; }
  get arcMode() { return this.arcTool.mode; }

  setArcMode(mode) {
    this.finish();
    this.arcTool.setMode(mode);
    if (this.arcTool.active) {
      this.panMode = false;
      this.eraser = false;
      this.editImages = false;
    }
    this.draw();
    this.onChange?.();
  }

  cancelArc() {
    if (!this.arcTool.cancel()) return false;
    this.draw();
    this.onChange?.();
    return true;
  }

  setEnabled(value) {
    this.ready = value;
    if (!value) {
      this.arcTool.cancel();
      this.finish();
      this.clearHover();
      this.pointers.clear();
      this.stylusPointers.clear();
      this.touchPen = null;
      this.penContact = null;
    }
  }

  setPenMode(value) { this.finish(); this.panMode = !value; this.editImages = false; if (!value) this.arcTool.cancel(); }
  setColor(color) { this.finish(); this.color = color; this.eraser = false; this.editImages = false; }
  setPenType(type) { this.finish(); this.penType = ['pen', 'calligraphy', 'highlighter'].includes(type) ? type : 'pen'; this.eraser = false; this.editImages = false; }
  setEraser(value) { this.finish(); this.eraser = value; this.editImages = false; if (value) this.arcTool.setMode(null); }
  setPenWidth(width) { this.width = width; }
  setPattern(patternId) {
    const pattern = getWhiteboardPattern(patternId);
    this.patternId = pattern.id;
    this.light = !pattern.isDark;
    if (!this.canvas?.hidden && this.canvas?.clientWidth > 0 && this.canvas?.clientHeight > 0) {
      this.draw();
    }
  }
  endActiveStroke() { this.finish(); this.pointers.clear(); }
  currentStrokes() { this.finish(); return structuredClone(this.strokes); }
  replaceStrokes(strokes) { this.strokes = structuredClone(strokes); this.redoStack = []; this.draw(); }

  exportImages() {
    return (this.images || []).map((item) => {
      if (!item.dataUrl) item.dataUrl = canvasToDataUrl(item.image);
      return {
        id: item.id,
        x: Math.round(item.x * 100) / 100,
        y: Math.round(item.y * 100) / 100,
        w: Math.round(item.w * 100) / 100,
        h: Math.round(item.h * 100) / 100,
        dataUrl: item.dataUrl
      };
    });
  }

  async replaceImages(list) {
    const entries = Array.isArray(list) ? list : [];
    const loaded = [];
    for (const raw of entries) {
      if (!raw?.dataUrl) continue;
      try {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('load failed'));
          el.src = raw.dataUrl;
        });
        loaded.push({
          id: raw.id || `img-${Date.now()}-${++this.imageSeq}`,
          image: img,
          dataUrl: raw.dataUrl,
          x: Number(raw.x) || 0,
          y: Number(raw.y) || 0,
          w: Math.max(24, Number(raw.w) || img.naturalWidth || 200),
          h: Math.max(24, Number(raw.h) || img.naturalHeight || 200)
        });
      } catch { /* ignore corrupted image */ }
    }
    this.images = loaded;
    this.selected = null;
    this.draw();
    this.onChange?.();
  }

  undo() {
    if (this.arcTool.cancel()) {
      this.draw();
      this.onChange?.();
      return true;
    }
    this.finish();
    if (!this.strokes.length) return false;
    const removed = this.strokes.pop();
    if (removed) this.redoStack.push(removed);
    this.emit({ action: 'undo' });
    this.draw();
    this.onChange?.();
    return true;
  }

  redo() {
    this.finish();
    if (!this.redoStack.length) return false;
    this.strokes.push(this.redoStack.pop());
    this.emit({ action: 'redo' });
    this.draw();
    this.onChange?.();
    return true;
  }

  clear() {
    this.arcTool.cancel();
    this.finish();
    const any = !!this.strokes.length;
    this.strokes = [];
    this.redoStack = [];
    this.emit({ action: 'clear' });
    this.draw();
    this.onChange?.();
    return any;
  }

  reset() {
    this.arcTool.cancel();
    this.finish();
    this.touchPen = null;
    this.penContact = null;
    this.strokes = [];
    this.redoStack = [];
    this.images = [];
    this.selected = null;
    this.resetViewport();
  }

  render() { this.draw(); }
  invalidate() { this.draw(); }
  requestFullRedraw() {}
  flushPendingRender() { this.draw(); }

  setHover(e) {
    const touching = (e.buttons || 0) > 0 || Boolean(this.active);
    if (!touching && this.hoverBlockPoint) {
      const moved = Math.hypot(e.clientX - this.hoverBlockPoint.x, e.clientY - this.hoverBlockPoint.y);
      const inGuard = performance.now() < (this.hoverBlockUntil || 0);
      if ((inGuard && moved < 28) || moved < 14) return;
      this.hoverBlockPoint = null;
      this.hoverBlockUntil = 0;
    }
    this.cancelHoverFade();
    const { r, scale, x, y } = this.geometry(), p = layoutPoint(e);
    this.hoverPoint = { x: (p.x - r.left - x) / (1600 * scale), y: (p.y - r.top - y) / (900 * scale), radius: 10 / (1600 * scale) };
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

  addImage(image) {
    this.finish();
    const { r, scale, x, y } = this.geometry();
    const iw = Math.max(1, image.naturalWidth || image.width || 1);
    const ih = Math.max(1, image.naturalHeight || image.height || 1);
    const fit = Math.min((r.width * 0.72) / iw, (r.height * 0.72) / ih) / scale;
    const w = Math.max(48, iw * fit);
    const h = Math.max(48, ih * fit);
    const entry = {
      id: `img-${Date.now()}-${++this.imageSeq}`,
      image,
      dataUrl: canvasToDataUrl(image),
      x: (r.width / 2 - x) / scale - w / 2,
      y: (r.height / 2 - y) / scale - h / 2,
      w,
      h
    };
    this.selected = entry;
    this.images.push(entry);
    this.editImages = true;
    this.emit({ action: 'images' });
    this.draw();
    this.onChange?.();
  }

  removeImage() {
    if (!this.selected) return;
    this.images = this.images.filter((i) => i !== this.selected);
    this.selected = this.images.at(-1) || null;
    if (!this.images.length) this.editImages = false;
    this.emit({ action: 'images' });
    this.draw();
    this.onChange?.();
  }

  resizeImage(factor, notify = true) {
    const i = this.selected;
    if (!i) return;
    const next = Math.max(24, Math.min(20000, i.w * factor));
    const ratio = next / i.w;
    i.x -= (next - i.w) / 2;
    i.y -= (i.h * ratio - i.h) / 2;
    i.w = next;
    i.h *= ratio;
    if (notify) this.emit({ action: 'images' });
    this.draw();
  }

  rotateImage() {
    const i = this.selected;
    if (!i || !i.image) return;
    const sw = i.image.naturalWidth || i.image.width || 1;
    const sh = i.image.naturalHeight || i.image.height || 1;
    const c = document.createElement('canvas');
    c.width = sh;
    c.height = sw;
    const ctx = c.getContext('2d');
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(i.image, -sw / 2, -sh / 2, sw, sh);
    const cx = i.x + i.w / 2;
    const cy = i.y + i.h / 2;
    const nextW = i.h;
    const nextH = i.w;
    i.image = c;
    i.dataUrl = canvasToDataUrl(c);
    i.w = nextW;
    i.h = nextH;
    i.x = cx - nextW / 2;
    i.y = cy - nextH / 2;
    this.emit({ action: 'images' });
    this.draw();
    this.onChange?.();
  }

  replaceSelectedImage(canvas) {
    const i = this.selected;
    if (!i || !canvas) return;
    const cx = i.x + i.w / 2;
    const cy = i.y + i.h / 2;
    const area = Math.max(48 * 48, i.w * i.h);
    const aspect = (canvas.width || 1) / Math.max(1, canvas.height || 1);
    const nextW = Math.max(48, Math.min(20000, Math.sqrt(area * aspect)));
    const nextH = Math.max(48, nextW / aspect);
    i.image = canvas;
    i.dataUrl = canvasToDataUrl(canvas);
    i.w = nextW;
    i.h = nextH;
    i.x = cx - nextW / 2;
    i.y = cy - nextH / 2;
    this.emit({ action: 'images' });
    this.draw();
    this.onChange?.();
  }

  drawBackground(ctx, { r, scale, x, y }) {
    if (!r || r.width <= 0 || r.height <= 0 || !Number.isFinite(scale) || scale <= 0.01) return;
    drawInfiniteWhiteboardPattern(ctx, this.patternId, {
      width: r.width,
      height: r.height,
      scale,
      offsetX: x,
      offsetY: y
    });
    for (const i of this.images || []) {
      ctx.drawImage(i.image, x + i.x * scale, y + i.y * scale, i.w * scale, i.h * scale);
      if (this.editImages && i === this.selected) {
        const bx = x + i.x * scale;
        const by = y + i.y * scale;
        const bw = i.w * scale;
        const bh = i.h * scale;
        ctx.save();
        ctx.strokeStyle = '#0ea5e9';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.setLineDash([]);
        ctx.fillStyle = '#0ea5e9';
        for (const [hx, hy] of [[bx, by], [bx + bw, by], [bx, by + bh], [bx + bw, by + bh]]) {
          ctx.beginPath();
          ctx.arc(hx, hy, 5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }
  }

  draw() {
    super.draw();
    if (!this.arcTool?.inProgress) return;
    const { r, scale, x, y } = this.geometry();
    if (!r || r.width <= 0 || r.height <= 0) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const ctx = this.canvas.getContext('2d');
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.arcTool.drawOverlay(ctx, {
      toScreen: (pt) => ({ x: x + pt.x * scale, y: y + pt.y * scale }),
      color: this.color,
      lineWidth: Math.max(1, this.width * scale),
      penType: this.penType,
      isHighlighter: this.penType === 'highlighter'
    });
    ctx.restore();
  }

  touchInput(e) {
    if (this.arcTool?.active && !this.panMode && !this.eraser && !this.editImages) {
      // 单指/电容笔在圆弧模式下阻止浏览器默认滚动，避免触发 pointercancel 中断圆弧；
      // 多指仍交给父类做双指缩放/平移。
      if ((e.touches?.length || 0) <= 1) {
        if (e.cancelable) e.preventDefault();
        return;
      }
      this.arcTool.cancel();
      this.pointers.clear();
    }
    super.touchInput(e);
  }

  input(e) {
    if (!this.ready) return;
    if (!this.editImages && this.arcTool?.active && !this.panMode && !this.eraser) {
      const p = layoutPoint(e);
      const { r, scale, x, y } = this.geometry();
      const iso = { x: (p.x - r.left - x) / scale, y: (p.y - r.top - y) / scale };
      if (e.type === 'pointerdown') {
        const isPanButton = (e.pointerType === 'mouse' || e.pointerType === 'pen') &&
          (e.button === 1 || ((e.buttons || 0) & 68) !== 0);
        if ((e.pointerType === 'mouse' || e.pointerType === 'pen') && e.button > 0 && !isPanButton) return;
        if (!canWrite(e)) {
          super.input(e);
          return;
        }
        if (this.arcTool.activePointerId !== null && !this.pointers.has(this.arcTool.activePointerId)) {
          this.arcTool.activePointerId = null;
        }
        if (isPanButton || this.pointers.size > 0) {
          this.arcTool.cancel();
          super.input(e);
          return;
        }
        if (e.cancelable) e.preventDefault();
        try { this.canvas.setPointerCapture(e.pointerId); } catch {}
        this.pointers.set(e.pointerId, p);
        this.arcTool.pointerDown(e.pointerId, iso, p);
        this.draw();
        return;
      }
      if (e.type === 'pointermove') {
        if (this.navigating) {
          super.input(e);
          return;
        }
        if (this.arcTool.activePointerId === e.pointerId) {
          if (e.cancelable) e.preventDefault();
          this.pointers.set(e.pointerId, p);
          this.arcTool.pointerMove(e.pointerId, iso, p);
          this.draw();
          return;
        }
        if (e.pointerType !== 'touch' && this.arcTool.activePointerId === null && this.arcTool.inProgress && canWrite(e) && this.isOverCanvas(e)) {
          this.arcTool.pointerMove(e.pointerId, iso, p);
          this.draw();
          return;
        }
        super.input(e);
        return;
      }
      if (e.type === 'pointerup' || e.type === 'pointercancel') {
        if (this.arcTool.activePointerId === e.pointerId) {
          if (e.cancelable) e.preventDefault();
          this.pointers.delete(e.pointerId);
          try { if (this.canvas.hasPointerCapture?.(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId); } catch {}
          const res = this.arcTool.pointerUp(e.pointerId, iso, { cancelled: e.type === 'pointercancel' });
          if (res.committed && res.points.length >= 2) {
            this.redoStack = [];
            this.strokes.push({
              id: `phone:${Date.now()}-arc`,
              points: res.points.map((pt) => ({ x: pt.x / 1600, y: pt.y / 900, t: 0, p: 0.5 })),
              colorHex: this.color,
              width: this.width,
              isEraser: false,
              mode: this.penType === 'highlighter' ? 'highlighter' : (this.penType === 'calligraphy' ? 'calligraphy' : 'solid'),
              lineMode: true
            });
            this.onChange?.();
          }
          this.draw();
          return;
        }
      }
    }
    if (!this.editImages) {
      if (e.type === 'pointerdown' && !this.panMode && this.redoStack.length) this.redoStack = [];
      super.input(e);
      return;
    }
    e.preventDefault();
    const p = layoutPoint(e), { r, scale, x, y } = this.geometry();
    if (e.type === 'pointerdown') {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      try { this.canvas.setPointerCapture(e.pointerId); } catch {}
      const wx = (p.x - r.left - x) / scale, wy = (p.y - r.top - y) / scale;
      if (!this.pointers.size) {
        this.selected = [...this.images].reverse().find(i => wx >= i.x && wx <= i.x + i.w && wy >= i.y && wy <= i.y + i.h) || null;
        this.draw();
        this.onChange?.();
      }
      this.pointers.set(e.pointerId, p);
      this.imageDragged = false;
    } else if (e.type === 'pointermove') {
      const before = this.pointers.get(e.pointerId);
      if (!before) return;
      const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)?.[1];
      if (this.selected) {
        if (other) {
          this.resizeImage(Math.hypot(p.x - other.x, p.y - other.y) / Math.max(1, Math.hypot(before.x - other.x, before.y - other.y)), false);
        } else {
          this.selected.x += (p.x - before.x) / scale;
          this.selected.y += (p.y - before.y) / scale;
        }
        this.imageDragged = true;
      }
      this.pointers.set(e.pointerId, p);
      this.draw();
    } else {
      this.pointers.delete(e.pointerId);
      if (this.imageDragged && !this.pointers.size) {
        this.imageDragged = false;
        this.emit({ action: 'images' });
      }
    }
  }
}
