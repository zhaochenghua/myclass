import { openPdfDocument, renderPdfPage, destroyPdfDocument } from './pdfview.js?v=20261107-legacyworker';
import { layoutPoint, layoutRect } from './orientation.mjs?v=20261221-fs1';

const MAX_OUTPUT_EDGE = 1600;
const MIN_CROP_SPAN = 0.04;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function sourceToCanvas(source, rotation = 0) {
  const sw = source.naturalWidth || source.width || 1;
  const sh = source.naturalHeight || source.height || 1;
  const deg = ((rotation % 360) + 360) % 360;
  const sideways = deg === 90 || deg === 270;
  const outW = sideways ? sh : sw;
  const outH = sideways ? sw : sh;
  const scale = Math.min(1, 2048 / Math.max(outW, outH));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(outW * scale));
  canvas.height = Math.max(1, Math.round(outH * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  const drawW = Math.round(sw * scale);
  const drawH = Math.round(sh * scale);
  ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
  return canvas;
}

function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = url;
  });
}

/**
 * 交互式图片/课件局部裁剪器：
 * - 支持四角/四边拖拉缩放裁剪框、框内拖动位置、框外直接框选新区域
 * - 支持旋转 90°、一键全图、多页 PDF 翻页截取
 * 返回裁剪后的 Canvas（取消返回 null）。
 */
