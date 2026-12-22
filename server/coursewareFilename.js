const fs = require('node:fs');
const path = require('node:path');

const GENERIC_TITLES = new Set([
  'document', 'untitled', 'index', 'page', 'html', 'slide 1', 'slide1',
  'powerpoint presentation', 'presentation', 'microsoft word', 'wps',
  '幻灯片演示文稿', '演示文稿', '新建文本文档', '无标题', '未命名', '文档', '网页', 'courseware'
]);

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.avi', '.webm', '.mkv', '.3gp']);
const HTML_EXTS = new Set(['.html', '.htm']);

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d{1,7});/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : '';
    });
}

function decodeMimeWords(value) {
  // RFC 2047: =?UTF-8?B?...?= 或 =?UTF-8?Q?...?=
  return String(value || '').replace(/=\?([A-Za-z0-9_-]+)\?([BbQq])\?([^?]+)\?=/g, (full, charset, enc, body) => {
    try {
      let buf;
      if (enc.toUpperCase() === 'B') {
        buf = Buffer.from(body.replace(/\s+/g, ''), 'base64');
      } else {
        const raw = body.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(Number.parseInt(h, 16)));
        buf = Buffer.from(raw, 'latin1');
      }
      const decoder = new TextDecoder(charset.toLowerCase(), { fatal: false });
      const decoded = decoder.decode(buf);
      return decoded && !decoded.includes('\uFFFD') ? decoded : full;
    } catch {
      return full;
    }
  });
}

function decodePercentUtf8(value) {
  let current = String(value || '');
  // 最多解 2 层（安卓某些 FileProvider / 微信转发会把文件名做一次或两次 percent-encode）
  for (let pass = 0; pass < 2; pass++) {
    if (!/%[0-9A-Fa-f]{2}/.test(current)) break;
    try {
      const decoded = decodeURIComponent(current);
      if (!decoded || decoded === current || decoded.includes('\uFFFD')) break;
      current = decoded;
    } catch {
      // 局部解码连续的 %XX 字节序列（防止文件名里自带合法的单个百分号，如 "正确率50%.pdf"）
      const partial = current.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
        try {
          const piece = decodeURIComponent(seq);
          return piece && !piece.includes('\uFFFD') ? piece : seq;
        } catch {
          return seq;
        }
      });
      if (partial === current) break;
      current = partial;
    }
  }
  return current;
}

function decodeLatin1Mojibake(value) {
  const text = String(value || '');
  if (!text) return '';
  // 仅当全部字符落在 0x00..0xFF 且包含 >=0x80 字节时，才尝试按 UTF-8 还原 multer/busboy 的 latin1 误解码
  let hasHighByte = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0xFF) return text;
    if (code >= 0x80) hasHighByte = true;
  }
  if (!hasHighByte) return text;
  const decoded = Buffer.from(text, 'latin1').toString('utf8');
  if (!decoded || decoded === text || decoded.includes('\uFFFD')) return text;
  // 还原后应包含非 ASCII 有效字符（中文、中文标点、常见 Unicode 等）且不含控制字符
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(decoded)) return text;
  return decoded;
}

/**
 * 综合还原来自 Android 分享 / 浏览器 / Multer 的乱码文件名：
 * - RFC 5987 (`UTF-8''...`)
 * - RFC 2047 (`=?UTF-8?B?...?=`)
 * - URL Percent 编码 (`%E4%B8%AD...`，兼容含普通 `%` 符号的文件名)
 * - Multer Latin-1 误解码 UTF-8（含中文及中文标点）
 * - Android ContentResolver URI 前缀 (`primary:...`、`raw:/storage/...`)
 */
