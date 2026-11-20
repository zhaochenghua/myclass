// Real browser input: calibrated Keep, native Stop, toolbar hits, and class isolation.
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
          // Stop only accepts native coordinates; its calibrated location cannot select it.
          const disable = await point('#touchCalibrationDisableOffset');
          const shifted = { x: disable.x + 80, y: disable.y };
          assert.equal(await page.evaluate(p => !!document.elementFromPoint(p.x, p.y)?.closest('button'), shifted), false);
          await tap(shifted);
          assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), true, 'Stop must use native coordinates only');
          // Keep uses the original classroom calibration, even when its raw hit misses the button.
          const keep = await point('#touchCalibrationKeepOffset');
          await tap(keep);
          assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), true, 'an uncorrected miss must not select Keep');
          if (!touch && choice === 'disable') {
            await page.screenshot({ path: path.join(output, `${prefix}-choice.png`) });
          }
          const decision = await point(choice === 'keep' ? '#touchCalibrationKeepOffset' : '#touchCalibrationDisableOffset');
          await tap({ x: decision.x + (choice === 'keep' ? 80 : 0), y: decision.y });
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
    // Small offsets keep calibration and activate once when both hits share a control.
    const smallOffset = { ...profile, matrix: [1, 0, -4 / 1280, 0, 1, 0] };
    assert.equal((await server.api(calibrationRoute, 'alice', 'PUT', { profile: smallOffset, revision: 1 })).status, 200);
    for (const prefix of ['annotation', 'blackboard']) {
      for (const touch of [false, true]) {
        await page.close();
        await fresh(calibrated.id);
        await page.evaluate(bb => bb ? toggleBlackboard(true) : showVideoView(), prefix === 'blackboard');
        if (prefix === 'annotation') await page.locator('#screenEndButton').waitFor({ state: 'visible' });
        const tap = p => touch ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y);
        await page.evaluate(prefix => {
          window.sameButtonClicks = 0;
          document.getElementById(prefix + 'EraserButton').addEventListener('click', () => sameButtonClicks++);
        }, prefix);
        raw = await point(`#${prefix}EraserButton`);
        await tap(raw);
        assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false);
        assert.equal(await page.evaluate(() => sameButtonClicks), 1);
        assert.equal(await page.evaluate(bb => (bb ? state.blackboard : state.annotations).tool, prefix === 'blackboard'), 'eraser');
        assert.deepEqual(await corrected(), [496, 400]);
        // A later ambiguous edge hit still asks: the automatic keep is not a session override.
        const edge = await page.locator(`#${prefix}LineToggle`).boundingBox();
        await tap({ x: edge.x + 1, y: edge.y + edge.height / 2 });
        await page.locator('#touchCalibrationChoice').waitFor({ state: 'visible' });
      }
    }
    // Other offset directions and an affine profile exercise the two hit policies
    // independently, including when the native Keep hit lies on dialog background.
    let revision = 2;
    const profiles = [
      [1, 0, 80 / 1280, 0, 1, 0],
      [1, 0, 0, 0, 1, -80 / 800],
      [1, 0, 0, 0, 1, 80 / 800],
      [1, 0, -80 / 1280, 0, 1, -80 / 800],
      [.96, .03, -.04, -.02, 1.03, .03]
    ];
    for (const matrix of profiles) {
      assert.equal((await server.api(calibrationRoute, 'alice', 'PUT', { profile: { ...profile, matrix }, revision: revision++ })).status, 200);
      for (const choice of ['keep', 'disable']) {
        await page.close();
        await fresh(calibrated.id);
        await page.evaluate(() => showVideoView());
        const box = await page.locator('#annotationEraserButton').boundingBox();
        const eraser = await page.evaluate(({ box, matrix }) => {
          const button = document.getElementById('annotationEraserButton');
          for (const dx of [1, box.width / 2, box.width - 1]) {
            for (const dy of [1, box.height / 2, box.height - 1]) {
              const x = box.x + dx, y = box.y + dy;
              const cx = matrix[0] * x + matrix[1] * y / innerHeight * innerWidth + matrix[2] * innerWidth;
              const cy = matrix[3] * x / innerWidth * innerHeight + matrix[4] * y + matrix[5] * innerHeight;
              if (document.elementFromPoint(x, y)?.closest('button') === button &&
                  document.elementFromPoint(cx, cy)?.closest('button') !== button) return { x, y };
            }
          }
          return null;
        }, { box, matrix });
        assert.ok(eraser, 'fixture must hit different controls before/after calibration');
        await page.touchscreen.tap(eraser.x, eraser.y);
        await page.locator('#touchCalibrationChoice').waitFor({ state: 'visible' });
        let decision = await point(choice === 'keep' ? '#touchCalibrationKeepOffset' : '#touchCalibrationDisableOffset');
        if (choice === 'keep') {
          const [a, b, c, d, e, f] = matrix;
          const x = decision.x / 1280 - c, y = decision.y / 800 - f, determinant = a * e - b * d;
          decision = { x: (e * x - b * y) / determinant * 1280, y: (a * y - d * x) / determinant * 800 };
        }
        await page.touchscreen.tap(decision.x, decision.y);
        assert.equal(await page.locator('#touchCalibrationChoice').isVisible(), false, JSON.stringify({ matrix, choice }));
        const expected = choice === 'disable' ? [500, 400] : [
          matrix[0] * 500 + matrix[1] * 400 / 800 * 1280 + matrix[2] * 1280,
          matrix[3] * 500 / 1280 * 800 + matrix[4] * 400 + matrix[5] * 800
        ];
        const actual = await corrected();
        assert.ok(actual.every((value, i) => Math.abs(value - expected[i]) < .01), JSON.stringify({ matrix, choice, actual, expected }));
      }
    }
    assert.deepEqual(errors, []);
    console.log(`PASS: calibrated Keep and native Stop with mouse/touch, both toolbars and menus, no saved data changes, empty class, keyboard, drag, Escape, reload; screenshots: ${output}`);
  } catch (error) {
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    throw error;
  } finally { await browser?.close(); await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
