#!/usr/bin/env node
/**
 * 构建旧版 WebView（如安卓 9 三星平板 Chrome 74）兼容单文件包：web/ios/js/app.legacy.js
 * 用法：node scripts/build-ios-legacy.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const entryFile = path.join(repoRoot, 'web', 'ios', 'js', 'app.js');
const outFile = path.join(repoRoot, 'web', 'ios', 'js', 'app.legacy.js');

// 解析本地或 npx 缓存中的 esbuild
function loadEsbuild() {
  const require = createRequire(import.meta.url);
  for (const candidate of [
    path.join(repoRoot, 'node_modules', 'esbuild'),
    path.join(repoRoot, 'server', 'node_modules', 'esbuild'),
    'esbuild'
  ]) {
    try { return require(candidate); } catch { /* continue */ }
  }
  // 借用 npx 查找缓存中 esbuild 模块目录（兼容 Windows / Linux / macOS）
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

const stripQueryPlugin = {
  name: 'strip-relative-query',
  setup(build) {
    build.onResolve({ filter: /^\.\.?\/.*\?/ }, (args) => {
      const clean = args.path.split('?')[0];
      const resolved = path.resolve(args.resolveDir, clean);
      return { path: resolved };
    });
  }
};

const esbuild = loadEsbuild();
const result = await esbuild.build({
  entryPoints: [entryFile],
  outfile: outFile,
  bundle: true,
  format: 'iife',
  target: ['chrome70'],
  charset: 'utf8',
  minify: true,
  legalComments: 'none',
  plugins: [stripQueryPlugin],
  logLevel: 'info'
});

if (result.errors && result.errors.length) {
  process.exit(1);
}

const stat = fs.statSync(outFile);
const code = fs.readFileSync(outFile, 'utf8');
// 校验输出中不包含 Chrome 74 无法解析的可选链/空值合并
const hasOptionalChain = /\?\.[A-Za-z_$\[(]/.test(code);
const hasNullish = /\?\?/.test(code);
if (hasOptionalChain || hasNullish) {
  console.error('警告：兼容包仍包含可选链或空值合并语法！', { hasOptionalChain, hasNullish });
  process.exit(1);
}
console.log(`已生成 ${path.relative(repoRoot, outFile)} (${(stat.size / 1024).toFixed(1)} KB)`);
