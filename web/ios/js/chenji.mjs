// 晨计数据抓取（完全在手机/平板浏览器端执行，支持后端纯断网内网运行）。
// 登录、考试、班级、试题、作答分布与试题图片均由前端直接请求晨计平台；
// 后端仅负责加密存取当前教师的晨计账号密码，以及把前端汇总好的数据和图片渲染成 PDF 课件。

export const CHENJI_ORIGIN = 'https://teacher.chenji100.com';
const CHENJI_APP_ID = '5';
const IMAGE_HOST_SUFFIXES = ['chenji100.com', 'volces.com', 'aliyuncs.com', 'myqcloud.com', 'qcloud.com'];
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PREFETCH_IMAGES = 200;

function abortError() {
  const error = new Error('已取消');
  error.name = 'AbortError';
  return error;
}

function linkedSignal(parent, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const forward = () => controller.abort();
  if (parent) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener('abort', forward, { once: true });
  }
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup() {
      clearTimeout(timer);
      parent?.removeEventListener('abort', forward);
    }
  };
}

async function requestJson(url, options, { parent, timeoutMs = 30000, timeoutMessage, networkMessage } = {}) {
  const guard = linkedSignal(parent, timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: guard.signal, cache: 'no-store' });
    let payload = null;
    try { payload = await response.json(); } catch { payload = null; }
    if (!response.ok) {
      const error = new Error(payload?.error || payload?.message || `请求失败：HTTP ${response.status}`);
      error.status = response.status;
      error.code = payload?.code || '';
      error.needsCredentials = payload?.needsCredentials === true;
      error.account = payload?.account || '';
      throw error;
    }
    return payload;
  } catch (error) {
    if (parent?.aborted) throw abortError();
    if (guard.timedOut()) {
      const timeoutError = new Error(timeoutMessage || '请求超时，请稍后重试');
      timeoutError.isTimeout = true;
      throw timeoutError;
    }
    if (error?.status) throw error;
    if (error?.name === 'AbortError') throw abortError();
    if (networkMessage) {
      if (error instanceof TypeError || /fetch|network|load failed/i.test(error?.message || '')) {
        const netError = new Error(networkMessage);
        netError.isNetworkError = true;
        throw netError;
      }
      throw error;
    }
    throw error;
  } finally {
    guard.cleanup();
  }
}

async function chenjiPost(session, pathname, body, { signal, timeoutMs = 30000 } = {}) {
  const url = new URL(CHENJI_ORIGIN + pathname);
  url.searchParams.set('tenant_id', session.tenantId);
  const payload = await requestJson(url.href, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-APP-ID': CHENJI_APP_ID,
      'X-TOKEN': session.token
    },
    body: JSON.stringify(body)
  }, {
    parent: signal,
    timeoutMs,
    timeoutMessage: '连接晨计平台超时，请检查手机/平板的网络后重试',
    networkMessage: '无法连接晨计平台，请确认设备能访问 teacher.chenji100.com'
  });
  const code = Number(payload?.code);
  if (code !== 200 && code !== 0) {
    if (code === 401) throw new Error('晨计登录已过期，请关闭后重新打开重试');
    throw new Error(payload?.message || `晨计接口返回异常（${payload?.code ?? '未知'}）`);
  }
  return payload?.data ?? payload;
}

function base64ToBytes(base64) {
  const clean = String(base64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes) {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function readDerNode(bytes, offset) {
  if (offset >= bytes.length) throw new Error('无效公钥格式');
  const tag = bytes[offset++];
  let length = bytes[offset++];
  if (length === undefined) throw new Error('无效公钥长度');
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count < 1 || count > 4 || offset + count > bytes.length) throw new Error('无效公钥长度字段');
    length = 0;
    for (let i = 0; i < count; i++) length = (length << 8) | bytes[offset++];
  }
  const start = offset;
  const end = start + length;
  if (end > bytes.length) throw new Error('公钥数据截断');
  return { tag, start, end, next: end };
}

function bytesToBigInt(bytes) {
  let result = 0n;
  for (const byte of bytes) result = (result << 8n) | BigInt(byte);
  return result;
}

function bigIntToBytes(value, size) {
  const out = new Uint8Array(size);
  let current = value;
  for (let i = size - 1; i >= 0; i--) {
    out[i] = Number(current & 0xffn);
    current >>= 8n;
  }
  return out;
}

function modPow(base, exponent, modulus) {
  let result = 1n;
  let b = base % modulus;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    e >>= 1n;
    b = (b * b) % modulus;
  }
  return result;
}

