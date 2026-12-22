// 未全屏时「备课 / 上课」都显示全屏按钮，全屏后隐藏；按 iPhone、iPad 的横竖屏
// 检查全屏按钮、连接码面板、三张备课入口、设置页和底部胶囊的布局是否越界或重叠。
// 横屏分别覆盖原生全屏与“铺满网页”兜底（微信等不支持元素全屏的环境）。
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startTestServer } = require('../server/testSupport');
const { openHomeTab } = require('./iosHomeTestHelpers.cjs');

const PROFILES = [
  { name: 'iphone-portrait-390x844', label: 'iPhone 竖屏', width: 390, height: 844, fillFallback: false },
  { name: 'iphone-landscape-844x390', label: 'iPhone 横屏', width: 844, height: 390, fillFallback: true },
  { name: 'iphone-se-portrait-375x667', label: 'iPhone SE 竖屏', width: 375, height: 667, fillFallback: false },
  { name: 'iphone-se-landscape-667x375', label: 'iPhone SE 横屏', width: 667, height: 375, fillFallback: true },
  { name: 'ipad-portrait-768x1024', label: 'iPad 竖屏', width: 768, height: 1024, fillFallback: false },
  { name: 'ipad-landscape-1024x768', label: 'iPad 横屏', width: 1024, height: 768, fillFallback: true }
];

async function waitHomeReady(page) {
  await page.waitForFunction(() => {
    const home = document.getElementById('viewHome');
    const pager = document.getElementById('homePager');
    return home && !home.hidden && pager.clientWidth > 0;
  });
}

async function waitFullscreenState(page, hidden) {
  await page.waitForFunction((value) => [...document.querySelectorAll('[data-home-fullscreen]')]
    .every((button) => button.hidden === value), hidden);
}

async function fullscreenFlags(page) {
  return page.evaluate(() => ({
    native: Boolean(document.fullscreenElement || document.webkitFullscreenElement),
    fillPage: document.getElementById('orientationRoot').dataset.immersive === 'true'
  }));
}

async function assertFullscreenState(page, isFullscreen) {
  const flags = await fullscreenFlags(page);
  if (isFullscreen) assert.ok(flags.native || flags.fillPage, '应已进入原生全屏或铺满网页兜底');
  else assert.ok(!flags.native && !flags.fillPage, '退出后不应残留全屏状态');
}

async function assertFullscreenButtons(page, isFullscreen) {
  const buttons = await page.evaluate(() => [...document.querySelectorAll('[data-home-fullscreen]')].map((button) => {
    const rect = button.getBoundingClientRect();
    return {
      hidden: button.hidden,
      display: getComputedStyle(button).display,
      rects: button.getClientRects().length,
      label: button.getAttribute('aria-label'),
      text: button.innerText.trim(),
      width: rect.width,
      height: rect.height
    };
  }));
  assert.equal(buttons.length, 2, '备课、上课各应有一个全屏按钮');
  assert.deepEqual(buttons.map((item) => item.label), ['全屏显示备课界面', '全屏显示上课界面']);
  for (const item of buttons) {
    assert.equal(item.text, '全屏');
    assert.equal(item.hidden, isFullscreen, isFullscreen ? '全屏后按钮必须隐藏' : '未全屏时必须显示按钮');
    if (isFullscreen) {
      assert.equal(item.display, 'none');
      assert.equal(item.rects, 0);
    } else {
      assert.notEqual(item.display, 'none');
    }
  }
}

async function assertActiveFullscreenButton(page, tab) {
  const info = await page.evaluate((name) => {
    const pane = document.querySelector(`[data-home-pane="${name}"]`);
    const button = pane.querySelector('[data-home-fullscreen]');
    const heading = pane.querySelector('.home-heading h1');
    const panel = pane.querySelector('.panel');
    const rect = button.getBoundingClientRect();
    return {
      visible: !button.hidden && getComputedStyle(button).display !== 'none' && rect.width > 0,
      left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
      width: rect.width, height: rect.height,
      vw: innerWidth, vh: innerHeight,
      beforeNext: heading ? rect.bottom <= heading.getBoundingClientRect().top + 1
        : panel ? rect.bottom <= panel.getBoundingClientRect().top + 1 : false
    };
  }, tab);
  assert.equal(info.visible, true, `${tab} 未全屏时全屏按钮应可见`);
  assert.ok(info.width >= 48 && info.height >= 28, `${tab} 全屏按钮触控区域过小：${JSON.stringify(info)}`);
  assert.ok(info.left >= 0 && info.top >= 0 && info.right <= info.vw + 1 && info.bottom <= info.vh + 1,
    `${tab} 全屏按钮超出视口：${JSON.stringify(info)}`);
  assert.ok(info.beforeNext, `${tab} 全屏按钮与正文重叠：${JSON.stringify(info)}`);
}

