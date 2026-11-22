// Actual viewer and iOS pages connected through an isolated WebSocket server.
// WebKit exercises Safari's engine; synthetic pen events test input routing,
// not physical Apple Pencil hardware recognition.
const { chromium, webkit }=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {startTestServer}=require('../server/testSupport');
const {PDFDocument,rgb}=require('../server/node_modules/pdf-lib');
const engine=process.env.MYCLASS_WEBKIT?'webkit':'chromium';
async function pointerStroke(page,id,type='pen',offset=0) {
  await page.locator('#'+id).evaluate((canvas,{type,offset})=>{
    const bounds=canvas.getBoundingClientRect();
    const surface=canvas.id==='mediaAnnotationCanvas'?document.getElementById('mediaPreview'):null;
    const content=surface?.getBoundingClientRect()||bounds;
    const left=Math.max(bounds.left,content.left),right=Math.min(bounds.right,content.right);
    const top=Math.max(bounds.top,content.top),bottom=Math.min(bounds.bottom,content.bottom);
    const x=left+(right-left)*.25,y=top+(bottom-top)*.5+offset;
    for(const [event,dx] of [['pointerdown',0],['pointermove',30],['pointermove',70],['pointerup',100]])
      canvas.dispatchEvent(new PointerEvent(event,{bubbles:true,cancelable:true,pointerId:51,pointerType:type,isPrimary:true,button:0,buttons:event==='pointerup'?0:1,clientX:x+dx,clientY:y,pressure:.6}));
  },{type,offset});
}
async function pointerHover(page,id,type='pen',offset=0) {
  await page.locator('#'+id).evaluate((canvas,{type,offset})=>{
    const r=canvas.getBoundingClientRect();
    canvas.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,cancelable:true,pointerId:83,pointerType:type,isPrimary:true,button:0,buttons:0,clientX:r.left+r.width*.4,clientY:r.top+r.height*.4+offset}));
  },{type,offset});
}
async function touchDrag(page,id,{pinch=false}={}) {
  await page.locator('#'+id).evaluate((stage,pinch)=>{
    const r=stage.getBoundingClientRect(),x=r.left+r.width*.5,y=r.top+r.height*.5;
    const touch=(id,x,y)=>({identifier:id,clientX:x,clientY:y,target:stage,touchType:'direct'});
    const dispatch=(type,touches)=>{const e=new Event(type,{bubbles:true,cancelable:true});Object.defineProperty(e,'touches',{value:touches});stage.dispatchEvent(e);};
    dispatch('touchstart',pinch?[touch(1,x-45,y),touch(2,x+45,y)]:[touch(1,x,y)]);
    for(let i=1;i<=5;i++)dispatch('touchmove',pinch?[touch(1,x-45-i*8,y),touch(2,x+45+i*8,y)]:[touch(1,x-8*i,y-12*i)]);
    dispatch('touchend',[]);
  },pinch);
}
(async()=>{
  const server=await startTestServer({withWeb:true});let browser,screenBrowser;
  const output=path.join(os.tmpdir(),'myclass-ios-recent-'+engine);await fs.mkdir(output,{recursive:true});
  try {
    browser=engine==='webkit'?await webkit.launch({headless:true}):await chromium.launch({channel:'msedge',headless:true});
    const context=await browser.newContext({viewport:{width:844,height:390},hasTouch:true,serviceWorkers:'allow'});
    const errors=[];context.on('page',p=>p.on('pageerror',e=>{errors.push(e.stack);console.error('PAGE ERROR',e.stack);}));
    await context.addInitScript(()=>{try{localStorage.setItem('myclass.ios.token',JSON.stringify('alice-test-token'));}catch{}Element.prototype.requestFullscreen=async()=>{};});
    const source=await fs.readFile(path.join(__dirname,'../web/ios/js/app.js'),'utf8');
    await context.route('**/ios/js/app.js?*',r=>r.fulfill({contentType:'application/javascript',body:source+`
      window.probe={state,openCourseware,connectToRoom,setCoursewarePenMode,setMediaPenMode,switchToReadyMediaItem,
        openBoard,closeBoard,showMenu,ensureRecordBoard,recordSession,handleViewerCoursewareViewport,
        get boardSession(){return boardSession;}};
    `}));
    // Windows WebKit does not ship WebRTC; the classroom display uses Edge,
    // while every teacher action still runs in genuine WebKit.
    screenBrowser=engine==='webkit'?await chromium.launch({channel:'msedge',headless:true}):null;
    const screenContext=screenBrowser?await screenBrowser.newContext():context;
    if(screenBrowser)await screenContext.addInitScript(()=>{Element.prototype.requestFullscreen=async()=>{};});
    const viewer=await screenContext.newPage();await viewer.setViewportSize({width:1280,height:800});await viewer.goto(server.base+'/');
    await viewer.waitForFunction(()=>!!state.roomCode).catch(async e=>{console.error(await viewer.evaluate(()=>({text:document.body.innerText.slice(0,1000),socket:state.socket?.readyState,room:state.roomCode})));throw e;});const code=await viewer.evaluate(()=>state.roomCode);
    const phone=await context.newPage();phone.on('dialog',d=>d.accept());await phone.goto(server.base+'/ios/');
    await phone.waitForFunction(()=>window.probe?.state.screen==='Connect');
    await phone.locator('#roomCodeInput').fill(code);await phone.locator('#connectButton').click();
    await phone.waitForFunction(()=>probe.state.screen==='Menu');
    for(const size of [{width:568,height:320},{width:667,height:375},{width:844,height:390},{width:390,height:844},{width:1024,height:768}]) {
      await phone.setViewportSize(size);
      for(const id of ['menuCamera','menuMedia','menuCourseware','menuDisconnect','menuClassroom','stylusOnlyButton']){
        const b=phone.locator('#'+id);await b.scrollIntoViewIfNeeded();const r=await b.boundingBox();assert.ok(r&&r.x>=0&&r.y>=0&&r.x+r.width<=size.width+1&&r.y+r.height<=size.height+1,id+' menu clipped '+JSON.stringify(size));
      }
    }
    await phone.setViewportSize({width:667,height:375});
    await phone.locator('#stylusOnlyButton').click();assert.equal(await phone.locator('#stylusOnlyButton').getAttribute('aria-pressed'),'true');
    await phone.getByRole('button',{name:'知道了',exact:true}).click();
    assert.equal(await phone.locator('#liveTools [data-board-mode]').count(),0);
    await phone.screenshot({path:path.join(output,'menu.png')});console.log('PASS '+engine+' menu sizes, global switch and camera entry removal');
    const png=await viewer.evaluate(()=>{const c=document.createElement('canvas');c.width=600;c.height=900;const x=c.getContext('2d');x.fillStyle='#eef5ff';x.fillRect(0,0,600,900);x.fillStyle='#0057b8';x.fillRect(50,50,100,100);return c.toDataURL();});
    await fs.writeFile(path.join(server.directory,'web','recent.png'),Buffer.from(png.split(',')[1],'base64'));
    await context.route('**/recent.png',r=>r.fulfill({contentType:'image/png',body:Buffer.from(png.split(',')[1],'base64')}));
    if(screenBrowser)await screenContext.route('**/recent.png',r=>r.fulfill({contentType:'image/png',body:Buffer.from(png.split(',')[1],'base64')}));
    await phone.evaluate(url=>probe.openCourseware({url,title:'Sync lesson'}),server.base+'/recent.png');
    await phone.waitForFunction(()=>probe.state.cwBoard.enabled);await viewer.waitForFunction(()=>elements.coursewareImage.naturalWidth===600);
    await phone.locator('#cwPenButton').click();assert.match(await phone.locator('#toast').textContent(),/已开启专用笔/);
    await pointerHover(phone,'cwAnnotationCanvas');
    await viewer.waitForFunction(()=>{const p=document.getElementById('teacherHoverPointer');return p&&!p.hidden;});
    await pointerHover(phone,'cwAnnotationCanvas','touch');
    assert.equal(await viewer.locator('#teacherHoverPointer').isVisible(),true,'touch movement must not replace or clear stylus hover');
    await phone.locator('#cwAnnotationCanvas').dispatchEvent('pointerleave');
    await viewer.waitForFunction(()=>document.getElementById('teacherHoverPointer')?.hidden===true);
    await pointerHover(phone,'cwAnnotationCanvas');
    await viewer.waitForFunction(()=>document.getElementById('teacherHoverPointer')&&!document.getElementById('teacherHoverPointer').hidden);
    await phone.locator('#cwAnnotationCanvas').dispatchEvent('pointerdown',{pointerType:'pen',pointerId:83,button:0,buttons:1,clientX:200,clientY:160});
    assert.equal(await phone.evaluate(()=>!!probe.state.cwBoard.hoverPoint),true,'position circle remains on pen down');
    assert.equal(await viewer.locator('#teacherHoverPointer').isVisible(),true);
    await phone.locator('#cwAnnotationCanvas').dispatchEvent('pointercancel',{pointerType:'pen',pointerId:83,button:0,buttons:0});
    const count=await phone.evaluate(()=>probe.state.cwBoard.count);await pointerStroke(phone,'cwAnnotationCanvas','touch');
    assert.equal(await phone.evaluate(()=>probe.state.cwBoard.count),count);
    await pointerStroke(phone,'cwAnnotationCanvas');await phone.waitForFunction(n=>probe.state.cwBoard.count>n,count);
    await phone.evaluate(()=>{probe.setCoursewarePenMode(false);document.getElementById('toast').hidden=true;});
    await phone.locator('#cwPenButton').dispatchEvent('pointerdown',{pointerType:'pen',pointerId:71});await phone.locator('#cwPenButton').dispatchEvent('click');
    assert.equal(await phone.locator('#toast').isVisible(),false,'pen activation should not warn');
    await phone.waitForTimeout(600);const before=await phone.evaluate(()=>probe.state.cwView.translateY);
    await touchDrag(phone,'cwStage');assert.notEqual(await phone.evaluate(()=>probe.state.cwView.translateY),before);
    await touchDrag(phone,'cwStage',{pinch:true});assert.ok(await phone.evaluate(()=>probe.state.cwView.scale>1));
    console.log('PASS '+engine+' finger cannot draw, pen can draw, finger-only warning and gestures');
    for(const size of [{width:568,height:320},{width:667,height:375},{width:844,height:390},{width:390,height:844},{width:1024,height:768},{width:667,height:375}]) {
      await phone.setViewportSize(size);
      if(size.height<=500)await phone.locator('.lesson-tools-toggle').click();
      for(const id of ['cwClearButton','cwWidthButton','cwEraserButton','cwUndoButton','cwLeaveButton','cwCloseButton','cwQuickPage']) {
        const b=phone.locator('#'+id);await b.scrollIntoViewIfNeeded();const r=await b.boundingBox();assert.ok(r&&r.x>=0&&r.y>=0&&r.x+r.width<=size.width+1&&r.y+r.height<=size.height+1,id+' toolbar clipped '+JSON.stringify(size));
      }
      if(size.height<=500){assert.ok((await phone.locator('.lesson-rail-compact').boundingBox()).width<=74);await phone.keyboard.press('Escape');}
    }
    await phone.screenshot({path:path.join(output,'toolbar.png')});
    await phone.evaluate(()=>probe.openBoard('light'));await phone.waitForFunction(()=>probe.boardSession?.board.ready);
    await viewer.waitForFunction(()=>state.blackboard.active);
    await pointerHover(phone,'boardCanvas');
    await viewer.waitForFunction(()=>{const p=document.getElementById('teacherHoverPointer');return p&&!p.hidden;});
    await phone.locator('#boardCanvas').dispatchEvent('pointerleave');
    await viewer.waitForFunction(()=>document.getElementById('teacherHoverPointer')?.hidden===true);
    await pointerStroke(phone,'boardCanvas','touch');assert.equal(await phone.evaluate(()=>probe.boardSession.board.strokes.length),0);
    await pointerStroke(phone,'boardCanvas');await viewer.waitForFunction(()=>state.blackboard.pages[0].strokes.length===1);
    assert.equal(await phone.evaluate(()=>!!probe.boardSession.board.hoverPoint),true,'board circle follows the writing pen');
    assert.equal(await viewer.locator('#teacherHoverPointer').isVisible(),true,'viewer keeps the circle while ink arrives');
    await viewer.mouse.move(120,140);await viewer.mouse.down();await viewer.mouse.move(260,180,{steps:8});await viewer.mouse.up();
    await phone.waitForFunction(()=>probe.boardSession.board.completed.length===2);
    await phone.locator('#boardUndoButton').click();await viewer.waitForFunction(()=>state.blackboard.pages[0].strokes.length===1);
    await phone.waitForFunction(()=>probe.boardSession.board.strokes.length===1);
    await viewer.evaluate(()=>{state.blackboard.panX=-1500;state.blackboard.panY=1900;state.blackboard.scale=2;renderBlackboard();});
    await phone.waitForFunction(()=>probe.boardSession.board.viewport?.x<0);
    await pointerStroke(phone,'boardCanvas');await viewer.waitForFunction(()=>state.blackboard.pages[0].strokes.length===2);
    assert.ok(await viewer.evaluate(()=>state.blackboard.pages[0].strokes.at(-1).points.some(p=>p.x<0||p.y>900)));
    await phone.locator('#boardResetButton').click();await viewer.waitForFunction(()=>Math.abs(state.blackboard.scale-1)<1e-6);
    // Native pointer input drives phone navigation and returns its document center.
    await phone.locator('#boardCanvas').evaluate(c=>{const r=c.getBoundingClientRect();for(const [type,dx] of [['pointerdown',0],['pointermove',-80],['pointerup',-80]])c.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerId:9,pointerType:'touch',clientX:r.left+r.width/2+dx,clientY:r.top+r.height/2}));});
    await viewer.waitForFunction(()=>state.blackboard.panX>1);
    console.log('PASS '+engine+' bidirectional ink, undo, infinite coordinates and viewports');
    await phone.locator('#boardInsertButton').click();const ref=phone.locator('[data-board-reference]');await ref.waitFor({state:'visible'});
    await phone.waitForFunction(()=>{const c=document.querySelector('[data-board-reference] canvas');return c?.width>1;});
    await phone.waitForFunction(()=>{const c=document.querySelector('[data-board-reference] canvas');const pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;return pixels.some((v,i)=>i%4===0&&v<100);});
    await ref.getByRole('button',{name:'↻',exact:true}).click();
    await viewer.waitForFunction(()=>{const c=document.querySelector('[data-board-reference]');return c&&!c.hidden;});
    const header=await ref.locator('div').first().boundingBox();await phone.mouse.move(header.x+15,header.y+18);await phone.mouse.down();await phone.mouse.move(header.x-45,header.y+48,{steps:5});await phone.mouse.up();
    const geometry=await ref.evaluate(el=>[el.style.left,el.style.top,el.style.width,el.style.height]);
    await viewer.waitForFunction(expected=>{const el=document.querySelector('[data-board-reference]');return [el.style.left,el.style.top,el.style.width,el.style.height].every((v,i)=>Math.abs(parseFloat(v)-parseFloat(expected[i]))<.001);},geometry);
    const corner=await ref.locator('div').last().boundingBox();await phone.mouse.move(corner.x+16,corner.y+16);await phone.mouse.down();await phone.mouse.move(corner.x+40,corner.y+38,{steps:5});await phone.mouse.up();
    const resized=await ref.evaluate(el=>[el.style.width,el.style.height]);
    if(JSON.stringify(resized)===JSON.stringify(geometry.slice(2))){await phone.screenshot({path:path.join(output,'resize-failure.png')});console.error('resize diagnostic',await ref.evaluate(el=>({rect:el.getBoundingClientRect().toJSON(),corner:el.querySelector('div:last-child').getBoundingClientRect().toJSON(),html:el.outerHTML.slice(-650)})),corner);}
    assert.notDeepEqual(resized,geometry.slice(2));
    await viewer.waitForFunction(expected=>{const el=document.querySelector('[data-board-reference]');return [el.style.width,el.style.height].every((v,i)=>Math.abs(parseFloat(v)-parseFloat(expected[i]))<.001);},resized);
    await ref.getByRole('button',{name:'+',exact:true}).click();
    for(const size of [{width:568,height:320},{width:390,height:844},{width:667,height:375}]) {
      await phone.setViewportSize(size);
      const host=await phone.locator('#boardReferenceHost').boundingBox(),box=await ref.boundingBox();
      assert.ok(box.x>=host.x-1&&box.y>=host.y-1&&box.x+box.width<=host.x+host.width+1&&box.y+box.height<=host.y+host.height+1,'reference controls must fit phone');
    }
    await phone.screenshot({path:path.join(output,'board.png')});
    await viewer.locator('[data-board-reference]').getByRole('button',{name:'×',exact:true}).click();await ref.waitFor({state:'hidden'});
    await viewer.evaluate(()=>addBlackboardPage());await phone.waitForFunction(()=>probe.boardSession.board.page===1&&probe.boardSession.board.strokes.length===0);
    await phone.evaluate(()=>probe.state.signaling.socket.close());await phone.waitForFunction(()=>!probe.state.joined);await phone.waitForFunction(()=>probe.state.joined&&probe.boardSession?.board.ready);
    assert.equal(await phone.evaluate(()=>probe.boardSession.board.page),1);
    await phone.locator('#boardClose').click();await viewer.waitForFunction(()=>!state.blackboard.active);
    console.log('PASS '+engine+' reference window, viewer close, pages and reconnection');
    const pdf=await PDFDocument.create();const pdfPage=pdf.addPage([600,1500]);pdfPage.drawRectangle({x:20,y:1000,width:400,height:120,color:rgb(.1,.3,.8)});const pdfBytes=Buffer.from(await pdf.save());
    // WebKit worker requests bypass Playwright routing on Windows. Serve the
    // PDF from the isolated server so its real worker can fetch the same file.
    await fs.writeFile(path.join(server.directory,'web','recent.pdf'),pdfBytes);
    for(const c of new Set([context,screenContext])){
      await c.route('**/recent.pdf',r=>r.fulfill({contentType:'application/pdf',body:pdfBytes}));
      await c.route('**/recent.pdf.metadata*',r=>r.fulfill({json:{conversion:null,videos:[]}}));
    }
    await phone.evaluate(url=>probe.openCourseware({url,title:'Long document'}),server.base+'/recent.pdf');
    await phone.waitForFunction(()=>probe.state.cwPdf.doc&&!probe.state.cwPdf.rendering&&probe.state.cwBoard.enabled).catch(async e=>{console.error(await phone.evaluate(()=>({hint:document.getElementById('cwStageHint').textContent,doc:!!probe.state.cwPdf.doc,rendering:probe.state.cwPdf.rendering,enabled:probe.state.cwBoard.enabled})));throw e;});
    await viewer.waitForFunction(()=>state.courseware?.displayedPage===1);
    await phone.evaluate(()=>probe.setCoursewarePenMode(true));
    await pointerHover(phone,'cwAnnotationCanvas');
    await viewer.waitForFunction(()=>{const p=document.getElementById('teacherHoverPointer');return p&&!p.hidden;});
    await phone.locator('#cwAnnotationCanvas').dispatchEvent('pointerleave');
    await viewer.waitForFunction(()=>document.getElementById('teacherHoverPointer')?.hidden===true);
    console.log('PASS '+engine+' PDF hover pointer and exit');
    await phone.evaluate(()=>{window.outgoing=[];const send=probe.state.signaling.send.bind(probe.state.signaling);probe.state.signaling.send=m=>{outgoing.push(m);return send(m);};});
    await viewer.evaluate(()=>{state.imageView.centerY=.85;applyCoursewareImageViewTransform();});
    await phone.waitForFunction(()=>probe.state.cwView.translateY<0);
    assert.equal(await phone.evaluate(()=>outgoing.filter(m=>m.type==='courseware.image.viewport').length),0,'following screen must not echo');
    console.log('PASS '+engine+' landscape long-document scrolling follows viewer without echo');
    await phone.evaluate(url=>{probe.state.media.queue=[{kind:'image',url,title:'Media pen',status:'ready',scale:1}];probe.switchToReadyMediaItem(0);},server.base+'/recent.png');
    await phone.waitForFunction(()=>probe.state.mediaBoard.enabled&&document.getElementById('mediaPreview').naturalWidth===600).catch(async e=>{console.error(await phone.evaluate(()=>({enabled:probe.state.mediaBoard.enabled,pen:probe.state.mediaBoard.penMode,item:probe.state.media.queue[0],src:document.getElementById('mediaPreview').src,image:document.getElementById('mediaPreview').naturalWidth,screen:probe.state.screen})));throw e;});
    await phone.locator('#mediaPenButton').click();
    await pointerHover(phone,'mediaAnnotationCanvas');
    await viewer.waitForFunction(()=>{const p=document.getElementById('teacherHoverPointer');return p&&!p.hidden;});
    await phone.locator('#mediaAnnotationCanvas').dispatchEvent('pointerleave');
    await viewer.waitForFunction(()=>document.getElementById('teacherHoverPointer')?.hidden===true);
    const mediaCount=await phone.evaluate(()=>probe.state.mediaBoard.count);
    await pointerStroke(phone,'mediaAnnotationCanvas','touch');assert.equal(await phone.evaluate(()=>probe.state.mediaBoard.count),mediaCount);
    await pointerStroke(phone,'mediaAnnotationCanvas');assert.ok(await phone.evaluate(n=>probe.state.mediaBoard.count>n,mediaCount));
    await phone.waitForTimeout(600);await touchDrag(phone,'mediaPreviewBox',{pinch:true});assert.ok(await phone.evaluate(()=>probe.state.media.queue[0].scale>1));
    await touchDrag(phone,'mediaPreviewBox');assert.ok(await phone.evaluate(()=>Math.abs(probe.state.media.queue[0].panY)>0));
    await phone.screenshot({path:path.join(output,'media.png')});
    for(const id of ['mediaClearButton','mediaWidthButton','mediaEraserButton','mediaUndoButton','mediaBack','mediaEndButton']){
      const b=phone.locator('#'+id);await b.scrollIntoViewIfNeeded();const r=await b.boundingBox();assert.ok(r&&r.x>=0&&r.y>=0&&r.x+r.width<=668&&r.y+r.height<=376,id+' media toolbar clipped '+JSON.stringify(r));
    }
    console.log('PASS '+engine+' media stylus-only drawing, finger pan/pinch and landscape toolbar');
    await phone.evaluate(()=>{probe.recordSession.kind='whiteboard';probe.recordSession.item=null;document.getElementById('recordBoard').hidden=false;document.getElementById('viewRecord').hidden=false;probe.ensureRecordBoard();});
    const recordCount=await phone.evaluate(()=>probe.recordSession.board.count);await pointerStroke(phone,'recordAnnotationCanvas','touch');assert.equal(await phone.evaluate(()=>probe.recordSession.board.count),recordCount);
    await pointerStroke(phone,'recordAnnotationCanvas');assert.ok(await phone.evaluate(n=>probe.recordSession.board.count>n,recordCount));
    await phone.waitForTimeout(600);await touchDrag(phone,'recordStage');assert.ok(await phone.evaluate(()=>probe.recordSession.view.y<0));
    await touchDrag(phone,'recordStage',{pinch:true});assert.ok(await phone.evaluate(()=>probe.recordSession.view.zoom>1));
    // The real service worker controls reloads and may bypass the probe route.
    await phone.reload();await phone.locator('#viewConnect').waitFor({state:'visible'});
    assert.equal(await phone.locator('#stylusOnlyButton').getAttribute('aria-pressed'),'true','global switch survives reload');
    assert.deepEqual(errors,[]);console.log('PASS '+engine+' recording stylus routing; no page errors. Evidence: '+output);
  } finally {await browser?.close();await screenBrowser?.close();await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
