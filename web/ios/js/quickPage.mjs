import { renderPdfPage } from './pdfview.js?v=20261224-srvpdf1';
import { slideEntries, slidePage, slideCount } from './coursewarePages.mjs?v=20261022-reader';
import { layoutPoint, layoutRect } from './orientation.mjs?v=20261221-fs1';

export function createQuickPagePicker({ root, getCourseware, getPdf, isConnected, onSelect, onUnavailable, actionLabel = '松手投屏', hasAnnotations = null }) {
  let closeCurrent = null;
  function open() {
    closeCurrent?.();
    const cw = getCourseware(), pdf = getPdf();
    if (!isConnected() || !cw || !pdf) { onUnavailable(); return; }
    const pages = slideEntries(cw.mapping, pdf.numPages);
    const focus = document.activeElement;
    const modal = document.createElement('div'); modal.className = 'quick-page-modal';
    const panel = document.createElement('section'); panel.className = 'quick-page-panel';
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', '快速翻页');
    const label = document.createElement('p'); label.className = 'quick-page-label';
    const preview = document.createElement('div'); preview.className = 'quick-page-preview';
    const slider = document.createElement('input'); slider.type = 'range'; slider.min = 0; slider.max = pages.length - 1;
    slider.step = 1; slider.value = Math.max(0, pages.findIndex(page => page.slide === slidePage(cw)));
    slider.setAttribute('aria-label', '快速翻页进度');
    const cancel = document.createElement('button'); cancel.className = 'pill quick-page-cancel'; cancel.textContent = '取消';
    panel.append(label, preview, slider, cancel); modal.append(panel); root.append(modal);
    let closed = false, rendering = false, revision = 0;
    function close() {
      if (closed) return;
      closed = true; revision++;
      modal.querySelectorAll('canvas').forEach(canvas => { canvas.width = canvas.height = 0; });
      document.removeEventListener('keydown', keydown, true);
      modal.remove(); if (focus?.isConnected) focus.focus({ preventScroll: true });
      if (closeCurrent === close) closeCurrent = null;
    }
    function keydown(event) {
      if (event.key === 'Escape') { event.stopImmediatePropagation(); event.preventDefault(); close(); }
      if (event.key === 'Tab') {
        event.preventDefault(); (document.activeElement === slider ? cancel : slider).focus();
      }
    }
    async function render() {
      if (rendering || closed) return;
      rendering = true;
      const current = revision, page = pages[Number(slider.value)];
      const canvas = document.createElement('canvas');
      try {
        await renderPdfPage(pdf, page.last, canvas, pdf.__serverPdf ? 640 : 1600);
        if (!closed && current === revision) { canvas.setAttribute('aria-label', `第 ${page.slide} 页预览`); preview.replaceChildren(canvas); }
        else canvas.width = canvas.height = 0;
      } catch { if (!closed && current === revision) preview.textContent = '预览暂不可用'; }
      finally { rendering = false; if (!closed && current !== revision) render(); }
    }
    function refresh() {
      revision++;
      const page = pages[Number(slider.value)];
      const annotated = typeof hasAnnotations === 'function' && (
        hasAnnotations(page.last) || (Array.isArray(page.pages) && page.pages.some(p => hasAnnotations(p)))
      );
      label.textContent = `第 ${page.slide} / ${slideCount(cw)} 页${annotated ? ' · 已批注' : ''} · ${actionLabel}`;
      slider.setAttribute('aria-valuetext', `第 ${page.slide} 页${annotated ? '，已批注' : ''}`);
      preview.replaceChildren(); render();
    }
    let dragPointer = null;
    function setFromPointer(event) {
      const rect = layoutRect(slider);
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (layoutPoint(event).x - rect.left) / rect.width));
      const value = Math.round(ratio * (pages.length - 1));
      if (String(value) === slider.value) return;
      slider.value = String(value);
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }
    slider.addEventListener('pointerdown', event => {
      if (event.isPrimary === false || event.button !== 0 || dragPointer !== null) return;
      dragPointer = event.pointerId;
      try { slider.setPointerCapture(event.pointerId); } catch { /* Safari range controls may not expose capture. */ }
      event.preventDefault();
      setFromPointer(event);
    });
    slider.addEventListener('pointermove', event => {
      if (dragPointer !== event.pointerId) return;
      event.preventDefault();
      setFromPointer(event);
    });
    const finishDrag = event => {
      if (dragPointer !== event.pointerId) return;
      if (event.type === 'pointerup') setFromPointer(event);
      dragPointer = null;
      try { slider.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
      if (event.type === 'pointerup') commit();
    };
    slider.addEventListener('pointerup', finishDrag);
    // iOS Safari may cancel a native range gesture; keep the picker open.
    slider.addEventListener('pointercancel', finishDrag);
    slider.addEventListener('lostpointercapture', () => { dragPointer = null; });
    // Prevent WebKit's native range gesture from competing with our pointer
    // handling, including when the app is virtually rotated inside WeChat.
    slider.addEventListener('touchstart', event => event.preventDefault(), { passive: false });
    slider.addEventListener('input', refresh);
    function commit() {
      if (closed) return;
      const page = pages[Number(slider.value)]; close();
      const current = getCourseware();
      const sameCourseware = current === cw || Boolean(current?.url && cw?.url && current.url === cw.url);
      if (isConnected() && sameCourseware && getPdf() === pdf) onSelect(page.first);
    }
    slider.addEventListener('change', () => { if (dragPointer === null) commit(); });
    cancel.onclick = close; modal.onclick = event => { if (event.target === modal) close(); };
    document.addEventListener('keydown', keydown, true); closeCurrent = close;
    slider.focus(); refresh();
  }
  return { open, close: () => closeCurrent?.() };
}
