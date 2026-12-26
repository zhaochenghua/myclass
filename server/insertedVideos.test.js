const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { startTestServer } = require('./testSupport');

async function makePdfBytes(pages = 2) {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) pdf.addPage([640, 360]);
  return Buffer.from(await pdf.save());
}

test('manual video insertion attaches to PDF pages, exposes metadata, remaps on page edits, and supports deletion', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const authHeader = { Authorization: 'Bearer alice-test-token' };

  // 1. Upload a 2-page PDF courseware
  const pdfForm = new FormData();
  pdfForm.append('file', new Blob([await makePdfBytes(2)], { type: 'application/pdf' }), 'demo-lesson.pdf');
  const pdfRes = await fetch(`${server.base}/api/courseware`, { method: 'POST', headers: authHeader, body: pdfForm });
  assert.equal(pdfRes.status, 200);
  const pdfItem = await pdfRes.json();
  assert.ok(pdfItem.id);

  // Initially no videos in metadata
  const initMeta = await (await fetch(new URL(`${pdfItem.url}.metadata?embedded=1`, server.base))).json();
  assert.deepEqual(initMeta.videos, []);

  // 2. Upload a local micro-lesson video onto page 2
  const fakeMp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const vidForm = new FormData();
  vidForm.append('file', new Blob([fakeMp4], { type: 'video/mp4' }), '实验演示.mp4');
  vidForm.append('page', '2');
  vidForm.append('title', '气动夹爪实验微课');
  const insertRes = await fetch(`${server.base}/api/courseware/${encodeURIComponent(pdfItem.id)}/videos`, {
    method: 'POST',
    headers: authHeader,
    body: vidForm
  });
  assert.equal(insertRes.status, 200);
  const inserted = await insertRes.json();
  assert.equal(inserted.ok, true);
  assert.equal(inserted.video.slide, 2);
  assert.equal(inserted.video.title, '气动夹爪实验微课');
  assert.equal(inserted.video.source, 'inserted');
  assert.equal(inserted.videos.length, 1);

  // Verify public .metadata?embedded=1 exposes it for both preview and classroom playback
  const meta1 = await (await fetch(new URL(`${pdfItem.url}.metadata?embedded=1`, server.base))).json();
  assert.equal(meta1.videos.length, 1);
  assert.equal(meta1.videos[0].slide, 2);
  assert.equal(meta1.videos[0].title, '气动夹爪实验微课');

  // Verify video stream endpoint serves the exact bytes
  const streamRes = await fetch(new URL(meta1.videos[0].url, server.base));
  assert.equal(streamRes.status, 200);
  const streamed = Buffer.from(await streamRes.arrayBuffer());
  assert.deepEqual(streamed, fakeMp4);

  // 3. Upload a standalone video courseware and attach it to page 1 via sourceCoursewareId (zero re-upload)
  const libForm = new FormData();
  const fakeMp4B = Buffer.from('000000186674797069736f6d0000000069736f6d6d703431', 'hex');
  libForm.append('file', new Blob([fakeMp4B], { type: 'video/mp4' }), '已有微课.mp4');
  const libRes = await fetch(`${server.base}/api/courseware`, { method: 'POST', headers: authHeader, body: libForm });
  assert.equal(libRes.status, 200);
  const libVideo = await libRes.json();

  const attachRes = await fetch(`${server.base}/api/courseware/${encodeURIComponent(pdfItem.id)}/videos`, {
    method: 'POST',
    headers: { ...authHeader, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceCoursewareId: libVideo.id, page: 1, title: '课前导入微课' })
  });
  assert.equal(attachRes.status, 200);
  const attached = await attachRes.json();
  assert.equal(attached.videos.length, 2);
  assert.equal(attached.video.slide, 1);
  assert.equal(attached.video.title, '课前导入微课');

  // 4. Insert a blank page after page 1 -> page 2 video must shift to slide 3, page 1 video stays on slide 1
  const pageRes = await fetch(`${server.base}/api/courseware/${encodeURIComponent(pdfItem.id)}/pages`, {
    method: 'POST',
    headers: { ...authHeader, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'insert', page: 1 })
  });
  assert.equal(pageRes.status, 200);

  const afterInsert = await (await fetch(`${server.base}/api/courseware/${encodeURIComponent(pdfItem.id)}/videos`, {
    headers: authHeader
  })).json();
  const byId = new Map(afterInsert.videos.map(v => [v.id, v]));
  assert.equal(byId.get(inserted.video.id).slide, 3);
  assert.equal(byId.get(attached.video.id).slide, 1);

  // 5. Delete the first inserted video and verify only the remaining one stays
  const delRes = await fetch(`${server.base}/api/courseware/${encodeURIComponent(pdfItem.id)}/videos/${encodeURIComponent(inserted.video.id)}`, {
    method: 'DELETE',
    headers: authHeader
  });
  assert.equal(delRes.status, 200);
  const afterDel = await delRes.json();
  assert.equal(afterDel.videos.length, 1);
  assert.equal(afterDel.videos[0].id, attached.video.id);
});