function parseRsaPublicKeyPem(pem) {
  const body = String(pem || '')
    .replace(/-----BEGIN [A-Z ]+-----/g, '')
    .replace(/-----END [A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  const der = base64ToBytes(body);
  const outer = readDerNode(der, 0);
  if (outer.tag !== 0x30) throw new Error('公钥根节点不是 SEQUENCE');
  const first = readDerNode(der, outer.start);
  let keyBytes = der;
  let keyOffset = outer.start;
  if (first.tag === 0x30) {
    // SubjectPublicKeyInfo (SPKI): SEQUENCE { AlgorithmIdentifier, BIT STRING }
    const bitString = readDerNode(der, first.next);
    if (bitString.tag !== 0x03 || bitString.end <= bitString.start + 1) {
      throw new Error('SPKI 公钥缺少 BIT STRING');
    }
    keyBytes = der.subarray(bitString.start + 1, bitString.end);
    const inner = readDerNode(keyBytes, 0);
    if (inner.tag !== 0x30) throw new Error('RSA 公钥体不是 SEQUENCE');
    keyOffset = inner.start;
  }
  const modNode = readDerNode(keyBytes, keyOffset);
  const expNode = readDerNode(keyBytes, modNode.next);
  if (modNode.tag !== 0x02 || expNode.tag !== 0x02) throw new Error('RSA 公钥缺少模数或指数');
  const modulus = bytesToBigInt(keyBytes.subarray(modNode.start, modNode.end));
  const exponent = bytesToBigInt(keyBytes.subarray(expNode.start, expNode.end));
  const keySize = Math.ceil(modulus.toString(2).length / 8);
  if (keySize < 64) throw new Error('RSA 公钥长度异常');
  return { modulus, exponent, keySize };
}

export function encryptPasswordWithRsaPem(password, pem) {
  const { modulus, exponent, keySize } = parseRsaPublicKeyPem(pem);
  const message = new TextEncoder().encode(String(password ?? ''));
  const psLen = keySize - message.length - 3;
  if (psLen < 8) throw new Error('密码过长，无法使用公钥加密');
  const padded = new Uint8Array(keySize);
  padded[0] = 0x00;
  padded[1] = 0x02;
  const randomBuf = new Uint8Array(psLen * 2);
  let filled = 0;
  while (filled < psLen) {
    globalThis.crypto.getRandomValues(randomBuf);
    for (let i = 0; i < randomBuf.length && filled < psLen; i++) {
      if (randomBuf[i] !== 0) padded[2 + filled++] = randomBuf[i];
    }
  }
  padded[2 + psLen] = 0x00;
  padded.set(message, 3 + psLen);
  const encrypted = modPow(bytesToBigInt(padded), exponent, modulus);
  return bytesToBase64(bigIntToBytes(encrypted, keySize));
}

function isNetworkFailure(error) {
  if (!error) return false;
  if (error.name === 'AbortError' || error.isNetworkError || error.isTimeout) return true;
  return !error.status;
}

async function chenjiDirectRequest(pathname, { method = 'POST', body, token, signal, timeoutMs = 20000 } = {}) {
  const headers = { 'X-APP-ID': CHENJI_APP_ID };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['X-TOKEN'] = token;
  return requestJson(`${CHENJI_ORIGIN}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  }, {
    parent: signal,
    timeoutMs,
    timeoutMessage: '连接晨计平台超时，请检查手机/平板的网络后重试',
    networkMessage: '无法连接晨计平台，请确认手机/平板能访问外网（teacher.chenji100.com）'
  });
}

export async function loginChenjiDirectly(account, password, { signal } = {}) {
  let login = null;
  let lastErrorMessage = '';
  try {
    login = await chenjiDirectRequest('/api/organization/auth/account_password_login', {
      body: { account_or_mobile: account, password },
      signal
    });
  } catch (error) {
    if (isNetworkFailure(error)) throw error;
    lastErrorMessage = error.message || '';
  }
  let token = login?.data?.token;
  if (!token) {
    // 明文若被服务端拒绝，按官网做法用 RSA 公钥加密密码后再试一次。
    let config = null;
    try {
      config = await chenjiDirectRequest('/api/infra/kms/frontier/get_config', {
        body: { key: 'password_rsa_pub' },
        signal
      });
    } catch (error) {
      if (isNetworkFailure(error)) throw error;
    }
    const pem = typeof config?.data === 'string' ? config.data.trim() : '';
    if (config?.code === 200 && pem.includes('PUBLIC KEY')) {
      try {
        const encrypted = encryptPasswordWithRsaPem(password, pem);
        const retry = await chenjiDirectRequest('/api/organization/auth/account_password_login', {
          body: { account_or_mobile: account, password: encrypted },
          signal
        });
        token = retry?.data?.token;
        if (!token && (retry?.message || retry?.data?.auth_msg)) {
          lastErrorMessage = retry.message || retry.data.auth_msg;
        }
      } catch (error) {
        if (isNetworkFailure(error)) throw error;
        lastErrorMessage = error.message || lastErrorMessage;
      }
    }
  }
  if (!token) {
    const message = login?.message || login?.data?.auth_msg || lastErrorMessage || '账号或密码错误';
    const error = new Error(`晨计登录失败：${message}`);
    error.authFailed = true;
    throw error;
  }

  const auth = await chenjiDirectRequest('/api/organization/auth', { method: 'GET', token, signal });
  if (auth?.code !== 200 || !auth?.data) {
    throw new Error(auth?.message || '晨计登录状态读取失败');
  }
  const tenantId = String(auth.data.select_tenant_id || '');
  if (!tenantId) throw new Error('晨计账号未选择学校，无法读取考试列表');

  const info = await chenjiDirectRequest(
    `/api/organization/account/get_tenant_user_info?tenant_id=${encodeURIComponent(tenantId)}`,
    { body: {}, token, signal }
  );
  const data = info?.data || {};
  const schoolId = String(data.school_info?.school_id || data.school_info?.id || '');
  const campusId = String(data.tenant_info?.tenant_id || tenantId);
  if (!schoolId) throw new Error('晨计账号缺少学校信息，无法读取考试列表');
  const relationList = Array.isArray(data.relation_info) ? data.relation_info : [];
  const subjectNames = [...new Set(relationList
    .map(item => String(item?.base_subject_name || item?.subject_name || '').trim())
    .filter(Boolean))];
  const relations = relationList
    .filter(item => item && String(item.class_id || '0') !== '0' && String(item.class_name || '').trim())
    .map(item => ({
      classId: String(item.class_id),
      className: String(item.class_name || '').trim(),
      gradeId: String(item.grade_id || '0'),
      gradeName: String(item.grade_name || item.base_grade_name || '').trim(),
      roleName: String(item.role_name || '').trim(),
      subjectName: String(item.base_subject_name || item.subject_name || '').trim()
    }));
  return {
    token,
    tenantId,
    schoolId,
    campusId,
    userName: String(data.institution_user_info?.name || auth.data.account_info?.name || ''),
    account,
    subjectNames,
    relations
  };
}

export async function requestChenjiSession({ apiBase, token, signal, account, password }) {
  const submitted = account !== undefined || password !== undefined;
  let creds;
  if (submitted) {
    const cleanAccount = String(account ?? '').trim();
    const cleanPassword = String(password ?? '');
    if (!cleanAccount || !cleanPassword) throw new Error('请输入完整的晨计账号和密码');
    if (cleanAccount.length > 100 || cleanPassword.length > 200) throw new Error('晨计账号或密码过长');
    creds = { account: cleanAccount, password: cleanPassword };
  } else {
    const saved = await requestJson(`${apiBase}/chenji/credentials`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` }
    }, {
      parent: signal,
      timeoutMs: 15000,
      timeoutMessage: '读取已保存的晨计账号超时，请稍后重试'
    });
    if (!saved?.account || !saved?.password) {
      const error = new Error('首次使用请输入你的晨计账号和密码');
      error.code = 'CHENJI_CREDENTIALS_REQUIRED';
      error.needsCredentials = true;
      throw error;
    }
    creds = { account: String(saved.account), password: String(saved.password) };
  }

  let session;
  try {
    session = await loginChenjiDirectly(creds.account, creds.password, { signal });
  } catch (error) {
    if (!submitted && error?.authFailed) {
      const relogin = new Error('晨计登录已失效，请重新输入你的晨计账号和密码');
      relogin.code = 'CHENJI_CREDENTIALS_REQUIRED';
      relogin.needsCredentials = true;
      relogin.account = creds.account;
      throw relogin;
    }
    throw error;
  }

  if (submitted) {
    await requestJson(`${apiBase}/chenji/credentials`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(creds)
    }, {
      parent: signal,
      timeoutMs: 15000,
      timeoutMessage: '保存晨计账号超时，请稍后重试'
    });
  }

  if (!session?.token || !session?.tenantId || !session?.schoolId) {
    throw new Error('晨计登录状态无效，请稍后重试');
  }
  return session;
}

function normalizeSubject(subject) {
  return {
    id: String(subject.id),
    name: String(subject.name || '').trim(),
    fullScore: String(subject.full_score || '').trim(),
    published: subject.is_published !== false
  };
}

export async function loadChenjiExams({ apiBase, token, signal, account, password }) {
  const session = await requestChenjiSession({ apiBase, token, signal, account, password });
  const filter = await chenjiPost(session, '/api/edu/halo/get_user_reports_filter', {
    school_id: session.schoolId,
    campus_id: session.campusId
  }, { signal, timeoutMs: 20000 }).catch(error => {
    if (error?.name === 'AbortError') throw error;
    // 过滤器只用于确定当前学年，失败时退回按今年查询。
    return null;
  });
  const schoolYear = Number(filter?.school_years?.[0]?.value) || new Date().getFullYear();
  const reports = [];
  for (let page = 1; page <= 5; page++) {
    const data = await chenjiPost(session, '/api/edu/halo/search_reports', {
      school_year: schoolYear,
      grade_id: '0',
      report_types: [1],
      page_no: page,
      limit: 100
    }, { signal, timeoutMs: 30000 });
    const list = Array.isArray(data?.reports) ? data.reports : [];
    reports.push(...list);
    const total = Number(data?.total) || 0;
    if (list.length < 100 || (total > 0 && reports.length >= total)) break;
  }
  const taught = (Array.isArray(session.subjectNames) ? session.subjectNames : [])
    .map(name => String(name).trim()).filter(Boolean);
  const taughtSet = new Set(taught);
  const exams = [];
  for (const report of reports) {
    if (!report || report.id == null) continue;
    const subjects = (Array.isArray(report.subjects) ? report.subjects : [])
      .filter(subject => subject && subject.id != null && subject.is_published !== false)
      .map(normalizeSubject)
      .filter(subject => subject.name && (!taughtSet.size || taughtSet.has(subject.name)));
    if (!subjects.length) continue;
    const groups = Array.isArray(report.config_groups) ? report.config_groups : [];
    const group = groups.find(item => item?.is_default) || groups[0];
    exams.push({
      id: String(report.id),
      name: String(report.name || '').trim() || `考试 ${report.id}`,
      gradeName: String(report.grade_name || report.base_grade_name || '').trim(),
      examTypeName: String(report.exam_type_name || '').trim(),
      updatedAt: Number(report.updated_at) || 0,
      configGroupId: String(group?.id || report.id),
      subjects
    });
  }
  return { session, schoolYear, exams };
}

function normalizeClass(item) {
  return {
    id: String(item.class_id || item.id || ''),
    name: String(item.class_name || item.name || '').trim(),
    uploaded: Number(item.upload_student_count) || 0,
    total: Number(item.should_student_count) || 0,
    // 行政班按班级维度（class_dim=1）取逐题，教学班（如“通选1/通学…”）按学科教学班维度（class_dim=2）取逐题。
    classDim: item.is_admin ? 1 : 2
  };
}

