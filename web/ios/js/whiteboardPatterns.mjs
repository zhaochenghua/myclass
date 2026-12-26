// 多学科白板底纹渲染引擎（手写备课、插入空白页、微课无限白板共用）
// 所有底纹均使用矢量 Canvas 绘制，放大清晰不模糊，并支持导出无损 PNG 写入 PDF 课件。

const STORAGE_KEY = 'myclass.whiteboard.pattern';

export const WHITEBOARD_PATTERNS = [
  { id: 'blank', name: '纯白板', subject: '通用', bg: '#ffffff', isDark: false },
  { id: 'eyecare', name: '护眼浅绿', subject: '通用', bg: '#eef6ee', isDark: false },
  { id: 'darkboard', name: '经典黑板', subject: '黑板', bg: '#1e332a', isDark: true },
  { id: 'ruled', name: '横线笔记', subject: '语文/文科', bg: '#ffffff', isDark: false },
  { id: 'grid', name: '方格网格', subject: '数学/理综', bg: '#ffffff', isDark: false },
  { id: 'dot', name: '点阵纸', subject: '通用/导图', bg: '#ffffff', isDark: false },
  { id: 'coord', name: '直角坐标系', subject: '数学/物理', bg: '#ffffff', isDark: false },
  { id: 'english', name: '四线三格', subject: '英语', bg: '#ffffff', isDark: false },
  { id: 'tianzi', name: '田字格', subject: '语文/书写', bg: '#ffffff', isDark: false },
  { id: 'isometric', name: '等轴测草图', subject: '通用技术/几何', bg: '#ffffff', isDark: false },
  { id: 'staff', name: '五线谱', subject: '音乐', bg: '#ffffff', isDark: false }
];

const PATTERN_MAP = new Map(WHITEBOARD_PATTERNS.map((p) => [p.id, p]));

export function getWhiteboardPattern(id) {
  return PATTERN_MAP.get(String(id || '')) || WHITEBOARD_PATTERNS[0];
}

export function loadSavedWhiteboardPattern() {
  try {
    const saved = window.localStorage?.getItem(STORAGE_KEY) || '';
    return PATTERN_MAP.has(saved) ? saved : 'blank';
  } catch {
    return 'blank';
  }
}

export function saveWhiteboardPattern(id) {
  const valid = getWhiteboardPattern(id).id;
  try {
    window.localStorage?.setItem(STORAGE_KEY, valid);
  } catch { /* ignore private mode */ }
  return valid;
}

/**
 * 在固定坐标系 [0..w, 0..h] 上绘制指定底纹（默认按 1600×900 逻辑尺寸等比缩放）。
 */