async function layoutSnapshot(page, tab) {
  return page.evaluate((name) => {
    const vw = innerWidth, vh = innerHeight;
    const pane = document.querySelector(`[data-home-pane="${name}"]`);
    const paneRect = pane.getBoundingClientRect();
    const capsule = document.querySelector('.home-capsule').getBoundingClientRect();
    const root = document.getElementById('orientationRoot');
    const panel = pane.querySelector('.panel');
    const toolbar = pane.querySelector('.home-pane-toolbar');
    const first = name === 'prepare' ? pane.querySelector('.prepare-card')
      : name === 'settings' ? pane.querySelector('.settings-card') : panel;
    const firstRect = first.getBoundingClientRect();
    const items = [...pane.querySelectorAll('.home-scroll > *, .prepare-card, .settings-card, .panel, .home-fullscreen')]
      .filter((element) => element.getClientRects().length > 0);
    const overflowX = items.filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left < -1 || rect.right > vw + 1;
    }).map((element) => ({
      tag: element.tagName,
      id: element.id,
      className: typeof element.className === 'string' ? element.className : '',
      rect: (() => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right }; })()
    }));
    const panelRect = panel?.getBoundingClientRect();
    return {
      vw, vh,
      tab: [...document.querySelectorAll('[data-home-tab]')]
        .find((button) => button.getAttribute('aria-selected') === 'true')?.dataset.homeTab || '',
      rotated: root.dataset.rotated,
      homeActive: root.dataset.homeActive,
      docOverflowX: Math.max(document.documentElement.scrollWidth - vw, document.body.scrollWidth - vw),
      pane: {
        left: paneRect.left, right: paneRect.right, top: paneRect.top, bottom: paneRect.bottom,
        scrollWidth: pane.scrollWidth, clientWidth: pane.clientWidth,
        scrollHeight: pane.scrollHeight, clientHeight: pane.clientHeight
      },
      capsule: {
        left: capsule.left, right: capsule.right, top: capsule.top, bottom: capsule.bottom,
        width: capsule.width, height: capsule.height
      },
      first: { left: firstRect.left, right: firstRect.right, top: firstRect.top },
      panelBottom: panelRect ? panelRect.bottom : null,
      panelCenterDelta: panelRect ? (panelRect.left + panelRect.right) / 2 - vw / 2 : null,
      toolbarHeight: toolbar ? toolbar.getBoundingClientRect().height : null,
      overflowX
    };
  }, tab);
}

