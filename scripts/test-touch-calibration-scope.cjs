// 校准数据是否在"选择班级后"对整个界面（含工具栏、弹窗按钮）生效。
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { startTestServer } = require('../server/testSupport');

const OFFSET = { dx: 24, dy: 16 };

async function calibrate(page) {
  await page.getByRole('button', { name: '触屏校准', exact: true }).click();
  await page.locator('#touchCalibrationStart').click();
  for (let i = 0; i < 5; i++) {
    const target = await page.locator('#touchCalibrationTarget').boundingBox();
    await page.mouse.click(target.x + target.width / 2 + OFFSET.dx, target.y + target.height / 2 + OFFSET.dy);
  }
  await page.locator('#touchCalibrationSave').waitFor({ state: 'visible' });
  await page.locator('#touchCalibrationSave').click();
  await page.waitForFunction(() => document.getElementById('touchCalibrationMessage').textContent.includes('已保存'));
}

async function main() {
  const server = await startTestServer({ withWeb: true });
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, hasTouch: true });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(server.base + '/');
    await page.waitForFunction(() => document.getElementById('roomCode').textContent.match(/^\d{4}$/));
    await calibrate(page);
    await page.reload();
    await page.waitForFunction(() => typeof TouchCalibration !== 'undefined');
    await page.getByRole('button', { name: '触屏校准', exact: true }).click();
    await page.locator('#touchCalibrationClose').click();

    // 1) 校准对画布生效
    await page.evaluate(() => showVideoView());
    await page.mouse.move(400, 300); await page.mouse.down(); await page.mouse.move(500, 350); await page.mouse.up();
    const ink = await page.evaluate(() => state.annotations.strokes[0]?.points[0] || null);
    // 笔迹点是 0..1 归一化坐标，换算回像素再和"校准后的位置"比对
    const inkPx = ink ? { x: ink.x * 1280, y: ink.y * 800 } : null;
    assert.ok(inkPx && Math.abs(inkPx.x - (400 - OFFSET.dx)) < 2 && Math.abs(inkPx.y - (300 - OFFSET.dy)) < 2,
      '画布笔迹应按校准点落笔：' + JSON.stringify(inkPx));

    // 2) 校准对工具栏按钮生效
    const tapOff = async (selector) => {
      const box = await page.locator(selector).boundingBox();
      const x = box.x + box.width - 2 + OFFSET.dx;
      const y = box.y + box.height / 2 + OFFSET.dy;
      const miss = await page.evaluate(({ x, y, selector }) =>
        !document.elementFromPoint(x, y)?.closest(selector), { x, y, selector });
      assert.ok(miss, `${selector}: 未校准时该点应打不到按钮`);
      await page.touchscreen.tap(x, y);
      if (await page.locator('#touchCalibrationChoice').isVisible()) {
        const keep = await page.locator('#touchCalibrationKeepOffset').boundingBox();
        await page.touchscreen.tap(keep.x + keep.width / 2 + OFFSET.dx, keep.y + keep.height / 2 + OFFSET.dy);
        await page.touchscreen.tap(x, y);
      }
      await page.waitForTimeout(80);
    };
    await tapOff('#annotationEraserButton');
    assert.equal(await page.evaluate(() => state.annotations.tool), 'eraser', '校准后应能点中板擦');
    // 点完不能留下绿色焦点描边（脚本 focus 会让 :focus-visible 成立）
    const ring = await page.evaluate(() => {
      const el = document.getElementById('annotationEraserButton');
      return { focused: document.activeElement === el, outline: getComputedStyle(el).outlineStyle };
    });
    assert.equal(ring.focused, false, '点按后不应把焦点移到按钮上');
    assert.equal(ring.outline, 'none', '点按后不应出现焦点描边：' + JSON.stringify(ring));
    await tapOff('#annotationColors [data-color="#0057B8"]');
    assert.equal(await page.evaluate(() => state.annotations.currentColor), '#0057B8', '校准后应能点中蓝色');
    await tapOff('#annotationLineToggle');
    assert.equal(await page.evaluate(() => state.annotations.lineMode), true, '校准后应能点中直线切换');

    // 3) 校准对工具栏以外的控件同样生效：插一个普通按钮（模拟弹窗里的按钮），按偏 24/16 点它
    const probe = await page.evaluate(({ dx, dy }) => {
      const button = document.createElement('button');
      button.id = 'scopeProbeButton';
      button.textContent = '探针';
      button.style.cssText = 'position:fixed;left:120px;top:120px;width:120px;height:44px;z-index:9999';
      button.dataset.hits = '0';
      button.addEventListener('click', () => { button.dataset.hits = String(Number(button.dataset.hits) + 1); });
      document.body.appendChild(button);
      const box = button.getBoundingClientRect();
      const raw = { x: box.x + box.width - 10 + dx, y: box.y + box.height / 2 + dy };
      return { raw, miss: !document.elementFromPoint(raw.x, raw.y)?.closest('#scopeProbeButton') };
    }, OFFSET);
    assert.ok(probe.miss, '未校准时该点应打不到按钮');
    await page.touchscreen.tap(probe.raw.x, probe.raw.y);
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.getElementById('scopeProbeButton').dataset.hits), '1',
      '工具栏以外的控件也应被校准命中，且只触发一次');
    // 4) 校准在"选择班级"后依然有效：模拟 setContext 重新加载
    await page.evaluate(() => TouchCalibration.setContext({ token: 'tok', classId: 'c1', name: '高一(1)班' }));
    await page.waitForTimeout(600);
    const after = await page.evaluate(() => {
      const e = TouchCalibration.eventFor(new PointerEvent('pointermove', { clientX: 500, clientY: 400 }));
      return [e.clientX, e.clientY];
    });
    assert.ok(Math.abs(after[0] - (500 - OFFSET.dx)) < 1.5 && Math.abs(after[1] - (400 - OFFSET.dy)) < 1.5,
      '选择班级后校准仍应生效：' + JSON.stringify(after));

    assert.deepEqual(errors, [], '页面脚本报错：' + errors.join(' | '));
    console.log(JSON.stringify({ ok: true }, null, 2));
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
