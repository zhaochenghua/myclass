// 课件 PDF 页面渲染：让 iPad 端能像 Android 端 CoursewarePdfRenderer 那样，
// 把"课件的一页"渲染成一张位图，从而复用与图片投屏完全相同的标注能力。
//
// 复用大屏端已经在用的 pdf.js（/myclass/vendor/pdfjs）；
// 服务端若只提供了旧版 UMD 构建，则自动回退。

const PDFJS_VERSION = '?v=5.4.530';
const PDFJS_LEGACY_VERSION = '?v=3.11.174-c70';
const PDFJS_MJS = '../vendor/pdfjs/build/pdf.min.mjs';
const PDFJS_WORKER_MJS = '../vendor/pdfjs/build/pdf.worker.min.mjs';
const PDFJS_C70_SCRIPT = './vendor/pdfjs-c70/pdf.min.js';
const PDFJS_C70_WORKER = './vendor/pdfjs-c70/pdf.worker.min.js';
const PDFJS_UMD_CANDIDATES = [
  '../vendor/pdfjs/legacy/build/pdf.min.js',
  '../vendor/pdfjs/build/pdf.min.js'
];
const PDFJS_UMD_WORKER = [
  '../vendor/pdfjs/legacy/build/pdf.worker.min.js',
  '../vendor/pdfjs/build/pdf.worker.min.js'
];

let pdfJsPromise = null;
let legacyPromise = null;
let fallbackIndex = -1;
let legacyLibrary = null;
let serverRenderDisabled = false;
const documentTasks = new WeakMap();

// pdf.js 4.x/5.x 的 worker 在独立线程里运行，页面里的 Promise.withResolvers
// 兜底补丁传不进 worker。浏览器原生没有它（Chrome < 119、Safari < 17.4）时
// worker 会直接起不来：worker 反复重试、PDF 一次都不会被请求，界面只剩
// “课件预览加载失败”。这种环境必须直接用旧版 UMD 构建（大屏端也是这么判断的）。
// 注意：必须在下面任何兜底补丁执行之前取这个值。
const nativeWorkerSupport = typeof Promise.withResolvers === 'function';

/** pdf.js 5.x 内部用到 Promise.withResolvers，旧版 Safari 的主线程需要兜底 */
function ensurePromiseWithResolvers() {
  if (typeof Promise.withResolvers === 'function') return;
  Promise.withResolvers = function withResolvers() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
}

// PDF.js 3's legacy worker still calls Array.at during initialization. When
// an old WebView cannot start that worker, PDF.js loads it on the main thread;
// install this missing API before either the library or fake worker executes.
function ensureLegacyArrayAt() {
  if (typeof Array.prototype.at === 'function') return;
  Object.defineProperty(Array.prototype, 'at', {
    configurable: true, writable: true,
    value: function at(index) {
      const length = this.length;
      const number = Number(index) || 0;
      const offset = number < 0 ? Math.ceil(number) : Math.floor(number);
      const position = offset < 0 ? length + offset : offset;
      return position < 0 || position >= length ? undefined : this[position];
    }
  });
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`无法加载 ${src}`));
    document.head.appendChild(script);
  });
}

function loadLegacyPdfJs() {
  if (legacyPromise) return legacyPromise;
  ensureLegacyArrayAt();
  legacyPromise = (async () => {
    // 旧版 WebView（如安卓 9 Chrome 74）不支持 pdfjs 3.x 官方 legacy 包里的 ?. / ?? / #private 语法，
    // 优先加载经 Chrome 70 目标转译的 pdfjs-c70 构建；现代浏览器作为兜底候选保留。
    const scripts = window.__myclassLegacyMode
      ? [PDFJS_C70_SCRIPT, ...PDFJS_UMD_CANDIDATES]
      : [...PDFJS_UMD_CANDIDATES, PDFJS_C70_SCRIPT];
    const workers = window.__myclassLegacyMode
      ? [PDFJS_C70_WORKER, ...PDFJS_UMD_WORKER]
      : [...PDFJS_UMD_WORKER, PDFJS_C70_WORKER];
    for (let index = 0; index < scripts.length; index += 1) {
      try {
        // UMD describes the module format, not browser compatibility. Use the
        // actual legacy build and its matching worker on older WebViews.
        const previous = window.pdfjsLib;
        await loadScript(`${scripts[index]}${PDFJS_LEGACY_VERSION}`);
        const lib = window.pdfjsLib;
        if (!lib?.getDocument || lib === previous) continue;
        fallbackIndex = index;
        lib.GlobalWorkerOptions.workerSrc = `${workers[index]}${PDFJS_LEGACY_VERSION}`;
        legacyLibrary = lib;
        return lib;
      } catch {
        /* 尝试下一个候选 */
      }
    }
    throw new Error('PDF 组件加载失败，请检查服务器 vendor 资源');
  })();
  // 失败后允许下一次重新尝试，不把失败结果永久缓存。
  legacyPromise.catch(() => { legacyPromise = null; });
  return legacyPromise;
}

