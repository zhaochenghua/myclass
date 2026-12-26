const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { PDFDocument } = require('pdf-lib');
const { startTestServer } = require('./testSupport');
const { createChenjiSession } = require('./chenjiSession');
const { createChenjiCredentialStore } = require('./chenjiCredentials');
const {
  createChenjiCoursewareGenerator,
  normalizePayload,
  normalizeClientImages,
  sanitizeHtml,
  allowedImageUrl,
  collectImageUrls,
  buildCoursewareHtml
} = require('./chenjiCourseware');

test('sanitizeHtml keeps safe question markup and strips scripts and event handlers', () => {
  const src = 'https://img.example.volces.com/q.jpg';
  const map = new Map([[src, 'data:image/png;base64,AA==']]);
  const html = sanitizeHtml(
    '<p onclick="x">题干<script>alert(1)</script><img src="' + src + '" onerror="x" style="width: 120.5px; height: 40px" /></p>' +
    '<a href="javascript:alert(1)">link</a><table><tr><td colspan="2">表</td></tr></table>',
    map
  );
  assert.match(html, /题干/);
  assert.match(html, /data:image\/png;base64,AA==/);
  assert.match(html, /style="width:289px;aspect-ratio:120\.5 \/ 40;height:auto"/);
  assert.match(html, /colspan="2"/);
  assert.doesNotMatch(html, /script|onclick|onerror|javascript:/i);
});

test('only allow-listed public image hosts are fetched or preserved', () => {
  assert.equal(allowedImageUrl('https://amp-prod.tos-cn-beijing.volces.com/muse/image/a.jpg'),
    'https://amp-prod.tos-cn-beijing.volces.com/muse/image/a.jpg');
  assert.equal(allowedImageUrl('http://127.0.0.1/a.jpg'), null);
  assert.equal(allowedImageUrl('https://localhost/a.jpg'), null);
  assert.equal(allowedImageUrl('https://evil.example.com/a.jpg'), null);
  assert.equal(allowedImageUrl('file:///etc/passwd'), null);
  const urls = collectImageUrls('<p><img src="https://x.volces.com/a.jpg"><img src="https://evil.example/b.jpg"></p>');
  assert.deepEqual([...urls], ['https://x.volces.com/a.jpg']);
  assert.doesNotMatch(sanitizeHtml('<img src="https://evil.example/b.jpg">', new Map()), /img/);
});

test('analysis images are kept in the generated courseware even without text', () => {
  const analysisUrl = 'https://amp-prod.tos-cn-beijing.volces.com/make/file/481/1/a.png';
  const payload = normalizePayload({
    examName: '高三周练12.5',
    subjectName: '通用技术',
    className: '高三通选1',
    questions: [{
      no: '16',
      section: '一、选择题',
      stemHtml: '<p>题干文字</p>',
      answer: 'B',
      analysisHtml: `<p><img src="${analysisUrl}" style="width: 1417px; height: 305px;"/></p>`,
      stats: [{ label: 'A', rate: '0', count: 0, correct: false }, { label: 'B', rate: '100', count: 15, correct: true }]
    }]
  });
  const html = buildCoursewareHtml(payload, new Map([[analysisUrl, 'data:image/png;base64,AA==']]));
  assert.match(html, /class="source-rich" data-kind="analysis"/);
  assert.match(html, /data:image\/png;base64,AA==/);
});

