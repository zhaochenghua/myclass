const test = require('node:test');
const assert = require('node:assert/strict');
const { createBoardSync } = require('./board-sync');
const { cleanBoardMessage } = require('../server/boardProtocol');

function fixture(width=1280,height=720) {
  const board={active:true,currentPage:0,pages:[{strokes:[]}],activeStrokes:new Map(),panX:0,panY:0,scale:1};
  const messages=[];
  let renders=0;
  const rect={width,height};
  const sync=createBoardSync({board:()=>board,canvas:()=>({getBoundingClientRect:()=>rect}),connected:()=>true,
    send:m=>{const clean=cleanBoardMessage(m);assert.ok(clean,JSON.stringify(m).slice(0,200));messages.push(clean);},render:()=>{renders++;}});
  return {board,messages,sync,rect,get renders(){return renders;}};
}
test('ink outside the original board survives snapshots and long strokes are chunked',()=>{
  const f=fixture(), frame=f.sync.frame();
  f.board.pages[0].strokes.push({color:'#123456',width:5,points:Array.from({length:600},(_,i)=>({x:frame.x+(i/100-2)*frame.width,y:-frame.height,p:.7,t:i}))});
  f.sync.report();
  const chunks=f.messages.filter(m=>m.action==='ink');
  assert.deepEqual(chunks.map(m=>m.points.length),[256,256,88]);
  assert.equal(chunks[0].points[0].x,-2);assert.ok(Math.abs(chunks[2].points.at(-1).x-3.99)<1e-10);
  assert.ok(chunks.every(m=>m.id===chunks[0].id));
  assert.deepEqual(chunks.map(m=>m.start),[true,false,false]);
  f.messages.length=0;f.sync.report();assert.equal(f.messages.length,0);
});
test('live updates retain completed ink, completion and undo replace it',()=>{
  const f=fixture(), stroke={color:'#000000',width:5,points:[{x:100,y:200}]};
  f.board.pages[0].strokes.push(stroke);f.sync.report();f.messages.length=0;
  f.board.activeStrokes.set(7,{...stroke,points:[{x:300,y:400}]});f.sync.report();
  assert.equal(f.messages.find(m=>m.action==='reset').keep,true);
  assert.equal(f.messages.find(m=>m.action==='ink').live,true);
  f.messages.length=0;f.board.activeStrokes.clear();f.board.pages[0].strokes=[];f.sync.report();
  assert.equal(f.messages.find(m=>m.action==='reset').keep,false);
  assert.equal(f.messages.filter(m=>m.action==='ink').length,0);
});
test('immediate undo still acknowledges the completed phone stroke',()=>{
  const f=fixture();f.sync.report();f.messages.length=0;
  f.sync.acknowledge('phone:123');f.sync.report();
  assert.deepEqual(f.messages.find(m=>m.action==='reset').acknowledged,['phone:123']);
});
test('document center and zoom round trip at portrait and landscape sizes',()=>{
  for(const [w,h] of [[1280,720],[720,1280],[1920,1080]]) {
    const f=fixture(w,h),viewport={x:-2.25,y:4.5,zoom:2.75};
    f.sync.receive({action:'viewport',page:0,viewport});f.sync.report();
    const initial=f.messages.find(m=>m.action==='viewport').viewport;
    for(const k of ['x','y','zoom'])assert.ok(Math.abs(initial[k]-viewport[k])<1e-10);
    f.messages.length=0;f.rect.width=h;f.rect.height=w;
    f.sync.receive({action:'viewport',page:0,viewport});f.sync.report();
    const v=f.messages.find(m=>m.action==='viewport')?.viewport;
    if(v)for(const k of ['x','y','zoom'])assert.ok(Math.abs(v[k]-viewport[k])<1e-10);
    const previous=f.board.panX;f.sync.receive({action:'viewport',page:1,viewport:{x:0,y:0,zoom:1}});assert.equal(f.board.panX,previous);
  }
});
test('switching an empty page still sends its viewport and complete snapshot',()=>{
  const f=fixture();f.sync.report();f.messages.length=0;
  f.board.pages.push({strokes:[]});f.board.currentPage=1;f.sync.report();
  assert.ok(f.messages.some(m=>m.action==='viewport'&&m.page===1));
  assert.equal(f.messages.find(m=>m.action==='reset').keep,false);
});
test('board protocol rejects malformed coordinates and images',()=>{
  assert.equal(cleanBoardMessage({type:'board.control',action:'viewport',page:0,viewport:{x:NaN,y:0,zoom:1}}),null);
  assert.equal(cleanBoardMessage({type:'viewer.board.sync',action:'ink',page:0,batch:1,id:'x',points:[{x:Infinity,y:0}]}),null);
  const reference={id:'image',visible:true,x:.6,y:0,w:.3,h:.3,zoom:1,rotation:90,offsetX:0,offsetY:0};
  assert.ok(cleanBoardMessage({type:'board.control',action:'reference',page:0,reference}));
  assert.equal(cleanBoardMessage({type:'board.control',action:'reference',page:0,reference:{...reference,data:'https://example.com/image'}}),null);
});
test('square and round erasers retain their shapes and pen styles survive sync',()=>{
  const f=fixture();
  for(const style of [{isEraser:true},{isEraser:true,uniformInk:true},{mode:'dashed'},{mode:'dashdot'},{mode:'highlighter'},{lineMode:true}])
    f.board.pages[0].strokes.push({color:'#123456',width:10,points:[{x:20,y:30}],...style});
  f.sync.report();
  const ink=f.messages.filter(m=>m.action==='ink');
  assert.equal(ink[0].squareEraser,true);assert.equal(ink[1].squareEraser,false);
  assert.deepEqual(ink.slice(2,5).map(m=>m.mode),['dashed','dashdot','highlighter']);
  assert.equal(ink[5].lineMode,true);
});