function classesFromMeta(meta, exam) {
  const byId = new Map();
  for (const label of Array.isArray(meta?.subject_labels) ? meta.subject_labels : []) {
    for (const subject of Array.isArray(label?.subjects) ? label.subjects : []) {
      const id = String(subject?.subject_id ?? '');
      if (id && !byId.has(id)) byId.set(id, subject);
    }
  }
  const subjects = exam.subjects.map(examSubject => {
    const metaSubject = byId.get(String(examSubject.id))
      || [...byId.values()].find(item => String(item?.subject_id) !== '0' && String(item?.subject_name || '').trim() === examSubject.name);
    // 必须使用本学科自己的班级名单和本学科人数；不能回退到“全部学科”的行政班名单，
    // 否则会漏掉“通选1/通学…”等教学班，并把全科人数误当成本场考试本学科人数。
    const own = Array.isArray(metaSubject?.class_list) ? metaSubject.class_list : [];
    const uploaded = own.filter(item => Number(item.upload_student_count) > 0);
    const visible = own.filter(item => item.is_visible);
    const picked = uploaded.length ? uploaded : (visible.length ? visible : own);
    const seen = new Set();
    const classes = picked.map(normalizeClass)
      .filter(item => item.id && item.name && !seen.has(item.id) && seen.add(item.id));
    return { id: examSubject.id, name: examSubject.name, fullScore: examSubject.fullScore, classes };
  }).filter(subject => subject.classes.length);
  return subjects;
}

export async function loadChenjiClasses({ session, exam, signal }) {
  const data = await chenjiPost(session, '/api/edu/halo/get_report_meta', {
    report_id: exam.id,
    config_group_id: exam.configGroupId,
    school_id: session.schoolId,
    campus_id: session.campusId,
    report_level: 1
  }, { signal, timeoutMs: 30000 });
  const meta = data?.meta;
  if (!meta) throw new Error('未读取到该考试的班级信息');
  const subjects = classesFromMeta(meta, exam);
  if (!subjects.length) throw new Error('该考试暂无已上传成绩的班级');
  return { version: String(meta.version || ''), subjects };
}

function collectQuestionNodes(tree) {
  const nodes = [];
  const seen = new Set();
  function walk(items, inheritedSection = '') {
    for (const node of Array.isArray(items) ? items : []) {
      if (node?.paper_question) {
        const key = String(node.question_id || node.paper_question.id || '');
        if (key && !seen.has(key)) {
          seen.add(key);
          nodes.push({ node, section: inheritedSection });
        }
        continue;
      }
      const section = String(node?.question_title || inheritedSection || '').trim();
      if (Array.isArray(node?.children)) walk(node.children, section);
    }
  }
  walk(tree);
  return nodes;
}

function studentNamesForEntry(entry) {
  if (!entry) return [];
  const names = [];
  for (const answer of Array.isArray(entry.student_answers) ? entry.student_answers : []) {
    const name = String(answer?.student?.student_name || answer?.student?.name || answer?.student_name || '').trim();
    if (name && !names.includes(name)) names.push(name);
    if (names.length >= 100) break;
  }
  return names;
}

function unansweredStudentNames(list) {
  const entry = (Array.isArray(list) ? list : []).find(item => String(item?.name ?? '').trim() === '未作答');
  return studentNamesForEntry(entry);
}

function zeroScoreStudentNames(list) {
  const entry = (Array.isArray(list) ? list : []).find(item => String(item?.name ?? '').trim() === '0分');
  if (!entry) return [];
  const count = Array.isArray(entry.student_answers) ? entry.student_answers.length : 0;
  if (count < 1 || count > 3) return [];
  return studentNamesForEntry(entry);
}

function normalizeDistributes(list) {
  return (Array.isArray(list) ? list : []).map(item => {
    const seq = Number(item?.seq);
    const count = Array.isArray(item?.student_answers) ? item.student_answers.length : 0;
    const rate = String(item?.rate ?? '').trim().replace(/%$/, '');
    return {
      label: String(item?.name ?? '').trim(),
      rate,
      count,
      correct: item?.right_or_full === true,
      seq: Number.isFinite(seq) ? seq : 0
    };
  }).filter(item => item.label && (item.seq >= 0 || item.count > 0 || Number.parseFloat(item.rate) > 0 || item.correct))
    .map(({ label, rate, count, correct }) => ({ label, rate, count, correct }));
}

async function mapWithLimit(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  const results = new Array(list.length);
  let next = 0;
  async function run() {
    while (next < list.length) {
      const index = next++;
      results[index] = await worker(list[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, run));
  return results;
}

function aggregateGradeDistributes(items) {
  const byLabel = new Map();
  for (const item of items) {
    for (const raw of Array.isArray(item?.distributes) ? item.distributes : []) {
      const label = String(raw?.name ?? '').trim();
      if (!label) continue;
      const count = Array.isArray(raw?.student_answers) ? raw.student_answers.length : 0;
      const seq = Number(raw?.seq);
      const keep = count > 0 || raw?.right_or_full === true || (Number.isFinite(seq) && seq >= 0);
      if (!keep) continue;
      if (!byLabel.has(label)) {
        byLabel.set(label, { label, count: 0, correct: false, seq: Number.isFinite(seq) ? seq : 0 });
      }
      const entry = byLabel.get(label);
      entry.count += count;
      if (raw?.right_or_full === true) entry.correct = true;
    }
  }
  const total = [...byLabel.values()].reduce((sum, item) => sum + item.count, 0);
  // 保持与班级作答统计一致的晨计原始顺序（解答题“满分”在最后，而不是按 seq 排序到最前）。
  return [...byLabel.values()].map(item => ({
    label: item.label,
    rate: total > 0 ? String(Number(((item.count / total) * 100).toFixed(2))) : '0',
    count: item.count,
    correct: item.correct
  }));
}

function allowedImageUrl(raw) {
  let parsed;
  try { parsed = new URL(String(raw || '')); } catch { return null; }
  if (!['https:', 'http:'].includes(parsed.protocol)) return null;
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local')) return null;
  if (!IMAGE_HOST_SUFFIXES.some(suffix => host === suffix || host.endsWith(`.${suffix}`))) return null;
  parsed.hash = '';
  return parsed.href;
}

function attrValue(tag, name) {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').replace(/&amp;/gi, '&').trim();
}

export function collectChenjiImageUrls(questions) {
  const urls = new Set();
  const scan = html => {
    const pattern = /<img\b[^>]*>/gi;
    let match;
    while ((match = pattern.exec(String(html || '')))) {
      const src = attrValue(match[0], 'src');
      if (!src || /^data:/i.test(src)) continue;
      const url = allowedImageUrl(src);
      if (url) urls.add(url);
    }
  };
  for (const question of Array.isArray(questions) ? questions : []) {
    scan(question?.stemHtml);
    scan(question?.answer);
    scan(question?.analysisHtml);
    for (const option of Array.isArray(question?.options) ? question.options : []) {
      scan(option?.html);
    }
  }
  return [...urls].slice(0, MAX_PREFETCH_IMAGES);
}

function sniffImageMime(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47
    && bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) return 'image/png';
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4D) return 'image/bmp';
  return '';
}

async function fetchImageAsDataUrl(url, { signal, timeoutMs = 15000 } = {}) {
  const guard = linkedSignal(signal, timeoutMs);
  try {
    const response = await fetch(url, {
      mode: 'cors',
      referrerPolicy: 'no-referrer',
      cache: 'force-cache',
      signal: guard.signal
    });
    if (!response.ok) return '';
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.startsWith('image/')) return '';
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length < 12 || bytes.length > MAX_IMAGE_BYTES) return '';
    const mime = sniffImageMime(bytes) || (/^image\/(png|jpe?g|gif|webp|bmp)/i.test(contentType) ? contentType.split(';')[0] : '');
    if (!mime) return '';
    return `data:${mime};base64,${bytesToBase64(bytes)}`;
  } catch (error) {
    if (signal?.aborted) throw abortError();
    return '';
  } finally {
    guard.cleanup();
  }
}

export async function prefetchChenjiImages(questions, { signal, onProgress } = {}) {
  const urls = collectChenjiImageUrls(questions);
  const images = {};
  if (!urls.length) return { images, total: 0, downloaded: 0, failed: 0 };
  let done = 0;
  let downloaded = 0;
  let failed = 0;
  onProgress?.({ stage: 'images', done: 0, total: urls.length });
  await mapWithLimit(urls, 6, async url => {
    const dataUrl = await fetchImageAsDataUrl(url, { signal });
    if (dataUrl) {
      images[url] = dataUrl;
      downloaded += 1;
    } else {
      failed += 1;
    }
    done += 1;
    onProgress?.({ stage: 'images', done, total: urls.length });
  });
  return { images, total: urls.length, downloaded, failed };
}

