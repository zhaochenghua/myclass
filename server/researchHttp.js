const express = require('express');
const crypto = require('node:crypto');
const D = require('./researchData');
const { createResearchAi } = require('./researchAi');

function secureRequest(req, trustedProxies = []) {
  const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (req.socket.encrypted) return true;
  const local = ['127.0.0.1', '::1'].includes(ip);
  if (local && ['localhost', '127.0.0.1', '[::1]'].includes(req.hostname)) return true;
  return trustedProxies.includes(ip) && req.get('x-forwarded-proto') === 'https';
}
function mountResearchRoutes(app, { prefix, requireAuth, store, classStore, fetchImpl, trustedProxies = (process.env.RESEARCH_TRUST_PROXY_IPS || '').split(',').map(s => s.trim()).filter(Boolean) }) {
  const router = express.Router(), ai = createResearchAi({ store, classStore, fetchImpl });
  router.use(requireAuth, (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (req.user.temporary) return res.status(403).json({ error: '课题研究仅供正式教师账号使用' });
    if (!secureRequest(req, trustedProxies)) return res.status(403).json({ error: '研究数据与密钥需要 HTTPS，请使用学校 HTTPS 地址；反向代理需配置可信代理 IP' });
    next();
  }, express.json({ limit: '2mb' }));
  const route = (method, url, fn) => router[method](url, async (req, res, next) => { try { res.json(await fn(req)); } catch (e) { next(e); } });
  route('get', '/settings', req => store.settings(req.user.id));
  route('put', '/settings', async req => { const result = await store.setKey(req.user.id, req.body?.apiKey); ai.clear(req.user.id); return result; });
  route('delete', '/settings', async req => { const result = await store.setKey(req.user.id, ''); ai.clear(req.user.id); return result; });
  route('get', '/studies', async req => ({ items: await store.list(req.user.id) }));
  route('post', '/import-preview', req => req.body?.kind === 'comparison'
    ? { rows: D.importComparison(req.body.source), summary: D.compare(D.importComparison(req.body.source)) }
    : { questions: D.importQuestions(req.body?.source) });
  route('post', '/studies', async req => {
    const c = await classStore.get(req.user.id, req.body?.classId);
    return { item: await store.create(req.user.id, req.body, c) };
  });
  route('get', '/studies/:id', async req => ({ item: await store.get(req.user.id, req.params.id) }));
  route('delete', '/studies/:id', req => store.remove(req.user.id, req.params.id, Number(req.query.revision)));
  route('post', '/studies/:id/questions', async req => {
    const questions = D.importQuestions(req.body?.source);
    return { item: await store.mutate(req.user.id, req.params.id, req.body.revision, s => {
      if (s.questions.length && req.body.replace !== true) throw D.fail('已有试题，请确认替换后再导入');
      s.questions = questions;
    }) };
  });
  route('put', '/studies/:id/question', async req => {
    const q = D.question(req.body?.question || {});
    return { item: await store.mutate(req.user.id, req.params.id, req.body.revision, s => {
      const i = s.questions.findIndex(q => q.no === req.body.originalNo);
      if (i < 0) throw D.fail('试题不存在');
      if (s.questions.some((other, index) => index !== i && other.no === q.no)) throw D.fail('题号不能重复');
      s.questions[i] = q;
    }) };
  });
  route('post', '/studies/:id/ai-preview', async req => ai.preview(req.user.id, await store.get(req.user.id, req.params.id), req.body, req.user.username));
  route('post', '/studies/:id/ai-generate', async req => {
    const study = await store.get(req.user.id, req.params.id);
    if (study.aiRuns.length >= 20) throw D.fail('本单元已保留 20 次 AI 草案，请另建研究单元');
    const run = await ai.generate(req.user.id, study, req.body);
    // A concurrent edit must never be overwritten. A stale result is returned
    // as a draft for manual recovery, not silently written over current work.
    try { return { item: await store.mutate(req.user.id, req.params.id, study.revision, s => { s.aiRuns.push(run); }), runId: run.id }; }
    catch (e) { if (e.status === 409) return { conflict: true, draft: run.content, error: '生成期间内容发生变化。草案未保存，请复制保留后刷新' }; throw e; }
  });
  route('put', '/studies/:id/plan', async req => {
    const plan = D.text(req.body?.plan, '教学方案', 40000, true);
    if (req.body.reviewed !== true) throw D.fail('请审核方案后再保存');
    return { item: await store.mutate(req.user.id, req.params.id, req.body.revision, s => {
      if (req.body.runId && !s.aiRuns.some(r => r.id === req.body.runId)) throw D.fail('AI 草案不存在');
      s.plan = plan; s.planReviewedAt = new Date().toISOString();
      s.planSourceRunId = req.body.runId || null;
      const run = s.aiRuns.find(r => r.id === req.body.runId); if (run) run.reviewed = true;
    }) };
  });
  route('post', '/studies/:id/lessons', async req => {
    const b = req.body || {}, scores = ['question', 'evidence', 'design', 'reflection'].map(k => [k, D.number(b.ratings?.[k], '量规评分', 1, 4, true)]);
    if (scores.some(([, v]) => v != null && !Number.isInteger(v))) throw D.fail('量规评分请选择 1～4 级');
    const lesson = { id: crypto.randomUUID(), date: D.date(b.date), group: D.text(b.group, '小组编号', 40, true),
      initial: D.text(b.initial, '初始判断', 4000), evidence: D.text(b.evidence, '实验与观察证据', 6000, true),
      improvement: D.text(b.improvement, '修改方案与理由', 4000), reflection: D.text(b.reflection, '教师反思', 4000), ratings: Object.fromEntries(scores), image: '' };
    if (b.image) {
      if (typeof b.image !== 'string' || !/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+=*$/.test(b.image) || b.image.length > 500000) throw D.fail('照片请使用不超过 350 KB 的 JPEG/PNG');
      const bytes = Buffer.from(b.image.split(',')[1], 'base64');
      const valid = b.image.startsWith('data:image/png;') ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
      if (!valid) throw D.fail('照片内容与格式不符');
      lesson.image = b.image;
    }
    return { item: await store.mutate(req.user.id, req.params.id, b.revision, s => {
      if (s.lessons.length >= 30) throw D.fail('每个单元最多 30 条课次记录');
      s.lessons.push(lesson);
    }) };
  });
  route('delete', '/studies/:id/lessons/:lessonId', async req => ({ item: await store.mutate(req.user.id, req.params.id, Number(req.query.revision), s => {
    if (!s.lessons.some(l => l.id === req.params.lessonId)) throw D.fail('课次记录不存在');
    s.lessons = s.lessons.filter(l => l.id !== req.params.lessonId);
  }) }));
  route('put', '/studies/:id/comparison', async req => {
    const b = req.body || {}, rows = D.importComparison(b.source);
    const comparison = { rows, preDate: D.date(b.preDate), postDate: D.date(b.postDate), delayedDate: b.delayedDate ? D.date(b.delayedDate) : '',
      basis: D.text(b.basis, '可比性说明', 2000, true), summary: D.compare(rows) };
    if (comparison.postDate < comparison.preDate || (comparison.delayedDate && comparison.delayedDate < comparison.postDate)) throw D.fail('检测日期顺序无效');
    if (rows.some(r => r.delayed != null) && !comparison.delayedDate) throw D.fail('有延后测成绩时请填写延后测日期');
    return { item: await store.mutate(req.user.id, req.params.id, b.revision, s => { s.comparison = comparison; }) };
  });
  router.use((error, req, res, next) => {
    const status = error.status || 500;
    // Vault corruption, filesystem paths, secrets and upstream bodies never
    // appear in HTTP errors or application logs.
    res.status(status).json({ error: error.type === 'entity.parse.failed' ? '请求格式无效，请重新提交' : status >= 500 && status !== 502 ? '研究数据暂时无法读取或保存，请联系管理员检查存储与加密配置' : status === 413 ? '提交内容过大' : error.message });
  });
  app.use(`${prefix}/api/research`, router);
  return { clearOwner: ai.clear };
}
module.exports = { mountResearchRoutes, secureRequest };
