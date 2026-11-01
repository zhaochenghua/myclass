// Layout + real interaction in desktop Chromium and iPad-sized WebKit.
const { chromium, webkit, devices } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startTestServer } = require('../server/testSupport');

function samplePdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << >> >>'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += 'xref\n0 5\n0000000000 65535 f \n';
  pdf += offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
  return Buffer.from(pdf + `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

async function checkLayout(page, selector) {
  const issues = await page.locator(selector).evaluate(bar => {
    const issues = [];
    const bounds = bar.getBoundingClientRect();
    if (bounds.left < 0 || bounds.right > innerWidth || bounds.top < 0 || bounds.bottom > innerHeight) issues.push('toolbar outside viewport');
    if (bar.style.zoom) issues.push('toolbar is scaled');
    const buttons = [...bar.querySelectorAll('button')].filter(b => b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden');
    for (const button of buttons) {
      const r = button.getBoundingClientRect(), css = getComputedStyle(button);
      const label = button.id || button.getAttribute('aria-label') || button.textContent;
      if (r.width < 43.9 || r.height < 43.9) issues.push(`${label}: undersized ${r.width} x ${r.height}`);
      if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) issues.push(`${label}: outside viewport`);
      if (parseFloat(css.borderTopLeftRadius) < 10) issues.push(`${label}: square corners`);
      if (css.getPropertyValue('-webkit-appearance') !== 'none') issues.push(`${label}: native appearance`);
      if (button.matches('.annotation-color') && (Math.abs(r.width - r.height) > 0.1 || css.borderTopLeftRadius !== '50%')) issues.push(`${label}: swatch is not circular`);
      if (!button.disabled) {
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        if (!button.contains(hit)) issues.push(`${label}: covered by another control`);
      }
    }
    return issues;
  });
  assert.deepEqual(issues, [], selector);
}

async function checkMenus(page, prefix, tap) {
  await tap(page.locator(`#${prefix}EraserButton`));
  const menu = page.locator(`#${prefix}EraserButtonSizeMenu`);
  await menu.waitFor({ state: 'visible' });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const r = await menu.boundingBox();
  assert.ok(r.x >= 0 && r.x + r.width <= page.viewportSize().width, 'eraser menu stays on screen');
  await tap(menu.getByRole('button', { name: '大号板擦', exact: true }));
  assert.equal(await page.evaluate(prefix => (prefix === 'annotation' ? state.annotations : state.blackboard).eraserWidth, prefix), 80);
  await tap(page.locator(`#${prefix}Colors [data-color="#D00000"]`));
  const modes = page.locator(`#${prefix}ModeMenu`);
  await modes.waitFor({ state: 'visible' });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const m = await modes.boundingBox();
  assert.ok(m.x >= 0 && m.x + m.width <= page.viewportSize().width, 'pen mode menu stays on screen');
  await tap(modes.getByRole('button', { name: '虚线', exact: true }));
  assert.equal(await page.evaluate(prefix => (prefix === 'annotation' ? state.annotations : state.blackboard).mode, prefix), 'dashed');
  // Green opens its line styles first; a second tap opens the extra palette.
  await tap(page.locator(`#${prefix}MoreColorsButton`));
  await tap(page.locator(`#${prefix}MoreColorsButton`));
  const palette = page.locator(`#${prefix}MoreColorsMenu`);
  await palette.waitFor({ state: 'visible' });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const p = await palette.boundingBox();
  assert.ok(p.x >= 0 && p.x + p.width <= page.viewportSize().width, 'color palette stays on screen');
  await tap(palette.getByRole('button', { name: '紫色', exact: true }));
  await tap(modes.getByRole('button', { name: '实线', exact: true }));
  assert.equal(await page.evaluate(prefix => (prefix === 'annotation' ? state.annotations : state.blackboard).currentColor, prefix), '#7B2CBF');
}

