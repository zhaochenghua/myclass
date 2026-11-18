const key = 'myclass.stylusOnly';
let enabled = false;
try { enabled = localStorage.getItem(key) === 'true'; } catch {}
export const stylusOnly = () => enabled;
export const canWrite = event => !enabled || event.pointerType === 'pen';
export const fingerTouches = event => Array.from(event.touches || []).filter(t => t.touchType !== 'stylus');
export function setStylusOnly(value) {
  enabled = !!value;
  try { localStorage.setItem(key, String(enabled)); } catch {}
  document.dispatchEvent(new CustomEvent('stylus-mode-change', { detail: enabled }));
}
export function warnOnFingerPen(button, entering, notify) {
  let pointer = null;
  button.addEventListener('pointerdown', e => { pointer = { type:e.pointerType, at:performance.now() }; });
  button.addEventListener('pointercancel', () => { pointer=null; });
  button.addEventListener('click', () => {
    if(enabled && entering() && pointer && pointer.type !== 'pen' && performance.now()-pointer.at<1500)
      notify('已开启专用笔开关，手指或电容笔无法书写。请使用设备支持的手写笔；手指可移动、缩放。');
    pointer=null;
  }, true);
}