test('cover renders class summary and student scores remain intact', () => {
  const payload = normalizePayload({
    examName: '高三周练12.5',
    subjectName: '通用技术',
    className: '高三通选1',
    summary: {
      avgClass: '32.47', avgGrade: '32.47', maxClass: '39', maxGrade: '39',
      excellentClass: '66.67', excellentGrade: '33.33', passClass: '96.30', passGrade: '88.89',
      rank: '1', fullScore: '50', should: 18, indeed: 15
    },
    students: [
      { name: '郑楚阳', code: '270736', score: '39', classRank: '1', campusRank: '1', absent: false },
      { name: '方智阳', code: '270214', score: '', classRank: '', campusRank: '', absent: true }
    ],
    questions: [{ no: '16', stemHtml: '<p>题干</p>', answer: 'B', stats: [] }]
  });
  assert.equal(payload.summary.avgClass, '32.47');
  assert.equal(payload.students.length, 2);
  assert.equal(payload.students[1].absent, true);
  const html = buildCoursewareHtml(payload, new Map());
  assert.match(html, /class="cover-stats"/);
  assert.match(html, /年级排名（平均分）/);
  assert.match(html, /32\.47/);
  assert.match(html, /66\.67%/);
  assert.match(html, /33\.33%/);
  assert.match(html, /96\.30%/);
  assert.match(html, /88\.89%/);
  assert.match(html, /template class="score-template"/);
  assert.match(html, /郑楚阳/);
  assert.match(html, /270736/);
  assert.match(html, /缺考/);
  assert.match(html, /id="score-pages"/);
});

test('cover highlights the winning class or grade metric value', () => {
  const payload = normalizePayload({
    examName: '高亮测试',
    subjectName: '通用技术',
    className: '高三通选1',
    summary: {
      avgClass: '39.04', avgGrade: '42.55',
      maxClass: '49', maxGrade: '46',
      excellentClass: '22.22', excellentGrade: '22.22',
      passClass: '80', passGrade: '90',
      rank: '2', fullScore: '50'
    },
    questions: [{ no: '1', stemHtml: '<p>题</p>', answer: 'A', stats: [] }]
  });
  const html = buildCoursewareHtml(payload, new Map());
  assert.match(html, /class="cover-metric is-winner"><span>班级<\/span><b>49<\/b>/);
  assert.match(html, /class="cover-metric is-grade is-winner"><span>年级<\/span><b>42\.55<\/b>/);
  assert.match(html, /class="cover-metric is-grade is-winner"><span>年级<\/span><b>90\.00%<\/b>/);
  assert.match(html, /class="cover-metric"><span>班级<\/span><b>22\.22%<\/b>/);
  assert.match(html, /class="cover-metric is-grade"><span>年级<\/span><b>22\.22%<\/b>/);
});

test('class score rate chip is green above grade rate and red below it', () => {
  const payload = normalizePayload({
    examName: '得分率着色测试',
    subjectName: '通用技术',
    className: '高三通选1',
    questions: [
      { no: '1', stemHtml: '<p>题一</p>', answer: 'A', classRate: '80.5', campusRate: '70.2', stats: [{ label: 'A', rate: '80', count: 8, correct: true }], gradeStats: [{ label: 'A', rate: '70', count: 70, correct: true }], unanswered: ['李同学', '王同学'], zeroScoreStudents: ['赵同学'] },
      { no: '2', stemHtml: '<p>题二</p>', answer: 'B', classRate: '50.1', campusRate: '60.4', stats: [] },
      { no: '3', stemHtml: '<p>题三</p>', answer: 'C', classRate: '60', campusRate: '60', stats: [] }
    ]
  });
  const html = buildCoursewareHtml(payload, new Map());
  assert.match(html, /class="meta-chip is-up">班级得分率 80\.5%/);
  assert.match(html, /class="meta-chip is-down">班级得分率 50\.1%/);
  assert.match(html, /class="meta-chip">班级得分率 60%/);
  assert.match(html, /class="meta-chip">年级得分率 70\.2%/);
  assert.match(html, /grade-stats-box/);
  assert.match(html, /年级作答统计/);
  assert.match(html, /<span class="stat-label">A<\/span>[\s\S]*?<span class="stat-count">70 人<\/span>/);
  assert.match(html, /unanswered-box/);
  assert.match(html, /未作答学生/);
  assert.match(html, /李同学、王同学/);
  assert.match(html, /zero-score-box/);
  assert.match(html, /0分学生/);
  assert.match(html, /赵同学/);
});

