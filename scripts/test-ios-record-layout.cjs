const { chromium, webkit } = require('playwright');
const { PDFDocument } = require('../server/node_modules/pdf-lib');
const { startTestServer } = require('../server/testSupport');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
(async () => {
  const server = await startTestServer({ withWeb: true }); let browser;
  const output = path.join(os.tmpdir(), 'myclass-record-layout-' + (process.env.MYCLASS_WEBKIT ? 'webkit' : 'chromium'));
  try {
    await fs.mkdir(output, { recursive: true });
    browser = process.env.MYCLASS_WEBKIT ? await webkit.launch() : await chromium.launch({ channel: 'msedge', headless: true });
    const phone = await browser.newPage({ viewport: { width: 844, height: 390 }, serviceWorkers: 'block' });
    const errors = []; phone.on('pageerror', e => errors.push(e.message));
    await phone.addInitScript(() => {
      localStorage.setItem('myclass.ios.token', JSON.stringify('alice-test-token'));
      Element.prototype.requestFullscreen = undefined;
      Element.prototype.webkitRequestFullscreen = undefined;
    });
    let source = await fs.readFile(path.join(__dirname, '../web/ios/js/app.js'), 'utf8');
    if (process.env.MYCLASS_WEBKIT) source = source.replace('if (!microLessonRecordingSupported()) {', 'if (false) {');
    await phone.route('**/ios/js/app.js?*', r => r.fulfill({ contentType: 'application/javascript', body: source + '\nwindow.recordProbe={startMicroLesson,layoutRect,recordSession};' }));
    const pdf = await PDFDocument.create(); pdf.addPage([960, 540]); pdf.addPage([960, 540]);
    const bytes = Buffer.from(await pdf.save());
    await phone.route('**/layout.pdf', r => r.fulfill({ contentType: 'application/pdf', body: bytes }));
    await phone.goto(server.base + '/ios/');
    const png = await phone.evaluate(() => { const c = document.createElement('canvas'); c.width=960;c.height=540;const x=c.getContext('2d');x.fillStyle='white';x.fillRect(0,0,960,540);x.fillStyle='#123456';x.font='40px sans-serif';x.fillText('Recording layout',100,100);return c.toDataURL().split(',')[1]; });
    await phone.route('**/layout.png', r => r.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') }));
    const image = { url:server.base+'/layout.png', title:'Screenshot_20261119_080559_com_tencent_mobileqq_'.repeat(3) };
    await phone.route('**/api/courseware', r => r.fulfill({ json: { items: [image] } }));
    await phone.locator('#userManageButton').click();await phone.locator('#userMenuRecord').click();
    await phone.locator('#recordListBody .cw-item-main').first().waitFor();
    for (const item of [null, image, {url:server.base+'/layout.pdf',title:'PDF 课件'}]) {
      await phone.evaluate(item => recordProbe.startMicroLesson(item), item);
      for (const size of [{width:844,height:390},{width:568,height:280},{width:667,height:375},{width:1024,height:460},{width:390,height:844}]) {
        await phone.setViewportSize(size);
        if(size.height>size.width){
          await phone.locator('#displayOrientation').click();await phone.locator('[data-display-mode="landscape"]').click();
        }
        await phone.waitForFunction(() => document.getElementById('displayOrientation').closest('.record-tools'));
        await phone.waitForTimeout(150);
        const geometry = await phone.evaluate(() => {
          const stage=recordProbe.layoutRect(document.getElementById('recordStage'));
          const root=recordProbe.layoutRect(document.getElementById('orientationRoot'));
          const tools=document.querySelector('#viewRecord .record-tools');
          return {top:stage.top-root.top,height:stage.height,rootHeight:root.height,overflow:tools.scrollHeight-tools.clientHeight};
        });
        assert.ok(geometry.top<=7 && geometry.height>=geometry.rootHeight-12,JSON.stringify(geometry));
        assert.ok(geometry.overflow<=1, 'record tools overflow '+JSON.stringify(geometry));
        if(item===image){
          const fitted=await phone.evaluate(()=>{const r=recordProbe.layoutRect(document.getElementById('recordImageCanvas')),s=recordProbe.layoutRect(document.getElementById('recordStage'));return Math.min(Math.abs(r.width-s.width),Math.abs(r.height-s.height));});
          assert.ok(fitted<=3,'image refits expanded recording stage');
        }
        for(const button of await phone.locator('#viewRecord button:visible, #recordTimer').all()){
          const r=await button.boundingBox();assert.ok(r&&r.x>=-1&&r.y>=-1&&r.x+r.width<=size.width+1&&r.y+r.height<=size.height+1,await button.textContent());
        }
        await phone.screenshot({path:path.join(output,`${item?item.url.endsWith('png')?'image':'pdf':'board'}-${size.width}.png`)});
        if(size.height>size.width){
          await phone.locator('#displayOrientation').click();await phone.locator('[data-display-mode="auto"]').click();
          await phone.waitForFunction(()=>document.querySelector('#orientationRoot > .display-bar'));
          assert.equal(await phone.locator('#recordBack').isVisible(),true);
        }
      }
    }
    await phone.setViewportSize({width:844,height:390});
    await phone.locator('#displayFullscreen').click();
    assert.equal(await phone.locator('#displayFullscreen').textContent(),'退出铺满');
    await phone.locator('#recordBack').click();
    await phone.waitForFunction(()=>document.querySelector('#orientationRoot > .display-bar'));
    assert.deepEqual(errors,[]);console.log('PASS recording stage uses full height; whiteboard/image/PDF, short/forced landscape, portrait restoration and fullscreen. '+output);
  } finally {await browser?.close();await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
