const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startTestServer } = require('./testSupport');

test('prep annotations persist per courseware and prep whiteboard isolates per teacher', { timeout: 20000 }, async t => {
  const pdfId = 'preppdf001';
  const server = await startTestServer({
    seed: async ({ coursewareRoot }) => {
      await fs.mkdir(coursewareRoot, { recursive: true });
      await fs.writeFile(path.join(coursewareRoot, `${pdfId}.pdf`), '%PDF-1.4\n%%EOF\n');
      await fs.writeFile(path.join(coursewareRoot, 'index.json'), JSON.stringify([{
        id: pdfId,
        userId: 'alice',
        title: '高三物理',
        fileName: 'physics.pdf',
        size: 100,
        createdAt: new Date().toISOString(),
        url: `/myclass/public/courseware/${pdfId}.pdf`
      }]));
    }
  });
  t.after(() => server.close());

  const headers = (user) => ({
    Authorization: `Bearer ${user}-test-token`,
    'Content-Type': 'application/json'
  });

  // Unauthenticated and unauthorized access rejected
  assert.equal((await fetch(`${server.base}/api/courseware/${pdfId}/annotations`)).status, 401);
  assert.equal((await fetch(`${server.base}/api/courseware/${pdfId}/annotations`, { headers: headers('bob') })).status, 404);

  // Batch write stroke via HTTP prep endpoint and read back
  const write = await fetch(`${server.base}/api/courseware/${pdfId}/annotations`, {
    method: 'POST',
    headers: headers('alice'),
    body: JSON.stringify({
      actions: [
        { action: 'begin', page: 2, strokeId: 's1:1', color: '#D00000', width: 6, mode: 'solid', points: [{ x: 0.1, y: 0.2, t: 0, p: 0.6 }] },
        { action: 'points', page: 2, strokeId: 's1:1', points: [{ x: 0.4, y: 0.5, t: 20, p: 0.8 }] },
        { action: 'end', page: 2, strokeId: 's1:1' }
      ]
    })
  });
  assert.equal(write.status, 200);

  const read = await fetch(`${server.base}/api/courseware/${pdfId}/annotations`, { headers: headers('alice') });
  assert.equal(read.status, 200);
  const data = await read.json();
  assert.equal(data.strokes.length, 1);
  assert.equal(data.strokes[0].page, 2);
  assert.equal(data.strokes[0].color, '#D00000');
  assert.equal(data.strokes[0].points.length, 2);

  // Undo removes that page's last stroke
  const undo = await fetch(`${server.base}/api/courseware/${pdfId}/annotations`, {
    method: 'POST',
    headers: headers('alice'),
    body: JSON.stringify({ action: 'undo', page: 2 })
  });
  assert.equal(undo.status, 200);
  const afterUndo = await (await fetch(`${server.base}/api/courseware/${pdfId}/annotations`, { headers: headers('alice') })).json();
  assert.equal(afterUndo.strokes.length, 0);

  // Prep whiteboard saves strokes + images and isolates per teacher
  const sampleDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const putBoard = await fetch(`${server.base}/api/prep-board/annotations`, {
    method: 'PUT',
    headers: headers('alice'),
    body: JSON.stringify({
      strokes: [{
        id: 'wb-1',
        colorHex: '#0057B8',
        width: 4,
        mode: 'solid',
        points: [{ x: -0.25, y: 1.35, t: 0, p: 0.5 }, { x: 0.8, y: 0.9, t: 40, p: 0.7 }]
      }],
      images: [{
        id: 'img-1',
        x: 120,
        y: 80,
        w: 400,
        h: 300,
        dataUrl: sampleDataUrl
      }]
    })
  });
  assert.equal(putBoard.status, 200);
  const aliceBoard = await (await fetch(`${server.base}/api/prep-board/annotations`, { headers: headers('alice') })).json();
  assert.equal(aliceBoard.strokes.length, 1);
  assert.equal(aliceBoard.strokes[0].points[0].x, -0.25);
  assert.equal(aliceBoard.images.length, 1);
  assert.equal(aliceBoard.images[0].id, 'img-1');
  assert.equal(aliceBoard.images[0].dataUrl, sampleDataUrl);

  const bobBoard = await (await fetch(`${server.base}/api/prep-board/annotations`, { headers: headers('bob') })).json();
  assert.equal(bobBoard.strokes.length, 0);
  assert.equal(bobBoard.images.length, 0);

  // Courseware page overlay images save, load with annotations, and serve via public URL
  const putPageImg = await fetch(`${server.base}/api/courseware/${pdfId}/images`, {
    method: 'PUT',
    headers: headers('alice'),
    body: JSON.stringify({
      page: 2,
      images: [{ id: 'slide-img-1', x: 0.15, y: 0.2, w: 0.5, h: 0.35, dataUrl: sampleDataUrl }]
    })
  });
  assert.equal(putPageImg.status, 200);
  const putPageImgBody = await putPageImg.json();
  assert.equal(putPageImgBody.images.length, 1);
  assert.ok(putPageImgBody.images[0].url.includes(`/public/courseware/${pdfId}.img/`));

  const readWithImg = await (await fetch(`${server.base}/api/courseware/${pdfId}/annotations`, { headers: headers('alice') })).json();
  assert.equal(readWithImg.images.length, 1);
  assert.equal(readWithImg.images[0].page, 2);
  assert.equal(readWithImg.images[0].x, 0.15);

  const imgUrl = new URL(putPageImgBody.images[0].url, server.base).href;
  const imgResp = await fetch(imgUrl);
  assert.equal(imgResp.status, 200);
  assert.ok((await imgResp.arrayBuffer()).byteLength > 20);

  // Clearing page images removes file and clears metadata
  const clearPageImg = await fetch(`${server.base}/api/courseware/${pdfId}/images`, {
    method: 'PUT',
    headers: headers('alice'),
    body: JSON.stringify({ page: 2, images: [] })
  });
  assert.equal(clearPageImg.status, 200);
  const afterClearImg = await (await fetch(`${server.base}/api/courseware/${pdfId}/annotations`, { headers: headers('alice') })).json();
  assert.equal(afterClearImg.images, undefined);
});
