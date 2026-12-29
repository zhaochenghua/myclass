(function () {
  'use strict';

  const A4_W = 794;
  const A4_H = 1123;
  const MM_TO_PX = 96 / 25.4;
  const A4_PRINT_W = Math.floor(210 * MM_TO_PX);
  const A4_PRINT_H = Math.floor(297 * MM_TO_PX);
  const PAGE_BOTTOM_SAFE_PX = 10;
  const CHENJI_APP_ID = '5';
  const CHENJI_MODULE_URL = './ios/js/chenji.mjs?v=20261226-cjfix1';
  const SHARED_OVERRIDES_KEY = 'myclass.mistakeBook.qOverrides.v1';
  const MAX_STORED_OVERRIDES = 800;
  const DRAFT_DB_NAME = 'myclass_mistake_book_v1';
  const DRAFT_STORE_NAME = 'drafts';
  const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  const DATA_URL_GLOBAL_RE = /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g;
  const DRAFT_IMG_TOKEN_RE = /mbimg:\/\/(\d+)/g;

  const DENSITY_PRESETS = {
    ultra: { fontSize: 9, lineHeight: 1.24, gapPx: 4, marginMm: 7, imageScale: 100, defaultSpacePx: 0 },
    compact: { fontSize: 9.5, lineHeight: 1.32, gapPx: 6, marginMm: 9, imageScale: 100, defaultSpacePx: 0 },
    standard: { fontSize: 10.5, lineHeight: 1.46, gapPx: 11, marginMm: 12, imageScale: 100, defaultSpacePx: 24 },
    spacious: { fontSize: 11.5, lineHeight: 1.62, gapPx: 16, marginMm: 15, imageScale: 100, defaultSpacePx: 56 }
  };
  const DENSITY_LABELS = {
    ultra: '超紧',
    compact: '紧凑',
    standard: '标准',
    spacious: '宽松'
  };

  const ALLOWED_TAGS = new Set([
    'p', 'br', 'div', 'span', 'strong', 'b', 'em', 'i', 'u', 'sub', 'sup',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'ul', 'ol', 'li',
    'hr', 'blockquote', 'pre', 'code', 'img', 'svg', 'path', 'line', 'rect',
    'circle', 'polygon', 'polyline', 'text', 'g'
  ]);
  const SAFE_ATTRS = new Set([
    'src', 'alt', 'colspan', 'rowspan', 'viewbox', 'width', 'height',
    'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'points',
    'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'font-size', 'text-anchor'
  ]);

  let hostCtx = null;
  let mounted = false;
  let chenjiModPromise = null;
  let relayoutTimer = null;
  let resizeObserver = null;
  let dragFromIndex = -1;
  let nextQuestionSeq = 1;
  let currentPreviewScale = 1;
  let classRefreshToken = 0;
  let draftDbPromise = null;
  let draftSaveTimer = 0;
  let draftRestoring = false;
  let draftAutoRestoreAttempted = false;
  let historyGuardArmed = false;
  let lastBackInterceptAt = 0;
  let intentionalBackUntil = 0;
  let navigationGuardsBound = false;
  const imageDimCache = new Map(); // src -> { w, h }
  const imageProbePending = new Set();
  const croppedImageCache = new Map(); // `${srcKey}::${cropKey}` -> dataUrl
  const croppedImagePending = new Set();
  const autoSplitAttempted = new Set();
  const sharedQuestionOverrides = loadSharedOverridesFromStorage();

  function loadSharedOverridesFromStorage() {
    const map = new Map();
    try {
      const raw = localStorage.getItem(SHARED_OVERRIDES_KEY);
      if (!raw) return map;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (k && v && typeof v === 'object') map.set(k, v);
        }
      }
    } catch {}
    return map;
  }

  function persistSharedOverridesToStorage() {
    try {
      const entries = [...sharedQuestionOverrides.entries()];
      const trimmed = entries.length > MAX_STORED_OVERRIDES
        ? entries.slice(entries.length - MAX_STORED_OVERRIDES)
        : entries;
      const out = {};
      for (const [k, v] of trimmed) {
        // 避免将超大 base64 题干写进 localStorage 撑爆配额；排版微调参数则完整持久化
        const safeCopy = {
          spanFull: Boolean(v.spanFull),
          imageScale: Number(v.imageScale) || 100,
          imageWidths: v.imageWidths || {},
          imageOffsets: v.imageOffsets || {},
          imageCrops: v.imageCrops || {},
          imageSplits: v.imageSplits || {},
          splitAcrossCols: Boolean(v.splitAcrossCols),
          deletedImages: v.deletedImages || {},
          spacePx: v.spacePx === null || v.spacePx === undefined ? null : Number(v.spacePx),
          updatedAt: v.updatedAt || Date.now()
        };
        if (typeof v.answer === 'string' && v.answer.length < 4000) safeCopy.answer = v.answer;
        if (typeof v.analysisHtml === 'string' && v.analysisHtml.length < 8000) safeCopy.analysisHtml = v.analysisHtml;
        if (typeof v.stemHtml === 'string' && v.stemHtml.length < 12000) safeCopy.stemHtml = v.stemHtml;
        if (Array.isArray(v.options) && JSON.stringify(v.options).length < 6000) safeCopy.options = v.options;
        out[k] = safeCopy;
      }
      localStorage.setItem(SHARED_OVERRIDES_KEY, JSON.stringify(out));
    } catch {}
  }

  function clonePlain(obj) {
    return obj && typeof obj === 'object' ? JSON.parse(JSON.stringify(obj)) : {};
  }

  function hasQuestionCustomAdjustment(q) {
    if (!q) return false;
    return Boolean(
      q.spanFull
      || (Number(q.imageScale) && Number(q.imageScale) !== 100)
      || q.spacePx !== null
      || (q.imageWidths && Object.keys(q.imageWidths).length > 0)
      || (q.imageOffsets && Object.keys(q.imageOffsets).length > 0)
      || (q.imageCrops && Object.keys(q.imageCrops).length > 0)
      || hasActiveImageSplits(q)
      || Boolean(q.splitAcrossCols)
      || (q.deletedImages && Object.values(q.deletedImages).some(Boolean))
      || q._contentEdited
    );
  }

  function applyOverrideToQuestion(q, ov) {
    if (!q || !ov || typeof ov !== 'object') return q;
    if (ov.spanFull !== undefined) q.spanFull = Boolean(ov.spanFull);
    if (ov.imageScale !== undefined) q.imageScale = Number(ov.imageScale) || 100;
    if (ov.spacePx !== undefined) q.spacePx = ov.spacePx === null ? null : Number(ov.spacePx);
    if (ov.imageWidths && typeof ov.imageWidths === 'object') q.imageWidths = clonePlain(ov.imageWidths);
    if (ov.imageOffsets && typeof ov.imageOffsets === 'object') q.imageOffsets = clonePlain(ov.imageOffsets);
    if (ov.imageCrops && typeof ov.imageCrops === 'object') q.imageCrops = clonePlain(ov.imageCrops);
    if (ov.imageSplits && typeof ov.imageSplits === 'object') q.imageSplits = clonePlain(ov.imageSplits);
    if (ov.splitAcrossCols !== undefined) q.splitAcrossCols = Boolean(ov.splitAcrossCols);
    if (ov.deletedImages && typeof ov.deletedImages === 'object') q.deletedImages = clonePlain(ov.deletedImages);
    if (ov._contentEdited) {
      if (typeof ov.stemHtml === 'string') q.stemHtml = ov.stemHtml;
      if (Array.isArray(ov.options)) q.options = clonePlain(ov.options);
      if (typeof ov.answer === 'string') q.answer = ov.answer;
      if (typeof ov.analysisHtml === 'string') q.analysisHtml = ov.analysisHtml;
      q._contentEdited = true;
    }
    return q;
  }

  function recordAndSyncSharedOverride(q) {
    if (!q || !q.sharedKey) return;
    if (!hasQuestionCustomAdjustment(q)) {
      sharedQuestionOverrides.delete(q.sharedKey);
    } else {
      const ov = {
        spanFull: Boolean(q.spanFull),
        imageScale: Number(q.imageScale) || 100,
        spacePx: q.spacePx === null || q.spacePx === undefined ? null : Number(q.spacePx),
        imageWidths: clonePlain(q.imageWidths),
        imageOffsets: clonePlain(q.imageOffsets),
        imageCrops: clonePlain(q.imageCrops),
        imageSplits: clonePlain(q.imageSplits),
        splitAcrossCols: Boolean(q.splitAcrossCols),
        deletedImages: clonePlain(q.deletedImages),
        _contentEdited: Boolean(q._contentEdited),
        updatedAt: Date.now()
      };
      if (q._contentEdited) {
        ov.stemHtml = q.stemHtml;
        ov.options = clonePlain(q.options);
        ov.answer = q.answer;
        ov.analysisHtml = q.analysisHtml;
      }
      sharedQuestionOverrides.set(q.sharedKey, ov);
    }
    persistSharedOverridesToStorage();

    // 实时同步到当前已批量生成的其他所有同学的同一道题
    if (Array.isArray(state.batchDocs)) {
      const latestOv = sharedQuestionOverrides.get(q.sharedKey);
      for (const doc of state.batchDocs) {
        for (const otherQ of doc.questions || []) {
          if (otherQ === q || otherQ.sharedKey !== q.sharedKey) continue;
          if (latestOv) {
            applyOverrideToQuestion(otherQ, latestOv);
          } else {
            otherQ.spanFull = false;
            otherQ.imageScale = 100;
            otherQ.imageWidths = {};
            otherQ.imageOffsets = {};
            otherQ.imageCrops = {};
            otherQ.imageSplits = {};
            otherQ.splitAcrossCols = false;
            otherQ.deletedImages = {};
            otherQ.spacePx = null;
          }
        }
      }
    }
  }

  const state = {
    title: '学生错题集（A4 打印版）',
    subtitle: '',
    mobileView: 'controls',
    zoomMode: 'auto',
    layout: {
      columns: 2,
      density: 'standard',
      fontSize: 10.5,
      lineHeight: 1.46,
      gapPx: 11,
      marginMm: 12,
      imageScale: 100,
      defaultSpacePx: 24,
      answerMode: 'end', // 'none' | 'inline' | 'end'
      showAnalysis: false,
      showMeta: true,
      autoOptionGrid: true,
      showHeader: true,
      showFooter: true
    },
    questions: [],
    selectedQuestionId: null,
    batchDocs: null, // [{ studentName, studentCode, title, subtitle, questions }]
    batchIndex: 0,
    batchZipExporting: false,
    batchBusy: false,
    batchSummaryText: '',
    chenji: {
      connected: false,
      loading: false,
      status: '',
      error: '',
      session: null,
      exams: [],
      subjectNames: [],
      selectedSubjectName: '',
      checkedExamIds: new Set(),
      classes: [], // [{ id, name, classDim }]
      selectedClassId: '',
      selectedClassName: '',
      examMetaCache: new Map(), // examId -> { version, subjects }
      examDataCache: new Map(), // `${examId}::${subjectId}::${classId}` -> bundle | null
      examOutlineCache: new Map(), // `${examId}::${subjectName}::${className}` -> { examId, examName, items, rawSheet } | null
      noPaperExamIds: new Set(), // 未上传试题的考试 ID 集合
      excludedQuestionKeys: new Set(), // 未勾选题号集合（默认为空 = 默认全选）
      questionFilterCollapsed: false,
      questionFilterLoading: false,
      rosterStudents: [], // [{ key, studentId, name, code, score }]
      mode: 'student', // 'student' | 'class'
      includePartial: true,
      includeBlank: true,
      batchAutoPack: true,
      rateThreshold: 70,
      studentQuery: '',
      activeStudentKey: '',
      checkedStudentKeys: new Set()
    },
    editingQuestionId: null,
    draftImages: [],
    lastStats: { pages: 0, avgUtil: 0, questionCount: 0 }
  };

  function el(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function stripText(html) {
    const div = document.createElement('div');
    div.innerHTML = String(html || '');
    return (div.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function parseCssLenToPx(rawVal, refFontPx = 14) {
    if (rawVal === null || rawVal === undefined) return 0;
    const m = /^\s*([\d.]+)\s*(px|pt|em|rem|mm|cm)?\s*$/i.exec(String(rawVal));
    if (!m) return 0;
    const num = Number(m[1]);
    if (!Number.isFinite(num) || num <= 0) return 0;
    const unit = (m[2] || 'px').toLowerCase();
    let px = num;
    if (unit === 'pt') px = num * (96 / 72);
    else if (unit === 'em' || unit === 'rem') px = num * refFontPx;
    else if (unit === 'mm') px = num * MM_TO_PX;
    else if (unit === 'cm') px = num * MM_TO_PX * 10;
    return px > 0 && px < 4000 ? Math.round(px * 10) / 10 : 0;
  }

  function sanitizeHtml(rawHtml, imageMap = {}) {
    if (!rawHtml) return '';
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div>${String(rawHtml)}</div>`, 'text/html');
    const root = doc.body.firstElementChild;
    if (!root) return '';

    function cleanNode(node) {
      if (node.nodeType === Node.TEXT_NODE) return node.cloneNode(true);
      if (node.nodeType !== Node.ELEMENT_NODE) return null;
      const tag = node.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'iframe' || tag === 'object') return null;
      if (!ALLOWED_TAGS.has(tag)) {
        const frag = document.createDocumentFragment();
        for (const child of node.childNodes) {
          const cleaned = cleanNode(child);
          if (cleaned) frag.appendChild(cleaned);
        }
        return frag;
      }
      const isSvg = ['svg', 'path', 'line', 'rect', 'circle', 'polygon', 'polyline', 'text', 'g'].includes(tag);
      const out = isSvg
        ? document.createElementNS('http://www.w3.org/2000/svg', tag)
        : document.createElement(tag);

      if (tag === 'img') {
        const rawStyle = node.getAttribute('style') || '';
        const rawClass = `${node.getAttribute('class') || ''} ${node.parentElement?.getAttribute?.('class') || ''}`;
        const rawSrc = (node.getAttribute('src') || '').trim();
        const wStyle = /(?:^|;)\s*width\s*:\s*([^;]+)/i.exec(rawStyle);
        const hStyle = /(?:^|;)\s*height\s*:\s*([^;]+)/i.exec(rawStyle);
        const vaStyle = /(?:^|;)\s*vertical-align\s*:\s*([^;]+)/i.exec(rawStyle);
        const origW = parseCssLenToPx(wStyle ? wStyle[1] : node.getAttribute('width'));
        const origH = parseCssLenToPx(hStyle ? hStyle[1] : node.getAttribute('height'));
        const origVa = vaStyle ? vaStyle[1].trim() : '';
        const hasFormulaMarker = node.hasAttribute('tex')
          || node.hasAttribute('latex')
          || node.hasAttribute('data-latex')
          || node.hasAttribute('data-math')
          || node.hasAttribute('data-formula')
          || /\b(?:formula|math|latex|tex|equation|katex|wiris|mathtype|mathml|jyeoo-math)\b/i.test(rawClass)
          || /(?:formula|latex|mathtype|wiris|tex2img|mathimg|equation|\.(?:wmf|emf))/i.test(rawSrc)
          || /^-[\d.]+\s*(?:px|pt|em|ex)$/i.test(origVa);
        if (origW > 0) out.setAttribute('data-mb-orig-w', String(origW));
        if (origH > 0) out.setAttribute('data-mb-orig-h', String(origH));
        if (origVa && /^(?:middle|sub|super|baseline|text-bottom|text-top|-?[\d.]+(?:px|pt|em|ex|%))$/i.test(origVa)) {
          out.setAttribute('data-mb-orig-va', origVa);
        }
        if (hasFormulaMarker) out.setAttribute('data-mb-is-formula', '1');
      }

      for (const attr of Array.from(node.attributes)) {
        const name = attr.name.toLowerCase();
        if (!SAFE_ATTRS.has(name)) continue;
        // 剥离原始 <img> 的 width/height 属性（已提取到 data-mb-orig-w/h 供公式与智能排版引擎使用）
        if (tag === 'img' && (name === 'width' || name === 'height')) continue;
        let val = attr.value.trim();
        if (name === 'src') {
          if (imageMap && imageMap[val]) val = imageMap[val];
          if (!/^data:image\/(png|jpeg|jpg|gif|webp|bmp|svg\+xml);/i.test(val) && !/^https?:\/\//i.test(val)) {
            continue;
          }
        }
        out.setAttribute(attr.name, val);
      }
      for (const child of node.childNodes) {
        const cleaned = cleanNode(child);
        if (cleaned) out.appendChild(cleaned);
      }
      return out;
    }

    const wrapper = document.createElement('div');
    for (const child of root.childNodes) {
      const cleaned = cleanNode(child);
      if (cleaned) wrapper.appendChild(cleaned);
    }
    return wrapper.innerHTML;
  }

  function makeQuestion(raw) {
    const seq = nextQuestionSeq++;
    const q = {
      id: raw.id || `q-${Date.now()}-${seq}`,
      sharedKey: String(raw.sharedKey || '').trim(),
      origNo: String(raw.origNo || '').trim(),
      groupKey: String(raw.groupKey || '').trim(),
      groupLabel: String(raw.groupLabel || '').trim(),
      originalIndex: raw.originalIndex ?? seq,
      no: String(raw.no || seq).trim(),
      source: String(raw.source || '').trim(),
      stemHtml: String(raw.stemHtml || ''),
      options: Array.isArray(raw.options) ? raw.options : [],
      answer: String(raw.answer || ''),
      analysisHtml: String(raw.analysisHtml || ''),
      classRate: String(raw.classRate || ''),
      studentResult: String(raw.studentResult || ''), // e.g. '作答: B' or '得分: 2/6'
      isWrong: raw.isWrong !== false,
      examPaperW: Number(raw.examPaperW) || 0,
      spanFull: Boolean(raw.spanFull),
      imageScale: Number(raw.imageScale) || 100, // percentage multiplier on top of global imageScale
      imageWidths: raw.imageWidths && typeof raw.imageWidths === 'object' ? clonePlain(raw.imageWidths) : {},
      imageOffsets: raw.imageOffsets && typeof raw.imageOffsets === 'object' ? clonePlain(raw.imageOffsets) : {},
      imageCrops: raw.imageCrops && typeof raw.imageCrops === 'object' ? clonePlain(raw.imageCrops) : {},
      imageSplits: raw.imageSplits && typeof raw.imageSplits === 'object' ? clonePlain(raw.imageSplits) : {},
      splitAcrossCols: Boolean(raw.splitAcrossCols),
      deletedImages: raw.deletedImages && typeof raw.deletedImages === 'object' ? clonePlain(raw.deletedImages) : {},
      spacePx: raw.spacePx === undefined ? null : Number(raw.spacePx), // null = use global default
      pageBreakBefore: Boolean(raw.pageBreakBefore),
      _contentEdited: Boolean(raw._contentEdited)
    };
    if (q.sharedKey && sharedQuestionOverrides.has(q.sharedKey)) {
      applyOverrideToQuestion(q, sharedQuestionOverrides.get(q.sharedKey));
    }
    return q;
  }

  function loadChenjiModule() {
    if (!chenjiModPromise) {
      chenjiModPromise = window.__myclassLegacyModules?.chenji
        ? Promise.resolve(window.__myclassLegacyModules.chenji)
        : import(CHENJI_MODULE_URL);
    }
    return chenjiModPromise;
  }

  async function chenjiPostDirect(session, pathname, body) {
    const mod = await loadChenjiModule();
    const url = new URL(mod.CHENJI_ORIGIN + pathname);
    url.searchParams.set('tenant_id', session.tenantId);
    const res = await fetch(url.href, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-APP-ID': CHENJI_APP_ID,
        'X-TOKEN': session.token
      },
      body: JSON.stringify(body),
      cache: 'no-store'
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok) throw new Error(payload?.message || `晨计请求失败（HTTP ${res.status}）`);
    const code = Number(payload?.code);
    if (code !== 200 && code !== 0) {
      if (code === 401) throw new Error('晨计登录已过期，请重新连接晨计');
      throw new Error(payload?.message || `晨计接口返回异常（${payload?.code ?? '未知'}）`);
    }
    return payload?.data ?? payload;
  }

  function compactAnswerHtml(html) {
    let s = String(html || '').trim();
    if (!s) return '';
    // 清理晨计富文本中的多余空段落、首尾换行和连续空行，让答案显示更紧凑
    s = s
      .replace(/<p[^>]*>\s*(?:&nbsp;|&#160;|\u00a0|<br\s*\/?>)*\s*<\/p>/gi, '')
      .replace(/(?:<br\s*\/?>\s*){2,}/gi, '<br>')
      .replace(/^(?:\s*<br\s*\/?>)+/i, '')
      .replace(/(?:<br\s*\/?>\s*)+$/i, '')
      .trim();
    // 单个纯文本 <p>...</p> 拆成行内片段，避免撑高行距
    const singleP = /^<p[^>]*>([\s\S]*?)<\/p>$/i.exec(s);
    if (singleP && !/<(?:p|div|table|ul|ol|img|svg)\b/i.test(singleP[1])) {
      s = singleP[1].trim();
    }
    return s;
  }

  function extractDistributeRightAnswer(distEntry) {
    const distributes = Array.isArray(distEntry?.distributes) ? distEntry.distributes : [];
    const labels = [];
    for (const d of distributes) {
      if (d?.right_or_full !== true) continue;
      const name = String(d?.name ?? '').trim();
      if (!name) continue;
      if (['满分', '0分', '未作答', '优秀作答', '典型错误'].includes(name)) continue;
      if (/分$/.test(name) || /^[(\[]\s*\d/.test(name)) continue;
      if (!labels.includes(name)) labels.push(name);
    }
    return labels.join('/');
  }

  function normalizeRichFingerprint(html) {
    const raw = String(html || '').trim();
    if (!raw) return '';
    const imgSrcs = [];
    const imgRe = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
    let m;
    while ((m = imgRe.exec(raw))) {
      const src = (m[1] ?? m[2] ?? m[3] ?? '').replace(/&amp;/gi, '&').trim();
      if (src) imgSrcs.push(src);
    }
    const text = stripText(raw)
      .replace(/[\s\u00a0]+/g, '')
      .replace(/[；;，,。\.、：:（）()\[\]【】]/g, '')
      .toLowerCase();
    return `${text}|imgs:${imgSrcs.join(',')}`;
  }

  function extractRichMeta(html) {
    const raw = String(html || '').trim();
    const imgSrcs = [];
    const imgRe = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
    let m;
    while ((m = imgRe.exec(raw))) {
      const src = (m[1] ?? m[2] ?? m[3] ?? '').replace(/&amp;/gi, '&').trim();
      if (src) imgSrcs.push(src);
    }
    const text = stripText(raw)
      .replace(/[\s\u00a0]+/g, '')
      .replace(/[；;，,。\.、：:]/g, '')
      .toLowerCase();
    return { text, imgSrcs, fp: normalizeRichFingerprint(raw) };
  }

  function richContains(outerHtml, innerHtml) {
    const outer = extractRichMeta(outerHtml);
    const inner = extractRichMeta(innerHtml);
    if (!inner.text && !inner.imgSrcs.length) return true;
    if (!outer.text && !outer.imgSrcs.length) return false;
    if (outer.fp && outer.fp === inner.fp) return true;
    const textOk = !inner.text || (Boolean(outer.text) && outer.text.includes(inner.text));
    const imgsOk = inner.imgSrcs.every(src => outer.imgSrcs.includes(src));
    return textOk && imgsOk;
  }

  function dedupRichList(list) {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(list) ? list : []) {
      const cleaned = compactAnswerHtml(item);
      if (!cleaned || !hasRichOptionHtml(cleaned)) continue;
      const fp = normalizeRichFingerprint(cleaned);
      if (fp && seen.has(fp)) continue;
      if (fp) seen.add(fp);
      out.push(cleaned);
    }
    return out;
  }

  function collectNodeAliases(node) {
    const ids = [];
    const push = v => {
      const s = String(v ?? '').trim();
      if (s && s !== '0' && !ids.includes(s)) ids.push(s);
    };
    push(node?.question_id);
    push(node?.id);
    push(node?.paper_question?.id);
    push(node?.paper_question?.question?.id);
    push(node?.question?.id);
    return ids;
  }

  function extractDirectAnswersFromNode(node) {
    const pq = node?.paper_question || {};
    const q = pq.question || node?.question || {};
    const list = [];
    const pushRaw = raw => {
      const val = typeof raw === 'string' ? raw : String(raw?.content ?? raw?.answer ?? '');
      const cleaned = compactAnswerHtml(val);
      if (cleaned && hasRichOptionHtml(cleaned)) list.push(cleaned);
    };
    if (Array.isArray(q.answers)) q.answers.forEach(pushRaw);
    else if (q.answer) pushRaw(q.answer);
    if (!list.length && Array.isArray(pq.answers)) pq.answers.forEach(pushRaw);
    if (!list.length && (pq.answer || pq.right_answer)) pushRaw(pq.answer || pq.right_answer);
    if (!list.length && Array.isArray(node?.answers)) node.answers.forEach(pushRaw);
    if (!list.length && (node?.answer || node?.right_answer)) pushRaw(node.answer || node.right_answer);
    return dedupRichList(list);
  }

  function extractDirectAnalysesFromNode(node) {
    const pq = node?.paper_question || {};
    const q = pq.question || node?.question || {};
    const list = [];
    const pushRaw = raw => {
      const val = typeof raw === 'string' ? raw : String(raw?.content ?? raw?.analysis ?? '');
      const cleaned = compactAnswerHtml(val);
      if (cleaned && hasRichOptionHtml(cleaned)) list.push(cleaned);
    };
    if (Array.isArray(q.analyses)) q.analyses.forEach(pushRaw);
    else if (q.analysis) pushRaw(q.analysis);
    if (!list.length && Array.isArray(pq.analyses)) pq.analyses.forEach(pushRaw);
    if (!list.length && Array.isArray(node?.analyses)) node.analyses.forEach(pushRaw);
    if (!list.length && node?.analysis) pushRaw(node.analysis);
    return dedupRichList(list);
  }

  function formatSubQuestionLabel(rawTitle, parentTitle, fallbackIdx) {
    let label = String(rawTitle || '').trim();
    const parent = String(parentTitle || '').trim();
    if (parent && label.startsWith(parent) && label.length > parent.length) {
      label = label.slice(parent.length).replace(/^[\.\-、\s]+/, '').trim();
    }
    if (!label) label = `(${fallbackIdx})`;
    if (/^\d+$/.test(label)) label = `(${label})`;
    return label;
  }

  function getChildSourceGroups(cur) {
    const groups = [];
    const pushArr = arr => {
      if (Array.isArray(arr) && arr.length > 0 && !groups.includes(arr)) groups.push(arr);
    };
    pushArr(cur?.children);
    pushArr(cur?.paper_question?.sub_questions);
    pushArr(cur?.paper_question?.question?.sub_questions);
    pushArr(cur?.question?.sub_questions);
    return groups;
  }

  function extractCompositeAnswerAndAnalysis(rootNode, distMap = {}) {
    const parentTitle = String(rootNode?.question_title || rootNode?.paper_question?.name || '').trim();
    const rootQid = String(rootNode?.question_id || rootNode?.paper_question?.id || rootNode?.paper_question?.question?.id || '').trim();

    const rootAnswers = extractDirectAnswersFromNode(rootNode);
    const rootAnalyses = extractDirectAnalysesFromNode(rootNode);

    const rootAliases = new Set(collectNodeAliases(rootNode));

    function extractSubSlotsFromNode(sub, curParentTitle, seq, visitedIds) {
      const aliases = collectNodeAliases(sub);
      if (aliases.length && aliases.some(id => visitedIds.has(id))) {
        return { answers: [], analyses: [] };
      }
      aliases.forEach(id => visitedIds.add(id));

      const subQid = String(sub.question_id || sub.paper_question?.id || sub.paper_question?.question?.id || sub.id || '').trim();
      const subRawTitle = String(sub.question_title || sub.paper_question?.name || sub.name || sub.title || '').trim();
      const label = formatSubQuestionLabel(subRawTitle, curParentTitle, seq);

      let directAnsList = extractDirectAnswersFromNode(sub);
      const directAnaList = extractDirectAnalysesFromNode(sub);
      const childGroups = getChildSourceGroups(sub);

      if (!directAnsList.length && subQid && distMap[subQid]) {
        const distAns = extractDistributeRightAnswer(distMap[subQid]);
        if (distAns) directAnsList = [escapeHtml(distAns)];
      }

      const nested = childGroups.length
        ? extractFromGroups(childGroups, subRawTitle || curParentTitle, new Set(visitedIds))
        : { answers: [], analyses: [] };

      let answers = [];
      if (directAnsList.length) {
        const directHtml = directAnsList.join(' / ');
        const extraNested = nested.answers.filter(item => !richContains(directHtml, item.html));
        if (!extraNested.length) {
          answers = [{ label, html: directHtml }];
        } else if (nested.answers.length && richContains(nested.answers.map(x => x.html).join(' '), directHtml)) {
          answers = nested.answers;
        } else {
          answers = [{ label, html: directHtml }, ...extraNested];
        }
      } else if (nested.answers.length) {
        answers = nested.answers;
      }

      let analyses = [];
      if (directAnaList.length) {
        const directHtml = directAnaList.join('<br>');
        const extraNested = nested.analyses.filter(item => !richContains(directHtml, item.html));
        if (!extraNested.length) {
          analyses = [{ label, html: directHtml }];
        } else if (nested.analyses.length && richContains(nested.analyses.map(x => x.html).join(' '), directHtml)) {
          analyses = nested.analyses;
        } else {
          analyses = [{ label, html: directHtml }, ...extraNested];
        }
      } else if (nested.analyses.length) {
        analyses = nested.analyses;
      }

      return { answers, analyses };
    }

    // 按优先级遍历子题来源（children -> paper_question.sub_questions -> question.sub_questions），
    // 避免同一小题在 children 与 sub_questions 中因 ID 不同被重复提取两遍；仅在前一来源缺失时用后续来源补齐空缺槽位
    function extractFromGroups(groups, curParentTitle, baseVisitedIds) {
      let bestSlots = null;
      for (const group of groups) {
        const visited = new Set(baseVisitedIds);
        const slots = [];
        let seq = 0;
        for (const sub of group) {
          if (!sub || typeof sub !== 'object') continue;
          seq += 1;
          slots.push(extractSubSlotsFromNode(sub, curParentTitle, seq, visited));
        }
        const hasAnyAns = slots.some(s => s.answers.length > 0);
        const hasAnyAna = slots.some(s => s.analyses.length > 0);
        if (!bestSlots) {
          if (hasAnyAns || hasAnyAna) bestSlots = slots;
          continue;
        }
        // 仅在同题数且存在未提取到答案/解析的空槽位时按位补全
        if (slots.length === bestSlots.length) {
          for (let i = 0; i < bestSlots.length; i++) {
            if (!bestSlots[i].answers.length && slots[i].answers.length) {
              bestSlots[i].answers = slots[i].answers;
            }
            if (!bestSlots[i].analyses.length && slots[i].analyses.length) {
              bestSlots[i].analyses = slots[i].analyses;
            }
          }
        }
        if (bestSlots.every(s => s.answers.length > 0)) break;
      }

      const rawAnswers = bestSlots ? bestSlots.flatMap(s => s.answers) : [];
      const rawAnalyses = bestSlots ? bestSlots.flatMap(s => s.analyses) : [];

      const dedupSubs = items => {
        const out = [];
        const seenLabelFp = new Set();
        const seenHeavyFp = new Set();
        let collapsedHeavy = false;
        for (const it of items) {
          const fp = normalizeRichFingerprint(it.html);
          if (!fp) {
            out.push(it);
            continue;
          }
          const hasImg = /<img\b/i.test(it.html);
          const isHeavy = hasImg || stripText(it.html).length >= 24;
          if (isHeavy && seenHeavyFp.has(fp)) {
            collapsedHeavy = true;
            continue;
          }
          const labelKey = `${String(it.label || '').trim()}::${fp}`;
          if (seenLabelFp.has(labelKey)) continue;
          seenLabelFp.add(labelKey);
          if (isHeavy) seenHeavyFp.add(fp);
          out.push(it);
        }
        // 若多个小题重复挂载了同一张大题总答案图/长答案，折叠后只保留 1 份且去掉误导性的 "(1)" 前缀
        if (collapsedHeavy && out.length === 1) {
          return [{ label: '', html: out[0].html }];
        }
        return out;
      };

      return {
        answers: dedupSubs(rawAnswers),
        analyses: dedupSubs(rawAnalyses)
      };
    }

    const rootGroups = getChildSourceGroups(rootNode);
    const { answers: subAnswers, analyses: subAnalyses } = rootGroups.length
      ? extractFromGroups(rootGroups, parentTitle, rootAliases)
      : { answers: [], analyses: [] };

    // 汇总答案：优先保留所有可用部分（即使组合题只有部分小题有答案也会展示），并彻底消除父子重复
    let finalAnswer = '';
    if (subAnswers.length) {
      const rootCombined = rootAnswers.join(' / ');
      const formatSubList = list => {
        const hasMedia = list.some(s => /<(?:img|svg|table|br)\b/i.test(s.html));
        const allShort = !hasMedia && list.every(s => stripText(s.html).length <= 16);
        return {
          allShort,
          html: list.map(s => (s.label ? `${escapeHtml(s.label)} ${s.html}` : s.html)).join(allShort ? '；' : '<br>')
        };
      };

      if (rootAnswers.length) {
        const allSubsInRoot = subAnswers.every(s => richContains(rootCombined, s.html));
        const rootInSubs = richContains(subAnswers.map(s => s.html).join(' '), rootCombined);
        if (allSubsInRoot) {
          finalAnswer = rootCombined;
        } else if (rootInSubs) {
          finalAnswer = formatSubList(subAnswers).html;
        } else {
          const extraSubs = subAnswers.filter(s => !richContains(rootCombined, s.html));
          if (!extraSubs.length) {
            finalAnswer = rootCombined;
          } else {
            const subFmt = formatSubList(extraSubs);
            const sep = subFmt.allShort && stripText(rootCombined).length <= 16 ? '；' : '<br>';
            finalAnswer = `${rootCombined}${sep}${subFmt.html}`;
          }
        }
      } else {
        finalAnswer = formatSubList(subAnswers).html;
      }
    } else if (rootAnswers.length) {
      finalAnswer = rootAnswers.join(' / ');
    } else if (rootQid && distMap[rootQid]) {
      // 兜底：客观选择题若题库未填 answers，从作答分布中读取正确选项
      const distAns = extractDistributeRightAnswer(distMap[rootQid]);
      if (distAns) finalAnswer = escapeHtml(distAns);
    }

    let finalAnalysis = '';
    if (subAnalyses.length) {
      const fmtAna = list => list.map(s => (s.label ? `${escapeHtml(s.label)} ${s.html}` : s.html)).join('<br>');
      const rootAnaCombined = rootAnalyses.join('<br>');
      if (rootAnalyses.length) {
        const allSubsInRoot = subAnalyses.every(s => richContains(rootAnaCombined, s.html));
        const rootInSubs = richContains(subAnalyses.map(s => s.html).join(' '), rootAnaCombined);
        if (allSubsInRoot) {
          finalAnalysis = rootAnaCombined;
        } else if (rootInSubs) {
          finalAnalysis = fmtAna(subAnalyses);
        } else {
          const extraSubs = subAnalyses.filter(s => !richContains(rootAnaCombined, s.html));
          finalAnalysis = extraSubs.length
            ? `${rootAnaCombined}<br>${fmtAna(extraSubs)}`
            : rootAnaCombined;
        }
      } else {
        finalAnalysis = fmtAna(subAnalyses);
      }
    } else if (rootAnalyses.length) {
      finalAnalysis = rootAnalyses.join('<br>');
    }

    return { answer: finalAnswer, analysisHtml: finalAnalysis };
  }

  function hasRealQuestionContent(rawStemHtml, rawOptions = []) {
    if (hasRichOptionHtml(rawStemHtml)) return true;
    for (const opt of Array.isArray(rawOptions) ? rawOptions : []) {
      const html = String(opt?.html ?? opt?.content ?? '');
      if (/<(?:img|svg|table)\b/i.test(html)) return true;
      const text = stripText(html).replace(/^[\.\、:：\s]+|[\.\、:：\s]+$/g, '');
      const title = String(opt?.title ?? '').trim();
      if (text && text.toUpperCase() !== title.toUpperCase()) return true;
    }
    return false;
  }

  function isBroadSectionHeader(title) {
    const t = String(title || '').trim();
    if (!t) return true;
    return /^(?:第\s*[一二三四五六七八九十ⅠⅡⅢIV\d]+\s*(?:部分|卷|大题)|[一二三四五六七八九十]+\s*[、\.．\s]|(?:选择|单选|多选|判断|填空|解答|计算|简答|主观|客观|非选择|综合|应用|实验|阅读|写作|作文)题?$)/.test(t);
  }

  function extractBigQuestionBase(rawNo) {
    let s = String(rawNo || '').trim();
    if (!s) return { base: '', isSub: false };
    s = s.replace(/^[一二三四五六七八九十]+\s*[、\.．]\s*/, '');
    s = s.replace(/^(?:原第|第|T|Q)\s*/i, '').replace(/题$/, '').trim();
    const subMatch = s.match(/^(\d+)\s*(?:[（(\[【]\s*[0-9a-zA-Z一二三四五六七八九十①-⑩\-－—~～、,，\s]+\s*[)）\]】]|[\.\-－_、]\s*\d+|[①②③④⑤⑥⑦⑧⑨⑩⑴⑵⑶⑷⑸⑹⑺⑻⑼⑽]|第\s*\d+\s*[小问题空])/);
    if (subMatch) return { base: subMatch[1], isSub: true };
    const plainMatch = s.match(/^(\d+)$/);
    if (plainMatch) return { base: plainMatch[1], isSub: false };
    return { base: '', isSub: false };
  }

  function resolveQuestionGroupInfo(q) {
    if (!q) return { key: '', label: '', isSub: false, fromTree: false };
    if (q.groupKey) {
      const gk = String(q.groupKey);
      const fromTree = gk.includes('::tree:') || gk.includes('::range:');
      const parsed = extractBigQuestionBase(q.origNo || q.no);
      return {
        key: gk,
        label: String(q.groupLabel || (parsed.base ? `原第${parsed.base}题` : '')),
        isSub: parsed.isSub || fromTree,
        fromTree
      };
    }
    let examScope = 'manual';
    if (q.sharedKey && q.sharedKey.startsWith('cj:')) {
      const parts = q.sharedKey.split(':');
      if (parts[1]) examScope = `cj:${parts[1]}`;
    } else if (q.source) {
      const srcPrefix = String(q.source).split(/\s+原第|\s*·/)[0].trim();
      if (srcPrefix) examScope = `src:${srcPrefix}`;
    }
    let rawNo = String(q.origNo || '').trim();
    if (!rawNo && q.source) {
      const m = String(q.source).match(/原第\s*([^\s·]+?)\s*题/);
      if (m) rawNo = m[1];
    }
    if (!rawNo) rawNo = String(q.no || '').trim();
    const parsed = extractBigQuestionBase(rawNo);
    if (!parsed.base) return { key: '', label: '', isSub: false, fromTree: false };
    return {
      key: `${examScope}::base:${parsed.base}`,
      label: q.groupLabel || `第${parsed.base}大题`,
      isSub: parsed.isSub,
      fromTree: false
    };
  }

  function collectPaperQuestions(tree) {
    const out = [];
    function walk(nodes, section, depth, parentGroupId, parentGroupLabel) {
      let nodeIdx = 0;
      for (const node of Array.isArray(nodes) ? nodes : []) {
        nodeIdx++;
        if (!node || typeof node !== 'object') continue;
        const pq = node.paper_question;
        const q = pq?.question;
        const rawOpts = [];
        for (const group of Array.isArray(q?.option_groups) ? q.option_groups : []) {
          for (const opt of Array.isArray(group?.options) ? group.options : []) {
            rawOpts.push({ title: opt?.title, content: opt?.content });
          }
        }
        const hasRealContent = Boolean(pq && hasRealQuestionContent(q?.stem?.content, rawOpts));
        const children = Array.isArray(node.children) ? node.children : [];
        const nodeTitle = String(node.question_title || pq?.name || '').trim();
        if (hasRealContent) {
          out.push({
            node,
            section,
            parentGroupId: parentGroupId || '',
            parentGroupLabel: parentGroupLabel || ''
          });
        } else if (children.length) {
          const isBroad = isBroadSectionHeader(nodeTitle);
          const nextSection = isBroad ? (nodeTitle || section) : section;
          let nextGroupId = parentGroupId;
          let nextGroupLabel = parentGroupLabel;
          if (!isBroad && (depth >= 1 || /^\d+(?:\s*[-－—~～至到]\s*\d+)?$/.test(nodeTitle) || /^第\s*\d+/.test(nodeTitle))) {
            const nid = String(node.question_id || node.id || `${depth}_${nodeIdx}_${nodeTitle}`).trim();
            nextGroupId = parentGroupId || `tree:${nid}`;
            nextGroupLabel = parentGroupLabel || nodeTitle;
          }
          walk(children, nextSection, depth + 1, nextGroupId, nextGroupLabel);
        }
      }
    }
    walk(tree, '', 0, '', '');
    return out;
  }

  function collectLeafQuestionIds(node) {
    const ids = [];
    function walk(cur) {
      if (!cur || typeof cur !== 'object') return;
      const qid = String(cur.question_id || cur.paper_question?.id || cur.paper_question?.question?.id || '').trim();
      if (qid) ids.push(qid);
      if (Array.isArray(cur.children)) {
        for (const child of cur.children) walk(child);
      }
    }
    walk(node);
    return [...new Set(ids)];
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function notify(msg, type = 'info') {
    if (hostCtx?.toast) hostCtx.toast(msg, type);
  }

  function showBusyOverlay(title, sub = '', progress = null) {
    const ov = el('mbBusyOverlay');
    if (!ov) return;
    const tEl = el('mbBusyTitle');
    const sEl = el('mbBusySub');
    const barWrap = el('mbBusyBarWrap');
    const barFill = el('mbBusyBarFill');
    if (tEl) tEl.textContent = title || '正在处理中…';
    if (sEl) sEl.textContent = sub || '';
    if (barWrap && barFill) {
      if (progress === 'indeterminate') {
        barWrap.hidden = false;
        barWrap.classList.add('is-indeterminate');
        barFill.style.width = '38%';
      } else if (typeof progress === 'number' && Number.isFinite(progress)) {
        barWrap.hidden = false;
        barWrap.classList.remove('is-indeterminate');
        barFill.style.width = `${Math.max(0, Math.min(100, Math.round(progress)))}%`;
      } else {
        barWrap.hidden = true;
        barWrap.classList.remove('is-indeterminate');
      }
    }
    ov.hidden = false;
  }

  function hideBusyOverlay() {
    const ov = el('mbBusyOverlay');
    if (ov) ov.hidden = true;
  }

  function yieldFrame() {
    return new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
  }

  function createBatchMeasureCache() {
    return {
      qHeightByKey: new Map(),
      autoPartsByKey: new Map(),
      footerH: null,
      answerTitleH: null
    };
  }

  function getQuestionMeasureCacheKey(q) {
    if (!q) return '';
    const modSig = [
      q.splitAcrossCols ? 1 : 0,
      q._noAutoSplit ? 1 : 0,
      JSON.stringify(q.imageSplits || {}),
      JSON.stringify(q.imageCrops || {}),
      JSON.stringify(q.deletedImages || {}),
      JSON.stringify(q.imageWidths || {}),
      JSON.stringify(q.imageOffsets || {})
    ].join(':');
    if (q.sharedKey && !q._contentEdited) {
      const srTag = state.layout.showMeta
        ? (q.studentResult && q.studentResult.length > 10 ? q.studentResult.length : (q.studentResult ? 's' : '0'))
        : '0';
      return `sk:${q.sharedKey}|sf:${q.spanFull ? 1 : 0}|sp:${q.spacePx ?? 'd'}|is:${q.imageScale}|sr:${srTag}|m:${modSig}`;
    }
    return `id:${q.id}|sf:${q.spanFull ? 1 : 0}|sp:${q.spacePx ?? 'd'}|is:${q.imageScale}|m:${modSig}`;
  }

  function setDraftStatusText(text) {
    const node = el('mbDraftStatus');
    if (!node) return;
    if (!text) {
      node.hidden = true;
      node.textContent = '';
      return;
    }
    node.textContent = text;
    node.hidden = false;
  }

  function formatDraftTime(ts) {
    const d = new Date(ts || Date.now());
    const pad = n => String(n).padStart(2, '0');
    const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const now = new Date();
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
      return hhmm;
    }
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
  }

  function hasActiveMistakeWork() {
    return Boolean(
      state.questions.length > 0
      || (Array.isArray(state.batchDocs) && state.batchDocs.some(d => Array.isArray(d?.questions) && d.questions.length > 0))
    );
  }

  function isMistakeTabVisible() {
    const tab = el('tab-mistakes');
    return Boolean(tab && !tab.hidden);
  }

  function getDraftStorageKey() {
    const user = hostCtx?.getUser?.();
    const uid = String(user?.username || user?.id || 'default').trim() || 'default';
    return `draft:${uid}`;
  }

  function openDraftDb() {
    if (draftDbPromise) return draftDbPromise;
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    draftDbPromise = new Promise(resolve => {
      try {
        const req = indexedDB.open(DRAFT_DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(DRAFT_STORE_NAME)) {
            db.createObjectStore(DRAFT_STORE_NAME, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return draftDbPromise;
  }

  function dehydrateHtmlForDraft(html, imageToId, images) {
    if (typeof html !== 'string' || !html.includes('data:image/')) return html || '';
    return html.replace(DATA_URL_GLOBAL_RE, match => {
      let idx = imageToId.get(match);
      if (idx === undefined) {
        idx = images.length;
        imageToId.set(match, idx);
        images.push(match);
      }
      return `mbimg://${idx}`;
    });
  }

  function hydrateHtmlFromDraft(html, images) {
    if (typeof html !== 'string' || !html.includes('mbimg://')) return html || '';
    return html.replace(DRAFT_IMG_TOKEN_RE, (_, idStr) => {
      const idx = Number(idStr);
      return Number.isFinite(idx) && images[idx] ? images[idx] : '';
    });
  }

  function serializeQuestionForDraft(q, imageToId, images) {
    return {
      id: q.id,
      sharedKey: q.sharedKey || '',
      origNo: q.origNo || '',
      groupKey: q.groupKey || '',
      groupLabel: q.groupLabel || '',
      originalIndex: q.originalIndex,
      no: q.no || '',
      source: q.source || '',
      stemHtml: dehydrateHtmlForDraft(q.stemHtml || '', imageToId, images),
      options: (Array.isArray(q.options) ? q.options : []).map(o => ({
        title: o?.title || '',
        html: dehydrateHtmlForDraft(o?.html || '', imageToId, images)
      })),
      answer: dehydrateHtmlForDraft(q.answer || '', imageToId, images),
      analysisHtml: dehydrateHtmlForDraft(q.analysisHtml || '', imageToId, images),
      classRate: q.classRate || '',
      studentResult: q.studentResult || '',
      isWrong: Boolean(q.isWrong),
      examPaperW: Number(q.examPaperW) || 0,
      spanFull: Boolean(q.spanFull),
      imageScale: Number(q.imageScale) || 100,
      imageWidths: clonePlain(q.imageWidths),
      imageOffsets: clonePlain(q.imageOffsets),
      imageCrops: clonePlain(q.imageCrops),
      imageSplits: clonePlain(q.imageSplits),
      splitAcrossCols: Boolean(q.splitAcrossCols),
      deletedImages: clonePlain(q.deletedImages),
      spacePx: q.spacePx === null || q.spacePx === undefined ? null : Number(q.spacePx),
      pageBreakBefore: Boolean(q.pageBreakBefore),
      _contentEdited: Boolean(q._contentEdited),
      _noAutoSplit: Boolean(q._noAutoSplit)
    };
  }

  function deserializeQuestionFromDraft(raw, images) {
    const seq = nextQuestionSeq++;
    const restoredId = String(raw?.id || `q_${seq}_${Date.now().toString(36)}`);
    return {
      id: restoredId,
      sharedKey: String(raw?.sharedKey || ''),
      origNo: String(raw?.origNo || ''),
      groupKey: String(raw?.groupKey || ''),
      groupLabel: String(raw?.groupLabel || ''),
      originalIndex: Number.isFinite(raw?.originalIndex) ? raw.originalIndex : seq,
      no: String(raw?.no || seq),
      source: String(raw?.source || ''),
      stemHtml: hydrateHtmlFromDraft(raw?.stemHtml || '', images),
      options: (Array.isArray(raw?.options) ? raw.options : []).map(o => ({
        title: String(o?.title || ''),
        html: hydrateHtmlFromDraft(o?.html || '', images)
      })),
      answer: hydrateHtmlFromDraft(raw?.answer || '', images),
      analysisHtml: hydrateHtmlFromDraft(raw?.analysisHtml || '', images),
      classRate: String(raw?.classRate || ''),
      studentResult: String(raw?.studentResult || ''),
      isWrong: Boolean(raw?.isWrong),
      examPaperW: Number(raw?.examPaperW) || 0,
      spanFull: Boolean(raw?.spanFull),
      imageScale: Number(raw?.imageScale) || 100,
      imageWidths: clonePlain(raw?.imageWidths),
      imageOffsets: clonePlain(raw?.imageOffsets),
      imageCrops: clonePlain(raw?.imageCrops),
      imageSplits: clonePlain(raw?.imageSplits),
      splitAcrossCols: Boolean(raw?.splitAcrossCols),
      deletedImages: clonePlain(raw?.deletedImages),
      spacePx: raw?.spacePx === null || raw?.spacePx === undefined ? null : Number(raw.spacePx),
      pageBreakBefore: Boolean(raw?.pageBreakBefore),
      _contentEdited: Boolean(raw?._contentEdited),
      _noAutoSplit: Boolean(raw?._noAutoSplit)
    };
  }

  function buildDraftSnapshot() {
    syncActiveBatchDoc();
    const imageToId = new Map();
    const images = [];
    const batchDocs = Array.isArray(state.batchDocs) && state.batchDocs.length
      ? state.batchDocs.map(doc => ({
        studentName: doc.studentName || '',
        studentCode: doc.studentCode || '',
        title: doc.title || '',
        subtitle: doc.subtitle || '',
        questions: (doc.questions || []).map(q => serializeQuestionForDraft(q, imageToId, images))
      }))
      : null;
    const questions = batchDocs
      ? []
      : (state.questions || []).map(q => serializeQuestionForDraft(q, imageToId, images));
    return {
      key: getDraftStorageKey(),
      version: 1,
      savedAt: Date.now(),
      title: state.title || '',
      subtitle: state.subtitle || '',
      zoomMode: state.zoomMode || 'auto',
      layout: clonePlain(state.layout),
      questions,
      batchDocs,
      batchIndex: Math.max(0, Number(state.batchIndex) || 0),
      batchSummaryText: state.batchSummaryText || '',
      images
    };
  }

  async function saveDraftNow() {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = 0;
    if (draftRestoring || !mounted) return;
    if (!hasActiveMistakeWork()) {
      await clearSavedDraft();
      return;
    }
    try {
      const db = await openDraftDb();
      if (!db) return;
      const snapshot = buildDraftSnapshot();
      await new Promise(resolve => {
        try {
          const tx = db.transaction(DRAFT_STORE_NAME, 'readwrite');
          tx.objectStore(DRAFT_STORE_NAME).put(snapshot);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
      setDraftStatusText(`草稿已自动保存 ${formatDraftTime(snapshot.savedAt)}`);
    } catch {
      // 忽略 IndexedDB 配额或隐私模式异常
    }
  }

  async function clearSavedDraft() {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = 0;
    setDraftStatusText('');
    try {
      const db = await openDraftDb();
      if (!db) return;
      const key = getDraftStorageKey();
      await new Promise(resolve => {
        try {
          const tx = db.transaction(DRAFT_STORE_NAME, 'readwrite');
          tx.objectStore(DRAFT_STORE_NAME).delete(key);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    } catch {}
  }

  async function loadSavedDraft() {
    try {
      const db = await openDraftDb();
      if (!db) return null;
      const key = getDraftStorageKey();
      const record = await new Promise(resolve => {
        try {
          const tx = db.transaction(DRAFT_STORE_NAME, 'readonly');
          const req = tx.objectStore(DRAFT_STORE_NAME).get(key);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
      if (!record || typeof record !== 'object') return null;
      if (record.savedAt && Date.now() - Number(record.savedAt) > DRAFT_MAX_AGE_MS) {
        clearSavedDraft();
        return null;
      }
      return record;
    } catch {
      return null;
    }
  }

  function scheduleDraftSave(delayMs = 900) {
    if (draftRestoring || !mounted) return;
    if (!hasActiveMistakeWork()) {
      clearTimeout(draftSaveTimer);
      draftSaveTimer = 0;
      clearSavedDraft();
      return;
    }
    clearTimeout(draftSaveTimer);
    draftSaveTimer = setTimeout(() => {
      saveDraftNow();
    }, delayMs);
  }

  async function tryRestoreSavedDraft() {
    if (draftAutoRestoreAttempted || hasActiveMistakeWork()) return false;
    draftAutoRestoreAttempted = true;
    const record = await loadSavedDraft();
    if (!record) return false;
    const hasBatch = Array.isArray(record.batchDocs) && record.batchDocs.some(d => Array.isArray(d?.questions) && d.questions.length > 0);
    const hasSingle = Array.isArray(record.questions) && record.questions.length > 0;
    if (!hasBatch && !hasSingle) return false;

    draftRestoring = true;
    try {
      const images = Array.isArray(record.images) ? record.images : [];
      for (const dataUrl of images) {
        if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
          getImageDimensions(dataUrl);
        }
      }
      if (record.layout && typeof record.layout === 'object') {
        Object.assign(state.layout, record.layout);
      }
      state.zoomMode = record.zoomMode || 'auto';
      state.batchSummaryText = record.batchSummaryText || '';
      if (hasBatch) {
        state.batchDocs = record.batchDocs.map(doc => ({
          studentName: doc.studentName || '',
          studentCode: doc.studentCode || '',
          title: doc.title || '',
          subtitle: doc.subtitle || '',
          questions: (doc.questions || []).map(q => deserializeQuestionFromDraft(q, images))
        }));
        state.batchIndex = Math.max(0, Math.min(Number(record.batchIndex) || 0, state.batchDocs.length - 1));
        loadActiveBatchDocIntoEditor();
      } else {
        state.batchDocs = null;
        state.batchIndex = 0;
        state.questions = record.questions.map(q => deserializeQuestionFromDraft(q, images));
        state.title = record.title || state.title;
        state.subtitle = record.subtitle || '';
        if (el('mbDocTitle')) el('mbDocTitle').value = state.title;
        if (el('mbDocSubtitle')) el('mbDocSubtitle').value = state.subtitle;
      }
      if (el('mbZoomSelect')) el('mbZoomSelect').value = state.zoomMode;
      syncLayoutControls();
      renderAll();
      const timeText = formatDraftTime(record.savedAt);
      setDraftStatusText(`已自动恢复草稿 ${timeText}`);
      const detail = hasBatch
        ? `${state.batchDocs.length} 名学生`
        : `${state.questions.length} 题`;
      notify(`已自动恢复上次未完成的错题集草稿（保存于 ${timeText} · ${detail}）`, 'success');
      return true;
    } catch {
      return false;
    } finally {
      draftRestoring = false;
      syncHistoryBackGuard();
    }
  }

  function syncHistoryBackGuard() {
    if (!hasActiveMistakeWork() || !isMistakeTabVisible()) return;
    if (historyGuardArmed) return;
    try {
      if (!history.state || !history.state.myclassMistakeGuard) {
        history.pushState({ myclassMistakeGuard: true, ts: Date.now() }, '', location.href);
      }
      historyGuardArmed = true;
    } catch {}
  }

  function bindNavigationProtectionGuards() {
    if (navigationGuardsBound) return;
    navigationGuardsBound = true;

    const blockMouseSideBack = (event) => {
      if ((event.button === 3 || event.button === 4) && isMistakeTabVisible() && hasActiveMistakeWork()) {
        event.preventDefault();
        event.stopPropagation();
        if (event.type === 'mouseup' && event.button === 3) {
          saveDraftNow();
          const now = Date.now();
          if (now - lastBackInterceptAt > 1500) {
            lastBackInterceptAt = now;
            notify('已拦截鼠标侧键返回，错题集排版已保留并自动存草稿', 'info');
          }
        }
      }
    };
    window.addEventListener('mousedown', blockMouseSideBack, true);
    window.addEventListener('mouseup', blockMouseSideBack, true);
    window.addEventListener('auxclick', blockMouseSideBack, true);

    window.addEventListener('popstate', () => {
      if (!isMistakeTabVisible() || !hasActiveMistakeWork()) {
        historyGuardArmed = false;
        return;
      }
      saveDraftNow();
      const now = Date.now();
      if (now - lastBackInterceptAt > 3000) {
        lastBackInterceptAt = now;
        try {
          history.pushState({ myclassMistakeGuard: true, ts: now }, '', location.href);
          historyGuardArmed = true;
        } catch {}
        notify('已拦截误触返回，错题集排版已保留并自动存草稿！若确实要返回上一页，请在 3 秒内再按一次返回。', 'info');
      } else {
        historyGuardArmed = false;
        lastBackInterceptAt = 0;
        intentionalBackUntil = Date.now() + 2500;
        try { history.back(); } catch {}
      }
    });

    window.addEventListener('pagehide', () => {
      if (hasActiveMistakeWork()) saveDraftNow();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && hasActiveMistakeWork()) {
        saveDraftNow();
      }
    });
  }

  // =========================================================================
  // UI 挂载与骨架渲染
  // =========================================================================
  function ensureMounted() {
    const root = el('tab-mistakes');
    if (!root || mounted) return;
    mounted = true;

    root.innerHTML = `
      <div class="mb-root" id="mbRoot" data-mobile-view="controls">
        <div class="mb-topbar">
          <div class="mb-topbar-title">
            <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap">
              <h2>学生错题集 A4 打印版生成</h2>
              <span class="mb-draft-badge" id="mbDraftStatus" hidden></span>
            </div>
            <p>支持从晨计一键提取学生个人/班级高频错题，或手动粘贴截图；实时双栏排版与智能紧凑装箱，最大化 A4 页面利用率。排版会自动保存草稿并拦截误触返回。</p>
          </div>
          <div class="mb-topbar-actions">
            <button type="button" class="btn-secondary" id="mbDemoBtn">载入示例错题</button>
            <button type="button" class="btn-secondary" id="mbAddManualBtn">+ 手动添加题目</button>
            <button type="button" class="btn-secondary" id="mbClearAllBtn">清空错题</button>
            <button type="button" class="btn-primary" id="mbPrintTopBtn">打印 / 导出 A4 PDF</button>
          </div>
        </div>

        <div class="mb-mobile-switch" id="mbMobileSwitch" role="tablist" aria-label="移动端视图切换">
          <button type="button" class="is-active" data-view="controls">选题与排版设置</button>
          <button type="button" data-view="preview">A4 实时预览 <span id="mbMobilePageBadge"></span></button>
        </div>

        <div class="mb-workspace">
          <!-- 左侧控制面板 -->
          <aside class="mb-sidebar">
            <!-- 1. 从晨计导入（纯浏览器端直连晨计，不依赖后端联网） -->
            <section class="mb-card">
              <div class="mb-card-header">
                <h3>1. 从晨计提取错题</h3>
                <button type="button" class="btn-secondary btn-sm" id="mbChenjiConnectBtn">连接晨计</button>
              </div>
              <div id="mbChenjiControls" hidden>
                <div class="mb-row-2">
                  <label class="mb-field">
                    <span>学科</span>
                    <select id="mbSubjectSelect"></select>
                  </label>
                  <label class="mb-field">
                    <span>班级</span>
                    <select id="mbClassSelect"></select>
                  </label>
                </div>

                <div class="mb-field" style="margin-top:0.55rem">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:0.4rem">
                    <span>选择考试（可多选，合并近几场错题）</span>
                    <span class="mb-badge" id="mbCheckedExamBadge">已选 0 场</span>
                  </div>
                  <div class="mb-quick-bar" id="mbExamQuickBar">
                    <button type="button" data-recent="1">近1场</button>
                    <button type="button" data-recent="3">近3场</button>
                    <button type="button" data-recent="5">近5场</button>
                    <button type="button" data-recent="all">全选</button>
                    <button type="button" data-recent="0">清空</button>
                  </div>
                  <div class="mb-exam-list" id="mbExamList"></div>
                </div>
              </div>
              <p class="mb-chenji-status" id="mbChenjiStatus">由浏览器直接请求晨计平台（后端无需联网）。点击「连接晨计」即可按学生/多场考试批量提取错题；也可手动添加题目或载入示例。</p>

              <!-- 晨计数据筛选区：按学生（单选/批量）或按班级高频 -->
              <div id="mbChenjiFilterArea" hidden style="margin-top:0.75rem;padding-top:0.75rem;border-top:1px solid rgba(255,255,255,0.08)">
                <!-- 题号选择（默认全选，对按学生与按班级高频均生效） -->
                <div class="mb-qfilter-box" id="mbQuestionFilterBox">
                  <div class="mb-qfilter-head">
                    <span class="mb-qfilter-title">题号选择（只生成已勾选题号）</span>
                    <span class="mb-badge" id="mbQuestionFilterBadge">默认全选</span>
                    <button type="button" class="mb-qfilter-toggle" id="mbQuestionFilterToggle" aria-expanded="true">收起</button>
                  </div>
                  <div class="mb-qfilter-body" id="mbQuestionFilterBody">
                    <div class="mb-quick-bar" id="mbQuestionFilterQuickBar">
                      <button type="button" data-qact="all">全选</button>
                      <button type="button" data-qact="invert">反选</button>
                      <button type="button" data-qact="none">清空</button>
                    </div>
                    <div class="mb-qfilter-list" id="mbQuestionFilterList"></div>
                  </div>
                </div>

                <div class="mb-seg" id="mbSourceModeSeg" style="margin-bottom:0.65rem">
                  <button type="button" class="is-active" data-mode="student">按学生错题（单人/批量）</button>
                  <button type="button" data-mode="class">按班级高频错题</button>
                </div>

                <!-- 按学生模式 -->
                <div id="mbStudentModePane">
                  <div class="mb-checks" style="margin-bottom:0.55rem">
                    <label class="mb-check"><input type="checkbox" id="mbIncludePartial" checked> 含部分得分</label>
                    <label class="mb-check"><input type="checkbox" id="mbIncludeBlank" checked> 含未作答</label>
                    <label class="mb-check" style="grid-column:1 / -1"><input type="checkbox" id="mbBatchAutoPack" checked> 批量生成时自动紧凑排版（省纸）</label>
                  </div>
                  <label class="mb-field">
                    <input type="search" id="mbStudentSearch" placeholder="搜索学生姓名或学号（点击姓名立即生成该生错题）...">
                  </label>
                  <div style="display:flex;gap:0.4rem;flex-wrap:wrap;margin-bottom:0.35rem;align-items:center">
                    <button type="button" class="btn-secondary btn-sm" id="mbCheckAllStudentsBtn">全选学生</button>
                    <button type="button" class="btn-secondary btn-sm" id="mbUncheckAllStudentsBtn">取消全选</button>
                    <button type="button" class="btn-primary btn-sm" id="mbBatchBuildBtn" style="width:auto;margin-left:auto" hidden>批量生成所选</button>
                  </div>
                  <div class="mb-student-list" id="mbStudentList"></div>
                </div>

                <!-- 按班级高频错题模式 -->
                <div id="mbClassModePane" hidden>
                  <div class="mb-range-row">
                    <div class="mb-range-head">
                      <span>班级得分率低于</span>
                      <strong id="mbRateThresholdVal">70%</strong>
                    </div>
                    <input type="range" id="mbRateThreshold" min="20" max="100" step="5" value="70">
                  </div>
                  <button type="button" class="btn-primary" id="mbApplyClassFilterBtn" style="padding:0.48rem;font-size:0.85rem">生成所选考试班级高频错题集</button>
                </div>
              </div>
            </section>

            <!-- 2. 标题与 A4 排版设置 -->
            <section class="mb-card">
              <div class="mb-card-header">
                <h3>2. A4 排版与页面利用率</h3>
                <span class="mb-badge" id="mbSidebarUtilBadge">--</span>
              </div>

              <label class="mb-field">
                <span>错题集标题</span>
                <input type="text" id="mbDocTitle" value="学生错题集（A4 打印版）" maxlength="80">
              </label>
              <label class="mb-field">
                <span>页眉副标题（班级 / 姓名 / 日期）</span>
                <input type="text" id="mbDocSubtitle" placeholder="留空自动显示日期与题数" maxlength="120">
              </label>

              <div class="mb-row-2" style="margin-bottom:0.7rem">
                <div class="mb-field" style="margin:0">
                  <span>分栏模式</span>
                  <div class="mb-seg" id="mbColumnsSeg">
                    <button type="button" data-cols="1">单栏</button>
                    <button type="button" class="is-active" data-cols="2">双栏省纸</button>
                  </div>
                </div>
                <div class="mb-field" style="margin:0">
                  <span>密度预设</span>
                  <div class="mb-seg" id="mbDensitySeg">
                    <button type="button" data-density="ultra">超紧</button>
                    <button type="button" data-density="compact">紧凑</button>
                    <button type="button" class="is-active" data-density="standard">标准</button>
                    <button type="button" data-density="spacious">宽松</button>
                  </div>
                </div>
              </div>

              <div class="mb-range-row">
                <div class="mb-range-head"><span>正文字号</span><strong id="mbFontSizeVal">10.5 pt</strong></div>
                <input type="range" id="mbFontSize" min="8.5" max="13" step="0.5" value="10.5">
              </div>
              <div class="mb-range-row">
                <div class="mb-range-head"><span>行距倍率</span><strong id="mbLineHeightVal">1.46</strong></div>
                <input type="range" id="mbLineHeight" min="1.2" max="1.8" step="0.04" value="1.46">
              </div>
              <div class="mb-range-row">
                <div class="mb-range-head"><span>题目间距</span><strong id="mbGapPxVal">11 px</strong></div>
                <input type="range" id="mbGapPx" min="4" max="24" step="1" value="11">
              </div>
              <div class="mb-range-row">
                <div class="mb-range-head"><span>A4 页边距</span><strong id="mbMarginMmVal">12 mm</strong></div>
                <input type="range" id="mbMarginMm" min="7" max="20" step="1" value="12">
              </div>
              <div class="mb-range-row">
                <div class="mb-range-head"><span>配图全局缩放</span><strong id="mbImageScaleVal">100%</strong></div>
                <input type="range" id="mbImageScale" min="35" max="100" step="5" value="100">
              </div>

              <div class="mb-row-2" style="margin-bottom:0.6rem">
                <label class="mb-field" style="margin:0">
                  <span>参考答案位置</span>
                  <select id="mbAnswerMode">
                    <option value="end" selected>文末汇总（推荐重做）</option>
                    <option value="endPage">文末汇总（另起一页）</option>
                    <option value="inline">紧跟每题下方</option>
                    <option value="none">不显示答案</option>
                  </select>
                </label>
                <label class="mb-field" style="margin:0">
                  <span>默认作答留白</span>
                  <select id="mbDefaultSpace">
                    <option value="0">无留白（最省纸）</option>
                    <option value="24" selected>小留白（24px）</option>
                    <option value="52">中留白（52px）</option>
                    <option value="88">大留白（88px）</option>
                  </select>
                </label>
              </div>

              <div class="mb-checks">
                <label class="mb-check"><input type="checkbox" id="mbShowAnalysis"> 显示题目解析</label>
                <label class="mb-check"><input type="checkbox" id="mbShowMeta" checked> 显示得分率/作答</label>
                <label class="mb-check"><input type="checkbox" id="mbAutoOptionGrid" checked> 短选项自动横排</label>
                <label class="mb-check"><input type="checkbox" id="mbShowHeader" checked> 显示页眉信息</label>
                <label class="mb-check"><input type="checkbox" id="mbShowFooter" checked> 显示页脚页码</label>
              </div>
            </section>

            <!-- 3. 智能页面利用率优化 -->
            <section class="mb-card">
              <div class="mb-card-header">
                <h3>3. 智能排版与题序调整</h3>
                <div style="display:flex;align-items:center;gap:0.4rem">
                  <button type="button" class="btn-secondary btn-sm" id="mbToggleQListExpandBtn" title="展开全部题目或恢复滚动高度">展开全部</button>
                  <span class="mb-badge" id="mbQuestionCountBadge">0 题</span>
                </div>
              </div>
              <div class="mb-opt-actions" style="margin-bottom:0.75rem">
                <button type="button" class="btn-primary" id="mbSmartPackBtn">智能紧凑重排（提高页面利用率）</button>
                <button type="button" class="btn-secondary btn-sm" id="mbAutoSplitTallBtn" title="自动检测高度超出单页的长图并沿空白处切开，跨栏/跨页排布">自动拆超长图</button>
                <button type="button" class="btn-secondary btn-sm" id="mbRestoreOrderBtn">恢复原题序</button>
                <button type="button" class="btn-secondary btn-sm" id="mbResetOverridesBtn" style="grid-column:1 / -1">重置单题微调</button>
              </div>
              <p class="class-help" style="margin:0 0 0.65rem;font-size:0.79rem">提示：点击 A4 纸上的题目即可选中——可按住图片拖动位置、拖右下角绿块调大小、点图片右上角「裁剪 / 拆分 / 删图」（长图可沿空白处切开跨列或跨页排布），或拖「⠿」调整题序。</p>
              <div class="mb-q-list" id="mbQuestionList"></div>
            </section>
          </aside>

          <!-- 右侧 A4 实时预览区 -->
          <section class="mb-preview-col">
            <div class="mb-batch-bar" id="mbBatchBar" hidden>
              <div class="mb-batch-row">
                <span class="mb-batch-label" id="mbBatchLabel">批量学生 (0/0)</span>
                <div class="mb-batch-nav">
                  <button type="button" class="btn-secondary btn-sm" id="mbBatchPrevBtn">上一位</button>
                  <button type="button" class="btn-secondary btn-sm" id="mbBatchNextBtn">下一位</button>
                </div>
                <select class="mb-batch-select" id="mbBatchStudentSelect" aria-label="切换查看编辑的学生"></select>
                <div class="mb-batch-export-actions">
                  <button type="button" class="btn-primary btn-sm" id="mbBatchZipBtn" style="width:auto">一键下载全部 PDF (ZIP)</button>
                  <button type="button" class="btn-secondary btn-sm" id="mbBatchPrintAllBtn" style="width:auto">合并打印全部</button>
                </div>
              </div>
              <div class="mb-batch-row mb-batch-density-row">
                <span class="mb-batch-sublabel">全员紧凑度</span>
                <div class="mb-seg mb-batch-density-seg" id="mbBatchDensitySeg">
                  <button type="button" data-density="ultra" title="9pt / 7mm页边距 / 0留白，极致省纸">超紧</button>
                  <button type="button" data-density="compact" title="9.5pt / 9mm页边距 / 0留白">紧凑</button>
                  <button type="button" class="is-active" data-density="standard" title="10.5pt / 12mm页边距 / 小留白">标准</button>
                  <button type="button" data-density="spacious" title="11.5pt / 15mm页边距 / 大留白">宽松</button>
                </div>
                <button type="button" class="btn-secondary btn-sm" id="mbBatchPackAllBtn" title="按当前排版参数为全部学生智能紧凑重排（保持同大题不打乱）">全员智能重排</button>
                <span class="mb-badge" id="mbBatchSummaryBadge" hidden></span>
              </div>
            </div>

            <div class="mb-preview-toolbar">
              <div class="mb-metrics" id="mbPreviewMetrics">
                <span>尚未添加错题</span>
              </div>
              <div class="mb-preview-actions">
                <select class="mb-zoom-select" id="mbZoomSelect" aria-label="预览缩放比例">
                  <option value="auto" selected>自动适配宽度</option>
                  <option value="0.6">60%</option>
                  <option value="0.75">75%</option>
                  <option value="0.9">90%</option>
                  <option value="1">100%（原尺寸）</option>
                </select>
                <button type="button" class="btn-primary" id="mbPrintBtn">打印 / 导出当前 A4 PDF</button>
              </div>
            </div>

            <div class="mb-canvas-stage" id="mbCanvasStage"></div>
            <div class="mb-print-all-stage" id="mbPrintAllStage" aria-hidden="true"></div>
          </section>
        </div>

        <!-- 离屏 A4 高度测量舞台 -->
        <div class="mb-measure-stage" id="mbMeasureStage" aria-hidden="true"></div>

        <!-- 全员排版 / 批量导出加载动画遮罩 -->
        <div class="mb-busy-overlay" id="mbBusyOverlay" hidden role="status" aria-live="polite">
          <div class="mb-busy-card">
            <div class="mb-busy-spinner" aria-hidden="true"></div>
            <div class="mb-busy-title" id="mbBusyTitle">正在处理中…</div>
            <div class="mb-busy-sub" id="mbBusySub"></div>
            <div class="mb-busy-bar" id="mbBusyBarWrap" hidden>
              <div class="mb-busy-bar-fill" id="mbBusyBarFill"></div>
            </div>
          </div>
        </div>
      </div>

      <!-- 晨计账号登录弹窗 -->
      <div class="modal-overlay" id="mbChenjiLoginModal" hidden>
        <div class="modal-card">
          <h3>连接晨计教师账号</h3>
          <p class="class-help" style="margin:0 0 0.9rem">凭据会加密保存在当前教师账号下，用于直接从晨计拉取考试错题与学生作答。</p>
          <form id="mbChenjiLoginForm">
            <label>
              <span>晨计账号 / 手机号</span>
              <input type="text" id="mbChenjiAccountInput" required autocomplete="username">
            </label>
            <label>
              <span>晨计密码</span>
              <input type="password" id="mbChenjiPasswordInput" required autocomplete="current-password">
            </label>
            <p class="form-error" id="mbChenjiLoginError" hidden></p>
            <div class="modal-actions">
              <button type="button" class="btn-secondary" id="mbChenjiLoginCancel">取消</button>
              <button type="submit" class="btn-primary" id="mbChenjiLoginSubmit">登录并连接</button>
            </div>
          </form>
        </div>
      </div>

      <!-- 手动添加 / 编辑题目弹窗 -->
      <div class="modal-overlay" id="mbQuestionModal" hidden>
        <div class="modal-card mb-modal-wide">
          <h3 id="mbQuestionModalTitle">手动添加错题</h3>
          <form id="mbQuestionForm">
            <div class="mb-row-2">
              <label class="mb-field">
                <span>题号</span>
                <input type="text" id="mbQNoInput" placeholder="如：1 或 T12" maxlength="30">
              </label>
              <label class="mb-field">
                <span>来源 / 备注（可选）</span>
                <input type="text" id="mbQSourceInput" placeholder="如：期中卷 · 得分率 42%" maxlength="60">
              </label>
            </div>
            <label class="mb-field">
              <span>题干内容（支持直接在此处 Ctrl+V 粘贴题目截图）</span>
              <textarea id="mbQStemInput" rows="4" placeholder="输入题目文字，或直接 Ctrl+V 粘贴截图..."></textarea>
            </label>
            <div class="mb-paste-zone" id="mbPasteZone">
              <div>支持 <strong>Ctrl+V</strong> 粘贴截图，或 <label style="color:var(--accent);cursor:pointer;text-decoration:underline;display:inline;margin:0"><input type="file" id="mbQImageFile" accept="image/*" multiple hidden>选择本地图片</label></div>
              <div class="mb-paste-thumbs" id="mbPasteThumbs"></div>
            </div>
            <label class="mb-field">
              <span>选项（可选，每行一个，如 A. 选项内容）</span>
              <textarea id="mbQOptionsInput" rows="3" placeholder="A. 选项一&#10;B. 选项二&#10;C. 选项三&#10;D. 选项四"></textarea>
            </label>
            <div class="mb-row-2">
              <label class="mb-field">
                <span>参考答案（可选）</span>
                <input type="text" id="mbQAnswerInput" placeholder="如：C 或 x = 3">
              </label>
              <label class="mb-field">
                <span>本题留白高度</span>
                <select id="mbQSpaceInput">
                  <option value="">跟随全局默认</option>
                  <option value="0">无留白 (0px)</option>
                  <option value="24">小留白 (24px)</option>
                  <option value="52">中留白 (52px)</option>
                  <option value="88">大留白 (88px)</option>
                  <option value="130">超大留白 (130px)</option>
                </select>
              </label>
            </div>
            <label class="mb-field">
              <span>解析（可选）</span>
              <textarea id="mbQAnalysisInput" rows="2" placeholder="可选填写解题思路或易错点..."></textarea>
            </label>
            <div class="modal-actions">
              <button type="button" class="btn-secondary" id="mbQCancelBtn">取消</button>
              <button type="submit" class="btn-primary" id="mbQSaveBtn">保存题目</button>
            </div>
          </form>
        </div>
      </div>

      <!-- 题目图片裁剪弹窗 -->
      <div class="modal-overlay" id="mbCropModal" hidden>
        <div class="modal-card mb-crop-modal-card">
          <div class="mb-crop-header">
            <h3>裁剪题目图片</h3>
            <span class="mb-badge" id="mbCropDimBadge">--</span>
          </div>
          <p class="class-help" style="margin:0 0 0.65rem">拖动选框四边或四角调整保留区域，按住选框内部可平移；应用后将自动同步到包含该题的其他学生。</p>
          <div class="mb-crop-stage" id="mbCropStage">
            <div class="mb-crop-canvas-wrap" id="mbCropCanvasWrap">
              <img id="mbCropSourceImg" alt="待裁剪原图" draggable="false">
              <div class="mb-crop-box" id="mbCropBox">
                <div class="mb-crop-grid" aria-hidden="true"></div>
                <span class="mb-crop-handle is-nw" data-dir="nw"></span>
                <span class="mb-crop-handle is-n" data-dir="n"></span>
                <span class="mb-crop-handle is-ne" data-dir="ne"></span>
                <span class="mb-crop-handle is-e" data-dir="e"></span>
                <span class="mb-crop-handle is-se" data-dir="se"></span>
                <span class="mb-crop-handle is-s" data-dir="s"></span>
                <span class="mb-crop-handle is-sw" data-dir="sw"></span>
                <span class="mb-crop-handle is-w" data-dir="w"></span>
              </div>
            </div>
          </div>
          <div class="modal-actions mb-crop-actions">
            <button type="button" class="btn-secondary" id="mbCropResetBtn">还原原图</button>
            <div style="display:flex;gap:0.5rem;margin-left:auto">
              <button type="button" class="btn-secondary" id="mbCropCancelBtn">取消</button>
              <button type="button" class="btn-primary" id="mbCropApplyBtn">应用裁剪</button>
            </div>
          </div>
        </div>
      </div>

      <!-- 长图跨页 / 跨栏拆分弹窗 -->
      <div class="modal-overlay" id="mbSplitModal" hidden>
        <div class="modal-card mb-split-modal-card">
          <div class="mb-crop-header">
            <h3>长图跨栏 / 跨页拆分</h3>
            <span class="mb-badge" id="mbSplitInfoBadge">--</span>
          </div>
          <p class="class-help" style="margin:0 0 0.55rem">绿色半透明带为自动识别的水平空白区。拖动虚线可微调切分位置（靠近空白处自动吸附），拆分后的各段将自动顺排到两列或两页，并同步到包含该题的其他学生。</p>
          <div class="mb-split-toolbar">
            <button type="button" class="btn-secondary btn-sm" id="mbSplitAutoBtn">自动找空白处</button>
            <button type="button" class="btn-secondary btn-sm" id="mbSplitAddLineBtn">+ 添加拆分线</button>
            <button type="button" class="btn-secondary btn-sm" id="mbSplitClearBtn">还原整图</button>
          </div>
          <div class="mb-split-stage" id="mbSplitStage">
            <div class="mb-split-canvas-wrap" id="mbSplitCanvasWrap">
              <img id="mbSplitSourceImg" alt="待拆分长图" draggable="false">
              <div class="mb-split-bands-layer" id="mbSplitBandsLayer" aria-hidden="true"></div>
              <div class="mb-split-lines-layer" id="mbSplitLinesLayer"></div>
            </div>
          </div>
          <div class="modal-actions mb-crop-actions">
            <span class="class-help" id="mbSplitHintText" style="margin:0"></span>
            <div style="display:flex;gap:0.5rem;margin-left:auto">
              <button type="button" class="btn-secondary" id="mbSplitCancelBtn">取消</button>
              <button type="button" class="btn-primary" id="mbSplitApplyBtn">应用拆分</button>
            </div>
          </div>
        </div>
      </div>
    `;

    bindEvents();
    setupResizeObserver();
    renderAll();
  }

  function bindEvents() {
    el('mbDemoBtn').addEventListener('click', loadDemoQuestions);
    el('mbAddManualBtn').addEventListener('click', () => openQuestionModal(null));
    el('mbClearAllBtn').addEventListener('click', () => {
      if (!state.questions.length && !state.batchDocs) return;
      if (!confirm('确定清空当前错题集中的所有题目吗？')) return;
      state.questions = [];
      state.batchDocs = null;
      clearSavedDraft();
      renderAll();
    });
    el('mbPrintTopBtn').addEventListener('click', () => triggerPrint(false));
    el('mbPrintBtn').addEventListener('click', () => triggerPrint(false));
    el('mbBatchZipBtn').addEventListener('click', downloadBatchPdfZip);
    el('mbBatchPrintAllBtn').addEventListener('click', () => triggerPrint(true));
    el('mbBatchPrevBtn').addEventListener('click', () => selectBatchStudent(state.batchIndex - 1));
    el('mbBatchNextBtn').addEventListener('click', () => selectBatchStudent(state.batchIndex + 1));
    el('mbBatchStudentSelect').addEventListener('change', e => selectBatchStudent(Number(e.target.value)));
    el('mbBatchDensitySeg').addEventListener('click', e => {
      const btn = e.target.closest('button[data-density]');
      if (!btn) return;
      applyDensityToAllStudents(btn.dataset.density);
    });
    el('mbBatchPackAllBtn').addEventListener('click', () => repackAllBatchDocs('当前排版参数'));

    // 平板竖屏 / 移动端快捷定位（预览区常驻显示在页面底部，点击快捷条平滑滚动定位，不再隐藏预览区）
    el('mbMobileSwitch').addEventListener('click', e => {
      const btn = e.target.closest('button[data-view]');
      if (!btn) return;
      state.mobileView = btn.dataset.view;
      el('mbRoot').dataset.mobileView = state.mobileView;
      el('mbMobileSwitch').querySelectorAll('button').forEach(b => b.classList.toggle('is-active', b === btn));
      applyPreviewZoom();
      const target = state.mobileView === 'preview'
        ? el('mbRoot')?.querySelector('.mb-preview-col')
        : el('mbRoot')?.querySelector('.mb-sidebar');
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });

    // 文档标题与副标题（批量模式下同步更新当前学生文档）
    el('mbDocTitle').addEventListener('input', e => {
      state.title = e.target.value;
      syncActiveBatchDoc();
      scheduleRelayout();
    });
    el('mbDocSubtitle').addEventListener('input', e => {
      state.subtitle = e.target.value;
      syncActiveBatchDoc();
      scheduleRelayout();
    });

    // 栏数切换
    el('mbColumnsSeg').addEventListener('click', e => {
      const btn = e.target.closest('button[data-cols]');
      if (!btn) return;
      state.layout.columns = Number(btn.dataset.cols) === 1 ? 1 : 2;
      syncLayoutControls();
      scheduleRelayout();
    });

    // 密度预设（批量模式下同时为所有学生应用并重排）
    el('mbDensitySeg').addEventListener('click', e => {
      const btn = e.target.closest('button[data-density]');
      if (!btn) return;
      applyDensityToAllStudents(btn.dataset.density);
    });

    // 精细滑块
    const bindRange = (id, key, valId, fmt) => {
      el(id).addEventListener('input', e => {
        state.layout[key] = Number(e.target.value);
        el(valId).textContent = fmt(state.layout[key]);
        scheduleRelayout();
      });
    };
    bindRange('mbFontSize', 'fontSize', 'mbFontSizeVal', v => `${v} pt`);
    bindRange('mbLineHeight', 'lineHeight', 'mbLineHeightVal', v => v.toFixed(2));
    bindRange('mbGapPx', 'gapPx', 'mbGapPxVal', v => `${v} px`);
    bindRange('mbMarginMm', 'marginMm', 'mbMarginMmVal', v => `${v} mm`);
    bindRange('mbImageScale', 'imageScale', 'mbImageScaleVal', v => `${v}%`);

    el('mbAnswerMode').addEventListener('change', e => {
      state.layout.answerMode = e.target.value;
      scheduleRelayout();
    });
    el('mbDefaultSpace').addEventListener('change', e => {
      state.layout.defaultSpacePx = Number(e.target.value) || 0;
      scheduleRelayout();
    });

    const bindCheck = (id, key) => {
      el(id).addEventListener('change', e => {
        state.layout[key] = e.target.checked;
        scheduleRelayout();
      });
    };
    bindCheck('mbShowAnalysis', 'showAnalysis');
    bindCheck('mbShowMeta', 'showMeta');
    bindCheck('mbAutoOptionGrid', 'autoOptionGrid');
    bindCheck('mbShowHeader', 'showHeader');
    bindCheck('mbShowFooter', 'showFooter');

    // 智能优化与重置
    el('mbSmartPackBtn').addEventListener('click', optimizePacking);
    el('mbAutoSplitTallBtn').addEventListener('click', autoSplitOverflowingImages);
    el('mbToggleQListExpandBtn').addEventListener('click', () => {
      const listEl = el('mbQuestionList');
      const btn = el('mbToggleQListExpandBtn');
      if (!listEl || !btn) return;
      const expanded = listEl.classList.toggle('is-expanded');
      if (expanded) listEl.style.height = '';
      btn.textContent = expanded ? '收起高度' : '展开全部';
    });
    el('mbRestoreOrderBtn').addEventListener('click', () => {
      if (!state.questions.length) return;
      state.questions.sort((a, b) => a.originalIndex - b.originalIndex);
      syncActiveBatchDoc();
      renderAll();
      notify('已恢复原始题号顺序', 'info');
    });
    el('mbResetOverridesBtn').addEventListener('click', () => {
      if (!state.questions.length) return;
      for (const q of state.questions) {
        q.spanFull = false;
        q.imageScale = 100;
        q.imageWidths = {};
        q.imageOffsets = {};
        q.imageCrops = {};
        q.imageSplits = {};
        q.splitAcrossCols = false;
        q.deletedImages = {};
        q.spacePx = null;
        q.pageBreakBefore = false;
        q._contentEdited = false;
        recordAndSyncSharedOverride(q);
      }
      syncActiveBatchDoc();
      renderAll();
      notify('已重置当前题目排版微调、图片裁剪、拆分与删图（并同步更新同题记忆）', 'info');
    });

    // 点击 A4 预览空白处取消当前选中题目
    el('mbCanvasStage').addEventListener('click', e => {
      if (e.target.closest('.mb-q-block')) return;
      if (state.selectedQuestionId) {
        selectQuestionOnPage(null);
      }
    });

    // 预览缩放
    el('mbZoomSelect').addEventListener('change', e => {
      state.zoomMode = e.target.value;
      applyPreviewZoom();
    });

    // 晨计连接与筛选（纯浏览器端发起请求）
    el('mbChenjiConnectBtn').addEventListener('click', () => connectChenji());
    el('mbSubjectSelect').addEventListener('change', onSubjectChanged);
    el('mbClassSelect').addEventListener('change', onClassChanged);

    el('mbExamQuickBar').addEventListener('click', async e => {
      const btn = e.target.closest('button[data-recent]');
      if (!btn) return;
      const list = getSubjectExams();
      state.chenji.checkedExamIds.clear();
      const val = btn.dataset.recent;
      if (val === 'all') {
        list.forEach(ex => state.chenji.checkedExamIds.add(String(ex.id)));
      } else {
        const n = Number(val) || 0;
        list.slice(0, n).forEach(ex => state.chenji.checkedExamIds.add(String(ex.id)));
      }
      renderChenjiExamList();
      await refreshClassesForCheckedExams();
    });

    el('mbSourceModeSeg').addEventListener('click', e => {
      const btn = e.target.closest('button[data-mode]');
      if (!btn) return;
      state.chenji.mode = btn.dataset.mode;
      el('mbSourceModeSeg').querySelectorAll('button').forEach(b => b.classList.toggle('is-active', b === btn));
      el('mbStudentModePane').hidden = state.chenji.mode !== 'student';
      el('mbClassModePane').hidden = state.chenji.mode !== 'class';
    });

    el('mbQuestionFilterToggle').addEventListener('click', () => {
      state.chenji.questionFilterCollapsed = !state.chenji.questionFilterCollapsed;
      const collapsed = state.chenji.questionFilterCollapsed;
      el('mbQuestionFilterBody').hidden = collapsed;
      const btn = el('mbQuestionFilterToggle');
      btn.textContent = collapsed ? '展开' : '收起';
      btn.setAttribute('aria-expanded', String(!collapsed));
    });

    el('mbQuestionFilterQuickBar').addEventListener('click', e => {
      const btn = e.target.closest('button[data-qact]');
      if (!btn) return;
      applyQuestionFilterQuickAction(btn.dataset.qact);
    });

    el('mbIncludePartial').addEventListener('change', e => {
      state.chenji.includePartial = e.target.checked;
      if (state.chenji.activeStudentKey && state.chenji.checkedExamIds.size) {
        generateForSingleStudent(state.chenji.activeStudentKey);
      }
    });
    el('mbIncludeBlank').addEventListener('change', e => {
      state.chenji.includeBlank = e.target.checked;
      if (state.chenji.activeStudentKey && state.chenji.checkedExamIds.size) {
        generateForSingleStudent(state.chenji.activeStudentKey);
      }
    });
    el('mbBatchAutoPack').addEventListener('change', e => {
      state.chenji.batchAutoPack = e.target.checked;
    });
    el('mbStudentSearch').addEventListener('input', e => {
      state.chenji.studentQuery = e.target.value.trim().toLowerCase();
      renderChenjiStudentList();
    });
    el('mbCheckAllStudentsBtn').addEventListener('click', () => {
      state.chenji.checkedStudentKeys.clear();
      const q = state.chenji.studentQuery;
      for (const s of state.chenji.rosterStudents) {
        if (!q || s.name.toLowerCase().includes(q) || String(s.code || '').toLowerCase().includes(q)) {
          state.chenji.checkedStudentKeys.add(s.key);
        }
      }
      renderChenjiStudentList();
    });
    el('mbUncheckAllStudentsBtn').addEventListener('click', () => {
      state.chenji.checkedStudentKeys.clear();
      renderChenjiStudentList();
    });
    el('mbBatchBuildBtn').addEventListener('click', buildBatchStudentDocs);

    el('mbRateThreshold').addEventListener('input', e => {
      state.chenji.rateThreshold = Number(e.target.value);
      el('mbRateThresholdVal').textContent = `${state.chenji.rateThreshold}%`;
    });
    el('mbApplyClassFilterBtn').addEventListener('click', applyClassHighErrorFilter);

    // 晨计登录弹窗
    el('mbChenjiLoginCancel').addEventListener('click', () => { el('mbChenjiLoginModal').hidden = true; });
    el('mbChenjiLoginForm').addEventListener('submit', async e => {
      e.preventDefault();
      const account = el('mbChenjiAccountInput').value.trim();
      const password = el('mbChenjiPasswordInput').value;
      const errEl = el('mbChenjiLoginError');
      errEl.hidden = true;
      const btn = el('mbChenjiLoginSubmit');
      btn.disabled = true;
      btn.textContent = '连接中...';
      try {
        await connectChenji({ account, password });
        el('mbChenjiLoginModal').hidden = true;
        el('mbChenjiPasswordInput').value = '';
      } catch (err) {
        errEl.textContent = err?.message || '晨计登录失败';
        errEl.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = '登录并连接';
      }
    });

    // 手动添加/编辑题目弹窗
    el('mbQCancelBtn').addEventListener('click', () => { el('mbQuestionModal').hidden = true; });
    el('mbQImageFile').addEventListener('change', e => {
      handleImageFiles(Array.from(e.target.files || []));
      e.target.value = '';
    });
    el('mbQuestionModal').addEventListener('paste', e => {
      const items = Array.from(e.clipboardData?.items || []);
      const files = items.filter(it => it.type.startsWith('image/')).map(it => it.getAsFile()).filter(Boolean);
      if (files.length) {
        e.preventDefault();
        handleImageFiles(files);
      }
    });
    el('mbQuestionForm').addEventListener('submit', saveQuestionFromModal);

    // 图片裁剪与长图拆分弹窗事件
    bindImageCropModalEvents();
    bindImageSplitModalEvents();
  }

  function setupResizeObserver() {
    const stage = el('mbCanvasStage');
    if (!stage || typeof ResizeObserver === 'undefined') return;
    resizeObserver = new ResizeObserver(() => requestAnimationFrame(() => applyPreviewZoom()));
    resizeObserver.observe(stage);
  }

  function syncLayoutControls() {
    el('mbColumnsSeg').querySelectorAll('button').forEach(b => {
      b.classList.toggle('is-active', Number(b.dataset.cols) === state.layout.columns);
    });
    el('mbDensitySeg').querySelectorAll('button').forEach(b => {
      b.classList.toggle('is-active', b.dataset.density === state.layout.density);
    });
    el('mbBatchDensitySeg')?.querySelectorAll('button').forEach(b => {
      b.classList.toggle('is-active', b.dataset.density === state.layout.density);
    });
    el('mbFontSize').value = state.layout.fontSize;
    el('mbFontSizeVal').textContent = `${state.layout.fontSize} pt`;
    el('mbLineHeight').value = state.layout.lineHeight;
    el('mbLineHeightVal').textContent = state.layout.lineHeight.toFixed(2);
    el('mbGapPx').value = state.layout.gapPx;
    el('mbGapPxVal').textContent = `${state.layout.gapPx} px`;
    el('mbMarginMm').value = state.layout.marginMm;
    el('mbMarginMmVal').textContent = `${state.layout.marginMm} mm`;
    el('mbImageScale').value = state.layout.imageScale;
    el('mbImageScaleVal').textContent = `${state.layout.imageScale}%`;
    el('mbAnswerMode').value = state.layout.answerMode;
    el('mbDefaultSpace').value = String(state.layout.defaultSpacePx);
    el('mbShowAnalysis').checked = state.layout.showAnalysis;
    el('mbShowMeta').checked = state.layout.showMeta;
    el('mbAutoOptionGrid').checked = state.layout.autoOptionGrid;
    el('mbShowHeader').checked = state.layout.showHeader;
    el('mbShowFooter').checked = state.layout.showFooter;
  }

  function setChenjiStatus(text, isError = false) {
    const node = el('mbChenjiStatus');
    if (!node) return;
    node.textContent = text;
    node.classList.toggle('is-error', isError);
  }

  // =========================================================================
  // 晨计连接与多场考试 / 多学生错题加载（纯浏览器端直连，后端无需联网）
  // =========================================================================
  function getSubjectExams() {
    const subName = state.chenji.selectedSubjectName;
    if (!subName) return state.chenji.exams;
    return state.chenji.exams.filter(ex => (ex.subjects || []).some(s => s.name === subName));
  }

  function getCheckedExams() {
    return getSubjectExams().filter(ex => state.chenji.checkedExamIds.has(String(ex.id)));
  }

  async function getExamMeta(exam) {
    const key = String(exam.id);
    if (state.chenji.examMetaCache.has(key)) return state.chenji.examMetaCache.get(key);
    const mod = await loadChenjiModule();
    const meta = await mod.loadChenjiClasses({ session: state.chenji.session, exam });
    state.chenji.examMetaCache.set(key, meta);
    return meta;
  }

  function resolveSubjectAndClass(meta, exam) {
    const subName = state.chenji.selectedSubjectName;
    const subject = (meta?.subjects || []).find(s => s.name === subName) || (meta?.subjects || [])[0] || null;
    if (!subject) return null;
    const targetId = String(state.chenji.selectedClassId || '');
    const targetName = String(state.chenji.selectedClassName || '');
    const classInfo = (subject.classes || []).find(c => String(c.id) === targetId)
      || (targetName ? (subject.classes || []).find(c => c.name === targetName) : null)
      || null;
    if (!classInfo) return null;
    return { subject, classInfo, version: meta.version || '' };
  }

  async function connectChenji(creds = null) {
    const token = hostCtx?.getToken?.();
    if (!token) {
      notify('请先登录管理后台', 'error');
      return;
    }
    const btn = el('mbChenjiConnectBtn');
    btn.disabled = true;
    btn.textContent = '连接中...';
    setChenjiStatus('正在由浏览器直连晨计并获取考试列表...');
    try {
      const mod = await loadChenjiModule();
      const res = await mod.loadChenjiExams({
        apiBase: hostCtx.apiBase,
        token,
        ...(creds ? { account: creds.account, password: creds.password } : {})
      });
      state.chenji.connected = true;
      state.chenji.session = res.session;
      state.chenji.exams = res.exams || [];
      state.chenji.examMetaCache.clear();
      state.chenji.examDataCache.clear();
      state.chenji.examOutlineCache.clear();
      state.chenji.excludedQuestionKeys.clear();
      state.chenji.noPaperExamIds.clear();
      state.chenji.rosterStudents = [];
      state.chenji.checkedStudentKeys.clear();
      state.chenji.activeStudentKey = '';
      el('mbChenjiControls').hidden = false;
      btn.textContent = '刷新考试';

      const subNames = [...new Set(state.chenji.exams.flatMap(ex => (ex.subjects || []).map(s => s.name)).filter(Boolean))];
      state.chenji.subjectNames = subNames;
      const subSel = el('mbSubjectSelect');
      subSel.innerHTML = subNames.length
        ? subNames.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('')
        : '<option value="">暂无学科</option>';
      state.chenji.selectedSubjectName = subNames[0] || '';

      if (state.chenji.exams.length && state.chenji.selectedSubjectName) {
        await onSubjectChanged();
      } else {
        setChenjiStatus('已连接晨计，但未查询到可用考试。');
      }
    } catch (error) {
      if (error?.needsCredentials || error?.code === 'CHENJI_CREDENTIALS_REQUIRED') {
        el('mbChenjiAccountInput').value = error.account || '';
        el('mbChenjiLoginError').hidden = true;
        el('mbChenjiLoginModal').hidden = false;
        setChenjiStatus('首次使用请在弹窗中输入你的晨计账号密码（仅加密保存于本地，请求由浏览器直连晨计）。');
      } else {
        setChenjiStatus(error?.message || '连接晨计失败', true);
        if (creds) throw error;
      }
    } finally {
      btn.disabled = false;
      if (!state.chenji.connected) btn.textContent = '连接晨计';
    }
  }

  async function onSubjectChanged() {
    state.chenji.selectedSubjectName = el('mbSubjectSelect').value;
    const exams = getSubjectExams();
    state.chenji.checkedExamIds.clear();
    state.chenji.excludedQuestionKeys.clear();
    if (exams.length) state.chenji.checkedExamIds.add(String(exams[0].id));
    renderChenjiExamList();

    if (!exams.length) {
      state.chenji.classes = [];
      el('mbClassSelect').innerHTML = '<option value="">暂无班级</option>';
      el('mbChenjiFilterArea').hidden = true;
      setChenjiStatus('该学科暂无已发布成绩的考试。');
      return;
    }

    await refreshClassesForCheckedExams();
  }

  function intersectClassesAcrossExams(perExamClassLists) {
    if (!perExamClassLists.length) return [];
    let common = [...perExamClassLists[0]];
    for (let i = 1; i < perExamClassLists.length; i++) {
      const list = perExamClassLists[i];
      const byId = new Set(list.map(c => String(c.id)));
      const byName = new Set(list.map(c => String(c.name).trim()));
      common = common.filter(c => byId.has(String(c.id)) || byName.has(String(c.name).trim()));
      if (!common.length) break;
    }
    return common;
  }

  async function refreshClassesForCheckedExams() {
    const token = ++classRefreshToken;
    const checkedExams = getCheckedExams();
    const clsSel = el('mbClassSelect');

    if (!checkedExams.length) {
      state.chenji.classes = [];
      state.chenji.selectedClassId = '';
      state.chenji.selectedClassName = '';
      state.chenji.rosterStudents = [];
      state.chenji.checkedStudentKeys.clear();
      state.chenji.activeStudentKey = '';
      if (clsSel) clsSel.innerHTML = '<option value="">请先勾选考试</option>';
      el('mbChenjiFilterArea').hidden = true;
      updateBatchBtn();
      setChenjiStatus('请先勾选至少 1 场考试，系统将自动筛选所选考试的公共班级。');
      return;
    }

    setChenjiStatus(checkedExams.length > 1
      ? `正在计算所选 ${checkedExams.length} 场考试的公共班级...`
      : `正在读取「${checkedExams[0].name}」的班级列表...`);

    try {
      const metas = await Promise.all(checkedExams.map(ex => getExamMeta(ex)));
      if (token !== classRefreshToken) return;

      const perExamLists = metas.map(meta => {
        const subject = (meta?.subjects || []).find(s => s.name === state.chenji.selectedSubjectName) || (meta?.subjects || [])[0];
        return Array.isArray(subject?.classes) ? subject.classes : [];
      });
      const common = intersectClassesAcrossExams(perExamLists);
      state.chenji.classes = common;

      if (!common.length) {
        state.chenji.selectedClassId = '';
        state.chenji.selectedClassName = '';
        state.chenji.rosterStudents = [];
        state.chenji.checkedStudentKeys.clear();
        state.chenji.activeStudentKey = '';
        if (clsSel) clsSel.innerHTML = '<option value="">所选考试无公共班级</option>';
        el('mbChenjiFilterArea').hidden = true;
        updateBatchBtn();
        setChenjiStatus(`所选的 ${checkedExams.length} 场考试没有公共班级（可能分属不同年级或教学班），请调整勾选的考试。`, true);
        return;
      }

      const prevId = String(state.chenji.selectedClassId || '');
      const prevName = String(state.chenji.selectedClassName || '');
      const kept = common.find(c => String(c.id) === prevId)
        || (prevName ? common.find(c => c.name === prevName) : null)
        || common[0];
      const classChanged = !prevName || (kept.name !== prevName && String(kept.id) !== prevId);

      if (clsSel) {
        clsSel.innerHTML = common.map(c =>
          `<option value="${escapeHtml(c.id)}"${String(c.id) === String(kept.id) ? ' selected' : ''}>${escapeHtml(c.name)}</option>`
        ).join('');
      }
      state.chenji.selectedClassId = String(kept.id);
      state.chenji.selectedClassName = kept.name;

      if (classChanged || !state.chenji.rosterStudents.length) {
        await onClassChanged();
      } else {
        renderChenjiExamList();
        updateBatchBtn();
        refreshQuestionOutlinesForCheckedExams();
        if (state.chenji.activeStudentKey) {
          await generateForSingleStudent(state.chenji.activeStudentKey);
        } else {
          setChenjiStatus(`已选 ${checkedExams.length} 场考试，公共班级 ${common.length} 个，当前「${kept.name}」（${state.chenji.rosterStudents.length} 人）。`);
        }
      }
    } catch (err) {
      if (token !== classRefreshToken) return;
      setChenjiStatus(err?.message || '读取考试公共班级失败', true);
    }
  }

  async function onClassChanged() {
    const clsId = el('mbClassSelect').value;
    const cls = state.chenji.classes.find(c => String(c.id) === String(clsId));
    state.chenji.selectedClassId = cls ? String(cls.id) : '';
    state.chenji.selectedClassName = cls ? cls.name : '';
    state.chenji.activeStudentKey = '';
    state.chenji.checkedStudentKeys.clear();
    renderChenjiExamList();
    if (!cls) return;
    await loadRosterForSelectedClass();
  }

  async function loadRosterForSelectedClass() {
    const checkedExams = getCheckedExams();
    const exam = checkedExams[0] || getSubjectExams()[0];
    if (!exam || !state.chenji.selectedClassId) return;
    setChenjiStatus(`正在读取「${state.chenji.selectedClassName}」学生名单...`);
    try {
      const meta = await getExamMeta(exam);
      const resolved = resolveSubjectAndClass(meta, exam);
      if (!resolved) throw new Error('未能匹配当前班级，请切换班级重试');
      const session = state.chenji.session;
      const statsSheet = await chenjiPostDirect(session, '/api/edu/halo/get_report_sheet', {
        report_id: exam.id,
        choice_label_code: '0',
        exam_subject: Number(resolved.subject.id) || resolved.subject.id,
        config_group_id: exam.configGroupId,
        version: resolved.version,
        with_assign_score: false,
        with_weight_score: false,
        with_convert_score: false,
        with_visit_student: true,
        with_art_student: true,
        with_sport_student: true,
        campus_ids: [session.campusId],
        class_ids: [resolved.classInfo.id],
        class_dim: resolved.classInfo.classDim === 2 ? 2 : 1,
        school_id: session.schoolId,
        report_level: 1,
        sheet_types: [1, 7, 15]
      });
      const clean = v => (v === undefined || v === null ? '' : String(v).trim());
      const rawStudents = Array.isArray(statsSheet?.student_score?.student_reports)
        ? statsSheet.student_score.student_reports
        : [];
      const roster = rawStudents.map((item, idx) => {
        const rows = Array.isArray(item?.subject_data_list) ? item.subject_data_list : [];
        const data = rows.find(r => Number(r.subject_id) === Number(resolved.subject.id)) || rows[0] || {};
        const absent = Number(data.status) === 2 || data.score === '' || data.score === null || data.score === undefined;
        const studentId = clean(item?.student_id);
        const code = clean(item?.student_code);
        const name = clean(item?.student_name);
        return {
          key: studentId || code || `${idx}-${name}`,
          studentId,
          code,
          name,
          latestScore: absent ? '' : clean(data.score)
        };
      }).filter(s => s.name);

      roster.sort((a, b) => a.code.localeCompare(b.code, 'zh-CN', { numeric: true }) || a.name.localeCompare(b.name, 'zh-CN'));
      state.chenji.rosterStudents = roster;
      el('mbChenjiFilterArea').hidden = false;
      renderChenjiStudentList();
      refreshQuestionOutlinesForCheckedExams();
      setChenjiStatus(`已就绪：${state.chenji.selectedClassName}（${roster.length} 人）。勾选上方需要汇总的考试与题号，点击学生姓名即可生成该生错题集，或勾选多名学生批量生成！`);
    } catch (err) {
      setChenjiStatus(err?.message || '读取学生名单失败', true);
    }
  }

  function renderChenjiExamList() {
    const listEl = el('mbExamList');
    const badge = el('mbCheckedExamBadge');
    if (!listEl) return;
    const exams = getSubjectExams();
    const checkedCount = exams.filter(ex => state.chenji.checkedExamIds.has(String(ex.id))).length;
    if (badge) badge.textContent = `已选 ${checkedCount} 场`;

    listEl.innerHTML = exams.map(ex => {
      const id = String(ex.id);
      const checked = state.chenji.checkedExamIds.has(id);
      const isNoPaper = state.chenji.noPaperExamIds.has(id);
      const cacheKeyPrefix = `${id}::`;
      const isCached = !isNoPaper && [...state.chenji.examDataCache.entries()].some(([k, v]) => v && k.startsWith(cacheKeyPrefix) && k.endsWith(`::${state.chenji.selectedClassName}`));
      const rightTag = isNoPaper
        ? '<span class="mb-exam-tag" style="color:#ffd166">未上传试题</span>'
        : (isCached ? '<span class="mb-exam-tag" style="color:var(--accent)">已缓存</span>' : (ex.gradeName ? `<span class="mb-exam-tag">${escapeHtml(ex.gradeName)}</span>` : ''));
      return `
        <label class="mb-exam-item${checked ? ' is-checked' : ''}">
          <input type="checkbox" data-exam-id="${escapeHtml(id)}" ${checked ? 'checked' : ''}>
          <span class="mb-exam-name" title="${escapeHtml(ex.name)}">${escapeHtml(ex.name)}</span>
          ${rightTag}
        </label>
      `;
    }).join('') || '<p class="class-help" style="margin:0.3rem 0">暂无考试</p>';

    listEl.querySelectorAll('input[data-exam-id]').forEach(cb => {
      cb.addEventListener('change', async () => {
        const id = cb.dataset.examId;
        if (cb.checked) state.chenji.checkedExamIds.add(id);
        else state.chenji.checkedExamIds.delete(id);
        renderChenjiExamList();
        await refreshClassesForCheckedExams();
      });
    });
  }

  const examOutlineInFlight = new Map();
  let questionOutlineToken = 0;
  let questionFilterRefreshTimer = 0;

  function makePaperQuestionKey(examId, pq, fallbackIdx = 0) {
    const qid = String(pq?.questionId || '').trim();
    const idx = Number.isFinite(pq?.idx) ? pq.idx : fallbackIdx;
    return `${String(examId)}::${qid || `idx:${idx}`}`;
  }

  function buildPaperQuestionMeta(exam, { node, section, parentGroupId, parentGroupLabel }, idx) {
    const pq = node.paper_question || {};
    const q = pq.question || {};
    const primaryId = String(node.question_id || pq.id || q.id || '');
    let origNo = String(node.question_title || pq.name || idx + 1).trim();
    if (parentGroupLabel && /^\d+$/.test(parentGroupLabel) && /^[（(\[【①-⑩⑴-⑽]/.test(origNo)) {
      origNo = `${parentGroupLabel}${origNo}`;
    }
    const parsedBase = extractBigQuestionBase(origNo);
    const groupKey = parentGroupId
      ? `cj:${exam.id}::${parentGroupId}`
      : (parsedBase.base ? `cj:${exam.id}::base:${parsedBase.base}` : '');
    const groupLabel = parentGroupLabel || (parsedBase.base ? `第${parsedBase.base}大题` : '');
    return {
      idx,
      questionId: primaryId,
      key: makePaperQuestionKey(exam.id, { questionId: primaryId, idx }, idx),
      no: origNo,
      groupKey,
      groupLabel,
      section: section || '',
      classRate: String(node.class_score_rate ?? '').trim()
    };
  }

  function getExamCacheKey(exam) {
    return `${exam.id}::${state.chenji.selectedSubjectName}::${state.chenji.selectedClassName}`;
  }

  function buildOutlineFromBundle(bundle) {
    if (!bundle) return null;
    return {
      examId: String(bundle.examId),
      examName: bundle.examName,
      items: (bundle.questions || []).map((pq, idx) => ({
        key: makePaperQuestionKey(bundle.examId, pq, idx),
        no: pq.no,
        section: pq.section || '',
        classRate: pq.classRate || ''
      })),
      rawSheet: null
    };
  }

  async function ensureExamOutlineLoaded(exam) {
    const cacheKey = getExamCacheKey(exam);
    if (state.chenji.examDataCache.has(cacheKey)) {
      const bundle = state.chenji.examDataCache.get(cacheKey);
      const outline = buildOutlineFromBundle(bundle);
      state.chenji.examOutlineCache.set(cacheKey, outline);
      return outline;
    }
    if (state.chenji.examOutlineCache.has(cacheKey)) {
      return state.chenji.examOutlineCache.get(cacheKey);
    }
    if (examOutlineInFlight.has(cacheKey)) {
      return examOutlineInFlight.get(cacheKey);
    }

    const task = (async () => {
      const session = state.chenji.session;
      if (!session) return null;
      const meta = await getExamMeta(exam);
      const resolved = resolveSubjectAndClass(meta, exam);
      if (!resolved) return null;
      const reportBody = {
        report_id: exam.id,
        choice_label_code: '0',
        exam_subject: Number(resolved.subject.id) || resolved.subject.id,
        config_group_id: exam.configGroupId,
        version: resolved.version,
        with_assign_score: false,
        with_weight_score: false,
        with_convert_score: false,
        with_visit_student: true,
        with_art_student: true,
        with_sport_student: true,
        campus_ids: [session.campusId],
        class_ids: [resolved.classInfo.id],
        class_dim: resolved.classInfo.classDim === 2 ? 2 : 1,
        school_id: session.schoolId,
        report_level: 1
      };
      const sheet = await chenjiPostDirect(session, '/api/edu/halo/get_report_sheet', { ...reportBody, sheet_types: [22] });
      const tree = sheet?.question_answer_detail?.questions;
      const collected = collectPaperQuestions(tree);
      if (!collected.length) {
        state.chenji.noPaperExamIds.add(String(exam.id));
        state.chenji.examOutlineCache.set(cacheKey, null);
        renderChenjiExamList();
        return null;
      }
      const items = collected.map((entry, idx) => {
        const metaItem = buildPaperQuestionMeta(exam, entry, idx);
        return {
          key: metaItem.key,
          no: metaItem.no,
          section: metaItem.section,
          classRate: metaItem.classRate
        };
      });
      const outline = {
        examId: String(exam.id),
        examName: exam.name,
        items,
        rawSheet: sheet
      };
      state.chenji.examOutlineCache.set(cacheKey, outline);
      return outline;
    })();

    examOutlineInFlight.set(cacheKey, task);
    try {
      return await task;
    } finally {
      examOutlineInFlight.delete(cacheKey);
    }
  }

  function getCheckedExamOutlines() {
    const exams = getCheckedExams();
    const list = [];
    for (const exam of exams) {
      const cacheKey = getExamCacheKey(exam);
      let outline = null;
      let loaded = false;
      if (state.chenji.examDataCache.has(cacheKey)) {
        const bundle = state.chenji.examDataCache.get(cacheKey);
        outline = buildOutlineFromBundle(bundle);
        loaded = true;
      } else if (state.chenji.examOutlineCache.has(cacheKey)) {
        outline = state.chenji.examOutlineCache.get(cacheKey);
        loaded = true;
      }
      list.push({ exam, outline, loaded });
    }
    return list;
  }

  function getQuestionFilterStats() {
    const entries = getCheckedExamOutlines();
    let total = 0;
    let selected = 0;
    let anyLoading = false;
    for (const entry of entries) {
      if (!entry.loaded) {
        anyLoading = true;
        continue;
      }
      const items = entry.outline?.items || [];
      total += items.length;
      for (const item of items) {
        if (!state.chenji.excludedQuestionKeys.has(item.key)) selected++;
      }
    }
    return { total, selected, anyLoading, entries };
  }

  function scheduleSingleStudentRefreshAfterQuestionFilter() {
    clearTimeout(questionFilterRefreshTimer);
    if (state.batchDocs || state.chenji.mode !== 'student' || !state.chenji.activeStudentKey || !state.chenji.checkedExamIds.size) {
      return;
    }
    const stats = getQuestionFilterStats();
    if (stats.total > 0 && stats.selected === 0) return;
    questionFilterRefreshTimer = setTimeout(() => {
      if (!state.chenji.loading && !state.batchDocs && state.chenji.mode === 'student' && state.chenji.activeStudentKey && state.chenji.checkedExamIds.size) {
        generateForSingleStudent(state.chenji.activeStudentKey);
      }
    }, 260);
  }

  function applyQuestionFilterQuickAction(action, onlyExamId = '') {
    const entries = getCheckedExamOutlines();
    const targetItems = [];
    for (const entry of entries) {
      if (onlyExamId && String(entry.exam.id) !== String(onlyExamId)) continue;
      if (entry.outline?.items?.length) targetItems.push(...entry.outline.items);
    }
    if (!targetItems.length) return;
    if (action === 'all') {
      for (const it of targetItems) state.chenji.excludedQuestionKeys.delete(it.key);
    } else if (action === 'none') {
      for (const it of targetItems) state.chenji.excludedQuestionKeys.add(it.key);
    } else if (action === 'invert') {
      for (const it of targetItems) {
        if (state.chenji.excludedQuestionKeys.has(it.key)) state.chenji.excludedQuestionKeys.delete(it.key);
        else state.chenji.excludedQuestionKeys.add(it.key);
      }
    }
    renderQuestionNumberFilter();
    scheduleSingleStudentRefreshAfterQuestionFilter();
  }

  function renderQuestionNumberFilter() {
    const listEl = el('mbQuestionFilterList');
    const badge = el('mbQuestionFilterBadge');
    if (!listEl || !badge) return;
    const prevScrollTop = listEl.scrollTop;
    const { total, selected, anyLoading, entries } = getQuestionFilterStats();

    if (!entries.length) {
      badge.textContent = '未选考试';
      badge.classList.remove('is-filtered', 'is-empty');
      listEl.innerHTML = '<p class="class-help" style="margin:0.25rem 0">请先勾选考试</p>';
      return;
    }

    if (anyLoading && total === 0) {
      badge.textContent = '读取题号中...';
      badge.classList.remove('is-filtered', 'is-empty');
      listEl.innerHTML = '<p class="class-help" style="margin:0.25rem 0">正在读取所选考试题号（默认全选）...</p>';
      return;
    }

    if (total === 0) {
      badge.textContent = '无可选题号';
      badge.classList.remove('is-filtered', 'is-empty');
      listEl.innerHTML = '<p class="class-help" style="margin:0.25rem 0">所选考试暂未上传试题</p>';
      return;
    }

    const isFiltered = selected < total;
    badge.textContent = anyLoading
      ? `已选 ${selected}/${total} 题（加载中…）`
      : (isFiltered ? `已选 ${selected}/${total} 题` : `已全选 ${total} 题`);
    badge.classList.toggle('is-filtered', isFiltered && selected > 0);
    badge.classList.toggle('is-empty', selected === 0);

    const multiExam = entries.length > 1;
    listEl.innerHTML = entries.map(entry => {
      const exId = String(entry.exam.id);
      if (!entry.loaded) {
        return `<div class="mb-qfilter-group">
          ${multiExam ? `<div class="mb-qfilter-group-head"><span class="mb-qfilter-group-name" title="${escapeHtml(entry.exam.name)}">${escapeHtml(entry.exam.name)}</span><span class="mb-qfilter-group-meta">读取中…</span></div>` : ''}
        </div>`;
      }
      const items = entry.outline?.items || [];
      if (!items.length) {
        return `<div class="mb-qfilter-group">
          ${multiExam ? `<div class="mb-qfilter-group-head"><span class="mb-qfilter-group-name" title="${escapeHtml(entry.exam.name)}">${escapeHtml(entry.exam.name)}</span><span class="mb-qfilter-group-meta" style="color:#ffd166">未上传试题</span></div>` : ''}
        </div>`;
      }
      const examSel = items.filter(it => !state.chenji.excludedQuestionKeys.has(it.key)).length;
      const headHtml = multiExam ? `
        <div class="mb-qfilter-group-head">
          <span class="mb-qfilter-group-name" title="${escapeHtml(entry.exam.name)}">${escapeHtml(entry.exam.name)}</span>
          <span class="mb-qfilter-group-meta">${examSel}/${items.length}</span>
          <button type="button" class="mb-qfilter-mini" data-exam-qact="all" data-exam-id="${escapeHtml(exId)}">全选</button>
          <button type="button" class="mb-qfilter-mini" data-exam-qact="none" data-exam-id="${escapeHtml(exId)}">清空</button>
        </div>
      ` : '';
      const chipsHtml = items.map(it => {
        const checked = !state.chenji.excludedQuestionKeys.has(it.key);
        const tip = [
          `原第${it.no}题`,
          it.classRate ? `班级得分率 ${it.classRate}%` : '',
          it.section || ''
        ].filter(Boolean).join(' · ');
        return `
          <label class="mb-qno-chip${checked ? ' is-checked' : ''}" title="${escapeHtml(tip)}">
            <input type="checkbox" data-qkey="${escapeHtml(it.key)}" ${checked ? 'checked' : ''}>
            <span>${escapeHtml(it.no)}</span>
          </label>
        `;
      }).join('');
      return `<div class="mb-qfilter-group">${headHtml}<div class="mb-qno-grid">${chipsHtml}</div></div>`;
    }).join('');

    listEl.scrollTop = prevScrollTop;

    listEl.querySelectorAll('input[data-qkey]').forEach(cb => {
      cb.addEventListener('change', () => {
        const key = cb.dataset.qkey;
        if (cb.checked) state.chenji.excludedQuestionKeys.delete(key);
        else state.chenji.excludedQuestionKeys.add(key);
        renderQuestionNumberFilter();
        scheduleSingleStudentRefreshAfterQuestionFilter();
      });
    });
    listEl.querySelectorAll('button[data-exam-qact]').forEach(btn => {
      btn.addEventListener('click', () => {
        applyQuestionFilterQuickAction(btn.dataset.examQact, btn.dataset.examId);
      });
    });
  }

  async function refreshQuestionOutlinesForCheckedExams() {
    const token = ++questionOutlineToken;
    const exams = getCheckedExams();
    if (!exams.length || !state.chenji.selectedClassId) {
      renderQuestionNumberFilter();
      return;
    }
    state.chenji.questionFilterLoading = true;
    renderQuestionNumberFilter();
    try {
      const concurrency = 3;
      let cursor = 0;
      const worker = async () => {
        while (cursor < exams.length) {
          if (token !== questionOutlineToken) return;
          const exam = exams[cursor++];
          try {
            await ensureExamOutlineLoaded(exam);
          } catch {
            // 单场考试题号读取失败不影响其余考试，真正生成时会重试并给出错误提示
          }
          if (token !== questionOutlineToken) return;
          renderQuestionNumberFilter();
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, exams.length) }, () => worker()));
    } finally {
      if (token === questionOutlineToken) {
        state.chenji.questionFilterLoading = false;
        renderQuestionNumberFilter();
      }
    }
  }

  async function ensureExamLoaded(exam, progressPrefix = '') {
    const cacheKey = getExamCacheKey(exam);
    if (state.chenji.examDataCache.has(cacheKey)) return state.chenji.examDataCache.get(cacheKey);

    const mod = await loadChenjiModule();
    const session = state.chenji.session;
    const meta = await getExamMeta(exam);
    const resolved = resolveSubjectAndClass(meta, exam);
    if (!resolved) return null; // 本场考试没有该班数据则跳过

    setChenjiStatus(`${progressPrefix}正在拉取「${exam.name}」试卷与逐题作答...`);
    const reportBody = {
      report_id: exam.id,
      choice_label_code: '0',
      exam_subject: Number(resolved.subject.id) || resolved.subject.id,
      config_group_id: exam.configGroupId,
      version: resolved.version,
      with_assign_score: false,
      with_weight_score: false,
      with_convert_score: false,
      with_visit_student: true,
      with_art_student: true,
      with_sport_student: true,
      campus_ids: [session.campusId],
      class_ids: [resolved.classInfo.id],
      class_dim: resolved.classInfo.classDim === 2 ? 2 : 1,
      school_id: session.schoolId,
      report_level: 1
    };

    const cachedOutline = state.chenji.examOutlineCache.get(cacheKey);
    let sheetPromise;
    if (cachedOutline?.rawSheet) {
      sheetPromise = Promise.resolve(cachedOutline.rawSheet);
    } else if (examOutlineInFlight.has(cacheKey)) {
      sheetPromise = examOutlineInFlight.get(cacheKey).then(o => o?.rawSheet || chenjiPostDirect(session, '/api/edu/halo/get_report_sheet', { ...reportBody, sheet_types: [22] }));
    } else {
      sheetPromise = chenjiPostDirect(session, '/api/edu/halo/get_report_sheet', { ...reportBody, sheet_types: [22] });
    }

    const [sheet, statsSheet] = await Promise.all([
      sheetPromise,
      chenjiPostDirect(session, '/api/edu/halo/get_report_sheet', { ...reportBody, sheet_types: [1, 7, 15] })
    ]);
    if (cachedOutline?.rawSheet) cachedOutline.rawSheet = null;

    const tree = sheet?.question_answer_detail?.questions;
    const collected = collectPaperQuestions(tree);
    if (!collected.length) {
      state.chenji.noPaperExamIds.add(String(exam.id));
      state.chenji.examDataCache.set(cacheKey, null);
      state.chenji.examOutlineCache.set(cacheKey, null);
      renderChenjiExamList();
      renderQuestionNumberFilter();
      return null;
    }

    const paperQuestions = collected.map((entry, idx) => {
      const { node, section } = entry;
      const pq = node.paper_question || {};
      const q = pq.question || {};
      const options = [];
      for (const group of Array.isArray(q.option_groups) ? q.option_groups : []) {
        for (const opt of Array.isArray(group?.options) ? group.options : []) {
          options.push({
            title: String(opt?.title ?? '').trim() || String(options.length + 1),
            html: String(opt?.content ?? '')
          });
        }
      }
      const leafIds = collectLeafQuestionIds(node);
      const qMeta = buildPaperQuestionMeta(exam, entry, idx);
      return {
        idx,
        node,
        questionId: qMeta.questionId,
        leafIds: leafIds.length ? leafIds : (qMeta.questionId ? [qMeta.questionId] : []),
        no: qMeta.no,
        groupKey: qMeta.groupKey,
        groupLabel: qMeta.groupLabel,
        section,
        stemHtml: String(q.stem?.content ?? ''),
        options,
        answer: '',
        analysisHtml: '',
        score: String(node.full_score ?? pq.score ?? '').trim(),
        classRate: qMeta.classRate
      };
    });

    // 识别文本中明确标注题号范围的平铺联体题（例如第20题题干写“完成第20-22题”，而20/21/22为平铺兄弟题）
    assignRangeLinkedGroups(exam.id, paperQuestions);

    const markingPoints = mod.collectMarkingPointNodes(tree);
    const allDistIds = [...new Set([
      ...paperQuestions.flatMap(q => q.leafIds),
      ...markingPoints.map(mp => mp.questionId).filter(Boolean)
    ])];

    let distMap = {};
    if (allDistIds.length) {
      const distRes = await chenjiPostDirect(session, '/api/edu/halo/get_question_student_answer_distribute', {
        question_ids: allDistIds,
        report_id: exam.id,
        exam_subject: Number(resolved.subject.id) || resolved.subject.id,
        version: resolved.version,
        config_group_id: exam.configGroupId,
        choice_label_code: '0',
        class_ids: [resolved.classInfo.id]
      });
      distMap = distRes?.question_distribute_map || {};
    }

    // 结合父题、组合题各小题以及客观题分布，提取尽可能完整的参考答案与解析（含部分答案），再统一预取所有答案配图
    for (const pq of paperQuestions) {
      const extracted = extractCompositeAnswerAndAnalysis(pq.node, distMap);
      pq.answer = extracted.answer;
      pq.analysisHtml = extracted.analysisHtml;
      delete pq.node;
    }

    setChenjiStatus(`${progressPrefix}正在缓存「${exam.name}」试题配图...`);
    const imgRes = await mod.prefetchChenjiImages(paperQuestions, {
      onProgress: p => {
        if (p.total) setChenjiStatus(`${progressPrefix}正在缓存「${exam.name}」配图 ${p.done}/${p.total}...`);
      }
    });

    const clean = v => (v === undefined || v === null ? '' : String(v).trim());
    const rawStudents = Array.isArray(statsSheet?.student_score?.student_reports)
      ? statsSheet.student_score.student_reports
      : [];
    const studentsWithId = rawStudents.map(item => {
      const rows = Array.isArray(item?.subject_data_list) ? item.subject_data_list : [];
      const data = rows.find(r => Number(r.subject_id) === Number(resolved.subject.id)) || rows[0] || {};
      const absent = Number(data.status) === 2 || data.score === '' || data.score === null || data.score === undefined;
      return {
        studentId: clean(item?.student_id),
        name: clean(item?.student_name),
        code: clean(item?.student_code),
        score: absent ? '' : clean(data.score),
        classRank: absent ? '' : clean(data.class_rank),
        campusRank: absent ? '' : clean(data.campus_rank),
        absent
      };
    }).filter(s => s.name);

    const mpList = markingPoints.length ? markingPoints : paperQuestions.map(q => ({
      questionId: q.questionId,
      title: q.no,
      questionType: q.options.length ? 1 : 3,
      fullScore: q.score,
      classRate: q.classRate
    }));
    const matrix = mod.buildChenjiScoreMatrix({ markingPoints: mpList, distMap, studentsWithId });

    const mpIndexByQid = new Map();
    mpList.forEach((mp, idx) => {
      if (mp.questionId) mpIndexByQid.set(String(mp.questionId), idx);
    });

    const students = matrix.students.map((st, sIdx) => {
      const raw = studentsWithId[sIdx] || {};
      const perQ = paperQuestions.map(pq => {
        if (st.absent || !Array.isArray(st.cells) || !st.cells.length) return { status: 'r', text: '' };
        const matchedCells = [];
        for (const lid of pq.leafIds) {
          const cIdx = mpIndexByQid.get(String(lid));
          if (cIdx !== undefined && st.cells[cIdx]) matchedCells.push({ mp: mpList[cIdx], cell: st.cells[cIdx] });
        }
        if (!matchedCells.length) {
          mpList.forEach((mp, cIdx) => {
            if (st.cells[cIdx] && (mp.title === pq.no || String(mp.title).startsWith(`${pq.no}(`) || String(mp.title).startsWith(`${pq.no}.`))) {
              matchedCells.push({ mp, cell: st.cells[cIdx] });
            }
          });
        }
        if (!matchedCells.length) return { status: 'r', text: '' };
        const hasWrong = matchedCells.some(m => m.cell.s === 'w');
        const hasPartial = matchedCells.some(m => m.cell.s === 'p');
        const hasBlank = matchedCells.some(m => m.cell.s === 'b');
        const status = hasWrong ? 'w' : (hasPartial ? 'p' : (hasBlank ? 'b' : 'r'));
        const text = matchedCells.map(m => {
          if (m.cell.s === 'b') return '未作答';
          return m.mp?.questionType === 1 ? `选${m.cell.t}` : `${m.cell.t}分`;
        }).join(' / ');
        return { status, text };
      });
      return { ...st, studentId: raw.studentId || '', perQ };
    });

    const imageMap = imgRes.images || {};
    for (const dataUrl of Object.values(imageMap)) {
      getImageDimensions(dataUrl);
    }
    const paperWidthPx = detectExamPaperWidth(paperQuestions, imageMap);

    const bundle = {
      examId: String(exam.id),
      examName: exam.name,
      subjectName: resolved.subject.name,
      className: resolved.classInfo.name,
      questions: paperQuestions,
      students,
      imageMap,
      paperWidthPx
    };
    state.chenji.examDataCache.set(cacheKey, bundle);
    state.chenji.examOutlineCache.set(cacheKey, buildOutlineFromBundle(bundle));
    renderChenjiExamList();
    renderQuestionNumberFilter();
    return bundle;
  }

  async function ensureCheckedExamsLoaded() {
    const exams = getCheckedExams();
    if (!exams.length) {
      notify('请先勾选至少 1 场考试', 'error');
      return [];
    }
    const bundles = [];
    const skippedNoPaper = [];
    for (let i = 0; i < exams.length; i++) {
      const prefix = exams.length > 1 ? `[${i + 1}/${exams.length}] ` : '';
      const bundle = await ensureExamLoaded(exams[i], prefix);
      if (bundle) bundles.push(bundle);
      else if (state.chenji.noPaperExamIds.has(String(exams[i].id))) skippedNoPaper.push(exams[i].name);
    }
    if (skippedNoPaper.length) {
      const msg = `已跳过未上传试题的考试：${skippedNoPaper.join('、')}`;
      setChenjiStatus(msg, !bundles.length);
      notify(msg, bundles.length ? 'info' : 'error');
    }
    return bundles;
  }

  function findStudentInBundle(bundle, rosterStudent) {
    return bundle.students.find(s =>
      (rosterStudent.studentId && s.studentId && s.studentId === rosterStudent.studentId)
      || (rosterStudent.code && s.code && s.code === rosterStudent.code)
      || s.name === rosterStudent.name
    ) || null;
  }

  function hasRichOptionHtml(html) {
    return Boolean(stripText(html)) || /<(?:img|svg|table)\b/i.test(String(html || ''));
  }

  function filterImportedOptions(rawOptions, sanitizedStemHtml, imageMap) {
    if (!Array.isArray(rawOptions) || !rawOptions.length) return [];
    const cleaned = rawOptions.map(o => ({
      title: String(o?.title ?? '').trim(),
      html: sanitizeHtml(o?.html || '', imageMap)
    }));
    const isPureImageStem = !stripText(sanitizedStemHtml) && /<(?:img|svg)\b/i.test(sanitizedStemHtml);
    const anyOptionHasMedia = cleaned.some(o => /<(?:img|svg|table)\b/i.test(o.html));
    // 纯图片题（题干只有裁切图、选项也无独立图片，仅为空或占位字母 A/B/C/D）不显示多余的 ABCD
    if (isPureImageStem && !anyOptionHasMedia) {
      const allDummy = cleaned.every(o => {
        const t = stripText(o.html).replace(/^[\.\、:：\s]+|[\.\、:：\s]+$/g, '');
        return !t || t.toUpperCase() === o.title.toUpperCase();
      });
      if (allDummy) return [];
    }
    const valid = cleaned.filter(o => hasRichOptionHtml(o.html));
    return valid.length ? valid : [];
  }

  function assignRangeLinkedGroups(examId, paperQuestions) {
    if (!Array.isArray(paperQuestions) || paperQuestions.length < 2) return;
    const plainNoMap = new Map(); // int -> pq
    for (const pq of paperQuestions) {
      const m = String(pq?.no || '').trim().match(/^(\d+)$/);
      if (m) plainNoMap.set(Number(m[1]), pq);
    }
    const rangeReList = [
      /(?:完成|回答|解答|做)\s*第?\s*(\d+)\s*[-－—~～至到]\s*(\d+)\s*(?:小?题)/,
      /^\s*(?:第\s*)?(\d+)\s*[-－—~～至到]\s*(\d+)\s*题/
    ];
    for (const pq of paperQuestions) {
      if (pq.groupKey && String(pq.groupKey).includes('::tree:')) continue;
      const mNo = String(pq?.no || '').trim().match(/^(\d+)$/);
      if (!mNo) continue;
      const startNo = Number(mNo[1]);
      const text = stripText(pq.stemHtml || '');
      if (!text) continue;
      let endNo = 0;
      for (const re of rangeReList) {
        const hit = text.match(re);
        if (hit && Number(hit[1]) === startNo) {
          const candidateEnd = Number(hit[2]);
          if (candidateEnd > startNo && candidateEnd - startNo <= 10) {
            endNo = candidateEnd;
            break;
          }
        }
      }
      if (!endNo) continue;
      const members = [];
      for (let n = startNo; n <= endNo; n++) {
        const member = plainNoMap.get(n);
        if (member) members.push(member);
      }
      if (members.length < 2) continue;
      const rangeKey = `cj:${examId}::range:${startNo}-${endNo}`;
      const rangeLabel = `第${startNo}-${endNo}题`;
      for (const member of members) {
        if (!member.groupKey || !String(member.groupKey).includes('::tree:')) {
          member.groupKey = rangeKey;
          member.groupLabel = rangeLabel;
        }
      }
    }
  }

  function buildBundleGroupLeadMap(bundle) {
    const groups = new Map();
    for (const pq of Array.isArray(bundle?.questions) ? bundle.questions : []) {
      if (!pq?.groupKey) continue;
      let arr = groups.get(pq.groupKey);
      if (!arr) {
        arr = [];
        groups.set(pq.groupKey, arr);
      }
      arr.push(pq);
    }
    const leadByGroupKey = new Map();
    for (const [gKey, members] of groups.entries()) {
      if (members.length < 2) continue;
      leadByGroupKey.set(gKey, members[0]);
    }
    return leadByGroupKey;
  }

  function buildSupplementedStemAndKey(bundle, pq, cleanStem, leadPq) {
    const baseSharedKey = `cj:${bundle.examId}:${pq.questionId || pq.no}`;
    if (!leadPq || leadPq === pq) {
      return { stemHtml: cleanStem, sharedKey: baseSharedKey, supplemented: false };
    }
    const cleanLeadStem = sanitizeHtml(leadPq.stemHtml, bundle.imageMap);
    if (!hasRealQuestionContent(cleanLeadStem, []) || richContains(cleanStem, cleanLeadStem)) {
      return { stemHtml: cleanStem, sharedKey: baseSharedKey, supplemented: false };
    }
    const labelText = `关联公共题干（原第${leadPq.no}题）`;
    const combinedHtml = `<div class="mb-shared-stem-box"><div class="mb-shared-stem-label">${escapeHtml(labelText)}</div>${cleanLeadStem}</div>${cleanStem}`;
    const leadId = leadPq.questionId || leadPq.no;
    return {
      stemHtml: combinedHtml,
      sharedKey: `${baseSharedKey}:with-lead:${leadId}`,
      supplemented: true
    };
  }

  function collectStudentMistakesAcrossBundles(rosterStudent, bundles) {
    const items = [];
    let seq = 1;
    for (const bundle of bundles) {
      const st = findStudentInBundle(bundle, rosterStudent);
      if (!st || st.absent) continue;
      const leadByGroupKey = buildBundleGroupLeadMap(bundle);
      const pickedEntries = [];
      const pickedPqSet = new Set();
      bundle.questions.forEach((pq, idx) => {
        const qKey = makePaperQuestionKey(bundle.examId, pq, idx);
        if (state.chenji.excludedQuestionKeys.has(qKey)) return;
        const info = st.perQ[idx];
        if (!info) return;
        const pick = info.status === 'w'
          || (state.chenji.includePartial && info.status === 'p')
          || (state.chenji.includeBlank && info.status === 'b');
        if (!pick) return;
        const cleanStem = sanitizeHtml(pq.stemHtml, bundle.imageMap);
        const cleanOptions = filterImportedOptions(pq.options, cleanStem, bundle.imageMap);
        if (!hasRealQuestionContent(cleanStem, cleanOptions)) return;
        pickedEntries.push({ pq, info, cleanStem, cleanOptions });
        pickedPqSet.add(pq);
      });

      const supplementedGroups = new Set();
      for (const { pq, info, cleanStem, cleanOptions } of pickedEntries) {
        const leadPq = pq.groupKey ? leadByGroupKey.get(pq.groupKey) : null;
        const shouldSupplement = Boolean(
          leadPq && leadPq !== pq && !pickedPqSet.has(leadPq) && !supplementedGroups.has(pq.groupKey)
        );
        const resolved = shouldSupplement
          ? buildSupplementedStemAndKey(bundle, pq, cleanStem, leadPq)
          : { stemHtml: cleanStem, sharedKey: `cj:${bundle.examId}:${pq.questionId || pq.no}`, supplemented: false };
        if (resolved.supplemented && pq.groupKey) {
          supplementedGroups.add(pq.groupKey);
        }
        const seqNo = seq++;
        items.push(makeQuestion({
          sharedKey: resolved.sharedKey,
          origNo: pq.no,
          groupKey: pq.groupKey || '',
          groupLabel: pq.groupLabel || '',
          originalIndex: seqNo,
          no: String(seqNo),
          source: `${bundle.examName} 原第${pq.no}题 · 得分率 ${pq.classRate ? pq.classRate + '%' : '-'}`,
          stemHtml: resolved.stemHtml,
          options: cleanOptions,
          answer: sanitizeHtml(pq.answer, bundle.imageMap),
          analysisHtml: sanitizeHtml(pq.analysisHtml, bundle.imageMap),
          classRate: pq.classRate,
          studentResult: info.text,
          isWrong: true,
          examPaperW: bundle.paperWidthPx || 0
        }));
      }
    }
    return items;
  }

  function renderChenjiStudentList() {
    const listEl = el('mbStudentList');
    if (!listEl) return;
    const q = state.chenji.studentQuery;
    const filtered = state.chenji.rosterStudents.filter(s =>
      !q || s.name.toLowerCase().includes(q) || String(s.code || '').toLowerCase().includes(q)
    );

    listEl.innerHTML = filtered.map(s => {
      const checked = state.chenji.checkedStudentKeys.has(s.key);
      const active = state.chenji.activeStudentKey === s.key;
      const meta = [s.code ? `学号 ${s.code}` : '', s.latestScore ? `最近 ${s.latestScore}分` : ''].filter(Boolean).join(' · ');
      return `
        <div class="mb-student-item${active ? ' is-active' : ''}" data-student-key="${escapeHtml(s.key)}">
          <input type="checkbox" data-check-key="${escapeHtml(s.key)}" ${checked ? 'checked' : ''}>
          <span class="mb-student-name">${escapeHtml(s.name)}</span>
          <span class="mb-student-meta">${escapeHtml(meta || '点击生成')}</span>
        </div>
      `;
    }).join('') || '<p class="class-help" style="margin:0.4rem 0">未找到匹配的学生</p>';

    listEl.querySelectorAll('.mb-student-item').forEach(row => {
      row.addEventListener('click', e => {
        if (e.target.matches('input[type="checkbox"]')) {
          const key = e.target.dataset.checkKey;
          if (e.target.checked) state.chenji.checkedStudentKeys.add(key);
          else state.chenji.checkedStudentKeys.delete(key);
          updateBatchBtn();
          return;
        }
        generateForSingleStudent(row.dataset.studentKey);
      });
    });
    updateBatchBtn();
  }

  function updateBatchBtn() {
    const btn = el('mbBatchBuildBtn');
    if (!btn) return;
    const sCount = state.chenji.checkedStudentKeys.size;
    const eCount = getCheckedExams().length;
    btn.hidden = sCount < 1 || eCount < 1;
    btn.textContent = sCount === 1
      ? `生成该生 (${eCount}场)`
      : `批量生成 (${sCount}人 × ${eCount}场)`;
  }

  function checkHasSelectedQuestionsBeforeGenerate() {
    const stats = getQuestionFilterStats();
    if (!stats.anyLoading && stats.total > 0 && stats.selected === 0) {
      notify('请至少勾选 1 道题号后再生成错题集', 'error');
      return false;
    }
    return true;
  }

  function questionFilterNoteText() {
    const stats = getQuestionFilterStats();
    if (stats.total > 0 && stats.selected < stats.total) {
      return `（按已选 ${stats.selected}/${stats.total} 道题号筛选）`;
    }
    return '';
  }

  async function generateForSingleStudent(studentKey) {
    if (state.chenji.loading) return;
    if (!checkHasSelectedQuestionsBeforeGenerate()) return;
    const rosterStudent = state.chenji.rosterStudents.find(s => s.key === studentKey);
    if (!rosterStudent) return;
    state.chenji.loading = true;
    state.chenji.activeStudentKey = studentKey;
    renderChenjiStudentList();
    try {
      const bundles = await ensureCheckedExamsLoaded();
      if (!bundles.length) return;
      if (!checkHasSelectedQuestionsBeforeGenerate()) return;
      const items = collectStudentMistakesAcrossBundles(rosterStudent, bundles);
      state.batchDocs = null;
      state.questions = items;
      const examSummary = bundles.length === 1
        ? bundles[0].examName
        : `近 ${bundles.length} 场考试（${bundles.map(b => b.examName).join('、')}）`;
      state.title = `${state.chenji.selectedClassName} · ${rosterStudent.name} ${state.chenji.selectedSubjectName}错题集`;
      state.subtitle = `范围：${examSummary}  |  学号：${rosterStudent.code || '-'}  |  共 ${items.length} 题  |  日期：${todayStr()}`;
      el('mbDocTitle').value = state.title;
      el('mbDocSubtitle').value = state.subtitle;
      const filterNote = questionFilterNoteText();
      setChenjiStatus(`已生成「${rosterStudent.name}」在 ${bundles.length} 场考试中的 ${items.length} 道错题${filterNote}。`);
      notify(items.length ? `已汇总「${rosterStudent.name}」${bundles.length} 场考试共 ${items.length} 道错题${filterNote}` : `「${rosterStudent.name}」在所选考试与题号中没有符合条件的错题`, items.length ? 'success' : 'info');
      renderAll();
    } catch (err) {
      setChenjiStatus(err?.message || '拉取错题失败', true);
      notify(err?.message || '拉取错题失败', 'error');
    } finally {
      state.chenji.loading = false;
    }
  }

  async function buildBatchStudentDocs() {
    if (state.chenji.loading) return;
    if (!checkHasSelectedQuestionsBeforeGenerate()) return;
    const selectedStudents = state.chenji.rosterStudents.filter(s => state.chenji.checkedStudentKeys.has(s.key));
    if (!selectedStudents.length) {
      notify('请先勾选至少 1 名学生', 'error');
      return;
    }
    if (selectedStudents.length === 1) {
      return generateForSingleStudent(selectedStudents[0].key);
    }
    state.chenji.loading = true;
    const btn = el('mbBatchBuildBtn');
    if (btn) btn.disabled = true;
    try {
      const bundles = await ensureCheckedExamsLoaded();
      if (!bundles.length) return;
      if (!checkHasSelectedQuestionsBeforeGenerate()) return;
      const examSummary = bundles.length === 1
        ? bundles[0].examName
        : `${bundles.length} 场考试汇总`;
      const docs = [];
      showBusyOverlay(`正在为 ${selectedStudents.length} 名学生生成错题集…`, '收集错题与读取图片尺寸…', 2);
      await yieldFrame();
      for (let i = 0; i < selectedStudents.length; i++) {
        const rosterStudent = selectedStudents[i];
        const items = collectStudentMistakesAcrossBundles(rosterStudent, bundles);
        if (!items.length) continue;
        docs.push({
          studentName: rosterStudent.name,
          studentCode: rosterStudent.code || '',
          title: `${state.chenji.selectedClassName} · ${rosterStudent.name} ${state.chenji.selectedSubjectName}错题集`,
          subtitle: `范围：${examSummary}  |  学号：${rosterStudent.code || '-'}  |  错题：${items.length} 道  |  日期：${todayStr()}`,
          questions: items
        });
      }
      if (!docs.length) {
        notify('所选学生在所选考试与题号中均无符合条件的错题', 'info');
        return;
      }
      await ensureAllImageDimensionsLoaded(docs);
      await prewarmCroppedImagesForDocs(docs);
      if (state.chenji.batchAutoPack) {
        await ensureOverflowingTallImagesSplit(docs);
      }
      const measureCache = createBatchMeasureCache();
      let lastYieldAt = performance.now();
      for (let i = 0; i < docs.length; i++) {
        const doc = docs[i];
        if (state.chenji.batchAutoPack && doc.questions.length >= 2) {
          const pre = paginateDocument(doc, measureCache);
          doc.questions = computeCompactPackedOrder(doc, pre);
        }
        if (performance.now() - lastYieldAt >= 28 || i === docs.length - 1) {
          const pct = Math.round(((i + 1) / docs.length) * 100);
          showBusyOverlay(`正在为 ${docs.length} 名学生排版…`, `${i + 1} / ${docs.length} · ${doc.studentName}`, pct);
          await yieldFrame();
          lastYieldAt = performance.now();
        }
      }
      state.batchDocs = docs;
      state.batchIndex = 0;
      loadActiveBatchDocIntoEditor();
      updateBatchSummaryStats(measureCache);
      renderAll();
      const filterNote = questionFilterNoteText();
      setChenjiStatus(`已批量生成 ${docs.length} 名学生 × ${bundles.length} 场考试${filterNote}！可在上方一键调整全员页面紧凑度，或一键下载全部学生独立 PDF 压缩包。`);
      notify(`已生成 ${docs.length} 名学生错题集${filterNote}，可一键调全员紧凑度或打包下载全部 PDF！`, 'success');
    } catch (err) {
      setChenjiStatus(err?.message || '批量生成失败', true);
      notify(err?.message || '批量生成失败', 'error');
    } finally {
      hideBusyOverlay();
      state.chenji.loading = false;
      if (btn) btn.disabled = false;
    }
  }

  async function applyClassHighErrorFilter() {
    if (state.chenji.loading) return;
    if (!checkHasSelectedQuestionsBeforeGenerate()) return;
    state.chenji.loading = true;
    try {
      const bundles = await ensureCheckedExamsLoaded();
      if (!bundles.length) return;
      if (!checkHasSelectedQuestionsBeforeGenerate()) return;
      const threshold = state.chenji.rateThreshold;
      const items = [];
      let seq = 1;
      for (const bundle of bundles) {
        const leadByGroupKey = buildBundleGroupLeadMap(bundle);
        const pickedEntries = [];
        const pickedPqSet = new Set();
        bundle.questions.forEach((pq, idx) => {
          const qKey = makePaperQuestionKey(bundle.examId, pq, idx);
          if (state.chenji.excludedQuestionKeys.has(qKey)) return;
          const rateNum = Number.parseFloat(pq.classRate);
          if (Number.isFinite(rateNum) && rateNum >= threshold && threshold < 100) return;
          const cleanStem = sanitizeHtml(pq.stemHtml, bundle.imageMap);
          const cleanOptions = filterImportedOptions(pq.options, cleanStem, bundle.imageMap);
          if (!hasRealQuestionContent(cleanStem, cleanOptions)) return;
          pickedEntries.push({ pq, rateNum, cleanStem, cleanOptions });
          pickedPqSet.add(pq);
        });

        const supplementedGroups = new Set();
        for (const { pq, rateNum, cleanStem, cleanOptions } of pickedEntries) {
          const leadPq = pq.groupKey ? leadByGroupKey.get(pq.groupKey) : null;
          const shouldSupplement = Boolean(
            leadPq && leadPq !== pq && !pickedPqSet.has(leadPq) && !supplementedGroups.has(pq.groupKey)
          );
          const resolved = shouldSupplement
            ? buildSupplementedStemAndKey(bundle, pq, cleanStem, leadPq)
            : { stemHtml: cleanStem, sharedKey: `cj:${bundle.examId}:${pq.questionId || pq.no}`, supplemented: false };
          if (resolved.supplemented && pq.groupKey) {
            supplementedGroups.add(pq.groupKey);
          }
          const seqNo = seq++;
          items.push(makeQuestion({
            sharedKey: resolved.sharedKey,
            origNo: pq.no,
            groupKey: pq.groupKey || '',
            groupLabel: pq.groupLabel || '',
            originalIndex: seqNo,
            no: String(seqNo),
            source: `${bundle.examName} 原第${pq.no}题 · 班级得分率 ${pq.classRate ? pq.classRate + '%' : '-'}`,
            stemHtml: resolved.stemHtml,
            options: cleanOptions,
            answer: sanitizeHtml(pq.answer, bundle.imageMap),
            analysisHtml: sanitizeHtml(pq.analysisHtml, bundle.imageMap),
            classRate: pq.classRate,
            studentResult: pq.classRate ? `班级得分率 ${pq.classRate}%` : '',
            isWrong: Number.isFinite(rateNum) && rateNum < 60,
            examPaperW: bundle.paperWidthPx || 0
          }));
        }
      }
      state.batchDocs = null;
      state.questions = items;
      const examSummary = bundles.length === 1 ? bundles[0].examName : `近 ${bundles.length} 场考试`;
      state.title = `${state.chenji.selectedClassName} ${state.chenji.selectedSubjectName}高频错题集`;
      state.subtitle = `来源：${examSummary}  |  筛选：班级得分率 < ${threshold}%  |  共 ${items.length} 题  |  日期：${todayStr()}`;
      el('mbDocTitle').value = state.title;
      el('mbDocSubtitle').value = state.subtitle;
      const filterNote = questionFilterNoteText();
      setChenjiStatus(`已汇总 ${bundles.length} 场考试中得分率 < ${threshold}% 的 ${items.length} 道高频错题${filterNote}。`);
      notify(items.length ? `已筛选出 ${items.length} 道高频错题${filterNote}` : '所选考试与题号下暂无符合得分率条件的高频错题', items.length ? 'success' : 'info');
      renderAll();
    } catch (err) {
      setChenjiStatus(err?.message || '拉取班级高频错题失败', true);
      notify(err?.message || '拉取班级高频错题失败', 'error');
    } finally {
      state.chenji.loading = false;
    }
  }

  // =========================================================================
  // 手动添加 / 编辑题目（支持 Ctrl+V 粘贴截图）
  // =========================================================================
  function openQuestionModal(questionId) {
    state.editingQuestionId = questionId;
    state.draftImages = [];
    const existing = questionId ? state.questions.find(q => q.id === questionId) : null;
    el('mbQuestionModalTitle').textContent = existing ? '编辑题目' : '手动添加错题';
    el('mbQNoInput').value = existing ? existing.no : String(state.questions.length + 1);
    el('mbQSourceInput').value = existing ? existing.source : '';
    el('mbQStemInput').value = existing ? stripText(existing.stemHtml) : '';
    if (existing) {
      const div = document.createElement('div');
      div.innerHTML = existing.stemHtml;
      div.querySelectorAll('img').forEach((img, idx) => {
        if (existing.deletedImages?.[idx]) return;
        const src = img.getAttribute('src') || img.src || '';
        if (!src) return;
        const crop = normalizeCropRect(existing.imageCrops?.[idx]);
        const cached = crop ? croppedImageCache.get(getCropCacheKey(src, crop)) : null;
        state.draftImages.push(cached || src);
      });
    }
    el('mbQOptionsInput').value = existing
      ? existing.options.map(o => `${o.title}. ${stripText(o.html)}`).join('\n')
      : '';
    el('mbQAnswerInput').value = existing ? stripText(existing.answer) : '';
    el('mbQAnalysisInput').value = existing ? stripText(existing.analysisHtml) : '';
    el('mbQSpaceInput').value = existing && existing.spacePx !== null ? String(existing.spacePx) : '';
    renderDraftThumbs();
    el('mbQuestionModal').hidden = false;
    el('mbQStemInput').focus();
  }

  function handleImageFiles(files) {
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          state.draftImages.push(reader.result);
          renderDraftThumbs();
        }
      };
      reader.readAsDataURL(file);
    }
  }

  function renderDraftThumbs() {
    const box = el('mbPasteThumbs');
    if (!box) return;
    box.innerHTML = state.draftImages.map((src, i) => `
      <div class="mb-paste-thumb">
        <img src="${src}" alt="题目配图">
        <button type="button" data-rm-img="${i}" aria-label="移除图片">×</button>
      </div>
    `).join('');
    box.querySelectorAll('button[data-rm-img]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.draftImages.splice(Number(btn.dataset.rmImg), 1);
        renderDraftThumbs();
      });
    });
  }

  function saveQuestionFromModal(e) {
    e.preventDefault();
    const no = el('mbQNoInput').value.trim() || String(state.questions.length + 1);
    const source = el('mbQSourceInput').value.trim();
    const rawStem = el('mbQStemInput').value.trim();
    if (!rawStem && !state.draftImages.length) {
      notify('请输入题干文字或粘贴题目截图', 'error');
      return;
    }
    const stemParts = [];
    if (rawStem) {
      stemParts.push(`<p>${escapeHtml(rawStem).replace(/\n/g, '<br>')}</p>`);
    }
    for (const src of state.draftImages) {
      stemParts.push(`<div><img src="${src}" alt="题目配图"></div>`);
    }
    const options = el('mbQOptionsInput').value
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .map((line, i) => {
        const m = line.match(/^([A-H])[\.\、\s:：]+(.*)$/i);
        return {
          title: m ? m[1].toUpperCase() : String.fromCharCode(65 + i),
          html: escapeHtml(m ? m[2].trim() : line)
        };
      });
    const answer = escapeHtml(el('mbQAnswerInput').value.trim());
    const analysisHtml = escapeHtml(el('mbQAnalysisInput').value.trim()).replace(/\n/g, '<br>');
    const spaceRaw = el('mbQSpaceInput').value;
    const spacePx = spaceRaw === '' ? null : Number(spaceRaw);

    if (state.editingQuestionId) {
      const target = state.questions.find(q => q.id === state.editingQuestionId);
      if (target) {
        target.no = no;
        target.source = source;
        target.stemHtml = stemParts.join('');
        target.options = options;
        target.answer = answer;
        target.analysisHtml = analysisHtml;
        target.spacePx = spacePx;
        target.imageCrops = {};
        target.imageSplits = {};
        target.splitAcrossCols = false;
        target.deletedImages = {};
        target._contentEdited = true;
        recordAndSyncSharedOverride(target);
      }
      notify('题目已更新', 'success');
    } else {
      state.questions.push(makeQuestion({
        no, source, stemHtml: stemParts.join(''), options, answer, analysisHtml, spacePx
      }));
      notify('已添加到错题集', 'success');
    }
    syncActiveBatchDoc();
    el('mbQuestionModal').hidden = true;
    renderAll();
  }

  // =========================================================================
  // 演示示例错题（含短选择、配图几何、长解答题，便于直观体验 A4 排版优化）
  // =========================================================================
  function loadDemoQuestions() {
    const svgToImg = (svgStr, alt) => {
      const dataUrl = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svgStr)))}`;
      return `<img src="${dataUrl}" alt="${escapeHtml(alt)}">`;
    };
    const geoSvg = svgToImg(`<svg viewBox="0 0 180 110" width="360" height="220" xmlns="http://www.w3.org/2000/svg"><rect width="180" height="110" fill="#ffffff"/><polygon points="20,95 160,95 95,18" fill="none" stroke="#111827" stroke-width="1.8"/><line x1="95" y1="18" x2="95" y2="95" stroke="#374151" stroke-width="1.2" stroke-dasharray="4 3"/><rect x="95" y="85" width="10" height="10" fill="none" stroke="#374151" stroke-width="1"/><text x="10" y="102" font-size="12" fill="#111">B</text><text x="163" y="102" font-size="12" fill="#111">C</text><text x="91" y="13" font-size="12" fill="#111">A</text><text x="91" y="108" font-size="12" fill="#111">D</text></svg>`, '几何示意图');
    const circuitSvg = svgToImg(`<svg viewBox="0 0 210 100" width="420" height="200" xmlns="http://www.w3.org/2000/svg"><rect width="210" height="100" fill="#ffffff"/><rect x="20" y="20" width="170" height="62" fill="none" stroke="#111827" stroke-width="1.6"/><rect x="52" y="12" width="38" height="16" fill="#fff" stroke="#111827" stroke-width="1.6"/><text x="64" y="24" font-size="11" fill="#111">R1</text><rect x="122" y="12" width="38" height="16" fill="#fff" stroke="#111827" stroke-width="1.6"/><text x="134" y="24" font-size="11" fill="#111">R2</text><circle cx="105" cy="82" r="10" fill="#fff" stroke="#111827" stroke-width="1.6"/><text x="101" y="86" font-size="11" fill="#111">A</text></svg>`, '电路示意图');

    state.batchDocs = null;
    state.title = '九年级（3）班 · 示例学生 理科综合错题集';
    state.subtitle = `来源：期中诊断测试  |  日期：${todayStr()}`;
    el('mbDocTitle').value = state.title;
    el('mbDocSubtitle').value = state.subtitle;

    state.questions = [
      makeQuestion({
        originalIndex: 1, no: '1', source: '期中测试 · 得分率 52%', studentResult: '作答: B',
        stemHtml: '<p>已知关于 x 的一元二次方程 x<sup>2</sup> - 4x + k = 0 有两个不相等的实数根，则实数 k 的取值范围是（　）</p>',
        options: [{ title: 'A', html: 'k &lt; 4' }, { title: 'B', html: 'k ≤ 4' }, { title: 'C', html: 'k &gt; 4' }, { title: 'D', html: 'k ≥ 4' }],
        answer: 'A', analysisHtml: '判别式 Δ = (-4)² - 4k = 16 - 4k &gt; 0，解得 k &lt; 4。'
      }),
      makeQuestion({
        originalIndex: 2, no: '2', source: '期中测试 · 得分率 46%', studentResult: '作答: C',
        stemHtml: '<p>将抛物线 y = 2x<sup>2</sup> 向左平移 1 个单位，再向下平移 3 个单位后，所得抛物线的解析式为（　）</p>',
        options: [
          { title: 'A', html: 'y = 2(x + 1)<sup>2</sup> - 3' },
          { title: 'B', html: 'y = 2(x - 1)<sup>2</sup> - 3' },
          { title: 'C', html: 'y = 2(x + 1)<sup>2</sup> + 3' },
          { title: 'D', html: 'y = 2(x - 1)<sup>2</sup> + 3' }
        ],
        answer: 'A', analysisHtml: '遵循“左加右减，上加下减”规律。'
      }),
      makeQuestion({
        originalIndex: 3, no: '3', source: '期中测试 · 得分率 38%', studentResult: '得分: 2/8',
        stemHtml: `<p>如图，在 △ABC 中，AD ⊥ BC 于点 D，已知 AB = 13，AC = 15，BC = 14。</p><div>${geoSvg}</div><p>(1) 求高 AD 的长度；(2) 求 △ABC 的面积及边 AB 上的高。</p>`,
        options: [],
        answer: '(1) AD = 12；(2) S = 84，AB 边上的高为 168/13',
        analysisHtml: '设 BD = x，则 CD = 14 - x，由勾股定理 13² - x² = 15² - (14 - x)²，解得 x = 5，故 AD = 12。',
        spacePx: 56
      }),
      makeQuestion({
        originalIndex: 4, no: '4', source: '期中测试 · 得分率 58%', studentResult: '作答: A',
        stemHtml: '<p>若反比例函数 y = (m - 2)/x 的图像在第二、四象限，则 m 的取值范围是（　）</p>',
        options: [{ title: 'A', html: 'm &gt; 2' }, { title: 'B', html: 'm &lt; 2' }, { title: 'C', html: 'm ≥ 2' }, { title: 'D', html: 'm ≠ 2' }],
        answer: 'B', analysisHtml: '图像位于二、四象限等价于比例系数 m - 2 &lt; 0，即 m &lt; 2。'
      }),
      makeQuestion({
        originalIndex: 5, no: '5', source: '期中测试 · 得分率 41%', studentResult: '得分: 3/10',
        stemHtml: `<p>如图所示串联电路中，电源电压恒为 12V，定值电阻 R<sub>1</sub> = 10Ω，闭合开关后电流表示数为 0.4A。</p><div>${circuitSvg}</div><p>(1) 求电阻 R<sub>2</sub> 的阻值；(2) 求通电 1 分钟内 R<sub>1</sub> 产生的热量；(3) 若将 R<sub>1</sub> 与 R<sub>2</sub> 改为并联接入同一电源，求干路总电流。</p>`,
        options: [],
        answer: '(1) 20Ω；(2) 96J；(3) 1.8A',
        analysisHtml: '总电阻 R = U/I = 30Ω，故 R₂ = 20Ω；Q₁ = I²R₁t = 0.16 × 10 × 60 = 96J。',
        spacePx: 68
      }),
      makeQuestion({
        originalIndex: 6, no: '6', source: '期中测试 · 得分率 55%', studentResult: '未作答',
        stemHtml: '<p>已知 sin α = 3/5，且 α 为锐角，则 cos α = ______，tan α = ______。</p>',
        options: [],
        answer: 'cos α = 4/5，tan α = 3/4',
        analysisHtml: '由 sin²α + cos²α = 1 且 α 为锐角得 cos α = 4/5。',
        spacePx: 20
      }),
      makeQuestion({
        originalIndex: 7, no: '7', source: '期中测试 · 得分率 49%', studentResult: '作答: D',
        stemHtml: '<p>从标有 1、2、3、4 的四张卡片中随机抽取两张，抽到的两张卡片数字之和为奇数的概率是（　）</p>',
        options: [{ title: 'A', html: '1/3' }, { title: 'B', html: '1/2' }, { title: 'C', html: '2/3' }, { title: 'D', html: '3/4' }],
        answer: 'C', analysisHtml: '共 6 种组合，其中一奇一偶有 2×2 = 4 种，概率为 4/6 = 2/3。'
      }),
      makeQuestion({
        originalIndex: 8, no: '8', source: '期中测试 · 得分率 35%', studentResult: '得分: 0/8',
        stemHtml: '<p>某商场销售一种进价为 40 元/件的商品，当售价为 60 元/件时，每周可卖出 200 件。市场调查表明：售价每降低 1 元，每周可多卖出 20 件。设降价 x 元（x &gt; 0），每周销售利润为 W 元。</p><p>(1) 写出 W 关于 x 的函数关系式；(2) 当售价定为多少元时，每周利润最大？最大利润是多少？</p>',
        options: [],
        answer: '(1) W = -20x² + 200x + 4000；(2) 售价 55 元时利润最大，为 4500 元',
        analysisHtml: 'W = (20 - x)(200 + 20x) = -20(x - 5)² + 4500，当 x = 5 即售价 55 元时取最大值 4500 元。',
        spacePx: 60
      })
    ];
    renderAll();
    notify('已载入 8 道示例错题，可体验双栏排版、拖拽调序与智能紧凑重排！', 'success');
  }

  // =========================================================================
  // 题目块 DOM 构建（用于离屏测量与真实 A4 渲染）
  // =========================================================================
  function decideOptionCols(options, isTwoColPage) {
    if (!state.layout.autoOptionGrid || !options.length) return 1;
    const hasImg = options.some(o => /<(img|svg|table)\b/i.test(o.html));
    if (hasImg) return options.length >= 2 ? 2 : 1;
    const maxLen = Math.max(...options.map(o => stripText(o.html).length));
    if (options.length === 4 && maxLen <= (isTwoColPage ? 8 : 14)) return 4;
    if (maxLen <= (isTwoColPage ? 16 : 32)) return 2;
    return 1;
  }

  function clampNum(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function parseDataUrlDimensions(src) {
    if (typeof src !== 'string' || !src.startsWith('data:image/')) return null;
    const comma = src.indexOf(',');
    if (comma === -1) return null;
    const header = src.slice(0, comma);
    if (header.includes('svg+xml')) {
      try {
        const body = src.slice(comma + 1);
        const svgText = header.includes(';base64')
          ? decodeURIComponent(escape(atob(body.replace(/\s+/g, ''))))
          : decodeURIComponent(body);
        const wMatch = svgText.match(/\bwidth\s*=\s*["']\s*([\d.]+)/i);
        const hMatch = svgText.match(/\bheight\s*=\s*["']\s*([\d.]+)/i);
        if (wMatch && hMatch) {
          const w = Math.round(Number(wMatch[1]));
          const h = Math.round(Number(hMatch[1]));
          if (w > 0 && h > 0) return { w, h };
        }
        const vbMatch = svgText.match(/\bviewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)/i);
        if (vbMatch) {
          const w = Math.round(Number(vbMatch[1]));
          const h = Math.round(Number(vbMatch[2]));
          if (w > 0 && h > 0) return { w, h };
        }
      } catch {}
      return null;
    }
    if (!header.includes(';base64')) return null;
    const decodeSlice = maxB64Chars => {
      const raw = maxB64Chars > 0 ? src.slice(comma + 1, comma + 1 + maxB64Chars) : src.slice(comma + 1);
      const clean = raw.replace(/\s+/g, '');
      const usableLen = clean.length - (clean.length % 4);
      if (usableLen < 16) return '';
      return atob(clean.slice(0, usableLen));
    };
    const parseBinaryDim = bin => {
      const len = bin.length;
      if (len < 24) return null;
      const u8 = i => bin.charCodeAt(i) & 0xff;
      const u16be = i => (u8(i) << 8) | u8(i + 1);
      const u16le = i => u8(i) | (u8(i + 1) << 8);
      const u32be = i => ((u8(i) * 0x1000000) + ((u8(i + 1) << 16) | (u8(i + 2) << 8) | u8(i + 3)));
      const u32le = i => (u8(i) | (u8(i + 1) << 8) | (u8(i + 2) << 16) | (u8(i + 3) * 0x1000000));
      const i32le = i => (u8(i) | (u8(i + 1) << 8) | (u8(i + 2) << 16) | (u8(i + 3) << 24));

      // PNG
      if (u8(0) === 0x89 && u8(1) === 0x50 && u8(2) === 0x4E && u8(3) === 0x47) {
        const w = u32be(16);
        const h = u32be(20);
        return w > 0 && h > 0 ? { w, h } : null;
      }
      // GIF
      if (u8(0) === 0x47 && u8(1) === 0x49 && u8(2) === 0x46 && u8(3) === 0x38) {
        const w = u16le(6);
        const h = u16le(8);
        return w > 0 && h > 0 ? { w, h } : null;
      }
      // BMP
      if (u8(0) === 0x42 && u8(1) === 0x4D && len >= 26) {
        const w = i32le(18);
        const h = Math.abs(i32le(22));
        return w > 0 && h > 0 ? { w, h } : null;
      }
      // WebP (RIFF....WEBP: VP8X / VP8L / VP8 )
      if (u8(0) === 0x52 && u8(1) === 0x49 && u8(2) === 0x46 && u8(3) === 0x46
        && u8(8) === 0x57 && u8(9) === 0x45 && u8(10) === 0x42 && u8(11) === 0x50 && len >= 30) {
        const chunk = bin.slice(12, 16);
        if (chunk === 'VP8X') {
          const w = 1 + (u8(24) | (u8(25) << 8) | (u8(26) << 16));
          const h = 1 + (u8(27) | (u8(28) << 8) | (u8(29) << 16));
          return w > 0 && h > 0 ? { w, h } : null;
        }
        if (chunk === 'VP8L' && u8(20) === 0x2F) {
          const bits = u32le(21);
          const w = 1 + (bits & 0x3FFF);
          const h = 1 + ((bits >>> 14) & 0x3FFF);
          return w > 0 && h > 0 ? { w, h } : null;
        }
        if (chunk === 'VP8 ' && u8(23) === 0x9D && u8(24) === 0x01 && u8(25) === 0x2A) {
          const w = u16le(26) & 0x3FFF;
          const h = u16le(28) & 0x3FFF;
          return w > 0 && h > 0 ? { w, h } : null;
        }
      }
      // JPEG
      if (u8(0) === 0xFF && u8(1) === 0xD8) {
        let off = 2;
        while (off + 9 < len) {
          if (u8(off) !== 0xFF) { off++; continue; }
          let marker = u8(off + 1);
          while (marker === 0xFF && off + 2 < len) {
            off++;
            marker = u8(off + 1);
          }
          if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {
            off += 2;
            continue;
          }
          if (marker === 0xD9 || marker === 0xDA) break;
          const segLen = u16be(off + 2);
          if (segLen < 2) break;
          if ((marker >= 0xC0 && marker <= 0xC3) || (marker >= 0xC5 && marker <= 0xC7)
            || (marker >= 0xC9 && marker <= 0xCB) || (marker >= 0xCD && marker <= 0xCF)) {
            const h = u16be(off + 5);
            const w = u16be(off + 7);
            return w > 0 && h > 0 ? { w, h } : null;
          }
          off += 2 + segLen;
        }
      }
      return null;
    };
    try {
      const fastBin = decodeSlice(65536);
      const dim = parseBinaryDim(fastBin);
      if (dim) return dim;
      // 含超大 EXIF/ICC 元数据的 JPEG 可能需要读取更靠后的 SOF 帧头
      if (fastBin.length >= 2 && (fastBin.charCodeAt(0) & 0xff) === 0xFF && (fastBin.charCodeAt(1) & 0xff) === 0xD8
        && src.length - comma > 65536) {
        const widerBin = decodeSlice(393216);
        return parseBinaryDim(widerBin);
      }
    } catch {}
    return null;
  }

  async function ensureAllImageDimensionsLoaded(docs) {
    const unknownSrcs = new Set();
    const imgTagRe = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))[^>]*>/gi;
    const scanHtml = html => {
      if (!html || !html.includes('<img')) return;
      imgTagRe.lastIndex = 0;
      let m;
      while ((m = imgTagRe.exec(html))) {
        const raw = (m[1] ?? m[2] ?? m[3] ?? '').replace(/&amp;/gi, '&').trim();
        if (!raw || unknownSrcs.has(raw)) continue;
        if (!getImageDimensions(raw)) unknownSrcs.add(raw);
      }
    };
    for (const doc of Array.isArray(docs) ? docs : []) {
      for (const q of doc?.questions || []) {
        scanHtml(q.stemHtml);
        if (Array.isArray(q.options)) {
          for (const opt of q.options) scanHtml(opt?.html);
        }
        scanHtml(q.answer);
        scanHtml(q.analysisHtml);
      }
    }
    if (!unknownSrcs.size) return;
    await Promise.all(Array.from(unknownSrcs).map(src =>
      loadImageElementAsync(src).then(imgEl => {
        if (imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
          imageDimCache.set(src, { w: imgEl.naturalWidth, h: imgEl.naturalHeight });
        }
      }).catch(() => {})
    ));
  }

  function getImageDimensions(src) {
    if (!src) return null;
    const cached = imageDimCache.get(src);
    if (cached) return cached;
    const parsed = parseDataUrlDimensions(src);
    if (parsed) {
      imageDimCache.set(src, parsed);
      return parsed;
    }
    return null;
  }

  function computeRobustPaperWidth(widths) {
    const valid = widths.filter(w => Number.isFinite(w) && w >= 320).sort((a, b) => a - b);
    const n = valid.length;
    if (!n) return 0;
    if (n <= 3) return valid[n - 1];
    // 以 85% 分位（且至少排除最极端 1 张图）作为主流满栏宽度锚点，剔除超过锚点 1.25 倍的个别超宽离群图：
    // 正常满宽题铺满栏宽、短题保持与正常题一致的字体比例、个别超宽离群图仅自身缩回栏宽而不连累其他题
    const anchorIdx = Math.min(n - 2, Math.floor(n * 0.85));
    const anchor = valid[anchorIdx];
    const normal = valid.filter(w => w <= anchor * 1.25);
    const pool = normal.length ? normal : valid;
    return pool[Math.min(pool.length - 1, Math.floor((pool.length - 1) * 0.9))];
  }

  function computeDocFallbackPaperWidth(doc) {
    const widths = [];
    for (const q of doc?.questions || []) {
      if (Number(q?.examPaperW) > 0) continue;
      const w = getQuestionMaxImageWidth(q);
      if (w >= 320) widths.push(w);
    }
    return computeRobustPaperWidth(widths);
  }

  function resolveUnifiedRefOrigWidth(qMaxW, safeColW, q, docPaperW = 0) {
    const paperW = Number(q?.examPaperW) || Number(docPaperW) || 0;
    if (paperW > 0) return Math.max(qMaxW, paperW);
    return Math.max(qMaxW, Math.round(safeColW * 0.45));
  }

  function detectExamPaperWidth(paperQuestions, imageMap) {
    const wideWidths = [];
    const imgTagRe = /<img\b[^>]*>/gi;
    const srcAttrRe = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
    const scanHtml = html => {
      let m;
      imgTagRe.lastIndex = 0;
      while ((m = imgTagRe.exec(String(html || '')))) {
        const tag = m[0];
        if (/\btex\s*=/i.test(tag) || /\bdata-mb-is-formula\s*=\s*["']?1/i.test(tag)) continue;
        const sm = srcAttrRe.exec(tag);
        if (!sm) continue;
        const rawSrc = (sm[1] ?? sm[2] ?? sm[3] ?? '').replace(/&amp;/gi, '&').trim();
        const finalSrc = (imageMap && imageMap[rawSrc]) || rawSrc;
        const dim = getImageDimensions(finalSrc);
        if (dim && dim.w >= 320 && dim.h >= 60) {
          wideWidths.push(dim.w);
        }
      }
    };
    for (const pq of Array.isArray(paperQuestions) ? paperQuestions : []) {
      scanHtml(pq?.stemHtml);
    }
    return computeRobustPaperWidth(wideWidths);
  }

  function probeImageSrc(src) {
    if (!src || imageDimCache.has(src) || imageProbePending.has(src)) return;
    if (getImageDimensions(src)) return;
    imageProbePending.add(src);
    const probe = new Image();
    probe.decoding = 'async';
    probe.onload = () => {
      imageProbePending.delete(src);
      if (probe.naturalWidth > 0 && probe.naturalHeight > 0) {
        imageDimCache.set(src, { w: probe.naturalWidth, h: probe.naturalHeight });
        scheduleRelayout();
      }
    };
    probe.onerror = () => {
      imageProbePending.delete(src);
    };
    probe.src = src;
  }

  function hasDirectInlineTextNeighbor(img) {
    const blockParent = img.closest('p, div, li, td, th, .mb-q-opt-body, .mb-q-stem, .mb-answer-key-item');
    if (!blockParent) return false;
    // 若 img 自身就是某 <p>/<div> 的唯一子节点且该容器无其他文字，说明是独立配图而非行内公式
    if (!stripText(blockParent)) return false;
    // 若 img 被包裹在行内元素（如 <span>）内，向同级检查前后是否存在可见文字节点或行内文字标签
    let cur = img;
    while (cur && cur.parentElement && cur.parentElement !== blockParent
      && /^(?:span|strong|b|em|i|u|sub|sup)$/i.test(cur.parentElement.tagName)) {
      cur = cur.parentElement;
    }
    if (!cur || !cur.parentElement) return false;
    const siblings = Array.from(cur.parentElement.childNodes);
    let hasBefore = false;
    let hasAfter = false;
    let seenSelf = false;
    for (const node of siblings) {
      if (node === cur) { seenSelf = true; continue; }
      const txt = node.nodeType === Node.TEXT_NODE
        ? (node.textContent || '').replace(/[\s\u00a0]+/g, '')
        : (node.nodeType === Node.ELEMENT_NODE && /^(?:span|strong|b|em|i|u|sub|sup)$/i.test(node.tagName)
          ? (node.textContent || '').replace(/[\s\u00a0]+/g, '')
          : '');
      if (txt.length > 0) {
        if (!seenSelf) hasBefore = true;
        else hasAfter = true;
      }
    }
    return hasBefore || hasAfter;
  }

  function isSandwichedBetweenText(img) {
    const parent = img.parentElement;
    if (!parent) return false;
    let hasBefore = false;
    let hasAfter = false;
    let seenSelf = false;
    for (const node of Array.from(parent.childNodes)) {
      if (node === img) { seenSelf = true; continue; }
      const txt = (node.textContent || '').replace(/[\s\u00a0]+/g, '');
      if (txt.length > 0) {
        if (!seenSelf) hasBefore = true;
        else hasAfter = true;
      }
    }
    return hasBefore && hasAfter;
  }

  function readAuthoredImgMeta(img, nw, nh) {
    let origW = parseFloat(img.dataset.mbOrigW) || 0;
    let origH = parseFloat(img.dataset.mbOrigH) || 0;
    if (origW > 0 && origH === 0 && nw > 0 && nh > 0) origH = origW * (nh / nw);
    else if (origH > 0 && origW === 0 && nw > 0 && nh > 0) origW = origH * (nw / nh);
    const origVa = img.dataset.mbOrigVa || '';
    const markedFormula = img.dataset.mbIsFormula === '1';
    return { origW, origH, origVa, markedFormula };
  }

  function isTrueInlineSymbol(img, nw, nh) {
    const { origW, origH, markedFormula } = readAuthoredImgMeta(img, nw, nh);
    if (markedFormula && !(origH > 120)) return true;
    const container = img.closest('p, div, li, td, th, .mb-q-opt-body, .mb-q-stem, .mb-answer-key-item');
    const inOption = Boolean(img.closest('.mb-q-option'));
    const hasInlineText = Boolean(container && stripText(container).length > 0);
    if (origH > 0 && origH <= 62 && (origW === 0 || origW <= 360) && (hasInlineText || inOption || origH <= 46)) {
      return true;
    }
    if (origH === 0 && nh <= 52 && nw <= 260 && (hasInlineText || inOption)) {
      return true;
    }
    // 无 CSS 宽高属性的高清（2x~4x）行内数学公式图：与正文文字同行相邻且高度较矮
    if (origH === 0 && nh <= 135 && nw <= 720 && (hasDirectInlineTextNeighbor(img) || inOption)) {
      return true;
    }
    return false;
  }

  function classifyBlockInlineFormulas(entries) {
    // 第一轮：显式 tex/公式标记、小 authored height、常规/高清单行行内公式
    const noOrigHeights = [];
    for (const entry of entries) {
      if (entry.deleted || !entry.dim || entry.hasSlice) {
        entry.inlineSym = false;
        continue;
      }
      entry.meta = readAuthoredImgMeta(entry.img, entry.dim.w, entry.dim.h);
      entry.inlineSym = isTrueInlineSymbol(entry.img, entry.dim.w, entry.dim.h);
      if (entry.inlineSym && entry.meta.origH === 0 && entry.dim.h <= 135) {
        noOrigHeights.push(entry.dim.h);
      }
    }

    // 计算无 authored height 高清公式题的基准单行高度，用于识别同题内的分式/根式/方程组等偏高公式
    noOrigHeights.sort((a, b) => a - b);
    const baseSingleLineNatH = noOrigHeights.length
      ? noOrigHeights[Math.floor(noOrigHeights.length * 0.35)]
      : 0;

    // 第二轮：若同题已检测到无 origH 的高清公式（或图片夹在同行正文中间），将分式等 ~2~3 倍行高公式也纳入行内公式
    for (const entry of entries) {
      if (entry.deleted || !entry.dim || entry.hasSlice || entry.inlineSym) continue;
      if (entry.meta.origH > 0) continue; // 有显式大 authored height（如 162x164 几何图、1134x1030 扫描图）的一律按配图处理
      const nw = entry.dim.w;
      const nh = entry.dim.h;
      const inOption = Boolean(entry.img.closest('.mb-q-option'));
      const adjacent = hasDirectInlineTextNeighbor(entry.img) || inOption;
      if (!adjacent) continue;
      if (baseSingleLineNatH > 0 && nh <= Math.max(220, baseSingleLineNatH * 3.0) && nw <= Math.max(460, baseSingleLineNatH * 6.5)) {
        entry.inlineSym = true;
      } else if (isSandwichedBetweenText(entry.img) && nh <= 220 && nw <= 460) {
        entry.inlineSym = true;
      }
    }
    return { baseSingleLineNatH };
  }

  function computeInlineFormulaBox(entry, fontSizePx, scale, safeColW, baseSingleLineNatH) {
    const nw = entry.dim.w;
    const nh = entry.dim.h;
    const meta = entry.meta || readAuthoredImgMeta(entry.img, nw, nh);
    const fontScale = fontSizePx / 14; // 晨计 Word/公式原始基准字号为 14px
    const maxH = fontSizePx * 5.2;
    let targetW;
    let targetH;

    if (meta.origH > 0 || meta.origW > 0) {
      // 按原始设计宽高随当前字号等比缩放，严禁把省略号（如 11x1px）、负号、小字母强行拉高到整行字高
      if (meta.origW > 0 && meta.origH > 0) {
        // 原始极矮符号（如 height:1px 的省略号）优先以较精确的 origW + 自然宽高比还原，避免取整失真
        if (meta.origH <= 6 && nw > 0 && nh > 0) {
          targetW = meta.origW * fontScale * scale;
          targetH = targetW * (nh / nw);
        } else {
          targetH = Math.min(meta.origH * fontScale * scale, maxH);
          targetW = targetH * (nw / Math.max(1, nh));
        }
      } else if (meta.origH > 0) {
        targetH = Math.min(meta.origH * fontScale * scale, maxH);
        targetW = targetH * (nw / Math.max(1, nh));
      } else {
        targetW = meta.origW * fontScale * scale;
        targetH = targetW * (nh / Math.max(1, nw));
      }
      if (targetH > maxH) {
        targetH = maxH;
        targetW = targetH * (nw / Math.max(1, nh));
      }
    } else {
      const dpiScale = baseSingleLineNatH > 0
        ? clampNum((fontSizePx * 1.38) / baseSingleLineNatH, 0.14, 1.0)
        : (nh > 110 ? (fontSizePx * 2.5) / nh : 0.48);
      const isFlatSymbol = baseSingleLineNatH > 0 && nh < baseSingleLineNatH * 0.45;
      const minH = isFlatSymbol ? 1.5 : fontSizePx * 0.55;
      targetH = clampNum(nh * dpiScale * scale, minH, fontSizePx * 4.4);
      targetW = targetH * (nw / Math.max(1, nh));
    }

    if (targetW > safeColW) {
      targetW = safeColW;
      targetH = targetW * (nh / Math.max(1, nw));
    }

    let verticalAlign = 'middle';
    const vaNumMatch = /^(-?[\d.]+)\s*(px|pt)?$/i.exec(meta.origVa || '');
    if (vaNumMatch && meta.origH > 0) {
      let vaPx = Number(vaNumMatch[1]);
      if ((vaNumMatch[2] || 'px').toLowerCase() === 'pt') vaPx *= (96 / 72);
      const scaledVa = clampNum(vaPx * (targetH / meta.origH), -targetH * 0.5, targetH * 0.5);
      verticalAlign = `${Math.round(scaledVa * 10) / 10}px`;
    }

    return {
      targetW: Math.max(2, Math.round(targetW * 10) / 10),
      targetH: Math.max(1.5, Math.round(targetH * 10) / 10),
      verticalAlign
    };
  }

  function getSoloImageParent(node) {
    const parent = node.parentElement;
    if (!parent || parent.classList.contains('mb-q-stem') || parent.classList.contains('mb-q-opt-body') || parent.classList.contains('mb-q-answer')) {
      return null;
    }
    if ((parent.tagName === 'P' || parent.tagName === 'DIV') && !stripText(parent) && parent.querySelectorAll('img').length === 1) {
      return parent;
    }
    return null;
  }

  function applyImageOffsetLayout(visualNode, imgNode, imgIdx, ox, oy, renderedH) {
    const soloParent = getSoloImageParent(visualNode);
    const flowBox = soloParent || visualNode;
    visualNode.style.position = 'relative';
    visualNode.style.zIndex = String(1 + imgIdx);
    visualNode.style.left = ox ? `${ox}px` : '0px';
    // 向上叠放到前一张图上方时开启纯白底色，可自然遮盖第一张图右下角多余的残缺裁切边角
    imgNode.style.backgroundColor = oy < 0 ? '#ffffff' : '';
    const baseM = 2;
    if (oy !== 0) {
      flowBox.style.marginTop = `${baseM + oy}px`;
      flowBox.style.marginBottom = `${oy < 0 ? Math.max(baseM, -oy - renderedH) : baseM}px`;
      if (flowBox !== visualNode) {
        visualNode.style.marginTop = '0px';
        visualNode.style.marginBottom = '0px';
      }
    } else {
      flowBox.style.marginTop = `${baseM}px`;
      flowBox.style.marginBottom = `${baseM}px`;
    }
  }

  function resolveManualImageWidth(entry, safeColW) {
    if (entry === undefined || entry === null) return 0;
    if (typeof entry === 'number') return entry > 0 ? entry : 0;
    if (typeof entry === 'object' && Number(entry.w) > 0) {
      const base = Number(entry.baseColW) || safeColW;
      return Number(entry.w) * (safeColW / Math.max(1, base));
    }
    return 0;
  }

  function resolveImageOffset(entry, safeColW) {
    if (!entry || typeof entry !== 'object') return { x: 0, y: 0 };
    const base = Number(entry.baseColW) || safeColW;
    const k = safeColW / Math.max(1, base);
    return {
      x: Math.round((Number(entry.x) || 0) * k),
      y: Math.round((Number(entry.y) || 0) * k)
    };
  }

  function normalizeCropRect(crop) {
    if (!crop || typeof crop !== 'object') return null;
    const x = clampNum(Number(crop.x) || 0, 0, 0.96);
    const y = clampNum(Number(crop.y) || 0, 0, 0.96);
    const w = clampNum(Number(crop.w) || 0, 0.03, 1 - x);
    const h = clampNum(Number(crop.h) || 0, 0.03, 1 - y);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 0.03 || h < 0.03) return null;
    if (x <= 0.004 && y <= 0.004 && w >= 0.992 && h >= 0.992) return null;
    return {
      x: Math.round(x * 10000) / 10000,
      y: Math.round(y * 10000) / 10000,
      w: Math.round(w * 10000) / 10000,
      h: Math.round(h * 10000) / 10000
    };
  }

  function getCropCacheKey(origSrc, crop) {
    const srcTag = origSrc.length > 96
      ? `${origSrc.slice(0, 48)}#${origSrc.length}#${origSrc.slice(-32)}`
      : origSrc;
    return `${srcTag}::${crop.x},${crop.y},${crop.w},${crop.h}`;
  }

  function renderCroppedDataUrlFromImage(imgEl, crop) {
    const nw = imgEl.naturalWidth || 0;
    const nh = imgEl.naturalHeight || 0;
    if (!nw || !nh) return '';
    const sx = Math.max(0, Math.min(nw - 1, Math.round(crop.x * nw)));
    const sy = Math.max(0, Math.min(nh - 1, Math.round(crop.y * nh)));
    const sw = Math.max(1, Math.min(nw - sx, Math.round(crop.w * nw)));
    const sh = Math.max(1, Math.min(nh - sy, Math.round(crop.h * nh)));
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(imgEl, sx, sy, sw, sh, 0, 0, sw, sh);
    try {
      return canvas.toDataURL('image/png');
    } catch {
      return '';
    }
  }

  function ensureCroppedImage(origSrc, crop) {
    if (!origSrc || !crop) return '';
    const key = getCropCacheKey(origSrc, crop);
    if (croppedImageCache.has(key)) return croppedImageCache.get(key);
    if (!croppedImagePending.has(key)) {
      croppedImagePending.add(key);
      const loader = new Image();
      if (/^https?:\/\//i.test(origSrc)) loader.crossOrigin = 'anonymous';
      loader.onload = () => {
        croppedImagePending.delete(key);
        const out = renderCroppedDataUrlFromImage(loader, crop);
        if (out) {
          croppedImageCache.set(key, out);
          scheduleRelayout();
        }
      };
      loader.onerror = () => {
        croppedImagePending.delete(key);
      };
      loader.src = origSrc;
    }
    return '';
  }

  let activeCropCtx = null;

  function updateCropBoxUI() {
    if (!activeCropCtx) return;
    const box = el('mbCropBox');
    const badge = el('mbCropDimBadge');
    const { rect, natW, natH } = activeCropCtx;
    if (box) {
      box.style.left = `${(rect.x * 100).toFixed(3)}%`;
      box.style.top = `${(rect.y * 100).toFixed(3)}%`;
      box.style.width = `${(rect.w * 100).toFixed(3)}%`;
      box.style.height = `${(rect.h * 100).toFixed(3)}%`;
    }
    if (badge && natW > 0 && natH > 0) {
      const cw = Math.max(1, Math.round(natW * rect.w));
      const ch = Math.max(1, Math.round(natH * rect.h));
      badge.textContent = `裁剪后 ${cw} × ${ch} px（原图 ${natW} × ${natH}）`;
    }
  }

  function openImageCropModal(q, imgIdx, origSrc) {
    const modal = el('mbCropModal');
    const srcImg = el('mbCropSourceImg');
    const badge = el('mbCropDimBadge');
    if (!modal || !srcImg || !origSrc) return;

    const existing = normalizeCropRect(q.imageCrops?.[imgIdx]);
    activeCropCtx = {
      q,
      imgIdx,
      origSrc,
      natW: 0,
      natH: 0,
      rect: existing ? { ...existing } : { x: 0, y: 0, w: 1, h: 1 }
    };

    if (badge) badge.textContent = '加载原图中...';
    srcImg.onload = () => {
      if (!activeCropCtx) return;
      activeCropCtx.natW = srcImg.naturalWidth || 0;
      activeCropCtx.natH = srcImg.naturalHeight || 0;
      if (activeCropCtx.natW > 0 && activeCropCtx.natH > 0) {
        imageDimCache.set(origSrc, { w: activeCropCtx.natW, h: activeCropCtx.natH });
      }
      updateCropBoxUI();
    };
    srcImg.onerror = () => {
      notify('无法加载该图片进行裁剪', 'error');
      modal.hidden = true;
      activeCropCtx = null;
    };
    if (/^https?:\/\//i.test(origSrc)) srcImg.crossOrigin = 'anonymous';
    else srcImg.removeAttribute('crossorigin');
    srcImg.src = origSrc;
    modal.hidden = false;
    if (srcImg.complete && srcImg.naturalWidth > 0) {
      activeCropCtx.natW = srcImg.naturalWidth;
      activeCropCtx.natH = srcImg.naturalHeight;
      updateCropBoxUI();
    } else {
      updateCropBoxUI();
    }
  }

  function bindImageCropModalEvents() {
    const modal = el('mbCropModal');
    const box = el('mbCropBox');
    const wrap = el('mbCropCanvasWrap');
    const srcImg = el('mbCropSourceImg');
    if (!modal || !box || !wrap || !srcImg) return;

    const closeModal = () => {
      modal.hidden = true;
      activeCropCtx = null;
    };

    el('mbCropCancelBtn')?.addEventListener('click', closeModal);
    modal.addEventListener('click', e => {
      if (e.target === modal) closeModal();
    });

    el('mbCropResetBtn')?.addEventListener('click', () => {
      if (!activeCropCtx) return;
      activeCropCtx.rect = { x: 0, y: 0, w: 1, h: 1 };
      updateCropBoxUI();
    });

    el('mbCropApplyBtn')?.addEventListener('click', () => {
      if (!activeCropCtx) return;
      const { q, imgIdx, origSrc, rect } = activeCropCtx;
      const normalized = normalizeCropRect(rect);
      if (!q.imageCrops || typeof q.imageCrops !== 'object') q.imageCrops = {};
      if (!normalized) {
        delete q.imageCrops[imgIdx];
        if (q.imageWidths && q.imageWidths[imgIdx] !== undefined) delete q.imageWidths[imgIdx];
        recordAndSyncSharedOverride(q);
        syncActiveBatchDoc();
        closeModal();
        renderAll();
        notify('已恢复原图（并同步同题）', 'info');
        return;
      }

      const dataUrl = renderCroppedDataUrlFromImage(srcImg, normalized);
      if (!dataUrl) {
        notify('当前图片受跨域限制无法裁剪，请使用本地截图或晨计导入图片', 'error');
        return;
      }
      croppedImageCache.set(getCropCacheKey(origSrc, normalized), dataUrl);
      q.imageCrops[imgIdx] = normalized;
      // 裁剪后清除旧的手动宽度缓存，让图片按新的裁剪自然比例自动匹配栏宽
      if (q.imageWidths && q.imageWidths[imgIdx] !== undefined) delete q.imageWidths[imgIdx];
      recordAndSyncSharedOverride(q);
      syncActiveBatchDoc();
      closeModal();
      renderAll();
      notify('已应用图片裁剪（并自动同步到同题）', 'success');
    });

    box.addEventListener('pointerdown', e => {
      if (!activeCropCtx) return;
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      e.stopPropagation();

      const handleEl = e.target.closest('.mb-crop-handle');
      const dir = handleEl ? handleEl.dataset.dir : 'move';
      const wrapRect = wrap.getBoundingClientRect();
      if (wrapRect.width < 10 || wrapRect.height < 10) return;

      const startX = e.clientX;
      const startY = e.clientY;
      const orig = { ...activeCropCtx.rect };
      const minW = Math.min(0.4, Math.max(0.04, 24 / wrapRect.width));
      const minH = Math.min(0.4, Math.max(0.04, 24 / wrapRect.height));

      const captureTarget = handleEl || box;
      try { captureTarget.setPointerCapture(e.pointerId); } catch {}

      const onMove = ev => {
        if (!activeCropCtx) return;
        const dx = (ev.clientX - startX) / wrapRect.width;
        const dy = (ev.clientY - startY) / wrapRect.height;

        let nx = orig.x;
        let ny = orig.y;
        let nw = orig.w;
        let nh = orig.h;

        if (dir === 'move') {
          nx = clampNum(orig.x + dx, 0, 1 - orig.w);
          ny = clampNum(orig.y + dy, 0, 1 - orig.h);
        } else {
          if (dir.includes('w')) {
            const maxX = orig.x + orig.w - minW;
            nx = clampNum(orig.x + dx, 0, maxX);
            nw = orig.x + orig.w - nx;
          }
          if (dir.includes('e')) {
            nw = clampNum(orig.w + dx, minW, 1 - orig.x);
          }
          if (dir.includes('n')) {
            const maxY = orig.y + orig.h - minH;
            ny = clampNum(orig.y + dy, 0, maxY);
            nh = orig.y + orig.h - ny;
          }
          if (dir.includes('s')) {
            nh = clampNum(orig.h + dy, minH, 1 - orig.y);
          }
        }
        activeCropCtx.rect = { x: nx, y: ny, w: nw, h: nh };
        updateCropBoxUI();
      };

      const onUp = ev => {
        try { captureTarget.releasePointerCapture(ev.pointerId); } catch {}
        captureTarget.removeEventListener('pointermove', onMove);
        captureTarget.removeEventListener('pointerup', onUp);
        captureTarget.removeEventListener('pointercancel', onCancel);
      };
      const onCancel = onUp;

      captureTarget.addEventListener('pointermove', onMove);
      captureTarget.addEventListener('pointerup', onUp);
      captureTarget.addEventListener('pointercancel', onCancel);
    });
  }

  // =========================================================================
  // 长图跨栏 / 跨页拆分引擎（自动识别水平空白带 + 可拖拽拆分线 + 跨学生同题同步）
  // =========================================================================
  function normalizeSplitPoints(cuts) {
    if (!Array.isArray(cuts)) return [];
    const sorted = cuts
      .map(v => Number(v))
      .filter(v => Number.isFinite(v) && v >= 0.06 && v <= 0.94)
      .sort((a, b) => a - b);
    const out = [];
    for (const v of sorted) {
      const rounded = Math.round(v * 10000) / 10000;
      if (!out.length || rounded - out[out.length - 1] >= 0.05) {
        out.push(rounded);
      }
    }
    return out;
  }

  function hasActiveImageSplits(q) {
    if (!q || !q.imageSplits || typeof q.imageSplits !== 'object') return false;
    return Object.values(q.imageSplits).some(arr => normalizeSplitPoints(arr).length > 0);
  }

  function computeSliceRect(baseCrop, yStart, yEnd) {
    const cx = baseCrop ? baseCrop.x : 0;
    const cy = baseCrop ? baseCrop.y : 0;
    const cw = baseCrop ? baseCrop.w : 1;
    const ch = baseCrop ? baseCrop.h : 1;
    const ys = clampNum(Number(yStart) || 0, 0, 0.98);
    const ye = clampNum(Number(yEnd) || 1, ys + 0.02, 1);
    return normalizeCropRect({
      x: cx,
      y: cy + ch * ys,
      w: cw,
      h: ch * (ye - ys)
    });
  }

  function detectWhitespaceBandsFromImage(imgEl, baseCrop = null) {
    const nw = imgEl?.naturalWidth || 0;
    const nh = imgEl?.naturalHeight || 0;
    if (!nw || !nh) return { bands: [], rowDark: [] };
    const crop = baseCrop || { x: 0, y: 0, w: 1, h: 1 };
    const sx = Math.max(0, Math.round(crop.x * nw));
    const sy = Math.max(0, Math.round(crop.y * nh));
    const sw = Math.max(1, Math.min(nw - sx, Math.round(crop.w * nw)));
    const sh = Math.max(1, Math.min(nh - sy, Math.round(crop.h * nh)));

    const maxCanvasW = 360;
    const scale = Math.min(1, maxCanvasW / Math.max(1, sw));
    const cw = Math.max(16, Math.round(sw * scale));
    const ch = Math.max(16, Math.round(sh * scale));

    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { bands: [], rowDark: [] };
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(imgEl, sx, sy, sw, sh, 0, 0, cw, ch);

    let data;
    try {
      data = ctx.getImageData(0, 0, cw, ch).data;
    } catch {
      return { bands: [], rowDark: [] };
    }

    const xMargin = Math.max(1, Math.floor(cw * 0.03));
    const sampleW = Math.max(1, cw - xMargin * 2);
    const rowDark = new Float32Array(ch);
    const isBlank = new Uint8Array(ch);

    for (let y = 0; y < ch; y++) {
      let dark = 0;
      const rowOff = y * cw * 4;
      for (let x = xMargin; x < cw - xMargin; x++) {
        const off = rowOff + x * 4;
        const a = data[off + 3];
        if (a < 20) continue;
        const r = data[off];
        const g = data[off + 1];
        const b = data[off + 2];
        if (r < 232 || g < 232 || b < 232) dark++;
      }
      const ratio = dark / sampleW;
      rowDark[y] = ratio;
      if (ratio <= 0.005) isBlank[y] = 1;
    }

    const minBandPx = Math.max(2, Math.round(ch * 0.004));
    const bands = [];
    let start = -1;
    for (let y = 0; y <= ch; y++) {
      const blank = y < ch && isBlank[y] === 1;
      if (blank && start === -1) {
        start = y;
      } else if (!blank && start !== -1) {
        const len = y - start;
        const midNorm = (start + len / 2) / ch;
        if (len >= minBandPx && midNorm >= 0.06 && midNorm <= 0.94) {
          bands.push({
            startNorm: start / ch,
            endNorm: y / ch,
            midNorm,
            heightPx: len
          });
        }
        start = -1;
      }
    }
    return { bands, rowDark, ch };
  }

  function pickBestSplitY(analysis, targetNorm, minNorm = 0.08, maxNorm = 0.92) {
    const t = clampNum(targetNorm, minNorm, maxNorm);
    const windowHalf = 0.22;
    const lo = Math.max(minNorm, t - windowHalf);
    const hi = Math.min(maxNorm, t + windowHalf);
    const bands = Array.isArray(analysis?.bands) ? analysis.bands : [];

    let bestBand = null;
    let bestScore = -Infinity;
    for (const b of bands) {
      if (b.midNorm < lo || b.midNorm > hi) continue;
      const dist = Math.abs(b.midNorm - t);
      const score = Math.min(b.heightPx, 28) * 1.4 - dist * 95;
      if (score > bestScore) {
        bestScore = score;
        bestBand = b;
      }
    }
    if (bestBand) return Math.round(bestBand.midNorm * 10000) / 10000;

    // 兜底：若窗口内无完全纯白行（例如侧边有竖线框），选取 5 行滑动平均墨迹最少的水平位置
    const rowDark = analysis?.rowDark;
    const ch = analysis?.ch || 0;
    if (rowDark && ch > 10) {
      const yLo = Math.max(2, Math.floor(lo * ch));
      const yHi = Math.min(ch - 3, Math.ceil(hi * ch));
      let bestY = Math.round(t * ch);
      let bestCost = Infinity;
      for (let y = yLo; y <= yHi; y++) {
        const avgInk = (rowDark[y - 2] + rowDark[y - 1] + rowDark[y] + rowDark[y + 1] + rowDark[y + 2]) / 5;
        const distPenalty = Math.abs(y / ch - t) * 0.12;
        const cost = avgInk + distPenalty;
        if (cost < bestCost) {
          bestCost = cost;
          bestY = y;
        }
      }
      return Math.round((bestY / ch) * 10000) / 10000;
    }
    return Math.round(t * 10000) / 10000;
  }

  function suggestSplitPointsForAnalysis(analysis, numParts) {
    const count = Math.max(2, Math.min(6, Math.round(numParts) || 2));
    const points = [];
    for (let i = 1; i < count; i++) {
      const target = i / count;
      const prev = points.length ? points[points.length - 1] + 0.08 : 0.08;
      const maxAllow = 1 - (count - i) * 0.08;
      points.push(pickBestSplitY(analysis, target, prev, maxAllow));
    }
    return normalizeSplitPoints(points);
  }

  function loadImageElementAsync(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      if (/^https?:\/\//i.test(src)) img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片加载失败'));
      img.src = src;
    });
  }

  let activeSplitCtx = null;

  function renderSplitModalUI() {
    if (!activeSplitCtx) return;
    const bandsLayer = el('mbSplitBandsLayer');
    const linesLayer = el('mbSplitLinesLayer');
    const badge = el('mbSplitInfoBadge');
    const hint = el('mbSplitHintText');
    const { analysis, cuts, effW, effH } = activeSplitCtx;

    if (bandsLayer) {
      bandsLayer.innerHTML = (analysis?.bands || []).slice(0, 60).map(b =>
        `<div class="mb-split-band" style="top:${(b.startNorm * 100).toFixed(2)}%;height:${((b.endNorm - b.startNorm) * 100).toFixed(2)}%"></div>`
      ).join('');
    }

    if (linesLayer) {
      linesLayer.innerHTML = cuts.map((y, idx) => {
        const pxY = effH > 0 ? Math.round(y * effH) : 0;
        const segTop = idx === 0 ? 0 : cuts[idx - 1];
        const segPct = Math.round((y - segTop) * 100);
        return `
          <div class="mb-split-line" data-split-idx="${idx}" style="top:${(y * 100).toFixed(3)}%">
            <span class="mb-split-pill">
              <span>切线 ${idx + 1} · ${Math.round(y * 100)}%${pxY ? ` (${pxY}px)` : ''} · 上段${segPct}%</span>
              <button type="button" data-rm-split="${idx}" title="移除该拆分线">×</button>
            </span>
          </div>
        `;
      }).join('');
    }

    if (badge) {
      const partCnt = cuts.length + 1;
      badge.textContent = effW > 0 && effH > 0
        ? (cuts.length ? `拆为 ${partCnt} 段 · ${effW}×${effH}px` : `未拆分（整图 ${effW}×${effH}px）`)
        : (cuts.length ? `拆为 ${partCnt} 段` : '未拆分');
    }
    if (hint) {
      const bandCnt = analysis?.bands?.length || 0;
      hint.textContent = bandCnt
        ? `已识别 ${bandCnt} 处水平空白区，拖动切线靠近空白处会自动吸附`
        : '未检测到纯白横带，可自由拖动虚线到合适位置切分';
    }
  }

  function openImageSplitModal(q, imgIdx, origSrc) {
    const modal = el('mbSplitModal');
    const srcImg = el('mbSplitSourceImg');
    const badge = el('mbSplitInfoBadge');
    if (!modal || !srcImg || !origSrc) return;

    const baseCrop = normalizeCropRect(q.imageCrops?.[imgIdx]);
    const displaySrc = (baseCrop && ensureCroppedImage(origSrc, baseCrop)) || origSrc;
    const existingCuts = normalizeSplitPoints(q.imageSplits?.[imgIdx]);

    activeSplitCtx = {
      q,
      imgIdx,
      origSrc,
      baseCrop,
      rawImgEl: null,
      effW: 0,
      effH: 0,
      analysis: { bands: [], rowDark: [], ch: 0 },
      cuts: [...existingCuts]
    };

    if (badge) badge.textContent = '正在扫描空白区域…';
    if (el('mbSplitBandsLayer')) el('mbSplitBandsLayer').innerHTML = '';
    if (el('mbSplitLinesLayer')) el('mbSplitLinesLayer').innerHTML = '';
    modal.hidden = false;

    const onReady = async () => {
      if (!activeSplitCtx) return;
      try {
        const rawImg = displaySrc === origSrc ? srcImg : await loadImageElementAsync(origSrc);
        if (!activeSplitCtx) return;
        activeSplitCtx.rawImgEl = rawImg;
        const nw = rawImg.naturalWidth || 0;
        const nh = rawImg.naturalHeight || 0;
        if (nw > 0 && nh > 0) imageDimCache.set(origSrc, { w: nw, h: nh });
        activeSplitCtx.effW = baseCrop ? Math.max(1, Math.round(nw * baseCrop.w)) : nw;
        activeSplitCtx.effH = baseCrop ? Math.max(1, Math.round(nh * baseCrop.h)) : nh;
        activeSplitCtx.analysis = detectWhitespaceBandsFromImage(rawImg, baseCrop);

        // 若该图尚未拆分，打开时自动推荐 1 条（或超长时多条）落在空白处的切分线
        if (!activeSplitCtx.cuts.length && activeSplitCtx.effW > 0 && activeSplitCtx.effH > 0) {
          const padPx = Math.round(state.layout.marginMm * MM_TO_PX);
          const contentW = A4_W - padPx * 2;
          const colW = state.layout.columns === 2 && !q.spanFull ? Math.floor((contentW - 18) / 2) : contentW;
          const estRenderH = Math.min(colW, activeSplitCtx.effW) * (activeSplitCtx.effH / Math.max(1, activeSplitCtx.effW));
          const usableH = Math.max(400, A4_H - padPx * 2 - 40);
          const suggestedParts = Math.max(2, Math.min(5, Math.ceil(estRenderH / (usableH * 0.82))));
          activeSplitCtx.cuts = suggestSplitPointsForAnalysis(activeSplitCtx.analysis, suggestedParts);
        }
        renderSplitModalUI();
      } catch {
        renderSplitModalUI();
      }
    };

    srcImg.onload = () => onReady();
    srcImg.onerror = () => {
      notify('无法加载该图片进行拆分', 'error');
      modal.hidden = true;
      activeSplitCtx = null;
    };
    if (/^https?:\/\//i.test(displaySrc)) srcImg.crossOrigin = 'anonymous';
    else srcImg.removeAttribute('crossorigin');
    srcImg.src = displaySrc;
    if (srcImg.complete && srcImg.naturalWidth > 0) onReady();
  }

  function bindImageSplitModalEvents() {
    const modal = el('mbSplitModal');
    const wrap = el('mbSplitCanvasWrap');
    const linesLayer = el('mbSplitLinesLayer');
    if (!modal || !wrap || !linesLayer) return;

    const closeModal = () => {
      modal.hidden = true;
      activeSplitCtx = null;
    };

    el('mbSplitCancelBtn')?.addEventListener('click', closeModal);
    modal.addEventListener('click', e => {
      if (e.target === modal) closeModal();
    });

    el('mbSplitAutoBtn')?.addEventListener('click', () => {
      if (!activeSplitCtx) return;
      const desiredParts = Math.max(2, activeSplitCtx.cuts.length + 1);
      activeSplitCtx.cuts = suggestSplitPointsForAnalysis(activeSplitCtx.analysis, desiredParts);
      renderSplitModalUI();
      notify('已自动将拆分线吸附到最佳空白位置', 'info');
    });

    el('mbSplitAddLineBtn')?.addEventListener('click', () => {
      if (!activeSplitCtx) return;
      if (activeSplitCtx.cuts.length >= 5) {
        notify('单张图片最多添加 5 条拆分线（6 段）', 'info');
        return;
      }
      // 找出当前最长的一段并在其中点附近自动找空白处加一条线
      const bounds = [0, ...activeSplitCtx.cuts, 1];
      let bestGapIdx = 0;
      let bestSpan = 0;
      for (let i = 0; i < bounds.length - 1; i++) {
        const span = bounds[i + 1] - bounds[i];
        if (span > bestSpan) {
          bestSpan = span;
          bestGapIdx = i;
        }
      }
      if (bestSpan < 0.14) {
        notify('当前分段已较细，无法继续拆分', 'info');
        return;
      }
      const lo = bounds[bestGapIdx] + 0.05;
      const hi = bounds[bestGapIdx + 1] - 0.05;
      const mid = (bounds[bestGapIdx] + bounds[bestGapIdx + 1]) / 2;
      const picked = pickBestSplitY(activeSplitCtx.analysis, mid, lo, hi);
      activeSplitCtx.cuts = normalizeSplitPoints([...activeSplitCtx.cuts, picked]);
      renderSplitModalUI();
    });

    el('mbSplitClearBtn')?.addEventListener('click', () => {
      if (!activeSplitCtx) return;
      activeSplitCtx.cuts = [];
      renderSplitModalUI();
    });

    el('mbSplitApplyBtn')?.addEventListener('click', () => {
      if (!activeSplitCtx) return;
      const { q, imgIdx, origSrc, baseCrop, rawImgEl, cuts } = activeSplitCtx;
      const normalized = normalizeSplitPoints(cuts);
      if (!q.imageSplits || typeof q.imageSplits !== 'object') q.imageSplits = {};

      if (!normalized.length) {
        delete q.imageSplits[imgIdx];
        clearSliceLayoutEntries(q, imgIdx);
        recordAndSyncSharedOverride(q);
        syncActiveBatchDoc();
        closeModal();
        renderAll();
        notify('已取消该图拆分，还原为整图（已同步同题）', 'info');
        return;
      }

      // 立即用当前已加载的原图同步渲染每一段切片并写入缓存
      if (rawImgEl && rawImgEl.naturalWidth > 0) {
        const bounds = [0, ...normalized, 1];
        for (let i = 0; i < bounds.length - 1; i++) {
          const sliceRect = computeSliceRect(baseCrop, bounds[i], bounds[i + 1]);
          if (sliceRect) {
            const url = renderCroppedDataUrlFromImage(rawImgEl, sliceRect);
            if (url) croppedImageCache.set(getCropCacheKey(origSrc, sliceRect), url);
          }
        }
      }

      q.imageSplits[imgIdx] = normalized;
      q._noAutoSplit = false;
      // 拆分后将整图旧宽度迁移至各切片独立管理，并清除旧的垂直偏移避免切片异常重叠
      migrateImageLayoutToSlices(q, imgIdx, normalized.length + 1);
      recordAndSyncSharedOverride(q);
      syncActiveBatchDoc();
      closeModal();
      renderAll();
      notify(`已将图片拆分为 ${normalized.length + 1} 段，可自动跨栏 / 跨页排布（并同步到同题）`, 'success');
    });

    linesLayer.addEventListener('click', e => {
      const rmBtn = e.target.closest('button[data-rm-split]');
      if (!rmBtn || !activeSplitCtx) return;
      e.preventDefault();
      e.stopPropagation();
      const idx = Number(rmBtn.dataset.rmSplit);
      activeSplitCtx.cuts.splice(idx, 1);
      renderSplitModalUI();
    });

    linesLayer.addEventListener('pointerdown', e => {
      if (!activeSplitCtx) return;
      if (e.target.closest('button[data-rm-split]')) return;
      const lineEl = e.target.closest('.mb-split-line');
      if (!lineEl) return;
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      e.stopPropagation();

      const idx = Number(lineEl.dataset.splitIdx);
      const wrapRect = wrap.getBoundingClientRect();
      if (wrapRect.height < 20) return;

      const minY = idx > 0 ? activeSplitCtx.cuts[idx - 1] + 0.05 : 0.06;
      const maxY = idx < activeSplitCtx.cuts.length - 1 ? activeSplitCtx.cuts[idx + 1] - 0.05 : 0.94;
      lineEl.classList.add('is-dragging');
      try { lineEl.setPointerCapture(e.pointerId); } catch {}

      const onMove = ev => {
        if (!activeSplitCtx) return;
        const r = wrap.getBoundingClientRect();
        let normY = clampNum((ev.clientY - r.top) / Math.max(1, r.height), minY, maxY);
        // 靠近自动识别的空白带中心（2.2% 内）时轻轻吸附到空白处
        const bands = activeSplitCtx.analysis?.bands || [];
        for (const b of bands) {
          if (b.midNorm >= minY && b.midNorm <= maxY && Math.abs(b.midNorm - normY) <= 0.022) {
            normY = b.midNorm;
            break;
          }
        }
        normY = Math.round(normY * 10000) / 10000;
        activeSplitCtx.cuts[idx] = normY;
        lineEl.style.top = `${(normY * 100).toFixed(3)}%`;
        const pillSpan = lineEl.querySelector('.mb-split-pill > span');
        if (pillSpan) {
          const pxY = activeSplitCtx.effH > 0 ? Math.round(normY * activeSplitCtx.effH) : 0;
          const segTop = idx === 0 ? 0 : activeSplitCtx.cuts[idx - 1];
          const segPct = Math.round((normY - segTop) * 100);
          pillSpan.textContent = `切线 ${idx + 1} · ${Math.round(normY * 100)}%${pxY ? ` (${pxY}px)` : ''} · 上段${segPct}%`;
        }
      };

      const onUp = ev => {
        try { lineEl.releasePointerCapture(ev.pointerId); } catch {}
        lineEl.removeEventListener('pointermove', onMove);
        lineEl.removeEventListener('pointerup', onUp);
        lineEl.removeEventListener('pointercancel', onCancel);
        lineEl.classList.remove('is-dragging');
        if (activeSplitCtx) {
          activeSplitCtx.cuts = normalizeSplitPoints(activeSplitCtx.cuts);
          renderSplitModalUI();
        }
      };
      const onCancel = onUp;

      lineEl.addEventListener('pointermove', onMove);
      lineEl.addEventListener('pointerup', onUp);
      lineEl.addEventListener('pointercancel', onCancel);
    });
  }

  function scheduleAutoSplitSingleTallImage(q, imgIdx, origSrc, usableH, itemW, blockH = 0) {
    if (!q || !origSrc || q._noAutoSplit) return;
    if (normalizeSplitPoints(q.imageSplits?.[imgIdx]).length > 0) return;
    const attemptKey = `${q.sharedKey || q.id}::${imgIdx}::${state.layout.columns}::${q.spanFull ? 1 : 0}::${state.layout.marginMm}`;
    if (autoSplitAttempted.has(attemptKey)) return;
    autoSplitAttempted.add(attemptKey);

    (async () => {
      try {
        const baseCrop = normalizeCropRect(q.imageCrops?.[imgIdx]);
        const imgEl = await loadImageElementAsync(origSrc);
        if (!imgEl.naturalWidth || !imgEl.naturalHeight) return;
        imageDimCache.set(origSrc, { w: imgEl.naturalWidth, h: imgEl.naturalHeight });

        const safeColW = Math.max(160, itemW - 4);
        const scale = clampNum((state.layout.imageScale / 100) * ((q.imageScale || 100) / 100), 0.25, 1.5);
        const effW = baseCrop ? Math.max(1, Math.round(imgEl.naturalWidth * baseCrop.w)) : imgEl.naturalWidth;
        const effH = baseCrop ? Math.max(1, Math.round(imgEl.naturalHeight * baseCrop.h)) : imgEl.naturalHeight;
        const qMaxW = Math.max(getQuestionMaxImageWidth(q), effW);
        const refOrigW = resolveUnifiedRefOrigWidth(qMaxW, safeColW, q, 0);
        const unifiedRatio = (safeColW / Math.max(1, refOrigW)) * scale;
        const manualW = resolveManualImageWidth(q.imageWidths?.[imgIdx], safeColW);
        const renderW = Number.isFinite(manualW) && manualW > 0
          ? clampNum(manualW, 20, safeColW)
          : clampNum(Math.round(effW * unifiedRatio), 18, safeColW);
        const renderH = renderW * (effH / Math.max(1, effW));
        const nonImgH = blockH > renderH ? (blockH - renderH) : 0;
        const needSplit = renderH > usableH * 0.88 || (blockH > usableH && renderH > usableH * 0.42);
        if (!needSplit) return;

        const analysis = detectWhitespaceBandsFromImage(imgEl, baseCrop);
        const targetPartH = Math.max(220, Math.min(usableH * 0.78, usableH - nonImgH - 20));
        const numParts = Math.max(2, Math.min(5, Math.ceil(renderH / targetPartH)));
        const cuts = suggestSplitPointsForAnalysis(analysis, numParts);
        if (!cuts.length) return;

        const bounds = [0, ...cuts, 1];
        for (let s = 0; s < bounds.length - 1; s++) {
          const sliceRect = computeSliceRect(baseCrop, bounds[s], bounds[s + 1]);
          if (sliceRect) {
            const url = renderCroppedDataUrlFromImage(imgEl, sliceRect);
            if (url) croppedImageCache.set(getCropCacheKey(origSrc, sliceRect), url);
          }
        }
        if (!q.imageSplits || typeof q.imageSplits !== 'object') q.imageSplits = {};
        q.imageSplits[imgIdx] = cuts;
        migrateImageLayoutToSlices(q, imgIdx, cuts.length + 1);
        recordAndSyncSharedOverride(q);
        syncActiveBatchDoc();
        scheduleRelayout();
      } catch { /* ignore */ }
    })();
  }

  async function ensureOverflowingTallImagesSplit(docs, { resetNoAutoSplit = false, onProgress = null } = {}) {
    const padPx = Math.ceil(state.layout.marginMm * MM_TO_PX);
    const contentW = A4_PRINT_W - padPx * 2;
    const isTwoCol = state.layout.columns === 2;
    const colW = isTwoCol ? Math.floor((contentW - 18) / 2) : contentW;
    const footerH = state.layout.showFooter ? 28 : 0;
    const usableH = Math.max(360, A4_PRINT_H - padPx * 2 - footerH - PAGE_BOTTOM_SAFE_PX - 26);
    const maxSingleImgH = Math.round(usableH * 0.86);

    const uniqueQs = [];
    const seenKeys = new Set();
    for (const d of Array.isArray(docs) ? docs : []) {
      for (const q of d?.questions || []) {
        if (!resetNoAutoSplit && q._noAutoSplit) continue;
        const k = q.sharedKey || q.id;
        if (seenKeys.has(k)) continue;
        seenKeys.add(k);
        uniqueQs.push(q);
      }
    }

    let splitCount = 0;
    for (let qi = 0; qi < uniqueQs.length; qi++) {
      const q = uniqueQs[qi];
      if (resetNoAutoSplit) q._noAutoSplit = false;
      const holder = document.createElement('div');
      holder.innerHTML = q.stemHtml || '';
      const imgs = Array.from(holder.querySelectorAll('img'));
      if (!imgs.length) continue;

      const itemW = (isTwoCol && !q.spanFull) ? colW : contentW;
      const safeColW = Math.max(160, itemW - 4);
      const scale = clampNum((state.layout.imageScale / 100) * ((q.imageScale || 100) / 100), 0.25, 1.5);
      const qMaxW = getQuestionMaxImageWidth(q);
      const refOrigW = resolveUnifiedRefOrigWidth(qMaxW, safeColW, q, 0);
      const unifiedRatio = (safeColW / Math.max(1, refOrigW)) * scale;

      let modified = false;
      let visibleImgCount = 0;
      let totalImgsRenderH = 0;
      for (let imgIdx = 0; imgIdx < imgs.length; imgIdx++) {
        if (q.deletedImages?.[imgIdx]) continue;
        const origSrc = imgs[imgIdx].getAttribute('src') || '';
        if (!origSrc) continue;

        const baseCrop = normalizeCropRect(q.imageCrops?.[imgIdx]);
        let dim = getImageDimensions(origSrc);
        let imgEl = null;
        if (!dim) {
          try {
            imgEl = await loadImageElementAsync(origSrc);
            if (imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
              dim = { w: imgEl.naturalWidth, h: imgEl.naturalHeight };
              imageDimCache.set(origSrc, dim);
            }
          } catch { continue; }
        }
        if (!dim) continue;
        // 跳过行内数学/化学公式图（不应计入多图拆列或超长图切分）
        if (isTrueInlineSymbol(imgs[imgIdx], dim.w, dim.h)) continue;
        visibleImgCount++;
        const effW = baseCrop ? Math.max(1, Math.round(dim.w * baseCrop.w)) : dim.w;
        const effH = baseCrop ? Math.max(1, Math.round(dim.h * baseCrop.h)) : dim.h;
        const manualW = resolveManualImageWidth(q.imageWidths?.[imgIdx], safeColW);
        const renderW = Number.isFinite(manualW) && manualW > 0
          ? clampNum(manualW, 20, safeColW)
          : clampNum(Math.round(effW * unifiedRatio), 18, safeColW);
        const renderH = renderW * (effH / Math.max(1, effW));
        totalImgsRenderH += renderH;

        if (normalizeSplitPoints(q.imageSplits?.[imgIdx]).length > 0) continue;
        if (renderH <= maxSingleImgH) continue;

        if (!imgEl) {
          try { imgEl = await loadImageElementAsync(origSrc); } catch { continue; }
        }
        const analysis = detectWhitespaceBandsFromImage(imgEl, baseCrop);
        const numParts = Math.max(2, Math.min(5, Math.ceil(renderH / (usableH * 0.78))));
        const cuts = suggestSplitPointsForAnalysis(analysis, numParts);
        if (!cuts.length) continue;

        const bounds = [0, ...cuts, 1];
        for (let s = 0; s < bounds.length - 1; s++) {
          const sliceRect = computeSliceRect(baseCrop, bounds[s], bounds[s + 1]);
          if (sliceRect) {
            const url = renderCroppedDataUrlFromImage(imgEl, sliceRect);
            if (url) croppedImageCache.set(getCropCacheKey(origSrc, sliceRect), url);
          }
        }
        if (!q.imageSplits || typeof q.imageSplits !== 'object') q.imageSplits = {};
        q.imageSplits[imgIdx] = cuts;
        migrateImageLayoutToSlices(q, imgIdx, cuts.length + 1);
        modified = true;
        splitCount++;
      }
      if (visibleImgCount >= 2 && totalImgsRenderH > usableH * 0.88 && !q.splitAcrossCols) {
        q.splitAcrossCols = true;
        modified = true;
        splitCount++;
      }
      if (modified) {
        recordAndSyncSharedOverride(q);
      }
      if (onProgress && (qi % 4 === 0 || qi === uniqueQs.length - 1)) {
        await onProgress(qi + 1, uniqueQs.length, splitCount);
      }
    }
    return splitCount;
  }

  async function autoSplitOverflowingImages() {
    if (state.batchBusy) return;
    syncActiveBatchDoc();
    const docs = Array.isArray(state.batchDocs) && state.batchDocs.length
      ? state.batchDocs
      : (state.questions.length ? [{ questions: state.questions }] : []);
    if (!docs.length) {
      notify('请先导入或添加错题', 'info');
      return;
    }

    state.batchBusy = true;
    showBusyOverlay('正在检测并沿空白处拆分超长题目与图片…', '正在准备图片尺寸…', 0);
    await yieldFrame();

    try {
      await ensureAllImageDimensionsLoaded(docs);
      const splitCount = await ensureOverflowingTallImagesSplit(docs, {
        resetNoAutoSplit: true,
        onProgress: async (done, total, splits) => {
          showBusyOverlay('正在检测并沿空白处拆分超长题目与图片…', `${done} / ${total} 题（已拆分 ${splits} 处）`, Math.round((done / Math.max(1, total)) * 100));
          await yieldFrame();
        }
      });
      if (splitCount > 0) {
        loadActiveBatchDocIntoEditor();
        if (Array.isArray(state.batchDocs) && state.batchDocs.length > 1) updateBatchSummaryStats();
        renderAll();
        notify(`已自动拆分 ${splitCount} 处超长题目/图片，跨栏/跨页排布已生效（并同步全班同题）！`, 'success');
      } else {
        notify('当前没有超出单页高度的超长题目或图片；若需手工拆分，请点击图片右上角的「拆分」按钮。', 'info');
      }
    } finally {
      hideBusyOverlay();
      state.batchBusy = false;
    }
  }

  function getQuestionMaxImageWidth(q) {
    if (!q) return 0;
    const holder = document.createElement('div');
    holder.innerHTML = q.stemHtml || '';
    const imgs = Array.from(holder.querySelectorAll('img'));
    let maxW = 0;
    imgs.forEach((img, imgIdx) => {
      if (q.deletedImages?.[imgIdx]) return;
      const src = img.getAttribute('src') || '';
      const dim = getImageDimensions(src);
      if (!dim) return;
      const crop = normalizeCropRect(q.imageCrops?.[imgIdx]);
      const effW = crop ? Math.max(1, Math.round(dim.w * crop.w)) : dim.w;
      const effH = crop ? Math.max(1, Math.round(dim.h * crop.h)) : dim.h;
      if (isTrueInlineSymbol(img, effW, effH)) return;
      if (effW > maxW) maxW = effW;
    });
    return maxW;
  }

  function expandQuestionIntoRenderParts(q, { forceSplitBetweenImages = false } = {}) {
    const hasImgSplit = hasActiveImageSplits(q);
    const splitCols = Boolean(q.splitAcrossCols || forceSplitBetweenImages);
    if (!hasImgSplit && !splitCols) {
      return [{
        partIdx: 0,
        partCount: 1,
        stemHtml: q.stemHtml,
        includeOptions: true,
        includeInlineAns: true,
        includeSpace: true,
        forcedMaxW: 0
      }];
    }

    const holder = document.createElement('div');
    holder.innerHTML = q.stemHtml || '';
    const allImgs = Array.from(holder.querySelectorAll('img'));
    allImgs.forEach((img, idx) => {
      img.dataset.mbImgIdx = String(idx);
    });

    const segments = [[]];
    let curHasVisible = false;
    let justPushedSharedLabel = false;

    function pushSegmentBreak() {
      if (segments[segments.length - 1].length > 0 && curHasVisible) {
        segments.push([]);
        curHasVisible = false;
        justPushedSharedLabel = false;
      }
    }

    function walkNodes(parent) {
      for (const node of Array.from(parent.childNodes)) {
        if (node.nodeType === Node.TEXT_NODE) {
          const text = node.textContent || '';
          if (text.trim()) {
            segments[segments.length - 1].push(escapeHtml(text));
            curHasVisible = true;
            justPushedSharedLabel = false;
          }
          continue;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        const tag = node.tagName.toLowerCase();
        if (tag === 'img') {
          const imgIdx = Number(node.dataset.mbImgIdx ?? 0);
          if (q.deletedImages?.[imgIdx]) continue;
          const src = node.getAttribute('src') || '';
          const alt = node.getAttribute('alt') || '';
          const cuts = normalizeSplitPoints(q.imageSplits?.[imgIdx]);
          if (cuts.length) {
            const bounds = [0, ...cuts, 1];
            const sliceCount = bounds.length - 1;
            for (let s = 0; s < sliceCount; s++) {
              if (s > 0) pushSegmentBreak();
              const imgHtml = `<div class="mb-split-img-slot"><img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" data-mb-img-idx="${imgIdx}" data-mb-slice-idx="${s}" data-mb-slice-count="${sliceCount}" data-mb-slice-start="${bounds[s]}" data-mb-slice-end="${bounds[s + 1]}"></div>`;
              segments[segments.length - 1].push(imgHtml);
              curHasVisible = true;
              justPushedSharedLabel = false;
            }
          } else {
            const dim = getImageDimensions(src);
            const isInlineFormula = node.dataset.mbIsFormula === '1'
              || (dim ? isTrueInlineSymbol(node, dim.w, dim.h) : false);
            if (isInlineFormula) {
              segments[segments.length - 1].push(node.outerHTML);
              curHasVisible = true;
              justPushedSharedLabel = false;
            } else {
              if (splitCols && curHasVisible && !justPushedSharedLabel) pushSegmentBreak();
              segments[segments.length - 1].push(`<div class="mb-split-img-slot">${node.outerHTML}</div>`);
              curHasVisible = true;
              justPushedSharedLabel = false;
            }
          }
          continue;
        }

        // 若该容器内部包含需要拆分的非公式图片，则递归展开；否则原样保留整个节点（保证行内公式句子绝不被截断）
        const innerImgs = Array.from(node.querySelectorAll('img'));
        const containsSplitTarget = innerImgs.some(im => {
          const idx = Number(im.dataset.mbImgIdx ?? 0);
          if (q.deletedImages?.[idx]) return false;
          if (normalizeSplitPoints(q.imageSplits?.[idx]).length > 0) return true;
          if (!splitCols) return false;
          const dim = getImageDimensions(im.getAttribute('src') || '');
          const isInlineFormula = im.dataset.mbIsFormula === '1'
            || (dim ? isTrueInlineSymbol(im, dim.w, dim.h) : false);
          return !isInlineFormula;
        });

        if (containsSplitTarget) {
          walkNodes(node);
        } else {
          segments[segments.length - 1].push(node.outerHTML);
          if (node.classList?.contains('mb-shared-stem-label')) {
            curHasVisible = true;
            justPushedSharedLabel = true;
          } else if (stripText(node.innerHTML) || innerImgs.some(im => !q.deletedImages?.[Number(im.dataset.mbImgIdx ?? 0)])) {
            curHasVisible = true;
            justPushedSharedLabel = false;
          }
        }
      }
    }

    walkNodes(holder);

    const nonEmptyHtmls = segments
      .map(parts => parts.join(''))
      .filter(html => Boolean(stripText(html)) || /<(?:img|svg|table)\b/i.test(html));

    if (nonEmptyHtmls.length <= 1) {
      return [{
        partIdx: 0,
        partCount: 1,
        stemHtml: nonEmptyHtmls[0] || q.stemHtml,
        includeOptions: true,
        includeInlineAns: true,
        includeSpace: true,
        forcedMaxW: 0
      }];
    }

    const forcedMaxW = getQuestionMaxImageWidth(q);
    return nonEmptyHtmls.map((html, i) => ({
      partIdx: i,
      partCount: nonEmptyHtmls.length,
      stemHtml: html,
      includeOptions: i === nonEmptyHtmls.length - 1,
      includeInlineAns: i === nonEmptyHtmls.length - 1,
      includeSpace: i === nonEmptyHtmls.length - 1,
      forcedMaxW
    }));
  }

  function getImageLayoutKey(img, imgIdx) {
    const sliceIdx = img?.dataset?.mbSliceIdx;
    if (sliceIdx !== undefined && sliceIdx !== '') {
      return `${imgIdx}:s${sliceIdx}`;
    }
    return String(imgIdx);
  }

  function readImageWidthEntry(q, layoutKey, imgIdx) {
    if (!q?.imageWidths || typeof q.imageWidths !== 'object') return undefined;
    if (Object.prototype.hasOwnProperty.call(q.imageWidths, layoutKey)) {
      return q.imageWidths[layoutKey];
    }
    const baseKey = String(imgIdx);
    if (layoutKey !== baseKey && Object.prototype.hasOwnProperty.call(q.imageWidths, baseKey)) {
      return q.imageWidths[baseKey];
    }
    return undefined;
  }

  function readImageOffsetEntry(q, layoutKey) {
    if (!q?.imageOffsets || typeof q.imageOffsets !== 'object') return undefined;
    if (Object.prototype.hasOwnProperty.call(q.imageOffsets, layoutKey)) {
      return q.imageOffsets[layoutKey];
    }
    return undefined;
  }

  function migrateImageLayoutToSlices(q, imgIdx, sliceCount) {
    const baseKey = String(imgIdx);
    const prefix = `${baseKey}:s`;
    if (q.imageWidths && typeof q.imageWidths === 'object') {
      if (Object.prototype.hasOwnProperty.call(q.imageWidths, baseKey)) {
        const baseVal = q.imageWidths[baseKey];
        for (let s = 0; s < sliceCount; s++) {
          const sk = `${prefix}${s}`;
          if (!Object.prototype.hasOwnProperty.call(q.imageWidths, sk)) {
            q.imageWidths[sk] = typeof baseVal === 'object' && baseVal !== null ? clonePlain(baseVal) : baseVal;
          }
        }
        delete q.imageWidths[baseKey];
      }
      for (const k of Object.keys(q.imageWidths)) {
        if (!k.startsWith(prefix)) continue;
        const sIdx = Number(k.slice(prefix.length));
        if (!Number.isInteger(sIdx) || sIdx < 0 || sIdx >= sliceCount) {
          delete q.imageWidths[k];
        }
      }
    }
    if (q.imageOffsets && typeof q.imageOffsets === 'object') {
      if (Object.prototype.hasOwnProperty.call(q.imageOffsets, baseKey)) {
        delete q.imageOffsets[baseKey];
      }
      for (const k of Object.keys(q.imageOffsets)) {
        if (!k.startsWith(prefix)) continue;
        const sIdx = Number(k.slice(prefix.length));
        if (!Number.isInteger(sIdx) || sIdx < 0 || sIdx >= sliceCount) {
          delete q.imageOffsets[k];
        }
      }
    }
  }

  function clearSliceLayoutEntries(q, imgIdx = null) {
    const isMatch = (k) => (imgIdx === null ? /^\d+:s\d+$/.test(k) : k.startsWith(`${imgIdx}:s`));
    for (const map of [q?.imageWidths, q?.imageOffsets]) {
      if (!map || typeof map !== 'object') continue;
      for (const k of Object.keys(map)) {
        if (isMatch(k)) delete map[k];
      }
    }
  }

  function applySmartImageSizing(block, colW, q, forcedMaxW = 0, interactive = false, docPaperW = 0) {
    const imgs = Array.from(block.querySelectorAll('img'));
    if (!imgs.length) return;
    const scale = clampNum((state.layout.imageScale / 100) * ((q.imageScale || 100) / 100), 0.25, 1.5);
    const fontSizePx = state.layout.fontSize * (96 / 72);
    const safeColW = Math.max(160, colW - 4);

    const entries = imgs.map((img, domIdx) => {
      const imgIdx = img.dataset.mbImgIdx !== undefined && img.dataset.mbImgIdx !== ''
        ? Number(img.dataset.mbImgIdx)
        : domIdx;
      img.dataset.mbImgIdx = String(imgIdx);
      const origSrc = img.dataset.mbOrigSrc || img.getAttribute('src') || '';
      // 仅交互预览模式保留原图地址供裁剪/拆分弹窗使用，非交互测量与批量导出禁止在 DOM 属性中重复存储大体积 base64
      if (interactive) {
        img.dataset.mbOrigSrc = origSrc;
      } else if (img.hasAttribute('data-mb-orig-src')) {
        img.removeAttribute('data-mb-orig-src');
      }

      if (q.deletedImages?.[imgIdx]) {
        img.dataset.mbDeleted = '1';
        img.style.display = 'none';
        return { img, imgIdx, deleted: true, dim: null, inlineSym: false };
      }

      const baseCrop = normalizeCropRect(q.imageCrops?.[imgIdx]);
      const hasSlice = img.dataset.mbSliceStart !== undefined && img.dataset.mbSliceEnd !== undefined;
      const effectiveCrop = hasSlice
        ? computeSliceRect(baseCrop, Number(img.dataset.mbSliceStart), Number(img.dataset.mbSliceEnd))
        : baseCrop;

      let dim = getImageDimensions(origSrc);
      if (!dim && img.naturalWidth > 0 && img.naturalHeight > 0 && img.getAttribute('src') === origSrc) {
        dim = { w: img.naturalWidth, h: img.naturalHeight };
        imageDimCache.set(origSrc, dim);
      }
      if (!dim) probeImageSrc(origSrc);

      let effDim = dim;
      if (effectiveCrop) {
        const croppedUrl = ensureCroppedImage(origSrc, effectiveCrop);
        if (croppedUrl) {
          img.setAttribute('src', croppedUrl);
          const croppedDim = getImageDimensions(croppedUrl);
          if (croppedDim) effDim = croppedDim;
        }
        if (dim && (!effDim || effDim === dim)) {
          effDim = {
            w: Math.max(1, Math.round(dim.w * effectiveCrop.w)),
            h: Math.max(1, Math.round(dim.h * effectiveCrop.h))
          };
        }
      }

      return { img, imgIdx, deleted: false, dim: effDim, hasSlice, inlineSym: false, meta: null };
    });

    // 若某段落仅包含已删除的图片且无文字，将其整段折叠隐藏避免留下空白占位
    for (const entry of entries) {
      if (!entry.deleted) continue;
      const soloParent = getSoloImageParent(entry.img);
      if (soloParent) {
        soloParent.style.display = 'none';
      } else {
        const parent = entry.img.parentElement;
        if (parent && (parent.tagName === 'P' || parent.tagName === 'DIV') && !parent.classList.contains('mb-q-stem') && !stripText(parent)) {
          const remainingVisible = Array.from(parent.querySelectorAll('img')).some(elImg => elImg.dataset.mbDeleted !== '1');
          if (!remainingVisible) parent.style.display = 'none';
        }
      }
    }

    const { baseSingleLineNatH } = classifyBlockInlineFormulas(entries);
    const stemEl = block.querySelector('.mb-q-stem');
    const stemHasProseText = Boolean(stemEl && stripText(stemEl).length >= 8);

    let qMaxW = Number(forcedMaxW) || 0;
    for (const entry of entries) {
      if (!entry.deleted && entry.dim && !entry.inlineSym && entry.dim.w > qMaxW) {
        qMaxW = entry.dim.w;
      }
    }

    // 整套错题（按同卷主流页宽，已剔除极端超宽离群图）保持统一缩放比例，短题不会因拉满栏宽而字变大；
    // 个别超宽离群图则通过 Math.max(qMaxW, paperW) 仅自身等比压回栏宽，不连累其他题变小
    const refOrigW = resolveUnifiedRefOrigWidth(qMaxW, safeColW, q, docPaperW);
    const unifiedRatio = (safeColW / Math.max(1, refOrigW)) * scale;

    for (const entry of entries) {
      const { img, imgIdx, deleted, dim, inlineSym } = entry;
      if (deleted || !dim) continue;
      const nw = dim.w;
      const nh = dim.h;
      img.dataset.mbSized = '1';
      // 显式写入宽高属性与 aspect-ratio，确保图片在尚未完成异步解码时也能在离屏测量阶段同步返回精确高度（绝不测出 0px）
      img.setAttribute('width', String(nw));
      img.setAttribute('height', String(nh));
      img.style.aspectRatio = `${nw} / ${nh}`;

      const layoutKey = getImageLayoutKey(img, imgIdx);
      const resolvedOff = resolveImageOffset(readImageOffsetEntry(q, layoutKey), safeColW);
      const ox = resolvedOff.x;
      const oy = resolvedOff.y;

      // 若用户手动拖拽过本题该图（或拆分后的该段）宽度，优先使用对应独立宽度（按栏宽比例自适应）
      const manualW = resolveManualImageWidth(readImageWidthEntry(q, layoutKey, imgIdx), safeColW);
      if (Number.isFinite(manualW) && manualW > 0) {
        const clampedW = Math.round(clampNum(manualW, 20, safeColW));
        const renderedH = Math.max(12, Math.round(clampedW * (nh / Math.max(1, nw))));
        img.dataset.mbRenderH = String(renderedH);
        img.style.width = `${clampedW}px`;
        img.style.height = 'auto';
        img.style.maxWidth = '100%';
        img.style.maxHeight = 'none';
        if (inlineSym || img.closest('.mb-q-option')) {
          img.style.display = 'inline-block';
          img.style.verticalAlign = 'middle';
          img.style.margin = '2px 4px 2px 0';
        } else {
          img.style.display = 'block';
          img.style.margin = '2px 0';
          applyImageOffsetLayout(img, img, imgIdx, ox, oy, renderedH);
        }
        continue;
      }

      if (inlineSym) {
        const box = computeInlineFormulaBox(entry, fontSizePx, scale, safeColW, baseSingleLineNatH);
        img.dataset.mbInlineFormula = '1';
        img.dataset.mbRenderH = String(box.targetH);
        img.style.width = `${box.targetW}px`;
        img.style.height = `${box.targetH}px`;
        img.style.maxWidth = '100%';
        img.style.maxHeight = 'none';
        img.style.display = 'inline-block';
        img.style.verticalAlign = box.verticalAlign;
        img.style.margin = '0 1px';
        continue;
      }

      const rawTargetW = Math.round(nw * unifiedRatio);

      if (img.closest('.mb-q-option')) {
        const optWrap = img.closest('.mb-q-options');
        const cols = optWrap?.classList.contains('cols-4') ? 4 : (optWrap?.classList.contains('cols-2') ? 2 : 1);
        const optMaxW = Math.max(48, Math.floor((safeColW - (cols - 1) * 10) / cols) - 20);
        const targetW = clampNum(rawTargetW, 18, optMaxW);
        const renderedH = Math.max(12, Math.round(targetW * (nh / Math.max(1, nw))));
        img.dataset.mbRenderH = String(renderedH);
        img.style.width = `${targetW}px`;
        img.style.height = 'auto';
        img.style.maxWidth = '100%';
        img.style.maxHeight = 'none';
        img.style.display = 'inline-block';
        img.style.verticalAlign = 'middle';
        continue;
      }

      const inInlineAnswer = Boolean(img.closest('.mb-q-answer'));
      let maxAllowedW = inInlineAnswer ? Math.max(120, safeColW - 16) : safeColW;
      // 含正文文字的 Word 解析题里，若小插图（如 130x101 几何示意图）带有明确的较小原设计宽，则保留适度放大上限避免小插图撑满整栏失真；
      // 纯图片扫描题（无 origW 或 origW 较大）依然按最宽图拉满栏宽
      const authoredW = entry.meta?.origW || 0;
      if (!inInlineAnswer && stemHasProseText && authoredW > 0 && authoredW < safeColW * 0.82) {
        const authoredCap = Math.round(authoredW * (fontSizePx / 14) * scale * 1.15);
        maxAllowedW = Math.min(maxAllowedW, Math.max(80, authoredCap));
      }
      let targetW = clampNum(rawTargetW, 18, maxAllowedW);
      let renderedH = Math.max(12, Math.round(targetW * (nh / Math.max(1, nw))));
      // 若用户手动选择「合图」禁止拆分，兜底按单页最大高度等比缩放，避免图片冲出 A4 页脚覆盖下一页
      if (q._noAutoSplit) {
        const padPx = Math.ceil(state.layout.marginMm * MM_TO_PX);
        const maxPageImgH = Math.max(220, A4_PRINT_H - padPx * 2 - (state.layout.showFooter ? 34 : 0) - PAGE_BOTTOM_SAFE_PX - 56);
        if (renderedH > maxPageImgH) {
          targetW = Math.max(18, Math.floor(maxPageImgH * (nw / Math.max(1, nh))));
          renderedH = Math.max(12, Math.round(targetW * (nh / Math.max(1, nw))));
        }
      }
      img.dataset.mbRenderH = String(renderedH);
      img.style.width = `${targetW}px`;
      img.style.height = 'auto';
      img.style.maxWidth = '100%';
      img.style.maxHeight = 'none';

      // 默认左对齐（不强制居中），支持用户自由向右上拖动叠放到第一张图空白处
      const parentBox = img.parentElement;
      const siblingImgs = parentBox ? parentBox.querySelectorAll(':scope > img, :scope > .mb-img-wrap').length : 1;
      if (siblingImgs >= 2 && targetW <= maxAllowedW * 0.48 && ox === 0 && oy === 0) {
        img.style.display = 'inline-block';
        img.style.verticalAlign = 'middle';
        img.style.margin = '2px 6px 2px 0';
      } else {
        img.style.display = 'block';
        img.style.margin = '2px 0';
        applyImageOffsetLayout(img, img, imgIdx, ox, oy, renderedH);
      }
    }
  }

  function buildQuestionElement(q, idx, total, { interactive = false, isTwoCol = false, colWidth = 340, part = null, docPaperW = 0 } = {}) {
    const isContPart = Boolean(part && part.partIdx > 0);
    const stemHtml = part ? part.stemHtml : q.stemHtml;
    const includeOptions = part ? part.includeOptions : true;
    const includeInlineAns = part ? part.includeInlineAns : true;
    const includeSpace = part ? part.includeSpace : true;
    const forcedMaxW = part ? (Number(part.forcedMaxW) || 0) : 0;

    const block = document.createElement('article');
    block.className = `mb-q-block${isContPart ? ' is-cont-part' : ''}`;
    block.dataset.qid = q.id;
    if (part) block.dataset.partIdx = String(part.partIdx);

    const imgMaxH = Math.round(320 * (state.layout.imageScale / 100) * ((q.imageScale || 100) / 100));
    block.style.setProperty('--mb-img-max-h', `${imgMaxH}px`);

    const metaParts = [];
    if (!isContPart && state.layout.showMeta) {
      if (q.source) metaParts.push(`<span class="mb-q-meta">${escapeHtml(q.source)}</span>`);
      if (q.studentResult) metaParts.push(`<span class="mb-q-meta${q.isWrong ? ' is-wrong' : ''}">${escapeHtml(q.studentResult)}</span>`);
    }

    let optionsHtml = '';
    if (includeOptions) {
      const validOptions = Array.isArray(q.options) ? q.options.filter(o => hasRichOptionHtml(o?.html)) : [];
      if (validOptions.length) {
        const optCols = decideOptionCols(validOptions, isTwoCol && !q.spanFull);
        optionsHtml = `<div class="mb-q-options cols-${optCols}">` + validOptions.map(o =>
          `<div class="mb-q-option"><span class="mb-q-opt-label">${escapeHtml(o.title)}.</span><div class="mb-q-opt-body">${o.html}</div></div>`
        ).join('') + '</div>';
      }
    }

    let inlineAnsHtml = '';
    if (includeInlineAns && state.layout.answerMode === 'inline' && (q.answer || (state.layout.showAnalysis && q.analysisHtml))) {
      const parts = [];
      const cleanAns = compactAnswerHtml(q.answer);
      const cleanAna = compactAnswerHtml(q.analysisHtml);
      if (cleanAns) parts.push(`<strong>答案：</strong>${cleanAns}`);
      if (state.layout.showAnalysis && cleanAna && !(cleanAns && richContains(cleanAns, cleanAna))) {
        parts.push(`<strong>解析：</strong>${cleanAna}`);
      }
      if (parts.length) inlineAnsHtml = `<div class="mb-q-answer">${parts.join('<br>')}</div>`;
    }

    const spaceH = includeSpace ? (q.spacePx === null || q.spacePx === undefined ? state.layout.defaultSpacePx : q.spacePx) : 0;
    const spaceHtml = spaceH > 0 ? `<div class="mb-q-space" style="height:${spaceH}px"></div>` : '';

    let toolsHtml = '';
    if (interactive) {
      const deletedImgCount = q.deletedImages
        ? Object.values(q.deletedImages).filter(Boolean).length
        : 0;
      const hasAnySplit = hasActiveImageSplits(q) || Boolean(q.splitAcrossCols);
      const stemImgMatches = (String(q.stemHtml || '').match(/<img\b(?![^>]*\bdata-mb-is-formula="1")/gi) || []).length;
      if (isContPart) {
        toolsHtml = `
          <div class="mb-q-tools" data-qid="${escapeHtml(q.id)}">
            <button type="button" data-act="clear-splits" class="is-on" title="取消本题所有跨栏/跨页拆分">合图还原</button>
          </div>
        `;
      } else {
        toolsHtml = `
          <div class="mb-q-tools" data-qid="${escapeHtml(q.id)}">
            <span class="mb-q-drag-handle" data-drag-idx="${idx}" title="按住拖动调整题目顺序">⠿ 拖动</span>
            ${idx > 0 ? '<button type="button" data-act="up" title="上移一题">↑</button>' : ''}
            ${idx < total - 1 ? '<button type="button" data-act="down" title="下移一题">↓</button>' : ''}
            ${state.layout.columns === 2 ? `<button type="button" data-act="span" class="${q.spanFull ? 'is-on' : ''}" title="切换通栏/单栏">${q.spanFull ? '通栏' : '单栏'}</button>` : ''}
            <button type="button" data-act="img-" title="缩小本题配图">图-</button>
            <button type="button" data-act="img+" title="放大本题配图">图+</button>
            <button type="button" data-act="sp-" title="减少本题留白">白-</button>
            <button type="button" data-act="sp+" title="增加本题留白">白+</button>
            ${stemImgMatches >= 2 ? `<button type="button" data-act="toggle-col-split" class="${q.splitAcrossCols ? 'is-on' : ''}" title="允许本题多张图片分别跨列/跨页排布">${q.splitAcrossCols ? '已拆列' : '拆列'}</button>` : ''}
            ${hasAnySplit ? '<button type="button" data-act="clear-splits" class="is-on" title="取消本题所有长图/跨页拆分">合图</button>' : ''}
            ${deletedImgCount > 0 ? `<button type="button" data-act="restore-imgs" class="is-on" title="恢复本题已删除的图片">复图(${deletedImgCount})</button>` : ''}
            <button type="button" data-act="brk" class="${q.pageBreakBefore ? 'is-on' : ''}" title="在此题前强制换页">换页</button>
            <button type="button" data-act="edit" title="编辑本题">编</button>
            <button type="button" data-act="del" class="is-del" title="移除本题">删</button>
          </div>
        `;
      }
    }

    block.innerHTML = `
      ${toolsHtml}
      <div class="mb-q-head">
        <span class="mb-q-no${isContPart ? ' is-cont' : ''}">${idx + 1}.${isContPart ? '（续）' : ''}</span>
        ${metaParts.join('')}
      </div>
      <div class="mb-q-stem">${stemHtml}</div>
      ${optionsHtml}
      ${inlineAnsHtml}
      ${spaceHtml}
    `;

    applySmartImageSizing(block, colWidth, q, forcedMaxW, interactive, docPaperW);

    if (interactive) {
      if (state.selectedQuestionId === q.id) {
        block.classList.add('is-selected');
      }
      attachInteractiveImageResizers(block, colWidth, q);
      block.addEventListener('click', e => {
        if (e.target.closest('.mb-q-tools') || e.target.closest('.mb-img-resizer') || e.target.closest('.mb-img-actions')) return;
        selectQuestionOnPage(q.id);
      });
      block.querySelector('.mb-q-drag-handle')?.addEventListener('pointerdown', e => {
        startQuestionPointerDrag(e, idx, 'page', block);
      });
      block.querySelector('.mb-q-tools')?.addEventListener('click', e => {
        const btn = e.target.closest('button[data-act]');
        if (!btn) return;
        e.stopPropagation();
        handleQuestionAction(q.id, btn.dataset.act);
      });
    }
    return block;
  }

  function selectQuestionOnPage(qid) {
    state.selectedQuestionId = qid || null;
    document.querySelectorAll('#mbCanvasStage .mb-q-block').forEach(node => {
      node.classList.toggle('is-selected', Boolean(qid && node.dataset.qid === qid));
    });
    document.querySelectorAll('#mbCanvasStage .mb-page-wrap').forEach(wrap => {
      wrap.classList.toggle('has-selected-q', Boolean(wrap.querySelector('.mb-q-block.is-selected')));
    });
    document.querySelectorAll('#mbQuestionList .mb-q-list-item').forEach(node => {
      node.classList.toggle('is-selected', Boolean(qid && node.dataset.qid === qid));
    });
  }

  // 统一 Pointer Events 拖动调序（同时支持平板触屏与桌面鼠标）
  function startQuestionPointerDrag(e, fromIdx, mode, sourceEl) {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();

    const q = state.questions[fromIdx];
    if (!q) return;

    const selector = mode === 'page' ? '#mbCanvasStage .mb-q-block' : '#mbQuestionList .mb-q-list-item';
    const ghost = document.createElement('div');
    ghost.className = 'mb-drag-ghost';
    ghost.textContent = `拖动调整：第 ${fromIdx + 1} 题`;
    ghost.style.left = `${e.clientX}px`;
    ghost.style.top = `${e.clientY}px`;
    document.body.appendChild(ghost);
    document.body.classList.add('mb-is-q-dragging');
    sourceEl?.classList.add('is-dragging');

    let dropTargetIdx = -1;
    let dropAfter = false;
    let lastTargetEl = null;
    let lastClientY = e.clientY;
    let autoScrollRaf = 0;

    const clearHighlight = () => {
      if (lastTargetEl) {
        lastTargetEl.classList.remove('is-drop-before', 'is-drop-after');
        lastTargetEl = null;
      }
    };

    const runAutoScroll = () => {
      autoScrollRaf = 0;
      const listEl = mode === 'list' ? el('mbQuestionList') : null;
      const edge = 48;
      let scrolled = false;
      if (listEl && !listEl.classList.contains('is-expanded') && listEl.scrollHeight > listEl.clientHeight) {
        const lr = listEl.getBoundingClientRect();
        if (lastClientY < lr.top + edge) {
          listEl.scrollTop -= Math.max(4, Math.round(((lr.top + edge) - lastClientY) * 0.35));
          scrolled = true;
        } else if (lastClientY > lr.bottom - edge) {
          listEl.scrollTop += Math.max(4, Math.round((lastClientY - (lr.bottom - edge)) * 0.35));
          scrolled = true;
        }
      } else {
        if (lastClientY < edge) {
          window.scrollBy(0, -Math.max(6, Math.round((edge - lastClientY) * 0.4)));
          scrolled = true;
        } else if (lastClientY > window.innerHeight - edge) {
          window.scrollBy(0, Math.max(6, Math.round((lastClientY - (window.innerHeight - edge)) * 0.4)));
          scrolled = true;
        }
      }
      if (scrolled) {
        autoScrollRaf = requestAnimationFrame(runAutoScroll);
      }
    };

    const onMove = ev => {
      lastClientY = ev.clientY;
      ghost.style.left = `${ev.clientX}px`;
      ghost.style.top = `${ev.clientY}px`;
      if (!autoScrollRaf) autoScrollRaf = requestAnimationFrame(runAutoScroll);
      const hitList = document.elementsFromPoint(ev.clientX, ev.clientY);
      const targetEl = hitList.find(elNode => elNode.matches?.(selector));
      clearHighlight();
      if (!targetEl) {
        dropTargetIdx = -1;
        return;
      }
      const targetQid = targetEl.dataset.qid;
      const idx = state.questions.findIndex(item => item.id === targetQid);
      if (idx === -1 || idx === fromIdx) {
        dropTargetIdx = -1;
        return;
      }
      const rect = targetEl.getBoundingClientRect();
      dropAfter = ev.clientY > rect.top + rect.height / 2;
      dropTargetIdx = idx;
      lastTargetEl = targetEl;
      targetEl.classList.add(dropAfter ? 'is-drop-after' : 'is-drop-before');
    };

    const cleanup = () => {
      if (autoScrollRaf) {
        cancelAnimationFrame(autoScrollRaf);
        autoScrollRaf = 0;
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      clearHighlight();
      sourceEl?.classList.remove('is-dragging');
      document.body.classList.remove('mb-is-q-dragging');
      ghost.remove();
    };

    const onUp = () => {
      const targetIdx = dropTargetIdx;
      const after = dropAfter;
      cleanup();
      if (targetIdx >= 0 && targetIdx !== fromIdx) {
        let insertAt = after ? targetIdx + 1 : targetIdx;
        const [moved] = state.questions.splice(fromIdx, 1);
        if (fromIdx < insertAt) insertAt -= 1;
        state.questions.splice(insertAt, 0, moved);
        state.selectedQuestionId = moved.id;
        syncActiveBatchDoc();
        renderAll();
      }
    };

    const onCancel = () => cleanup();

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp, { once: true });
    window.addEventListener('pointercancel', onCancel, { once: true });
  }

  function attachInteractiveImageResizers(block, colWidth, q) {
    const safeColW = Math.max(160, colWidth - 4);
    const imgs = Array.from(block.querySelectorAll('img'));
    for (const img of imgs) {
      if (img.dataset.mbDeleted === '1') continue;
      if (img.dataset.mbInlineFormula === '1') continue;
      if (!img.parentNode || img.parentNode.classList?.contains('mb-img-wrap')) continue;
      const imgIdx = Number(img.dataset.mbImgIdx ?? 0);
      const layoutKey = getImageLayoutKey(img, imgIdx);
      const sliceCount = Number(img.dataset.mbSliceCount) || 0;
      const origSrc = img.dataset.mbOrigSrc || img.getAttribute('src') || '';
      const isBlockImg = img.style.display === 'block';
      const wrap = document.createElement('span');
      const renderedH = Number(img.dataset.mbRenderH) || 60;
      const renderedW = parseFloat(img.style.width) || 120;
      const isCompactImg = renderedH < 38 || renderedW < 92;
      wrap.className = `mb-img-wrap${isBlockImg ? ' is-block' : ''}${isCompactImg ? ' is-compact-img' : ''}`;
      img.parentNode.insertBefore(wrap, img);
      wrap.appendChild(img);

      const initOff = resolveImageOffset(readImageOffsetEntry(q, layoutKey), safeColW);
      const initOx = initOff.x;
      const initOy = initOff.y;

      if (isBlockImg) {
        img.style.margin = '0';
        img.style.position = '';
        img.style.left = '';
        img.style.zIndex = '';
        applyImageOffsetLayout(wrap, img, imgIdx, initOx, initOy, renderedH);
      }

      const tip = document.createElement('span');
      tip.className = 'mb-img-size-tip';
      wrap.appendChild(tip);

      // 单图悬浮快捷操作：裁剪 / 拆分 / 删除（仅在题目选中时展示，兼容触控）
      const isSlicedImg = img.dataset.mbSliceStart !== undefined && img.dataset.mbSliceEnd !== undefined;
      const imgActions = document.createElement('span');
      imgActions.className = 'mb-img-actions';
      imgActions.innerHTML = `
        <button type="button" class="mb-img-act-btn" data-img-act="crop" title="裁剪该图片">裁剪</button>
        <button type="button" class="mb-img-act-btn" data-img-act="split" title="沿空白处切开长图，跨栏或跨页排布">${isSlicedImg ? '调拆分' : '拆分'}</button>
        <button type="button" class="mb-img-act-btn is-del" data-img-act="delete" title="删除该图片（可在题目工具栏恢复）">删图</button>
      `;
      imgActions.addEventListener('pointerdown', e => {
        e.stopPropagation();
      });
      imgActions.addEventListener('click', e => {
        const btn = e.target.closest('button[data-img-act]');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        const act = btn.dataset.imgAct;
        if (act === 'crop') {
          openImageCropModal(q, imgIdx, origSrc);
        } else if (act === 'split') {
          openImageSplitModal(q, imgIdx, origSrc);
        } else if (act === 'delete') {
          if (!q.deletedImages || typeof q.deletedImages !== 'object') q.deletedImages = {};
          q.deletedImages[imgIdx] = true;
          recordAndSyncSharedOverride(q);
          syncActiveBatchDoc();
          renderAll();
          notify('已删除该图片（可在题目工具栏点击「复图」恢复，已同步同题）', 'info');
        }
      });
      wrap.appendChild(imgActions);

      const handle = document.createElement('span');
      handle.className = 'mb-img-resizer';
      handle.title = '拖动右下角调整图片大小，双击恢复自动大小';
      wrap.appendChild(handle);

      // 双击图片主体恢复默认位置（并同步到其他同学的同题）
      img.addEventListener('dblclick', e => {
        e.preventDefault();
        e.stopPropagation();
        if (q.imageOffsets && q.imageOffsets[layoutKey]) {
          delete q.imageOffsets[layoutKey];
          recordAndSyncSharedOverride(q);
          syncActiveBatchDoc();
          renderAll();
          notify('已恢复该图片默认位置（已同步同题）', 'info');
        }
      });

      // 按住图片主体自由拖动位置（支持向右移动并向上叠放到第一张图上方空白处）
      img.addEventListener('pointerdown', e => {
        if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
        // 仅在题目已选中时拦截触屏滚动进行拖图；未选中时轻点先选中题目
        if (state.selectedQuestionId !== q.id && e.pointerType !== 'mouse') return;
        e.preventDefault();
        e.stopPropagation();

        const scale = Math.max(0.2, currentPreviewScale || 1);
        const startClientX = e.clientX;
        const startClientY = e.clientY;
        const curOff = resolveImageOffset(readImageOffsetEntry(q, layoutKey), safeColW);
        const origOx = curOff.x;
        const origOy = curOff.y;

        const imgRect = img.getBoundingClientRect();
        const blockRect = block.getBoundingClientRect();
        const imgW = Math.max(18, imgRect.width / scale);
        const imgH = Math.max(12, imgRect.height / scale);
        const naturalTopInBlock = (imgRect.top - blockRect.top) / scale - origOy;

        const minX = -20;
        const maxX = Math.max(0, Math.round(safeColW - imgW + 12));
        const minY = -Math.max(0, Math.round(naturalTopInBlock + 6));
        const maxY = 240;

        let latestX = origOx;
        let latestY = origOy;
        let moved = false;

        try { img.setPointerCapture(e.pointerId); } catch {}

        const onMove = ev => {
          const rawDx = ev.clientX - startClientX;
          const rawDy = ev.clientY - startClientY;
          if (!moved && Math.hypot(rawDx, rawDy) < 4) return;
          if (!moved) {
            moved = true;
            if (state.selectedQuestionId !== q.id) selectQuestionOnPage(q.id);
            if (!isBlockImg) {
              wrap.classList.add('is-block');
              img.style.display = 'block';
              img.style.margin = '0';
            }
            wrap.classList.add('is-moving');
            document.body.classList.add('mb-is-img-moving');
          }
          latestX = Math.round(clampNum(origOx + rawDx / scale, minX, maxX));
          latestY = Math.round(clampNum(origOy + rawDy / scale, minY, maxY));
          applyImageOffsetLayout(wrap, img, imgIdx, latestX, latestY, Math.round(imgH));
          tip.textContent = `X:${latestX >= 0 ? '+' : ''}${latestX} Y:${latestY >= 0 ? '+' : ''}${latestY}`;
        };

        const onUp = ev => {
          try { img.releasePointerCapture(ev.pointerId); } catch {}
          img.removeEventListener('pointermove', onMove);
          img.removeEventListener('pointerup', onUp);
          img.removeEventListener('pointercancel', onUp);
          wrap.classList.remove('is-moving');
          document.body.classList.remove('mb-is-img-moving');
          if (!moved) {
            selectQuestionOnPage(q.id);
            return;
          }
          if (!q.imageOffsets || typeof q.imageOffsets !== 'object') q.imageOffsets = {};
          q.imageOffsets[layoutKey] = { x: latestX, y: latestY, baseColW: safeColW };
          recordAndSyncSharedOverride(q);
          syncActiveBatchDoc();
          scheduleRelayout();
        };

        img.addEventListener('pointermove', onMove);
        img.addEventListener('pointerup', onUp);
        img.addEventListener('pointercancel', onUp);
      });

      handle.addEventListener('dblclick', e => {
        e.preventDefault();
        e.stopPropagation();
        if (sliceCount > 1 && q.imageWidths && Object.prototype.hasOwnProperty.call(q.imageWidths, String(imgIdx))) {
          migrateImageLayoutToSlices(q, imgIdx, sliceCount);
        }
        if (q.imageWidths && q.imageWidths[layoutKey] !== undefined) {
          delete q.imageWidths[layoutKey];
          recordAndSyncSharedOverride(q);
          syncActiveBatchDoc();
          renderAll();
          notify('已恢复该图片自动大小（已同步同题）', 'info');
        }
      });

      handle.addEventListener('pointerdown', e => {
        e.preventDefault();
        e.stopPropagation();
        const scale = Math.max(0.2, currentPreviewScale || 1);
        const rect = img.getBoundingClientRect();
        const startW = Math.max(20, rect.width / scale);
        const startH = Math.max(12, rect.height / scale);
        const aspect = startH / Math.max(1, startW);
        const startX = e.clientX;
        let latestW = Math.round(startW);

        wrap.classList.add('is-resizing');
        document.body.classList.add('mb-is-img-resizing');
        tip.textContent = `${latestW}px`;
        try { handle.setPointerCapture(e.pointerId); } catch {}

        const onMove = ev => {
          const dx = (ev.clientX - startX) / scale;
          latestW = Math.round(clampNum(startW + dx, 20, safeColW));
          img.style.width = `${latestW}px`;
          img.style.height = 'auto';
          img.style.maxHeight = 'none';
          const newH = Math.round(latestW * aspect);
          img.dataset.mbRenderH = String(newH);
          const curOff = resolveImageOffset(readImageOffsetEntry(q, layoutKey), safeColW);
          if (curOff.y) {
            applyImageOffsetLayout(wrap, img, imgIdx, curOff.x, curOff.y, newH);
          }
          tip.textContent = `${latestW}px`;
        };

        const onUp = ev => {
          try { handle.releasePointerCapture(ev.pointerId); } catch {}
          handle.removeEventListener('pointermove', onMove);
          handle.removeEventListener('pointerup', onUp);
          handle.removeEventListener('pointercancel', onUp);
          wrap.classList.remove('is-resizing');
          document.body.classList.remove('mb-is-img-resizing');
          if (!q.imageWidths || typeof q.imageWidths !== 'object') q.imageWidths = {};
          if (sliceCount > 1 && Object.prototype.hasOwnProperty.call(q.imageWidths, String(imgIdx))) {
            migrateImageLayoutToSlices(q, imgIdx, sliceCount);
          }
          q.imageWidths[layoutKey] = { w: latestW, baseColW: safeColW };
          recordAndSyncSharedOverride(q);
          syncActiveBatchDoc();
          scheduleRelayout();
        };

        handle.addEventListener('pointermove', onMove);
        handle.addEventListener('pointerup', onUp);
        handle.addEventListener('pointercancel', onUp);
      });
    }
  }

  function handleQuestionAction(qid, act) {
    const idx = state.questions.findIndex(q => q.id === qid);
    if (idx === -1) return;
    const q = state.questions[idx];

    if (act === 'up' && idx > 0) {
      [state.questions[idx - 1], state.questions[idx]] = [state.questions[idx], state.questions[idx - 1]];
    } else if (act === 'down' && idx < state.questions.length - 1) {
      [state.questions[idx + 1], state.questions[idx]] = [state.questions[idx], state.questions[idx + 1]];
    } else if (act === 'span') {
      q.spanFull = !q.spanFull;
      recordAndSyncSharedOverride(q);
    } else if (act === 'img-') {
      q.imageScale = Math.max(30, (q.imageScale || 100) - 15);
      recordAndSyncSharedOverride(q);
    } else if (act === 'img+') {
      q.imageScale = Math.min(130, (q.imageScale || 100) + 15);
      recordAndSyncSharedOverride(q);
    } else if (act === 'sp-') {
      const cur = q.spacePx === null ? state.layout.defaultSpacePx : q.spacePx;
      q.spacePx = Math.max(0, cur - 16);
      recordAndSyncSharedOverride(q);
    } else if (act === 'sp+') {
      const cur = q.spacePx === null ? state.layout.defaultSpacePx : q.spacePx;
      q.spacePx = Math.min(200, cur + 16);
      recordAndSyncSharedOverride(q);
    } else if (act === 'toggle-col-split') {
      q.splitAcrossCols = !q.splitAcrossCols;
      q._noAutoSplit = !q.splitAcrossCols;
      recordAndSyncSharedOverride(q);
      notify(q.splitAcrossCols ? '已允许本题多图跨列 / 跨页排布（已同步同题）' : '已关闭本题多图跨列拆分（已同步同题）', 'info');
    } else if (act === 'clear-splits') {
      q.imageSplits = {};
      q.splitAcrossCols = false;
      q._noAutoSplit = true;
      clearSliceLayoutEntries(q, null);
      recordAndSyncSharedOverride(q);
      notify('已取消本题跨栏 / 跨页拆分，还原整图（已同步同题）', 'info');
    } else if (act === 'restore-imgs') {
      q.deletedImages = {};
      recordAndSyncSharedOverride(q);
      notify('已恢复本题已删除的图片（已同步同题）', 'info');
    } else if (act === 'brk') {
      q.pageBreakBefore = !q.pageBreakBefore;
    } else if (act === 'edit') {
      openQuestionModal(q.id);
      return;
    } else if (act === 'del') {
      state.questions.splice(idx, 1);
    }
    syncActiveBatchDoc();
    renderAll();
  }

  // =========================================================================
  // 精确测量与 A4 自动分页引擎（支持单栏、双栏、通栏跨列、文末答案汇总）
  // =========================================================================
  function applyAnswerKeyImageSizing(container, colW, q, maxUsableH, docPaperW = 0) {
    const imgs = Array.from(container.querySelectorAll('img'));
    if (!imgs.length) return;
    const safeColW = Math.max(140, colW - 4);
    const maxImgH = Math.max(140, (maxUsableH || 860) - 42);
    const scale = clampNum((state.layout.imageScale / 100) * ((q?.imageScale || 100) / 100), 0.25, 1.5);
    const fontSizePx = 9.5 * (96 / 72);

    const entries = imgs.map(img => {
      const src = img.getAttribute('src') || '';
      let dim = getImageDimensions(src);
      if (!dim && img.naturalWidth > 0 && img.naturalHeight > 0) {
        dim = { w: img.naturalWidth, h: img.naturalHeight };
        imageDimCache.set(src, dim);
      }
      if (!dim) probeImageSrc(src);
      return { img, dim, deleted: false, hasSlice: false, inlineSym: false, meta: null };
    });

    const { baseSingleLineNatH } = classifyBlockInlineFormulas(entries);

    let maxW = 0;
    for (const e of entries) {
      if (e.dim && !e.inlineSym && e.dim.w > maxW) maxW = e.dim.w;
    }
    // 与题干保持同套主流页宽比例（已剔除超宽离群图），保证答案配图字号统一
    const refOrigW = resolveUnifiedRefOrigWidth(maxW, safeColW, q, docPaperW);
    const ratio = (safeColW / Math.max(1, refOrigW)) * scale;

    for (const entry of entries) {
      const { img, dim, inlineSym } = entry;
      img.style.maxWidth = '100%';
      if (!dim) {
        img.style.width = 'auto';
        img.style.height = 'auto';
        img.style.maxHeight = `${Math.min(260, maxImgH)}px`;
        continue;
      }
      img.dataset.mbSized = '1';
      img.setAttribute('width', String(dim.w));
      img.setAttribute('height', String(dim.h));
      img.style.aspectRatio = `${dim.w} / ${dim.h}`;
      if (inlineSym) {
        const box = computeInlineFormulaBox(entry, fontSizePx, scale, safeColW, baseSingleLineNatH);
        img.dataset.mbInlineFormula = '1';
        img.style.width = `${box.targetW}px`;
        img.style.height = `${box.targetH}px`;
        img.style.maxHeight = `${maxImgH}px`;
        img.style.display = 'inline-block';
        img.style.verticalAlign = box.verticalAlign;
        img.style.margin = '0 1px';
        continue;
      }
      let targetW = Math.round(clampNum(dim.w * ratio, 18, safeColW));
      const targetH = Math.round(targetW * (dim.h / Math.max(1, dim.w)));
      if (targetH > maxImgH) {
        targetW = Math.max(18, Math.floor(maxImgH * (dim.w / Math.max(1, dim.h))));
      }
      img.style.width = `${Math.min(targetW, safeColW)}px`;
      img.style.height = 'auto';
      img.style.maxHeight = `${maxImgH}px`;
      img.style.display = 'block';
      img.style.margin = '3px 0';
    }
  }

  function measureDocItems(doc, measureCache = null) {
    const stage = el('mbMeasureStage');
    // 使用打印态 210x297mm 向下取整尺寸与向上取整边距，保证测量宽度/高度绝不乐观于真实渲染与 PDF 裁切边界
    const padPx = Math.ceil(state.layout.marginMm * MM_TO_PX);
    const contentW = A4_PRINT_W - padPx * 2;
    const isTwoCol = state.layout.columns === 2;
    const colW = isTwoCol ? Math.floor((contentW - 18) / 2) : contentW;

    stage.style.setProperty('--mb-font-size', `${state.layout.fontSize}pt`);
    stage.style.setProperty('--mb-line-height', String(state.layout.lineHeight));
    stage.style.setProperty('--mb-gap', `${state.layout.gapPx}px`);
    stage.innerHTML = '';

    // 批量构建需要测量的离屏 DOM，再一次性读取 getBoundingClientRect()，避免反复强制回流卡顿
    // 每位学生的标题/副标题长度可能不同（折行高度可能变化），页眉单独测量以确保第 1 页绝不溢出
    let headerNode = null;
    let headerH = 0;
    if (state.layout.showHeader) {
      headerNode = buildHeaderEl(doc);
      headerNode.style.width = `${contentW}px`;
      stage.appendChild(headerNode);
    }

    let footerNode = null;
    let footerH = 0;
    if (state.layout.showFooter) {
      if (measureCache && measureCache.footerH !== null) {
        footerH = measureCache.footerH;
      } else {
        footerNode = buildFooterEl(1, 1);
        footerNode.style.width = `${contentW}px`;
        stage.appendChild(footerNode);
      }
    }

    const qHeights = new Map();
    const qPartsMap = new Map();
    const qPartHeights = new Map();
    const pendingQBoxes = [];
    const docPaperW = computeDocFallbackPaperWidth(doc);
    doc.questions.forEach((q, idx) => {
      const baseKey = measureCache ? `${getQuestionMeasureCacheKey(q)}|pw:${Number(q.examPaperW) || docPaperW}` : '';
      const cachedAuto = measureCache && baseKey ? measureCache.autoPartsByKey.get(baseKey) : null;
      if (cachedAuto) {
        qPartsMap.set(q.id, cachedAuto.parts);
        let sum = 0;
        cachedAuto.parts.forEach((p, pi) => {
          const h = cachedAuto.heights[pi];
          qPartHeights.set(`${q.id}::p${p.partIdx}`, h);
          sum += h;
        });
        qHeights.set(q.id, sum + state.layout.gapPx * Math.max(0, cachedAuto.parts.length - 1));
        return;
      }

      const parts = expandQuestionIntoRenderParts(q);
      qPartsMap.set(q.id, parts);
      const itemW = (isTwoCol && !q.spanFull) ? colW : contentW;

      let allCached = Boolean(measureCache && baseKey);
      let cachedTotal = 0;
      if (allCached) {
        for (const p of parts) {
          const pk = `${baseKey}#p${p.partIdx}`;
          if (!measureCache.qHeightByKey.has(pk)) {
            allCached = false;
            break;
          }
          const h = measureCache.qHeightByKey.get(pk);
          qPartHeights.set(`${q.id}::p${p.partIdx}`, h);
          cachedTotal += h;
        }
      }
      if (allCached) {
        qHeights.set(q.id, cachedTotal + state.layout.gapPx * Math.max(0, parts.length - 1));
        return;
      }

      for (const p of parts) {
        const box = document.createElement('div');
        box.style.width = `${itemW}px`;
        const qEl = buildQuestionElement(q, idx, doc.questions.length, { interactive: false, isTwoCol, colWidth: itemW, part: p, docPaperW });
        box.appendChild(qEl);
        stage.appendChild(box);
        pendingQBoxes.push({ q, part: p, cKey: baseKey ? `${baseKey}#p${p.partIdx}` : '', box });
      }
    });

    // 测量文末参考答案项（双栏模式下答案区也全程分栏排版，避免半页空白；题号严格按重排后的 1, 2, 3... 对应）
    const answerItems = [];
    let answerTitleNode = null;
    let answerTitleH = 0;
    const pendingAnsNodes = [];
    const isEndAnswer = state.layout.answerMode === 'end' || state.layout.answerMode === 'endPage';
    const isEndPageMode = state.layout.answerMode === 'endPage';
    const answerHeadingText = isEndPageMode && doc.title
      ? `参考答案与解析 · ${doc.title}`
      : '参考答案与解析';
    if (isEndAnswer) {
      const ansList = doc.questions
        .map((q, idx) => ({ q, displayNo: idx + 1 }))
        .filter(({ q }) => q.answer || (state.layout.showAnalysis && q.analysisHtml));
      if (ansList.length) {
        const ansColW = isTwoCol ? colW : contentW;
        const titleW = (isTwoCol && !isEndPageMode) ? ansColW : contentW;
        if (measureCache && measureCache.answerTitleH !== null && !isEndPageMode) {
          answerTitleH = measureCache.answerTitleH;
        } else {
          answerTitleNode = document.createElement('div');
          answerTitleNode.className = 'mb-answer-key-title';
          answerTitleNode.style.width = `${titleW}px`;
          answerTitleNode.textContent = answerHeadingText;
          stage.appendChild(answerTitleNode);
        }

        const estFooterH = footerH || (state.layout.showFooter ? 28 : 0);
        const maxAnsH = Math.max(200, A4_H - padPx * 2 - estFooterH - 36);
        const isShortCompactAnswer = (q) => {
          if (state.layout.showAnalysis && q.analysisHtml) return false;
          const a = compactAnswerHtml(q.answer);
          if (!a || /<(?:img|svg|table|br|div|p)\b/i.test(a)) return false;
          return stripText(a).length <= 24;
        };

        // 将连续的简短答案横向拼排在当前栏宽内（双栏下按分栏宽度折行并自动切块，既紧凑又不打断双栏流）
        let shortBucket = [];
        let shortBucketChars = 0;
        const maxBucketChars = isTwoCol ? 44 : 96;
        const maxBucketItems = isTwoCol ? 6 : 12;
        const flushShortBucket = () => {
          if (!shortBucket.length) return;
          const rowEl = document.createElement('div');
          rowEl.className = 'mb-answer-short-row';
          rowEl.style.width = `${ansColW}px`;
          rowEl.innerHTML = shortBucket.map(({ displayNo, html }) =>
            `<span class="mb-ans-chip"><strong>${displayNo}.</strong><span>${html}</span></span>`
          ).join('');
          stage.appendChild(rowEl);
          pendingAnsNodes.push({ kind: 'answerShortRow', spanFull: false, node: rowEl });
          shortBucket = [];
          shortBucketChars = 0;
        };

        for (const { q, displayNo } of ansList) {
          if (isShortCompactAnswer(q)) {
            const cleanShort = compactAnswerHtml(q.answer);
            const itemChars = String(displayNo).length + 2 + stripText(cleanShort).length;
            if (shortBucket.length >= maxBucketItems || (shortBucket.length > 0 && shortBucketChars + itemChars > maxBucketChars)) {
              flushShortBucket();
            }
            shortBucket.push({ displayNo, html: cleanShort });
            shortBucketChars += itemChars;
            continue;
          }
          flushShortBucket();
          const itemEl = document.createElement('div');
          itemEl.className = 'mb-answer-key-item';
          itemEl.style.width = `${ansColW}px`;
          const parts = [];
          const cleanAns = compactAnswerHtml(q.answer);
          const cleanAna = compactAnswerHtml(q.analysisHtml);
          if (cleanAns) parts.push(`<strong>${displayNo}.</strong> ${cleanAns}`);
          else parts.push(`<strong>${displayNo}.</strong>`);
          if (state.layout.showAnalysis && cleanAna && !(cleanAns && richContains(cleanAns, cleanAna))) {
            parts.push(`<span style="color:#4b5563">（解析：${cleanAna}）</span>`);
          }
          itemEl.innerHTML = parts.join(' ');
          applyAnswerKeyImageSizing(itemEl, ansColW, q, maxAnsH, docPaperW);
          stage.appendChild(itemEl);
          pendingAnsNodes.push({ kind: 'answerItem', spanFull: false, q, node: itemEl });
        }
        flushShortBucket();
      }
    }

    // 统一单次 layout 读取全部高度，避免循环中多次同步回流
    if (headerNode) {
      headerH = Math.ceil(headerNode.getBoundingClientRect().height) + 10;
    }
    if (footerNode) {
      footerH = Math.ceil(footerNode.getBoundingClientRect().height) + 6;
      if (measureCache && measureCache.footerH === null) measureCache.footerH = footerH;
    }
    for (const { q, part, cKey, box } of pendingQBoxes) {
      const h = Math.ceil(box.getBoundingClientRect().height) + 2;
      qPartHeights.set(`${q.id}::p${part.partIdx}`, h);
      if (measureCache && cKey) measureCache.qHeightByKey.set(cKey, h);
    }

    // 溢出自动防护：若某道多图题（或图+文题）整体超过单页可用高度，立即同步按图间边界拆分为多段跨页/跨列排布，避免冲出页面底部；
    // 若单张图片自身仍超过单页可用高度，则自动在后台沿空白带切分并刷新排版
    const baseUsableH = Math.max(200, A4_PRINT_H - padPx * 2 - footerH - PAGE_BOTTOM_SAFE_PX);
    const maxSinglePageUsableH = baseUsableH;
    const overflowBoxesToRemeasure = [];
    const autoSplitQs = [];
    doc.questions.forEach((q, idx) => {
      if (q._noAutoSplit) return;
      const curParts = qPartsMap.get(q.id) || [];
      if (curParts.length === 1) {
        const singleH = qPartHeights.get(`${q.id}::p0`) || 0;
        if (singleH > maxSinglePageUsableH) {
          const autoParts = expandQuestionIntoRenderParts(q, { forceSplitBetweenImages: true });
          if (autoParts.length > 1) {
            qPartsMap.set(q.id, autoParts);
            autoSplitQs.push({ q, parts: autoParts });
            const itemW = (isTwoCol && !q.spanFull) ? colW : contentW;
            for (const ap of autoParts) {
              const box = document.createElement('div');
              box.style.width = `${itemW}px`;
              const qEl = buildQuestionElement(q, idx, doc.questions.length, { interactive: false, isTwoCol, colWidth: itemW, part: ap, docPaperW });
              box.appendChild(qEl);
              stage.appendChild(box);
              overflowBoxesToRemeasure.push({ q, part: ap, itemW, box });
            }
          }
        }
      }
    });
    for (const { q, part, box } of overflowBoxesToRemeasure) {
      const h = Math.ceil(box.getBoundingClientRect().height) + 2;
      qPartHeights.set(`${q.id}::p${part.partIdx}`, h);
    }
    if (measureCache && autoSplitQs.length) {
      for (const { q, parts } of autoSplitQs) {
        const bk = `${getQuestionMeasureCacheKey(q)}|pw:${Number(q.examPaperW) || docPaperW}`;
        if (bk) {
          measureCache.autoPartsByKey.set(bk, {
            parts,
            heights: parts.map(p => qPartHeights.get(`${q.id}::p${p.partIdx}`) || 60)
          });
        }
      }
    }

    // 对拆分图间后仍超出单页高度的单张超长图，自动触发空白带切分
    for (const q of doc.questions) {
      if (q._noAutoSplit) continue;
      const parts = qPartsMap.get(q.id) || [];
      const itemW = (isTwoCol && !q.spanFull) ? colW : contentW;
      for (const p of parts) {
        const ph = qPartHeights.get(`${q.id}::p${p.partIdx}`) || 0;
        if (ph <= maxSinglePageUsableH) continue;
        const holder = document.createElement('div');
        holder.innerHTML = p.stemHtml || '';
        const imgs = Array.from(holder.querySelectorAll('img'));
        for (let i = 0; i < imgs.length; i++) {
          const im = imgs[i];
          const imgIdx = im.dataset.mbImgIdx !== undefined && im.dataset.mbImgIdx !== '' ? Number(im.dataset.mbImgIdx) : i;
          if (q.deletedImages?.[imgIdx]) continue;
          if (normalizeSplitPoints(q.imageSplits?.[imgIdx]).length > 0) continue;
          const origSrc = im.getAttribute('src') || '';
          if (origSrc) {
            scheduleAutoSplitSingleTallImage(q, imgIdx, origSrc, maxSinglePageUsableH, itemW, ph);
          }
        }
      }
    }

    for (const q of doc.questions) {
      if (qHeights.has(q.id) && !overflowBoxesToRemeasure.some(o => o.q === q)) continue;
      const parts = qPartsMap.get(q.id) || [];
      let sum = 0;
      for (const p of parts) sum += (qPartHeights.get(`${q.id}::p${p.partIdx}`) || 60);
      qHeights.set(q.id, sum + state.layout.gapPx * Math.max(0, parts.length - 1));
    }
    if (answerTitleNode) {
      answerTitleH = Math.ceil(answerTitleNode.getBoundingClientRect().height) + 6;
      if (measureCache && !isEndPageMode && measureCache.answerTitleH === null) {
        measureCache.answerTitleH = answerTitleH;
      }
    }
    for (const entry of pendingAnsNodes) {
      answerItems.push({
        kind: entry.kind,
        spanFull: entry.spanFull,
        q: entry.q,
        html: entry.node.innerHTML,
        height: Math.ceil(entry.node.getBoundingClientRect().height) + 2
      });
    }

    stage.innerHTML = '';
    return { padPx, contentW, colW, headerH, footerH, baseUsableH, docPaperW, qHeights, qPartsMap, qPartHeights, answerTitleH, answerHeadingText, answerItems };
  }

  function paginateDocument(doc, measureCache = null) {
    const m = measureDocItems(doc, measureCache);
    const isTwoCol = state.layout.columns === 2;
    const gap = state.layout.gapPx;
    const baseUsableH = m.baseUsableH;

    const pages = [];
    let curPage = null;

    function startPage(isFirst) {
      const usableH = Math.max(200, baseUsableH - (isFirst ? m.headerH : 0));
      curPage = {
        isFirst,
        usableH,
        y: 0,
        usedArea: 0,
        totalArea: usableH * m.contentW,
        segments: [], // { type: 'full', kind, item } | { type: 'cols', left: [], right: [], leftH, rightH }
        activeCols: null
      };
      pages.push(curPage);
    }

    function flushCols() {
      if (!curPage || !curPage.activeCols) return;
      const seg = curPage.activeCols;
      const segH = Math.max(seg.leftH, seg.rightH);
      curPage.y += (curPage.segments.length > 1 ? gap : 0) + segH;
      curPage.activeCols = null;
    }

    function ensureCols(isCompactAns = false) {
      if (!curPage.activeCols || curPage.activeCols.isCompactAns !== isCompactAns) {
        flushCols();
        const seg = { type: 'cols', isCompactAns, left: [], right: [], leftH: 0, rightH: 0 };
        curPage.segments.push(seg);
        curPage.activeCols = seg;
      }
      return curPage.activeCols;
    }

    function placeFlowItem(item, h, spanFull, forceBreak, customGap = gap, isCompactAns = false, minFollowH = 0) {
      if (!curPage) startPage(true);
      if (forceBreak && curPage.segments.length > 0) {
        flushCols();
        startPage(false);
      }

      const effGap = customGap;
      if (!isTwoCol || spanFull) {
        flushCols();
        const needed = (curPage.segments.length > 0 ? effGap : 0) + h + (minFollowH > 0 ? minFollowH : 0);
        if (curPage.y + needed > curPage.usableH && curPage.segments.length > 0) {
          startPage(false);
        }
        const addGap = curPage.segments.length > 0 ? effGap : 0;
        curPage.segments.push({ type: 'full', item });
        curPage.y += addGap + h;
        curPage.usedArea += Math.min(h, curPage.usableH) * m.contentW;
        return;
      }

      // 双栏流式排版：若已有活动双栏段则直接续排（让文末答案紧接填满右半页空白，不再另起通栏段浪费半页）
      let seg = curPage.activeCols || ensureCols(isCompactAns);
      const segBaseY = curPage.y + (curPage.segments.length > 1 ? gap : 0);
      const availH = curPage.usableH - segBaseY;
      const isAnsItem = item.kind === 'answerTitle' || item.kind === 'answerShortRow' || item.kind === 'answerItem';
      const colGapFor = colItems => {
        if (!colItems.length) return 0;
        const prev = colItems[colItems.length - 1];
        const prevIsAns = prev.kind === 'answerTitle' || prev.kind === 'answerShortRow' || prev.kind === 'answerItem';
        return (isAnsItem && prevIsAns) ? effGap : gap;
      };

      // 先填左栏，一旦右栏已开始排布则顺延右栏，严格保证从左栏到右栏的阅读顺序
      if (!seg.right.length) {
        const leftNeed = seg.leftH + colGapFor(seg.left) + h;
        if (leftNeed + minFollowH <= availH) {
          seg.left.push(item);
          seg.leftH = leftNeed;
          curPage.usedArea += h * m.colW;
          return;
        }
      }
      const rightNeed = seg.rightH + colGapFor(seg.right) + h;
      if (rightNeed + minFollowH <= availH) {
        seg.right.push(item);
        seg.rightH = rightNeed;
        curPage.usedArea += h * m.colW;
        return;
      }
      // 如果当前页是空的但单题比整页高，硬放入左栏避免死循环
      if (curPage.segments.length === 1 && !seg.left.length && !seg.right.length) {
        seg.left.push(item);
        seg.leftH = h;
        curPage.usedArea += Math.min(h, availH) * m.colW;
        return;
      }
      flushCols();
      startPage(false);
      seg = ensureCols(isCompactAns);
      seg.left.push(item);
      seg.leftH = h;
      curPage.usedArea += Math.min(h, curPage.usableH) * m.colW;
    }

    doc.questions.forEach((q, idx) => {
      const parts = m.qPartsMap.get(q.id) || [{ partIdx: 0, partCount: 1, stemHtml: q.stemHtml, includeOptions: true, includeInlineAns: true, includeSpace: true, forcedMaxW: 0 }];
      for (const p of parts) {
        const partH = m.qPartHeights.get(`${q.id}::p${p.partIdx}`) || m.qHeights.get(q.id) || 60;
        placeFlowItem(
          { kind: 'question', q, part: p, idx, total: doc.questions.length },
          partH,
          q.spanFull,
          p.partIdx === 0 && q.pageBreakBefore
        );
      }
    });

    // 文末参考答案汇总：双栏模式下全程分栏（end 模式紧接题末续排填满右栏空白；endPage 模式另起一页后双栏排布）
    if (m.answerItems.length) {
      const ansGap = Math.min(4, gap);
      const startNewPageForAnswers = state.layout.answerMode === 'endPage';
      const firstAnsH = Math.min(m.answerItems[0]?.height || 0, 140);
      const titleMinFollow = firstAnsH > 0 ? ansGap + firstAnsH : 0;
      placeFlowItem(
        { kind: 'answerTitle', text: m.answerHeadingText },
        m.answerTitleH,
        startNewPageForAnswers,
        startNewPageForAnswers,
        ansGap,
        true,
        titleMinFollow
      );
      for (const ans of m.answerItems) {
        if (ans.kind === 'answerShortRow') {
          placeFlowItem({ kind: 'answerShortRow', html: ans.html }, ans.height, false, false, ansGap, true);
        } else {
          placeFlowItem({ kind: 'answerItem', html: ans.html }, ans.height, false, false, ansGap, true);
        }
      }
    }

    flushCols();

    const pageResults = pages.map((p, i) => ({
      ...p,
      pageNo: i + 1,
      pageCount: pages.length,
      utilization: Math.min(100, Math.round((p.usedArea / Math.max(1, p.totalArea)) * 100))
    }));

    return { meta: m, pages: pageResults };
  }

  // =========================================================================
  // ⚡ 智能紧凑重排算法（按大题组整体打包的 First-Fit Decreasing，绝不打乱同一大题的多个小题）
  // =========================================================================
  function buildPackingUnits(questions, heights, gap) {
    const infos = questions.map(q => resolveQuestionGroupInfo(q));
    const groupMeta = new Map();
    infos.forEach((info, idx) => {
      if (!info.key) return;
      let entry = groupMeta.get(info.key);
      if (!entry) {
        entry = { count: 0, hasSub: false, fromTree: false, isChenji: info.key.startsWith('cj:') };
        groupMeta.set(info.key, entry);
      }
      entry.count++;
      if (info.isSub) entry.hasSub = true;
      if (info.fromTree) entry.fromTree = true;
    });

    const units = [];
    const multiGroupMap = new Map();

    questions.forEach((q, idx) => {
      const info = infos[idx];
      const meta = info.key ? groupMeta.get(info.key) : null;
      const shouldGroup = Boolean(
        meta && meta.count >= 2 && (meta.fromTree || meta.hasSub || meta.isChenji)
      );
      if (shouldGroup) {
        let unit = multiGroupMap.get(info.key);
        if (!unit) {
          unit = { items: [], groupKey: info.key, groupLabel: info.label };
          multiGroupMap.set(info.key, unit);
          units.push(unit);
        }
        unit.items.push(q);
      } else {
        units.push({ items: [q], groupKey: '', groupLabel: '' });
      }
    });

    return units.map(u => {
      if (u.items.length > 1) {
        u.items.sort((a, b) => (a.originalIndex || 0) - (b.originalIndex || 0));
      }
      const totalH = u.items.reduce((sum, q) => sum + (heights.get(q.id) || 60), 0)
        + gap * Math.max(0, u.items.length - 1);
      const spanFull = u.items.some(q => q.spanFull);
      const minOrig = Math.min(...u.items.map(q => Number(q.originalIndex) || 0));
      return { ...u, h: totalH, spanFull, minOrig };
    });
  }

  function computeCompactPackedOrder(doc, measured = null) {
    const info = measured || paginateDocument(doc);
    const heights = info.meta.qHeights;
    const isTwoCol = state.layout.columns === 2;
    const gap = state.layout.gapPx;
    const usableNext = Math.max(200, info.meta.baseUsableH);
    const usableFirst = Math.max(200, usableNext - info.meta.headerH);

    // 将属于同一大题的多个小题合并为不可拆分的原子单元，确保重排后始终相邻且保持小题原序
    const units = buildPackingUnits(doc.questions, heights, gap);
    const remaining = [...units].sort((a, b) => {
      if (a.spanFull !== b.spanFull) return a.spanFull ? -1 : 1;
      if (b.h !== a.h) return b.h - a.h;
      return a.minOrig - b.minOrig;
    });

    const ordered = [];
    let pageIdx = 0;
    const slotsPerPage = isTwoCol ? 2 : 1;

    while (remaining.length) {
      let pageCap = pageIdx === 0 ? usableFirst : usableNext;

      // 先处理当前页顶部可容纳的通栏单元（在双栏模式下通栏会消耗整页两栏的共同可用高度）
      if (isTwoCol) {
        let placedFull = 0;
        while (remaining.length) {
          const extra = placedFull > 0 ? gap : 0;
          const fullIdx = remaining.findIndex(u => u.spanFull && u.h + extra <= pageCap);
          if (fullIdx === -1) break;
          const [picked] = remaining.splice(fullIdx, 1);
          ordered.push(...picked.items);
          pageCap = Math.max(0, pageCap - (picked.h + extra));
          placedFull++;
        }
        if (placedFull > 0 && pageCap > gap) pageCap -= gap;
      }

      if (pageCap <= 0 && remaining.length) {
        pageIdx++;
        continue;
      }

      for (let col = 0; col < slotsPerPage && remaining.length; col++) {
        let remH = pageCap;
        let placedInCol = 0;
        while (remaining.length) {
          const extra = placedInCol > 0 ? gap : 0;
          const fitIdx = remaining.findIndex(u => (!isTwoCol || !u.spanFull) && u.h + extra <= remH);
          if (fitIdx !== -1) {
            const [picked] = remaining.splice(fitIdx, 1);
            ordered.push(...picked.items);
            remH -= (picked.h + extra);
            placedInCol++;
          } else if (placedInCol === 0) {
            // 当前栏为空却没有任何单元可完全放入：优先选非通栏的最短单元，避免打断双栏结构
            let fallbackIdx = -1;
            if (isTwoCol) {
              for (let k = remaining.length - 1; k >= 0; k--) {
                if (!remaining[k].spanFull) { fallbackIdx = k; break; }
              }
            }
            if (fallbackIdx === -1) fallbackIdx = remaining.length - 1;
            const [picked] = remaining.splice(fallbackIdx, 1);
            ordered.push(...picked.items);
            break;
          } else {
            break;
          }
        }
      }
      pageIdx++;
    }
    ordered.forEach(q => { q.pageBreakBefore = false; });
    return ordered;
  }

  async function optimizePacking() {
    if (state.questions.length < 2) {
      notify('至少需要 2 道题才能进行智能紧凑重排', 'info');
      return;
    }
    const doc = { title: state.title, subtitle: state.subtitle, questions: state.questions };
    await ensureAllImageDimensionsLoaded([doc]);
    await prewarmCroppedImagesForDocs([doc]);
    await ensureOverflowingTallImagesSplit([doc]);

    const before = paginateDocument(doc);
    const beforePages = before.pages.length;
    const beforeAvg = Math.round(before.pages.reduce((s, p) => s + p.utilization, 0) / Math.max(1, beforePages));

    state.questions = computeCompactPackedOrder(doc, before);
    syncActiveBatchDoc();

    const after = paginateDocument({ title: state.title, subtitle: state.subtitle, questions: state.questions });
    const afterPages = after.pages.length;
    const afterAvg = Math.round(after.pages.reduce((s, p) => s + p.utilization, 0) / Math.max(1, afterPages));

    renderAll();
    if (afterPages < beforePages) {
      notify(`智能紧凑重排完成：页数由 ${beforePages} 页压缩至 ${afterPages} 页，平均利用率 ${beforeAvg}% → ${afterAvg}%！`, 'success');
    } else if (afterAvg > beforeAvg) {
      notify(`智能紧凑重排完成：平均页面利用率提升 ${beforeAvg}% → ${afterAvg}%`, 'success');
    } else {
      notify(`当前排版已较紧凑（共 ${afterPages} 页，平均利用率 ${afterAvg}%）`, 'info');
    }
  }

  function updateBatchSummaryStats(measureCache = null) {
    if (!Array.isArray(state.batchDocs) || state.batchDocs.length <= 1) {
      state.batchSummaryText = '';
      return { totalPages: 0, avgUtil: 0, studentCount: 0 };
    }
    const cache = measureCache || createBatchMeasureCache();
    let totalPages = 0;
    let totalUtil = 0;
    let activeStudents = 0;
    for (const doc of state.batchDocs) {
      if (!doc.questions?.length) continue;
      activeStudents++;
      const res = paginateDocument(doc, cache);
      totalPages += res.pages.length;
      for (const p of res.pages) totalUtil += p.utilization;
    }
    const avgUtil = totalPages > 0 ? Math.round(totalUtil / totalPages) : 0;
    state.batchSummaryText = activeStudents > 0
      ? `全员 ${activeStudents} 人共 ${totalPages} 页 · 均利用率 ${avgUtil}%`
      : '';
    return { totalPages, avgUtil, studentCount: activeStudents };
  }

  async function repackAllBatchDocs(reasonLabel = '') {
    if (state.batchBusy) return;
    if (!Array.isArray(state.batchDocs) || state.batchDocs.length <= 1) {
      optimizePacking();
      return;
    }
    syncActiveBatchDoc();

    const activeDocs = state.batchDocs.filter(d => d.questions?.length);
    if (!activeDocs.length) return;

    state.batchBusy = true;
    const totalStudents = activeDocs.length;
    const busyTitle = reasonLabel
      ? `正在为全部 ${totalStudents} 名学生应用「${reasonLabel}」并智能重排…`
      : `正在为全部 ${totalStudents} 名学生智能重排…`;

    showBusyOverlay(busyTitle, `0 / ${totalStudents} · 正在读取全班图片尺寸与裁剪缓存…`, 2);
    await yieldFrame();

    try {
      await ensureAllImageDimensionsLoaded(activeDocs);
      await prewarmCroppedImagesForDocs(activeDocs);
      await ensureOverflowingTallImagesSplit(activeDocs);

      const measureCache = createBatchMeasureCache();
      let beforePages = 0;
      let afterPages = 0;
      let afterUtilSum = 0;
      let lastYieldAt = performance.now();

      for (let i = 0; i < totalStudents; i++) {
        const doc = activeDocs[i];
        const before = paginateDocument(doc, measureCache);
        beforePages += before.pages.length;
        if (doc.questions.length >= 2) {
          doc.questions = computeCompactPackedOrder(doc, before);
        }
        // 复用同一次 measureCache，避免重复测量每道题高度
        const after = paginateDocument(doc, measureCache);
        afterPages += after.pages.length;
        for (const p of after.pages) afterUtilSum += p.utilization;

        if (performance.now() - lastYieldAt >= 28 || i === totalStudents - 1) {
          const pct = Math.round(((i + 1) / totalStudents) * 100);
          showBusyOverlay(busyTitle, `${i + 1} / ${totalStudents} · ${doc.studentName || ''}`, pct);
          await yieldFrame();
          lastYieldAt = performance.now();
        }
      }

      const avgUtil = afterPages > 0 ? Math.round(afterUtilSum / afterPages) : 0;
      state.batchSummaryText = `全员 ${totalStudents} 人共 ${afterPages} 页 · 均利用率 ${avgUtil}%`;
      loadActiveBatchDocIntoEditor();
      renderAll();

      const prefix = reasonLabel ? `已为全部 ${totalStudents} 名学生应用「${reasonLabel}」并智能重排` : `全员 ${totalStudents} 名学生智能重排完成`;
      if (afterPages < beforePages) {
        notify(`${prefix}：总页数 ${beforePages} → ${afterPages} 页，平均利用率 ${avgUtil}%！`, 'success');
      } else {
        notify(`${prefix}：共 ${afterPages} 页，平均利用率 ${avgUtil}%`, 'success');
      }
    } finally {
      hideBusyOverlay();
      state.batchBusy = false;
    }
  }

  async function applyDensityToAllStudents(densityKey) {
    if (state.batchBusy) return;
    const preset = DENSITY_PRESETS[densityKey];
    if (!preset) return;
    state.layout.density = densityKey;
    Object.assign(state.layout, preset);
    syncLayoutControls();

    const label = DENSITY_LABELS[densityKey] || densityKey;
    if (Array.isArray(state.batchDocs) && state.batchDocs.length > 1) {
      await repackAllBatchDocs(label);
    } else {
      scheduleRelayout();
      notify(`已切换为「${label}」排版模式`, 'info');
    }
  }

  // =========================================================================
  // 渲染：左侧题单 + 右侧真实 A4 纸张
  // =========================================================================
  function buildHeaderEl(doc) {
    const hdr = document.createElement('header');
    hdr.className = 'mb-a4-header';
    const sub = doc.subtitle || `日期：${todayStr()}  |  共 ${doc.questions.length} 道错题`;
    hdr.innerHTML = `
      <h1 class="mb-a4-header-title">${escapeHtml(doc.title || '学生错题集')}</h1>
      <div class="mb-a4-header-meta"><span>${escapeHtml(sub)}</span></div>
    `;
    return hdr;
  }

  function buildFooterEl(pageNo, pageCount) {
    const ftr = document.createElement('footer');
    ftr.className = 'mb-a4-footer';
    ftr.innerHTML = `
      <span>MyClass 学生错题集 · A4 打印版</span>
      <span>第 ${pageNo} 页 / 共 ${pageCount} 页</span>
    `;
    return ftr;
  }

  function renderQuestionList() {
    const listEl = el('mbQuestionList');
    const badge = el('mbQuestionCountBadge');
    if (!listEl) return;
    badge.textContent = `${state.questions.length} 题`;

    if (!state.questions.length) {
      listEl.innerHTML = '<p class="class-help" style="margin:0.2rem 0">暂无题目，可从晨计导入、手动添加或载入示例。</p>';
      return;
    }

    const groupCountMap = new Map();
    const resolvedInfos = state.questions.map(q => {
      const info = resolveQuestionGroupInfo(q);
      if (info.key) {
        let entry = groupCountMap.get(info.key);
        if (!entry) {
          entry = { count: 0, hasSub: false, fromTree: false, isChenji: info.key.startsWith('cj:') };
          groupCountMap.set(info.key, entry);
        }
        entry.count++;
        if (info.isSub) entry.hasSub = true;
        if (info.fromTree) entry.fromTree = true;
      }
      return info;
    });

    listEl.innerHTML = state.questions.map((q, idx) => {
      const snippet = stripText(q.stemHtml) || q.source || '（图片题）';
      const tags = [];
      const gInfo = resolvedInfos[idx];
      const gMeta = gInfo.key ? groupCountMap.get(gInfo.key) : null;
      if (gMeta && gMeta.count >= 2 && (gMeta.fromTree || gMeta.hasSub || gMeta.isChenji)) {
        tags.push(`<span class="mb-mini-tag" title="智能排版时将与同大题小题保持相邻不打乱">同大题${gInfo.label ? `·${escapeHtml(gInfo.label)}` : ''}</span>`);
      }
      if (q.spanFull) tags.push('<span class="mb-mini-tag is-accent">通栏</span>');
      if (q.imageScale !== 100) tags.push(`<span class="mb-mini-tag">图${q.imageScale}%</span>`);
      if (q.imageCrops && Object.keys(q.imageCrops).length) tags.push('<span class="mb-mini-tag is-accent">已裁剪</span>');
      if (hasActiveImageSplits(q) || q.splitAcrossCols) tags.push('<span class="mb-mini-tag is-accent">已拆页</span>');
      const delImgCnt = q.deletedImages ? Object.values(q.deletedImages).filter(Boolean).length : 0;
      if (delImgCnt > 0) tags.push(`<span class="mb-mini-tag">已删${delImgCnt}图</span>`);
      if (q.imageOffsets && Object.keys(q.imageOffsets).length) tags.push('<span class="mb-mini-tag is-accent">已移图</span>');
      if (q.imageWidths && Object.keys(q.imageWidths).length) tags.push('<span class="mb-mini-tag">已调图宽</span>');
      if (q.sharedKey && sharedQuestionOverrides.has(q.sharedKey)) tags.push('<span class="mb-mini-tag is-accent" title="其他同学包含此题时自动沿用此排版">同题共享</span>');
      if (q.spacePx !== null) tags.push(`<span class="mb-mini-tag">留白${q.spacePx}px</span>`);
      if (q.pageBreakBefore) tags.push('<span class="mb-mini-tag is-accent">前换页</span>');
      return `
        <div class="mb-q-list-item${state.selectedQuestionId === q.id ? ' is-selected' : ''}" data-index="${idx}" data-qid="${escapeHtml(q.id)}">
          <div class="mb-q-list-top">
            <span class="mb-q-list-drag" title="按住拖动调整顺序">⠿</span>
            <span class="mb-q-list-no">${idx + 1}.</span>
            <span class="mb-q-list-snippet" title="${escapeHtml(snippet)}">${escapeHtml(snippet)}</span>
          </div>
          ${tags.length ? `<div class="mb-q-list-tags">${tags.join('')}</div>` : ''}
          <div class="mb-q-list-controls">
            <button type="button" data-act="up" ${idx === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" data-act="down" ${idx === state.questions.length - 1 ? 'disabled' : ''}>↓</button>
            ${state.layout.columns === 2 ? `<button type="button" data-act="span" class="${q.spanFull ? 'is-on' : ''}">${q.spanFull ? '通栏' : '单栏'}</button>` : ''}
            <button type="button" data-act="img-">图-</button>
            <button type="button" data-act="img+">图+</button>
            <button type="button" data-act="sp+">留白+</button>
            <button type="button" data-act="brk" class="${q.pageBreakBefore ? 'is-on' : ''}">换页</button>
            <button type="button" data-act="edit">编</button>
            <button type="button" data-act="del" class="is-del">删</button>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.mb-q-list-item').forEach(item => {
      const qid = item.dataset.qid;
      const idx = Number(item.dataset.index);
      item.addEventListener('click', e => {
        if (e.target.closest('button[data-act]') || e.target.closest('.mb-q-list-drag')) return;
        selectQuestionOnPage(qid);
        const pageBlock = document.querySelector(`#mbCanvasStage .mb-q-block[data-qid="${CSS.escape(qid)}"]`);
        pageBlock?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      item.querySelector('.mb-q-list-drag')?.addEventListener('pointerdown', e => {
        startQuestionPointerDrag(e, idx, 'list', item);
      });
      item.querySelectorAll('button[data-act]').forEach(btn => {
        btn.addEventListener('click', () => handleQuestionAction(qid, btn.dataset.act));
      });
    });
  }

  function syncActiveBatchDoc() {
    if (!state.batchDocs || !state.batchDocs.length) return;
    const cur = state.batchDocs[state.batchIndex];
    if (!cur) return;
    cur.title = state.title;
    cur.subtitle = state.subtitle;
    cur.questions = state.questions;
  }

  function loadActiveBatchDocIntoEditor() {
    if (!state.batchDocs || !state.batchDocs.length) return;
    state.batchIndex = clampNum(state.batchIndex, 0, state.batchDocs.length - 1);
    const cur = state.batchDocs[state.batchIndex];
    state.title = cur.title;
    state.subtitle = cur.subtitle;
    state.questions = cur.questions;
    if (el('mbDocTitle')) el('mbDocTitle').value = state.title;
    if (el('mbDocSubtitle')) el('mbDocSubtitle').value = state.subtitle;
  }

  function selectBatchStudent(nextIdx) {
    if (!state.batchDocs || !state.batchDocs.length) return;
    syncActiveBatchDoc();
    state.batchIndex = clampNum(nextIdx, 0, state.batchDocs.length - 1);
    loadActiveBatchDocIntoEditor();
    renderAll();
  }

  function renderBatchBar() {
    const bar = el('mbBatchBar');
    if (!bar) return;
    const hasBatch = Array.isArray(state.batchDocs) && state.batchDocs.length > 1;
    bar.hidden = !hasBatch;
    if (!hasBatch) return;
    const total = state.batchDocs.length;
    el('mbBatchLabel').textContent = `批量学生 (${state.batchIndex + 1}/${total})`;
    el('mbBatchPrevBtn').disabled = state.batchIndex <= 0;
    el('mbBatchNextBtn').disabled = state.batchIndex >= total - 1;
    const zipBtn = el('mbBatchZipBtn');
    if (zipBtn && !state.batchZipExporting) {
      zipBtn.disabled = false;
      zipBtn.textContent = `一键下载全部 PDF (${total}人 ZIP)`;
    }
    el('mbBatchPrintAllBtn').textContent = `合并打印全部 (${total}人)`;
    el('mbBatchDensitySeg')?.querySelectorAll('button').forEach(b => {
      b.classList.toggle('is-active', b.dataset.density === state.layout.density);
    });
    const summaryBadge = el('mbBatchSummaryBadge');
    if (summaryBadge) {
      summaryBadge.hidden = !state.batchSummaryText;
      summaryBadge.textContent = state.batchSummaryText || '';
    }
    const sel = el('mbBatchStudentSelect');
    sel.innerHTML = state.batchDocs.map((d, i) => {
      const label = `${i + 1}. ${d.studentName || d.title}${d.studentCode ? ` (${d.studentCode})` : ''} · ${d.questions.length}题`;
      return `<option value="${i}"${i === state.batchIndex ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');
  }

  function buildDocPagesFragment(doc, { interactive = true, docPrefix = '', measureCache = null } = {}) {
    const isTwoCol = state.layout.columns === 2;
    const layout = paginateDocument(doc, measureCache);
    const padMm = state.layout.marginMm;
    const frag = document.createDocumentFragment();

    let totalUtil = 0;
    layout.pages.forEach(page => {
      totalUtil += page.utilization;
      const wrap = document.createElement('div');
      wrap.className = 'mb-page-wrap';

      if (interactive) {
        const utilClass = page.utilization >= 78 ? '' : (page.utilization >= 55 ? ' is-warn' : ' is-low');
        const badge = document.createElement('div');
        badge.className = 'mb-page-badge';
        badge.innerHTML = `
          <span>${docPrefix}第 ${page.pageNo} 页 / 共 ${page.pageCount} 页（A4 210×297mm）</span>
          <span class="mb-badge${utilClass}">页面利用率 ${page.utilization}%</span>
        `;
        wrap.appendChild(badge);
      }

      const scaler = document.createElement('div');
      scaler.className = 'mb-page-scaler';

      const sheet = document.createElement('section');
      sheet.className = 'mb-a4-page';
      sheet.style.padding = `${padMm}mm`;
      sheet.style.setProperty('--mb-font-size', `${state.layout.fontSize}pt`);
      sheet.style.setProperty('--mb-line-height', String(state.layout.lineHeight));
      sheet.style.setProperty('--mb-gap', `${state.layout.gapPx}px`);

      const inner = document.createElement('div');
      inner.className = 'mb-a4-inner';

      if (page.isFirst && state.layout.showHeader) {
        inner.appendChild(buildHeaderEl(doc));
      }

      const body = document.createElement('div');
      body.className = 'mb-a4-body';

      const renderItemNode = (item, itemColW) => {
        if (item.kind === 'question') {
          return buildQuestionElement(item.q, item.idx, item.total, { interactive, isTwoCol, colWidth: itemColW, part: item.part || null, docPaperW: layout.meta.docPaperW || 0 });
        }
        if (item.kind === 'answerTitle') {
          const t = document.createElement('h2');
          t.className = 'mb-answer-key-title';
          t.textContent = item.text || '参考答案与解析';
          return t;
        }
        if (item.kind === 'answerShortRow') {
          const r = document.createElement('div');
          r.className = 'mb-answer-short-row';
          r.innerHTML = item.html;
          return r;
        }
        if (item.kind === 'answerItem') {
          const a = document.createElement('div');
          a.className = 'mb-answer-key-item';
          a.innerHTML = item.html;
          return a;
        }
        return document.createElement('div');
      };

      for (const seg of page.segments) {
        if (seg.type === 'full') {
          body.appendChild(renderItemNode(seg.item, layout.meta.contentW));
        } else {
          const colsEl = document.createElement('div');
          colsEl.className = 'mb-a4-columns';
          const colClass = `mb-a4-col${seg.isCompactAns ? ' is-compact-ans' : ''}`;
          const leftEl = document.createElement('div');
          leftEl.className = colClass;
          seg.left.forEach(it => leftEl.appendChild(renderItemNode(it, layout.meta.colW)));
          const rightEl = document.createElement('div');
          rightEl.className = colClass;
          seg.right.forEach(it => rightEl.appendChild(renderItemNode(it, layout.meta.colW)));
          colsEl.appendChild(leftEl);
          colsEl.appendChild(rightEl);
          body.appendChild(colsEl);
        }
      }

      inner.appendChild(body);
      if (state.layout.showFooter) {
        inner.appendChild(buildFooterEl(page.pageNo, page.pageCount));
      }
      sheet.appendChild(inner);
      scaler.appendChild(sheet);
      wrap.appendChild(scaler);
      if (interactive && state.selectedQuestionId && wrap.querySelector('.mb-q-block.is-selected')) {
        wrap.classList.add('has-selected-q');
      }
      frag.appendChild(wrap);
    });

    return { frag, pageCount: layout.pages.length, totalUtil };
  }

  function renderPreview() {
    const stage = el('mbCanvasStage');
    const metricsEl = el('mbPreviewMetrics');
    const sidebarBadge = el('mbSidebarUtilBadge');
    const mobileBadge = el('mbMobilePageBadge');
    if (!stage) return;

    renderBatchBar();
    const hasBatch = Array.isArray(state.batchDocs) && state.batchDocs.length > 1;
    const activeDoc = state.questions.length
      ? { title: state.title, subtitle: state.subtitle, questions: state.questions }
      : null;

    if (!activeDoc) {
      stage.innerHTML = `
        <div class="mb-empty-state">
          <h3>开始生成你的 A4 错题集</h3>
          <p>点击左侧「连接晨计」自动拉取学生错题，或点击「手动添加题目」粘贴截图，也可先载入示例体验双栏智能排版。</p>
          <div class="mb-empty-actions">
            <button type="button" class="btn-primary" id="mbEmptyDemoBtn">载入示例错题</button>
            <button type="button" class="btn-secondary" id="mbEmptyAddBtn">+ 手动添加题目</button>
          </div>
        </div>
      `;
      stage.querySelector('#mbEmptyDemoBtn')?.addEventListener('click', loadDemoQuestions);
      stage.querySelector('#mbEmptyAddBtn')?.addEventListener('click', () => openQuestionModal(null));
      metricsEl.innerHTML = '<span>尚未添加错题</span>';
      sidebarBadge.textContent = '--';
      sidebarBadge.className = 'mb-badge';
      mobileBadge.textContent = '';
      if (draftAutoRestoreAttempted && !draftRestoring && !hasActiveMistakeWork()) {
        clearSavedDraft();
      }
      return;
    }

    const curBatch = hasBatch ? state.batchDocs[state.batchIndex] : null;
    const docPrefix = curBatch ? `${curBatch.studentName || ''} · ` : '';
    const built = buildDocPagesFragment(activeDoc, { interactive: true, docPrefix });
    stage.innerHTML = '';
    stage.appendChild(built.frag);

    // 图片异步加载完成后记录自然分辨率并自动重新分页一次，确保宽高与分页精确
    stage.querySelectorAll('img').forEach(img => {
      const src = img.getAttribute('src') || '';
      if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0 && !imageDimCache.has(src)) {
        imageDimCache.set(src, { w: img.naturalWidth, h: img.naturalHeight });
        scheduleRelayout();
      } else if (!img.complete) {
        img.addEventListener('load', () => {
          if (img.naturalWidth > 0 && img.naturalHeight > 0 && src) {
            imageDimCache.set(src, { w: img.naturalWidth, h: img.naturalHeight });
          }
          scheduleRelayout();
        }, { once: true });
      }
    });

    const totalPages = built.pageCount;
    const totalQ = activeDoc.questions.length;
    const avgUtil = Math.round(built.totalUtil / Math.max(1, totalPages));
    state.lastStats = { pages: totalPages, avgUtil, questionCount: totalQ };
    const utilClass = avgUtil >= 78 ? '' : (avgUtil >= 55 ? ' is-warn' : ' is-low');
    const studentTag = curBatch ? `<span class="mb-badge">${escapeHtml(curBatch.studentName || '当前学生')}</span>` : '';
    metricsEl.innerHTML = `
      ${studentTag}
      <span>共 <strong>${totalPages}</strong> 页 A4 · <strong>${totalQ}</strong> 题</span>
      <span class="mb-badge${utilClass}">平均利用率 ${avgUtil}%</span>
    `;
    sidebarBadge.textContent = `利用率 ${avgUtil}%`;
    sidebarBadge.className = `mb-badge${utilClass}`;
    mobileBadge.textContent = `(${totalPages}页)`;

    applyPreviewZoom();
    syncHistoryBackGuard();
    scheduleDraftSave();
  }

  function applyPreviewZoom() {
    const stage = el('mbCanvasStage');
    if (!stage) return;
    const availW = Math.max(260, stage.clientWidth - 28);
    let scale = 1;
    if (state.zoomMode === 'auto') {
      scale = Math.min(1, availW / A4_W);
    } else {
      scale = Number(state.zoomMode) || 1;
    }
    currentPreviewScale = scale;
    stage.querySelectorAll('.mb-page-wrap').forEach(wrap => {
      const scaler = wrap.querySelector('.mb-page-scaler');
      if (!scaler) return;
      scaler.style.transform = `scale(${scale})`;
      scaler.style.width = `${A4_W}px`;
      scaler.style.height = `${A4_H}px`;
      wrap.style.width = `${Math.round(A4_W * scale)}px`;
      wrap.style.height = `${Math.round(A4_H * scale) + 28}px`;
    });
  }

  function scheduleRelayout() {
    clearTimeout(relayoutTimer);
    relayoutTimer = setTimeout(() => {
      renderPreview();
    }, 60);
  }

  function renderAll() {
    renderQuestionList();
    renderPreview();
  }

  function reportMistakePrintUsage(count) {
    const token = hostCtx?.getToken?.();
    if (!token || !hostCtx?.apiBase) return;
    fetch(`${hostCtx.apiBase}/usage/event`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ metric: 'mistakePrints', count: Math.max(1, count || 1) })
    }).catch(() => {});
  }

  function sanitizePrintFileName(raw) {
    return String(raw || '')
      .replace(/[\\/:*?"<>|\r\n]+/g, '_')
      .replace(/[\s·•]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 96);
  }

  function compactExamTag() {
    const checkedIds = state.chenji?.checkedExamIds;
    if (!checkedIds || !checkedIds.size) return '';
    const exams = getSubjectExams().filter(ex => checkedIds.has(String(ex.id)));
    if (!exams.length) return '';
    if (exams.length > 1) return `近${exams.length}场考试`;
    return String(exams[0].name || '')
      .replace(/^20\d{2}学年第[一二]学期/, '')
      .trim()
      .slice(0, 28);
  }

  function buildMistakePrintTitle({ printAllBatch = false, activeDocs = [] } = {}) {
    const dateTag = todayStr();
    const cls = String(state.chenji?.selectedClassName || '').trim();
    const subj = String(state.chenji?.selectedSubjectName || '').trim();
    const examTag = compactExamTag();

    if (printAllBatch && activeDocs.length > 1) {
      const parts = [
        cls || '班级',
        `${subj}批量错题集`,
        `${activeDocs.length}人`,
        examTag,
        dateTag
      ].filter(Boolean);
      return sanitizePrintFileName(parts.join('_')) || `学生批量错题集_${dateTag}`;
    }

    const activeBatchDoc = Array.isArray(state.batchDocs) ? state.batchDocs[state.batchIndex] : null;
    const rawTitle = String(state.title || '').trim();
    const defaultSingleTitle = activeBatchDoc?.title || '';
    const titleWasCustomized = Boolean(
      rawTitle
      && rawTitle !== '学生错题集（A4 打印版）'
      && (!defaultSingleTitle || rawTitle !== defaultSingleTitle)
    );

    if (activeBatchDoc && !titleWasCustomized) {
      const parts = [
        cls,
        activeBatchDoc.studentName,
        activeBatchDoc.studentCode,
        `${subj}错题集`,
        examTag,
        dateTag
      ].filter(Boolean);
      return sanitizePrintFileName(parts.join('_')) || `学生错题集_${dateTag}`;
    }

    const baseTitle = rawTitle || `${cls}${subj ? `_${subj}` : ''}错题集`;
    const parts = [baseTitle];
    if (examTag && !baseTitle.includes(examTag)) parts.push(examTag);
    if (!baseTitle.includes(dateTag)) parts.push(dateTag);
    return sanitizePrintFileName(parts.join('_')) || `学生错题集_${dateTag}`;
  }

  function buildStudentPdfFileName(doc, idx) {
    const dateTag = todayStr();
    const cls = String(state.chenji?.selectedClassName || '').trim();
    const subj = String(state.chenji?.selectedSubjectName || '').trim();
    const examTag = compactExamTag();
    const parts = [
      cls,
      doc.studentName || `学生${idx + 1}`,
      doc.studentCode || '',
      `${subj}错题集`,
      examTag,
      dateTag
    ].filter(Boolean);
    const base = sanitizePrintFileName(parts.join('_')) || `学生错题集_${idx + 1}_${dateTag}`;
    return `${base}.pdf`;
  }

  async function prewarmCroppedImagesForDocs(docs) {
    const tasks = [];
    const queued = new Set();
    const queueRect = (origSrc, rect) => {
      if (!origSrc || !rect) return;
      const key = getCropCacheKey(origSrc, rect);
      if (croppedImageCache.has(key) || queued.has(key)) return;
      queued.add(key);
      tasks.push(new Promise(resolve => {
        const loader = new Image();
        if (/^https?:\/\//i.test(origSrc)) loader.crossOrigin = 'anonymous';
        loader.onload = () => {
          const out = renderCroppedDataUrlFromImage(loader, rect);
          if (out) croppedImageCache.set(key, out);
          resolve();
        };
        loader.onerror = () => resolve();
        loader.src = origSrc;
      }));
    };

    for (const doc of docs) {
      for (const q of doc.questions || []) {
        const hasCrop = q.imageCrops && Object.keys(q.imageCrops).length > 0;
        const hasSplit = hasActiveImageSplits(q);
        if (!hasCrop && !hasSplit) continue;
        const holder = document.createElement('div');
        holder.innerHTML = `${q.stemHtml || ''}`;
        const imgs = Array.from(holder.querySelectorAll('img'));
        imgs.forEach((img, imgIdx) => {
          if (q.deletedImages?.[imgIdx]) return;
          const origSrc = img.getAttribute('src') || '';
          if (!origSrc) return;
          const baseCrop = normalizeCropRect(q.imageCrops?.[imgIdx]);
          const cuts = normalizeSplitPoints(q.imageSplits?.[imgIdx]);
          if (cuts.length) {
            const bounds = [0, ...cuts, 1];
            for (let s = 0; s < bounds.length - 1; s++) {
              queueRect(origSrc, computeSliceRect(baseCrop, bounds[s], bounds[s + 1]));
            }
          } else if (baseCrop) {
            queueRect(origSrc, baseCrop);
          }
        });
      }
    }
    if (tasks.length) await Promise.all(tasks);
  }

  function dataUrlToImageBlob(dataUrl) {
    if (typeof dataUrl !== 'string') return null;
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    const header = dataUrl.slice(0, commaIdx).trim();
    const payload = dataUrl.slice(commaIdx + 1);
    const mimeMatch = /^data:(image\/(?:png|jpeg|jpg|gif|webp|bmp|svg\+xml))(;base64)?$/i.exec(header);
    if (!mimeMatch) return null;
    const rawMime = mimeMatch[1].toLowerCase();
    const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    const extMap = {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/gif': 'gif',
      'image/webp': 'webp',
      'image/bmp': 'bmp',
      'image/svg+xml': 'svg'
    };
    const ext = extMap[mime] || 'png';
    try {
      if (mimeMatch[2]) {
        const binStr = atob(payload.replace(/\s+/g, ''));
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
        return { blob: new Blob([bytes], { type: mime }), ext };
      }
      if (mime === 'image/svg+xml') {
        return { blob: new Blob([decodeURIComponent(payload)], { type: mime }), ext };
      }
    } catch {
      return null;
    }
    return null;
  }

  async function downloadBatchPdfZip() {
    if (state.batchZipExporting) return;
    syncActiveBatchDoc();
    const activeDocs = Array.isArray(state.batchDocs) && state.batchDocs.length
      ? state.batchDocs.filter(d => d.questions?.length)
      : (state.questions.length ? [{ title: state.title, subtitle: state.subtitle, studentName: '', studentCode: '', questions: state.questions }] : []);
    if (!activeDocs.length) {
      notify('没有可导出的学生错题集', 'error');
      return;
    }
    const token = hostCtx?.getToken?.();
    const apiBase = hostCtx?.apiBase || './api';
    if (!token) {
      notify('请先登录教师账号后再打包下载 PDF', 'error');
      return;
    }

    const zipBtn = el('mbBatchZipBtn');
    const prevBtnText = zipBtn ? zipBtn.textContent : '';
    state.batchZipExporting = true;
    if (zipBtn) {
      zipBtn.disabled = true;
      zipBtn.textContent = `正在整理 ${activeDocs.length} 份排版...`;
    }

    try {
      showBusyOverlay(`正在整理 ${activeDocs.length} 名学生的排版数据…`, '读取图片尺寸与准备裁剪缓存…', 4);
      await yieldFrame();
      await ensureAllImageDimensionsLoaded(activeDocs);
      await prewarmCroppedImagesForDocs(activeDocs);

      // 跨学生去重共享图片并以二进制 Blob 分片上传（彻底避免大字符串 JSON.stringify 触发 Invalid string length）
      const assetUploads = [];
      const assetIdByUrl = new Map();
      let assetSeq = 0;
      const measureCache = createBatchMeasureCache();
      let lastYieldAt = performance.now();

      const docsPayload = [];
      for (let i = 0; i < activeDocs.length; i++) {
        const doc = activeDocs[i];
        const built = buildDocPagesFragment(doc, { interactive: false, measureCache });
        const container = document.createElement('div');
        container.appendChild(built.frag);

        container.querySelectorAll('img').forEach(img => {
          if (img.dataset.mbDeleted === '1') {
            img.remove();
            return;
          }
          // 清理仅用于前端交互编辑的属性，防止原图 base64 残留在导出的 HTML 中
          img.removeAttribute('data-mb-orig-src');
          img.removeAttribute('data-mb-orig-w');
          img.removeAttribute('data-mb-orig-h');
          img.removeAttribute('data-mb-orig-va');
          img.removeAttribute('data-mb-is-formula');
          img.removeAttribute('data-mb-inline-formula');
          img.removeAttribute('data-mb-sized');
          img.removeAttribute('data-mb-img-idx');
          img.removeAttribute('data-mb-render-h');
          img.removeAttribute('data-mb-slice-start');
          img.removeAttribute('data-mb-slice-end');
          img.removeAttribute('srcset');

          const src = img.getAttribute('src') || '';
          if (src.startsWith('data:image/')) {
            let id = assetIdByUrl.get(src);
            if (!id) {
              const converted = dataUrlToImageBlob(src);
              if (converted) {
                id = `a${assetSeq++}`;
                assetIdByUrl.set(src, id);
                assetUploads.push({ id, blob: converted.blob, ext: converted.ext });
              }
            }
            if (id) {
              img.setAttribute('src', `__MB_ASSET_${id}__`);
            }
          }
        });

        docsPayload.push({
          filename: buildStudentPdfFileName(doc, i),
          bodyHtml: container.innerHTML
        });

        if (performance.now() - lastYieldAt >= 28 || i === activeDocs.length - 1) {
          const pct = Math.round(((i + 1) / activeDocs.length) * 45);
          showBusyOverlay(`正在整理 ${activeDocs.length} 名学生的排版数据…`, `${i + 1} / ${activeDocs.length} · ${doc.studentName || ''}`, pct);
          await yieldFrame();
          lastYieldAt = performance.now();
        }
      }

      const zipBaseName = buildMistakePrintTitle({ printAllBatch: true, activeDocs });
      if (zipBtn) zipBtn.textContent = `服务器正在生成 ${activeDocs.length} 份 PDF...`;
      showBusyOverlay(`服务器正在生成 ${activeDocs.length} 份独立 PDF 并打包 ZIP…`, '请稍候，完成后将自动开始下载', 'indeterminate');

      // 分片组装 manifest Blob，避免在人数极多时拼接单个超大字符串
      const manifestParts = [`{"zipName":${JSON.stringify(`${zipBaseName}.zip`)},"docs":[`];
      for (let i = 0; i < docsPayload.length; i++) {
        if (i > 0) manifestParts.push(',');
        manifestParts.push(JSON.stringify(docsPayload[i]));
      }
      manifestParts.push(']}');

      const formData = new FormData();
      formData.append('manifest', new Blob(manifestParts, { type: 'application/json' }), 'manifest.json');
      for (const item of assetUploads) {
        formData.append('asset', item.blob, `${item.id}.${item.ext}`);
      }

      const res = await fetch(`${apiBase}/mistake-book/export-zip`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`
        },
        body: formData
      });

      if (!res.ok) {
        let msg = `打包下载失败（HTTP ${res.status}）`;
        try {
          const errJson = await res.json();
          if (errJson?.error) msg = errJson.error;
        } catch {}
        throw new Error(msg);
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${zipBaseName}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15000);

      notify(`已下载 ${activeDocs.length} 名学生独立 PDF 压缩包（${zipBaseName}.zip）！`, 'success');
    } catch (err) {
      notify(err?.message || '批量导出 PDF 压缩包失败', 'error');
    } finally {
      hideBusyOverlay();
      state.batchZipExporting = false;
      if (zipBtn) {
        zipBtn.disabled = false;
        zipBtn.textContent = prevBtnText || `一键下载全部 PDF (${activeDocs.length}人 ZIP)`;
      }
      renderBatchBar();
    }
  }

  function triggerPrint(printAllBatch = false) {
    if (!state.questions.length && !state.batchDocs?.length) {
      notify('请先添加或导入错题后再打印', 'error');
      return;
    }
    syncActiveBatchDoc();

    // 移动端若停留在设置页，打印前自动切到预览视图确保 DOM 可见
    if (state.mobileView !== 'preview' && window.innerWidth <= 960) {
      state.mobileView = 'preview';
      el('mbRoot').dataset.mobileView = 'preview';
      el('mbMobileSwitch').querySelectorAll('button').forEach(b => {
        b.classList.toggle('is-active', b.dataset.view === 'preview');
      });
    }

    const prevDocTitle = document.title;
    const restoreTitle = () => {
      if (document.title !== prevDocTitle) document.title = prevDocTitle;
    };

    const printStage = el('mbPrintAllStage');
    if (printAllBatch && Array.isArray(state.batchDocs) && state.batchDocs.length > 1 && printStage) {
      const activeDocs = state.batchDocs.filter(d => d.questions?.length);
      reportMistakePrintUsage(activeDocs.length);
      document.title = buildMistakePrintTitle({ printAllBatch: true, activeDocs });
      const frag = document.createDocumentFragment();
      const measureCache = createBatchMeasureCache();
      for (const doc of activeDocs) {
        const built = buildDocPagesFragment(doc, { interactive: false, measureCache });
        frag.appendChild(built.frag);
      }
      printStage.innerHTML = '';
      printStage.appendChild(frag);
      document.body.classList.add('mb-printing-batch');

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        document.body.classList.remove('mb-printing-batch');
        printStage.innerHTML = '';
        restoreTitle();
        window.removeEventListener('afterprint', cleanup);
      };
      window.addEventListener('afterprint', cleanup, { once: true });
      requestAnimationFrame(() => {
        window.print();
        setTimeout(cleanup, 1500);
      });
      return;
    }

    reportMistakePrintUsage(1);
    document.title = buildMistakePrintTitle({ printAllBatch: false });
    const cleanupSingle = () => {
      restoreTitle();
      window.removeEventListener('afterprint', cleanupSingle);
    };
    window.addEventListener('afterprint', cleanupSingle, { once: true });
    requestAnimationFrame(() => {
      window.print();
      setTimeout(cleanupSingle, 1500);
    });
  }

  window.MyClassMistakeBook = {
    open(ctx) {
      hostCtx = ctx;
      ensureMounted();
      bindNavigationProtectionGuards();
      syncLayoutControls();
      requestAnimationFrame(() => applyPreviewZoom());
      if (hasActiveMistakeWork()) {
        syncHistoryBackGuard();
      } else {
        tryRestoreSavedDraft();
      }
    },
    hasUnsavedWork() {
      return hasActiveMistakeWork();
    },
    shouldWarnBeforeUnload() {
      if (Date.now() < intentionalBackUntil) return false;
      return hasActiveMistakeWork();
    },
    flushDraftNow() {
      saveDraftNow();
    },
    reset() {
      historyGuardArmed = false;
      draftAutoRestoreAttempted = false;
      state.chenji.connected = false;
      state.chenji.session = null;
      state.chenji.exams = [];
      state.chenji.examMetaCache.clear();
      state.chenji.examDataCache.clear();
      state.chenji.examOutlineCache.clear();
      state.chenji.excludedQuestionKeys.clear();
      state.chenji.noPaperExamIds.clear();
      state.chenji.rosterStudents = [];
      state.chenji.checkedExamIds.clear();
      state.chenji.checkedStudentKeys.clear();
      state.chenji.activeStudentKey = '';
      state.batchDocs = null;
      if (mounted) {
        el('mbChenjiControls').hidden = true;
        el('mbChenjiFilterArea').hidden = true;
        el('mbChenjiConnectBtn').textContent = '连接晨计';
        setChenjiStatus('由浏览器直接请求晨计平台（后端无需联网）。点击「连接晨计」即可按学生/多场考试批量提取错题；也可手动添加题目或载入示例。');
      }
    }
  };
})();
