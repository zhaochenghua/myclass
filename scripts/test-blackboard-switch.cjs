// 手机端开关大屏「黑板/白板」：信令转发 + 大屏状态回传 + 字段清洗。
// 浏览器集成测试，需要 Playwright 与 Edge/Chrome。
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true });
  const wsUrl = server.base.replace(/^http/, 'ws') + '/ws';
  let browser, page, teacher;
  const received = [];
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'msedge' }) });
    page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => { Element.prototype.requestFullscreen = async () => {}; });
    await page.goto(server.base + '/');
    await page.waitForFunction(() => /^\d{4}$/.test(document.getElementById('roomCode').textContent));
    const code = await page.evaluate(() => document.getElementById('roomCode').textContent.trim());

    teacher = new WebSocket(wsUrl);
    teacher.on('message', raw => {
      const message = JSON.parse(raw.toString());
      received.push(message);
    });
    await once(teacher, 'open');
    teacher.send(JSON.stringify({ type: 'teacher.join', code }));
    for (let i = 0; i < 40 && !received.some(m => m.type === 'join.accepted'); i += 1) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(received.some(m => m.type === 'join.accepted'), '教师端应能加入课堂');
    await page.waitForFunction(() => true);

    const send = async (payload) => {
      const before = received.length;
      teacher.send(JSON.stringify(payload));
      await new Promise(resolve => setTimeout(resolve, 250));
      return received.slice(before);
    };
    const state = async () => page.evaluate(() => ({
      active: state.blackboard.active,
      background: state.blackboard.background,
      overlayHidden: document.getElementById('blackboardOverlay').hidden,
      light: document.getElementById('blackboardOverlay').classList.contains('is-light'),
      button: document.getElementById('blackboardBackgroundButton').textContent.trim()
    }));

    // 1) 打开黑板
    let echoed = await send({ type: 'blackboard.state', active: true, background: 'dark' });
    let now = await state();
    assert.equal(now.active, true, '大屏应进入黑板');
    assert.equal(now.overlayHidden, false);
    assert.equal(now.light, false, '默认是黑板（深色）');
    assert.ok(echoed.some(m => m.type === 'viewer.blackboard.state' && m.active === true && m.background === 'dark'),
      '大屏应回传黑板状态给手机端');

    // 2) 切成白板（保持打开）
    echoed = await send({ type: 'blackboard.state', active: true, background: 'light' });
    now = await state();
    assert.equal(now.active, true);
    assert.equal(now.light, true, '应切换成白板');
    assert.equal(now.button, '白板');
    assert.ok(echoed.some(m => m.type === 'viewer.blackboard.state' && m.background === 'light'));

    // 3) 关闭
    echoed = await send({ type: 'blackboard.state', active: false, background: 'light' });
    now = await state();
    assert.equal(now.active, false, '应关闭黑板/白板');
    assert.equal(now.overlayHidden, true);
    assert.ok(echoed.some(m => m.type === 'viewer.blackboard.state' && m.active === false));

    // 4) 非法字段要清洗掉（不能被任意字段带进来）
    echoed = await send({ type: 'blackboard.state', active: 'yes', background: 'evil', token: 'secret' });
    now = await state();
    assert.equal(now.active, false, 'active 非布尔值应视为关闭');
    const sanitized = echoed.find(m => m.type === 'viewer.blackboard.state');
    assert.ok(sanitized, '应收到清洗后的回传');
    assert.equal(sanitized.background, 'dark', 'background 非法值应回落成 dark');

    // 5) 大屏本地切白板，手机端应收到回传（工具栏只在投屏画面里可见）
    await send({ type: 'blackboard.state', active: false });
    await page.evaluate(() => showVideoView());
    await page.locator('#blackboardToggleButton').click();
    await page.waitForTimeout(200);
    await page.locator('#blackboardBackgroundButton').click();
    await page.waitForTimeout(250);
    const local = received.filter(m => m.type === 'viewer.blackboard.state').pop();
    assert.equal(local.active, true, '大屏本地打开也要回传');
    assert.equal(local.background, 'light', '大屏本地切白板也要回传');

    // 6) 教师端不能冒充大屏
    const denied = await send({ type: 'viewer.blackboard.state', active: true, background: 'light' });
    assert.ok(denied.some(m => m.type === 'error' && /教室端/.test(m.message)), '教师端不能发送 viewer.* 消息');

    assert.deepEqual(errors, []);
    console.log('PASS: 手机端开关黑板/白板，大屏状态回传与字段清洗');
  } finally {
    teacher?.close();
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
