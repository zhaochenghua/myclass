// Wacom / 手写笔笔身双按键快捷功能模块：
// - 兼容 UOS/Linux/Windows/macOS 驱动（常以 mouse/pen 上报右键 button=2、中键 button=1、侧键 button=3/4 或 contextmenu）
//   与安卓 OTG Wacom（bit 32/64、右键 button=2、contextmenu、键盘事件及原生壳转发事件）；
// - 支持在「设置 → 书写与画笔」中为下侧键/上侧键自定义快捷功能，并提供「一键识别按键」与实时原始信号诊断。

const STORAGE_KEY = 'myclass.ios.stylusShortcuts';

export const STYLUS_SHORTCUT_ACTIONS = {
  undo: '撤销上一笔',
  eraser: '切换板擦 / 画笔',
  pan: '按住拖动 / 平移画布',
  color: '切换下一种颜色',
  penType: '切换笔型',
  width: '切换笔画粗细',
  nextPage: '下一页 / 下一屏',
  prevPage: '上一页 / 上一屏',
  clear: '清空当前页批注',
  none: '不启用'
};

export const DEFAULT_STYLUS_SHORTCUTS = {
  primary: 'undo',
  secondary: 'pan',
  primarySig: '',
  secondarySig: ''
};

export function syncNativeStylusShortcutMode(cfg = loadStylusShortcutConfig()) {
  try {
    const enableSecondary = Boolean(cfg.secondary && cfg.secondary !== 'pan' && cfg.secondary !== 'none');
    window.MyClassNative?.setStylusSecondaryShortcut?.(enableSecondary);
  } catch { /* ignore */ }
}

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
      const hasLearned = Boolean(parsed.primarySig || parsed.secondarySig);
      // 从旧版默认值（下键=板擦、上键=撤销且未学习自定义键）平滑迁移到新默认值（下键=撤销、上键=平移拖动）
      if (!parsed.v && !hasLearned && parsed.primary === 'eraser' && parsed.secondary === 'undo') {
        return fallback;
      }
      if (parsed.primary && Object.prototype.hasOwnProperty.call(STYLUS_SHORTCUT_ACTIONS, parsed.primary)) {
        fallback.primary = parsed.primary;
      }
      if (parsed.secondary && Object.prototype.hasOwnProperty.call(STYLUS_SHORTCUT_ACTIONS, parsed.secondary)) {
        fallback.secondary = parsed.secondary;
      }
      if (typeof parsed.primarySig === 'string') fallback.primarySig = parsed.primarySig;
      if (typeof parsed.secondarySig === 'string') fallback.secondarySig = parsed.secondarySig;
    }
  } catch { /* ignore */ }
  return fallback;
}

export function saveStylusShortcutConfig(next) {
  const current = loadStylusShortcutConfig();
  const merged = {
    v: 2,
    primary: next && Object.prototype.hasOwnProperty.call(STYLUS_SHORTCUT_ACTIONS, next.primary) ? next.primary : current.primary,
    secondary: next && Object.prototype.hasOwnProperty.call(STYLUS_SHORTCUT_ACTIONS, next.secondary) ? next.secondary : current.secondary,
    primarySig: next && typeof next.primarySig === 'string' ? next.primarySig : current.primarySig,
    secondarySig: next && typeof next.secondarySig === 'string' ? next.secondarySig : current.secondarySig
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  } catch { /* ignore */ }
  syncNativeStylusShortcutMode(merged);
  return merged;
}

/** 提取非主触点（非左键/笔尖）的按键掩码：支持 bit 2/4/8/16/32/64 及 button 1..5 */
export function extractStylusButtons(event) {
  let mask = (event.buttons || 0) & 126; // 2 | 4 | 8 | 16 | 32 | 64
  if (!mask && (event.type === 'pointerdown' || event.type === 'mousedown' || event.type === 'auxclick')) {
    if (event.button === 2) mask = 2;
    else if (event.button === 1) mask = 4;
    else if (event.button === 3) mask = 8;
    else if (event.button === 4) mask = 16;
    else if (event.button === 5) mask = 32;
  }
  return mask;
}