test('normalizePayload validates question data and bounds', () => {
  const payload = normalizePayload({
    examName: ' 期中考试 ',
    subjectName: '通用技术',
    className: '高二2806',
    questions: [{
      no: '1', stemHtml: '<p>题干</p>', answer: 'D',
      stats: [{ label: 'A', rate: '7.41%', count: 2, correct: false }, { label: 'D', rate: '92.59', count: 25, correct: true }]
    }]
  });
  assert.equal(payload.examName, '期中考试');
  assert.equal(payload.questions[0].stats[0].rate, '7.41');
  assert.equal(payload.questions[0].stats[1].correct, true);
  assert.throws(() => normalizePayload({ examName: 'x', className: 'y', questions: [] }), /没有可生成/);
  assert.throws(() => normalizePayload({ examName: 'x', className: 'y', questions: [{ no: '1', stats: [{ label: 'A', count: -1 }] }] }), /人数无效/);
  assert.throws(() => normalizePayload({ examName: 'x', className: 'y', questions: Array.from({ length: 201 }, () => ({ no: '1' })) }), /最多 200/);
});

test('POST /api/chenji/courseware generates a PDF courseware and publishes it', { timeout: 60000 }, async t => {
  const server = await startTestServer();
  t.after(() => server.close());
  const auth = { Authorization: 'Bearer alice-test-token', 'Content-Type': 'application/json' };

  const unauthorized = await fetch(`${server.base}/api/chenji/courseware`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  assert.equal(unauthorized.status, 401);

  const invalid = await fetch(`${server.base}/api/chenji/courseware`, {
    method: 'POST', headers: auth, body: JSON.stringify({ examName: '期中', className: '高二2806', questions: [] })
  });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /没有可生成/);

  // 首次使用晨计必须由当前教师输入自己的账号密码，不能回退到共享账号。
  const needsCredentials = await fetch(`${server.base}/api/chenji/session`, {
    method: 'POST', headers: auth, body: '{}'
  });
  assert.equal(needsCredentials.status, 428);
  const needsPayload = await needsCredentials.json();
  assert.equal(needsPayload.needsCredentials, true);
  assert.match(needsPayload.error, /首次使用请输入/);

  const generated = await fetch(`${server.base}/api/chenji/courseware`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      examName: '2026学年第一学期高二期中考试（学考）',
      subjectName: '通用技术',
      className: '高二2806',
      questions: [{
        no: '1',
        section: '一、选择题',
        stemHtml: '<p>请选择正确答案</p>',
        options: [{ title: 'A', html: '甲' }, { title: 'B', html: '乙' }],
        answer: 'B',
        analysisHtml: '<p>解析内容</p>',
        score: 2,
        classRate: '92.59',
        campusRate: '93.61',
        stats: [
          { label: 'A', rate: '7.41', count: 2, correct: false },
          { label: 'B', rate: '92.59', count: 25, correct: true }
        ]
      }]
    })
  });
  assert.equal(generated.status, 200);
  const result = await generated.json();
  assert.ok(result.item?.id);
  assert.match(result.item.url, /\.pdf$/);
  assert.match(result.title, /高二期中考试.*通用技术.*高二2806.*逐题讲解/);
  assert.equal(result.item.userId, 'alice');

  const pdfResponse = await fetch(new URL(result.item.url, server.base));
  assert.equal(pdfResponse.status, 200);
  const bytes = Buffer.from(await pdfResponse.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-');
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(), 2);

  const listed = await (await fetch(`${server.base}/api/courseware`, { headers: { Authorization: 'Bearer alice-test-token' } })).json();
  assert.ok(listed.items.some(item => item.id === result.item.id));
});

