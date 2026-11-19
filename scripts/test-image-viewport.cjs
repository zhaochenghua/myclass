const {chromium,webkit}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {startTestServer}=require('../server/testSupport');
const engine=process.env.MYCLASS_WEBKIT?'webkit':'chromium';
async function bounds(page,image,viewport) {
  return page.evaluate(({image,viewport})=>{const i=document.querySelector(image).getBoundingClientRect(),v=document.querySelector(viewport).getBoundingClientRect();return [Math.max(0,(v.left-i.left)/i.width),Math.max(0,(v.top-i.top)/i.height),Math.min(1,(v.right-i.left)/i.width),Math.min(1,(v.bottom-i.top)/i.height)];},{image,viewport});
}
(async()=>{
 const server=await startTestServer({withWeb:true});let browser,phoneBrowser;
 try {
  browser=await chromium.launch({channel:'msedge',headless:true});
  phoneBrowser=engine==='webkit'?await webkit.launch({headless:true}):browser;
  const vc=await browser.newContext({viewport:{width:1280,height:800}}),pc=await phoneBrowser.newContext({viewport:{width:667,height:375},hasTouch:true});
  const errors=[];for(const c of [vc,pc])c.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  await vc.addInitScript(()=>{Element.prototype.requestFullscreen=async()=>{};});
  await pc.addInitScript(()=>{try{localStorage.setItem('myclass.ios.token',JSON.stringify('alice-test-token'));}catch{};});
  const source=await fs.readFile(path.join(__dirname,'../web/ios/js/app.js'),'utf8');
  await pc.route('**/ios/js/app.js?*',r=>r.fulfill({contentType:'text/javascript',body:source+'\nwindow.probe={state,switchToReadyMediaItem,zoomByMedia,panByMedia,rotateCurrentMedia,sendMediaViewport};'}));
  const viewer=await vc.newPage();await viewer.goto(server.base+'/');await viewer.waitForFunction(()=>!!state.roomCode);
  const phone=await pc.newPage();await phone.goto(server.base+'/ios/');await phone.locator('#roomCodeInput').fill(await viewer.evaluate(()=>state.roomCode));await phone.locator('#connectButton').click();await phone.locator('#viewMenu').waitFor({state:'visible'});
  async function same() {
   await phone.waitForTimeout(700);
   const p=await bounds(phone,'#mediaPreview','#mediaViewport'),v=await bounds(viewer,'#coursewareImage','#imagePlayerOverlay');
   assert.ok(p.every((n,i)=>Math.abs(n-v[i])<.007),'visible regions differ '+JSON.stringify({p,v}));return p;
  }
  for(const [w,h] of [[600,900],[1600,400],[600,600]]) {
   const data=await viewer.evaluate(({w,h})=>{const c=document.createElement('canvas');c.width=w;c.height=h;const x=c.getContext('2d');x.fillStyle='#dbeafe';x.fillRect(0,0,w,h);for(let y=0;y<h;y+=100)for(let a=0;a<w;a+=100){x.strokeRect(a,y,100,100);x.fillStyle='#123456';x.fillText(`${a},${y}`,a+5,y+30);}return c.toDataURL().split(',')[1];},{w,h});
   const name=`image-${w}-${h}.png`;await fs.writeFile(path.join(server.directory,'web',name),Buffer.from(data,'base64'));
   await phone.evaluate(url=>{probe.state.media.queue=[{kind:'image',url,status:'ready',scale:1,panX:0,panY:0,rotation:0}];probe.switchToReadyMediaItem(0);},server.base+'/'+name);
   await phone.waitForFunction(w=>document.getElementById('mediaPreview').naturalWidth===w,w);await viewer.waitForFunction(w=>elements.coursewareImage.naturalWidth===w,w);
   await phone.waitForFunction(()=>!!probe.state.media.viewerAspect);await same();
   await phone.evaluate(()=>probe.zoomByMedia(3));await same();
   for(const [dx,dy] of [[10000,10000],[-20000,-20000],[10000,10000]]) {
    await phone.evaluate(([x,y])=>probe.panByMedia(x,y),[dx,dy]);const r=await same();
    if(dx>0)assert.ok(r[0]<.007&&r[1]<.007);else assert.ok(r[2]>.993&&r[3]>.993);
   }
   // Off-center focal point must stay over the same image pixel when zooming.
   await phone.evaluate(()=>{probe.zoomByMedia(1/3);probe.zoomByMedia(2);});
   const focal=await phone.evaluate(()=>{const v=document.getElementById('mediaViewport').getBoundingClientRect(),i=document.getElementById('mediaPreview').getBoundingClientRect();const x=v.left+v.width*(i.width>v.width*1.3?.6:.5),y=v.top+v.height*(i.height>v.height*1.3?.6:.5);const p=[(x-i.left)/i.width,(y-i.top)/i.height];probe.zoomByMedia(1.3,{x,y});const n=document.getElementById('mediaPreview').getBoundingClientRect();return {p,n:[(x-n.left)/n.width,(y-n.top)/n.height]};});
   assert.ok(focal.p.every((v,i)=>Math.abs(v-focal.n[i])<.002));await same();
   await phone.evaluate(()=>probe.rotateCurrentMedia());await same();
   for(const size of [{width:390,height:844},{width:844,height:390},{width:1024,height:768}]) {await phone.setViewportSize(size);await same();}
   await phone.waitForTimeout(550);
   await viewer.evaluate(()=>{state.imageView.scale=4;state.imageView.centerX=.7;state.imageView.centerY=.7;clampImageViewCenter();applyCoursewareImageViewTransform();});await same();
   await viewer.setViewportSize({width:1024,height:768});await viewer.evaluate(()=>{clampImageViewCenter();applyCoursewareImageViewTransform();});await same();
   console.log('PASS '+engine+' image '+w+'x'+h+': edges, focal zoom, rotation, phone resize and viewer follow');
  }
  assert.deepEqual(errors,[]);
 }finally{if(phoneBrowser!==browser)await phoneBrowser?.close();await browser?.close();await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