export function drawWhiteboardPattern(ctx, patternId, width, height) {
  const pattern = getWhiteboardPattern(patternId);
  const w = Math.max(1, Number(width) || 1600);
  const h = Math.max(1, Number(height) || 900);
  const u = Math.min(w / 1600, h / 900);

  ctx.save();
  ctx.fillStyle = pattern.bg;
  ctx.fillRect(0, 0, w, h);

  if (pattern.id === 'blank' || pattern.id === 'eyecare') {
    ctx.restore();
    return;
  }

  if (pattern.id === 'darkboard') {
    // 微妙黑板边框高光与极浅粉笔网格感（不影响书写，提升真实黑板质感）
    const grad = ctx.createRadialGradient(w * 0.5, h * 0.45, Math.min(w, h) * 0.08, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.035)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0.16)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
    return;
  }

  if (pattern.id === 'ruled') {
    const step = 62 * u;
    const topMargin = 86 * u;
    const marginX = 112 * u;
    ctx.strokeStyle = '#cbd9ea';
    ctx.lineWidth = Math.max(1, 1.3 * u);
    ctx.beginPath();
    for (let y = topMargin; y < h - 24 * u; y += step) {
      const py = Math.round(y) + 0.5;
      ctx.moveTo(0, py);
      ctx.lineTo(w, py);
    }
    ctx.stroke();
    // 左侧淡红装订基准线
    ctx.strokeStyle = 'rgba(239, 108, 108, 0.42)';
    ctx.lineWidth = Math.max(1, 1.6 * u);
    ctx.beginPath();
    ctx.moveTo(Math.round(marginX) + 0.5, 0);
    ctx.lineTo(Math.round(marginX) + 0.5, h);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (pattern.id === 'grid') {
    const step = 40 * u;
    ctx.strokeStyle = '#e5edf5';
    ctx.lineWidth = Math.max(0.8, 1 * u);
    ctx.beginPath();
    for (let x = step; x < w; x += step) {
      const px = Math.round(x) + 0.5;
      ctx.moveTo(px, 0); ctx.lineTo(px, h);
    }
    for (let y = step; y < h; y += step) {
      const py = Math.round(y) + 0.5;
      ctx.moveTo(0, py); ctx.lineTo(w, py);
    }
    ctx.stroke();
    // 每 5 格加粗主格线
    const major = step * 5;
    ctx.strokeStyle = '#c2d4e8';
    ctx.lineWidth = Math.max(1.2, 1.6 * u);
    ctx.beginPath();
    for (let x = major; x < w; x += major) {
      const px = Math.round(x) + 0.5;
      ctx.moveTo(px, 0); ctx.lineTo(px, h);
    }
    for (let y = major; y < h; y += major) {
      const py = Math.round(y) + 0.5;
      ctx.moveTo(0, py); ctx.lineTo(w, py);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (pattern.id === 'dot') {
    const step = 44 * u;
    const radius = Math.max(1.3, 2.1 * u);
    ctx.fillStyle = '#b4c2d1';
    for (let y = step * 0.8; y < h - step * 0.4; y += step) {
      for (let x = step * 0.8; x < w - step * 0.4; x += step) {
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
    return;
  }

  if (pattern.id === 'coord') {
    const step = 40 * u;
    const cx = Math.round(w / 2);
    const cy = Math.round(h / 2);
    // 细网格（以原点为中心对齐）
    ctx.strokeStyle = '#e5edf6';
    ctx.lineWidth = Math.max(0.8, 1 * u);
    ctx.beginPath();
    for (let dx = step; cx + dx < w || cx - dx > 0; dx += step) {
      if (cx + dx < w) { const px = Math.round(cx + dx) + 0.5; ctx.moveTo(px, 0); ctx.lineTo(px, h); }
      if (cx - dx > 0) { const px = Math.round(cx - dx) + 0.5; ctx.moveTo(px, 0); ctx.lineTo(px, h); }
    }
    for (let dy = step; cy + dy < h || cy - dy > 0; dy += step) {
      if (cy + dy < h) { const py = Math.round(cy + dy) + 0.5; ctx.moveTo(0, py); ctx.lineTo(w, py); }
      if (cy - dy > 0) { const py = Math.round(cy - dy) + 0.5; ctx.moveTo(0, py); ctx.lineTo(w, py); }
    }
    ctx.stroke();

    // 每 5 格主参考线
    const major = step * 5;
    ctx.strokeStyle = '#c5d6e8';
    ctx.lineWidth = Math.max(1, 1.4 * u);
    ctx.beginPath();
    for (let dx = major; cx + dx < w || cx - dx > 0; dx += major) {
      if (cx + dx < w) { const px = Math.round(cx + dx) + 0.5; ctx.moveTo(px, 0); ctx.lineTo(px, h); }
      if (cx - dx > 0) { const px = Math.round(cx - dx) + 0.5; ctx.moveTo(px, 0); ctx.lineTo(px, h); }
    }
    for (let dy = major; cy + dy < h || cy - dy > 0; dy += major) {
      if (cy + dy < h) { const py = Math.round(cy + dy) + 0.5; ctx.moveTo(0, py); ctx.lineTo(w, py); }
      if (cy - dy > 0) { const py = Math.round(cy - dy) + 0.5; ctx.moveTo(0, py); ctx.lineTo(w, py); }
    }
    ctx.stroke();

    // X / Y 坐标轴与箭头
    const pad = 28 * u;
    const arrow = 14 * u;
    ctx.strokeStyle = '#334155';
    ctx.fillStyle = '#334155';
    ctx.lineWidth = Math.max(1.8, 2.4 * u);
    ctx.beginPath();
    ctx.moveTo(pad, cy + 0.5); ctx.lineTo(w - pad, cy + 0.5);
    ctx.moveTo(cx + 0.5, h - pad); ctx.lineTo(cx + 0.5, pad);
    ctx.stroke();
    // X 箭头
    ctx.beginPath();
    ctx.moveTo(w - pad, cy + 0.5);
    ctx.lineTo(w - pad - arrow, cy + 0.5 - arrow * 0.48);
    ctx.lineTo(w - pad - arrow, cy + 0.5 + arrow * 0.48);
    ctx.closePath();
    ctx.fill();
    // Y 箭头
    ctx.beginPath();
    ctx.moveTo(cx + 0.5, pad);
    ctx.lineTo(cx + 0.5 - arrow * 0.48, pad + arrow);
    ctx.lineTo(cx + 0.5 + arrow * 0.48, pad + arrow);
    ctx.closePath();
    ctx.fill();

    // 刻度线
    const tick = 5 * u;
    ctx.lineWidth = Math.max(1.2, 1.6 * u);
    ctx.beginPath();
    for (let dx = step; cx + dx < w - pad - arrow; dx += step) {
      const px = Math.round(cx + dx) + 0.5;
      ctx.moveTo(px, cy - tick); ctx.lineTo(px, cy + tick);
    }
    for (let dx = step; cx - dx > pad; dx += step) {
      const px = Math.round(cx - dx) + 0.5;
      ctx.moveTo(px, cy - tick); ctx.lineTo(px, cy + tick);
    }
    for (let dy = step; cy - dy > pad + arrow; dy += step) {
      const py = Math.round(cy - dy) + 0.5;
      ctx.moveTo(cx - tick, py); ctx.lineTo(cx + tick, py);
    }
    for (let dy = step; cy + dy < h - pad; dy += step) {
      const py = Math.round(cy + dy) + 0.5;
      ctx.moveTo(cx - tick, py); ctx.lineTo(cx + tick, py);
    }
    ctx.stroke();

    // 坐标标签 O / x / y
    if (u >= 0.25) {
      ctx.font = `italic 700 ${Math.round(24 * u)}px Georgia, "Times New Roman", serif`;
      ctx.textBaseline = 'top';
      ctx.fillText('O', cx - 24 * u, cy + 8 * u);
      ctx.fillText('x', w - pad - 18 * u, cy + 12 * u);
      ctx.fillText('y', cx + 14 * u, pad + 2 * u);
    }
    ctx.restore();
    return;
  }

  if (pattern.id === 'english') {
    const gap = 28 * u; // 四线三格每格高度
    const rowBlock = gap * 3 + 48 * u;
    const startY = 58 * u;
    const padX = 48 * u;
    for (let base = startY; base + gap * 3 < h - 24 * u; base += rowBlock) {
      // 1 顶线（淡灰蓝）
      ctx.strokeStyle = '#9db4cc';
      ctx.lineWidth = Math.max(1, 1.3 * u);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(padX, Math.round(base) + 0.5);
      ctx.lineTo(w - padX, Math.round(base) + 0.5);
      ctx.stroke();

      // 2 上中线（虚线蓝）
      ctx.strokeStyle = '#7aa4cf';
      ctx.setLineDash([7 * u, 5 * u]);
      ctx.beginPath();
      ctx.moveTo(padX, Math.round(base + gap) + 0.5);
      ctx.lineTo(w - padX, Math.round(base + gap) + 0.5);
      ctx.stroke();

      // 3 下中线（基线，淡红实线，最关键的书写对齐线）
      ctx.strokeStyle = '#e06c75';
      ctx.lineWidth = Math.max(1.2, 1.6 * u);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(padX, Math.round(base + gap * 2) + 0.5);
      ctx.lineTo(w - padX, Math.round(base + gap * 2) + 0.5);
      ctx.stroke();

      // 4 底线（淡灰蓝）
      ctx.strokeStyle = '#9db4cc';
      ctx.lineWidth = Math.max(1, 1.3 * u);
      ctx.beginPath();
      ctx.moveTo(padX, Math.round(base + gap * 3) + 0.5);
      ctx.lineTo(w - padX, Math.round(base + gap * 3) + 0.5);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  if (pattern.id === 'tianzi') {
    const cell = 112 * u;
    const gapX = 18 * u;
    const gapY = 26 * u;
    const cols = Math.max(2, Math.floor((w - 80 * u) / (cell + gapX)));
    const rows = Math.max(2, Math.floor((h - 70 * u) / (cell + gapY)));
    const totalW = cols * cell + (cols - 1) * gapX;
    const totalH = rows * cell + (rows - 1) * gapY;
    const startX = (w - totalW) / 2;
    const startY = (h - totalH) / 2;
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const x = startX + c * (cell + gapX);
        const y = startY + r * (cell + gapY);
        ctx.strokeStyle = '#d97777';
        ctx.lineWidth = Math.max(1.1, 1.6 * u);
        ctx.setLineDash([]);
        ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(cell), Math.round(cell));
        // 内部虚线十字
        ctx.strokeStyle = 'rgba(217, 119, 119, 0.52)';
        ctx.lineWidth = Math.max(0.9, 1.1 * u);
        ctx.setLineDash([5 * u, 5 * u]);
        ctx.beginPath();
        ctx.moveTo(x + cell / 2, y); ctx.lineTo(x + cell / 2, y + cell);
        ctx.moveTo(x, y + cell / 2); ctx.lineTo(x + cell, y + cell / 2);
        ctx.stroke();
      }
    }
    ctx.restore();
    return;
  }

  if (pattern.id === 'isometric') {
    // 30° / 150° / 90° 等轴测三角网格（通用技术草图与立体几何绘图专用）
    const step = 46 * u;
    const dx = step * Math.cos(Math.PI / 6);
    const tan30 = Math.tan(Math.PI / 6);
    ctx.strokeStyle = '#d3e1ef';
    ctx.lineWidth = Math.max(0.85, 1.05 * u);
    ctx.beginPath();
    // 竖直线
    for (let x = 0; x <= w + dx; x += dx) {
      const px = Math.round(x) + 0.5;
      ctx.moveTo(px, 0); ctx.lineTo(px, h);
    }
    // 30° 右下斜线与 150° 左下斜线
    const span = w * tan30 + h;
    for (let y0 = -w * tan30; y0 <= span; y0 += step) {
      ctx.moveTo(0, y0); ctx.lineTo(w, y0 + w * tan30);
    }
    for (let y0 = 0; y0 <= span + w * tan30; y0 += step) {
      ctx.moveTo(0, y0); ctx.lineTo(w, y0 - w * tan30);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (pattern.id === 'staff') {
    const lineGap = 17 * u;
    const staffH = lineGap * 4;
    const blockStep = staffH + 86 * u;
    const padX = 56 * u;
    const startY = 74 * u;
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = Math.max(1, 1.45 * u);
    for (let top = startY; top + staffH < h - 36 * u; top += blockStep) {
      ctx.beginPath();
      for (let i = 0; i < 5; i += 1) {
        const py = Math.round(top + i * lineGap) + 0.5;
        ctx.moveTo(padX, py);
        ctx.lineTo(w - padX, py);
      }
      // 左侧起始小节竖线
      ctx.moveTo(Math.round(padX) + 0.5, top);
      ctx.lineTo(Math.round(padX) + 0.5, top + staffH);
      ctx.moveTo(Math.round(w - padX) + 0.5, top);
      ctx.lineTo(Math.round(w - padX) + 0.5, top + staffH);
      ctx.stroke();
    }
    ctx.restore();
  }
}

/**
 * 在无限白板（RecordingBoard）视口上按世界坐标平铺绘制底纹：
 * 缩放与平移时底纹随笔迹同步缩放移动，永不漂移错位。
 */
export function drawInfiniteWhiteboardPattern(ctx, patternId, { width, height, scale, offsetX, offsetY }) {
  const pattern = getWhiteboardPattern(patternId);
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) return;
  ctx.save();
  ctx.fillStyle = pattern.bg;
  ctx.fillRect(0, 0, width, height);

  if (pattern.id === 'blank' || pattern.id === 'eyecare') {
    ctx.restore();
    return;
  }
  if (pattern.id === 'darkboard') {
    const grad = ctx.createRadialGradient(width * 0.5, height * 0.45, Math.min(width, height) * 0.1, width * 0.5, height * 0.5, Math.max(width, height) * 0.72);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.035)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0.16)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
    return;
  }

  // 画布隐藏或尚未布局时 scale 可能为 0，必须拦截，避免除零产生 Infinity 导致循环卡死
  if (!Number.isFinite(scale) || scale <= 0.01 || !Number.isFinite(offsetX) || !Number.isFinite(offsetY)) {
    ctx.restore();
    return;
  }

  // 变换到无限世界坐标（与 RecordingBoard 笔迹完全一致的 1600×900 逻辑坐标系）
  ctx.translate(offsetX, offsetY);
  ctx.scale(scale, scale);

  const minX = -offsetX / scale;
  const maxX = (width - offsetX) / scale;
  const minY = -offsetY / scale;
  const maxY = (height - offsetY) / scale;
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (!Number.isFinite(spanX) || !Number.isFinite(spanY) || spanX <= 0 || spanY <= 0) {
    ctx.restore();
    return;
  }
  const invScale = 1 / Math.max(0.15, scale);
  const safeStep = (base, span, maxCount = 260) => {
    let s = base;
    while (span / s > maxCount) s *= 2;
    return s;
  };

  if (pattern.id === 'ruled') {
    const step = safeStep(62, spanY);
    const firstY = Math.floor(minY / step) * step;
    ctx.strokeStyle = '#cbd9ea';
    ctx.lineWidth = Math.max(0.8, 1.3 * invScale);
    ctx.beginPath();
    for (let y = firstY; y <= maxY; y += step) {
      ctx.moveTo(minX, y); ctx.lineTo(maxX, y);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (pattern.id === 'grid' || pattern.id === 'coord') {
    const step = safeStep(40, Math.max(spanX, spanY));
    const cx = 800;
    const cy = 450;
    const originX = pattern.id === 'coord' ? cx : 0;
    const originY = pattern.id === 'coord' ? cy : 0;
    const firstX = originX + Math.floor((minX - originX) / step) * step;
    const firstY = originY + Math.floor((minY - originY) / step) * step;

    ctx.strokeStyle = '#e5edf5';
    ctx.lineWidth = Math.max(0.6, 1 * invScale);
    ctx.beginPath();
    for (let x = firstX; x <= maxX; x += step) { ctx.moveTo(x, minY); ctx.lineTo(x, maxY); }
    for (let y = firstY; y <= maxY; y += step) { ctx.moveTo(minX, y); ctx.lineTo(maxX, y); }
    ctx.stroke();

    const major = step * 5;
    const firstMX = originX + Math.floor((minX - originX) / major) * major;
    const firstMY = originY + Math.floor((minY - originY) / major) * major;
    ctx.strokeStyle = '#c2d4e8';
    ctx.lineWidth = Math.max(0.9, 1.5 * invScale);
    ctx.beginPath();
    for (let x = firstMX; x <= maxX; x += major) { ctx.moveTo(x, minY); ctx.lineTo(x, maxY); }
    for (let y = firstMY; y <= maxY; y += major) { ctx.moveTo(minX, y); ctx.lineTo(maxX, y); }
    ctx.stroke();

    if (pattern.id === 'coord') {
      ctx.strokeStyle = '#334155';
      ctx.fillStyle = '#334155';
      ctx.lineWidth = Math.max(1.5, 2.4 * invScale);
      ctx.beginPath();
      ctx.moveTo(minX, cy); ctx.lineTo(maxX, cy);
      ctx.moveTo(cx, minY); ctx.lineTo(cx, maxY);
      ctx.stroke();
      const tick = 5;
      ctx.lineWidth = Math.max(1, 1.5 * invScale);
      ctx.beginPath();
      for (let x = firstX; x <= maxX; x += step) { ctx.moveTo(x, cy - tick); ctx.lineTo(x, cy + tick); }
      for (let y = firstY; y <= maxY; y += step) { ctx.moveTo(cx - tick, y); ctx.lineTo(cx + tick, y); }
      ctx.stroke();
      ctx.font = 'italic 700 24px Georgia, "Times New Roman", serif';
      ctx.textBaseline = 'top';
      ctx.fillText('O', cx - 24, cy + 8);
    }
    ctx.restore();
    return;
  }

  if (pattern.id === 'dot') {
    const step = safeStep(44, Math.max(spanX, spanY), 80);
    const firstX = Math.floor(minX / step) * step;
    const firstY = Math.floor(minY / step) * step;
    const r = Math.max(1.1, 2.1 * Math.min(1.5, invScale));
    ctx.fillStyle = '#b4c2d1';
    for (let y = firstY; y <= maxY; y += step) {
      for (let x = firstX; x <= maxX; x += step) {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
    return;
  }

  if (pattern.id === 'english') {
    const gap = 28;
    const rowBlock = safeStep(gap * 3 + 48, spanY, 120);
    const firstBase = Math.floor(minY / rowBlock) * rowBlock;
    for (let base = firstBase; base <= maxY + rowBlock; base += rowBlock) {
      ctx.strokeStyle = '#9db4cc';
      ctx.lineWidth = Math.max(0.8, 1.25 * invScale);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(minX, base); ctx.lineTo(maxX, base);
      ctx.moveTo(minX, base + gap * 3); ctx.lineTo(maxX, base + gap * 3);
      ctx.stroke();

      ctx.strokeStyle = '#7aa4cf';
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(minX, base + gap); ctx.lineTo(maxX, base + gap);
      ctx.stroke();

      ctx.strokeStyle = '#e06c75';
      ctx.lineWidth = Math.max(1, 1.55 * invScale);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(minX, base + gap * 2); ctx.lineTo(maxX, base + gap * 2);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  if (pattern.id === 'tianzi') {
    const cell = 112;
    const stepX = safeStep(cell + 18, spanX, 40);
    const stepY = safeStep(cell + 26, spanY, 40);
    const firstX = Math.floor(minX / stepX) * stepX;
    const firstY = Math.floor(minY / stepY) * stepY;
    for (let y = firstY; y <= maxY; y += stepY) {
      for (let x = firstX; x <= maxX; x += stepX) {
        ctx.strokeStyle = '#d97777';
        ctx.lineWidth = Math.max(0.9, 1.5 * invScale);
        ctx.setLineDash([]);
        ctx.strokeRect(x, y, cell, cell);
        ctx.strokeStyle = 'rgba(217, 119, 119, 0.52)';
        ctx.lineWidth = Math.max(0.7, 1.05 * invScale);
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(x + cell / 2, y); ctx.lineTo(x + cell / 2, y + cell);
        ctx.moveTo(x, y + cell / 2); ctx.lineTo(x + cell, y + cell / 2);
        ctx.stroke();
      }
    }
    ctx.restore();
    return;
  }

  if (pattern.id === 'isometric') {
    const tan30 = Math.tan(Math.PI / 6);
    const step = safeStep(46, spanY + spanX * tan30, 220);
    const dx = step * Math.cos(Math.PI / 6);
    ctx.strokeStyle = '#d3e1ef';
    ctx.lineWidth = Math.max(0.7, 1.05 * invScale);
    ctx.beginPath();
    const firstX = Math.floor(minX / dx) * dx;
    for (let x = firstX; x <= maxX + dx; x += dx) {
      ctx.moveTo(x, minY); ctx.lineTo(x, maxY);
    }
    const cMin1 = Math.floor((minY - maxX * tan30) / step) * step;
    const cMax1 = Math.ceil((maxY - minX * tan30) / step) * step;
    for (let c = cMin1; c <= cMax1; c += step) {
      ctx.moveTo(minX, minX * tan30 + c);
      ctx.lineTo(maxX, maxX * tan30 + c);
    }
    const cMin2 = Math.floor((minY + minX * tan30) / step) * step;
    const cMax2 = Math.ceil((maxY + maxX * tan30) / step) * step;
    for (let c = cMin2; c <= cMax2; c += step) {
      ctx.moveTo(minX, -minX * tan30 + c);
      ctx.lineTo(maxX, -maxX * tan30 + c);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (pattern.id === 'staff') {
    const lineGap = 17;
    const staffH = lineGap * 4;
    const blockStep = safeStep(staffH + 86, spanY, 120);
    const firstTop = Math.floor(minY / blockStep) * blockStep;
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = Math.max(0.85, 1.4 * invScale);
    for (let top = firstTop; top <= maxY + blockStep; top += blockStep) {
      ctx.beginPath();
      for (let i = 0; i < 5; i += 1) {
        const y = top + i * lineGap;
        ctx.moveTo(minX, y); ctx.lineTo(maxX, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
}

/**
 * 将底纹渲染为无损 PNG DataURL（用于写入 PDF 空白页或备课白板）。
 * 纯白板返回空串以保持最小 PDF 体积。
 */
export function renderWhiteboardPatternDataUrl(patternId, width = 1600, height = 900) {
  const pattern = getWhiteboardPattern(patternId);
  if (pattern.id === 'blank') return '';
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(320, Math.round(width));
  canvas.height = Math.max(180, Math.round(height));
  const ctx = canvas.getContext('2d');
  drawWhiteboardPattern(ctx, pattern.id, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;
  return url;
}
