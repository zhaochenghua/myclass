// Administrator view of every account's missing fonts. The font endpoints are
// mocked so the test runs on a platform without fontconfig; the admin account
// itself is real and is added to the isolated server's user table.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHmac } = require('node:crypto');
const { startTestServer } = require('../server/testSupport');

const TEST_SECRET = 'isolated-roster-validation-secret';

(async () => {
  const server = await startTestServer({
    withWeb: true,
    seed: async ({ serverRoot }) => {
      const file = path.join(serverRoot, 'data', 'users.json');
      const users = JSON.parse(await fs.readFile(file, 'utf8'));
      users.push({
        id: 'admin-test', username: 'admin_test', role: 'admin', token: 'admin-test-token',
        passwordHash: createHmac('sha256', TEST_SECRET).update('test1234').digest('hex'),
        createdAt: new Date().toISOString(), lastLoginAt: new Date().toISOString()
      });
      await fs.writeFile(file, JSON.stringify(users));
    }
  });
  const output = path.join(os.tmpdir(), 'myclass-admin-font-missing-all-proof');
  await fs.mkdir(output, { recursive: true });
  let browser;
  try {
    browser = await chromium.launch({ headless: true,
      ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'msedge' }) });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem('admin_token', 'admin-test-token');
      window.__copiedFont = '';
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async text => { window.__copiedFont = text; } }
      });
    });

    const fontItems = [{ family: '思源黑体 CN', styles: ['Bold', 'Regular'], source: 'system' }];
    let ownMissing = [
      { family: '方正小标宋简体', coursewareCount: 2, titles: ['语文课件', '数学课件'] }
    ];
    let allMissing = [
      { family: '方正小标宋简体', coursewareCount: 3, owners: [
        { name: '张老师', coursewareCount: 2 }, { name: '李老师', coursewareCount: 1 }
      ] },
      { family: 'Ink Free', coursewareCount: 1, owners: [{ name: '张老师', coursewareCount: 1 }] },
      { family: 'Calibri', coursewareCount: 1, owners: [{ name: '共享课件', coursewareCount: 1 }] }
    ];
    let ownPending = 1;
    let allPending = 2;
    const regenerateRequests = [];
    await page.route('**/api/fonts**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === 'POST' && url.pathname.endsWith('/regenerate')) {
        regenerateRequests.push(url.search);
        const scope = url.searchParams.get('scope');
        if (scope === 'all') {
          allMissing = [];
          allPending = 0;
          ownMissing = [];
          ownPending = 0;
        }
        return route.fulfill({ json: { supported: true,
          regenerated: [{ id: 'cw-1', title: '语文课件' }, { id: 'cw-2', title: '数学课件' }],
          failed: [], remaining: 0 } });
      }
      if (request.method() === 'POST') {
        return route.fulfill({ status: 201, json: { duplicate: false, faces: [{ family: '方正小标宋简体', style: 'Regular' }] } });
      }
      return route.fulfill({ json: {
        supported: true, maxBytes: 64 * 1024 * 1024, items: fontItems,
        missingFonts: ownMissing, missingCourseware: ownMissing.length ? 2 : 0,
        pendingRegeneration: ownPending, scanPending: 0,
        allMissingFonts: allMissing, allMissingCourseware: allMissing.length ? 5 : 0,
        allPendingRegeneration: allPending
      } });
    });

    await page.goto(`${server.base}/admin.html`);
    const fontTab = page.locator('#adminTabs .tab-btn[data-tab="fonts"]');
    await fontTab.click();
    await page.waitForFunction(() => !document.getElementById('fontAllMissingPanel').hidden);

    assert.match(await fontTab.innerText(), /字体管理（缺 3 种）/, 'the tab must use the site-wide count for administrators');
    assert.match(await page.locator('#fontTableBody').innerText(), /Bold \/ Regular/, 'the table must show the server-provided canonical styles');
    assert.match(await page.locator('#fontAllMissingCount').innerText(), /3 种，影响 5 个课件/);
    const allText = await page.locator('#fontAllMissingList').innerText();
    assert.match(allText, /方正小标宋简体/);
    assert.match(allText, /Ink Free/);
    assert.match(allText, /Calibri/);
    assert.match(allText, /涉及账号：张老师 2 个、李老师 1 个/);
    assert.match(allText, /共享课件 1 个/);
    assert.equal(await page.locator('#fontAllMissingList .font-copy-button').count(), 3);
    assert.equal(await page.locator('#fontMissingList .font-copy-button').count(), 1);
    await page.locator('#fontAllMissingList .font-copy-button').first().click();
    await page.waitForFunction(() => window.__copiedFont === '方正小标宋简体');
    await page.waitForFunction(() => document.querySelector('#fontAllMissingList .font-copy-button').textContent === '已复制');
    assert.equal(await page.locator('#fontAllMissingList .font-copy-button').first().innerText(), '已复制');

    // The campus admin page is served over plain HTTP, where navigator.clipboard
    // is unavailable; the textarea + execCommand fallback must still copy.
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      window.__copiedFallback = '';
      document.execCommand = command => {
        if (command !== 'copy') return false;
        const textareas = [...document.querySelectorAll('textarea')];
        window.__copiedFallback = textareas.at(-1)?.value || '';
        return true;
      };
    });
    await page.locator('#fontAllMissingList .font-copy-button').nth(1).click();
    await page.waitForFunction(() => window.__copiedFallback === 'Ink Free');
    assert.equal(await page.locator('#fontMissingPanel').isVisible(), true, 'the per-account panel stays available');
    assert.match(await page.locator('#regenerateAllFontsButton').innerText(), /重新生成全站待更新课件（2）/);
    await page.screenshot({ path: path.join(output, 'fonts-missing-all.png'), fullPage: true });

    await page.locator('#regenerateAllFontsButton').click();
    await page.waitForFunction(() => document.getElementById('fontAllRegenerateStatus').textContent.includes('已重新生成 2 个课件'));
    assert.equal(regenerateRequests.length, 1);
    assert.match(regenerateRequests[0], /scope=all/);
    assert.match(regenerateRequests[0], /force=1/);
    assert.equal(await page.locator('#fontAllMissingPanel').isVisible(), false,
      'the site-wide prompt disappears once every account is fixed');

    // A non-administrator must never receive the site-wide panel.
    const userPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await userPage.addInitScript(() => localStorage.setItem('admin_token', 'alice-test-token'));
    await userPage.route('**/api/fonts**', route => route.fulfill({ json: {
      supported: true, maxBytes: 64 * 1024 * 1024, items: fontItems,
      missingFonts: [], missingCourseware: 0, pendingRegeneration: 0, scanPending: 0
    } }));
    await userPage.goto(`${server.base}/admin.html`);
    await userPage.locator('#adminTabs .tab-btn[data-tab="fonts"]').click();
    await userPage.waitForFunction(() => document.getElementById('fontFileInput').disabled === false);
    assert.equal(await userPage.locator('#fontAllMissingPanel').isVisible(), false,
      'ordinary teachers must not see the site-wide panel');
    assert.deepEqual(errors, []);
    console.log(`PASS: administrator site-wide missing-font overview and all-account regeneration. Screenshots: ${output}`);
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
