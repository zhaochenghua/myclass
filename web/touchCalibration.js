/* Local input is corrected before existing viewport/content transforms. Remote ink
   already uses content coordinates and must never pass through this module. */
(function () {
  'use strict';
  const math = TouchCalibrationMath;
  const storageKey = 'myclass.touchCalibration.v1';
  const byId = id => document.getElementById(id);
  const overlay = byId('touchCalibrationOverlay');
  const surface = byId('touchCalibrationSurface');
  const target = byId('touchCalibrationTarget');
  const message = byId('touchCalibrationMessage');
  const status = byId('touchCalibrationStatus');
  const saveButton = byId('touchCalibrationSave');
  const startButton = byId('touchCalibrationStart');
  const resetButton = byId('touchCalibrationReset');
  const canvas = byId('touchCalibrationPreview');
  const choiceDialog = byId('touchCalibrationChoice');
  const keepOffsetButton = byId('touchCalibrationKeepOffset');
  const disableOffsetButton = byId('touchCalibrationDisableOffset');
  // A classroom choice lasts for this page only; never overwrite the saved profile.
  let offsetChoice = '';
  const correctedEvents = new WeakSet();
  const toolbarPointers = new Map();
  const choicePointers = new Map();
  let choiceClick = null;
  // 转发过一次点按后，浏览器随后还会派发一次"原生 click"（落在原始坐标那道控件上）。
  // 以前用 pointerId 精确匹配来吞掉它，但 click 在部分浏览器里不是 PointerEvent（没有
  // pointerId），而且连续快速点按时上一拍的 click 可能晚于下一拍的 pointerdown 到达，
  // 于是原生 click 漏出去：既触发了旁边按钮的动作，又把刚打开的菜单关掉。
  // 现在改成"转发一次 → 期待吞掉一次 click"的计数，并加 700ms 兜底清零。
  let pendingClickSuppress = 0;
  let clickSuppressTimer = 0;
  function expectClickSuppression() {
    pendingClickSuppress = Math.min(2, pendingClickSuppress + 1);
    clearTimeout(clickSuppressTimer);
    clickSuppressTimer = setTimeout(() => { pendingClickSuppress = 0; }, 700);
  }
  // 校准要覆盖整个界面：除了原生表单控件（<select>/<input> 必须由浏览器自己派发才有效）
  // 和校准面板本身，其余按钮、菜单、弹窗、画布一律按校准点命中。
  // 画布事件用 correctedEvents 标记，转发过去不会被二次校准。
  // 工具栏内的控件始终走转发路径（历史行为），其余界面只在位置确有偏差时接管。
  const toolbarSelector = '#annotationToolbar, .blackboard-toolbar';
  const nativeSelector = 'input, select, textarea, option';
  const calibrationSurface = '#touchCalibrationOverlay, #touchCalibrationChoice';
  let context = { token: null, classId: '', name: '' };
  let classHasCalibration = false;
  let generation = 0, profile = null, revision = 0, loading = false, saving = false, loadError = false;
  let candidate = null, samples = [], phase = 'idle', capture = null, previous = null, measured = null;
  const viewport = () => ({ width: innerWidth, height: innerHeight, fullscreen: !!document.fullscreenElement });
  const matches = p => p && p.width === innerWidth && p.height === innerHeight && p.fullscreen === !!document.fullscreenElement;
  function readLocal() {
    try { const p = JSON.parse(localStorage.getItem(storageKey)); return math.validateProfile(p) ? p : null; } catch { return null; }
  }
  function renderStatus() {
    const scope = context.classId ? `班级「${context.name}」· 服务器保存` : '未选择班级 · 仅保存到此浏览器';
    const state = offsetChoice === 'disable' ? '本次使用已停用偏移，已保存的校准不变' : loadError ? '加载失败，暂用本机校准数据' : loading ? '正在加载' : profile ? (matches(profile) ? '校准已启用' : '校准已启用（显示尺寸或全屏状态与校准时不同，建议重新校准）') : '尚未校准';
    status.textContent = `${scope}；${state}`;
    byId('touchCalibrationButton').title = status.textContent;
    startButton.disabled = resetButton.disabled = loading || saving;
    saveButton.disabled = loading || saving || !candidate;
  }
  function clearPreview() { canvas.width = innerWidth; canvas.height = innerHeight; previous = null; }
  function idle(text = '建议先进入全屏。请用上课时的触控笔或手指校准，完成后试写并保存。') {
    toolbarPointers.clear();
    choicePointers.clear();
    phase = 'idle'; candidate = null; capture = null; samples = [];
    target.hidden = true; saveButton.hidden = true; startButton.hidden = false;
    resetButton.hidden = false; message.textContent = text; clearPreview(); renderStatus();
  }
  async function request(snapshot, method = 'GET', body) {
    const response = await fetch(`./api/classes/${encodeURIComponent(snapshot.classId)}/touch-calibration`, {
      method, cache: 'no-store', headers: { Authorization: `Bearer ${snapshot.token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '校准数据加载失败');
    return data;
  }
  async function load() {
    const current = ++generation;
    // 服务器拿不到时继续沿用本机已知的校准：宁可数据旧一点，也不能让校准悄悄失效
    // （以前这里先把 profile 清成 null，选班级时只要接口稍慢或失败，工具栏立刻又点不中）
    const fallback = profile || readLocal();
    revision = 0; loading = !!context.classId; loadError = false; renderStatus();
    try {
      if (context.classId) {
        const data = await request({ ...context });
        if (current !== generation) return;
        classHasCalibration = math.validateProfile(data.profile);
        profile = classHasCalibration ? data.profile : fallback; revision = data.revision;
      } else profile = readLocal();
    } catch (error) {
      if (current !== generation) return;
      loadError = true;
      profile = fallback;
      message.textContent = `${error.message}。暂时沿用本机已有的校准数据。`;
      return;
    } finally {
      if (current === generation) { loading = false; renderStatus(); }
    }
    if (current === generation) renderStatus();
  }
  function setContext(next) {
    if (next.token === context.token && next.classId === context.classId) return;
    if (choiceDialog.open) choiceDialog.close();
    context = next; classHasCalibration = false; saving = false; idle('班级或教师已切换，请重新开始校准。');
    void load();
  }
  // 只要当前有校准数据就应用（矩阵是按 0..1 归一化拟合的，分辨率/全屏状态变了也按比例生效）。
  // 以前这里要求"显示尺寸、全屏状态与校准时完全一致"才生效，老师一进全屏或换个模式
  // 校准就悄悄失效，工具栏自然又点不到了。
  function correctedPoint(event, selected = offsetChoice === 'disable' ? null : profile) {
    if (!selected) return { x: event.clientX, y: event.clientY };
    const p = math.apply(selected.matrix, { x: event.clientX / innerWidth, y: event.clientY / innerHeight });
    return { x: p.x * innerWidth, y: p.y * innerHeight };
  }
  function eventFor(event) {
    if (correctedEvents.has(event)) return event;
    const p = correctedPoint(event);
    // Proxy native methods back to their original Event receiver.
    const corrected = new Proxy(event, { get(object, key) {
      if (key === 'clientX') return p.x;
      if (key === 'clientY') return p.y;
      // Coalesced samples are native events too; apply the same calibration once.
      if (key === 'getCoalescedEvents' && typeof object.getCoalescedEvents === 'function') {
        return () => object.getCoalescedEvents().map(eventFor);
      }
      const value = Reflect.get(object, key, object);
      return typeof value === 'function' ? value.bind(object) : value;
    } });
    correctedEvents.add(corrected);
    return corrected;
  }
  const controlFor = element => element?.closest('button, a, input, select, [role="button"]');
  const rewritable = element => !!element && !element.closest(nativeSelector) && !element.closest(calibrationSurface);
  const sameTarget = (a, b) => !!a && !!b && (a === b || a.contains(b) || b.contains(a));
  function choiceControlFor(event) {
    // Stop always uses native coordinates, even if calibration would hit Keep.
    if (disableOffsetButton.contains(document.elementFromPoint(event.clientX, event.clientY))) return disableOffsetButton;
    const p = correctedPoint(event, profile);
    return keepOffsetButton.contains(document.elementFromPoint(p.x, p.y)) ? keepOffsetButton : null;
  }
  function routeChoiceEvent(event) {
    // Preserve keyboard activation. Pointer clicks are delivered once on pointerup.
    if (event.type === 'click' && event.detail === 0) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.type === 'click') return;
    if (event.type === 'pointerdown') {
      if (event.button === 0 && event.isPrimary) {
        choicePointers.set(event.pointerId, { control: choiceControlFor(event), x: event.clientX, y: event.clientY, moved: false });
      }
      return;
    }
    const gesture = choicePointers.get(event.pointerId);
    if (!gesture) return;
    // Infrared touch frames and pens can jitter inside the button. Match the
    // toolbar's 32px tap tolerance, still requiring the same hit on release.
    gesture.moved ||= Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 32;
    if (event.type === 'pointerup' || event.type === 'pointercancel') {
      choicePointers.delete(event.pointerId);
      if (event.type === 'pointerup' && !gesture.moved && gesture.control && gesture.control === choiceControlFor(event)) {
        gesture.control.click();
      }
      // A jittery touch may produce no native click at all. Suppress only this
      // release's follow-up, never the user's next toolbar tap after choosing.
      choiceClick = event.type === 'pointerup' ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
    }
  }
  function showChoice() {
    choicePointers.clear();
    choiceDialog.showModal();
    // Separate the buttons across the smaller offset axis, so a calibrated Keep
    // tap is less likely to land on the native Stop button.
    const rect = keepOffsetButton.getBoundingClientRect();
    const raw = { clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 };
    const p = correctedPoint(raw, profile);
    choiceDialog.querySelector('.touch-calibration-actions').style.flexDirection =
      Math.abs(p.x - raw.clientX) > Math.abs(p.y - raw.clientY) ? 'column' : 'row';
  }
  function routeToolbarEvent(event) {
    if (correctedEvents.has(event) || !event.isTrusted) return;
    if (event.type === 'pointerdown') choiceClick = null;
    if (event.type === 'click' && event.detail !== 0 && choiceClick) {
      const previousClick = choiceClick;
      choiceClick = null;
      if (event.timeStamp - previousClick.at < 700 &&
          Math.hypot(event.clientX - previousClick.x, event.clientY - previousClick.y) <= 32) {
        event.preventDefault(); event.stopImmediatePropagation(); return;
      }
    }
    if (choiceDialog.open) { routeChoiceEvent(event); return; }
    // Activation is delivered on pointerup even when the raw hit is disabled.
    // Swallow its native follow-up click, including after a view/fullscreen change.
    if (event.type === 'click') {
      if (event.detail !== 0 && pendingClickSuppress > 0) {
        pendingClickSuppress -= 1;
        event.preventDefault(); event.stopImmediatePropagation();
      }
      return;
    }
    if (!overlay.hidden || choiceDialog.open || !profile || offsetChoice === 'disable') return;
    const p = correctedPoint(event);
    const hit = document.elementFromPoint(
      Math.min(innerWidth - 1, Math.max(0, p.x)),
      Math.min(innerHeight - 1, Math.max(0, p.y))
    );
    let gesture = toolbarPointers.get(event.pointerId);
    if (event.type === 'pointerdown') {
      toolbarPointers.delete(event.pointerId);
      // Touch browsers may adjust event.target to a nearby button even when the
      // reported coordinates are outside it. Use the same geometric hit test at
      // both ends of the gesture, otherwise neither the prompt nor tool fires.
      const rawControl = controlFor(document.elementFromPoint(event.clientX, event.clientY));
      if (!offsetChoice && (!context.classId || classHasCalibration) &&
          event.button === 0 && event.isPrimary && rawControl?.closest(toolbarSelector) &&
          !rawControl.closest(':disabled') && rawControl !== controlFor(hit) &&
          Math.hypot(p.x - event.clientX, p.y - event.clientY) > 1) {
        // Both interpretations are plausible: ask before activating either button.
        gesture = { choice: true, control: rawControl, x: event.clientX, y: event.clientY, moved: false };
        toolbarPointers.set(event.pointerId, gesture);
      } else {
        // 工具栏内保持原来的处理方式（菜单显隐逻辑依赖这次转发）；
        // 工具栏以外只有校准点确实换了控件才接管，避免影响滚动和画布拖动。
        const same = sameTarget(hit, event.target);
        if (same && !(hit && hit.closest(toolbarSelector))) return;
        if (!rewritable(hit) || !rewritable(event.target)) return;
        gesture = { target: hit, control: controlFor(hit) };
        toolbarPointers.set(event.pointerId, gesture);
      }
    } else if (!gesture) return;
    // Stop the raw hit (which may be a neighbouring button or the ink canvas)
    // before delivering one corrected event. Keep drags on their initial target.
    event.preventDefault();
    event.stopImmediatePropagation();
    const finished = event.type === 'pointerup' || event.type === 'pointercancel';
    if (finished) {
      toolbarPointers.delete(event.pointerId);
      // 这一次点按我们已经转发过了：原生 click 必须吞掉，否则会落到原始坐标的邻居控件上
      expectClickSuppression();
    }
    if (gesture.choice) {
      gesture.moved ||= Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 12;
      if (event.type === 'pointerup' && !gesture.moved &&
          controlFor(document.elementFromPoint(event.clientX, event.clientY)) === gesture.control) {
        showChoice();
      }
      return;
    }
    if (!gesture.target) return;
    const init = {
      bubbles: true, cancelable: true, composed: true, view: window, detail: event.detail,
      clientX: p.x, clientY: p.y,
      screenX: event.screenX + p.x - event.clientX, screenY: event.screenY + p.y - event.clientY,
      button: event.button, buttons: event.buttons,
      ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey,
      pointerId: event.pointerId, pointerType: event.pointerType, isPrimary: event.isPrimary,
      width: event.width, height: event.height, pressure: event.pressure,
      tangentialPressure: event.tangentialPressure, tiltX: event.tiltX, tiltY: event.tiltY, twist: event.twist
    };
    const dispatch = (destination, type, detail = event.detail) => {
      const forwarded = new PointerEvent(type, { ...init, detail });
      correctedEvents.add(forwarded);
      destination.dispatchEvent(forwarded);
    };
    dispatch(gesture.target, event.type);
    if (event.type === 'pointerup' && event.button === 0 && event.isPrimary && gesture.control &&
        gesture.control === controlFor(hit) && !gesture.control.closest(':disabled')) {
      // 不要在这里 focus：脚本聚焦会让浏览器把 :focus-visible 判为真，
      // 于是每点一个按钮外面就套一圈主题色描边（老师会以为界面出问题了）。
      // click 本身不需要焦点，键盘用户走的是真实 click，不经过这条转发路径。
      dispatch(gesture.control, 'click', 1);
    }
  }
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'click']) {
    document.addEventListener(type, routeToolbarEvent, { capture: true, passive: false });
  }
  for (const [id, choice] of [['touchCalibrationKeepOffset', 'keep'], ['touchCalibrationDisableOffset', 'disable']]) {
    byId(id).addEventListener('click', () => {
      offsetChoice = choice;
      toolbarPointers.clear();
      choicePointers.clear();
      pendingClickSuppress = 0;
      clearTimeout(clickSuppressTimer);
      choiceDialog.close();
      renderStatus();
    });
  }
  function showTarget() {
    const p = math.targets[samples.length];
    target.style.left = `${p.x * 100}%`; target.style.top = `${p.y * 100}%`; target.hidden = false;
    target.textContent = `${samples.length + 1}`;
    message.textContent = `第 ${samples.length + 1} / 5 点：点击十字中心后抬起，请勿拖动。`;
  }
  byId('touchCalibrationButton').addEventListener('click', () => { overlay.hidden = false; idle(); void load(); });
  function close() { if (!saving) { overlay.hidden = true; idle(); } }
  byId('touchCalibrationClose').addEventListener('click', close);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  byId('touchCalibrationFullscreen').addEventListener('click', async () => {
    try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen(); }
    catch { message.textContent = '无法进入全屏，可按 F11 后重新开始校准。'; }
  });
  startButton.addEventListener('click', () => {
    idle(); measured = viewport(); phase = 'sample'; startButton.hidden = resetButton.hidden = true; showTarget();
  });
  surface.addEventListener('pointerdown', event => {
    if (event.button !== 0 || capture !== null || phase === 'idle') return;
    event.preventDefault(); surface.setPointerCapture(event.pointerId); capture = event.pointerId;
    if (phase === 'sample') previous = { x: event.clientX / innerWidth, y: event.clientY / innerHeight };
    else {
      previous = correctedPoint(event, candidate);
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fbbf24'; ctx.beginPath(); ctx.arc(previous.x, previous.y, 3, 0, Math.PI * 2); ctx.fill();
    }
  });
  surface.addEventListener('pointermove', event => {
    if (capture !== event.pointerId || phase !== 'preview') return;
    event.preventDefault(); const p = correctedPoint(event, candidate), ctx = canvas.getContext('2d');
    ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(previous.x, previous.y); ctx.lineTo(p.x, p.y); ctx.stroke(); previous = p;
  });
  function finish(event) {
    if (capture !== event.pointerId) return;
    capture = null;
    if (surface.hasPointerCapture(event.pointerId)) surface.releasePointerCapture(event.pointerId);
    if (phase !== 'sample' || event.type !== 'pointerup') { previous = null; return; }
    if (Math.hypot((event.clientX / innerWidth - previous.x) * innerWidth, (event.clientY / innerHeight - previous.y) * innerHeight) > 20) {
      message.textContent = '请轻点十字中心，不要拖动；当前点需要重试。'; return;
    }
    samples.push(previous); previous = null;
    if (samples.length < 5) { showTarget(); return; }
    try {
      candidate = math.fit(samples, measured); phase = 'preview'; target.hidden = true;
      startButton.hidden = saveButton.hidden = false; clearPreview(); renderStatus();
      message.textContent = '请在空白处试写，确认笔迹跟随触点后点“保存校准”；不准确可重新开始。';
    } catch (error) { idle(error.message); }
  }
  surface.addEventListener('pointerup', finish);
  surface.addEventListener('pointercancel', finish);
  surface.addEventListener('lostpointercapture', finish);
  async function persist(value) {
    const current = generation, snapshot = { ...context };
    saving = true; renderStatus(); byId('touchCalibrationClose').disabled = true;
    try {
      if (snapshot.classId) {
        const data = await request(snapshot, 'PUT', { profile: value, revision });
        if (current !== generation) return;
        revision = data.revision;
      } else if (value) localStorage.setItem(storageKey, JSON.stringify(value));
      else localStorage.removeItem(storageKey);
      if (current !== generation) return;
      offsetChoice = '';
      if (snapshot.classId) classHasCalibration = !!value;
      profile = value; idle(value ? snapshot.classId ? '校准已保存到班级，下次选择该班级自动启用。' : '校准已保存到此浏览器。' : '已恢复默认触屏坐标。');
    } catch (error) { if (current === generation) message.textContent = `${error.message}。未保存，请重试。`; }
    finally { if (current === generation) saving = false; byId('touchCalibrationClose').disabled = false; renderStatus(); }
  }
  saveButton.addEventListener('click', () => { if (candidate && !loading && !saving) void persist(candidate); });
  resetButton.addEventListener('click', () => {
    if (!loading && !saving && confirm('清除当前班级（未选班级时为本浏览器）的校准，恢复默认坐标？')) void persist(null);
  });
  function resized() {
    toolbarPointers.clear();
    choicePointers.clear();
    if (!overlay.hidden && phase !== 'idle') idle('显示尺寸已改变，请重新开始校准。');
    renderStatus();
  }
  window.addEventListener('resize', resized); document.addEventListener('fullscreenchange', resized);
  const home = byId('joinView');
  const teachingViews = ['videoView', 'blackboardOverlay', 'videoPlayerOverlay'].map(byId);
  function updateButtonVisibility() {
    byId('touchCalibrationButton').hidden = home.hidden || teachingViews.some(view => !view.hidden);
  }
  const visibilityObserver = new MutationObserver(updateButtonVisibility);
  [home, ...teachingViews].forEach(view => visibilityObserver.observe(view, { attributes: true, attributeFilter: ['hidden'] }));
  updateButtonVisibility();
  window.TouchCalibration = { setContext, eventFor };
  profile = readLocal(); renderStatus();
})();
