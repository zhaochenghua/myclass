import test from 'node:test';
import assert from 'node:assert/strict';
// Browser-independent algorithm: importing pdfview is safe until called.
import { separateAddition, splitAddition, addedTextItems } from './js/slideAdjustment.mjs';

test('red addition over black letters reconstructs alpha rather than carrying black text', () => {
  const width=20,height=20,before=new Uint8ClampedArray(width*height*4).fill(255),after=before.slice();
  for(let y=2;y<18;y++)for(let x=2;x<18;x++){
    const i=(y*width+x)*4;
    if(x%3===0){before[i]=before[i+1]=before[i+2]=0;after.set(before.subarray(i,i+4),i);}
    const alpha=x<8?.5:1;
    for(let c=0;c<3;c++)after[i+c]=Math.round((c===0?255:0)*alpha+before[i+c]*(1-alpha));
  }
  const layer=separateAddition(before,after,width,height);
  assert.deepEqual(layer.bounds,{x:2,y:2,width:16,height:16});
  for(let i=0;i<before.length;i+=4){
    const a=layer.pixels[i+3]/255;
    for(let c=0;c<3;c++)assert(Math.abs(layer.pixels[i+c]*a+before[i+c]*(1-a)-after[i+c])<2);
    if(a)assert.deepEqual([...layer.pixels.slice(i,i+3)],[255,0,0]);
  }
});
test('reject disappearance, mixed changes and mismatched sizes',()=>{
  const before=new Uint8ClampedArray(400).fill(255),after=before.slice();
  for(let i=0;i<80;i+=4)before[i+1]=before[i+2]=0;
  assert.throws(()=>separateAddition(before,after,10,10));
  assert.throws(()=>separateAddition(before,after,20,20));
  assert.equal(separateAddition(after,after,10,10),null);
});

function inkFixture(rectangles,width=160,height=60){
  const pixels=new Uint8ClampedArray(width*height*4);
  for(const [x,y,w,h] of rectangles)for(let cy=y;cy<y+h;cy++)for(let cx=x;cx<x+w;cx++)pixels.set([255,0,0,180],(cy*width+cx)*4);
  return {width,height,addition:{pixels,bounds:{x:0,y:0,width,height}}};
}
function assertReassembled(f,parts){
  const result=new Uint8ClampedArray(f.addition.pixels.length);
  for(const {pixels,bounds:b} of parts)for(let y=0;y<b.height;y++)for(let x=0;x<b.width;x++){
    const source=(y*b.width+x)*4,dest=((y+b.y)*f.width+x+b.x)*4;
    assert.equal(result[dest+3],0,'no pixel assigned twice');
    result.set(pixels.subarray(source,source+4),dest);
  }
  assert.deepEqual(result,f.addition.pixels,'all antialiased ink preserved');
}
test('simultaneous letter and tick split, disconnected strokes within a word stay grouped',()=>{
  const f=inkFixture([[5,10,5,20],[25,10,5,20],[55,10,6,20],[115,15,16,15]]);
  const hints=[{label:'答案A',bounds:{x:4,y:8,width:59,height:24}}, {label:'✓',bounds:{x:112,y:8,width:22,height:24}}];
  const parts=splitAddition(f.addition,f.width,f.height,hints);
  assert.equal(parts.length,2);assert.deepEqual(parts.map(p=>p.label),['答案A','✓']);assertReassembled(f,parts);
});
test('nearby independently encoded tick can split on a narrow gutter',()=>{
  const f=inkFixture([[10,10,14,20],[28,10,14,20]]);
  const parts=splitAddition(f.addition,f.width,f.height,[
    {label:'A',bounds:{x:9,y:9,width:16,height:22}},{label:'√',bounds:{x:27,y:9,width:16,height:22}}
  ]);
  assert.equal(parts.length,2);assertReassembled(f,parts);
});
test('graphics without text hints split by large whitespace; touching ink stays together',()=>{
  const f=inkFixture([[2,10,8,8],[12,10,8,8],[90,10,12,8]]);
  const parts=splitAddition(f.addition,f.width,f.height);
  assert.equal(parts.length,2);assertReassembled(f,parts);
  const joined=inkFixture([[10,10,40,10]]);
  assert.equal(splitAddition(joined.addition,joined.width,joined.height).length,1);
});
test('repeat text at a new position is a new label, identical existing occurrences are consumed',()=>{
  const item=(str,x)=>({str,transform:[20,0,0,20,x,10],width:20});
  const old=[item('A',10)];
  assert.deepEqual(addedTextItems(old,[item('A',10),item('A',80),item('√',120)]),[item('A',80),item('√',120)]);
});
