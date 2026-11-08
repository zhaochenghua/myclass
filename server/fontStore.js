const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { XMLParser } = require('fast-xml-parser');
const { fontFamilyAliases, normalizeFontFamily } = require('./fontNames');

const MAX_FONT_BYTES = 64 * 1024 * 1024;
const FORMAT = '<font><file>%{file|xmlescape}</file><family>%{family|xmlescape}</family><style>%{style|xmlescape}</style><weight>%{weight|xmlescape}</weight><slant>%{slant|xmlescape}</slant></font>';
const FONT_EXTENSION = /\.(ttf|otf|ttc|otc|woff2?|pcf\.gz|pfa|pfb)$/i;
const execute = promisify(execFile);
const parser = new XMLParser({ parseTagValue: false, processEntities: true });

// fontconfig may report compressed bitmap fonts such as "font.pcf.gz"; keep the
// whole suffix so a download is named correctly and the browser does not treat
// it as a plain gzip archive.
function fontExtension(file) {
  const name = path.basename(file || '').toLowerCase();
  const match = FONT_EXTENSION.exec(name);
  return match ? `.${match[1]}` : path.extname(name).toLowerCase() || '.font';
}

function fontError(status, message) {
  return Object.assign(new Error(message), { status, publicMessage: message });
}

function parseFonts(output) {
  const fonts = parser.parse(`<fonts>${output}</fonts>`).fonts?.font || [];
  return (Array.isArray(fonts) ? fonts : [fonts]).filter(font => typeof font.family === 'string' && font.family.trim());
}

// fontconfig stores every localized alias in %{style}, e.g.
// "Bold,Negreta,tučné,fed,Fett,...". Only the first value is the font's own
// style name; the rest are translations. Some families (Adobe) use one-letter
// codes ("R"/"L"), and a few fonts carry the weight only in %{weight}; derive a
// readable canonical label instead of showing the whole localized list.
const STYLE_ABBREVIATIONS = new Map([
  ['r', 'Regular'], ['l', 'Light'], ['b', 'Bold'], ['i', 'Italic'],
  ['bi', 'Bold Italic'], ['ib', 'Bold Italic'], ['ri', 'Italic'], ['ir', 'Italic'],
  ['li', 'Light Italic'], ['il', 'Light Italic'], ['m', 'Medium'], ['sb', 'SemiBold'],
  ['eb', 'ExtraBold'], ['h', 'Heavy']
]);

function weightName(weight) {
  const raw = String(weight ?? '').trim();
  if (!raw) return '';
  const value = Number(raw);
  if (!Number.isFinite(value)) return '';
  if (value >= 210) return 'Black';
  if (value >= 205) return 'ExtraBold';
  if (value >= 200) return 'Bold';
  if (value >= 180) return 'SemiBold';
  if (value >= 100) return 'Medium';
  if (value >= 80) return 'Regular';
  if (value >= 75) return 'Book';
  if (value >= 55) return 'DemiLight';
  if (value >= 50) return 'Light';
  if (value >= 40) return 'ExtraLight';
  return 'Thin';
}

function slantName(slant) {
  const raw = String(slant ?? '').trim();
  if (!raw) return '';
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 100) return '';
  return value >= 110 ? 'Oblique' : 'Italic';
}

function normalizeFontStyle(style, weight, slant) {
  const first = String(style ?? '').split(',').map(value => value.trim()).find(Boolean) || '';
  const name = STYLE_ABBREVIATIONS.get(first.toLowerCase().replace(/\s+/g, ' ')) || first ||
    [weightName(weight), slantName(slant)].filter(Boolean).join(' ');
  if (!name) return 'Regular';
  const slantLabel = slantName(slant);
  return slantLabel && !/italic|oblique/i.test(name) ? `${name} ${slantLabel}` : name;
}

