// 登录后主界面的横向分页与底部胶囊切换。
// 滑动交给浏览器原生横向滚动和 scroll-snap（保留 iOS 惯性与垂直列表滚动），
// 这里只同步标签状态、胶囊指示条和未选中面板的可聚焦性。

const TAB_NAMES = ['prepare', 'class', 'settings'];
const DEFAULT_TAB = 'class';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function createHomeNavigation(root, { onChange } = {}) {
  const pager = root.querySelector('.home-pager');
  const capsule = root.querySelector('.home-capsule');
  if (!pager || !capsule) throw new Error('主界面缺少分页面板或底部切换栏');

  const tabs = TAB_NAMES.map((name) => capsule.querySelector(`[data-home-tab="${name}"]`));
  const panes = TAB_NAMES.map((name) => root.querySelector(`[data-home-pane="${name}"]`));
  if (tabs.some((tab) => !tab) || panes.some((pane) => !pane)) throw new Error('主界面面板不完整');

  const supportsInert = 'inert' in HTMLElement.prototype;
  let activeIndex = TAB_NAMES.indexOf(DEFAULT_TAB);
  let programmatic = false;
  let touching = false;
  let settleTimer = 0;
  let frame = 0;

  function paintIndicator(progress = readProgress()) {
    capsule.style.setProperty('--home-progress', String(Math.round(progress * 1000) / 1000));
  }

  function readProgress() {
    const width = pager.clientWidth;
    if (!width) return activeIndex;
    return clamp(pager.scrollLeft / width, 0, TAB_NAMES.length - 1);
  }

  function commit(index, { source = 'tab', notify = true } = {}) {
    const next = clamp(index, 0, TAB_NAMES.length - 1);
    const changed = next !== activeIndex;
    activeIndex = next;

    tabs.forEach((tab, i) => {
      const selected = i === next;
      tab.classList.toggle('is-active', selected);
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    panes.forEach((pane, i) => {
      const inactive = i !== next;
      pane.classList.toggle('is-active', !inactive);
      pane.setAttribute('aria-hidden', String(inactive));
      pane.inert = inactive;
      pane.toggleAttribute('inert', inactive);
    });

    if (changed) {
      // 滑动切页时收起输入框键盘；焦点若仍在旧面板里，直接失焦，
      // 避免键盘或读屏停留在已经不可交互的面板上。
      const focused = document.activeElement;
      if (focused && focused !== document.body &&
          panes.some((pane, i) => i !== next && pane.contains(focused))) {
        focused.blur?.();
      }
      if (notify) onChange?.(TAB_NAMES[next], { source });
    }
  }

  function finishSettle() {
    if (touching) return;
    const width = pager.clientWidth;
    if (!width) return;
    const value = readProgress();
    paintIndicator(value);
    const nearest = clamp(Math.round(value), 0, TAB_NAMES.length - 1);
    if (!programmatic && Math.abs(pager.scrollLeft - nearest * width) > 1) {
      pager.scrollLeft = nearest * width;
    }
    programmatic = false;
    commit(nearest, { source: 'swipe' });
  }

  function scheduleSettle(delay = 140) {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(finishSettle, delay);
  }

  function onScroll() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!pager.clientWidth) return;
      paintIndicator();
      if (!touching) scheduleSettle();
    });
  }

  function select(value, { animate = true, focus = false } = {}) {
    const index = typeof value === 'number' ? value : TAB_NAMES.indexOf(value);
    if (!Number.isInteger(index) || index < 0 || index >= TAB_NAMES.length) return false;

    clearTimeout(settleTimer);
    touching = false;
    programmatic = false;
    const width = pager.clientWidth;
    const target = index * width;

    if (!width || !animate || Math.abs(pager.scrollLeft - target) < 1) {
      if (width) pager.scrollLeft = target;
      paintIndicator(index);
      commit(index, { source: 'tab' });
    } else {
      let animated = typeof pager.scrollTo === 'function';
      if (animated) {
        try {
          pager.scrollTo({ left: target, behavior: 'smooth' });
        } catch {
          animated = false;
        }
      }
      if (!animated) {
        pager.scrollLeft = target;
        paintIndicator(index);
      }
      programmatic = animated;
      commit(index, { source: 'tab' });
    }

    if (focus) tabs[index].focus({ preventScroll: true });
    return true;
  }

  function sync() {
    clearTimeout(settleTimer);
    touching = false;
    programmatic = false;
    const width = pager.clientWidth;
    if (width) pager.scrollLeft = activeIndex * width;
    paintIndicator(activeIndex);
    commit(activeIndex, { notify: false });
  }

  function current() {
    return TAB_NAMES[activeIndex];
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => select(index, { animate: true }));
    tab.addEventListener('keydown', (event) => {
      let next = null;
      if (event.key === 'ArrowRight') next = (index + 1) % TAB_NAMES.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + TAB_NAMES.length) % TAB_NAMES.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = TAB_NAMES.length - 1;
      if (next === null) return;
      event.preventDefault();
      select(next, { animate: true, focus: true });
    });
  });

  pager.addEventListener('scroll', onScroll, { passive: true });
  pager.addEventListener('touchstart', () => {
    touching = true;
    programmatic = false;
    clearTimeout(settleTimer);
  }, { passive: true });
  const releaseTouch = () => {
    touching = false;
    scheduleSettle();
  };
  pager.addEventListener('touchend', releaseTouch, { passive: true });
  pager.addEventListener('touchcancel', releaseTouch, { passive: true });
  pager.addEventListener('wheel', () => {
    programmatic = false;
    touching = false;
    scheduleSettle(180);
  }, { passive: true });

  // 旧系统没有 inert 时，键盘/Tab 仍可能把焦点送进侧边面板，这里兜底拉回当前标签。
  pager.addEventListener('focusin', (event) => {
    if (supportsInert) return;
    const pane = event.target.closest?.('[data-home-pane]');
    if (pane && panes.indexOf(pane) !== activeIndex) {
      tabs[activeIndex].focus({ preventScroll: true });
    }
  });

  // 旋转、切横竖屏或布局变化后，按当前标签重新对齐。宽度取自分页容器本身，
  // 虚拟旋转（orientationRoot 整体旋转）时同样成立。
  const resync = () => {
    if (!pager.clientWidth) return;
    clearTimeout(settleTimer);
    programmatic = false;
    touching = false;
    pager.scrollLeft = activeIndex * pager.clientWidth;
    paintIndicator(activeIndex);
  };
  if ('ResizeObserver' in window) {
    let resizeFrame = 0;
    new ResizeObserver(() => {
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        resync();
      });
    }).observe(pager);
  } else {
    window.addEventListener('resize', resync);
  }
  window.addEventListener('appdisplaychange', () => requestAnimationFrame(resync));

  panes.forEach((pane) => pane.classList.remove('is-active'));
  commit(activeIndex, { notify: false });
  paintIndicator(activeIndex);

  return {
    select,
    sync,
    current,
    get index() { return activeIndex; }
  };
}
