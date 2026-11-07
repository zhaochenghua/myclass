import test from 'node:test';
import assert from 'node:assert/strict';
import { separateAddition } from './js/slideAdjustment.mjs';

const composite = (background, ink, alpha) => background.map((v,c) => Math.round(v*(1-alpha)+ink[c]*alpha));
const rgba = rgb => [...rgb,255];

test('thin antialiased red text uses solid ink, even when blended pink is more common', () => {
  const width=80, height=1, ink=[255,0,0], background=[246,246,246];
  const before=new Uint8ClampedArray(Array.from({length:width},()=>rgba(background)).flat());
  const after=new Uint8ClampedArray(Array.from({length:width},(_,i)=>rgba(composite(background,ink,i<60?.46:i<70?1:0))).flat());
  const result=separateAddition(before,after,width,height);
  assert.deepEqual(result.bounds,{x:0,y:0,width:70,height:1});
  for(let x=0;x<70;x++) {
    const i=x*4;
    assert.deepEqual(Array.from(result.pixels.slice(i,i+3)),ink);
    const restored=composite(background,ink,result.pixels[i+3]/255);
    restored.forEach((v,c)=>assert(Math.abs(v-after[i+c])<=1));
  }
});

test('solid dark red ink and overlap with dark text retain the original reconstruction', () => {
  const width=40,height=1,ink=[210,10,10];
  const backgrounds=Array.from({length:width},(_,i)=>i<20?[246,246,246]:[30,30,30]);
  const before=new Uint8ClampedArray(backgrounds.flatMap(rgba));
  const after=new Uint8ClampedArray(backgrounds.flatMap((b,i)=>rgba(composite(b,ink,i%2?1:.6))));
  const result=separateAddition(before,after,width,height);
  for(let x=0;x<width;x++) {
    const i=x*4;
    const restored=composite(backgrounds[x],Array.from(result.pixels.slice(i,i+3)),result.pixels[i+3]/255);
    restored.forEach((v,c)=>assert(Math.abs(v-after[i+c])<=1));
  }
});

test('real nonred additions and disappearing content still reject the entire transition', () => {
  const width=40,height=1;
  for(const change of ['blue','disappearance']) {
    const before=new Uint8ClampedArray(Array.from({length:width},(_,i)=>rgba(change==='disappearance'&&i>=20?[0,0,0]:[255,255,255])).flat());
    const after=new Uint8ClampedArray(Array.from({length:width},(_,i)=>rgba(i<20?[255,0,0]:change==='blue'?[0,0,255]:[255,255,255])).flat());
    assert.throws(()=>separateAddition(before,after,width,height),/无法可靠分离/);
  }
});

test('unchanged animation state produces no layer', () => {
  const pixels=new Uint8ClampedArray(40).fill(255);
  assert.equal(separateAddition(pixels,pixels,10,1),null);
});
