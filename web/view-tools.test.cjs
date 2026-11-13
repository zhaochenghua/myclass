// 大屏「等比 / 拉伸」适配与「复位」按钮的行为：按钮状态、复位路由、PDF 复位位置。
// 这些函数只读写 state 与少量 DOM，直接抽到 vm 里跑，不需要浏览器。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');

function extract(name, context) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start > 0, `app.js 里找不到函数 ${name}`);
  const end = source.indexOf('\nfunction ', start + 1);
  vm.runInContext(source.slice(start, end < 0 ? undefined : end), context);
}

function fixture({ mode = 'video', kind = 'none', cssHeight = 0 } = {}) {
  const state = {
    presentationMode: mode,
    videoFitMode: 'fit',
    lockedVideoPan: { x: 0, y: 0, scale: 1, pointers: new Map() },
    imageView: { scale: 1, centerX: 0.5, centerY: 0.5, rotation: 0, MIN_SCALE: 1, MAX_SCALE: 8 },
    courseware: cssHeight ? { cssHeight } : null,
    framePresentation: { screenSharing: true }
  };
  const fitButton = {
    hidden: false,
    textContent: '等比',
    disabled: false,
    pressed: null,
    title: '',
    classList: { toggle() {} },
    setAttribute(name, value) { if (name === 'aria-pressed') this.pressed = value; }
  };
  const resetButton = { hidden: false, disabled: false };
  const elements = {
    videoView: { dataset: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1600, height: 900 }) },
    remoteVideo: { videoWidth: 2560, videoHeight: 1600, style: {} },
    videoFitButton: fitButton,
    resetViewButton: resetButton,
    annotationCanvas: { classList: { add() {}, remove() {} }, releasePointerCapture() {} }
  };
  const context = vm.createContext({
    state,
    elements,
    applyLockedVideoView() {},
    currentContentKind: () => kind,
    isLocalVideoViewEnabled: () => state.presentationMode === 'video'
  });
  for (const name of ['clamp', 'videoFitIsStretch', 'coursewareResetCenterY', 'canResetPresentationView',
    'resetPresentationView', 'finishLockedVideoPan', 'resetLockedVideoPan', 'updateViewTools']) {
    extract(name, context);
  }
  return { c: context, state, elements, fitButton, resetButton };
}

test('fit button follows the active fit mode and reset stays disabled until the view moves', () => {
  const { c, state, fitButton, resetButton } = fixture();
  c.updateViewTools();
  assert.equal(fitButton.hidden, false);
  assert.equal(fitButton.textContent, '等比');
  assert.equal(fitButton.pressed, 'false');
  assert.equal(resetButton.hidden, false);
  assert.equal(resetButton.disabled, true);

  state.lockedVideoPan.scale = 2;
  c.updateViewTools();
  assert.equal(resetButton.disabled, false);

  state.videoFitMode = 'stretch';
  c.updateViewTools();
  assert.equal(fitButton.textContent, '拉伸');
  assert.equal(fitButton.pressed, 'true');
});

test('reset restores the screen share to 1x and drops inline geometry', () => {
  const { c, state, elements } = fixture();
  state.lockedVideoPan.scale = 3;
  state.lockedVideoPan.x = 120;
  elements.remoteVideo.style = { width: '4800px', objectFit: 'fill' };
  c.resetPresentationView();
  assert.equal(state.lockedVideoPan.scale, 1);
  assert.equal(state.lockedVideoPan.x, 0);
  assert.equal(elements.remoteVideo.style.width, '');
});

test('courseware mode hides the fit toggle; PDF reset target starts at the top of the page', () => {
  const { c, state, fitButton, resetButton } = fixture({ mode: 'courseware', kind: 'pdf', cssHeight: 1800 });
  c.updateViewTools();
  assert.equal(fitButton.hidden, true);
  assert.equal(resetButton.hidden, false);
  assert.equal(c.coursewareResetCenterY(), 0.25);
  state.imageView.centerY = 0.25;
  assert.equal(c.canResetPresentationView(), false);
  state.imageView.scale = 1.5;
  assert.equal(c.canResetPresentationView(), true);
});

test('reset button hides when the visible view has nothing to zoom', () => {
  const { c, fitButton, resetButton } = fixture({ mode: 'courseware', kind: 'none' });
  c.updateViewTools();
  assert.equal(fitButton.hidden, true);
  assert.equal(resetButton.hidden, true);
  assert.equal(resetButton.disabled, true);
});
