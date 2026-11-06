import test from 'node:test';
import assert from 'node:assert/strict';
// Browser-independent algorithm: importing pdfview is safe until called.
import { separateAddition } from './js/slideAdjustment.mjs';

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
