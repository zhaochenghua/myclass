// Chromium adjusts touch targets near buttons. The reported coordinates and
// event.target can disagree; calibration must still activate the intended tool.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = process.env.MYCLASS_TEST_BASE_URL ? null : await startTestServer({ withWeb: true });
  const base = (process.env.MYCLASS_TEST_BASE_URL || server.base).replace(/\/$/, '');
  const output = path.join(require('node:os').tmpdir(), 'myclass-calibration-edge-proof');
  await fs.mkdir(output, { recursive: true });
  const profile = { version: 1, width: 1280, height: 800, fullscreen: true, matrix: [1, 0, 0, 0, 1, -26 / 800] };
  let browser, page;
  const errors = [];
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    for (const prefix of ['annotation', 'blackboard']) {
      page = await browser.newPage({ viewport: { width: 1280, height: 800 }, hasTouch: true });
      page.on('pageerror', e => errors.push(e.message));
      await page.addInitScript(() => { Element.prototype.requestFullscreen = async () => {}; });
      // Only the test browser sees this fixture; no production class is read or written.
      await page.route('**/api/classes/edge-test/touch-calibration', route => route.fulfill({ json: { profile, revision: 1 } }));
      await page.goto(`${base}/`);
      await page.waitForFunction(() => !!state.roomCode);
      await page.evaluate(() => TouchCalibration.setContext({ token: 'edge-test', classId: 'edge-test', name: '触控边缘测试' }));
      await page.waitForFunction(() => !document.getElementById('touchCalibrationStart').disabled);
      await page.evaluate(bb => bb ? toggleBlackboard(true) : showVideoView(), prefix === 'blackboard');
      if (prefix === 'annotation') await page.locator('#screenEndButton').waitFor({ state: 'visible' });
      await page.evaluate(() => {
        window.edgeTouches = [];
        window.addEventListener('pointerdown', e => {
          if (!e.isTrusted) return;
          const target = e.target.closest('button');
          const geometric = document.elementFromPoint(e.clientX, e.clientY)?.closest('button');
          edgeTouches.push({ adjusted: !!target && target !== geometric });
        }, true);
        window.edgeClicks = 0;
        for (const toolbar of document.querySelectorAll('#annotationToolbar, .blackboard-toolbar')) {
          toolbar.addEventListener('click', () => { edgeClicks++; }, true);
        }
      });
      const center = async selector => {
        await page.evaluate(() => new Promise(requestAnimationFrame));
        const box = await page.locator(selector).boundingBox();
        assert.ok(box, selector);
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      };
      const tap = async selector => {
        const p = await center(selector);
        const raw = { x: p.x, y: p.y + 26 };
        assert.equal(await page.evaluate(({ selector, raw }) => !!document.elementFromPoint(raw.x, raw.y)?.closest(selector), { selector, raw }), false);
        await page.touchscreen.tap(raw.x, raw.y);
        assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false, 'nearby touch must go to the corrected tool, not ask about a direct hit');
      };
      const stateFor = () => page.evaluate(bb => {
        const s = bb ? state.blackboard : state.annotations;
        return { tool: s.tool, color: s.currentColor, line: s.lineMode };
      }, prefix === 'blackboard');
      const before = await stateFor();
      await tap(`#${prefix}LineToggle`);
      assert.equal((await stateFor()).line, !before.line, 'corrected line tap must activate exactly once');
      await tap(`#${prefix}EraserButton`);
      assert.equal((await stateFor()).tool, 'eraser');
      await tap(`#${prefix}Colors [data-color="#0057B8"]`);
      assert.equal((await stateFor()).color, '#0057B8');
      await tap(`#${prefix}ToolbarCollapse`);
      assert.equal(await page.locator(`#${prefix}ToolbarCollapse`).getAttribute('aria-expanded'), 'false');
      assert.equal(await page.evaluate(() => edgeClicks), 4, 'one action per tap, with no leaked native click');
      assert.ok(await page.evaluate(() => edgeTouches.some(t => t.adjusted)), 'must exercise actual browser touch adjustment');
      // True direct hits still offer both policies, including after expanding.
      await tap(`#${prefix}ToolbarCollapse`);
      const eraser = await center(`#${prefix}EraserButton`);
      await page.touchscreen.tap(eraser.x, eraser.y);
      await page.locator('#touchCalibrationChoice').waitFor({ state: 'visible' });
      const keep = await center('#touchCalibrationKeepOffset');
      await page.touchscreen.tap(keep.x, keep.y + 26);
      assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false);
      await tap(`#${prefix}EraserButton`);
      assert.equal((await stateFor()).tool, 'eraser');
      await page.screenshot({ path: path.join(output, `${prefix}-passed.png`) });
      await page.close();
    }
    assert.deepEqual(errors, []);
    console.log(`PASS: ${base}; real touch adjustment, calibrated tools, exactly-once clicks, collapse/expand, direct-hit choice; screenshots: ${output}`);
  } catch (error) {
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    throw error;
  } finally { await browser?.close(); await server?.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
