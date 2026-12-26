import {
  loadChenjiExams,
  loadChenjiClasses,
  loadChenjiSubjectiveAnswers,
  fetchChenjiAnswerImageCanvas
} from './chenji.mjs?v=20261226-cjfix1';
import { openImageCropper } from './imageCropper.mjs?v=20261222-prep3';

const CACHE_TTL_MS = 15 * 60 * 1000;
const INCLUDE_NAME_PREF_KEY = 'myclass.chenji.answerIncludeName';

function loadIncludeNamePref() {
  try {
    return window.localStorage?.getItem(INCLUDE_NAME_PREF_KEY) === '1';
  } catch {
    return false;
  }
}

function saveIncludeNamePref(enabled) {
  try {
    window.localStorage?.setItem(INCLUDE_NAME_PREF_KEY, enabled ? '1' : '0');
  } catch { /* ignore private mode */ }
}

function stampStudentNameOnCanvas(sourceCanvas, studentName) {
  const label = String(studentName || '').trim();
  if (!sourceCanvas || !label) return sourceCanvas;
  const srcW = Math.max(1, sourceCanvas.width || sourceCanvas.naturalWidth || 1);
  const srcH = Math.max(1, sourceCanvas.height || sourceCanvas.naturalHeight || 1);
  let fontSize = Math.round(Math.max(18, Math.min(64, srcW * 0.032)));
  const padX = Math.round(Math.max(14, fontSize * 0.65));
  const dotR = Math.max(4, Math.round(fontSize * 0.16));
  const dotGap = Math.round(fontSize * 0.42);
  const out = document.createElement('canvas');
  const ctx = out.getContext('2d');
  if (!ctx) return sourceCanvas;
  const fontFamily = '"PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
  ctx.font = `700 ${fontSize}px ${fontFamily}`;
  const maxTextW = Math.max(60, srcW - padX * 2 - dotR * 2 - dotGap);
  const measured = ctx.measureText(label).width;
  if (measured > maxTextW) {
    fontSize = Math.max(13, Math.floor(fontSize * (maxTextW / measured)));
  }
  const headerH = Math.round(fontSize * 1.72);
  const dividerH = Math.max(1, Math.round(headerH * 0.03));
  out.width = srcW;
  out.height = srcH + headerH;
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 0, srcW, headerH);
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(0, headerH - dividerH, srcW, dividerH);
  ctx.fillStyle = '#2563eb';
  ctx.beginPath();
  ctx.arc(padX + dotR, headerH / 2, dotR, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0f172a';
  ctx.font = `700 ${fontSize}px ${fontFamily}`;
  ctx.textBaseline = 'middle';
  ctx.fillText(label, padX + dotR * 2 + dotGap, headerH / 2 + Math.max(0.5, fontSize * 0.03), maxTextW);
  ctx.drawImage(sourceCanvas, 0, headerH, srcW, srcH);
  return out;
}
const pickerMemory = {
  ownerKey: '',
  session: null,
  exams: [],
  examsAt: 0,
  classesByExam: new Map(),
  questionsByClass: new Map(),
  examId: '',
  subjectId: '',
  classId: '',
  questionId: ''
};

function clearPickerMemory(ownerKey = '') {
  pickerMemory.ownerKey = ownerKey;
  pickerMemory.session = null;
  pickerMemory.exams = [];
  pickerMemory.examsAt = 0;
  pickerMemory.classesByExam.clear();
  pickerMemory.questionsByClass.clear();
  pickerMemory.examId = '';
  pickerMemory.subjectId = '';
  pickerMemory.classId = '';
  pickerMemory.questionId = '';
}

function isFresh(timestamp) {
  return Boolean(timestamp) && (Date.now() - timestamp) < CACHE_TTL_MS;
}

