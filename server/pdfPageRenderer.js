const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ALLOWED_WIDTHS = [640, 960, 1280, 1600];
const MAX_CACHE_FILES = 400;
const RENDER_TIMEOUT_MS = 15000;

function findExecutable(names) {
  const dirs = process.platform === 'win32'
    ? []
    : ['/usr/bin', '/usr/local/bin', '/bin'];
  for (const name of names) {
    for (const dir of dirs) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) return full;
    }
  }
  return '';
}

const PDFTOPPM_BIN = process.env.PDFTOPPM_PATH || findExecutable(['pdftoppm']);
const PDFINFO_BIN = process.env.PDFINFO_PATH || findExecutable(['pdfinfo']);

function isServerPdfRenderAvailable() {
  return Boolean(PDFTOPPM_BIN);
}

function normalizeWidth(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 1280;
  for (const w of ALLOWED_WIDTHS) {
    if (num <= w) return w;
  }
  return ALLOWED_WIDTHS[ALLOWED_WIDTHS.length - 1];
}

function runCommand(bin, args, timeoutMs = RENDER_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error('PDF 页面渲染超时'));
      else if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr.trim() || `${path.basename(bin)} 退出码 ${code}`));
    });
  });
}

function createPdfPageRenderer({ cacheRoot }) {
  const dir = path.resolve(cacheRoot);
  const inFlight = new Map();
  const metaCache = new Map();
  let pruneScheduled = false;

  async function ensureDir() {
    await fsp.mkdir(dir, { recursive: true });
  }

  function schedulePrune() {
    if (pruneScheduled) return;
    pruneScheduled = true;
    setTimeout(async () => {
      pruneScheduled = false;
      try {
        const names = await fsp.readdir(dir);
        const jpgs = names.filter((n) => n.endsWith('.jpg'));
        if (jpgs.length <= MAX_CACHE_FILES) return;
        const stats = await Promise.all(jpgs.map(async (name) => {
          const full = path.join(dir, name);
          try {
            const st = await fsp.stat(full);
            return { full, mtimeMs: st.mtimeMs };
          } catch {
            return null;
          }
        }));
        const valid = stats.filter(Boolean).sort((a, b) => a.mtimeMs - b.mtimeMs);
        const removeCount = valid.length - Math.floor(MAX_CACHE_FILES * 0.75);
        for (let i = 0; i < removeCount; i++) {
          await fsp.rm(valid[i].full, { force: true }).catch(() => {});
        }
      } catch { /* ignore */ }
    }, 5000);
  }

  async function readMeta(pdfPath) {
    const stat = await fsp.stat(pdfPath);
    const key = `${pdfPath}:${Math.floor(stat.mtimeMs)}:${stat.size}`;
    const cached = metaCache.get(key);
    if (cached) return cached;

    let pageCount = 0;
    let pageWidth = 1600;
    let pageHeight = 900;
    if (PDFINFO_BIN) {
      try {
        const { stdout } = await runCommand(PDFINFO_BIN, [pdfPath], 8000);
        const pagesMatch = stdout.match(/^Pages:\s*(\d+)/m);
        if (pagesMatch) pageCount = Math.max(1, Number(pagesMatch[1]) || 0);
        const sizeMatch = stdout.match(/^Page size:\s*([\d.]+)\s*x\s*([\d.]+)/m);
        if (sizeMatch) {
          const w = Number(sizeMatch[1]);
          const h = Number(sizeMatch[2]);
          if (w > 0 && h > 0) {
            pageWidth = Math.round(w);
            pageHeight = Math.round(h);
          }
        }
      } catch { /* fallback below */ }
    }
    const meta = { pageCount, pageWidth, pageHeight, mtimeMs: Math.floor(stat.mtimeMs), size: stat.size };
    if (pageCount > 0) {
      metaCache.set(key, meta);
      if (metaCache.size > 128) metaCache.delete(metaCache.keys().next().value);
    }
    return meta;
  }

  async function renderPageJpeg(pdfPath, { page, width = 1280 }) {
    if (!PDFTOPPM_BIN) {
      throw Object.assign(new Error('服务器未安装 pdftoppm'), { status: 501 });
    }
    const pageNum = Math.floor(Number(page));
    if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > 10000) {
      throw Object.assign(new Error('无效的页码'), { status: 400 });
    }
    const targetWidth = normalizeWidth(width);
    const stat = await fsp.stat(pdfPath);
    const digest = crypto.createHash('sha1')
      .update(`${pdfPath}|${Math.floor(stat.mtimeMs)}|${stat.size}`)
      .digest('hex')
      .slice(0, 16);
    const fileName = `${digest}_p${pageNum}_w${targetWidth}.jpg`;
    const targetPath = path.join(dir, fileName);

    // 命中磁盘缓存直接返回，毫秒级响应
    try {
      const existing = await fsp.stat(targetPath);
      if (existing.size > 0) return targetPath;
    } catch { /* miss */ }

    if (inFlight.has(fileName)) return inFlight.get(fileName);

    const job = (async () => {
      await ensureDir();
      const tmpPrefix = path.join(dir, `.tmp_${digest}_p${pageNum}_${crypto.randomUUID().slice(0, 8)}`);
      const tmpJpg = `${tmpPrefix}.jpg`;
      try {
        await runCommand(PDFTOPPM_BIN, [
          '-jpeg',
          '-jpegopt', 'quality=82',
          '-f', String(pageNum),
          '-l', String(pageNum),
          '-scale-to', String(targetWidth),
          '-singlefile',
          pdfPath,
          tmpPrefix
        ]);
        const outStat = await fsp.stat(tmpJpg);
        if (!outStat.size) throw new Error('渲染输出为空');
        await fsp.rename(tmpJpg, targetPath);
        schedulePrune();
        return targetPath;
      } catch (err) {
        await fsp.rm(tmpJpg, { force: true }).catch(() => {});
        throw err;
      } finally {
        inFlight.delete(fileName);
      }
    })();

    inFlight.set(fileName, job);
    return job;
  }

  return {
    available: isServerPdfRenderAvailable,
    readMeta,
    renderPageJpeg
  };
}

module.exports = { createPdfPageRenderer, isServerPdfRenderAvailable };
