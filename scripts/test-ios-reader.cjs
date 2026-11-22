const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startTestServer } = require('../server/testSupport');

function pdfFixture() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', ''];
  const colors = ['0.8 0.1 0.1', '0.1 0.6 0.2', '0.1 0.3 0.8', '0.9 0.6 0.1', '0.6 0.1 0.7', '0.1 0.7 0.8'];
  const kids = [];
  colors.forEach((color, index) => {
    const page = objects.length + 1; kids.push(`${page} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${page + 1} 0 R >>`);
    const content = `${color} rg 0 0 595 842 re f\n1 1 1 rg 24 24 547 794 re f\n${color} rg 50 600 495 150 re f\n${Array.from({length:index + 1}, (_, i) => `50 ${550 - i * 50} 400 20 re f`).join('\n')}\n`;
    objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`);
  });
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(pdf); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; return offset;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  return Buffer.from(pdf + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

(async () => {
  const server = await startTestServer({ withWeb: true });
  const output = path.join(os.tmpdir(), 'myclass-ios-reader-proof'); await fs.mkdir(output, { recursive: true });
  let browser, viewerBrowser;
  try {
    browser = process.env.MYCLASS_WEBKIT ? await webkit.launch({headless:true}) : await chromium.launch({channel:'msedge',headless:true});
    if (process.env.MYCLASS_WEBKIT) viewerBrowser = await chromium.launch({channel:'msedge',headless:true});
    for (const viewport of [{width:390,height:844},{width:375,height:568},{width:768,height:1024},{width:1024,height:768},{width:844,height:390},{width:1180,height:820}]) {
      const context = await browser.newContext({ viewport, hasTouch:true, serviceWorkers:'block' });
      const errors = [];
      context.on('page', page => page.on('pageerror', error => { errors.push(error.message); console.error('Browser:',error.message); }));
      await context.addInitScript(() => {
        try {
          localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token'));
          localStorage.setItem('myclass.ios.screen_orientation', JSON.stringify('landscape'));
        } catch { /* Opaque media frames have no storage. */ }
      });
      const item = {id:'reader',url:server.base+'/reader.pdf',title:'A4 连续文档与动画课件测试',createdAt:new Date().toISOString(),size:5000};
      await context.route('**/reader.pdf', route => route.fulfill({ contentType:'application/pdf',body:pdfFixture() }));
      await context.route('**/reader.pdf.metadata*', route => route.fulfill({json:{conversion:{slideCount:5,statePages:[1,1,3,4,4,5]},videos:[]}}));
      await context.route('**/api/courseware', route => route.fulfill({json:{items:[item]}}));
      const source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
      await context.route('**/ios/js/app.js?*', route => route.fulfill({contentType:'application/javascript',body:source + '\nwindow.probe = {state,openCourseware,connectToRoom,showMenu,layoutRect,layoutPoint};'}));
      // Windows WebKit has no WebRTC; the classroom viewer runs in Edge while iOS uses WebKit.
      // Playwright's SW-blocking shim throws in the viewer's sandboxed iframe.
      // Give the display its own context; keep teacher requests interceptable.
      const viewerContext = await (viewerBrowser || browser).newContext({serviceWorkers:'allow'});
      {
        await viewerContext.route('**/reader.pdf', route => route.fulfill({contentType:'application/pdf',body:pdfFixture()}));
        await viewerContext.route('**/reader.pdf.metadata*', route => route.fulfill({json:{conversion:{slideCount:5,statePages:[1,1,3,4,4,5]},videos:[]}}));
      }
      const viewer = await viewerContext.newPage(); await viewer.setViewportSize({width:1280,height:800});
      await viewer.goto(server.base + '/'); await viewer.waitForFunction(() => !!state.roomCode).catch(async error => {
        await viewer.screenshot({path:path.join(output,'viewer-failure.png')}); throw error;
      });
      const code = await viewer.evaluate(() => state.roomCode);
      const phone = await context.newPage(); await phone.goto(server.base + '/ios/');
      await phone.waitForFunction(() => window.probe?.state.screen === 'Connect');
      assert.equal(await phone.evaluate(() => getComputedStyle(document.getElementById('orientationRoot')).transform), 'none', 'orientation follows system');
      await phone.locator('#manageCoursewareButton').click();
      const thumb = phone.locator('#cwListBody button.file-thumbnail'); await thumb.waitFor();
      const size = await thumb.boundingBox(); assert.ok(Math.abs(size.width/size.height - 4/3) < 0.01);
      await thumb.click();
      await phone.waitForFunction(() => document.querySelector('.document-preview'), null, { timeout: 5000 }).catch(async error => {
        console.error('preview debug', await phone.evaluate(() => ({ screen: probe.state.screen, root: Boolean(document.getElementById('orientationRoot')), body: document.getElementById('cwListBody')?.innerHTML.slice(0, 500), errors: window.__errors })));
        throw error;
      });
      await phone.waitForFunction(() => document.querySelectorAll('.document-page').length === 4 && document.querySelector('.document-page canvas[aria-label="第 1 页预览"]'));
      assert.equal(await phone.evaluate(() => probe.state.joined), false);
      const sample = await phone.locator('.document-page canvas').first().evaluate(canvas => Array.from(canvas.getContext('2d').getImageData(5,5,1,1).data));
      assert.ok(sample[1] > sample[0] * 3, 'continuous reader uses final animation state of slide 1');
      await phone.locator('.document-pages').evaluate(list => { list.scrollTop = list.scrollHeight; });
      await phone.waitForFunction(() => /[34] \/ 4/.test(document.querySelector('.preview-status').textContent) && [...document.querySelectorAll('.document-page canvas')].at(-1).width > 0);
      await phone.screenshot({path:path.join(output,`continuous-${viewport.width}.png`)});
      await phone.locator('.document-preview .pill').click(); await phone.locator('#cwListBack').click();
      await phone.evaluate(code => probe.connectToRoom(code), code); await phone.waitForFunction(() => probe.state.joined);
      await phone.evaluate(() => {
        window.sent = []; const send = probe.state.signaling.send.bind(probe.state.signaling);
        probe.state.signaling.send = message => { sent.push(message); return send(message); };
      });
      await phone.evaluate(item => probe.openCourseware(item), item);
      await phone.waitForFunction(() => probe.state.cwPdf.doc && !probe.state.cwPdf.rendering && probe.state.cwBoard.enabled);
      await viewer.waitForFunction(() => state.courseware?.displayedPage === 1);
      // 「清空」与安卓一致：手势模式下也常驻，只在没有笔迹时置灰
      assert.equal(await phone.locator('#cwClearButton').isVisible(), true, 'clear button visible in hand mode');
      await phone.locator('#cwPenButton').click();
      assert.equal(await phone.locator('#cwClearButton').isVisible(), true, 'clear button visible in pen mode');
      const bounds = await phone.evaluate(() => {
        const root = document.getElementById('orientationRoot');
        const side = document.querySelector('#viewCoursewarePlay > .lesson-rail:not([hidden])') || document.querySelector('#viewCoursewarePlay > .cw-side');
        const nodes = ['cwPrevPage','cwNextPage','cwQuickPage','cwCloseButton','cwClearButton'];
        return {width:root.clientWidth,height:root.clientHeight,
          // Short landscape screens move controls into a scrollable lesson rail.
          landscapePhone:window.innerWidth>window.innerHeight&&window.innerHeight<=480,
          stage:probe.layoutRect(document.getElementById('cwStage')),
          side:{...probe.layoutRect(side),scrollHeight:side.scrollHeight,clientHeight:side.clientHeight},
          buttons:nodes.map(id => ({id,...probe.layoutRect(document.getElementById(id))}))};
      });
      assert.ok(bounds.stage.height >= 80, JSON.stringify(bounds));
      for (const button of bounds.buttons) {
        assert.ok(button.left >= 0 && button.right <= bounds.width+1, JSON.stringify(button));
        const bottom = bounds.landscapePhone ? bounds.side.top + bounds.side.scrollHeight : bounds.height;
        assert.ok(button.top >= 0 && button.bottom <= bottom+1, JSON.stringify(button));
      }
      if (bounds.landscapePhone) {
        assert.ok(bounds.side.bottom <= bounds.height+1 && bounds.side.right <= bounds.width+1, JSON.stringify(bounds.side));
        const reachable = await phone.evaluate(async () => {
          const side = document.querySelector('#viewCoursewarePlay > .lesson-rail:not([hidden])') || document.querySelector('#viewCoursewarePlay > .cw-side');
          side.scrollTop = side.scrollHeight;
          await new Promise(resolve => requestAnimationFrame(resolve));
          const root = document.getElementById('orientationRoot').getBoundingClientRect();
          const button = document.getElementById('cwCloseButton').getBoundingClientRect();
          side.scrollTop = 0;
          return button.top >= root.top - 1 && button.bottom <= root.bottom + 1;
        });
        assert.ok(reachable, 'landscape phone can scroll to the close button');
      }
      // iPad 横屏（≥960px）：控件收在底部横条（标题在左、工具在右），课件独占整屏。
      // 旧 Safari 不支持 @container 时曾经退化成竖排大按钮，这条断言防止再退回去。
      if (viewport.width >= 960 && viewport.width > viewport.height) {
        const wide = await phone.evaluate(() => {
          const stage = document.getElementById('cwStage').getBoundingClientRect();
          const header = document.querySelector('#viewCoursewarePlay > .list-header').getBoundingClientRect();
          const side = document.querySelector('#viewCoursewarePlay > .cw-side').getBoundingClientRect();
          return {headerBelowStage:header.top >= stage.bottom-1, sideRightOfHeader:side.left >= header.right-1,
            stage:{top:Math.round(stage.top),bottom:Math.round(stage.bottom),width:Math.round(stage.width)}};
        });
        assert.ok(wide.headerBelowStage && wide.sideRightOfHeader, `iPad landscape keeps controls in the bottom bar ${JSON.stringify(wide)}`);
      }
      await phone.screenshot({path:path.join(output,`a4-portrait-pen-${viewport.width}.png`)});
      // Draw a real pointer stroke in the current layout and check normalized wire coordinates.
      const target = await phone.evaluate(() => {
        const canvas = document.getElementById('cwPageCanvas'); const stage = document.getElementById('cwStage');
        const rect = canvas.getBoundingClientRect(), clip = stage.getBoundingClientRect();
        const x = (Math.max(rect.left,clip.left)+Math.min(rect.right,clip.right))/2;
        const y = (Math.max(rect.top,clip.top)+Math.min(rect.bottom,clip.bottom))/2;
        const point = probe.layoutPoint({x,y}), logical = probe.layoutRect(canvas);
        return {x,y,nx:(point.x-logical.left)/logical.width,ny:(point.y-logical.top)/logical.height};
      });
      await phone.mouse.move(target.x,target.y); await phone.mouse.down(); await phone.mouse.move(target.x+18,target.y+18,{steps:4}); await phone.mouse.up();
      const point = await phone.evaluate(() => sent.find(message => message.type === 'courseware.annotation' && message.action === 'begin')?.points[0]);
      assert.ok(point && Math.abs(point.x-target.nx)<0.01 && Math.abs(point.y-target.ny)<0.01, JSON.stringify({point,target}));
      // 手势模式下「清空」也要能用：切到手势后按钮应可用，点一下真的清掉笔迹
      await phone.locator('#cwPenButton').click();
      await phone.waitForFunction(() => probe.state.cwBoard.penMode === false);
      assert.equal(await phone.locator('#cwClearButton').isEnabled(), true, 'clear button usable in hand mode after strokes');
      await phone.locator('#cwClearButton').click();
      await phone.waitForFunction(() => probe.state.cwBoard.count === 0);
      await phone.locator('#cwQuickPage').click();
      await phone.waitForFunction(() => document.querySelector('.quick-page-preview canvas')?.width > 0);
      const before = await phone.evaluate(() => sent.filter(message => message.type === 'courseware.page').length);
      await phone.locator('.quick-page-panel input').evaluate(slider => {slider.value=2;slider.dispatchEvent(new Event('input',{bubbles:true}));});
      await phone.waitForFunction(() => document.querySelector('.quick-page-preview canvas')?.getAttribute('aria-label') === '第 4 页预览');
      assert.equal(await phone.evaluate(() => sent.filter(message => message.type === 'courseware.page').length),before);
      await phone.screenshot({path:path.join(output,`quick-page-${viewport.width}.png`)});
      await phone.locator('.quick-page-panel input').dispatchEvent('change');
      await viewer.waitForFunction(() => state.courseware?.displayedPage === 4);
      assert.equal(await phone.evaluate(() => probe.state.courseware.page),4,'commit first animation state of selected original slide');
      await phone.locator('#cwQuickPage').click(); await phone.keyboard.press('Escape');
      assert.equal(await phone.locator('.quick-page-modal').count(),0);
      await phone.locator('#cwLeaveButton').click();
      await phone.locator('#menuCourseware').click(); await phone.locator('#cwServerButton').click();
      const sentBeforePreview = await phone.evaluate(() => sent.length);
      await phone.locator('#cwListBody button.file-thumbnail').click();
      await phone.waitForFunction(() => document.querySelector('.document-page canvas')?.width > 0);
      assert.equal(await phone.evaluate(() => sent.length),sentBeforePreview,'independent preview sends no classroom messages');
      assert.equal(await viewer.evaluate(() => state.courseware.displayedPage),4);
      await phone.locator('.document-preview .pill').click(); await phone.locator('#cwListBack').click();
      await phone.locator('#menuResumeCourseware').click();
      await phone.waitForFunction(() => !probe.state.cwPdf.rendering);
      await phone.waitForTimeout(200);
      await phone.screenshot({path:path.join(output,`locked-landscape-${viewport.width}.png`)});
      await phone.setViewportSize({width:viewport.height,height:viewport.width});
      await phone.locator('#cwLeaveButton').click();
      await phone.locator('#menuDisconnect').click();
      assert.equal(await phone.evaluate(() => getComputedStyle(document.getElementById('orientationRoot')).transform), 'none');
      assert.deepEqual(errors,[]);
      await context.close();
      await viewerContext.close();
      console.log(`PASS ${viewport.width}x${viewport.height}: 4:3 thumbnails, final-state continuous reader, quick paging, A4 controls, orientation and ink`);
    }
    console.log('Screenshots: '+output);
  } finally { if (browser) await browser.close(); if (viewerBrowser) await viewerBrowser.close(); await server.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
