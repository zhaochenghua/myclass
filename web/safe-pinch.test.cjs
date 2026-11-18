const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(`${__dirname}/app.js`, 'utf8');
function fixture(a = 100, b = 300) {
  const c = vm.createContext({});
  for (const name of ['resetSafePinch', 'stepSafePinch']) {
    const start = source.indexOf(`function ${name}(`);
    vm.runInContext(source.slice(start, source.indexOf('\nfunction ', start + 1)), c);
  }
  const owner = {}, points = new Map([[1, { x: a, y: 100 }], [2, { x: b, y: 100 }]]);
  c.resetSafePinch(owner, points);
  return { points, step(id, x, now) { points.set(id, { x, y: 100 }); return c.stepSafePinch(owner, points, now); } };
}
test('fixed contact and jitter preserve full single-finger pan without zoom', () => {
  const f = fixture();
  for (let i = 1; i <= 20; i++) {
    const s = f.step(1, 100 - i * 5, i * 10);
    assert.equal(s.factor, 1); assert.equal(s.dx, -5);
    assert.equal(f.step(2, 300 + i % 2, i * 10 + 1).factor, 1);
  }
});
test('both fingers must move recently; old single-finger travel is never replayed as scale', () => {
  const f = fixture();
  f.step(1, 90, 0);
  assert.equal(f.step(2, 310, 150).factor, 1);
  const s = f.step(1, 85, 160);
  assert.ok(s.factor > 1 && s.factor <= 1.04);
  assert.equal(f.step(1, 80, 270).factor, 1);
});
test('close contacts, spikes and extra contacts cannot cause sudden zoom', () => {
  const close = fixture(100, 105);
  assert.equal(close.step(2, 300, 0).factor, 1);
  const f = fixture();
  f.step(1, 95, 0);
  assert.equal(f.step(2, 1000, 10).factor, 1);
  assert.equal(f.step(2, 300, 20).factor, 1);
  f.points.set(3, { x: 400, y: 100 });
  assert.equal(f.step(1, 90, 30).factor, 1);
  f.points.delete(3);
  assert.equal(f.step(1, 85, 40).factor, 1);
});
test('inward and outward motion produce bounded incremental scaling', () => {
  const f = fixture();
  f.step(1, 95, 0);
  assert.ok(f.step(2, 305, 10).factor > 1);
  f.step(1, 100, 120);
  const s = f.step(2, 300, 130);
  assert.ok(s.factor < 1 && s.factor >= 0.96);
});
