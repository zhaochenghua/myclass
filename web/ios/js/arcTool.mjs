// 圆弧绘制工具（三点圆弧 / 圆心半径圆弧）
// 几何计算全部在等比例二维坐标系（isotropic units）中进行，避免非 1:1 画布把圆弧拉成椭圆。

const TAU = Math.PI * 2;
const DRAG_CONFIRM_PX = 22;
const FULL_CIRCLE_SNAP_RAD = (4 * Math.PI) / 180;
const FULL_CIRCLE_MIN_RAD = (315 * Math.PI) / 180;
const MIN_COMMIT_SWEEP_RAD = (1.2 * Math.PI) / 180;

export const ARC_MODES = ['three-point', 'center-radius'];

function normPos(angle) {
  return ((angle % TAU) + TAU) % TAU;
}

/** 将角度差折叠到 (-PI, PI] */
export function shortestAngleDelta(from, to) {
  let d = (to - from) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d <= -Math.PI) d += TAU;
  return d;
}

/**
 * 三点圆弧：起点 p1、终点 p2、弧上经过点 p3（均在等比例坐标系中）。
 * 三点几乎共线时平滑退化为直线段，避免数值爆炸。
 */
export function computeThreePointArc(p1, p2, p3) {
  if (!p1 || !p2 || !p3) return null;
  const ax = p1.x;
  const ay = p1.y;
  const bx = p2.x;
  const by = p2.y;
  const cx = p3.x;
  const cy = p3.y;
  const chord = Math.hypot(bx - ax, by - ay);
  if (chord < 1e-5) return null;

  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-6 * chord * chord) {
    return { kind: 'line', p1, p2 };
  }

  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  if (!Number.isFinite(ux) || !Number.isFinite(uy)) {
    return { kind: 'line', p1, p2 };
  }
  const r = Math.hypot(ax - ux, ay - uy);
  if (!Number.isFinite(r) || r < 1e-5 || r > chord * 200) {
    return { kind: 'line', p1, p2 };
  }

  const a1 = Math.atan2(ay - uy, ax - ux);
  const a2Ang = Math.atan2(by - uy, bx - ux);
  const a3 = Math.atan2(cy - uy, cx - ux);

  const ccwTo2 = normPos(a2Ang - a1);
  const ccwTo3 = normPos(a3 - a1);
  const sweep = ccwTo3 <= ccwTo2 ? ccwTo2 : -(TAU - ccwTo2);

  return {
    kind: 'arc',
    cx: ux,
    cy: uy,
    r,
    startAngle: a1,
    sweep,
    p1,
    p2,
    p3
  };
}

/**
 * 圆心半径圆弧：圆心 center、起点 startPt、扫过角度 sweep（弧度，正为顺时针屏幕坐标/数学逆时针）。
 */
export function computeCenterRadiusArc(center, startPt, sweep) {
  if (!center || !startPt) return null;
  const r = Math.hypot(startPt.x - center.x, startPt.y - center.y);
  if (!Number.isFinite(r) || r < 1e-5) return null;
  const startAngle = Math.atan2(startPt.y - center.y, startPt.x - center.x);
  const clampedSweep = Math.max(-TAU, Math.min(TAU, Number(sweep) || 0));
  const endAngle = startAngle + clampedSweep;
  const endPt = {
    x: center.x + r * Math.cos(endAngle),
    y: center.y + r * Math.sin(endAngle)
  };
  return {
    kind: 'arc',
    cx: center.x,
    cy: center.y,
    r,
    startAngle,
    sweep: clampedSweep,
    p1: startPt,
    p2: endPt
  };
}

/** 将圆弧/退化直线采样为平滑点列 */
export function sampleArcGeometry(geom) {
  if (!geom) return [];
  if (geom.kind === 'line') {
    return [{ x: geom.p1.x, y: geom.p1.y }, { x: geom.p2.x, y: geom.p2.y }];
  }
  const absSweep = Math.abs(geom.sweep);
  if (absSweep < 1e-4) {
    return [{ x: geom.p1.x, y: geom.p1.y }];
  }
  const steps = Math.max(16, Math.min(180, Math.ceil(absSweep / (Math.PI / 45))));
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const angle = geom.startAngle + (geom.sweep * i) / steps;
    pts.push({
      x: geom.cx + geom.r * Math.cos(angle),
      y: geom.cy + geom.r * Math.sin(angle)
    });
  }
  return pts;
}

/**
 * 圆弧交互状态机（同时支持三点圆弧与圆心半径圆弧，兼容手写笔/鼠标悬停与纯触屏拖动）。
 */
