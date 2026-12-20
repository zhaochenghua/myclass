// 专用笔开启且处于画笔模式时：手指点按课件左半边向前翻页、右半边向后翻页；
// 双指滑动翻页保持可用，单指拖动不会误翻页；关闭专用笔后单指仍只用于书写。
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { PDFDocument, rgb } = require('../server/node_modules/pdf-lib');
const { startTestServer } = require('../server/testSupport');

const engine = process.env.MYCLASS_WEBKIT ? 'webkit' : 'chromium';

async function buildDeck() {
  const pdf = await PDFDocument.create();
  for (let number = 1; number <= 3; number++) {
    const page = pdf.addPage([1280, 540]);
    page.drawRectangle({ x: 0, y: 0, width: 1280, height: 540, color: rgb(0.93, 0.96, 1) });
    page.drawText(`Paging test ${number}`, { x: 70, y: 270, size: 72, color: rgb(0.05, 0.2, 0.42) });
  }
  return Buffer.from(await pdf.save());
}

/** 向课件舞台注入与真机 TouchEvent 同形的触点（直接触摸，不是手写笔） */
async function gesture(page, steps) {
  await page.evaluate((frames) => {
    const stage = document.getElementById('cwStage');
    const rect = stage.getBoundingClientRect();
    const make = (frame) => frame.map(([nx, ny], index) => ({
      identifier: index + 1,
      clientX: rect.left + rect.width * nx,
      clientY: rect.top + rect.height * ny,
      target: stage,
      touchType: 'direct'
    }));
    const fire = (type, touches, changed = touches) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'touches', { value: touches });
      Object.defineProperty(event, 'changedTouches', { value: changed });
      stage.dispatchEvent(event);
    };
    fire('touchstart', make(frames[0]));
    for (let i = 1; i < frames.length; i++) fire('touchmove', make(frames[i]));
    fire('touchend', [], make(frames.at(-1)));
  }, steps);
}

async function tapSide(page, side) {
  const x = side === 'left' ? 0.2 : 0.8;
  await gesture(page, [[[x, 0.5]]]);
}

async function oneFingerDrag(page, fromX, toX) {
  const steps = [];
  for (let i = 0; i <= 6; i++) steps.push([[fromX + (toX - fromX) * i / 6, 0.5]]);
  await gesture(page, steps);
}

async function twoFingerSwipe(page, fromX, toX) {
  const steps = [];
  for (let i = 0; i <= 6; i++) {
    const dx = (toX - fromX) * i / 6;
    steps.push([[fromX + dx - 0.05, 0.5], [fromX + dx + 0.05, 0.5]]);
  }
  await gesture(page, steps);
}

