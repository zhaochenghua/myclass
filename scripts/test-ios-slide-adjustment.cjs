// Run with NODE_PATH pointing at installed Playwright/pdfjs-dist packages.
// Pass a local PDF and its .metadata sidecar; no live accounts are modified.
const fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
const root=path.resolve(__dirname,'..'),fixture=process.argv[2];
if(!fixture)throw Error('Pass the animation PDF fixture path');
const vendor=path.dirname(require.resolve('pdfjs-dist/package.json'));
(async()=>{
 const server=http.createServer(async(req,res)=>{try{
  const url=new URL(req.url,'http://localhost');let file;
  if(url.pathname==='/') {res.setHeader('Content-Type','text/html');return res.end('<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ios/style.css"><div id="root"></div><script type="module">import {createDocumentPreview} from "/ios-test/js/documentPreview.mjs";window.preview=createDocumentPreview(document.getElementById("root"));preview.open({id:"fixture",title:"课前调整测试",url:location.origin+"/fixture.pdf"});</script>');}
  if(url.pathname.startsWith('/vendor/pdfjs/'))file=path.join(vendor,url.pathname.slice('/vendor/pdfjs/'.length));
  else if(url.pathname==='/fixture.pdf'||url.pathname==='/fixture.pdf.metadata')file=fixture+(url.pathname.endsWith('.metadata')?'.metadata':'');
  else {file=path.join(root,'web',url.pathname);try{await fs.access(file);}catch{if(url.pathname.startsWith('/ios-test/js/'))file=path.join(root,'web/ios/js',url.pathname.slice('/ios-test/js/'.length));}}
  const data=await fs.readFile(file);const ext=path.extname(file);res.setHeader('Content-Type',({'.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.pdf':'application/pdf','.metadata':'application/json'})[ext]||'application/octet-stream');res.end(data);
 }catch(e){res.statusCode=404;res.end('not found');}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let browser;
 try{
  browser=process.env.MYCLASS_WEBKIT?await webkit.launch():await chromium.launch({channel:'msedge',headless:true});
  const context=await browser.newContext({viewport:{width:1180,height:820},hasTouch:true,serviceWorkers:'block'});
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  // Harness document is at /; pdfview resources normally resolve from /ios-test/.
  await page.route('**/pdfjs/**',route=>route.continue());
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const slide=Number(process.argv[3]||6);
  await page.getByRole('button',{name:`调整第 ${slide} 页`,exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.adjust-status')?.textContent.includes('识别到')||document.querySelector('.adjust-status')?.textContent.includes('暂不'),null,{timeout:60000});
  const status=await page.locator('.adjust-status').textContent();console.log(status);assert.match(status,/识别到/);
  const candidates=page.locator('.adjust-objects button'),count=await candidates.count();assert(count>0);
  const simultaneous=process.argv.includes('--simultaneous');
  if(simultaneous){
    assert.equal(count,2,'letter and graphic tick in one transition become two independent regions');
    assert((await candidates.allTextContents()).every(t=>t.includes('状态 2 起')));
    await candidates.first().click();
    const tickPixels=await page.evaluate(()=>{const c=document.querySelector('.slide-adjust canvas');return Array.from(c.getContext('2d').getImageData(Math.floor(c.width*.55),Math.floor(c.height*.4),Math.floor(c.width*.15),Math.floor(c.height*.25)).data);});
    await page.getByRole('button',{name:'微调←',exact:true}).click();
    const afterTick=await page.evaluate(()=>{const c=document.querySelector('.slide-adjust canvas');return Array.from(c.getContext('2d').getImageData(Math.floor(c.width*.55),Math.floor(c.height*.4),Math.floor(c.width*.15),Math.floor(c.height*.25)).data);});
    assert.deepEqual(afterTick,tickPixels,'moving A leaves the check mark unchanged');
    await page.getByRole('button',{name:'保存预览草稿',exact:true}).click();
    const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith('myclass.test.slide-adjust.v2:')))));
    assert.deepEqual(saved.positions,[[-2,0],[0,0]],'only the selected region offset changes');
    await page.getByRole('button',{name:'恢复本页',exact:true}).click();await page.getByRole('button',{name:'保存预览草稿',exact:true}).click();
    await page.evaluate(()=>{const key=Object.keys(localStorage).find(k=>k.startsWith('myclass.test.slide-adjust.v2:'));localStorage.setItem(key.replace('.v2:','.v1:'),JSON.stringify({version:1,positions:[[12,4]]}));localStorage.removeItem(key);});
    await page.getByRole('button',{name:'返回预览',exact:true}).click();
    await page.getByRole('button',{name:`调整第 ${slide} 页`,exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.adjust-status')?.textContent.includes('识别到'),null,{timeout:60000});
    await candidates.first().click();await page.getByRole('button',{name:'微调←',exact:true}).click();
    await page.getByRole('button',{name:'保存预览草稿',exact:true}).click();
    const migrated=await page.evaluate(()=>JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith('myclass.test.slide-adjust.v2:')))));
    assert.deepEqual(migrated.positions,[[10,4],[12,4]],'old group offset is inherited by both independently movable parts');
    await page.getByRole('button',{name:'恢复本页',exact:true}).click();await page.getByRole('button',{name:'保存预览草稿',exact:true}).click();
    await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('myclass.test.slide-adjust.v1:')).forEach(k=>localStorage.removeItem(k)));
  }
  await candidates.last().click();
  // Compare the last addition against the preceding state, then drag it away
  // from overlapping black text and verify the old location is restored.
  await page.getByRole('button',{name:'查看原图',exact:true}).click();
  await page.evaluate(()=>{const c=document.querySelector('.slide-adjust canvas');window.afterPixels=c.getContext('2d').getImageData(0,0,c.width,c.height);});
  await page.getByRole('button',{name:'上一状态',exact:true}).click();
  const region=await page.evaluate(simultaneous=>{const c=document.querySelector('.slide-adjust canvas'),b=c.getContext('2d').getImageData(0,0,c.width,c.height);window.beforePixels=b;let x0=c.width,y0=c.height,x1=0,y1=0;for(let i=0;i<b.data.length;i+=4){if(simultaneous&&i/4%c.width<c.width*.5)continue;if(Math.max(...[0,1,2].map(k=>Math.abs(b.data[i+k]-afterPixels.data[i+k])))<20)continue;const x=i/4%c.width,y=Math.floor(i/4/c.width);x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}window.changedRegion={x0,y0,x1,y1};const r=c.getBoundingClientRect(),s=Math.min(r.width/c.width,r.height/c.height);return{x:r.left+(r.width-c.width*s)/2+(x0+x1)/2*s,y:r.top+(r.height-c.height*s)/2+(y0+y1)/2*s,scale:s};},simultaneous);
  await page.getByRole('button',{name:'下一状态',exact:true}).click();
  await page.getByRole('button',{name:'返回调整效果',exact:true}).click();
  await page.mouse.move(region.x,region.y);await page.mouse.down();await page.mouse.move(region.x+150*region.scale,region.y-60*region.scale,{steps:8});await page.mouse.up();
  const restored=await page.evaluate(()=>{const c=document.querySelector('.slide-adjust canvas'),now=c.getContext('2d').getImageData(0,0,c.width,c.height).data,b=beforePixels.data;let bad=0,total=0;for(let y=changedRegion.y0;y<=changedRegion.y1;y++)for(let x=changedRegion.x0;x<=changedRegion.x1;x++){const i=(y*c.width+x)*4;total++;if(Math.max(...[0,1,2].map(k=>Math.abs(now[i+k]-b[i+k])))>8)bad++;}return{bad,total};});
  assert(restored.bad/restored.total<.01,`underlying text preserved: ${JSON.stringify(restored)}`);
  await page.getByRole('button',{name:'撤销',exact:true}).click();
  await page.getByRole('button',{name:'微调←',exact:true}).click();
  await page.getByRole('button',{name:'保存预览草稿',exact:true}).click();
  const draft=await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('myclass.test.slide-adjust')).map(k=>JSON.parse(localStorage.getItem(k))));
  assert.equal(draft.length,1);assert.equal(draft[0].positions.at(-1)[0],-2);
  // Leave a visibly moved draft for screenshot evidence.
  for(let i=0;i<35;i++)await page.getByRole('button',{name:'微调↑',exact:true}).click();
  await page.getByRole('button',{name:'保存预览草稿',exact:true}).click();
  const output=path.join(path.dirname(fixture),'preview-adjustment.png');await page.screenshot({path:output});
  while(!await page.getByRole('button',{name:'上一状态',exact:true}).isDisabled())await page.getByRole('button',{name:'上一状态',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'微调←',exact:true}).isDisabled(),true,'hidden answer cannot be moved/shown at an earlier state');
  await page.getByRole('button',{name:'返回预览',exact:true}).click();
  await page.getByRole('button',{name:`调整第 ${slide} 页`,exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.adjust-status')?.textContent.includes('识别到'),null,{timeout:60000});
  assert.equal(await page.getByRole('button',{name:'恢复本页',exact:true}).isDisabled(),false,'reopens saved draft');
  await page.getByRole('button',{name:'恢复本页',exact:true}).click();await page.getByRole('button',{name:'撤销',exact:true}).click();
  await page.getByRole('button',{name:'保存预览草稿',exact:true}).click();
  await page.setViewportSize({width:390,height:844});
  assert(await page.getByRole('button',{name:'返回预览',exact:true}).isVisible());
  const overflow=await page.evaluate(()=>document.querySelector('.slide-adjust').scrollWidth>innerWidth+2);assert(!overflow,'phone layout fits viewport');
  await page.screenshot({path:path.join(path.dirname(fixture),'preview-adjustment-phone.png')});
  assert.deepEqual(errors,[]);console.log(JSON.stringify({candidates:count,screenshot:output,checks:'selection, shared states, hidden answers, save/reopen, reset/undo, phone layout'}));
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(e=>{console.error(e);process.exitCode=1;});
