// Extract actual PDF drawing operations, rather than guessing ink from colour.
// The page belongs to the editor's private document. Never patch a preview's
// page or leave a filtered operator list installed after rendering.
const identity = () => [1,0,0,1,0,0];
const multiply = (a,b) => [a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]];
const hash = value => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  let a=2166136261,b=5381;
  for(let i=0;i<text.length;i++){a=Math.imul(a^text.charCodeAt(i),16777619);b=Math.imul(b,33)^text.charCodeAt(i);}
  return `${a>>>0}:${b>>>0}`;
};
function imageKey(image) {
  let data=image.data;
  if(image.bitmap){
    const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
    const ctx=canvas.getContext('2d');ctx.drawImage(image.bitmap,0,0);
    data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
  }
  if(!data || typeof data.length!=='number')throw Error('图片资源尚未就绪，请重新打开调整');
  let a=2166136261,b=5381;
  for(let i=0;i<data.length;i++){a=Math.imul(a^data[i],16777619);b=Math.imul(b,33)^data[i];}
  return ['image',image.width,image.height,image.kind,a>>>0,b>>>0];
}
function normalizer(page) {
  const resources=new Map();
  function normalize(value) {
    if(typeof value==='number')return Math.round(value*1e5)/1e5;
    if(typeof value==='string'){
      const pool=page.commonObjs?.has(value)?page.commonObjs:page.objs?.has(value)?page.objs:null;
      if(!pool)return value;
      if(!resources.has(value)){
        const object=pool.get(value);
        resources.set(value,object?.width&&object?.height?imageKey(object):
          ['font',object?.name?.replace(/^[A-Z]{6}\+/,'')||object?.fallbackName,object?.fontMatrix,object?.vertical]);
      }
      return resources.get(value);
    }
    if(Array.isArray(value)||ArrayBuffer.isView(value))return Array.from(value,normalize);
    if(value&&typeof value==='object'){
      if(value.width&&value.height&&(value.data||value.bitmap))return imageKey(value);
      return Object.fromEntries(Object.keys(value).sort().filter(k=>!['fontChar','operatorListId'].includes(k)).map(k=>[k,normalize(value[k])]));
    }
    return value;
  }
  return normalize;
}
const textPaint=new Set(['showText','showSpacedText','nextLineShowText','nextLineSetSpacingShowText']);
const pathPaint=new Set(['stroke','closeStroke','fill','eoFill','fillStroke','eoFillStroke','closeFillStroke','closeEOFillStroke']);
const imagePaint=new Set(['paintImageXObject','paintInlineImageXObject','paintImageMaskXObject','paintImageXObjectRepeat','paintImageMaskXObjectRepeat','paintInlineImageXObjectGroup','paintImageMaskXObjectGroup','paintSolidColorImageMask']);
const otherPaint=new Set(['shadingFill']);
const isPaint=name=>textPaint.has(name)||pathPaint.has(name)||imagePaint.has(name)||otherPaint.has(name);

