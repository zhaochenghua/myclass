const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  decodeCoursewareFileName,
  isOpaqueMachineFileName,
  resolveFriendlyUploadFileName
} = require('./coursewareFilename');

test('decodeCoursewareFileName restores percent-encoded, MIME-word, Latin-1 mojibake and Android URI prefixes', () => {
  assert.equal(
    decodeCoursewareFileName('%E9%AB%98%E4%B8%89%E5%91%A8%E7%BB%8312.19.pptx'),
    '高三周练12.19.pptx'
  );
  // Doubly percent-encoded
  assert.equal(
    decodeCoursewareFileName('%25E4%25B8%25AD%25E6%2596%2587%25E8%25AF%25BE%25E4%25BB%25B6.pdf'),
    '中文课件.pdf'
  );
  // Literal percent sign in valid filename should not break
  assert.equal(
    decodeCoursewareFileName('正确率50%提升.pdf'),
    '正确率50%提升.pdf'
  );
  // Multer Latin-1 mojibake with CJK punctuation only (no CJK ideographs)
  const mojibakePunct = Buffer.from('2026（1）.pdf', 'utf8').toString('latin1');
  assert.equal(decodeCoursewareFileName(mojibakePunct), '2026（1）.pdf');
  // Multer Latin-1 mojibake with Chinese
  const mojibakeZh = Buffer.from('高三技术复习.pptx', 'utf8').toString('latin1');
  assert.equal(decodeCoursewareFileName(mojibakeZh), '高三技术复习.pptx');
  // RFC 2047 UTF-8 Base64 MIME word
  const mimeWord = `=?UTF-8?B?${Buffer.from('物理实验讲义.pdf', 'utf8').toString('base64')}?=`;
  assert.equal(decodeCoursewareFileName(mimeWord), '物理实验讲义.pdf');
  // Android DocumentProvider primary: prefix
  assert.equal(decodeCoursewareFileName('primary:Download/三极管教学.pptx'), '三极管教学.pptx');
});

test('isOpaqueMachineFileName detects WeChat/DingTalk hashes while keeping human names', () => {
  assert.equal(isOpaqueMachineFileName('611001a13f70ee3cf3e0cba34310c090_6596143940274103494_m'), true);
  assert.equal(isOpaqueMachineFileName('05a7736d1f61f11b9ff834855b050808_9051053087702405164_m'), true);
  assert.equal(isOpaqueMachineFileName('mmexport1797616081339'), true);
  assert.equal(isOpaqueMachineFileName('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(isOpaqueMachineFileName('1797616081339'), true);

  assert.equal(isOpaqueMachineFileName('5.5 练习十八'), false);
  assert.equal(isOpaqueMachineFileName('AI赋能教学_课件'), false);
  assert.equal(isOpaqueMachineFileName('Chapter01_Introduction'), false);
  assert.equal(isOpaqueMachineFileName('test-pptx'), false);
});

test('resolveFriendlyUploadFileName extracts HTML <title> for hash-named shared files and falls back cleanly', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-fname-'));
  try {
    const htmlFile = path.join(tmpDir, 'hash.html');
    await fs.writeFile(htmlFile, '<!doctype html><html><head><title>人工智能融入技术与工程教学实践交流</title></head><body></body></html>', 'utf8');
    const resolved = await resolveFriendlyUploadFileName(
      htmlFile,
      '611001a13f70ee3cf3e0cba34310c090_6596143940274103494_m.html'
    );
    assert.equal(resolved, '人工智能融入技术与工程教学实践交流.html');

    const mp4File = path.join(tmpDir, 'vid.mp4');
    await fs.writeFile(mp4File, 'fake', 'utf8');
    const fixedDate = new Date(2026, 11, 23, 1, 25);
    const resolvedVid = await resolveFriendlyUploadFileName(mp4File, 'mmexport1797616081339.mp4', fixedDate);
    assert.equal(resolvedVid, '视频 12-23 01:25.mp4');

    // Normal human name is untouched
    const normal = await resolveFriendlyUploadFileName(htmlFile, '三中造桥师.html');
    assert.equal(normal, '三中造桥师.html');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