function escapeText(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function setSelectOptions(select, options, placeholder) {
  const fragment = document.createDocumentFragment();
  if (placeholder !== undefined) fragment.appendChild(new Option(placeholder, ''));
  for (const item of options) fragment.appendChild(new Option(item.label, item.value));
  select.replaceChildren(fragment);
}

function scoreTone(ans) {
  if (ans.isFullScore) return 'is-full';
  if (ans.scoreNum === 0 || ans.bucket === '0分') return 'is-zero';
  return 'is-partial';
}

function formatScoreBadge(ans) {
  if (!ans.score && ans.bucket) return ans.bucket;
  if (!ans.score) return '未评分';
  return ans.fullScore ? `${ans.score} / ${ans.fullScore}分` : `${ans.score}分`;
}

/**
 * 晨计平台学生主观题答题图选择器（全部晨计请求在浏览器端直连完成，后端不联网）。
 * 返回 Promise<{ canvases: HTMLCanvasElement[], session, count, questionTitle } | null>
 */
export function openChenjiAnswerPicker({
  root = document.body,
  apiBase,
  token,
  ownerKey = '',
  initialSession = null,
  onSessionUpdate = null
} = {}) {
  return new Promise((resolve) => {
    const cacheKey = String(ownerKey || token || '');
    if (pickerMemory.ownerKey && pickerMemory.ownerKey !== cacheKey) {
      clearPickerMemory(cacheKey);
    } else {
      pickerMemory.ownerKey = cacheKey;
    }
    if (initialSession?.token && !pickerMemory.session) {
      pickerMemory.session = initialSession;
    }

    const overlay = document.createElement('div');
    overlay.className = 'cropper-modal chenji-answer-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '从晨计平台插入学生答题');

    overlay.innerHTML = `
      <section class="chenji-answer-panel">
        <header class="chenji-answer-head">
          <button type="button" class="pill chenji-ans-cancel">取消</button>
          <div class="chenji-ans-title-wrap">
            <h2 class="chenji-ans-title">晨计学生答题图</h2>
            <p class="chenji-ans-sub" role="status" aria-live="polite">正在连接晨计平台…</p>
          </div>
          <button type="button" class="pill chenji-ans-toggle-filter" hidden>筛选</button>
        </header>

        <div class="chenji-ans-creds" hidden>
          <div class="chenji-field">
            <label for="cjAnsAccount">晨计账号 / 手机号</label>
            <input id="cjAnsAccount" type="text" autocomplete="username" placeholder="输入你的晨计教师账号或手机号" />
          </div>
          <div class="chenji-field">
            <label for="cjAnsPassword">晨计密码</label>
            <input id="cjAnsPassword" type="password" autocomplete="current-password" placeholder="输入晨计登录密码" />
          </div>
          <p class="chenji-credentials-note">由手机/平板直接连接晨计平台，账号密码仅加密保存在当前教师账号下。</p>
          <button type="button" class="btn btn-primary chenji-login-btn chenji-ans-login">登录晨计</button>
        </div>

        <div class="chenji-ans-filters" hidden>
          <div class="chenji-ans-select-grid">
            <label class="chenji-ans-select-cell chenji-ans-span-2">
              <span>考试</span>
              <select class="chenji-ans-exam" disabled><option value="">加载中…</option></select>
            </label>
            <label class="chenji-ans-select-cell chenji-ans-subject-wrap" hidden>
              <span>学科</span>
              <select class="chenji-ans-subject" disabled></select>
            </label>
            <label class="chenji-ans-select-cell">
              <span>班级</span>
              <select class="chenji-ans-class" disabled><option value="">请先选择考试</option></select>
            </label>
            <label class="chenji-ans-select-cell">
              <span>题号（有图主观题）</span>
              <select class="chenji-ans-question" disabled><option value="">请先选择班级</option></select>
            </label>
          </div>
          <div class="chenji-ans-meta-row">
            <span class="chenji-ans-question-info"></span>
            <div class="chenji-ans-meta-actions">
              <button type="button" class="chenji-change-link chenji-ans-refresh">刷新</button>
              <button type="button" class="chenji-change-link chenji-ans-change-account">更换账号</button>
            </div>
          </div>
        </div>

        <div class="chenji-ans-toolbar" hidden>
          <div class="chenji-ans-chips"></div>
          <button type="button" class="tool chenji-ans-sort">高分优先</button>
        </div>

        <div class="chenji-ans-body">
          <div class="chenji-ans-empty">正在读取晨计考试列表…</div>
          <div class="chenji-ans-grid" hidden></div>
        </div>

        <footer class="chenji-ans-foot">
          <div class="chenji-ans-foot-info">
            <span class="chenji-ans-sel-count">点击图片放大预览，勾选可批量插入</span>
            <button type="button" class="chenji-change-link chenji-ans-clear-sel" hidden>清空已选</button>
            <label class="chenji-ans-name-toggle" title="在插入的答题图顶部标注学生姓名">
              <input type="checkbox" class="chenji-ans-include-name" />
              <span>携带学生姓名</span>
            </label>
          </div>
          <div class="chenji-ans-foot-actions">
            <button type="button" class="btn btn-ghost chenji-ans-crop-btn" hidden disabled>裁剪插入</button>
            <button type="button" class="btn btn-primary chenji-ans-insert-btn" disabled>直接插入</button>
          </div>
        </footer>

        <div class="chenji-ans-lightbox" hidden>
          <header class="chenji-ans-lb-head">
            <button type="button" class="pill chenji-ans-lb-close">返回列表</button>
            <div class="chenji-ans-lb-title"></div>
            <button type="button" class="pill chenji-ans-lb-check">勾选</button>
          </header>
          <div class="chenji-ans-lb-stage">
            <img class="chenji-ans-lb-img" alt="学生答题预览" referrerpolicy="no-referrer" />
          </div>
          <div class="chenji-ans-lb-opts">
            <label class="chenji-ans-name-toggle" title="在插入的答题图顶部标注学生姓名">
              <input type="checkbox" class="chenji-ans-lb-include-name" />
              <span>插图携带学生姓名</span>
            </label>
          </div>
          <footer class="chenji-ans-lb-foot">
            <button type="button" class="btn btn-nav chenji-ans-lb-prev">上一位</button>
            <button type="button" class="btn btn-ghost chenji-ans-lb-crop">裁剪插入</button>
            <button type="button" class="btn btn-primary chenji-ans-lb-insert">直接插入</button>
            <button type="button" class="btn btn-nav chenji-ans-lb-next">下一位</button>
          </footer>
        </div>
      </section>
    `;

    root.appendChild(overlay);

    const cancelBtn = overlay.querySelector('.chenji-ans-cancel');
    const subEl = overlay.querySelector('.chenji-ans-sub');
    const toggleFilterBtn = overlay.querySelector('.chenji-ans-toggle-filter');
    const credsBox = overlay.querySelector('.chenji-ans-creds');
    const accountInput = overlay.querySelector('#cjAnsAccount');
    const passwordInput = overlay.querySelector('#cjAnsPassword');
    const loginBtn = overlay.querySelector('.chenji-ans-login');
    const filtersBox = overlay.querySelector('.chenji-ans-filters');
    const examSelect = overlay.querySelector('.chenji-ans-exam');
    const subjectWrap = overlay.querySelector('.chenji-ans-subject-wrap');
    const subjectSelect = overlay.querySelector('.chenji-ans-subject');
    const classSelect = overlay.querySelector('.chenji-ans-class');
    const questionSelect = overlay.querySelector('.chenji-ans-question');
    const questionInfoEl = overlay.querySelector('.chenji-ans-question-info');
    const refreshBtn = overlay.querySelector('.chenji-ans-refresh');
    const changeAccountBtn = overlay.querySelector('.chenji-ans-change-account');
    const toolbarEl = overlay.querySelector('.chenji-ans-toolbar');
    const chipsEl = overlay.querySelector('.chenji-ans-chips');
    const sortBtn = overlay.querySelector('.chenji-ans-sort');
    const emptyEl = overlay.querySelector('.chenji-ans-empty');
    const gridEl = overlay.querySelector('.chenji-ans-grid');
    const selCountEl = overlay.querySelector('.chenji-ans-sel-count');
    const clearSelBtn = overlay.querySelector('.chenji-ans-clear-sel');
    const includeNameInput = overlay.querySelector('.chenji-ans-include-name');
    const cropBtn = overlay.querySelector('.chenji-ans-crop-btn');
    const insertBtn = overlay.querySelector('.chenji-ans-insert-btn');

    const lightboxEl = overlay.querySelector('.chenji-ans-lightbox');
    const lbCloseBtn = overlay.querySelector('.chenji-ans-lb-close');
    const lbTitleEl = overlay.querySelector('.chenji-ans-lb-title');
    const lbCheckBtn = overlay.querySelector('.chenji-ans-lb-check');
    const lbImgEl = overlay.querySelector('.chenji-ans-lb-img');
    const lbIncludeNameInput = overlay.querySelector('.chenji-ans-lb-include-name');
    const lbPrevBtn = overlay.querySelector('.chenji-ans-lb-prev');
    const lbNextBtn = overlay.querySelector('.chenji-ans-lb-next');
    const lbCropBtn = overlay.querySelector('.chenji-ans-lb-crop');
    const lbInsertBtn = overlay.querySelector('.chenji-ans-lb-insert');

    let includeStudentName = loadIncludeNamePref();
    function syncIncludeName(next) {
      includeStudentName = Boolean(next);
      includeNameInput.checked = includeStudentName;
      lbIncludeNameInput.checked = includeStudentName;
      saveIncludeNamePref(includeStudentName);
    }
    syncIncludeName(includeStudentName);

    let closed = false;
    let busy = false;
    let controller = null;
    let requestId = 0;

    let session = pickerMemory.session;
    let exams = [];
    let exam = null;
    let examInfo = null;
    let subjects = [];
    let subject = null;
    let classes = [];
    let classItem = null;
    let questions = [];
    let question = null;
    let activeFilter = 'all';
    let sortAsc = false;
    let selectedKeys = new Set();
    let filteredAnswers = [];
    let lightboxIndex = -1;
    let filtersCollapsed = false;

    function beginRequest() {
      controller?.abort();
      controller = new AbortController();
      requestId += 1;
      return { signal: controller.signal, id: requestId };
    }

    function setStatus(text, { error = false } = {}) {
      subEl.textContent = text || '';
      subEl.classList.toggle('is-error', Boolean(error));
    }

    function showEmpty(text, { error = false } = {}) {
      gridEl.hidden = true;
      emptyEl.hidden = false;
      emptyEl.textContent = text;
      emptyEl.classList.toggle('is-error', Boolean(error));
    }

    function cleanup(result) {
      if (closed) return;
      closed = true;
      controller?.abort();
      controller = null;
      document.removeEventListener('keydown', onKeyDown, true);
      overlay.remove();
      resolve(result);
    }

    function onKeyDown(event) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!lightboxEl.hidden) {
        closeLightbox();
        return;
      }
      if (!busy) cleanup(null);
    }
    document.addEventListener('keydown', onKeyDown, true);

    function setFiltersCollapsed(collapsed) {
      filtersCollapsed = Boolean(collapsed);
      filtersBox.classList.toggle('is-collapsed', filtersCollapsed);
      toggleFilterBtn.textContent = filtersCollapsed ? '切换题目' : '收起筛选';
    }

    function updateFooter() {
      const count = selectedKeys.size;
      clearSelBtn.hidden = count === 0;
      if (busy) {
        cropBtn.disabled = true;
        insertBtn.disabled = true;
        return;
      }
      if (count === 0) {
        selCountEl.textContent = question ? `共 ${question.answerCount} 份答题图 · 点击放大预览，勾选可批量插入` : '请选择考试、班级和题号';
        cropBtn.hidden = true;
        cropBtn.disabled = true;
        insertBtn.textContent = '直接插入';
        insertBtn.disabled = true;
      } else if (count === 1) {
        const picked = getSelectedAnswers()[0];
        selCountEl.textContent = `已选：${picked?.studentName || '1 份'}（${picked ? formatScoreBadge(picked) : ''}）`;
        cropBtn.hidden = false;
        cropBtn.disabled = false;
        insertBtn.textContent = '直接插入';
        insertBtn.disabled = false;
      } else {
        selCountEl.textContent = `已选 ${count} 份学生答题`;
        cropBtn.hidden = true;
        cropBtn.disabled = true;
        insertBtn.textContent = `批量插入 (${count} 张)`;
        insertBtn.disabled = false;
      }
    }

    function getSelectedAnswers() {
      if (!question) return [];
      const order = new Map(filteredAnswers.map((item, idx) => [item.key, idx]));
      return question.answers
        .filter(item => selectedKeys.has(item.key))
        .sort((a, b) => (order.get(a.key) ?? 9999) - (order.get(b.key) ?? 9999));
    }

    function computeFilteredAnswers() {
      if (!question) return [];
      let list = question.answers.slice();
      if (activeFilter === '__good__') list = list.filter(item => item.isGood);
      else if (activeFilter === '__wrong__') list = list.filter(item => item.isTypicalWrong);
      else if (activeFilter.startsWith('bucket:')) {
        const label = activeFilter.slice('bucket:'.length);
        list = list.filter(item => item.bucket === label);
      }
      list.sort((a, b) => {
        if (a.scoreNum !== b.scoreNum) return sortAsc ? a.scoreNum - b.scoreNum : b.scoreNum - a.scoreNum;
        if (a.isGood !== b.isGood) return a.isGood ? -1 : 1;
        return a.studentNo.localeCompare(b.studentNo, 'zh-CN', { numeric: true })
          || a.studentName.localeCompare(b.studentName, 'zh-CN');
      });
      return list;
    }

    function renderChips() {
      if (!question) {
        toolbarEl.hidden = true;
        return;
      }
      toolbarEl.hidden = false;
      sortBtn.textContent = sortAsc ? '低分优先' : '高分优先';
      const fragment = document.createDocumentFragment();
      const allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.className = `chenji-ans-chip${activeFilter === 'all' ? ' is-active' : ''}`;
      allBtn.textContent = `全部 (${question.answerCount})`;
      allBtn.addEventListener('click', () => {
        activeFilter = 'all';
        renderChips();
        renderGrid();
      });
      fragment.appendChild(allBtn);

      for (const bucket of question.buckets || []) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `chenji-ans-chip${activeFilter === bucket.key ? ' is-active' : ''}${bucket.kind === 'good' ? ' is-good' : ''}${bucket.kind === 'wrong' ? ' is-wrong' : ''}`;
        btn.textContent = `${bucket.label} (${bucket.count})`;
        btn.addEventListener('click', () => {
          activeFilter = bucket.key;
          renderChips();
          renderGrid();
        });
        fragment.appendChild(btn);
      }
      chipsEl.replaceChildren(fragment);
    }

    function renderGrid() {
      if (!question) {
        showEmpty('请选择有图的主观题');
        updateFooter();
        return;
      }
      filteredAnswers = computeFilteredAnswers();
      if (!filteredAnswers.length) {
        showEmpty('当前筛选条件下暂无学生答题图');
        updateFooter();
        return;
      }
      emptyEl.hidden = true;
      gridEl.hidden = false;
      const fragment = document.createDocumentFragment();
      filteredAnswers.forEach((ans, index) => {
        const isSelected = selectedKeys.has(ans.key);
        const card = document.createElement('article');
        card.className = `chenji-ans-card${isSelected ? ' is-selected' : ''}`;
        card.dataset.key = ans.key;

        const badges = [];
        if (ans.isGood) badges.push('<span class="chenji-ans-tag is-good">优秀</span>');
        if (ans.isTypicalWrong) badges.push('<span class="chenji-ans-tag is-wrong">典错</span>');

        card.innerHTML = `
          <div class="chenji-ans-card-head">
            <button type="button" class="chenji-ans-check" aria-pressed="${isSelected}" aria-label="选择 ${escapeText(ans.studentName)}">
              <span class="chenji-ans-check-box">${isSelected ? '✓' : ''}</span>
              <strong class="chenji-ans-name">${escapeText(ans.studentName)}</strong>
            </button>
            <div class="chenji-ans-badges">
              ${badges.join('')}
              <span class="chenji-ans-score ${scoreTone(ans)}">${escapeText(formatScoreBadge(ans))}</span>
            </div>
          </div>
          <button type="button" class="chenji-ans-thumb-btn" aria-label="大图预览 ${escapeText(ans.studentName)} 的答题">
            <img class="chenji-ans-thumb" src="${escapeText(ans.imageUrl)}" alt="${escapeText(ans.studentName)} 答题图" loading="lazy" referrerpolicy="no-referrer" />
          </button>
        `;

        const checkBtn = card.querySelector('.chenji-ans-check');
        checkBtn.addEventListener('click', () => {
          toggleSelection(ans.key);
        });
        const thumbBtn = card.querySelector('.chenji-ans-thumb-btn');
        thumbBtn.addEventListener('click', () => {
          openLightbox(index);
        });

        fragment.appendChild(card);
      });
      gridEl.replaceChildren(fragment);
      updateFooter();
    }

    function toggleSelection(key) {
      if (selectedKeys.has(key)) selectedKeys.delete(key);
      else selectedKeys.add(key);
      const escapedKey = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(key)
        : String(key).replace(/["\\]/g, '\\$&');
      const card = gridEl.querySelector(`.chenji-ans-card[data-key="${escapedKey}"]`);
      if (card) {
        const selected = selectedKeys.has(key);
        card.classList.toggle('is-selected', selected);
        const btn = card.querySelector('.chenji-ans-check');
        if (btn) btn.setAttribute('aria-pressed', String(selected));
        const box = card.querySelector('.chenji-ans-check-box');
        if (box) box.textContent = selected ? '✓' : '';
      }
      if (!lightboxEl.hidden && filteredAnswers[lightboxIndex]?.key === key) {
        syncLightbox();
      }
      updateFooter();
    }

    function syncLightbox() {
      const ans = filteredAnswers[lightboxIndex];
      if (!ans) {
        closeLightbox();
        return;
      }
      const tags = [
        ans.isGood ? '优秀作答' : '',
        ans.isTypicalWrong ? '典型错误' : ''
      ].filter(Boolean).join(' · ');
      lbTitleEl.textContent = `${ans.studentName} · ${formatScoreBadge(ans)}${tags ? ` · ${tags}` : ''}（${lightboxIndex + 1}/${filteredAnswers.length}）`;
      lbImgEl.src = ans.imageUrl;
      const checked = selectedKeys.has(ans.key);
      lbCheckBtn.textContent = checked ? '已勾选 ✓' : '勾选';
      lbCheckBtn.classList.toggle('pill-accent', checked);
      lbPrevBtn.disabled = lightboxIndex <= 0;
      lbNextBtn.disabled = lightboxIndex >= filteredAnswers.length - 1;
    }

    function openLightbox(index) {
      if (!filteredAnswers.length) return;
      lightboxIndex = Math.max(0, Math.min(filteredAnswers.length - 1, index));
      lightboxEl.hidden = false;
      syncLightbox();
    }

    function closeLightbox() {
      lightboxEl.hidden = true;
      lightboxIndex = -1;
    }

    async function insertAnswers(list, { cropSingle = false } = {}) {
      if (busy || !list.length) return;
      busy = true;
      const { signal } = beginRequest();
      updateFooter();
      lbCropBtn.disabled = true;
      lbInsertBtn.disabled = true;
      try {
        if (cropSingle && list.length === 1) {
          const item = list[0];
          setStatus(`正在读取 ${item.studentName} 的答题图…`);
          const canvas = await fetchChenjiAnswerImageCanvas(item.imageUrl, { signal });
          if (closed) return;
          const cropped = await openImageCropper({
            root,
            source: canvas,
            title: `裁剪 ${item.studentName} 的答题（${formatScoreBadge(item)}）`,
            confirmText: '确认插入'
          });
          if (closed) return;
          if (!cropped) {
            setStatus(`已取消裁剪，可继续挑选学生答题`);
            return;
          }
          const finalCanvas = includeStudentName ? stampStudentNameOnCanvas(cropped, item.studentName) : cropped;
          cleanup({
            canvases: [finalCanvas],
            session,
            count: 1,
            questionTitle: question?.title || ''
          });
          return;
        }

        const canvases = [];
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          setStatus(list.length > 1
            ? `正在读取学生答题图（${i + 1}/${list.length}）：${item.studentName}…`
            : `正在读取 ${item.studentName} 的答题图…`);
          const canvas = await fetchChenjiAnswerImageCanvas(item.imageUrl, { signal });
          if (closed) return;
          canvases.push(includeStudentName ? stampStudentNameOnCanvas(canvas, item.studentName) : canvas);
        }
        cleanup({
          canvases,
          session,
          count: canvases.length,
          questionTitle: question?.title || ''
        });
      } catch (error) {
        if (closed || error?.name === 'AbortError') return;
        setStatus(error?.message || '读取学生答题图失败，请重试', { error: true });
      } finally {
        if (!closed) {
          busy = false;
          lbCropBtn.disabled = false;
          lbInsertBtn.disabled = false;
          updateFooter();
        }
      }
    }

    function showCredentials({ account = '', message = '' } = {}) {
      credsBox.hidden = false;
      filtersBox.hidden = true;
      toolbarEl.hidden = true;
      toggleFilterBtn.hidden = true;
      showEmpty('登录晨计平台后即可浏览并插入学生主观题答题图');
      if (account) accountInput.value = account;
      passwordInput.value = '';
      accountInput.disabled = false;
      passwordInput.disabled = false;
      loginBtn.disabled = false;
      loginBtn.textContent = '登录晨计';
      setStatus(message || '首次使用请输入你的晨计账号和密码', {
        error: /失败|错误|无效|失效/.test(message || '')
      });
      setTimeout(() => {
        if (!closed && !credsBox.hidden) {
          (accountInput.value.trim() ? passwordInput : accountInput).focus();
        }
      }, 0);
    }

    function selectQuestionById(qid) {
      question = questions.find(item => item.questionId === qid) || null;
      pickerMemory.questionId = question?.questionId || '';
      activeFilter = 'all';
      selectedKeys.clear();
      closeLightbox();
      if (!question) {
        questionInfoEl.textContent = '';
        toolbarEl.hidden = true;
        showEmpty('该班级暂无带图片的主观题答题记录');
        updateFooter();
        return;
      }
      const parts = [`第 ${question.title} 题`];
      if (question.fullScore) parts.push(`满分 ${question.fullScore} 分`);
      if (question.classRate) parts.push(`班级得分率 ${question.classRate}`);
      parts.push(`${question.answerCount} 份答题图`);
      questionInfoEl.textContent = parts.join(' · ');
      toggleFilterBtn.hidden = false;
      setStatus(`${exam?.name || ''} · ${classItem?.name || ''} · 第 ${question.title} 题`);
      renderChips();
      renderGrid();
    }

    async function loadQuestionsForCurrentClass({ forceRefresh = false } = {}) {
      questions = [];
      question = null;
      selectedKeys.clear();
      toolbarEl.hidden = true;
      questionInfoEl.textContent = '';
      questionSelect.disabled = true;
      if (!exam || !subject || !classItem) {
        setSelectOptions(questionSelect, [], '请先选择班级');
        showEmpty('请先选择考试与班级');
        updateFooter();
        return;
      }
      const cacheKeyClass = `${exam.id}:${subject.id}:${classItem.id}`;
      const cached = !forceRefresh ? pickerMemory.questionsByClass.get(cacheKeyClass) : null;
      if (cached && isFresh(cached.at)) {
        questions = cached.questions;
        applyQuestionsLoaded();
        return;
      }
      setSelectOptions(questionSelect, [], '加载主观题中…');
      showEmpty(`正在获取「${classItem.name}」有图主观题与学生作答…`);
      setStatus(`正在读取「${classItem.name}」的主观题答题图…`);
      updateFooter();
      const { signal, id } = beginRequest();
      try {
        const result = await loadChenjiSubjectiveAnswers({
          session,
          exam,
          examInfo,
          subject,
          classInfo: classItem,
          signal
        });
        if (closed || id !== requestId) return;
        questions = result.questions || [];
        pickerMemory.questionsByClass.set(cacheKeyClass, { questions, at: Date.now() });
        applyQuestionsLoaded();
      } catch (error) {
        if (closed || id !== requestId || error?.name === 'AbortError') return;
        if (/过期/.test(error?.message || '')) {
          pickerMemory.session = null;
          pickerMemory.examsAt = 0;
          void startExamLoad({ forceRefresh: true });
          return;
        }
        setSelectOptions(questionSelect, [], '题目加载失败');
        showEmpty(error?.message || '读取主观题失败，请点击刷新重试', { error: true });
        setStatus(`读取失败：${error?.message || '未知错误'}`, { error: true });
        updateFooter();
      }
    }

    function applyQuestionsLoaded() {
      if (!questions.length) {
        setSelectOptions(questionSelect, [], '暂无有图主观题');
        questionSelect.disabled = true;
        showEmpty('该班级本次考试没有找到带图片的学生主观题作答，可切换其他考试或班级');
        setStatus(`${exam?.name || ''} · ${classItem?.name || ''} 无有图主观题`);
        updateFooter();
        return;
      }
      setSelectOptions(
        questionSelect,
        questions.map(q => ({
          value: q.questionId,
          label: `${q.title}（${q.fullScore ? `满分${q.fullScore}分 · ` : ''}${q.answerCount}份图）`
        }))
      );
      questionSelect.disabled = false;
      const remembered = questions.find(q => q.questionId === pickerMemory.questionId);
      const target = remembered || questions[0];
      questionSelect.value = target.questionId;
      selectQuestionById(target.questionId);
    }

    function populateClasses({ autoLoad = true } = {}) {
      classes = Array.isArray(subject?.classes) ? subject.classes : [];
      if (!classes.length) {
        classItem = null;
        setSelectOptions(classSelect, [], '该学科暂无班级');
        classSelect.disabled = true;
        setSelectOptions(questionSelect, [], '请先选择班级');
        questionSelect.disabled = true;
        showEmpty('该学科暂无已上传成绩的班级');
        updateFooter();
        return;
      }
      setSelectOptions(
        classSelect,
        classes.map(c => ({
          value: c.id,
          label: c.uploaded ? `${c.name}（${c.uploaded}人）` : c.name
        })),
        classes.length > 1 ? '请选择班级' : undefined
      );
      classSelect.disabled = false;
      const remembered = classes.find(c => c.id === pickerMemory.classId);
      const autoPick = remembered || (classes.length === 1 ? classes[0] : classes[0]);
      classItem = autoPick || null;
      if (classItem) {
        classSelect.value = classItem.id;
        pickerMemory.classId = classItem.id;
        if (autoLoad) void loadQuestionsForCurrentClass();
      } else {
        setSelectOptions(questionSelect, [], '请先选择班级');
        questionSelect.disabled = true;
        showEmpty('请选择班级以加载有图主观题');
        updateFooter();
      }
    }

    async function loadClassesForCurrentExam({ forceRefresh = false } = {}) {
      examInfo = null;
      subjects = [];
      subject = null;
      classes = [];
      classItem = null;
      questions = [];
      question = null;
      selectedKeys.clear();
      toolbarEl.hidden = true;
      subjectWrap.hidden = true;
      subjectSelect.disabled = true;
      subjectSelect.replaceChildren();
      classSelect.disabled = true;
      questionSelect.disabled = true;
      setSelectOptions(questionSelect, [], '请先选择班级');
      if (!exam) {
        setSelectOptions(classSelect, [], '请先选择考试');
        showEmpty('请选择考试');
        updateFooter();
        return;
      }
      const cached = !forceRefresh ? pickerMemory.classesByExam.get(exam.id) : null;
      if (cached && isFresh(cached.at)) {
        examInfo = cached.info;
        applyClassesLoaded();
        return;
      }
      setSelectOptions(classSelect, [], '加载班级中…');
      showEmpty(`正在获取「${exam.name}」的班级信息…`);
      setStatus(`正在读取「${exam.name}」的班级…`);
      updateFooter();
      const { signal, id } = beginRequest();
      try {
        const info = await loadChenjiClasses({ session, exam, signal });
        if (closed || id !== requestId) return;
        examInfo = info;
        pickerMemory.classesByExam.set(exam.id, { info, at: Date.now() });
        applyClassesLoaded();
      } catch (error) {
        if (closed || id !== requestId || error?.name === 'AbortError') return;
        if (/过期/.test(error?.message || '')) {
          pickerMemory.session = null;
          pickerMemory.examsAt = 0;
          void startExamLoad({ forceRefresh: true });
          return;
        }
        setSelectOptions(classSelect, [], '班级加载失败');
        showEmpty(error?.message || '读取班级失败，请点击刷新重试', { error: true });
        setStatus(`加载班级失败：${error?.message || '未知错误'}`, { error: true });
        updateFooter();
      }
    }

    function applyClassesLoaded() {
      subjects = Array.isArray(examInfo?.subjects) ? examInfo.subjects : [];
      const rememberedSub = subjects.find(s => s.id === pickerMemory.subjectId);
      subject = rememberedSub || subjects[0] || null;
      pickerMemory.subjectId = subject?.id || '';
      setSelectOptions(subjectSelect, subjects.map(s => ({ value: s.id, label: s.name })));
      if (subject) subjectSelect.value = subject.id;
      const multipleSubjects = subjects.length > 1;
      subjectWrap.hidden = !multipleSubjects;
      subjectSelect.disabled = !multipleSubjects;
      populateClasses({ autoLoad: true });
    }

    async function startExamLoad({ account, password, forceRefresh = false } = {}) {
      const submitted = account !== undefined || password !== undefined;
      if (!submitted && !forceRefresh && pickerMemory.session && pickerMemory.exams.length && isFresh(pickerMemory.examsAt)) {
        session = pickerMemory.session;
        exams = pickerMemory.exams;
        applyExamsLoaded();
        return;
      }
      const { signal, id } = beginRequest();
      if (submitted) {
        accountInput.disabled = true;
        passwordInput.disabled = true;
        loginBtn.disabled = true;
        loginBtn.textContent = '正在登录…';
        setStatus('正在登录晨计并获取考试列表…');
      } else {
        credsBox.hidden = true;
        filtersBox.hidden = false;
        examSelect.disabled = true;
        setSelectOptions(examSelect, [], '加载考试中…');
        showEmpty('正在直连晨计平台读取考试列表…');
        setStatus('正在确认晨计登录状态并获取考试列表…');
      }
      try {
        const data = await loadChenjiExams({ apiBase, token, signal, account, password });
        if (closed || id !== requestId) return;
        if (submitted) clearPickerMemory(cacheKey);
        session = data.session;
        exams = data.exams || [];
        pickerMemory.session = session;
        pickerMemory.exams = exams;
        pickerMemory.examsAt = Date.now();
        onSessionUpdate?.(session);
        applyExamsLoaded();
      } catch (error) {
        if (closed || id !== requestId || error?.name === 'AbortError') return;
        if (error?.needsCredentials) {
          showCredentials({
            account: error.account || session?.account || accountInput.value.trim(),
            message: error.message || '首次使用请输入你的晨计账号和密码'
          });
          return;
        }
        if (submitted) {
          showCredentials({
            account: accountInput.value.trim() || account || '',
            message: `登录失败：${error.message || '请检查晨计账号和密码'}`
          });
        } else {
          showEmpty(error?.message || '连接晨计平台失败，请确认设备可访问外网后重试', { error: true });
          setStatus(`加载考试失败：${error?.message || '未知错误'}`, { error: true });
        }
      } finally {
        if (!closed && id === requestId) {
          loginBtn.textContent = '登录晨计';
          if (!credsBox.hidden) {
            accountInput.disabled = false;
            passwordInput.disabled = false;
            loginBtn.disabled = false;
          }
        }
      }
    }

    function applyExamsLoaded() {
      credsBox.hidden = true;
      filtersBox.hidden = false;
      setSelectOptions(examSelect, exams.map(item => ({ value: item.id, label: item.name })), exams.length ? undefined : '暂无可用考试');
      examSelect.disabled = exams.length === 0;
      if (!exams.length) {
        showEmpty('晨计未找到已发布学情的任教学科考试', { error: true });
        setStatus('暂无可用考试', { error: true });
        updateFooter();
        return;
      }
      const remembered = exams.find(item => item.id === pickerMemory.examId);
      exam = remembered || exams[0];
      pickerMemory.examId = exam.id;
      examSelect.value = exam.id;
      void loadClassesForCurrentExam();
    }

    // Event bindings
    cancelBtn.addEventListener('click', () => { if (!busy) cleanup(null); });
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay && !busy) cleanup(null);
    });
    toggleFilterBtn.addEventListener('click', () => {
      setFiltersCollapsed(!filtersCollapsed);
    });
    loginBtn.addEventListener('click', () => {
      const account = accountInput.value.trim();
      const password = passwordInput.value;
      if (!account || !password) {
        setStatus('请输入完整的晨计账号和密码', { error: true });
        (account ? passwordInput : accountInput).focus();
        return;
      }
      void startExamLoad({ account, password });
    });
    passwordInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        loginBtn.click();
      }
    });
    changeAccountBtn.addEventListener('click', () => {
      if (busy) return;
      controller?.abort();
      const prevAccount = session?.account || '';
      clearPickerMemory(cacheKey);
      session = null;
      showCredentials({ account: prevAccount, message: '请输入要更换的晨计账号和密码' });
    });
    refreshBtn.addEventListener('click', () => {
      if (busy) return;
      if (exam && subject && classItem) {
        void loadQuestionsForCurrentClass({ forceRefresh: true });
      } else {
        void startExamLoad({ forceRefresh: true });
      }
    });
    examSelect.addEventListener('change', () => {
      exam = exams.find(item => item.id === examSelect.value) || null;
      pickerMemory.examId = exam?.id || '';
      pickerMemory.questionId = '';
      void loadClassesForCurrentExam();
    });
    subjectSelect.addEventListener('change', () => {
      subject = subjects.find(item => item.id === subjectSelect.value) || null;
      pickerMemory.subjectId = subject?.id || '';
      pickerMemory.questionId = '';
      populateClasses({ autoLoad: true });
    });
    classSelect.addEventListener('change', () => {
      classItem = classes.find(item => item.id === classSelect.value) || null;
      pickerMemory.classId = classItem?.id || '';
      void loadQuestionsForCurrentClass();
    });
    questionSelect.addEventListener('change', () => {
      selectQuestionById(questionSelect.value);
    });
    sortBtn.addEventListener('click', () => {
      sortAsc = !sortAsc;
      renderChips();
      renderGrid();
    });
    clearSelBtn.addEventListener('click', () => {
      selectedKeys.clear();
      renderGrid();
    });
    includeNameInput.addEventListener('change', () => syncIncludeName(includeNameInput.checked));
    lbIncludeNameInput.addEventListener('change', () => syncIncludeName(lbIncludeNameInput.checked));
    cropBtn.addEventListener('click', () => {
      const picked = getSelectedAnswers();
      if (picked.length === 1) void insertAnswers(picked, { cropSingle: true });
    });
    insertBtn.addEventListener('click', () => {
      const picked = getSelectedAnswers();
      if (picked.length) void insertAnswers(picked, { cropSingle: false });
    });

    lbCloseBtn.addEventListener('click', closeLightbox);
    lbCheckBtn.addEventListener('click', () => {
      const ans = filteredAnswers[lightboxIndex];
      if (ans) toggleSelection(ans.key);
    });
    lbPrevBtn.addEventListener('click', () => {
      if (lightboxIndex > 0) {
        lightboxIndex -= 1;
        syncLightbox();
      }
    });
    lbNextBtn.addEventListener('click', () => {
      if (lightboxIndex < filteredAnswers.length - 1) {
        lightboxIndex += 1;
        syncLightbox();
      }
    });
    lbCropBtn.addEventListener('click', () => {
      const ans = filteredAnswers[lightboxIndex];
      if (ans) void insertAnswers([ans], { cropSingle: true });
    });
    lbInsertBtn.addEventListener('click', () => {
      const ans = filteredAnswers[lightboxIndex];
      if (ans) void insertAnswers([ans], { cropSingle: false });
    });

    void startExamLoad();
  });
}
