// iPad / iPhone 端画笔标注（图片投屏 + 课件投屏共用）。
//
// 数据模型、坐标口径与同步协议全部对齐 Android 端 AnnotationStroke.kt / ZoomableImageView.kt：
//   * 坐标为 0~1 归一化值，基准是"内容显示矩形的 AABB"——图片为 <img> 经旋转/缩放/平移后的外接矩形，
//     课件为页面画布的显示矩形。大屏端用同样的口径渲染，因此两端笔迹位置一致。
//   * 一笔 = begin → points（60ms 或 12 点节流增量上报）→ end；undo / clear 按页生效。
//   * 画笔宽 4 CSS px、板擦宽 40 CSS px（与大屏端 stroke.width 同一单位）。
//   * 板擦用 destination-out，只擦笔迹不擦底图；本端笔迹画在独立画布上，天然满足。
//
// 渲染策略：已完成笔迹画在离屏 base 画布上，可见画布每帧只叠加"进行中的笔画"，
// 避免每次手指移动都全量重绘（对齐 Android 的离屏层 + 增量追加思路）。

import { layoutPoint, layoutRect } from './orientation.mjs?v=20261221-fs1';
import getStroke from './perfect-freehand.mjs';
import { canWrite } from './stylusInput.mjs?v=20261118';
import { bindStrokePointerInput, stylusBusy } from './strokeInput.mjs?v=20261224-wacomkeys3';
import { ArcToolSession } from './arcTool.mjs?v=20261226-arc2';

const ARC_ACTIVE_POINTER = 'arc-active';
const ARC_HOVER_POINTER = 'arc-hover';

export { stylusBusy };

export const ANNOTATION_COLORS = ['#222222', '#E87500', '#D00000', '#0057B8', '#00843D', '#FFFFFF'];
export const DEFAULT_COLOR = '#D00000';
export const PEN_WIDTH = 4;
export const ERASER_WIDTH = 40;
// 笔画粗细三档（CSS px）：细 / 中 / 粗
export const PEN_WIDTH_LEVELS = [2.5, 4, 6];
export const PEN_TYPES = ['pen', 'calligraphy', 'highlighter'];

const SYNC_INTERVAL_MS = 60;
const MAX_PENDING_POINTS = 12;
// 0.0015 在 1600px 宽的内容上约 2.4px，会把合并事件里的点大量丢掉；收紧到 0.0005 让笔迹连续
const MIN_POINT_DISTANCE = 0.0005;
// 传输降采样：本地按全部采样点渲染，发给大屏时每 0.0012（1920 宽约 2.3px）一个点。
// 大屏用同一套 InkRenderer 重采样回 1px 再平滑，形状与粗细不变，报文约为 1/4。
const SYNC_MIN_DISTANCE = 0.0012;
/** 起笔判定阈值（CSS px）：单指移动超过该距离才认定为绘制，避免落点被误判成笔画 */
const START_STROKE_SLOP_PX = 6;
const ERASER_COLOR = '#000000';

