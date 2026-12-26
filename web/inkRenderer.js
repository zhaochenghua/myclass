/**
 * 三端统一的手写笔迹管线（大屏 / iPad / Android 共用同一套参数与顺序）。
 *
 * 为什么需要这一步：pen-test 页面里同一套算法看起来顺滑，接到项目里却发毛、发细、
 * 没有笔锋，差别不在轮廓算法，而在"喂给轮廓算法的点"和"线宽曲线"：
 *   1. 采集点直接进渲染器（0.0005 归一化去重、零平滑）——手抖与采样噪声全部变成轮廓顶点；
 *   2. 无压感设备（红外屏 / 手指 / 电容笔）被降级成等宽线段，完全没有笔锋；
 *   3. 速度笔锋用"图宽/秒"作参考，正常书写速度根本触发不了；
 *   4. 端与端的基础线宽口径不同（dp×density vs CSS px）。
 *
 * 本模块把前两步固定下来，并把"速度 / 压力 / 起收笔"折算成每个点的目标线宽，
 * 再交给 perfect-freehand（或退化轮廓）绘制。所有端只传同一份点，看到的粗细就一致。
 *
 * 坐标必须是**最终画布像素**（调用方先做好归一化 → 像素的映射），时间 t 为相对起笔毫秒。
 */
