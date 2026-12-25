// 全局手写笔 / Wacom 数位板精准指示圆点 + 隐藏系统鼠标光标：
// 1. 悬停或书写时（pointerType === 'pen'）在整页最顶层显示「半透明浅红圆环 + 深红精准笔尖圆心」，
//    移动至菜单、工具栏、弹窗按钮上方同样全程可见，避免华为等手机系统鼠标与真实落笔坐标不重合的问题；
// 2. 检测到手写笔时自动隐藏系统鼠标（CSS cursor:none + 原生壳 PointerIcon.TYPE_NULL），
//    切换回普通鼠标时自动恢复；
// 3. 抬笔或静止离开感应区后平滑淡出，不残留画面；录制微课画布上避免与画布录制红点双重叠加。

// 设置 → 专用笔设置 → 「显示笔位置」开关：只对本设备生效（localStorage，不同步账号/其他设备）
const PEN_POSITION_KEY = 'myclass.showPenPosition';
let penPositionVisible = true;
try { penPositionVisible = localStorage.getItem(PEN_POSITION_KEY) !== 'false'; } catch {}
export const showPenPosition = () => penPositionVisible;
export function setShowPenPosition(value) {
  penPositionVisible = !!value;
  try { localStorage.setItem(PEN_POSITION_KEY, String(penPositionVisible)); } catch {}
  document.dispatchEvent(new CustomEvent('stylus-position-change', { detail: penPositionVisible }));
}

export function setupGlobalStylusCursor() {
  if (typeof document === 'undefined' || !document.body) return () => {};
  if (document.getElementById('globalStylusCursor')) return () => {};

  const dot = document.createElement('div');
  dot.id = 'globalStylusCursor';
  dot.className = 'stylus-cursor';
  dot.setAttribute('aria-hidden', 'true');
  const core = document.createElement('span');
  core.className = 'stylus-cursor-core';
  dot.append(core);
  document.body.append(dot);

  document.documentElement.classList.add('has-global-stylus-cursor');

  let visible = false;
  let cursorHidden = false;
  let idleTimer = 0;
  let hideTimer = 0;

  function setSystemCursorHidden(hidden) {
    if (cursorHidden === hidden) return;
    cursorHidden = hidden;
    document.documentElement.classList.toggle('stylus-hide-cursor', hidden);
    try {
      window.MyClassNative?.setHideCursor?.(hidden);
    } catch { /* ignore */ }
  }

  function clearTimers() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; }
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
  }

  function scheduleIdleFade(delayMs = 800) {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => {
      idleTimer = 0;
      fadeOut(false);
    }, delayMs);
  }

  function fadeOut(immediate = false) {
    clearTimers();
    if (!visible) return;
    visible = false;
    dot.classList.remove('is-visible');
    if (immediate) {
      dot.classList.remove('is-fading');
      dot.style.opacity = '0';
      return;
    }
    dot.classList.add('is-fading');
    hideTimer = window.setTimeout(() => {
      hideTimer = 0;
      if (!visible) dot.classList.remove('is-fading');
    }, 280);
  }

  function isOnActiveRecordCanvas(target) {
    if (!target || typeof target.closest !== 'function') return false;
    const toggle = document.getElementById('recordToggle');
    if (!toggle || !toggle.classList.contains('is-recording')) return false;
    return Boolean(target.closest('#recordAnnotationCanvas, #recordInfiniteCanvas'));
  }

  function updatePosition(event, touching) {
    if (isOnActiveRecordCanvas(event.target)) {
      // 录微课录像中，画布自身已绘制带精准圆心的指示点以便录进视频，此时不在画布上叠加第二层
      fadeOut(true);
      return;
    }
    clearTimers();
    dot.classList.remove('is-fading');
    dot.style.opacity = '';
    dot.style.transform = `translate3d(${event.clientX}px, ${event.clientY}px, 0) translate(-50%, -50%)`;
    if (!visible) {
      visible = true;
      dot.classList.add('is-visible');
    }
    dot.classList.toggle('is-down', touching);
    if (!touching) {
      // 仅在真正离开感应区且无新悬停事件（800ms）后平滑淡出，书写顿笔/连笔期间保持稳定不闪烁
      scheduleIdleFade(800);
    }
  }

  function onPointerMove(event) {
    if (event.pointerType === 'mouse') {
      setSystemCursorHidden(false);
      fadeOut(true);
      return;
    }
    if (event.pointerType !== 'pen') return;
    if (!penPositionVisible) {
      setSystemCursorHidden(false);
      fadeOut(true);
      return;
    }
    setSystemCursorHidden(true);
    const touching = (event.buttons || 0) > 0;
    updatePosition(event, touching);
  }

  function onPointerDown(event) {
    if (event.pointerType === 'mouse') {
      setSystemCursorHidden(false);
      fadeOut(true);
      return;
    }
    if (event.pointerType === 'touch') {
      fadeOut(true);
      return;
    }
    if (event.pointerType !== 'pen') return;
    if (!penPositionVisible) {
      setSystemCursorHidden(false);
      fadeOut(true);
      return;
    }
    setSystemCursorHidden(true);
    updatePosition(event, true);
  }

  function onPointerUp(event) {
    if (event.pointerType !== 'pen') return;
    if (!penPositionVisible) {
      setSystemCursorHidden(false);
      fadeOut(true);
      return;
    }
    // Wacom 等数位板提笔后笔尖仍在悬停感应区内，不立刻隐藏圆点，改为保持当前位置并等待空闲淡出；
    // 只有笔真正离开感应区（pointerleave）或 800ms 无悬停事件时才自动淡出，避免每写一笔都闪烁。
    dot.classList.remove('is-down');
    if (visible) {
      dot.style.transform = `translate3d(${event.clientX}px, ${event.clientY}px, 0) translate(-50%, -50%)`;
      scheduleIdleFade(800);
    }
  }

  function onPointerLeave(event) {
    if (event.pointerType === 'pen') fadeOut(false);
  }

  function onBlur() {
    fadeOut(true);
  }

  function onPositionChange() {
    if (penPositionVisible) return;
    setSystemCursorHidden(false);
    fadeOut(true);
  }

  const opts = { capture: true, passive: true };
  window.addEventListener('pointermove', onPointerMove, opts);
  window.addEventListener('pointerdown', onPointerDown, opts);
  window.addEventListener('pointerup', onPointerUp, opts);
  window.addEventListener('pointercancel', onPointerUp, opts);
  document.addEventListener('pointerleave', onPointerLeave, opts);
  window.addEventListener('blur', onBlur);
  document.addEventListener('stylus-position-change', onPositionChange);

  return () => {
    clearTimers();
    window.removeEventListener('pointermove', onPointerMove, opts);
    window.removeEventListener('pointerdown', onPointerDown, opts);
    window.removeEventListener('pointerup', onPointerUp, opts);
    window.removeEventListener('pointercancel', onPointerUp, opts);
    document.removeEventListener('pointerleave', onPointerLeave, opts);
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('stylus-position-change', onPositionChange);
    setSystemCursorHidden(false);
    document.documentElement.classList.remove('has-global-stylus-cursor');
    dot.remove();
  };
}