/** 把最先匹配到的位掩码转为稳定签名，例如 btn:2 / btn:4 / btn:32 */
export function maskToSignature(mask) {
  for (const bit of [32, 64, 2, 4, 8, 16]) {
    if (mask & bit) return `btn:${bit}`;
  }
  return '';
}

function defaultSlotForSignature(sig) {
  if (!sig) return null;
  if (sig === 'native:primary') return 'primary';
  if (sig === 'native:secondary') return 'secondary';
  if (isAndroidPlatform()) {
    if (sig === 'btn:32' || sig === 'btn:8') return 'primary';
    if (sig === 'btn:2' || sig === 'btn:64' || sig === 'btn:4' || sig === 'btn:16') return 'secondary';
    return null;
  }
  // UOS / Linux / Windows / macOS 桌面默认：右键(btn:2)/32/8 -> 下侧键，中键(btn:4)/64/16 -> 上侧键
  if (sig === 'btn:2' || sig === 'btn:32' || sig === 'btn:8') return 'primary';
  if (sig === 'btn:4' || sig === 'btn:64' || sig === 'btn:16') return 'secondary';
  return null;
}

/** 根据用户学习过的自定义签名（优先）或平台默认规则，判断属于哪个槽位 */
export function resolveStylusSlot(sig, config = loadStylusShortcutConfig()) {
  if (!sig) return null;
  if (config.primarySig && config.primarySig === sig) return 'primary';
  if (config.secondarySig && config.secondarySig === sig) return 'secondary';
  return defaultSlotForSignature(sig);
}

