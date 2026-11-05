// Narrow, reproducible workarounds for documents verified against Office.
// Never infer layout edits from a filename, username, or font family.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execute = promisify(execFile);
const KNOWN_SOURCE = 'b9a564ee4bff3bae001e1d0b89d300a90984d30fc85e74c2ba0bb49af8cc1dec';

async function prepareCompatibilityCopy(file, ext) {
  if (ext !== '.pptx') return false;
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== KNOWN_SOURCE) return false;
  // Called only on the disposable conversion copy. Python's standard zipfile
  // preserves all untouched OOXML parts; no uploaded scripts are executed.
  await execute(process.env.PPTX_COMPAT_PYTHON || 'python3',
    [path.join(__dirname, 'pptxCompatibility.py'), file],
    { timeout: 15000, windowsHide: true, maxBuffer: 64 * 1024 });
  return true;
}

module.exports = { prepareCompatibilityCopy };
