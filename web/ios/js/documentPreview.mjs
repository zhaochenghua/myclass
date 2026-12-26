import { openPdfDocument, renderPdfPage, destroyPdfDocument, preferredCoursewareRenderEdge } from './pdfview.js?v=20261224-srvpdf1';
import { loadPageMapping, slideEntries } from './coursewarePages.mjs?v=20261022-reader';
import { layoutPoint, layoutRect } from './orientation.mjs?v=20261221-fs1';
import { startSavedAdjustment } from './adjustmentSession.mjs?v=20261122-dialog';
import { showAppDialog } from './dialogs.mjs?v=20261122-dialog';
import { drawAnnotationStroke } from './annotation.js?v=20261223-hoverfade1';

// 1×1 透明占位图：阻止 Android WebView 在未设置 poster 且未播放时绘制默认的「黑圈黑三角形」占位图标
const BLANK_VIDEO_POSTER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function isFrameMostlyBlack(ctx, width, height) {
  try {
    const data = ctx.getImageData(0, 0, width, height).data;
    const step = Math.max(4, Math.floor(data.length / 400) * 4);
    let total = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += step) {
      total += data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
      count += 1;
    }
    return count > 0 && (total / count) < 10;
  } catch {
    return false;
  }
}

function captureVideoFrame(videoEl, maxEdge = 960) {
  const vw = videoEl?.videoWidth || 0;
  const vh = videoEl?.videoHeight || 0;
  if (!vw || !vh) return null;
  const scale = Math.min(1, maxEdge / Math.max(vw, vh));
  const w = Math.max(1, Math.round(vw * scale));
  const h = Math.max(1, Math.round(vh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.width = canvas.height = 0;
    return null;
  }
  try {
    ctx.drawImage(videoEl, 0, 0, w, h);
    const black = isFrameMostlyBlack(ctx, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    return { dataUrl, black };
  } catch {
    return null;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function loadEmbeddedVideos(pdfUrl, signal) {
  if (!pdfUrl) return { conversion: null, videos: [] };
  try {
    const endpoint = new URL(pdfUrl, location.href);
    endpoint.pathname += '.metadata';
    endpoint.searchParams.set('embedded', '1');
    const res = await fetch(endpoint, { cache: 'no-store', signal });
    if (!res.ok) return { conversion: null, videos: [] };
    const data = await res.json();
    return {
      conversion: data?.conversion || null,
      videos: Array.isArray(data?.videos) ? data.videos : []
    };
  } catch {
    return { conversion: null, videos: [] };
  }
}

async function loadSavedAnnotations(item, session, signal) {
  const empty = { strokes: new Map(), images: new Map() };
  if (!item?.id || !session?.apiBase || !session?.token) return empty;
  try {
    const res = await fetch(`${session.apiBase}/courseware/${encodeURIComponent(item.id)}/annotations`, {
      headers: { Authorization: `Bearer ${session.token}` },
      cache: 'no-store',
      signal
    });
    if (!res.ok) return empty;
    const data = await res.json();
    const strokes = new Map();
    for (const raw of [...(data.strokes || []), ...(data.active || [])]) {
      const page = Number(raw.page) || 1;
      const list = strokes.get(page) || [];
      list.push({
        ...raw,
        colorHex: raw.color || raw.colorHex || '#D00000',
        width: Number(raw.width) || 4,
        points: raw.points || []
      });
      strokes.set(page, list);
    }
    const images = new Map();
    for (const img of (Array.isArray(data.images) ? data.images : [])) {
      const page = Number(img.page) || 1;
      const list = images.get(page) || [];
      list.push(img);
      images.set(page, list);
    }
    return { strokes, images };
  } catch {
    return empty;
  }
}

async function drawOverlayAnnotations(overlayCanvas, strokes, pageImages, width, height) {
  if (!overlayCanvas) return;
  const hasStrokes = Boolean(strokes?.length);
  const hasImages = Boolean(pageImages?.length);
  if ((!hasStrokes && !hasImages) || width <= 0 || height <= 0) {
    overlayCanvas.width = 0;
    overlayCanvas.height = 0;
    overlayCanvas.hidden = true;
    return;
  }
  overlayCanvas.width = width;
  overlayCanvas.height = height;
  overlayCanvas.hidden = false;
  const ctx = overlayCanvas.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  const rect = { left: 0, top: 0, width, height };
  for (const stroke of (strokes || [])) drawAnnotationStroke(ctx, stroke, rect);
  if (hasImages) {
    const loaded = await Promise.all(pageImages.map((img) => new Promise((resolve) => {
      if (!img?.url) { resolve(null); return; }
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve({ meta: img, el });
      el.onerror = () => resolve(null);
      el.src = img.url;
    })));
    ctx.save();
    ctx.globalCompositeOperation = 'destination-over';
    for (const entry of loaded) {
      if (!entry) continue;
      ctx.drawImage(entry.el, entry.meta.x * width, entry.meta.y * height, entry.meta.w * width, entry.meta.h * height);
    }
    ctx.restore();
  }
}

export function createDocumentPreview(root, {getSession, onSaved, onOpenPrep} = {}) {
  let closeCurrent = null;
  async function open(item, options = {}) {
    closeCurrent?.();
    const focus = document.activeElement;
    const modal = document.createElement('section');
    modal.className = 'document-preview';
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', item.title || '课件预览');
    const header = document.createElement('header');
    const back = document.createElement('button'); back.className = 'pill'; back.textContent = '返回';
    const title = document.createElement('h2'); title.textContent = item.title || item.fileName || '课件预览';
    const status = document.createElement('button'); status.className = 'preview-status'; status.textContent = '加载中...';
    status.setAttribute('aria-label', '预览状态');
    const videoBtn = document.createElement('button');
    videoBtn.type = 'button';
    videoBtn.className = 'preview-video-btn';
    videoBtn.textContent = '▶ 预览视频';
    videoBtn.hidden = true;
    let prepBtn = null;
    let currentPdfPage = 1;
    let currentVideos = [];
    let currentVideoSlide = 1;
    let videoOverlay = null;
    if (options.showPrep && typeof onOpenPrep === 'function') {
      prepBtn = document.createElement('button');
      prepBtn.type = 'button';
      prepBtn.className = 'preview-prep-btn';
      prepBtn.textContent = '去手写备课';
    }
    const list = document.createElement('div'); list.className = 'document-pages'; list.tabIndex = 0;
    list.setAttribute('aria-label', '课件连续预览');
    header.append(back, title, status, videoBtn);
    if (prepBtn) header.append(prepBtn);
    modal.append(header, list); root.append(modal); back.focus();
    const controller = new AbortController();
    let pdf = null, observer = null, closed = false, busy = false, adjustment = null, openingAdjustment = false, generation = 0;
    let rows = [], cachedBytes = 0;
    let cleanupVideo = null;
    let annotationsByPage = new Map();
    let imagesByPage = new Map();
    let videosBySlide = new Map();
    let videoConversion = null;
    const cache = new Map();
    const local = item.preparedFile || item.file;
    let url = local ? URL.createObjectURL(local) : item.url;
    function lookupEntry(map, page) {
      const exact = map.get(page.last);
      if (exact?.length) return exact;
      if (Array.isArray(page.pages)) {
        for (let i = page.pages.length - 1; i >= 0; i--) {
          const hit = map.get(page.pages[i]);
          if (hit?.length) return hit;
        }
      }
      return [];
    }
    const strokesForEntry = (page) => lookupEntry(annotationsByPage, page);
    const imagesForEntry = (page) => lookupEntry(imagesByPage, page);
    function videosForEntry(page) {
      if (!page || !videosBySlide.size) return [];
      const slideNum = videoConversion?.statePages?.[page.last - 1] || page.slide || page.last;
      return videosBySlide.get(slideNum) || [];
    }
    function closeVideoOverlay() {
      if (!videoOverlay) return;
      const vid = videoOverlay.querySelector('video');
      if (vid) {
        try { vid.pause(); vid.removeAttribute('src'); vid.load(); } catch {}
      }
      videoOverlay.remove();
      videoOverlay = null;
    }
    function openVideoOverlay(videos, slideNo) {
      if (closed || !Array.isArray(videos) || !videos.length) return;
      closeVideoOverlay();
      const wrap = document.createElement('div');
      wrap.className = 'preview-video-modal';
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-modal', 'true');
      wrap.setAttribute('aria-label', '预览本页视频');
      const card = document.createElement('section');
      card.className = 'preview-video-card';
      const vHead = document.createElement('header');
      vHead.className = 'preview-video-head';
      const vTitle = document.createElement('h3');
      vTitle.className = 'preview-video-title';
      const vClose = document.createElement('button');
      vClose.type = 'button';
      vClose.className = 'preview-video-close';
      vClose.textContent = '返回预览';
      vHead.append(vTitle, vClose);
      const tabs = document.createElement('div');
      tabs.className = 'preview-video-tabs';
      tabs.hidden = videos.length <= 1;
      const stage = document.createElement('div');
      stage.className = 'preview-video-stage';
      const player = document.createElement('video');
      player.controls = true;
      player.playsInline = true;
      player.setAttribute('playsinline', '');
      player.setAttribute('webkit-playsinline', '');
      player.preload = 'auto';
      player.poster = BLANK_VIDEO_POSTER;
      const vStatus = document.createElement('p');
      vStatus.className = 'preview-video-status';
      vStatus.hidden = true;
      stage.append(player, vStatus);
      card.append(vHead, tabs, stage);
      wrap.append(card);
      modal.append(wrap);
      videoOverlay = wrap;

      const selectIndex = (idx) => {
        const chosen = videos[idx];
        if (!chosen) return;
        vTitle.textContent = chosen.title || `第 ${slideNo || 1} 页视频 ${idx + 1}`;
        vStatus.hidden = true;
        vStatus.textContent = '';
        tabs.querySelectorAll('button').forEach((b, i) => b.classList.toggle('is-active', i === idx));
        let absUrl = chosen.url;
        try { absUrl = new URL(chosen.url, new URL(url, location.href)).href; } catch {}
        player.pause();
        player.src = absUrl;
        player.load();
        player.play().catch(() => {
          // 移动端或浏览器策略阻止自动播放时，留给用户点播放控件即可
        });
      };

      if (videos.length > 1) {
        videos.forEach((v, idx) => {
          const tab = document.createElement('button');
          tab.type = 'button';
          tab.textContent = v.title || `视频 ${idx + 1}`;
          tab.onclick = () => selectIndex(idx);
          tabs.append(tab);
        });
      }
      player.onerror = () => {
        vStatus.textContent = '视频暂时无法播放，请检查网络或确认视频格式为 MP4 (H.264/AAC)。';
        vStatus.hidden = false;
      };
      vClose.onclick = closeVideoOverlay;
      wrap.addEventListener('click', (event) => {
        if (event.target === wrap) closeVideoOverlay();
      });
      selectIndex(0);
      vClose.focus();
    }
    videoBtn.onclick = () => openVideoOverlay(currentVideos, currentVideoSlide);
    function close() {
      if (closed) return;
      closed = true; controller.abort(); observer?.disconnect();
      adjustment?.close();
      closeVideoOverlay();
      cleanupVideo?.(); cleanupVideo = null;
      modal.querySelector('video')?.pause();
      destroyPdfDocument(pdf);
      rows.forEach(row => {
        row.canvas.width = row.canvas.height = 0;
        if (row.ink) row.ink.width = row.ink.height = 0;
      });
      if (local) URL.revokeObjectURL(url);
      document.removeEventListener('keydown', keydown, true);
      modal.remove(); if (focus?.isConnected) focus.focus({ preventScroll: true });
      if (closeCurrent === close) closeCurrent = null;
    }
    function keydown(event) {
      if (adjustment) return;
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopImmediatePropagation();
        if (videoOverlay) closeVideoOverlay();
        else close();
        return;
      }
      if (event.key === 'Tab') {
        const buttons = [...modal.querySelectorAll('button, video, .document-pages')].filter(node => !node.disabled && node.getClientRects().length && !node.hidden);
        if (!buttons.length) return;
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    }
    document.addEventListener('keydown', keydown, true); back.onclick = close; closeCurrent = close;
    if (prepBtn) {
      prepBtn.onclick = () => {
        const page = currentPdfPage;
        close();
        onOpenPrep(item, { page });
      };
    }
    function evict() {
      for (const [row, bytes] of cache) {
        if (cachedBytes <= 24 * 1024 * 1024) break;
        if (row.visible) continue;
        row.canvas.width = row.canvas.height = 0;
        if (row.ink) { row.ink.width = row.ink.height = 0; row.ink.hidden = true; }
        row.ready = false; cache.delete(row); cachedBytes -= bytes;
      }
    }
    async function pump() {
      if (busy || closed || !pdf) return;
      const row = rows.find(row => row.visible && !row.ready && !row.failed);
      if (!row) return;
      busy = true;
      const renderGeneration = generation;
      try {
        const edge = Math.min(2048, preferredCoursewareRenderEdge());
        await renderPdfPage(pdf, row.page.last, row.canvas, edge);
        if (closed || renderGeneration !== generation) { row.canvas.width = row.canvas.height = 0; return; }
        await drawOverlayAnnotations(row.ink, strokesForEntry(row.page), imagesForEntry(row.page), row.canvas.width, row.canvas.height);
        row.node.style.aspectRatio = `${row.canvas.width} / ${row.canvas.height}`;
        if (row.node.clientWidth > 0) {
          row.node.style.minHeight = `${Math.round(row.node.clientWidth * row.canvas.height / Math.max(1, row.canvas.width))}px`;
        }
        row.canvas.setAttribute('aria-label', `第 ${row.page.slide} 页预览`);
        row.ready = true; row.retry.hidden = true;
        const bytes = row.canvas.width * row.canvas.height * 4;
        cache.set(row, bytes); cachedBytes += bytes; evict();
      } catch {
        if (!closed && renderGeneration === generation) { row.failed = true; row.retry.hidden = false; }
      } finally { busy = false; if (!closed) pump(); }
    }
    function updateVisible() {
      const bounds = layoutRect(list);
      let first = null;
      rows.forEach(row => {
        const rect = layoutRect(row.node);
        row.visible = rect.bottom > bounds.top && rect.top < bounds.bottom;
        if (!first && row.visible) first = row;
      });
      if (first) {
        status.textContent = `${rows.indexOf(first) + 1} / ${rows.length}`;
        currentPdfPage = first.page?.last || 1;
        currentVideos = videosForEntry(first.page);
        currentVideoSlide = first.page?.slide || currentPdfPage;
        videoBtn.hidden = currentVideos.length === 0;
        if (currentVideos.length > 0) {
          videoBtn.textContent = currentVideos.length > 1 ? `▶ 本页视频(${currentVideos.length})` : '▶ 预览视频';
        }
      } else {
        currentVideos = [];
        videoBtn.hidden = true;
      }
      evict(); pump();
    }
    list.addEventListener('scroll', updateVisible, { passive: true });
    async function load() {
      status.onclick = null; status.textContent = '加载中...';
      videoBtn.hidden = true; currentVideos = [];
      closeVideoOverlay();
      cleanupVideo?.(); cleanupVideo = null;
      list.querySelector('video')?.pause(); list.replaceChildren();
      try {
        const annotPromise = (!local && item.id && getSession)
          ? loadSavedAnnotations(item, getSession(), controller.signal)
          : Promise.resolve({ strokes: new Map(), images: new Map() });
        if (/\.pdf(?:[?#]|$)/i.test(url) || local?.type === 'application/pdf' || /\.pdf$/i.test(local?.name || '')) {
          const videosPromise = !local
            ? loadEmbeddedVideos(url, controller.signal)
            : Promise.resolve({ conversion: null, videos: [] });
          let loadedAnnot, loadedVideos;
          [pdf, loadedAnnot, loadedVideos] = await Promise.all([
            openPdfDocument(url, { signal: controller.signal }),
            annotPromise,
            videosPromise
          ]);
          annotationsByPage = loadedAnnot.strokes;
          imagesByPage = loadedAnnot.images;
          videoConversion = loadedVideos.conversion;
          videosBySlide = new Map();
          for (const v of (loadedVideos.videos || [])) {
            const slideNum = Number(v?.slide) || 1;
            const arr = videosBySlide.get(slideNum) || [];
            arr.push(v);
            videosBySlide.set(slideNum, arr);
          }
          if (closed) return void destroyPdfDocument(pdf);
          const mapping = await loadPageMapping(url, pdf.numPages);
          if (closed) return;
          const first = await pdf.getPage(1);
          const size = first.getViewport({ scale: 1 }); first.cleanup();
          const pageRatio = (size.height || 9) / Math.max(1, size.width || 16);
          const fallbackMinH = Math.max(160, Math.round((list.clientWidth || window.innerWidth || 360) * pageRatio));
          rows = slideEntries(mapping, pdf.numPages).map(page => {
            const node = document.createElement('div'); node.className = 'document-page';
            node.style.aspectRatio = `${size.width} / ${size.height}`;
            // Chrome 74 等旧内核不支持 aspect-ratio，若不设占位高度会导致全部页面高度为 0 而一次性全部触发渲染
            node.style.minHeight = `${fallbackMinH}px`;
            node.setAttribute('aria-label', `第 ${page.slide} 页`);
            const canvas = document.createElement('canvas'); canvas.width = canvas.height = 0;
            const ink = document.createElement('canvas'); ink.width = ink.height = 0; ink.hidden = true;
            ink.className = 'preview-annotation-canvas';
            ink.style.cssText = 'position:absolute;top:0;right:0;bottom:0;left:0;inset:0;width:100%;height:100%;pointer-events:none;z-index:1';
            const retry = document.createElement('button'); retry.textContent = '加载失败，点击重试'; retry.hidden = true;
            const row = { node, canvas, ink, retry, page, ready: false, failed: false, visible: false };
            retry.onclick = () => { row.failed = false; retry.hidden = true; pump(); };
            const edit = document.createElement('button'); edit.textContent = '调整';
            edit.className = 'slide-adjust-entry';
            edit.setAttribute('aria-label', `调整第 ${page.slide} 页`);
            edit.style.cssText = 'position:absolute;right:4px;bottom:4px;top:auto;left:auto;transform:none;background:#ffffffc9;color:#526b80;border:1px solid #c3ced8;border-radius:5px;padding:3px 6px;z-index:2;font:11px system-ui;min-height:24px;min-width:34px';
            edit.hidden = Boolean(local || !item.id || !getSession);
            edit.onclick = async () => {
              if (adjustment || openingAdjustment) return;
              openingAdjustment=true;edit.disabled=true;let saved=false;
              try {
                const editor=await startSavedAdjustment({root,item,entry:page,session:getSession(),getRect:layoutRect,getPoint:layoutPoint,
                  onSaved:result=>{saved=true;url=new URL(result.url,location.href).href;item.url=url;onSaved?.(item,result);},
                  onClose:async()=>{adjustment=null;if(closed)return;if(saved){generation++;observer?.disconnect();rows.forEach(r=>{r.canvas.width=r.canvas.height=0;if(r.ink){r.ink.width=r.ink.height=0;r.ink.hidden=true;}});cache.clear();cachedBytes=0;await destroyPdfDocument(pdf);pdf=null;await load();}else edit.focus();}});
                if(closed)editor.close();else adjustment=editor;
              }catch(error){if(!closed)await showAppDialog({title:'无法调整课件',message:error.message,confirmText:'知道了',cancelText:null,root,signal:controller.signal});}
              finally{openingAdjustment=false;edit.disabled=false;}
            };
            node.style.position='relative';
            const pageVideos = videosForEntry(page);
            if (pageVideos.length > 0) {
              const vEntry = document.createElement('button');
              vEntry.type = 'button';
              vEntry.className = 'slide-video-entry';
              vEntry.textContent = pageVideos.length > 1 ? `▶ 本页视频(${pageVideos.length})` : '▶ 预览视频';
              vEntry.setAttribute('aria-label', `预览第 ${page.slide} 页视频`);
              vEntry.onclick = () => openVideoOverlay(pageVideos, page.slide);
              node.append(canvas, ink, retry, vEntry, edit);
            } else {
              node.append(canvas, ink, retry, edit);
            }
            list.append(node); return row;
          });
          const savedPhysical = Math.floor(Number(item?.playbackProgress?.page) || 0);
          const targetPhysical = currentPdfPage > 1 ? currentPdfPage : savedPhysical;
          let initialRow = null;
          if (targetPhysical > 1 && rows.length > 1) {
            initialRow = rows.find((r) => r.page.last >= targetPhysical) || rows[rows.length - 1];
          }
          if (initialRow) {
            list.scrollTop = Math.max(0, initialRow.node.offsetTop - list.offsetTop);
            currentPdfPage = initialRow.page?.last || 1;
          }
          observer = new IntersectionObserver(updateVisible, { root: list });
          rows.forEach(row => observer.observe(row.node));
          updateVisible();
          if (initialRow) {
            requestAnimationFrame(() => {
              if (closed) return;
              const targetTop = Math.max(0, initialRow.node.offsetTop - list.offsetTop);
              if (Math.abs(list.scrollTop - targetTop) > 4) {
                list.scrollTop = targetTop;
                updateVisible();
              }
            });
          }
        } else {
          const loadedAnnot = await annotPromise;
          annotationsByPage = loadedAnnot.strokes;
          imagesByPage = loadedAnnot.images;
          if (closed) return;
          const video = item.kind === 'video' || /\.(mp4|mov|m4v|webm|avi|mkv|3gp)(?:[?#]|$)/i.test(url) || local?.type?.startsWith('video/');
          const media = document.createElement(video ? 'video' : 'img');
          if (video) {
            media.controls = true;
            media.playsInline = true;
            media.setAttribute('playsinline', '');
            media.setAttribute('webkit-playsinline', '');
            media.preload = 'auto';
            // 先设置占位 poster，彻底避免 Android WebView 未播放时画出黑圈黑三角形默认图标
            media.poster = BLANK_VIDEO_POSTER;
            media.onerror = () => { status.textContent = '点击重试'; status.onclick = load; };

            let userPlayed = false;
            let posterReady = false;
            let nudgedOffZero = false;
            let triedBrightSeek = false;
            let probe = null;
            let probeTimer = 0;

            const stopProbe = () => {
              if (probeTimer) {
                clearTimeout(probeTimer);
                probeTimer = 0;
              }
              if (probe) {
                try {
                  probe.pause();
                  probe.removeAttribute('src');
                  probe.load();
                  probe.remove();
                } catch {}
                probe = null;
              }
            };

            const applyCaptured = (frame) => {
              if (!frame || !frame.dataUrl || closed || userPlayed) return false;
              media.poster = frame.dataUrl;
              if (!frame.black) {
                posterReady = true;
                stopProbe();
              }
              return true;
            };

            const handleMainFrame = () => {
              if (closed || userPlayed || posterReady) return;
              if (probeTimer) { clearTimeout(probeTimer); probeTimer = 0; }
              const frame = captureVideoFrame(media);
              if (frame) {
                applyCaptured(frame);
                if (frame.black && !triedBrightSeek && Number.isFinite(media.duration) && media.duration > 0.3) {
                  triedBrightSeek = true;
                  try {
                    media.currentTime = Math.min(0.4, media.duration / 4);
                  } catch {}
                }
              }
            };

            const startMutedProbe = () => {
              probeTimer = 0;
              if (closed || userPlayed || posterReady || probe) return;
              const p = document.createElement('video');
              probe = p;
              p.muted = true;
              p.playsInline = true;
              p.setAttribute('playsinline', '');
              p.setAttribute('webkit-playsinline', '');
              p.preload = 'auto';
              p.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:2px;height:2px;opacity:0;pointer-events:none';
              document.body.append(p);
              let probeBrightSeek = false;
              const captureFromProbe = () => {
                if (closed || userPlayed || posterReady || probe !== p) { stopProbe(); return; }
                const frame = captureVideoFrame(p);
                if (frame) {
                  applyCaptured(frame);
                  if (frame.black && !probeBrightSeek && Number.isFinite(p.duration) && p.duration > 0.3) {
                    probeBrightSeek = true;
                    try { p.currentTime = Math.min(0.4, p.duration / 4); return; } catch {}
                  }
                }
                stopProbe();
              };
              p.addEventListener('loadeddata', () => {
                if (closed || userPlayed || posterReady || probe !== p) { stopProbe(); return; }
                if (Number.isFinite(p.duration) && p.duration > 0.1) {
                  try {
                    p.currentTime = Math.min(0.1, p.duration / 2);
                    return;
                  } catch {}
                }
                captureFromProbe();
              }, { once: true });
              p.addEventListener('seeked', captureFromProbe);
              p.addEventListener('error', stopProbe, { once: true });
              p.src = url;
              try { p.load(); } catch { stopProbe(); }
            };

            media.addEventListener('play', () => {
              userPlayed = true;
              stopProbe();
            }, { once: true });
            media.addEventListener('loadedmetadata', () => {
              if (closed || userPlayed || posterReady || nudgedOffZero) return;
              if (media.readyState < 2 && media.currentTime < 0.001 && Number.isFinite(media.duration) && media.duration > 0.01) {
                nudgedOffZero = true;
                try { media.currentTime = 0.001; } catch {}
              }
            });
            media.addEventListener('loadeddata', handleMainFrame);
            media.addEventListener('seeked', handleMainFrame);

            cleanupVideo = () => {
              stopProbe();
              try { media.pause(); } catch {}
            };

            // 非本地 blob 附加 #t=0.001 触发 iOS Safari 与移动端浏览器首帧解码
            media.src = (!local && !url.includes('#')) ? `${url}#t=0.001` : url;
            list.append(media);
            try { media.load(); } catch {}
            probeTimer = window.setTimeout(startMutedProbe, 400);
            status.textContent = '视频';
          } else {
            const wrap = document.createElement('div');
            wrap.className = 'document-page';
            wrap.style.position = 'relative';
            media.alt = item.title || '图片预览';
            media.style.cssText = 'display:block;width:100%;height:auto';
            const ink = document.createElement('canvas');
            ink.className = 'preview-annotation-canvas';
            ink.hidden = true;
            ink.style.cssText = 'position:absolute;top:0;right:0;bottom:0;left:0;inset:0;width:100%;height:100%;pointer-events:none;z-index:1';
            media.onload = () => {
              if (closed) return;
              const pageStrokes = annotationsByPage.get(1) || [];
              const pageImgs = imagesByPage.get(1) || [];
              if ((pageStrokes.length || pageImgs.length) && media.naturalWidth > 0 && media.naturalHeight > 0) {
                const maxEdge = 2048;
                const scale = Math.min(1, maxEdge / Math.max(media.naturalWidth, media.naturalHeight));
                void drawOverlayAnnotations(ink, pageStrokes, pageImgs, Math.round(media.naturalWidth * scale), Math.round(media.naturalHeight * scale));
              }
            };
            media.onerror = () => { status.textContent = '点击重试'; status.onclick = load; };
            media.src = url;
            wrap.append(media, ink);
            list.append(wrap);
            status.textContent = '1 / 1';
          }
        }
      } catch {
        if (!closed) {
          await destroyPdfDocument(pdf); pdf = null;
          status.textContent = '点击重试'; status.onclick = load;
        }
      }
    }
    load();
  }
  return { open, close: () => closeCurrent?.() };
}
