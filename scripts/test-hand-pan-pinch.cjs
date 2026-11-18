// Genuine browser touch input: reject infrared false contacts and confirm pinches.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startTestServer } = require('../server/testSupport');

function pdfFixture() {
  const content = '0.9 0.95 1 rg 0 0 600 400 re f\n';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = Buffer.byteLength(pdf); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; return offset;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += 'xref\n0 5\n0000000000 65535 f \n';
  pdf += offsets.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
  return Buffer.from(pdf + `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

(async () => {
  const server = process.env.MYCLASS_TEST_BASE_URL
    ? { base: process.env.MYCLASS_TEST_BASE_URL.replace(/\/+$/, ''), close: async () => {} }
    : await startTestServer({ withWeb: true });
  const output = process.env.PINCH_TEST_OUTPUT || path.join(os.tmpdir(), 'myclass-hand-pan-pinch-proof');
  await fs.mkdir(output, { recursive: true });
  let browser, page;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    page = await browser.newPage({ viewport: { width: 1280, height: 800 }, hasTouch: true });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => { Element.prototype.requestFullscreen = async () => {}; });
    await page.route('**/pinch-check.pdf', route => route.fulfill({ contentType: 'application/pdf', body: pdfFixture() }));
    await page.route('**/pinch-check.pdf.metadata*', route => route.fulfill({ json: { conversion: null, videos: [] } }));
    await page.goto(server.base + '/');
    await page.waitForFunction(() => !!state.roomCode);
    const image = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 600; canvas.height = 400;
      const c = canvas.getContext('2d'); c.fillStyle = '#f1f5f9'; c.fillRect(0, 0, 600, 400);
      c.fillStyle = '#0057b8'; c.fillRect(40, 40, 120, 120); return canvas.toDataURL();
    });
    await page.route('**/pinch-check.png', route => route.fulfill({ contentType: 'image/png', body: Buffer.from(image.split(',')[1], 'base64') }));
    await page.evaluate(() => {
      window.gestureMessages = [];
      const send = sendMessage;
      sendMessage = message => { gestureMessages.push(message); send(message); };
    });
    const cdp = await page.context().newCDPSession(page);
    const point = (id, x, y = 350) => ({ id, x, y });
    const touch = async (type, touchPoints) => {
      await cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
      // Chromium delivers multi-touch moves on its compositor frame.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const read = blackboard => page.evaluate(board => ({
      count: board ? state.blackboard.pages[state.blackboard.currentPage].strokes.length : state.annotations.strokes.length,
      local: [...(board ? state.blackboard : state.annotations).activeStrokes.keys()].filter(id => typeof id === 'number').length,
      scale: board ? state.blackboard.scale : currentContentKind() !== 'none' ? state.imageView.scale : state.lockedVideoPan.scale,
      panX: board ? state.blackboard.panX : currentContentKind() !== 'none' ? state.imageView.centerX : state.lockedVideoPan.x,
      tool: (board ? state.blackboard : state.annotations).tool,
      pendingSync: viewerStrokeIds.size,
      gesture: handwritingTouches.has(board ? elements.blackboardCanvas : elements.annotationCanvas)
    }), blackboard);
    for (const kind of ['pdf', 'image', 'camera', 'locked-camera', 'screen', 'blackboard']) {
      const blackboard = kind === 'blackboard';
      await page.evaluate(({ kind, base }) => {
        toggleBlackboard(false); closeCourseware();
        if (kind === 'blackboard') { toggleBlackboard(true); clearBlackboard(); }
        else if (kind === 'pdf' || kind === 'image') openCourseware({ url: `${base}/pinch-check.${kind === 'pdf' ? 'pdf' : 'png'}`, page: 1, title: 'Touch gesture check' });
        else {
          showVideoView();
          handleTeacherOrientation({ orientation: 'landscape', rotationDegrees: 90, cameraFacing: kind === 'screen' ? 'unknown' : 'back', frameLocked: kind === 'locked-camera' });
        }
      }, { kind, base: server.base });
      if (kind === 'pdf') await page.waitForFunction(() => state.courseware?.displayedPage === 1 && !state.courseware.prefetching);
      if (kind === 'image') await page.waitForFunction(() => elements.coursewareImage.naturalWidth > 0);
      await page.evaluate(board => { if (board) setBlackboardTool('hand'); else setAnnotationTool('pan'); }, blackboard);
      await page.evaluate(board => {
        if (board) { state.blackboard.scale = 2; renderBlackboard(); }
        else if (currentContentKind() !== 'none') { state.imageView.scale = 3; applyCoursewareImageViewTransform(); }
        else { state.lockedVideoPan.scale = 2; applyLockedVideoView(); }
      }, blackboard);
      const beforeHand = await read(blackboard);
      // A stationary/jittering infrared contact must not turn a drag into zoom.
      for (const jitter of [0, 1]) {
        const beforePan = await read(blackboard);
        await touch('touchStart', [point(1, 450), point(2, 650)]);
        for (let i = 1; i <= 5; i++) {
          await touch('touchMove', [point(1, 450 - i * 8), point(2, 650 + (i % 2) * jitter)]);
          assert.equal((await read(blackboard)).scale, beforeHand.scale, `${kind}: fixed contact cannot zoom`);
        }
        assert.notEqual((await read(blackboard)).panX, beforePan.panX, `${kind}: single moving contact must pan`);
        await touch('touchEnd', []);
      }
      await touch('touchStart', [point(1, 450), point(2, 455)]);
      await touch('touchMove', [point(1, 350), point(2, 750)]);
      assert.equal((await read(blackboard)).scale, beforeHand.scale, `${kind}: close ghost cannot explode scale`);
      await touch('touchEnd', []);

      await touch('touchStart', [point(1, 450), point(2, 650)]);
      await touch('touchMove', [point(1, 400), point(2, 700)]);
      await touch('touchEnd', []);
      const afterHand = await read(blackboard);
      assert.ok(afterHand.scale > beforeHand.scale, `${kind}: existing hand pinch must work`);
      assert.equal(afterHand.count, beforeHand.count);
      assert.equal(afterHand.local, 0);
      await page.evaluate(board => { if (board) setBlackboardTool('pen'); else setAnnotationTool('pen'); }, blackboard);
      await page.screenshot({ path: path.join(output, `${kind}.png`) });
      console.log(`PASS: ${kind} hand-tool stationary contact, jitter, close ghost and confirmed pinch`);
    }
    assert.deepEqual(errors, []);
    console.log(`PASS: actual hand-tool touch on PDF/image/live/locked/screen/blackboard: stationary contact, jitter, close-contact spike and two moving fingers; screenshots: ${output}`);
  } catch (error) {
    if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    throw error;
  } finally { await browser?.close(); await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
