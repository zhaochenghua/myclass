// Wacom / 手写笔笔身双按键快捷功能模块：
// - 兼容安卓 OTG Wacom（下侧键 BUTTON_STYLUS_PRIMARY = bit 32 / button 5；
//   上侧键 BUTTON_STYLUS_SECONDARY = bit 2 / button 2）与桌面驱动（bit 2 / bit 4）；
// - 支持在「设置 → 书写与画笔」中分别为笔身下侧键（按键 1）与上侧键（按键 2）
//   自定义快捷功能，并支持在设置页悬停按键实时测试识别。

const STORAGE_KEY = 'myclass.ios.stylusShortcuts';

export const STYLUS_SHORTCUT_ACTIONS = {
  eraser: '切换板擦 / 画笔',
  undo: '撤销上一笔',
  color: '切换下一种颜色',
  penType: '切换笔型',
  width: '切换笔画粗细',
  nextPage: '下一页 / 下一屏',
  prevPage: '上一页 / 上一屏',
  clear: '清空当前页批注',
  none: '不启用'
};

export const DEFAULT_STYLUS_SHORTCUTS = {
  primary: 'eraser',
  secondary: 'undo'
};

function isAndroidPlatform() {
  try {
    return /Android/i.test(navigator.userAgent || '');
  } catch {
    return false;
  }
}

export function loadStylusShortcutConfig() {
  const fallback = { ...DEFAULT_STYLUS_SHORTCUTS };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      if (parsed.primary && Object.prototype.hasOwnProperty.call(STYLUS_SHORTCUT_ACTIONS, parsed.primary)) {
        fallback.primary = parsed.primary;
      }
      if (parsed.secondary && Object.prototype.hasOwnProperty.call(STYLUS_SHORTCUT_ACTIONS, parsed.secondary)) {
        fallback.secondary = parsed.secondary;
      }
    }
  } catch { /* ignore */ }
  return fallback;
}

export function saveStylusShortcutConfig(next) {
  const current = loadStylusShortcutConfig();
  const merged = {
    primary: next && Object.prototype.hasOwnProperty.call(STYLUS_SHORTCUT_ACTIONS, next.primary) ? next.primary : current.primary,
    secondary: next && Object.prototype.hasOwnProperty.call(STYLUS_SHORTCUT_ACTIONS, next.secondary) ? next.secondary : current.secondary
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  } catch { /* ignore */ }
  return merged;
}

/** 提取笔身侧键掩码（bit 2 = 右键/上侧键, bit 4 = 中键/辅助键, bit 32 = 安卓下侧键/橡皮键） */
export function extractStylusButtons(event) {
  let mask = (event.buttons || 0) & 38;
  if (!mask && event.type === 'pointerdown') {
    if (event.button === 5) mask = 32;
    else if (event.button === 2) mask = 2;
    else if (event.button === 1) mask = 4;
  }
  return mask;
}

/**
 * 将按下的笔身键位映射到逻辑槽位：
 * - 安卓（含华为/三星接入 Wacom OTG）：bit 32 → primary（下侧键），bit 2 / 4 → secondary（上侧键）；
 * - 桌面端（Windows/macOS/Linux）：bit 2 / 32 → primary（下侧键），bit 4 → secondary（上侧键）。
 */
export function detectStylusSlot(pressedMask) {
  if (!pressedMask) return null;
  if (isAndroidPlatform()) {
    if (pressedMask & 32) return 'primary';
    if (pressedMask & 6) return 'secondary';
    return null;
  }
  if (pressedMask & 4) return 'secondary';
  if (pressedMask & 34) return 'primary';
  return null;
}

export function bindStylusShortcuts(target, getActions) {
  if (!target) return () => {};
  const pointers = new Map();
  const reset = () => pointers.clear();

  const input = event => {
    if (event.pointerType !== 'pen') return;
    const actions = getActions();
    if (!actions) { pointers.delete(event.pointerId); return; }

    const previous = pointers.get(event.pointerId) || { buttons: 0, blocked: false };
    const buttons = extractStylusButtons(event);
    const pressed = buttons & ~previous.buttons;
    const cancelled = event.type === 'pointercancel';
    const consumed = !!(buttons || previous.buttons || previous.blocked);

    if (cancelled) {
      pointers.delete(event.pointerId);
    } else if (buttons || (consumed && (event.buttons & 1))) {
      pointers.set(event.pointerId, { buttons, blocked: true });
    } else {
      pointers.delete(event.pointerId);
    }

    if (!consumed) return;
    const slot = detectStylusSlot(pressed);
    const config = loadStylusShortcutConfig();
    const actionKey = slot ? config[slot] : null;
    // 若该按键被用户明确设为「不启用」，仅拦截不触发
    event.preventDefault();
    event.stopImmediatePropagation();

    if (pressed && !cancelled && actionKey && actionKey !== 'none') {
      actions.finish?.();
      actions.run?.(actionKey, { slot, pressed });
    }
  };

  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    target.addEventListener(type, input, { capture: true, passive: false });
  }
  const blockContextMenu = event => {
    if (getActions() && (event.pointerType === 'pen' || pointers.size)) event.preventDefault();
  };
  const blockAuxClick = event => {
    if (getActions() && (event.pointerType === 'pen' || pointers.size)) event.preventDefault();
  };
  const onLeave = event => { if (!event.buttons) pointers.delete(event.pointerId); };

  target.addEventListener('contextmenu', blockContextMenu, { capture: true });
  target.addEventListener('auxclick', blockAuxClick, { capture: true });
  target.addEventListener('pointerleave', onLeave);
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', reset);

  return () => {
    reset();
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      target.removeEventListener(type, input, { capture: true });
    }
    target.removeEventListener('contextmenu', blockContextMenu, { capture: true });
    target.removeEventListener('auxclick', blockAuxClick, { capture: true });
    target.removeEventListener('pointerleave', onLeave);
    window.removeEventListener('blur', reset);
    document.removeEventListener('visibilitychange', reset);
  };
}

/** 在设置页监听手写笔侧键按下，实时回显检测到的按键槽位与当前功能 */
export function bindStylusShortcutTester(container, onDetect) {
  if (!container) return () => {};
  const prevById = new Map();
  const handle = event => {
    if (event.pointerType !== 'pen') return;
    const buttons = extractStylusButtons(event);
    const prev = prevById.get(event.pointerId) || 0;
    const pressed = buttons & ~prev;
    if (buttons) prevById.set(event.pointerId, buttons);
    else prevById.delete(event.pointerId);
    if (!pressed) return;
    const slot = detectStylusSlot(pressed);
    if (!slot) return;
    event.preventDefault();
    onDetect?.({ slot, pressed });
  };
  const blockMenu = event => {
    if (event.pointerType === 'pen') event.preventDefault();
  };
  container.addEventListener('pointerdown', handle, { capture: true, passive: false });
  container.addEventListener('pointermove', handle, { capture: true, passive: false });
  container.addEventListener('pointerup', handle, { capture: true, passive: true });
  container.addEventListener('contextmenu', blockMenu, { capture: true });
  return () => {
    prevById.clear();
    container.removeEventListener('pointerdown', handle, { capture: true });
    container.removeEventListener('pointermove', handle, { capture: true });
    container.removeEventListener('pointerup', handle, { capture: true });
    container.removeEventListener('contextmenu', blockMenu, { capture: true });
  };
}
