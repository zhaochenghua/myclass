const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const D = require('./researchData');
const { createResearchStore } = require('./researchStore');
const { createResearchAi } = require('./researchAi');
const { mountResearchRoutes, secureRequest } = require('./researchHttp');
const { startTestServer } = require('./testSupport');

const csv = '题号,满分,班级得分率,年级得分率,零分人数,有效人数,题干,答案与评分标准\n32,2,20%,18.75%,15,20,"张三在学校班级观察结构，联系电话13812345678，邮箱a@example.com，https://example.com/private",依据实验数据作答';
const fakeKey = 'sk-fake-test-key-1234567890';
async function tempStore(t) { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-research-')); t.after(() => fs.rm(dir, { recursive: true, force: true })); return { dir, store: createResearchStore(dir) }; }
const classStore = { list: async () => [{ name: '学校班级', students: [{ name: '张三', number: '280601' }] }], get: async (owner, id) => { if (id !== owner + '-class') throw Object.assign(new Error('班级不存在'), { status: 404 }); return { id, name: '学校班级' }; } };
async function studyFixture(store, owner = 'alice') {
  const s = await store.create(owner, { title: '研究单元', date: '2026-11-23' }, { id: owner + '-class', name: '学校班级' });
  return store.mutate(owner, s.id, 1, s => { s.questions = D.importQuestions(csv); });
}
function mockResponse(content = '探究任务：先预测，后验证。') { return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }), { headers: { 'Content-Type': 'application/json' } }); }

