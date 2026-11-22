const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { startTestServer } = require('../server/testSupport');
const { PDFDocument } = require('../server/node_modules/pdf-lib');

(async () => {
  const server = await startTestServer({ withWeb: true });
  const engine = process.env.MYCLASS_WEBKIT ? 'webkit' : 'edge';
  const output = process.env.MYCLASS_LAYOUT_PROOF || path.join(os.tmpdir(), 'myclass-courseware-layout');
  let browser, viewerBrowser;
  try {
    await fs.mkdir(output, { recursive: true });
    browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'msedge', headless: true });
    viewerBrowser = engine === 'webkit' ? await chromium.launch({ channel: 'msedge', headless: true }) : browser;
    const viewer = await viewerBrowser.newPage(); await viewer.goto(server.base + '/');
    await viewer.waitForFunction(() => !!state.roomCode); const code = await viewer.evaluate(() => state.roomCode);
    const phone = await browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: true, serviceWorkers: 'block' });
    await phone.addInitScript(() => localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token')));
    const errors = []; phone.on('pageerror', e => errors.push(e.message));
    const source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
    await phone.route('**/ios/js/app.js?*', r => r.fulfill({ contentType: 'application/javascript', body: source +
      '\nwindow.layoutProbe={state,openCourseware,showMenu};' }));
    await phone.goto(server.base + '/ios/');
    const mode = async value => {
      if (!await phone.locator('#displayOrientation').isVisible()) await phone.locator('.lesson-tools-toggle').click();
      await phone.locator('#displayOrientation').click(); await phone.locator(`[data-display-mode="${value}"]`).click();
      if (await phone.locator('.lesson-tools').isVisible()) await phone.getByRole('button', { name: '收起课件工具', exact: true }).click();
    };
    const assertToolsFit = async () => {
      const result = await phone.evaluate(async () => {
        const { layoutRect } = await import('./js/orientation.mjs?v=20261122-display');
        const panel = document.querySelector('.lesson-tools'), bounds = layoutRect(panel);
        const buttons = [...panel.querySelectorAll('button')].filter(el => el.getClientRects().length);
        return { width: panel.clientWidth, height: panel.clientHeight, scrollWidth: panel.scrollWidth, scrollHeight: panel.scrollHeight,
          clipped: buttons.filter(el => { const r = layoutRect(el); return r.left < bounds.left || r.right > bounds.right + 1 || r.top < bounds.top || r.bottom > bounds.bottom + 1; }).map(el => el.id || el.textContent),
          overlaps: buttons.flatMap((a, i) => buttons.slice(i + 1).filter(b => {
            const x = layoutRect(a), y = layoutRect(b);
            return Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1;
          }).map(b => [a.id || a.textContent, b.id || b.textContent])) };
      });
      assert.ok(result.scrollHeight <= result.height + 1 && result.scrollWidth <= result.width + 1, 'tools must not scroll: ' + JSON.stringify(result));
      assert.deepEqual(result.clipped, [], 'every tool fits without scrolling');
      assert.deepEqual(result.overlaps, [], 'tool buttons must not overlap');
    };
    await phone.locator('#roomCodeInput').fill(code); await phone.locator('#connectButton').click();
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    const png = await phone.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 1600; canvas.height = 900;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#ecf4f7'; ctx.fillRect(0, 0, 1600, 900);
      ctx.fillStyle = '#175e77'; ctx.fillRect(0, 0, 400, 900); ctx.fillStyle = '#2fa8ab'; ctx.fillRect(400, 0, 14, 900);
      ctx.fillStyle = '#fff'; ctx.font = '72px sans-serif'; ctx.fillText('01', 130, 280);
      ctx.fillStyle = '#173b51'; ctx.font = '70px sans-serif'; ctx.fillText('技术与设计', 510, 300);
      ctx.font = '32px sans-serif'; ctx.fillText('课件画面完整显示 · 横屏书写', 515, 390);
      ctx.fillStyle = '#d1e4eb'; for (let i = 0; i < 3; i++) ctx.fillRect(515, 490 + i * 70, 850 - i * 130, 22);
      ctx.fillStyle = '#173b51'; ctx.fillText('课堂演示', 1320, 840); return canvas.toDataURL();
    });
    await phone.route('**/layout.png', r => r.fulfill({ contentType: 'image/png', body: Buffer.from(png.split(',')[1], 'base64') }));
    await phone.evaluate(url => layoutProbe.openCourseware({ url, title: '横屏利用率验证' }), server.base + '/layout.png');
    await phone.waitForFunction(() => document.getElementById('cwPageImage').naturalWidth === 1600);
    const metrics = [];
    for (const viewport of [{ width: 568, height: 320 }, { width: 844, height: 390 }, { width: 915, height: 412 }, { width: 960, height: 500 }, { width: 390, height: 844 }]) {
      await phone.setViewportSize(viewport);
      await mode('landscape');
      await phone.waitForFunction(() => document.getElementById('orientationRoot').dataset.coursewareFocus === 'true');
      const measure = () => phone.evaluate(async () => {
        const { layoutRect, layoutSize } = await import('./js/orientation.mjs?v=20261122-display');
        return { ...layoutSize(), stage: layoutRect(document.getElementById('cwStage')), image: layoutRect(document.getElementById('cwPageImage')),
          rail: layoutRect(document.querySelector('.lesson-rail-compact')) };
      });
      await phone.waitForTimeout(100);
      const before = await measure(); metrics.push({ viewport, stage: before.stage, image: before.image });
      assert.ok(before.stage.height >= before.height - 12, 'courseware should use the full screen height');
      assert.ok(before.stage.width >= before.width - 88, 'toolbar must not reserve a wide column');
      assert.ok(before.rail.width <= 74);
      assert.ok(before.image.height <= before.stage.height + 1 && before.image.width <= before.stage.width + 1, 'whole slide fits');
      assert.equal(await phone.locator('#cwUndoButton').isVisible(), false, 'undo is hidden in gesture mode');
      for (const id of ['cwPrevPage', 'cwNextPage', 'cwPenButton', 'cwClearButton', 'cwLeaveButton']) {
        await phone.locator('#' + id).scrollIntoViewIfNeeded();
        const rect = await phone.locator('#' + id).boundingBox();
        assert.ok(rect && rect.x >= -1 && rect.y >= -1 && rect.x + rect.width <= viewport.width + 1 && rect.y + rect.height <= viewport.height + 1, id + ' clipped');
      }
      assert.equal(await phone.locator('.lesson-rail-compact > [data-student-roll]').count(), 1);
      assert.ok(await phone.locator('#cwPenButton').evaluate(el => el.offsetHeight >= 40));
      assert.equal(await phone.locator('#displayOrientation').isVisible(), false);
      assert.equal(await phone.locator('#displayFullscreen').isVisible(), false);
      await phone.locator('.lesson-rail-compact').evaluate(el => { el.scrollTop = 0; });
      await phone.screenshot({ path: path.join(output, `${engine}-${viewport.width}x${viewport.height}.png`) });
      await phone.locator('.lesson-tools-toggle').click();
      assert.equal(await phone.locator('#displayOrientation').evaluate(el => !!el.closest('.lesson-tools')), true);
      assert.equal(await phone.locator('#displayFullscreen').isVisible(), true);
      await assertToolsFit();
      await phone.locator('#cwPenButton').click();
      await assertToolsFit();
      await phone.locator('#cwPenButton').click();
      await phone.screenshot({ path: path.join(output, `${engine}-tools-${viewport.width}.png`) });
      const after = await measure(); assert.deepEqual(after.stage, before.stage, 'opening tools must not shrink the slide');
      await phone.keyboard.press('Escape'); assert.equal(await phone.locator('.lesson-tools').isVisible(), false);
    }
    await phone.locator('#cwPenButton').click();
    assert.equal(await phone.locator('#cwUndoButton').isVisible(), true);
    assert.equal(await phone.locator('#cwUndoButton').isDisabled(), true, 'empty board cannot undo');
    const stroke = () => phone.evaluate(() => {
      const canvas = document.getElementById('cwAnnotationCanvas'), r = canvas.getBoundingClientRect();
      for (const [type, dy] of [['pointerdown', 0], ['pointermove', 20], ['pointermove', 45], ['pointerup', 65]])
        canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 51, pointerType: 'pen',
          isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, pressure: .6,
          clientX: r.left + r.width * .5, clientY: r.top + r.height * .4 + dy }));
    });
    await stroke(); await phone.waitForFunction(() => layoutProbe.state.cwBoard.count === 1);
    await phone.locator('#cwUndoButton').click();
    await phone.waitForFunction(() => layoutProbe.state.cwBoard.count === 0);
    await stroke(); await phone.waitForFunction(() => layoutProbe.state.cwBoard.count === 1);
    await phone.locator('#cwPenButton').click();
    assert.equal(await phone.locator('#cwUndoButton').isVisible(), false);
    await phone.locator('#cwClearButton').click();
    await phone.waitForFunction(() => layoutProbe.state.cwBoard.count === 0);
    await phone.evaluate(() => {
      const send = layoutProbe.state.signaling.send.bind(layoutProbe.state.signaling);
      window.rollRequests = 0;
      layoutProbe.state.signaling.send = message => { if (message.type === 'student.roll') window.rollRequests++; return send(message); };
    });
    await phone.locator('.lesson-rail-compact > [data-student-roll]').click();
    await phone.waitForFunction(() => window.rollRequests === 1);
    await phone.locator('#classroomDialog').waitFor({ state: 'visible' });
    await phone.locator('#classroomCancel').click();
    await phone.locator('#cwPenButton').click();
    await phone.locator('#toast').waitFor({ state: 'hidden' });
    await phone.screenshot({ path: path.join(output, `${engine}-pen-actions.png`) });
    await phone.locator('.lesson-tools-toggle').click();
    await phone.locator('#cwEraserButton').click();
    assert.equal(await phone.evaluate(() => layoutProbe.state.cwBoard.eraser), true);
    await assertToolsFit();
    await phone.screenshot({ path: path.join(output, `${engine}-tools.png`) });
    await phone.keyboard.press('Escape');
    await mode('portrait');
    assert.equal(await phone.locator('#cwPenButton').evaluate(el => !!el.closest('.list-header')), true);
    assert.equal(await phone.locator('.lesson-tools').isVisible(), false);
    await mode('landscape');
    assert.deepEqual(await phone.locator('.lesson-rail-compact > button:not(.embedded-launch)').evaluateAll(buttons => buttons.map(b => b.id || b.textContent)),
      ['cwPrevPage', 'cwNextPage', 'cwPenButton', 'cwUndoButton', 'cwClearButton', '抽学生', '工具', 'cwLeaveButton']);
    assert.equal(await phone.locator('.lesson-rail-compact > button:last-child').evaluate(el => el.classList.contains('embedded-launch')), true);
    assert.equal(await phone.locator('.lesson-rail-compact > .embedded-launch').isVisible(), false);
    await phone.locator('.lesson-tools-toggle').click();
    await phone.evaluate(() => { document.documentElement.requestFullscreen = () => Promise.reject(new DOMException('Blocked', 'NotAllowedError')); });
    await phone.locator('#displayFullscreen').click();
    assert.equal(await phone.locator('#displayFullscreen').textContent(), '退出铺满');
    await phone.locator('#displayFullscreen').click();
    assert.equal(await phone.locator('#displayFullscreen').textContent(), '全屏');
    await phone.getByRole('button', { name: '收起课件工具', exact: true }).click();
    await phone.locator('.lesson-tools-toggle').click();
    await phone.locator('#cwQuickPage').click();
    assert.equal(await phone.locator('.lesson-tools').isVisible(), false, 'quick page owns focus after the drawer closes');
    await phone.keyboard.press('Escape');
    // Exercise the fullest panel: PDF notes make the presenter entry visible.
    const pdf = await PDFDocument.create(); pdf.addPage([960, 540]);
    const pdfBytes = Buffer.from(await pdf.save());
    await phone.route('**/toolgrid.pdf', r => r.fulfill({ contentType: 'application/pdf', body: pdfBytes }));
    await phone.route('**/toolgrid.pdf.metadata*', r => r.fulfill({ json: { conversion: { statePages: [1] }, videos: [] } }));
    await phone.route('**/courseware/toolgrid/notes', r => r.fulfill({ json: { supported: true, slides: [{ slide: 1, text: '测试演讲备注' }] } }));
    await phone.evaluate(url => layoutProbe.openCourseware({ url, title: '全部课件工具', id: 'toolgrid' }), server.base + '/public/courseware/toolgrid.pdf');
    await phone.waitForFunction(() => layoutProbe.state.cwPdf.doc && !layoutProbe.state.cwPdf.rendering);
    await phone.locator('#cwPenButton').click();
    await phone.locator('.lesson-tools-toggle').click();
    await phone.locator('.lesson-tools .presenter-launch').waitFor({ state: 'visible' });
    for (const size of [{ width: 568, height: 280 }, { width: 568, height: 320 }, { width: 844, height: 390 }, { width: 320, height: 568 }]) {
      await phone.setViewportSize(size);
      await phone.waitForFunction(({ width, height }) => { const r = document.getElementById('orientationRoot'); return r.clientWidth === Math.max(width, height) && r.clientHeight === Math.min(width, height); }, size);
      await assertToolsFit();
      await phone.screenshot({ path: path.join(output, `${engine}-all-tools-${size.width}x${size.height}.png`) });
    }
    await phone.locator('.lesson-tools .presenter-launch').click();
    await phone.locator('.presenter-overlay').waitFor({ state: 'visible' });
    await phone.locator('.presenter-close').click();
    await phone.locator('#cwLeaveButton').click();
    assert.equal(await phone.locator('#orientationRoot').getAttribute('data-courseware-focus'), 'false');
    assert.equal(await phone.locator('#orientationRoot > .display-bar').count(), 1);
    assert.equal(await phone.locator('#displayOrientation').isVisible(), true);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, engine, metrics, output }));
  } finally {
    if (viewerBrowser !== browser) await viewerBrowser?.close();
    await browser?.close(); await server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
