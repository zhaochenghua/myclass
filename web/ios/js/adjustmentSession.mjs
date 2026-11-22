import { openPdfDocument, destroyPdfDocument, renderPdfPage } from './pdfview.js?v=20261107-legacyworker';
import { openSlideAdjustment } from './slideAdjustment.mjs?v=20261122-display';

// Both iOS and Android use this editor and the same authenticated save path.
// Authentication stays in memory; it is never included in a URL or local draft.
export async function startSavedAdjustment({ root, item, entry, session, onClose, onSaved, getRect, getPoint }) {
  if (!session?.token || !item.id) throw Error('请先登录并上传课件');
  const endpoint = `${session.apiBase}/courseware/${encodeURIComponent(item.id)}/adjustments`;
  const headers = { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' };
  const response = await fetch(endpoint, { headers, cache: 'no-store' });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || '读取调整失败');
  if (!data.editable) throw Error('只能调整自己上传的课件');
  const source = new URL(data.sourceUrl, location.href);
  const pdf = await openPdfDocument(source.href);
  let revision = data.revision;
  try { return openSlideAdjustment({ root, pdf, entry, item, renderPdfPage, getRect, getPoint,
    onClose: () => { destroyPdfDocument(pdf); onClose?.(); },
    persistence: { saved: data.slides[entry.slide], save: async body => {
      const result = await fetch(endpoint, { method: 'PUT', headers,
        body: JSON.stringify({ ...body, revision, sourceVersion: data.sourceVersion }) });
      const saved = await result.json();
      if (!result.ok) throw Error(saved.error || `HTTP ${result.status}`);
      revision = saved.revision;
      onSaved?.(saved);
    } }
  }); } catch (error) { await destroyPdfDocument(pdf); throw error; }
}
