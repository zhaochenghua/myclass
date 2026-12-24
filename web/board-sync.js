/* Shared board document bridge. The viewer serializes mutations in websocket order. */
function createBoardSync(api) {
  const rect = element => api.getRect ? api.getRect(element) : element.getBoundingClientRect();
  const point = event => api.getPoint ? api.getPoint(event) : { x: event.clientX, y: event.clientY };
  let timer = null, batch = 0, sequence = 0, lastInk = '', lastLive = '', lastViewport = '';
  let reference = null, referenceImage = null, savedFrame = null, referenceNode = null;
  let referenceObserver = null;
  let disposed = false;
  let lastPage = -1;
  const acknowledgements = new Set();
  const send = payload => api.send({ type: 'viewer.board.sync', page: api.board().currentPage, ...payload });
  function frame() {
    const page = api.board().pages[api.board().currentPage];
    if (!page.phoneFrame) {
      const r = rect(api.canvas()), fit = Math.min(r.width / 1600, r.height / 900) || 1;
      page.phoneFrame = { x: (r.width - 1600*fit)/2, y: (r.height - 900*fit)/2, width:1600*fit, height:900*fit };
    }
    const r=rect(api.canvas()),ratio=(Math.min(r.width/1600,r.height/900)||1)*1600/page.phoneFrame.width;
    api.board().MIN_SCALE=.1*ratio;api.board().MAX_SCALE=8*ratio;
    return page.phoneFrame;
  }
  function normalize(stroke, live) {
    const f = frame();
    stroke.syncId ||= typeof stroke.pointerId === 'string' && stroke.pointerId.startsWith('phone:')
      ? stroke.pointerId : `viewer:${Date.now()}:${++sequence}`;
    return { id:stroke.syncId, live, color:stroke.color, width:stroke.width/f.height,
      isEraser:!!stroke.isEraser, squareEraser:!!stroke.isEraser && !stroke.uniformInk, mode:stroke.mode || 'solid', lineMode:!!stroke.lineMode,
      points:stroke.points.map(p => ({ x:(p.x-f.x)/f.width, y:(p.y-f.y)/f.height, t:p.t||0, p:Number.isFinite(p.p)?p.p:.5 })) };
  }
  function report(force = false) {
    if (!api.board().active || !api.connected()) return;
    const b = api.board(), f = frame(), r = rect(api.canvas());
    const fit = Math.min(r.width/1600,r.height/900) || 1;
    const viewport = { x:(b.panX+r.width/(2*b.scale)-f.x)/f.width,
      y:(b.panY+r.height/(2*b.scale)-f.y)/f.height, zoom:Math.max(.1,Math.min(8,b.scale*f.width/(1600*fit))) };
    const viewKey = JSON.stringify(viewport);
    if (force || lastPage !== b.currentPage || viewKey !== lastViewport) { lastViewport=viewKey; send({ action:'viewport',viewport }); }
    const strokes = b.pages[b.currentPage].strokes.map(s => normalize(s,false));
    const live = [...b.activeStrokes.values()].map(s => normalize(s,true));
    const inkKey = JSON.stringify(strokes), liveKey = JSON.stringify(live);
    const samePage = lastPage === b.currentPage;
    if (force || !samePage || inkKey !== lastInk || liveKey !== lastLive || acknowledgements.size) {
      const keep = !force && samePage && inkKey === lastInk;
      ++batch;
      send({ action:'reset', batch, keep, acknowledged:[...acknowledgements] });
      for (const s of [...(keep ? [] : strokes), ...live]) {
        for (let i=0; i<s.points.length; i+=256) send({ action:'ink',batch,...s,start:i===0,points:s.points.slice(i,i+256) });
      }
      send({ action:'commit',batch });
      acknowledgements.clear();
      lastInk=inkKey; lastLive=liveKey; lastPage=b.currentPage;
    }
    if (force) send({ action:'reference', reference:reference || {id:'none',visible:false} });
  }
  function schedule() {
    if (timer !== null) return;
    timer = setTimeout(() => { timer=null; report(); }, 80);
  }
  function capture() {
    try {
      const source=api.source();
      if (!source || !(source.width || source.naturalWidth)) return null;
      const r=api.viewport().getBoundingClientRect(), s=source.getBoundingClientRect();
      const scale=Math.min(1,1200/Math.max(r.width,r.height));
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(r.width*scale)); canvas.height=Math.max(1,Math.round(r.height*scale));
      const ctx=canvas.getContext('2d'); ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
      // Bounding boxes alone lose rotated-image orientation. Reapply the CSS
      // linear transform around its already-transformed center.
      const matrix=new DOMMatrix(getComputedStyle(source).transform);
      ctx.save();ctx.translate((s.left+s.width/2-r.left)*scale,(s.top+s.height/2-r.top)*scale);
      ctx.scale(scale,scale);ctx.transform(matrix.a,matrix.b,matrix.c,matrix.d,0,0);
      ctx.drawImage(source,-source.clientWidth/2,-source.clientHeight/2,source.clientWidth,source.clientHeight);ctx.restore();
      const annotations=api.annotations();
      if(annotations) ctx.drawImage(annotations,0,0,canvas.width,canvas.height);
      return canvas.toDataURL('image/jpeg',.8);
    } catch { return null; }
  }
  function opened() {
    savedFrame = capture();
    reference = null; referenceImage=null; renderReference();
    lastInk=lastLive=lastViewport=''; lastPage=-1; acknowledgements.clear();
    schedule();
  }
  function insert() {
    const data=savedFrame || capture();
    if(!data) { send({action:'error',message:'当前没有可插入的课件画面，请先投屏图片或文档。'}); return; }
    reference={id:`frame:${Date.now()}`,visible:true,x:.62,y:.04,w:.34,h:.34,zoom:1,rotation:0,offsetX:0,offsetY:0,data};
    loadReference(); send({action:'reference',reference});
  }
  function loadReference() {
    if(reference && reference.data && (!referenceImage || referenceImage.src !== reference.data)) {
      referenceImage=new Image(); referenceImage.onload=renderReference;referenceImage.src=reference.data;
    }
    renderReference();
  }
  function changed() {
    renderReference();
    const {data,...geometry}=reference;
    send({action:'reference',reference:geometry});
  }
  function renderReference() {
    if(disposed)return;
    if (!referenceNode) {
      const box=document.createElement('div');referenceNode=box;box.dataset.boardReference='true';
      box.style.cssText='position:absolute;z-index:4;box-sizing:border-box;border:2px solid #38bdf8;border-radius:8px;background:#fff;overflow:hidden;touch-action:none;min-width:120px;min-height:100px;';
      const header=document.createElement('div');header.style.cssText='height:36px;display:flex;align-items:center;justify-content:space-around;background:#172033;color:white;cursor:move;touch-action:none';
      const label=document.createElement('span');label.textContent='课件画面';header.append(label);box.append(header);
      const image=document.createElement('canvas');image.style.cssText='width:100%;height:calc(100% - 36px);display:block;touch-action:none';box.append(image);
      for(const [text,fn] of [['−',()=>{reference.zoom=Math.max(1,reference.zoom/1.2);}],['+',()=>{reference.zoom=Math.min(6,reference.zoom*1.2);}],['↻',()=>{reference.rotation=(reference.rotation+90)%360;}],['×',()=>{reference.visible=false;}]]) {
        const btn=document.createElement('button');btn.textContent=text;btn.style.cssText='min-width:32px;height:32px;color:white;background:#334155;border:0';
        btn.onpointerdown=e=>e.stopPropagation();btn.onclick=e=>{e.stopPropagation();fn();changed();};header.append(btn);
      }
      const resize=document.createElement('div');resize.textContent='↘';resize.style.cssText='position:absolute;right:0;bottom:0;width:32px;height:32px;background:#172033;color:white;cursor:nwse-resize;touch-action:none';box.append(resize);
      const drag=(target,kind)=>{
        const pointers=new Map();let previous=null;
        const sample=()=>{const a=[...pointers.values()];return {x:a.reduce((s,p)=>s+p.x,0)/a.length,y:a.reduce((s,p)=>s+p.y,0)/a.length,span:a.length>1?Math.hypot(a[1].x-a[0].x,a[1].y-a[0].y):0};};
        target.onpointerdown=e=>{e.stopPropagation();e.preventDefault();target.setPointerCapture(e.pointerId);pointers.set(e.pointerId,point(e));previous=sample();};
        target.onpointermove=e=>{if(!pointers.has(e.pointerId)||!reference) return;e.stopPropagation();e.preventDefault();pointers.set(e.pointerId,point(e));const now=sample(),r=rect(api.canvas());
          if(kind==='move'){reference.x=Math.max(0,Math.min(1-reference.w,reference.x+(now.x-previous.x)/r.width));reference.y=Math.max(0,Math.min(1-reference.h,reference.y+(now.y-previous.y)/r.height));}
          if(kind==='resize'){reference.w=Math.max(.15,Math.min(1-reference.x,reference.w+(now.x-previous.x)/r.width));reference.h=Math.max(.15,Math.min(1-reference.y,reference.h+(now.y-previous.y)/r.height));}
          if(kind==='image'){if(now.span&&previous.span)reference.zoom=Math.max(1,Math.min(6,reference.zoom*now.span/previous.span));reference.offsetX=Math.max(-3,Math.min(3,reference.offsetX+(now.x-previous.x)/image.clientWidth));reference.offsetY=Math.max(-3,Math.min(3,reference.offsetY+(now.y-previous.y)/image.clientHeight));}
          previous=now;changed();};
        const end=e=>{pointers.delete(e.pointerId);previous=pointers.size?sample():null;};target.onpointerup=end;target.onpointercancel=end;
      };
      drag(header,'move');drag(image,'image');drag(resize,'resize');
      api.overlay().append(box);
      referenceObserver=new ResizeObserver(()=>renderReference());referenceObserver.observe(box);
    }
    referenceNode.hidden=!(reference && reference.visible);
    if(!(reference && reference.visible))return;
    Object.assign(referenceNode.style,{left:`${reference.x*100}%`,top:`${reference.y*100}%`,width:`${reference.w*100}%`,height:`${reference.h*100}%`});
    // Hosts with larger accessible controls may clamp the displayed position
    // without changing the shared normalized window geometry.
    for(const [key,value] of Object.entries({x:reference.x,y:reference.y,w:reference.w,h:reference.h}))
      referenceNode.style.setProperty(`--reference-${key}`,`${value*100}%`);
    const canvas=referenceNode.querySelector('canvas'),ctx=canvas.getContext('2d');
    canvas.width=Math.max(1,referenceNode.clientWidth);canvas.height=Math.max(1,referenceNode.clientHeight-36);
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    if(!(referenceImage && referenceImage.naturalWidth))return;
    const rotated=reference.rotation%180!==0;
    const fit=Math.min(canvas.width/(rotated?referenceImage.height:referenceImage.width),canvas.height/(rotated?referenceImage.width:referenceImage.height))*reference.zoom;
    ctx.translate(canvas.width*(.5+reference.offsetX),canvas.height*(.5+reference.offsetY));ctx.rotate(reference.rotation*Math.PI/180);ctx.scale(fit,fit);ctx.drawImage(referenceImage,-referenceImage.width/2,-referenceImage.height/2);
  }
  function receive(message) {
    if(message.action==='request'){report(true);return;}
    if(!api.board().active)return;
    if(message.action==='insert'){insert();return;}
    if(message.page!==api.board().currentPage)return;
    if(message.action==='viewport'){
      const f=frame(),r=rect(api.canvas()),v=message.viewport,b=api.board();
      b.scale=v.zoom*Math.min(r.width/1600,r.height/900)*1600/f.width;
      b.panX=f.x+v.x*f.width-r.width/(2*b.scale); b.panY=f.y+v.y*f.height-r.height/(2*b.scale);api.render();
    }
    if(message.action==='reference' && reference && message.reference.id===reference.id){reference={...reference,...message.reference};loadReference();send({action:'reference',reference:message.reference});}
  }
  return { schedule, report, opened, receive, insert, frame,
    updateReference(next) {
      reference=(reference && reference.id===next.id) ? {...reference,...next} : {...next};
      if(referenceImage && referenceImage.src!==reference.data)referenceImage=null;
      loadReference();
    },
    destroy() { disposed=true;if(timer!==null)clearTimeout(timer);if(referenceObserver)referenceObserver.disconnect();if(referenceNode)referenceNode.remove();referenceNode=null;reference=null;referenceImage=null; },
    acknowledge(id) { acknowledgements.add(id); schedule(); } };
}
if (typeof module !== 'undefined') module.exports={createBoardSync};
