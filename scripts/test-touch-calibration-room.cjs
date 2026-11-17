// A classroom touch rig: mouse/pen/touch jitter, calibrated dialog selection,
// and drawing next to and beneath the collapsed toolbar. Optional live-page QA
// intercepts only a fixture GET and never writes a real class or calibration.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = process.env.MYCLASS_TEST_BASE_URL ? null : await startTestServer({ withWeb: true });
  const base = (process.env.MYCLASS_TEST_BASE_URL || server.base).replace(/\/$/, '');
  const output = path.join(require('node:os').tmpdir(), 'myclass-calibration-room-proof');
  await fs.mkdir(output, { recursive: true });
  const profile = { version: 1, width: 1280, height: 800, fullscreen: true, matrix: [1, 0, -80 / 1280, 0, 1, 0] };
  let browser, page;
  const errors = [];
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    for (const prefix of ['annotation', 'blackboard']) {
      for (const input of ['mouse', 'pen', 'touch']) {
        for (const choice of ['keep', 'disable']) {
          page = await browser.newPage({ viewport: { width: 1280, height: 800 }, hasTouch: true });
          page.on('pageerror', e => errors.push(e.message));
          await page.addInitScript(() => { Element.prototype.requestFullscreen = async () => {}; });
          await page.route('**/api/classes/room-test/touch-calibration', route => route.fulfill({ json: { profile, revision: 1 } }));
          await page.goto(`${base}/`);
          await page.waitForFunction(() => !!state.roomCode);
          await page.evaluate(() => TouchCalibration.setContext({ token: 'room-test', classId: 'room-test', name: '模拟偏移教室' }));
          await page.waitForFunction(() => !document.getElementById('touchCalibrationStart').disabled);
          await page.evaluate(bb => bb ? toggleBlackboard(true) : showVideoView(), prefix === 'blackboard');
          if (prefix === 'annotation') await page.locator('#screenEndButton').waitFor({ state: 'visible' });
          const cdp = await page.context().newCDPSession(page);
          const stroke = async points => {
            if (input === 'touch') {
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...points[0], radiusX: 4, radiusY: 4 }] });
              for (const p of points.slice(1)) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...p, radiusX: 4, radiusY: 4 }] });
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            } else {
              await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...points[0], button: 'left', buttons: 1, clickCount: 1, pointerType: input });
              for (const p of points.slice(1)) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p, button: 'left', buttons: 1, pointerType: input });
              await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...points.at(-1), button: 'left', buttons: 0, clickCount: 1, pointerType: input });
            }
          };
          const center = async selector => {
            await page.evaluate(() => new Promise(requestAnimationFrame));
            const b = await page.locator(selector).boundingBox();
            assert.ok(b, selector);
            return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
          };
          await stroke([await center(`#${prefix}EraserButton`)]);
          await page.locator('#touchCalibrationChoice').waitFor({ state: 'visible' });
          const decision = await center(choice === 'keep' ? '#touchCalibrationKeepOffset' : '#touchCalibrationDisableOffset');
          const start = { x: decision.x + (choice === 'keep' ? 80 : 0), y: decision.y };
          // A deliberate drag must still be rejected even when it returns to the button.
          await stroke([start, { x: start.x + 40, y: start.y }, start]);
          assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), true, 'drag must not select either policy');
          if (input === 'touch') {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
            assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), true, 'canceled touch must not select a policy');
          }
          // A 16px tremor stays inside the 112px button, but exceeded the old 12px cutoff.
          await stroke([start, { x: start.x + 8, y: start.y }, { x: start.x + 16, y: start.y }]);
          assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false, `${prefix}/${input}/${choice}: a light finger or pen tremor must not discard the choice`);
          const offset = choice === 'keep' ? 80 : 0;
          const clickTool = async selector => {
            const p = await center(selector);
            await stroke([{ x: p.x + offset, y: p.y }]);
          };
          await clickTool(`#${prefix}Colors [data-color="#0057B8"]`);
          // Close the palette with its actual menu action, so only canvas and toolbar remain.
          await clickTool(`#${prefix}ModeMenu [data-mode="solid"]`);
          const toolbar = page.locator(prefix === 'annotation' ? '#annotationToolbar' : '.blackboard-toolbar');
          const drawAndCheck = async (label, collapsed = false) => {
            const rect = await toolbar.boundingBox();
            const visual = collapsed ? { x: 600, y: 796 } : { x: Math.max(15, Math.min(120, rect.x / 3)), y: rect.y + rect.height / 2 };
            const end = { x: visual.x + Math.min(70, rect.x / 3), y: visual.y - 3 };
            assert.ok(end.x < rect.x, 'the corrected stroke must stay in the blank canvas to the left');
            const before = await page.evaluate(bb => bb ? state.blackboard.pages[0].strokes.length : state.annotations.strokes.length, prefix === 'blackboard');
            await stroke([{ x: visual.x + offset, y: visual.y }, { x: end.x + offset, y: end.y }]);
            const result = await page.evaluate(({ bb, before }) => {
              const strokes = bb ? state.blackboard.pages[0].strokes : state.annotations.strokes;
              const point = strokes[before]?.points[0];
              return { count: strokes.length, point: !point || bb ? point : sourcePointToCanvasPoint(point, { left: 0, top: 0 }, currentVideoContentRect(), currentFrameCrop()) };
            }, { bb: prefix === 'blackboard', before });
            assert.equal(result.count, before + 1, `${label}: blank area must accept ink`);
            assert.ok(Math.hypot(result.point.x - visual.x, result.point.y - visual.y) < 2, `${label}: correction must apply exactly once`);
            assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false);
          };
          await drawAndCheck('left of expanded toolbar');
          if (prefix === 'annotation') {
            await page.evaluate(() => { elements.videoStatus.textContent = ''; });
            await drawAndCheck('left blank with empty video status');
          }
          await clickTool(`#${prefix}ToolbarCollapse`);
          assert.equal(await page.locator(`#${prefix}ToolbarCollapse`).getAttribute('aria-expanded'), 'false');
          await drawAndCheck('bottom canvas after collapse', true);
          await page.screenshot({ path: path.join(output, `${prefix}-${input}-${choice}-bottom.png`) });
          await clickTool(`#${prefix}ToolbarCollapse`);
          assert.equal(await page.locator(`#${prefix}ToolbarCollapse`).getAttribute('aria-expanded'), 'true');
          await page.close();
          console.log(`PASS ${prefix}/${input}/${choice}: jitter selection, left blank, bottom canvas, reopen`);
        }
      }
    }
    assert.deepEqual(errors, []);
    console.log(`PASS ${base}; screenshots: ${output}`);
  } catch (error) {
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    throw error;
  } finally { await browser?.close(); await server?.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