function decodeCoursewareFileName(value) {
  let text = String(value || '').replace(/\0/g, '').trim();
  if (!text) return '';
  // RFC 5987 前缀
  text = text.replace(/^utf-?8''/i, '');
  // 1) MIME 编码字
  if (text.includes('=?')) text = decodeMimeWords(text);
  // 2) URL 百分号编码
  text = decodePercentUtf8(text);
  // 3) Latin-1 误解码的 UTF-8（以及解码后再尝试一次百分号）
  text = decodeLatin1Mojibake(text);
  text = decodePercentUtf8(text);
  // 4) 去掉路径与 Android DocumentProvider 前缀（如 primary:Download/foo.pdf, raw:/storage/.../foo.pdf）
  text = text.replace(/\\/g, '/');
  text = path.basename(text);
  if (/^(?:primary|raw|home|document|msf|image|video|audio|downloads):/i.test(text)) {
    const afterColon = text.slice(text.indexOf(':') + 1);
    const cleaned = path.basename(afterColon.replace(/\\/g, '/'));
    if (cleaned) text = cleaned;
  }
  return text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/**
 * 判断文件主名是否属于安卓/微信/钉钉等生成的无意义长乱码/哈希 ID
 * （例如 `611001a13f70ee3cf3e0cba34310c090_6596143940274103494_m`、`mmexport1797616081339`、UUID 等）。
 */
function isOpaqueMachineFileName(stem) {
  const s = String(stem || '').trim();
  if (!s) return true;
  // 包含中文/日韩文等表意文字的一般是正常文件名
  if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(s)) return false;
  // 微信/钉钉/QQ/系统常见哈希前缀
  if (/^(?:mmexport|wx_camera_|wx_file_|micromsg[._-]|dingtalk[_-]|qq_pic_|tmp[_-]|temp[_-]|file[_-]|document[_-]|msf[_-]|share[_-]|cache[_-])[0-9a-z_-]{6,}$/i.test(s)) {
    return true;
  }
  // 标准 UUID（或带后缀）
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:[_-][0-9a-z]+)*$/i.test(s)) {
    return true;
  }
  // 含 16 位以上连续十六进制串（且同时有数字和字母，如 MD5/SHA 哈希 + 时间戳）
  if (/(?:^|[_-])(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{16,}(?:[_-]|$)/i.test(s)) {
    return true;
  }
  // 纯超长数字（12位以上时间戳/雪花ID）
  if (/^\d{12,}(?:[_-]\d+)*$/.test(s)) {
    return true;
  }
  // 超长无空格的纯字母数字随机串（>=28 字符，数字字母混杂且不含自然词分隔）
  if (s.length >= 28 && /^[A-Za-z0-9_-]+$/.test(s) && !/\s/.test(s)) {
    const digits = (s.match(/\d/g) || []).length;
    if (digits >= 6) return true;
  }
  return false;
}

function sanitizeExtractedTitle(raw) {
  const clean = decodeHtmlEntities(String(raw || ''))
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 80);
  if (!clean || clean.length < 2) return '';
  if (GENERIC_TITLES.has(clean.toLowerCase())) return '';
  if (isOpaqueMachineFileName(clean)) return '';
  return clean;
}

async function extractHtmlTitle(filePath) {
  let handle;
  try {
    handle = await fs.promises.open(filePath, 'r');
    const buf = Buffer.alloc(65536);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead).toString('utf8');
    const titleMatch = /<title\b[^>]*>([\s\S]{1,400}?)<\/title>/i.exec(head);
    const fromTitle = titleMatch ? sanitizeExtractedTitle(titleMatch[1].replace(/<[^>]+>/g, '')) : '';
    if (fromTitle) return fromTitle;
    const h1Match = /<h1\b[^>]*>([\s\S]{1,300}?)<\/h1>/i.exec(head);
    const fromH1 = h1Match ? sanitizeExtractedTitle(h1Match[1].replace(/<[^>]+>/g, '')) : '';
    return fromH1 || '';
  } catch {
    return '';
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function extractPdfTitle(filePath) {
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.size || stat.size > 50 * 1024 * 1024) return '';
    const { PDFDocument } = require('pdf-lib');
    const bytes = await fs.promises.readFile(filePath);
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const raw = pdf.getTitle();
    if (!raw) return '';
    // 去掉 "Microsoft Word - xxx.docx" 前缀与后缀
    const cleaned = String(raw)
      .replace(/^Microsoft\s+(?:Word|PowerPoint|Excel)\s*[-–—]\s*/i, '')
      .replace(/\.(?:docx?|pptx?|pdf)$/i, '');
    return sanitizeExtractedTitle(cleaned);
  } catch {
    return '';
  }
}