export function collectSubMarkingPoints(parentNode, parentTitle = '') {
  const children = Array.isArray(parentNode?.children) ? parentNode.children : [];
  if (!children.length) return [];
  const parentQid = String(parentNode?.question_id || parentNode?.paper_question?.id || '').trim();
  const nodes = [];
  const seen = new Set();
  function formatTitle(rawTitle, pTitle) {
    const title = String(rawTitle || '').trim();
    const parent = String(pTitle || '').trim();
    if (!title) return parent;
    if (parent && /^[（(]/.test(title)) return `${parent}${title}`;
    return title;
  }
  function pushNode(child, pTitle) {
    const qid = String(child.question_id || child.paper_question?.id || '').trim();
    if (!qid || qid === parentQid || seen.has(qid)) return;
    seen.add(qid);
    const displayTitle = formatTitle(child.question_title || child.paper_question?.name || '', pTitle);
    nodes.push({
      questionId: qid,
      title: displayTitle || `小题 ${nodes.length + 1}`,
      fullScore: String(child.full_score ?? child.paper_question?.score ?? '').trim(),
      classRate: String(child.class_score_rate ?? '').trim(),
      campusRate: String(child.campus_score_rate ?? '').trim()
    });
  }
  function walk(items, pTitle) {
    for (const child of Array.isArray(items) ? items : []) {
      if (!child || typeof child !== 'object') continue;
      const subChildren = Array.isArray(child.children) ? child.children : [];
      if (child.is_mark_point) pushNode(child, pTitle);
      if (subChildren.length) {
        const nextParent = String(child.question_title || '').trim() || pTitle;
        walk(subChildren, nextParent);
      }
    }
  }
  walk(children, parentTitle);
  if (nodes.length) return nodes;
  function walkLeaves(items, pTitle) {
    for (const child of Array.isArray(items) ? items : []) {
      if (!child || typeof child !== 'object') continue;
      const subChildren = Array.isArray(child.children) ? child.children : [];
      if (subChildren.length) {
        const nextParent = String(child.question_title || '').trim() || pTitle;
        walkLeaves(subChildren, nextParent);
        continue;
      }
      pushNode(child, pTitle);
    }
  }
  walkLeaves(children, parentTitle);
  return nodes;
}

function extractNodeAnswerHtml(rootNode) {
  const direct = (node) => {
    const pq = node?.paper_question || {};
    const q = pq.question || node?.question || {};
    const rawList = Array.isArray(q.answers) && q.answers.length
      ? q.answers
      : (Array.isArray(pq.answers) ? pq.answers : []);
    return rawList
      .map(item => String(item?.content ?? (typeof item === 'string' ? item : '')).trim())
      .filter(Boolean);
  };
  const rootAnswers = direct(rootNode);
  if (rootAnswers.length) return rootAnswers.join(' / ');
  const subParts = [];
  const seen = new Set();
  const walkSubs = (cur, depth = 0) => {
    if (!cur || typeof cur !== 'object' || depth > 4) return;
    const candidates = [
      ...(Array.isArray(cur.children) ? cur.children : []),
      ...(Array.isArray(cur.paper_question?.sub_questions) ? cur.paper_question.sub_questions : []),
      ...(Array.isArray(cur.paper_question?.question?.sub_questions) ? cur.paper_question.question.sub_questions : []),
      ...(Array.isArray(cur.question?.sub_questions) ? cur.question.sub_questions : [])
    ];
    for (const sub of candidates) {
      if (!sub || typeof sub !== 'object' || seen.has(sub)) continue;
      seen.add(sub);
      const ans = direct(sub);
      if (ans.length) {
        const label = String(sub.question_title || sub.paper_question?.name || sub.title || `(${subParts.length + 1})`).trim();
        subParts.push(label ? `${label} ${ans.join(' / ')}` : ans.join(' / '));
      }
      walkSubs(sub, depth + 1);
    }
  };
  walkSubs(rootNode, 0);
  if (!subParts.length) return '';
  const hasMedia = subParts.some(part => /<(?:img|svg|table|br)\b/i.test(part));
  return subParts.join(hasMedia ? '<br>' : '；');
}

export async function buildChenjiCourseware({ apiBase, token, session, exam, examInfo, subject, classInfo, signal, onProgress }) {
  onProgress?.({ stage: 'questions' });
  const reportBody = {
    report_id: exam.id,
    choice_label_code: '0',
    exam_subject: Number(subject.id) || subject.id,
    config_group_id: exam.configGroupId,
    version: examInfo.version || '',
    with_assign_score: false,
    with_weight_score: false,
    with_convert_score: false,
    with_visit_student: true,
    with_art_student: true,
    with_sport_student: true,
    campus_ids: [session.campusId],
    class_ids: [classInfo.id],
    class_dim: classInfo.classDim === 2 ? 2 : 1,
    school_id: session.schoolId,
    report_level: 1
  };
  const [sheet, statsSheet] = await Promise.all([
    chenjiPost(session, '/api/edu/halo/get_report_sheet', { ...reportBody, sheet_types: [22] }, { signal, timeoutMs: 45000 }),
    chenjiPost(session, '/api/edu/halo/get_report_sheet', { ...reportBody, sheet_types: [1, 7, 15] }, { signal, timeoutMs: 45000 })
  ]);
  const tree = sheet?.question_answer_detail?.questions;
  const collected = collectQuestionNodes(tree);
  if (!collected.length) throw new Error('该班级暂无逐题分析数据，请换一个班级或等待晨计发布学情');
  const questions = collected.map(({ node, section }, index) => {
    const paperQuestion = node.paper_question || {};
    const question = paperQuestion.question || {};
    const options = [];
    for (const group of Array.isArray(question.option_groups) ? question.option_groups : []) {
      for (const option of Array.isArray(group?.options) ? group.options : []) {
        options.push({
          title: String(option?.title ?? '').trim() || String(options.length + 1),
          html: String(option?.content ?? '')
        });
      }
    }
    const no = String(node.question_title || paperQuestion.name || index + 1).trim();
    const answer = extractNodeAnswerHtml(node);
    const analysisHtml = (Array.isArray(question.analyses) ? question.analyses : [])
      .map(item => String(item?.content ?? '').trim())
      .filter(Boolean)
      .join('<br>');
    const subMarkingPoints = collectSubMarkingPoints(node, no);
    return {
      questionId: String(node.question_id || paperQuestion.id || question.id || ''),
      subMarkingPoints,
      payload: {
        no,
        section,
        stemHtml: String(question.stem?.content ?? ''),
        options,
        answer,
        analysisHtml,
        score: String(node.full_score ?? paperQuestion.score ?? '').trim(),
        classRate: String(node.class_score_rate ?? '').trim(),
        campusRate: String(node.campus_score_rate ?? '').trim(),
        stats: [],
        subStats: []
      }
    };
  });
  const distributeIdSet = new Set();
  for (const item of questions) {
    if (item.questionId) distributeIdSet.add(item.questionId);
    for (const sub of item.subMarkingPoints) {
      if (sub.questionId) distributeIdSet.add(sub.questionId);
    }
  }
  const questionIds = [...distributeIdSet];
  const distributeBase = {
    question_ids: questionIds,
    report_id: exam.id,
    exam_subject: Number(subject.id) || subject.id,
    version: examInfo.version || '',
    config_group_id: exam.configGroupId,
    choice_label_code: '0'
  };
  const distribute = await chenjiPost(session, '/api/edu/halo/get_question_student_answer_distribute', {
    ...distributeBase,
    class_ids: [classInfo.id]
  }, { signal, timeoutMs: 45000 });
  const map = distribute?.question_distribute_map || {};
  // 年级作答统计：汇总本学科全部已上传成绩班级的各选项人数，再计算年级比例。
  const otherClasses = (Array.isArray(subject.classes) ? subject.classes : [])
    .filter(item => item?.id && String(item.id) !== String(classInfo.id));
  const otherMaps = await mapWithLimit(otherClasses, 4, async item => {
    const data = await chenjiPost(session, '/api/edu/halo/get_question_student_answer_distribute', {
      ...distributeBase,
      class_ids: [item.id]
    }, { signal, timeoutMs: 45000 });
    return data?.question_distribute_map || {};
  });
  const gradeMaps = [map, ...otherMaps];
  for (const item of questions) {
    item.payload.stats = normalizeDistributes(map[item.questionId]?.distributes);
    item.payload.gradeStats = aggregateGradeDistributes(
      gradeMaps.map(classMap => classMap?.[item.questionId])
    );
    item.payload.unanswered = unansweredStudentNames(map[item.questionId]?.distributes);
    item.payload.zeroScoreStudents = zeroScoreStudentNames(map[item.questionId]?.distributes);
    if (item.subMarkingPoints.length >= 2) {
      item.payload.subStats = item.subMarkingPoints.map(sub => ({
        title: sub.title,
        score: sub.fullScore,
        classRate: sub.classRate,
        campusRate: sub.campusRate,
        stats: normalizeDistributes(map[sub.questionId]?.distributes),
        gradeStats: aggregateGradeDistributes(
          gradeMaps.map(classMap => classMap?.[sub.questionId])
        ),
        unanswered: unansweredStudentNames(map[sub.questionId]?.distributes),
        zeroScoreStudents: zeroScoreStudentNames(map[sub.questionId]?.distributes)
      }));
    } else if (item.subMarkingPoints.length === 1 && !item.payload.stats.length) {
      const only = item.subMarkingPoints[0];
      item.payload.stats = normalizeDistributes(map[only.questionId]?.distributes);
      item.payload.gradeStats = aggregateGradeDistributes(
        gradeMaps.map(classMap => classMap?.[only.questionId])
      );
      item.payload.unanswered = unansweredStudentNames(map[only.questionId]?.distributes);
      item.payload.zeroScoreStudents = zeroScoreStudentNames(map[only.questionId]?.distributes);
      if (!item.payload.classRate && only.classRate) item.payload.classRate = only.classRate;
      if (!item.payload.campusRate && only.campusRate) item.payload.campusRate = only.campusRate;
    }
  }
  const clean = value => value === undefined || value === null ? '' : String(value).trim();
  const pickRow = (report, subjectId) => {
    const rows = Array.isArray(report?.subject_data_list) ? report.subject_data_list : [];
    return rows.find(row => Number(row.subject_id) === Number(subjectId)) || rows[0] || null;
  };
  const ratioRate = (row, name) => clean((row?.ratio_list || []).find(item => item.name === name)?.rate);
  const compare = statsSheet?.subject_score_compare || {};
  const classReport = (compare.org_reports || []).find(item => String(item.org_id) === String(classInfo.id)) || (compare.org_reports || [])[0] || null;
  const classRow = pickRow(classReport, subject.id);
  const gradeRow = pickRow(compare.campus_report, subject.id);
  const rankCompare = statsSheet?.rank_compare || {};
  const rankReport = (rankCompare.org_reports || []).find(item => String(item.org_id) === String(classInfo.id)) || (rankCompare.org_reports || [])[0] || null;
  const summary = {
    avgClass: clean(classRow?.avg_score),
    avgGrade: clean(gradeRow?.avg_score),
    maxClass: clean(classRow?.max_score),
    maxGrade: clean(gradeRow?.max_score),
    excellentClass: ratioRate(classRow, '优秀'),
    excellentGrade: ratioRate(gradeRow, '优秀'),
    passClass: ratioRate(classRow, '及格'),
    passGrade: ratioRate(gradeRow, '及格'),
    rank: clean(rankReport?.org_rank),
    fullScore: clean(classRow?.full_score || gradeRow?.full_score || subject.fullScore),
    should: Number(classRow?.should_student_count) || 0,
    indeed: Number(classRow?.indeed_student_count) || 0
  };
  const rawStudents = Array.isArray(statsSheet?.student_score?.student_reports) ? statsSheet.student_score.student_reports : [];
  const studentsWithId = rawStudents.map(item => {
    const rows = Array.isArray(item?.subject_data_list) ? item.subject_data_list : [];
    const data = rows.find(row => Number(row.subject_id) === Number(subject.id)) || rows[0] || {};
    const absent = Number(data.status) === 2 || data.score === '' || data.score === null || data.score === undefined;
    return {
      studentId: clean(item?.student_id),
      name: clean(item?.student_name),
      code: clean(item?.student_code),
      score: absent ? '' : clean(data.score),
      classRank: absent ? '' : clean(data.class_rank),
      campusRank: absent ? '' : clean(data.campus_rank),
      absent
    };
  }).filter(item => item.name);
  studentsWithId.sort((a, b) => {
    if (a.absent !== b.absent) return a.absent ? 1 : -1;
    if (!a.absent) {
      const ar = Number(a.classRank) || 99999;
      const br = Number(b.classRank) || 99999;
      if (ar !== br) return ar - br;
      const as = Number(a.score) || 0;
      const bs = Number(b.score) || 0;
      if (as !== bs) return bs - as;
    }
    return a.code.localeCompare(b.code, 'zh-CN', { numeric: true }) || a.name.localeCompare(b.name, 'zh-CN');
  });

  // 逐题作答明细矩阵：按阅卷点（含合并选择题拆出的单题与大题小题）补齐本班分布，供成绩页渲染红/绿/黄矩阵。
  const markingPoints = collectMarkingPointNodes(tree);
  const matrixDistMap = { ...map };
  const missingMpIds = markingPoints.map(mp => mp.questionId).filter(id => id && !matrixDistMap[id]);
  if (missingMpIds.length && studentsWithId.length) {
    try {
      const extraDist = await chenjiPost(session, '/api/edu/halo/get_question_student_answer_distribute', {
        ...distributeBase,
        question_ids: missingMpIds,
        class_ids: [classInfo.id]
      }, { signal, timeoutMs: 45000 });
      Object.assign(matrixDistMap, extraDist?.question_distribute_map || {});
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
    }
  }
  const { scoreColumns, students } = buildChenjiScoreMatrix({
    markingPoints: markingPoints.length ? markingPoints : questions.map(q => ({
      questionId: q.questionId,
      title: q.payload.no,
      questionType: q.payload.options.length ? 1 : 3,
      fullScore: q.payload.score,
      classRate: q.payload.classRate
    })),
    distMap: matrixDistMap,
    studentsWithId
  });

  const questionPayloads = questions.map(item => item.payload);
  const imageResult = await prefetchChenjiImages(questionPayloads, { signal, onProgress });
  onProgress?.({
    stage: 'render',
    imageTotal: imageResult.total,
    imageDownloaded: imageResult.downloaded,
    imageFailed: imageResult.failed
  });
  const payload = {
    examName: exam.name,
    subjectName: subject.name,
    className: classInfo.name,
    summary,
    scoreColumns,
    students,
    questions: questionPayloads,
    images: imageResult.images
  };
  const result = await requestJson(`${apiBase}/chenji/courseware`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }, {
    parent: signal,
    timeoutMs: 180000,
    timeoutMessage: '后端生成课件超时，请稍后重试'
  });
  if (!result?.item?.id) throw new Error('后端未返回生成的课件');
  return {
    item: result.item,
    title: result.title || result.item.title || payload.examName,
    count: questions.length,
    imageTotal: imageResult.total,
    imageDownloaded: imageResult.downloaded,
    imageFailed: imageResult.failed
  };
}