test('each teacher must enter and keep their own Chenji credentials', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-chenji-session-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createChenjiCredentialStore({ root: path.join(directory, 'accounts'), secret: 'test-master-secret' });
  const calls = [];
  const fakeFetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, method: options.method, headers: options.headers, body });
    const pathname = new URL(url).pathname;
    const json = data => ({ ok: true, status: 200, async json() { return data; } });
    if (pathname === '/api/organization/auth/account_password_login') {
      if (body?.account_or_mobile !== '13800000000' || body?.password !== 'secret-pass') {
        return json({ code: 400, message: '账号或密码错误' });
      }
      return json({ code: 200, data: { token: 'chenji-token' } });
    }
    if (pathname === '/api/organization/auth') {
      return json({ code: 200, data: { select_tenant_id: 'tenant-1', account_info: { name: '赵老师' } } });
    }
    if (pathname === '/api/organization/account/get_tenant_user_info') {
      return json({ code: 200, data: {
        school_info: { school_id: 'school-1' },
        tenant_info: { tenant_id: 'campus-1' },
        institution_user_info: { name: '赵老师' },
        relation_info: [
          { base_subject_name: '通用技术' },
          { base_subject_name: '通用技术' },
          { base_subject_name: '信息技术' }
        ]
      } });
    }
    throw new Error(`unexpected ${url}`);
  };
  const session = createChenjiSession({ credentials: store, fetchImpl: fakeFetch });

  await assert.rejects(session.createSession('alice'), error => error.status === 428 && error.needsCredentials === true);
  const first = await session.createSession('alice', { account: '13800000000', password: 'secret-pass' });
  assert.deepEqual(first, {
    token: 'chenji-token',
    tenantId: 'tenant-1',
    schoolId: 'school-1',
    campusId: 'campus-1',
    userName: '赵老师',
    account: '13800000000',
    subjectNames: ['通用技术', '信息技术']
  });
  const loginCalls = () => calls.filter(call => call.url.includes('/account_password_login'));
  assert.equal(loginCalls().length, 1);
  assert.equal(loginCalls()[0].body.account_or_mobile, '13800000000');
  assert.equal(loginCalls()[0].body.password, 'secret-pass');
  assert.equal(loginCalls()[0].headers['X-APP-ID'], '5');

  // 后续使用当前教师自己保存的加密凭据，不需要再次输入。
  const second = await session.createSession('alice');
  assert.equal(second.token, 'chenji-token');
  assert.equal(second.account, '13800000000');
  assert.equal(loginCalls().length, 2);
  assert.equal(loginCalls()[1].body.password, 'secret-pass');

  // 其他教师账号不能复用 alice 的晨计凭据。
  await assert.rejects(session.createSession('bob'), error => error.status === 428 && error.needsCredentials === true);

  // 落盘文件不得包含明文账号或密码。
  const files = await fs.readdir(path.join(directory, 'accounts'));
  assert.equal(files.length, 1);
  const raw = await fs.readFile(path.join(directory, 'accounts', files[0]), 'utf8');
  assert.doesNotMatch(raw, /13800000000|secret-pass/);

  await assert.rejects(session.createSession('bob', { account: '13800000000', password: 'wrong' }), /账号或密码错误/);
  await assert.rejects(session.createSession('bob'), error => error.status === 428 && error.needsCredentials === true);
});

test('long question content is paginated into multiple slides instead of being squeezed', { timeout: 60000 }, async t => {
  const server = await startTestServer();
  t.after(() => server.close());
  const auth = { Authorization: 'Bearer alice-test-token', 'Content-Type': 'application/json' };
  const response = await fetch(`${server.base}/api/chenji/courseware`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      examName: '长题测试',
      subjectName: '通用技术',
      className: '测试班',
      questions: [{
        no: '1',
        stemHtml: `<p>${'这是一段需要分页显示的长题干文字。'.repeat(180)}</p>`,
        answer: 'B',
        stats: [{ label: 'A', rate: '10', count: 1, correct: false }, { label: 'B', rate: '90', count: 9, correct: true }]
      }]
    })
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  const pdfResponse = await fetch(new URL(result.item.url, server.base));
  const pdf = await PDFDocument.load(Buffer.from(await pdfResponse.arrayBuffer()));
  assert.ok(pdf.getPageCount() >= 4, `expected multiple question pages, got ${pdf.getPageCount()}`);
});


