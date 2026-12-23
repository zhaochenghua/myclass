const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { extractCoursewareZip, decodeZipEntryName } = require('./coursewareZip');

// Build a minimal Store-mode ZIP buffer (supports optional UTF-8 bit 11 flag)
function makeZip(files) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const f of files) {
    const nameBytes = Buffer.isBuffer(f.name) ? f.name : Buffer.from(f.name, 'utf8');
    const dataBytes = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const flag = f.utf8 === false ? 0x0000 : 0x0800;
    const crc = crc32(dataBytes);

    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flag, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBytes.length, 18);
    local.writeUInt32LE(dataBytes.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(local, 30);

    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flag, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBytes.length, 20);
    central.writeUInt32LE(dataBytes.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);

    localParts.push(local, dataBytes);
    centralParts.push(central);
    offset += local.length + dataBytes.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

test('extractCoursewareZip extracts valid courseware, skips junk & unsupported files', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-zip-test-'));
  try {
    const zipPath = path.join(dir, 'batch.zip');
    const zipBuf = makeZip([
      { name: '第一单元/子文件夹/数学课件.html', data: '<h1>Hello</h1>' },
      { name: './相对路径/讲义.pdf', data: '%PDF-1.4\n' },
      { name: '第一单元/~$临时锁文件.pptx', data: 'lock' },
      { name: '.git/index.html', data: 'hidden' },
      { name: '__MACOSX/._数学课件.html', data: 'junk' },
      { name: '.DS_Store', data: 'junk' },
      { name: '说明.txt', data: 'readme' },
      { name: '多层/嵌套/不支持.exe', data: 'bin' },
      { name: '../../穿越测试.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
      { name: '空文件.pdf', data: Buffer.alloc(0) }
    ]);
    await fs.writeFile(zipPath, zipBuf);

    const extracted = await extractCoursewareZip(zipPath, { tempRoot: dir });
    try {
      assert.equal(extracted.entries.length, 3);
      assert.deepEqual(
        extracted.entries.map((e) => e.fileName),
        ['数学课件.html', '讲义.pdf', '穿越测试.png']
      );
      // Verify skipped includes 说明.txt, 不支持.exe, 空文件.pdf (macOS junk, .git & ~$ lock file silently ignored)
      assert.equal(extracted.skippedCount, 3);
      assert.equal(await fs.readFile(extracted.entries[0].filePath, 'utf8'), '<h1>Hello</h1>');
      assert.ok(extracted.entries[2].filePath.startsWith(dir));
    } finally {
      await extracted.cleanup();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('decodeZipEntryName decodes GB18030 Chinese filenames when UTF-8 flag is unset', () => {
  // "课件.pdf" in GBK/GB18030: 课=BF CE, 件=BC FE
  const gbkBuf = Buffer.from([0xbf, 0xce, 0xbc, 0xfe, 0x2e, 0x70, 0x64, 0x66]);
  assert.equal(decodeZipEntryName(gbkBuf, 0), '课件.pdf');
});

test('extractCoursewareZip cleans up temp dir on corrupt zip', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-zip-corrupt-'));
  try {
    const badZip = path.join(dir, 'bad.zip');
    await fs.writeFile(badZip, 'not a zip file');
    await assert.rejects(
      () => extractCoursewareZip(badZip, { tempRoot: dir }),
      (err) => err && err.status === 400
    );
    const remaining = await fs.readdir(dir);
    assert.deepEqual(remaining, ['bad.zip']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
