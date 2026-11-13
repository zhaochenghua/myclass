// Real browser input: ambiguous toolbar hits, native decision buttons, and class isolation.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true });
  const output = path.join(require('node:os').tmpdir(), 'myclass-calibration-choice-proof');
  await fs.mkdir(output, { recursive: true });
  const profile = { version: 1, width: 1280, height: 800, fullscreen: false, matrix: [1, 0, -80 / 1280, 0, 1, 0] };
  let browser, page;
  const errors = [];
  try {
    const calibrated = (await (await server.api('/classes', 'alice', 'POST', { name: '已设置偏移' })).json()).item;
    const plain = (await (await server.api('/classes', 'alice', 'POST', { name: '未设置偏移' })).json()).item;
    const calibrationRoute = `/classes/${calibrated.id}/touch-calibration`;
    assert.equal((await server.api(calibrationRoute, 'alice', 'PUT', { profile, revision: 0 })).status, 200);
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const select = async id => {
      await page.evaluate(async classId => {
        await studentRoller.setTeacher('alice-test-token', false);
        await studentRoller.receiveSelection({ type: 'student.selection.set', classId, mode: 'name', count: 50 });
      }, id);
      await page.waitForFunction(() => !document.getElementById('touchCalibrationStart').disabled);
    };
    const fresh = async id => {
      page = await browser.newPage({ viewport: { width: 1280, height: 800 }, hasTouch: true });
      page.on('pageerror', e => errors.push(e.message));
      await page.addInitScript(() => { Element.prototype.requestFullscreen = async () => {}; });
      await page.goto(`${server.base}/`);
      await page.waitForFunction(() => !!state.roomCode);
      await select(id);
    };
    const point = async selector => {
      await page.evaluate(() => new Promise(requestAnimationFrame));
      const box = await page.locator(selector).boundingBox();
      assert.ok(box, selector);
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const corrected = () => page.evaluate(() => {
      const e = TouchCalibration.eventFor(new PointerEvent('pointermove', { clientX: 500, clientY: 400 }));
      return [e.clientX, e.clientY];
    });
    for (const prefix of ['annotation', 'blackboard']) {
      for (const touch of [false, true]) {
        for (const choice of ['keep', 'disable']) {
          await fresh(calibrated.id);
          const tap = async p => touch ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y);
          await page.evaluate(bb => bb ? toggleBlackboard(true) : showVideoView(), prefix === 'blackboard');
          const eraser = `#${prefix}EraserButton`;
          const raw = await point(eraser);
          assert.equal(await page.evaluate(({ raw, eraser }) =>
            document.elementFromPoint(raw.x - 80, raw.y)?.closest('button') === document.querySelector(eraser),
          { raw, eraser }), false, 'fixture must give different raw and corrected hits');
          // Keyboard activation must not open a pointer-position prompt.
          await page.locator(eraser).press('Enter');
          assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false);
          await page.evaluate(bb => { (bb ? state.blackboard : state.annotations).tool = 'pen'; }, prefix === 'blackboard');
          await page.evaluate(() => {
            window.toolbarClicks = 0;
            for (const toolbar of document.querySelectorAll('#annotationToolbar, .blackboard-toolbar')) {
              toolbar.addEventListener('click', () => { window.toolbarClicks++; });
            }
          });
          await tap(raw);
          await page.locator('#touchCalibrationChoice').waitFor({ state: 'visible' });
          assert.equal(await page.evaluate(() => toolbarClicks), 0, 'the ambiguous tap must not activate either tool');
          assert.equal(await page.evaluate(bb => (bb ? state.blackboard : state.annotations).tool, prefix === 'blackboard'), 'pen');
          // A click at the old offset of the decision button must not select it.
          const disable = await point('#touchCalibrationDisableOffset');
          const shifted = { x: disable.x + 80, y: disable.y };
          assert.equal(await page.evaluate(p => !!document.elementFromPoint(p.x, p.y)?.closest('button'), shifted), false);
          await tap(shifted);
          assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), true, 'decision buttons use native coordinates only');
          if (!touch && choice === 'disable') {
            await page.screenshot({ path: path.join(output, `${prefix}-choice.png`) });
          }
          await tap(await point(choice === 'keep' ? '#touchCalibrationKeepOffset' : '#touchCalibrationDisableOffset'));
          assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false);
          assert.deepEqual(await corrected(), choice === 'keep' ? [420, 400] : [500, 400]);
          const clickTool = async selector => {
            const p = await point(selector);
            await tap({ x: p.x + (choice === 'keep' ? 80 : 0), y: p.y });
            assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false, 'a decision must not prompt repeatedly');
          };
          await clickTool(eraser);
          assert.equal(await page.evaluate(bb => (bb ? state.blackboard : state.annotations).tool, prefix === 'blackboard'), 'eraser');
          assert.equal(await page.evaluate(() => toolbarClicks), 1, 'the tool activates exactly once');
          await clickTool(`#${prefix}Colors [data-color="#0057B8"]`);
          assert.equal(await page.evaluate(bb => (bb ? state.blackboard : state.annotations).currentColor, prefix === 'blackboard'), '#0057B8');
          await clickTool(`#${prefix}ModeMenu [data-mode="dashed"]`);
          assert.equal(await page.evaluate(bb => (bb ? state.blackboard : state.annotations).mode, prefix === 'blackboard'), 'dashed');
          // Class reloads and delayed GETs must not undo a session decision.
          await select(plain.id);
          await select(calibrated.id);
          assert.deepEqual(await corrected(), choice === 'keep' ? [420, 400] : [500, 400]);
          assert.equal(await page.evaluate(() => localStorage.getItem('myclass.touchCalibration.v1')), null);
          assert.deepEqual(await (await server.api(calibrationRoute)).json(), { profile, revision: 1 });
          if (!touch && choice === 'disable') await page.screenshot({ path: path.join(output, `${prefix}-disabled.png`) });
          await page.close();
        }
      }
    }
    await fresh(plain.id);
    await page.evaluate(() => showVideoView());
    await page.mouse.click(...Object.values(await point('#annotationEraserButton')));
    assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false);
    assert.equal(await page.evaluate(() => state.annotations.tool), 'eraser');
    // Even the existing fallback from another class must not enable this feature for an uncalibrated class.
    await select(calibrated.id);
    await select(plain.id);
    await page.touchscreen.tap(...Object.values(await point('#annotationEraserButton')));
    assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false);
    await select(calibrated.id);
    // A drag or canceled gesture starting on a button is not a toolbar click.
    let raw = await point('#annotationEraserButton');
    await page.mouse.move(raw.x, raw.y); await page.mouse.down();
    await page.mouse.move(raw.x, raw.y - 40); await page.mouse.up();
    assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false);
    await page.touchscreen.tap(raw.x, raw.y);
    await page.locator('#touchCalibrationChoice').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false);
    assert.deepEqual(await corrected(), [420, 400]);
    await page.mouse.click(raw.x, raw.y);
    await page.locator('#touchCalibrationChoice').waitFor({ state: 'visible' });
    await select(plain.id);
    assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false, 'switching to an uncalibrated class must dismiss an old prompt');
    // Reload restores the original class calibration without relying on browser storage.
    await page.reload(); await page.waitForFunction(() => !!state.roomCode);
    await select(calibrated.id);
    assert.deepEqual(await corrected(), [420, 400]);
    // Small offsets also offer the choice when both positions still hit the same button.
    const smallOffset = { ...profile, matrix: [1, 0, -4 / 1280, 0, 1, 0] };
    assert.equal((await server.api(calibrationRoute, 'alice', 'PUT', { profile: smallOffset, revision: 1 })).status, 200);
    await page.close();
    await fresh(calibrated.id);
    await page.evaluate(() => showVideoView());
    raw = await point('#annotationEraserButton');
    await page.mouse.click(raw.x, raw.y);
    await page.locator('#touchCalibrationChoice').waitFor({ state: 'visible' });
    await page.locator('#touchCalibrationKeepOffset').click();
    assert.deepEqual(await corrected(), [496, 400]);
    assert.deepEqual(errors, []);
    console.log(`PASS: native mouse/touch decision buttons, both toolbars and menus, keep/disable, no saved data changes, empty class, keyboard, drag, Escape, reload; screenshots: ${output}`);
  } catch (error) {
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    throw error;
  } finally { await browser?.close(); await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