export class ArcToolSession {
  constructor({ onStatusChange } = {}) {
    this.mode = null; // null | 'three-point' | 'center-radius'
    this.step = 0; // 0: 等待第1点, 1: 已有第1点等待第2点, 2: 已有第1、2点等待第3点/终点
    this.p1 = null; // three-point: 起点 | center-radius: 圆心
    this.p2 = null; // three-point: 终点 | center-radius: 半径起点
    this.cursor = null; // 当前指针位置（等比例坐标）
    this.activePointerId = null;
    this.stepAtDown = 0;
    this.downScreen = null;
    this.dragged = false;
    // 圆心半径模式的连续角度累计
    this.sweep = 0;
    this.lastAngle = null;
    this.onStatusChange = onStatusChange || (() => {});
  }

  get active() {
    return ARC_MODES.includes(this.mode);
  }

  get inProgress() {
    return this.step > 0;
  }

  setMode(mode) {
    const next = ARC_MODES.includes(mode) ? mode : null;
    if (this.mode === next) return;
    this.mode = next;
    this.cancel();
    this.#notifyStatus();
  }

  cancel() {
    const had = this.step > 0 || this.activePointerId !== null || this.cursor !== null;
    this.step = 0;
    this.p1 = null;
    this.p2 = null;
    this.cursor = null;
    this.activePointerId = null;
    this.stepAtDown = 0;
    this.downScreen = null;
    this.dragged = false;
    this.sweep = 0;
    this.lastAngle = null;
    if (had) this.#notifyStatus();
    return had;
  }

  /** 返回当前步骤提示文案，供画板上方小胶囊显示 */
  getStatusText() {
    if (!this.active) return '';
    if (this.mode === 'three-point') {
      if (this.step === 0) return '三点圆弧：点击起点（或按住拖到终点）';
      if (this.step === 1) return '三点圆弧：点击或按住拖动定终点';
      return '三点圆弧：按住拖动或点击确定弧度';
    }
    if (this.step === 0) return '圆心圆弧：点击圆心（或按住拖出半径）';
    if (this.step === 1) return '圆心圆弧：点击或按住拖动定半径起点';
    const deg = Math.round((Math.abs(this.sweep) * 180) / Math.PI);
    return deg > 0 ? `圆心圆弧：按住拖动定终点（${deg}°）` : '圆心圆弧：按住拖动或点击定终点';
  }

