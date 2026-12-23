const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const yauzl = require('yauzl');

const IMPORTABLE_EXTENSIONS = new Set([
  '.pdf',
  '.ppt', '.pptx', '.doc', '.docx',
  '.html', '.htm',
  '.mp4', '.mov', '.m4v', '.avi', '.webm', '.mkv', '.3gp',
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'
]);

const IGNORED_BASENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
const MAX_ZIP_FILES = 100;
const MAX_ZIP_ENTRIES_SCAN = 5000;

function zipError(status, message) {
  return Object.assign(new Error(message), { status, publicMessage: message });
}

function decodeZipEntryName(rawBuf, generalPurposeBitFlag) {
  if (typeof rawBuf === 'string') return rawBuf;
  const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf || []);
  const utf8Flag = (Number(generalPurposeBitFlag) & 0x0800) !== 0;
  if (utf8Flag) return buf.toString('utf8');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch {
      return buf.toString('utf8');
    }
  }
}

function isJunkEntry(normalizedPath, baseName) {
  if (!baseName) return true;
  if (normalizedPath.startsWith('__MACOSX/') || normalizedPath.includes('/__MACOSX/')) return true;
  // 跳过 macOS/Linux 隐藏文件与隐藏目录（如 .DS_Store、._*、.git/）及 Office 临时锁文件（~$*.pptx），
  // 但保留 ./ 或 ../ 相对路径下的正常课件文件（常见于命令行 zip -r 打包）。
  if (baseName.startsWith('.') || baseName.startsWith('~$')) return true;
  if (normalizedPath.split('/').some((seg) => seg.startsWith('.') && seg !== '.' && seg !== '..')) return true;
  if (IGNORED_BASENAMES.has(baseName.toLowerCase())) return true;
  return false;
}

function safeLeafName(rawName) {
  const normalized = String(rawName || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.endsWith('/')) return { normalized, baseName: '' };
  const parts = normalized.split('/').filter(Boolean);
  const leaf = (parts[parts.length - 1] || '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .trim();
  return { normalized, baseName: leaf };
}

function openZip(zipPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, decodeStrings: false }, (err, zipfile) => {
      if (err) reject(zipError(400, '无法解析 ZIP 压缩包，请确认文件完整且未加密'));
      else resolve(zipfile);
    });
  });
}

function extractEntryToFile(zipfile, entry, destPath, maxRemainingBytes) {
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (err, readStream) => {
      if (err) {
        reject(zipError(400, /encrypted/i.test(err.message || '')
          ? '暂不支持加密的 ZIP 压缩包，请取消密码后重新打包上传'
          : '读取 ZIP 压缩包内容失败'));
        return;
      }
      const writeStream = fs.createWriteStream(destPath, { mode: 0o600 });
      let written = 0;
      let settled = false;
      const fail = (error) => {
        if (settled) return;
        settled = true;
        readStream.destroy();
        writeStream.destroy();
        reject(error);
      };
      readStream.on('data', (chunk) => {
        written += chunk.length;
        if (written > maxRemainingBytes) {
          fail(zipError(413, '压缩包解压后体积超出限制'));
        }
      });
      readStream.on('error', (e) => fail(zipError(400, `压缩包内容损坏：${e.message || '读取失败'}`)));
      writeStream.on('error', (e) => fail(e));
      writeStream.on('finish', () => {
        if (settled) return;
        settled = true;
        resolve(written);
      });
      readStream.pipe(writeStream);
    });
  });
}

/**
 * 解压 ZIP 批量课件包到临时目录，仅保留支持的课件格式并防路径穿越与压缩炸弹。
 */
async function extractCoursewareZip(zipPath, {
  tempRoot,
  maxFiles = MAX_ZIP_FILES,
  maxTotalBytes = 2 * 1024 * 1024 * 1024
} = {}) {
  const workDir = path.join(tempRoot, `zip-${crypto.randomUUID()}`);
  await fsp.mkdir(workDir, { recursive: true });

  const entries = [];
  const skippedNames = [];
  let scanned = 0;
  let totalBytes = 0;

  const cleanup = async () => {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  };

  try {
    const zipfile = await openZip(zipPath);
    await new Promise((resolve, reject) => {
      let failed = false;
      const abort = (err) => {
        if (failed) return;
        failed = true;
        try { zipfile.close(); } catch { /* ignore */ }
        reject(err);
      };

      zipfile.on('error', (err) => abort(zipError(400, `压缩包格式错误：${err.message || '无法读取'}`)));
      zipfile.on('end', () => {
        if (!failed) resolve();
      });

      zipfile.on('entry', async (entry) => {
        if (failed) return;
        scanned += 1;
        if (scanned > MAX_ZIP_ENTRIES_SCAN) {
          abort(zipError(400, '压缩包内文件过多，请分批打包上传'));
          return;
        }
        const decoded = decodeZipEntryName(entry.fileName, entry.generalPurposeBitFlag);
        const { normalized, baseName } = safeLeafName(decoded);
        if (!baseName || isJunkEntry(normalized, baseName)) {
          zipfile.readEntry();
          return;
        }
        const ext = path.extname(baseName).toLowerCase();
        if (!IMPORTABLE_EXTENSIONS.has(ext)) {
          skippedNames.push(baseName);
          zipfile.readEntry();
          return;
        }
        if (entries.length >= maxFiles) {
          abort(zipError(400, `单个压缩包最多批量导入 ${maxFiles} 份课件，请分批打包上传`));
          return;
        }
        if (Number(entry.uncompressedSize) > maxTotalBytes - totalBytes) {
          abort(zipError(413, '压缩包解压后体积超出限制'));
          return;
        }
        const destPath = path.join(workDir, `${entries.length + 1}-${crypto.randomUUID()}${ext}`);
        try {
          const size = await extractEntryToFile(zipfile, entry, destPath, maxTotalBytes - totalBytes);
          totalBytes += size;
          if (size > 0) {
            entries.push({ filePath: destPath, fileName: baseName, size });
          } else {
            skippedNames.push(baseName);
            await fsp.rm(destPath, { force: true }).catch(() => {});
          }
          zipfile.readEntry();
        } catch (err) {
          await fsp.rm(destPath, { force: true }).catch(() => {});
          if (err && err.status === 413) {
            abort(err);
            return;
          }
          // 单个条目损坏/加密时宽松跳过，继续解析包内其余可用课件
          skippedNames.push(baseName);
          zipfile.readEntry();
        }
      });

      zipfile.readEntry();
    });

    return {
      entries,
      skippedCount: skippedNames.length,
      skippedNames,
      cleanup
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

module.exports = { extractCoursewareZip, decodeZipEntryName, IMPORTABLE_EXTENSIONS };
