// Real browser + websocket peer; deliberately does not use an Android emulator.
const { chromium } = require('playwright');
const WebSocket = require('../server/node_modules/ws');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { startTestServer } = require('../server/testSupport');

(async()=>{
  const server=process.env.MYCLASS_TEST_BASE_URL
    ? {base:process.env.MYCLASS_TEST_BASE_URL.replace(/\/+$/,''),close:async()=>{}}
    : await startTestServer({withWeb:true});
  let browser,teacher;
  try {
    browser=await chromium.launch({channel:'msedge',headless:true});
    const page=await browser.newPage({viewport:{width:1280,height:800}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>{Element.prototype.requestFullscreen=async()=>{};});
    await page.goto(server.base+'/');await page.waitForFunction(()=>!!state.roomCode);
    const code=await page.evaluate(()=>state.roomCode);
    teacher=new WebSocket(server.base.replace('http','ws')+'/ws');
    const messages=[];teacher.on('message',raw=>messages.push(JSON.parse(raw)));
    await once(teacher,'open');
    const send=m=>teacher.send(JSON.stringify(m));
    const take=async predicate=>{
      const deadline=Date.now()+8000;
      while(Date.now()<deadline){const i=messages.findIndex(predicate);if(i>=0)return messages.splice(i,1)[0];await new Promise(r=>setTimeout(r,20));}
      throw Error('Timed out: '+predicate.toString());
    };
    send({type:'teacher.join',code});await take(m=>m.type==='join.accepted');
    const image=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=600;c.height=400;const x=c.getContext('2d');x.fillStyle='#e2e8f0';x.fillRect(0,0,600,400);x.fillStyle='#0057b8';x.fillRect(40,40,120,120);return c.toDataURL();});
    await page.route('**/board-test.png',r=>r.fulfill({contentType:'image/png',body:Buffer.from(image.split(',')[1],'base64')}));
    send({type:'courseware.open',url:server.base+'/board-test.png',page:1,title:'Board reference test'});
    await page.waitForFunction(()=>elements.coursewareImage.naturalWidth===600);
    send({type:'blackboard.state',active:true,background:'light'});
    await page.waitForFunction(()=>state.blackboard.active);
    send({type:'board.control',action:'request'});
    await take(m=>m.type==='viewer.board.sync'&&m.action==='commit');
    console.log('PASS board handshake');
    messages.length=0;
    const annotation=(action,points=[])=>send({type:'board.annotation',action,page:0,strokeId:'regression',aspect:1600/900,color:'#D00000',width:.006,points});
    annotation('begin',[{x:-.5,y:1.5,p:.5,t:0}]);annotation('points',[{x:1.7,y:2,p:.6,t:20}]);annotation('end');
    const ink=await take(m=>m.type==='viewer.board.sync'&&m.action==='ink'&&m.id==='phone:regression'&&!m.live);
    assert.equal(ink.points[0].x,-.5);assert.ok(Math.abs(ink.points[1].x-1.7)<1e-10);
    annotation('undo');await page.waitForFunction(()=>state.blackboard.pages[0].strokes.length===0);
    console.log('PASS phone ink beyond canvas, acknowledgement and undo');
    send({type:'board.control',action:'viewport',page:0,viewport:{x:2,y:-1,zoom:2}});
    const viewport=await take(m=>m.type==='viewer.board.sync'&&m.action==='viewport'&&Math.abs(m.viewport.x-2)<1e-8);
    assert.equal(viewport.viewport.y,-1);assert.equal(viewport.viewport.zoom,2);
    await page.evaluate(()=>{state.blackboard.panX+=200;renderBlackboard();});
    await take(m=>m.type==='viewer.board.sync'&&m.action==='viewport'&&m.viewport.x>2);
    console.log('PASS bidirectional pan/zoom');
    send({type:'board.control',action:'viewport',page:0,viewport:{x:.5,y:.5,zoom:1}});
    await page.waitForFunction(()=>Math.abs(state.blackboard.scale-1)<1e-6);
    await page.mouse.move(150,180);await page.mouse.down();await page.mouse.move(250,230,{steps:8});await page.mouse.up();
    await take(m=>m.type==='viewer.board.sync'&&m.action==='ink'&&m.id.startsWith('viewer:')&&!m.live);
    console.log('PASS big-screen pointer ink sent back to phone');
    send({type:'board.control',action:'insert'});
    const inserted=await take(m=>m.type==='viewer.board.sync'&&m.action==='reference'&&m.reference.data);
    assert.ok(inserted.reference.data.startsWith('data:image/jpeg;base64,'));
    const box=page.locator('[data-board-reference]');await box.waitFor({state:'visible'});
    await page.waitForFunction(()=>{const c=document.querySelector('[data-board-reference] canvas');const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;return d.some((v,i)=>i%4===2&&v===184);});
    await box.getByRole('button',{name:'↻',exact:true}).click();
    await take(m=>m.type==='viewer.board.sync'&&m.action==='reference'&&m.reference.rotation===90);
    const header=await box.locator('div').first().boundingBox();
    await page.mouse.move(header.x+20,header.y+18);await page.mouse.down();await page.mouse.move(header.x-100,header.y+90,{steps:5});await page.mouse.up();
    await take(m=>m.type==='viewer.board.sync'&&m.action==='reference'&&m.reference.x<inserted.reference.x);
    const ref={...inserted.reference,x:.15,y:.1,w:.45,h:.45,zoom:1.6,rotation:180,offsetX:.1,offsetY:-.1};delete ref.data;
    send({type:'board.control',action:'reference',page:0,reference:ref});
    await page.waitForFunction(()=>document.querySelector('[data-board-reference]').style.left==='15%');
    const corner=await box.locator('div').last().boundingBox();
    await page.mouse.move(corner.x+15,corner.y+15);await page.mouse.down();await page.mouse.move(corner.x+80,corner.y+60,{steps:5});await page.mouse.up();
    await take(m=>m.type==='viewer.board.sync'&&m.action==='reference'&&m.reference.w>.45);
    await page.screenshot({path:path.join(os.tmpdir(),'myclass-board-sync.png')});
    await box.getByRole('button',{name:'×',exact:true}).click();
    await take(m=>m.type==='viewer.board.sync'&&m.action==='reference'&&m.reference.visible===false);
    await box.waitFor({state:'hidden'});
    console.log('PASS saved courseware image, drag, resize, rotation, phone updates and close');
    messages.length=0;send({type:'board.control',action:'request'});
    await take(m=>m.type==='viewer.board.sync'&&m.action==='ink'&&!m.live);
    await take(m=>m.type==='viewer.board.sync'&&m.action==='commit');
    await page.evaluate(()=>addBlackboardPage());
    await take(m=>m.type==='viewer.board.sync'&&m.action==='commit'&&m.page===1);
    console.log('PASS reconnect snapshot and board page switching');
    send({type:'viewer.board.sync',action:'commit',batch:1,page:0});
    assert.match((await take(m=>m.type==='error')).message,/教室端/);
    assert.deepEqual(errors,[]);
    console.log('PASS role enforcement, no browser runtime errors');
  } finally {teacher?.terminate();await browser?.close();await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
