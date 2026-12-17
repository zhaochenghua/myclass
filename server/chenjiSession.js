const crypto = require('node:crypto');

// 晨计教师端接口由手机/平板前端直接请求（CORS 允许），这里只负责用当前
// MyClass 教师自己保存的晨计账号登录换取短期 X-TOKEN。
// 每个教师首次使用需输入自己的晨计账号密码，凭据加密保存在自己的账号下。
const CHENJI_ORIGIN = (process.env.CHENJI_ORIGIN || 'https://teacher.chenji100.com').replace(/\/+$/, '');
const CHENJI_APP_ID = String(process.env.CHENJI_APP_ID || '5');
const REQUEST_TIMEOUT_MS = Math.max(1000, Number(process.env.CHENJI_REQUEST_TIMEOUT_MS || 15000));

function publicError(status, message) {
  const error = new Error(message);
  error.status = status;
  error.publicMessage = message;
  return error;
}

function createChenjiSession({ credentials, fetchImpl = globalThis.fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  if (!credentials || typeof credentials.read !== 'function' || typeof credentials.save !== 'function') {
    throw new Error('createChenjiSession requires per-user credentials store');
  }

  async function request(pathname, { method = 'POST', body, token, timeout = timeoutMs } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const headers = { 'X-APP-ID': CHENJI_APP_ID };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers['X-TOKEN'] = token;
      const response = await fetchImpl(`${CHENJI_ORIGIN}${pathname}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal
      });
      let payload;
      try {
        payload = await response.json();
      } catch {
        throw publicError(502, '晨计接口返回格式异常');
      }
      if (!response.ok) {
        throw publicError(502, payload?.message || `晨计接口请求失败（HTTP ${response.status}）`);
      }
      return payload;
    } catch (error) {
      if (error.status) throw error;
      if (error.name === 'AbortError') throw publicError(504, '连接晨计平台超时，请检查网络后重试');
      throw publicError(502, '无法连接晨计平台，请检查服务器外网访问后重试');
    } finally {
      clearTimeout(timer);
    }
  }

  async function login(account, password) {
    let login;
    try {
      login = await request('/api/organization/auth/account_password_login', {
        body: { account_or_mobile: account, password }
      });
    } catch (error) {
      login = null;
    }
    let token = login?.data?.token;
    if (!token) {
      // 明文若被服务端拒绝，按官网做法用 RSA 公钥加密密码后再试一次。
      try {
        const config = await request('/api/infra/kms/frontier/get_config', {
          body: { key: 'password_rsa_pub' }
        });
        const pem = typeof config?.data === 'string' ? config.data.trim() : '';
        if (config?.code === 200 && pem.includes('BEGIN PUBLIC KEY')) {
          const encrypted = crypto.publicEncrypt(
            { key: pem, padding: crypto.constants.RSA_PKCS1_PADDING },
            Buffer.from(password, 'utf8')
          ).toString('base64');
          const retry = await request('/api/organization/auth/account_password_login', {
            body: { account_or_mobile: account, password: encrypted }
          });
          token = retry?.data?.token;
        }
      } catch {
        token = null;
      }
    }
    if (!token) {
      const message = login?.message || login?.data?.auth_msg || '账号或密码错误';
      const error = publicError(400, `晨计登录失败：${message}`);
      error.authFailed = true;
      throw error;
    }
    return token;
  }

  function credentialsRequired(message, account = '') {
    const error = publicError(428, message);
    error.code = 'CHENJI_CREDENTIALS_REQUIRED';
    error.needsCredentials = true;
    if (account) error.account = account;
    return error;
  }

  async function createSession(userId, input = {}) {
    if (typeof userId !== 'string' || !userId) throw publicError(401, '请先登录');
    const hasAccount = input?.account !== undefined && input?.account !== null && String(input.account).trim() !== '';
    const hasPassword = input?.password !== undefined && input?.password !== null && String(input.password) !== '';
    const submitted = hasAccount || hasPassword || input?.account !== undefined || input?.password !== undefined;
    let creds;
    let shouldSave = false;
    if (submitted) {
      const account = typeof input.account === 'string' ? input.account.trim() : '';
      const password = typeof input.password === 'string' ? input.password : '';
      if (!account || !password) throw publicError(400, '请输入完整的晨计账号和密码');
      if (account.length > 100 || password.length > 200) throw publicError(400, '晨计账号或密码过长');
      creds = { account, password };
      shouldSave = true;
    } else {
      creds = await credentials.read(userId);
      if (!creds) throw credentialsRequired('首次使用请输入你的晨计账号和密码');
    }
    let token;
    try {
      token = await login(creds.account, creds.password);
    } catch (error) {
      if (!shouldSave && error?.authFailed) {
        throw credentialsRequired('晨计登录已失效，请重新输入你的晨计账号和密码', creds.account);
      }
      throw error;
    }
    if (shouldSave) await credentials.save(userId, creds);
    const auth = await request('/api/organization/auth', { method: 'GET', token });
    if (auth?.code !== 200 || !auth?.data) throw publicError(502, auth?.message || '晨计登录状态读取失败');
    const tenantId = String(auth.data.select_tenant_id || '');
    if (!tenantId) throw publicError(502, '晨计账号未选择学校，无法读取考试列表');
    const info = await request(`/api/organization/account/get_tenant_user_info?tenant_id=${encodeURIComponent(tenantId)}`, {
      body: {}, token
    });
    const data = info?.data || {};
    const schoolId = String(data.school_info?.school_id || data.school_info?.id || '');
    const campusId = String(data.tenant_info?.tenant_id || tenantId);
    if (!schoolId) throw publicError(502, '晨计账号缺少学校信息，无法读取考试列表');
    const subjectNames = [...new Set((Array.isArray(data.relation_info) ? data.relation_info : [])
      .map(item => String(item?.base_subject_name || item?.subject_name || '').trim())
      .filter(Boolean))];
    return {
      token,
      tenantId,
      schoolId,
      campusId,
      userName: String(data.institution_user_info?.name || auth.data.account_info?.name || ''),
      account: creds.account,
      subjectNames
    };
  }

  return { createSession };
}

module.exports = { createChenjiSession, CHENJI_ORIGIN, CHENJI_APP_ID };
