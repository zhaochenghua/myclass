import {
  loadChenjiRosterClasses,
  loadChenjiClassStudents,
  saveImportedClassToMyClass
} from './chenji.mjs?v=20261223-cjmatrix1';

const CACHE_TTL_MS = 15 * 60 * 1000;
const importerCache = {
  ownerKey: '',
  session: null,
  schoolYear: 0,
  schoolYearName: '',
  grades: [],
  classes: [],
  loadedAt: 0,
  studentsByClass: new Map()
};

function clearCache(ownerKey = '') {
  importerCache.ownerKey = ownerKey;
  importerCache.session = null;
  importerCache.schoolYear = 0;
  importerCache.schoolYearName = '';
  importerCache.grades = [];
  importerCache.classes = [];
  importerCache.loadedAt = 0;
  importerCache.studentsByClass.clear();
}

function isFresh(ts) {
  return Boolean(ts) && (Date.now() - ts) < CACHE_TTL_MS;
}

const STYLE_ID = 'myclass-chenji-class-importer-style';
function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.cj-cls-overlay {
  --cj-bg: #111827;
  --cj-surface: #182234;
  --cj-surface-2: rgba(255, 255, 255, 0.05);
  --cj-border: rgba(255, 255, 255, 0.14);
  --cj-text: #f3f6fb;
  --cj-muted: #9aa7bd;
  --cj-accent: #5eead4;
  --cj-accent-bg: rgba(94, 234, 212, 0.14);
  --cj-btn-bg: #0ea5e9;
  --cj-btn-fg: #ffffff;
  --cj-warn: #fbbf24;
  --cj-error: #f87171;
  position: fixed;
  inset: 0;
  z-index: 12000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  background: rgba(5, 10, 20, 0.72);
  backdrop-filter: blur(4px);
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
.cj-cls-overlay.is-light {
  --cj-bg: #ffffff;
  --cj-surface: #f8fafc;
  --cj-surface-2: #f1f5f9;
  --cj-border: #dbe3ee;
  --cj-text: #0f172a;
  --cj-muted: #52627a;
  --cj-accent: #0f766e;
  --cj-accent-bg: rgba(15, 118, 110, 0.1);
  --cj-btn-bg: #2563eb;
  --cj-btn-fg: #ffffff;
  --cj-warn: #b45309;
  --cj-error: #dc2626;
  background: rgba(15, 23, 42, 0.48);
}
.cj-cls-overlay *, .cj-cls-overlay *::before, .cj-cls-overlay *::after {
  box-sizing: border-box;
}
.cj-cls-overlay [hidden] {
  display: none !important;
}
.cj-cls-dialog {
  width: min(860px, 100%);
  max-height: min(88vh, 760px);
  display: flex;
  flex-direction: column;
  background: var(--cj-bg);
  color: var(--cj-text);
  border: 1px solid var(--cj-border);
  border-radius: 16px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.4);
  overflow: hidden;
}
.cj-cls-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px 12px;
  border-bottom: 1px solid var(--cj-border);
}
.cj-cls-head h2 {
  margin: 0;
  font-size: 1.08rem;
  font-weight: 700;
  line-height: 1.3;
}
.cj-cls-status {
  margin: 4px 0 0;
  font-size: 0.82rem;
  color: var(--cj-muted);
  line-height: 1.4;
}
.cj-cls-status.is-error {
  color: var(--cj-error);
}
.cj-cls-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.cj-cls-link-btn {
  border: 1px solid var(--cj-border);
  background: var(--cj-surface-2);
  color: var(--cj-text);
  border-radius: 8px;
  padding: 5px 10px;
  font-size: 0.8rem;
  cursor: pointer;
}
.cj-cls-link-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.cj-cls-close {
  border: none;
  background: transparent;
  color: var(--cj-muted);
  font-size: 1.5rem;
  line-height: 1;
  width: 34px;
  height: 34px;
  border-radius: 8px;
  cursor: pointer;
}
.cj-cls-close:hover {
  background: var(--cj-surface-2);
  color: var(--cj-text);
}
.cj-cls-creds {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
}
.cj-cls-creds-note {
  margin: 0;
  font-size: 0.84rem;
  color: var(--cj-muted);
  line-height: 1.5;
}
.cj-cls-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 0.85rem;
  color: var(--cj-muted);
}
.cj-cls-field input, .cj-cls-field select {
  width: 100%;
  min-height: 40px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid var(--cj-border);
  background: var(--cj-surface);
  color: var(--cj-text);
  font-size: 0.94rem;
}
.cj-cls-main {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(240px, 1fr) minmax(280px, 1.15fr);
  overflow: hidden;
}
.cj-cls-pane {
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 12px 16px;
  overflow: hidden;
}
.cj-cls-pane-left {
  border-right: 1px solid var(--cj-border);
}
.cj-cls-tabs {
  display: flex;
  gap: 6px;
  margin-bottom: 10px;
}
.cj-cls-tab {
  flex: 1;
  padding: 7px 10px;
  border-radius: 9px;
  border: 1px solid var(--cj-border);
  background: transparent;
  color: var(--cj-muted);
  font-size: 0.84rem;
  font-weight: 600;
  cursor: pointer;
}
.cj-cls-tab.is-active {
  border-color: var(--cj-accent);
  background: var(--cj-accent-bg);
  color: var(--cj-accent);
}
.cj-cls-filter-row {
  display: flex;
  gap: 8px;
  margin-bottom: 10px;
}
.cj-cls-filter-row select {
  flex: 0 0 96px;
  min-height: 36px;
  padding: 4px 8px;
  border-radius: 9px;
  border: 1px solid var(--cj-border);
  background: var(--cj-surface);
  color: var(--cj-text);
  font-size: 0.85rem;
}
.cj-cls-filter-row input {
  flex: 1;
  min-width: 0;
  min-height: 36px;
  padding: 6px 10px;
  border-radius: 9px;
  border: 1px solid var(--cj-border);
  background: var(--cj-surface);
  color: var(--cj-text);
  font-size: 0.88rem;
}
.cj-cls-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-right: 2px;
}
.cj-cls-item {
  width: 100%;
  text-align: left;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--cj-border);
  background: var(--cj-surface-2);
  color: var(--cj-text);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.cj-cls-item:hover {
  border-color: var(--cj-accent);
}
.cj-cls-item.is-selected {
  border-color: var(--cj-accent);
  background: var(--cj-accent-bg);
}
.cj-cls-item-name {
  font-size: 0.94rem;
  font-weight: 600;
  line-height: 1.3;
  word-break: break-word;
}
.cj-cls-item-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
}
.cj-cls-tag {
  font-size: 0.72rem;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--cj-surface);
  border: 1px solid var(--cj-border);
  color: var(--cj-muted);
}
.cj-cls-tag.is-imported {
  color: var(--cj-accent);
  border-color: var(--cj-accent);
}
.cj-cls-preview-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.cj-cls-preview-title {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 700;
}
.cj-cls-preview-count {
  font-size: 0.82rem;
  color: var(--cj-accent);
  font-weight: 600;
  white-space: nowrap;
}
.cj-cls-roster-box {
  flex: 1;
  min-height: 120px;
  overflow-y: auto;
  border: 1px solid var(--cj-border);
  border-radius: 10px;
  background: var(--cj-surface);
  padding: 8px;
}
.cj-cls-roster-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(128px, 1fr));
  gap: 6px;
}
.cj-cls-student {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 7px;
  background: var(--cj-surface-2);
  font-size: 0.84rem;
  min-width: 0;
}
.cj-cls-student-no {
  font-size: 0.74rem;
  color: var(--cj-muted);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.cj-cls-student-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cj-cls-empty {
  padding: 26px 12px;
  text-align: center;
  color: var(--cj-muted);
  font-size: 0.86rem;
  line-height: 1.5;
}
.cj-cls-name-edit {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cj-cls-name-edit label {
  font-size: 0.8rem;
  color: var(--cj-muted);
}
.cj-cls-name-edit input {
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border-radius: 9px;
  border: 1px solid var(--cj-border);
  background: var(--cj-surface);
  color: var(--cj-text);
  font-size: 0.9rem;
}
.cj-cls-name-warn {
  margin: 2px 0 0;
  font-size: 0.78rem;
  color: var(--cj-warn);
  line-height: 1.35;
}
.cj-cls-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 12px 18px;
  border-top: 1px solid var(--cj-border);
}
.cj-cls-btn {
  min-height: 38px;
  padding: 7px 16px;
  border-radius: 10px;
  border: 1px solid var(--cj-border);
  background: var(--cj-surface-2);
  color: var(--cj-text);
  font-size: 0.9rem;
  font-weight: 600;
  cursor: pointer;
}
.cj-cls-btn-primary {
  border-color: transparent;
  background: var(--cj-btn-bg);
  color: var(--cj-btn-fg);
}
.cj-cls-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
@media (max-width: 720px) {
  .cj-cls-dialog {
    max-height: 92vh;
  }
  .cj-cls-main {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(160px, 44%) minmax(190px, 56%);
  }
  .cj-cls-pane-left {
    border-right: none;
    border-bottom: 1px solid var(--cj-border);
  }
  .cj-cls-pane {
    padding: 10px 14px;
  }
  .cj-cls-roster-grid {
    grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  }
}
`;
  document.head.appendChild(style);
}

/**
 * 打开「从晨计导入班级」弹窗（纯前端直连晨计平台，后端不连接外网）。
 * 返回 Promise<{ item, updated: boolean, studentCount: number } | null>
 */
export function openChenjiClassImporter({
  apiBase,
  token,
  existingClasses = [],
  ownerKey = '',
  theme = 'dark',
  root = document.body
} = {}) {
  ensureStyles();
  return new Promise((resolve) => {
    const cacheKey = String(ownerKey || token || '');
    if (importerCache.ownerKey && importerCache.ownerKey !== cacheKey) {
      clearCache(cacheKey);
    } else {
      importerCache.ownerKey = cacheKey;
    }

    const previousFocus = document.activeElement;
    const overlay = document.createElement('div');
    overlay.className = `cj-cls-overlay${theme === 'light' ? ' is-light' : ''}`;
    overlay.innerHTML = `
      <section class="cj-cls-dialog" role="dialog" aria-modal="true" aria-labelledby="cjClsTitle">
        <header class="cj-cls-head">
          <div>
            <h2 id="cjClsTitle">从晨计导入班级</h2>
            <p class="cj-cls-status" role="status" aria-live="polite">正在连接晨计平台…</p>
          </div>
          <div class="cj-cls-head-actions">
            <button type="button" class="cj-cls-link-btn cj-cls-refresh" hidden>刷新</button>
            <button type="button" class="cj-cls-link-btn cj-cls-switch-account" hidden>更换账号</button>
            <button type="button" class="cj-cls-close" aria-label="关闭">×</button>
          </div>
        </header>

        <div class="cj-cls-creds" hidden>
          <p class="cj-cls-creds-note">由当前设备浏览器直接连接晨计平台，后端无需联网。晨计账号和密码仅加密保存在你的 MyClass 账号下。</p>
          <label class="cj-cls-field">
            <span>晨计账号 / 手机号</span>
            <input class="cj-cls-account" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="100" placeholder="请输入晨计手机号或账号" />
          </label>
          <label class="cj-cls-field">
            <span>晨计密码</span>
            <input class="cj-cls-password" type="password" autocomplete="current-password" maxlength="200" placeholder="请输入晨计登录密码" />
          </label>
          <div>
            <button type="button" class="cj-cls-btn cj-cls-btn-primary cj-cls-login">登录晨计</button>
          </div>
        </div>

        <div class="cj-cls-main" hidden>
          <div class="cj-cls-pane cj-cls-pane-left">
            <div class="cj-cls-tabs" role="tablist">
              <button type="button" class="cj-cls-tab is-active" data-scope="mine">我的任教班级</button>
              <button type="button" class="cj-cls-tab" data-scope="all">全校班级</button>
            </div>
            <div class="cj-cls-filter-row">
              <select class="cj-cls-grade" aria-label="筛选年级" hidden></select>
              <input class="cj-cls-search" type="search" placeholder="搜索班级名称" autocomplete="off" />
            </div>
            <div class="cj-cls-list" role="listbox" aria-label="晨计班级列表"></div>
          </div>

          <div class="cj-cls-pane cj-cls-pane-right">
            <div class="cj-cls-preview-head">
              <h3 class="cj-cls-preview-title">学生名单预览</h3>
              <span class="cj-cls-preview-count"></span>
            </div>
            <div class="cj-cls-roster-box">
              <div class="cj-cls-empty">请在左侧选择一个班级，查看学生名单。</div>
            </div>
            <div class="cj-cls-name-edit" hidden>
              <label for="cjClsTargetName">导入后的班级名称（可修改）</label>
              <input id="cjClsTargetName" class="cj-cls-target-name" type="text" maxlength="40" autocomplete="off" />
              <p class="cj-cls-name-warn" hidden></p>
            </div>
          </div>
        </div>

        <footer class="cj-cls-foot">
          <button type="button" class="cj-cls-btn cj-cls-cancel">取消</button>
          <button type="button" class="cj-cls-btn cj-cls-btn-primary cj-cls-import" disabled>导入该班级</button>
        </footer>
      </section>
    `;

    root.appendChild(overlay);

    const statusEl = overlay.querySelector('.cj-cls-status');
    const refreshBtn = overlay.querySelector('.cj-cls-refresh');
    const switchAccountBtn = overlay.querySelector('.cj-cls-switch-account');
    const closeBtn = overlay.querySelector('.cj-cls-close');
    const credsPane = overlay.querySelector('.cj-cls-creds');
    const accountInput = overlay.querySelector('.cj-cls-account');
    const passwordInput = overlay.querySelector('.cj-cls-password');
    const loginBtn = overlay.querySelector('.cj-cls-login');
    const mainPane = overlay.querySelector('.cj-cls-main');
    const tabMine = overlay.querySelector('[data-scope="mine"]');
    const tabAll = overlay.querySelector('[data-scope="all"]');
    const gradeSelect = overlay.querySelector('.cj-cls-grade');
    const searchInput = overlay.querySelector('.cj-cls-search');
    const listEl = overlay.querySelector('.cj-cls-list');
    const previewTitleEl = overlay.querySelector('.cj-cls-preview-title');
    const previewCountEl = overlay.querySelector('.cj-cls-preview-count');
    const rosterBox = overlay.querySelector('.cj-cls-roster-box');
    const nameEditWrap = overlay.querySelector('.cj-cls-name-edit');
    const targetNameInput = overlay.querySelector('.cj-cls-target-name');
    const nameWarnEl = overlay.querySelector('.cj-cls-name-warn');
    const cancelBtn = overlay.querySelector('.cj-cls-cancel');
    const importBtn = overlay.querySelector('.cj-cls-import');

    let closed = false;
    let scope = 'mine';
    let selectedClass = null;
    let selectedStudents = [];
    let loadingStudents = false;
    let importing = false;
    let listController = null;
    let studentController = null;
    let studentReqId = 0;

    const existingList = Array.isArray(existingClasses) ? existingClasses : [];
    const findExistingByName = name => {
      const clean = String(name || '').trim();
      if (!clean) return null;
      return existingList.find(item => item && item.name === clean) || null;
    };

    function setStatus(text, { error = false } = {}) {
      statusEl.textContent = text;
      statusEl.classList.toggle('is-error', error);
    }

    function finish(result) {
      if (closed) return;
      closed = true;
      listController?.abort();
      studentController?.abort();
      document.removeEventListener('keydown', onKeyDown, true);
      overlay.remove();
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
      resolve(result);
    }

    function onKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!importing) finish(null);
      }
    }
    document.addEventListener('keydown', onKeyDown, true);

    function showCredentials({ account = '', message = '' } = {}) {
      credsPane.hidden = false;
      mainPane.hidden = true;
      refreshBtn.hidden = true;
      switchAccountBtn.hidden = true;
      importBtn.disabled = true;
      if (account) accountInput.value = account;
      passwordInput.value = '';
      loginBtn.disabled = false;
      loginBtn.textContent = '登录晨计';
      setStatus(message || '请输入你的晨计账号和密码', { error: Boolean(message && !message.includes('首次')) });
      setTimeout(() => (accountInput.value ? passwordInput : accountInput).focus(), 30);
    }

    function updateImportState() {
      if (importing) {
        importBtn.disabled = true;
        importBtn.textContent = '正在导入…';
        return;
      }
      if (!selectedClass || loadingStudents || !selectedStudents.length) {
        importBtn.disabled = true;
        importBtn.textContent = '导入该班级';
        nameWarnEl.hidden = true;
        return;
      }
      const cleanName = targetNameInput.value.trim();
      const matched = findExistingByName(cleanName);
      if (matched) {
        nameWarnEl.hidden = false;
        nameWarnEl.textContent = `已有同名班级（当前 ${matched.students?.length || 0} 人），导入将更新其学生名单；也可修改上方名称以新建班级。`;
        importBtn.textContent = `更新班级名单（${selectedStudents.length} 人）`;
      } else {
        nameWarnEl.hidden = true;
        importBtn.textContent = `导入该班级（${selectedStudents.length} 人）`;
      }
      importBtn.disabled = !cleanName;
    }

    function renderRosterPreview() {
      if (!selectedClass) {
        previewTitleEl.textContent = '学生名单预览';
        previewCountEl.textContent = '';
        rosterBox.innerHTML = '<div class="cj-cls-empty">请在左侧选择一个班级，查看学生名单。</div>';
        nameEditWrap.hidden = true;
        updateImportState();
        return;
      }
      previewTitleEl.textContent = selectedClass.displayName;
      nameEditWrap.hidden = false;
      if (loadingStudents) {
        previewCountEl.textContent = '读取中…';
        rosterBox.innerHTML = '<div class="cj-cls-empty">正在从晨计读取学生名单…</div>';
        updateImportState();
        return;
      }
      previewCountEl.textContent = `共 ${selectedStudents.length} 人`;
      if (!selectedStudents.length) {
        rosterBox.innerHTML = '<div class="cj-cls-empty">该班级在晨计当前学年暂无在读学生。</div>';
        updateImportState();
        return;
      }
      const grid = document.createElement('div');
      grid.className = 'cj-cls-roster-grid';
      for (const student of selectedStudents) {
        const row = document.createElement('div');
        row.className = 'cj-cls-student';
        const no = document.createElement('span');
        no.className = 'cj-cls-student-no';
        no.textContent = student.number;
        const name = document.createElement('span');
        name.className = 'cj-cls-student-name';
        name.textContent = student.name;
        name.title = `${student.number} ${student.name}`;
        row.append(no, name);
        grid.appendChild(row);
      }
      rosterBox.replaceChildren(grid);
      updateImportState();
    }

    async function selectClass(item) {
      if (!item || importing) return;
      selectedClass = item;
      targetNameInput.value = item.displayName.slice(0, 40);
      renderClassList();

      const cached = importerCache.studentsByClass.get(item.id);
      if (cached && isFresh(cached.at)) {
        loadingStudents = false;
        selectedStudents = cached.students;
        renderRosterPreview();
        return;
      }

      studentController?.abort();
      studentController = new AbortController();
      const reqId = ++studentReqId;
      loadingStudents = true;
      selectedStudents = [];
      renderRosterPreview();

      try {
        const res = await loadChenjiClassStudents({
          session: importerCache.session,
          schoolYear: importerCache.schoolYear,
          classItem: item,
          signal: studentController.signal
        });
        if (closed || reqId !== studentReqId) return;
        loadingStudents = false;
        selectedStudents = res.students;
        importerCache.studentsByClass.set(item.id, { students: res.students, at: Date.now() });
        renderRosterPreview();
      } catch (error) {
        if (closed || reqId !== studentReqId || error?.name === 'AbortError') return;
        loadingStudents = false;
        selectedStudents = [];
        previewCountEl.textContent = '读取失败';
        rosterBox.innerHTML = `<div class="cj-cls-empty">${String(error?.message || '读取学生名单失败').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</div>`;
        updateImportState();
      }
    }

    function renderClassList() {
      const mineList = importerCache.classes.filter(c => c.isMine);
      const allList = importerCache.classes;
      tabMine.textContent = `我的任教班级 (${mineList.length})`;
      tabAll.textContent = `全校班级 (${allList.length})`;
      tabMine.hidden = !mineList.length;
      if (!mineList.length && scope === 'mine') scope = 'all';
      tabMine.classList.toggle('is-active', scope === 'mine');
      tabAll.classList.toggle('is-active', scope === 'all');

      const showGrade = scope === 'all' && importerCache.grades.length > 1;
      gradeSelect.hidden = !showGrade;

      const selectedGrade = showGrade ? gradeSelect.value : '';
      const query = searchInput.value.trim().toLowerCase();
      const base = scope === 'mine' ? mineList : allList;
      const filtered = base.filter(item => {
        if (selectedGrade && item.gradeName !== selectedGrade) return false;
        if (!query) return true;
        return item.displayName.toLowerCase().includes(query)
          || item.name.toLowerCase().includes(query)
          || item.gradeName.toLowerCase().includes(query);
      });

      if (!filtered.length) {
        listEl.innerHTML = '<div class="cj-cls-empty">没有匹配的班级。</div>';
        return;
      }

      const frag = document.createDocumentFragment();
      for (const item of filtered) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cj-cls-item';
        if (selectedClass?.id === item.id) btn.classList.add('is-selected');
        const left = document.createElement('div');
        const nameEl = document.createElement('div');
        nameEl.className = 'cj-cls-item-name';
        nameEl.textContent = item.displayName;
        left.appendChild(nameEl);

        const tags = [...item.tags];
        if (!tags.length && item.classType === 6) tags.push('行政班');
        else if (!tags.length && item.classType === 7) tags.push('教学班');
        const already = Boolean(findExistingByName(item.displayName));
        if (tags.length || already) {
          const tagRow = document.createElement('div');
          tagRow.className = 'cj-cls-item-tags';
          for (const text of tags) {
            const t = document.createElement('span');
            t.className = 'cj-cls-tag';
            t.textContent = text;
            tagRow.appendChild(t);
          }
          if (already) {
            const imp = document.createElement('span');
            imp.className = 'cj-cls-tag is-imported';
            imp.textContent = '已导入';
            tagRow.appendChild(imp);
          }
          left.appendChild(tagRow);
        }
        btn.appendChild(left);
        btn.addEventListener('click', () => { void selectClass(item); });
        frag.appendChild(btn);
      }
      listEl.replaceChildren(frag);
    }

    function showClassBrowser() {
      credsPane.hidden = true;
      mainPane.hidden = false;
      refreshBtn.hidden = false;
      switchAccountBtn.hidden = false;
      refreshBtn.disabled = false;
      const who = importerCache.session?.userName ? `${importerCache.session.userName} · ` : '';
      setStatus(`${who}${importerCache.schoolYearName} · 共 ${importerCache.classes.length} 个班级`);

      gradeSelect.replaceChildren(
        new Option('全部年级', ''),
        ...importerCache.grades.map(g => new Option(g, g))
      );
      const mineList = importerCache.classes.filter(c => c.isMine);
      scope = mineList.length ? 'mine' : 'all';
      renderClassList();
      if (!selectedClass && importerCache.classes.length) {
        const first = mineList[0] || importerCache.classes[0];
        if (first) void selectClass(first);
      } else {
        renderRosterPreview();
      }
    }

    async function loadClasses({ force = false, account, password } = {}) {
      if (!force && !account && !password && importerCache.session && importerCache.classes.length && isFresh(importerCache.loadedAt)) {
        showClassBrowser();
        return;
      }
      listController?.abort();
      listController = new AbortController();
      refreshBtn.disabled = true;
      setStatus(account ? '正在登录晨计并获取班级列表…' : '正在连接晨计并获取班级列表…');
      if (account) {
        loginBtn.disabled = true;
        loginBtn.textContent = '正在登录…';
      }
      try {
        const res = await loadChenjiRosterClasses({
          apiBase,
          token,
          session: force || account ? null : importerCache.session,
          signal: listController.signal,
          account,
          password
        });
        if (closed) return;
        importerCache.session = res.session;
        importerCache.schoolYear = res.schoolYear;
        importerCache.schoolYearName = res.schoolYearName;
        importerCache.grades = res.grades;
        importerCache.classes = res.classes;
        importerCache.loadedAt = Date.now();
        if (force || account) {
          importerCache.studentsByClass.clear();
          selectedClass = null;
          selectedStudents = [];
        }
        if (!res.classes.length) {
          credsPane.hidden = true;
          mainPane.hidden = false;
          refreshBtn.hidden = false;
          switchAccountBtn.hidden = false;
          refreshBtn.disabled = false;
          setStatus('未读取到晨计班级，请确认当前账号已绑定学校和班级。', { error: true });
          listEl.innerHTML = '<div class="cj-cls-empty">暂无可导入的晨计班级。</div>';
          return;
        }
        showClassBrowser();
      } catch (error) {
        if (closed || error?.name === 'AbortError') return;
        refreshBtn.disabled = false;
        if (error?.needsCredentials || error?.code === 'CHENJI_CREDENTIALS_REQUIRED' || error?.authFailed) {
          showCredentials({ account: error.account || account || '', message: error.message });
          return;
        }
        if (!credsPane.hidden) {
          loginBtn.disabled = false;
          loginBtn.textContent = '登录晨计';
        }
        setStatus(error?.message || '读取晨计班级失败，请重试', { error: true });
      }
    }

    async function handleImport() {
      if (importing || !selectedClass || !selectedStudents.length) return;
      const cleanName = targetNameInput.value.trim();
      if (!cleanName) return;
      const existingClass = findExistingByName(cleanName);
      importing = true;
      updateImportState();
      setStatus(`正在保存「${cleanName}」（${selectedStudents.length} 人）到你的班级库…`);
      try {
        const result = await saveImportedClassToMyClass({
          apiBase,
          token,
          className: cleanName,
          students: selectedStudents,
          existingClass
        });
        if (closed) return;
        finish({ item: result.item, updated: result.updated, studentCount: selectedStudents.length });
      } catch (error) {
        if (closed) return;
        importing = false;
        updateImportState();
        setStatus(error?.message || '保存班级失败，请重试', { error: true });
      }
    }

    loginBtn.addEventListener('click', () => {
      const account = accountInput.value.trim();
      const password = passwordInput.value;
      if (!account || !password) {
        setStatus('请输入完整的晨计账号和密码', { error: true });
        return;
      }
      void loadClasses({ force: true, account, password });
    });
    for (const input of [accountInput, passwordInput]) {
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          loginBtn.click();
        }
      });
    }
    refreshBtn.addEventListener('click', () => { void loadClasses({ force: true }); });
    switchAccountBtn.addEventListener('click', () => {
      showCredentials({ account: importerCache.session?.account || '', message: '请输入要切换的晨计账号和密码' });
    });
    tabMine.addEventListener('click', () => { scope = 'mine'; renderClassList(); });
    tabAll.addEventListener('click', () => { scope = 'all'; renderClassList(); });
    gradeSelect.addEventListener('change', renderClassList);
    searchInput.addEventListener('input', renderClassList);
    targetNameInput.addEventListener('input', updateImportState);
    importBtn.addEventListener('click', () => { void handleImport(); });
    cancelBtn.addEventListener('click', () => { if (!importing) finish(null); });
    closeBtn.addEventListener('click', () => { if (!importing) finish(null); });
    overlay.addEventListener('click', event => {
      if (event.target === overlay && !importing) finish(null);
    });

    void loadClasses();
  });
}
