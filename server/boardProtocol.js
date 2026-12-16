// Board coordinates are normalized to a stable 1600 x 900 document, not a viewport.
const finite = (n, min, max) => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
function viewport(raw) {
  if (!raw || !finite(raw.x, -1e6, 1e6) || !finite(raw.y, -1e6, 1e6) || !finite(raw.zoom, .1, 8)) return null;
  return { x: raw.x, y: raw.y, zoom: raw.zoom };
}
function reference(raw) {
  if (!raw || typeof raw.id !== 'string' || raw.id.length > 80) return null;
  if (raw.visible === false) return { id: raw.id, visible: false };
  const result = { id: raw.id, visible: true };
  for (const [key, min, max] of [['x',0,1],['y',0,1],['w',.15,1],['h',.15,1],
    ['zoom',1,6],['rotation',0,270],['offsetX',-3,3],['offsetY',-3,3]]) {
    if (!finite(raw[key], min, max)) return null;
    result[key] = raw[key];
  }
  if (raw.data !== undefined) {
    if (typeof raw.data !== 'string' || raw.data.length > 1800000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(raw.data)) return null;
    result.data = raw.data;
  }
  return result;
}
function cleanBoardMessage(message) {
  const { type, action } = message;
  const out = { type, action };
  if (type === 'board.control') {
    if (action === 'request' || action === 'insert') return out;
    if (!Number.isInteger(message.page) || message.page < 0) return null;
    out.page = message.page;
    if (action === 'viewport') { out.viewport = viewport(message.viewport); return out.viewport ? out : null; }
    if (action === 'reference') { out.reference = reference(message.reference); return out.reference ? out : null; }
    return null;
  }
  if (type !== 'viewer.board.sync') return null;
  if (action === 'error') return { ...out, message: String(message.message || '').slice(0,160) };
  if (!Number.isInteger(message.page) || message.page < 0) return null;
  out.page = message.page;
  if (action === 'viewport') { out.viewport = viewport(message.viewport); return out.viewport ? out : null; }
  if (action === 'reference') { out.reference = reference(message.reference); return out.reference ? out : null; }
  if (!Number.isSafeInteger(message.batch) || message.batch < 0) return null;
  out.batch = message.batch;
  if (action === 'reset') return { ...out, keep: message.keep === true,
    acknowledged: (Array.isArray(message.acknowledged) ? message.acknowledged : [])
      .filter(id => typeof id === 'string' && id.length <= 80).slice(0,4096) };
  if (action === 'commit') return out;
  if (action !== 'ink' || typeof message.id !== 'string' || message.id.length > 80) return null;
  const points = message.points;
  if (!Array.isArray(points) || points.length > 512 || points.some(p => !finite(p?.x,-1e6,1e6) || !finite(p?.y,-1e6,1e6))) return null;
  return { ...out, id: message.id, start: message.start === true, live: message.live === true,
    color: /^#[0-9a-f]{6}$/i.test(message.color) ? message.color : '#D00000',
    width: finite(message.width,.00001,1) ? message.width : .006,
    isEraser: message.isEraser === true, squareEraser:message.squareEraser === true,
    mode: ['solid','calligraphy','dashed','dashdot','highlighter'].includes(message.mode) ? message.mode : 'solid',
    lineMode: message.lineMode === true,
    points: points.map(p => ({ x:p.x, y:p.y, t: finite(p.t,0,1e9) ? p.t : 0, p:finite(p.p,0,1) ? p.p : .5 })) };
}
module.exports = { cleanBoardMessage };
