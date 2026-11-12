const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { startTestServer } = require('../server/testSupport');
function pdfFixture() {
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << >> >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << >> >>'];
 let data='%PDF-1.4\n', offsets=[0]; objects.forEach((s,i)=>{offsets.push(Buffer.byteLength(data));data+=`${i+1} 0 obj\n${s}\nendobj\n`});const pos=Buffer.byteLength(data); data+='xref\n0 5\n0000000000 65535 f \n'+offsets.slice(1).map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF`;return data;
}
(async () => {
  const server = await startTestServer({ withWeb: true });
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => { Element.prototype.requestFullscreen = async () => {}; });
    await page.route('**/tools-check.pdf', route => route.fulfill({ contentType: 'application/pdf', body: pdfFixture() }));
    await page.route('**/tools-check.pdf.metadata*', route => route.fulfill({ json: { videos: [{ index: 0, slide: 1, title: 'Video', url: 'test.mp4' }] } }));
    await page.goto(server.base + '/');
    await page.waitForFunction(() => !!state.roomCode);
    await page.evaluate(base => openCourseware({ url: base + '/tools-check.pdf', page: 1, title: 'Tools check' }), server.base);
    await page.waitForFunction(() => state.courseware?.displayedPage === 1);
    await page.locator('.embedded-launch').waitFor({ state: 'visible' });
    // 板擦档位必须真的改变擦除范围：画一条横线，再用不同大小的板擦竖着擦，
    // 量这条线中间行上透明缺口的宽度（旧版把比例写死 2%，三档量出来一样宽）。
    const erasedGap = size => page.evaluate((size) => {
      const saved = state.annotations.strokes;
      const canvas = elements.annotationCanvas;
      const ctx = canvas.getContext('2d');
      const ink = { color: '#ffffff', width: 9, points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }] };
      state.annotations.strokes = [ink];
      drawAnnotations(true);
      // 以横线本身的像素范围取样，不依赖视口与内容矩形的换算
      const all = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let minX = canvas.width;
      let maxX = -1;
      let minY = canvas.height;
      let maxY = -1;
      for (let y = 0; y < canvas.height; y += 1) {
        for (let x = 0; x < canvas.width; x += 1) {
          if (all[(y * canvas.width + x) * 4 + 3] > 32) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      const row = Math.round((minY + maxY) / 2);
      state.annotations.strokes = [ink, { isEraser: true, width: size, points: [{ x: 0.5, y: 0.35 }, { x: 0.5, y: 0.65 }] }];
      drawAnnotations(true);
      const data = ctx.getImageData(0, row, canvas.width, 1).data;
      let widest = 0;
      let run = 0;
      for (let x = minX + 1; x < maxX; x += 1) {
        if (data[x * 4 + 3] < 32) { run += 1; widest = Math.max(widest, run); } else { run = 0; }
      }
      state.annotations.strokes = saved;
      drawAnnotations(true);
      return widest;
    }, size);
    const gapSmall = await erasedGap(20);
    const gapLarge = await erasedGap(80);
    assert.ok(gapSmall > 0 && gapLarge > gapSmall * 3,
      `eraser size must change the erased area (20: ${gapSmall}px, 80: ${gapLarge}px)`);
    const positions = () => page.locator('#prevPageButton, #nextPageButton').evaluateAll(buttons => buttons.map(b => {
      const r = b.getBoundingClientRect(); return [r.x, r.y, r.width, r.height];
    }));
    for (const width of [1920, 1280, 1024, 800, 640]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => { showCoursewarePage(1); });
      await page.locator('.embedded-launch').waitFor({ state: 'visible' });
      const before = await positions();
      await page.evaluate(() => { showCoursewarePage(2); });
      await page.locator('.embedded-launch').waitFor({ state: 'hidden' });
      assert.deepEqual(await positions(), before, 'video visibility must not move navigation at ' + width);
      const fits = await page.locator('#annotationToolbar').evaluate(bar => {
        const r = bar.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && !bar.style.zoom;
      });
      assert.ok(fits, 'unscaled toolbar fits viewport at ' + width);
    }
    await page.setViewportSize({ width: 1920, height: 1080 });
    for (const board of [false, true]) {
      if (board) await page.evaluate(() => toggleBlackboard(true));
      const id = board ? 'blackboardEraserButton' : 'annotationEraserButton';
      const button = page.locator('#' + id);
      for (const [label, size] of [['大', 80], ['小', 20], ['中', 40]]) {
        await button.click();
        await page.locator('#' + id + 'SizeMenu').getByRole('button', { name: label + '号板擦', exact: true }).click();
        assert.deepEqual(await page.evaluate(board => {
          const s = board ? state.blackboard : state.annotations;
          return { tool: s.tool, size: s.eraserWidth };
        }, board), { tool: 'eraser', size });
        assert.equal(await button.getAttribute('aria-expanded'), 'false');
      // The size must reach the actual stroke, not only update the selector.
      await page.mouse.move(450, 300); await page.mouse.down();
      await page.mouse.move(550, 320); await page.mouse.up();
      assert.equal(await page.evaluate(board => {
        const strokes = board ? state.blackboard.pages[state.blackboard.currentPage].strokes : strokesForCurrentPage();
        return strokes.at(-1)?.width;
      }, board), size);

      }
      await button.click();
      await page.screenshot({ path: path.join(os.tmpdir(), board ? 'myclass-board-eraser.png' : 'myclass-courseware-eraser.png') });
      await page.keyboard.press('Escape');
      assert.equal(await button.getAttribute('aria-expanded'), 'false');
      const readNotes = () => page.evaluate(board => JSON.stringify(board
        ? state.blackboard.pages[state.blackboard.currentPage].strokes : strokesForCurrentPage()), board);
      const beforeClear = await readNotes();
      const clear = page.locator(board ? '#blackboardClearButton' : '#clearAnnotationButton');
      const undo = page.locator(board ? '#blackboardUndoButton' : '#undoAnnotationButton');
      await clear.click();
      assert.equal(await readNotes(), '[]');
      assert.ok(await undo.isEnabled());
      await undo.click();
      assert.equal(await readNotes(), beforeClear);
      if (!board) {
        await page.evaluate(() => handleTeacherAnnotation({ action: 'clear', page: currentCoursewarePage() }));
        assert.equal(await readNotes(), '[]');
        await undo.click();
        assert.equal(await readNotes(), beforeClear, 'web undo restores a phone clear');
        await clear.click();
        await page.evaluate(() => handleTeacherAnnotation({ action: 'undo', page: currentCoursewarePage() }));
        assert.equal(await readNotes(), beforeClear, 'phone undo restores a web clear');
      }
    }
    assert.equal(await page.locator('.annotation-tool-icon').count(), 6);
    for (const width of [1280, 800, 640]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok(await page.locator('.blackboard-toolbar').evaluate(bar => {
        const r = bar.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && !bar.style.zoom;
      }), 'blackboard toolbar fits at ' + width);
    }
    assert.deepEqual(errors, []);
    console.log('PASS: stable paging at five widths; both eraser menus, applied stroke widths, eraser sizes really change the erased area, icons and Escape dismissal');
  } finally { await browser?.close(); await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