async function run(command, args) {
  try {
    return (await execute(command, args, { timeout: 30000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })).stdout;
  } catch (error) {
    if (error.code === 'ENOENT') throw fontError(503, '服务器缺少 fontconfig，暂不能安装字体');
    const message = command === 'fc-scan' ? '无法读取字体，请检查文件是否完整'
      : command === 'fc-list' ? '读取服务器字体列表失败，请稍后重试' : '字体缓存刷新失败，请稍后重试';
    throw fontError(500, message);
  }
}

function createFontStore({ root = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'fonts', 'myclass-uploaded'), runner = run,
  supported = process.platform === 'linux' } = {}) {
  root = path.resolve(root);
  const metadataPath = path.join(root, '.myclass-fonts.json');
  let revision = '';
  let queue = Promise.resolve();
  let ready;
  let familyCache = { revision: null, names: null };

  async function readMetadata() {
    let data;
    try {
      data = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('读取字体归属信息失败:', error.message);
      return { version: 1, fonts: {} };
    }
    if (!data || typeof data !== 'object' || !data.fonts || typeof data.fonts !== 'object' || Array.isArray(data.fonts)) {
      return { version: 1, fonts: {} };
    }
    return { version: 1, fonts: data.fonts };
  }

  // The ownership file lives next to the uploaded fonts but is never served.
  // Write through a temporary file so a crash cannot leave half a JSON document.
  async function writeMetadata(metadata) {
    const temporary = path.join(root, `.metadata-${crypto.randomUUID()}`);
    try {
      await fs.writeFile(temporary, JSON.stringify(metadata));
      try {
        await fs.rename(temporary, metadataPath);
      } catch (error) {
        if (error.code !== 'EEXIST' && error.code !== 'EPERM') throw error;
        await fs.rm(metadataPath, { force: true });
        await fs.rename(temporary, metadataPath);
      }
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }

  function ownerOf(metadata, file) {
    return String(metadata.fonts[path.basename(file)]?.ownerId || '');
  }

  async function initialize() {
    if (!ready) ready = (async () => {
      if (!supported) return;
      await fs.mkdir(root, { recursive: true });
      await updateRevision();
    })().catch(error => { ready = undefined; throw error; });
    return ready;
  }

  async function updateRevision() {
    const names = (await fs.readdir(root)).filter(name => /^[a-f0-9]{64}\.(ttf|otf|ttc)$/.test(name)).sort();
    revision = names.length ? crypto.createHash('sha256').update(names.join('\n')).digest('hex').slice(0, 12) : '';
  }

  // Group every fontconfig face by family + origin. The public list only gets
  // styles and file counts; familyFiles() keeps the filesystem paths server-side
  // so the download route never accepts or returns a path from the client.
  async function collectFamilies() {
    const fonts = parseFonts(await runner('fc-list', ['--format', FORMAT]));
    const grouped = new Map();
    for (const font of fonts) {
      if (typeof font.family !== 'string') continue;
      const family = font.family.trim();
      if (!family) continue;
      const file = font.file ? path.resolve(font.file) : '';
      const source = file && path.dirname(file) === root ? 'uploaded' : 'system';
      const key = `${family}\0${source}`;
      if (!grouped.has(key)) grouped.set(key, { family, source, styles: new Set(), files: new Map() });
      const group = grouped.get(key);
      const style = normalizeFontStyle(font.style, font.weight, font.slant);
      group.styles.add(style);
      if (!file) continue;
      if (!group.files.has(file)) group.files.set(file, { path: file, ext: fontExtension(file), styles: new Set() });
      group.files.get(file).styles.add(style);
    }
    return grouped;
  }

  async function list(user) {
    await initialize();
    if (!supported) return { supported: false, maxBytes: MAX_FONT_BYTES, items: [], message: '当前服务器暂不支持字体安装，需要 Linux 和 fontconfig' };
    const grouped = await collectFamilies();
    const metadata = await readMetadata();
    return { supported: true, maxBytes: MAX_FONT_BYTES,
      items: [...grouped.values()].map(item => {
        const files = [...item.files.keys()];
        const owners = files.map(file => ownerOf(metadata, file));
        const canDelete = item.source === 'uploaded' && files.length > 0 &&
          (user?.role === 'admin' || (user?.id && owners.every(owner => owner === user.id)));
        return {
          family: item.family, source: item.source,
          styles: [...item.styles].sort(), fileCount: files.length, canDelete
        };
      }).sort((a, b) => a.family.localeCompare(b.family, 'zh-CN')) };
  }

  // Resolve a listed family back to its actual files for an authenticated
  // download. Returns metadata only; callers stream the files themselves.
  async function familyFiles(family, source) {
    await initialize();
    if (!supported) throw fontError(503, '当前服务器暂不支持字体安装，需要 Linux 和 fontconfig');
    const name = String(family ?? '').trim();
    if (!name || name.length > 200) throw fontError(400, '字体名称无效');
    if (source !== 'uploaded' && source !== 'system') throw fontError(400, '字体来源无效');
    const group = (await collectFamilies()).get(`${name}\0${source}`);
    if (!group) return [];
    const files = [];
    for (const file of group.files.values()) {
      const stat = await fs.stat(file.path).catch(() => null);
      if (!stat?.isFile()) continue;
      files.push({ path: file.path, ext: file.ext, size: stat.size, styles: [...file.styles].sort((a, b) => a.localeCompare(b, 'zh-CN')) });
    }
    return files.sort((a, b) => a.path.localeCompare(b.path));
  }

  // Remove every uploaded file for one family. Administrators may remove any
  // uploaded family; an ordinary teacher only when this account uploaded all
  // files in the series. System fonts are never touched because they belong to
  // the operating system, not to MyClass.
  async function removeFamily(family, source, user) {
    await initialize();
    if (!supported) throw fontError(503, '当前服务器暂不支持字体管理，需要 Linux 和 fontconfig');
    const name = String(family ?? '').trim();
    if (!name || name.length > 200) throw fontError(400, '字体名称无效');
    if (source !== 'uploaded') throw fontError(400, '系统字体不能通过管理页删除');
    const operation = queue.catch(() => {}).then(async () => {
      const grouped = await collectFamilies();
      const targetKey = `${name}\0uploaded`;
      const group = grouped.get(targetKey);
      const filePaths = group ? [...group.files.keys()] : [];
      if (!filePaths.length) throw fontError(404, '未找到该字体，请刷新列表后重试');
      const conflicts = new Set();
      for (const [key, other] of grouped) {
        if (key === targetKey) continue;
        if (filePaths.some(file => other.files.has(file))) conflicts.add(other.family);
      }
      if (conflicts.size) {
        const shown = [...conflicts].slice(0, 3).join('、');
        throw fontError(409, `该字体文件同时包含其他字体（${shown}${conflicts.size > 3 ? ' 等' : ''}），无法单独删除`);
      }
      const metadata = await readMetadata();
      const owners = filePaths.map(file => ownerOf(metadata, file));
      const admin = user?.role === 'admin';
      if (!admin && !(user?.id && owners.every(owner => owner === user.id))) {
        throw fontError(403, '只能删除自己上传的字体');
      }
      const token = crypto.randomUUID();
      const staged = [];
      try {
        for (let index = 0; index < filePaths.length; index++) {
          // Keep the staged name extension-less so a fontconfig refresh cannot
          // discover it while the deletion is in progress.
          const backup = path.join(root, `.deleting-${token}-${index}`);
          await fs.rename(filePaths[index], backup);
          staged.push({ original: filePaths[index], backup });
        }
      } catch (error) {
        for (const item of staged.reverse()) await fs.rename(item.backup, item.original).catch(() => {});
        throw error;
      }
      try {
        await runner('fc-cache', ['-f', root]);
      } catch (error) {
        for (const item of staged.reverse()) await fs.rename(item.backup, item.original).catch(() => {});
        throw error;
      }
      for (const item of staged) {
        await fs.rm(item.backup, { force: true }).catch(error => console.warn('清理已删除字体文件失败:', error.message));
        delete metadata.fonts[path.basename(item.original)];
      }
      await updateRevision();
      try { await writeMetadata(metadata); } catch (error) { console.warn('更新字体归属信息失败:', error.message); }
      return { deleted: true, family: name, files: staged.length };
    });
    queue = operation;
    return operation;
  }

  // Normalized family names (including fontconfig aliases) used by courseware
  // font detection. Returns null when the platform cannot install/query fonts,
  // so callers never report every document font as missing on Windows.
  async function knownFamilies() {
    await initialize();
    if (!supported) return null;
    if (familyCache.names && familyCache.revision === revision) return familyCache.names;
    const fonts = parseFonts(await runner('fc-list', ['--format', FORMAT]));
    const names = new Set();
    for (const font of fonts) {
      for (const alias of fontFamilyAliases(font.family)) names.add(normalizeFontFamily(alias));
    }
    familyCache = { revision, names };
    return names;
  }

  async function install(file, originalName, user) {
    await initialize();
    if (!supported) throw fontError(503, '当前服务器暂不支持字体安装，需要 Linux 和 fontconfig');
    const extension = path.extname(originalName || '').toLowerCase();
    if (!['.ttf', '.otf', '.ttc'].includes(extension)) throw fontError(400, '仅支持 TTF、OTF、TTC 字体文件');
    const data = await fs.readFile(file);
    if (data.length > MAX_FONT_BYTES) throw fontError(413, '单个字体不能超过 64MB');
    if (data.length < 12 || !['00010000', '4f54544f', '74746366', '74727565'].includes(data.subarray(0, 4).toString('hex'))) {
      throw fontError(400, '文件不是有效的 TTF、OTF、TTC 字体');
    }
    let faces;
    try { faces = parseFonts(await runner('fc-scan', ['--format', FORMAT, file])); }
    catch (error) { if (error.status === 503) throw error; throw fontError(400, '字体损坏或格式不受支持，请使用完整字体文件'); }
    if (!faces.length) throw fontError(400, '字体文件不含可安装的字形');
    const hash = crypto.createHash('sha256').update(data).digest('hex');
    const operation = queue.catch(() => {}).then(async () => {
      const existing = (await fs.readdir(root)).find(name => name.startsWith(`${hash}.`));
      const destination = path.join(root, `${hash}${extension}`);
      const duplicate = !!existing;
      if (!duplicate) {
        const staging = path.join(root, `.pending-${crypto.randomUUID()}`);
        try {
          await fs.copyFile(file, staging, fs.constants.COPYFILE_EXCL);
          await fs.rename(staging, destination);
        } finally { await fs.rm(staging, { force: true }); }
      }
      try {
        await runner('fc-cache', ['-f', root]);
      } catch (error) {
        if (!duplicate) await fs.rm(destination, { force: true });
        throw error;
      }
      await updateRevision();
      if (!duplicate) {
        const metadata = await readMetadata();
        metadata.fonts[path.basename(destination)] = {
          ownerId: String(user?.id || ''),
          originalName: String(originalName || '').slice(0, 200),
          uploadedAt: new Date().toISOString()
        };
        try { await writeMetadata(metadata); } catch (error) { console.warn('记录字体上传者失败:', error.message); }
      }
      return { duplicate, faces: faces.map(({ family, style, weight, slant }) => ({
        family, style: normalizeFontStyle(style, weight, slant)
      })) };
    });
    queue = operation;
    return operation;
  }

  return { initialize, list, familyFiles, removeFamily, install, knownFamilies, revision: () => revision };
}

module.exports = { createFontStore, MAX_FONT_BYTES, normalizeFontStyle };
