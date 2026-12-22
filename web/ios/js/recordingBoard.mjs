import { TeachingBoard } from './teachingBoard.mjs?v=20261217-home';
import { layoutPoint } from './orientation.mjs?v=20261221-fs1';

// The classroom board's world coordinates and gestures, with a local document
// instead of the classroom's authoritative websocket document.
export class RecordingBoard extends TeachingBoard {
  constructor(canvas, changed) {
    super({ canvas, emit: () => {}, onChange: changed, onHover: changed });
    this.ready = true; this.light = true; this.images = []; this.editImages = false; this.redoStack = [];
    this.emit = () => { this.pendingLocal.clear(); };
    this.onRender = changed;
  }
  get enabled() { return this.ready; }
  get penMode() { return !this.panMode && !this.editImages; }
  get count() { return this.strokes.length + (this.active ? 1 : 0); }
  get canRedo() { return this.redoStack.length > 0; }
  setEnabled(value) { this.ready = value; if (!value) { this.finish(); this.clearHover(); this.pointers.clear(); this.stylusPointers.clear(); this.touchPen = null; this.penContact = null; } }
  setPenMode(value) { this.finish(); this.panMode = !value; this.editImages = false; }
  setColor(color) { this.finish(); this.color = color; this.eraser = false; this.editImages = false; }
  setPenType(type) { this.finish(); this.penType = ['pen', 'calligraphy', 'highlighter'].includes(type) ? type : 'pen'; this.eraser = false; this.editImages = false; }
  setEraser(value) { this.finish(); this.eraser = value; this.editImages = false; }
  setPenWidth(width) { this.width = width; }
  endActiveStroke() { this.finish(); this.pointers.clear(); }
  currentStrokes() { this.finish(); return structuredClone(this.strokes); }
  replaceStrokes(strokes) { this.strokes = structuredClone(strokes); this.redoStack = []; this.draw(); }
  undo() { this.finish(); if (!this.strokes.length) return false; const removed = this.strokes.pop(); if (removed) this.redoStack.push(removed); this.emit({ action: 'undo' }); this.draw(); this.onChange?.(); return true; }
  redo() { this.finish(); if (!this.redoStack.length) return false; this.strokes.push(this.redoStack.pop()); this.emit({ action: 'redo' }); this.draw(); this.onChange?.(); return true; }
  clear() { this.finish(); const any = !!this.strokes.length; this.strokes = []; this.redoStack = []; this.emit({ action: 'clear' }); this.draw(); this.onChange?.(); return any; }
  reset() { this.finish(); this.touchPen = null; this.penContact = null; this.strokes = []; this.redoStack = []; this.images = []; this.selected = null; this.resetViewport(); }
  render() { this.draw(); }
  invalidate() { this.draw(); }
  requestFullRedraw() {}
  flushPendingRender() { this.draw(); }
  setHover(e) {
    const { r, scale, x, y } = this.geometry(), p = layoutPoint(e);
    this.hoverPoint = { x: (p.x - r.left - x) / (1600 * scale), y: (p.y - r.top - y) / (900 * scale), radius: 10 / (1600 * scale) };
    this.queueHover(this.hoverPoint); this.draw();
  }
  addImage(image) {
    this.finish();
    const { r, scale, x, y } = this.geometry();
    const fit = Math.min(r.width * .7 / image.width, r.height * .7 / image.height) / scale;
    const w = image.width * fit, h = image.height * fit;
    this.selected = { image, x: (r.width / 2 - x) / scale - w / 2, y: (r.height / 2 - y) / scale - h / 2, w, h };
    this.images.push(this.selected); this.editImages = true; this.draw(); this.onChange?.();
  }
  removeImage() { if (!this.selected) return; this.images = this.images.filter(i => i !== this.selected); this.selected = null; this.draw(); this.onChange?.(); }
  resizeImage(factor) {
    const i = this.selected; if (!i) return;
    const next = Math.max(24, Math.min(20000, i.w * factor)), ratio = next / i.w;
    i.x -= (next - i.w) / 2; i.y -= (i.h * ratio - i.h) / 2; i.w = next; i.h *= ratio; this.draw();
  }
  drawBackground(ctx, { scale, x, y }) {
    for (const i of this.images || []) ctx.drawImage(i.image, x + i.x * scale, y + i.y * scale, i.w * scale, i.h * scale);
  }
  input(e) {
    if (!this.ready) return;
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
      if (!this.pointers.size) this.selected = [...this.images].reverse().find(i => wx >= i.x && wx <= i.x + i.w && wy >= i.y && wy <= i.y + i.h) || null;
      this.pointers.set(e.pointerId, p);
    } else if (e.type === 'pointermove') {
      const before = this.pointers.get(e.pointerId);
      if (!before) return;
      const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)?.[1];
      if (this.selected) {
        if (other) this.resizeImage(Math.hypot(p.x - other.x, p.y - other.y) / Math.max(1, Math.hypot(before.x - other.x, before.y - other.y)));
        else { this.selected.x += (p.x - before.x) / scale; this.selected.y += (p.y - before.y) / scale; }
      }
      this.pointers.set(e.pointerId, p); this.draw();
    } else { this.pointers.delete(e.pointerId); }
  }
}