  #notifyStatus() {
    this.onStatusChange(this.getStatusText(), this.mode, this.step);
  }

  #updateSweepForCursor(isoPt, { resetFromStart = false } = {}) {
    if (!this.p1 || !this.p2 || !isoPt) return;
    const angle = Math.atan2(isoPt.y - this.p1.y, isoPt.x - this.p1.x);
    const startAngle = Math.atan2(this.p2.y - this.p1.y, this.p2.x - this.p1.x);
    if (resetFromStart || this.lastAngle === null) {
      this.sweep = shortestAngleDelta(startAngle, angle);
      this.lastAngle = angle;
      return;
    }
    const delta = shortestAngleDelta(this.lastAngle, angle);
    this.sweep = Math.max(-TAU, Math.min(TAU, this.sweep + delta));
    this.lastAngle = angle;
  }

  pointerDown(pointerId, isoPt, screenPt) {
    if (!this.active || !isoPt) return false;
    this.activePointerId = pointerId;
    this.stepAtDown = this.step;
    this.downScreen = screenPt ? { x: screenPt.x, y: screenPt.y } : null;
    this.dragged = false;
    this.cursor = isoPt;

    if (this.step === 0) {
      this.p1 = isoPt;
      this.step = 1;
      this.#notifyStatus();
      return true;
    }
    if (this.step === 1) {
      // 等待第2点确认（松手时锁定 p2）
      return true;
    }
    if (this.step === 2) {
      if (this.mode === 'center-radius') {
        this.#updateSweepForCursor(isoPt, { resetFromStart: this.lastAngle === null });
        this.#notifyStatus();
      }
      return true;
    }
    return false;
  }

  pointerMove(pointerId, isoPt, screenPt) {
    if (!this.active || !isoPt) return false;
    const isTracked = this.activePointerId !== null && pointerId === this.activePointerId;
    const isHover = this.activePointerId === null && this.step > 0;
    if (!isTracked && !isHover) return false;

    this.cursor = isoPt;
    if (isTracked && this.downScreen && screenPt) {
      if (Math.hypot(screenPt.x - this.downScreen.x, screenPt.y - this.downScreen.y) >= DRAG_CONFIRM_PX) {
        this.dragged = true;
      }
    }
    if (this.step === 2 && this.mode === 'center-radius') {
      this.#updateSweepForCursor(isoPt, { resetFromStart: false });
      this.#notifyStatus();
    }
    return true;
  }

  /**
   * 指针抬起或取消。若圆弧完成则返回 { committed: true, points, geom }，否则返回 { committed: false }。
   */
  pointerUp(pointerId, isoPt, { cancelled = false } = {}) {
    if (!this.active || this.activePointerId === null || pointerId !== this.activePointerId) {
      return { committed: false, handled: false };
    }
    this.activePointerId = null;
    const wasDragged = this.dragged;
    this.dragged = false;
    this.downScreen = null;

    if (cancelled) {
      this.cancel();
      return { committed: false, handled: true };
    }
    if (isoPt) this.cursor = isoPt;

    if (this.step === 1) {
      // 既支持“第1次按下拖动到第2点松手”，也支持“先点第1点、再点/拖第2点”
      const dist = this.p1 && this.cursor ? Math.hypot(this.cursor.x - this.p1.x, this.cursor.y - this.p1.y) : 0;
      const shouldLockP2 = this.stepAtDown === 0 ? (wasDragged && dist > 1e-4) : dist > 1e-4;
      if (shouldLockP2) {
        this.p2 = this.cursor;
        this.step = 2;
        this.sweep = 0;
        this.lastAngle = null;
        this.#notifyStatus();
      }
      return { committed: false, handled: true };
    }

    if (this.step === 2) {
      if (this.mode === 'three-point') {
        const nearP1 = this.p1 && Math.hypot(this.cursor.x - this.p1.x, this.cursor.y - this.p1.y) < 1e-4;
        const nearP2 = this.p2 && Math.hypot(this.cursor.x - this.p2.x, this.cursor.y - this.p2.y) < 1e-4;
        if (nearP1 || nearP2) {
          // 无定位笔落在端点附近未拖开时保留已定好的两点，方便重新拖动确定弧度
          return { committed: false, handled: true };
        }
      }
      const geom = this.previewGeometry();
      if (!geom) {
        return { committed: false, handled: true };
      }
      if (this.mode === 'center-radius' && geom.kind === 'arc' && Math.abs(geom.sweep) < MIN_COMMIT_SWEEP_RAD) {
        // 无定位笔点在半径起点准备拖动但尚未扫开角度时，保留圆心与半径，不误清进度
        return { committed: false, handled: true };
      }
      // 圆心半径模式：若扫过接近整圆（>315° 且距离 360° 不足 4°），自动闭合为整圆
      let finalGeom = geom;
      if (this.mode === 'center-radius' && geom.kind === 'arc') {
        const abs = Math.abs(geom.sweep);
        if (abs >= FULL_CIRCLE_MIN_RAD && Math.abs(TAU - abs) <= FULL_CIRCLE_SNAP_RAD) {
          finalGeom = computeCenterRadiusArc(this.p1, this.p2, geom.sweep >= 0 ? TAU : -TAU);
        }
      }
      const points = sampleArcGeometry(finalGeom);
      this.cancel();
      return {
        committed: points.length >= 2,
        handled: true,
        points,
        geom: finalGeom
      };
    }

    return { committed: false, handled: true };
  }

  /** 计算当前预览几何对象（step === 2 时返回圆弧/直线，否则 null） */
  previewGeometry() {
    if (!this.active || this.step !== 2 || !this.p1 || !this.p2 || !this.cursor) return null;
    if (this.mode === 'three-point') {
      return computeThreePointArc(this.p1, this.p2, this.cursor);
    }
    if (this.mode === 'center-radius') {
      if (this.lastAngle === null) {
        this.#updateSweepForCursor(this.cursor, { resetFromStart: true });
      }
      return computeCenterRadiusArc(this.p1, this.p2, this.sweep);
    }
    return null;
  }

  /**
   * 在画布上绘制辅助几何线（参考圆、半径线、控制点）和实时圆弧预览。
   * @param {CanvasRenderingContext2D} ctx
   * @param {{ toScreen: (pt: {x:number,y:number}) => {x:number,y:number}, color: string, lineWidth: number, isHighlighter?: boolean }} opts
   */
  drawOverlay(ctx, { toScreen, color = '#D00000', lineWidth = 4, penType = 'pen', isHighlighter = false }) {
    if (!this.active || this.step === 0 || !this.p1) return;
    const highlighter = isHighlighter || penType === 'highlighter';
    const calligraphy = penType === 'calligraphy';
    const s1 = toScreen(this.p1);
    const s2 = this.p2 ? toScreen(this.p2) : null;
    const sc = this.cursor ? toScreen(this.cursor) : null;

    ctx.save();
    const guideColor = 'rgba(14, 165, 233, 0.78)';
    const faintCircle = 'rgba(14, 165, 233, 0.34)';

    // 1. 辅助线
    if (this.mode === 'three-point') {
      const target = s2 || sc;
      if (target) {
        ctx.strokeStyle = guideColor;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(target.x, target.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    } else if (this.mode === 'center-radius') {
      const refPt = s2 || sc;
      if (refPt) {
        const sr = Math.hypot(refPt.x - s1.x, refPt.y - s1.y);
        if (sr > 2) {
          ctx.strokeStyle = faintCircle;
          ctx.lineWidth = 1.25;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.arc(s1.x, s1.y, sr, 0, TAU);
          ctx.stroke();
        }
        ctx.strokeStyle = guideColor;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(refPt.x, refPt.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // 2. 实时圆弧预览
    const geom = this.previewGeometry();
    if (geom) {
      if (geom.kind === 'arc') {
        const scenter = toScreen({ x: geom.cx, y: geom.cy });
        const sp1 = toScreen(geom.p1);
        const sp2 = toScreen(geom.p2);
        const sr = Math.hypot(sp1.x - scenter.x, sp1.y - scenter.y);
        if (this.mode === 'three-point' && sr > 2 && sr < 4000) {
          ctx.strokeStyle = faintCircle;
          ctx.lineWidth = 1.1;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.arc(scenter.x, scenter.y, sr, 0, TAU);
          ctx.stroke();
          ctx.setLineDash([]);
          drawCrosshair(ctx, scenter.x, scenter.y, 5, guideColor);
        } else if (this.mode === 'center-radius') {
          ctx.strokeStyle = guideColor;
          ctx.lineWidth = 1.3;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(scenter.x, scenter.y);
          ctx.lineTo(sp2.x, sp2.y);
          ctx.stroke();
          ctx.setLineDash([]);
          const deg = Math.round((Math.abs(geom.sweep) * 180) / Math.PI);
          if (deg > 0) {
            ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
            const label = `${deg}°`;
            ctx.font = '600 12px -apple-system, BlinkMacSystemFont, sans-serif';
            const tw = ctx.measureText(label).width;
            const lx = scenter.x + 10;
            const ly = scenter.y - 10;
            ctx.beginPath();
            ctx.roundRect?.(lx - 4, ly - 13, tw + 8, 18, 5);
            if (!ctx.roundRect) ctx.rect(lx - 4, ly - 13, tw + 8, 18);
            ctx.fill();
            ctx.fillStyle = '#e0f2fe';
            ctx.fillText(label, lx, ly);
          }
        }
      }

      const pts = sampleArcGeometry(geom);
      if (pts.length >= 2) {
        ctx.save();
        if (calligraphy && globalThis.InkRenderer?.fillCalligraphy) {
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.95;
          globalThis.InkRenderer.fillCalligraphy(ctx, pts.map((pt) => toScreen(pt)), lineWidth);
        } else {
          ctx.strokeStyle = color;
          ctx.lineWidth = highlighter ? lineWidth * 5 : lineWidth;
          ctx.globalAlpha = highlighter ? 0.45 : 0.95;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          pts.forEach((pt, idx) => {
            const sp = toScreen(pt);
            if (idx === 0) ctx.moveTo(sp.x, sp.y);
            else ctx.lineTo(sp.x, sp.y);
          });
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 3. 控制点标记
    if (this.mode === 'center-radius') {
      drawCrosshair(ctx, s1.x, s1.y, 7, guideColor);
    }
    drawAnchorDot(ctx, s1.x, s1.y, guideColor);
    if (s2) drawAnchorDot(ctx, s2.x, s2.y, guideColor);
    if (geom?.kind === 'arc' && this.mode === 'center-radius') {
      const sp2 = toScreen(geom.p2);
      drawAnchorDot(ctx, sp2.x, sp2.y, color);
    } else if (this.step === 2 && sc && this.mode === 'three-point') {
      drawAnchorDot(ctx, sc.x, sc.y, color);
    }

    ctx.restore();
  }
}

function drawAnchorDot(ctx, x, y, color) {
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(x, y, 4.5, 0, TAU);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawCrosshair(ctx, x, y, size, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x - size, y);
  ctx.lineTo(x + size, y);
  ctx.moveTo(x, y - size);
  ctx.lineTo(x, y + size);
  ctx.stroke();
  ctx.restore();
}
