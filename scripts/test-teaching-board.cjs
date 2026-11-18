const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { startTestServer } = require('../server/testSupport');
(async () => {
 const server = await startTestServer({withWeb:true});
 let browser;
 try {
  browser = process.env.BOARD_WEBKIT ? await webkit.launch() : await chromium.launch({channel:'msedge',headless:true});
  const page = await browser.newPage({viewport:{width:900,height:600},hasTouch:true});
  const errors=[]; page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/board-test', route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><body></body></html>'}));
  await page.goto(server.base+'/board-test');
  await page.evaluate(async () => {
   document.body.innerHTML='<canvas style="width:100vw;height:100vh;touch-action:none;position:fixed;inset:0"></canvas>';
   const { TeachingBoard }=await import('./ios/js/teachingBoard.mjs?v=20261118-sync');
   // Component rendering test: simulate the viewer's authoritative snapshots.
   // Full websocket ordering/reconnection is covered by test-ios-recent-features.
   window.messages=[]; window.makeBoard=()=>{
     const board=new TeachingBoard({canvas:document.querySelector('canvas'),emit:m=>{
       messages.push(m);
       if(m.action==='undo'||m.action==='clear') {
         const kept=m.action==='clear'?[]:board.strokes.slice(0,-1);
         board.receive({action:'reset',batch:2,page:0,acknowledged:[...board.pendingLocal.keys()]});
         for(const s of kept)board.receive({...s,action:'ink',batch:2,start:true,color:s.colorHex,width:s.width/900});
         board.receive({action:'commit',batch:2});
       }
     }});
     board.receive({action:'reset',batch:1,page:0});board.receive({action:'commit',batch:1});
     return board;
   };
   window.board=makeBoard(); board.light=true; board.draw();
  });
  const stroke = async()=> { await page.mouse.move(200,300);await page.mouse.down();await page.mouse.move(700,300,{steps:50});await page.mouse.up(); };
  await stroke();
  const pixels = ()=>page.evaluate(()=>{
   const c=board.canvas,ctx=c.getContext('2d'),g=board.geometry(),d=devicePixelRatio;
   const sample=(x,y)=>Array.from(ctx.getImageData((g.x+x*1600*g.scale)*d,(g.y+y*900*g.scale)*d,1,1).data);
   return {ink:sample(.5,.5),outside:sample(.5,.2),count:board.strokes.length};
  });
  let p=await pixels(); assert.ok(p.ink[0]>150&&p.ink[1]<30);assert.deepEqual(p.outside,[255,255,255,255]);
  await page.evaluate(()=>board.panMode=true);
  await page.mouse.move(450,300);await page.mouse.down();await page.mouse.move(510,330,{steps:10});await page.mouse.up();
  assert.equal((await pixels()).count,1,'moving cannot draw');
  assert.equal(await page.evaluate(()=>board.panX),60);
  await page.evaluate(()=>{board.resetViewport();board.panMode=false;board.eraser=true;});
  await stroke(); p=await pixels();assert.deepEqual(p.ink,[255,255,255,255]);
  await page.evaluate(()=>{board.light=false;board.draw();});p=await pixels();assert.deepEqual(p.ink,[44,47,54,255]);
  await page.evaluate(()=>board.undo());p=await pixels();assert.ok(p.ink[1]<30);
  for(const viewport of [{width:390,height:844},{width:844,height:390},{width:1024,height:768}]) {
   await page.setViewportSize(viewport);await page.waitForTimeout(80);p=await pixels();assert.ok(p.ink[1]<30,'rotation retains world coordinates');
  }
  await page.evaluate(()=>{board.clear();board.destroy();window.board=makeBoard();board.light=true;board.draw();messages.length=0;});
  await page.setViewportSize({width:900,height:600});await page.waitForTimeout(80);await stroke();
  assert.equal(await page.evaluate(()=>messages.filter(m=>m.action==='begin').length),1,'reopen must not retain handlers');
  // Two-pointer pinch must preserve the world location under its midpoint.
  await page.evaluate(()=>{
   board.panMode=true; const c=board.canvas;c.setPointerCapture=()=>{};c.hasPointerCapture=()=>false;
   const fire=(type,id,x,y)=>c.dispatchEvent(new PointerEvent(type,{pointerId:id,pointerType:'touch',clientX:x,clientY:y,bubbles:true}));
   fire('pointerdown',21,350,300);fire('pointerdown',22,550,300);fire('pointermove',22,650,300);
   fire('pointerup',22,650,300);fire('pointerup',21,350,300);
  });
  assert.ok(await page.evaluate(()=>board.zoom>1.4));assert.equal((await pixels()).count,1);
  await page.screenshot({path:'board-regression.png'});
  assert.deepEqual(errors,[]);
  console.log('PASS: board pixels, erase/theme/undo, pan/pinch, phone/tablet rotation, listener disposal');
 }finally{await browser?.close();await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
