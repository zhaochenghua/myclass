const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { startTestServer } = require('./testSupport');
const { createChenjiSession } = require('./chenjiSession');
const {
  normalizePayload,
  sanitizeHtml,
  allowedImageUrl,
  collectImageUrls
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
  assert.match(html, /style="width:120\.5px;max-width:100%;height:auto"/);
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

test('createChenjiSession logs in with file credentials and returns taught subjects', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-chenji-session-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, 'chenji.json'), JSON.stringify({ account: '13800000000', password: 'secret-pass' }));
  const calls = [];
  const fakeFetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, method: options.method, headers: options.headers, body });
    const pathname = new URL(url).pathname;
    const json = data => ({ ok: true, status: 200, async json() { return data; } });
    if (pathname === '/api/organization/auth/account_password_login') {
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
  const session = await createChenjiSession({ dataDir: directory, fetchImpl: fakeFetch }).createSession();
  assert.deepEqual(session, {
    token: 'chenji-token',
    tenantId: 'tenant-1',
    schoolId: 'school-1',
    campusId: 'campus-1',
    userName: '赵老师',
    subjectNames: ['通用技术', '信息技术']
  });
  assert.equal(calls[0].body.account_or_mobile, '13800000000');
  assert.equal(calls[0].body.password, 'secret-pass');
  assert.equal(calls[0].headers['X-APP-ID'], '5');
  assert.equal(calls[1].headers['X-TOKEN'], 'chenji-token');

  const missing = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-chenji-empty-'));
  t.after(() => fs.rm(missing, { recursive: true, force: true }));
  await assert.rejects(createChenjiSession({ dataDir: missing, fetchImpl: fakeFetch }).createSession(), /尚未配置晨计账号/);
});
