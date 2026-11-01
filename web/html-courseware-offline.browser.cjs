// 网页课件（HTML）与手机信令解耦的回归测试：
// 手机锁屏/断线后，大屏必须继续显示并操作已在播放的 HTML 课件，
// 并且大屏刷新/重连后仍能通过 room.snapshot 恢复（不能当成 PDF 去加载）。
//
// 运行（本机已安装 Edge 与 playwright）：
//   set NODE_PATH=%APPDATA%\npm\node_modules\@playwright\cli\node_modules
//   node web/html-courseware-offline.browser.cjs
const { chromium } = require('playwright');
const { startTestServer } = require('../server/testSupport');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

const HTML = '<!doctype html><meta charset="utf-8"><title>网页测试</title>' +
  '<h1 id="ok">WEB COURSEWARE OK</h1><script>window.__mountAt = performance.timeOrigin</script>';

async function openTeacherPage(browser, base) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/`);
  return { context, page };
}

async function joinAndOpen(page, { base, code, url }) {
  await page.evaluate(async ({ base, code, url }) => {
    const socket = new WebSocket(`${base.replace(/^http/, 'ws')}/ws`);
    const send = message => socket.send(JSON.stringify(message));
    window.testTeacher = { socket, send };
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const joined = new Promise((resolve, reject) => {
      socket.onmessage = event => {
        const message = JSON.parse(event.data);
        if (message.type === 'join.accepted') resolve();
        if (message.type === 'join.rejected') reject(new Error(message.message));
      };
    });
    send({ type: 'teacher.join', code });
    await joined;
    send({ type: 'courseware.open', url, title: '网页测试', kind: 'html', page: 1 });
  }, { base, code, url });
}

async function htmlFrame(viewer) {
  await viewer.frameLocator('#htmlCoursewareFrame').locator('#ok').waitFor({ timeout: 5000 });
  const handle = await viewer.$('#htmlCoursewareFrame');
  const frame = await handle.contentFrame();
  assert.ok(frame, '网页课件 iframe 应该已经加载');
  return frame;
}

const waitTeacherOffline = viewer => viewer.waitForFunction(() => {
  const notice = document.getElementById('connectionNotice');
  return state.teacherConnected === false && notice && !notice.hidden &&
    notice.textContent.includes('手机连接中断');
}, null, { timeout: 8000 });

function isHtmlStageVisible() {
  return {
    active: htmlCourseware.active,
    htmlHidden: elements.htmlCourseware.hidden,
    barHidden: elements.htmlCoursewareBar.hidden,
    videoViewHidden: elements.videoView.hidden,
    joinViewHidden: elements.joinView.hidden,
    mode: state.presentationMode,
    endButtonHidden: elements.screenEndButton.hidden
  };
}

(async () => {
  const server = await startTestServer({
    withWeb: true,
    seed: async ({ coursewareRoot }) => {
      await fs.mkdir(coursewareRoot, { recursive: true });
      await fs.writeFile(path.join(coursewareRoot, 'web-test.html'), HTML);
    }
  });
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const viewerContext = await browser.newContext({ viewport: { width: 1600, height: 900 }, hasTouch: true });
    const viewer = await viewerContext.newPage();
    const errors = [];
    viewer.on('pageerror', error => errors.push(error.message));
    await viewer.addInitScript(() => { Element.prototype.requestFullscreen = async () => {}; });
    await viewer.goto(`${server.base}/`);
    await viewer.waitForFunction(() => !!state.roomCode);
    const code = await viewer.evaluate(() => state.roomCode);
    const htmlUrl = '/myclass/public/courseware/web-test.html';

    const first = await openTeacherPage(browser, server.base);
    await joinAndOpen(first.page, { base: server.base, code, url: htmlUrl });
    await viewer.waitForFunction(() => !elements.htmlCourseware.hidden);
    const frameBefore = await htmlFrame(viewer);
    const mountBefore = await frameBefore.evaluate(() => window.__mountAt);
    assert.equal(await frameBefore.locator('#ok').textContent(), 'WEB COURSEWARE OK');

    // 手机锁屏/断线：大屏不能回到首页，网页和它的运行时状态都要保留
    await first.context.close();
    await waitTeacherOffline(viewer);
    await viewer.waitForTimeout(300);
    assert.deepEqual(await viewer.evaluate(isHtmlStageVisible), {
      active: true, htmlHidden: false, barHidden: false,
      videoViewHidden: false, joinViewHidden: true,
      mode: 'waiting', endButtonHidden: false
    });
    const frameAfterOffline = await htmlFrame(viewer);
    assert.equal(await frameAfterOffline.evaluate(() => window.__mountAt), mountBefore,
      '手机断线不能让大屏重新加载网页课件');
    await viewer.screenshot({ path: path.join(process.env.TEMP || '.', 'myclass-html-offline-fixed.png') });

    // 手机上按不到时，大屏的兜底「结束投屏」必须能结束网页课件
    await viewer.locator('#screenEndButton').click();
    await viewer.waitForFunction(() => elements.joinView.hidden === false);
    assert.equal(await viewer.evaluate(() => htmlCourseware.active), false);
    assert.equal(await viewer.evaluate(() => state.presentationMode), 'waiting');

    // 手机恢复后重新打开同一网页：服务端回的是 room.snapshot，大屏要按 HTML 恢复
    const second = await openTeacherPage(browser, server.base);
    await joinAndOpen(second.page, { base: server.base, code, url: htmlUrl });
    await viewer.waitForFunction(() => state.teacherConnected === true && !elements.htmlCourseware.hidden);
    await htmlFrame(viewer);

    // 大屏刷新：同样通过 room.snapshot 恢复网页课件，不能落到 PDF 加载器
    await viewer.reload();
    await viewer.waitForFunction(() => !!state.roomCode);
    await viewer.waitForFunction(() => !elements.htmlCourseware.hidden, null, { timeout: 8000 });
    assert.equal(await viewer.evaluate(() => state.presentationMode), 'waiting');
    await htmlFrame(viewer);

    // 手机再次断线后，大屏右上角的「关闭」仍然可用
    await second.context.close();
    await waitTeacherOffline(viewer);
    await viewer.waitForTimeout(300);
    assert.equal(await viewer.evaluate(() => !elements.htmlCourseware.hidden), true);
    await viewer.locator('#htmlCoursewareClose').click();
    await viewer.waitForFunction(() => elements.joinView.hidden === false);
    assert.equal(await viewer.evaluate(() => htmlCourseware.active), false);

    assert.deepEqual(errors, []);
    console.log('html courseware offline test passed');
  } finally {
    await browser.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
