import { capturePdfState, extractPdfAddition } from './pdfAddition.mjs?v=20261107-legacyworker';
import { loadPdfJs } from './pdfview.js?v=20261107-legacyworker';
import { showAppDialog } from './dialogs.mjs?v=20261122-dialog';

// Compatibility for saved adjustments made by the original red-ink engine.
// solve after = alpha * ink + (1-alpha) * before at each changed pixel.
export function separateAddition(before, after, width, height) {
  if (before.length !== after.length || before.length !== width * height * 4) throw Error('画面尺寸不一致');
  const histogram = new Map();
  let changed = 0;
  for (let i = 0; i < before.length; i += 4) {
    if (Math.max(...[0,1,2].map(c => Math.abs(after[i+c] - before[i+c]))) < 12) continue;
    changed++;
    if (after[i] > 150 && after[i] > after[i+1] + 80 && after[i] > after[i+2] + 80) {
      const key = [after[i], after[i+1], after[i+2]].join(',');
      histogram.set(key, (histogram.get(key) || 0) + 1);
    }
  }
  if (changed < 4) return null;
  // Thin glyphs can contain more antialiased pink pixels than solid red ones.
  // Those pinks already include the background; treating the most common one
  // as ink makes the darker strokes impossible to reconstruct. Pick the mode
  // near the strongest red chroma instead, keeping the residual checks below.
  const candidates = [...histogram].map(([key,count]) => {
    const rgb = key.split(',').map(Number);
    return { key, count, chroma: rgb[0] - Math.max(rgb[1],rgb[2]) };
  });
  const strongest = candidates.reduce((max,c) => Math.max(max,c.chroma),0);
  const dominant = candidates.filter(c => c.chroma >= strongest * .95)
    .sort((a,b) => b.count-a.count)[0];
  if (!dominant) throw Error('包含非红色新增内容、消失或移动，暂不能可靠分离');
  const color = dominant.key.split(',').map(Number);
  const pixels = new Uint8ClampedArray(before.length);
  let bad = 0, x0 = width, y0 = height, x1 = 0, y1 = 0;
  for (let i = 0; i < before.length; i += 4) {
    const delta = [0,1,2].map(c => after[i+c]-before[i+c]);
    if (Math.max(...delta.map(Math.abs)) < 5) continue;
    const vector = color.map((v,c) => v-before[i+c]);
    const denominator = vector.reduce((s,v) => s+v*v,0);
    const alpha = denominator ? Math.max(0, Math.min(1, vector.reduce((s,v,c) => s+v*delta[c],0)/denominator)) : 0;
    const residual = Math.max(...delta.map((v,c) => Math.abs(v-alpha*vector[c])));
    if (residual > 15) { bad++; continue; }
    if (alpha < .015) continue;
    pixels.set([...color, Math.round(alpha*255)], i);
    const x = (i/4)%width, y = Math.floor(i/4/width);
    x0=Math.min(x0,x); y0=Math.min(y0,y); x1=Math.max(x1,x); y1=Math.max(y1,y);
  }
  if (bad > Math.max(3, changed * .005) || x0 === width) throw Error('重叠处或画面变化无法可靠分离，本页暂不支持移动');
  return { pixels, bounds:{x:x0,y:y0,width:x1-x0+1,height:y1-y0+1} };
}