/** 构造键盘事件签名（仅识别可能由数位板驱动映射的特殊键或用户主动学习过的键） */
function keyEventToSignature(event) {
  const code = event.code || event.key || '';
  if (!code || code === 'Unidentified') return '';
  if (['Shift', 'Control', 'Alt', 'Meta', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight'].includes(code)) {
    return '';
  }
  const mods = [];
  if (event.ctrlKey) mods.push('Ctrl');
  if (event.altKey) mods.push('Alt');
  if (event.shiftKey) mods.push('Shift');
  return `key:${mods.length ? mods.join('+') + '+' : ''}${code}`;
}

function isEditableElement(el) {
  if (!el || typeof el.closest !== 'function') return false;
  return Boolean(el.closest('input, textarea, select, [contenteditable="true"]'));
}

export function bindStylusShortcuts(target, getActions) {
  if (!target) return () => {};
  const pointers = new Map();
  let lastTriggerAt = 0;
  let lastTriggerSig = '';
  const reset = () => pointers.clear();

  function triggerSignature(sig, event, actions) {
    if (!sig || !actions) return false;
    const config = loadStylusShortcutConfig();
    const slot = resolveStylusSlot(sig, config);
    if (!slot) return false;
    const actionKey = config[slot];
    // 设为「按住拖动 / 平移画布」时放行给画布/系统原生平移，不拦截也不误切橡皮擦
    if (actionKey === 'pan') return false;

    const now = performance.now();
    // 同一按键在 pointerdown / mousedown / contextmenu / auxclick 间可能连发，去重 260ms
    if (now - lastTriggerAt < 260 && (lastTriggerSig === sig || (sig === 'btn:2' && lastTriggerSig === 'btn:32'))) {
      if (event) {
        event.preventDefault();
        event.stopImmediatePropagation?.();
      }
      return true;
    }
    lastTriggerAt = now;
    lastTriggerSig = sig;

    if (event) {
      event.preventDefault();
      event.stopImmediatePropagation?.();
    }
    if (actionKey && actionKey !== 'none') {
      actions.finish?.();
      actions.run?.(actionKey, { slot, sig });
    }
    return true;
  }

  const onPointer = event => {
    // 忽略手指触屏，同时放行 pen 与 mouse（UOS/Linux 与部分安卓驱动的 Wacom 侧键常以 mouse 上报）
    if (event.pointerType === 'touch') return;
    const actions = getActions();
    if (!actions) { pointers.delete(event.pointerId); return; }

    const previous = pointers.get(event.pointerId) || { buttons: 0, blocked: false };
    const buttons = extractStylusButtons(event);
    const pressed = buttons & ~previous.buttons;
    const activeSig = maskToSignature(buttons || previous.buttons);
    const config = loadStylusShortcutConfig();
    const activeSlot = activeSig ? resolveStylusSlot(activeSig, config) : null;
    // 上侧键默认「按住拖动/平移画布」时完全放行给画布平移逻辑，不加入拦截列表
    if (activeSlot && config[activeSlot] === 'pan') {
      pointers.delete(event.pointerId);
      return;
    }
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
    const sig = maskToSignature(pressed);
    if (sig && !cancelled) {
      triggerSignature(sig, event, actions);
    } else {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };

  const onMouseDown = event => {
    if (event.button === 0) return;
    const actions = getActions();
    if (!actions) return;
    const mask = extractStylusButtons(event);
    const sig = maskToSignature(mask);
    if (sig) triggerSignature(sig, event, actions);
  };

  const onAuxClick = event => {
    const actions = getActions();
    if (!actions) return;
    const mask = extractStylusButtons(event);
    const sig = maskToSignature(mask);
    if (sig) {
      triggerSignature(sig, event, actions);
    } else {
      event.preventDefault();
    }
  };

  const onContextMenu = event => {
    const actions = getActions();
    if (!actions) return;
    // 在书写/课件舞台上始终拦截右键菜单，并在未由 pointerdown/mousedown 触发时按 btn:2 兜底触发
    event.preventDefault();
    triggerSignature('btn:2', event, actions);
  };

  const onKeyDown = event => {
    if (event.repeat || isEditableElement(event.target)) return;
    const actions = getActions();
    if (!actions) return;
    const sig = keyEventToSignature(event);
    if (!sig) return;
    const config = loadStylusShortcutConfig();
    // 键盘事件仅在用户明确学习绑定了该键，或是系统专用 Stylus 键时触发，避免干扰正常键盘
    if (config.primarySig === sig || config.secondarySig === sig || /Stylus/i.test(event.code || event.key || '')) {
      triggerSignature(sig, event, actions);
    }
  };

  const onNativeStylus = event => {
    const actions = getActions();
    if (!actions) return;
    const detail = event?.detail || {};
    const sig = detail.slot === 'secondary' ? 'native:secondary'
      : detail.slot === 'primary' ? 'native:primary'
      : maskToSignature(Number(detail.mask) || 0);
    if (sig) triggerSignature(sig, null, actions);
  };

  const onLeave = event => { if (!event.buttons) pointers.delete(event.pointerId); };

  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    target.addEventListener(type, onPointer, { capture: true, passive: false });
  }
  target.addEventListener('mousedown', onMouseDown, { capture: true, passive: false });
  target.addEventListener('auxclick', onAuxClick, { capture: true, passive: false });
  target.addEventListener('contextmenu', onContextMenu, { capture: true });
  target.addEventListener('pointerleave', onLeave);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('myclass-native-stylus-button', onNativeStylus);
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', reset);

  return () => {
    reset();
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      target.removeEventListener(type, onPointer, { capture: true });
    }
    target.removeEventListener('mousedown', onMouseDown, { capture: true });
    target.removeEventListener('auxclick', onAuxClick, { capture: true });
    target.removeEventListener('contextmenu', onContextMenu, { capture: true });
    target.removeEventListener('pointerleave', onLeave);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('myclass-native-stylus-button', onNativeStylus);
    window.removeEventListener('blur', reset);
    document.removeEventListener('visibilitychange', reset);
  };
}

