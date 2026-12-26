import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeThreePointArc,
  computeCenterRadiusArc,
  sampleArcGeometry,
  ArcToolSession
} from './js/arcTool.mjs';

test('computeThreePointArc computes exact circle passing through 3 points (upper and lower arcs)', () => {
  const p1 = { x: -100, y: 0 };
  const p2 = { x: 100, y: 0 };
  const top = { x: 0, y: -100 };
  const bottom = { x: 0, y: 100 };

  const arcTop = computeThreePointArc(p1, p2, top);
  assert.equal(arcTop.kind, 'arc');
  assert.ok(Math.abs(arcTop.cx) < 1e-6);
  assert.ok(Math.abs(arcTop.cy) < 1e-6);
  assert.ok(Math.abs(arcTop.r - 100) < 1e-6);
  const topPts = sampleArcGeometry(arcTop);
  assert.ok(topPts.length >= 20);
  // Every sampled point lies on the circle of radius 100 centered at (0,0) and has y <= 0
  for (const pt of topPts) {
    assert.ok(Math.abs(Math.hypot(pt.x, pt.y) - 100) < 1e-6);
    assert.ok(pt.y <= 1e-6);
  }

  const arcBottom = computeThreePointArc(p1, p2, bottom);
  assert.equal(arcBottom.kind, 'arc');
  const bottomPts = sampleArcGeometry(arcBottom);
  for (const pt of bottomPts) {
    assert.ok(Math.abs(Math.hypot(pt.x, pt.y) - 100) < 1e-6);
    assert.ok(pt.y >= -1e-6);
  }
});

test('computeThreePointArc degrades gracefully to line when collinear', () => {
  const geom = computeThreePointArc({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 0 });
  assert.equal(geom.kind, 'line');
  const pts = sampleArcGeometry(geom);
  assert.equal(pts.length, 2);
});

test('computeCenterRadiusArc produces exact circular arc and supports major arcs', () => {
  const geom = computeCenterRadiusArc({ x: 10, y: 20 }, { x: 60, y: 20 }, (3 * Math.PI) / 2);
  assert.equal(geom.kind, 'arc');
  assert.ok(Math.abs(geom.r - 50) < 1e-6);
  const pts = sampleArcGeometry(geom);
  assert.ok(pts.length >= 60);
  for (const pt of pts) {
    assert.ok(Math.abs(Math.hypot(pt.x - 10, pt.y - 20) - 50) < 1e-6);
  }
  assert.ok(Math.abs(pts.at(-1).x - 10) < 1e-5);
  assert.ok(Math.abs(pts.at(-1).y - (-30)) < 1e-5);
});

test('ArcToolSession three-point tap-tap-tap ignores minor wobble on first tap', () => {
  const session = new ArcToolSession();
  session.setMode('three-point');
  // Tap P1 with slight 2px wobble (< 14px drag threshold)
  session.pointerDown(1, { x: 0, y: 0 }, { x: 100, y: 100 });
  session.pointerMove(1, { x: 2, y: 1 }, { x: 102, y: 101 });
  let res = session.pointerUp(1, { x: 2, y: 1 });
  assert.equal(res.committed, false);
  assert.equal(session.step, 1);

  // Tap P2
  session.pointerDown(2, { x: 200, y: 0 }, { x: 300, y: 100 });
  res = session.pointerUp(2, { x: 200, y: 0 });
  assert.equal(res.committed, false);
  assert.equal(session.step, 2);

  // Tap P3 -> commits arc
  session.pointerDown(3, { x: 100, y: -100 }, { x: 200, y: 0 });
  res = session.pointerUp(3, { x: 100, y: -100 });
  assert.equal(res.committed, true);
  assert.ok(res.points.length >= 20);
  assert.equal(session.step, 0);
  assert.equal(session.mode, 'three-point');
});

test('ArcToolSession center-radius supports drag-from-center then sweep past 180°', () => {
  const session = new ArcToolSession();
  session.setMode('center-radius');
  // Press center and drag out to radius=100 at 0°
  session.pointerDown(1, { x: 100, y: 100 }, { x: 100, y: 100 });
  session.pointerMove(1, { x: 200, y: 100 }, { x: 200, y: 100 });
  let res = session.pointerUp(1, { x: 200, y: 100 });
  assert.equal(res.committed, false);
  assert.equal(session.step, 2);

  // Drag around center: 0° -> 90° -> 180° -> 270°
  session.pointerDown(2, { x: 200, y: 100 }, { x: 200, y: 100 });
  session.pointerMove(2, { x: 100, y: 200 }, { x: 100, y: 200 });
  session.pointerMove(2, { x: 0, y: 100 }, { x: 0, y: 100 });
  session.pointerMove(2, { x: 100, y: 0 }, { x: 100, y: 0 });
  res = session.pointerUp(2, { x: 100, y: 0 });
  assert.equal(res.committed, true);
  assert.ok(Math.abs(res.geom.sweep - (3 * Math.PI) / 2) < 1e-5);
  assert.ok(res.points.length >= 60);
});

test('ArcToolSession non-hover pen preserves anchors on accidental tap near p2 and commits on drag', () => {
  const session = new ArcToolSession();
  session.setMode('center-radius');
  // Tap center, tap radius point (no hover moves at all)
  session.pointerDown('arc-active', { x: 100, y: 100 }, { x: 100, y: 100 });
  session.pointerUp('arc-active', { x: 100, y: 100 });
  assert.equal(session.step, 1);

  session.pointerDown('arc-active', { x: 200, y: 100 }, { x: 200, y: 100 });
  session.pointerUp('arc-active', { x: 200, y: 100 });
  assert.equal(session.step, 2);

  // Accidental lift right at p2 (zero sweep) must NOT cancel p1/p2
  session.pointerDown('arc-active', { x: 200, y: 100 }, { x: 200, y: 100 });
  let res = session.pointerUp('arc-active', { x: 200, y: 100 });
  assert.equal(res.committed, false);
  assert.equal(session.step, 2);

  // Now press and drag 90° -> commits cleanly
  session.pointerDown('arc-active', { x: 200, y: 100 }, { x: 200, y: 100 });
  session.pointerMove('arc-active', { x: 100, y: 200 }, { x: 100, y: 200 });
  res = session.pointerUp('arc-active', { x: 100, y: 200 });
  assert.equal(res.committed, true);
  assert.ok(Math.abs(res.geom.sweep - Math.PI / 2) < 1e-5);
});
