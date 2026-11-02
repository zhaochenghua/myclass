// Regression: a slow classroom viewer must not replay every phone viewport frame.
// The phone reports zoom/pan at ~80ms; if each message repaints synchronously, the
// queue makes the big screen animate the whole gesture long after the finger stops.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true });
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const image = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1200; canvas.height = 800;
      const context = canvas.getContext('2d');
      context.fillStyle = '#f1f5f9'; context.fillRect(0, 0, 1200, 800);
      context.fillStyle = '#0057b8'; context.fillRect(100, 100, 300, 200);
      return canvas.toDataURL();
    });
    await page.route('**/viewport-coalesce.png', route => route.fulfill({
      contentType: 'image/png', body: Buffer.from(image.split(',')[1], 'base64')
    }));
    await page.goto(server.base + '/');
    await page.waitForFunction(() => !!state.roomCode);
    await page.evaluate(base => openCourseware({
      url: `${base}/viewport-coalesce.png`, title: 'viewport coalescing', page: 1
    }), server.base);
    await page.waitForFunction(() =>
      isImageViewVisible() && elements.coursewareImage.complete && elements.coursewareImage.naturalWidth > 0);

    await page.evaluate(() => {
      window.viewportApplies = 0;
      window.slowViewportRender = false;
      const original = applyCoursewareImageViewTransform;
      window.applyCoursewareImageViewTransform = function (...args) {
        window.viewportApplies++;
        if (window.slowViewportRender) {
          // Simulate a classroom panel whose full repaint takes longer than a frame.
          const end = performance.now() + 40;
          while (performance.now() < end) { /* busy */ }
        }
        return original.apply(this, args);
      };
    });

    const beforeFrame = await page.evaluate(() => {
      // 40 messages in one task: the viewer must keep only the latest state.
      for (let i = 0; i < 40; i++) {
        handleCoursewareImageViewport({ scale: 1 + i / 10, centerX: 0.5, centerY: 0.5, rotation: 0, page: 1 });
      }
      return { applies: window.viewportApplies, scale: state.imageView.scale };
    });
    assert.equal(beforeFrame.applies, 0, 'viewport messages must not repaint synchronously');
    assert.ok(Math.abs(beforeFrame.scale - 4.9) < 0.001, 'the latest scale must be kept');

    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const afterFrame = await page.evaluate(() => ({
      applies: window.viewportApplies,
      scale: state.imageView.scale,
      transform: elements.coursewareImage.style.transform
    }));
    assert.equal(afterFrame.applies, 1, '40 messages in one frame must produce exactly one repaint');
    assert.ok(Math.abs(afterFrame.scale - 4.9) < 0.001);
    assert.match(afterFrame.transform, /scale\(4\.9\)/);

    // Slow panel: a burst arriving before the next frame must still collapse into
    // one repaint, even when that repaint takes longer than a frame.
    await page.evaluate(() => {
      window.viewportApplies = 0;
      window.slowViewportRender = true;
    });
    const messageCount = 12;
    const slowBeforeFrame = await page.evaluate(count => {
      for (let i = 0; i < count; i++) {
        handleCoursewareImageViewport({ scale: 1.5 + i / 5, centerX: 0.5, centerY: 0.5, rotation: 0, page: 1 });
      }
      return { applies: window.viewportApplies, scale: state.imageView.scale };
    }, messageCount);
    assert.equal(slowBeforeFrame.applies, 0);
    assert.ok(Math.abs(slowBeforeFrame.scale - (1.5 + (messageCount - 1) / 5)) < 0.001);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const slow = await page.evaluate(() => ({
      applies: window.viewportApplies,
      scale: state.imageView.scale,
      transform: elements.coursewareImage.style.transform
    }));
    assert.equal(slow.applies, 1, `slow panel must merge the burst, got ${slow.applies} repaints`);
    assert.ok(Math.abs(slow.scale - (1.5 + (messageCount - 1) / 5)) < 0.001);
    assert.match(slow.transform, /scale\(3\.7\)/);
    assert.deepEqual(errors, []);
    console.log('PASS: 40 viewport updates coalesce into one repaint; a slow-panel burst also lands on the final zoom in one repaint');
  } finally {
    await browser.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