test('student score list paginates after the cover and before question analysis', { timeout: 60000 }, async t => {
  const server = await startTestServer();
  t.after(() => server.close());
  const auth = { Authorization: 'Bearer alice-test-token', 'Content-Type': 'application/json' };
  const students = Array.from({ length: 30 }, (_, index) => ({
    name: `学生${index + 1}`,
    code: String(270100 + index),
    score: String(40 - index),
    classRank: String(index + 1),
    campusRank: String(index + 1),
    absent: false
  }));
  const response = await fetch(`${server.base}/api/chenji/courseware`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      examName: '成绩分页测试',
      subjectName: '通用技术',
      className: '测试班',
      summary: {
        avgClass: '35', avgGrade: '34', maxClass: '40', maxGrade: '42',
        excellentClass: '10', excellentGrade: '12', passClass: '80', passGrade: '85',
        rank: '2', fullScore: '50', should: 30, indeed: 30
      },
      students,
      questions: [{ no: '1', stemHtml: '<p>题干</p>', answer: 'B', stats: [] }]
    })
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  const pdfResponse = await fetch(new URL(result.item.url, server.base));
  const pdf = await PDFDocument.load(Buffer.from(await pdfResponse.arrayBuffer()));
  // 1页首页 + 至少3页学生成绩 + 1页试题
  assert.ok(pdf.getPageCount() >= 5, `expected cover + score pages + question, got ${pdf.getPageCount()}`);
});

test('offline credential endpoints store per-user credentials without outbound network', async t => {
  const server = await startTestServer();
  t.after(() => server.close());
  const aliceAuth = { Authorization: 'Bearer alice-test-token', 'Content-Type': 'application/json' };
  const bobAuth = { Authorization: 'Bearer bob-test-token', 'Content-Type': 'application/json' };

  assert.equal((await fetch(`${server.base}/api/chenji/credentials`)).status, 401);

  const initial = await fetch(`${server.base}/api/chenji/credentials`, { headers: aliceAuth });
  assert.equal(initial.status, 428);
  const initialBody = await initial.json();
  assert.equal(initialBody.needsCredentials, true);

  const saved = await fetch(`${server.base}/api/chenji/credentials`, {
    method: 'PUT',
    headers: aliceAuth,
    body: JSON.stringify({ account: '13800001234', password: 'my-chenji-password' })
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { account: '13800001234' });

  const loaded = await fetch(`${server.base}/api/chenji/credentials`, { headers: aliceAuth });
  assert.equal(loaded.status, 200);
  assert.deepEqual(await loaded.json(), { account: '13800001234', password: 'my-chenji-password' });

  // 其他教师账号不能读取 alice 的凭据
  const bobLoaded = await fetch(`${server.base}/api/chenji/credentials`, { headers: bobAuth });
  assert.equal(bobLoaded.status, 428);

  const removed = await fetch(`${server.base}/api/chenji/credentials`, { method: 'DELETE', headers: aliceAuth });
  assert.equal(removed.status, 200);
  const afterRemove = await fetch(`${server.base}/api/chenji/credentials`, { headers: aliceAuth });
  assert.equal(afterRemove.status, 428);
});

test('backend renders client-prefetched images with zero outbound network calls', { timeout: 60000 }, async t => {
  const imgUrl = 'https://amp-prod.tos-cn-beijing.volces.com/muse/image/offline-test.png';
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  const normalized = normalizeClientImages({
    [imgUrl]: tinyPng,
    'https://evil.example.com/bad.png': tinyPng,
    'https://x.volces.com/not-image.png': 'javascript:alert(1)'
  });
  assert.equal(normalized.size, 1);
  assert.equal(normalized.get(imgUrl), tinyPng);

  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-chenji-offline-gen-'));
  t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));
  let outboundCalls = 0;
  let publishedPdfBytes = null;
  const generator = createChenjiCoursewareGenerator({
    tempRoot,
    fetchImpl: async () => {
      outboundCalls += 1;
      throw new Error('offline server must not call fetch');
    },
    publishCourseware: async (file, fields, userId) => {
      publishedPdfBytes = await fs.readFile(file.path);
      return { id: 'cw-offline-1', userId, url: '/public/courseware/cw-offline-1.pdf', size: publishedPdfBytes.length };
    }
  });

  const result = await generator.generate('alice', {
    examName: '离线生成测试',
    subjectName: '通用技术',
    className: '高三1班',
    questions: [{
      no: '1',
      stemHtml: `<p>含图试题<img src="${imgUrl}" style="width: 40px; height: 40px;" /></p>`,
      answer: 'A',
      stats: [{ label: 'A', rate: '100', count: 10, correct: true }]
    }],
    images: { [imgUrl]: tinyPng }
  });
  assert.equal(outboundCalls, 0);
  assert.equal(result.item.id, 'cw-offline-1');
  assert.ok(publishedPdfBytes && publishedPdfBytes.subarray(0, 5).toString('latin1') === '%PDF-');
});

