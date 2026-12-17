const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const fail = (status, message) => Object.assign(new Error(message), { status, publicMessage: message });

const ALLOWED_HTML_TAGS = new Set([
  'p', 'br', 'div', 'span', 'strong', 'b', 'em', 'i', 'u', 'sub', 'sup',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'ul', 'ol', 'li',
  'hr', 'blockquote', 'pre', 'code', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'
]);
const VOID_TAGS = new Set(['br', 'hr']);
const IMAGE_HOST_SUFFIXES = ['chenji100.com', 'volces.com', 'aliyuncs.com', 'myqcloud.com', 'qcloud.com'];
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = Math.max(1000, Number(process.env.CHENJI_IMAGE_TIMEOUT_MS || 12000));
const PDF_COMMAND_TIMEOUT_MS = Math.max(5000, Number(process.env.CHENJI_PDF_TIMEOUT_MS || 60000));

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function textField(value, label, maxLength, { required = true } = {}) {
  if (value === undefined || value === null) {
    if (!required) return '';
    throw fail(400, `${label}不能为空`);
  }
  if (typeof value !== 'string') throw fail(400, `${label}格式无效`);
  const text = value.trim();
  if (!text && required) throw fail(400, `${label}不能为空`);
  if (text.length > maxLength) throw fail(400, `${label}过长`);
  return text;
}

function htmlField(value, label, maxLength) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw fail(400, `${label}格式无效`);
  const text = value.trim();
  if (text.length > maxLength) throw fail(400, `${label}过长`);
  return text;
}

function normalizePayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, '课件数据格式无效');
  const examName = textField(body.examName, '考试名称', 200);
  const subjectName = textField(body.subjectName, '科目名称', 60, { required: false });
  const className = textField(body.className, '班级名称', 100);
  if (!Array.isArray(body.questions) || body.questions.length < 1) throw fail(400, '没有可生成的试题');
  if (body.questions.length > 200) throw fail(400, '单份课件最多 200 道试题');
  const questions = body.questions.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail(400, `第 ${index + 1} 道试题格式无效`);
    const no = textField(raw.no, `第 ${index + 1} 题题号`, 40);
    const section = textField(raw.section, `第 ${index + 1} 题分组`, 80, { required: false });
    const stemHtml = htmlField(raw.stemHtml, `第 ${index + 1} 题题干`, 300000);
    const options = Array.isArray(raw.options) ? raw.options.slice(0, 30).map((option, optionIndex) => {
      if (!option || typeof option !== 'object') throw fail(400, `第 ${index + 1} 题选项格式无效`);
      return {
        title: textField(option.title, `第 ${index + 1} 题选项编号`, 30, { required: false }) || String(optionIndex + 1),
        html: htmlField(option.html, `第 ${index + 1} 题选项内容`, 120000)
      };
    }) : [];
    const answer = htmlField(raw.answer, `第 ${index + 1} 题答案`, 120000);
    const analysisHtml = htmlField(raw.analysisHtml, `第 ${index + 1} 题解析`, 120000);
    const score = raw.score === undefined || raw.score === null ? '' : textField(String(raw.score), `第 ${index + 1} 题分值`, 30, { required: false });
    const classRate = raw.classRate === undefined || raw.classRate === null ? '' : textField(String(raw.classRate), `第 ${index + 1} 题班级得分率`, 30, { required: false });
    const campusRate = raw.campusRate === undefined || raw.campusRate === null ? '' : textField(String(raw.campusRate), `第 ${index + 1} 题年级得分率`, 30, { required: false });
    const stats = Array.isArray(raw.stats) ? raw.stats.slice(0, 30).map(stat => {
      if (!stat || typeof stat !== 'object') throw fail(400, `第 ${index + 1} 题作答统计格式无效`);
      const label = textField(stat.label, `第 ${index + 1} 题统计项`, 60);
      const rateRaw = stat.rate === undefined || stat.rate === null ? '' : String(stat.rate).trim();
      if (rateRaw.length > 30) throw fail(400, `第 ${index + 1} 题统计比例过长`);
      const count = Number(stat.count);
      if (stat.count !== undefined && stat.count !== null && (!Number.isFinite(count) || count < 0 || count > 100000)) {
        throw fail(400, `第 ${index + 1} 题统计人数无效`);
      }
      return {
        label,
        rate: rateRaw.replace(/%$/, ''),
        count: stat.count === undefined || stat.count === null ? null : Math.floor(count),
        correct: stat.correct === true
      };
    }) : [];
    return { no, section, stemHtml, options, answer, analysisHtml, score, classRate, campusRate, stats };
  });
  return { examName, subjectName, className, questions };
}

