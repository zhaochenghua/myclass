import test from 'node:test';
import assert from 'node:assert/strict';
import {describePaints,addedPaints,verifyAddition} from './js/pdfAddition.mjs';

const names={1:'setFillRGBColor',2:'beginText',3:'setTextMatrix',4:'showText',5:'endText',6:'transform',7:'paintImageXObject'};
const text=(color,x=20)=>({fnArray:[1,2,3,4,5],argsArray:[color,[],[1,0,0,1,x,30],[[{unicode:'A',width:600}]],[]]});
test('paint identity includes colour and position, without restricting colour',()=>{
  for(const color of [[0,0,255],[0,0,0],[255,255,255],[0,180,50],[255,0,0]]){
    const current=describePaints(text(color),names);
    assert.equal(addedPaints([],current).length,1);
    assert.equal(addedPaints(current,current).length,0);
    assert.throws(()=>addedPaints(current,describePaints(text(color,40),names)),/原有内容移动/);
    assert.throws(()=>addedPaints(current,[]),/消失/);
  }
});
test('matching is ordered and preserves duplicate objects',()=>{
  const a={key:'a'},b={key:'b'},c={key:'c'};
  assert.deepEqual(addedPaints([a,b],[c,a,c,b,c]),[c,c,c]);
  assert.deepEqual(addedPaints([a],[a,a]),[a]);
  assert.throws(()=>addedPaints([a,b],[b,a]),/原有内容移动/);
});
test('reconstruction validates multicolour pixels and alpha against the old background',()=>{
  const before=new Uint8ClampedArray([30,80,120,255,255,255,255,255,0,0,0,255,90,90,90,255]);
  const layer=new Uint8ClampedArray([0,0,255,128,0,0,0,255,255,255,255,255,100,200,50,100]);
  const after=new Uint8ClampedArray(before);
  for(let i=0;i<after.length;i+=4)for(let c=0;c<3;c++)after[i+c]=Math.round(layer[i+c]*layer[i+3]/255+before[i+c]*(1-layer[i+3]/255));
  assert.doesNotThrow(()=>verifyAddition(before,after,layer));
  assert.throws(()=>verifyAddition(before,after,new Uint8ClampedArray(layer.length)),/画面校验未通过/);
});
