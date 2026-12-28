const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { PDFDocument } = require('pdf-lib');

const DECRYPT_TIMEOUT_MS = Math.max(10000, Number(process.env.PDF_DECRYPT_TIMEOUT_MS || 45000));
const PASSWORD_ERROR_RE = /password did not work|cannot decrypt pdf|incorrect password|invalid password|wrong password|bad password|decryption failed/i;

function pdfError(status, message, code, needsPassword = false) {
  return Object.assign(new Error(message), {
    status,
    statusCode: status,
    publicMessage: message,
    code,
    needsPassword
  });
}

function findExecutable(candidates) {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch { /* ignore */ }
  }
  return '';
}

function findDecryptTools() {
  if (process.platform === 'win32') {
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    return {
      qpdf: findExecutable([
        process.env.QPDF_PATH,
        path.join(pf, 'qpdf', 'bin', 'qpdf.exe'),
        path.join(pf86, 'qpdf', 'bin', 'qpdf.exe')
      ]),
      gs: findExecutable([
        process.env.GS_PATH,
        path.join(pf, 'gs', 'gs10.05.1', 'bin', 'gswin64c.exe'),
        path.join(pf, 'gs', 'gs10.04.0', 'bin', 'gswin64c.exe'),
        path.join(pf, 'gs', 'gs10.03.1', 'bin', 'gswin64c.exe'),
        path.join(pf86, 'gs', 'gs10.05.1', 'bin', 'gswin32c.exe')
      ]),
      pdftocairo: findExecutable([process.env.PDFTOCAIRO_PATH]),
      pdfinfo: findExecutable([process.env.PDFINFO_PATH])
    };
  }
  return {
    qpdf: findExecutable([process.env.QPDF_PATH, '/usr/bin/qpdf', '/usr/local/bin/qpdf']),
    gs: findExecutable([process.env.GS_PATH, '/usr/bin/gs', '/usr/local/bin/gs']),
    pdftocairo: findExecutable([process.env.PDFTOCAIRO_PATH, '/usr/bin/pdftocairo', '/usr/local/bin/pdftocairo']),
    pdfinfo: findExecutable([process.env.PDFINFO_PATH, '/usr/bin/pdfinfo', '/usr/local/bin/pdfinfo'])
  };
}

