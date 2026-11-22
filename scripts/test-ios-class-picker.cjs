const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true });
  let browser, viewerBrowser;
  const output = process.env.MYCLASS_CLASS_PROOF || path.join(os.tmpdir(), 'myclass-class-picker');
  await fs.mkdir(output, { recursive: true });
  try {
    const classes = [];
    for (let i = 1; i <= 7; i++) {
      const { item } = await (await server.api('/classes', 'alice', 'POST', { name: i === 7 ? '高一（7）班 · 暂未录入名单' : `高一（${i}）班` })).json();
      if (i !== 7) await server.api(`/classes/${item.id}`, 'alice', 'PUT', { name: item.name, revision: 1,
        students: [{ number: '01', name: '张同学' }, { number: '02', name: '李同学' }] });
      classes.push(item);
    }
    browser = process.env.MYCLASS_WEBKIT ? await webkit.launch({ headless: true }) : await chromium.launch({ channel: 'msedge', headless: true });
    viewerBrowser = process.env.MYCLASS_WEBKIT ? await chromium.launch({ channel: 'msedge', headless: true }) : browser;
    const viewer = await viewerBrowser.newPage(); await viewer.goto(server.base + '/');
    await viewer.waitForFunction(() => !!state.roomCode);
    const code = await viewer.evaluate(() => state.roomCode);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' });
    const errors = []; context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    await context.addInitScript(() => { try { localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token')); } catch {} });
    const source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
    await context.route('**/ios/js/app.js?*', route => route.fulfill({ contentType: 'application/javascript', body: source + '\nwindow.classProbe={state,classroom};' }));
    const phone = await context.newPage(); await phone.goto(server.base + '/ios/');
    await phone.locator('#viewConnect').waitFor({ state: 'visible' });
    await phone.locator('#roomCodeInput').fill(code); await phone.locator('#connectButton').click();
    const dialog = phone.locator('#classroomDialog');
    await dialog.waitFor({ state: 'visible' });
    await phone.waitForFunction(() => document.querySelectorAll('#classroomChoices input').length === 8);
    assert.equal(await phone.locator('#classroomSettings').getAttribute('open'), null);
    assert.equal(await phone.locator('#classroomSearchGroup').isVisible(), true);
    assert.equal(await phone.locator(`#classroomChoices input[value="${classes[6].id}"]`).isDisabled(), true);
    await phone.screenshot({ path: path.join(output, 'class-list.png') });
    await phone.locator('#classroomSearch').fill('（2）');
    assert.equal(await phone.locator('#classroomChoices input').count(), 2);
    await phone.locator(`#classroomChoices input[value="${classes[1].id}"]`).check();
    assert.match(await phone.locator('#classroomSelection').textContent(), /高一（2）班 · 2 人/);
    await phone.locator('#classroomSearch').fill('不存在');
    assert.match(await phone.locator('#classroomEmpty').textContent(), /没有找到/);
    assert.match(await phone.locator('#classroomSelection').textContent(), /高一（2）班/, 'search must not change selection');
    await phone.locator('#classroomSearch').fill('');
    await phone.locator('#classroomSettings summary').click();
    await phone.locator('#classroomMode').selectOption('number');
    await phone.evaluate(() => {
      const client = classProbe.state.signaling, send = client.send.bind(client);
      window.releaseClassSelection = () => { client.send = send; send(window.pendingClassSelection); };
      client.send = message => { if (message.type === 'student.selection.set') { window.pendingClassSelection = message; return true; } return send(message); };
    });
    await phone.locator('#classroomApply').click();
    assert.equal(await phone.locator('#classroomApply').isDisabled(), true);
    assert.equal(await phone.locator('#classroomCancel').isDisabled(), true);
    assert.equal(await phone.locator('#classroomRetry').isDisabled(), true);
    await phone.locator('#classroomDialog').press('Escape');
    assert.equal(await dialog.isVisible(), true, 'keep pending confirmation visible');
    await phone.evaluate(() => releaseClassSelection());
    await dialog.waitFor({ state: 'hidden' });
    await phone.waitForFunction(id => classProbe.classroom.currentClassId() === id, classes[1].id);
    await viewer.waitForFunction(() => document.getElementById('classPickerButton').textContent.includes('高一（2）班'));
    await phone.locator('#menuClassroom').click(); await phone.locator('#classroomRetry').waitFor();
    await phone.waitForFunction(() => !document.getElementById('classroomApply').disabled);
    assert.match(await phone.locator('#classroomCurrent').textContent(), /高一（2）班/);
    assert.equal(await phone.locator(`#classroomChoices input[value="${classes[1].id}"]`).isChecked(), true);
    await phone.locator(`#classroomChoices input[value="${classes[0].id}"]`).check();
    await phone.locator('#classroomCancel').click();
    assert.equal(await phone.evaluate(() => classProbe.classroom.currentClassId()), classes[1].id, 'cancel preserves confirmed selection');
    assert.equal(await phone.evaluate(() => document.activeElement.id), 'menuClassroom');
    await phone.locator('#menuClassroom').click();
    await phone.waitForFunction(() => !document.getElementById('classroomApply').disabled);
    for (const size of [{ width: 390, height: 844 }, { width: 375, height: 568 }, { width: 568, height: 320 }, { width: 844, height: 390 }, { width: 768, height: 1024 }]) {
      await phone.setViewportSize(size);
      for (const id of ['classroomClose', 'classroomCancel', 'classroomApply']) {
        const r = await phone.locator('#' + id).boundingBox();
        assert.ok(r && r.x >= 0 && r.y >= 0 && r.x + r.width <= size.width + 1 && r.y + r.height <= size.height + 1, id + ' clipped ' + JSON.stringify(size));
      }
      const last = phone.locator('#classroomChoices input[value=""]'); await last.scrollIntoViewIfNeeded(); await last.check();
      await phone.locator('#classroomSettings').evaluate(el => { el.open = true; });
      await phone.locator('#classroomPlus').scrollIntoViewIfNeeded(); await phone.locator('#classroomPlus').click();
    }
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.locator('#displayOrientation').click(); await phone.locator('[data-display-mode="landscape"]').click();
    await phone.screenshot({ path: path.join(output, 'class-landscape.png') });
    await phone.locator('#classroomCount').fill('36');
    assert.match(await phone.locator('#classroomCountValue').textContent(), /36 人/);
    await phone.locator('#classroomApply').click(); await dialog.waitFor({ state: 'hidden' });
    assert.equal(await phone.evaluate(() => classProbe.classroom.currentClassId()), '');
    await phone.locator('#displayOrientation').click(); await phone.locator('[data-display-mode="auto"]').click();
    await phone.locator('#menuClassroom').click(); await phone.waitForFunction(() => !document.getElementById('classroomApply').disabled);
    await phone.locator('#classroomSettings summary').click();
    assert.equal(await phone.locator('#classroomCount').inputValue(), '36');
    assert.equal(await phone.locator('#classroomModeGroup').isVisible(), false);
    await phone.locator('#classroomClose').click();

    // Failed loads stay retryable and never apply stale data.
    await phone.route('**/api/classes', route => route.fulfill({ status: 503, json: { error: 'temporary' } }));
    await phone.locator('#menuClassroom').click();
    await phone.waitForFunction(() => document.getElementById('classroomError').textContent.includes('加载失败'));
    assert.equal(await phone.locator('#classroomApply').isDisabled(), true);
    assert.equal(await phone.locator('#classroomRetry').isEnabled(), true);
    await phone.unroute('**/api/classes');
    await phone.locator('#classroomRetry').click();
    await phone.waitForFunction(() => !document.getElementById('classroomApply').disabled);
    await phone.locator('#classroomClose').press('Escape'); await dialog.waitFor({ state: 'hidden' });
    // Late loading cannot reopen a dismissed dialog.
    let release; const gate = new Promise(resolve => { release = resolve; });
    await phone.route('**/api/classes', async route => { await gate; await route.continue(); });
    const requested = phone.waitForRequest('**/api/classes'); await phone.locator('#menuClassroom').click(); await requested;
    assert.equal(await phone.locator('#classroomApply').isDisabled(), true);
    await phone.locator('#classroomClose').click(); release();
    await phone.waitForTimeout(250); assert.equal(await dialog.isVisible(), false);
    await phone.unroute('**/api/classes');
    // Empty-list guidance and direct continuation without a roster.
    await phone.route('**/api/classes', route => route.fulfill({ json: { items: [] } }));
    await phone.locator('#menuClassroom').click();
    await phone.locator('#classroomEmpty').waitFor({ state: 'visible' });
    assert.match(await phone.locator('#classroomEmpty').textContent(), /后台管理/);
    assert.equal(await phone.locator('#classroomSearchGroup').isVisible(), false);
    assert.equal(await phone.locator('#classroomApply').isEnabled(), true);
    await phone.screenshot({ path: path.join(output, 'class-empty.png') });
    await phone.locator('#classroomApply').click(); await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
    console.log('PASS: class cards/search/current selection, roster sync, draft cancellation, number-only count, 5 viewports/manual landscape, failed refresh, cancelled request and empty list. Evidence: ' + output);
  } finally {
    if (viewerBrowser !== browser) await viewerBrowser?.close();
    await browser?.close(); await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