// 划线尾部停顿自动变直线：停笔不动约 0.65 秒，只修正本身已经接近直线的笔画，
// 避免写字途中停顿把正常弯笔误判。
const STRAIGHTEN_HOLD_MS = 650;
const STRAIGHTEN_RADIUS_PX = 6;
const STRAIGHTEN_MIN_LENGTH_PX = 36;
const STRAIGHTEN_MAX_DEVIATION_RATIO = 0.12;
const STRAIGHTEN_MIN_DEVIATION_PX = 5;
const STRAIGHT_SYNC_INTERVAL_MS = 60;

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function serializePoint(point) {
  return {
    x: round4(point.x),
    y: round4(point.y),
    t: Math.max(0, Math.round(Number(point.t) || 0)),
    p: round4(Number.isFinite(Number(point.p)) ? Number(point.p) : 0.5)
  };
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function normalizeRemotePoint(raw) {
  const x = Number(raw && raw.x);
  const y = Number(raw && raw.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const point = { x: clamp01(x), y: clamp01(y) };
  // t 是相对笔画起点的毫秒数，只用于速度笔锋；旧端不带时保持缺省
  const t = Number(raw && raw.t);
  if (Number.isFinite(t) && t >= 0) point.t = t;
  const p = Number(raw && raw.p);
  if (Number.isFinite(p) && p >= 0) point.p = clamp01(p);
  return point;
}

/** 指针压力（0~1）：手写笔给真实压力，手指 / 鼠标记 0.5，渲染时按整笔跨度决定是否用速度模拟 */
function eventPressure(event) {
  if (!event || event.pointerType !== 'pen') return 0.5;
  const value = Number(event.pressure);
  if (!Number.isFinite(value) || value <= 0) return 0.5;
  return clamp01(value);
}

// ---- 手写笔迹轮廓（perfect-freehand, MIT）----
// 参数与大屏 web/app.js、Android 端保持一致，保证同一笔迹三端一样。
const FREEHAND_THINNING = 0.6;
const FREEHAND_SMOOTHING = 0.5;
const FREEHAND_STREAMLINE = 0.5;

/** 判断整笔是否有真实压感（跨度 >= 0.015 或首点已偏离默认 0.5，避免中途切分支引起起笔闪动） */
function strokeHasRealPressure(points) {
  if (globalThis.InkRenderer?.hasRealPressure) return globalThis.InkRenderer.hasRealPressure(points);
  let min = 1;
  let max = 0;
  let nonDefault = false;
  for (const point of points) {
    const value = Number(point.p);
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
    if (Math.abs(value - 0.5) >= 0.015) nonDefault = true;
  }
  return points.length > 0 && (max - min >= 0.015 || nonDefault);
}

/** 用 perfect-freehand 生成一笔的轮廓并填充（输入先过统一的 InkRenderer 管线） */
function drawFreehandStroke(ctx, stroke, rect, width = stroke.width) {
  const points = stroke.points;
  if (points.length < 2) return;
  const hasPressure = strokeHasRealPressure(points);
  const renderer = globalThis.InkRenderer;
  const px = points.map((point) => ({
    x: rect.left + point.x * rect.width,
    y: rect.top + point.y * rect.height,
    p: hasPressure ? clamp01(Number(point.p) || 0.5) : 0.5,
    t: Number(point.t) || 0
  }));
  // 没有加载到 inkRenderer.js（旧缓存页面）时退回原来的直接调用，至少不会整笔消失
  const prepared = renderer
    ? renderer.prepare(px, width)
    : { points: px, size: width * 1.25 };
  if (!prepared || prepared.points.length === 0) return;
  // 高频采样起笔前几个点间距不足 1.2px 时，去重后只剩 1 点：画圆点兜底，避免起笔闪空一帧
  if (prepared.points.length === 1) {
    const only = prepared.points[0];
    ctx.beginPath();
    ctx.arc(only.x, only.y, Math.max(prepared.size / 2, 0.8), 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const outline = getStroke(prepared.points, {
    size: prepared.size,
    thinning: renderer ? renderer.constants.THINNING : FREEHAND_THINNING,
    smoothing: FREEHAND_SMOOTHING,
    streamline: FREEHAND_STREAMLINE,
    simulatePressure: renderer ? false : !hasPressure,
    start: { taper: 0, cap: true },
    end: { taper: 0, cap: true },
    last: true
  });
  if (outline.length < 2) {
    const only = prepared.points[0];
    ctx.beginPath();
    ctx.arc(only.x, only.y, Math.max(prepared.size / 2, 0.8), 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  outline.forEach(([x, y], index) => (index === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
  ctx.fill();
}

/** 在给定矩形内渲染一条归一化坐标笔迹（手写批注画板与课件预览共用同一套渲染口径）。 */
export function drawAnnotationStroke(ctx, stroke, rect) {
  if (!rect || !stroke?.points?.length) return;
  const ratio = stroke.isEraser ? (Number(stroke.width) || ERASER_WIDTH) / 2000 : (Number(stroke.width) || PEN_WIDTH) / 1500;
  const width = Math.max(0.8, ratio * Math.max(1, rect.width));
  const colorHex = stroke.colorHex || stroke.color || '#D00000';

  ctx.save();
  if (stroke.isEraser) {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = '#000';
    ctx.fillStyle = '#000';
  } else {
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = colorHex;
    ctx.fillStyle = colorHex;
  }
  ctx.lineWidth = width;
  if (!stroke.isEraser) {
    if (stroke.mode === 'dashed') ctx.setLineDash([width * 2.2, width * 1.6]);
    else if (stroke.mode === 'dashdot') ctx.setLineDash([width * 2.2, width * 1.2, 0.1, width * 1.2]);
    else if (stroke.mode === 'highlighter') { ctx.lineWidth = width * 5; ctx.globalAlpha = 0.45; }
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (!stroke.isEraser && stroke.mode === 'calligraphy') {
    const points = stroke.points.map((point) => ({
      x: rect.left + point.x * rect.width,
      y: rect.top + point.y * rect.height
    }));
    if (globalThis.InkRenderer?.fillCalligraphy) {
      globalThis.InkRenderer.fillCalligraphy(ctx, points, width);
    } else if (points.length > 1) {
      ctx.lineWidth = width;
      ctx.beginPath();
      points.forEach((point, index) => (index === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)));
      ctx.stroke();
    } else if (points.length === 1) {
      ctx.beginPath();
      ctx.arc(points[0].x, points[0].y, Math.max(width / 2, 1), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  const solidInk = !stroke.isEraser && (stroke.mode === 'solid' || !stroke.mode) && !stroke.lineMode;
  if (solidInk && stroke.points.length >= 2) {
    drawFreehandStroke(ctx, stroke, rect, width);
    ctx.restore();
    return;
  }

  if (stroke.points.length === 1) {
    const only = stroke.points[0];
    const dotWidth = solidInk && globalThis.InkRenderer?.initialWidth
      ? globalThis.InkRenderer.initialWidth(only, width)
      : ctx.lineWidth;
    ctx.beginPath();
    ctx.arc(
      rect.left + only.x * rect.width,
      rect.top + only.y * rect.height,
      Math.max(dotWidth / 2, 0.8),
      0,
      Math.PI * 2
    );
    ctx.fill();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  stroke.points.forEach((point, index) => {
    const x = rect.left + point.x * rect.width;
    const y = rect.top + point.y * rect.height;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.restore();
}

export class AnnotationBoard {
  /**
   * @param {object} options
   * @param {HTMLCanvasElement} options.canvas  叠加在内容之上的标注画布
   * @param {() => HTMLElement|null} options.getSurface 返回内容元素（<img> / 页面画布），用于坐标换算
   * @param {(payload: object) => void} options.emit 上报动作，由调用方补 page 后发给大屏
   * @param {(position: object|null) => void} [options.onHover] 手写笔悬停及书写位置回调
   * @param {() => void} [options.onChange] 笔迹数量变化回调（刷新工具栏可用态）
   */
  constructor(options = {}) {
    this.canvas = options.canvas;
    this.getSurface = options.getSurface || (() => null);
    this.getZoom = options.getZoom || (() => 1);
    this.emit = options.emit || (() => {});
    this.onHover = options.onHover || (() => {});
    this.onChange = options.onChange || (() => {});
    this.onImagesChange = options.onImagesChange || (() => {});
    this.onArcStatusChange = options.onArcStatusChange || (() => {});
    this.arcTool = new ArcToolSession({
      onStatusChange: (text, mode, step) => {
        this.onArcStatusChange(text, mode, step);
        this.invalidate();
      }
    });

    this.penMode = false;
    this.penType = 'pen';
    this.color = DEFAULT_COLOR;
    this.eraser = false;
    this.enabled = false;
    // 课件页插入图片（归一化坐标 0..1，相对 #contentRect()）
    this.images = [];
    this.editImages = false;
    this.selected = null;
    this.imageSeq = 0;
    this.imagePointers = new Map();
    this.imageDragged = false;
    this.imageCache = new Map();
    // 笔画粗细（三档）与最近一次指针压力：压力为 0.5 表示手指/电容笔
    this.penWidth = PEN_WIDTH;
    this.lastPressure = 0.5;

    this.strokes = [];
    this.redoStack = [];
    this.remoteStrokes = new Map();
    this.activeStroke = null;
    // 录制合成用：待更新区域、当前整笔范围（逻辑屏幕坐标）及整屏更新标记。
    this.inkDirty = null;
    this.activeInkBounds = null;
    this.inkFull = true;
    this.activePointerId = null;
    this.pointerInput = null;
    // 手指 / 鼠标待定落点：先记录落点，确认为绘制（移动超过阈值或直接抬手）才真正起笔，
    // 这样双指缩放/平移时第二指落下可直接丢弃落点，不会留下孤立的小点。
    // Apple Pencil 不走待定逻辑：pointerdown 立即起笔，保证每一笔都落得下来。
    this.hasPendingStart = false;
    this.pendingStart = null;
    this.pendingClientX = 0;
    this.pendingClientY = 0;
    this.pendingPoints = [];
    this.lastSyncAt = 0;
    this.lastSyncedPoint = null;
    this.strokeSeq = 0;
    this.straightenTimer = 0;
    this.straightenAnchor = null;
    this.lastStraightEmitAt = 0;

    this.ctx = this.canvas.getContext('2d');
    this.base = document.createElement('canvas');
    this.baseCtx = this.base.getContext('2d');
    this.frame = 0;
    this.dirty = true;
    this.lastContentKey = '';
    this.hoverPoint = null;
    this.hoverAlpha = 0;
    this.hoverFrame = 0;
    this.hoverFadeFrame = 0;
    this.hoverIdleTimer = 0;
    this.hoverAnnounced = false;
    this.hoverBlockPoint = null;
    this.hoverBlockUntil = 0;

    this.#bindPointerEvents();
  }

  // ---------------------------------------------------------------- 状态

  get count() {
    return this.strokes.length + this.remoteStrokes.size + (this.activeStroke ? 1 : 0);
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  get arcMode() {
    return this.arcTool.mode;
  }

  setArcMode(mode) {
    this.endActiveStroke(false);
    this.arcTool.setMode(mode);
    if (this.arcTool.active) {
      this.eraser = false;
      this.editImages = false;
      this.penMode = true;
    }
    this.requestFullRedraw();
    this.invalidate();
    this.onChange();
  }

  cancelArc() {
    if (!this.arcTool.cancel()) return false;
    this.requestFullRedraw();
    this.invalidate();
    this.onChange();
    return true;
  }

  setEnabled(enabled) {
    this.enabled = enabled === true;
    if (!this.enabled) {
      this.penMode = false;
      this.arcTool.cancel();
      this.#clearHover();
      this.endActiveStroke(false);
    }
    this.onChange?.();
  }

  setPenMode(on) {
    this.penMode = on === true;
    if (this.penMode) this.editImages = false;
    else this.arcTool.cancel();
    this.hoverBlockPoint = null;
    if (!this.penMode) this.#clearHover();
    if (!this.penMode) this.endActiveStroke(true);
    this.invalidate();
  }

  setColor(colorHex) {
    if (!colorHex) return;
    this.color = colorHex;
    this.eraser = false;
    this.editImages = false;
  }

  setPenType(type) {
    this.penType = PEN_TYPES.includes(type) ? type : 'pen';
    this.editImages = false;
  }

  setEraser(on) {
    this.eraser = on === true;
    if (this.eraser) {
      this.editImages = false;
      this.arcTool.setMode(null);
    }
  }

  /** 笔画粗细（CSS px）：细 / 中 / 粗三档由调用方决定 */
  setPenWidth(width) {
    const value = Number(width);
    if (Number.isFinite(value) && value > 0) this.penWidth = value;
  }

  /** 换图 / 翻页 / 换课件：丢弃笔迹且不产生同步副作用 */
  reset() {
    this.#clearHover();
    this.arcTool.cancel();
    this.endActiveStroke(false);
    this.strokes = [];
    this.redoStack = [];
    this.images = [];
    this.selected = null;
    this.editImages = false;
    this.imagePointers.clear();
    this.remoteStrokes.clear();
    this.pendingPoints = [];
    this.lastSyncedPoint = null;
    this.dirty = true;
    this.requestFullRedraw();
    this.invalidate();
    this.onChange();
  }

  replaceStrokes(list) {
    this.#clearHover();
    this.arcTool.cancel();
    this.endActiveStroke(false);
    this.strokes = Array.isArray(list) ? list.map((stroke) => ({ ...stroke, points: stroke.points.slice() })) : [];
    this.redoStack = [];
    this.remoteStrokes.clear();
    this.dirty = true;
    this.requestFullRedraw();
    this.invalidate();
    this.onChange();
  }

  /** 取出当前页笔迹用于缓存（大屏尚未结束的笔画先落盘，保证翻页后不丢） */
  currentStrokes() {
    this.endActiveStroke(false);
    this.#flushRemoteStrokes();
    return this.strokes.map((stroke) => ({ ...stroke, points: stroke.points.slice() }));
  }

  // ---------------------------------------------------------------- 页面插入图片

  #canvasToDataUrl(source) {
    if (typeof source?.toDataURL === 'function') {
      try { return source.toDataURL('image/jpeg', 0.86); } catch { /* ignore */ }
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

  setImages(list) {
    const entries = Array.isArray(list) ? list : [];
    const next = [];
    for (const raw of entries) {
      if (!raw) continue;
      const src = raw.url || raw.dataUrl || '';
      let image = raw.image || (src ? this.imageCache.get(src) : null) || null;
      const item = {
        id: raw.id || `pimg_${Date.now()}_${++this.imageSeq}`,
        x: Number(raw.x) || 0,
        y: Number(raw.y) || 0,
        w: Math.max(0.02, Number(raw.w) || 0.4),
        h: Math.max(0.02, Number(raw.h) || 0.4),
        file: raw.file || '',
        url: raw.url || '',
        dataUrl: raw.dataUrl || '',
        image
      };
      if (!image && src) {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => {
          this.imageCache.set(src, el);
          item.image = el;
          this.requestFullRedraw();
          this.invalidate();
        };
        el.src = src;
      }
      next.push(item);
    }
    this.images = next;
    this.selected = null;
    this.editImages = false;
    this.imagePointers.clear();
    this.requestFullRedraw();
    this.invalidate();
    this.onChange();
  }

  currentImages() {
    return this.images.map((item) => ({ ...item }));
  }

  exportImages() {
    return this.images.map((item) => {
      const out = {
        id: item.id,
        x: round4(item.x),
        y: round4(item.y),
        w: round4(item.w),
        h: round4(item.h)
      };
      if (item.file) out.file = item.file;
      if (item.url) out.url = item.url;
      if (!item.url && !item.file) {
        if (!item.dataUrl && item.image) item.dataUrl = this.#canvasToDataUrl(item.image);
        out.dataUrl = item.dataUrl;
      } else if (item.dirtyData && item.image) {
        item.dataUrl = this.#canvasToDataUrl(item.image);
        out.dataUrl = item.dataUrl;
      }
      return out;
    });
  }

  applySavedImages(savedList) {
    if (!Array.isArray(savedList)) return;
    const byId = new Map(savedList.map((s) => [s.id, s]));
    for (const item of this.images) {
      const match = byId.get(item.id);
      if (match) {
        item.file = match.file || item.file;
        item.url = match.url || item.url;
        item.dirtyData = false;
        item.dataUrl = '';
        if (item.url && item.image) this.imageCache.set(item.url, item.image);
      }
    }
  }

  addImage(canvas) {
    if (!canvas) return;
    this.endActiveStroke(true);
    const content = this.#contentRect() || { width: 1600, height: 900 };
    const iw = Math.max(1, canvas.naturalWidth || canvas.width || 1);
    const ih = Math.max(1, canvas.naturalHeight || canvas.height || 1);
    const fit = Math.min((content.width * 0.68) / iw, (content.height * 0.68) / ih);
    const w = Math.max(0.06, Math.min(1, (iw * fit) / Math.max(1, content.width)));
    const h = Math.max(0.06, Math.min(1, (ih * fit) / Math.max(1, content.height)));
    const entry = {
      id: `pimg_${Date.now()}_${++this.imageSeq}`,
      x: (1 - w) / 2,
      y: (1 - h) / 2,
      w,
      h,
      file: '',
      url: '',
      dataUrl: this.#canvasToDataUrl(canvas),
      dirtyData: true,
      image: canvas
    };
    this.images.push(entry);
    this.selected = entry;
    this.editImages = true;
    this.requestFullRedraw();
    this.invalidate();
    this.onChange();
    this.onImagesChange();
  }

  resizeImage(factor, notify = true) {
    const i = this.selected;
    if (!i) return;
    const nextW = Math.max(0.04, Math.min(2.5, i.w * factor));
    const ratio = nextW / Math.max(0.0001, i.w);
    const nextH = Math.max(0.04, Math.min(2.5, i.h * ratio));
    i.x -= (nextW - i.w) / 2;
    i.y -= (nextH - i.h) / 2;
    i.w = nextW;
    i.h = nextH;
    this.requestFullRedraw();
    this.invalidate();
    if (notify) this.onImagesChange();
  }

  rotateImage() {
    const i = this.selected;
    if (!i?.image) return;
    const sw = i.image.naturalWidth || i.image.width || 1;
    const sh = i.image.naturalHeight || i.image.height || 1;
    const c = document.createElement('canvas');
    c.width = sh;
    c.height = sw;
    const ctx = c.getContext('2d');
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(i.image, -sw / 2, -sh / 2, sw, sh);
    const content = this.#contentRect() || { width: 1600, height: 900 };
    const physW = i.w * content.width;
    const physH = i.h * content.height;
    const cx = i.x + i.w / 2;
    const cy = i.y + i.h / 2;
    const nextW = Math.max(0.04, physH / Math.max(1, content.width));
    const nextH = Math.max(0.04, physW / Math.max(1, content.height));
    i.image = c;
    i.dataUrl = this.#canvasToDataUrl(c);
    i.dirtyData = true;
    i.url = '';
    i.file = '';
    i.w = nextW;
    i.h = nextH;
    i.x = cx - nextW / 2;
    i.y = cy - nextH / 2;
    this.requestFullRedraw();
    this.invalidate();
    this.onChange();
    this.onImagesChange();
  }

  replaceSelectedImage(canvas) {
    const i = this.selected;
    if (!i || !canvas) return;
    const content = this.#contentRect() || { width: 1600, height: 900 };
    const cx = i.x + i.w / 2;
    const cy = i.y + i.h / 2;
    const physArea = Math.max(48 * 48, (i.w * content.width) * (i.h * content.height));
    const aspect = (canvas.width || 1) / Math.max(1, canvas.height || 1);
    const physW = Math.sqrt(physArea * aspect);
    const physH = physW / aspect;
    i.image = canvas;
    i.dataUrl = this.#canvasToDataUrl(canvas);
    i.dirtyData = true;
    i.url = '';
    i.file = '';
    i.w = Math.max(0.04, Math.min(2.5, physW / Math.max(1, content.width)));
    i.h = Math.max(0.04, Math.min(2.5, physH / Math.max(1, content.height)));
    i.x = cx - i.w / 2;
    i.y = cy - i.h / 2;
    this.requestFullRedraw();
    this.invalidate();
    this.onChange();
    this.onImagesChange();
  }

  removeImage() {
    if (!this.selected) return;
    this.images = this.images.filter((i) => i !== this.selected);
    this.selected = this.images.at(-1) || null;
    if (!this.images.length) this.editImages = false;
    this.requestFullRedraw();
    this.invalidate();
    this.onChange();
    this.onImagesChange();
  }

  // ---------------------------------------------------------------- 编辑

  undo() {
    if (this.arcTool.cancel()) {
      this.requestFullRedraw();
      this.invalidate();
      this.onChange();
      return true;
    }
    this.endActiveStroke(false);
    this.#flushRemoteStrokes();
    if (this.strokes.length === 0) return false;
    const removed = this.strokes.pop();
    if (removed) this.redoStack.push(removed);
    this.dirty = true;
    this.requestFullRedraw();
    this.invalidate();
    this.onChange();
    this.emit({ action: 'undo' });
    return true;
  }

  redo() {
    this.endActiveStroke(false);
    this.#flushRemoteStrokes();
    if (this.redoStack.length === 0) return false;
    const source = this.redoStack.pop();
    const id = `i${(this.strokeSeq += 1)}`;
    const stroke = {
      ...source,
      id,
      points: (source.points || []).map((p) => ({ ...p }))
    };
    this.strokes.push(stroke);
    this.dirty = true;
    this.requestFullRedraw();
    this.invalidate();
    this.onChange();
    const serialized = stroke.points.map(serializePoint);
    this.emit({
      action: 'begin',
      strokeId: id,
      colorHex: stroke.colorHex || stroke.color || DEFAULT_COLOR,
      width: stroke.width || PEN_WIDTH,
      isEraser: stroke.isEraser === true,
      mode: stroke.mode || 'solid',
      lineMode: stroke.lineMode === true,
      points: serialized.length ? serialized : [{ x: 0, y: 0, t: 0, p: 0.5 }]
    });
    this.emit({ action: 'end', strokeId: id });
    return true;
  }

  clear() {
    this.endActiveStroke(false);
    this.#flushRemoteStrokes();
    if (this.strokes.length === 0) return false;
    this.strokes = [];
    this.redoStack = [];
    this.dirty = true;
    this.requestFullRedraw();
    this.invalidate();
    this.onChange();
    this.emit({ action: 'clear' });
    return true;
  }

  /** 第二根手指落下 / 退出画笔时结束当前笔画 */
  endActiveStroke(notify = true) {
    const stroke = this.activeStroke;
    this.#clearStraightenHold();
    // 无论是否真正起笔，都必须释放指针占用并丢弃待定落点：
    // 只丢弃落点而不清 activePointerId，会让 pointerdown 里的
    // "if (this.activePointerId !== null) return" 一直命中，画笔从此再也起不了笔
    // （课件模式下双指缩放/平移后画笔失效就是这么来的）。
    this.pointerInput?.reset();
    this.activePointerId = null;
    if (this.arcTool.activePointerId !== null) this.arcTool.activePointerId = null;
    this.hasPendingStart = false;
    this.pendingStart = null;
    if (!stroke) {
      // 尚未真正起笔（只是落点）：丢弃落点，不产生孤立小点。
      // 双指缩放/平移时第二指落下走的就是这条路径。
      return;
    }
    // 收笔位置一定要发给大屏：最后一个移动点可能因为降采样阈值没进队列
    const lastPoint = stroke.points[stroke.points.length - 1];
    if (lastPoint && (!this.lastSyncedPoint ||
        lastPoint.x !== this.lastSyncedPoint.x || lastPoint.y !== this.lastSyncedPoint.y)) {
      this.pendingPoints.push(lastPoint);
    }
    this.#flushPendingPoints();
    this.lastSyncedPoint = null;
    // 落入缓存层后也更新整笔范围，单击画点与收笔无需等空闲心跳。
    this.markInkDirty(this.pendingClientX, this.pendingClientY);
    this.activeStroke = null;
    this.activeInkBounds = null;
    this.activePointerId = null;
    if (stroke.points.length > 0) {
      this.strokes.push(stroke);
      this.dirty = true;
    }
    if (notify) this.emit({ action: 'end', strokeId: stroke.id });
    this.invalidate();
    this.onChange();
  }

  // ---------------------------------------------------------------- 大屏回传

  applyRemote(payload) {
    if (!payload || typeof payload.action !== 'string') return;
    switch (payload.action) {
      case 'begin':
        this.#remoteBegin(payload);
        break;
      case 'points':
        this.#remotePoints(payload);
        break;
      case 'end':
        this.#remoteEnd(payload);
        break;
      case 'undo':
        this.#flushRemoteStrokes();
        if (this.strokes.length === 0) return;
        this.strokes.pop();
        this.dirty = true;
        this.invalidate();
        this.onChange();
        break;
      case 'clear':
        this.#flushRemoteStrokes();
        if (this.strokes.length === 0) return;
        this.strokes = [];
        this.dirty = true;
        this.invalidate();
        this.onChange();
        break;
      case 'straight': {
        const stroke = this.remoteStrokes.get(String(payload.strokeId || ''));
        if (!stroke) break;
        const points = Array.isArray(payload.points)
          ? payload.points.map(normalizeRemotePoint).filter(Boolean)
          : [];
        if (points.length < 2) break;
        stroke.points = points;
        if (payload.lineMode === true) stroke.lineMode = true;
        this.invalidate();
        this.onChange();
        break;
      }
      default:
        break;
    }
  }

  #remoteBegin(payload) {
    const first = normalizeRemotePoint(payload.points?.[0]);
    if (!first) return;
    const isEraser = payload.isEraser === true;
    const width = Number(payload.width);
    this.remoteStrokes.set(String(payload.strokeId || ''), {
      id: `v:${payload.strokeId}`,
      colorHex: isEraser ? ERASER_COLOR : String(payload.colorHex || payload.color || DEFAULT_COLOR),
      width: Number.isFinite(width) && width > 0 ? width : PEN_WIDTH,
      isEraser,
      mode: payload.mode || 'solid',
      lineMode: payload.lineMode === true,
      points: [first]
    });
    this.invalidate();
    // 通知外部：可能有笔迹了，需要把标注画布显示出来
    this.onChange();
  }

  #remotePoints(payload) {
    const stroke = this.remoteStrokes.get(String(payload.strokeId || ''));
    if (!stroke) return;
    const raw = Array.isArray(payload.points) ? payload.points : [];
    for (const item of raw) {
      const point = normalizeRemotePoint(item);
      if (point) {
        if (stroke.lineMode) stroke.points = [stroke.points[0], point];
        else stroke.points.push(point);
      }
    }
    this.invalidate();
  }

  #remoteEnd(payload) {
    const key = String(payload.strokeId || '');
    const stroke = this.remoteStrokes.get(key);
    if (!stroke) return;
    this.remoteStrokes.delete(key);
    if (stroke.points.length > 0) {
      this.strokes.push(stroke);
      this.dirty = true;
    }
    this.invalidate();
    this.onChange();
  }

  /** 撤销/清空前把大屏尚未结束的笔画落盘，保证两端笔迹栈一致、不会撤错笔画 */
  #flushRemoteStrokes() {
    if (this.remoteStrokes.size === 0) return;
    for (const stroke of this.remoteStrokes.values()) {
      if (stroke.points.length > 0) this.strokes.push(stroke);
    }
    this.remoteStrokes.clear();
    this.dirty = true;
  }

  // ---------------------------------------------------------------- 渲染

  /** 请求重绘（内容变换、窗口尺寸变化后调用） */
  invalidate() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  /** 是否还有一帧笔迹没画完（录制合成要等它画完再贴，避免贴到旧像素） */
  hasPendingRender() {
    return Boolean(this.frame);
  }

  /** Recording needs the latest ink pixels even when its RAF runs first. */
  flushPendingRender() {
    if (!this.frame) return;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.render();
  }

  /** 平滑、压感与收尖可能改变前面的点，录制需更新当前整笔的包围框。 */
  markInkDirty(clientX, clientY) {
    const point = layoutPoint({ x: clientX, y: clientY });
    clientX = point.x; clientY = point.y;
    if (this.eraser) {
      this.inkFull = true;
      return;
    }
    const radius = Math.max(8, this.penWidth / 2) + 20;
    const active = this.activeInkBounds || {
      left: clientX - radius, top: clientY - radius,
      right: clientX + radius, bottom: clientY + radius
    };
    active.left = Math.min(active.left, clientX - radius);
    active.top = Math.min(active.top, clientY - radius);
    active.right = Math.max(active.right, clientX + radius);
    active.bottom = Math.max(active.bottom, clientY + radius);
    this.activeInkBounds = active;
    const box = this.inkDirty;
    if (!box) {
      this.inkDirty = { ...active };
      return;
    }
    box.left = Math.min(box.left, active.left);
    box.top = Math.min(box.top, active.top);
    box.right = Math.max(box.right, active.right);
    box.bottom = Math.max(box.bottom, active.bottom);
  }

  /** 取走待重画的笔迹区域：'full' 整块重画，null 表示没变化 */
  takeInkDirty() {
    if (this.inkFull) {
      this.inkFull = false;
      this.inkDirty = null;
      return 'full';
    }
    const box = this.inkDirty;
    this.inkDirty = null;
    return box;
  }

  /** 撤销 / 清空 / 换页这类整块变化：下一帧整屏重画 */
  requestFullRedraw() {
    this.inkFull = true;
    this.inkDirty = null;
  }

  render() {
    const rect = layoutRect(this.canvas);
    const dpr = window.devicePixelRatio || 1;
    if (rect.width <= 0 || rect.height <= 0) return;

    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      this.base.width = width;
      this.base.height = height;
      this.dirty = true;
    }

    // 内容显示矩形变了（图片缩放/平移/旋转、课件翻页、容器尺寸变化）必须重建离屏层：
    // base 里存的是"按当时的显示矩形"投影出来的像素，不重建就会出现图片动了而笔迹不动的错位。
    const content = this.#contentRect();
    const key = content
      ? `${content.left.toFixed(2)}|${content.top.toFixed(2)}|${content.width.toFixed(2)}|${content.height.toFixed(2)}`
      : '';
    if (key !== this.lastContentKey) {
      this.lastContentKey = key;
      this.dirty = true;
    }

    if (this.dirty) {
      this.#renderBase(dpr, content);
      this.dirty = false;
    }

    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.drawImage(this.base, 0, 0, rect.width, rect.height);
    for (const stroke of this.remoteStrokes.values()) this.#drawStroke(ctx, stroke, content);
    if (this.activeStroke) this.#drawStroke(ctx, this.activeStroke, content);
    if (content && this.arcTool.inProgress) {
      const aspect = content.width / Math.max(1, content.height);
      const anchor = this.#inkAnchor();
      const ratio = Math.max(1, Math.min(200, this.penWidth / anchor)) / 1500;
      const lineWidth = Math.max(0.8, ratio * Math.max(1, content.width));
      this.arcTool.drawOverlay(ctx, {
        toScreen: (pt) => ({
          x: content.left + (pt.x / aspect) * content.width,
          y: content.top + pt.y * content.height
        }),
        color: this.color,
        lineWidth,
        penType: this.penType,
        isHighlighter: this.penType === 'highlighter'
      });
    }
    if (content && this.images.length) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-over';
      for (const item of this.images) {
        if (!item.image || !(item.image.naturalWidth || item.image.width)) continue;
        ctx.drawImage(
          item.image,
          content.left + item.x * content.width,
          content.top + item.y * content.height,
          item.w * content.width,
          item.h * content.height
        );
      }
      ctx.restore();
      if (this.editImages && this.selected) {
        const bx = content.left + this.selected.x * content.width;
        const by = content.top + this.selected.y * content.height;
        const bw = this.selected.w * content.width;
        const bh = this.selected.h * content.height;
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
    const showLocalHover = !document.documentElement.classList.contains('has-global-stylus-cursor')
      || document.getElementById('recordToggle')?.classList.contains('is-recording');
    if (showLocalHover && this.hoverPoint && this.hoverAlpha > 0.01 && content) {
      const hx = content.left + this.hoverPoint.x * content.width;
      const hy = content.top + this.hoverPoint.y * content.height;
      const hr = this.hoverPoint.radius * content.width;
      ctx.fillStyle = `rgba(239,35,60,${(0.24 * this.hoverAlpha).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(hx, hy, hr, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(190,18,42,${(0.88 * this.hoverAlpha).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(hx, hy, Math.max(2.2, hr * 0.24), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  #setHover(event) {
    if (!this.enabled || event.pointerType !== 'pen') return false;
    const touching = (event.buttons || 0) > 0 || this.activePointerId !== null;
    if (!touching && this.hoverBlockPoint) {
      const moved = Math.hypot(event.clientX - this.hoverBlockPoint.x, event.clientY - this.hoverBlockPoint.y);
      const inGuard = performance.now() < this.hoverBlockUntil;
      if ((inGuard && moved < 28) || moved < 14) return false;
      this.hoverBlockPoint = null;
      this.hoverBlockUntil = 0;
    }
    const point = this.#toNormalized(event.clientX, event.clientY);
    if (!point) { this.#fadeOutHover(); return true; }
    const content = this.#contentRect();
    if (!content || content.width <= 0) { this.#clearHover(); return true; }
    this.#cancelHoverFade();
    this.#markHoverDirty(this.hoverPoint);
    this.hoverPoint = { ...point, radius: 10 / content.width };
    this.hoverAlpha = 1;
    this.#markHoverDirty(this.hoverPoint);
    this.#queueHover(this.hoverPoint);
    if (this.hoverIdleTimer) clearTimeout(this.hoverIdleTimer);
    this.hoverIdleTimer = 0;
    if (!touching) {
      // 悬停静止或部分安卓设备移出感应区未触发 pointerleave 时，自动淡出红点，避免一直残留。
      this.hoverIdleTimer = window.setTimeout(() => {
        this.hoverIdleTimer = 0;
        this.#fadeOutHover();
      }, 650);
    }
    this.invalidate();
    return true;
  }

  // 位置圆属于临时叠加层：新旧位置都要补画，但不能扩大当前笔画的范围或存成笔迹。
  #markHoverDirty(point) {
    const surface = this.getSurface();
    if (!point || !surface) return;
    const rect = layoutRect(surface);
    const x = rect.left + point.x * rect.width;
    const y = rect.top + point.y * rect.height;
    const radius = point.radius * rect.width + 2;
    const box = { left: x - radius, top: y - radius, right: x + radius, bottom: y + radius };
    if (!this.inkDirty) this.inkDirty = box;
    else {
      this.inkDirty.left = Math.min(this.inkDirty.left, box.left);
      this.inkDirty.top = Math.min(this.inkDirty.top, box.top);
      this.inkDirty.right = Math.max(this.inkDirty.right, box.right);
      this.inkDirty.bottom = Math.max(this.inkDirty.bottom, box.bottom);
    }
  }

  #queueHover(point) {
    this.pendingHover = point;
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

  #cancelHoverFade() {
    if (this.hoverFadeFrame) cancelAnimationFrame(this.hoverFadeFrame);
    this.hoverFadeFrame = 0;
  }

  #fadeOutHover(durationMs = 280) {
    if (this.hoverFrame) cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = 0;
    this.pendingHover = null;
    if (this.hoverIdleTimer) clearTimeout(this.hoverIdleTimer);
    this.hoverIdleTimer = 0;
    if (this.hoverAnnounced) {
      this.hoverAnnounced = false;
      this.onHover(null);
    }
    if (!this.hoverPoint || this.hoverAlpha <= 0.01) {
      this.#cancelHoverFade();
      if (this.hoverPoint) {
        this.#markHoverDirty(this.hoverPoint);
        this.hoverPoint = null;
      }
      this.hoverAlpha = 0;
      this.invalidate();
      return;
    }
    this.#cancelHoverFade();
    const startAlpha = this.hoverAlpha;
    const startedAt = performance.now();
    const step = (now) => {
      const progress = Math.min(1, (now - startedAt) / durationMs);
      this.#markHoverDirty(this.hoverPoint);
      if (progress >= 1 || !this.hoverPoint) {
        this.hoverFadeFrame = 0;
        this.hoverPoint = null;
        this.hoverAlpha = 0;
        this.invalidate();
        return;
      }
      this.hoverAlpha = startAlpha * (1 - progress);
      this.invalidate();
      this.hoverFadeFrame = requestAnimationFrame(step);
    };
    this.hoverFadeFrame = requestAnimationFrame(step);
  }

  #hideHoverAfterPen() {
    this.hoverBlockPoint = null;
    this.hoverBlockUntil = 0;
    if (this.hoverIdleTimer) clearTimeout(this.hoverIdleTimer);
    // 提笔后若笔尖仍在 Wacom 悬停感应区则保持稳定显示，800ms 无新悬停事件时再淡出，避免每笔之间闪烁
    this.hoverIdleTimer = window.setTimeout(() => {
      this.hoverIdleTimer = 0;
      this.#fadeOutHover(280);
    }, 800);
  }

  #clearHover() {
    this.#cancelHoverFade();
    if (this.hoverFrame) cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = 0;
    this.pendingHover = null;
    if (this.hoverIdleTimer) clearTimeout(this.hoverIdleTimer);
    this.hoverIdleTimer = 0;
    const hadHover = Boolean(this.hoverPoint) || this.hoverAnnounced;
    if (this.hoverPoint) {
      this.#markHoverDirty(this.hoverPoint);
      this.hoverPoint = null;
    }
    this.hoverAlpha = 0;
    this.hoverAnnounced = false;
    if (!hadHover) return;
    this.onHover(null);
    this.invalidate();
  }

  #renderBase(dpr, content) {
    const ctx = this.baseCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.base.width, this.base.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const stroke of this.strokes) this.#drawStroke(ctx, stroke, content);
  }

  /** 内容元素相对标注画布的显示矩形（含旋转/缩放后的 AABB） */
  #contentRect() {
    const surface = this.getSurface();
    if (!surface) return null;
    const content = layoutRect(surface);
    if (content.width <= 0 || content.height <= 0) return null;
    const canvas = layoutRect(this.canvas);
    return {
      left: content.left - canvas.left,
      top: content.top - canvas.top,
      width: content.width,
      height: content.height
    };
  }

  #drawStroke(ctx, stroke, content) {
    drawAnnotationStroke(ctx, stroke, content || this.#contentRect());
  }

  // ---------------------------------------------------------------- 输入

  #bindPointerEvents() {
    const handleImagePointer = (event) => {
      if (!this.editImages) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const content = this.#contentRect();
      if (!content || content.width <= 0 || content.height <= 0) return;
      const canvasRect = layoutRect(this.canvas);
      const pt = layoutPoint(event);
      const lx = pt.x - canvasRect.left;
      const ly = pt.y - canvasRect.top;
      if (event.type === 'pointerdown') {
        if ((event.pointerType === 'mouse' || event.pointerType === 'pen') && event.button > 0) return;
        try { this.canvas.setPointerCapture(event.pointerId); } catch {}
        const nx = (lx - content.left) / content.width;
        const ny = (ly - content.top) / content.height;
        if (!this.imagePointers.size) {
          this.selected = [...this.images].reverse().find(
            (i) => nx >= i.x && nx <= i.x + i.w && ny >= i.y && ny <= i.y + i.h
          ) || null;
          this.invalidate();
          this.onChange();
        }
        this.imagePointers.set(event.pointerId, { x: lx, y: ly });
        this.imageDragged = false;
      } else if (event.type === 'pointermove') {
        const before = this.imagePointers.get(event.pointerId);
        if (!before) return;
        const other = [...this.imagePointers.entries()].find(([id]) => id !== event.pointerId)?.[1];
        if (this.selected) {
          if (other) {
            const dNow = Math.hypot(lx - other.x, ly - other.y);
            const dPrev = Math.max(1, Math.hypot(before.x - other.x, before.y - other.y));
            this.resizeImage(dNow / dPrev, false);
          } else {
            this.selected.x += (lx - before.x) / content.width;
            this.selected.y += (ly - before.y) / content.height;
            this.requestFullRedraw();
            this.invalidate();
          }
          this.imageDragged = true;
        }
        this.imagePointers.set(event.pointerId, { x: lx, y: ly });
      } else {
        this.imagePointers.delete(event.pointerId);
        if (this.imageDragged && !this.imagePointers.size) {
          this.imageDragged = false;
          this.onImagesChange();
        }
      }
    };
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      this.canvas.addEventListener(type, handleImagePointer, { capture: true, passive: false });
    }
    this.canvas.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'touch') return;
      if (!this.enabled || !this.penMode || this.eraser || this.editImages) return;
      if (!this.arcTool.active || !this.arcTool.inProgress || this.arcTool.activePointerId !== null) return;
      const iso = this.#toIsoClamped(event.clientX, event.clientY);
      if (!iso) return;
      if (this.arcTool.pointerMove(ARC_HOVER_POINTER, iso, { x: event.clientX, y: event.clientY })) {
        this.invalidate();
      }
    });
    this.pointerInput = bindStrokePointerInput(this.canvas, {
      onStart: (event, pointerType) => this.#pointerStart(event, pointerType),
      onMove: (event) => this.#pointerMove(event),
      onEnd: (event, info) => this.#pointerEnd(event, info),
      onHover: (event) => this.#setHover(event),
      onLeave: (event) => {
        if (event.pointerType === 'touch') return;
        this.hoverBlockPoint = null;
        this.hoverBlockUntil = 0;
        this.#fadeOutHover(220);
      },
      onPenUp: (event) => this.#hideHoverAfterPen(event)
    });
  }

  #pointerStart(event, pointerType) {
    if (!canWrite(event)) return false;
    if (!this.penMode || !this.enabled) return false;
    const point = (this.arcTool.active && !this.eraser && this.arcTool.inProgress)
      ? this.#toNormalizedClamped(event.clientX, event.clientY)
      : this.#toNormalized(event.clientX, event.clientY);
    if (!point) return false;
    if (this.arcTool.active && !this.eraser) {
      const iso = this.#normToIso(point);
      if (!iso) return false;
      this.activePointerId = event.pointerId;
      if (pointerType === 'pen') this.#setHover(event);
      else this.#clearHover();
      // bindStrokePointerInput 可能在 pointerdown 后交接给 touchmove/touchend（pointerId 会变成 touch.identifier），
      // 传稳定令牌 ARC_ACTIVE_POINTER，避免无悬停定位笔或触控笔在交接后丢失后续拖动与抬笔。
      this.arcTool.pointerDown(ARC_ACTIVE_POINTER, iso, { x: event.clientX, y: event.clientY });
      this.invalidate();
      return true;
    }
    const isPen = pointerType === 'pen';
    this.activePointerId = event.pointerId;
    this.lastPressure = eventPressure(event);
    this.pendingStartTime = event.timeStamp;
    this.pendingClientX = event.clientX;
    this.pendingClientY = event.clientY;
    if (isPen) {
      // 手写笔立即起笔：不吃 6px 起笔阈值，也不依赖后续 pointermove 才能留下笔迹
      this.hasPendingStart = false;
      this.pendingStart = null;
      this.pendingPoints = [];
      this.hoverBlockPoint = null;
      this.hoverBlockUntil = 0;
      this.#setHover(event);
      this.#beginStroke(point);
      return true;
    }
    this.#clearHover();
    this.pendingStart = point;
    this.hasPendingStart = true;
    return true;
  }

  #pointerMove(event) {
    if (event.pointerType === 'pen') this.#setHover(event);
    if (this.arcTool.active && !this.eraser) {
      const iso = this.#toIsoClamped(event.clientX, event.clientY);
      if (iso && this.arcTool.pointerMove(ARC_ACTIVE_POINTER, iso, { x: event.clientX, y: event.clientY })) {
        this.invalidate();
      }
      return;
    }
    if (this.activeStroke?.straightened) {
      this.lastPressure = eventPressure(event);
      this.#moveStraightTail(event.clientX, event.clientY, event.timeStamp, false);
      return;
    }
    if (this.hasPendingStart) {
      const dx = event.clientX - this.pendingClientX;
      const dy = event.clientY - this.pendingClientY;
      if (dx * dx + dy * dy < START_STROKE_SLOP_PX * START_STROKE_SLOP_PX) return;
      // 确认为绘制：以最初落点起笔，再补上当前这个点
      this.hasPendingStart = false;
      this.#beginStroke(this.pendingStart);
      this.pendingStart = null;
    }
    if (!this.activeStroke) return;
    this.lastPressure = eventPressure(event);
    this.#extendStroke(event.clientX, event.clientY, event.timeStamp);
    // 录制时按这一小段的位置增量合成画面，不必整屏重画
    this.markInkDirty(event.clientX, event.clientY);
    this.#noteTailHold(event.clientX, event.clientY);
  }

  #pointerEnd(event, { cancelled, pointerType }) {
    const isPen = pointerType === 'pen';
    // 抬笔即收起位置光点（含大屏同步）；Safari 在抬笔后可能补发同位置的 hover 移动，
    // 先屏蔽原点附近 12px 内的 hover，避免红点立刻重新出现；笔真正移动/悬停后再显示
    if (isPen) this.#hideHoverAfterPen(event);
    if (this.arcTool.active && !this.eraser) {
      const iso = this.#toIsoClamped(event.clientX, event.clientY);
      const res = this.arcTool.pointerUp(ARC_ACTIVE_POINTER, iso, { cancelled });
      this.activePointerId = null;
      if (res.committed) {
        this.#commitArcPoints(res.points);
      } else {
        this.invalidate();
      }
      return;
    }
    if (this.hasPendingStart) {
      this.hasPendingStart = false;
      const start = this.pendingStart;
      this.pendingStart = null;
      if (!cancelled) {
        // 单指点击且未移动：补画一个点，保留"单击画点"的能力
        this.#beginStroke(start);
      }
      this.endActiveStroke(!cancelled);
      return;
    }
    if (this.activeStroke) {
      if (!cancelled) {
        this.lastPressure = eventPressure(event);
        if (this.activeStroke.straightened) {
          this.#moveStraightTail(event.clientX, event.clientY, event.timeStamp, true);
        } else {
          this.#extendStroke(event.clientX, event.clientY, event.timeStamp);
          this.markInkDirty(event.clientX, event.clientY);
        }
      }
      this.endActiveStroke(true);
      return;
    }
    this.activePointerId = null;
  }

  #clearStraightenHold() {
    if (this.straightenTimer) clearTimeout(this.straightenTimer);
    this.straightenTimer = 0;
    this.straightenAnchor = null;
    this.lastStraightEmitAt = 0;
  }

  #noteTailHold(clientX, clientY) {
    const stroke = this.activeStroke;
    if (!stroke || stroke.isEraser || stroke.straightened) return;
    const anchor = this.straightenAnchor;
    if (anchor && Math.hypot(clientX - anchor.x, clientY - anchor.y) <= STRAIGHTEN_RADIUS_PX) return;
    this.straightenAnchor = { x: clientX, y: clientY };
    if (this.straightenTimer) clearTimeout(this.straightenTimer);
    this.straightenTimer = setTimeout(() => {
      this.straightenTimer = 0;
      this.straightenAnchor = null;
      this.#maybeStraightenStroke();
    }, STRAIGHTEN_HOLD_MS);
  }

  #maybeStraightenStroke() {
    const stroke = this.activeStroke;
    if (!stroke || stroke.isEraser || stroke.straightened) return;
    const points = stroke.points;
    if (!points || points.length < 2) return;
    const rect = this.#contentRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const first = points[0];
    const last = points[points.length - 1];
    const dx = (last.x - first.x) * rect.width;
    const dy = (last.y - first.y) * rect.height;
    const length = Math.hypot(dx, dy);
    if (length < STRAIGHTEN_MIN_LENGTH_PX) return;
    let maxDeviation = 0;
    for (let i = 1; i < points.length - 1; i += 1) {
      const px = (points[i].x - first.x) * rect.width;
      const py = (points[i].y - first.y) * rect.height;
      const deviation = Math.abs(dx * py - dy * px) / length;
      if (deviation > maxDeviation) maxDeviation = deviation;
    }
    if (maxDeviation > Math.max(STRAIGHTEN_MIN_DEVIATION_PX, length * STRAIGHTEN_MAX_DEVIATION_RATIO)) return;
    this.#clearStraightenHold();
    stroke.points = [first, last];
    stroke.lineMode = true;
    stroke.straightened = true;
    this.pendingPoints = [];
    this.lastSyncedPoint = last;
    this.activeInkBounds = null;
    this.requestFullRedraw();
    this.inkFull = true;
    this.invalidate();
    this.lastStraightEmitAt = performance.now();
    this.emit({
      action: 'straight',
      strokeId: stroke.id,
      lineMode: true,
      points: [serializePoint(first), serializePoint(last)]
    });
    this.onChange();
  }

  #toNormalizedClamped(clientX, clientY) {
    const surface = this.getSurface();
    if (!surface) return null;
    const rect = layoutRect(surface);
    if (rect.width <= 0 || rect.height <= 0) return null;
    const point = layoutPoint({ x: clientX, y: clientY });
    return {
      x: clamp01((point.x - rect.left) / rect.width),
      y: clamp01((point.y - rect.top) / rect.height)
    };
  }

  #contentAspect() {
    const content = this.#contentRect();
    if (!content || content.width <= 0 || content.height <= 0) return 1;
    return content.width / content.height;
  }

  #normToIso(point) {
    if (!point) return null;
    return { x: point.x * this.#contentAspect(), y: point.y };
  }

  #toIsoClamped(clientX, clientY) {
    const pt = this.#toNormalizedClamped(clientX, clientY);
    return pt ? this.#normToIso(pt) : null;
  }

  #commitArcPoints(isoPoints) {
    if (!Array.isArray(isoPoints) || isoPoints.length < 2) return;
    const aspect = this.#contentAspect();
    const points = isoPoints.map((pt) => ({
      x: clamp01(pt.x / aspect),
      y: clamp01(pt.y),
      t: 0,
      p: 0.5
    }));
    this.redoStack = [];
    const id = `i${(this.strokeSeq += 1)}`;
    const anchor = this.#inkAnchor();
    const mode = this.penType === 'highlighter'
      ? 'highlighter'
      : (this.penType === 'calligraphy' ? 'calligraphy' : 'solid');
    const stroke = {
      id,
      colorHex: this.color,
      width: Math.max(1, Math.min(200, this.penWidth / anchor)),
      inkZoom: anchor,
      isEraser: false,
      mode,
      lineMode: true,
      points
    };
    this.strokes.push(stroke);
    this.dirty = true;
    this.requestFullRedraw();
    this.invalidate();
    this.onChange();
    const serialized = points.map(serializePoint);
    this.emit({
      action: 'begin',
      strokeId: id,
      colorHex: stroke.colorHex,
      width: stroke.width,
      isEraser: false,
      mode,
      lineMode: true,
      points: serialized
    });
    this.emit({ action: 'end', strokeId: id });
  }

  #moveStraightTail(clientX, clientY, timeStamp, forceEmit = false) {
    const stroke = this.activeStroke;
    if (!stroke?.straightened) return;
    const point = this.#toNormalizedClamped(clientX, clientY);
    if (!point) return;
    const start = stroke.points[0];
    point.t = Math.max(0, Math.round((Number.isFinite(timeStamp) ? timeStamp : performance.now()) - (this.strokeStartedAt || performance.now())));
    point.p = this.lastPressure;
    stroke.points = [start, point];
    this.lastSyncedPoint = point;
    this.activeInkBounds = null;
    this.inkFull = true;
    this.inkDirty = null;
    const now = performance.now();
    if (forceEmit || now - this.lastStraightEmitAt >= STRAIGHT_SYNC_INTERVAL_MS) {
      this.lastStraightEmitAt = now;
      this.emit({
        action: 'straight',
        strokeId: stroke.id,
        lineMode: true,
        points: [serializePoint(start), serializePoint(point)]
      });
    }
    this.invalidate();
  }

  #toNormalized(clientX, clientY) {
    const surface = this.getSurface();
    if (!surface) return null;
    const rect = layoutRect(surface);
    if (rect.width <= 0 || rect.height <= 0) return null;
    const point = layoutPoint({ x: clientX, y: clientY });
    const x = (point.x - rect.left) / rect.width;
    const y = (point.y - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x, y };
  }

  /**
   * 本页笔迹的"锚定缩放"：以本页第一笔落下时的图像缩放为准。
   * 每笔宽度 = 画笔档位 / 锚定缩放，保证：
   *  - 单题图与整张试卷第一笔的屏幕线宽相同；
   *  - 想更细就把图放大再落第一笔；
   *  - 高分辨率整张试卷放大后，笔迹不会跟着变得很粗。
   */
  #inkAnchor() {
    const first = this.strokes.find((stroke) => !stroke.isEraser);
    if (first) {
      const stored = Number(first.inkZoom);
      if (Number.isFinite(stored) && stored > 0) return stored;
      if (Number(first.width) > 0) return Math.min(8, Math.max(1, this.penWidth / first.width));
      return 1;
    }
    const zoom = Number(this.getZoom?.());
    return Number.isFinite(zoom) && zoom > 0 ? Math.min(8, zoom) : 1;
  }

  #beginStroke(point) {
    this.redoStack = [];
    const id = `i${(this.strokeSeq += 1)}`;
    // 时间基准用"落指那一刻"，不是真正起笔的这一帧：
    // 起笔要等移动超过 6px 才发生，若以此刻为基准，第二个点的 dt≈0，
    // 速度被算成无穷大、线宽瞬间压到最细，看起来就是起笔处跳变。
    this.strokeStartedAt = Number.isFinite(this.pendingStartTime) ? this.pendingStartTime : performance.now();
    point.t = 0;
    point.p = this.lastPressure;
    const anchor = this.#inkAnchor();
    const mode = this.eraser || this.penType === 'pen' ? 'solid' : this.penType;
    const stroke = {
      id,
      colorHex: this.eraser ? ERASER_COLOR : this.color,
      width: this.eraser ? ERASER_WIDTH : Math.max(1, Math.min(200, this.penWidth / anchor)),
      inkZoom: anchor,
      isEraser: this.eraser,
      mode,
      lineMode: false,
      points: [point]
    };
    this.activeStroke = stroke;
    this.activeInkBounds = null;
    this.markInkDirty(this.pendingClientX, this.pendingClientY);
    // begin 已携带起点，无需再放入待发队列，避免首帧把起点重复发给大屏
    this.pendingPoints = [];
    this.lastSyncedPoint = point;
    this.lastSyncAt = performance.now();
    this.emit({
      action: 'begin',
      strokeId: id,
      colorHex: stroke.colorHex,
      width: stroke.width,
      isEraser: stroke.isEraser,
      mode,
      lineMode: false,
      points: [{ x: round4(point.x), y: round4(point.y), t: 0, p: round4(point.p) }]
    });
    this.invalidate();
    this.onChange();
  }

  #extendStroke(clientX, clientY, timeStamp) {
    const stroke = this.activeStroke;
    if (!stroke) return;
    const point = this.#toNormalized(clientX, clientY);
    if (!point) return;
    const last = stroke.points[stroke.points.length - 1];
    const dx = point.x - last.x;
    const dy = point.y - last.y;
    if (dx * dx + dy * dy < MIN_POINT_DISTANCE * MIN_POINT_DISTANCE) return;

    point.t = Math.max(0, Math.round((Number.isFinite(timeStamp) ? timeStamp : performance.now()) - (this.strokeStartedAt || performance.now())));
    point.p = this.lastPressure;
    stroke.points.push(point);
    this.pendingPoints.push(point);

    const now = performance.now();
    if (now - this.lastSyncAt >= SYNC_INTERVAL_MS || this.pendingPoints.length >= MAX_PENDING_POINTS) {
      this.#flushPendingPoints();
      this.lastSyncAt = now;
    }
    this.invalidate();
  }

  #flushPendingPoints() {
    const stroke = this.activeStroke;
    if (!stroke || this.pendingPoints.length === 0) return;
    // 本地按全部采样点渲染，发给大屏时按像素距离抽稀（1920 宽约 2.3px 一个点）。
    // 大屏用同一套 InkRenderer 重采样回 1px 再平滑，形状与粗细不变，报文约为 1/4。
    const batch = [];
    let last = this.lastSyncedPoint;
    for (let index = 0; index < this.pendingPoints.length; index += 1) {
      const point = this.pendingPoints[index];
      const isLast = index === this.pendingPoints.length - 1;
      if (!isLast && last) {
        const dx = point.x - last.x;
        const dy = point.y - last.y;
        if (dx * dx + dy * dy < SYNC_MIN_DISTANCE * SYNC_MIN_DISTANCE) continue;
      }
      batch.push(point);
      last = point;
    }
    this.pendingPoints = [];
    if (batch.length === 0) return;
    this.lastSyncedPoint = last;
    this.emit({
      action: 'points',
      strokeId: stroke.id,
      points: batch.map((point) => ({ x: round4(point.x), y: round4(point.y), t: point.t || 0, p: round4(point.p ?? 0.5) }))
    });
  }
}

