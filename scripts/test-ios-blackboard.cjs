// iOS 端开关大屏「黑板/白板」：点击发出的信令、以及大屏回传后的按钮同步。
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true });
  const wsUrl = server.base.replace(/^http/, 'ws') + '/ws';
  let browser, viewer, phone;
  const viewerInbox = [];
  try {
    // 大屏端（viewer）先加入，拿到 4 位连接码
    viewer = new WebSocket(wsUrl);
    viewer.on('message', raw => viewerInbox.push(JSON.parse(raw.toString())));
    await once(viewer, 'open');
    viewer.send(JSON.stringify({ type: 'viewer.join' }));
    for (let i = 0; i < 60 && !viewerInbox.some(m => m.type === 'room.created'); i += 1) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const code = viewerInbox.find(m => m.type === 'room.created')?.code;
    assert.ok(code, '大屏端应拿到连接码');

    browser = process.env.MYCLASS_WEBKIT
      ? await webkit.launch({ headless: true })
      : await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' });
    const errors = [];
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    await context.addInitScript(() => {
      try { localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token')); } catch { /* 空白文档没有 storage */ }
    });
    phone = await context.newPage();
    await phone.goto(`${server.base}/ios/`);
    await phone.waitForFunction(() => !document.getElementById('viewConnect').hidden);
    await phone.locator('#roomCodeInput').fill(code);
    await phone.locator('#connectButton').click();
    await phone.waitForFunction(() => !document.getElementById('viewMenu').hidden);

    // iOS 是 ES module，state 不是全局变量：只从 DOM 读按钮状态
    const boardState = async () => phone.evaluate(() => ({
      labels: Array.from(document.querySelectorAll('[data-board-mode]')).map(b => ({
        mode: b.dataset.boardMode, text: b.textContent.trim(), active: b.classList.contains('is-active'), disabled: b.disabled
      }))
    }));
    const incoming = () => viewerInbox.filter(m => m.type === 'blackboard.state');

    // 1) 菜单页点「黑板」：发给大屏，按钮变成"关闭黑板"
    await phone.locator('#viewMenu [data-board-mode="dark"]').click();
    await phone.waitForTimeout(250);
    const first = incoming().pop();
    assert.deepEqual({ active: first.active, background: first.background }, { active: true, background: 'dark' });
    let now = await boardState();
    const menuDark = now.labels.find(l => l.mode === 'dark');
    assert.equal(menuDark.text, '关闭黑板', '菜单页黑板按钮应变成关闭黑板：' + JSON.stringify(now.labels));
    assert.ok(menuDark.active, '菜单页按钮应显示为激活状态：' + JSON.stringify(now.labels));

    // 2) 大屏回传：切成白板（模拟大屏端本地切换）
    viewer.send(JSON.stringify({ type: 'viewer.blackboard.state', active: true, background: 'light' }));
    await phone.waitForTimeout(300);
    now = await boardState();
    const menuLight = now.labels.find(l => l.mode === 'light');
    assert.equal(menuLight.text, '关闭白板', '手机端应跟随大屏切到白板：' + JSON.stringify(now.labels));
    assert.ok(menuLight.active, '白板按钮应变为激活');
    assert.equal(now.labels.find(l => l.mode === 'dark').text, '黑板', '黑板按钮应恢复未激活文案');

    // 3) 再点「白板」：关闭
    await phone.locator('#viewMenu [data-board-mode="light"]').click();
    await phone.waitForTimeout(250);
    const last = incoming().pop();
    assert.deepEqual({ active: last.active, background: last.background }, { active: false, background: 'light' });
    now = await boardState();
    assert.ok(now.labels.every(l => !l.active), '关闭后所有按钮都不应处于激活态');

    // 4) 直播页也有同一组开关
    await phone.locator('#menuCamera').click();
    await phone.waitForFunction(() => !document.getElementById('viewLive').hidden);
    await phone.waitForTimeout(300);
    const liveCount = await phone.locator('#liveTools [data-board-mode]').count();
    assert.equal(liveCount, 2, '直播页应有两个板书开关');
    await phone.locator('#liveTools [data-board-mode="dark"]').click();
    await phone.waitForTimeout(250);
    const live = incoming().pop();
    assert.equal(live.active, true);
    assert.equal(live.background, 'dark');

    assert.deepEqual(errors, []);
    console.log('PASS: iOS 端开关黑板/白板，菜单页与直播页同步');
  } finally {
    viewer?.close();
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
