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
const MAX_CLIENT_IMAGES = 250;
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,[A-Za-z0-9+/]+=*$/;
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

function optionalText(value, label, maxLength) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw fail(400, `${label}格式无效`);
    value = String(value);
  }
  return textField(value, label, maxLength, { required: false });
}

function optionalCount(value, label) {
  if (value === undefined || value === null || value === '') return 0;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100000) throw fail(400, `${label}无效`);
  return Math.floor(number);
}

function normalizeStatList(value, prefix) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 30).map(stat => {
    if (!stat || typeof stat !== 'object') throw fail(400, `${prefix}作答统计格式无效`);
    const label = textField(stat.label, `${prefix}统计项`, 60);
    const rateRaw = stat.rate === undefined || stat.rate === null ? '' : String(stat.rate).trim();
    if (rateRaw.length > 30) throw fail(400, `${prefix}统计比例过长`);
    const count = Number(stat.count);
    if (stat.count !== undefined && stat.count !== null && (!Number.isFinite(count) || count < 0 || count > 100000)) {
      throw fail(400, `${prefix}统计人数无效`);
    }
    return {
      label,
      rate: rateRaw.replace(/%$/, ''),
      count: stat.count === undefined || stat.count === null ? null : Math.floor(count),
      correct: stat.correct === true
    };
  });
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
    const stats = normalizeStatList(raw.stats, `第 ${index + 1} 题`);
    const gradeStats = normalizeStatList(raw.gradeStats, `第 ${index + 1} 题年级`);
    if (Array.isArray(raw.unanswered) && raw.unanswered.length > 200) throw fail(400, `第 ${index + 1} 题未作答名单过长`);
    const unanswered = (Array.isArray(raw.unanswered) ? raw.unanswered : [])
      .map(name => optionalText(name, `第 ${index + 1} 题未作答学生`, 40))
      .filter(Boolean);
    if (Array.isArray(raw.zeroScoreStudents) && raw.zeroScoreStudents.length > 50) throw fail(400, `第 ${index + 1} 题0分学生名单过长`);
    const zeroScoreStudents = (Array.isArray(raw.zeroScoreStudents) ? raw.zeroScoreStudents : [])
      .map(name => optionalText(name, `第 ${index + 1} 题0分学生`, 40))
      .filter(Boolean);
    if (Array.isArray(raw.subStats) && raw.subStats.length > 30) throw fail(400, `第 ${index + 1} 题小题统计过多`);
    const subStats = (Array.isArray(raw.subStats) ? raw.subStats : []).map((sub, subIndex) => {
      if (!sub || typeof sub !== 'object' || Array.isArray(sub)) {
        throw fail(400, `第 ${index + 1} 题第 ${subIndex + 1} 小题统计格式无效`);
      }
      const subPrefix = `第 ${index + 1} 题第 ${subIndex + 1} 小题`;
      if (Array.isArray(sub.unanswered) && sub.unanswered.length > 200) throw fail(400, `${subPrefix}未作答名单过长`);
      if (Array.isArray(sub.zeroScoreStudents) && sub.zeroScoreStudents.length > 50) throw fail(400, `${subPrefix}0分学生名单过长`);
      return {
        title: optionalText(sub.title, `${subPrefix}题号`, 40) || `(${subIndex + 1})`,
        score: sub.score === undefined || sub.score === null ? '' : textField(String(sub.score), `${subPrefix}分值`, 30, { required: false }),
        classRate: sub.classRate === undefined || sub.classRate === null ? '' : textField(String(sub.classRate), `${subPrefix}班级得分率`, 30, { required: false }),
        campusRate: sub.campusRate === undefined || sub.campusRate === null ? '' : textField(String(sub.campusRate), `${subPrefix}年级得分率`, 30, { required: false }),
        stats: normalizeStatList(sub.stats, subPrefix),
        gradeStats: normalizeStatList(sub.gradeStats, `${subPrefix}年级`),
        unanswered: (Array.isArray(sub.unanswered) ? sub.unanswered : [])
          .map(name => optionalText(name, `${subPrefix}未作答学生`, 40))
          .filter(Boolean),
        zeroScoreStudents: (Array.isArray(sub.zeroScoreStudents) ? sub.zeroScoreStudents : [])
          .map(name => optionalText(name, `${subPrefix}0分学生`, 40))
          .filter(Boolean)
      };
    });
    return { no, section, stemHtml, options, answer, analysisHtml, score, classRate, campusRate, stats, gradeStats, unanswered, zeroScoreStudents, subStats };
  });
  const summaryRaw = body.summary && typeof body.summary === 'object' && !Array.isArray(body.summary) ? body.summary : {};
  const summary = {
    avgClass: optionalText(summaryRaw.avgClass, '班级平均分', 30),
    avgGrade: optionalText(summaryRaw.avgGrade, '年级平均分', 30),
    maxClass: optionalText(summaryRaw.maxClass, '班级最高分', 30),
    maxGrade: optionalText(summaryRaw.maxGrade, '年级最高分', 30),
    excellentClass: optionalText(summaryRaw.excellentClass, '班级优秀率', 30),
    excellentGrade: optionalText(summaryRaw.excellentGrade, '年级优秀率', 30),
    passClass: optionalText(summaryRaw.passClass, '班级及格率', 30),
    passGrade: optionalText(summaryRaw.passGrade, '年级及格率', 30),
    rank: optionalText(summaryRaw.rank, '年级排名', 20),
    fullScore: optionalText(summaryRaw.fullScore, '满分', 30),
    should: optionalCount(summaryRaw.should, '应考人数'),
    indeed: optionalCount(summaryRaw.indeed, '实考人数')
  };
  if (Array.isArray(body.scoreColumns) && body.scoreColumns.length > 200) throw fail(400, '成绩明细题目列数过多');
  const scoreColumns = (Array.isArray(body.scoreColumns) ? body.scoreColumns : []).map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail(400, `第 ${index + 1} 列成绩明细格式无效`);
    return {
      no: optionalText(raw.no, `第 ${index + 1} 列题号`, 16) || String(index + 1),
      kind: raw.kind === 'choice' ? 'choice' : 'score',
      answer: optionalText(raw.answer, `第 ${index + 1} 列答案`, 16),
      fullScore: optionalText(raw.fullScore, `第 ${index + 1} 列满分`, 12),
      classRate: optionalText(raw.classRate, `第 ${index + 1} 列得分率`, 16)
    };
  });
  if (Array.isArray(body.students) && body.students.length > 2000) throw fail(400, '学生成绩列表过长');
  const students = (Array.isArray(body.students) ? body.students : []).map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail(400, `第 ${index + 1} 名学生成绩格式无效`);
    if (Array.isArray(raw.cells) && raw.cells.length > 200) throw fail(400, `第 ${index + 1} 名学生逐题明细过长`);
    const cells = Array.isArray(raw.cells) ? raw.cells.map(cell => {
      if (!cell || typeof cell !== 'object') return { t: '—', s: 'b' };
      const t = optionalText(cell.t ?? cell.text, '作答内容', 16) || '—';
      const rawS = String(cell.s ?? cell.state ?? 'b');
      const s = ['r', 'w', 'p', 'b'].includes(rawS) ? rawS : 'b';
      return { t, s };
    }) : [];
    return {
      name: textField(raw.name, `第 ${index + 1} 名学生姓名`, 40),
      code: optionalText(raw.code, `第 ${index + 1} 名学生学号`, 40),
      score: optionalText(raw.score, `第 ${index + 1} 名学生成绩`, 20),
      classRank: optionalText(raw.classRank, `第 ${index + 1} 名学生班级排名`, 12),
      campusRank: optionalText(raw.campusRank, `第 ${index + 1} 名学生年级排名`, 12),
      absent: raw.absent === true,
      cells
    };
  });
  return { examName, subjectName, className, questions, summary, scoreColumns, students };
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

