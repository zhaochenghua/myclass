const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { PDFDocument, PDFArray, PDFName } = require('pdf-lib');

const fail = (status, message) => Object.assign(new Error(message), { status, publicMessage: message });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const stamp = stat => `${stat.size}:${stat.mtimeMs}`;

// A derivative belongs to a courseware record, never its shared content object.
// Immutable revisions avoid stale HTTP/native caches and keep active lessons stable.
function createCoursewareAdjustments(root) {
  const jobs = new Map();
  const directory = id => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id)) throw fail(400, '课件编号无效');
    return path.join(root, '.adjustments', id);
  };
  const sourceFile = item => {
    const name = path.posix.basename(new URL(item.url, 'http://local').pathname);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\.pdf$/.test(name)) throw fail(400, '仅 PDF 课件支持调整');
    return path.join(root, name);
  };
  async function current(item) {
    try {
      const data = JSON.parse(await fs.readFile(path.join(directory(item.id), 'current.json'), 'utf8'));
      return data.sourceStamp === stamp(await fs.stat(sourceFile(item))) ? data : null;
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  async function decorate(item) {
    if (!/\.pdf$/i.test(item.url) || item.linkUrl) return item;
    const data = await current(item);
    return data ? { ...item, sourceUrl: item.url, adjustmentRevision: data.revision,
      url: `${item.url}?adjustment=${data.revision}` } : item;
  }
  async function read(item) {
    const bytes = await fs.readFile(sourceFile(item));
    const data = await current(item);
    return { sourceUrl: item.url, sourceVersion: digest(bytes), revision: data?.revision || '', slides: data?.slides || {} };
  }
  async function save(item, body) {
    const previous = jobs.get(item.id) || Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      const sourceStamp = stamp(await fs.stat(sourceFile(item)));
      const bytes = await fs.readFile(sourceFile(item)), sourceVersion = digest(bytes);
      const old = await current(item);
      if (body.sourceVersion !== sourceVersion || body.revision !== (old?.revision || '')) {
        throw fail(409, '课件或调整已更新，请返回预览后重新打开');
      }
      const source = await PDFDocument.load(bytes);
      const slide = body.slide, map = item.conversion?.statePages;
      const indices = Array.isArray(map) && map.length === source.getPageCount()
        ? map.flatMap((value, index) => value === slide ? [index] : []) : [slide - 1];
      if (!Number.isSafeInteger(slide) || slide < 1 || !indices.length || indices.length > 16 ||
          indices.some((value, i) => value < 0 || value >= source.getPageCount() || (i && value !== indices[i - 1] + 1))) {
        throw fail(400, '页码或动画范围无效');
      }
      const slides = { ...(old?.slides || {}) };
      if (body.reset === true) delete slides[slide];
      else {
        const { width, height, layers } = body;
        if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 2048) ||
            width * height > 4194304 || !Array.isArray(layers) || layers.length < 1 || layers.length > 64 || indices.length < 2) {
          throw fail(400, '调整数据超出范围');
        }
        const size = source.getPage(indices[0]).getSize();
        if (source.getPage(indices[0]).getRotation().angle !== 0 ||
            Math.abs(width / height - size.width / size.height) > .01) throw fail(400, '画面尺寸不一致');
        const clean = [];
        let total = 0;
        for (const layer of layers) {
          if (!layer || typeof layer !== 'object') throw fail(400, '区域数据无效');
          const { bounds: b, dx, dy, start, png, id } = layer;
          if (!b || ![b.x,b.y,b.width,b.height,dx,dy,start].every(Number.isSafeInteger) ||
              start < 1 || start >= indices.length || b.x < 0 || b.y < 0 || b.width < 1 || b.height < 1 ||
              b.x + b.width > width || b.y + b.height > height || b.x + dx < 0 || b.y + dy < 0 ||
              b.x + dx + b.width > width || b.y + dy + b.height > height || typeof id !== 'string' || id.length > 200 ||
              typeof png !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(png) || png.length > 4000000) throw fail(400, '区域数据无效');
          const image = Buffer.from(png, 'base64'); total += image.length;
          if (total > 8 * 1024 * 1024 || image.length < 24 || image.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' ||
              image.readUInt32BE(16) !== b.width || image.readUInt32BE(20) !== b.height) throw fail(400, '区域图片无效或过大');
          // Validate PNG decoding before publishing any part of a revision.
          try { await source.embedPng(image); } catch { throw fail(400, '无法读取区域图片'); }
          clean.push({ bounds: b, dx, dy, start, png, id });
        }
        slides[slide] = { width, height, first: indices[0], count: indices.length, layers: clean };
      }
      if (JSON.stringify(slides).length > 32 * 1024 * 1024) throw fail(400, '课件调整总量超出范围');
      const out = await PDFDocument.create();
      const replacements = new Map();
      for (const data of Object.values(slides)) {
        const images = await Promise.all(data.layers.map(l => out.embedPng(Buffer.from(l.png, 'base64'))));
        for (let state = 1; state < data.count; state++) {
          if (data.layers.some(l => l.start <= state && (l.dx || l.dy))) replacements.set(data.first + state, { data, images, state });
        }
      }
      // One copy pass shares embedded fonts/images across a large deck.
      const copied = await out.copyPages(source, Array.from({ length: source.getPageCount() }, (_, index) =>
        replacements.get(index)?.data.first ?? index));
      for (let index = 0; index < source.getPageCount(); index++) {
        const replacement = replacements.get(index);
        const page = copied[index];
        out.addPage(page);
        if (!replacement) continue;
        // Duplicate animation bases may share a Contents array. Each state
        // needs its own array before drawImage appends an overlay stream.
        const contents = page.node.Contents();
        if (contents instanceof PDFArray) page.node.set(PDFName.of('Contents'), contents.clone(out.context));
        const { data, images, state } = replacement, size = page.getSize();
        // Object extraction renders with a uniform PDF.js scale. The shorter
        // canvas side is floored to a pixel; stretching it back to page height
        // shifts even untouched objects. Keep the original uniform scale.
        const objectScale = data.layers.every(l => l.id.startsWith('pdf2:'))
          ? Math.min(1000 / Math.max(size.width, size.height), 4) : null;
        data.layers.forEach((l, i) => {
          if (l.start > state) return;
          const b = l.bounds;
          page.drawImage(images[i], { x: objectScale ? (b.x + l.dx) / objectScale : (b.x + l.dx) / data.width * size.width,
            y: size.height - (objectScale ? (b.y + l.dy + b.height) / objectScale : (b.y + l.dy + b.height) / data.height * size.height),
            width: objectScale ? b.width / objectScale : b.width / data.width * size.width,
            height: objectScale ? b.height / objectScale : b.height / data.height * size.height });
        });
      }
      const outputBytes = await out.save();
      // Regeneration/deletion while the derivative was built must not publish a stale result.
      if (stamp(await fs.stat(sourceFile(item))) !== sourceStamp) throw fail(409, '课件已重新转换，请重新打开');
      const revision = randomUUID();
      const dir = directory(item.id); await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, `${revision}.pdf`), outputBytes, { flag: 'wx' });
      const data = { sourceVersion, sourceStamp, revision, slides };
      const temp = path.join(dir, `${revision}.json`);
      await fs.writeFile(temp, JSON.stringify(data));
      await fs.rename(temp, path.join(dir, 'current.json'));
      return { ok: true, revision, url: `${item.url}?adjustment=${revision}` };
    });
    jobs.set(item.id, task);
    try { return await task; } finally { if (jobs.get(item.id) === task) jobs.delete(item.id); }
  }
  async function revisionFile(item, revision) {
    if (!/^[a-f0-9-]{36}$/.test(revision || '')) throw fail(404, '调整版本不存在');
    // Revisions are public capabilities just like the original PDF, but only
    // while their owning record and original still exist.
    await fs.access(sourceFile(item));
    return path.join(directory(item.id), `${revision}.pdf`);
  }
  async function remove(id) {
    await jobs.get(id)?.catch(() => {});
    await fs.rm(directory(id), { recursive: true, force: true });
  }
  return { decorate, read, save, revisionFile, remove };
}
module.exports = { createCoursewareAdjustments };
