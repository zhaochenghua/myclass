// Normalize redundant answer-line padding on the disposable conversion copy.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execute = promisify(execFile);

async function prepareCompatibilityCopy(file, ext) {
  if (ext !== '.pptx') return false;
  const input = await fs.promises.open(file, 'r');
  const signature = Buffer.alloc(4);
  try { await input.read(signature, 0, 4, 0); } finally { await input.close(); }
  // Let Office report unsupported/encrypted input through the usual path.
  if (!signature.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return false;
  // Called only on the disposable conversion copy. Python's standard zipfile
  // preserves all untouched OOXML parts; no uploaded scripts are executed.
  const { stdout } = await execute(process.env.PPTX_COMPAT_PYTHON || (process.platform === 'win32' ? 'py' : 'python3'),
    [path.join(__dirname, 'pptxCompatibility.py'), file],
    { timeout: 30000, windowsHide: true, maxBuffer: 64 * 1024 });
  return stdout.trim() === 'changed';
}

module.exports = { prepareCompatibilityCopy };