function allowedImageUrl(raw) {
  let parsed;
  try { parsed = new URL(String(raw || '')); } catch { return null; }
  if (!['https:', 'http:'].includes(parsed.protocol)) return null;
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local')) return null;
  if (!IMAGE_HOST_SUFFIXES.some(suffix => host === suffix || host.endsWith(`.${suffix}`))) return null;
  parsed.hash = '';
  return parsed.href;
}

function collectImageUrls(html, set = new Set()) {
  const pattern = /<img\b[^>]*>/gi;
  let match;
  while ((match = pattern.exec(String(html || '')))) {
    const src = attrValue(match[0], 'src');
    if (!src || /^data:/i.test(src)) continue;
    const url = allowedImageUrl(src);
    if (url) set.add(url);
  }
  return set;
}

function attrValue(tag, name) {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').replace(/&amp;/gi, '&').trim();
}

function sniffImageMime(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'image/jpeg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) return 'image/png';
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (bytes.length >= 2 && bytes.subarray(0, 2).toString('latin1') === 'BM') return 'image/bmp';
  return '';
}

async function fetchImageData(url, fetchImpl, cache) {
  if (cache.has(url)) return cache.get(url);
  const task = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);
    try {
      const response = await fetchImpl(url, { redirect: 'follow', signal: controller.signal });
      if (!response.ok) return '';
      const finalUrl = response.url ? allowedImageUrl(response.url) : url;
      if (!finalUrl) return '';
      const length = Number(response.headers.get('content-length') || 0);
      if (length > MAX_IMAGE_BYTES) return '';
      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      if (contentType && !contentType.startsWith('image/')) return '';
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length < 12 || bytes.length > MAX_IMAGE_BYTES) return '';
      const mime = sniffImageMime(bytes) || (/^image\/(png|jpe?g|gif|webp)/i.test(contentType) ? contentType.split(';')[0] : '');
      if (!mime) return '';
      return `data:${mime};base64,${bytes.toString('base64')}`;
    } catch {
      return '';
    } finally {
      clearTimeout(timer);
    }
  })();
  cache.set(url, task);
  return task;
}

async function fetchImageMap(urls, fetchImpl) {
  const cache = new Map();
  const list = [...urls].slice(0, 200);
  const result = new Map();
  let index = 0;
  const worker = async () => {
    while (index < list.length) {
      const url = list[index++];
      result.set(url, await fetchImageData(url, fetchImpl, cache));
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, list.length) }, worker));
  return result;
}

function safeNumber(value, max) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(max, Math.round(number * 100) / 100);
}

function imageWidthFromTag(tag, attrText) {
  const style = attrText.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const styleText = style ? (style[1] ?? style[2] ?? '') : '';
  const fromStyle = /(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)\s*(px)?/i.exec(styleText);
  if (fromStyle) return safeNumber(fromStyle[1], 2000);
  return safeNumber(attrValue(tag, 'width'), 2000);
}

