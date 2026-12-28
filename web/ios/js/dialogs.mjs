// Keep dialogs inside the rotated page. Browser dialogs and the native dialog
// top layer do not follow the phone's CSS orientation lock.
let active = null;
let sequence = 0;

const css = `
.app-dialog-shade{position:fixed;top:0;right:0;bottom:0;left:0;inset:0;width:100%;height:100%;z-index:30000;display:flex;align-items:center;justify-content:center;padding:12px;background:#10233d80;box-sizing:border-box;overscroll-behavior:contain}
.app-dialog{box-sizing:border-box;width:100%;max-width:460px;max-height:100%;display:flex;flex-direction:column;overflow:hidden;background:#fff;color:#172b4d;border:1px solid #d8e3ed;border-radius:18px;box-shadow:0 18px 60px #0c213c40;font:16px/1.6 system-ui,-apple-system,sans-serif;text-align:left}
.app-dialog header{display:flex;align-items:center;gap:12px;padding:14px 18px 8px;flex:none}.app-dialog h2{flex:1;margin:0;font:600 19px/1.4 system-ui;overflow-wrap:anywhere}
.app-dialog button{font:inherit;cursor:pointer;min-height:44px;border-radius:10px;padding:8px 14px;border:1px solid #cbd8e5;background:#f5f8fb;color:#294966;touch-action:manipulation}
.app-dialog button:focus,.app-dialog-message:focus{outline:none}
.app-dialog button:focus-visible{outline:3px solid #6fa9eb;outline-offset:-3px}
.app-dialog .app-dialog-close{width:40px;min-height:40px;padding:0;flex:none;font-size:24px;border:0;background:transparent;color:#60758b}
.app-dialog-message{margin:0;padding:2px 18px 16px;min-height:0;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;overscroll-behavior:contain}
.app-dialog footer{display:flex;flex-wrap:wrap;gap:10px;padding:12px 18px 16px;border-top:1px solid #e9eff5;flex:none}.app-dialog footer button{flex:1;min-width:120px}
html.legacy-flex-gap .app-dialog footer button + button{margin-left:10px}
.app-dialog .app-dialog-confirm{background:#1769c2;border-color:#1769c2;color:#fff}.app-dialog .app-dialog-danger{background:#bd3444;border-color:#bd3444}
.app-dialog-form{display:flex;flex-direction:column;min-height:0}
.app-dialog-field{display:flex;align-items:center;gap:8px;padding:0 18px 12px}
html.legacy-flex-gap .app-dialog-field > * + *{margin-left:8px}
.app-dialog-input{flex:1;min-width:0;min-height:44px;padding:8px 12px;border:1px solid #b8c9da;border-radius:10px;background:#f8fbfe;color:#172b4d;font:inherit;box-sizing:border-box}
.app-dialog-input:focus{outline:3px solid #6fa9eb;outline-offset:-2px;border-color:#1769c2;background:#fff}
.app-dialog-toggle{flex:none;white-space:nowrap;min-width:60px}
.app-dialog-error{margin:0 18px 12px;padding:8px 12px;border-radius:10px;background:#fdecee;color:#b42334;font-size:14px;line-height:1.45;word-break:break-word}
`;

export function dismissAppDialog() { active?.(); }

// true = primary action, false = explicit secondary action, null = dismissed.
// Callers must never treat dismissal as permission to delete or discard work.
export function showAppDialog({ title = '提示', message, confirmText = '确定', cancelText = '取消', danger = false,
  root = document.getElementById('displayContent') || document.body, signal } = {}) {
  if (active || signal?.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    const focus = document.activeElement;
    const shade = document.createElement('div'); shade.className = 'app-dialog-shade';
    const style = document.createElement('style'); style.textContent = css;
    const panel = document.createElement('section'); panel.className = 'app-dialog';
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
    const id = `app-dialog-${++sequence}`;
    panel.setAttribute('aria-labelledby', `${id}-title`); panel.setAttribute('aria-describedby', `${id}-message`);
    const header = document.createElement('header');
    const heading = document.createElement('h2'); heading.id = `${id}-title`; heading.textContent = title;
    const close = document.createElement('button'); close.type = 'button'; close.className = 'app-dialog-close';
    close.textContent = '×'; close.setAttribute('aria-label', '关闭提示');
    header.append(heading, close);
    const body = document.createElement('p'); body.className = 'app-dialog-message'; body.id = `${id}-message`;
    body.textContent = message || ''; body.tabIndex = 0;
    const footer = document.createElement('footer');
    const button = (label, className, value) => {
      const element = document.createElement('button'); element.type = 'button'; element.className = className;
      element.textContent = label; element.onclick = () => finish(value); footer.append(element); return element;
    };
    const cancel = cancelText ? button(cancelText, 'app-dialog-cancel', false) : null;
    const confirm = button(confirmText, `app-dialog-confirm${danger ? ' app-dialog-danger' : ''}`, true);
    panel.append(header, body, footer); shade.append(style, panel);
    // Inert siblings protect underlying editors and keep background controls out
    // of the accessibility tree. The separate display bar can still rotate us.
    const siblings = [...root.children].map(node => [node, node.inert]);
    siblings.forEach(([node]) => { node.inert = true; });
    root.append(shade);
    let settled = false;
    function finish(value = null) {
      if (settled) return;
      settled = true; shade.remove();
      siblings.forEach(([node, inert]) => { node.inert = inert; });
      window.removeEventListener('keydown', keydown, true);
      signal?.removeEventListener('abort', abort);
      if (active === abort) active = null;
      if (focus?.isConnected && !focus.closest('[inert]')) focus.focus({ preventScroll: true });
      resolve(value);
    }
    function abort() { finish(null); }
    function keydown(event) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); finish(null); }
      if (event.key === 'Tab') {
        event.preventDefault(); event.stopImmediatePropagation();
        const targets = [close, body, cancel, confirm].filter(Boolean);
        const i = targets.indexOf(document.activeElement);
        targets[(i + (event.shiftKey ? -1 : 1) + targets.length) % targets.length].focus();
      }
    }
    // Window capture runs before parent dialogs' document-level Escape handlers.
    window.addEventListener('keydown', keydown, true);
    signal?.addEventListener('abort', abort, { once: true }); active = abort;
    close.onclick = abort;
    (danger && cancel ? cancel : confirm).focus({ preventScroll: true });
  });
}