function readZipEntryText(filePath, entryNames) {
  const wanted = new Set(entryNames);
  return new Promise((resolve) => {
    let yauzl;
    try { yauzl = require('yauzl'); } catch { resolve(new Map()); return; }
    yauzl.open(filePath, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) { resolve(new Map()); return; }
      const found = new Map();
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        try { zipfile.close(); } catch {}
        resolve(found);
      };
      zipfile.on('error', finish);
      zipfile.on('end', finish);
      zipfile.on('entry', (entry) => {
        if (!wanted.has(entry.fileName) || entry.uncompressedSize > 512 * 1024) {
          zipfile.readEntry();
          return;
        }
        zipfile.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) { zipfile.readEntry(); return; }
          const chunks = [];
          let total = 0;
          stream.on('data', (chunk) => {
            total += chunk.length;
            if (total <= 512 * 1024) chunks.push(chunk);
          });
          stream.on('error', () => zipfile.readEntry());
          stream.on('end', () => {
            found.set(entry.fileName, Buffer.concat(chunks).toString('utf8'));
            if (found.size >= wanted.size) finish();
            else zipfile.readEntry();
          });
        });
      });
      zipfile.readEntry();
    });
  });
}

async function extractOfficeTitle(filePath, ext) {
  try {
    const targets = ext === '.pptx'
      ? ['docProps/core.xml', 'ppt/slides/slide1.xml']
      : ['docProps/core.xml'];
    const entries = await readZipEntryText(filePath, targets);
    const coreXml = entries.get('docProps/core.xml') || '';
    const dcTitle = /<dc:title[^>]*>([\s\S]{1,400}?)<\/dc:title>/i.exec(coreXml);
    const fromCore = dcTitle ? sanitizeExtractedTitle(dcTitle[1]) : '';
    if (fromCore) return fromCore;
    if (ext === '.pptx') {
      const slide1 = entries.get('ppt/slides/slide1.xml') || '';
      const texts = [];
      const re = /<a:t\b[^>]*>([\s\S]{1,200}?)<\/a:t>/gi;
      let m;
      while ((m = re.exec(slide1)) && texts.length < 8) {
        const piece = decodeHtmlEntities(m[1]).trim();
        if (piece) texts.push(piece);
      }
      const fromSlide = sanitizeExtractedTitle(texts.join(' ').trim());
      if (fromSlide) return fromSlide;
    }
    return '';
  } catch {
    return '';
  }
}

function fallbackFriendlyStem(ext, now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  if (IMAGE_EXTS.has(ext)) return `图片 ${stamp}`;
  if (VIDEO_EXTS.has(ext)) return `视频 ${stamp}`;
  if (HTML_EXTS.has(ext)) return `网页课件 ${stamp}`;
  if (ext === '.pptx' || ext === '.ppt') return `演示课件 ${stamp}`;
  if (ext === '.docx' || ext === '.doc') return `文档 ${stamp}`;
  if (ext === '.pdf') return `PDF课件 ${stamp}`;
  return `课件 ${stamp}`;
}

/**
 * 若上传文件名经过解码后仍是安卓/微信/钉钉生成的超长无意义哈希乱码，
 * 自动从文件内部（HTML <title>/<h1>、PDF Title、PPTX/DOCX 标题）提取真实标题；
 * 若文件本身不含标题，则回退为可读的「分类 + 时间」名称。
 */
async function resolveFriendlyUploadFileName(filePath, fileName, now = new Date()) {
  const decoded = decodeCoursewareFileName(fileName);
  const ext = path.extname(decoded).toLowerCase();
  const stem = ext ? decoded.slice(0, -ext.length) : decoded;
  if (!isOpaqueMachineFileName(stem)) return decoded;

  let extracted = '';
  if (filePath) {
    if (HTML_EXTS.has(ext)) extracted = await extractHtmlTitle(filePath);
    else if (ext === '.pdf') extracted = await extractPdfTitle(filePath);
    else if (ext === '.pptx' || ext === '.docx') extracted = await extractOfficeTitle(filePath, ext);
  }
  const friendlyStem = extracted || fallbackFriendlyStem(ext, now);
  return `${friendlyStem}${ext}`;
}

module.exports = {
  decodeCoursewareFileName,
  isOpaqueMachineFileName,
  resolveFriendlyUploadFileName
};
