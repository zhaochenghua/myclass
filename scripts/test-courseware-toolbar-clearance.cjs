const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startTestServer } = require('../server/testSupport');

function slides() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>'];
  for (const height of [360, 900]) {
    const n = objects.length + 1;
    const content = `0.92 0.95 1 rg 0 0 640 ${height} re f\n0.1 0.3 0.7 rg 10 10 620 18 re f\n`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 640 ${height}] /Contents ${n + 1} 0 R >>`, `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`);
  }
  let data = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((o, i) => { offsets.push(Buffer.byteLength(data)); data += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(data);
  data += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
  return Buffer.from(data + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

(async () => {
  const server = process.env.MYCLASS_TEST_BASE_URL ? null : await startTestServer({ withWeb: true });
  const base = (process.env.MYCLASS_TEST_BASE_URL || server.base).replace(/\/$/, '');
  const output = path.join(require('node:os').tmpdir(), 'myclass-slide-clearance-proof');
  await fs.mkdir(output, { recursive: true });
  let browser, page;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => { Element.prototype.requestFullscreen = async () => {}; });
    await page.route('**/clearance-slides.pdf', route => route.fulfill({ contentType: 'application/pdf', body: slides() }));
    await page.route('**/clearance-slides.pdf.metadata*', route => route.fulfill({ json: {} }));
    await page.goto(base + '/');
    await page.waitForFunction(() => !!state.roomCode);
    await page.evaluate(url => openCourseware({ url, title: 'PPT 布局验证', page: 1 }), base + '/clearance-slides.pdf');
    const settle = async (n = 1) => {
      await page.waitForFunction(n => state.courseware?.displayedPage === n && !state.courseware.renderTask, n);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const layout = () => page.evaluate(() => ({
      canvas: elements.coursewareCanvas.getBoundingClientRect().toJSON(),
      toolbar: elements.annotationToolbar.getBoundingClientRect().toJSON(),
      viewport: elements.videoView.getBoundingClientRect().toJSON(),
      scale: state.imageView.scale
    }));
    await settle(); await page.locator('#screenEndButton').waitFor({ state: 'visible' }); await settle();
    let r = await layout();
    assert.equal(r.canvas.height, 720); assert.equal(r.canvas.top, 0, 'use the available 40px top gap');
    assert.equal(r.scale, 1, 'do not shrink the slide');
    await page.screenshot({ path: path.join(output, '01-expanded.png') });
    await page.locator('#annotationColors [data-color="#0057B8"]').click();
    await page.locator('#annotationModeMenu [data-mode="solid"]').click();
    await page.mouse.move(400, 300); await page.mouse.down(); await page.mouse.move(450, 330); await page.mouse.up();
    const ink = await page.evaluate(() => structuredClone(state.annotations.strokes[0]));
    assert.ok(Math.abs(ink.points[0].y - 300 / 720) < .002, 'ink must use the lifted content rectangle');
    await page.locator('#annotationToolbarCollapse').click(); await settle();
    r = await layout(); assert.equal(r.canvas.top, 40, 'collapsed toolbar restores centering');
    const pixel = await page.evaluate(() => {
      const p = sourcePointToCanvasPoint(state.annotations.strokes[0].points[0], { left: 0, top: 0 }, currentVideoContentRect(), currentFrameCrop());
      const c = elements.annotationCanvas, ratio = c.width / innerWidth;
      return { p, alpha: c.getContext('2d').getImageData(Math.round(p.x * ratio), Math.round(p.y * ratio), 1, 1).data[3], stroke: state.annotations.strokes[0] };
    });
    assert.ok(Math.abs(pixel.p.y - 340) < 1 && pixel.alpha > 0, 'existing ink must move with the slide');
    assert.deepEqual(pixel.stroke, ink, 'layout must not rewrite stored ink');
    await page.screenshot({ path: path.join(output, '02-collapsed.png') });
    await page.locator('#annotationToolbarCollapse').click(); await settle();
    assert.equal((await layout()).canvas.top, 0);
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.waitForFunction(() => state.courseware?.layout?.height === 860 || elements.coursewareCanvas.getBoundingClientRect().height === 720);
    await settle();
    r = await layout();
    assert.ok(r.canvas.top > 0 && r.canvas.top < 70, 'move only as far as needed when enough top gap exists');
    assert.ok(Math.abs(r.canvas.bottom - (r.toolbar.top - 8)) < 1, 'leave an 8px gap above toolbar');
    await page.setViewportSize({ width: 1280, height: 720 }); await settle();
    r = await layout(); assert.ok(Math.abs(r.canvas.top) < 1, 'no top gap: do not crop the slide');
    await page.evaluate(() => showCoursewarePage(2)); await settle(2);
    r = await layout(); assert.ok(Math.abs(r.canvas.top) < 1, 'tall document keeps its normal top alignment');
    assert.ok(r.canvas.height > r.viewport.height);
    assert.deepEqual(errors, []);
    console.log(`PASS ${base}: available letterbox space, partial/no gap, collapse/expand, resize, tall page, aligned ink; screenshots: ${output}`);
  } catch (e) {
    await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); throw e;
  } finally { await browser?.close(); await server?.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