// Resolves the entered password string (preserving spaces) on submit, or null when cancelled/dismissed.
export function showPasswordDialog({
  title = '输入密码',
  message = '',
  placeholder = '请输入密码',
  errorText = '',
  confirmText = '确定',
  cancelText = '取消',
  root = document.getElementById('displayContent') || document.body,
  signal
} = {}) {
  if (active || signal?.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    const focus = document.activeElement;
    const shade = document.createElement('div'); shade.className = 'app-dialog-shade';
    const style = document.createElement('style'); style.textContent = css;
    const panel = document.createElement('section'); panel.className = 'app-dialog';
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
    const id = `app-dialog-${++sequence}`;
    panel.setAttribute('aria-labelledby', `${id}-title`);
    if (message) panel.setAttribute('aria-describedby', `${id}-message`);

    const header = document.createElement('header');
    const heading = document.createElement('h2'); heading.id = `${id}-title`; heading.textContent = title;
    const close = document.createElement('button'); close.type = 'button'; close.className = 'app-dialog-close';
    close.textContent = '×'; close.setAttribute('aria-label', '关闭弹窗');
    header.append(heading, close);

    const form = document.createElement('form'); form.className = 'app-dialog-form';
    const body = document.createElement('p'); body.className = 'app-dialog-message'; body.id = `${id}-message`;
    body.textContent = message || '';
    if (!message) body.hidden = true;

    const field = document.createElement('div'); field.className = 'app-dialog-field';
    const input = document.createElement('input');
    input.type = 'password';
    input.className = 'app-dialog-input';
    input.placeholder = placeholder;
    input.autocomplete = 'off';
    input.maxLength = 256;
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'app-dialog-toggle';
    toggle.textContent = '显示';
    toggle.setAttribute('aria-label', '显示密码');
    toggle.onclick = () => {
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      toggle.textContent = showing ? '显示' : '隐藏';
      toggle.setAttribute('aria-label', showing ? '显示密码' : '隐藏密码');
      input.focus({ preventScroll: true });
    };
    field.append(input, toggle);

    const errorEl = document.createElement('p');
    errorEl.className = 'app-dialog-error';
    if (errorText) {
      errorEl.textContent = errorText;
    } else {
      errorEl.hidden = true;
    }

    const footer = document.createElement('footer');
    let cancel = null;
    if (cancelText) {
      cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'app-dialog-cancel';
      cancel.textContent = cancelText;
      cancel.onclick = () => finish(null);
      footer.append(cancel);
    }
    const confirm = document.createElement('button');
    confirm.type = 'submit';
    confirm.className = 'app-dialog-confirm';
    confirm.textContent = confirmText;
    footer.append(confirm);

    form.append(body, field, errorEl, footer);
    panel.append(header, form);
    shade.append(style, panel);

    const siblings = [...root.children].map(node => [node, node.inert]);
    siblings.forEach(([node]) => { node.inert = true; });
    root.append(shade);

    let settled = false;
    function finish(value = null) {
      if (settled) return;
      settled = true; shade.remove();
      siblings.forEach(([node, inert]) => { node.inert = inert; });
      window.removeEventListener('keydown', keydown, true);
      signal?.removeEventListener('abort', abort);
      if (active === abort) active = null;
      if (focus?.isConnected && !focus.closest('[inert]')) focus.focus({ preventScroll: true });
      resolve(value);
    }
    function abort() { finish(null); }
    function keydown(event) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); finish(null); }
      if (event.key === 'Tab') {
        event.preventDefault(); event.stopImmediatePropagation();
        const targets = [close, input, toggle, cancel, confirm].filter(Boolean);
        const i = targets.indexOf(document.activeElement);
        targets[(i + (event.shiftKey ? -1 : 1) + targets.length) % targets.length].focus();
      }
    }
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!input.value) {
        errorEl.textContent = '请输入密码';
        errorEl.hidden = false;
        input.focus({ preventScroll: true });
        return;
      }
      finish(input.value);
    });
    shade.addEventListener('click', (event) => {
      if (event.target === shade) finish(null);
    });
    window.addEventListener('keydown', keydown, true);
    signal?.addEventListener('abort', abort, { once: true }); active = abort;
    close.onclick = abort;
    input.focus({ preventScroll: true });
  });
}
