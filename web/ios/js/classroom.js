import { $, toast } from './util.js?v=20260919f';
import { openChenjiClassImporter } from './chenjiClassImporter.mjs?v=20261223-cjclass1';

export function createClassroom(state, { onChange, getRecommendedClass } = {}) {
  let classes = [], selected = { classId: '', mode: 'name', count: 50, confirmed: false };
  let room = null, generation = 0, selectionRequest = null, rollRequest = null, viewerOnline = true;
  let selectionTimer, rollTimer, openGeneration = 0;
  let loading = false, loadFailed = false, previousFocus = null;
  let recommended = null, pendingAutoInfo = null;
  const dialog = $('classroomDialog');
  const id = () => `phone-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const send = payload => state.joined && state.signaling?.joined && viewerOnline && state.signaling.send(payload);
  const notifyChange = previous => {
    if (selected.classId === previous.classId && selected.confirmed === previous.confirmed) return;
    try { onChange?.(selected.classId); } catch { /* never block the classroom UI */ }
  };
  const render = () => {
    const item = classes.find(item => item.id === selected.classId);
    $('menuClassroom').textContent = item ? `班级：${item.name} · ${selected.mode === 'name' ? '抽姓名' : '抽学号'}` : '班级 / 抽取设置';
    const draft = classes.find(item => item.id === $('classroomClass').value);
    const busy = loading || !!selectionRequest;
    $('classroomModeGroup').hidden = !draft;
    $('classroomCountGroup').hidden = !!draft;
    $('classroomCountValue').textContent = `${$('classroomCount').value} 人`;
    $('classroomCurrent').textContent = selected.confirmed ? `当前：${item?.name || '未指定班级'}` : '本节课尚未选择班级';
    $('classroomSelection').textContent = draft ? `已选：${draft.name} · ${draft.students.length} 人` : '暂不选择班级，仍可正常上课';
    $('classroomSettingsSummary').textContent = draft ? ($('classroomMode').value === 'name' ? '显示姓名' : '显示学号') : `按学号 · ${$('classroomCount').value} 人`;
    $('classroomApply').textContent = selectionRequest ? '正在确认…' : draft ? '确认班级' : '不选班级，继续';
    $('classroomApply').disabled = busy || loadFailed || !!(draft && !draft.students.length);
    $('classroomRetry').disabled = busy;
    const importBtn = $('classroomImportChenji');
    if (importBtn) {
      importBtn.hidden = !!state.temporary;
      importBtn.disabled = busy;
    }
    for (const field of ['classroomClass', 'classroomMode', 'classroomCount', 'classroomMinus', 'classroomPlus', 'classroomSearch']) $(field).disabled = busy || loadFailed;
    for (const button of ['classroomClose', 'classroomCancel']) $(button).disabled = !!selectionRequest;
    $('classroomChoices').querySelectorAll('input').forEach(input => {
      input.checked = input.value === $('classroomClass').value;
      input.disabled = busy || loadFailed || input.dataset.empty === 'true';
      input.closest('label').classList.toggle('is-selected', input.checked);
    });
    dialog.querySelector('[role="dialog"]').setAttribute('aria-busy', String(busy));
  };
  function show(trigger) {
    if (dialog.hidden) { previousFocus = trigger || document.activeElement; dialog.hidden = false; $('classroomClose').focus({ preventScroll: true }); }
  }
  function close() {
    if (selectionRequest) return;
    openGeneration++; loading = false;
    dialog.hidden = true;
    if (previousFocus?.isConnected && previousFocus.getClientRects().length) previousFocus.focus({ preventScroll: true });
  }
  function renderChoices() {
    const query = $('classroomSearch').value.trim().toLocaleLowerCase();
    const matching = classes.filter(item => item.name.toLocaleLowerCase().includes(query));
    $('classroomChoices').replaceChildren();
    function choice(value, title, description, unavailable = false) {
      const label = document.createElement('label'); label.className = 'lesson-class-choice';
      label.classList.toggle('is-unavailable', unavailable);
      const radio = document.createElement('input'); radio.type = 'radio'; radio.name = 'lessonClass'; radio.value = value;
      radio.dataset.empty = String(unavailable);
      const text = document.createElement('span'), name = document.createElement('strong'), detail = document.createElement('small');
      name.textContent = title; detail.textContent = description; text.append(name, detail); label.append(radio, text);
      if (selected.confirmed && value === selected.classId) {
        const badge = document.createElement('em'); badge.textContent = value ? '当前班级' : '当前设置'; label.append(badge);
      } else if (value && recommended?.classId === value) {
        const badge = document.createElement('em'); badge.textContent = recommended.isCurrent ? '课表当前' : '课表下节'; label.append(badge);
      }
      $('classroomChoices').append(label);
    }
    for (const item of matching) choice(item.id, item.name, item.students.length ? `${item.students.length} 人 · 已有学生名单` : '暂无学生，请先在后台管理录入名单', !item.students.length);
    choice('', '暂不选择班级', '直接上课，抽学生时按人数抽学号');
    $('classroomEmpty').hidden = !!classes.length && !!matching.length;
    $('classroomEmpty').textContent = !classes.length
      ? state.temporary ? '临时使用暂无班级，可直接继续上课。登录正式账号后可使用已保存的班级名单。' : '还没有任教班级。可先直接上课，之后在“用户管理 → 后台管理 → 任教班级”中添加班级和学生。'
      : '没有找到这个班级，请换个名称搜索。';
    render();
  }
  async function open(automatic = false, trigger = null, preferClassId = '') {
    if (selectionRequest) return;
    if (automatic && !dialog.hidden) return;
    const token = state.token, code = state.roomCode, current = generation;
    if (!token || !state.joined) return;
    const attempt = ++openGeneration;
    loading = true; loadFailed = false;
    if (!automatic) { show(trigger); $('classroomError').textContent = '正在加载班级…'; }
    render();
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      let response;
      try { response = await fetch(`${state.apiBase}/classes`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: controller.signal }); }
      finally { clearTimeout(timeout); }
      if (!response.ok) throw new Error(response.status === 401 ? '登录已过期，请重新登录' : '班级加载失败，请重试');
      const data = await response.json();
      if (attempt !== openGeneration || current !== generation || token !== state.token || code !== state.roomCode || !state.joined) return;
      classes = data.items;
      loading = false;
      if (automatic && (!classes.length || selected.confirmed)) { render(); return; }
      recommended = typeof getRecommendedClass === 'function'
        ? await Promise.resolve(getRecommendedClass(classes)).catch(() => null)
        : null;
      if (attempt !== openGeneration || current !== generation || token !== state.token || code !== state.roomCode || !state.joined) return;
      if (automatic && selected.confirmed) { render(); return; }

      $('classroomClass').replaceChildren(new Option('不选择班级（按人数抽学号）', ''),
        ...classes.map(item => new Option(`${item.name}（${item.students.length} 人）`, item.id)));

      // 上课连接时若检测到课表已设置当前/下节课班级（且有名单），直接自动选好并同步大屏，免去弹窗再选
      if (automatic && !preferClassId && !selected.confirmed && recommended?.classId && recommended.hasStudents) {
        $('classroomClass').value = recommended.classId;
        $('classroomMode').value = selected.mode;
        $('classroomCount').value = selected.count;
        if (apply({ classId: recommended.classId, mode: selected.mode, count: selected.count }, { autoInfo: recommended })) {
          return;
        }
      }

      const targetId = preferClassId && classes.some(item => item.id === preferClassId)
        ? preferClassId
        : (classes.some(item => item.id === selected.classId)
          ? selected.classId
          : (recommended?.classId && recommended.hasStudents ? recommended.classId : ''));
      $('classroomClass').value = targetId;
      $('classroomMode').value = selected.mode;
      $('classroomCount').value = selected.count;
      $('classroomSearch').value = '';
      $('classroomSearchGroup').hidden = classes.length < 6;
      $('classroomSettings').open = false;
      $('classroomError').textContent = '';
      show();
      renderChoices();
    } catch (error) {
      if (attempt !== openGeneration || current !== generation) return;
      loading = false; loadFailed = true; render();
      if (automatic) toast('班级加载失败，请点击班级设置重试', { warn: true });
      else $('classroomError').textContent = error.name === 'AbortError' ? '网络超时，请检查网络后点击“刷新”重试' : error.message;
    }
  }
  function apply(value = null, { autoInfo = null } = {}) {
    if (selectionRequest || (!value && (loading || loadFailed))) return false;
    const next = value || { classId: $('classroomClass').value, mode: $('classroomMode').value, count: Number($('classroomCount').value) };
    if (!next.classId) next.mode = 'number';
    const item = classes.find(item => item.id === next.classId);
    if (item && !item.students.length) { $('classroomError').textContent = '此班级没有学生，请先在管理页面录入名单'; return false; }
    const requestId = id();
    if (!send({ type: 'student.selection.set', requestId, ...next })) {
      if (!autoInfo) toast('请等待大屏连接恢复后重试', { warn: true });
      return false;
    }
    selectionRequest = requestId;
    pendingAutoInfo = autoInfo;
    render();
    $('classroomError').textContent = '正在同步…';
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => {
      const wasAuto = Boolean(pendingAutoInfo);
      selectionRequest = null; pendingAutoInfo = null; render();
      $('classroomError').textContent = '大屏未确认，请刷新大屏后重试';
      if (wasAuto) { show(); renderChoices(); }
      toast('大屏未确认班级设置', { warn: true });
    }, 8000);
    return true;
  }
  function receive(message) {
    if (!state.joined || (message.requestId && message.requestId !== selectionRequest) || (selectionRequest && !message.requestId)) return;
    const pending = !!selectionRequest;
    const autoInfo = pendingAutoInfo;
    const previous = { classId: selected.classId, confirmed: selected.confirmed };
    clearTimeout(selectionTimer); selectionRequest = null; pendingAutoInfo = null; render();
    if (message.error) {
      $('classroomError').textContent = message.error;
      if (autoInfo) { show(); renderChoices(); }
      toast(message.error, { warn: true });
      return;
    }
    selected = { classId: message.classId, mode: message.mode, count: message.count, confirmed: message.confirmed };
    render();
    notifyChange(previous);
    if (pending) {
      close();
      if (autoInfo) toast(`已按课表自动选定：${autoInfo.className}（${autoInfo.reason}）`, { duration: 3600 });
      else toast('班级与抽取设置已同步到大屏');
    }
  }
  function draw() {
    if (!['Live', 'MediaCast', 'CoursewarePlay'].includes(state.screen)) return;
    if (rollRequest || selectionRequest) return toast('正在处理，请稍候');
    const requestId = id();
    if (!send({ type: 'student.roll', requestId })) return toast('请等待大屏连接恢复后重试', { warn: true });
    rollRequest = requestId;
    document.querySelectorAll('[data-student-roll]').forEach(button => { button.disabled = true; });
    rollTimer = setTimeout(() => finishRoll('大屏未返回结果，请查看大屏后再试'), 10000);
  }
  function finishRoll(message) {
    clearTimeout(rollTimer); rollRequest = null;
    document.querySelectorAll('[data-student-roll]').forEach(button => { button.disabled = false; });
    if (message) toast(message, { duration: 4000 });
  }
  function reset() {
    generation++; openGeneration++; room = null; classes = []; selectionRequest = null;
    recommended = null; pendingAutoInfo = null;
    loading = false; loadFailed = false;
    $('classroomChoices').replaceChildren();
    $('classroomClass').replaceChildren(new Option('暂不选择班级', ''));
    $('classroomSearch').value = '';
    $('classroomEmpty').hidden = true;
    $('classroomError').textContent = '';
    const previous = { classId: selected.classId, confirmed: selected.confirmed };
    selected = { classId: '', mode: 'name', count: 50, confirmed: false };
    clearTimeout(selectionTimer); finishRoll(); dialog.hidden = true; render();
    notifyChange(previous);
  }
  function sync() {
    if (selected.confirmed) apply({ classId: selected.classId, mode: selected.mode, count: selected.count });
    else send({ type: 'student.selection.get', requestId: '' });
  }
  document.querySelectorAll('[data-classroom-settings]').forEach(button => button.addEventListener('click', event => open(false, event.currentTarget)));
  document.querySelectorAll('[data-student-roll]').forEach(button => button.addEventListener('click', draw));
  $('classroomClass').addEventListener('change', render);
  $('classroomMode').addEventListener('change', render);
  $('classroomChoices').addEventListener('change', event => {
    if (event.target.name !== 'lessonClass') return;
    $('classroomClass').value = event.target.value;
    $('classroomError').textContent = '';
    render();
  });
  $('classroomSearch').addEventListener('input', renderChoices);
  $('classroomCount').addEventListener('input', render);
  for (const [button, delta] of [['classroomMinus', -1], ['classroomPlus', 1]]) $(button).addEventListener('click', () => {
    $('classroomCount').value = Math.max(1, Math.min(80, Number($('classroomCount').value) + delta)); render();
  });
  $('classroomApply').addEventListener('click', () => apply());
  $('classroomCancel').addEventListener('click', close);
  $('classroomClose').addEventListener('click', close);
  dialog.addEventListener('click', event => { if (event.target === dialog) close(); });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    if (event.key === 'Tab') {
      const focusable = [...dialog.querySelectorAll('button,input,select,summary')].filter(element => !element.disabled && element.getClientRects().length);
      const first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  });
  $('classroomRetry').addEventListener('click', () => open());
  $('classroomImportChenji')?.addEventListener('click', async () => {
    if (loading || selectionRequest || !state.token || state.temporary) return;
    const result = await openChenjiClassImporter({
      apiBase: state.apiBase,
      token: state.token,
      existingClasses: classes,
      ownerKey: state.user?.id || state.user?.username || state.token,
      theme: 'dark'
    });
    if (!result?.item) return;
    toast(result.updated
      ? `已更新班级「${result.item.name}」（${result.studentCount} 人）`
      : `已导入班级「${result.item.name}」（${result.studentCount} 人）`);
    await open(false, null, result.item.id);
  });
  return {
    reset, receive,
    currentClassId() { return selected.confirmed ? (selected.classId || '') : ''; },
    currentClassName() {
      return selected.confirmed ? (classes.find(item => item.id === selected.classId)?.name || '') : '';
    },
    joined() { if (room !== state.roomCode) { reset(); room = state.roomCode; open(true); } sync(); },
    viewer(online) { const restored = !viewerOnline && online; viewerOnline = online; if (restored && state.signaling?.joined) sync(); },
    result(message) {
      if (message.requestId !== rollRequest) return;
      if (message.status === 'started') return;
      finishRoll(message.message);
      if (message.status === 'needs-setup') open();
    }
  };
}