test('CSV validates headers, percentages, multiline quoting and preserves trailing empty TSV cells', () => {
  const q = D.importQuestions(csv)[0]; assert.equal(q.classRate, 20); assert.equal(q.zeroCount, 15);
  assert.equal(D.importQuestions('题号\t满分\t班级得分率\t知识点\n1\t2\t0.45\t')[0].classRate, .45);
  assert.equal(D.importQuestions('题号,满分,班级得分率,题干\n1,2,40,"两行\n含""引号"""')[0].stem, '两行\n含"引号"');
  for (const source of ['姓名,满分,班级得分率\n张三,2,40', '题号,满分,班级得分率\n1,2,101', '题号,满分,班级得分率\n1,2,40\n1,2,50', '题号,满分,班级得分率\n1,0,40', '题号,满分,班级得分率\n1,2,"40', '题号,满分,班级得分率,零分人数,有效人数\n1,2,40,21,20']) assert.throws(() => D.importQuestions(source));
});
test('comparison pairs identical codes, excludes missing scores and preserves real zero', () => {
  const rows = D.importComparison('研究编号,前测,后测,延后测,满分\nR001,0,5,4,10\nR002,5,10,,10\nR003,,8,,10');
  assert.deepEqual(D.compare(rows).post, { n: 2, excluded: 1, before: 25, after: 75, change: 50 });
  assert.deepEqual(D.compare(rows).delayed, { n: 1, excluded: 2, before: 0, after: 40, change: 40 });
  assert.throws(() => D.importComparison('研究编号,前测,后测,满分\n280601,0,5,10'));
  assert.throws(() => D.importComparison('研究编号,前测,后测,满分\nR001,0,11,10'));
});
test('encrypted vault survives restart, never stores plaintext, isolates users and refuses lost keys', async t => {
  const { store, dir } = await tempStore(t);
  await store.setKey('alice', fakeKey); const s = await studyFixture(store);
  const names = await fs.readdir(dir); const file = names.find(n => n.endsWith('.json'));
  const disk = await fs.readFile(path.join(dir, file), 'utf8');
  assert.ok(!disk.includes(fakeKey) && !disk.includes('张三') && !disk.includes(s.title));
  const restarted = createResearchStore(dir); assert.equal(await restarted.key('alice'), fakeKey); assert.equal((await restarted.get('alice', s.id)).id, s.id);
  assert.deepEqual(await store.list('bob'), []); await assert.rejects(store.get('bob', s.id), { status: 404 });
  assert.equal((await store.settings('alice')).apiKey, undefined);
  assert.equal(await store.hasData('alice'), true);
  await fs.unlink(path.join(dir, '.master-key'));
  await assert.rejects(createResearchStore(dir).get('alice', s.id));
  assert.equal(await fs.readFile(path.join(dir, file), 'utf8'), disk);
});
test('stale edits reject; explicit owner deletion prevents in-flight writes resurrecting archives', async t => {
  const { store } = await tempStore(t); const s = await studyFixture(store);
  const outcomes = await Promise.allSettled([store.mutate('alice', s.id, s.revision, x => { x.plan = 'first'; }), store.mutate('alice', s.id, s.revision, x => { x.plan = 'second'; })]);
  assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find(x => x.status === 'rejected').reason.status, 409);
  await store.removeOwner('alice'); assert.equal(await store.hasData('alice'), false);
  await assert.rejects(store.setKey('alice', fakeKey), { status: 404 });
});
test('AI sends exactly the consented redacted preview, never individual data or credentials in prompt', async t => {
  const { store } = await tempStore(t); let s = await studyFixture(store); await store.setKey('alice', fakeKey);
  s = await store.mutate('alice', s.id, s.revision, x => { x.lessons = [{ evidence: 'PRIVATE-LESSON' }]; x.comparison = { rows: [{ code: 'R999', pre: 1 }] }; });
  let sent, count = 0;
  const ai = createResearchAi({ store, classStore, fetchImpl: async (url, init) => { sent = { url, init }; count++; return mockResponse(); } });
  const preview = await ai.preview('alice', s, { questionNos: ['32'], redactTerms: '' }, 'alice_test');
  await assert.rejects(ai.generate('alice', s, { previewId: preview.id, consent: false }), { status: 400 }); assert.equal(count, 0);
  const run = await ai.generate('alice', s, { previewId: preview.id, consent: true });
  assert.equal(sent.url, 'https://api.deepseek.com/chat/completions'); assert.equal(sent.init.redirect, 'error');
  assert.deepEqual(JSON.parse(sent.init.body), preview.request); assert.equal(sent.init.headers.Authorization, 'Bearer ' + fakeKey);
  for (const value of ['张三','学校班级','13812345678','a@example.com','https://example.com','PRIVATE-LESSON','R999',fakeKey]) assert.ok(!sent.init.body.includes(value), value);
  assert.equal(run.reviewed, false); assert.equal(run.sourceRevision, s.revision);
  await assert.rejects(ai.generate('alice', s, { previewId: preview.id, consent: true }), { status: 400 });
  await assert.rejects(ai.generate('bob', s, { previewId: preview.id, consent: true }), { status: 400 });
});
test('AI requires complete source, stale/expired previews reject, provider errors do not leak', async t => {
  const { store } = await tempStore(t); const s = await studyFixture(store); await store.setKey('alice', fakeKey);
  let time = 100000; const ai = createResearchAi({ store, classStore, now: () => time, fetchImpl: async () => new Response('SECRET-UPSTREAM-' + fakeKey, { status: 401 }) });
  await assert.rejects(ai.preview('alice', { ...s, questions: [{ ...s.questions[0], answer: '' }] }, { questionNos: ['32'] }, 'teacher'), { status: 400 });
  const p = await ai.preview('alice', s, { questionNos: ['32'] }, 'teacher');
  await assert.rejects(ai.generate('alice', { ...s, revision: s.revision + 1 }, { previewId: p.id, consent: true }), { status: 409 });
  time += 600001; await assert.rejects(ai.generate('alice', s, { previewId: p.id, consent: true }), { status: 400 });
  const p2 = await ai.preview('alice', s, { questionNos: ['32'] }, 'teacher');
  await assert.rejects(ai.generate('alice', s, { previewId: p2.id, consent: true }), e => e.status === 502 && !e.message.includes(fakeKey) && !e.message.includes('SECRET-UPSTREAM'));
});
test('transport accepts TLS or explicitly trusted proxy, rejects spoofed forwarded headers', () => {
  const req = (ip, host, proto, encrypted = false) => ({ socket: { remoteAddress: ip, encrypted }, hostname: host, get: () => proto });
  assert.equal(secureRequest(req('10.1.1.1','school.example','https')), false);
  assert.equal(secureRequest(req('127.0.0.1','school.example','https')), false);
  assert.equal(secureRequest(req('127.0.0.1','school.example','https'), ['127.0.0.1']), true);
  assert.equal(secureRequest(req('127.0.0.1','school.example','http'), ['127.0.0.1']), false);
  assert.equal(secureRequest(req('127.0.0.1','localhost','http')), true);
  assert.equal(secureRequest(req('10.1.1.1','school.example','http',true)), true);
});
test('HTTP scope, key non-disclosure, AI round trip, approved plan and private evidence lifecycle', async t => {
  const { store } = await tempStore(t); const app = express();
  mountResearchRoutes(app, { prefix: '/myclass', store, classStore, fetchImpl: async () => mockResponse('<script>alert(1)</script>\n任务草案'), requireAuth: (req,res,next) => { const id = req.get('Authorization'); if (!id) return res.status(401).json({ error:'login' }); req.user = { id, username: id, role: id === 'admin' ? 'admin' : 'user', temporary: id === 'guest' }; next(); } });
  const server = app.listen(0,'127.0.0.1'); await new Promise(r => server.once('listening',r)); t.after(() => new Promise(r => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}/myclass/api/research`;
  const api = (url, method = 'GET', body, user = 'alice') => fetch(base + url, { method, headers: { Authorization: user, 'Content-Type':'application/json' }, ...(body ? { body:JSON.stringify(body) } : {}) });
  assert.equal((await fetch(base+'/studies')).status,401); assert.equal((await api('/studies','GET',null,'guest')).status,403);
  const malformed=await fetch(base+'/settings',{method:'PUT',headers:{Authorization:'alice','Content-Type':'application/json'},body:'{"apiKey":"'+fakeKey+'",BROKEN}'});
  assert.equal(malformed.status,400); assert.ok(!(await malformed.text()).includes(fakeKey));
  assert.equal((await api('/settings','PUT',{apiKey:fakeKey})).status,200);
  const keyResult=await api('/settings'); assert.equal(keyResult.headers.get('cache-control'),'no-store'); assert.deepEqual(await keyResult.json(),{configured:true,model:'deepseek-chat'});
  assert.equal((await api('/studies','POST',{title:'研究',date:'2026-11-23',classId:'bob-class'})).status,404);
  let s=(await (await api('/studies','POST',{title:'研究',date:'2026-11-23',classId:'alice-class'})).json()).item;
  for(const user of ['bob','admin']) { assert.equal((await api('/studies/'+s.id,'GET',null,user)).status,404); assert.equal((await api('/studies/'+s.id,'DELETE',null,user)).status,404); }
  s=(await (await api('/studies/'+s.id+'/questions','POST',{source:csv,revision:s.revision})).json()).item;
  const p=await (await api('/studies/'+s.id+'/ai-preview','POST',{questionNos:['32']})).json();
  s=(await (await api('/studies/'+s.id+'/ai-generate','POST',{previewId:p.id,consent:true})).json()).item;
  assert.equal(s.aiRuns.length,1); assert.equal(s.plan,'');
  assert.equal((await api('/studies/'+s.id+'/plan','PUT',{plan:'审核方案',revision:s.revision,reviewed:false})).status,400);
  s=(await (await api('/studies/'+s.id+'/plan','PUT',{plan:'审核方案',revision:s.revision,reviewed:true,runId:s.aiRuns[0].id})).json()).item;
  assert.equal(s.aiRuns[0].reviewed,true);
  s=(await (await api('/studies/'+s.id+'/lessons','POST',{date:'2026-11-23',group:'G01',evidence:'PRIVATE-EVIDENCE',revision:s.revision,ratings:{evidence:3}})).json()).item;
  assert.equal(s.lessons.length,1);
  const bad=await api('/studies/'+s.id+'/lessons','POST',{date:'2026-11-23',group:'G01',evidence:'x',revision:s.revision,image:'data:image/jpeg;base64,PHNjcmlwdD4='}); assert.equal(bad.status,400);
  s=(await (await api('/studies/'+s.id+'/comparison','PUT',{revision:s.revision,source:'研究编号,前测,后测,满分\nR001,0,5,10',preDate:'2026-11-01',postDate:'2026-11-23',basis:'同知识目标与同等评分标准'})).json()).item;
  assert.equal(s.comparison.summary.post.change,50);
  assert.ok(!JSON.stringify(s).includes(fakeKey));
  assert.equal((await api('/settings','DELETE')).status,200); assert.equal((await (await api('/settings')).json()).configured,false);
  assert.equal((await api('/studies/'+s.id+'?revision='+s.revision,'DELETE')).status,200);
  assert.equal((await api('/studies/'+s.id)).status,404);
});
test('production server wires research API', async t => {
  const server = await startTestServer(); t.after(server.close);
  assert.equal((await server.api('/research/settings')).status,200);
  assert.equal((await server.api('/research/settings','alice','PUT',{apiKey:fakeKey})).status,200);
  const response = await server.api('/research/settings','bob'); assert.equal((await response.json()).configured,false);
  assert.equal((await fetch(server.base+'/data/research')).status,404);
});
test('idle cleanup keeps inactive accounts and research data while removing only their courseware', async t => {
  const server = await startTestServer({ seed: async ({serverRoot, coursewareRoot}) => {
    const usersFile=path.join(serverRoot,'data','users.json'), users=JSON.parse(await fs.readFile(usersFile,'utf8'));
    users.forEach(u=>{u.lastLoginAt='2020-01-01T00:00:00.000Z';});
    users.push({ id: 'active', username: 'active_test', role: 'user', token: 'active-test-token',
      passwordHash: users[0].passwordHash, createdAt: new Date().toISOString(), lastLoginAt: new Date().toISOString() });
    await fs.writeFile(usersFile,JSON.stringify(users));
    const store=createResearchStore(path.join(serverRoot,'data','research')); await studyFixture(store);
    await fs.mkdir(coursewareRoot, { recursive: true });
    await fs.writeFile(path.join(coursewareRoot, 'bob-old.pdf'), '%PDF-1.4\n');
    await fs.writeFile(path.join(coursewareRoot, 'active-keep.pdf'), '%PDF-1.4\n');
    await fs.writeFile(path.join(coursewareRoot, 'admin-shared.pdf'), '%PDF-1.4\n');
    await fs.writeFile(path.join(coursewareRoot, 'index.json'), JSON.stringify([
      { id: 'bob-old', userId: 'bob', title: '旧课件', fileName: 'bob-old.pdf', size: 9, createdAt: '2020-01-01T00:00:00.000Z', url: '/myclass/public/courseware/bob-old.pdf' },
      { id: 'active-keep', userId: 'active', title: '活跃课件', fileName: 'active-keep.pdf', size: 9, createdAt: new Date().toISOString(), url: '/myclass/public/courseware/active-keep.pdf' },
      { id: 'admin-shared', userId: 'admin', title: '公共课件', fileName: 'admin-shared.pdf', size: 9, createdAt: '2020-01-01T00:00:00.000Z', url: '/myclass/public/courseware/admin-shared.pdf' }
    ], null, 2));
  }}); t.after(server.close);
  const indexFile = path.join(server.directory, 'courseware', 'index.json');
  let index;
  for (let i = 0; i < 50; i++) {
    index = JSON.parse(await fs.readFile(indexFile, 'utf8'));
    if (!index.some(item => item.id === 'bob-old')) break;
    await new Promise(r => setTimeout(r, 20));
  }
  const users = JSON.parse(await fs.readFile(path.join(server.directory, 'server', 'data', 'users.json'), 'utf8'));
  // 不活跃账号全部保留，不再删除账号
  assert.ok(users.some(u => u.id === 'alice'));
  assert.ok(users.some(u => u.id === 'bob'));
  assert.ok(users.some(u => u.id === 'active'));
  // 不活跃账号下的课件已清理，活跃账号与公共课件保留
  assert.ok(!index.some(item => item.id === 'bob-old'));
  assert.ok(index.some(item => item.id === 'active-keep'));
  assert.ok(index.some(item => item.id === 'admin-shared'));
  // 两个账号均可正常访问接口，研究资料保留
  assert.equal((await server.api('/research/studies', 'alice')).status, 200);
  assert.equal((await server.api('/courseware', 'bob')).status, 200);
});
