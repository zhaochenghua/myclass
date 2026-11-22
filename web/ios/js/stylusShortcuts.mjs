// Only pen barrel buttons: right/barrel (2), auxiliary barrel (4).
// Tip (1) and a real eraser (32) retain their ordinary input behavior.
export function bindStylusShortcuts(canvas, getActions) {
  const pointers = new Map();
  const reset = () => pointers.clear();
  const input = event => {
    if (event.pointerType !== 'pen') return;
    const actions = getActions();
    if (!actions) { pointers.delete(event.pointerId); return; }
    const previous = pointers.get(event.pointerId) || { buttons: 0, blocked: false };
    const buttons = event.buttons & 6;
    const pressed = buttons & ~previous.buttons;
    const cancelled = event.type === 'pointercancel';
    const consumed = !!(buttons || previous.buttons || previous.blocked);
    if (cancelled) pointers.delete(event.pointerId);
    else if (buttons || (consumed && (event.buttons & 1))) {
      pointers.set(event.pointerId, { buttons, blocked: true });
    } else pointers.delete(event.pointerId);
    if (!consumed) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (pressed && !cancelled) {
      actions.finish();
      // If a driver reports both buttons at once, prefer the harmless color action.
      if (pressed & 4) actions.color();
      else actions.undo();
    }
  };
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    canvas.addEventListener(type, input, { capture: true, passive: false });
  }
  canvas.addEventListener('contextmenu', event => {
    if (getActions() && (event.pointerType === 'pen' || pointers.size)) event.preventDefault();
  });
  canvas.addEventListener('pointerleave', event => { if (!event.buttons) pointers.delete(event.pointerId); });
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', reset);
  return reset;
}