(async () => {
  const server = await startTestServer({ withWeb: true });
  let browser, viewerContext, phoneContext;
  const output = path.join(os.tmpdir(), `myclass-pen-page-${engine}`);
  try {
    await fs.mkdir(output, { recursive: true });
    browser = engine === 'webkit' ? await webkit.launch({ headless: true })
      : await chromium.launch({ channel: 'msedge', headless: true });
    const pdfBytes = await buildDeck();
    const routeDeck = async (context) => {
      await context.route('**/pen-paging.pdf', (route) => route.fulfill({ contentType: 'application/pdf', body: pdfBytes }));
      await context.route('**/pen-paging.pdf.metadata*', (route) => route.fulfill({
        json: { conversion: { slideCount: 3, statePages: [1, 2, 3], videos: [] } }
      }));
    };

    viewerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await routeDeck(viewerContext);
    const viewer = await viewerContext.newPage();
    const errors = [];
    viewer.on('pageerror', (error) => errors.push(`viewer: ${error.message}`));
    await viewer.goto(server.base + '/');
    await viewer.waitForFunction(() => typeof state !== 'undefined' && Boolean(state.roomCode));
    const code = await viewer.evaluate(() => state.roomCode);

    phoneContext = await browser.newContext({
      viewport: { width: 1024, height: 768 }, hasTouch: true, serviceWorkers: 'block'
    });
    await routeDeck(phoneContext);
    await phoneContext.addInitScript(() => {
      try {
        localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token'));
        localStorage.setItem('myclass.stylusOnly', 'true');
      } catch { /* 空白文档 */ }
    });
    const source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
    await phoneContext.route('**/ios/js/app.js?*', (route) => route.fulfill({
      contentType: 'application/javascript',
      body: source + '\nwindow.penPageProbe={state,openCourseware,setStylusOnly};'
    }));
    const phone = await phoneContext.newPage();
    phone.on('pageerror', (error) => errors.push(`phone: ${error.message}`));
    await phone.goto(server.base + '/ios/');
    await phone.waitForFunction(() => !document.getElementById('viewHome').hidden);
    await phone.locator('#roomCodeInput').fill(code);
    await phone.locator('#connectButton').click();
    await phone.locator('#viewMenu').waitFor({ state: 'visible', timeout: 10000 });

    await phone.evaluate((url) => window.penPageProbe.openCourseware({ id: 'pen-paging', url, title: '专用笔翻页测试' }),
      server.base + '/pen-paging.pdf');
    const currentPage = () => phone.evaluate(() => window.penPageProbe.state.courseware?.page || 0);
    const waitPage = (number) => phone.waitForFunction((target) => {
      const current = window.penPageProbe?.state;
      return current?.screen === 'CoursewarePlay' && current.courseware?.page === target
        && current.cwPdf?.renderedPage === target && current.cwPdf?.rendering === false;
    }, number, { timeout: 8000 });
    await waitPage(1);
    assert.equal(await phone.evaluate(() => window.penPageProbe.state.cwPdf.pageCount), 3);
    assert.equal(await phone.evaluate(() => localStorage.getItem('myclass.stylusOnly')), 'true');

    // 进入画笔模式：未开启专用笔时单指是写字；开启后手指不能写字，但可以单指点按翻页。
    await phone.locator('#cwPenButton').click();
    await phone.waitForFunction(() => window.penPageProbe.state.cwBoard?.penMode === true);
    assert.equal(await currentPage(), 1);

    // 点击页面右半边 → 下一页；点击左半边 → 上一页。
    await tapSide(phone, 'right');
    await waitPage(2);
    assert.equal(await currentPage(), 2, '专用笔开启时点击页面右侧应向后翻页');
    await tapSide(phone, 'left');
    await waitPage(1);
    assert.equal(await currentPage(), 1, '专用笔开启时点击页面左侧应向前翻页');
    await phone.screenshot({ path: path.join(output, 'page-1.png') });

    // 单指横向拖动仍用于平移手势，不能在画笔模式里误触发滑动翻页。
    await oneFingerDrag(phone, 0.62, 0.38);
    await phone.waitForTimeout(220);
    assert.equal(await currentPage(), 1, '专用笔开启时单指拖动不应翻页');

    // 原有双指滑动翻页必须保留：双指左滑下一页，双指右滑上一页。
    await twoFingerSwipe(phone, 0.68, 0.44);
    await waitPage(2);
    assert.equal(await currentPage(), 2, '双指左滑仍应向后翻页');
    await twoFingerSwipe(phone, 0.38, 0.62);
    await waitPage(1);
    assert.equal(await currentPage(), 1, '双指右滑仍应向前翻页');

    // 关闭专用笔后，画笔模式下单指回到书写用途，点击左右侧都不应翻页。
    await phone.evaluate(() => window.penPageProbe.setStylusOnly(false));
    await tapSide(phone, 'right');
    await phone.waitForTimeout(250);
    assert.equal(await currentPage(), 1, '关闭专用笔后画笔模式单指点按不应翻页');
    await phone.evaluate(() => window.penPageProbe.setStylusOnly(true));
    await tapSide(phone, 'right');
    await waitPage(2);
    assert.equal(await currentPage(), 2, '重新开启专用笔后单指点按应恢复翻页');

    // 到末页继续点右侧保持末页，不会越界。
    await tapSide(phone, 'right');
    await waitPage(3);
    await tapSide(phone, 'right');
    await phone.waitForTimeout(200);
    assert.equal(await currentPage(), 3, '末页继续向后翻页应停在末页');

    assert.deepEqual(errors, [], `页面脚本报错：${errors.join(' | ')}`);
    console.log(`PASS ${engine}: 专用笔下课件单指点按左右翻页、双指滑动翻页保留，单指拖动与关闭专用笔后不误翻页。Screenshots: ${output}`);
  } finally {
    await viewerContext?.close();
    await phoneContext?.close();
    await browser?.close();
    await server.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
