#!/usr/bin/env node
/**
 * 构建旧版 WebView（如安卓 9 平板 Chrome 74）管理后台兼容单文件包：web/admin.legacy.js
 * 用法：node scripts/build-admin-legacy.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const webDir = path.join(repoRoot, 'web');
const outFile = path.join(webDir, 'admin.legacy.js');

function loadEsbuild() {
  const require = createRequire(import.meta.url);
  for (const candidate of [
    path.join(repoRoot, 'node_modules', 'esbuild'),
    path.join(repoRoot, 'server', 'node_modules', 'esbuild'),
    'esbuild'
  ]) {
    try { return require(candidate); } catch { /* continue */ }
  }
  const pathEnv = execSync(
    'npx --yes -p esbuild node -e "console.log(process.env.PATH)"',
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }
  ).trim().split(/\r?\n/).pop();
  for (const dir of pathEnv.split(path.delimiter)) {
    const modDir = path.resolve(dir, '..', 'esbuild');
    if (fs.existsSync(path.join(modDir, 'package.json'))) {
      return require(modDir);
    }
  }
  throw new Error('未找到 esbuild，请先安装 esbuild');
}

const stripQueryAndDynamicImportPlugin = {
  name: 'admin-legacy-plugin',
  setup(build) {
    build.onResolve({ filter: /^\.\.?\/.*\?/ }, (args) => {
      const clean = args.path.split('?')[0];
      return { path: path.resolve(args.resolveDir, clean) };
    });
    // 将已被预打包进 __myclassLegacyModules 的动态 import() 替换为同步静态引用，避免旧版 Chrome 74 遇到动态 import 报错
    build.onLoad({ filter: /[\\/](admin|mistakeBook)\.js$/ }, async (args) => {
      let contents = await fs.promises.readFile(args.path, 'utf8');
      contents = contents
        .replace(/await\s+import\s*\(\s*['"]\.\/ios\/js\/chenji\.mjs[^'"]*['"]\s*\)/g, 'window.__myclassLegacyModules.chenji')
        .replace(/await\s+import\s*\(\s*['"]\.\/ios\/js\/simpleZip\.mjs[^'"]*['"]\s*\)/g, 'window.__myclassLegacyModules.simpleZip')
        .replace(/await\s+import\s*\(\s*['"]\.\/ios\/js\/chenjiClassImporter\.mjs[^'"]*['"]\s*\)/g, 'window.__myclassLegacyModules.chenjiClassImporter')
        .replace(/import\s*\(\s*CHENJI_MODULE_URL\s*\)/g, 'Promise.resolve(window.__myclassLegacyModules.chenji)');
      return { contents, loader: 'js' };
    });
  }
};

const virtualEntry = `
import * as chenjiMod from './ios/js/chenji.mjs';
import * as simpleZipMod from './ios/js/simpleZip.mjs';
import * as chenjiClassImporterMod from './ios/js/chenjiClassImporter.mjs';
window.__myclassLegacyModules = {
  chenji: chenjiMod,
  simpleZip: simpleZipMod,
  chenjiClassImporter: chenjiClassImporterMod
};
require('./studentRoster.js');
require('./mistakeBook.js');
require('./admin.js');
`;

const esbuild = loadEsbuild();
const result = await esbuild.build({
  stdin: {
    contents: virtualEntry,
    resolveDir: webDir,
    sourcefile: 'admin-legacy-entry.js'
  },
  outfile: outFile,
  bundle: true,
  format: 'iife',
  target: ['chrome70'],
  charset: 'utf8',
  minify: true,
  legalComments: 'none',
  plugins: [stripQueryAndDynamicImportPlugin],
  logLevel: 'info'
});

if (result.errors && result.errors.length) {
  process.exit(1);
}

const stat = fs.statSync(outFile);
const code = fs.readFileSync(outFile, 'utf8');
const hasOptionalChain = /\?\.[A-Za-z_$\[(]/.test(code);
const hasNullish = /\?\?/.test(code);
const hasDynImport = /\bimport\s*\(/.test(code);
if (hasOptionalChain || hasNullish || hasDynImport) {
  console.error('警告：管理后台兼容包仍包含 Chrome 74 不支持的语法！', { hasOptionalChain, hasNullish, hasDynImport });
  process.exit(1);
}
console.log(`已生成 ${path.relative(repoRoot, outFile)} (${(stat.size / 1024).toFixed(1)} KB)`);
