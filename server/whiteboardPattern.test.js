const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { startTestServer } = require('./testSupport');

// 1x1 PNG (valid minimal PNG)
const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('whiteboard PDF creation, patterned page insert, and replace-bg preserve annotations', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const headers = { Authorization: 'Bearer alice-test-token', 'Content-Type': 'application/json' };

  // 1. Create a 1-page whiteboard PDF with a background pattern
  const createRes = await fetch(`${server.base}/api/prep-board/to-pdf`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ pageCount: 1, blankPageDataUrl: TINY_PNG_DATA_URL, title: '数学坐标系白板' })
  });
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.ok, true);
  assert.equal(created.pageCount, 1);
  assert.deepEqual(created.item.insertedPages, [1]);

  // Add a stroke on page 1
  const annRes = await fetch(`${server.base}/api/courseware/${encodeURIComponent(created.item.id)}/annotations`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      actions: [
        {
          action: 'begin',
          strokeId: 's1',
          page: 1,
          color: '#D00000',
          width: 4,
          points: [{ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.4 }]
        },
        {
          action: 'end',
          strokeId: 's1',
          page: 1
        }
      ]
    })
  });
  assert.equal(annRes.status, 200);

  // 2. Replace page 1 background pattern in-place
  const replaceRes = await fetch(`${server.base}/api/courseware/${encodeURIComponent(created.item.id)}/pages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'replace-bg', page: 1, blankPageDataUrl: TINY_PNG_DATA_URL })
  });
  assert.equal(replaceRes.status, 200);
  const replaced = await replaceRes.json();
  assert.equal(replaced.pageCount, 1);
  assert.equal(replaced.targetPage, 1);

  // Verify stroke on page 1 is still intact
  const notes = await (await fetch(`${server.base}/api/courseware/${encodeURIComponent(created.item.id)}/annotations`, {
    headers: { Authorization: 'Bearer alice-test-token' }
  })).json();
  assert.equal(notes.strokes.length, 1);

  // 3. Insert page 2 with a background pattern
  const insertRes = await fetch(`${server.base}/api/courseware/${encodeURIComponent(created.item.id)}/pages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'insert', page: 1, blankPageDataUrl: TINY_PNG_DATA_URL })
  });
  assert.equal(insertRes.status, 200);
  const inserted = await insertRes.json();
  assert.equal(inserted.pageCount, 2);
  assert.equal(inserted.targetPage, 2);

  // Verify generated PDF is valid and has 2 pages
  const pdfRes = await fetch(new URL(inserted.item.url, server.base));
  assert.equal(pdfRes.status, 200);
  const pdf = await PDFDocument.load(Buffer.from(await pdfRes.arrayBuffer()));
  assert.equal(pdf.getPageCount(), 2);
});
