const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const os = require('node:os');
const { zip } = require('./testFixtures/pptxVideoFixture');
const { prepareCompatibilityCopy } = require('./pptxCompatibility');

test('padding regression suite preserves intentional spaces, package data and hash-gated legacy rules', async () => {
  const { stderr } = await promisify(execFile)(process.env.PPTX_COMPAT_PYTHON || (process.platform === 'win32' ? 'py' : 'python3'),
    [path.join(__dirname, 'pptxCompatibility.test.py')], { timeout: 30000, windowsHide: true });
  assert.match(stderr, /OK/);
});

test('Node conversion adapter processes arbitrary PPTX names and leaves no-op inputs byte-identical', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pptx-padding-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'teacher lesson.pptx');
  const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const xml = `<a:p xmlns:a="${a}"><a:r><a:rPr u="sng"/><a:t>________　　</a:t></a:r></a:p>`;
  const original = zip({ 'ppt/slides/slide1.xml': xml, 'ppt/media/test.bin': 'keep' });
  await fs.writeFile(file, original);
  assert.equal(await prepareCompatibilityCopy(file, '.pptx'), true);
  const repaired = await fs.readFile(file);
  assert.notDeepEqual(repaired, original);
  assert.equal(await prepareCompatibilityCopy(file, '.pptx'), false);
  assert.deepEqual(await fs.readFile(file), repaired);
  assert.equal(await prepareCompatibilityCopy(file, '.ppt'), false);
  assert.deepEqual(await fs.readdir(root), ['teacher lesson.pptx']);
});