// Split at actual whitespace, not connected strokes: disconnected parts of a
// Chinese character must stay together. PDF text boxes protect complete words;
// separately encoded check marks are allowed a smaller separating gutter.
export function splitAddition(addition, width, height, textItems = []) {
  const ink = addition.pixels;
  const intersects = (a,b) => a.x < b.x+b.width && a.x+a.width > b.x && a.y < b.y+b.height && a.y+a.height > b.y;
  const hints = textItems.filter(t => t.label && t.bounds &&
    Object.values(t.bounds).every(Number.isFinite) && t.bounds.width>0 && t.bounds.height>0 && intersects(t.bounds,addition.bounds));
  const heights = hints.map(t=>t.bounds.height).sort((a,b)=>a-b);
  const gapLimit = Math.max(6, Math.min(24, (heights[Math.floor(heights.length/2)] || 20) * .55));
  const symbol = label => /^[√✓✔☑×✕✖✗✘]+$/u.test(label.trim());
  const leaves=[];
  function partition(box, depth) {
    const cols=new Uint32Array(box.width),rows=new Uint32Array(box.height);
    for(let y=box.y;y<box.y+box.height;y++)for(let x=box.x;x<box.x+box.width;x++){
      if(ink[(y*width+x)*4+3]){cols[x-box.x]++;rows[y-box.y]++;}
    }
    const local=hints.filter(t=>intersects(t.bounds,box));
    let best=null;
    for(const [axis,bins,origin] of [['x',cols,box.x],['y',rows,box.y]]){
      for(let i=1;i<bins.length-1;i++){
        if(bins[i])continue;
        const start=i;while(i<bins.length&&!bins[i])i++;
        if(i===bins.length)break;
        const length=i-start,cut=origin+(start+i)/2;
        // Protect text boxes including whitespace between their glyphs.
        const crossing=local.some(t=>t.bounds[axis]<cut && t.bounds[axis]+t.bounds[axis==='x'?'width':'height']>cut);
        const before=local.filter(t=>t.bounds[axis]+t.bounds[axis==='x'?'width':'height']<=cut);
        const after=local.filter(t=>t.bounds[axis]>=cut);
        const separateSymbol=before.length && after.length && [...before,...after].some(t=>symbol(t.label));
        if(crossing||length<(separateSymbol?2:gapLimit))continue;
        const score=length/(axis==='x'?gapLimit:gapLimit*.8);
        if(!best||score>best.score)best={axis,cut:Math.floor(cut),score};
      }
    }
    if(best && depth<8 && leaves.length<63){
      if(best.axis==='x'){
        partition({...box,width:best.cut-box.x},depth+1);
        partition({...box,x:best.cut,width:box.x+box.width-best.cut},depth+1);
      }else{
        partition({...box,height:best.cut-box.y},depth+1);
        partition({...box,y:best.cut,height:box.y+box.height-best.cut},depth+1);
      }
      return;
    }
    let x0=width,y0=height,x1=-1,y1=-1;
    for(let y=box.y;y<box.y+box.height;y++)for(let x=box.x;x<box.x+box.width;x++)if(ink[(y*width+x)*4+3]){
      x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);
    }
    if(x1<0)return;
    const bounds={x:x0,y:y0,width:x1-x0+1,height:y1-y0+1};
    const pixels=new Uint8ClampedArray(bounds.width*bounds.height*4);
    for(let y=0;y<bounds.height;y++){
      const start=((y+bounds.y)*width+bounds.x)*4;
      pixels.set(ink.subarray(start,start+bounds.width*4),y*bounds.width*4);
    }
    const label=local.filter(t=>intersects(t.bounds,bounds)).map(t=>t.label).join(' ').slice(0,24);
    leaves.push({pixels,bounds,label});
  }
  partition(addition.bounds,0);
  return leaves.sort((a,b)=>a.bounds.y-b.bounds.y || a.bounds.x-b.bounds.x);
}

export function addedTextItems(previous, current) {
  const remaining = new Map();
  const key=t=>JSON.stringify([t.str,...t.transform.map(v=>Math.round(v*100)/100),Math.round(t.width*100)/100]);
  previous.forEach(t=>remaining.set(key(t),(remaining.get(key(t))||0)+1));
  return current.filter(t=>{const k=key(t),count=remaining.get(k)||0;if(count){remaining.set(k,count-1);return false;}return Boolean(t.str?.trim());});
}