(function (global) {
  'use strict';

  /** 相邻采样点的最小像素间距：小于它直接丢弃，避免稀疏折线（也是 pen-test 的取值） */
  const MIN_STEP_PX = 1.2;
  /** 位置平滑：新点只取 70%，抑制手抖与红外屏噪声 */
  const POSITION_ALPHA = 0.7;
  /** 压力平滑：新压力取 55%，保持压感变化又不过度抖动 */
  const PRESSURE_ALPHA = 0.55;
  /** 速度参考（px/ms）：达到它后不再明显变细；人手书写约 0.3~1.2 px/ms */
  const SPEED_REF = 1.0;
  /** 速度项只做轻微修饰（最快处约 0.78 倍），避免压感被速度项和限幅吃掉 */
  const SPEED_DROP = 0.22;
  /**
   * 压力曲线：Apple Pencil / 手写笔原始压力往往集中在 0.05~0.4 的低区间，
   * 用 0.55 次幂放大轻压段；轻压约 0.42 倍、重压约 1.67 倍，粗细变化明显。
   */
  const PRESSURE_GAMMA = 0.55;
  const PRESSURE_BASE = 0.42;
  const PRESSURE_RANGE = 1.25;
  /** 体宽因子上下限：下限放低，让粗档轻压/笔尖也能收细 */
  const BODY_MIN = 0.15;
  const BODY_MAX = 1.85;
  /** 轻压/笔尖的绝对最小线宽（CSS px）：粗档不再按比例等比变粗，保留笔锋 */
  const TIP_FLOOR_PX = 1.1;
  /** 起笔/收笔只保留很短、很轻的收尖，避免两端变成尖针 */
  const TAPER_RATIO = 0.9;
  /** 笔尖最细保持 0.86 倍，配合 perfect-freehand 圆头形成圆润笔端 */
  const TAPER_MIN = 0.86;
  /** perfect-freehand 的 size 与画笔宽度的比例（保持原有视觉重量） */
  const SIZE_SCALE = 1.25;
  /** 交给 perfect-freehand 的 thinning：配合下面的压力换算，radius 正好等于 w/2 */
  const THINNING = 0.95;
  /** perfect-freehand 内部会把 thinning 夹到 0.95，压力换算必须用同一个下限 */
  const THINNING_FLOOR = 0.05;
  /** 线宽上下限（相对基础线宽） */
  const MIN_WIDTH_SCALE = 0.15;
  const MAX_WIDTH_SCALE = 1.85;

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  function smoothstep(value) {
    const t = clamp(value, 0, 1);
    return t * t * (3 - 2 * t);
  }

  /**
   * 压力因子：floorFactor 为轻压端下限。
   * 粗档传更小的 floorFactor（绝对线宽封顶），所以选粗笔时轻压处仍能明显收细。
   */
  function pressureCurve(pressure, floorFactor = PRESSURE_BASE) {
    const floor = clamp(Number(floorFactor) || PRESSURE_BASE, 0.05, PRESSURE_BASE);
    const ceiling = PRESSURE_BASE + PRESSURE_RANGE;
    const t = Math.pow(clamp(pressure, 0, 1), PRESSURE_GAMMA);
    return floor + (ceiling - floor) * t;
  }

  /** 居中滑动平均（半径 radius，边界截断），用来抹平速度/宽度的突变 */
  function smoothArray(values, radius) {
    const n = values.length;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      let sum = 0;
      let count = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const j = i + k;
        if (j < 0 || j >= n) continue;
        sum += values[j];
        count += 1;
      }
      out[i] = count > 0 ? sum / count : values[i];
    }
    return out;
  }

  /**
   * 是否存在真实压感：
   *  - 同一笔压力跨度 >= 0.015；或
   *  - 存在明显偏离默认 0.5 的真实压力采样（鼠标/手指/无压感屏恒为 0.5，手写笔首点即可识别，
   *    避免前 2~3 个点走无压感粗分支、随后中途切回有压感细分支造成起笔闪动）。
   */
  function hasRealPressure(points) {
    if (!points || !points.length) return false;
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
    return max - min >= 0.015 || nonDefault;
  }

  /** 单点或首点落笔的初始线宽（与后续多点轮廓的起笔宽度无缝衔接，避免 1 点→2 点跳变） */
  function initialWidth(point, width) {
    const base = Math.max(0.5, Number(width) || 0);
    const size = base * SIZE_SCALE;
    const p = Number(point?.p);
    if (!Number.isFinite(p) || Math.abs(p - 0.5) < 0.015) {
      return size;
    }
    const floorFactor = Math.min(PRESSURE_BASE, TIP_FLOOR_PX / Math.max(0.5, size));
    const factor = clamp(pressureCurve(p, floorFactor), BODY_MIN, BODY_MAX);
    return clamp(size * factor, Math.max(0.6, size * MIN_WIDTH_SCALE), size * MAX_WIDTH_SCALE);
  }

  /**
   * 输入调理：像素去重 + 位置/压力低通。
   * 只在渲染前做，不改存档里的点，所有端用同一份原始点算出同样的结果。
   * @param {Array<{x:number,y:number,p?:number,t?:number}>} points 画布像素坐标
   * @returns {Array<{x:number,y:number,p:number,t:number}>}
   */
  function condition(points) {
    const out = [];
    for (const point of points) {
      const x = Number(point.x);
      const y = Number(point.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const p = Number.isFinite(Number(point.p)) ? clamp(Number(point.p), 0, 1) : 0.5;
      const t = Number.isFinite(Number(point.t)) ? Number(point.t) : 0;
      const last = out[out.length - 1];
      if (!last) {
        out.push({ x, y, p, t });
        continue;
      }
      const dx = x - last.x;
      const dy = y - last.y;
      if (dx * dx + dy * dy < MIN_STEP_PX * MIN_STEP_PX) continue;
      out.push({
        x: last.x + dx * POSITION_ALPHA,
        y: last.y + dy * POSITION_ALPHA,
        p: last.p + (p - last.p) * PRESSURE_ALPHA,
        t
      });
    }
    return out;
  }

  /**
   * 计算每个点的目标线宽（像素）。
   * 速度项用真实时间戳，而不是采样间距——采样密集时按间距算会永远判成"写得慢/写得快"。
   * @param {Array<{x:number,y:number,p:number,t:number}>} points 已调理的点
   * @param {number} width 基础线宽（像素，与 points 同一坐标系）
   * @returns {Float32Array}
   */
  function widths(points, width) {
    const n = points.length;
    const base = Math.max(0.5, Number(width) || 0);
    const size = base * SIZE_SCALE;
    const out = new Float32Array(n);
    if (n === 0) return out;
    if (n === 1) { out[0] = initialWidth(points[0], width); return out; }

    // 1) 每段速度（px/ms）
    const segments = new Float32Array(n);
    for (let i = 1; i < n; i += 1) {
      const rawDt = points[i].t - points[i - 1].t;
      // 重采样后相邻点只差 1px，快速书写时 dt 可能小于 1ms，不能按 16ms 兜底，
      // 否则速度会被判成"很慢"，粗细曲线整段反过来。
      const dt = Number.isFinite(rawDt) && rawDt > 0 ? clamp(rawDt, 0.2, 120) : 16;
      segments[i] = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y) / dt;
    }
    segments[0] = segments[1];
    // 居中平滑：起笔时速度从 0 爬升，单向 EMA 会先给出一个"大圆头"（蝌蚪），
    // 居中窗口让起点直接取附近几段的平均水平。
    const speeds = smoothArray(segments, 2);

    // 2) 累计弧长，用于起笔 / 收笔收尖（随弧长平滑渐入，避免跨阈值单帧突变）
    const dist = new Float32Array(n);
    for (let i = 1; i < n; i += 1) {
      dist[i] = dist[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    const total = dist[n - 1] || 0;
    const taper = Math.min(size * TAPER_RATIO, total * 0.25);
    const taperBlend = smoothstep((total - size * 1.2) / Math.max(1, size * 1.8));

    // 3) 体宽因子 = 速度项 × 压力项；压力真实参与线宽，不再被窄限幅截平
    const usePressure = hasRealPressure(points);
    // 绝对最小线宽封顶：档位越粗，floorFactor 越小，轻压处的相对变化越大
    const floorFactor = Math.min(PRESSURE_BASE, TIP_FLOOR_PX / Math.max(0.5, size));
    const body = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const speedFactor = 1 - SPEED_DROP * Math.min(speeds[i] / SPEED_REF, 1);
      if (!usePressure) {
        body[i] = clamp(speedFactor, 0.75, 1);
        continue;
      }
      const pressureFactor = pressureCurve(points[i].p, floorFactor);
      body[i] = clamp(speedFactor * pressureFactor, BODY_MIN, BODY_MAX);
    }
    // 缩小平滑半径，保留运笔过程中的压力粗细变化
    const smoothed = smoothArray(body, 1);

    // 4) 起收笔收尖（圆头），叠在平滑后的体宽上
    for (let i = 0; i < n; i += 1) {
      let factor = smoothed[i];
      if (taperBlend > 0) {
        const head = smoothstep(dist[i] / taper);
        const tail = smoothstep((total - dist[i]) / taper);
        const targetTaper = TAPER_MIN + (1 - TAPER_MIN) * Math.min(head, tail);
        factor *= 1 - taperBlend * (1 - targetTaper);
      }
      out[i] = clamp(size * factor, Math.max(0.6, size * MIN_WIDTH_SCALE), size * MAX_WIDTH_SCALE);
    }
    return out;
  }

  /**
   * 把线宽换算成 perfect-freehand 的每点压力：
   * radius = size * ((1 - thinning) + thinning * p) / 2，令 radius = w / 2 解出 p。
   * @param {Float32Array} widths 每点线宽（像素）
   * @returns {{ points: Array<{x:number,y:number,p:number}>, size: number }}
   */
  function toFreehand(points, widths, size) {
    const span = THINNING - THINNING_FLOOR;
    return points.map((point, index) => ({
      x: point.x,
      y: point.y,
      // perfect-freehand 只认 `pressure` 字段；反解后正好落在 [THINNING_FLOOR, 1]
      pressure: clamp((widths[index] / size - THINNING_FLOOR) / span, 0, 1)
    }));
  }

  /** 艺术钢笔（横细竖粗）：按平滑后的笔画方向决定线宽，横向约 0.42 倍、纵向约 2.2 倍 */
  const CALLIGRAPHY_THIN = 0.42;
  const CALLIGRAPHY_THICK = 2.2;

  function calligraphyProfile(points, width) {
    const base = Math.max(0.5, Number(width) || 4);
    const cleaned = [];
    for (const point of points || []) {
      const x = Number(point.x), y = Number(point.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const last = cleaned[cleaned.length - 1];
      if (last && Math.hypot(x - last.x, y - last.y) <= 0.35) {
        last.x = x; last.y = y;
        continue;
      }
      cleaned.push({ x, y });
    }
    if (cleaned.length === 0) return { points: [], tangents: [], widths: new Float32Array(0) };
    if (cleaned.length === 1) {
      return { points: cleaned, tangents: [{ x: 1, y: 0 }], widths: Float32Array.of(base * 1.15) };
    }
    // 慢速书写时手抖会让相邻采样方向来回跳；先对内部点做一次 1-2-1 平滑，
    // 再用 ±3 点窗口求切线，最后平滑线宽，斜线不会出现忽粗忽细的锯齿。
    const smoothPts = cleaned.map((p) => ({ x: p.x, y: p.y }));
    for (let i = 1; i < smoothPts.length - 1; i += 1) {
      smoothPts[i].x = (cleaned[i - 1].x + cleaned[i].x * 2 + cleaned[i + 1].x) / 4;
      smoothPts[i].y = (cleaned[i - 1].y + cleaned[i].y * 2 + cleaned[i + 1].y) / 4;
    }
    const n = smoothPts.length;
    const win = Math.min(3, Math.max(1, n - 1));
    const rawX = new Float32Array(n);
    const rawY = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const before = smoothPts[Math.max(0, i - win)];
      const after = smoothPts[Math.min(n - 1, i + win)];
      let dx = after.x - before.x;
      let dy = after.y - before.y;
      let len = Math.hypot(dx, dy);
      if (len < 1e-6) {
        const a = smoothPts[Math.max(0, i - 1)];
        const b = smoothPts[Math.min(n - 1, i + 1)];
        dx = b.x - a.x; dy = b.y - a.y; len = Math.hypot(dx, dy);
      }
      if (len < 1e-6) { dx = 1; dy = 0; len = 1; }
      rawX[i] = dx / len;
      rawY[i] = dy / len;
    }
    const tx = smoothArray(rawX, Math.min(2, n - 1));
    const ty = smoothArray(rawY, Math.min(2, n - 1));
    const tangents = new Array(n);
    const rawWidths = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      let x = tx[i], y = ty[i];
      const len = Math.hypot(x, y);
      if (len > 1e-6) { x /= len; y /= len; }
      else { x = rawX[i]; y = rawY[i]; }
      tangents[i] = { x, y };
      const vertical = Math.abs(y);
      rawWidths[i] = Math.max(0.4, base * (CALLIGRAPHY_THIN + (CALLIGRAPHY_THICK - CALLIGRAPHY_THIN) * vertical));
    }
    const widths = smoothArray(rawWidths, Math.min(2, n - 1));
    for (let i = 0; i < n; i += 1) widths[i] = Math.max(0.4, widths[i]);
    return { points: smoothPts, tangents, widths };
  }

  function calligraphyWidths(points, width) {
    return calligraphyProfile(points, width).widths;
  }

  function fillCalligraphy(ctx, points, width) {
    if (!ctx || !points || !points.length) return;
    const profile = calligraphyProfile(points, width);
    const pts = profile.points;
    const n = pts.length;
    if (n === 0) return;
    if (n === 1) {
      const r = Math.max((profile.widths[0] || 1) / 2, 0.5);
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, r, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    // 采样过密时隔段取点，保持 ±1.2px 的轮廓精度，避免一次重绘生成过多子路径
    const ids = [0];
    for (let i = 1; i < n; i += 1) {
      const prev = pts[ids[ids.length - 1]];
      if (i === n - 1 || Math.hypot(pts[i].x - prev.x, pts[i].y - prev.y) >= 1.2) ids.push(i);
    }
    ctx.beginPath();
    const steps = 6;
    for (let j = 0; j < ids.length - 1; j += 1) {
      const p0 = pts[ids[j]], p1 = pts[ids[j + 1]];
      const r0 = Math.max(profile.widths[ids[j]] / 2, 0.25);
      const r1 = Math.max(profile.widths[ids[j + 1]] / 2, 0.25);
      const dx = p1.x - p0.x, dy = p1.y - p0.y;
      if (dx * dx + dy * dy < 1e-8) continue;
      const theta = Math.atan2(dy, dx);
      // 每段是一个同心胶囊：起/止半圆 + 两条平行侧边。
      // 所有子路径保持同一绕向，一次非零填充得到无缝并集，急转/回折处也不会破洞。
      for (let k = 0; k <= steps; k += 1) {
        const angle = theta + Math.PI / 2 + (Math.PI * k) / steps;
        const x = p0.x + Math.cos(angle) * r0;
        const y = p0.y + Math.sin(angle) * r0;
        if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      for (let k = 0; k <= steps; k += 1) {
        const angle = theta - Math.PI / 2 + (Math.PI * k) / steps;
        ctx.lineTo(p1.x + Math.cos(angle) * r1, p1.y + Math.sin(angle) * r1);
      }
      ctx.closePath();
    }
    ctx.fill();
  }

  /**
   * 等距重采样：把稀疏的传输点补成约 step 像素一个，接收端才能画出平滑曲线。
   * 本地点本来就密，这一步近似无操作；大屏 / 其他端收到降采样后的点时靠它还原曲率。
   * @param {Array<{x:number,y:number,p:number,t:number}>} points
   * @param {number} [step] 目标间距（像素），默认 1px
   */
  function resample(points, step = 1) {
    if (points.length < 2) return points.map(point => ({ ...point }));
    const spacing = Math.max(0.2, Number(step) || 1);
    const out = [{ ...points[0] }];
    let from = { ...points[0] };
    let remaining = spacing;
    for (let i = 1; i < points.length; i += 1) {
      const to = points[i];
      let dx = to.x - from.x;
      let dy = to.y - from.y;
      let len = Math.hypot(dx, dy);
      while (len >= remaining && len > 0) {
        const u = remaining / len;
        const next = {
          x: from.x + dx * u,
          y: from.y + dy * u,
          p: from.p + (to.p - from.p) * u,
          t: from.t + (to.t - from.t) * u
        };
        out.push(next);
        from = next;
        dx = to.x - from.x;
        dy = to.y - from.y;
        len = Math.hypot(dx, dy);
        remaining = spacing;
      }
      remaining -= len;
      from = { ...to };
    }
    const last = points[points.length - 1];
    const tail = out[out.length - 1];
    if (Math.hypot(last.x - tail.x, last.y - tail.y) > spacing * 0.3) out.push({ ...last });
    return out;
  }

  /**
   * 一次算完：点调理 → 等距重采样 → 线宽 → perfect-freehand 输入。
   * @param {Array<{x:number,y:number,p?:number,t?:number}>} points 画布像素坐标
   * @param {number} width 基础线宽（像素）
   * @returns {{ points: Array<{x:number,y:number,pressure:number}>, size: number,
   *             widths: Float32Array, source: Array } | null}
   */
  function prepare(points, width) {
    const conditioned = resample(condition(points), 1);
    if (conditioned.length === 0) return null;
    const strokeWidths = widths(conditioned, width);
    let maxWidth = 0;
    for (const value of strokeWidths) if (value > maxWidth) maxWidth = value;
    if (!(maxWidth > 0)) maxWidth = Math.max(0.5, Number(width) || 0);
    return {
      points: toFreehand(conditioned, strokeWidths, maxWidth),
      size: maxWidth,
      widths: strokeWidths,
      source: conditioned
    };
  }

  const api = {
    condition,
    resample,
    widths,
    prepare,
    hasRealPressure,
    initialWidth,
    pressureCurve,
    calligraphyWidths,
    fillCalligraphy,
    constants: {
      MIN_STEP_PX, POSITION_ALPHA, PRESSURE_ALPHA, SPEED_REF, SPEED_DROP,
      PRESSURE_GAMMA, PRESSURE_BASE, PRESSURE_RANGE, BODY_MIN, BODY_MAX, TIP_FLOOR_PX,
      TAPER_RATIO, TAPER_MIN, SIZE_SCALE, THINNING, CALLIGRAPHY_THIN, CALLIGRAPHY_THICK
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.InkRenderer = api;
})(typeof window !== 'undefined' ? window : globalThis);