export function collectMarkingPointNodes(tree) {
  const nodes = [];
  const seen = new Set();
  function formatTitle(rawTitle, parentTitle) {
    const title = String(rawTitle || '').trim();
    const parent = String(parentTitle || '').trim();
    if (!title) return parent;
    if (parent && /^[（(]/.test(title)) return `${parent}${title}`;
    return title;
  }
  function walk(items, section = '', parentTitle = '') {
    for (const node of Array.isArray(items) ? items : []) {
      if (!node || typeof node !== 'object') continue;
      const isSection = Number(node.node_type) === 1 && !node.paper_question && !node.is_mark_point;
      const nextSection = isSection ? String(node.question_title || section || '').trim() : section;
      const qid = String(node.question_id || node.paper_question?.id || '').trim();
      const displayTitle = formatTitle(node.question_title || node.paper_question?.name || '', isSection ? '' : parentTitle);
      if (node.is_mark_point && qid && !seen.has(qid)) {
        seen.add(qid);
        nodes.push({
          questionId: qid,
          title: displayTitle || `题目 ${nodes.length + 1}`,
          section: nextSection,
          questionType: Number(node.question_type) || 0,
          fullScore: String(node.full_score ?? node.paper_question?.score ?? '').trim(),
          classRate: String(node.class_score_rate ?? '').trim()
        });
      }
      if (Array.isArray(node.children) && node.children.length) {
        const nextParent = isSection ? '' : (String(node.question_title || '').trim() || parentTitle);
        walk(node.children, nextSection, nextParent);
      }
    }
  }
  walk(tree);
  if (nodes.length) return nodes;
  // 兜底：若个别考试未标记 is_mark_point，则收集所有无子节点的叶题目。
  function walkLeaves(items, section = '', parentTitle = '') {
    for (const node of Array.isArray(items) ? items : []) {
      if (!node || typeof node !== 'object') continue;
      const isSection = Number(node.node_type) === 1 && !node.paper_question;
      const nextSection = isSection ? String(node.question_title || section || '').trim() : section;
      const children = Array.isArray(node.children) ? node.children : [];
      if (children.length) {
        const nextParent = isSection ? '' : (String(node.question_title || '').trim() || parentTitle);
        walkLeaves(children, nextSection, nextParent);
        continue;
      }
      if (isSection) continue;
      const qid = String(node.question_id || node.paper_question?.id || '').trim();
      if (!qid || seen.has(qid)) continue;
      seen.add(qid);
      nodes.push({
        questionId: qid,
        title: formatTitle(node.question_title || node.paper_question?.name || '', parentTitle) || `题目 ${nodes.length + 1}`,
        section: nextSection,
        questionType: Number(node.question_type) || 0,
        fullScore: String(node.full_score ?? node.paper_question?.score ?? '').trim(),
        classRate: String(node.class_score_rate ?? '').trim()
      });
    }
  }
  walkLeaves(tree);
  return nodes;
}

export function extractSubjectiveAnswersFromDistributes(distributes, fullScore = '') {
  const fullScoreNum = Number.parseFloat(String(fullScore ?? ''));
  const byStudent = new Map();
  const bucketCounts = new Map();
  const bucketOrder = [];

  for (const dist of Array.isArray(distributes) ? distributes : []) {
    const bucketName = String(dist?.name ?? '').trim();
    const isGoodBucket = bucketName === '优秀作答';
    const isWrongBucket = bucketName === '典型错误';
    const isTagBucket = isGoodBucket || isWrongBucket;
    const isFullBucket = dist?.right_or_full === true || bucketName === '满分';
    let imagedInBucket = 0;

    for (const raw of Array.isArray(dist?.student_answers) ? dist.student_answers : []) {
      const imageUrl = allowedImageUrl(raw?.image_url);
      if (!imageUrl) continue;
      imagedInBucket += 1;
      const student = raw?.student && typeof raw.student === 'object' ? raw.student : {};
      const studentId = String(student.student_id || raw?.student_id || '').trim();
      const studentNo = String(student.student_no || raw?.student_no || '').trim();
      const studentName = String(student.student_name || student.name || raw?.student_name || '').trim() || '未命名学生';
      const key = studentId || studentNo || `${studentName}#${imageUrl}`;
      const score = raw?.student_score === undefined || raw?.student_score === null ? '' : String(raw.student_score).trim();
      const parsedScore = Number.parseFloat(score);
      const scoreNum = Number.isFinite(parsedScore) ? parsedScore : -1;
      const isGood = raw?.is_good_answer === true || isGoodBucket;
      const isTypicalWrong = raw?.is_typical_wrong === true || isWrongBucket;
      const isFullScore = isFullBucket || (Number.isFinite(fullScoreNum) && fullScoreNum > 0 && Number.isFinite(parsedScore) && parsedScore >= fullScoreNum);

      const existing = byStudent.get(key);
      if (existing) {
        if (isGood) existing.isGood = true;
        if (isTypicalWrong) existing.isTypicalWrong = true;
        if (isFullScore) existing.isFullScore = true;
        if (!existing.bucket && bucketName && !isTagBucket) existing.bucket = bucketName;
        if (!existing.score && score) {
          existing.score = score;
          existing.scoreNum = scoreNum;
        }
        continue;
      }

      byStudent.set(key, {
        key,
        studentId,
        studentNo,
        studentName,
        score,
        scoreNum,
        fullScore: String(fullScore ?? '').trim(),
        isFullScore,
        bucket: isTagBucket ? '' : bucketName,
        isGood,
        isTypicalWrong,
        imageUrl
      });
    }

    if (bucketName && imagedInBucket > 0) {
      if (!bucketCounts.has(bucketName)) {
        bucketCounts.set(bucketName, { label: bucketName, count: 0, kind: isGoodBucket ? 'good' : (isWrongBucket ? 'wrong' : (isFullBucket ? 'full' : 'score')) });
        bucketOrder.push(bucketName);
      }
      bucketCounts.get(bucketName).count += imagedInBucket;
    }
  }

  const answers = [...byStudent.values()];
  answers.sort((a, b) => {
    if (b.scoreNum !== a.scoreNum) return b.scoreNum - a.scoreNum;
    if (a.isGood !== b.isGood) return a.isGood ? -1 : 1;
    return a.studentNo.localeCompare(b.studentNo, 'zh-CN', { numeric: true })
      || a.studentName.localeCompare(b.studentName, 'zh-CN');
  });

  // 统计每个筛选标签对应的真实去重人数
  const goodCount = answers.filter(item => item.isGood).length;
  const wrongCount = answers.filter(item => item.isTypicalWrong).length;
  const buckets = [];
  if (goodCount > 0) buckets.push({ key: '__good__', label: '优秀作答', count: goodCount, kind: 'good' });
  if (wrongCount > 0) buckets.push({ key: '__wrong__', label: '典型错误', count: wrongCount, kind: 'wrong' });
  for (const name of bucketOrder) {
    if (name === '优秀作答' || name === '典型错误') continue;
    const count = answers.filter(item => item.bucket === name).length;
    if (count > 0) {
      buckets.push({ key: `bucket:${name}`, label: name, count, kind: bucketCounts.get(name)?.kind || 'score' });
    }
  }
  return { answers, buckets };
}

export async function loadChenjiSubjectiveAnswers({ session, exam, examInfo, subject, classInfo, signal }) {
  const reportBody = {
    report_id: exam.id,
    choice_label_code: '0',
    exam_subject: Number(subject.id) || subject.id,
    config_group_id: exam.configGroupId,
    version: examInfo?.version || '',
    with_assign_score: false,
    with_weight_score: false,
    with_convert_score: false,
    with_visit_student: true,
    with_art_student: true,
    with_sport_student: true,
    campus_ids: [session.campusId],
    class_ids: [classInfo.id],
    class_dim: classInfo.classDim === 2 ? 2 : 1,
    school_id: session.schoolId,
    report_level: 1
  };
  const sheet = await chenjiPost(session, '/api/edu/halo/get_report_sheet', {
    ...reportBody,
    sheet_types: [22]
  }, { signal, timeoutMs: 45000 });
  const markingPoints = collectMarkingPointNodes(sheet?.question_answer_detail?.questions);
  if (!markingPoints.length) {
    return { questions: [], totalMarkingPoints: 0 };
  }
  const distribute = await chenjiPost(session, '/api/edu/halo/get_question_student_answer_distribute', {
    question_ids: markingPoints.map(item => item.questionId),
    report_id: exam.id,
    exam_subject: Number(subject.id) || subject.id,
    version: examInfo?.version || '',
    config_group_id: exam.configGroupId,
    choice_label_code: '0',
    class_ids: [classInfo.id]
  }, { signal, timeoutMs: 45000 });
  const map = distribute?.question_distribute_map || {};
  const questions = [];
  for (const mp of markingPoints) {
    const entry = map[mp.questionId];
    const { answers, buckets } = extractSubjectiveAnswersFromDistributes(entry?.distributes, mp.fullScore);
    if (!answers.length) continue;
    questions.push({
      questionId: mp.questionId,
      title: mp.title,
      section: mp.section,
      fullScore: mp.fullScore,
      classRate: mp.classRate,
      answerCount: answers.length,
      buckets,
      answers
    });
  }
  return { questions, totalMarkingPoints: markingPoints.length };
}

export async function fetchChenjiAnswerImageCanvas(url, { signal, timeoutMs = 20000, maxEdge = 2048 } = {}) {
  const safeUrl = allowedImageUrl(url);
  if (!safeUrl) throw new Error('学生答题图片地址无效');
  const guard = linkedSignal(signal, timeoutMs);
  let objectUrl = '';
  try {
    const response = await fetch(safeUrl, {
      mode: 'cors',
      referrerPolicy: 'no-referrer',
      cache: 'force-cache',
      signal: guard.signal
    });
    if (!response.ok) throw new Error(`读取答题图片失败（HTTP ${response.status}）`);
    const blob = await response.blob();
    if (!blob || blob.size < 16 || blob.size > MAX_IMAGE_BYTES) {
      throw new Error('答题图片数据异常');
    }
    objectUrl = URL.createObjectURL(blob);
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('答题图片解码失败'));
      el.src = objectUrl;
    });
    const sw = Math.max(1, img.naturalWidth || img.width || 1);
    const sh = Math.max(1, img.naturalHeight || img.height || 1);
    const scale = Math.min(1, maxEdge / Math.max(sw, sh));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (guard.timedOut()) throw new Error('下载学生答题图片超时，请重试');
    throw error;
  } finally {
    guard.cleanup();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

// ---- 晨计班级与学生名单读取（纯前端直连晨计，不经过后端外网） ----

function formatChenjiClassLabel(gradeName, className) {
  const grade = String(gradeName || '').trim();
  const name = String(className || '').trim();
  if (!grade) return name;
  if (!name) return grade;
  if (name.includes(grade)) return name;
  return `${grade}${name}`;
}

export async function loadChenjiRosterClasses({ apiBase, token, session: existingSession, signal, account, password }) {
  const session = existingSession?.token && !account && !password
    ? existingSession
    : await requestChenjiSession({ apiBase, token, signal, account, password });

  // 1. 读取当前学年（school_year 为整数，如 2026）
  const yearData = await chenjiPost(session, '/api/organization/school/school_years_by_login_state', {
    statuses: [1, 2]
  }, { signal, timeoutMs: 20000 }).catch(error => {
    if (error?.name === 'AbortError') throw error;
    return null;
  });
  const currentYearObj = yearData?.current_school_year;
  const firstYearObj = Array.isArray(yearData?.school_years) ? yearData.school_years[0] : null;
  const schoolYear = Number(
    (currentYearObj && typeof currentYearObj === 'object' ? currentYearObj.school_year : currentYearObj)
    || firstYearObj?.school_year
  ) || new Date().getFullYear();
  const schoolYearName = String(
    (currentYearObj && typeof currentYearObj === 'object' ? currentYearObj.name : '')
    || firstYearObj?.name
    || `${schoolYear}学年`
  ).trim();

  // 2. 整理教师本人的任教/班主任班级（来自登录时 get_tenant_user_info 的 relation_info）
  const byId = new Map();
  const relationList = Array.isArray(session.relations) ? session.relations : [];
  for (const rel of relationList) {
    if (!rel?.classId || !rel.className) continue;
    let entry = byId.get(rel.classId);
    if (!entry) {
      entry = {
        id: rel.classId,
        name: rel.className,
        gradeId: rel.gradeId || '',
        gradeName: rel.gradeName || '',
        displayName: formatChenjiClassLabel(rel.gradeName, rel.className),
        classType: 0,
        isMine: true,
        tags: []
      };
      byId.set(rel.classId, entry);
    } else {
      entry.isMine = true;
      if (!entry.gradeId && rel.gradeId) entry.gradeId = rel.gradeId;
      if (!entry.gradeName && rel.gradeName) {
        entry.gradeName = rel.gradeName;
        entry.displayName = formatChenjiClassLabel(entry.gradeName, entry.name);
      }
    }
    const tag = rel.roleName === '班主任'
      ? '班主任'
      : (rel.subjectName ? `任教·${rel.subjectName}` : (rel.roleName || '任教'));
    if (tag && !entry.tags.includes(tag)) entry.tags.push(tag);
  }

  // 3. 拉取学校年级-班级树（若当前角色无全校树权限，平滑退回仅展示本人任教班级）
  const gradeOrder = [];
  const treeData = await chenjiPost(session, '/api/organization/school/grade_class_tree_get', {
    option: { school_year: schoolYear, with_grade_extra: true, with_class_extra: true }
  }, { signal, timeoutMs: 25000 }).catch(error => {
    if (error?.name === 'AbortError') throw error;
    return null;
  });

  if (treeData?.node) {
    const walk = (node, grade = null) => {
      if (!node || typeof node !== 'object') return;
      let nextGrade = grade;
      if (Number(node.node_type) === 4) {
        nextGrade = { id: String(node.id || ''), name: String(node.name || '').trim() };
        if (nextGrade.name && !gradeOrder.includes(nextGrade.name)) gradeOrder.push(nextGrade.name);
      }
      const nodeType = Number(node.node_type);
      if (nodeType === 6 || nodeType === 7) {
        const id = String(node.id || '').trim();
        const name = String(node.name || '').trim();
        if (id && name) {
          const existing = byId.get(id);
          if (existing) {
            existing.classType = nodeType;
            if (!existing.gradeId && nextGrade?.id) existing.gradeId = nextGrade.id;
            if (!existing.gradeName && nextGrade?.name) {
              existing.gradeName = nextGrade.name;
              existing.displayName = formatChenjiClassLabel(existing.gradeName, existing.name);
            }
          } else {
            byId.set(id, {
              id,
              name,
              gradeId: nextGrade?.id || '',
              gradeName: nextGrade?.name || '',
              displayName: formatChenjiClassLabel(nextGrade?.name, name),
              classType: nodeType,
              isMine: false,
              tags: []
            });
          }
        }
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) walk(child, nextGrade);
      }
    };
    walk(treeData.node);
  }

  const classes = [...byId.values()];
  for (const item of classes) {
    if (item.gradeName && !gradeOrder.includes(item.gradeName)) gradeOrder.push(item.gradeName);
  }
  const gradeRank = name => {
    const idx = gradeOrder.indexOf(name);
    return idx === -1 ? 999 : idx;
  };
  classes.sort((a, b) => {
    if (a.isMine !== b.isMine) return a.isMine ? -1 : 1;
    const ga = gradeRank(a.gradeName);
    const gb = gradeRank(b.gradeName);
    if (ga !== gb) return ga - gb;
    if (a.classType !== b.classType) {
      // 行政班(6)和教学班(7)各自归类，便于查找
      return (a.classType || 9) - (b.classType || 9);
    }
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
  });

  return {
    session,
    schoolYear,
    schoolYearName,
    grades: gradeOrder,
    classes
  };
}