function normalizeClientImages(rawImages) {
  if (rawImages === undefined || rawImages === null) return null;
  if (typeof rawImages !== 'object' || Array.isArray(rawImages)) {
    throw fail(400, '课件图片数据格式无效');
  }
  const map = new Map();
  let count = 0;
  for (const [rawUrl, rawData] of Object.entries(rawImages)) {
    if (count >= MAX_CLIENT_IMAGES) break;
    const url = allowedImageUrl(rawUrl);
    if (!url || typeof rawData !== 'string') continue;
    const dataUrl = rawData.trim();
    if (!SAFE_DATA_IMAGE_RE.test(dataUrl) || dataUrl.length > 12 * 1024 * 1024) continue;
    map.set(url, dataUrl);
    count += 1;
  }
  return map;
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

function imageSizeFromTag(tag, attrText) {
  const style = attrText.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const styleText = style ? (style[1] ?? style[2] ?? '') : '';
  const widthMatch = /(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)\s*(px)?/i.exec(styleText);
  const heightMatch = /(?:^|;)\s*height\s*:\s*(\d+(?:\.\d+)?)\s*(px)?/i.exec(styleText);
  const width = widthMatch ? safeNumber(widthMatch[1], 2000) : safeNumber(attrValue(tag, 'width'), 2000);
  const height = heightMatch ? safeNumber(heightMatch[1], 2000) : safeNumber(attrValue(tag, 'height'), 2000);
  return { width, height };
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
      if (SAFE_DATA_IMAGE_RE.test(src) && src.length <= 12 * 1024 * 1024) safeSrc = src;
      else {
        const url = allowedImageUrl(src);
        safeSrc = (url && imageMap.get(url)) || '';
      }
      if (!safeSrc) continue;
      const alt = attrValue(token, 'alt').slice(0, 200);
      const size = imageSizeFromTag(token, token.replace(/^<img\b/i, ''));
      const displayWidth = size.width ? Math.min(4000, Math.round(size.width * 2.4)) : 0;
      const aspect = size.width && size.height ? `aspect-ratio:${size.width} / ${size.height};` : '';
      const style = displayWidth ? ` style="width:${displayWidth}px;${aspect}height:auto"` : ` style="${aspect}height:auto"`;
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

function hasRichContent(html) {
  return Boolean(stripToPlainText(html)) || /<(?:img|table|svg|hr)\b/i.test(String(html || ''));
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

function subStatCardHtml(sub, { detailed = false } = {}) {
  const classVal = rateNumber(sub.classRate);
  const gradeVal = rateNumber(sub.campusRate);
  const rateTone = classVal !== null && gradeVal !== null && classVal !== gradeVal
    ? (classVal > gradeVal ? ' is-up' : ' is-down')
    : '';
  const scoreBadge = sub.score && Number(sub.score) > 0
    ? `<span class="sub-score">${escapeHtml(sub.score)}分</span>`
    : '';
  const rateParts = [];
  if (classVal !== null) rateParts.push(`<span class="sub-rate-chip${rateTone}">班 ${escapeHtml(sub.classRate)}%</span>`);
  if (gradeVal !== null) rateParts.push(`<span class="sub-rate-chip is-grade">年 ${escapeHtml(sub.campusRate)}%</span>`);
  const gradeByLabel = new Map();
  for (const g of Array.isArray(sub.gradeStats) ? sub.gradeStats : []) {
    gradeByLabel.set(g.label, g);
  }
  const primaryStats = Array.isArray(sub.stats) && sub.stats.length ? sub.stats : (Array.isArray(sub.gradeStats) ? sub.gradeStats : []);
  const usingGradeOnly = !(Array.isArray(sub.stats) && sub.stats.length) && primaryStats.length > 0;
  let rowsHtml = '<p class="sub-empty">暂无作答分布</p>';
  if (primaryStats.length) {
    rowsHtml = `<div class="sub-bars">${primaryStats.map(stat => {
      const rate = rateNumber(stat.rate);
      const width = rate === null ? 0 : rate;
      const rateText = stat.rate === '' ? '—' : `${escapeHtml(stat.rate)}%`;
      const countText = stat.count === null ? '' : `${stat.count}人`;
      const gradeMatch = usingGradeOnly ? null : gradeByLabel.get(stat.label);
      const gradeRateText = gradeMatch && gradeMatch.rate !== '' ? `年${escapeHtml(gradeMatch.rate)}%` : '';
      return `<div class="sub-stat-row${stat.correct ? ' is-correct' : ''}${gradeRateText ? ' has-grade' : ''}">
        <span class="sub-stat-label">${escapeHtml(stat.label)}</span>
        <span class="sub-stat-bar"><i style="width:${width}%"></i></span>
        <span class="sub-stat-rate">${rateText}</span>
        <span class="sub-stat-count">${escapeHtml(countText)}</span>
        ${gradeRateText ? `<span class="sub-stat-grade">${gradeRateText}</span>` : ''}
      </div>`;
    }).join('')}</div>`;
  }
  const alerts = [];
  if (Array.isArray(sub.unanswered) && sub.unanswered.length) {
    alerts.push(`<div class="sub-alert is-unanswered"><b>未答</b><span>${sub.unanswered.map(n => escapeHtml(n)).join('、')}</span></div>`);
  }
  if (Array.isArray(sub.zeroScoreStudents) && sub.zeroScoreStudents.length) {
    alerts.push(`<div class="sub-alert is-zero"><b>0分</b><span>${sub.zeroScoreStudents.map(n => escapeHtml(n)).join('、')}</span></div>`);
  }
  return `<div class="sub-stat-card${detailed ? ' is-detailed' : ''}">
    <div class="sub-card-head">
      <div class="sub-card-title"><b>${escapeHtml(sub.title)}</b>${scoreBadge}</div>
      <div class="sub-card-rates">${rateParts.join('')}</div>
    </div>
    ${rowsHtml}
    ${alerts.join('')}
  </div>`;
}

function subStatsSummaryHtml(subStats) {
  const rows = subStats.map(sub => {
    const classVal = rateNumber(sub.classRate);
    const gradeVal = rateNumber(sub.campusRate);
    const width = classVal !== null ? classVal : 0;
    const tone = classVal !== null && gradeVal !== null && classVal !== gradeVal
      ? (classVal > gradeVal ? ' is-up' : ' is-down')
      : '';
    const classText = classVal !== null ? `${escapeHtml(sub.classRate)}%` : '—';
    const gradeText = gradeVal !== null ? `年 ${escapeHtml(sub.campusRate)}%` : '';
    const scoreText = sub.score && Number(sub.score) > 0 ? `${escapeHtml(sub.score)}分` : '';
    return `<div class="sub-sum-row${tone}">
      <span class="sub-sum-title"><b>${escapeHtml(sub.title)}</b>${scoreText ? `<small>${scoreText}</small>` : ''}</span>
      <span class="sub-sum-bar"><i style="width:${width}%"></i></span>
      <span class="sub-sum-rate">${classText}</span>
      <span class="sub-sum-grade">${gradeText}</span>
    </div>`;
  }).join('');
  return `<div class="stats-box sub-stats-box sub-summary-box">
    <div class="panel-title">分小题得分概览</div>
    <div class="sub-sum-list">${rows}</div>
    <div class="sub-sum-hint">各小题详细分布见后页</div>
  </div>`;
}

function displayMetric(value, suffix = '') {
  const text = String(value ?? '').trim();
  if (!text || text === '-') return '—';
  if (suffix && !text.endsWith('%')) return `${text}${suffix}`;
  return text;
}

function displayPercent(value) {
  const text = String(value ?? '').trim();
  if (!text || text === '-') return '—';
  const number = Number.parseFloat(text.replace('%', ''));
  if (!Number.isFinite(number)) return text.endsWith('%') ? text : `${text}%`;
  return `${number.toFixed(2)}%`;
}

function metricNumber(value) {
  const number = Number.parseFloat(String(value ?? '').replace('%', ''));
  return Number.isFinite(number) ? number : null;
}

function coverStatsHtml(summary = {}) {
  const pairCard = (title, classValue, gradeValue, suffix = '') => {
    const classNumber = metricNumber(classValue);
    const gradeNumber = metricNumber(gradeValue);
    const classWins = classNumber !== null && gradeNumber !== null && classNumber > gradeNumber;
    const gradeWins = classNumber !== null && gradeNumber !== null && gradeNumber > classNumber;
    return `<div class="cover-stat-card">
    <div class="cover-stat-title">${escapeHtml(title)}</div>
    <div class="cover-stat-pair">
      <div class="cover-metric${classWins ? ' is-winner' : ''}"><span>班级</span><b>${escapeHtml(suffix === '%' ? displayPercent(classValue) : displayMetric(classValue, suffix))}</b></div>
      <div class="cover-metric is-grade${gradeWins ? ' is-winner' : ''}"><span>年级</span><b>${escapeHtml(suffix === '%' ? displayPercent(gradeValue) : displayMetric(gradeValue, suffix))}</b></div>
    </div>
  </div>`;
  };
  const rankText = displayMetric(summary.rank);
  return `<div class="cover-stats">
    ${pairCard('平均分', summary.avgClass, summary.avgGrade)}
    ${pairCard('最高分', summary.maxClass, summary.maxGrade)}
    ${pairCard('优秀率', summary.excellentClass, summary.excellentGrade, '%')}
    ${pairCard('及格率', summary.passClass, summary.passGrade, '%')}
    <div class="cover-stat-card is-rank">
      <div class="cover-stat-title">年级排名（平均分）</div>
      <div class="cover-rank-value"><b>${escapeHtml(rankText)}</b>${rankText !== '—' ? '<span>名</span>' : ''}</div>
    </div>
  </div>`;
}

function buildCoursewareHtml(data, imageMap) {
  const title = data.subjectName
    ? `${data.examName} · ${data.subjectName} · ${data.className}`
    : `${data.examName} · ${data.className}`;
  const generatedAt = new Date().toLocaleString('zh-CN', { hour12: false });
  const templates = data.questions.map((question, index) => {
    const stem = sanitizeHtml(question.stemHtml, imageMap);
    const options = question.options.map(option => ({
      title: option.title,
      html: sanitizeHtml(option.html, imageMap)
    }));
    let answerHtml = sanitizeHtml(question.answer, imageMap);
    if (!hasRichContent(answerHtml) && question.options.length) {
      const correct = question.stats.find(stat => stat.correct);
      if (correct) answerHtml = escapeHtml(correct.label);
    }
    if (!hasRichContent(answerHtml)) answerHtml = '<span class="answer-missing">晨计未提供参考答案</span>';
    const analysisHtml = sanitizeHtml(question.analysisHtml, imageMap);
    const hasAnalysis = hasRichContent(analysisHtml);
    const hasOptionContent = options.some(option => hasRichContent(option.html));
    const optionBlocks = hasOptionContent
      ? options.filter(option => hasRichContent(option.html))
        .map(option => `<div class="source-option"><b>${escapeHtml(option.title)}.</b> ${option.html}</div>`).join('')
      : '';
    const metaChips = [];
    if (question.score && Number(question.score) > 0) metaChips.push(`<span class="meta-chip">${escapeHtml(question.score)} 分</span>`);
    const classRateValue = rateNumber(question.classRate);
    const campusRateValue = rateNumber(question.campusRate);
    if (classRateValue !== null) {
      const tone = campusRateValue !== null && classRateValue !== campusRateValue
        ? (classRateValue > campusRateValue ? ' is-up' : ' is-down')
        : '';
      metaChips.push(`<span class="meta-chip${tone}">班级得分率 ${escapeHtml(question.classRate)}%</span>`);
    }
    if (campusRateValue !== null) metaChips.push(`<span class="meta-chip">年级得分率 ${escapeHtml(question.campusRate)}%</span>`);
    const metaHtml = metaChips.length
      ? metaChips.join('')
      : '<span class="meta-chip">逐题讲解</span>';
    const analysis = hasAnalysis
      ? `<div class="source-label">解析</div><div class="source-rich" data-kind="analysis"><div class="rich">${analysisHtml}</div></div>`
      : '';
    const hasSubStats = Array.isArray(question.subStats) && question.subStats.length > 0;
    const sideStatsHtml = hasSubStats
      ? `<div class="source-block" data-block-class="stats-block sub-stats-block"><div class="stats-box sub-stats-box"><div class="panel-title">分小题得分情况</div><div class="sub-stats-list">${question.subStats.map(sub => subStatCardHtml(sub)).join('')}</div></div></div>
      <div class="source-sub-summary" hidden>${subStatsSummaryHtml(question.subStats)}</div>
      ${question.subStats.map(sub => `<div class="source-sub-card" hidden>${subStatCardHtml(sub, { detailed: true })}</div>`).join('')}`
      : `<div class="source-block" data-block-class="stats-block"><div class="stats-box"><div class="panel-title">班级作答统计</div>${statsHtml(question.stats)}</div></div>
      ${Array.isArray(question.gradeStats) && question.gradeStats.length ? `<div class="source-block" data-block-class="stats-block grade-stats-block"><div class="stats-box grade-stats-box"><div class="panel-title">年级作答统计</div>${statsHtml(question.gradeStats)}</div></div>` : ''}
      ${Array.isArray(question.unanswered) && question.unanswered.length ? `<div class="source-block" data-block-class="unanswered-block"><div class="unanswered-box"><span class="unanswered-title">未作答学生</span><span class="unanswered-names">${question.unanswered.map(name => escapeHtml(name)).join('、')}</span></div></div>` : ''}
      ${Array.isArray(question.zeroScoreStudents) && question.zeroScoreStudents.length ? `<div class="source-block" data-block-class="unanswered-block zero-score-block"><div class="unanswered-box zero-score-box"><span class="unanswered-title">0分学生</span><span class="unanswered-names">${question.zeroScoreStudents.map(name => escapeHtml(name)).join('、')}</span></div></div>` : ''}`;
    return `<template class="question-template">
      <header class="q-head source-head">
        <div class="q-title"><span class="q-badge">第 ${escapeHtml(question.no)} 题</span>${question.section ? `<span class="q-section">${escapeHtml(question.section)}</span>` : ''}</div>
        <div class="q-meta">${metaHtml}</div>
      </header>
      <span class="source-foot">${escapeHtml(title)}</span>
      <div class="source-rich" data-kind="stem"><div class="rich">${stem || '<p class="empty">（题干为空）</p>'}</div></div>
      ${optionBlocks}
      <div class="source-block" data-block-class="answer-block"><div class="answer-box"><div class="label">参考答案</div><div class="answer">${answerHtml}</div></div></div>
      ${sideStatsHtml}
      ${analysis}
    </template>`;
  }).join('\n');

  const summary = data.summary || {};
  const students = Array.isArray(data.students) ? data.students : [];
  const scoreColumns = Array.isArray(data.scoreColumns) ? data.scoreColumns : [];
  const hasScoreMatrix = students.length > 0 && scoreColumns.length > 0
    && students.some(student => !student.absent && Array.isArray(student.cells) && student.cells.length > 0);
  const scoredCount = students.filter(student => !student.absent && student.score !== '').length;
  const absentCount = students.filter(student => student.absent || student.score === '').length;
  const shouldCount = Number(summary.should) || students.length;
  const indeedCount = Number(summary.indeed) || scoredCount;
  const scoreMetaChips = [];
  if (shouldCount > 0) scoreMetaChips.push(`应考 ${shouldCount} 人`);
  if (indeedCount > 0) scoreMetaChips.push(`实考 ${indeedCount} 人`);
  if (absentCount > 0) scoreMetaChips.push(`缺考 ${absentCount} 人`);
  if (summary.fullScore) scoreMetaChips.push(`满分 ${summary.fullScore} 分`);
  const scoreSection = [data.subjectName, data.className].filter(Boolean).join(' · ');

  let scoreTemplate = '';
  if (hasScoreMatrix) {
    // 超过 24 题时均衡拆成多组（每组最多 22 题），确保大屏投影下每个选项/得分清晰可辨。
    const totalCols = scoreColumns.length;
    const groupCount = totalCols <= 24 ? 1 : Math.ceil(totalCols / 22);
    const colsPerGroup = Math.ceil(totalCols / groupCount);
    const colGroups = [];
    for (let start = 0; start < totalCols; start += colsPerGroup) {
      colGroups.push({
        start,
        end: Math.min(totalCols, start + colsPerGroup),
        cols: scoreColumns.slice(start, start + colsPerGroup)
      });
    }
    const compactRows = students.length > 18;
    const legendHtml = `<span class="matrix-legend">
      <span class="legend-item"><i class="lg-dot is-right"></i>对/满分</span>
      <span class="legend-item"><i class="lg-dot is-partial"></i>部分得分</span>
      <span class="legend-item"><i class="lg-dot is-wrong"></i>错/0分</span>
    </span>`;
    const matrixMetaChips = [];
    if (shouldCount > 0) matrixMetaChips.push(`实考 ${indeedCount}/${shouldCount} 人`);
    if (summary.fullScore) matrixMetaChips.push(`满分 ${summary.fullScore}`);

    scoreTemplate = colGroups.map((group) => {
      const rangeLabel = colGroups.length > 1
        ? `（第 ${group.cols[0].no}–${group.cols[group.cols.length - 1].no} 题）`
        : '';
      const denseClass = group.cols.length >= 16 ? ' is-dense' : '';
      const compactClass = compactRows ? ' is-compact' : '';
      const colTags = `<col class="col-rank"><col class="col-name"><col class="col-total">${group.cols.map(() => '<col class="col-q">').join('')}`;

      const headNos = group.cols.map(col => {
        const rateNum = metricNumber(col.classRate);
        const hardClass = rateNum !== null && rateNum < 50 ? ' is-hard' : (rateNum !== null && rateNum < 70 ? ' is-mid' : '');
        return `<th class="m-th-q${hardClass}">${escapeHtml(col.no)}</th>`;
      }).join('');
      const headAns = group.cols.map(col => {
        const label = col.kind === 'choice'
          ? (col.answer || '—')
          : (col.fullScore ? `${col.fullScore}分` : '得分');
        return `<th class="m-th-ans${col.kind === 'choice' ? ' is-choice' : ' is-score'}">${escapeHtml(label)}</th>`;
      }).join('');
      const headRates = group.cols.map(col => {
        const rateNum = metricNumber(col.classRate);
        const rateText = rateNum !== null ? `${Math.round(rateNum)}%` : '—';
        const tone = rateNum === null ? '' : (rateNum < 50 ? ' is-rate-low' : (rateNum < 70 ? ' is-rate-mid' : ' is-rate-high'));
        return `<th class="m-th-rate${tone}">${escapeHtml(rateText)}</th>`;
      }).join('');

      const footCells = group.cols.map((col, offset) => {
        const colIdx = group.start + offset;
        let miss = 0;
        let valid = 0;
        for (const student of students) {
          if (student.absent || student.score === '') continue;
          valid += 1;
          const cell = student.cells?.[colIdx];
          if (!cell || cell.s !== 'r') miss += 1;
        }
        const ratio = valid > 0 ? miss / valid : 0;
        const tone = miss === 0 ? ' is-zero' : (ratio >= 0.4 ? ' is-high' : (ratio >= 0.2 ? ' is-mid' : ''));
        return `<td class="m-foot-cell${tone}">${miss}</td>`;
      }).join('');

      const bodyRows = students.map((student, index) => {
        const absent = student.absent || student.score === '';
        const rankText = absent ? '—' : (student.classRank || String(index + 1));
        if (absent) {
          return `<tr class="m-row is-absent">
            <td class="m-rank">—</td>
            <td class="m-name">${escapeHtml(student.name)}</td>
            <td class="m-total">缺考</td>
            <td class="m-absent-span" colspan="${group.cols.length}">缺考</td>
          </tr>`;
        }
        const tds = group.cols.map((col, offset) => {
          const cell = student.cells?.[group.start + offset] || { t: '—', s: 'b' };
          const cls = cell.s === 'r' ? 'is-right' : (cell.s === 'w' ? 'is-wrong' : (cell.s === 'p' ? 'is-partial' : 'is-blank'));
          return `<td class="m-cell ${cls}">${escapeHtml(cell.t)}</td>`;
        }).join('');
        return `<tr class="m-row${index % 2 === 1 ? ' is-alt' : ''}">
          <td class="m-rank">${escapeHtml(rankText)}</td>
          <td class="m-name">${escapeHtml(student.name)}</td>
          <td class="m-total">${escapeHtml(student.score)}</td>
          ${tds}
        </tr>`;
      }).join('\n');

      return `<template class="score-matrix-template">
        <header class="q-head source-head">
          <div class="q-title"><span class="q-badge">逐题明细${escapeHtml(rangeLabel)}</span>${scoreSection ? `<span class="q-section">${escapeHtml(scoreSection)}</span>` : ''}</div>
          <div class="q-meta">${legendHtml}${matrixMetaChips.map(text => `<span class="meta-chip">${escapeHtml(text)}</span>`).join('')}</div>
        </header>
        <span class="source-foot">${escapeHtml(title)}</span>
        <table class="matrix-table${denseClass}${compactClass}">
          <colgroup>${colTags}</colgroup>
          <thead>
            <tr class="m-head-q"><th rowspan="3" class="m-th-fixed">名次</th><th rowspan="3" class="m-th-fixed">姓名</th><th rowspan="3" class="m-th-fixed">总分</th>${headNos}</tr>
            <tr class="m-head-ans">${headAns}</tr>
            <tr class="m-head-rate">${headRates}</tr>
          </thead>
          <tbody>${bodyRows}</tbody>
          <tfoot>
            <tr class="m-foot-row"><td colspan="3" class="m-foot-label">错题 / 失分人数</td>${footCells}</tr>
          </tfoot>
        </table>
      </template>`;
    }).join('\n');
  } else if (students.length) {
    const scoreRows = students.map((student, index) => {
      const absent = student.absent || student.score === '';
      return `<div class="score-row${absent ? ' is-absent' : ''}">
        <span class="score-no">${index + 1}</span>
        <span class="score-name">${escapeHtml(student.name)}</span>
        <span class="score-code">${escapeHtml(student.code || '—')}</span>
        <span class="score-value">${absent ? '缺考' : escapeHtml(student.score)}</span>
        <span class="score-rank">${absent || !student.classRank ? '—' : escapeHtml(student.classRank)}</span>
        <span class="score-rank">${absent || !student.campusRank ? '—' : escapeHtml(student.campusRank)}</span>
      </div>`;
    }).join('\n');
    scoreTemplate = `<template class="score-template">
      <header class="q-head source-head">
        <div class="q-title"><span class="q-badge">学生成绩</span>${scoreSection ? `<span class="q-section">${escapeHtml(scoreSection)}</span>` : ''}</div>
        <div class="q-meta">${scoreMetaChips.map(text => `<span class="meta-chip">${escapeHtml(text)}</span>`).join('')}</div>
      </header>
      <span class="source-foot">${escapeHtml(title)}</span>
      <div class="score-head-row"><span>序号</span><span>姓名</span><span>学号</span><span>成绩</span><span>班级排名</span><span>年级排名</span></div>
      ${scoreRows}
    </template>`;
  }

  const tags = [data.subjectName, data.className].filter(Boolean)
    .map((item, index) => `<span class="cover-tag${index === 0 && data.subjectName ? ' is-subject' : ''}">${escapeHtml(item)}</span>`).join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)} · 逐题讲解</title>
<style>
  @page { size: 13.333in 7.5in; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; color: #16243a; font-family: "Noto Sans CJK SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page { position: relative; width: 13.333in; height: 7.5in; padding: 0.3in 0.4in 0.2in; overflow: hidden; background: #fff; display: flex; flex-direction: column; }
  .page + .page { break-before: page; page-break-before: always; }
  .question, .score { background: linear-gradient(180deg, #f8fbff 0%, #ffffff 30%, #ffffff 100%); }
  .question::before, .score::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 6px; background: linear-gradient(90deg, #2563eb, #12b981); }
  .score::before { background: linear-gradient(90deg, #0ea5e9, #10b981); }

  .cover { justify-content: space-between; padding: 0.52in 0.64in 0.36in; background: linear-gradient(135deg, #eff6ff 0%, #ffffff 50%, #ecfbf5 100%); }
  .cover::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 10px; background: linear-gradient(90deg, #1d4ed8, #0ea5e9, #10b981); }
  .cover-top { font-size: 20px; font-weight: 800; letter-spacing: 0.16em; color: #2563eb; }
  .cover-main h1 { margin: 16px 0 14px; max-width: 11in; font-size: 48px; line-height: 1.2; color: #0d2850; letter-spacing: 0.01em; }
  .cover-tags { display: flex; flex-wrap: wrap; gap: 10px; }
  .cover-tag { padding: 6px 18px; border-radius: 999px; border: 1px solid #b8ecd9; background: #e7fbf4; color: #0f5b49; font-size: 21px; font-weight: 800; }
  .cover-tag.is-subject { border-color: #c6dcff; background: #eaf2ff; color: #1e45a5; }
  .cover-stats { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 13px; margin: 18px 0; }
  .cover-stat-card { min-width: 0; min-height: 152px; display: flex; flex-direction: column; justify-content: space-between; padding: 15px 16px 14px; border-radius: 16px; border: 1px solid #d6e5f7; background: #ffffffd9; box-shadow: 0 3px 0 #dce9f61a; }
  .cover-stat-title { color: #3c5f86; font-size: 18px; font-weight: 800; line-height: 1.35; }
  .cover-stat-pair { display: flex; flex-direction: column; align-items: stretch; gap: 5px; }
  .cover-metric { min-width: 0; display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  .cover-metric span { flex: 0 0 auto; color: #7389a2; font-size: 13px; font-weight: 700; }
  .cover-metric b { min-width: 0; color: #12325b; font-size: 25px; font-weight: 900; line-height: 1.15; font-variant-numeric: tabular-nums; white-space: nowrap; text-align: right; }
  .cover-metric.is-grade b { color: #1e5ca7; }
  .cover-metric.is-winner span { color: #0b7a4d; font-weight: 800; }
  .cover-metric.is-winner b { padding: 1px 7px; border-radius: 7px; background: linear-gradient(180deg, #19b872, #0b8d58); color: #fff; box-shadow: 0 2px 0 #0b8d5820; }
  .cover-stat-card.is-rank .cover-stat-title { font-size: 16px; white-space: nowrap; }
  .cover-rank-value { display: flex; align-items: baseline; gap: 4px; color: #0e7a52; }
  .cover-rank-value b { font-size: 50px; font-weight: 900; line-height: 1; font-variant-numeric: tabular-nums; }
  .cover-rank-value span { color: #5d7c91; font-size: 18px; font-weight: 700; }
  .cover-footer { display: flex; justify-content: space-between; align-items: center; gap: 20px; padding-top: 12px; border-top: 1px solid #d8e6f5; font-size: 17px; color: #5d7590; }

  .score .q-badge { background: linear-gradient(180deg, #34d399, #059669); }
  .score-head-row, .score-row { display: grid; grid-template-columns: 56px minmax(0, 1.5fr) minmax(0, 1fr) 86px 104px 104px; align-items: center; gap: 10px; }
  .score-head-row { flex: 0 0 auto; padding: 3px 14px 1px; color: #667d96; font-size: 16px; font-weight: 800; letter-spacing: 0.04em; }
  .score-head-row > span:nth-child(1), .score-head-row > span:nth-child(n+4) { text-align: center; }
  .score-row { flex: 0 0 auto; padding: 4px 14px; border-radius: 10px; border: 1px solid #dfeaf7; background: #fff; color: #1f3654; font-size: 19px; line-height: 1.25; }
  .score-row.is-absent { background: #f5f8fc; border-color: #e7eef6; color: #8a9bb0; }
  .score-no { text-align: center; color: #7b8fa6; font-weight: 700; font-variant-numeric: tabular-nums; }
  .score-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #12325b; font-weight: 800; }
  .score-row.is-absent .score-name { color: #7c8fa5; }
  .score-code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #4c6582; font-variant-numeric: tabular-nums; }
  .score-value { text-align: center; color: #0c6b48; font-size: 21px; font-weight: 900; font-variant-numeric: tabular-nums; }
  .score-row.is-absent .score-value { color: #8a9bb0; font-size: 18px; }
  .score-rank { text-align: center; color: #315577; font-weight: 700; font-variant-numeric: tabular-nums; }

  .matrix-legend { display: inline-flex; align-items: center; gap: 10px; padding: 4px 12px; border-radius: 999px; border: 1px solid #d9e7f7; background: #fff; font-size: 14px; font-weight: 700; color: #334e6f; }
  .legend-item { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
  .lg-dot { display: inline-block; width: 12px; height: 12px; border-radius: 3px; border: 1px solid transparent; }
  .lg-dot.is-right { background: #dcfce7; border-color: #86efac; }
  .lg-dot.is-partial { background: #fef3c7; border-color: #fcd34d; }
  .lg-dot.is-wrong { background: #fee2e2; border-color: #fca5a5; }

  .page-body.matrix-body { gap: 0; padding-top: 8px; }
  .matrix-table { width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 2px; font-variant-numeric: tabular-nums; }
  .matrix-table .col-rank { width: 38px; }
  .matrix-table .col-name { width: 76px; }
  .matrix-table .col-total { width: 48px; }
  .matrix-table th, .matrix-table td { text-align: center; vertical-align: middle; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; border-radius: 4px; }
  .matrix-table .m-th-fixed { background: #edf4fc; color: #244166; font-size: 13px; font-weight: 800; border: 1px solid #d5e3f3; padding: 2px 3px; }
  .matrix-table .m-th-q { background: #f1f6fc; color: #163254; font-size: 13px; font-weight: 900; padding: 3px 2px 2px; border: 1px solid #dce8f5; }
  .matrix-table .m-th-q.is-hard { background: #fff1f2; color: #b91c1c; border-color: #fecdd3; }
  .matrix-table .m-th-q.is-mid { background: #fffbeb; color: #b45309; border-color: #fde68a; }
  .matrix-table .m-th-ans { background: #f8fafc; color: #475569; font-size: 11px; font-weight: 800; padding: 1px 2px; }
  .matrix-table .m-th-ans.is-choice { color: #1d4ed8; }
  .matrix-table .m-th-ans.is-score { color: #64748b; }
  .matrix-table .m-th-rate { font-size: 11px; font-weight: 800; padding: 1px 2px 2px; }
  .matrix-table .m-th-rate.is-rate-high { background: #ecfdf5; color: #0f766e; }
  .matrix-table .m-th-rate.is-rate-mid { background: #fef3c7; color: #b45309; }
  .matrix-table .m-th-rate.is-rate-low { background: #fee2e2; color: #b91c1c; }

  .matrix-table .m-row td { height: 26px; font-size: 14px; line-height: 1.15; padding: 1px 2px; }
  .matrix-table.is-compact .m-row td { height: 22px; font-size: 13px; }
  .matrix-table.is-dense .m-th-q { font-size: 11.5px; }
  .matrix-table.is-dense .m-row td { font-size: 12.5px; }
  .matrix-table.is-dense.is-compact .m-row td { font-size: 12px; }
  .matrix-table .m-rank { background: #f8fafc; color: #64748b; font-weight: 700; }
  .matrix-table .m-name { background: #f8fafc; color: #0f294a; font-weight: 800; text-align: left; padding-left: 6px; padding-right: 4px; }
  .matrix-table .m-total { background: #f0fdf4; color: #0c6b48; font-weight: 900; }
  .matrix-table .m-row.is-alt .m-rank, .matrix-table .m-row.is-alt .m-name { background: #eef4fa; }
  .matrix-table .m-row.is-alt .m-total { background: #e6faee; }
  .matrix-table .m-cell { font-weight: 800; }
  .matrix-table .m-cell.is-right { background: #dcfce7; color: #166534; }
  .matrix-table .m-cell.is-wrong { background: #fee2e2; color: #b91c1c; }
  .matrix-table .m-cell.is-partial { background: #fef3c7; color: #92400e; }
  .matrix-table .m-cell.is-blank { background: #f1f5f9; color: #94a3b8; font-weight: 600; }
  .matrix-table .m-row.is-absent .m-rank,
  .matrix-table .m-row.is-absent .m-name,
  .matrix-table .m-row.is-absent .m-total,
  .matrix-table .m-absent-span { background: #f5f7fa; color: #94a3b8; font-weight: 600; }

  .matrix-table .m-foot-row td { height: 24px; font-size: 12px; font-weight: 800; border-top: 2px solid #cbd5e1; }
  .matrix-table .m-foot-label { background: #f1f5f9; color: #334155; text-align: right; padding-right: 8px; }
  .matrix-table .m-foot-cell { background: #f8fafc; color: #475569; }
  .matrix-table .m-foot-cell.is-zero { background: #ecfdf5; color: #0f766e; }
  .matrix-table .m-foot-cell.is-mid { background: #fef3c7; color: #b45309; }
  .matrix-table .m-foot-cell.is-high { background: #fee2e2; color: #b91c1c; font-weight: 900; }

  .q-head { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding-bottom: 11px; border-bottom: 2px solid #e1ecf8; }
  .q-title { min-width: 0; display: flex; align-items: center; gap: 12px; }
  .q-badge { flex: 0 0 auto; padding: 5px 16px; border-radius: 999px; background: linear-gradient(180deg, #3b82f6, #1d4ed8); color: #fff; font-size: 24px; font-weight: 900; white-space: nowrap; }
  .q-section { min-width: 0; max-width: 330px; padding: 4px 12px; border-radius: 999px; background: #eef5ff; color: #48698f; font-size: 17px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .q-meta { flex: 0 0 auto; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
  .meta-chip { padding: 5px 12px; border-radius: 999px; border: 1px solid #d9e7f7; background: #f1f6fc; color: #27496f; font-size: 17px; font-weight: 700; white-space: nowrap; }
  .meta-chip.is-up { border-color: #9fe0bd; background: #e8fbf1; color: #0e7a48; font-weight: 900; }
  .meta-chip.is-down { border-color: #f3b2ab; background: #fff0ee; color: #b42318; font-weight: 900; }

  .page-body { flex: 1 1 auto; min-height: 0; overflow: hidden; display: flex; flex-direction: column; gap: 12px; padding-top: 14px; }
  .page-body.score-body { gap: 4px; }
  .page-body.q-layout { flex-direction: row; align-items: stretch; gap: 18px; }
  .left-column { flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 10px; overflow: hidden; }
  .right-side { flex: 0 0 380px; min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 8px; overflow: hidden; }
  .right-side .answer-box { padding: 10px 12px; border-radius: 13px; }
  .right-side .answer-box .label { margin-bottom: 2px; font-size: 15px; }
  .right-side .answer-box .answer { font-size: 28px; }
  .right-side .answer-box .answer img { max-height: 96px; }
  .right-side .stats-box { padding: 9px 11px; border-radius: 13px; }
  .right-side .panel-title { margin-bottom: 6px; font-size: 17px; }
  .right-side .panel-title::before { width: 4px; height: 17px; }
  .right-side .grade-stats-box .panel-title::before { background: #0ea5e9; }
  .right-side .stats { display: flex; flex-direction: column; gap: 5px; }
  .right-side .stat-row { grid-template-columns: 74px minmax(0, 1fr) 66px 48px; gap: 5px; font-size: 16px; }
  .right-side .stat-bar { height: 14px; }
  .right-side .stat-rate { font-size: 16px; }
  .right-side .stat-count { font-size: 14px; }
  .right-side .stats .empty { font-size: 15px; }
  .right-side .unanswered-box { padding: 8px 11px; border-radius: 12px; border: 1px solid #f0c5c0; background: #fff5f4; color: #8d2c24; font-size: 15px; line-height: 1.55; }
  .right-side .unanswered-title { margin-right: 6px; color: #b42318; font-weight: 900; white-space: nowrap; }
  .right-side .unanswered-names { color: #7b2c25; font-weight: 700; overflow-wrap: anywhere; }
  .right-side .zero-score-box { border-color: #f2d49b; background: #fffbeb; color: #8a5a0a; }
  .right-side .zero-score-box .unanswered-title { color: #b45309; }
  .right-side .zero-score-box .unanswered-names { color: #7c5211; }

  .sub-stats-box .panel-title::before { background: #10b981; }
  .sub-stats-list { display: flex; flex-direction: column; gap: 6px; }
  .sub-stat-card { padding: 7px 9px; border-radius: 10px; border: 1px solid #e1ebf6; background: #f8fbff; }
  .sub-card-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 5px; }
  .sub-card-title { min-width: 0; display: flex; align-items: center; gap: 5px; font-size: 15px; color: #122d52; }
  .sub-card-title b { font-weight: 900; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sub-score { flex: 0 0 auto; padding: 1px 6px; border-radius: 999px; background: #e8f1fd; color: #27518c; font-size: 12px; font-weight: 800; }
  .sub-card-rates { flex: 0 0 auto; display: flex; align-items: center; gap: 4px; }
  .sub-rate-chip { padding: 1px 7px; border-radius: 999px; border: 1px solid #d7e5f6; background: #eef5ff; color: #224770; font-size: 12px; font-weight: 800; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .sub-rate-chip.is-up { border-color: #9fe0bd; background: #e8fbf1; color: #0e7a48; }
  .sub-rate-chip.is-down { border-color: #f3b2ab; background: #fff0ee; color: #b42318; }
  .sub-rate-chip.is-grade { border-color: #cde7f9; background: #f0f9ff; color: #0369a1; }
  .sub-bars { display: flex; flex-direction: column; gap: 3px; }
  .sub-stat-row { display: grid; grid-template-columns: 52px minmax(0, 1fr) 48px 34px; align-items: center; gap: 4px; font-size: 13px; line-height: 1.15; font-variant-numeric: tabular-nums; }
  .sub-stat-row.has-grade { grid-template-columns: 48px minmax(0, 1fr) 44px 32px 46px; }
  .sub-stat-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #243a58; font-weight: 800; }
  .sub-stat-bar { height: 10px; border-radius: 6px; overflow: hidden; background: #e3ebf5; }
  .sub-stat-bar i { display: block; height: 100%; border-radius: 6px; background: linear-gradient(90deg, #7b92b2, #5a7498); }
  .sub-stat-row.is-correct .sub-stat-label { color: #137a45; }
  .sub-stat-row.is-correct .sub-stat-bar i { background: linear-gradient(90deg, #1fa963, #35d488); }
  .sub-stat-rate { text-align: right; color: #1f3654; font-weight: 800; white-space: nowrap; }
  .sub-stat-count { text-align: right; color: #667b94; font-size: 12px; white-space: nowrap; }
  .sub-stat-grade { text-align: right; color: #0284c7; font-size: 11.5px; font-weight: 700; white-space: nowrap; }
  .sub-empty { margin: 0; color: #7a8da4; font-size: 13px; }
  .sub-alert { margin-top: 4px; padding: 2px 6px; border-radius: 6px; font-size: 12px; line-height: 1.35; display: flex; gap: 5px; }
  .sub-alert b { flex: 0 0 auto; font-weight: 900; }
  .sub-alert span { min-width: 0; overflow-wrap: anywhere; font-weight: 700; }
  .sub-alert.is-unanswered { background: #fff2f0; color: #9f2d24; }
  .sub-alert.is-zero { background: #fffbeb; color: #9a5b0c; }

  .sub-stats-box.is-compact { padding: 7px 9px; }
  .sub-stats-box.is-compact .panel-title { margin-bottom: 4px; font-size: 15px; }
  .sub-stats-box.is-compact .sub-stats-list { gap: 4px; }
  .sub-stats-box.is-compact .sub-stat-card { padding: 4px 7px; border-radius: 8px; }
  .sub-stats-box.is-compact .sub-card-head { margin-bottom: 3px; }
  .sub-stats-box.is-compact .sub-card-title { font-size: 13.5px; }
  .sub-stats-box.is-compact .sub-rate-chip { font-size: 11px; padding: 0 5px; }
  .sub-stats-box.is-compact .sub-stat-row { font-size: 11.5px; gap: 3px; }
  .sub-stats-box.is-compact .sub-stat-bar { height: 8px; }
  .sub-stats-box.is-compact .sub-stat-count { font-size: 11px; }
  .sub-stats-box.is-compact .sub-stat-grade { font-size: 10.5px; }
  .sub-stats-box.is-compact .sub-alert { margin-top: 2px; font-size: 11px; padding: 1px 5px; }

  .sub-sum-list { display: flex; flex-direction: column; gap: 5px; }
  .sub-sum-row { display: grid; grid-template-columns: 92px minmax(0, 1fr) 52px 58px; align-items: center; gap: 6px; font-size: 14px; font-variant-numeric: tabular-nums; }
  .sub-sum-title { display: flex; align-items: baseline; gap: 4px; overflow: hidden; white-space: nowrap; color: #163254; }
  .sub-sum-title b { font-weight: 900; overflow: hidden; text-overflow: ellipsis; }
  .sub-sum-title small { color: #647b96; font-size: 11.5px; font-weight: 700; }
  .sub-sum-bar { height: 11px; border-radius: 6px; overflow: hidden; background: #e3ebf5; }
  .sub-sum-bar i { display: block; height: 100%; border-radius: 6px; background: linear-gradient(90deg, #3b82f6, #60a5fa); }
  .sub-sum-row.is-up .sub-sum-bar i { background: linear-gradient(90deg, #1fa963, #35d488); }
  .sub-sum-row.is-down .sub-sum-bar i { background: linear-gradient(90deg, #ef4444, #f87171); }
  .sub-sum-rate { text-align: right; font-weight: 900; color: #163254; }
  .sub-sum-row.is-up .sub-sum-rate { color: #0e7a48; }
  .sub-sum-row.is-down .sub-sum-rate { color: #b42318; }
  .sub-sum-grade { text-align: right; font-size: 12px; font-weight: 700; color: #0284c7; white-space: nowrap; }
  .sub-sum-hint { margin-top: 6px; text-align: right; font-size: 12.5px; font-weight: 700; color: #4a6b90; }

  .page-body.sub-detail-body { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-content: start; gap: 12px; padding-top: 12px; }
  .sub-stat-card.is-detailed { padding: 11px 14px; border-radius: 13px; border: 1.5px solid #dce8f6; background: #fff; }
  .sub-stat-card.is-detailed .sub-card-head { margin-bottom: 8px; }
  .sub-stat-card.is-detailed .sub-card-title { font-size: 19px; }
  .sub-stat-card.is-detailed .sub-score { font-size: 14px; padding: 2px 9px; }
  .sub-stat-card.is-detailed .sub-rate-chip { font-size: 14.5px; padding: 2px 9px; }
  .sub-stat-card.is-detailed .sub-bars { gap: 5px; }
  .sub-stat-card.is-detailed .sub-stat-row { grid-template-columns: 68px minmax(0, 1fr) 64px 48px; gap: 7px; font-size: 16px; }
  .sub-stat-card.is-detailed .sub-stat-row.has-grade { grid-template-columns: 64px minmax(0, 1fr) 60px 46px 64px; }
  .sub-stat-card.is-detailed .sub-stat-bar { height: 14px; }
  .sub-stat-card.is-detailed .sub-stat-count { font-size: 14.5px; }
  .sub-stat-card.is-detailed .sub-stat-grade { font-size: 14px; }
  .sub-stat-card.is-detailed .sub-alert { margin-top: 6px; padding: 4px 8px; font-size: 14px; }
  .block { flex: 0 0 auto; min-width: 0; }
  .rich-block { font-size: 26px; line-height: 1.55; color: #12243d; }
  .rich-block p { margin: 0 0 10px; }
  .rich-block p:last-child { margin-bottom: 0; }
  .rich-block img { max-width: 100%; height: auto !important; display: inline-block; vertical-align: middle; }
  .rich-block table { border-collapse: collapse; max-width: 100%; }
  .rich-block td, .rich-block th { border: 1px solid #aebdd0; padding: 6px 10px; }
  .analysis-rich { font-size: 22px; line-height: 1.55; color: #1a2c44; }
  .img-block { display: flex; justify-content: center; }
  .img-block img { display: block; max-width: 100%; height: auto !important; }
  .img-slice { width: 100%; }
  .img-slice img { display: block; max-width: none; }
  .option { padding: 8px 14px; border-radius: 12px; border: 1px solid #e3edf8; background: #fff; font-size: 24px; line-height: 1.5; }
  .option b { margin-right: 6px; color: #1d4ed8; }
  .answer-box { padding: 14px 20px; border-radius: 16px; border: 1.5px solid #a8dfbd; background: linear-gradient(135deg, #e8faf0, #f4fff8); }
  .answer-box .label { margin-bottom: 5px; color: #137a45; font-size: 18px; font-weight: 800; letter-spacing: 0.08em; }
  .answer-box .answer { color: #0c5a31; font-size: 38px; font-weight: 900; line-height: 1.3; overflow-wrap: anywhere; }
  .answer-box .answer p { margin: 0; }
  .answer-box .answer img { display: block; max-width: 100%; max-height: 340px; width: auto !important; height: auto !important; margin: 4px auto; }
  .answer-missing { color: #60748c; font-size: 22px; font-weight: 700; }
  .stats-box { padding: 15px 20px; border-radius: 16px; border: 1.5px solid #dce8f6; background: #fff; }
  .panel-title { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; color: #17365e; font-size: 21px; font-weight: 900; }
  .panel-title::before, .analysis-label::before { content: ""; width: 5px; height: 21px; border-radius: 3px; background: #2563eb; display: inline-block; }
  .analysis-label { display: flex; align-items: center; gap: 8px; padding: 2px 0 0; color: #17365e; font-size: 21px; font-weight: 900; }
  .stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 11px 34px; }
  .stat-row { display: grid; grid-template-columns: 86px minmax(0, 1fr) 94px 78px; align-items: center; gap: 10px; font-size: 21px; line-height: 1.2; }
  .stat-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #243a58; font-weight: 800; }
  .stat-bar { height: 19px; border-radius: 10px; overflow: hidden; background: #e7edf6; }
  .stat-bar i { display: block; height: 100%; border-radius: 10px; background: linear-gradient(90deg, #7b92b2, #5a7498); }
  .stat-row.is-correct .stat-label { color: #137a45; }
  .stat-row.is-correct .stat-bar i { background: linear-gradient(90deg, #1fa963, #35d488); }
  .stat-rate { text-align: right; color: #1f3654; font-weight: 800; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .stat-count { text-align: right; color: #667b94; font-size: 19px; white-space: nowrap; }
  .stats .empty { margin: 0; color: #667b94; font-size: 20px; }
  .q-foot { flex: 0 0 auto; display: flex; justify-content: space-between; align-items: center; gap: 18px; margin-top: 10px; padding-top: 8px; border-top: 1px solid #e1e9f3; color: #73869d; font-size: 15px; }
  .foot-page { padding: 3px 12px; border-radius: 999px; background: #eff6ff; color: #315781; font-weight: 800; }
  .empty { color: #8395aa; }
</style>
</head>
<body>
<section class="page cover">
  <div>
    <div class="cover-top">晨计 · 逐题讲解课件</div>
    <div class="cover-main">
      <h1>${escapeHtml(data.examName)}</h1>
      <div class="cover-tags">${tags}</div>
    </div>
  </div>
  ${coverStatsHtml(summary)}
  <div class="cover-footer"><span>共 ${data.questions.length} 道试题${summary.fullScore ? ` · 满分 ${escapeHtml(summary.fullScore)} 分` : ''}</span><span>生成时间：${escapeHtml(generatedAt)}</span></div>
</section>
<div id="score-pages"></div>
<div id="question-pages"></div>
${templates}
${scoreTemplate}
<script>
(function () {
  var output = document.getElementById('question-pages');
  var scoreOutput = document.getElementById('score-pages');
  var scoreTemplate = document.querySelector('template.score-template');
  var scoreMatrixTemplates = Array.prototype.slice.call(document.querySelectorAll('template.score-matrix-template'));
  var templates = Array.prototype.slice.call(document.querySelectorAll('template.question-template'));

  function makeScorePage(meta, continued) {
    var page = document.createElement('section');
    page.className = 'page score';
    var head = meta.head.cloneNode(true);
    head.classList.remove('source-head');
    if (continued) {
      var badge = head.querySelector('.q-badge');
      if (badge) badge.textContent = badge.textContent.replace(/（续）$/, '') + '（续）';
    }
    var body = document.createElement('div');
    body.className = 'page-body ' + (meta.bodyClass || 'score-body');
    var foot = document.createElement('footer');
    foot.className = 'q-foot';
    var left = document.createElement('span');
    left.textContent = meta.footText;
    var right = document.createElement('span');
    right.className = 'foot-page';
    right.textContent = '00 / 00';
    foot.appendChild(left);
    foot.appendChild(right);
    page.appendChild(head);
    page.appendChild(body);
    page.appendChild(foot);
    scoreOutput.appendChild(page);
    if (meta.tableHead) body.appendChild(meta.tableHead.cloneNode(true));
    return body;
  }

  function renderMatrixTemplate(tpl) {
    var content = tpl.content;
    var headSource = content.querySelector('.source-head');
    var footSource = content.querySelector('.source-foot');
    var srcTable = content.querySelector('table.matrix-table');
    if (!srcTable) return;
    var colgroup = srcTable.querySelector('colgroup');
    var thead = srcTable.querySelector('thead');
    var tfoot = srcTable.querySelector('tfoot');
    var rows = Array.prototype.slice.call(srcTable.querySelectorAll('tbody tr')).map(function (row) {
      return row.cloneNode(true);
    });
    var meta = {
      head: headSource,
      footText: footSource ? footSource.textContent : '',
      bodyClass: 'matrix-body'
    };
    var currentBody = null;
    var currentTbody = null;
    var pageStarted = false;
    function fresh() {
      currentBody = makeScorePage(meta, pageStarted);
      pageStarted = true;
      var table = document.createElement('table');
      table.className = srcTable.className;
      if (colgroup) table.appendChild(colgroup.cloneNode(true));
      if (thead) table.appendChild(thead.cloneNode(true));
      currentTbody = document.createElement('tbody');
      table.appendChild(currentTbody);
      if (tfoot) table.appendChild(tfoot.cloneNode(true));
      currentBody.appendChild(table);
    }
    fresh();
    rows.forEach(function (row) {
      currentTbody.appendChild(row);
      if (currentBody.scrollHeight > currentBody.clientHeight + 1) {
        currentTbody.removeChild(row);
        if (currentTbody.children.length > 0) {
          fresh();
          currentTbody.appendChild(row);
        } else {
          currentTbody.appendChild(row);
        }
      }
    });
  }

  function renderScorePages() {
    if (!scoreOutput) return;
    if (scoreMatrixTemplates.length) {
      scoreMatrixTemplates.forEach(renderMatrixTemplate);
      return;
    }
    if (!scoreTemplate) return;
    var content = scoreTemplate.content;
    var headSource = content.querySelector('.source-head');
    var footSource = content.querySelector('.source-foot');
    var tableHead = content.querySelector('.score-head-row');
    var rows = Array.prototype.slice.call(content.querySelectorAll('.score-row')).map(function (row) {
      return row.cloneNode(true);
    });
    var meta = { head: headSource, footText: footSource ? footSource.textContent : '', tableHead: tableHead };
    var current = null;
    var pageStarted = false;
    function fresh() {
      current = makeScorePage(meta, pageStarted);
      pageStarted = true;
    }
    fresh();
    rows.forEach(function (row) {
      current.appendChild(row);
      if (current.scrollHeight > current.clientHeight + 1) {
        current.removeChild(row);
        if (current.children.length > 1) {
          fresh();
          current.appendChild(row);
        } else {
          current.appendChild(row);
        }
      }
    });
  }

  function makePage(template, continued) {
    var page = document.createElement('section');
    page.className = 'page question';
    var head = template.head.cloneNode(true);
    head.classList.remove('source-head');
    if (continued) {
      var badge = head.querySelector('.q-badge');
      if (badge) badge.textContent = badge.textContent.replace(/（续）$/, '') + '（续）';
    }
    var body = document.createElement('div');
    body.className = 'page-body';
    var foot = document.createElement('footer');
    foot.className = 'q-foot';
    var left = document.createElement('span');
    left.textContent = template.footText;
    var right = document.createElement('span');
    right.className = 'foot-page';
    right.textContent = '00 / 00';
    foot.appendChild(left);
    foot.appendChild(right);
    page.appendChild(head);
    page.appendChild(body);
    page.appendChild(foot);
    output.appendChild(page);
    return body;
  }

  function makeImgBlock(img) {
    var block = document.createElement('div');
    block.className = 'block img-block';
    var clone = img.cloneNode(true);
    block.appendChild(clone);
    return block;
  }

  function flattenRich(source, kind) {
    var rich = source.querySelector('.rich') || source;
    var blocks = [];
    Array.prototype.forEach.call(rich.childNodes, function (node) {
      if (node.nodeType === 3) {
        if (node.textContent.trim()) {
          var textBlock = document.createElement('div');
          textBlock.className = 'block rich-block ' + kind + '-rich';
          textBlock.textContent = node.textContent;
          blocks.push(textBlock);
        }
        return;
      }
      if (node.nodeType !== 1) return;
      if (node.tagName === 'IMG') {
        blocks.push(makeImgBlock(node));
        return;
      }
      var meaningful = Array.prototype.filter.call(node.childNodes, function (child) {
        return child.nodeType === 1 || (child.nodeType === 3 && child.textContent.trim());
      });
      if (meaningful.length === 1 && meaningful[0].nodeType === 1 && meaningful[0].tagName === 'IMG') {
        blocks.push(makeImgBlock(meaningful[0]));
        return;
      }
      var elements = Array.prototype.slice.call(node.children || []);
      if (elements.length > 1 && elements.every(function (el) { return el.tagName === 'IMG'; }) && !node.textContent.trim()) {
        elements.forEach(function (img) { blocks.push(makeImgBlock(img)); });
        return;
      }
      var block = document.createElement('div');
      block.className = 'block rich-block ' + kind + '-rich';
      block.appendChild(node.cloneNode(true));
      blocks.push(block);
    });
    return blocks;
  }

  function contentHeight(body) {
    var style = window.getComputedStyle(body);
    return body.clientHeight - parseFloat(style.paddingTop || 0) - parseFloat(style.paddingBottom || 0) - 6;
  }

  function splitTextBlock(block, pageBody) {
    var text = String(block.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) return [block];
    var maxH = contentHeight(pageBody);
    var chunks = [];
    var pos = 0;
    while (pos < text.length) {
      var lo = 1;
      var hi = Math.min(text.length - pos, 4000);
      var best = 1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        var probe = block.cloneNode(false);
        probe.style.zoom = '';
        probe.textContent = text.slice(pos, pos + mid);
        pageBody.appendChild(probe);
        var probeH = probe.getBoundingClientRect().height;
        pageBody.removeChild(probe);
        if (probeH <= maxH) { best = mid; lo = mid + 1; }
        else { hi = mid - 1; }
      }
      var cut = best;
      var segment = text.slice(pos, pos + best);
      var lastBreak = -1;
      ['。', '；', '！', '？', ';', '.', ' '].forEach(function (mark) {
        lastBreak = Math.max(lastBreak, segment.lastIndexOf(mark));
      });
      if (lastBreak >= Math.floor(best * 0.55)) cut = lastBreak + 1;
      var chunk = block.cloneNode(false);
      chunk.style.zoom = '';
      chunk.textContent = text.slice(pos, pos + cut);
      chunks.push(chunk);
      pos += cut;
      while (pos < text.length && text.charAt(pos) === ' ') pos++;
    }
    return chunks.length ? chunks : [block];
  }

  function makeSlice(img, rect, sliceHeight, offset) {
    var wrap = document.createElement('div');
    wrap.className = 'block img-slice';
    wrap.style.height = sliceHeight + 'px';
    wrap.style.position = 'relative';
    wrap.style.overflow = 'hidden';
    wrap.style.width = '100%';
    var clone = img.cloneNode(false);
    clone.style.width = rect.width + 'px';
    clone.style.height = rect.height + 'px';
    clone.style.maxWidth = 'none';
    clone.style.position = 'absolute';
    clone.style.left = '50%';
    clone.style.top = (-offset) + 'px';
    clone.style.transform = 'translateX(-50%)';
    wrap.appendChild(clone);
    return wrap;
  }

  function cloneQuestionHead(meta, continued, mode) {
    var head = meta.head.cloneNode(true);
    head.classList.remove('source-head');
    var badge = head.querySelector('.q-badge');
    if (badge) {
      var base = badge.textContent.replace(/（续）$/g, '');
      if (mode === 'analysis' && !/解析$/.test(base)) base += ' 解析';
      if (mode === 'substats' && !/小题得分$/.test(base)) base += ' 小题得分';
      if (continued) base += '（续）';
      badge.textContent = base;
    }
    return head;
  }

  function createFoot(footText) {
    var foot = document.createElement('footer');
    foot.className = 'q-foot';
    var left = document.createElement('span');
    left.textContent = footText;
    var right = document.createElement('span');
    right.className = 'foot-page';
    right.textContent = '00 / 00';
    foot.appendChild(left);
    foot.appendChild(right);
    return foot;
  }

  function createQuestionPage(meta, continued) {
    var page = document.createElement('section');
    page.className = 'page question';
    var body = document.createElement('div');
    body.className = 'page-body q-layout';
    var left = document.createElement('div');
    left.className = 'left-column';
    var right = document.createElement('div');
    right.className = 'right-side';
    meta.sideBlocks.forEach(function (block) {
      right.appendChild(block.cloneNode(true));
    });
    body.appendChild(left);
    body.appendChild(right);
    page.appendChild(cloneQuestionHead(meta, continued, ''));
    page.appendChild(body);
    page.appendChild(createFoot(meta.footText));
    output.appendChild(page);
    return { page: page, left: left, right: right };
  }

  function createSubStatsPage(meta, continued) {
    var page = document.createElement('section');
    page.className = 'page question sub-detail-page';
    var body = document.createElement('div');
    body.className = 'page-body sub-detail-body';
    page.appendChild(cloneQuestionHead(meta, continued, 'substats'));
    page.appendChild(body);
    page.appendChild(createFoot(meta.footText));
    output.appendChild(page);
    return { page: page, body: body };
  }

  function createAnalysisPage(meta, continued) {
    var page = document.createElement('section');
    page.className = 'page question analysis-page';
    var body = document.createElement('div');
    body.className = 'page-body analysis-body';
    page.appendChild(cloneQuestionHead(meta, continued, 'analysis'));
    page.appendChild(body);
    page.appendChild(createFoot(meta.footText));
    output.appendChild(page);
    return { page: page, body: body };
  }

  var imageDimensions = {};
  var paperRefWidth = 0;

  function getImageDim(img) {
    var src = img.getAttribute('src') || '';
    var dim = imageDimensions[src];
    if (dim && dim.w > 0 && dim.h > 0) return dim;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      return { w: img.naturalWidth, h: img.naturalHeight };
    }
    return null;
  }

  function isInlineSymbolImg(img, dim) {
    if (!dim || dim.h > 48 || dim.w > 240) return false;
    if (img.closest && img.closest('.img-block')) return false;
    var host = img.closest ? img.closest('.rich-block, .option') : null;
    if (!host) return false;
    var text = String(host.textContent || '').replace(/[\s\u3000]+/g, '');
    return text.length > 1;
  }

  function computePaperRefWidth() {
    var widths = [];
    templates.forEach(function (tpl) {
      var stemNodes = tpl.content.querySelectorAll('.source-rich[data-kind="stem"] img');
      Array.prototype.forEach.call(stemNodes, function (img) {
        var dim = getImageDim(img);
        if (!dim || dim.w < 640) return;
        if (dim.h <= 48 && dim.w <= 240) return;
        widths.push(dim.w);
      });
    });
    if (!widths.length) return 0;
    widths.sort(function (a, b) { return a - b; });
    return widths[Math.min(widths.length - 1, Math.floor(widths.length * 0.9))];
  }

  function applyProportionalImageSizing(blocks, colW) {
    if (!blocks || !blocks.length || !colW || colW <= 0) return;
    var safeColW = Math.max(160, Math.floor(colW - 2));
    var entries = [];
    blocks.forEach(function (block) {
      var imgs = block.querySelectorAll('img');
      Array.prototype.forEach.call(imgs, function (img) {
        var dim = getImageDim(img);
        if (!dim) return;
        var inlineSym = isInlineSymbolImg(img, dim);
        entries.push({ img: img, dim: dim, inlineSym: inlineSym });
      });
    });
    if (!entries.length) return;
    var qMaxW = 0;
    entries.forEach(function (entry) {
      if (!entry.inlineSym && entry.dim.w > qMaxW) qMaxW = entry.dim.w;
    });
    // 统一原始尺寸缩放基准：第一张满栏宽图充分利用可用宽度得到比值 r = safeColW / refOrigW，同一题其他图片严格按同一比值等比缩放。
    var refOrigW = paperRefWidth > 0
      ? (qMaxW >= paperRefWidth * 0.7 ? qMaxW : paperRefWidth)
      : Math.max(qMaxW, 850);
    var ratio = safeColW / Math.max(1, refOrigW);
    entries.forEach(function (entry) {
      var img = entry.img;
      var dim = entry.dim;
      img.style.aspectRatio = '';
      if (entry.inlineSym) {
        var targetH = Math.round(Math.max(24, Math.min(48, dim.h * 0.52)));
        var inlineW = Math.max(12, Math.round(targetH * (dim.w / Math.max(1, dim.h))));
        img.style.width = inlineW + 'px';
        img.style.height = 'auto';
        img.style.maxWidth = '100%';
        return;
      }
      var inOption = Boolean(img.closest && img.closest('.option'));
      var maxAllowedW = inOption ? Math.max(48, safeColW - 60) : safeColW;
      var targetW = Math.round(Math.max(24, Math.min(maxAllowedW, dim.w * ratio)));
      img.style.width = targetW + 'px';
      img.style.height = 'auto';
      img.style.maxWidth = '100%';
    });
  }

  function flowSubStatCards(cards, meta) {
    if (!cards || !cards.length) return;
    var started = false;
    var body = null;
    function fresh() {
      body = createSubStatsPage(meta, started).body;
      started = true;
      return body;
    }
    fresh();
    cards.forEach(function (card) {
      body.appendChild(card);
      if (body.scrollHeight > body.clientHeight + 1 && body.children.length > 1) {
        body.removeChild(card);
        fresh();
        body.appendChild(card);
      }
    });
  }

  function scaleImageBlock(img, imageRect, maxHeight) {
    if (!img || !imageRect || !imageRect.height || maxHeight <= 0) return;
    var scale = Math.min(1, (maxHeight / imageRect.height) * 0.992);
    if (scale < 0.999) {
      img.style.width = Math.max(32, Math.floor(imageRect.width * scale)) + 'px';
      img.style.height = 'auto';
    }
  }

  function flowBlocks(blocks, initialContainer, openFresh) {
    var container = initialContainer;
    var queue = blocks.slice();
    while (queue.length) {
      var block = queue.shift();
      if (!container) container = openFresh();
      container.appendChild(block);
      if (container.scrollHeight <= container.clientHeight + 1) continue;
      var blockH = block.getBoundingClientRect().height;
      var img = block.classList.contains('img-block') ? block.querySelector('img') : null;
      var imageRect = img ? img.getBoundingClientRect() : null;
      container.removeChild(block);
      if (container.children.length > 0) {
        container = openFresh();
        queue.unshift(block);
        continue;
      }
      var maxContentH = contentHeight(container);
      if (img && imageRect && imageRect.height > 0) {
        // 单张图片整张保留，绝不裁成几页；仅在高度超过整页时按比例整体缩放。
        scaleImageBlock(img, imageRect, maxContentH);
        container.appendChild(block);
        if (container.scrollHeight > container.clientHeight + 1) {
          var renderedH = block.getBoundingClientRect().height;
          var usedH = container.scrollHeight - renderedH;
          var availH = container.clientHeight - usedH - 1;
          if (availH > 20 && renderedH > availH) {
            var currentWidth = parseFloat(img.style.width) || imageRect.width;
            img.style.width = Math.max(32, Math.floor(currentWidth * availH / renderedH)) + 'px';
          }
        }
        continue;
      }
      if (!block.querySelector('img,table,svg') && String(block.textContent || '').trim()) {
        var chunks = splitTextBlock(block, container);
        if (chunks.length > 1) {
          for (var ci = chunks.length - 1; ci >= 0; ci--) queue.unshift(chunks[ci]);
          continue;
        }
      }
      if (blockH > maxContentH + 1) {
        var fallbackScale = Math.max(0.3, maxContentH / blockH);
        var scaledWrap = document.createElement('div');
        scaledWrap.className = 'block scaled-block';
        scaledWrap.style.height = (blockH * fallbackScale) + 'px';
        scaledWrap.style.width = '100%';
        scaledWrap.style.overflow = 'hidden';
        block.style.transformOrigin = 'top left';
        block.style.transform = 'scale(' + fallbackScale + ')';
        block.style.width = (100 / fallbackScale) + '%';
        scaledWrap.appendChild(block);
        container.appendChild(scaledWrap);
        continue;
      }
      container.appendChild(block);
    }
    return container;
  }

  function renderQuestion(tpl) {
    var content = tpl.content;
    var headSource = content.querySelector('.source-head');
    var footSource = content.querySelector('.source-foot');
    var stemBlocks = [];
    var analysisBlocks = [];
    var analysisLabel = null;
    var sideBlocks = [];
    var subSummarySource = null;
    var subDetailCards = [];
    Array.prototype.forEach.call(content.children, function (node) {
      if (node.classList.contains('source-head') || node.classList.contains('source-foot')) return;
      if (node.classList.contains('source-sub-summary')) {
        subSummarySource = node;
        return;
      }
      if (node.classList.contains('source-sub-card')) {
        var card = node.firstElementChild ? node.firstElementChild.cloneNode(true) : null;
        if (card) subDetailCards.push(card);
        return;
      }
      if (node.classList.contains('source-rich')) {
        var kind = node.dataset.kind || 'stem';
        var blocks = flattenRich(node, kind);
        if (kind === 'analysis') analysisBlocks = analysisBlocks.concat(blocks);
        else stemBlocks = stemBlocks.concat(blocks);
        return;
      }
      if (node.classList.contains('source-option')) {
        var option = document.createElement('div');
        option.className = 'block option';
        option.innerHTML = node.innerHTML;
        stemBlocks.push(option);
        return;
      }
      if (node.classList.contains('source-label')) {
        var label = document.createElement('div');
        label.className = 'block analysis-label';
        label.textContent = node.textContent;
        analysisLabel = label;
        return;
      }
      if (node.classList.contains('source-block')) {
        var block = document.createElement('div');
        block.className = 'block ' + (node.dataset.blockClass || '');
        Array.prototype.forEach.call(node.childNodes, function (child) {
          block.appendChild(child.cloneNode(true));
        });
        sideBlocks.push(block);
      }
    });

    var meta = {
      head: headSource,
      footText: footSource ? footSource.textContent : '',
      sideBlocks: sideBlocks
    };
    var questionPageStarted = false;
    var needSubDetailPages = false;
    var left = null;
    var firstRight = null;
    function freshQuestion() {
      var created = createQuestionPage(meta, questionPageStarted);
      if (!questionPageStarted) firstRight = created.right;
      left = created.left;
      questionPageStarted = true;
      return left;
    }
    freshQuestion();

    // 若综合题分小题过多导致右侧栏溢出，先尝试紧凑模式，仍溢出则切换概览并自动在后页展开分小题详情页。
    if (firstRight && firstRight.scrollHeight > firstRight.clientHeight + 1) {
      var rightSubBox = firstRight.querySelector('.sub-stats-box');
      if (rightSubBox) {
        rightSubBox.classList.add('is-compact');
        meta.sideBlocks.forEach(function (sb) {
          var box = sb.querySelector('.sub-stats-box');
          if (box) box.classList.add('is-compact');
        });
        if (firstRight.scrollHeight > firstRight.clientHeight + 1 && subSummarySource && subDetailCards.length) {
          needSubDetailPages = true;
          var summaryEl = subSummarySource.firstElementChild ? subSummarySource.firstElementChild.cloneNode(true) : null;
          if (summaryEl) {
            var oldBlock = firstRight.querySelector('.sub-stats-block');
            if (oldBlock) {
              oldBlock.innerHTML = '';
              oldBlock.appendChild(summaryEl.cloneNode(true));
            }
            meta.sideBlocks.forEach(function (sb) {
              if (sb.classList.contains('sub-stats-block')) {
                sb.innerHTML = '';
                sb.appendChild(summaryEl.cloneNode(true));
              }
            });
          }
        }
      }
    }

    if (stemBlocks.length) {
      applyProportionalImageSizing(stemBlocks, left.clientWidth);
      left = flowBlocks(stemBlocks, left, freshQuestion);
    }

    if (needSubDetailPages && subDetailCards.length) {
      flowSubStatCards(subDetailCards, meta);
    }

    if (analysisBlocks.length || analysisLabel) {
      if (analysisBlocks.length) applyProportionalImageSizing(analysisBlocks, left ? left.clientWidth : 780);
      if (!needSubDetailPages) {
        var group = [];
        if (analysisLabel) group.push(analysisLabel);
        group = group.concat(analysisBlocks);
        var added = [];
        if (!left) left = freshQuestion();
        group.forEach(function (block) {
          left.appendChild(block);
          added.push(block);
        });
        if (left.scrollHeight <= left.clientHeight + 1) return;
        added.forEach(function (block) { left.removeChild(block); });
      }

      var analysisStarted = false;
      var analysisBody = null;
      function freshAnalysis() {
        analysisBody = createAnalysisPage(meta, analysisStarted).body;
        analysisStarted = true;
        return analysisBody;
      }
      freshAnalysis();
      if (analysisBlocks.length) applyProportionalImageSizing(analysisBlocks, analysisBody.clientWidth);
      flowBlocks(analysisBlocks, analysisBody, freshAnalysis);
    }
  }

  function makeFollowingPage(prev) {
    var page = document.createElement('section');
    page.className = 'page question';
    var head = prev.querySelector('.q-head').cloneNode(true);
    var badge = head.querySelector('.q-badge');
    if (badge && !/（续）$/.test(badge.textContent)) badge.textContent += '（续）';
    var body = document.createElement('div');
    body.className = 'page-body';
    var foot = prev.querySelector('.q-foot').cloneNode(true);
    var marker = foot.querySelector('.foot-page');
    if (marker) marker.textContent = '00 / 00';
    page.appendChild(head);
    page.appendChild(body);
    page.appendChild(foot);
    prev.parentNode.insertBefore(page, prev.nextSibling);
    return { page: page, body: body };
  }

  function balancePages() {
    var pages = Array.prototype.slice.call(output.querySelectorAll('.page.question'));
    pages.forEach(function (startPage) {
      var current = startPage;
      while (current) {
        var body = current.querySelector('.page-body');
        if (body.scrollHeight <= body.clientHeight + 1 || body.children.length <= 1) break;
        var last = body.lastElementChild;
        body.removeChild(last);
        var target = current.__chenjiOverflowTarget;
        if (!target || !target.page.parentNode) {
          target = makeFollowingPage(current);
          current.__chenjiOverflowTarget = target;
        }
        target.body.appendChild(last);
        current = target.page;
      }
    });
  }

  function preloadImages() {
    var seen = {};
    var sources = [];
    templates.forEach(function (tpl) {
      Array.prototype.slice.call(tpl.content.querySelectorAll('img')).forEach(function (img) {
        var src = img.getAttribute('src');
        if (src && !seen[src]) { seen[src] = true; sources.push(src); }
      });
    });
    return Promise.all(sources.map(function (src) {
      return new Promise(function (resolve) {
        var image = new Image();
        image.onload = function () {
          if (image.naturalWidth > 0 && image.naturalHeight > 0) {
            imageDimensions[src] = { w: image.naturalWidth, h: image.naturalHeight };
          }
          resolve();
        };
        image.onerror = function () { resolve(); };
        image.src = src;
      });
    }));
  }

  function startLayout() {
    paperRefWidth = computePaperRefWidth();
    renderScorePages();
    templates.forEach(renderQuestion);
    var allPages = Array.prototype.slice.call(document.querySelectorAll('.page'));
    allPages.forEach(function (page, index) {
      var marker = page.querySelector('.foot-page');
      if (marker) marker.textContent = (index + 1) + ' / ' + allPages.length;
    });
  }

  var ready = [preloadImages()];
  if (document.fonts && document.fonts.ready) ready.push(document.fonts.ready);
  Promise.all(ready).then(startLayout, startLayout);
})();
</script>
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
    const clientImages = normalizeClientImages(body?.images);
    await fs.mkdir(tempRoot, { recursive: true });
    const workDir = await fs.mkdtemp(path.join(tempRoot, 'chenji-'));
    try {
      let imageMap;
      if (clientImages !== null) {
        // 前端已负责拉取图片并随请求传入，后端不再发起任何外网请求（适配断网内网服务器）。
        imageMap = clientImages;
      } else {
        const urls = new Set();
        for (const question of data.questions) {
          collectImageUrls(question.stemHtml, urls);
          collectImageUrls(question.answer, urls);
          collectImageUrls(question.analysisHtml, urls);
          for (const option of question.options) collectImageUrls(option.html, urls);
        }
        imageMap = await fetchImageMap(urls, fetchImpl);
      }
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
  normalizeClientImages,
  sanitizeHtml,
  collectImageUrls,
  allowedImageUrl,
  buildCoursewareHtml,
  stripToPlainText
};