(async () => {
  const server = await startTestServer({ withWeb: true });
  const output = process.env.TOOLBAR_TEST_OUTPUT || path.join(require('node:os').tmpdir(), 'myclass-toolbar-compat');
  await fs.mkdir(output, { recursive: true });
  try {
    for (const engine of ['chromium', 'webkit']) {
      const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ channel: 'msedge', headless: true }));
      let page;
      try {
        page = await browser.newPage(engine === 'webkit' ? { ...devices['iPad (gen 7)'] } : { viewport: { width: 1920, height: 1080 } });
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.addInitScript(() => {
          // Windows Playwright WebKit lacks WebRTC. Only bypass the capability
          // gate; these tests render real PDFs and UI, not a peer video stream.
          window.RTCPeerConnection ??= class {};
          Element.prototype.requestFullscreen = async () => {};
        });
        await page.route('**/toolbar-fit.pdf', r => r.fulfill({ contentType: 'application/pdf', body: samplePdf() }));
        await page.route('**/toolbar-fit.pdf.metadata*', r => r.fulfill({ json: { videos: [{ index: 0, slide: 1, title: 'Video', url: 'test.mp4' }] } }));
        await page.goto(server.base + '/');
        await page.waitForFunction(() => !!state.roomCode);
        await page.evaluate(base => openCourseware({ url: base + '/toolbar-fit.pdf', page: 1, title: 'Toolbar compatibility' }), server.base);
        await page.waitForFunction(() => state.courseware?.displayedPage === 1);
        const tap = locator => engine === 'webkit' ? locator.tap() : locator.click();
        const sizes = [[1920, 1080], [1366, 1024], [1180, 820], [1024, 768], [810, 1080], [768, 1024], [640, 900], [384, 768]];
        for (const [width, height] of sizes) {
          await page.setViewportSize({ width, height });
          await page.evaluate(() => showCoursewarePage(1));
          await page.locator('.embedded-launch').waitFor({ state: 'visible' });
          await page.locator('#screenEndButton').waitFor({ state: 'hidden' });
          await checkLayout(page, '#annotationToolbar');
          const before = await page.locator('#prevPageButton, #nextPageButton').evaluateAll(bs => bs.map(b => b.getBoundingClientRect().toJSON()));
          await tap(page.locator('#nextPageButton'));
          await page.waitForFunction(() => state.courseware?.displayedPage === 2);
          await page.locator('#screenEndButton').waitFor({ state: 'visible' });
          const after = await page.locator('#prevPageButton, #nextPageButton').evaluateAll(bs => bs.map(b => b.getBoundingClientRect().toJSON()));
          assert.deepEqual(after, before, `paging stays put at ${width}`);
          await checkLayout(page, '#annotationToolbar');
          await checkMenus(page, 'annotation', tap);
          await tap(page.locator('#annotationToolbarCollapse'));
          assert.equal(await page.locator('#annotationToolbar button:visible').count(), 1);
          await checkLayout(page, '#annotationToolbar');
          await tap(page.locator('#annotationToolbarCollapse'));
          await checkLayout(page, '#annotationToolbar');
          await page.screenshot({ path: path.join(output, `${engine}-${width}-courseware.png`), scale: 'css' });
          await tap(page.locator('#blackboardToggleButton'));
          await page.waitForFunction(() => document.getElementById('studentRollControls').parentElement.id === 'studentRollBlackboardSlot');
          await checkLayout(page, '.blackboard-toolbar');
          await checkMenus(page, 'blackboard', tap);
          await page.screenshot({ path: path.join(output, `${engine}-${width}-blackboard.png`), scale: 'css' });
          await tap(page.locator('#blackboardCloseButton'));
          await page.waitForFunction(() => document.getElementById('studentRollControls').parentElement.id === 'studentRollToolbarSlot');
        }
        // Leave the status/video timers running: layout must not jitter.
        await page.setViewportSize({ width: 810, height: 1080 });
        const samples = [];
        for (let i = 0; i < 12; i++) {
          samples.push(await page.locator('#annotationToolbar').boundingBox());
          await page.waitForTimeout(350);
        }
        samples.forEach(s => assert.deepEqual(s, samples[0], 'toolbar must not jitter'));
        await tap(page.locator('#screenEndButton'));
        await page.locator('#joinView').waitFor({ state: 'visible' });
        assert.deepEqual(errors, [], 'no page errors');
        console.log(`PASS ${engine}: eight viewport sizes; round 44px controls, stable paging, menus, collapse, blackboard and end presentation`);
      } catch (error) {
        await page?.screenshot({ path: path.join(output, `${engine}-failed.png`), scale: 'css' });
        throw error;
      } finally { await browser.close(); }
    }
    console.log(`Evidence: ${output}`);
  } finally { await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