test('frontend chenji.mjs encrypts passwords with RSA-PKCS1-v1.5 and logs in / prefetches images directly', async t => {
  const chenjiModuleUrl = pathToFileURL(path.resolve(__dirname, '..', 'web', 'ios', 'js', 'chenji.mjs')).href;
  const {
    encryptPasswordWithRsaPem,
    requestChenjiSession,
    prefetchChenjiImages
  } = await import(chenjiModuleUrl);

  // 1. 验证前端纯 JS RSA-PKCS1-v1.5 加密可被标准 OpenSSL 私钥正确解密
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  const secretPassword = 'Nb3#Pass2026!中文';
  const encryptedBase64 = encryptPasswordWithRsaPem(secretPassword, publicKey);
  const decrypted = crypto.privateDecrypt(
    { key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(encryptedBase64, 'base64')
  ).toString('utf8');
  assert.equal(decrypted, secretPassword);

  // 2. 验证前端直连晨计登录（含 RSA 回退）+ 仅调用本地 /chenji/credentials（不调 /chenji/session）
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const savedCreds = new Map();
  const seenUrls = [];
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url);
    seenUrls.push({ method: options.method || 'GET', href });
    const parsed = new URL(href);
    const jsonResp = (data, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({ 'content-type': 'application/json' }),
      async json() { return data; }
    });
    if (parsed.origin === 'http://local.myclass' && parsed.pathname === '/api/chenji/credentials') {
      if ((options.method || 'GET') === 'GET') {
        const creds = savedCreds.get('alice');
        if (!creds) return jsonResp({ error: '首次使用请输入你的晨计账号和密码', needsCredentials: true }, 428);
        return jsonResp(creds);
      }
      if (options.method === 'PUT') {
        const body = JSON.parse(options.body);
        savedCreds.set('alice', body);
        return jsonResp({ account: body.account });
      }
    }
    if (parsed.origin === 'https://teacher.chenji100.com') {
      if (parsed.pathname === '/api/organization/auth/account_password_login') {
        const body = JSON.parse(options.body);
        if (body.password === secretPassword) {
          // 模拟晨计拒绝明文密码，强制走 RSA 加密路径
          return jsonResp({ code: 400, message: '请使用加密密码' });
        }
        const plain = crypto.privateDecrypt(
          { key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
          Buffer.from(body.password, 'base64')
        ).toString('utf8');
        if (body.account_or_mobile === '13900001111' && plain === secretPassword) {
          return jsonResp({ code: 200, data: { token: 'direct-x-token' } });
        }
        return jsonResp({ code: 400, message: '账号或密码错误' });
      }
      if (parsed.pathname === '/api/infra/kms/frontier/get_config') {
        return jsonResp({ code: 200, data: publicKey });
      }
      if (parsed.pathname === '/api/organization/auth') {
        assert.equal(options.headers['X-TOKEN'], 'direct-x-token');
        return jsonResp({ code: 200, data: { select_tenant_id: 't-100', account_info: { name: '张老师' } } });
      }
      if (parsed.pathname === '/api/organization/account/get_tenant_user_info') {
        return jsonResp({
          code: 200,
          data: {
            school_info: { school_id: 's-100' },
            tenant_info: { tenant_id: 'c-100' },
            institution_user_info: { name: '张老师' },
            relation_info: [{ base_subject_name: '物理' }]
          }
        });
      }
    }
    if (href === 'https://amp-prod.tos-cn-beijing.volces.com/q1.png') {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        async arrayBuffer() { return pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength); }
      };
    }
    if (href === 'https://amp-prod.tos-cn-beijing.volces.com/broken.png') {
      return { ok: false, status: 404, headers: new Headers() };
    }
    throw new Error(`unexpected fetch: ${href}`);
  };

  // 首次无凭据 -> 触发输入提示
  await assert.rejects(
    requestChenjiSession({ apiBase: 'http://local.myclass/api', token: 'local-tok' }),
    error => error.needsCredentials === true
  );

  // 提交账号密码 -> 前端直连登录（RSA 回退成功）并保存到本地服务器
  const session = await requestChenjiSession({
    apiBase: 'http://local.myclass/api',
    token: 'local-tok',
    account: '13900001111',
    password: secretPassword
  });
  assert.deepEqual(session, {
    token: 'direct-x-token',
    tenantId: 't-100',
    schoolId: 's-100',
    campusId: 'c-100',
    userName: '张老师',
    account: '13900001111',
    subjectNames: ['物理'],
    relations: []
  });
  assert.equal(seenUrls.some(item => item.href.includes('/api/chenji/session')), false);

  // 再次打开无需重输密码，自动从本地服务器读凭据并在前端直连晨计
  const second = await requestChenjiSession({ apiBase: 'http://local.myclass/api', token: 'local-tok' });
  assert.equal(second.token, 'direct-x-token');

  // 3. 验证前端图片预拉取（仅拉白名单域名、自动转 data:image/png;base64、失败项不阻断）
  const progressEvents = [];
  const prefetched = await prefetchChenjiImages([{
    stemHtml: '<p><img src="https://amp-prod.tos-cn-beijing.volces.com/q1.png"><img src="https://evil.example/skip.png"></p>',
    analysisHtml: '<p><img src="https://amp-prod.tos-cn-beijing.volces.com/broken.png"></p>',
    options: []
  }], { onProgress: event => progressEvents.push(event) });
  assert.equal(prefetched.total, 2);
  assert.equal(prefetched.downloaded, 1);
  assert.equal(prefetched.failed, 1);
  assert.match(prefetched.images['https://amp-prod.tos-cn-beijing.volces.com/q1.png'], /^data:image\/png;base64,/);
  assert.ok(progressEvents.length >= 2);
});