function sanitizeHtml(input, imageMap = new Map()) {
  const source = String(input || '');
  if (!source) return '';
  const tokenPattern = /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<\/?([a-zA-Z][a-zA-Z0-9:-]*)\b[^>]*>|[^<]+|</gi;
  let output = '';
  let match;
  while ((match = tokenPattern.exec(source))) {
    const token = match[0];
    if (!match[1]) {
      if (token === '<') output += '&lt;';
      else if (!/^<!--|^<script|^<style/i.test(token)) output += token.replace(/>/g, '&gt;');
      continue;
    }
    const tagName = match[1].toLowerCase();
    const closing = token.startsWith('</');
    if (closing) {
      if (ALLOWED_HTML_TAGS.has(tagName)) output += `</${tagName}>`;
      continue;
    }
    if (tagName === 'img') {
      const src = attrValue(token, 'src');
      let safeSrc = '';
      if (/^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,[A-Za-z0-9+/]+=*$/.test(src) && src.length <= 12 * 1024 * 1024) safeSrc = src;
      else {
        const url = allowedImageUrl(src);
        safeSrc = (url && imageMap.get(url)) || '';
      }
      if (!safeSrc) continue;
      const alt = attrValue(token, 'alt').slice(0, 200);
      const width = imageWidthFromTag(token, token.replace(/^<img\b/i, ''));
      const style = width ? ` style="width:${width}px;max-width:100%;height:auto"` : '';
      output += `<img src="${escapeHtml(safeSrc)}"${alt ? ` alt="${escapeHtml(alt)}"` : ''}${style}>`;
      continue;
    }
    if (!ALLOWED_HTML_TAGS.has(tagName)) continue;
    if (VOID_TAGS.has(tagName)) {
      output += `<${tagName}>`;
      continue;
    }
    let attrs = '';
    if (tagName === 'td' || tagName === 'th') {
      for (const name of ['colspan', 'rowspan']) {
        const value = attrValue(token, name);
        if (/^\d{1,2}$/.test(value) && Number(value) > 0 && Number(value) <= 50) attrs += ` ${name}="${value}"`;
      }
      const align = attrValue(token, 'align').toLowerCase();
      if (['left', 'center', 'right'].includes(align)) attrs += ` align="${align}"`;
    }
    output += `<${tagName}${attrs}>`;
  }
  return output;
}

function stripToPlainText(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[\s\u3000]+/g, ' ')
    .trim();
}

function rateNumber(rate) {
  const value = Number.parseFloat(String(rate ?? '').replace('%', ''));
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

function statsHtml(stats) {
  if (!stats.length) return '<p class="empty">晨计未提供该题的作答分布</p>';
  return `<div class="stats">${stats.map(stat => {
    const rate = rateNumber(stat.rate);
    const width = rate === null ? 0 : rate;
    const rateText = stat.rate === '' ? '—' : `${escapeHtml(stat.rate)}%`;
    const countText = stat.count === null ? '' : `${stat.count} 人`;
    return `<div class="stat-row${stat.correct ? ' is-correct' : ''}">
      <span class="stat-label">${escapeHtml(stat.label)}</span>
      <span class="stat-bar"><i style="width:${width}%"></i></span>
      <span class="stat-rate">${rateText}</span>
      <span class="stat-count">${escapeHtml(countText)}</span>
    </div>`;
  }).join('')}</div>`;
}

function buildCoursewareHtml(data, imageMap) {
  const title = data.subjectName
    ? `${data.examName} · ${data.subjectName} · ${data.className}`
    : `${data.examName} · ${data.className}`;
  const generatedAt = new Date().toLocaleString('zh-CN', { hour12: false });
  const questions = data.questions.map((question, index) => {
    const stem = sanitizeHtml(question.stemHtml, imageMap);
    const options = question.options.map(option => ({
      title: option.title,
      html: sanitizeHtml(option.html, imageMap)
    }));
    let answerHtml = sanitizeHtml(question.answer, imageMap);
    if (!stripToPlainText(answerHtml) && question.options.length) {
      const correct = question.stats.find(stat => stat.correct);
      if (correct) answerHtml = escapeHtml(correct.label);
    }
    if (!stripToPlainText(answerHtml)) answerHtml = '<span class="answer-missing">晨计未提供参考答案</span>';
    const analysisHtml = sanitizeHtml(question.analysisHtml, imageMap);
    const hasOptionContent = options.some(option => stripToPlainText(option.html));
    const optionList = hasOptionContent
      ? `<div class="options">${options.map(option => `<div class="option"><b>${escapeHtml(option.title)}.</b> ${option.html}</div>`).join('')}</div>`
      : '';
    const metaParts = [];
    if (question.score && Number(question.score) > 0) metaParts.push(`${escapeHtml(question.score)} 分`);
    if (rateNumber(question.classRate) !== null) metaParts.push(`班级得分率 ${escapeHtml(question.classRate)}%`);
    if (rateNumber(question.campusRate) !== null) metaParts.push(`年级得分率 ${escapeHtml(question.campusRate)}%`);
    const analysis = stripToPlainText(analysisHtml)
      ? `<div class="analysis"><h3>解析</h3><div class="rich">${analysisHtml}</div></div>`
      : '';
    return `<section class="page question">
      <header class="q-head">
        <div class="q-title">第 ${escapeHtml(question.no)} 题${question.section ? ` <span class="section">${escapeHtml(question.section)}</span>` : ''}</div>
        <div class="q-meta">${metaParts.join(' · ') || '逐题讲解'}</div>
      </header>
      <div class="q-body">
        <div class="stem"><div class="rich">${stem || '<p class="empty">（题干为空）</p>'}</div>${optionList}</div>
        <aside class="side">
          <div class="answer-box"><div class="label">答案</div><div class="answer">${answerHtml}</div></div>
          <div class="stats-box">
            <div class="panel-title">班级作答统计</div>
            ${statsHtml(question.stats)}
          </div>
          ${analysis}
        </aside>
      </div>
      <footer class="q-foot"><span>${escapeHtml(title)}</span><span>${index + 1} / ${data.questions.length}</span></footer>
    </section>`;
  }).join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)} · 逐题讲解</title>