async function checkPaneLayout(page, tab, { fullscreen, screenshotPath = '' }) {
  await openHomeTab(page, tab);
  await page.evaluate((name) => {
    const pane = document.querySelector(`[data-home-pane="${name}"]`);
    pane.scrollTop = 0;
  }, tab);
  await page.waitForTimeout(70);

  const snapshot = await layoutSnapshot(page, tab);
  const where = `${tab}${fullscreen ? ' 全屏' : ' 非全屏'} ${snapshot.vw}x${snapshot.vh}`;
  assert.equal(snapshot.rotated, 'false', `${where} 不应发生虚拟旋转`);
  assert.equal(snapshot.homeActive, 'true', `${where} 主界面状态标记丢失`);
  assert.equal(snapshot.tab, tab, `${where} 面板与选中标签不一致`);
  assert.ok(snapshot.docOverflowX <= 1, `${where} 页面出现横向溢出 ${snapshot.docOverflowX}px`);
  assert.ok(snapshot.pane.scrollWidth <= snapshot.pane.clientWidth + 1,
    `${where} 面板内部横向溢出：${JSON.stringify(snapshot.pane)}`);
  assert.deepEqual(snapshot.overflowX, [], `${where} 有元素超出左右边界：${JSON.stringify(snapshot.overflowX)}`);
  assert.ok(snapshot.pane.left >= -1 && snapshot.pane.right <= snapshot.vw + 1, `${where} 面板超出视口`);
  assert.ok(snapshot.capsule.width > 0 && snapshot.capsule.left >= 0 && snapshot.capsule.right <= snapshot.vw + 1
    && snapshot.capsule.top >= 0 && snapshot.capsule.bottom <= snapshot.vh + 1,
    `${where} 底部胶囊超出视口：${JSON.stringify(snapshot.capsule)}`);
  assert.ok(snapshot.first.left >= -1 && snapshot.first.right <= snapshot.vw + 1 && snapshot.first.top >= -1,
    `${where} 首屏主要内容被裁切：${JSON.stringify(snapshot.first)}`);
  if (tab === 'class') {
    assert.ok(Math.abs(snapshot.panelCenterDelta) <= 1.5, `${where} 连接码面板未水平居中 ${snapshot.panelCenterDelta}px`);
    if (fullscreen) assert.ok(snapshot.toolbarHeight <= 0.5, `${where} 全屏按钮隐藏后仍保留占位 ${snapshot.toolbarHeight}px`);
    if (snapshot.pane.scrollHeight <= snapshot.pane.clientHeight + 1) {
      assert.ok(snapshot.panelBottom <= snapshot.capsule.top - 4,
        `${where} 连接码面板被胶囊遮挡：panel=${snapshot.panelBottom}, capsule=${snapshot.capsule.top}`);
    }
  }

  // 滚动到底：最后一段内容必须完整停在胶囊上方；不能靠遮挡或裁切隐藏。
  await page.evaluate((name) => {
    const pane = document.querySelector(`[data-home-pane="${name}"]`);
    pane.scrollTop = pane.scrollHeight;
  }, tab);
  await page.waitForTimeout(70);
  const bottom = await page.evaluate((name) => {
    const pane = document.querySelector(`[data-home-pane="${name}"]`);
    const capsule = document.querySelector('.home-capsule').getBoundingClientRect();
    const target = name === 'prepare' ? pane.querySelector('.home-footnote')
      : name === 'settings' ? pane.querySelector('.settings-card:last-child') : pane.querySelector('.panel');
    const rect = target.getBoundingClientRect();
    return {
      left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
      capTop: capsule.top, vw: innerWidth, scrollTop: pane.scrollTop,
      maxScroll: pane.scrollHeight - pane.clientHeight
    };
  }, tab);
  assert.ok(bottom.left >= -1 && bottom.right <= bottom.vw + 1, `${where} 底部内容横向越界：${JSON.stringify(bottom)}`);
  assert.ok(bottom.bottom <= bottom.capTop - 4,
    `${where} 滚动到底后内容仍被胶囊遮挡或裁切：${JSON.stringify(bottom)}`);
  if (tab === 'class' && bottom.maxScroll <= 1) {
    assert.ok(bottom.top >= -1, `${where} 滚到底后连接码面板顶部被错误裁切：${JSON.stringify(bottom)}`);
  }

  // 还原顶部位置，截屏保留正常阅读状态。全屏兜底提示条是临时浮层，
  // 等它自动消失后再截图，避免把正常内容的可读性误判成遮挡。
  await page.evaluate((name) => {
    const pane = document.querySelector(`[data-home-pane="${name}"]`);
    pane.scrollTop = 0;
  }, tab);
  await page.waitForTimeout(50);
  if (screenshotPath) {
    await page.locator('#toast').waitFor({ state: 'hidden', timeout: 3200 }).catch(() => {});
    await page.screenshot({ path: screenshotPath });
  }
}