function sanitizeStudentNumber(raw, fallbackIndex, used) {
  const cleaned = String(raw ?? '').trim().replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 24);
  let base = cleaned || String(fallbackIndex).padStart(2, '0');
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  for (let suffix = 2; suffix < 999; suffix++) {
    const candidate = `${base.slice(0, 20)}_${suffix}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  const fallback = `s${fallbackIndex}`;
  used.add(fallback);
  return fallback;
}

export async function loadChenjiClassStudents({ session, schoolYear, classItem, signal }) {
  if (!session?.token || !classItem?.id) throw new Error('请先选择有效的晨计班级');
  const rawStudents = [];
  const limit = 200;
  let offset = 0;
  let total = 0;
  for (let page = 0; page < 3; page++) {
    const cond = {
      school_year: Number(schoolYear) || new Date().getFullYear(),
      // 1 = 在读正常，6 = 复读
      statuses: [1, 6],
      class_id: String(classItem.id)
    };
    if (classItem.gradeId && String(classItem.gradeId) !== '0') {
      cond.grade_id = String(classItem.gradeId);
    }
    const data = await chenjiPost(session, '/api/organization/school/student_fetch', {
      cond,
      option: { with_class: true },
      offset,
      limit
    }, { signal, timeoutMs: 25000 });
    const batch = Array.isArray(data?.students) ? data.students : [];
    total = Number(data?.total) || (offset + batch.length);
    rawStudents.push(...batch);
    offset += batch.length;
    if (batch.length < limit || rawStudents.length >= total || rawStudents.length >= 500) break;
  }

  const sorted = rawStudents
    .map(item => ({
      rawNumber: String(item?.student_no || item?.short_exam_code || item?.student_card_no || '').trim(),
      name: String(item?.name || item?.student_name || '').trim().replace(/[\x00-\x1f\x7f]/g, '').slice(0, 40)
    }))
    .filter(item => item.name);

  sorted.sort((a, b) => {
    if (a.rawNumber && b.rawNumber) {
      const cmp = a.rawNumber.localeCompare(b.rawNumber, 'zh-CN', { numeric: true });
      if (cmp !== 0) return cmp;
    } else if (a.rawNumber || b.rawNumber) {
      return a.rawNumber ? -1 : 1;
    }
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  const usedNumbers = new Set();
  const students = sorted.slice(0, 500).map((item, idx) => ({
    number: sanitizeStudentNumber(item.rawNumber, idx + 1, usedNumbers),
    name: item.name
  }));

  return { students, total: Math.max(total, students.length) };
}

export async function saveImportedClassToMyClass({ apiBase, token, className, students, existingClass = null, signal }) {
  const cleanName = String(className || '').trim().replace(/[\x00-\x1f\x7f]/g, '').slice(0, 40);
  if (!cleanName) throw new Error('请输入班级名称');
  if (!Array.isArray(students) || !students.length) throw new Error('该班级暂无学生名单，无法导入');

  if (existingClass?.id) {
    const result = await requestJson(`${apiBase}/classes/${encodeURIComponent(existingClass.id)}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cleanName, students, revision: existingClass.revision })
    }, {
      parent: signal,
      timeoutMs: 20000,
      timeoutMessage: '保存班级名单超时，请重试'
    });
    return { item: result.item, updated: true };
  }

  const result = await requestJson(`${apiBase}/classes`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: cleanName, students })
  }, {
    parent: signal,
    timeoutMs: 20000,
    timeoutMessage: '创建班级超时，请重试'
  });
  return { item: result.item, updated: false };
}

