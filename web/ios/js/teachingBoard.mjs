// Temporary teaching sheet: fixed document coordinates, disposable input handlers.
import getStroke from './perfect-freehand.mjs';
import { canWrite } from './stylusInput.mjs?v=20261118';
import { layoutPoint, layoutRect } from './orientation.mjs?v=20261123-micfullscreen';

export class TeachingBoard {
  constructor({ canvas, emit, onChange, onHover = () => {}, control = () => {} }) {
    Object.assign(this, { canvas, emit, onChange, onHover, strokes: [], color: '#D00000', eraser: false, panMode: false, width: 6, zoom: 1, panX: 0, panY: 0 });
    this.pointers = new Map();
    this.control=control;this.page=0;this.ready=false;this.remoteLive=[];this.completed=[];this.pendingLocal=new Map();
    this.abort = new AbortController();
    this.ink = document.createElement('canvas');
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']) {
      canvas.addEventListener(type, e => this.input(e), { signal: this.abort.signal });
    }
    canvas.addEventListener('pointerleave', e => {
      if (e.pointerType !== 'touch') this.clearHover();
    }, { signal: this.abort.signal });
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
  input(e) {
    if(!this.ready)return;
    const point = layoutPoint(e);
    e.preventDefault();
    if (e.type === 'pointerdown') {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (this.active?.pen && e.pointerType !== 'pen') return;
      try { this.canvas.setPointerCapture(e.pointerId); } catch {}
      this.pointers.set(e.pointerId, point);
      if (this.pointers.size > 1) { this.clearHover(); if (!this.begun) this.active = null; this.finish(); this.navigating = true; return; }
      this.navigating = this.panMode || !canWrite(e);
      if (e.pointerType === 'pen' && !this.navigating) this.setHover(e);
      else this.clearHover();
      if (this.navigating) return;
      this.start = e.timeStamp;
      this.id = `${Date.now()}-${e.pointerId}`;
      this.active = { id:'phone:'+this.id, points: [this.point(e)], colorHex: this.color, width: this.eraser ? 40 : this.width, isEraser: this.eraser, pen: e.pointerType === 'pen' };
      this.pending = []; this.sentAt = e.timeStamp;
      this.begun = false;
    } else if (e.type === 'pointermove') {
      const previous = this.pointers.get(e.pointerId);
      if (!previous) {
        if (e.pointerType === 'pen' && e.buttons === 0 && !this.panMode) this.setHover(e);
        return;
      }
      if (this.navigating) {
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
        for (const sample of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) this.append(sample);
      }
      this.pointers.set(e.pointerId, point);
    } else {
      if (!this.pointers.has(e.pointerId)) return;
      if (e.type === 'pointerup' && e.pointerType === 'pen' && !this.navigating) this.setHover(e);
      else if (e.type === 'pointercancel') this.clearHover();
      if (e.type === 'pointerup' && this.active) this.append(e);
      this.finish(); this.pointers.delete(e.pointerId);
      if(this.navigating)this.notifyViewport();
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    }
    this.draw();
  }
  setHover(e) {
    const { r, scale, x, y } = this.geometry();
    const point = layoutPoint(e);
    const px = point.x - r.left, py = point.y - r.top;
    const nx = (px - x) / (scale * 1600), ny = (py - y) / (scale * 900);
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) { this.clearHover(); return; }
    this.hoverPoint = { x: nx, y: ny, radius: 10 / (scale * 1600) };
    this.queueHover(this.hoverPoint);
    if (!this.hoverHeartbeat) this.hoverHeartbeat = setInterval(() => {
      if (this.hoverPoint) this.onHover(this.hoverPoint);
    }, 400);
    this.draw();
  }
  queueHover(position) {
    this.pendingHover = position;
    if (this.hoverFrame) return;
    this.hoverFrame = requestAnimationFrame(() => {
      this.hoverFrame = 0;
      if (this.pendingHover) this.onHover(this.pendingHover);
      this.pendingHover = null;
    });
  }
  clearHover() {
    if (this.hoverFrame) cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = 0; this.pendingHover = null;
    if (this.hoverHeartbeat) clearInterval(this.hoverHeartbeat);
    this.hoverHeartbeat = 0;
    if (!this.hoverPoint) return;
    this.hoverPoint = null; this.onHover(null); this.draw();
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
    this.begin(); this.flush(); this.strokes.push(this.active); this.pendingLocal.set(this.active.id,this.active); this.active = null;
    this.emit({ action: 'end', strokeId: this.id }); this.onChange?.(); this.draw();
  }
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
    this.clearHover();
    this.ready=false;this.active=null;this.pending=[];this.pendingLocal.clear();this.pointers.clear();this.onChange?.();
  }
  setEnabled(enabled) { if (!enabled) this.destroy(); }
  destroy() { this.clearHover(); this.finish(); this.abort.abort(); this.observer.disconnect(); this.pointers.clear(); }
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
      if(stroke.isEraser && stroke.squareEraser) {
        const side=stroke.width;let last=null;
        for(const p of stroke.points){const x=p.x*1600,y=p.y*900;const steps=last?Math.min(10000,Math.max(1,Math.ceil(Math.hypot(x-last.x,y-last.y)/Math.max(1,side*.4)))):1;
          for(let i=1;i<=steps;i++){const sx=last?last.x+(x-last.x)*i/steps:x,sy=last?last.y+(y-last.y)*i/steps:y;ink.fillRect(sx-side/2,sy-side/2,side,side);}last={x,y};}continue;
      }
      if (!stroke.isEraser && !stroke.lineMode && (!stroke.mode || stroke.mode==='solid') && stroke.points.length > 1 && globalThis.InkRenderer) {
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
      if (stroke.points.length === 1) { const p = stroke.points[0]; ink.arc(p.x*1600,p.y*900,ink.lineWidth/2,0,Math.PI*2); ink.fill(); } else ink.stroke();
    }
    ctx.setTransform(1,0,0,1,0,0); ctx.drawImage(this.ink,0,0);
    if (this.hoverPoint) {
      ctx.setTransform(dpr,0,0,dpr,0,0);
      ctx.fillStyle = 'rgba(239,35,60,0.25)';
      ctx.beginPath();
      ctx.arc(x + this.hoverPoint.x * 1600 * scale, y + this.hoverPoint.y * 900 * scale,
        this.hoverPoint.radius * 1600 * scale, 0, Math.PI * 2);
      ctx.fill();
    }
    this.onRender?.();
  }
}
