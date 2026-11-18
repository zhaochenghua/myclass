// Exercise the classroom event listeners with real Chromium touch contacts.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true });
  const output = path.join(os.tmpdir(), 'myclass-touch-continuity');
  await fs.mkdir(output, { recursive: true });
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const failures = [], errors = [];
  try {
    for (const board of [false, true]) {
      for (const scenario of ['held-contact', 'capture-loss', 'remote-ink', 'cancel', 'missing-up', 'capture-unavailable', 'blur']) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, hasTouch: true });
        page.on('pageerror', e => errors.push(`${board}/${scenario}: ${e.message}`));
        try {
          await page.addInitScript(() => { Element.prototype.requestFullscreen = async () => {}; });
          await page.goto(server.base + '/');
          await page.waitForFunction(() => !!state.roomCode);
          if (!board) {
            const png = await page.evaluate(() => {
              const c = document.createElement('canvas'); c.width = 1280; c.height = 800;
              const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 1280, 800);
              return c.toDataURL().split(',')[1];
            });
            await page.route('**/continuity.png', route => route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') }));
            await page.evaluate(base => openCourseware({ url: base + '/continuity.png', title: 'Touch continuity' }), server.base);
            await page.waitForFunction(() => elements.coursewareImage.naturalWidth === 1280);
          }
          await page.evaluate(board => {
            if (board) toggleBlackboard(true);
            window.testCanvas = board ? elements.blackboardCanvas : elements.annotationCanvas;
            window.testDrawing = board ? state.blackboard : state.annotations;
            window.testStrokes = board ? state.blackboard.pages[0].strokes : state.annotations.strokes;
          }, board);
          const cdp = await page.context().newCDPSession(page);
          const p = (id, x, y = 300) => ({ id, x, y });
          const touch = async (type, touchPoints) => {
            await cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
            await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
          };
          const read = () => page.evaluate(() => ({
            count: testStrokes.length,
            active: [...testDrawing.activeStrokes.keys()].filter(id => typeof id === 'number').length,
            points: [...testDrawing.activeStrokes.values()].filter(s => typeof s.pointerId === 'number').map(s => s.points.length),
            gesture: handwritingTouches.has(testCanvas)
          }));
          if (scenario === 'remote-ink') {
            await page.evaluate(board => {
              const message = { action: 'begin', strokeId: 'continuity-remote', page: 1, color: '#0057B8', width: 4,
                points: [{ x: .2, y: .2 }] };
              handleTeacherAnnotation(message);
              if (![...testDrawing.activeStrokes.keys()].some(id => typeof id === 'string')) throw new Error('remote fixture missing');
            }, board);
          }
          if (scenario === 'capture-unavailable') {
            await page.evaluate(() => { testCanvas.setPointerCapture = () => { throw new DOMException('Driver capture unavailable'); }; });
          }
          await touch('touchStart', [p(1, 300)]);
          await touch('touchMove', [p(1, 350)]);
          assert.equal((await read()).active, 1, 'local ink must start even during remote ink / unavailable capture');
          if (scenario === 'held-contact') {
            await touch('touchStart', [p(1, 350), p(2, 700)]);
            await touch('touchEnd', [p(1, 350)]);
            assert.equal((await read()).count, 1);
            await touch('touchStart', [p(2, 700), p(3, 350, 400)]);
            await touch('touchMove', [p(2, 700), p(3, 450, 400)]);
            assert.equal((await read()).active, 1, 'held stray contact must not swallow the next stroke');
            await touch('touchEnd', []);
            assert.equal((await read()).count, 2);
          } else if (scenario === 'capture-loss') {
            const before = await read();
            await page.evaluate(() => testCanvas.releasePointerCapture([...testDrawing.activeStrokes.keys()].find(id => typeof id === 'number')));
            await touch('touchMove', [p(1, 400)]);
            const after = await read();
            assert.equal(after.active, 1, 'capture loss is not a lift');
            assert.ok(after.points[0] > before.points[0], 'same stroke continues after capture loss');
            // Route subsequent moves to a different element without cancelling touch.
            await page.evaluate(() => {
              const cover = document.createElement('div'); cover.id = 'input-cover';
              cover.style = 'position:fixed;inset:0;z-index:9999;touch-action:none'; document.body.append(cover);
            });
            await touch('touchMove', [p(1, 450)]);
            assert.ok((await read()).points[0] > after.points[0], 'document fallback preserves input outside canvas');
            await touch('touchEnd', []);
            assert.equal((await read()).count, 1, 'capture loss cannot split or duplicate a stroke');
            await page.evaluate(() => document.getElementById('input-cover').remove());
          } else if (scenario === 'cancel' || scenario === 'blur') {
            if (scenario === 'cancel') await touch('touchCancel', []);
            else {
              await page.evaluate(() => window.dispatchEvent(new Event('blur')));
              assert.equal((await read()).active, 0, 'losing focus must finalize local ink');
              await touch('touchEnd', []);
            }
            assert.equal((await read()).active, 0);
            await touch('touchStart', [p(3, 350, 400)]);
            await touch('touchMove', [p(3, 450, 400)]);
            await touch('touchEnd', []);
            assert.equal((await read()).count, 2, 'fresh stroke after cancellation');
          } else if (scenario === 'missing-up') {
            // A driver never reported the previous release. A fresh primary down
            // establishes a new touch sequence and must retire stale local state.
            await page.evaluate(() => {
              for (const [type, x] of [['pointerdown', 350], ['pointermove', 450], ['pointerup', 450]]) {
                testCanvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true,
                  pointerId: 99, pointerType: 'touch', isPrimary: true, button: 0,
                  buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: 400 }));
              }
            });
            assert.equal((await read()).count, 2, 'new primary contact must recover from a missing release');
            await touch('touchEnd', []);
          } else {
            await touch('touchEnd', []);
            assert.equal((await read()).count, 1);
          }
          assert.equal((await read()).active, 0);
          assert.equal((await read()).gesture, false, 'all touch state must be retired');
          await page.screenshot({ path: path.join(output, `${board ? 'board' : 'annotation'}-${scenario}.png`) });
          console.log(`PASS ${board ? 'board' : 'annotation'}/${scenario}`);
        } catch (error) {
          failures.push(`${board ? 'board' : 'annotation'}/${scenario}: ${error.message}`);
          await page.screenshot({ path: path.join(output, `${board ? 'board' : 'annotation'}-${scenario}-failed.png`) });
        } finally { await page.close(); }
      }
    }
    assert.deepEqual([...failures, ...errors], [], 'touch continuity regressions');
    console.log(`Screenshots: ${output}`);
  } finally { await browser.close(); await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
