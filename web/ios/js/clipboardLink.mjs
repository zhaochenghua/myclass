const HANDLED_STORAGE_KEY = 'myclass.clipboard.handled';

const SHARE_NOISE_RE = /(?:复制(?:此链接|整段文字|口令|本条信息)?(?:，|,)?)?(?:打开|前往)?(?:哔哩哔哩|B站|bilibili|抖音|小红书|快手|微信|微博|知乎|西瓜视频|腾讯视频|优酷|爱奇艺|夸克|百度网盘)?(?:App|APP)?(?:直接)?(?:观看|查看|搜索|打开)?(?:视频|内容|链接)?/gu;

function cleanShareTitle(raw) {
  return String(raw || '')
    .replace(/-哔哩哔哩$/u, '')
    .replace(/^[：:\-—\s#]+|[：:\-—\s]+$/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 50);
}

export function parseClipboardLink(text) {
  const source = String(text || '');
  // 遇到空白、引号、中文字符或全角标点立即截止，避免把“https://b23.tv/xxx复制打开哔哩哔哩”里的中文吞进 URL
  const match = /https?:\/\/[^\s<>"'【】（）《》「」『』，。！？；：、\u4e00-\u9fff\u3000]+/i.exec(source);
  if (!match) return null;
  const raw = match[0].replace(/[.,;:!?)'"\]。，；！？）》」』]+$/u, '');
  if (raw.length > 8192) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol)) return null;

  const bracketed = /【([^】]+)】/u.exec(source)?.[1] || /《([^》]+)》/u.exec(source)?.[1] || '';
  const remainder = (source.slice(0, match.index) + '\n' + source.slice(match.index + match[0].length))
    .split(/\r?\n/)
    .map(line => line.replace(SHARE_NOISE_RE, '').trim())
    .find(line => line.replace(/^[：:\-—\s#]+|[：:\-—\s]+$/gu, '').length >= 2) || '';
  const title = cleanShareTitle(bracketed || remainder);
  return { url: url.href, title };
}

function readHandledKey() {
  try { return localStorage.getItem(HANDLED_STORAGE_KEY) || ''; } catch { return ''; }
}

function writeHandledKey(key) {
  if (!key) return;
  try { localStorage.setItem(HANDLED_STORAGE_KEY, key); } catch { /* ignore */ }
}

function readNativeClipboard() {
  const fn = window.MyClassNative?.readClipboard;
  if (typeof fn !== 'function') return null;
  try {
    const raw = fn.call(window.MyClassNative);
    if (!raw) return { text: '', timestamp: 0 };
    if (typeof raw === 'string' && raw.startsWith('{')) {
      const parsed = JSON.parse(raw);
      return {
        text: String(parsed?.text || ''),
        timestamp: Number(parsed?.timestamp) || 0
      };
    }
    return { text: String(raw), timestamp: 0 };
  } catch {
    return null;
  }
}

export function setupClipboardLink({ getSession, canAutoPrompt = () => true, onSaved }) {
  const $ = id => document.getElementById(id);
  const modal = $('clipboardDialog'), source = $('clipboardText'), title = $('clipboardName');
  const status = $('clipboardStatus'), save = $('clipboardSave'), check = $('clipboardCheck');
  let session = null, generation = 0, candidate = null, busy = false, uploadId = null, previousFocus = null;
  let pendingHandledKey = '';
  let autoChecking = false;
  let inputInspectTimer = 0;
  let deferredManualText = '';

  const current = () => session && getSession().token === session.token && getSession().apiBase === session.apiBase;

  function controls() {
    source.disabled = busy; title.disabled = busy; check.disabled = busy;
    save.disabled = busy || !candidate;
    $('clipboardRead').disabled = busy;
    $('clipboardClose').disabled = busy;
  }

  function close() {
    if (busy) return;
    if (pendingHandledKey) {
      writeHandledKey(pendingHandledKey);
      pendingHandledKey = '';
    }
    clearTimeout(inputInspectTimer);
    inputInspectTimer = 0;
    generation++; modal.hidden = true; candidate = null; session = null;
    previousFocus?.focus();
  }

  async function requestWithSession(sess, path, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(sess.apiBase + path, {
        ...options,
        cache: 'no-store',
        signal: controller.signal,
        headers: { Authorization: `Bearer ${sess.token}`, 'Content-Type': 'application/json', ...options.headers }
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(response.status === 401 ? '登录已过期，请重新登录' : data.error || `请求失败：HTTP ${response.status}`);
      return data;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('网络请求超时，请重试');
      throw error;
    } finally { clearTimeout(timeout); }
  }

  async function request(path, options = {}) {
    if (!current()) throw new Error('登录状态已变化，请关闭后重新打开');
    const data = await requestWithSession(session, path, options);
    if (!current()) throw new Error('登录状态已变化，请关闭后重新打开');
    return data;
  }

  async function inspect() {
    if (busy || modal.hidden) return;
    clearTimeout(inputInspectTimer);
    inputInspectTimer = 0;
    candidate = null; uploadId = null; title.value = '';
    const parsed = parseClipboardLink(source.value);
    if (!parsed) { status.textContent = '没有找到有效的 HTTP/HTTPS 链接，请粘贴链接或分享文案。'; controls(); return; }
    const epoch = ++generation;
    busy = true; controls(); status.textContent = '正在检查服务器是否已保存…';
    try {
      const data = await request('/courseware/link/exists?url=' + encodeURIComponent(parsed.url));
      if (epoch !== generation) return;
      if (data.exists) status.textContent = '该链接已在当前账号的服务器列表中，无需重复上传。';
      else {
        candidate = parsed;
        title.value = parsed.title;
        uploadId = globalThis.crypto?.randomUUID?.() || `ios-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        status.textContent = '该链接尚未保存。请确认显示名称，再上传到服务器列表。';
      }
    } catch (error) { if (epoch === generation) status.textContent = error.message; }
    finally { if (epoch === generation) { busy = false; controls(); } }
  }

  async function readClipboard() {
    // Keep readText() in the click call stack: Safari requires user activation.
    const epoch = generation;
    candidate = null; uploadId = null; title.value = ''; controls();
    let timer;
    busy = true; controls(); status.textContent = '正在读取剪贴板…';
    try {
      const nativeClip = readNativeClipboard();
      let text;
      if (nativeClip !== null) {
        text = nativeClip.text;
      } else {
        if (!navigator.clipboard?.readText) throw new Error('unavailable');
        status.textContent = '请允许读取剪贴板；也可关闭提示后手动粘贴。';
        text = await Promise.race([
          navigator.clipboard.readText(),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 12000); })
        ]);
      }
      if (epoch !== generation) return;
      source.value = text; busy = false;
      await inspect();
    } catch {
      if (epoch === generation) status.textContent = '无法直接读取。请在上方输入框长按“粘贴”，即可自动识别链接。';
    } finally { clearTimeout(timer); if (epoch === generation) { busy = false; controls(); } }
  }

  function open({ prefillText = '', prefillCandidate = null, handledKey = '' } = {}) {
    session = { ...getSession() };
    if (!session.token) return;
    generation++;
    previousFocus = document.activeElement;
    source.value = prefillText;
    title.value = prefillCandidate?.title || '';
    candidate = prefillCandidate || null;
    uploadId = prefillCandidate
      ? (globalThis.crypto?.randomUUID?.() || `ios-${Date.now()}-${Math.random().toString(36).slice(2)}`)
      : null;
    pendingHandledKey = handledKey || '';
    busy = false;
    modal.hidden = false;
    if (prefillCandidate) {
      status.textContent = '检测到剪贴板中的新链接，请确认显示名称后保存到服务器列表。';
      controls();
      (title.value ? save : title).focus();
      return;
    }
    controls();
    $('clipboardClose').focus();
    if (prefillText) void inspect();
    else void readClipboard();
  }

  async function readClipboardSilently() {
    const nativeClip = readNativeClipboard();
    if (nativeClip !== null) return nativeClip;
    if (!navigator.clipboard?.readText || !navigator.permissions?.query) return null;
    try {
      const perm = await navigator.permissions.query({ name: 'clipboard-read' });
      if (perm.state !== 'granted') return null;
      const text = await navigator.clipboard.readText();
      return { text: String(text || ''), timestamp: 0 };
    } catch {
      return null;
    }
  }

  /**
   * 静默检测剪贴板中的链接：
   * - 仅在安全界面（首页/菜单/课件列表等）自动弹出，不打断直播、播课件、录课与备课；
   * - 同一账号、同一条剪贴板内容（含已保存或用户点关闭的）不重复弹窗；
   * - manual=true 时用于外部应用“分享链接给 MyClass”，直接打开弹窗并检查。
   */
  async function checkAuto({ text, timestamp = 0, manual = false } = {}) {
    if (autoChecking) return;
    const sess = { ...getSession() };
    if (!sess.token || !sess.apiBase) {
      if (manual && text) deferredManualText = String(text);
      return;
    }
    if (deferredManualText && text === undefined && !manual) {
      text = deferredManualText;
      deferredManualText = '';
      manual = true;
    }
    if (!manual && (!modal.hidden || busy || !canAutoPrompt())) return;

    autoChecking = true;
    try {
      let clipText = text;
      let clipTs = Number(timestamp) || 0;
      if (clipText === undefined) {
        const read = await readClipboardSilently();
        if (!read?.text) return;
        clipText = read.text;
        clipTs = Number(read.timestamp) || 0;
      }
      const parsed = parseClipboardLink(clipText);
      if (!parsed) return;

      if (manual) {
        if (!modal.hidden && busy) return;
        open({ prefillText: clipText });
        return;
      }

      const ownerKey = sess.ownerKey || sess.token.slice(0, 16);
      const handledKey = `${ownerKey}|${clipTs}|${parsed.url}`;
      if (readHandledKey() === handledKey) return;

      const data = await requestWithSession(sess, '/courseware/link/exists?url=' + encodeURIComponent(parsed.url));
      const latest = getSession();
      if (latest.token !== sess.token || latest.apiBase !== sess.apiBase) return;
      if (data?.exists) {
        writeHandledKey(handledKey);
        return;
      }
      if (!modal.hidden || busy || !canAutoPrompt()) return;
      open({ prefillText: clipText, prefillCandidate: parsed, handledKey });
    } catch {
      // 网络失败不消费剪贴板，下次聚焦再试
    } finally {
      autoChecking = false;
    }
  }

  document.querySelectorAll('[data-clipboard-link]').forEach(button => button.addEventListener('click', () => open()));
  $('clipboardRead').addEventListener('click', readClipboard);
  check.addEventListener('click', inspect);
  source.addEventListener('input', () => {
    candidate = null; title.value = ''; uploadId = null;
    clearTimeout(inputInspectTimer);
    if (parseClipboardLink(source.value)) {
      status.textContent = '已识别到链接，正在自动检查…';
      controls();
      inputInspectTimer = window.setTimeout(() => { void inspect(); }, 300);
    } else {
      status.textContent = '粘贴后将自动识别链接，或点击“检查链接”。';
      controls();
    }
  });
  source.addEventListener('paste', () => setTimeout(inspect, 0));
  save.addEventListener('click', async () => {
    if (busy || !candidate) return;
    const name = title.value.trim();
    if (!name) { status.textContent = '请填写链接显示名称。'; title.focus(); return; }
    busy = true; controls(); status.textContent = '正在保存…';
    try {
      await request('/courseware/link', { method: 'POST', headers: { 'X-Upload-Id': uploadId }, body: JSON.stringify({ title: name, url: candidate.url }) });
      if (pendingHandledKey) {
        writeHandledKey(pendingHandledKey);
        pendingHandledKey = '';
      }
      candidate = null;
      status.textContent = '已保存到服务器列表，可在“课件管理”中查看。';
      Promise.resolve().then(() => onSaved?.()).catch(console.error);
    } catch (error) { status.textContent = `${error.message}。可重试，重复提交不会新增相同链接。`; }
    finally { busy = false; controls(); }
  });
  $('clipboardClose').addEventListener('click', close);
  modal.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key === 'Tab') {
      const nodes = [...modal.querySelectorAll('button, input, textarea')].filter(node => !node.disabled);
      const first = nodes[0], last = nodes.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });

  // 切回网页或标签页重新可见时自动检查剪贴板链接
  window.addEventListener('focus', () => { void checkAuto(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkAuto();
  });

  return { open, checkAuto };
}