const SCORE_MATRIX_TAG_BUCKETS = new Set(['优秀作答', '典型错误']);

function isScoreBucketName(name) {
  const text = String(name ?? '').trim();
  if (!text) return false;
  if (text === '满分' || text === '0分') return true;
  if (/^[(\[]\s*\d/.test(text) || /分$/.test(text)) return true;
  return false;
}

function formatCompactScore(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const num = Number.parseFloat(text);
  if (!Number.isFinite(num)) return text.slice(0, 10);
  return String(Number(num.toFixed(2)));
}

export function buildChenjiScoreMatrix({ markingPoints = [], distMap = {}, studentsWithId = [] } = {}) {
  const cleanStudents = (Array.isArray(studentsWithId) ? studentsWithId : []).map(student => ({
    name: student.name,
    code: student.code,
    score: student.score,
    classRank: student.classRank,
    campusRank: student.campusRank,
    absent: Boolean(student.absent)
  }));
  if (!cleanStudents.length || !Array.isArray(markingPoints) || !markingPoints.length) {
    return { scoreColumns: [], students: cleanStudents };
  }

  const columns = [];
  const columnLookups = [];

  for (const mp of markingPoints) {
    const qid = String(mp?.questionId || '').trim();
    if (!qid) continue;
    const entry = distMap?.[qid];
    const distributes = Array.isArray(entry?.distributes) ? entry.distributes : [];
    const primaryBuckets = distributes.filter(d => !SCORE_MATRIX_TAG_BUCKETS.has(String(d?.name ?? '').trim()));
    const hasScoreBuckets = primaryBuckets.some(d => isScoreBucketName(d?.name));
    const hasChoiceBuckets = primaryBuckets.some(d => {
      const n = String(d?.name ?? '').trim();
      return n && n !== '未作答' && !isScoreBucketName(n);
    });
    const kind = hasScoreBuckets ? 'score' : (hasChoiceBuckets ? 'choice' : (Number(mp?.questionType) === 1 ? 'choice' : 'score'));
    const fullScore = formatCompactScore(mp?.fullScore);
    const fullScoreNum = Number.parseFloat(fullScore);

    let answer = '';
    if (kind === 'choice') {
      answer = primaryBuckets
        .filter(d => d?.right_or_full === true)
        .map(d => String(d?.name ?? '').trim())
        .filter(Boolean)
        .join('/');
    } else {
      answer = fullScore;
    }

    const byId = new Map();
    const byNo = new Map();
    const byName = new Map();

    const recordStudent = (raw, cell, overwrite = false) => {
      const st = raw?.student && typeof raw.student === 'object' ? raw.student : {};
      const sid = String(st.student_id || raw?.student_id || '').trim();
      const sno = String(st.student_no || raw?.student_no || '').trim();
      const sname = String(st.student_name || st.name || raw?.student_name || '').trim();
      if (sid && (overwrite || !byId.has(sid))) byId.set(sid, cell);
      if (sno && (overwrite || !byNo.has(sno))) byNo.set(sno, cell);
      if (sname && (overwrite || !byName.has(sname))) byName.set(sname, cell);
    };

    const orderedBuckets = [
      ...primaryBuckets,
      ...distributes.filter(d => SCORE_MATRIX_TAG_BUCKETS.has(String(d?.name ?? '').trim()))
    ];

    for (const bucket of orderedBuckets) {
      const bucketName = String(bucket?.name ?? '').trim();
      const isTag = SCORE_MATRIX_TAG_BUCKETS.has(bucketName);
      const isUnanswered = bucketName === '未作答';
      const isRightBucket = bucket?.right_or_full === true || bucketName === '满分';
      for (const raw of Array.isArray(bucket?.student_answers) ? bucket.student_answers : []) {
        const scoreText = formatCompactScore(raw?.student_score);
        const scoreNum = Number.parseFloat(scoreText);
        let cell;
        if (kind === 'choice') {
          if (isUnanswered) {
            cell = { t: '—', s: 'b' };
          } else if (isTag) {
            // 仅在主分布桶缺失时的兜底
            cell = { t: scoreText || '—', s: Number.isFinite(scoreNum) && scoreNum > 0 ? 'r' : 'w' };
          } else {
            const state = isRightBucket ? 'r' : (Number.isFinite(scoreNum) && scoreNum > 0 ? 'p' : 'w');
            cell = { t: bucketName.slice(0, 12), s: state };
          }
        } else {
          if (isUnanswered) {
            cell = { t: '—', s: 'b' };
          } else {
            const hasNum = Number.isFinite(scoreNum);
            const isFull = isRightBucket || (hasNum && Number.isFinite(fullScoreNum) && fullScoreNum > 0 && scoreNum >= fullScoreNum);
            const state = isFull ? 'r' : (hasNum && scoreNum > 0 ? 'p' : 'w');
            const label = scoreText || (isFull && fullScore ? fullScore : (bucketName === '0分' ? '0' : '—'));
            cell = { t: label.slice(0, 12), s: label === '—' ? 'b' : state };
          }
        }
        recordStudent(raw, cell, false);
      }
    }

    columns.push({
      no: String(mp?.title || columns.length + 1).trim().slice(0, 16),
      kind,
      answer: answer.slice(0, 16),
      fullScore: fullScore.slice(0, 12),
      classRate: String(mp?.classRate ?? '').trim().slice(0, 16)
    });
    columnLookups.push({ byId, byNo, byName });
  }

  if (!columns.length) {
    return { scoreColumns: [], students: cleanStudents };
  }

  let anyMatched = false;
  const enrichedStudents = studentsWithId.map((student, idx) => {
    const base = cleanStudents[idx];
    if (base.absent) return { ...base, cells: [] };
    const cells = columnLookups.map(lookup => {
      const hit = (student.studentId && lookup.byId.get(student.studentId))
        || (student.code && lookup.byNo.get(student.code))
        || (student.name && lookup.byName.get(student.name));
      if (hit) {
        anyMatched = true;
        return hit;
      }
      return { t: '—', s: 'b' };
    });
    return { ...base, cells };
  });

  if (!anyMatched) {
    return { scoreColumns: [], students: cleanStudents };
  }

  return { scoreColumns: columns.slice(0, 200), students: enrichedStudents };
}
