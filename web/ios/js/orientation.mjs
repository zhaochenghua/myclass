// Keep drawing and gesture coordinates in the app's logical axes when WeChat
// locks the physical viewport. Native rotation still uses the ordinary path.
import { nativeFullscreen, fullscreenRequest, changeNativeFullscreen } from './fullscreen.mjs?v=20261123-micfullscreen';
let rotated = false;

export function layoutSize() {
  const root = document.getElementById('orientationRoot');
  return { width: root?.clientWidth || innerWidth, height: root?.clientHeight || innerHeight };
}

export function layoutPoint(point) {
  const x = point.clientX ?? point.x;
  const y = point.clientY ?? point.y;
  if (rotated) {
    const root = document.getElementById('orientationRoot').getBoundingClientRect();
    return { x: y - root.top, y: root.right - x };
  }
  return { x, y };
}

// DOMRect 的几何属性挂在原型上，展开运算符拿不到，必须逐项复制。
export function layoutRect(element) {
  const rect = element.getBoundingClientRect();
  if (rotated && document.getElementById('orientationRoot').contains(element)) {
    const a = layoutPoint({ x: rect.right, y: rect.top });
    return { left: a.x, top: a.y, right: a.x + rect.height, bottom: a.y + rect.width,
      width: rect.height, height: rect.width, x: a.x, y: a.y };
  }
  const { left, top, right, bottom, width, height } = rect;
  return { left, top, right, bottom, width, height, x: left, y: top };
}