/**
 * 设置页按键实时检测与「一键学习绑定」监听：
 * 不做严格过滤，把网页能收到的所有笔身侧键 / 右键 / 中键 / 键盘 / 原生事件原样回显出来，
 * 若处于学习模式（getLearningSlot() 返回 'primary' | 'secondary'），则自动记录该按键信号。
 */
export function bindStylusShortcutTester(container, { getLearningSlot, onDetect }) {
  if (!container) return () => {};
  const prevById = new Map();
  let lastReportAt = 0;
  let lastReportSig = '';

  function isSettingsActive() {
    const pane = document.getElementById('homePaneSettings');
    const home = document.getElementById('viewHome');
    if (home && home.hidden) return false;
    if (pane && pane.hasAttribute('inert')) return false;
    return true;
  }

  function report(sig, rawInfo, event) {
    if (!sig) return;
    const now = performance.now();
    if (now - lastReportAt < 260 && lastReportSig === sig) {
      if (event) event.preventDefault();
      return;
    }
    lastReportAt = now;
    lastReportSig = sig;
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    onDetect?.({ sig, rawInfo });
  }

  const onPointer = event => {
    if (event.pointerType === 'touch') return;
    const buttons = extractStylusButtons(event);
    const prev = prevById.get(event.pointerId) || 0;
    const pressed = buttons & ~prev;
    if (buttons) prevById.set(event.pointerId, buttons);
    else prevById.delete(event.pointerId);
    if (!pressed) return;
    const sig = maskToSignature(pressed);
    if (!sig) return;
    report(sig, `${event.type}(${event.pointerType}, button=${event.button}, buttons=${event.buttons})`, event);
  };

  const onMouseDown = event => {
    if (event.button === 0) return;
    const mask = extractStylusButtons(event);
    const sig = maskToSignature(mask);
    if (sig) report(sig, `mousedown(button=${event.button}, buttons=${event.buttons})`, event);
  };

  const onContextMenu = event => {
    if (!isSettingsActive()) return;
    report('btn:2', `contextmenu(${event.pointerType || 'mouse'}, button=${event.button})`, event);
  };

  const onKeyDown = event => {
    if (!isSettingsActive() || event.repeat) return;
    const learning = getLearningSlot?.();
    if (!learning && !/Stylus|Browser|ContextMenu|F1[3-9]|F2[0-4]/i.test(event.code || event.key || '')) return;
    if (isEditableElement(event.target) && !learning) return;
    const sig = keyEventToSignature(event);
    if (!sig) return;
    report(sig, `keydown(key=${event.key}, code=${event.code})`, event);
  };

  const onNativeStylus = event => {
    if (!isSettingsActive()) return;
    const detail = event?.detail || {};
    const sig = detail.slot === 'secondary' ? 'native:secondary'
      : detail.slot === 'primary' ? 'native:primary'
      : maskToSignature(Number(detail.mask) || 0);
    if (sig) report(sig, `native(${detail.slot || ''}, ${detail.raw || 'mask=' + (detail.mask || 0)})`, null);
  };

  container.addEventListener('pointerdown', onPointer, { capture: true, passive: false });
  container.addEventListener('pointermove', onPointer, { capture: true, passive: false });
  container.addEventListener('pointerup', onPointer, { capture: true, passive: true });
  container.addEventListener('mousedown', onMouseDown, { capture: true, passive: false });
  container.addEventListener('contextmenu', onContextMenu, { capture: true });
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('myclass-native-stylus-button', onNativeStylus);

  return () => {
    prevById.clear();
    container.removeEventListener('pointerdown', onPointer, { capture: true });
    container.removeEventListener('pointermove', onPointer, { capture: true });
    container.removeEventListener('pointerup', onPointer, { capture: true });
    container.removeEventListener('mousedown', onMouseDown, { capture: true });
    container.removeEventListener('contextmenu', onContextMenu, { capture: true });
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('myclass-native-stylus-button', onNativeStylus);
  };
}