test('score matrix renders choice options with right/wrong colors and subjective scores', async () => {
  const { buildChenjiScoreMatrix } = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'ios', 'js', 'chenji.mjs')).href);
  const { scoreColumns, students } = buildChenjiScoreMatrix({
    markingPoints: [
      { questionId: 'q1', title: '16', questionType: 1, fullScore: '2', classRate: '50' },
      { questionId: 'q2', title: '28(1)', questionType: 3, fullScore: '8', classRate: '37.5' }
    ],
    distMap: {
      q1: {
        distributes: [
          { name: 'A', right_or_full: true, student_answers: [{ student: { student_id: 's1', student_no: '01', student_name: '张三' }, student_score: '2' }] },
          { name: 'C', right_or_full: false, student_answers: [{ student: { student_id: 's2', student_no: '02', student_name: '李四' }, student_score: '0' }] }
        ]
      },
      q2: {
        distributes: [
          { name: '优秀作答', right_or_full: false, student_answers: [{ student: { student_id: 's1', student_no: '01', student_name: '张三' }, student_score: '8' }] },
          { name: '满分', right_or_full: true, student_answers: [{ student: { student_id: 's1', student_no: '01', student_name: '张三' }, student_score: '8' }] },
          { name: '(0-8)分', right_or_full: false, student_answers: [{ student: { student_id: 's2', student_no: '02', student_name: '李四' }, student_score: '4' }] }
        ]
      }
    },
    studentsWithId: [
      { studentId: 's1', name: '张三', code: '01', score: '10', classRank: '1', campusRank: '1', absent: false },
      { studentId: 's2', name: '李四', code: '02', score: '4', classRank: '2', campusRank: '10', absent: false },
      { studentId: 's3', name: '王五', code: '03', score: '', classRank: '', campusRank: '', absent: true }
    ]
  });
  assert.equal(scoreColumns.length, 2);
  assert.equal(scoreColumns[0].kind, 'choice');
  assert.equal(scoreColumns[0].answer, 'A');
  assert.equal(scoreColumns[1].kind, 'score');
  assert.deepEqual(students[0].cells, [{ t: 'A', s: 'r' }, { t: '8', s: 'r' }]);
  assert.deepEqual(students[1].cells, [{ t: 'C', s: 'w' }, { t: '4', s: 'p' }]);
  assert.deepEqual(students[2].cells, []);

  const payload = normalizePayload({
    examName: '周练矩阵测试',
    subjectName: '通用技术',
    className: '高三通选1',
    summary: { fullScore: '10', should: 3, indeed: 2 },
    scoreColumns,
    students,
    questions: [{ no: '16', stemHtml: '<p>题</p>', answer: 'A', stats: [] }]
  });
  const html = buildCoursewareHtml(payload, new Map());
  assert.match(html, /template class="score-matrix-template"/);
  assert.match(html, /<td class="m-cell is-right">A<\/td>/);
  assert.match(html, /<td class="m-cell is-wrong">C<\/td>/);
  assert.match(html, /<td class="m-cell is-right">8<\/td>/);
  assert.match(html, /<td class="m-cell is-partial">4<\/td>/);
  assert.match(html, /<td class="m-absent-span" colspan="2">缺考<\/td>/);
  assert.match(html, /错题 \/ 失分人数/);
});