export function setupDisplayControls({ toast }) {
  const root = document.getElementById('orientationRoot');
  const menu = document.getElementById('displayOptions');
  const orientation = document.getElementById('displayOrientation');
  const fullscreen = document.getElementById('displayFullscreen');
  const hint = document.getElementById('displayHint');
  const nativeOrientation = typeof window.MyClassNative?.setOrientation === 'function';
  const nativeImmersive = typeof window.MyClassNative?.setFullscreen === 'function';
  let mode = 'auto', immersive = false;
  try { mode = localStorage.getItem('myclass.ios.displayOrientation') || 'auto'; } catch {}
  if (!['auto', 'landscape', 'portrait'].includes(mode)) mode = 'auto';
  if (nativeOrientation) {
    try { window.MyClassNative.setOrientation(mode); } catch { /* ignore */ }
  }
  if (nativeImmersive) {
    let savedFullscreen = null;
    try { savedFullscreen = localStorage.getItem('myclass.ios.nativeFullscreen'); } catch {}
    // 安卓壳全局默认沉浸全屏；若用户在「设置」页手动退出，则记住偏好。
    immersive = savedFullscreen !== 'false';
    try { window.MyClassNative.setFullscreen(immersive); } catch { /* ignore */ }
  }
  const mediaRules = new WeakMap();
  // The existing media layouts support iPadOS 15. Swap their physical axes
  // during virtual rotation instead of requiring newer CSS container queries.
  const swapAxes = query => query.replace(/\b(width|height|landscape|portrait)\b/g,
    word => ({ width: 'height', height: 'width', landscape: 'portrait', portrait: 'landscape' })[word]);
  function updateMedia() {
    function visit(rules) {
      for (const rule of rules) {
        if (rule.type === CSSRule.MEDIA_RULE) {
          if (!mediaRules.has(rule)) mediaRules.set(rule, rule.media.mediaText);
          const original = mediaRules.get(rule), next = rotated ? swapAxes(original) : original;
          if (rule.media.mediaText !== next) rule.media.mediaText = next;
        }
        if (rule.cssRules) visit(rule.cssRules);
      }
    }
    for (const sheet of document.styleSheets) {
      try { visit(sheet.cssRules); } catch { /* Ignore third-party stylesheets. */ }
    }
  }
  function update() {
    const { width, height } = document.body.getBoundingClientRect();
    // 安卓壳直接由原生 Activity 切换方向，不做 CSS 虚拟旋转，避免与系统旋转叠加错位。
    rotated = !nativeOrientation && mode !== 'auto' && (mode === 'landscape' ? width < height : width > height);
    root.dataset.rotated = String(rotated);
    root.style.setProperty('--layout-width', `${rotated ? height : width}px`);
    root.style.setProperty('--layout-height', `${rotated ? width : height}px`);
    updateMedia();
    orientation.textContent = { auto: '自动旋转', landscape: '横屏', portrait: '竖屏' }[mode];
    menu.querySelectorAll('[data-display-mode]').forEach(button => {
      button.setAttribute('aria-checked', String(button.dataset.displayMode === mode));
    });
    // Existing resize handlers refit previews and canvases; do not synthesize
    // device orientation events (camera sensor orientation is independent).
    window.dispatchEvent(new Event('appdisplaychange'));
  }
  function closeMenu() { menu.hidden = true; orientation.setAttribute('aria-expanded', 'false'); }
  function setMode(next) {
    if (!['auto', 'landscape', 'portrait'].includes(next)) return;
    mode = next;
    try { localStorage.setItem('myclass.ios.displayOrientation', mode); } catch {}
    closeMenu();
    if (nativeOrientation) {
      try { window.MyClassNative.setOrientation(mode); } catch { /* ignore */ }
      update();
      return;
    }
    update();
    try {
      if (mode === 'auto') screen.orientation?.unlock?.();
      else screen.orientation?.lock?.(mode)?.catch(() => {});
    } catch { /* Virtual rotation also works without the native lock API. */ }
  }
  orientation.addEventListener('click', () => {
    menu.hidden = !menu.hidden;
    orientation.setAttribute('aria-expanded', String(!menu.hidden));
  });
  menu.addEventListener('click', event => {
    const button = event.target.closest('[data-display-mode]');
    if (!button) return;
    setMode(button.dataset.displayMode);
  });
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('.display-bar')) closeMenu();
  });
  menu.addEventListener('keydown', event => { if (event.key === 'Escape') { closeMenu(); orientation.focus(); } });
  let fullscreenBusy = false;
  function syncFullscreen() {
    if (!nativeImmersive && nativeFullscreen()) immersive = false;
    root.dataset.immersive = String(immersive);
    fullscreen.hidden = nativeImmersive;
    fullscreen.textContent = (nativeImmersive ? immersive : nativeFullscreen())
      ? '退出全屏'
      : immersive ? (fullscreenRequest() ? '重试全屏' : '退出铺满') : '全屏';
    fullscreen.setAttribute('aria-pressed', String(!!nativeFullscreen() || immersive));
    update();
  }
  async function toggleFullscreen() {
    if (fullscreenBusy) return;
    fullscreenBusy = true;
    closeMenu();
    try {
      if (nativeImmersive) {
        immersive = !immersive;
        try { localStorage.setItem('myclass.ios.nativeFullscreen', String(immersive)); } catch {}
        window.MyClassNative.setFullscreen(immersive);
        return;
      }
      if (nativeFullscreen()) {
        await changeNativeFullscreen(false);
      } else if (immersive && !fullscreenRequest()) { immersive = false; }
      else {
        if (fullscreenRequest()) await changeNativeFullscreen(true);
        if (!nativeFullscreen()) {
          immersive = true;
          toast('已铺满网页。微信若不支持隐藏顶部栏，可在 Safari 中打开并添加到主屏幕。');
        }
      }
    } catch {
      immersive = true;
      toast('当前浏览器限制系统全屏，已改为铺满网页可用区域。');
    } finally {
      fullscreenBusy = false;
      syncFullscreen();
    }
  }
  fullscreen.addEventListener('click', () => { void toggleFullscreen(); });
  document.addEventListener('fullscreenchange', syncFullscreen);
  document.addEventListener('webkitfullscreenchange', syncFullscreen);
  window.addEventListener('focus', syncFullscreen);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncFullscreen(); });
  window.addEventListener('appmediapermissionchange', event => {
    if (event.detail?.wasFullscreen && !nativeFullscreen()) immersive = false;
    syncFullscreen();
  });
  window.addEventListener('resize', update);
  window.addEventListener('orientationchange', () => setTimeout(update, 100));
  // Presenter notes and the preview editor add responsive styles on demand.
  new MutationObserver(records => {
    if (records.some(record => record.target.nodeName === 'STYLE' || [...record.addedNodes].some(node =>
      node.nodeName === 'STYLE' || node.nodeName === 'LINK' || node.querySelector?.('style,link[rel="stylesheet"]')))) updateMedia();
  }).observe(document.documentElement, { childList: true, subtree: true });
  new ResizeObserver(update).observe(document.body);
  if (/MicroMessenger/i.test(navigator.userAgent)) hint.textContent = '微信可手动切换横竖屏；系统全屏由浏览器决定';
  syncFullscreen();
  return {
    getMode: () => mode,
    setMode,
    toggleFullscreen,
    isFullscreen: () => !!(nativeFullscreen() || immersive),
    sync: syncFullscreen
  };
}