function runCommand(bin, args, timeoutMs = DECRYPT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      reject(err);
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    child.stdout.on('data', chunk => { if (stdout.length < 8000) stdout += chunk.toString(); });
    child.stderr.on('data', chunk => { if (stderr.length < 8000) stderr += chunk.toString(); });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

async function isPdfEncrypted(filePath) {
  const bytes = await fsp.readFile(filePath);
  if (bytes.length < 5 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return false;
  }
  try {
    await PDFDocument.load(bytes, { updateMetadata: false });
    return false;
  } catch (err) {
    const msg = String(err?.message || '');
    if (/encrypt/i.test(msg)) return true;
  }
  // 兜底：部分 PDF 2.0 / 特殊加密格式 pdf-lib 解析报错信息可能不含 encrypt，再检查尾部字典与 pdfinfo
  const tailStart = Math.max(0, bytes.length - 65536);
  const tailText = bytes.subarray(tailStart).toString('latin1');
  if (/\/Encrypt\b/.test(tailText)) return true;

  const { pdfinfo } = findDecryptTools();
  if (pdfinfo) {
    try {
      const res = await runCommand(pdfinfo, [filePath], 8000);
      const combined = `${res.stdout}\n${res.stderr}`;
      if (PASSWORD_ERROR_RE.test(combined) || /^Encrypted:\s*yes\b/im.test(combined)) {
        return true;
      }
    } catch { /* ignore */ }
  }
  return false;
}

async function validateDecryptedPdf(outputPath) {
  let outBytes;
  try {
    outBytes = await fsp.readFile(outputPath);
  } catch {
    return null;
  }
  if (!outBytes || outBytes.length < 5 || outBytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return null;
  }
  try {
    const doc = await PDFDocument.load(outBytes, { updateMetadata: false });
    const pageCount = doc.getPageCount();
    if (pageCount > 0) return { size: outBytes.length, pageCount };
  } catch {
    // 某些特殊 PDF 版本 pdf-lib 无法完全解析，回退用 pdfinfo 校验是否已成功解密且有页数
    const { pdfinfo } = findDecryptTools();
    if (pdfinfo) {
      try {
        const info = await runCommand(pdfinfo, [outputPath], 8000);
        const combined = `${info.stdout}\n${info.stderr}`;
        const pagesMatch = combined.match(/^Pages:\s*(\d+)/m);
        const stillEncrypted = /^Encrypted:\s*yes\b/im.test(combined) || PASSWORD_ERROR_RE.test(combined);
        if (info.code === 0 && !stillEncrypted && pagesMatch && Number(pagesMatch[1]) > 0) {
          return { size: outBytes.length, pageCount: Number(pagesMatch[1]) };
        }
      } catch { /* ignore */ }
    }
  }
  return null;
}

async function tryDecryptWithTool(toolName, bin, inputPath, outputPath, password) {
  await fsp.rm(outputPath, { force: true }).catch(() => {});
  let args;
  if (toolName === 'qpdf') {
    args = [`--password=${password}`, '--decrypt', inputPath, outputPath];
  } else if (toolName === 'gs') {
    args = [
      '-q',
      '-dNOPAUSE',
      '-dBATCH',
      '-dSAFER',
      '-sDEVICE=pdfwrite',
      '-dCompatibilityLevel=1.5',
      `-sPDFPassword=${password}`,
      `-sOutputFile=${outputPath}`,
      inputPath
    ];
  } else if (toolName === 'pdftocairo') {
    args = ['-pdf'];
    if (password) args.push('-upw', password);
    args.push(inputPath, outputPath);
  } else {
    throw new Error(`Unsupported decrypt tool: ${toolName}`);
  }

  const res = await runCommand(bin, args, DECRYPT_TIMEOUT_MS);
  if (res.timedOut) {
    await fsp.rm(outputPath, { force: true }).catch(() => {});
    throw pdfError(504, 'PDF 解密超时，请检查文件后重试', 'PDF_DECRYPT_TIMEOUT');
  }

  const combined = `${res.stdout}\n${res.stderr}`;
  if (PASSWORD_ERROR_RE.test(combined)) {
    await fsp.rm(outputPath, { force: true }).catch(() => {});
    return { ok: false, badPassword: true, detail: combined.trim() };
  }

  // qpdf 退出码 3 表示有轻微警告但已成功输出；gs 密码错误时也会返回 0 但输出空 PDF，因此必须用 validateDecryptedPdf 实测
  const valid = await validateDecryptedPdf(outputPath);
  if (valid) {
    return { ok: true, ...valid };
  }

  await fsp.rm(outputPath, { force: true }).catch(() => {});
  if (res.code !== 0) {
    return { ok: false, badPassword: false, detail: combined.trim() || `${toolName} exit ${res.code}` };
  }
  return { ok: false, badPassword: false, detail: combined.trim() || '解密结果无效' };
}

/**
 * 检测并解密受密码保护的 PDF：
 * - 非加密 PDF 直接原样放行（{ decrypted: false }）；
 * - 仅限制打印/复制的权限加密 PDF（无打开密码）自动用空密码静默解密；
 * - 需要打开密码但未提供或密码错误时，抛出结构化 422（PDF_PASSWORD_REQUIRED / PDF_PASSWORD_INCORRECT，needsPassword: true）。
 */
async function preparePdfForPublish(inputPath, outputPath, password = '') {
  const encrypted = await isPdfEncrypted(inputPath);
  if (!encrypted) return { decrypted: false };

  const pwd = typeof password === 'string' ? password : '';
  const tools = findDecryptTools();
  const candidates = [
    ['qpdf', tools.qpdf],
    ['gs', tools.gs],
    ['pdftocairo', tools.pdftocairo]
  ].filter(([, bin]) => Boolean(bin));

  if (!candidates.length) {
    throw pdfError(
      503,
      '该 PDF 已加密，但服务器未安装解密组件（qpdf/gs），请先取消密码保护后再上传',
      'PDF_DECRYPT_UNAVAILABLE'
    );
  }

  let sawBadPassword = false;
  let lastDetail = '';
  for (const [name, bin] of candidates) {
    const attempt = await tryDecryptWithTool(name, bin, inputPath, outputPath, pwd);
    if (attempt.ok) {
      return { decrypted: true, path: outputPath, size: attempt.size, pageCount: attempt.pageCount };
    }
    if (attempt.badPassword) sawBadPassword = true;
    if (attempt.detail) lastDetail = attempt.detail;
  }

  if (sawBadPassword || !pwd) {
    if (!pwd) {
      throw pdfError(422, '该 PDF 已加密，请输入打开密码', 'PDF_PASSWORD_REQUIRED', true);
    }
    throw pdfError(422, 'PDF 密码错误，请重新输入', 'PDF_PASSWORD_INCORRECT', true);
  }

  throw pdfError(
    422,
    '无法解密该 PDF，请确认密码是否正确或文件是否损坏',
    'PDF_DECRYPT_FAILED',
    true
  );
}

module.exports = {
  isPdfEncrypted,
  preparePdfForPublish,
  findDecryptTools
};
