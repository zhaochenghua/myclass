// Real server persistence and rendered PDF checks; disposable accounts only.
const { startTestServer } = require('../server/testSupport');
const { simultaneousAnswersPdf } = require('./fixtures/simultaneous-answers.cjs');
const { PDFDocument } = require('../server/node_modules/pdf-lib');
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');

(async () => {
  const original = simultaneousAnswersPdf();
  const server = await startTestServer({ withWeb: true, port: process.argv.includes('--hold') ? 3107 : 0,
    seed: async ({ coursewareRoot }) => {
      await fs.mkdir(coursewareRoot, { recursive: true });
      const doc = await PDFDocument.create(), source = await PDFDocument.load(original);
      for(let n=0;n<2;n++) for(const page of await doc.copyPages(source,[0,1,1])) doc.addPage(page);
      const bytes = await doc.save();
      await fs.writeFile(path.join(coursewareRoot,'lesson.pdf'),bytes);
      await fs.writeFile(path.join(coursewareRoot,'other.pdf'),bytes);
      await fs.writeFile(path.join(coursewareRoot,'index.json'),JSON.stringify([
        {id:'lesson',userId:'alice',title:'动画位置调整验证',url:'/myclass/public/courseware/lesson.pdf',conversion:{slideCount:2,statePages:[1,1,1,2,2,2]}},
        {id:'other',userId:'bob',title:'另一位老师',url:'/myclass/public/courseware/other.pdf',conversion:{slideCount:2,statePages:[1,1,1,2,2,2]}}
      ]));
    } });
  let browser;
  const output = path.join(os.tmpdir(),'myclass-adjustment-release'); await fs.mkdir(output,{recursive:true});
  try {
    const sourceBytes = await fs.readFile(path.join(server.directory,'courseware/lesson.pdf'));
    assert.equal((await server.api('/courseware/lesson/adjustments','bob','PUT',{})).status,403);
    assert.equal((await fetch(server.base+'/api/courseware/lesson/adjustments',{method:'PUT',headers:{'Content-Type':'application/json'},body:'{}'})).status,401);
    browser = process.env.MYCLASS_WEBKIT ? await webkit.launch() : await chromium.launch({channel:'msedge',headless:true});
    const page = await browser.newPage({viewport:{width:1000,height:850},serviceWorkers:'block'}), errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/ios/adjust.html',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="./style.css"><main id="root"></main><script type="module">import {createDocumentPreview} from './js/documentPreview.mjs?v=20261107-legacyworker';window.preview=createDocumentPreview(document.getElementById('root'),{getSession:()=>({apiBase:location.origin+'/myclass/api',token:'alice-test-token'})});preview.open({id:'lesson',title:'动画位置调整验证',url:'/myclass/public/courseware/lesson.pdf'});</script>`}));
    await page.goto(server.base+'/ios/adjust.html');
    await page.getByRole('button',{name:'调整第 1 页',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.adjust-status')?.textContent.includes('识别到'),null,{timeout:60000});
    assert.equal(await page.locator('.adjust-objects button').count(),2);
    await page.locator('.adjust-objects button').first().click();
    for(let i=0;i<15;i++)await page.getByRole('button',{name:'微调↑',exact:true}).click();
    await page.getByRole('button',{name:'返回预览',exact:true}).click();
    await page.getByRole('button',{name:'继续调整',exact:true}).click();
    assert.equal(await page.locator('.slide-adjust').count(),1);
    await page.getByRole('button',{name:'返回预览',exact:true}).click();
    await page.locator('.app-dialog').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.app-dialog').count(),0);
    assert.equal(await page.locator('.slide-adjust').count(),1,'Escape must not close the parent editor');
    await page.getByRole('button',{name:'保存调整',exact:true}).click();
    await page.getByText('已保存到课件，预览和下次播放将使用此调整。',{exact:true}).waitFor();
    const saved=await (await server.api('/courseware/lesson/adjustments')).json();
    assert.equal(saved.slides[1].layers[0].dy,-30);assert.equal(saved.slides[1].layers[1].dy,0);
    let list=await (await server.api('/courseware')).json();
    const url=list.items.find(i=>i.id==='lesson').url;
    assert(url.includes('?adjustment='));
    assert.deepEqual(await fs.readFile(path.join(server.directory,'courseware/lesson.pdf')),sourceBytes);
    assert.equal((await server.api('/courseware/lesson/adjustments','alice','PUT',{slide:1,reset:true,sourceVersion:saved.sourceVersion,revision:''})).status,409);
    assert.equal((await server.api('/courseware/lesson/adjustments','alice','PUT',{slide:1,width:9999,height:1,layers:[],sourceVersion:saved.sourceVersion,revision:saved.revision})).status,400);
    assert.equal((await server.api('/courseware/other/adjustments','bob')).status,200);
    assert.equal((await (await server.api('/courseware/other/adjustments','bob')).json()).revision,'');
    const diff=await page.evaluate(async url=>{
      const {openPdfDocument,renderPdfPage,destroyPdfDocument}=await import('./js/pdfview.js?v=20261107-legacyworker');
      const original=await openPdfDocument('/myclass/public/courseware/lesson.pdf'),adjusted=await openPdfDocument(url);
      const differences=[];
      for(let p=1;p<=6;p++){
        const a=document.createElement('canvas'),b=document.createElement('canvas');
        await renderPdfPage(original,p,a,1000);await renderPdfPage(adjusted,p,b,1000);
        const x=a.getContext('2d').getImageData(0,0,a.width,a.height).data,y=b.getContext('2d').getImageData(0,0,b.width,b.height).data;
        let changed=0,tick=0;
        for(let i=0;i<x.length;i+=4)if(Math.max(...[0,1,2].map(c=>Math.abs(x[i+c]-y[i+c])))>12){changed++;if((i/4)%a.width>a.width*.55)tick++;}
        differences.push({changed,tick});a.width=b.width=0;
      }
      await destroyPdfDocument(original);await destroyPdfDocument(adjusted);return differences;
    },url);
    assert.equal(diff[0].changed,0,'first animation state unchanged');assert(diff[1].changed>100,'saved PDF really moves the answer');
    assert.equal(diff[1].tick+diff[2].tick,0,'simultaneous check mark remains fixed');
    assert.deepEqual(diff[2],diff[1],'later animation state keeps the same independent offset');
    assert.equal(diff.slice(3).reduce((sum,p)=>sum+p.changed,0),0,'other slide unchanged');
    assert.deepEqual((await (await fetch(server.base.replace('/myclass','')+url.replace('?','.metadata?'))).json()).conversion.statePages,[1,1,1,2,2,2]);
    await page.screenshot({path:path.join(output,'saved-editor.png')});
    // A revision saved in one browser must remain editable on another device.
    const peer = process.env.MYCLASS_WEBKIT ? await chromium.launch({channel:'msedge',headless:true}) : await webkit.launch();
    try {
      const peerPage = await peer.newPage({serviceWorkers:'block'});
      const peerErrors=[];peerPage.on('pageerror',e=>peerErrors.push(e.message));
      await peerPage.goto(server.base+'/ios/adjust.html');
      await peerPage.evaluate(async () => {
        while(typeof window.startAdjustment!=='function')await new Promise(resolve=>setTimeout(resolve,20));
        await window.startAdjustment({item:{id:'lesson',title:'跨浏览器恢复'},entry:{slide:1,first:1,last:3},session:{apiBase:location.origin+'/myclass/api',token:'alice-test-token'}});
      });
      await peerPage.waitForFunction(()=>document.querySelector('.adjust-status')?.textContent.includes('识别到'),null,{timeout:60000});
      assert.equal(await peerPage.getByRole('button',{name:'恢复本页',exact:true}).isDisabled(),false);
      assert.deepEqual(peerErrors,[]);
    } finally { await peer.close(); }
    await page.getByRole('button',{name:'返回预览',exact:true}).click();
    await page.getByRole('button',{name:'调整第 1 页',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.adjust-status')?.textContent.includes('识别到'),null,{timeout:60000});
    assert.equal(await page.getByRole('button',{name:'恢复本页',exact:true}).isDisabled(),false);
    await page.getByRole('button',{name:'恢复本页',exact:true}).click();
    await page.getByRole('button',{name:'保存调整',exact:true}).click();
    await page.getByText('已保存到课件，预览和下次播放将使用此调整。',{exact:true}).waitFor();
    const reset=await (await server.api('/courseware/lesson/adjustments')).json();assert.deepEqual(reset.slides,{});
    await page.getByRole('button',{name:'返回预览',exact:true}).click();
    await page.setViewportSize({width:390,height:844});
    const entry=page.getByRole('button',{name:'调整第 1 页',exact:true});await entry.waitFor();
    await page.waitForFunction(()=>document.querySelector('.slide-adjust-entry')?.getClientRects().length>0 && document.querySelector('.document-page canvas')?.width>0);
    const size=await entry.evaluate(e=>({width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height}));assert(size.width<50&&size.height<=26,'small corner button');
    await page.screenshot({path:path.join(output,'small-entry.png')});
    assert.deepEqual(errors,[]);
    // Old red-engine manifests must remain editable after the new object engine
    // ships. Build one through the original pixel separator, not new IDs.
    const legacyBody=await page.evaluate(async()=>{
      const {openPdfDocument,renderPdfPage}=await import('./js/pdfview.js?v=20261107-legacyworker');
      const {separateAddition,splitAddition}=await import('./js/slideAdjustment.mjs?v=20261107-legacyworker');
      const pdf=await openPdfDocument('/myclass/public/courseware/lesson.pdf');
      const a=document.createElement('canvas'),b=document.createElement('canvas');
      await renderPdfPage(pdf,1,a,1000);await renderPdfPage(pdf,2,b,1000);
      const addition=separateAddition(a.getContext('2d').getImageData(0,0,a.width,a.height).data,b.getContext('2d').getImageData(0,0,b.width,b.height).data,a.width,a.height);
      return {slide:1,width:a.width,height:a.height,layers:splitAddition(addition,a.width,a.height).map((part,i)=>{
        const c=document.createElement('canvas');c.width=part.bounds.width;c.height=part.bounds.height;
        c.getContext('2d').putImageData(new ImageData(part.pixels,c.width,c.height),0,0);
        return {id:JSON.stringify([2,...Object.values(part.bounds)]),start:1,bounds:part.bounds,dx:i?0:8,dy:0,png:c.toDataURL().split(',')[1]};
      })};
    });
    const beforeLegacy=await(await server.api('/courseware/lesson/adjustments')).json();
    assert.equal((await server.api('/courseware/lesson/adjustments','alice','PUT',{...legacyBody,sourceVersion:beforeLegacy.sourceVersion,revision:beforeLegacy.revision})).status,200);
    await entry.click();
    await page.waitForFunction(()=>document.querySelector('.adjust-status')?.textContent.includes('识别到'));
    assert.equal(await page.getByRole('button',{name:'恢复本页',exact:true}).isDisabled(),false);
    await page.getByRole('button',{name:'恢复本页',exact:true}).click();
    await page.getByRole('button',{name:'保存调整',exact:true}).click();
    await page.getByText('已保存到课件，预览和下次播放将使用此调整。',{exact:true}).waitFor();
    assert.deepEqual((await(await server.api('/courseware/lesson/adjustments')).json()).slides,{});
    assert.deepEqual(errors,[]);
    console.log('PASS: ownership, auth, stale-write conflict, invalid data, independent letter/tick, real saved PDF, original preservation, animation mapping, reopen/reset, small entry.',JSON.stringify(diff));
    console.log('Evidence:',output);
    if(process.argv.includes('--hold')){
      console.log(JSON.stringify({base:server.base,directory:server.directory}));
      await browser.close();browser=null;
      await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve);});
    }else{
      assert.equal((await server.api('/courseware/lesson','alice','DELETE')).status,200);
      assert.equal((await fetch(server.base.replace('/myclass','')+url)).status,404);
      await assert.rejects(fs.access(path.join(server.directory,'courseware/.adjustments/lesson')));
    }
  }finally{await browser?.close();await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
