// Temporary teaching sheet: fixed document coordinates, disposable input handlers.
import getStroke from './perfect-freehand.mjs';

export class TeachingBoard {
  constructor({ canvas, emit, onChange }) {
    Object.assign(this, { canvas, emit, onChange, strokes: [], color: '#D00000', eraser: false, panMode: false, width: 6, zoom: 1, panX: 0, panY: 0 });
    this.pointers = new Map();
    this.abort = new AbortController();
    this.ink = document.createElement('canvas');
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']) {
      canvas.addEventListener(type, e => this.input(e), { signal: this.abort.signal });
    }
    this.observer = new ResizeObserver(() => this.draw());
    this.observer.observe(canvas);
  }
  geometry() {
    const r = this.canvas.getBoundingClientRect();
    const scale = Math.max(.001, Math.min(r.width / 1600, r.height / 900)) * this.zoom;
    return { r, scale, x: (r.width - 1600 * scale) / 2 + this.panX, y: (r.height - 900 * scale) / 2 + this.panY };
  }
  point(e) {
    const { r, scale, x, y } = this.geometry();
    return { x: Math.max(0, Math.min(1, (e.clientX - r.left - x) / scale / 1600)), y: Math.max(0, Math.min(1, (e.clientY - r.top - y) / scale / 900)), t: Math.max(0, e.timeStamp - this.start), p: e.pointerType === 'pen' && Number.isFinite(e.pressure) && e.pressure > 0 ? e.pressure : .5 };
  }
  input(e) {
    e.preventDefault();
    if (e.type === 'pointerdown') {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (this.active?.pen && e.pointerType !== 'pen') return;
      this.canvas.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size > 1) { if (!this.begun) this.active = null; this.finish(); this.navigating = true; return; }
      this.navigating = this.panMode;
      const { r, x, y, scale } = this.geometry();
      if (this.panMode || e.clientX < r.left+x || e.clientX > r.left+x+1600*scale || e.clientY < r.top+y || e.clientY > r.top+y+900*scale) return;
      this.start = e.timeStamp;
      this.id = `${Date.now()}-${e.pointerId}`;
      this.active = { points: [this.point(e)], colorHex: this.color, width: this.eraser ? 40 : this.width, isEraser: this.eraser, pen: e.pointerType === 'pen' };
      this.pending = []; this.sentAt = e.timeStamp;
      this.begun = false;
    } else if (e.type === 'pointermove') {
      const previous = this.pointers.get(e.pointerId);
      if (!previous) return;
      if (this.navigating) {
        const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)?.[1];
        if (other) {
          const oldDistance = Math.hypot(previous.x-other.x, previous.y-other.y);
          const newDistance = Math.hypot(e.clientX-other.x, e.clientY-other.y);
          const g = this.geometry();
          const oldX = (previous.x+other.x)/2-g.r.left, oldY = (previous.y+other.y)/2-g.r.top;
          const worldX = (oldX-g.x)/g.scale, worldY = (oldY-g.y)/g.scale;
          this.zoom = Math.max(1, Math.min(6, this.zoom * newDistance/Math.max(1,oldDistance)));
          const next = this.geometry();
          this.panX += (e.clientX+other.x)/2-g.r.left-next.x-worldX*next.scale;
          this.panY += (e.clientY+other.y)/2-g.r.top-next.y-worldY*next.scale;
        } else { this.panX += e.clientX-previous.x; this.panY += e.clientY-previous.y; }
      } else if (this.active) {
        for (const sample of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) this.append(sample);
      }
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    } else {
      if (!this.pointers.has(e.pointerId)) return;
      if (e.type === 'pointerup' && this.active) this.append(e);
      this.finish(); this.pointers.delete(e.pointerId);
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    }
    this.draw();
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
    if (!this.active) return;
    this.begin(); this.flush(); this.strokes.push(this.active); this.active = null;
    this.emit({ action: 'end', strokeId: this.id }); this.onChange?.(); this.draw();
  }
  undo() { this.finish(); if (this.strokes.length) { this.strokes.pop(); this.emit({ action: 'undo' }); } this.draw(); this.onChange?.(); }
  clear() { this.finish(); this.strokes = []; this.emit({ action: 'clear' }); this.draw(); this.onChange?.(); }
  resetViewport() { this.finish(); this.zoom = 1; this.panX = this.panY = 0; this.draw(); }
  setEnabled(enabled) { if (!enabled) this.destroy(); }
  destroy() { this.finish(); this.abort.abort(); this.observer.disconnect(); this.pointers.clear(); }
  draw() {
    const { r, scale, x, y } = this.geometry(), dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(r.width*dpr)), h = Math.max(1, Math.round(r.height*dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.ink.width = w; this.ink.height = h;
    const ctx = this.canvas.getContext('2d'), ink = this.ink.getContext('2d');
    ctx.setTransform(dpr,0,0,dpr,0,0); ctx.fillStyle = '#1a1d23'; ctx.fillRect(0,0,r.width,r.height);
    ctx.fillStyle = this.light ? '#ffffff' : '#2c2f36'; ctx.fillRect(x,y,1600*scale,900*scale);
    ink.setTransform(dpr*scale,0,0,dpr*scale,x*dpr,y*dpr);
    ink.beginPath(); ink.rect(0,0,1600,900); ink.clip();
    for (const stroke of [...this.strokes, ...(this.active ? [this.active] : [])]) {
      ink.globalCompositeOperation = stroke.isEraser ? 'destination-out' : 'source-over';
      ink.strokeStyle = ink.fillStyle = stroke.colorHex; ink.lineWidth = stroke.width; ink.lineCap = ink.lineJoin = 'round';
      if (!stroke.isEraser && stroke.points.length > 1 && globalThis.InkRenderer) {
        const prepared = globalThis.InkRenderer.prepare(stroke.points.map(p => ({
          x: p.x * 1600,
          y: p.y * 900,
          p: Number.isFinite(p.p) ? p.p : .5,
          t: Number.isFinite(p.t) ? p.t : 0
        })), stroke.width);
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
      if (stroke.points.length === 1) { const p = stroke.points[0]; ink.arc(p.x*1600,p.y*900,stroke.width/2,0,Math.PI*2); ink.fill(); } else ink.stroke();
    }
    ctx.setTransform(1,0,0,1,0,0); ctx.drawImage(this.ink,0,0);
  }
}