// Fingerprints include the effective graphics/text state. Matching only text
// or image IDs would mistake a moved object for an unchanged one. Resource IDs
// are local to a PDF page, so fonts and images are compared by content instead.
export function describePaints(list, names, normalize=value=>value) {
  let state={matrix:identity(),style:{},clip:'',text:'',mode:0},path=[],pendingClip='';
  const stack=[],paints=[];
  const push=()=>stack.push({...state,style:{...state.style}});
  const pop=()=>{if(!stack.length)throw Error('PDF 图形状态不完整');state=stack.pop();};
  for(let index=0;index<list.fnArray.length;index++){
    const name=names[list.fnArray[index]],args=list.argsArray[index]||[];
    const normalized=normalize(args);
    if(name==='save'){push();continue;}
    if(name==='restore'){pop();continue;}
    if(name==='transform'){state.matrix=multiply(state.matrix,args);continue;}
    if(name==='paintFormXObjectBegin'){
      push();if(args[0])state.matrix=multiply(state.matrix,args[0]);
      if(args[1])state.clip=hash([state.clip,state.matrix,args[1]]);continue;
    }
    if(name==='paintFormXObjectEnd'){pop();continue;}
    if(name==='beginGroup'){
      push();state.style.group=normalized;
      if(args[0]?.matrix)state.matrix=multiply(state.matrix,args[0].matrix);continue;
    }
    if(name==='endGroup'){pop();continue;}
    if(name==='dependency')continue;
    if(name==='constructPath'||['moveTo','lineTo','curveTo','curveTo2','curveTo3','closePath','rectangle'].includes(name)){
      path.push([name,state.matrix,normalized]);continue;
    }
    if(name==='clip'||name==='eoClip'){pendingClip=name;continue;}
    if(isPaint(name)){
      const style={...state.style};
      // Unused styles must not change an object's identity (a preceding added
      // answer may leave a different fill colour before a black stroke).
      if(!textPaint.has(name))for(const key of Object.keys(style))if(key.startsWith('text:'))delete style[key];
      const key=hash([name,normalize(state.matrix),style,state.clip,
        pathPaint.has(name)?path:[],textPaint.has(name)?state.text:'',normalized]);
      paints.push({index,key,name,mode:state.mode,matrix:[...state.matrix]});
      if(textPaint.has(name))state.text=hash([state.text,name,normalized]);
    }
    if(name==='endPath'||pathPaint.has(name)){
      if(pendingClip)state.clip=hash([state.clip,path,pendingClip]);
      path=[];pendingClip='';continue;
    }
    if(name==='beginText'){state.text='';continue;}
    if(name==='endText'||isPaint(name))continue;
    if(name==='setTextMatrix'){state.text=hash([name,normalized]);continue;}
    if(['moveText','setLeadingMoveText','nextLine'].includes(name)){state.text=hash([state.text,name,normalized]);continue;}
    if(name==='setTextRenderingMode')state.mode=args[0];
    if(name==='setGState'){
      for(const [key,value] of normalized[0]||[])state.style['g:'+key]=value;
    }else if(name.startsWith('set')){
      const key=/^set(Fill|Stroke)/.exec(name);
      const text=/^set(?:Font|CharSpacing|WordSpacing|HScale|Leading|Text|Rise)/.test(name);
      state.style[text?'text:'+name:key?key[1]:name]=normalized;
    }else if(!['beginMarkedContent','beginMarkedContentProps','endMarkedContent','markPoint','markPointProps','beginCompat','endCompat'].includes(name)){
      throw Error('本页包含暂不支持的 PDF 绘制操作');
    }
  }
  return paints;
}

export function addedPaints(previous,current) {
  let cursor=0;const added=[];
  for(const paint of current){
    if(cursor<previous.length&&paint.key===previous[cursor].key)cursor++;
    else added.push(paint);
  }
  if(cursor!==previous.length)throw Error('检测到原有内容移动、消失或变化，无法作为新增内容分离');
  return added;
}