function textHint(t, viewport) {
  const [a,b,c,d,e,f]=t.transform,[va,vb,vc,vd,ve,vf]=viewport.transform;
  const x=va*e+vc*f+ve,y=vb*e+vd*f+vf;
  const dx=va*a+vc*b,dy=vb*a+vd*b;
  // Rotated text cannot safely define horizontal word boundaries.
  if(Math.abs(dy)>.05*Math.abs(dx))return null;
  const h=Math.hypot(va*c+vc*d,vb*c+vd*d),w=Math.abs(t.width*viewport.scale);
  return {label:t.str.trim(),bounds:{x:dx<0?x-w:x,y:y-h*.85,width:w,height:h}};
}

const css = `
.slide-adjust{position:fixed;inset:0;z-index:20000;background:#eef2f6;color:#172b4d;display:flex;flex-direction:column;padding:max(10px,env(safe-area-inset-top)) 12px max(10px,env(safe-area-inset-bottom));gap:8px;font:15px system-ui;overflow:auto}
.slide-adjust header,.slide-adjust .adjust-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.slide-adjust h2{font-size:18px;margin:0;flex:1}.slide-adjust button,.slide-adjust select{font:inherit;border:1px solid #b7c8d8;border-radius:8px;padding:9px 12px;background:white;color:#172b4d;min-height:42px}.slide-adjust button:disabled{opacity:.45}.slide-adjust button[aria-pressed=true]{background:#d5e9ff;border-color:#1875cb}.slide-adjust p{margin:0;line-height:1.4}.slide-adjust .adjust-stage{min-height:100px;flex:1;display:flex;align-items:center;justify-content:center;overflow:hidden;background:#dfe6ed}.slide-adjust canvas{max-width:100%;max-height:100%;object-fit:contain;touch-action:none;box-shadow:0 2px 8px #0003}.slide-adjust .adjust-status{font-size:13px;color:#465b70}.slide-adjust .adjust-warning{font-size:13px;color:#875200}.slide-adjust .adjust-objects{display:flex;gap:6px;overflow:auto;max-height:100px;flex-wrap:wrap}.slide-adjust .adjust-step{font-variant-numeric:tabular-nums}.slide-adjust .adjust-save{background:#1674c5;color:white}
@media(max-height:500px){.slide-adjust{gap:4px}.slide-adjust button,.slide-adjust select{padding:5px 9px;min-height:32px}.slide-adjust .adjust-warning{font-size:11px}}
`;

