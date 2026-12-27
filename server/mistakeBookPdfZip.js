const fs = require('node:fs');
const fsp = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { createZipArchive, contentDisposition, safeFileName } = require('./fontArchive');

const MAX_DOCS = 120;
const MAX_ASSETS = 2500;
const MAX_ASSET_BYTES = 12 * 1024 * 1024;
const MAX_BODY_HTML_CHARS = 3000000;
const MAX_RAW_BODY_HTML_CHARS = 24000000;
const DOC_TIMEOUT_MS = Math.max(8000, Number(process.env.MISTAKE_PDF_DOC_TIMEOUT_MS || 35000));
const BATCH_TIMEOUT_MS = Math.max(30000, Number(process.env.MISTAKE_PDF_BATCH_TIMEOUT_MS || 240000));

const DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|gif|webp|bmp|svg\+xml);base64,([A-Za-z0-9+/=\s]+)$/i;
const UPLOADED_ASSET_NAME_RE = /^([a-zA-Z0-9_-]{1,32})\.(png|jpe?g|gif|webp|bmp|svg)$/i;
const ASSET_PLACEHOLDER_RE = /__MB_ASSET_([a-zA-Z0-9_-]{1,32})__/g;

function fail(status, message) {
  return Object.assign(new Error(message), { status, statusCode: status, publicMessage: message });
}

function findExecutable(candidates) {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch { /* ignore */ }
  }
  return null;
}

function findPlaywrightChromium() {
  const roots = process.platform === 'win32'
    ? [path.join(process.env.LOCALAPPDATA || '', 'ms-playwright')]
    : [path.join(os.homedir(), '.cache', 'ms-playwright'), '/root/.cache/ms-playwright'];
  for (const root of roots) {
    if (!root) continue;
    try {
      const dirs = fs.readdirSync(root).filter(d => d.startsWith('chromium')).sort().reverse();
      for (const dir of dirs) {
        const candidates = process.platform === 'win32'
          ? [
              path.join(root, dir, 'chrome-win', 'chrome.exe'),
              path.join(root, dir, 'chrome-win64', 'chrome.exe')
            ]
          : [
              path.join(root, dir, 'chrome-linux', 'chrome'),
              path.join(root, dir, 'chrome-linux', 'headless_shell'),
              path.join(root, dir, 'chrome-linux64', 'chrome')
            ];
        const hit = findExecutable(candidates);
        if (hit) return hit;
      }
    } catch { /* ignore */ }
  }
  return null;
}

