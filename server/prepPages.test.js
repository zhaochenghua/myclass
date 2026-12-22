const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { startTestServer } = require('./testSupport');

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;
const TINY_JPG_BASE64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
const TINY_JPG_DATA_URL = `data:image/jpeg;base64,${TINY_JPG_BASE64}`;

test('insert and delete pages work for PDF, single image, and prep whiteboard while shifting annotations and images', { timeout: 25000 }, async t => {
  const pdfId = 'pagespdf001';
  const imgId = 'pagesimg002';

  const makeTwoPagePdf = async () => {
    const doc = await PDFDocument.create();
    doc.addPage([800, 600]);
    doc.addPage([800, 600]);
    return Buffer.from(await doc.save());
  };

  const server = await startTestServer({
    seed: async ({ coursewareRoot }) => {
      await fs.mkdir(coursewareRoot, { recursive: true });
      await fs.writeFile(path.join(coursewareRoot, `${pdfId}.pdf`), await makeTwoPagePdf());
      await fs.writeFile(path.join(coursewareRoot, `${imgId}.png`), Buffer.from(TINY_PNG_BASE64, 'base64'));
      await fs.writeFile(path.join(coursewareRoot, 'index.json'), JSON.stringify([
        {
          id: pdfId,
          userId: 'alice',
          title: '数学复习',
          fileName: 'math.pdf',
          size: 500,
          createdAt: new Date().toISOString(),
          url: `/myclass/public/courseware/${pdfId}.pdf`,
          originalUrl: `/myclass/public/courseware/${pdfId}.pdf`
        },
        {
          id: imgId,
          userId: 'alice',
          title: '例题截图',
          fileName: 'question.png',
          size: 100,
          createdAt: new Date().toISOString(),
          url: `/myclass/public/courseware/${imgId}.png`,
          imageUrl: `/myclass/public/courseware/${imgId}.png`
        }
      ]));
    }
  });
  t.after(() => server.close());

  const headers = (user) => ({
    Authorization: `Bearer ${user}-test-token`,
    'Content-Type': 'application/json'
  });

  // 1. Seed strokes on page 1 and page 2, plus an inserted image on page 2 of PDF
  await fetch(`${server.base}/api/courseware/${pdfId}/annotations`, {
    method: 'POST',
    headers: headers('alice'),
    body: JSON.stringify({
      actions: [
        { action: 'begin', page: 1, strokeId: 'p1:1', color: '#D00000', width: 4, mode: 'solid', points: [{ x: 0.1, y: 0.1 }] },
        { action: 'end', page: 1, strokeId: 'p1:1' },
        { action: 'begin', page: 2, strokeId: 'p2:1', color: '#0057B8', width: 4, mode: 'solid', points: [{ x: 0.5, y: 0.5 }] },
        { action: 'end', page: 2, strokeId: 'p2:1' }
      ]
    })
  });
  await fetch(`${server.base}/api/courseware/${pdfId}/images`, {
    method: 'PUT',
    headers: headers('alice'),
    body: JSON.stringify({
      page: 2,
      images: [{ id: 'p2-img', x: 0.2, y: 0.2, w: 0.4, h: 0.3, dataUrl: TINY_PNG_DATA_URL }]
    })
  });

  // Non-owner cannot modify pages
  const forbidden = await fetch(`${server.base}/api/courseware/${pdfId}/pages`, {
    method: 'POST',
    headers: headers('bob'),
    body: JSON.stringify({ action: 'insert', page: 1 })
  });
  assert.equal(forbidden.status, 403);

  // Insert blank page after page 1 -> 3-page PDF, old page 2 strokes & images shift to page 3
  const insResp = await fetch(`${server.base}/api/courseware/${pdfId}/pages`, {
    method: 'POST',
    headers: headers('alice'),
    body: JSON.stringify({ action: 'insert', page: 1 })
  });
  assert.equal(insResp.status, 200);
  const insData = await insResp.json();
  assert.equal(insData.pageCount, 3);
  assert.equal(insData.targetPage, 2);

  const loaded3 = await PDFDocument.load(await (await fetch(new URL(insData.item.url, server.base))).arrayBuffer());
  assert.equal(loaded3.getPageCount(), 3);
  assert.equal(loaded3.getPage(1).getWidth(), 800);
  assert.equal(loaded3.getPage(1).getHeight(), 600);

  const afterInsert = await (await fetch(`${server.base}/api/courseware/${pdfId}/annotations`, { headers: headers('alice') })).json();
  assert.deepEqual(afterInsert.strokes.map(s => s.page).sort(), [1, 3]);
  assert.equal(afterInsert.images.length, 1);
  assert.equal(afterInsert.images[0].page, 3);

  // Delete newly inserted blank page 2 -> back to 2 pages, page 3 data shifts back to page 2
  const delResp = await fetch(`${server.base}/api/courseware/${pdfId}/pages`, {
    method: 'POST',
    headers: headers('alice'),
    body: JSON.stringify({ action: 'delete', page: 2 })
  });
  assert.equal(delResp.status, 200);
  const delData = await delResp.json();
  assert.equal(delData.pageCount, 2);
  assert.equal(delData.targetPage, 2);

  const afterDel = await (await fetch(`${server.base}/api/courseware/${pdfId}/annotations`, { headers: headers('alice') })).json();
  assert.deepEqual(afterDel.strokes.map(s => s.page).sort(), [1, 2]);
  assert.equal(afterDel.images[0].page, 2);

  // Delete down to 1 page, then last page cannot be deleted
  assert.equal((await fetch(`${server.base}/api/courseware/${pdfId}/pages`, {
    method: 'POST',
    headers: headers('alice'),
    body: JSON.stringify({ action: 'delete', page: 2 })
  })).status, 200);
  assert.equal((await fetch(`${server.base}/api/courseware/${pdfId}/pages`, {
    method: 'POST',
    headers: headers('alice'),
    body: JSON.stringify({ action: 'delete', page: 1 })
  })).status, 400);

  // 2. Single image courseware -> insert page -> 2-page PDF keeping page 1 strokes
  await fetch(`${server.base}/api/courseware/${imgId}/annotations`, {
    method: 'POST',
    headers: headers('alice'),
    body: JSON.stringify({
      actions: [
        { action: 'begin', page: 1, strokeId: 'img:1', color: '#00843D', width: 4, mode: 'solid', points: [{ x: 0.3, y: 0.3 }] },
        { action: 'end', page: 1, strokeId: 'img:1' }
      ]
    })
  });
  const imgInsResp = await fetch(`${server.base}/api/courseware/${imgId}/pages`, {
    method: 'POST',
    headers: headers('alice'),
    body: JSON.stringify({ action: 'insert', page: 1 })
  });
  assert.equal(imgInsResp.status, 200);
  const imgInsData = await imgInsResp.json();
  assert.equal(imgInsData.converted, true);
  assert.equal(imgInsData.pageCount, 2);
  assert.equal(imgInsData.targetPage, 2);
  assert.ok(imgInsData.item.url.endsWith('.pdf'));

  const convertedPdf = await PDFDocument.load(await (await fetch(new URL(imgInsData.item.url, server.base))).arrayBuffer());
  assert.equal(convertedPdf.getPageCount(), 2);
  const imgNotes = await (await fetch(`${server.base}/api/courseware/${imgId}/annotations`, { headers: headers('alice') })).json();
  assert.equal(imgNotes.strokes.length, 1);
  assert.equal(imgNotes.strokes[0].page, 1);

  // 3. Standalone prep whiteboard -> insert page with small JPEG (tests pooled Buffer byteOffset) -> 2-page PDF
  const wbResp = await fetch(`${server.base}/api/prep-board/to-pdf`, {
    method: 'POST',
    headers: headers('alice'),
    body: JSON.stringify({ title: '几何板书', firstPageDataUrl: TINY_JPG_DATA_URL })
  });
  assert.equal(wbResp.status, 200);
  const wbData = await wbResp.json();
  assert.equal(wbData.pageCount, 2);
  assert.equal(wbData.targetPage, 2);
  assert.equal(wbData.item.title, '几何板书');
  assert.ok(wbData.item.url.endsWith('.pdf'));

  const wbPdf = await PDFDocument.load(await (await fetch(new URL(wbData.item.url, server.base))).arrayBuffer());
  assert.equal(wbPdf.getPageCount(), 2);
});