export function loadPdfJs() {
  ensurePromiseWithResolvers();
  if (!nativeWorkerSupport) return loadLegacyPdfJs();
  if (pdfJsPromise) return pdfJsPromise;

  pdfJsPromise = (async () => {
    try {
      // import() resolves relative to this module (ios/js/), whereas the other
      // resource URLs resolve relative to the document (ios/).
      const dynamicImport = new Function('u', 'return import(u)');
      const lib = await dynamicImport(new URL(`${PDFJS_MJS}${PDFJS_VERSION}`, document.baseURI).href);
      lib.GlobalWorkerOptions.workerSrc = `${PDFJS_WORKER_MJS}${PDFJS_VERSION}`;
      return lib;
    } catch {
      // 旧版服务端只有 UMD 构建
      return loadLegacyPdfJs();
    }
  })();

  return pdfJsPromise;
}

export function pdfJsUsesLegacyBuild() {
  return fallbackIndex >= 0 || !nativeWorkerSupport;
}

export function warmPdfJs() {
  // 旧安卓平板优先使用服务端按页渲染 JPEG 图片，无需提前加载 1.4MB 的 PDF.js
  if (typeof window !== 'undefined' && window.__myclassLegacyMode && !serverRenderDisabled) return;
  loadPdfJs().catch(() => {});
}

