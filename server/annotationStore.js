const fs = require('node:fs/promises');
const path = require('node:path');
const { PresentationState } = require('./presentationState');

// Append-only journal: a stroke update writes only its new points. Each append
// is synced before acknowledgement; closing a lesson never removes its journal.
class AnnotationStore {
  constructor(root) { this.root = root; this.cache = new Map(); this.pageCountCache = new Map(); }
  file(id) { return path.join(this.root, `${id}.jsonl`); }
  async existingIds() {
    const meta = await this.existingMeta();
    return meta.strokeIds;
  }
  async existingMeta() {
    try {
      const names = await fs.readdir(this.root);
      const strokeIds = new Set();
      const imageIds = new Set();
      const strokeMtime = new Map();
      const imageMtime = new Map();
      await Promise.all(names.map(async name => {
        const isStroke = name.endsWith('.jsonl');
        const isImages = name.endsWith('.images.json');
        if (!isStroke && !isImages) return;
        const id = isStroke ? name.slice(0, -6) : name.slice(0, -12);
        if (!id) return;
        let mtime = 0;
        try {
          const stat = await fs.stat(path.join(this.root, name));
          mtime = Math.round(stat.mtimeMs || 0);
        } catch {
          return;
        }
        if (isStroke) {
          strokeIds.add(id);
          strokeMtime.set(id, mtime);
        } else {
          imageIds.add(id);
          imageMtime.set(id, mtime);
        }
      }));
      return { strokeIds, imageIds, strokeMtime, imageMtime };
    } catch (error) {
      if (error.code === 'ENOENT') {
        return { strokeIds: new Set(), imageIds: new Set(), strokeMtime: new Map(), imageMtime: new Map() };
      }
      throw error;
    }
  }
  async annotatedPageCount(id) {
    if (this.pageCountCache.has(id)) return this.pageCountCache.get(id);
    const notes = await this.load(id);
    const pages = new Set();
    for (const stroke of notes.strokes) pages.add(Number(stroke.page) || 1);
    for (const stroke of notes.active.values()) pages.add(Number(stroke.page) || 1);
    const count = pages.size;
    this.pageCountCache.set(id, count);
    if (this.pageCountCache.size > 256) this.pageCountCache.delete(this.pageCountCache.keys().next().value);
    return count;
  }
  async load(id) {
    if (this.cache.has(id)) return this.cache.get(id);
    const notes = new PresentationState({ maxPoints: Infinity });
    notes.apply({ type: 'courseware.open', url: id, page: 1 });
    let raw = '';
    try { raw = await fs.readFile(this.file(id), 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    // A power loss can leave one incomplete final record. Keep all committed
    // records and remove only that tail before the next append.
    const end = raw.lastIndexOf('\n') + 1;
    if (end !== raw.length) await fs.truncate(this.file(id), Buffer.byteLength(raw.slice(0, end)));
    for (const line of raw.slice(0, end).split('\n')) {
      if (!line) continue;
      const { message, role } = JSON.parse(line);
      notes.apply(message, role);
    }
    this.cache.set(id, notes);
    // Bound cached documents, never their saved strokes.
    if (this.cache.size > 16) this.cache.delete(this.cache.keys().next().value);
    return notes;
  }
  async apply(id, message, role) {
    const notes = await this.load(id);
    await fs.mkdir(this.root, { recursive: true });
    const file = await fs.open(this.file(id), 'a', 0o600);
    try { await file.writeFile(JSON.stringify({ message, role }) + '\n'); await file.sync(); }
    catch (error) { this.cache.delete(id); throw error; }
    finally { await file.close(); }
    notes.apply(message, role);
    this.pageCountCache.delete(id);
    return notes;
  }
  async remove(id) { this.cache.delete(id); this.pageCountCache.delete(id); await fs.rm(this.file(id), { force: true }); }
  async remapPages(id, mapper) {
    const notes = await this.load(id);
    const all = [...notes.strokes, ...notes.active.values()];
    if (!all.length) return;
    const lines = [];
    let seq = 0;
    for (const s of all) {
      const nextPage = mapper(Number(s.page) || 1);
      if (!Number.isInteger(nextPage) || nextPage < 1) continue;
      const strokeId = String(s.strokeId || s.key || `r${++seq}`).slice(0, 160);
      const pts = Array.isArray(s.points) ? s.points : [];
      if (!pts.length) continue;
      const begin = {
        type: 'courseware.annotation',
        action: 'begin',
        page: nextPage,
        strokeId,
        color: s.color || s.colorHex || '#D00000',
        width: Number(s.width) || 4,
        isEraser: s.isEraser === true,
        lineMode: s.lineMode === true,
        mode: s.mode || 'solid',
        points: pts
      };
      const end = { type: 'courseware.annotation', action: 'end', page: nextPage, strokeId };
      lines.push(JSON.stringify({ message: begin, role: 'teacher' }));
      lines.push(JSON.stringify({ message: end, role: 'teacher' }));
    }
    this.cache.delete(id);
    this.pageCountCache.delete(id);
    if (!lines.length) {
      await fs.rm(this.file(id), { force: true });
      return;
    }
    await fs.mkdir(this.root, { recursive: true });
    const target = this.file(id);
    const tmp = `${target}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    await fs.writeFile(tmp, lines.join('\n') + '\n', { mode: 0o600 });
    await fs.rename(tmp, target);
  }
}

function normalizeAnnotation(message, page) {
  if (!['begin', 'points', 'straight', 'end', 'clear', 'undo'].includes(message.action)) throw new Error('无效笔迹动作');
  const result = { type: 'courseware.annotation', action: message.action,
    page: Number(message.page) || page || 1 };
  if (!Number.isInteger(result.page) || result.page < 1 || result.page > 100000) throw new Error('无效笔迹页码');
  if (['begin', 'points', 'straight', 'end'].includes(message.action)) {
    if (typeof message.strokeId !== 'string' || message.strokeId.length > 160 || !message.strokeId) throw new Error('无效笔迹编号');
    result.strokeId = message.strokeId;
  }
  if (['begin', 'points', 'straight'].includes(message.action)) {
    if (!Array.isArray(message.points) || message.points.length > 10000 ||
        message.points.some(p => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) throw new Error('无效笔迹坐标');
    // t 是相对笔画起点的毫秒数、p 是手写笔压力（0~1），都只影响线宽曲线；
    // 旧端不带这两个字段时保持缺省，各端会退化成等宽或用速度模拟，不影响笔迹同步。
    result.points = message.points.map(p => {
      const point = { x: Math.max(0, Math.min(1, p.x)), y: Math.max(0, Math.min(1, p.y)) };
      const t = Number(p.t);
      if (Number.isFinite(t) && t >= 0) point.t = Math.min(600000, Math.round(t));
      const pressure = Number(p.p);
      if (Number.isFinite(pressure) && pressure >= 0) point.p = Math.max(0, Math.min(1, pressure));
      return point;
    });
  }
  if (message.action === 'begin') {
    result.color = /^#[\da-f]{6}$/i.test(message.color || message.colorHex) ? (message.color || message.colorHex) : '#ff4d6d';
    result.width = Math.max(1, Math.min(200, Number(message.width) || 4));
    result.isEraser = message.isEraser === true;
    result.lineMode = message.lineMode === true;
    result.mode = ['solid', 'calligraphy', 'dashed', 'dashdot', 'highlighter'].includes(message.mode) ? message.mode : 'solid';
  }
  if (message.action === 'straight') result.lineMode = message.lineMode !== false;
  return result;
}
module.exports = { AnnotationStore, normalizeAnnotation };