test('composite questions collect sub-marking-points and render per-sub-question score stats', async () => {
  const { collectSubMarkingPoints } = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'ios', 'js', 'chenji.mjs')).href);
  const compositeNode = {
    question_id: 'q28',
    question_title: '28',
    paper_question: { id: 'q28', name: '28', score: 10 },
    children: [
      { question_id: 'q28_1', question_title: '(1)', is_mark_point: true, full_score: 4, class_score_rate: '82.5', campus_score_rate: '75.0' },
      { question_id: 'q28_2', question_title: '(2)', is_mark_point: true, full_score: 6, class_score_rate: '45.0', campus_score_rate: '60.0' }
    ]
  };
  const subs = collectSubMarkingPoints(compositeNode, '28');
  assert.equal(subs.length, 2);
  assert.equal(subs[0].title, '28(1)');
  assert.equal(subs[0].fullScore, '4');
  assert.equal(subs[1].title, '28(2)');
  assert.equal(subs[1].classRate, '45.0');

  const payload = normalizePayload({
    examName: '综合题小题统计测试',
    subjectName: '通用技术',
    className: '高三通选1',
    questions: [{
      no: '28',
      section: '二、非选择题',
      stemHtml: '<p>综合题题干</p>',
      answer: '(1) 答案一；(2) 答案二',
      score: '10',
      classRate: '60',
      campusRate: '66',
      stats: [],
      subStats: [
        {
          title: '28(1)',
          score: '4',
          classRate: '82.5',
          campusRate: '75.0',
          stats: [
            { label: '0分', rate: '10', count: 2, correct: false },
            { label: '满分', rate: '90', count: 18, correct: true }
          ],
          gradeStats: [
            { label: '0分', rate: '20', count: 40, correct: false },
            { label: '满分', rate: '80', count: 160, correct: true }
          ],
          unanswered: ['张三'],
          zeroScoreStudents: ['李四']
        },
        {
          title: '28(2)',
          score: '6',
          classRate: '45.0',
          campusRate: '60.0',
          stats: [
            { label: '0分', rate: '30', count: 6, correct: false },
            { label: '3分', rate: '40', count: 8, correct: false },
            { label: '满分', rate: '30', count: 6, correct: true }
          ],
          gradeStats: []
        }
      ]
    }]
  });
  assert.equal(payload.questions[0].subStats.length, 2);
  const html = buildCoursewareHtml(payload, new Map());
  assert.match(html, /分小题得分情况/);
  assert.match(html, /28\(1\)/);
  assert.match(html, /28\(2\)/);
  assert.match(html, /class="sub-rate-chip is-up">班 82\.5%/);
  assert.match(html, /class="sub-rate-chip is-down">班 45\.0%/);
  assert.match(html, /年80%/);
  assert.match(html, /张三/);
  assert.match(html, /李四/);
  assert.match(html, /source-sub-summary/);
  assert.match(html, /source-sub-card/);
  assert.match(html, /applyProportionalImageSizing/);
  assert.match(html, /computePaperRefWidth/);
});