test('annotated PDF export keeps annotated pages, inserted pages, and final animation frames while dropping unannotated intermediate steps', { timeout: 25000 }, async t => {
  const animId = 'animexport01';
  const makeAnimatedPdf = async () => {
    const doc = await PDFDocument.create();
    // Give each page a unique width so we can assert exact kept pages
    for (let i = 1; i <= 6; i += 1) doc.addPage([700 + i, 500]);
    return Buffer.from(await doc.save());
  };

  const server = await startTestServer({
    seed: async ({ coursewareRoot }) => {
      await fs.mkdir(coursewareRoot, { recursive: true });
      await fs.writeFile(path.join(coursewareRoot, `${animId}.pdf`), await makeAnimatedPdf());
      await fs.writeFile(path.join(coursewareRoot, 'index.json'), JSON.stringify([{
        id: animId,
        userId: 'alice',
        title: '动画课件',
        fileName: 'slides.pptx',
        size: 1000,
        createdAt: new Date().toISOString(),
        url: `/myclass/public/courseware/${animId}.pdf`,
        originalUrl: `/myclass/public/courseware/${animId}.pptx`,
        conversion: {
          slideCount: 3,
          statePages: [1, 1, 1, 2, 2, 3]
        }
      }]));
    }
  });
  t.after(() => server.close());

  const headers = {
    Authorization: 'Bearer alice-test-token',
    'Content-Type': 'application/json'
  };

  // Annotate intermediate page 2 (slide 1 step 2), leave intermediate page 1 unannotated
  await fetch(`${server.base}/api/courseware/${animId}/annotations`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      actions: [
        { action: 'begin', page: 2, strokeId: 'a:1', color: '#D00000', width: 4, mode: 'solid', points: [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.4 }] },
        { action: 'end', page: 2, strokeId: 'a:1' }
      ]
    })
  });
  // Insert overlay image on intermediate page 4 (slide 2 step 1)
  await fetch(`${server.base}/api/courseware/${animId}/images`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      page: 4,
      images: [{ id: 'ov-1', x: 0.1, y: 0.1, w: 0.4, h: 0.4, dataUrl: TINY_JPG_DATA_URL }]
    })
  });
  // Insert a blank page after page 3 (becomes page 4 with width 703; old 4/5/6 become 5/6/7)
  const ins = await fetch(`${server.base}/api/courseware/${animId}/pages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'insert', page: 3 })
  });
  assert.equal(ins.status, 200);

  // Export with transparent ink PNG overlay for page 2
  const exp = await fetch(`${server.base}/api/courseware/${animId}/export`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ overlays: { '2': TINY_PNG_DATA_URL } })
  });
  assert.equal(exp.status, 200);
  assert.equal(exp.headers.get('content-type'), 'application/pdf');
  assert.equal(exp.headers.get('x-source-pages'), '7');
  assert.equal(exp.headers.get('x-export-pages'), '6');

  const outPdf = await PDFDocument.load(await exp.arrayBuffer());
  assert.equal(outPdf.getPageCount(), 6);
  // Page 1 (width 701, unannotated intermediate step) must be omitted!
  const widths = Array.from({ length: outPdf.getPageCount() }, (_, i) => outPdf.getPage(i).getWidth());
  assert.deepEqual(widths, [702, 703, 703, 704, 705, 706]);
});
