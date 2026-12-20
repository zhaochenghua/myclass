// 登录后的「备课 / 上课 / 设置」主界面：默认页、胶囊切换、左右滑动、
// 备课入口与返回、设置持久化、用户切换及课堂内隐藏胶囊。
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startTestServer } = require('../server/testSupport');
const { openHomeTab } = require('./iosHomeTestHelpers.cjs');

(async () => {
  const server = await startTestServer({ withWeb: true });
  let browser, viewerContext;
  const engine = process.env.MYCLASS_WEBKIT ? 'webkit' : 'chromium';
  const output = path.join(os.tmpdir(), `myclass-ios-home-${engine}`);
  try {
    await fs.mkdir(output, { recursive: true });
    browser = engine === 'webkit' ? await webkit.launch({ headless: true })
      : await chromium.launch({ channel: 'msedge', headless: true });
    viewerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const viewer = await viewerContext.newPage();
    await viewer.goto(server.base + '/');
    await viewer.waitForFunction(() => typeof state !== 'undefined' && Boolean(state.roomCode));
    const code = await viewer.evaluate(() => state.roomCode);

    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block'
    });
    const errors = [];
    context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
    await context.addInitScript(() => {
      try { localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token')); } catch { /* 空白文档 */ }
    });
    const phone = await context.newPage();
    const openHome = () => phone.waitForFunction(() => {
      const home = document.getElementById('viewHome');
      const pager = document.getElementById('homePager');
      return home && !home.hidden && pager.clientWidth > 0;
    });

    const tabState = () => phone.evaluate(() => {
      const pager = document.getElementById('homePager');
      const selected = [...document.querySelectorAll('[data-home-tab]')]
        .find((tab) => tab.getAttribute('aria-selected') === 'true');
      return {
        tab: selected?.dataset.homeTab || '',
        scroll: pager.scrollLeft,
        width: pager.clientWidth,
        progress: getComputedStyle(document.querySelector('.home-capsule')).getPropertyValue('--home-progress').trim(),
        panes: [...document.querySelectorAll('[data-home-pane]')].map((pane) => [pane.dataset.homePane, pane.inert])
      };
    });
    const waitForTab = (tab) => phone.waitForFunction((name) => {
      const pager = document.getElementById('homePager');
      const tabEl = document.querySelector(`[data-home-tab="${name}"]`);
      const pane = document.querySelector(`[data-home-pane="${name}"]`);
      const index = [...document.querySelectorAll('[data-home-pane]')].indexOf(pane);
      return tabEl.getAttribute('aria-selected') === 'true' && !pane.inert
        && Math.abs(pager.scrollLeft - index * pager.clientWidth) < 2;
    }, tab);
    const assertCapsuleVisible = async () => {
      const box = await phone.locator('.home-capsule').boundingBox();
      assert.ok(box, '底部胶囊必须是可见且可定位的');
      assert.ok(box.x >= -1 && box.y >= -1 && box.x + box.width <= 391 && box.y + box.height <= 845,
        `底部胶囊超出屏幕：${JSON.stringify(box)}`);
    };
    const cdp = engine === 'chromium' ? await context.newCDPSession(phone) : null;
    const swipe = async (fromX, toX, y, target) => {
      if (cdp) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: fromX, y, id: 1 }] });
        for (let i = 1; i <= 10; i++) {
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchMove', touchPoints: [{ x: fromX + (toX - fromX) * i / 10, y, id: 1 }]
          });
          await phone.waitForTimeout(16);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        // WebKit 的 Playwright 不暴露 CDP 触摸注入；滚动同步逻辑仍可验证。
        await phone.evaluate((name) => {
          const pager = document.getElementById('homePager');
          const pane = document.querySelector(`[data-home-pane="${name}"]`);
          pager.scrollLeft = [...document.querySelectorAll('[data-home-pane]')].indexOf(pane) * pager.clientWidth;
        }, target);
      }
      await waitForTab(target);
    };

    // 1) 登录后默认停在中间的“上课”，顶部显示条让位给设置页，胶囊完整落在屏幕内。
    await phone.goto(server.base + '/ios/');
    await openHome();
    await waitForTab('class');
    assert.deepEqual((await tabState()).panes, [['prepare', true], ['class', false], ['settings', true]]);
    assert.deepEqual((await phone.locator('.home-tab > span').allInnerTexts()).map((text) => text.trim()), ['备课', '上课', '设置']);
    assert.equal(await phone.locator('#viewConnect').isVisible(), true);
    assert.equal(await phone.locator('.display-bar').isVisible(), false, '主界面不显示顶部方向条');
    await assertCapsuleVisible();
    await phone.screenshot({ path: path.join(output, 'home-class.png') });

    // 2) 左右滑动切换，点击标签也能切换；不会误触到旁边面板。
    await swipe(330, 60, 680, 'settings');
    assert.equal((await tabState()).progress, '2');
    await assertCapsuleVisible();
    await swipe(60, 330, 100, 'class');
    assert.equal((await tabState()).progress, '1');
    await openHomeTab(phone, 'prepare');
    assert.equal(await phone.locator('#prepareCourseware').isVisible(), true);
    assert.equal(await phone.locator('#prepareRecord').isVisible(), true);
    assert.equal(await phone.locator('#prepareAdmin').isVisible(), true);
    await phone.screenshot({ path: path.join(output, 'home-prepare.png') });

    // 3) 备课：课件管理返回备课，微课列表返回备课。
    await phone.locator('#prepareCourseware').click();
    await phone.waitForFunction(() => !document.getElementById('viewCoursewareList').hidden);
    assert.equal(await phone.locator('#viewHome').isHidden(), true);
    assert.equal(await phone.locator('.display-bar').isVisible(), true, '管理子页保留顶部显示条');
    await phone.locator('#cwListBack').click();
    await openHome();
    await waitForTab('prepare');
    assert.equal(await phone.locator('.display-bar').isVisible(), false);
    await phone.locator('#prepareRecord').click();
    await phone.waitForFunction(() => !document.getElementById('viewRecordList').hidden);
    assert.equal(await phone.locator('#viewHome').isHidden(), true);
    await phone.locator('#recordListBack').click();
    await openHome();
    await waitForTab('prepare');
    assert.equal(await phone.locator('.home-capsule').isVisible(), true);

    // 4) 后台管理：带登录态进入 admin.html，返回后落回备课并清理地址参数。
    await phone.locator('#prepareAdmin').click();
    await phone.waitForURL('**/admin.html?from=ios&home=prepare');
    assert.equal(await phone.evaluate(() => localStorage.getItem('admin_token')), 'alice-test-token');
    await phone.waitForFunction(() => !document.getElementById('mainPanel').hidden);
    await phone.locator('#homeButton').click();
    await phone.waitForFunction(() => location.pathname.endsWith('/ios/')
      && !document.getElementById('viewHome')?.hidden
      && !new URLSearchParams(location.search).has('home'));
    await waitForTab('prepare');
    assert.equal(await phone.evaluate(() => localStorage.getItem('myclass.ios.token')), JSON.stringify('alice-test-token'));
    assert.equal(await phone.evaluate(() => localStorage.getItem('admin_token')), null);
    assert.equal(await phone.locator('.display-bar').isVisible(), false);
    await phone.screenshot({ path: path.join(output, 'home-admin-return.png') });

    // 普通刷新不记忆上次标签，仍默认上课。
    await phone.reload();
    await openHome();
    await waitForTab('class');

    // 5) 设置：方向锁定/全屏入口、笔型笔粗和专用笔，并与书写页共享持久化状态。
    await openHomeTab(phone, 'settings');
    assert.equal((await phone.locator('#settingsUsername').innerText()).trim(), 'alice_test');
    assert.equal(await phone.locator('[data-settings-orientation="auto"]').getAttribute('aria-pressed'), 'true');
    await assertCapsuleVisible();
    await phone.locator('[data-settings-orientation="landscape"]').click();
    await phone.waitForFunction(() => document.getElementById('orientationRoot').dataset.rotated === 'true');
    await waitForTab('settings');
    assert.equal(await phone.locator('[data-settings-orientation="landscape"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await phone.locator('.display-bar').isVisible(), false);
    await assertCapsuleVisible();
    await phone.screenshot({ path: path.join(output, 'home-settings-landscape.png') });
    await phone.setViewportSize({ width: 844, height: 390 });
    await phone.waitForFunction(() => document.getElementById('orientationRoot').dataset.rotated === 'false');
    await waitForTab('settings');
    await phone.locator('[data-settings-orientation="portrait"]').click();
    await phone.waitForFunction(() => document.getElementById('orientationRoot').dataset.rotated === 'true');
    await phone.locator('[data-settings-orientation="auto"]').click();
    await phone.waitForFunction(() => document.getElementById('orientationRoot').dataset.rotated === 'false');
    await phone.setViewportSize({ width: 390, height: 844 });
    await openHomeTab(phone, 'settings');
    await phone.locator('#homeTabSettings').click();
    await waitForTab('settings');
    await phone.screenshot({ path: path.join(output, 'home-settings.png') });

    await phone.locator('[data-settings-pen-type="highlighter"]').click();
    await phone.locator('[data-settings-pen-width="2"]').click();
    assert.equal(await phone.locator('[data-settings-pen-type="highlighter"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await phone.locator('[data-settings-pen-width="2"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await phone.evaluate(() => localStorage.getItem('myclass.penType')), 'highlighter');
    assert.equal(await phone.evaluate(() => localStorage.getItem('myclass.penWidth')), '6');
    await phone.locator('#settingsStylusOnly').click();
    await phone.locator('.app-dialog-confirm').waitFor();
    assert.match(await phone.locator('.app-dialog-message').innerText(), /只能用设备识别的手写笔书写/);
    await phone.locator('.app-dialog-confirm').click();
    assert.equal(await phone.locator('#settingsStylusOnly').getAttribute('aria-checked'), 'true');
    assert.equal(await phone.evaluate(() => localStorage.getItem('myclass.stylusOnly')), 'true');
    assert.equal((await phone.locator('#stylusOnlyButton').innerText()).trim(), '专用笔：开');

    // 6) 切换用户需要确认；重新登录后默认回上课，但设备级的方向/笔设置保留。
    await phone.locator('#settingsSwitchUser').click();
    await phone.locator('.app-dialog-confirm').click();
    await phone.waitForFunction(() => !document.getElementById('viewAuth').hidden);
    assert.equal(await phone.evaluate(() => localStorage.getItem('myclass.ios.token')), null);
    assert.equal(await phone.locator('.display-bar').isVisible(), true, '登录页恢复顶部显示条');
    await phone.locator('#authUsername').fill('alice_test');
    await phone.locator('#authPassword').fill('test1234');
    await phone.locator('#authLogin').click();
    await openHome();
    await waitForTab('class');
    await openHomeTab(phone, 'settings');
    assert.equal(await phone.locator('[data-settings-pen-type="highlighter"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await phone.locator('[data-settings-pen-width="2"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await phone.locator('#settingsStylusOnly').getAttribute('aria-checked'), 'true');
    assert.equal(await phone.locator('[data-settings-orientation="auto"]').getAttribute('aria-pressed'), 'true');
    await phone.locator('#settingsStylusOnly').click();
    await phone.locator('.app-dialog-confirm').click();

    // 7) 连接课堂进入功能菜单后主壳与胶囊消失；下课回到上课标签。
    await openHomeTab(phone, 'class');
    await phone.locator('#roomCodeInput').fill(code);
    await phone.locator('#connectButton').click();
    await phone.locator('#viewMenu').waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await phone.locator('#viewHome').isHidden(), true);
    assert.equal(await phone.locator('.home-capsule').isVisible(), false);
    assert.equal(await phone.locator('.display-bar').isVisible(), true, '课堂菜单保留原来的顶部显示条');
    assert.equal((await phone.locator('#stylusOnlyButton').innerText()).trim(), '专用笔：关');
    await phone.screenshot({ path: path.join(output, 'class-menu.png') });
    await phone.locator('#menuDisconnect').click();
    await openHome();
    await waitForTab('class');
    assert.equal(await phone.locator('.home-capsule').isVisible(), true);
    assert.equal(await phone.locator('.display-bar').isVisible(), false);
    assert.equal(await phone.locator('#viewConnect').isVisible(), true);
    await phone.screenshot({ path: path.join(output, 'home-after-class.png') });

    assert.deepEqual(errors, []);
    console.log(`PASS iOS 主界面：默认上课、滑动切换、备课返回、后台返回备课、设置持久化、切换用户与课堂隐藏胶囊。Screenshots: ${output}`);
  } finally {
    await viewerContext?.close();
    await browser?.close();
    await server.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
