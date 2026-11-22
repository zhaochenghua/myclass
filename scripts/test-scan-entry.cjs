const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true });
  const output = path.resolve(process.env.MYCLASS_SCAN_PROOF || path.join(os.tmpdir(), 'myclass-scan-entry-proof'));
  await fs.mkdir(output, { recursive: true });
  let browser;
  let screen, phone;
  const errors = [];
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const screenContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.60',
      serviceWorkers: 'block' });
    for (const context of [screenContext, phoneContext]) {
      context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    }
    // Detect even a brief unwanted choice screen during saved-token restoration.
    await phoneContext.addInitScript(() => {
      window.authPrompts = 0;
      new MutationObserver(records => {
        for (const record of records) {
          if (record.target.id === 'viewAuth' && record.attributeName === 'hidden' && !record.target.hidden) window.authPrompts++;
        }
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
    });
    screen = await screenContext.newPage();
    await screen.goto(server.base + '/');
    await screen.waitForFunction(() => /^\d{4}$/.test(document.getElementById('roomCode').textContent));
    await screen.locator('#classroomQr').evaluate(image => image.decode());
    const qr = async () => new URL(await screen.locator('#classroomQr').getAttribute('src'), server.base + '/');
    const scanUrl = async () => {
      const url = await qr();
      return `${server.base}/ios/?code=${url.searchParams.get('code')}&entry=${url.searchParams.get('entry')}`;
    };
    const firstQr = await qr();
    await screen.screenshot({ path: path.join(output, 'screen-qr.png') });
    phone = await phoneContext.newPage();
    await phone.goto(await scanUrl());
    await phone.locator('#viewAuth').waitFor({ state: 'visible' });
    assert.equal(await phone.locator('#authGuest').isVisible(), true);
    assert.match(await phone.locator('#authHint').textContent(), /请选择登录或不登录使用/);
    assert.equal(await phone.locator('#viewConnect').isVisible(), false);
    await phone.screenshot({ path: path.join(output, 'phone-choice.png') });
    await phone.locator('#authGuest').click();
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    assert.match(await phone.locator('#menuVersion').textContent(), /临时使用/);
    const guestToken = await phone.evaluate(() => JSON.parse(sessionStorage.getItem('myclass.ios.guest')).token);
    assert.equal(await phone.evaluate(() => localStorage.getItem('myclass.ios.token')), null);
    await phone.screenshot({ path: path.join(output, 'phone-guest.png') });
    await phone.reload();
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    assert.equal(await phone.evaluate(() => window.authPrompts), 0);
    await phone.locator('#menuDisconnect').click();
    await phone.locator('#viewAuth').waitFor({ state: 'visible' });
    await screen.waitForFunction(old => document.getElementById('classroomQr').src !== old, firstQr.href);
    assert.equal((await fetch(server.base + '/api/auth/me', { headers: { Authorization: `Bearer ${guestToken}` } })).status, 401);
    assert.equal(await phone.evaluate(() => sessionStorage.getItem('myclass.ios.guest')), null);
    assert.equal(await screen.locator('#endLessonButton').isVisible(), false);

    await phone.goto(await scanUrl());
    await phone.locator('#authUsername').fill('alice_test');
    await phone.locator('#authPassword').fill('test1234');
    await phone.locator('#authLogin').click();
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    const token = await phone.evaluate(() => JSON.parse(localStorage.getItem('myclass.ios.token')));
    assert.equal(token, 'alice-test-token');
    await phone.goto(await scanUrl());
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    assert.equal(await phone.evaluate(() => window.authPrompts), 0, 'saved token must bypass the choice screen');
    assert.equal(await phone.locator('#viewConnect').isVisible(), false);
    await phone.screenshot({ path: path.join(output, 'phone-auto-login.png') });
    const previousQr = (await qr()).href;
    await screen.locator('#endLessonButton').click();
    await phone.locator('#viewConnect').waitFor({ state: 'visible' });
    await screen.waitForFunction(old => document.getElementById('classroomQr').src !== old, previousQr);
    assert.equal(await phone.evaluate(() => JSON.parse(localStorage.getItem('myclass.ios.token'))), token);

    // A new scan with the retained token enters immediately again.
    await phone.goto(await scanUrl());
    await phone.locator('#viewMenu').waitFor({ state: 'visible' });
    assert.equal(await phone.evaluate(() => window.authPrompts), 0);
    // Invalid tokens fall back to the choices while retaining the scanned room.
    await phone.evaluate(() => localStorage.setItem('myclass.ios.token', JSON.stringify('expired-token')));
    await phone.reload();
    await phone.locator('#viewAuth').waitFor({ state: 'visible' });
    assert.equal(await phone.locator('#authGuest').isVisible(), true);
    assert.deepEqual(errors, []);
    console.log(`PASS: QR home, WeChat-shaped browser, guest choice/direct entry/reload/end, regular login and prompt-free token reuse, expired-token choices. Evidence: ${output}`);
  } catch (error) {
    for (const [name, page] of [['screen', screen], ['phone', phone]]) if (page) {
      await page.screenshot({ path: path.join(output, `${name}-failure.png`) }).catch(() => {});
      console.error(name, await page.evaluate(() => ({ url: location.href, text: document.body.innerText })).catch(() => ({})));
    }
    console.error('Browser errors:', errors);
    throw error;
  } finally { await browser?.close(); await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
