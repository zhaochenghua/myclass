const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createZipArchive, contentDisposition, safeFileName, crc32 } = require('./fontArchive');

test('font archive uses the standard CRC32 and keeps names inside the download folder', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(safeFileName('../../etc/passwd'), 'etc-passwd');
  assert.equal(safeFileName('Font\r\nX-Injected:1'), 'Font-X-Injected-1');
  assert.equal(safeFileName('  .hidden font.  '), 'hidden font');
  assert.equal(safeFileName('', 'font'), 'font');
  const header = contentDisposition('思源黑体 CN.ttf', 'font.ttf');
  assert.match(header, /^attachment; filename="font\.ttf"; filename\*=UTF-8''/);
  assert.equal(header.includes('\r'), false);
  assert.equal(header.includes('\n'), false);
  assert.equal(decodeURIComponent(/filename\*=UTF-8''(.+)$/.exec(header)[1]), '思源黑体 CN.ttf');
});

test('font archives deduplicate entry names and report their exact byte size', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-font-archive-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const first = path.join(root, 'first.ttf');
  const second = path.join(root, 'second.ttf');
  await fs.writeFile(first, 'first');
  await fs.writeFile(second, 'second');
  const archive = await createZipArchive([
    { path: first, name: 'Demo - Regular.ttf' },
    { path: second, name: 'Demo - Regular.ttf' }
  ]);
  const chunks = [];
  for await (const chunk of archive.stream) chunks.push(chunk);
  const buffer = Buffer.concat(chunks);
  assert.equal(buffer.length, archive.size);
  assert.equal(buffer.subarray(0, 4).toString('hex'), '504b0304');
  assert.equal(buffer.subarray(-22, -18).toString('hex'), '504b0506');
  assert.equal((buffer.toString('latin1').match(/Demo - Regular\.ttf/g) || []).length, 2);
  assert.match(buffer.toString('latin1'), /Demo - Regular \(2\)\.ttf/);
});
