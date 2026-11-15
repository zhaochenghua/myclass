// iOS 手机端板书：画笔栏点「黑板」→ 手机出现板书、可直接写，笔迹实时发给大屏。
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true });
  const wsUrl = server.base.replace(/^http/, 'ws') + '/ws';
  let browser, viewer;
  const inbox = [];
  try {
    viewer = new WebSocket(wsUrl);
    viewer.on('message', raw => inbox.push(JSON.parse(raw.toString())));
    await once(viewer, 'open');
    viewer.send(JSON.stringify({ type: 'viewer.join' }));
    for (let i = 0; i < 60 && !inbox.some(m => m.type === 'room.created'); i += 1) await new Promise(r => setTimeout(r, 50));
    const code = inbox.find(m => m.type === 'room.created')?.code;
    assert.ok(code);

    browser = await chromium.launch({ channel: 'msedge', headless: true,
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block',
      permissions: ['camera', 'microphone'] });
    const errors = [];
    context.on('page', page => page.on('pageerror', e => errors.push(e.message)));
    await context.addInitScript(() => {
      try { localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token')); } catch { /* 空文档 */ }
    });
    const phone = await context.newPage();
    await phone.goto(`${server.base}/ios/`);
    await phone.waitForFunction(() => !document.getElementById('viewConnect').hidden);
    await phone.locator('#roomCodeInput').fill(code);
    await phone.locator('#connectButton').click();
    await phone.waitForFunction(() => !document.getElementById('viewMenu').hidden);

    // 菜单里不应再有板书入口
    assert.equal(await phone.locator('#viewMenu [data-board-mode]').count(), 0, '功能菜单里不应有黑板/白板');

    // 进入直播（画笔工具行所在地），点「白板」
    await phone.locator('#menuCamera').click();
    await phone.waitForFunction(() => !document.getElementById('viewLive').hidden, null, { timeout: 20000 });
    await phone.waitForTimeout(1200);
    const liveBoardButtons = await phone.locator('#liveTools [data-board-mode]').count();
    assert.equal(liveBoardButtons, 2, '直播工具行应有两个板书入口');
    await phone.locator('#liveTools [data-board-mode="light"]').click();
    await phone.waitForFunction(() => !document.getElementById('boardSheet').hidden, null, { timeout: 5000 });
    const sent = inbox.filter(m => m.type === 'blackboard.state').pop();
    assert.deepEqual({ active: sent.active, background: sent.background }, { active: true, background: 'light' });
    assert.equal(await phone.locator('#boardSheet').evaluate(el => el.classList.contains('is-light')), true);
    assert.equal(await phone.locator('#boardTitle').innerText(), '白板');

    const canvas = await phone.locator('#boardCanvas').boundingBox();
    await phone.touchscreen.tap(canvas.x + 60, canvas.y + canvas.height / 2);
    await phone.mouse.move(canvas.x + 80, canvas.y + canvas.height / 2 - 30);
    await phone.mouse.down();
    await phone.mouse.move(canvas.x + 260, canvas.y + canvas.height / 2 + 30, { steps: 12 });
    await phone.mouse.up();
    await phone.waitForTimeout(600);
    const actions = inbox.filter(m => m.type === 'board.annotation').map(m => m.action);
    assert.ok(actions.includes('begin'), '应发出 begin：' + JSON.stringify(actions));
    assert.ok(actions.includes('points'), '应发出 points：' + JSON.stringify(actions));
    assert.ok(actions.includes('end'), '应发出 end：' + JSON.stringify(actions));
    const begin = inbox.filter(m => m.type === 'board.annotation' && m.action === 'begin').pop();
    assert.ok(begin.width > 0.0005 && begin.width < 0.2, '宽度应按高度归一化：' + begin.width);
    assert.equal(begin.points.length, 1);
    assert.ok(begin.points[0].x >= 0 && begin.points[0].x <= 1, '坐标应归一化');

    // 撤销后大屏也要撤销
    await phone.locator('#boardUndoButton').click();
    await phone.waitForTimeout(400);
    assert.ok(inbox.some(m => m.type === 'board.annotation' && m.action === 'undo'), '撤销应发给大屏');

    // Phone landscape and tablet layouts keep every control reachable.
    for (const size of [{width:844,height:390},{width:1024,height:768}]) {
      await phone.setViewportSize(size);
      await phone.waitForTimeout(100);
      for (const id of ['boardClose','boardPanButton','boardResetButton','boardEraserButton','boardUndoButton','boardClearButton','boardSwitchButton']) {
        const button = phone.locator('#'+id);
        await button.scrollIntoViewIfNeeded();
        const rect = await button.boundingBox();
        assert.ok(rect && rect.y >= 0 && rect.y+rect.height <= size.height+1, id+' outside viewport');
      }
    }
    await phone.screenshot({path:'ios-board-tablet.png'});
    await phone.setViewportSize({width:844,height:390});
    await phone.screenshot({path:'ios-board-landscape.png'});
    // Reopening must emit one begin/end pair, not invoke old board listeners.
    for (let i=0;i<3;i++) {
      await phone.locator('#boardClose').click();
      await phone.locator('#liveTools [data-board-mode="light"]').click();
    }
    const before = inbox.filter(m=>m.type==='board.annotation' && m.action==='begin').length;
    const box = await phone.locator('#boardCanvas').boundingBox();
    await phone.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await phone.waitForTimeout(100);
    assert.equal(inbox.filter(m=>m.type==='board.annotation' && m.action==='begin').length,before+1);

    // 关闭：手机收起板书、大屏一起关闭
    await phone.locator('#boardClose').click();
    await phone.waitForFunction(() => document.getElementById('boardSheet').hidden);
    const closed = inbox.filter(m => m.type === 'blackboard.state').pop();
    assert.equal(closed.active, false);

    assert.deepEqual(errors, []);
    console.log('PASS: iOS 画笔模式里的黑板/白板，手机可写并实时同步大屏');
  } finally {
    viewer?.close();
    await browser?.close();
    await server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