export function openSlideAdjustment({root, pdf, entry, item, renderPdfPage, onClose, persistence,
  getRect = element => element.getBoundingClientRect(), getPoint = event => ({x:event.clientX,y:event.clientY})}) {
  const panel=document.createElement('section'); panel.className='slide-adjust';panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');panel.setAttribute('aria-label',`调整第 ${entry.slide} 页`);
  const style=document.createElement('style');style.textContent=css;panel.append(style);
  const make=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e;};
  const header=make('header'),title=make('h2','',`调整第 ${entry.slide} 页${persistence?'':' · 测试'}`),close=make('button','','返回预览');header.append(title,close);panel.append(header);
  panel.append(make('p','adjust-warning',persistence?'拖动新增文字或图片调整位置，保存后用于预览和下次播放。可恢复本页；重叠边缘请放大检查。':'本机预览草稿，不改变原课件和正式投屏。可分离逐步新增的文字或图片；重叠边缘请放大检查。'));
  const status=make('p','adjust-status','正在读取本页动画画面…');status.setAttribute('role','status');panel.append(status);
  const stage=make('div','adjust-stage'),canvas=make('canvas');canvas.width=canvas.height=0;stage.append(canvas);panel.append(stage);
  const objects=make('div','adjust-objects');objects.setAttribute('aria-label','可调整内容');panel.append(objects);
  const tools=make('div','adjust-tools'),prev=make('button','','上一状态'),step=make('span','adjust-step'),next=make('button','','下一状态'),compare=make('button','','查看原图'),zoomButton=make('button','','放大检查');tools.append(prev,step,next,compare,zoomButton);
  const undo=make('button','','撤销'),reset=make('button','','恢复本页'),save=make('button','adjust-save',persistence?'保存调整':'保存预览草稿');
  const arrows=[['←',-1,0],['↑',0,-1],['↓',0,1],['→',1,0]].map(([label,dx,dy])=>{const b=make('button','',label);b.setAttribute('aria-label',`微调${label}`);b.onclick=()=>move(dx,dy);tools.append(b);return b;});
  tools.append(undo,reset,save);panel.append(tools);root.append(panel);close.focus();
  let closed=false,ready=false,current=0,selected=-1,original=false,drag=null,history=[],dirty=false,zoomed=false,saving=false;
  const snapshots=[],layers=[];let base=null;
  const count=entry.last-entry.first+1;
  const identity=JSON.stringify([item.id||item.url,pdf.fingerprints?.[0],entry.slide,entry.first,entry.last]);
  const key='myclass.test.slide-adjust.v2:'+identity;
  const dialogController=new AbortController();
  function finish(){if(closed)return;closed=true;dialogController.abort();document.removeEventListener('keydown',keydown,true);panel.remove();snapshots.forEach(c=>{c.width=c.height=0;});layers.forEach(l=>{l.canvas.width=l.canvas.height=0;});canvas.width=canvas.height=0;onClose?.();}
  close.onclick=async()=>{if(saving||closed)return;if(!dirty){finish();return;}const discard=await showAppDialog({title:'放弃预览调整？',message:'尚未保存的调整将丢失。',confirmText:'放弃调整',cancelText:'继续调整',danger:true,root,signal:dialogController.signal});if(discard===true&&!closed&&!saving)finish();};
  function keydown(e){if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();close.click();}if(e.key==='Tab'){const all=[...panel.querySelectorAll('button')].filter(b=>!b.disabled);const first=all[0],last=all[all.length-1];if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}}
  document.addEventListener('keydown',keydown,true);
  const positions=()=>layers.map(l=>[l.dx,l.dy]);
  function remember(){history.push(positions());if(history.length>40)history.shift();dirty=true;}
  function draw(){
    if(!ready||closed)return;
    const ctx=canvas.getContext('2d');ctx.clearRect(0,0,canvas.width,canvas.height);
    if(original)ctx.drawImage(snapshots[current],0,0);
    else {ctx.drawImage(base,0,0);for(const l of layers)if(l.start<=current)ctx.drawImage(l.canvas,l.bounds.x+l.dx,l.bounds.y+l.dy);}
    const l=layers[selected];
    if(l&&l.start<=current&&!original){const b=l.bounds;ctx.strokeStyle='#1684df';ctx.lineWidth=2;ctx.setLineDash([6,4]);ctx.strokeRect(b.x+l.dx-4,b.y+l.dy-4,b.width+8,b.height+8);ctx.setLineDash([]);}
    step.textContent=`状态 ${current+1} / ${count}`;prev.disabled=current===0;next.disabled=current===count-1;
    arrows.forEach(b=>b.disabled=saving||!l||l.start>current||original);undo.disabled=saving||!history.length;reset.disabled=saving||!layers.some(l=>l.dx||l.dy);save.disabled=saving||!dirty;close.disabled=saving;
    compare.setAttribute('aria-pressed',String(original));compare.textContent=original?'返回调整效果':'查看原图';
    [...objects.children].forEach((b,i)=>{b.setAttribute('aria-pressed',String(i===selected));});
  }
  function shift(l,dx,dy){const b=l.bounds;l.dx=Math.max(-b.x,Math.min(canvas.width-b.x-b.width,Math.round(dx)));l.dy=Math.max(-b.y,Math.min(canvas.height-b.y-b.height,Math.round(dy)));}
  function move(dx,dy){const l=layers[selected];if(!l||original||l.start>current)return;remember();shift(l,l.dx+dx*2,l.dy+dy*2);draw();}
  prev.onclick=()=>{current=Math.max(0,current-1);draw();};next.onclick=()=>{current=Math.min(count-1,current+1);draw();};compare.onclick=()=>{original=!original;draw();};
  zoomButton.onclick=()=>{zoomed=!zoomed;zoomButton.textContent=zoomed?'适合屏幕':'放大检查';stage.style.overflow=zoomed?'auto':'hidden';stage.style.display=zoomed?'block':'flex';canvas.style.maxWidth=canvas.style.maxHeight=zoomed?'none':'100%';canvas.style.width=zoomed?`${canvas.width*1.5}px`:'';canvas.style.height=zoomed?`${canvas.height*1.5}px`:'';};
  undo.onclick=()=>{const p=history.pop();if(!p)return;p.forEach(([x,y],i)=>{layers[i].dx=x;layers[i].dy=y;});dirty=true;draw();};
  reset.onclick=()=>{remember();layers.forEach(l=>{l.dx=l.dy=0;});draw();};
  save.onclick=async()=>{
    if(saving)return;
    if(!persistence){try{localStorage.setItem(key,JSON.stringify({positions:positions(),ids:layers.map(l=>l.id),version:2}));dirty=false;status.textContent='预览草稿已保存到本机。再次打开本页调整可继续检查；正式播放未改变。';draw();}catch{status.textContent='本机存储不可用，草稿未保存。';}return;}
    saving=true;drag=null;draw();status.textContent='正在保存并生成播放版本…';
    try{
      await persistence.save({slide:entry.slide,width:canvas.width,height:canvas.height,reset:!layers.some(l=>l.dx||l.dy),
        layers:layers.map(l=>({id:l.id,start:l.start,bounds:l.bounds,dx:l.dx,dy:l.dy,png:l.canvas.toDataURL('image/png').split(',')[1]}))});
      dirty=false;if(!closed)status.textContent='已保存到课件，预览和下次播放将使用此调整。';
    }catch(error){if(!closed)status.textContent=`保存失败：${error.message}。调整尚未保存，可重试。`;}
    finally{saving=false;if(!closed)draw();}
  };
  function point(e){const r=getRect(canvas),p=getPoint(e);const scale=Math.min(r.width/canvas.width,r.height/canvas.height);return{x:(p.x-r.left-(r.width-canvas.width*scale)/2)/scale,y:(p.y-r.top-(r.height-canvas.height*scale)/2)/scale};}
  canvas.onpointerdown=e=>{if(!ready||original||saving)return;const p=point(e);let index=-1;for(let i=layers.length-1;i>=0;i--){const l=layers[i],b=l.bounds;if(l.start<=current&&p.x>=b.x+l.dx-8&&p.x<=b.x+l.dx+b.width+8&&p.y>=b.y+l.dy-8&&p.y<=b.y+l.dy+b.height+8){index=i;break;}}if(index<0)return;selected=index;const l=layers[index];drag={id:e.pointerId,x:p.x,y:p.y,dx:l.dx,dy:l.dy,saved:false};canvas.setPointerCapture(e.pointerId);draw();};
  canvas.onpointermove=e=>{if(saving||!drag||drag.id!==e.pointerId)return;const p=point(e);if(!drag.saved){remember();drag.saved=true;}shift(layers[selected],drag.dx+p.x-drag.x,drag.dy+p.y-drag.y);draw();};
  canvas.onpointerup=canvas.onpointercancel=()=>{drag=null;};
  [...tools.querySelectorAll('button')].forEach(b=>b.disabled=true);
  (async()=>{
    try{
      if(count<2)throw Error('本页只有一个画面，没有可用于分离的动画前后对照。');
      if(count>16)throw Error('本页动画状态超过上限（16 个），暂不处理。');
      let previousText=[],legacyGroup=0,previousState=null;
      const legacy=Boolean(persistence?.saved && !persistence.saved.layers[0]?.id.startsWith('pdf2:'));
      const {OPS}=legacy?{}:await loadPdfJs();
      for(let page=entry.first;page<=entry.last;page++){
        if(closed)return;status.textContent=`读取动画画面 ${page-entry.first+1} / ${count}…`;
        const c=document.createElement('canvas'),pdfPage=await pdf.getPage(page);let currentText=[],hints=[],state,addition;
        try{
          if(legacy)await renderPdfPage(pdf,page,c,1000);
          else state=await capturePdfState(pdfPage,c,OPS);
          if(closed){c.width=c.height=0;return;}snapshots.push(c);
          if(c.width!==snapshots[0].width||c.height!==snapshots[0].height)throw Error('动画画面尺寸不一致，暂不处理');
          currentText=(await pdfPage.getTextContent()).items.filter(t=>t.str?.trim()&&Array.isArray(t.transform));
          const size=pdfPage.getViewport({scale:1});
          const viewport=pdfPage.getViewport({scale:Math.min(1000/Math.max(size.width,size.height),4)});
          hints=addedTextItems(previousText,currentText).map(t=>textHint(t,viewport)).filter(Boolean);
          if(snapshots.length>1){
            if(legacy){
              const before=snapshots[snapshots.length-2].getContext('2d').getImageData(0,0,c.width,c.height).data;
              const after=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
              addition=separateAddition(before,after,c.width,c.height);
            }else addition=await extractPdfAddition(previousState,state);
          }
        }finally{pdfPage.cleanup();}
        if(closed)return;
        previousText=currentText;
        previousState=state;
        if(snapshots.length>1){
          if(addition){
            for(const part of splitAddition(addition,c.width,c.height,[...hints,...(addition.imageHints||[])])){
              const ink=document.createElement('canvas');ink.width=part.bounds.width;ink.height=part.bounds.height;
              ink.getContext('2d').putImageData(new ImageData(part.pixels,ink.width,ink.height),0,0);
              layers.push({canvas:ink,bounds:part.bounds,start:page-entry.first,dx:0,dy:0,label:part.label,legacyGroup,
                id:(legacy?'':'pdf2:')+JSON.stringify([page,...Object.values(part.bounds)])});
            }
            legacyGroup++;
          }
        }
      }
      if(!layers.length)throw Error('没有识别到可分离的新增文字或图片。');
      base=snapshots[0];canvas.width=base.width;canvas.height=base.height;current=count-1;selected=0;
      if(persistence){
        const saved=persistence.saved;
        if(saved){
          if(saved.width!==canvas.width||saved.height!==canvas.height||JSON.stringify(saved.layers.map(l=>l.id))!==JSON.stringify(layers.map(l=>l.id)))throw Error('原课件识别结果已变化，请重新转换课件后再调整');
          saved.layers.forEach((l,i)=>shift(layers[i],l.dx,l.dy));
        }
      }else try{
        const saved=JSON.parse(localStorage.getItem(key)||'null');
        if(saved?.version===2&&JSON.stringify(saved.ids)===JSON.stringify(layers.map(l=>l.id))&&saved.positions?.length===layers.length){
          saved.positions.forEach((p,i)=>{if(Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))shift(layers[i],p[0],p[1]);});
        }else if(!saved){
          const old=JSON.parse(localStorage.getItem('myclass.test.slide-adjust.v1:'+identity)||'null');
          if(old?.version===1&&old.positions?.length===legacyGroup)layers.forEach(l=>{const p=old.positions[l.legacyGroup];if(Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))shift(l,p[0],p[1]);});
        }
      }catch{}
      layers.forEach((l,i)=>{const b=make('button','',`${l.label||`新增内容 ${i+1}`} · 状态 ${l.start+1} 起`);b.onclick=()=>{selected=i;current=Math.max(current,l.start);original=false;draw();};objects.append(b);});
      ready=true;compare.disabled=zoomButton.disabled=false;status.textContent=`识别到 ${layers.length} 个可调区域。同一步出现但相互分离的内容可分别拖动；贴连的内容仍会合并。`;draw();
    }catch(error){if(!closed){status.textContent=error.message||'读取失败，请返回重试';snapshots.forEach(c=>{c.width=c.height=0;});layers.forEach(l=>{l.canvas.width=l.canvas.height=0;});}}
  })();
  return {close:finish};
}