function filteredList(list,paints,selected,OPS) {
  const byIndex=new Map(paints.map(p=>[p.index,p]));const fnArray=[],argsArray=[];
  const add=(fn,args)=>{fnArray.push(fn);argsArray.push(args);};
  for(let i=0;i<list.fnArray.length;i++){
    const paint=byIndex.get(i);
    if(!paint||selected.has(i)){add(list.fnArray[i],list.argsArray[i]);continue;}
    if(textPaint.has(paint.name)){
      if(paint.mode>=4)throw Error('文字剪裁效果暂不能独立调整');
      // Still execute invisible text: skipping it would lose text advances.
      add(OPS.setTextRenderingMode,[3]);add(list.fnArray[i],list.argsArray[i]);add(OPS.setTextRenderingMode,[paint.mode]);
    }else if(pathPaint.has(paint.name))add(OPS.endPath,[]);
    else add(OPS.dependency,[]);
  }
  return {fnArray,argsArray};
}
function boundsOf(pixels,width,height) {
  let x0=width,y0=height,x1=-1,y1=-1;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(pixels[(y*width+x)*4+3]){
    x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);
  }
  return x1<0?null:{x:x0,y:y0,width:x1-x0+1,height:y1-y0+1};
}
export function verifyAddition(before,after,pixels) {
  let changed=0,bad=0;
  for(let i=0;i<before.length;i+=4){
    const alpha=pixels[i+3]/255;let error=0,delta=0;
    for(let c=0;c<3;c++){
      error=Math.max(error,Math.abs(pixels[i+c]*alpha+before[i+c]*(1-alpha)-after[i+c]));
      delta=Math.max(delta,Math.abs(before[i+c]-after[i+c]));
    }
    if(delta>=12)changed++;
    if(error>15)bad++;
  }
  if(bad>Math.max(3,changed*.005))throw Error('本页含复杂叠加或背景变化，分离后的画面校验未通过');
}

export async function capturePdfState(page,canvas,OPS) {
  const size=page.getViewport({scale:1}),viewport=page.getViewport({scale:Math.min(1000/Math.max(size.width,size.height),4)});
  canvas.width=Math.max(1,Math.floor(viewport.width));canvas.height=Math.max(1,Math.floor(viewport.height));
  await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
  // PDF.js 3.x/4.x do not expose a public operator filter. Keep this version
  // adapter here, check its shape, and always restore the original arrays.
  const states=page._intentStates;
  const cached=states&&[...states.values()].find(s=>s.displayReadyCapability&&s.operatorList?.lastChunk);
  if(!cached)throw Error('当前 PDF 组件不支持对象分离，请更新页面后重试');
  const list=cached.operatorList;
  if(!Array.isArray(list.fnArray)||!Array.isArray(list.argsArray))throw Error('PDF 绘制数据不可用');
  const names=Object.fromEntries(Object.entries(OPS).map(([key,value])=>[value,key]));
  const paints=describePaints(list,names,normalizer(page));
  return {page,canvas,viewport,list,paints,OPS};
}

export async function extractPdfAddition(previous,current) {
  const added=addedPaints(previous.paints,current.paints);
  const {page,list,paints,viewport,OPS,canvas}=current;
  if(!added.length){
    verifyAddition(previous.canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data,
      canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data,new Uint8ClampedArray(canvas.width*canvas.height*4));
    return null;
  }
  const filtered=filteredList(list,paints,new Set(added.map(p=>p.index)),OPS);
  const layer=document.createElement('canvas');layer.width=canvas.width;layer.height=canvas.height;
  const original={fnArray:list.fnArray,argsArray:list.argsArray};
  try{
    Object.assign(list,filtered);
    await page.render({canvasContext:layer.getContext('2d'),viewport,background:'rgba(0,0,0,0)'}).promise;
  }finally{Object.assign(list,original);}
  const pixels=layer.getContext('2d').getImageData(0,0,layer.width,layer.height).data;
  verifyAddition(previous.canvas.getContext('2d').getImageData(0,0,layer.width,layer.height).data,
    canvas.getContext('2d').getImageData(0,0,layer.width,layer.height).data,pixels);
  const bounds=boundsOf(pixels,layer.width,layer.height);
  const imageHints=added.filter(p=>imagePaint.has(p.name)).map(p=>{
    const m=multiply(viewport.transform,p.matrix);
    const corners=[[0,0],[1,0],[0,1],[1,1]].map(([x,y])=>[m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]]);
    const xs=corners.map(p=>p[0]),ys=corners.map(p=>p[1]);
    return {label:'图片',bounds:{x:Math.min(...xs),y:Math.min(...ys),width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys)}};
  });
  layer.width=layer.height=0;
  return bounds?{pixels,bounds,imageHints}:null;
}
