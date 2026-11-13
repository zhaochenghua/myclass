// 大屏工具栏"收起"按钮：模拟红外触摸屏的各种异常事件序列。
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { startTestServer } = require('../server/testSupport');

async function main() {
  const server = await startTestServer({ withWeb: true });
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(server.base + '/', { waitUntil: 'load' });
    await page.waitForFunction(() => !!state.roomCode);
    // 工具栏平时要进投屏/课件才显示，这里直接让它现身（只测按钮本身的判定逻辑）
    await page.evaluate(() => {
      const bar = document.getElementById('annotationToolbar');
      for (let el = bar; el && el !== document.body; el = el.parentElement) {
        el.removeAttribute('hidden');
        if (getComputedStyle(el).display === 'none') el.style.display = 'block';
      }
      bar.hidden = false;
      // 网页课件顶部按钮条平时也是 hidden，这里一并现身，用来验证它会跟着工具栏收起
      document.getElementById('htmlCoursewareBar').hidden = false;
    });
    const collapsed = () => page.evaluate(() => document.getElementById('annotationToolbar').classList.contains('is-collapsed'));
    const chromeHidden = () => page.evaluate(() => {
      const hidden = (id) => getComputedStyle(document.getElementById(id)).display === 'none';
      return { clock: hidden('clockIndicator'), conn: hidden('coursewareConnIndicator'), bar: hidden('htmlCoursewareBar') };
    });
    const tap = async (opts = {}) => {
      await page.evaluate(({ jitter = 0, cancel = false, ghost = false, gap = 0 }) => {
        const btn = document.getElementById('annotationToolbarCollapse');
        const box = btn.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        const ev = (type, id, dx, dy) => btn.dispatchEvent(new PointerEvent(type, {
          pointerId: id, pointerType: 'touch', isPrimary: id === 1, bubbles: true, cancelable: true,
          clientX: x + dx, clientY: y + dy, button: 0, buttons: type === 'pointerup' ? 0 : 1
        }));
        ev('pointerdown', 1, 0, 0);
        if (ghost) ev('pointerdown', 2, 6, 4);
        if (gap) { const end = performance.now() + gap; while (performance.now() < end) {} }
        if (cancel) { ev('pointercancel', 1, 0, 0); if (ghost) ev('pointerup', 2, 6, 4); return; }
        ev('pointerup', 1, jitter, jitter);
      }, opts);
    };

    // 1) 普通点按
    await tap();
    assert.equal(await collapsed(), true, '普通点按应能收起');
    assert.deepEqual(await chromeHidden(), { clock: true, conn: true, bar: true },
      '收起工具栏时左上角时间、右上角连接码、网页课件顶部按钮条应一起收起');
    await tap();
    assert.equal(await collapsed(), false, '再点一次应能展开');
    assert.deepEqual(await chromeHidden(), { clock: false, conn: false, bar: false },
      '展开工具栏后常驻浮层应恢复显示');

    // 2) 红外屏常见的手抖：落点偏移 8px 也要算有效
    await tap({ jitter: 8 });
    assert.equal(await collapsed(), true, '轻微滑移应仍能收起');
    await tap({ jitter: 8 });
    await page.waitForTimeout(60);

    // 3) 抬起事件被吞（pointercancel）也要生效
    await tap({ cancel: true });
    assert.equal(await collapsed(), true, '丢失 pointerup 时也应生效');
    await tap({ cancel: true });
    await page.waitForTimeout(60);

    // 4) 红外框多报一个触点（重影）：只认第一根手指，且只切一次
    await tap({ ghost: true });
    assert.equal(await collapsed(), true, '多触点重影不应被当成捏合取消');
    await tap({ ghost: true });
    await page.waitForTimeout(60);

    // 5) 快速连点两次（"收起后马上展开"）不能被防抖吞掉
    await tap();
    await tap({ gap: 50 });
    assert.equal(await collapsed(), false, '快速连点两次应切两次');

    assert.deepEqual(errors, [], `页面脚本报错：${errors.join(' | ')}`);
    console.log(JSON.stringify({ ok: true }, null, 2));
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
