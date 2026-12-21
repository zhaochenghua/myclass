const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');
const start = source.indexOf('let viewerViewportTimer = null;');
const end = source.indexOf('/** 仅复位状态', start);
const code = source.slice(start, end);
function rect(left, top, width, height) { return { left, top, width, height, right: left + width, bottom: top + height }; }
test('browser reports actual page intersection for 16:9, 4:3, zoom and pan', () => {
  for (const [viewport, content, expected] of [
    [rect(10, 20, 1600, 900), rect(10, 20, 1600, 2400), [0, 0, 1, 0.375]],
    [rect(10, 20, 1200, 900), rect(10, 20, 1200, 1800), [0, 0, 1, 0.5]],
    [rect(10, 20, 1200, 900), rect(-590, -880, 2400, 3600), [0.25, 0.25, 0.75, 0.5]],
    [rect(0, 0, 1200, 900), rect(100, 100, 1000, 700), [0, 0, 1, 1]],
  ]) {
    let run; let result;
    const context = vm.createContext({ setTimeout: callback => { run = callback; return 1; },
      currentContentKind: () => 'pdf', isCoursewarePdfVisible: () => true, clamp: (n,a,b) => Math.max(a,Math.min(b,n)),
      WebSocket: { OPEN: 1 }, state: { socket: { readyState: 1 }, teacherConnected: false, courseware: { url: '/test.pdf', page: 3, displayedPage: 3 }, presentationRevision: 2 },
      elements: { videoView: { hidden: false, getBoundingClientRect: () => viewport }, coursewareCanvas: { getBoundingClientRect: () => content } },
      sendMessage: payload => { result = payload; } });
    vm.runInContext(code + '\nreportViewerCoursewareViewport(); reportViewerCoursewareViewport();', context);
    run();
    assert.deepEqual([result.left,result.top,result.right,result.bottom], expected);
    assert.equal(result.page,3);
    assert.equal(result.presentationRevision,2);
  }
});


test('viewport reporting recovers after stopped playback, disconnected socket and zero layout', () => {
  let run;
  const reports = [];
  let viewport = rect(0,0,0,0);
  const state = { teacherConnected: false, socket: { readyState: 0 },
    courseware: { url: '/book.pdf', page: 2, displayedPage: 2 }, presentationRevision: 4 };
  const context = vm.createContext({ WebSocket: { OPEN: 1 }, state,
    setTimeout: callback => { run = callback; return 1; },
    currentContentKind: () => 'pdf', isCoursewarePdfVisible: () => true, clamp: (n,a,b) => Math.max(a,Math.min(b,n)),
    elements: { videoView: { hidden: false, getBoundingClientRect: () => viewport },
      coursewareCanvas: { getBoundingClientRect: () => rect(0,0,1200,1800) } },
    sendMessage: payload => reports.push(payload) });
  vm.runInContext(code, context);
  const tick = () => { vm.runInContext('reportViewerCoursewareViewport()', context); run(); };
  tick();
  assert.equal(reports.length,0);
  state.socket.readyState = 1;
  tick();
  assert.equal(reports.length,0);
  viewport = rect(0,0,1200,900);
  tick();
  assert.equal(reports.length,1);
  assert.equal(reports[0].bottom,0.5);
  // Playback remains stopped: subsequent repair ticks must still reach the phone.
  tick();
  assert.equal(reports.length,2);
  assert.equal(reports[1].page,2);
  state.courseware.page = 3;
  tick();
  assert.equal(reports.length,2, 'old pixels must not be reported as the new page');
  state.courseware.displayedPage = 3;
  tick();
  assert.equal(reports[2].page,3);
});

test('courseware image uses FitWidth when progress=true while media cast keeps FitContain', () => {
  const handleStart = source.indexOf('function handleCoursewareImageViewport(message) {');
  const handleEnd = source.indexOf('// ---- 手机端画笔同步 ----', handleStart);
  const baseStart = source.indexOf('function setImageViewFitMode(mode) {');
  const clampEnd = source.indexOf('function imageViewHasPanRange()', baseStart);
  assert.ok(handleStart > 0 && handleEnd > handleStart && baseStart > 0 && clampEnd > baseStart);
  const snippet = [
    source.slice(handleStart, handleEnd),
    source.slice(baseStart, clampEnd)
  ].join('\n');

  const classes = new Set();
  const img = {
    naturalWidth: 1000,
    naturalHeight: 1500,
    style: { width: '', height: '' },
    get offsetWidth() { return parseFloat(this.style.width) || 0; },
    get offsetHeight() { return parseFloat(this.style.height) || 0; }
  };
  const overlay = {
    clientWidth: 1920,
    clientHeight: 1080,
    classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) }
  };
  const state = {
    courseware: null,
    pendingTeacherViewport: null,
    imageView: { scale: 1, centerX: 0.5, centerY: 0.5, rotation: 0, fitMode: 'fit-contain', MIN_SCALE: 1, MAX_SCALE: 8 }
  };
  const context = vm.createContext({
    state,
    elements: {
      coursewareImage: img,
      imagePlayerOverlay: overlay,
      videoView: { getBoundingClientRect: () => rect(0, 0, 1920, 1080) }
    },
    currentContentKind: () => 'image',
    clamp: (n, a, b) => Math.max(a, Math.min(b, n)),
    normalizeImageRotation: r => Number(r) || 0,
    imageRotationRefitFactor: () => 1,
    scheduleCoursewareImageViewRender: () => {}
  });
  vm.runInContext(snippet, context);

  // 播放课件 -> 图片（progress: true）：按大屏宽度铺满（1920 x 2880），而非 FitContain 缩成 720 x 1080
  vm.runInContext('handleCoursewareImageViewport({ scale: 1, centerX: 0, centerY: 0, rotation: 0, page: 1, progress: true });', context);
  assert.equal(state.imageView.fitMode, 'fit-width');
  assert.equal(classes.has('is-fit-width'), true);
  assert.equal(img.offsetWidth, 1920);
  assert.equal(img.offsetHeight, 2880);
  // 顶部对齐：limitY = (1 - 1080/2880) / 2 = 0.3125 -> centerY = 0.5 - 0.3125 = 0.1875
  assert.ok(Math.abs(state.imageView.centerY - 0.1875) < 0.001, `expected top-aligned centerY 0.1875, got ${state.imageView.centerY}`);

  // 滚动到底部（progressY = 1）-> centerY = 0.8125
  vm.runInContext('handleCoursewareImageViewport({ scale: 1, centerX: 0, centerY: 1, rotation: 0, page: 1, progress: true });', context);
  assert.ok(Math.abs(state.imageView.centerY - 0.8125) < 0.001, `expected bottom-aligned centerY 0.8125, got ${state.imageView.centerY}`);

  // 图片投屏（progress: false）：保持 FitContain（720 x 1080）
  vm.runInContext('handleCoursewareImageViewport({ scale: 1, centerX: 0.5, centerY: 0.5, rotation: 0 });', context);
  assert.equal(state.imageView.fitMode, 'fit-contain');
  assert.equal(classes.has('is-fit-width'), false);
  assert.equal(img.offsetWidth, 720);
  assert.equal(img.offsetHeight, 1080);
});