(async () => {
  const server = await startTestServer({ withWeb: true });
  let browser;
  const engine = process.env.MYCLASS_WEBKIT ? 'webkit' : 'chromium';
  const output = path.join(os.tmpdir(), `myclass-ios-home-fullscreen-${engine}`);
  const failures = [];
  try {
    await fs.mkdir(output, { recursive: true });
    browser = engine === 'webkit' ? await webkit.launch({ headless: true })
      : await chromium.launch({ channel: 'msedge', headless: true });

    for (const profile of PROFILES) {
      const context = await browser.newContext({
        viewport: { width: profile.width, height: profile.height },
        hasTouch: true,
        serviceWorkers: 'block'
      });
      const errors = [];
      context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
      try {
        await context.addInitScript(({ disableNative }) => {
          try { localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token')); } catch { /* 空白文档 */ }
          if (disableNative) {
            Element.prototype.requestFullscreen = undefined;
            Element.prototype.webkitRequestFullscreen = undefined;
          }
        }, { disableNative: profile.fillFallback });
        const page = await context.newPage();
        await page.goto(server.base + '/ios/');
        await waitHomeReady(page);
        assert.deepEqual(page.viewportSize(), { width: profile.width, height: profile.height });

        // 非全屏：备课和上课都有按钮，首屏内容正常。
        await waitFullscreenState(page, false);
        await assertFullscreenButtons(page, false);
        await assertFullscreenState(page, false);
        await checkPaneLayout(page, 'class', { fullscreen: false,
          screenshotPath: path.join(output, `${profile.name}-class-normal.png`) });
        await assertActiveFullscreenButton(page, 'class');
        await checkPaneLayout(page, 'prepare', { fullscreen: false,
          screenshotPath: path.join(output, `${profile.name}-prepare-normal.png`) });
        await assertActiveFullscreenButton(page, 'prepare');

        // 第一次从上课页的全屏按钮进入；全屏中切到备课、设置，显示随之同步。
        await openHomeTab(page, 'class');
        await page.locator('#homePaneClass [data-home-fullscreen]').click();
        await waitFullscreenState(page, true);
        await assertFullscreenButtons(page, true);
        await assertFullscreenState(page, true);
        await checkPaneLayout(page, 'class', { fullscreen: true,
          screenshotPath: path.join(output, `${profile.name}-class-fullscreen.png`) });
        await checkPaneLayout(page, 'prepare', { fullscreen: true,
          screenshotPath: path.join(output, `${profile.name}-prepare-fullscreen.png`) });
        await openHomeTab(page, 'settings');
        await page.waitForFunction(() => document.getElementById('settingsFullscreen').textContent === '退出全屏');
        await checkPaneLayout(page, 'settings', { fullscreen: true,
          screenshotPath: path.join(output, `${profile.name}-settings-fullscreen.png`) });
        await page.locator('#settingsFullscreen').scrollIntoViewIfNeeded();
        await page.waitForTimeout(60);
        const exitButton = await page.locator('#settingsFullscreen').boundingBox();
        assert.ok(exitButton && exitButton.x >= 0 && exitButton.y >= 0
          && exitButton.x + exitButton.width <= profile.width + 1
          && exitButton.y + exitButton.height <= profile.height + 1, '退出全屏按钮滚入视口后必须完整可见');

        // 从设置页退出全屏：状态、文案和两个按钮都恢复。
        await page.locator('#settingsFullscreen').click();
        await waitFullscreenState(page, false);
        await assertFullscreenButtons(page, false);
        await assertFullscreenState(page, false);
        await page.waitForFunction(() => document.getElementById('settingsFullscreen').textContent === '全屏显示');
        await openHomeTab(page, 'prepare');
        await assertActiveFullscreenButton(page, 'prepare');
        await openHomeTab(page, 'class');
        await assertActiveFullscreenButton(page, 'class');

        // 第二次从备课页的全屏按钮进入，验证另一个入口和另一组页面顺序。
        await openHomeTab(page, 'prepare');
        await page.locator('#homePanePrepare [data-home-fullscreen]').click();
        await waitFullscreenState(page, true);
        await assertFullscreenButtons(page, true);
        await assertFullscreenState(page, true);
        await checkPaneLayout(page, 'prepare', { fullscreen: true });
        await checkPaneLayout(page, 'class', { fullscreen: true });
        await openHomeTab(page, 'settings');
        await page.locator('#settingsFullscreen').click();
        await waitFullscreenState(page, false);
        await assertFullscreenButtons(page, false);
        await assertFullscreenState(page, false);
        await openHomeTab(page, 'class');
        await assertActiveFullscreenButton(page, 'class');

        assert.deepEqual(errors, [], '页面运行报错');
        console.log(`PASS ${profile.label} ${profile.width}x${profile.height}：未全屏/全屏按钮、备课/上课/设置排版、胶囊安全间距正常`);
      } catch (error) {
        failures.push(`[${profile.name}] ${error.stack || error.message}`);
        const [page] = context.pages();
        if (page) await page.screenshot({ path: path.join(output, `${profile.name}-FAILED.png`) }).catch(() => {});
      } finally {
        await context.close();
      }
    }
    if (failures.length) throw new Error(`全屏布局验证失败：\n\n${failures.join('\n\n')}`);
    console.log(`PASS iPhone / iPad 横竖屏全屏入口与布局验证。Screenshots: ${output}`);
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