function canTryServerPdf(url) {
  if (serverRenderDisabled) return false;
  if (typeof window === 'undefined' || !window.__myclassLegacyMode) return false;
  if (typeof url !== 'string' || !url || url.startsWith('blob:') || url.startsWith('data:')) return false;
  return /\/public\/courseware\/[^/?#]+\.pdf(?:[?#]|$)/i.test(url);
}

async function openServerPdfDocument(url, signal) {
  if (!canTryServerPdf(url)) return null;
  try {
    const metaUrl = new URL(`../api/courseware/pdf-meta?url=${encodeURIComponent(url)}`, document.baseURI).href;
    const res = await fetch(metaUrl, { signal, cache: 'no-store' });
    if (res.status === 501) {
      serverRenderDisabled = true;
      return null;
    }
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.serverRender || !data.pageCount) {
      if (data && data.serverRender === false) serverRenderDisabled = true;
      return null;
    }
    const pageWidth = Number(data.pageWidth) || 1600;
    const pageHeight = Number(data.pageHeight) || 900;
    return {
      __serverPdf: true,
      url,
      numPages: Math.max(1, Math.floor(Number(data.pageCount) || 1)),
      pageWidth,
      pageHeight,
      v: data.v || 0,
      getPage() {
        return Promise.resolve({
          getViewport: ({ scale = 1 } = {}) => ({
            width: pageWidth * scale,
            height: pageHeight * scale
          }),
          cleanup() {}
        });
      }
    };
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}

export async function openPdfDocument(url, { signal } = {}) {
  const serverDoc = await openServerPdfDocument(url, signal);
  if (serverDoc) return serverDoc;
  const lib = await loadPdfJs();
  try {
    return await openWith(lib, url, signal);
  } catch (error) {
    // 现代构建在个别浏览器上仍可能起不来（worker 初始化失败等）。
    // 整个会话退回旧版 UMD 构建再试一次，避免整块课件都打不开。
    if (signal?.aborted || lib === legacyLibrary) throw error;
    // Subsequent documents and callers reading OPS must use the same engine
    // as the recovered document, rather than returning the failed modern one.
    pdfJsPromise = loadLegacyPdfJs();
    return openWith(await pdfJsPromise, url, signal);
  }
}

async function openWith(pdfjsLib, url, signal) {
  if (signal?.aborted) throw new Error('cancelled');
  // 禁用整文件流式下载与自动全量拉取：配合服务端 Accept-Ranges: bytes，
  // 打开大体积 PPT/PDF 时只按 64KB Range 拉取目录和当前显示页，避免数十 MB 整包阻塞首屏出图。
  const task = pdfjsLib.getDocument({
    url,
    cMapUrl: '../vendor/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '../vendor/pdfjs/standard_fonts/',
    disableAutoFetch: true,
    disableStream: true,
    rangeChunkSize: 65536
  });
  const abort = () => { Promise.resolve(task.destroy()).catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    let document;
    try {
      document = await task.promise;
    } catch (error) {
      // 失败的任务要显式销毁，避免换旧版构建重试时留下半个 worker。
      Promise.resolve(task.destroy()).catch(() => {});
      throw error;
    }
    documentTasks.set(document, task);
    return document;
  }
  finally { signal?.removeEventListener('abort', abort); }
}

/**
 * 把第 pageNumber 页（1 基）渲染到 canvas，返回页面像素尺寸。
 * maxEdge 限制渲染分辨率，避免整本大课件一次性占满内存。
 * 数值比 Android 的 DEFAULT_MAX_EDGE=2048 大一档：iPad 横屏已改为整屏显示课件
 * （宽约 1117 CSS px，2x 屏即 ~2234 物理像素），2048 的长边会被拉伸发虚。
 * 缩放上限 4 与 Android CoursewarePdfRenderer 的 coerceIn(0.25f, 4f) 保持一致。
 */
/**
 * 根据设备屏幕与内核性能决定课件页渲染长边：
 * - 旧版 WebView（如安卓 9 Chrome 74）封顶 1536px：8–10 寸屏足够清晰，像素量仅为 2560 的 ~36%，翻页速度提升 2~3 倍；
 * - 现代设备按物理长边 × 1.15 自适应（1600~2560px），高分 iPad Pro 保持超清，中端机避免无谓过采样。
 */
export function preferredCoursewareRenderEdge() {
  if (typeof window !== 'undefined' && window.__myclassLegacyMode) {
    return 1280;
  }
  if (typeof window === 'undefined') return 2048;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const longCss = Math.max(window.innerWidth || 1024, window.innerHeight || 768);
  const ideal = Math.round(longCss * dpr * 1.15);
  return Math.max(1600, Math.min(2560, ideal));
}

function renderServerPdfPage(doc, target, canvas, maxEdge, onTask) {
  const w = maxEdge <= 640 ? 640 : maxEdge <= 960 ? 960 : maxEdge <= 1280 ? 1280 : 1600;
  const vParam = doc.v ? `&v=${encodeURIComponent(doc.v)}` : '';
  const imgUrl = new URL(
    `../api/courseware/page-image?url=${encodeURIComponent(doc.url)}&page=${target}&w=${w}${vParam}`,
    document.baseURI
  ).href;

  return new Promise((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const cancelTask = {
      cancel() {
        if (settled) return;
        settled = true;
        img.onload = null;
        img.onerror = null;
        img.src = '';
        const err = new Error('Rendering cancelled');
        err.name = 'RenderingCancelledException';
        reject(err);
      }
    };
    if (typeof onTask === 'function') onTask(cancelTask);
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (settled) return;
      settled = true;
      const width = img.naturalWidth || doc.pageWidth || 1280;
      const height = img.naturalHeight || doc.pageHeight || 720;
      canvas.width = Math.max(1, width);
      canvas.height = Math.max(1, height);
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve({ width: canvas.width, height: canvas.height, page: target });
    };
    img.onerror = () => {
      if (settled) return;
      settled = true;
      reject(new Error(`第 ${target} 页图片加载失败`));
    };
    img.src = imgUrl;
  });
}

export async function renderPdfPage(document, pageNumber, canvas, maxEdge = 2560, { onTask } = {}) {
  const total = document.numPages || 1;
  const target = Math.min(Math.max(1, Math.round(pageNumber) || 1), total);
  if (document.__serverPdf) {
    return renderServerPdfPage(document, target, canvas, maxEdge, onTask);
  }
  const page = await document.getPage(target);

  try {
    const base = page.getViewport({ scale: 1 });
    const longest = Math.max(base.width, base.height) || 1;
    const scale = Math.min(maxEdge / longest, 4);
    const viewport = page.getViewport({ scale });

    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    const context = canvas.getContext('2d', { alpha: false });
    // PDF 背景透明，补白底（与 Android CoursewarePdfRenderer 一致）
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);

    const renderTask = page.render({ canvasContext: context, viewport });
    if (typeof onTask === 'function') onTask(renderTask);
    await renderTask.promise;
    return { width: canvas.width, height: canvas.height, page: target };
  } finally {
    page.cleanup?.();
  }
}

export function destroyPdfDocument(document) {
  if (!document || document.__serverPdf) return;
  try {
    const task = documentTasks.get(document);
    documentTasks.delete(document);
    return Promise.resolve(task ? task.destroy() : document.destroy?.()).catch(() => {});
  } catch {
    /* ignore */
  }
}