function chromiumExecutable() {
  if (process.platform === 'win32') {
    return findExecutable([
      process.env.CHROMIUM_PATH,
      process.env.CHROME_PATH,
      path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe')
    ]) || findPlaywrightChromium();
  }
  return findExecutable([
    process.env.CHROMIUM_PATH,
    process.env.CHROME_PATH,
    path.join(os.homedir(), '.local/bin/chromium'),
    path.join(os.homedir(), '.local/bin/google-chrome'),
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/local/bin/chromium',
    '/snap/bin/chromium'
  ]) || findPlaywrightChromium();
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function sanitizeMistakeBodyHtml(rawHtml, assetRelMap) {
  if (typeof rawHtml !== 'string') throw fail(400, '学生错题 HTML 格式无效');
  if (rawHtml.length > MAX_RAW_BODY_HTML_CHARS) throw fail(413, '单个学生错题内容过大');

  // 清除脚本、框架、样式注入、内联事件处理器及前端残留的 data-mb-orig-src 属性，且禁止外网 URL 请求（仅允许本地 assets/ 与 data:image/）
  let html = rawHtml
    .replace(/\sdata-mb-orig-src\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/<(script|iframe|object|embed|applet|link|meta|base|form|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|iframe|object|embed|applet|link|meta|base)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\b(?:href|xlink:href)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '')
    .replace(/\bsrc\s*=\s*(?:"\s*https?:\/\/[^"]*"|'\s*https?:\/\/[^']*')/gi, 'src=""');

  if (html.length > MAX_BODY_HTML_CHARS) throw fail(413, '单个学生错题内容过大');

  html = html.replace(ASSET_PLACEHOLDER_RE, (_, id) => {
    const rel = assetRelMap.get(id);
    return rel || '';
  });

  return html;
}

function buildStandaloneA4Html(bodyHtml) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="./mistakeBook.css">
  <style>
    @page { size: A4 portrait; margin: 0; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #111827;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .mb-page-wrap {
      width: 210mm !important;
      height: 297mm !important;
      margin: 0 !important;
      padding: 0 !important;
      page-break-after: always;
      break-after: page;
      overflow: hidden !important;
    }
    .mb-page-wrap:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .mb-page-scaler {
      transform: none !important;
      width: 210mm !important;
      height: 297mm !important;
    }
    .mb-a4-page {
      width: 210mm !important;
      height: 297mm !important;
      overflow: hidden !important;
      box-shadow: none !important;
      border-radius: 0 !important;
      print-color-adjust: exact;
      -webkit-print-color-adjust: exact;
    }
    .mb-a4-inner {
      overflow: hidden !important;
    }
    .mb-q-tools,
    .mb-img-resizer,
    .mb-img-size-tip,
    .mb-img-actions,
    .mb-page-badge,
    .mb-drag-ghost {
      display: none !important;
    }
  </style>
</head>
<body>${bodyHtml}</body>
</html>`;
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 0;
    this.pending = new Map();
    this.waiters = new Map();
    this.closed = false;
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', err => reject(err?.error || new Error('CDP WebSocket 连接失败')), { once: true });
    });
    this.ws.addEventListener('close', () => {
      this.closed = true;
      for (const { reject } of this.pending.values()) reject(new Error('Chromium CDP 连接已关闭'));
      this.pending.clear();
      for (const list of this.waiters.values()) {
        for (const w of list) w.reject(new Error('Chromium CDP 连接已关闭'));
      }
      this.waiters.clear();
    });
    this.ws.addEventListener('message', ev => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(msg.error.message || 'CDP 命令失败'));
        else entry.resolve(msg.result);
      } else if (msg.method && this.waiters.has(msg.method)) {
        const list = this.waiters.get(msg.method);
        this.waiters.delete(msg.method);
        for (const w of list) {
          clearTimeout(w.timer);
          w.resolve(msg.params);
        }
      }
    });
  }

  async send(method, params = {}, timeoutMs = DOC_TIMEOUT_MS) {
    await this.ready;
    if (this.closed) throw new Error('Chromium CDP 已关闭');
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitForEvent(method, timeoutMs = DOC_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const list = this.waiters.get(method) || [];
        const idx = list.findIndex(w => w.timer === timer);
        if (idx !== -1) list.splice(idx, 1);
        reject(new Error(`等待 ${method} 超时`));
      }, timeoutMs);
      const list = this.waiters.get(method) || [];
      list.push({ resolve, reject, timer });
      this.waiters.set(method, list);
    });
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

async function waitForCdpTarget(port, proc, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let exited = false;
  proc.once('exit', () => { exited = true; });
  while (Date.now() < deadline) {
    if (exited) throw new Error('Chromium 提前退出');
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const page = Array.isArray(targets)
          ? targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl)
          : null;
        if (page) return page;
      }
    } catch { /* retry */ }
    await sleep(120);
  }
  throw new Error('等待 Chromium 调试端口超时');
}

async function renderBatchWithCdp(executable, jobs, workDir) {
  if (typeof WebSocket !== 'function') throw new Error('当前 Node 环境不支持 WebSocket');
  const port = await getFreePort();
  const profileDir = path.join(workDir, 'cdp-profile');
  await fsp.mkdir(profileDir, { recursive: true });

  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--hide-scrollbars',
    '--mute-audio',
    '--allow-file-access-from-files',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    'about:blank'
  ];

  const proc = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', chunk => { if (stderr.length < 3000) stderr += chunk.toString(); });

  let cdp = null;
  const batchDeadline = Date.now() + BATCH_TIMEOUT_MS;
  try {
    const target = await waitForCdpTarget(port, proc, 15000);
    cdp = new CdpSession(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    for (const job of jobs) {
      if (Date.now() > batchDeadline) throw fail(504, '批量生成 PDF 超时，请减少单次导出的学生人数后重试');
      const loadWait = cdp.waitForEvent('Page.loadEventFired', DOC_TIMEOUT_MS);
      await cdp.send('Page.navigate', { url: pathToFileURL(job.htmlPath).href });
      await loadWait;

      // 确保所有本地图片与字体完全解码绘制后再打印 PDF
      await cdp.send('Runtime.evaluate', {
        expression: `(async () => {
          if (document.fonts && document.fonts.ready) {
            try { await document.fonts.ready; } catch {}
          }
          const imgs = Array.from(document.querySelectorAll('img'));
          await Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(r => {
            img.addEventListener('load', r, { once: true });
            img.addEventListener('error', r, { once: true });
            setTimeout(r, 3000);
          })));
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          return true;
        })()`,
        awaitPromise: true,
        returnByValue: true
      });

      const pdfRes = await cdp.send('Page.printToPDF', {
        preferCSSPageSize: true,
        printBackground: true,
        marginTop: 0,
        marginBottom: 0,
        marginLeft: 0,
        marginRight: 0,
        paperWidth: 8.2677,
        paperHeight: 11.6929
      });
      const bytes = Buffer.from(pdfRes?.data || '', 'base64');
      if (bytes.length < 5 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
        throw new Error(`学生「${job.filename}」未生成有效的 PDF`);
      }
      await fsp.writeFile(job.pdfPath, bytes);
    }
  } catch (err) {
    if (stderr && !err.publicMessage) {
      err.message = `${err.message} (${stderr.trim().slice(0, 300)})`;
    }
    throw err;
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close', {}, 1500); } catch { /* ignore */ }
      cdp.close();
    }
    try { proc.kill('SIGKILL'); } catch { /* ignore */ }
  }
}

function runProcess(executable, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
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
    child.stderr.on('data', chunk => { if (stderr.length < 2000) stderr += chunk.toString(); });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('close', code => {
      clearTimeout(timer);
      if (timedOut) reject(new Error('PDF 渲染超时'));
      else if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `Chromium 退出码 ${code}`));
    });
  });
}

async function renderBatchWithCli(executable, jobs, workDir) {
  const concurrency = Math.min(3, jobs.length);
  let cursor = 0;
  async function worker(workerIdx) {
    while (cursor < jobs.length) {
      const idx = cursor++;
      const job = jobs[idx];
      const profileDir = path.join(workDir, `cli-prof-${workerIdx}-${idx}`);
      await fsp.mkdir(profileDir, { recursive: true });
      const args = [
        '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
        '--no-first-run', '--disable-extensions', '--hide-scrollbars', '--mute-audio',
        '--no-pdf-header-footer', '--virtual-time-budget=10000',
        `--user-data-dir=${profileDir}`,
        `--print-to-pdf=${job.pdfPath}`,
        pathToFileURL(job.htmlPath).href
      ];
      await runProcess(executable, args, DOC_TIMEOUT_MS);
      const bytes = await fsp.readFile(job.pdfPath).catch(() => null);
      if (!bytes || bytes.length < 5 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
        throw new Error(`学生「${job.filename}」未生成有效的 PDF`);
      }
      await fsp.rm(profileDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
}

function createMistakeBookPdfZipExporter({ webRoot, tempRoot }) {
  if (!webRoot) throw new Error('createMistakeBookPdfZipExporter requires webRoot');
  if (!tempRoot) throw new Error('createMistakeBookPdfZipExporter requires tempRoot');

  async function buildZip(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw fail(400, '导出请求数据格式无效');
    }
    const rawDocs = Array.isArray(body.docs) ? body.docs : [];
    if (!rawDocs.length) throw fail(400, '没有可导出的学生错题集');
    if (rawDocs.length > MAX_DOCS) throw fail(400, `单次最多打包 ${MAX_DOCS} 名学生错题集`);

    const executable = chromiumExecutable();
    if (!executable) {
      throw fail(503, '服务器未安装 Chromium 浏览器，暂无法批量生成 PDF 压缩包');
    }

    await fsp.mkdir(tempRoot, { recursive: true });
    const workDir = await fsp.mkdtemp(path.join(tempRoot, 'mb-zip-'));
    const assetsDir = path.join(workDir, 'assets');
    const pdfDir = path.join(workDir, 'pdfs');
    await fsp.mkdir(assetsDir, { recursive: true });
    await fsp.mkdir(pdfDir, { recursive: true });

    let transferredOwnership = false;
    const cleanup = () => fsp.rm(workDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(() => {});

    try {
      // 复制本地 mistakeBook.css 到临时目录，保证渲染样式与前端预览完全一致
      const cssSrc = path.join(webRoot, 'mistakeBook.css');
      await fsp.copyFile(cssSrc, path.join(workDir, 'mistakeBook.css'));

      // 解码或移入去重后的共享图片资源到本地 assets/ 目录（支持 multipart 二进制文件与旧版 base64 JSON 两种格式，不发起外网请求）
      const assetRelMap = new Map();
      const uploadedAssets = Array.isArray(body.uploadedAssets) ? body.uploadedAssets : [];
      const rawAssets = body.assets && typeof body.assets === 'object' && !Array.isArray(body.assets)
        ? body.assets
        : {};
      const assetEntries = Object.entries(rawAssets);
      if (uploadedAssets.length + assetEntries.length > MAX_ASSETS) {
        throw fail(400, `图片资源过多（最多 ${MAX_ASSETS} 张）`);
      }

      for (const file of uploadedAssets) {
        if (!file || typeof file.path !== 'string') continue;
        const nameMatch = UPLOADED_ASSET_NAME_RE.exec(path.basename(String(file.originalname || '')));
        if (!nameMatch) continue;
        const id = nameMatch[1];
        const rawExt = nameMatch[2].toLowerCase();
        const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
        const size = Number(file.size);
        if (Number.isFinite(size) && (size <= 0 || size > MAX_ASSET_BYTES)) continue;
        const rel = `assets/${id}.${ext}`;
        const destPath = path.join(workDir, rel);
        try {
          await fsp.rename(file.path, destPath);
        } catch (moveErr) {
          if (moveErr && moveErr.code === 'EXDEV') {
            await fsp.copyFile(file.path, destPath);
            await fsp.unlink(file.path).catch(() => {});
          } else {
            throw moveErr;
          }
        }
        assetRelMap.set(id, rel);
      }

      for (const [id, dataUrl] of assetEntries) {
        if (assetRelMap.has(id)) continue;
        if (!/^[a-zA-Z0-9_-]{1,32}$/.test(id)) continue;
        if (typeof dataUrl !== 'string') continue;
        const m = DATA_IMAGE_RE.exec(dataUrl.trim());
        if (!m) continue;
        const mimeSub = m[1].toLowerCase();
        const ext = mimeSub === 'jpeg' ? 'jpg' : (mimeSub === 'svg+xml' ? 'svg' : mimeSub);
        const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
        if (!buf.length || buf.length > MAX_ASSET_BYTES) continue;
        const rel = `assets/${id}.${ext}`;
        await fsp.writeFile(path.join(workDir, rel), buf);
        assetRelMap.set(id, rel);
      }

      const jobs = [];
      for (let i = 0; i < rawDocs.length; i++) {
        const doc = rawDocs[i];
        if (!doc || typeof doc !== 'object') throw fail(400, `第 ${i + 1} 份学生数据格式无效`);
        const safeBase = safeFileName(String(doc.filename || `学生错题集_${i + 1}`).replace(/\.pdf$/i, ''), `学生错题集_${i + 1}`);
        const filename = `${safeBase}.pdf`;
        const safeBody = sanitizeMistakeBodyHtml(doc.bodyHtml, assetRelMap);
        const htmlPath = path.join(workDir, `doc_${i}.html`);
        const pdfPath = path.join(pdfDir, `doc_${i}.pdf`);
        await fsp.writeFile(htmlPath, buildStandaloneA4Html(safeBody), 'utf8');
        jobs.push({ htmlPath, pdfPath, filename });
      }

      // 优先使用单 Chromium 实例 + CDP 批量打印（40人仅需数秒），失败时自动降级到 CLI 并行打印
      try {
        await renderBatchWithCdp(executable, jobs, workDir);
      } catch (cdpErr) {
        console.warn('MistakeBook CDP batch PDF fallback to CLI:', cdpErr.message);
        await renderBatchWithCli(executable, jobs, workDir);
      }

      const archive = await createZipArchive(jobs.map(j => ({ path: j.pdfPath, name: j.filename })));
      const rawZipName = String(body.zipName || '学生错题集批量PDF').replace(/\.zip$/i, '');
      const zipFileName = `${safeFileName(rawZipName, '学生错题集批量PDF')}.zip`;

      transferredOwnership = true;
      return {
        stream: archive.stream,
        size: archive.size,
        zipFileName,
        contentDisposition: contentDisposition(zipFileName, 'mistake-books.zip'),
        docCount: jobs.length,
        cleanup
      };
    } catch (error) {
      if (!transferredOwnership) await cleanup();
      throw error;
    }
  }

  return { buildZip };
}

module.exports = {
  createMistakeBookPdfZipExporter,
  sanitizeMistakeBodyHtml,
  chromiumExecutable
};
