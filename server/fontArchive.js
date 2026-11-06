// Streaming ZIP writer for font downloads. Fonts are already compressed, so
// entries use the "store" method: no CPU-heavy recompression and no external
// archive dependency. Sizes and CRCs are measured before the response starts so
// the handler can send a correct Content-Length and fail before writing headers.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { Readable } = require('node:stream');

const CRC_TABLE = new Uint32Array(256);
for (let index = 0; index < 256; index++) {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  CRC_TABLE[index] = value >>> 0;
}

function crc32(buffer, seed = 0) {
  let crc = (seed ^ 0xffffffff) >>> 0;
  for (let index = 0; index < buffer.length; index++) {
    crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (Math.floor(date.getSeconds() / 2) & 0x1f),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  };
}

// Family/style names can contain slashes, quotes, control characters or Unicode
// separators. Sanitize before it becomes a header or a ZIP entry name, never
// after, so a downloaded file cannot escape the user's chosen folder.
function safeFileName(value, fallback = 'font') {
  const name = String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/gu, '-')
    .replace(/\s+/gu, ' ')
    .replace(/^[.\s-]+|[.\s-]+$/gu, '')
    .trim()
    .slice(0, 120)
    .trim();
  return name || fallback;
}

function encodeRfc5987(value) {
  return encodeURIComponent(value).replace(/['()*]/g, character =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function contentDisposition(filename, fallback = 'font') {
  const ascii = safeFileName(fallback, 'font').replace(/[^\x20-\x7e]|["\\]/g, '_') || 'font';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(filename)}`;
}

async function measureFile(file) {
  let size = 0;
  let crc = 0;
  for await (const chunk of fs.createReadStream(file)) {
    crc = crc32(chunk, crc);
    size += chunk.length;
  }
  return { size, crc };
}

function uniqueName(name, used) {
  let candidate = name;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    const dot = name.lastIndexOf('.');
    candidate = dot > 0 ? `${name.slice(0, dot)} (${suffix})${name.slice(dot)}` : `${name} (${suffix})`;
    suffix++;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

async function prepareEntries(entries) {
  const prepared = [];
  const used = new Set();
  for (const entry of entries) {
    const stat = await fsp.stat(entry.path).catch(() => null);
    if (!stat?.isFile()) continue;
    const { size, crc } = await measureFile(entry.path);
    const name = Buffer.from(uniqueName(safeFileName(entry.name), used), 'utf8');
    prepared.push({ path: entry.path, name, size, crc, time: dosDateTime(stat.mtime) });
  }
  if (!prepared.length) {
    const error = new Error('font files are no longer available');
    error.status = 404;
    error.publicMessage = '字体文件已不存在，请刷新后重试';
    throw error;
  }
  let localOffset = 0;
  let centralSize = 0;
  for (const entry of prepared) {
    entry.offset = localOffset;
    localOffset += 30 + entry.name.length + entry.size;
    centralSize += 46 + entry.name.length;
  }
  const total = localOffset + centralSize + 22;
  // This writer intentionally avoids ZIP64; refuse an archive that would
  // overflow its 32-bit directory fields instead of producing a broken file.
  if (prepared.length > 0xffff || total > 0xffffffff) {
    const error = new Error('font archive is too large');
    error.status = 413;
    error.publicMessage = '字体文件过多或过大，无法打包下载，请刷新后重试或联系管理员';
    throw error;
  }
  return { prepared, size: total, centralOffset: localOffset, centralSize };
}

async function* zipBody(prepared, centralOffset, centralSize) {
  for (const entry of prepared) {
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6); // UTF-8 file name
    header.writeUInt16LE(0, 8); // stored, no compression
    header.writeUInt16LE(entry.time.time, 10);
    header.writeUInt16LE(entry.time.date, 12);
    header.writeUInt32LE(entry.crc, 14);
    header.writeUInt32LE(entry.size, 18);
    header.writeUInt32LE(entry.size, 22);
    header.writeUInt16LE(entry.name.length, 26);
    header.writeUInt16LE(0, 28);
    yield header;
    yield entry.name;
    for await (const chunk of fs.createReadStream(entry.path)) yield chunk;
  }
  for (const entry of prepared) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(entry.time.time, 12);
    header.writeUInt16LE(entry.time.date, 14);
    header.writeUInt32LE(entry.crc, 16);
    header.writeUInt32LE(entry.size, 20);
    header.writeUInt32LE(entry.size, 24);
    header.writeUInt16LE(entry.name.length, 28);
    header.writeUInt16LE(0, 30);
    header.writeUInt16LE(0, 32);
    header.writeUInt16LE(0, 34);
    header.writeUInt16LE(0, 36);
    header.writeUInt32LE(0, 38);
    header.writeUInt32LE(entry.offset, 42);
    yield header;
    yield entry.name;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(prepared.length, 8);
  end.writeUInt16LE(prepared.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralOffset, 16);
  end.writeUInt16LE(0, 20);
  yield end;
}

async function createZipArchive(entries) {
  const { prepared, size, centralOffset, centralSize } = await prepareEntries(entries);
  return { stream: Readable.from(zipBody(prepared, centralOffset, centralSize), { objectMode: false }), size };
}

module.exports = { createZipArchive, contentDisposition, safeFileName, crc32 };
