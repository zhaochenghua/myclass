const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

// 晨计教师端接口由手机/平板前端直接请求（CORS 允许），这里只负责用服务器上
// 保存的账号登录换取短期 X-TOKEN，避免把第三方密码硬编码进前端源码或仓库。
// 凭据来源：环境变量 CHENJI_ACCOUNT / CHENJI_PASSWORD，或 server/data/chenji.json。
const CHENJI_ORIGIN = (process.env.CHENJI_ORIGIN || 'https://teacher.chenji100.com').replace(/\/+$/, '');
const CHENJI_APP_ID = String(process.env.CHENJI_APP_ID || '5');
const REQUEST_TIMEOUT_MS = Math.max(1000, Number(process.env.CHENJI_REQUEST_TIMEOUT_MS || 15000));

function publicError(status, message) {
  const error = new Error(message);
  error.status = status;
  error.publicMessage = message;
  return error;
}

async function readCredentials(dataDir) {
  const account = (process.env.CHENJI_ACCOUNT || '').trim();
  const password = process.env.CHENJI_PASSWORD || '';
  if (account && password) return { account, password };
  const file = process.env.CHENJI_CONFIG_PATH || path.join(dataDir, 'chenji.json');
  let raw;
  try {
    raw = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error instanceof SyntaxError) throw publicError(503, '晨计账号配置格式无效，请检查 server/data/chenji.json');
    throw error;
  }
  const configuredAccount = String(raw?.account ?? raw?.username ?? raw?.account_or_mobile ?? '').trim();
  const configuredPassword = String(raw?.password ?? '');
  if (!configuredAccount || !configuredPassword) return null;
  return { account: configuredAccount, password: configuredPassword };
}

function createChenjiSession({ dataDir, fetchImpl = globalThis.fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  if (!dataDir) throw new Error('createChenjiSession requires dataDir');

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
      throw publicError(502, `晨计登录失败：${message}`);
    }
    return token;
  }

  async function createSession() {
    const credentials = await readCredentials(dataDir);
    if (!credentials) {
      throw publicError(503, '服务器尚未配置晨计账号，请设置 CHENJI_ACCOUNT / CHENJI_PASSWORD 或 server/data/chenji.json');
    }
    const token = await login(credentials.account, credentials.password);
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
      subjectNames
    };
  }

  return { createSession };
}

module.exports = { createChenjiSession, CHENJI_ORIGIN, CHENJI_APP_ID };
