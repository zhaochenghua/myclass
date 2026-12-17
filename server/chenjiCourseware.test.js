const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { startTestServer } = require('./testSupport');
const { createChenjiSession } = require('./chenjiSession');
const { createChenjiCredentialStore } = require('./chenjiCredentials');
const {
  normalizePayload,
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
