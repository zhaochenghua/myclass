const { chromium } = require('playwright');
const WebSocket = require('../server/node_modules/ws');
const { PDFDocument } = require('../server/node_modules/pdf-lib');
const { startTestServer } = require('../server/testSupport');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

(async () => {
  const server = await startTestServer({ withWeb: true });
  const output = process.env.MYCLASS_TEST_OUTPUT || path.join(os.tmpdir(), 'myclass-stylus-hover');
  await fs.mkdir(output, { recursive: true });
  let browser, teacher;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => { Element.prototype.requestFullscreen = async () => {}; });
    await page.goto(server.base + '/');
    await page.waitForFunction(() => !!state.roomCode);
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 960; canvas.height = 720;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 960, 720);
      ctx.fillStyle = '#111'; ctx.font = '32px sans-serif';
      ctx.fillText('悬停显示提示，落笔正常书写', 190, 360);
      return canvas.toDataURL().split(',')[1];
    });
    await fs.writeFile(path.join(server.directory, 'web', 'hover-fixture.png'), Buffer.from(png, 'base64'));
    const pdf = await PDFDocument.create(); pdf.addPage([720, 960]); pdf.addPage([960, 720]);
    await fs.writeFile(path.join(server.directory, 'web', 'hover-fixture.pdf'), await pdf.save());
    teacher = new WebSocket(server.base.replace('http:', 'ws:') + '/ws');
    const accepted = new Promise(resolve => teacher.on('message', raw => {
      if (JSON.parse(raw).type === 'join.accepted') resolve();
    }));
    await once(teacher, 'open');
    const send = payload => teacher.send(JSON.stringify(payload));
    send({ type: 'teacher.join', code: await page.evaluate(() => state.roomCode), token: 'alice-test-token' });
    await accepted;
    const pointer = { type: 'teacher.pointer', target: 'courseware', page: 1, visible: true, x: .55, y: .5, radius: .01 };
    const dot = page.locator('#teacherHoverPointer');
    async function show(payload) {
      send(payload);
      try { await dot.waitFor({ state: 'visible', timeout: 6000 }); }
      catch (error) {
        await page.screenshot({ path: path.join(output, 'failure.png') });
        console.error(await page.evaluate(() => ({ pointer: teacherHoverPointer, file: displayedFileUrl,
          page: currentCoursewarePage(), displayed: state.courseware?.displayedPage,
          hidden: elements.annotationCanvas.hidden, content: currentVideoContentRect() })));
        throw error;
      }
      return dot.evaluate(el => {
        const r = el.getBoundingClientRect(), s = getComputedStyle(el);
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width,
          color: s.backgroundColor, border: s.borderTopWidth, events: s.pointerEvents };
      });
    }
    function near(a, b) { assert.ok(Math.abs(a - b) < 1, `${a} != ${b}`); }
    const imageUrl = server.base + '/hover-fixture.png';
    send({ type: 'courseware.open', url: imageUrl, title: '悬停测试', page: 1 });
    await page.waitForFunction(() => elements.coursewareImage.naturalWidth === 960 && !elements.imagePlayerOverlay.hidden);
    for (const rotation of [0, 90]) {
      await page.evaluate(rotation => {
        state.imageView.scale = rotation ? 2 : 1;
        state.imageView.rotation = rotation;
        applyCoursewareImageViewTransform();
      }, rotation);
      const position = await show({ ...pointer, url: imageUrl });
      const image = await page.locator('#coursewareImage').boundingBox();
      near(position.x, image.x + image.width * pointer.x);
      near(position.y, image.y + image.height * pointer.y);
      assert.equal(position.color, 'rgba(239, 35, 60, 0.25)');
      assert.equal(position.border, '0px'); assert.equal(position.events, 'none');
      assert.equal(await page.evaluate(() => state.annotations.strokes.length), 0);
    }
    await page.screenshot({ path: path.join(output, 'viewer-hover.png') });
    send({ type: 'courseware.annotation', action: 'begin', strokeId: 'ink', color: '#0057B8', width: 4,
      page: 1, points: [{ x: .55, y: .5 }, { x: .6, y: .5 }] });
    await page.waitForFunction(() => state.annotations.activeStrokes.size === 1);
    assert.equal(await dot.isVisible(), true, 'position circle stays visible on pen down');
    send({ type: 'courseware.annotation', action: 'end', strokeId: 'ink', page: 1 });
    await page.waitForFunction(() => state.annotations.strokes.length === 1);
    await show({ ...pointer, url: imageUrl });
    await dot.waitFor({ state: 'hidden', timeout: 3000 });
    await show({ ...pointer, url: imageUrl });
    send({ ...pointer, url: imageUrl, visible: false });
    await dot.waitFor({ state: 'hidden' });

    const pdfUrl = server.base + '/hover-fixture.pdf';
    send({ type: 'courseware.open', url: pdfUrl, title: 'PDF悬停', page: 1 });
    await page.waitForFunction(() => state.courseware?.displayedPage === 1);
    await show({ ...pointer, y: .25, url: pdfUrl });
    send({ type: 'courseware.page', page: 2 });
    await dot.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => state.courseware?.displayedPage === 2);
    await show({ ...pointer, page: 2, url: pdfUrl });
    send({ type: 'blackboard.state', active: true, background: 'light' });
    await page.waitForFunction(() => state.blackboard.active);
    await dot.waitFor({ state: 'hidden' });
    send({ type: 'board.control', action: 'viewport', page: 0, viewport: { x: .7, y: .6, zoom: 1.5 } });
    await page.waitForFunction(() => state.blackboard.scale > 1.1);
    const boardPosition = await show({ ...pointer, target: 'board', page: 0, x: .7, y: .6 });
    send({ type: 'board.annotation', action: 'begin', page: 0, strokeId: 'board', aspect: 1600 / 900,
      color: '#0057B8', width: .006, points: [{ x: .7, y: .6 }] });
    await page.waitForFunction(() => state.blackboard.activeStrokes.has('phone:board'));
    assert.equal(await dot.isVisible(), true, 'board position circle stays visible on pen down');
    const inkPosition = await page.evaluate(() => {
      const r = elements.blackboardCanvas.getBoundingClientRect();
      const p = state.blackboard.activeStrokes.get('phone:board').points[0];
      return { x: r.left + (p.x - state.blackboard.panX) * state.blackboard.scale,
        y: r.top + (p.y - state.blackboard.panY) * state.blackboard.scale };
    });
    near(boardPosition.x, inkPosition.x); near(boardPosition.y, inkPosition.y);
    assert.deepEqual(errors, []);
    console.log('PASS: real WebSocket hover in image/PDF/board, zoom/rotation alignment, translucent style, ink handoff, page clear, explicit hide and disconnect timeout. Evidence: ' + output);
  } finally {
    teacher?.terminate(); await browser?.close(); await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