export function openImageCropper({
  root = document.body,
  source = null,
  title = '框选裁剪图片',
  pageCount = 1,
  initialPage = 1,
  loadPage = null,
  confirmText = '确认插入'
} = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'cropper-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', title);

    const hasPages = typeof loadPage === 'function' && pageCount > 1;
    overlay.innerHTML = `
      <section class="cropper-panel">
        <header class="cropper-head">
          <button type="button" class="pill cropper-cancel">取消</button>
          <h2 class="cropper-title"></h2>
          <button type="button" class="pill pill-accent cropper-confirm"></button>
        </header>
        <p class="cropper-hint">拖拽边框或直接在图上划出区域，截取需要的部分</p>
        <div class="cropper-stage">
          <canvas class="cropper-canvas"></canvas>
          <p class="cropper-status" hidden>正在加载页面…</p>
        </div>
        <div class="cropper-pages" ${hasPages ? '' : 'hidden'}>
          <button type="button" class="btn btn-nav cropper-prev">上一页</button>
          <span class="cropper-page-label"></span>
          <button type="button" class="btn btn-nav cropper-next">下一页</button>
        </div>
        <footer class="cropper-foot">
          <button type="button" class="tool cropper-rotate">旋转 90°</button>
          <button type="button" class="tool cropper-full">全图</button>
        </footer>
      </section>
    `;

    const titleEl = overlay.querySelector('.cropper-title');
    const confirmBtn = overlay.querySelector('.cropper-confirm');
    const cancelBtn = overlay.querySelector('.cropper-cancel');
    const stage = overlay.querySelector('.cropper-stage');
    const canvas = overlay.querySelector('.cropper-canvas');
    const statusEl = overlay.querySelector('.cropper-status');
    const prevBtn = overlay.querySelector('.cropper-prev');
    const nextBtn = overlay.querySelector('.cropper-next');
    const pageLabel = overlay.querySelector('.cropper-page-label');
    const rotateBtn = overlay.querySelector('.cropper-rotate');
    const fullBtn = overlay.querySelector('.cropper-full');

    titleEl.textContent = title;
    confirmBtn.textContent = confirmText;
    root.appendChild(overlay);

    let closed = false;
    let currentPage = clamp(Number(initialPage) || 1, 1, Math.max(1, pageCount));
    let rotation = 0;
    let baseSource = source;
    let workingCanvas = null;
    let loadingToken = 0;
    let imageBox = { left: 0, top: 0, width: 1, height: 1 };
    let crop = { x: 0.04, y: 0.04, w: 0.92, h: 0.92 };
    let drag = null;

    const cleanup = (result) => {
      if (closed) return;
      closed = true;
      observer.disconnect();
      document.removeEventListener('keydown', onKeyDown, true);
      overlay.remove();
      resolve(result);
    };

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        cleanup(null);
      }
    };
    document.addEventListener('keydown', onKeyDown, true);

    function draw() {
      if (closed) return;
      const rect = layoutRect(stage);
      const cssW = Math.max(1, Math.floor(rect.width));
      const cssH = Math.max(1, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);
      if (!workingCanvas) return;

      const pad = 12;
      const availW = Math.max(1, cssW - pad * 2);
      const availH = Math.max(1, cssH - pad * 2);
      const scale = Math.min(availW / workingCanvas.width, availH / workingCanvas.height);
      const drawW = workingCanvas.width * scale;
      const drawH = workingCanvas.height * scale;
      const left = (cssW - drawW) / 2;
      const top = (cssH - drawH) / 2;
      imageBox = { left, top, width: drawW, height: drawH };

      ctx.drawImage(workingCanvas, left, top, drawW, drawH);

      const cx = left + crop.x * drawW;
      const cy = top + crop.y * drawH;
      const cw = crop.w * drawW;
      const ch = crop.h * drawH;

      // 遮罩裁剪框外区域
      ctx.save();
      ctx.fillStyle = 'rgba(4, 10, 16, 0.62)';
      ctx.fillRect(left, top, drawW, cy - top);
      ctx.fillRect(left, cy + ch, drawW, top + drawH - (cy + ch));
      ctx.fillRect(left, cy, cx - left, ch);
      ctx.fillRect(cx + cw, cy, left + drawW - (cx + cw), ch);

      // 裁剪框与九宫格参考线
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.strokeRect(cx, cy, cw, ch);

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = 1;
      for (const ratio of [1 / 3, 2 / 3]) {
        ctx.beginPath();
        ctx.moveTo(cx + cw * ratio, cy);
        ctx.lineTo(cx + cw * ratio, cy + ch);
        ctx.moveTo(cx, cy + ch * ratio);
        ctx.lineTo(cx + cw, cy + ch * ratio);
        ctx.stroke();
      }

      // 四角粗手柄
      const arm = Math.min(18, cw * 0.25, ch * 0.25);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      const corners = [
        [cx, cy, 1, 1],
        [cx + cw, cy, -1, 1],
        [cx, cy + ch, 1, -1],
        [cx + cw, cy + ch, -1, -1]
      ];
      for (const [hx, hy, sx, sy] of corners) {
        ctx.beginPath();
        ctx.moveTo(hx, hy + sy * arm);
        ctx.lineTo(hx, hy);
        ctx.lineTo(hx + sx * arm, hy);
        ctx.stroke();
      }
      ctx.restore();
    }

    function updatePageControls() {
      if (!hasPages) return;
      pageLabel.textContent = `第 ${currentPage} / ${pageCount} 页`;
      prevBtn.disabled = currentPage <= 1;
      nextBtn.disabled = currentPage >= pageCount;
    }

    function rebuildWorkingCanvas() {
      if (!baseSource) return;
      workingCanvas = sourceToCanvas(baseSource, rotation);
      confirmBtn.disabled = false;
      draw();
    }

    async function loadCurrentPage() {
      const token = ++loadingToken;
      confirmBtn.disabled = true;
      statusEl.hidden = false;
      statusEl.textContent = '正在加载页面…';
      updatePageControls();
      try {
        const rendered = await loadPage(currentPage);
        if (closed || token !== loadingToken) return;
        baseSource = rendered;
        rotation = 0;
        crop = { x: 0.04, y: 0.04, w: 0.92, h: 0.92 };
        statusEl.hidden = true;
        rebuildWorkingCanvas();
      } catch (error) {
        if (closed || token !== loadingToken) return;
        statusEl.hidden = false;
        statusEl.textContent = error?.message || '页面加载失败';
      }
    }

    function localPoint(event) {
      const rect = layoutRect(canvas);
      const pt = layoutPoint(event);
      return { x: pt.x - rect.left, y: pt.y - rect.top };
    }

    function hitTest(px, py) {
      const cx = imageBox.left + crop.x * imageBox.width;
      const cy = imageBox.top + crop.y * imageBox.height;
      const cw = crop.w * imageBox.width;
      const ch = crop.h * imageBox.height;
      const hit = 26;
      const corners = [
        ['nw', cx, cy],
        ['ne', cx + cw, cy],
        ['sw', cx, cy + ch],
        ['se', cx + cw, cy + ch]
      ];
      for (const [kind, hx, hy] of corners) {
        if (Math.hypot(px - hx, py - hy) <= hit) return kind;
      }
      if (px >= cx - hit * 0.5 && px <= cx + cw + hit * 0.5 && py >= cy - hit * 0.5 && py <= cy + ch + hit * 0.5) {
        if (Math.abs(px - cx) <= hit * 0.6) return 'w';
        if (Math.abs(px - (cx + cw)) <= hit * 0.6) return 'e';
        if (Math.abs(py - cy) <= hit * 0.6) return 'n';
        if (Math.abs(py - (cy + ch)) <= hit * 0.6) return 's';
        return 'move';
      }
      if (px >= imageBox.left && px <= imageBox.left + imageBox.width &&
          py >= imageBox.top && py <= imageBox.top + imageBox.height) {
        return 'new';
      }
      return null;
    }

    canvas.addEventListener('pointerdown', (event) => {
      if (!workingCanvas) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const p = localPoint(event);
      const mode = hitTest(p.x, p.y);
      if (!mode) return;
      event.preventDefault();
      try { canvas.setPointerCapture(event.pointerId); } catch { /* ignore */ }
      const nx = clamp((p.x - imageBox.left) / Math.max(1, imageBox.width), 0, 1);
      const ny = clamp((p.y - imageBox.top) / Math.max(1, imageBox.height), 0, 1);
      drag = {
        pointerId: event.pointerId,
        mode,
        startNx: nx,
        startNy: ny,
        startCrop: { ...crop }
      };
      if (mode === 'new') {
        crop = { x: nx, y: ny, w: MIN_CROP_SPAN, h: MIN_CROP_SPAN };
        draw();
      }
    });

    canvas.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      event.preventDefault();
      const p = localPoint(event);
      const nx = clamp((p.x - imageBox.left) / Math.max(1, imageBox.width), 0, 1);
      const ny = clamp((p.y - imageBox.top) / Math.max(1, imageBox.height), 0, 1);
      const dx = nx - drag.startNx;
      const dy = ny - drag.startNy;
      const s = drag.startCrop;
      const right = s.x + s.w;
      const bottom = s.y + s.h;

      if (drag.mode === 'move') {
        crop.x = clamp(s.x + dx, 0, 1 - s.w);
        crop.y = clamp(s.y + dy, 0, 1 - s.h);
      } else if (drag.mode === 'new') {
        const x1 = Math.min(drag.startNx, nx);
        const y1 = Math.min(drag.startNy, ny);
        const x2 = Math.max(drag.startNx, nx);
        const y2 = Math.max(drag.startNy, ny);
        crop = {
          x: x1,
          y: y1,
          w: Math.max(MIN_CROP_SPAN, Math.min(1 - x1, x2 - x1)),
          h: Math.max(MIN_CROP_SPAN, Math.min(1 - y1, y2 - y1))
        };
      } else {
        let x1 = s.x, y1 = s.y, x2 = right, y2 = bottom;
        if (drag.mode.includes('w')) x1 = clamp(nx, 0, x2 - MIN_CROP_SPAN);
        if (drag.mode.includes('e')) x2 = clamp(nx, x1 + MIN_CROP_SPAN, 1);
        if (drag.mode.includes('n')) y1 = clamp(ny, 0, y2 - MIN_CROP_SPAN);
        if (drag.mode.includes('s')) y2 = clamp(ny, y1 + MIN_CROP_SPAN, 1);
        crop = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
      }
      draw();
    });

    const endDrag = (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      try { canvas.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
      drag = null;
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    rotateBtn.addEventListener('click', () => {
      if (!baseSource) return;
      rotation = (rotation + 90) % 360;
      crop = { x: 0.04, y: 0.04, w: 0.92, h: 0.92 };
      rebuildWorkingCanvas();
    });

    fullBtn.addEventListener('click', () => {
      crop = { x: 0, y: 0, w: 1, h: 1 };
      draw();
    });

    prevBtn?.addEventListener('click', () => {
      if (currentPage > 1) {
        currentPage -= 1;
        void loadCurrentPage();
      }
    });

    nextBtn?.addEventListener('click', () => {
      if (currentPage < pageCount) {
        currentPage += 1;
        void loadCurrentPage();
      }
    });

    cancelBtn.addEventListener('click', () => cleanup(null));
    confirmBtn.addEventListener('click', () => {
      if (!workingCanvas) return;
      const sx = Math.max(0, Math.round(crop.x * workingCanvas.width));
      const sy = Math.max(0, Math.round(crop.y * workingCanvas.height));
      const sw = Math.max(1, Math.min(workingCanvas.width - sx, Math.round(crop.w * workingCanvas.width)));
      const sh = Math.max(1, Math.min(workingCanvas.height - sy, Math.round(crop.h * workingCanvas.height)));
      const scale = Math.min(1, MAX_OUTPUT_EDGE / Math.max(sw, sh));
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(sw * scale));
      out.height = Math.max(1, Math.round(sh * scale));
      const ctx = out.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(workingCanvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
      cleanup(out);
    });

    const observer = new ResizeObserver(draw);
    observer.observe(stage);

    if (typeof loadPage === 'function') {
      void loadCurrentPage();
    } else if (baseSource) {
      rebuildWorkingCanvas();
    }
  });
}