<style>
  @page { size: 13.333in 7.5in; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; color: #172033; font-family: "Noto Sans CJK SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif; }
  .page { width: 13.333in; height: 7.5in; padding: 0.38in 0.48in 0.28in; overflow: hidden; background: #fff; display: flex; flex-direction: column; }
  .page + .page { break-before: page; page-break-before: always; }
  .cover { justify-content: center; align-items: flex-start; padding: 0.7in 0.85in; background: linear-gradient(135deg, #f4f8ff 0%, #ffffff 54%, #eefbf7 100%); }
  .cover-kicker { font-size: 22px; font-weight: 700; color: #2d5fa8; letter-spacing: 0.14em; }
  .cover h1 { margin: 18px 0 10px; font-size: 46px; line-height: 1.25; color: #11284c; }
  .cover-sub { font-size: 25px; color: #274269; font-weight: 600; }
  .cover-meta { margin-top: 36px; font-size: 20px; line-height: 1.85; color: #53657c; }
  .cover-note { margin-top: 32px; padding: 16px 20px; border-left: 6px solid #2d7ff9; background: #f0f6ff; border-radius: 8px; font-size: 20px; color: #284362; }
  .q-head { display: flex; align-items: baseline; justify-content: space-between; gap: 18px; padding-bottom: 12px; border-bottom: 2px solid #dbe6f5; flex: 0 0 auto; }
  .q-title { font-size: 30px; font-weight: 800; color: #11284c; }
  .q-title .section { font-size: 18px; font-weight: 600; color: #667a93; margin-left: 10px; }
  .q-meta { font-size: 18px; color: #526780; white-space: nowrap; }
  .q-body { flex: 1 1 auto; min-height: 0; display: flex; gap: 26px; padding-top: 18px; }
  .stem { flex: 1 1 57%; min-width: 0; min-height: 0; overflow: hidden; font-size: 21px; line-height: 1.55; }
  .rich p { margin: 0 0 10px; }
  .rich img { max-width: 100%; height: auto !important; display: inline-block; margin: 4px 0; }
  .rich table { border-collapse: collapse; max-width: 100%; }
  .rich td, .rich th { border: 1px solid #aebdd0; padding: 6px 10px; }
  .options { margin-top: 10px; font-size: 19px; line-height: 1.5; }
  .option { margin: 6px 0; }
  .option b { color: #1b5fbf; }
  .side { flex: 1 1 43%; min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 14px; overflow: hidden; }
  .answer-box { padding: 14px 18px; border-radius: 12px; background: #edf8f1; border: 1px solid #bfe5cc; }
  .answer-box .label { font-size: 16px; font-weight: 700; color: #217a45; margin-bottom: 4px; }
  .answer-box .answer { font-size: 26px; font-weight: 800; line-height: 1.35; color: #145c32; overflow-wrap: anywhere; }
  .answer-box .answer .rich img { max-height: 150px; width: auto !important; }
  .answer-missing { font-size: 19px; font-weight: 600; color: #718096; }
  .stats-box, .analysis { padding: 14px 16px; border-radius: 12px; background: #f7f9fc; border: 1px solid #dce6f2; }
  .panel-title, .analysis h3 { margin: 0 0 10px; font-size: 18px; font-weight: 800; color: #203a5c; }
  .stats { display: flex; flex-direction: column; gap: 8px; }
  .stat-row { display: grid; grid-template-columns: 64px minmax(0, 1fr) 84px 62px; align-items: center; gap: 8px; font-size: 17px; }
  .stat-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 700; color: #2d4058; }
  .stat-bar { height: 14px; border-radius: 7px; background: #e4ebf4; overflow: hidden; }
  .stat-bar i { display: block; height: 100%; border-radius: 7px; background: #6c86a8; }
  .stat-row.is-correct .stat-label { color: #1b7f46; }
  .stat-row.is-correct .stat-bar i { background: #2fbf71; }
  .stat-rate, .stat-count { text-align: right; font-variant-numeric: tabular-nums; color: #31465f; }
  .stat-count { color: #6a7c92; }
  .stats .empty { margin: 0; font-size: 17px; color: #6a7c92; }
  .analysis { flex: 1 1 auto; min-height: 0; overflow: hidden; }
  .analysis .rich { font-size: 17px; line-height: 1.5; }
  .analysis .rich img { max-height: 180px; width: auto !important; }
  .q-foot { flex: 0 0 auto; display: flex; justify-content: space-between; gap: 18px; padding-top: 10px; border-top: 1px solid #e2e9f2; font-size: 14px; color: #8090a3; }
  .empty { color: #8090a3; }
</style>
</head>
<body>
<section class="page cover">
  <div class="cover-kicker">晨计 · 逐题讲解课件</div>
  <h1>${escapeHtml(data.examName)}</h1>
  <div class="cover-sub">${escapeHtml([data.subjectName, data.className].filter(Boolean).join(' · '))}</div>
  <div class="cover-meta">共 ${data.questions.length} 道试题<br>生成时间：${escapeHtml(generatedAt)}</div>
  <div class="cover-note">每页一道试题，包含题目内容、参考答案，以及本班学生在各选项上的作答比例与人数。</div>
</section>
${questions}
</body>
</html>`;
}

function findExecutable(candidates) {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (require('node:fs').existsSync(candidate)) return candidate;
    } catch { /* ignore */ }
  }
  return null;
}

function chromiumExecutable() {
  if (process.platform === 'win32') {
    return findExecutable([
      process.env.CHROMIUM_PATH, process.env.CHROME_PATH,
      path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe')
    ]);
  }
  return findExecutable([
    process.env.CHROMIUM_PATH,
    process.env.CHROME_PATH,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/local/bin/chromium',
    '/snap/bin/chromium',
    path.join(os.homedir(), '.local/bin/chromium'),
    path.join(os.homedir(), '.local/bin/google-chrome')
  ]);
}

function libreOfficeExecutable() {
  if (process.env.LIBREOFFICE_PATH || process.env.SOFFICE_PATH) return process.env.LIBREOFFICE_PATH || process.env.SOFFICE_PATH;
  if (process.platform === 'win32') {
    return findExecutable(['C:\\Program Files\\LibreOffice\\program\\soffice.exe', 'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe']) || 'soffice';
  }
  return findExecutable(['/usr/bin/libreoffice', '/usr/local/bin/libreoffice', '/usr/bin/soffice', '/usr/local/bin/soffice']) || 'soffice';
}

function runProcess(executable, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(error);
      return;
    }
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    child.stderr.on('data', chunk => { if (stderr.length < 4000) stderr += chunk.toString(); });
    child.stdout.on('data', () => {});
    child.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (timedOut) reject(new Error('生成课件超时'));
      else if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `渲染进程退出码 ${code}`));
    });
  });
}

async function convertWithChromium(executable, htmlPath, outputPath, workDir) {
  const profileDir = path.join(workDir, 'chromium-profile');
  await fs.mkdir(profileDir, { recursive: true });
  const args = [
    '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--no-first-run', '--disable-extensions', '--hide-scrollbars', '--mute-audio',
    '--no-pdf-header-footer', '--virtual-time-budget=15000',
    `--user-data-dir=${profileDir}`,
    `--print-to-pdf=${outputPath}`,
    pathToFileURL(htmlPath).href
  ];
  await runProcess(executable, args, PDF_COMMAND_TIMEOUT_MS);
  const bytes = await fs.readFile(outputPath).catch(() => null);
  if (!bytes || bytes.length < 5 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error('Chromium 未生成有效的 PDF 文件');
  }
}

async function convertWithLibreOffice(executable, htmlPath, outputPath, workDir) {
  const profileDir = path.join(workDir, 'lo-profile');
  const outDir = path.join(workDir, 'lo-out');
  await fs.mkdir(profileDir, { recursive: true });
  await fs.mkdir(outDir, { recursive: true });
  await runProcess(executable, [
    `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
    '--headless', '--nologo', '--nofirststartwizard',
    '--convert-to', 'pdf:writer_web_pdf_Export',
    '--outdir', outDir, htmlPath
  ], PDF_COMMAND_TIMEOUT_MS);
  const produced = path.join(outDir, `${path.basename(htmlPath, path.extname(htmlPath))}.pdf`);
  const bytes = await fs.readFile(produced).catch(() => null);
  if (!bytes || bytes.length < 5 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error('LibreOffice 未生成有效的 PDF 文件');
  }
  await fs.copyFile(produced, outputPath);
}

async function renderHtmlToPdf(htmlPath, outputPath, workDir) {
  let lastError = null;
  const chromium = chromiumExecutable();
  if (chromium) {
    try {
      await convertWithChromium(chromium, htmlPath, outputPath, workDir);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  const libreOffice = libreOfficeExecutable();
  try {
    await convertWithLibreOffice(libreOffice, htmlPath, outputPath, workDir);
  } catch (error) {
    lastError = error;
    const message = lastError?.message || '未知错误';
    throw fail(500, `课件 PDF 生成失败：${message}`);
  }
}

function safeFileName(value, fallback = '逐题讲解课件') {
  const name = String(value || '')
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return name || fallback;
}

function createChenjiCoursewareGenerator({ publishCourseware, tempRoot, fetchImpl = globalThis.fetch }) {
  if (!publishCourseware) throw new Error('createChenjiCoursewareGenerator requires publishCourseware');
  if (!tempRoot) throw new Error('createChenjiCoursewareGenerator requires tempRoot');

  async function generate(userId, body) {
    const data = normalizePayload(body);
    await fs.mkdir(tempRoot, { recursive: true });
    const workDir = await fs.mkdtemp(path.join(tempRoot, 'chenji-'));
    try {
      const urls = new Set();
      for (const question of data.questions) {
        collectImageUrls(question.stemHtml, urls);
        collectImageUrls(question.answer, urls);
        collectImageUrls(question.analysisHtml, urls);
        for (const option of question.options) collectImageUrls(option.html, urls);
      }
      const imageMap = await fetchImageMap(urls, fetchImpl);
      const html = buildCoursewareHtml(data, imageMap);
      const htmlPath = path.join(workDir, 'slides.html');
      const pdfPath = path.join(workDir, 'slides.pdf');
      await fs.writeFile(htmlPath, html, 'utf8');
      await renderHtmlToPdf(htmlPath, pdfPath, workDir);
      const title = safeFileName([data.examName, data.subjectName, data.className].filter(Boolean).join('-') + '-逐题讲解');
      const fields = { displayNameBase64: Buffer.from(`${title}.pdf`, 'utf8').toString('base64') };
      const item = await publishCourseware({ path: pdfPath }, fields, userId, '');
      return { item, title };
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { generate };
}

module.exports = {
  createChenjiCoursewareGenerator,
  normalizePayload,
  sanitizeHtml,
  collectImageUrls,
  allowedImageUrl,
  buildCoursewareHtml,
  stripToPlainText
};
