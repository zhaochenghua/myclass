// 白板上的板擦必须用白色盖印；切回黑板后旧印子要跟着变深色
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true });
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => { Element.prototype.requestFullscreen = async () => {}; });
    await page.goto(server.base + '/');
    await page.waitForFunction(() => /^\d{4}$/.test(document.getElementById('roomCode').textContent));
    await page.evaluate(() => { showVideoView(); toggleBlackboard(true, 'light'); });

    // 在 (300,300)-(700,300) 画一笔，再用板擦在 (500,300) 附近擦掉
    const box = await page.locator('#blackboardCanvas').boundingBox();
    await page.mouse.move(box.x + 300, box.y + 300);
    await page.mouse.down();
    await page.mouse.move(box.x + 700, box.y + 300, { steps: 12 });
    await page.mouse.up();
    await page.evaluate(() => setBlackboardTool('eraser'));
    await page.mouse.move(box.x + 500, box.y + 300);
    await page.mouse.down();
    await page.mouse.move(box.x + 520, box.y + 300, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(300);

    const sample = () => page.evaluate(() => {
      const canvas = document.getElementById('blackboardCanvas');
      const ctx = canvas.getContext('2d');
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const data = ctx.getImageData(Math.round(500 * ratio), Math.round(300 * ratio), 1, 1).data;
      return [data[0], data[1], data[2]];
    });

    const light = await sample();
    assert.ok(light[0] > 230 && light[1] > 230 && light[2] > 230, '白板上擦过的地方应是白色：' + light);

    await page.evaluate(() => toggleBlackboard(true, 'dark'));
    await page.waitForTimeout(300);
    const dark = await sample();
    assert.ok(dark[0] < 90 && dark[1] < 90 && dark[2] < 90, '切回黑板后旧擦痕应变成深色：' + dark);
    console.log('PASS: 板擦跟随黑板/白板主题', JSON.stringify({ light, dark }));
  } finally {
    await browser.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
