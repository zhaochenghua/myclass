const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startTestServer } = require('../server/testSupport');
const { openHomeTab } = require('./iosHomeTestHelpers.cjs');

(async () => {
  const server = await startTestServer({ withWeb: true });
  let browser, viewerBrowser;
  const output = process.env.MYCLASS_AUTH_PROOF || path.join(os.tmpdir(), 'myclass-ios-registration');
  await fs.mkdir(output, { recursive: true });
  try {
    browser = process.env.MYCLASS_WEBKIT ? await webkit.launch({ headless: true })
      : await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' });
    const errors = [], posts = [];
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    context.on('request', request => { if (request.method() === 'POST' && /\/api\/auth\//.test(request.url())) posts.push(request.url().split('/').at(-1)); });
    const phone = await context.newPage();
    await phone.goto(server.base + '/ios/');
    await phone.locator('#viewAuth').waitFor({ state: 'visible' });
    assert.equal(await phone.locator('#authTitle').textContent(), '登录上课');
    assert.equal(await phone.locator('#authLogin').isVisible(), true);
    assert.equal(await phone.locator('#authGuest').isVisible(), false);
    assert.equal(await phone.locator('#authRegister').isVisible(), false);
    assert.equal(await phone.locator('#authConfirmField').isVisible(), false);
    assert.equal(await phone.locator('#authShowRegister').evaluate(el => el.classList.contains('btn')), false, 'registration is a text link');
    await phone.screenshot({ path: path.join(output, 'login.png') });

    await phone.locator('#authShowRegister').click();
    assert.deepEqual(posts, [], 'opening registration must not submit anything');
    assert.equal(await phone.locator('#authTitle').textContent(), '注册账号');
    assert.equal(await phone.locator('#authLogin').isVisible(), false);
    assert.equal(await phone.locator('#authConfirmField').isVisible(), true);
    assert.match(await phone.locator('#authUsernameHint').textContent(), /姓名/);
    assert.equal(await phone.locator('#authPassword').getAttribute('autocomplete'), 'new-password');
    await phone.screenshot({ path: path.join(output, 'register.png') });
    await phone.locator('#authRegister').click();
    assert.equal(await phone.locator('#authUsernameError').isVisible(), true);
    assert.equal(await phone.evaluate(() => document.activeElement.id), 'authUsername');
    await phone.locator('#authUsername').fill('张 老师');
    await phone.locator('#authPassword').fill('test1234');
    await phone.locator('#authPasswordConfirm').fill('test1234');
    await phone.locator('#authRegister').click();
    assert.match(await phone.locator('#authUsernameError').textContent(), /中英文/);
    await phone.locator('#authUsername').fill('张老师');
    await phone.locator('#authPassword').fill('123');
    await phone.locator('#authRegister').click();
    assert.match(await phone.locator('#authPasswordError').textContent(), /至少需要 4 位/);
    await phone.locator('#authPassword').fill('test1234');
    await phone.locator('#authPasswordConfirm').fill('');
    await phone.locator('#authRegister').click();
    assert.match(await phone.locator('#authPasswordConfirmError').textContent(), /再次输入/);
    await phone.locator('#authPasswordConfirm').fill('different');
    await phone.locator('#authPasswordConfirm').press('Enter');
    assert.match(await phone.locator('#authPasswordConfirmError').textContent(), /不一致/);
    assert.equal(await phone.locator('#authPasswordConfirm').getAttribute('aria-invalid'), 'true');
    assert.deepEqual(posts, [], 'invalid registration must not reach the server');
    await phone.locator('[data-password-toggle="authPassword"]').click();
    assert.equal(await phone.locator('#authPassword').getAttribute('type'), 'text');
    assert.equal(await phone.locator('#authPassword').inputValue(), 'test1234');
    await phone.locator('[data-password-toggle="authPassword"]').click();
    assert.equal(await phone.locator('#authPassword').getAttribute('type'), 'password');

    await phone.locator('#authUsername').fill('alice_test');
    await phone.locator('#authPasswordConfirm').fill('test1234');
    await phone.locator('#authRegister').click();
    await phone.waitForFunction(() => document.getElementById('authUsernameError').textContent.includes('已注册'));
    assert.equal(await phone.evaluate(() => document.activeElement.id), 'authUsername');
    assert.equal(await phone.locator('#authUsername').inputValue(), 'alice_test');
    await phone.locator('#authBackToLogin').click();
    assert.equal(await phone.locator('#authPassword').inputValue(), '', 'changing form clears passwords');
    assert.equal(await phone.locator('#authPasswordConfirm').inputValue(), '');
    assert.equal(await phone.locator('#authUsername').inputValue(), 'alice_test');
    assert.equal(await phone.locator('#authPassword').getAttribute('autocomplete'), 'current-password');
    await phone.locator('#authPassword').fill('wrong-password');
    await phone.locator('#authPassword').press('Enter');
    await phone.locator('#authError').waitFor({ state: 'visible' });
    assert.match(await phone.locator('#authError').textContent(), /账号或密码不正确/);
    assert.equal(await phone.locator('#authUsername').inputValue(), 'alice_test');
    await phone.locator('#authPassword').fill('test1234');
    await phone.locator('#authPassword').press('Enter');
    await phone.locator('#viewConnect').waitFor({ state: 'visible' });
    assert.deepEqual(posts, ['register', 'login', 'login']);
    await openHomeTab(phone, 'settings');
    await phone.locator('#settingsSwitchUser').click();
    await phone.locator('.app-dialog-confirm').click();
    await phone.locator('#viewAuth').waitFor({ state: 'visible' });

    // The primary actions stay login/guest; registration preserves the QR room.
    viewerBrowser = process.env.MYCLASS_WEBKIT ? await chromium.launch({ channel: 'msedge', headless: true }) : browser;
    const viewer = await viewerBrowser.newPage({ viewport: { width: 1280, height: 800 } });
    await viewer.goto(server.base + '/');
    await viewer.waitForFunction(() => /^\d{4}$/.test(document.getElementById('roomCode').textContent));
    const qr = new URL(await viewer.locator('#classroomQr').getAttribute('src'), server.base + '/');
    const scan = server.base + '/ios/' + qr.search;
    await phone.goto(scan);
    await phone.locator('#viewAuth').waitFor({ state: 'visible' });
    assert.equal(await phone.locator('#authGuest').isVisible(), true);
    assert.equal(await phone.locator('#authRegister').isVisible(), false);
    assert.equal(await phone.locator('#authGuest').textContent(), '不登录上课');
    await phone.screenshot({ path: path.join(output, 'scan-login.png') });
    await phone.locator('#authShowRegister').click();
    assert.equal(await phone.locator('#authGuest').isVisible(), false);
    assert.equal(await phone.locator('#authRegister').textContent(), '注册并上课');

    for (const size of [{ width: 390, height: 844 }, { width: 375, height: 568 }, { width: 844, height: 390 }, { width: 568, height: 320 }, { width: 768, height: 1024 }]) {
      await phone.setViewportSize(size);
      for (const id of ['authUsername', 'authPassword', 'authPasswordConfirm', 'authRegister', 'authBackToLogin']) {
        const control = phone.locator('#' + id); await control.scrollIntoViewIfNeeded();
        const r = await control.boundingBox();
        assert.ok(r && r.x >= -1 && r.y >= -1 && r.x + r.width <= size.width + 1 && r.y + r.height <= size.height + 1,
          `${id} unreachable at ${size.width}x${size.height}: ${JSON.stringify(r)}`);
      }
    }
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.locator('#displayOrientation').click();
    await phone.locator('[data-display-mode="landscape"]').click();
    assert.equal(await phone.locator('#orientationRoot').getAttribute('data-rotated'), 'true');
    for (const id of ['authUsername', 'authPasswordConfirm', 'authRegister', 'authBackToLogin']) {
      const control = phone.locator('#' + id); await control.scrollIntoViewIfNeeded();
      const r = await control.boundingBox();
      assert.ok(r && r.x >= -1 && r.y >= -1 && r.x + r.width <= 391 && r.y + r.height <= 845, id + ' clipped during manual landscape');
    }
    await phone.screenshot({ path: path.join(output, 'register-landscape.png') });
    await phone.locator('#displayOrientation').click();
    await phone.locator('[data-display-mode="auto"]').click();
    await phone.locator('#authUsername').fill('陈老师');
    await phone.locator('#authPassword').fill('class2026');
    await phone.locator('#authPasswordConfirm').fill('class2026');
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await phone.route('**/api/auth/register', async route => { await gate; await route.continue(); });
    const registering = phone.waitForRequest('**/api/auth/register');
    await phone.locator('#authPasswordConfirm').press('Enter');
    await registering;
    assert.equal(await phone.locator('#authBackToLogin').isDisabled(), true);
    assert.equal(await phone.locator('#authRegister').isDisabled(), true);
    assert.equal(await phone.locator('#authGuest').isDisabled(), true);
    await phone.evaluate(() => document.getElementById('authForm').requestSubmit());
    release();
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    assert.deepEqual(posts, ['register', 'login', 'login', 'register'], 'prevent duplicate submits and accidental login/guest calls');
    const token = await phone.evaluate(() => JSON.parse(localStorage.getItem('myclass.ios.token')));
    assert.match(token, /^[a-f0-9]{64}$/);
    assert.match(await phone.locator('#menuVersion').textContent(), /陈老师/);
    const me = await context.request.get(server.base + '/api/auth/me', { headers: { Authorization: 'Bearer ' + token } });
    assert.equal((await me.json()).temporary, false);
    assert.equal(await phone.locator('#authPassword').inputValue(), '');
    assert.equal(await phone.locator('#authPasswordConfirm').inputValue(), '');
    await phone.goto(scan);
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    assert.equal(await phone.locator('#viewAuth').isVisible(), false, 'saved credentials still skip choices');

    // Network failures preserve all input and permit a retry on the same form.
    const retryContext = await browser.newContext({ serviceWorkers: 'block' });
    const retry = await retryContext.newPage();
    await retry.goto(server.base + '/ios/');
    await retry.locator('#viewAuth').waitFor({ state: 'visible' });
    await retry.locator('#authShowRegister').click();
    await retry.locator('#authUsername').fill('网络老师');
    await retry.locator('#authPassword').fill('test1234');
    await retry.locator('#authPasswordConfirm').fill('test1234');
    await retry.route('**/api/auth/register', route => route.abort('failed'));
    await retry.locator('#authRegister').click();
    await retry.locator('#authError').waitFor({ state: 'visible' });
    assert.match(await retry.locator('#authError').textContent(), /填写内容已保留/);
    assert.equal(await retry.locator('#authUsername').inputValue(), '网络老师');
    assert.equal(await retry.locator('#authPasswordConfirm').inputValue(), 'test1234');
    assert.equal(await retry.locator('#authRegister').isEnabled(), true);
    await retry.unroute('**/api/auth/register');
    await retry.locator('#authRegister').click();
    await retry.locator('#viewConnect').waitFor({ state: 'visible' });
    await retryContext.close();
    assert.deepEqual(errors, []);
    console.log('PASS: secondary registration link, separate form, validation/confirmation/visibility, duplicate username and login, Enter submission, busy guard, QR direct join, saved token, network retry and 5 viewport sizes. Evidence: ' + output);
  } finally {
    if (viewerBrowser !== browser) await viewerBrowser?.close();
    await browser?.close(); await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
