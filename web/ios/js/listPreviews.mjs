import { mediaKind } from './mediaFiles.mjs?v=20261012-ios3';
import { openPdfDocument, renderPdfPage, destroyPdfDocument } from './pdfview.js?v=20261107-legacyworker';
import { loadPageMapping, slideEntries } from './coursewarePages.mjs?v=20261022-reader';
import { layoutRect } from './orientation.mjs?v=20261221-fs1';
import { drawAnnotationStroke } from './annotation.js?v=20261223-hoverfade1';

export function playbackProgress(item) {
  const saved = item?.playbackProgress;
  const count = Number(saved?.pageCount);
  const page = Number(saved?.page);
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(page) || page < 1) return null;
  const physical = Math.min(page, count);
  const mapped = item.conversion?.statePages;
  const valid = Array.isArray(mapped) && mapped.length === count && Number.isSafeInteger(item.conversion.slideCount) &&
    item.conversion.slideCount > 0 && mapped.every(p => Number.isSafeInteger(p) && p > 0 && p <= item.conversion.slideCount);
  return { physicalPage: physical, page: valid ? mapped[physical - 1] : physical,
    pageCount: valid ? item.conversion.slideCount : count, ratio: physical / count };
}

const cache = new Map();
// 缩略图落 IndexedDB：列表关掉再打开、甚至整页刷新后都能立刻出图，不必重新渲染 PDF
const THUMB_DB = 'myclass-thumbs';
const THUMB_STORE = 'thumbs';
const THUMB_LIMIT = 200;
let thumbDbPromise = null;
let thumbWrites = 0;

function openThumbDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!thumbDbPromise) {
    thumbDbPromise = new Promise((resolve) => {
      try {
        const request = indexedDB.open(THUMB_DB, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(THUMB_STORE)) {
            const store = db.createObjectStore(THUMB_STORE, { keyPath: 'key' });
            store.createIndex('at', 'at');
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return thumbDbPromise;
}

async function readThumb(key) {
  const db = await openThumbDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const request = db.transaction(THUMB_STORE, 'readonly').objectStore(THUMB_STORE).get(key);
      request.onsuccess = () => {
        const record = request.result;
        resolve(record && record.blob instanceof Blob ? record.blob : null);
      };
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeThumb(key, blob) {
  if (!(blob instanceof Blob)) return;
  const db = await openThumbDb();
  if (!db) return;
  try {
    const store = db.transaction(THUMB_STORE, 'readwrite').objectStore(THUMB_STORE);
    store.put({ key, at: Date.now(), blob });
    thumbWrites += 1;
    if (thumbWrites % 20 === 0) pruneThumbs(db);
  } catch {
    /* 存不下就算了，下次重新渲染 */
  }
}

/** 超出上限时按写入时间清掉最旧的，避免长期占用存储 */
function pruneThumbs(db) {
  try {
    const store = db.transaction(THUMB_STORE, 'readwrite').objectStore(THUMB_STORE);
    const countRequest = store.count();
    countRequest.onsuccess = () => {
      const extra = countRequest.result - THUMB_LIMIT;
      if (extra <= 0) return;
      let removed = 0;
      const cursorRequest = store.index('at').openCursor();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor || removed >= extra) return;
        cursor.delete();
        removed += 1;
        cursor.continue();
      };
    };
  } catch {
    /* ignore */
  }
}

/** 取缩略图：内存 → IndexedDB → 现渲染。objectURL 跟着内存缓存一起复用，重开列表不用重新解码 */
async function resolveThumb(item, key, signal, getSession) {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  let blob = await readThumb(key);
  if (!blob) {
    blob = await thumbnail(item, signal, getSession);
    if (blob) writeThumb(key, blob);
  }
  if (!blob || signal.aborted) return null;
  const entry = { blob, url: URL.createObjectURL(blob) };
  cache.set(key, entry);
  while (cache.size > 80) {
    const [oldKey, oldEntry] = cache.entries().next().value;
    URL.revokeObjectURL(oldEntry.url);
    cache.delete(oldKey);
  }
  return entry;
}

const fileKeys = new WeakMap();
let fileSequence = 0;
function keyFor(item) {
  const file = item.preparedFile || item.file;
  if (file && !fileKeys.has(file)) fileKeys.set(file, ++fileSequence);
  const ann = item.annotationVersion || (Number(item.annotatedPages) > 0 ? `p${item.annotatedPages}` : '');
  return `${file ? `file:${fileKeys.get(file)}` : item.url}:page=${playbackProgress(item)?.physicalPage || 1}${ann ? `:ann=${ann}` : ''}`;
}
function waitForMedia(media, event, signal, begin) {
  return new Promise((resolve, reject) => {
    const finish = error => {
      media.removeEventListener(event, success); media.removeEventListener('error', failed);
      signal.removeEventListener('abort', abort);
      error ? reject(error) : resolve();
    };
    const success = () => finish();
    const failed = () => finish(new Error('缩略图暂不可用'));
    const abort = () => finish(new Error('cancelled'));
    if (signal.aborted) return abort();
    media.addEventListener(event, success, { once: true });
    media.addEventListener('error', failed, { once: true });
    signal.addEventListener('abort', abort, { once: true });
    try { begin(); } catch (error) { finish(error); }
  });
}
async function compositeThumbAnnotations(canvas, item, pageNumbers, getSession, signal) {
  const session = typeof getSession === 'function' ? getSession() : null;
  if (!item?.id || !session?.apiBase || !session?.token) return;
  if (!item.annotationVersion && !(Number(item.annotatedPages) > 0)) return;
  let data = null;
  try {
    const res = await fetch(`${session.apiBase}/courseware/${encodeURIComponent(item.id)}/annotations`, {
      headers: { Authorization: `Bearer ${session.token}` },
      cache: 'no-store',
      signal
    });
    if (!res.ok) return;
    data = await res.json();
  } catch {
    return;
  }
  if (!data || signal.aborted) return;
  const pages = Array.isArray(pageNumbers) && pageNumbers.length ? pageNumbers : [1];
  const pickByPages = (entries) => {
    for (let i = pages.length - 1; i >= 0; i--) {
      const p = Number(pages[i]) || 1;
      const matched = entries.filter(e => (Number(e?.page) || 1) === p);
      if (matched.length) return matched;
    }
    return [];
  };
  const pageImages = pickByPages(Array.isArray(data.images) ? data.images : []);
  const pageStrokes = pickByPages([...(data.strokes || []), ...(data.active || [])]).map(raw => ({
    ...raw,
    colorHex: raw.color || raw.colorHex || '#D00000',
    width: Number(raw.width) || 4,
    points: raw.points || []
  }));
  if (!pageImages.length && !pageStrokes.length) return;

  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  if (w <= 0 || h <= 0) return;

  if (pageImages.length) {
    const loaded = await Promise.all(pageImages.map(img => new Promise(resolve => {
      if (!img?.url) { resolve(null); return; }
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve({ meta: img, el });
      el.onerror = () => resolve(null);
      el.src = img.url;
    })));
    if (signal.aborted) return;
    for (const entry of loaded) {
      if (!entry) continue;
      ctx.drawImage(entry.el, entry.meta.x * w, entry.meta.y * h, entry.meta.w * w, entry.meta.h * h);
    }
  }

  if (pageStrokes.length) {
    // 笔迹先画到独立离屏画布，避免橡皮擦 destination-out 擦穿白色背景。
    const ink = document.createElement('canvas');
    ink.width = w;
    ink.height = h;
    const inkCtx = ink.getContext('2d');
    const rect = { left: 0, top: 0, width: w, height: h };
    for (const stroke of pageStrokes) drawAnnotationStroke(inkCtx, stroke, rect);
    ctx.drawImage(ink, 0, 0);
    ink.width = ink.height = 0;
  }
}

async function thumbnail(item, signal, getSession) {
  const file = item.preparedFile || item.file;
  const kind = mediaKind(file?.name || item.url, file?.type);
  if (item.linkUrl) return null;
  const isPdf = /\.pdf(?:[?#]|$)/i.test(item.url || '');
  if (!isPdf && !['image', 'video'].includes(kind)) return null;
  const canvas = document.createElement('canvas');
  const local = file ? URL.createObjectURL(file) : null;
  const url = local || item.url;
  let media, pdf;
  let renderedPages = [1];
  const abortPdf = () => destroyPdfDocument(pdf);
  signal.addEventListener('abort', abortPdf, { once: true });
  try {
    if (isPdf) {
      pdf = await openPdfDocument(url, { signal });
      if (signal.aborted) throw new Error('cancelled');
      const mapping = await loadPageMapping(url, pdf.numPages);
      const savedPage = playbackProgress(item)?.physicalPage || 1;
      const page = slideEntries(mapping, pdf.numPages).find(page => page.last >= savedPage);
      renderedPages = Array.isArray(page?.pages) && page.pages.length ? page.pages : [page?.last || 1];
      await renderPdfPage(pdf, page?.last || 1, canvas, 240);
      if (!local) await compositeThumbAnnotations(canvas, item, renderedPages, getSession, signal);
    } else {
      media = kind === 'image' ? new Image() : document.createElement('video');
      if (kind === 'video') {
        media.muted = true; media.playsInline = true; media.preload = 'auto';
        await waitForMedia(media, 'loadeddata', signal, () => { media.src = url; media.load(); });
        if (Number.isFinite(media.duration) && media.duration > 0.1) {
          await waitForMedia(media, 'seeked', signal, () => { media.currentTime = Math.min(0.1, media.duration / 2); });
        }
      } else await waitForMedia(media, 'load', signal, () => { media.src = url; });
      const width = media.naturalWidth || media.videoWidth;
      const height = media.naturalHeight || media.videoHeight;
      if (!width || !height) throw new Error('No image dimensions');
      const scale = Math.min(1, 180 / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(media, 0, 0, canvas.width, canvas.height);
      if (kind === 'image' && !local) await compositeThumbAnnotations(canvas, item, [1], getSession, signal);
    }
    if (signal.aborted) throw new Error('cancelled');
    return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8));
  } finally {
    signal.removeEventListener('abort', abortPdf);
    if (pdf) await destroyPdfDocument(pdf);
    if (media) { media.pause?.(); media.removeAttribute('src'); media.load?.(); }
    if (local) URL.revokeObjectURL(local);
    canvas.width = canvas.height = 0;
  }
}

/** Observe the scroll container, not draw events; bounded work and cached small blobs. */
export class ListPreviews {
  constructor(root, { getSession } = {}) {
    this.root = root; this.getSession = getSession || null; this.entries = new Map(); this.running = 0; this.closed = false;
    this.observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
      for (const entry of entries) {
        const state = this.entries.get(entry.target);
        if (state) state.visible = entry.isIntersecting;
      }
      this.pump();
    }, { root, rootMargin: '100px' }) : null;
    this.fallback = () => {
      const box = layoutRect(root);
      for (const [node, state] of this.entries) { const rect = layoutRect(node); state.visible = rect.bottom >= box.top && rect.top <= box.bottom; }
      this.pump();
    };
    if (!this.observer) root.addEventListener('scroll', this.fallback, { passive: true });
  }
  add(item, label = '文件', onPreview = null) {
    const node = document.createElement(onPreview ? 'button' : 'span'); node.className = 'file-thumbnail';
    node.textContent = label;
    if (onPreview) {
      node.type = 'button'; node.setAttribute('aria-label', `预览：${item.title || item.fileName || label}`);
      node.addEventListener('click', onPreview);
    } else node.setAttribute('aria-hidden', 'true');
    const state = { item, visible: false, done: false, controller: null, url: null };
    this.entries.set(node, state);
    this.observer?.observe(node);
    if (!this.observer) requestAnimationFrame(this.fallback);
    return node;
  }
  pump() {
    if (this.closed) return;
    for (const [node, state] of this.entries) {
      if (this.running >= 2) break;
      if (!state.visible || state.done || state.controller) continue;
      this.running++;
      state.controller = new AbortController();
      const signal = state.controller.signal;
      const timer = setTimeout(() => state.controller?.abort(), 15000);
      const key = keyFor(state.item);
      (async () => {
        try {
          const entry = await resolveThumb(state.item, key, signal, this.getSession);
          if (this.closed || signal.aborted || !entry) return;
          // objectURL 由模块级缓存管理，这里只引用，不再单独 revoke
          state.url = entry.url;
          const image = new Image(); image.alt = ''; image.src = entry.url;
          node.replaceChildren(image);
        } catch (error) {
          node.title = '缩略图暂不可用，仍可打开文件';
          if (!signal.aborted) console.warn('Thumbnail preview:', error.message);
        }
        finally {
          clearTimeout(timer); state.controller = null; state.done = true; this.running--;
          this.pump();
        }
      })();
    }
  }
  destroy() {
    this.closed = true; this.observer?.disconnect(); this.root.removeEventListener('scroll', this.fallback);
    for (const state of this.entries.values()) state.controller?.abort();
    this.entries.clear();
  }
}