/**
 * 从服务器课件中选一份课件 -> 选页 -> 裁剪局部区域，返回裁剪后的 Canvas。
 */
export async function openCoursewareSnipDialog({
  root = document.body,
  items = [],
  currentItem = null,
  currentPage = 1
} = {}) {
  const candidates = [];
  const seen = new Set();
  const pushItem = (item, tag = '') => {
    if (!item?.url || item.linkUrl || item.kind === 'html') return;
    const isPdf = /\.pdf(\?|$)/i.test(item.url);
    const isImg = /\.(jpe?g|png|gif|webp|bmp)(\?|$)/i.test(item.url);
    if (!isPdf && !isImg) return;
    const key = item.id || item.url;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ item, kind: isPdf ? 'pdf' : 'image', tag });
  };
  if (currentItem) pushItem(currentItem, '当前课件');
  for (const item of items) pushItem(item, item.pinned ? '置顶' : '');

  if (!candidates.length) {
    throw new Error('服务器暂无可截取的 PDF 或图片课件');
  }

  const picked = await new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'cropper-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '选择要截取的课件');
    overlay.innerHTML = `
      <section class="cropper-picker-card">
        <header class="cropper-head">
          <h2 class="cropper-title">选择服务器课件</h2>
          <button type="button" class="pill cropper-cancel">取消</button>
        </header>
        <p class="cropper-hint">点击课件进入页面裁剪，可任意截取其中一道题或局部画面</p>
        <div class="cropper-picker-list"></div>
      </section>
    `;
    const list = overlay.querySelector('.cropper-picker-list');
    const close = (val) => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(null); }
    };
    document.addEventListener('keydown', onKey, true);
    overlay.querySelector('.cropper-cancel').addEventListener('click', () => close(null));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });

    for (const entry of candidates) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cropper-picker-item';
      const name = document.createElement('strong');
      name.textContent = entry.item.title || entry.item.fileName || '未命名课件';
      const meta = document.createElement('small');
      const pages = Number(entry.item.playbackProgress?.pageCount) || 0;
      const parts = [entry.kind === 'pdf' ? (pages > 0 ? `PDF · ${pages} 页` : 'PDF 课件') : '图片'];
      if (entry.tag) parts.unshift(entry.tag);
      meta.textContent = parts.join(' · ');
      btn.append(name, meta);
      btn.addEventListener('click', () => close(entry));
      list.appendChild(btn);
    }
    root.appendChild(overlay);
  });

  if (!picked) return null;

  if (picked.kind === 'image') {
    const img = await loadImageElement(picked.item.url);
    return openImageCropper({
      root,
      source: img,
      title: picked.item.title || '裁剪课件图片',
      confirmText: '确认插入'
    });
  }

  const doc = await openPdfDocument(picked.item.url);
  try {
    const startPage = (currentItem && (picked.item.id === currentItem.id || picked.item.url === currentItem.url))
      ? currentPage
      : 1;
    return await openImageCropper({
      root,
      title: picked.item.title || '截取课件页面',
      pageCount: Math.max(1, doc.numPages || 1),
      initialPage: startPage,
      loadPage: async (page) => {
        const c = document.createElement('canvas');
        await renderPdfPage(doc, page, c, 1800);
        return c;
      },
      confirmText: '确认插入'
    });
  } finally {
    destroyPdfDocument(doc);
  }
}
