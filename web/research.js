/* Teacher-only research workspace. No keys or research payloads in browser storage. */
(() => {
  'use strict';
  const root = document.querySelector('#tab-research');
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const $ = id => root.querySelector('#' + id);
  let config, epoch = 0, busy = false, dirty = new Set(), classes = [], studies = [], study = null, settings = {}, preview = null, importPreview = null, comparisonPreview = null, draftRunId = null;
  const questionTemplate = '题号,满分,班级得分率,年级得分率,零分人数,有效人数,题干,答案与评分标准,知识点,能力要求,待验证错因\n1,2,40%,45%,12,20,请替换为实际题干,请填写评分标准,结构与稳定性,证据运用,待课堂追问验证\n';
  const comparisonTemplate = '研究编号,前测,后测,延后测,满分\nR001,3,7,6,10\nR002,4,8,,10\nR003,,6,,10\n';
  function status(message, kind = '') { if ($('researchStatus')) { $('researchStatus').textContent = message; $('researchStatus').className = 'status ' + kind; } }
  function canLeave() {
    if (busy) { status('操作正在进行，请稍候', 'busy'); return false; }
    if (dirty.size && !confirm('研究页有未保存内容，确定离开并放弃修改吗？')) return false;
    dirty.clear(); return true;
  }
  function reset() {
    epoch++; busy = false; dirty.clear(); classes = []; studies = []; study = null; preview = null; importPreview = null; comparisonPreview = null; settings = {}; draftRunId = null; config = null;
    root.replaceChildren();
  }
  async function api(path, method = 'GET', body) {
    const version = epoch, auth = config.getToken();
    const response = await fetch(`${config.apiBase}${path}`, { method, cache: 'no-store', headers: { Authorization: `Bearer ${auth}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (version !== epoch || auth !== config?.getToken()) throw new Error('会话已改变，请重新打开研究页');
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || '请求失败');
    return data;
  }
  async function action(fn, ownForm = '', allowDirty = false) {
    if (busy) return;
    if (!allowDirty && [...dirty].some(id => id !== ownForm) && !confirm('其他区域有未保存内容，继续会放弃这些修改。是否继续？')) return;
    const version = epoch; busy = true; root.querySelectorAll('fieldset').forEach(x => x.disabled = true); status('处理中…', 'busy');
    try { await fn(); } catch (e) { if (version === epoch) status(e.message, 'error'); }
    finally { if (version === epoch) { busy = false; root.querySelectorAll('fieldset').forEach(x => x.disabled = false); } }
  }
  function download(name, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type })), a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function downloadTemplate(kind) { download(`研究${kind === 'questions' ? '试题' : '前后测'}模板.csv`, '\uFEFF' + (kind === 'questions' ? questionTemplate : comparisonTemplate), 'text/csv;charset=utf-8'); }
  function input(id, label, value = '', type = 'text', extra = '') { return `<label>${label}<input id="${id}" type="${type}" value="${esc(value)}" ${extra}></label>`; }
  function area(id, label, value = '', extra = '') { return `<label>${label}<textarea id="${id}" ${extra}>${esc(value)}</textarea></label>`; }
  function button(id, label, primary = false) { return `<button id="${id}" type="button" class="${primary ? 'btn-primary' : 'btn-secondary'}">${label}</button>`; }
  function table(headers, rows) { return `<div class="table-wrap"><table><thead><tr>${headers.map(x => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(x => `<td>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`; }
  const rate = v => v == null ? '未提供' : v + '%';
  function metrics(c) {
    return `<div class="metric-row">${[['有效配对', c.n + ' 人'], ['前测平均得分率', rate(c.before)], ['后续平均得分率', rate(c.after)], ['变化', c.change == null ? '暂无' : c.change + ' 个百分点']].map(([label, value]) => `<div class="metric">${label}<strong>${esc(value)}</strong></div>`).join('')}</div><p class="hint">因缺测排除 ${c.excluded} 人。只比较同一研究编号的有效配对；空白为缺测，0 为实得零分。</p>`;
  }
  function render() {
    preview = null; importPreview = null; comparisonPreview = null; dirty.clear();
    root.innerHTML = `<div class="panel-header"><div><h2>课题研究</h2><p class="hint">从考试发现问题，用探究验证理解，记录教学改进。</p></div></div><p id="researchStatus" class="status" role="status" aria-live="polite"></p>
      <fieldset><div class="research-layout"><aside>
      <section class="research-card"><h3>研究单元</h3><form id="researchCreate">${input('researchTitle', '单元／考试名称', '', 'text', 'required maxlength="100"')}<label>关联任教班级<select id="researchClass" required><option value="">请选择班级</option>${classes.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></label>${input('researchDate', '起始日期', today(), 'date', 'required')}<button class="btn-primary" type="submit" ${classes.length ? '' : 'disabled'}>新建研究单元</button></form>${classes.length ? '' : '<p class="hint">请先在“任教班级”中建立班级。</p>'}<div class="study-list">${studies.map(s => `<button type="button" class="btn-secondary ${s.id === study?.id ? 'active' : ''}" data-study="${esc(s.id)}">${esc(s.title)}<br><small>${esc(s.className)}</small></button>`).join('') || '<p class="hint">还没有研究单元。</p>'}</div></section>
      <details class="research-card" id="researchSettings"><summary>个人 DeepSeek 设置</summary><p id="researchKeyState">${settings.configured ? '已配置个人密钥' : '尚未配置密钥'}</p><form id="researchKeyForm">${input('researchKey', 'DeepSeek API Key', '', 'password', 'autocomplete="new-password" spellcheck="false" maxlength="203" required')}<button type="submit" class="btn-primary">保存密钥</button></form><div class="actions">${button('researchDeleteKey', '删除密钥')}</div><p class="hint">密钥加密保存在学校服务器，仅服务端调用 DeepSeek。浏览器不会保存或回显密钥。调用使用本人的额度；实际发送内容须逐次确认。</p></details>
      </aside><div>${study ? studyHtml() : '<section class="research-card empty"><h3>先建立一个小范围研究单元</h3><p>关联一个班级，导入试题汇总，再选择 1～5 道题设计探究课。</p><p>研究档案仅本人可访问。学生研究编号对应表由教师另行保管。</p></section>'}</div></div></fieldset>`;
    bind();
  }
  function studyHtml() {
    return `<section class="research-card"><h3>${esc(study.title)}</h3><p class="hint">${esc(study.className)} · ${esc(study.date)} · 版本 ${study.revision}</p><div class="actions">${button('researchRefresh', '重新加载')}${button('researchExport', '导出完整研究档案')}${button('researchDelete', '删除研究单元')}</div><small>完整档案含本人的研究记录与照片，请保管好下载文件。</small></section>
      <section class="research-card"><div class="step">01 · 学情与试题</div><h3>导入试题汇总并确认标签</h3><p class="hint">第一版使用下方标准模板。晨计报表请先整理列名，或从 Excel 复制相同列名的表格。得分率填 45 或 45%，均表示 45%；不支持直接上传 XLSX。不要导入姓名、学号等身份信息。</p><details ${study.questions.length ? '' : 'open'}><summary>导入／替换试题</summary><form id="researchImportForm"><div class="actions">${button('researchQuestionTemplate', '下载试题模板')}<label>读取 CSV / TSV<input id="researchQuestionFile" type="file" accept=".csv,.tsv,.txt"></label></div>${area('researchQuestionSource', '粘贴 CSV 或 Excel 表格', '', 'maxlength="180000"')}<div class="actions">${button('researchCheckQuestions', '校验并预览')}</div><div id="researchImportPreview"></div><label class="check"><input id="researchReplace" type="checkbox">确认以上数据口径；若已有试题，将替换试题列表，保留既有教学方案和历史档案。</label><button type="submit" class="btn-primary">确认导入</button></form></details>
      ${study.questions.length ? `<p class="hint">勾选 1～5 道题用于 AI 设计。得分率只反映作答结果，错因需要课堂验证。</p><div class="table-wrap"><table><thead><tr><th>选题</th><th>题号</th><th>班级</th><th>年级</th><th>知识点</th><th>标注</th></tr></thead><tbody>${study.questions.map((q, i) => `<tr><td><input type="checkbox" data-question="${i}" aria-label="选择题目 ${esc(q.no)}"></td><td>${esc(q.no)}</td><td>${rate(q.classRate)}</td><td>${rate(q.gradeRate)}</td><td>${esc(q.knowledge || '待标注')}</td><td><button type="button" class="btn-secondary" data-edit-question="${i}">编辑</button></td></tr>`).join('')}</tbody></table></div><div id="researchQuestionEditor"></div>` : '<p class="hint">尚未导入试题。</p>'}</section>
      <section class="research-card"><div class="step">02 · 探究任务设计</div><h3>AI 辅助设计，教师审核</h3><p class="hint">只发送选定试题的题干、评分标准、教师标签和汇总统计。自动隐藏已登记班级与姓名、部分号码、邮箱和链接；请继续检查题干中未识别的人名、学校名等。课次照片和个体前后测记录不发送。</p>${area('researchRedact', '补充隐藏词（学校名、人名等，每行一个）', '', 'maxlength="1000"')}<div class="actions">${button('researchPreviewAi', '预览将发送给 DeepSeek 的内容')}</div><div id="researchAiPreview"></div>
      <details><summary>已保存的 AI 草案（${study.aiRuns.length}）</summary>${study.aiRuns.map((r, i) => `<div class="research-card"><strong>${esc(r.createdAt)} · ${r.reviewed ? '曾审核采用' : '待审核'} · 来源版本 ${r.sourceRevision}</strong><pre>${esc(r.content)}</pre><details><summary>当次发送记录</summary><pre>${esc(JSON.stringify(r.request, null, 2))}</pre></details><button type="button" class="btn-secondary" data-use-draft="${i}">载入方案编辑区</button></div>`).join('') || '<p class="hint">暂无草案。也可以直接填写自己的教学方案。</p>'}</details>
      <form id="researchPlanForm">${area('researchPlan', '教学方案／任务单／评价量规', study.plan, 'maxlength="40000" style="min-height:240px"')}<label class="check"><input id="researchPlanReviewed" type="checkbox" required>已核对知识准确性、活动可行性及评价标准，确认采用此版本。</label><div class="actions"><button type="submit" class="btn-primary">保存审核后的方案</button>${button('researchPlanDownload', '下载已保存任务单 HTML')}</div><p class="hint">任务单 HTML 可上传到“我的课件”用于课堂展示；下载仅含已审核方案，请勿在方案中写入个人信息。</p></form></section>
      <section class="research-card"><div class="step">03 · 课次与小组档案</div><h3>记录探究过程</h3><form id="researchLessonForm"><div class="grid">${input('researchLessonDate', '课次日期', today(), 'date', 'required')}${input('researchGroup', '小组编号（避免姓名）', '', 'text', 'required maxlength="40"')}</div>${area('researchInitial', '初始判断或方案', '', 'maxlength="4000"')}${area('researchEvidence', '实验数据、观察与讨论证据', '', 'required maxlength="6000"')}${area('researchImprovement', '修改方案与修改理由', '', 'maxlength="4000"')}${area('researchReflection', '教师反思及下一步', '', 'maxlength="4000"')}<label>作品照片（可选，先遮盖姓名／人脸）<input id="researchImage" type="file" accept="image/jpeg,image/png"></label><p class="hint">照片会缩小并重新编码以移除原始元数据，仅存入加密研究档案。评分应依据本单元审核后的量规。</p><div class="grid">${[['question','问题提出'],['evidence','证据运用'],['design','设计改进'],['reflection','反思迁移']].map(([k, label]) => `<label>${label}<select id="researchRating-${k}"><option value="">未评价</option>${[1,2,3,4].map(n => `<option value="${n}">${n} 级</option>`).join('')}</select></label>`).join('')}</div><button type="submit" class="btn-primary">保存课次记录</button></form><details><summary>已有记录（${study.lessons.length}）</summary>${study.lessons.map(l => `<article class="research-card"><h4>${esc(l.date)} · ${esc(l.group)}</h4><p>初始判断：${esc(l.initial)}</p><pre>${esc(l.evidence)}</pre><p>修改与理由：${esc(l.improvement)}</p><p>反思：${esc(l.reflection)}</p><p class="hint">问题提出 ${l.ratings.question ?? '—'} / 证据运用 ${l.ratings.evidence ?? '—'} / 设计改进 ${l.ratings.design ?? '—'} / 反思迁移 ${l.ratings.reflection ?? '—'}</p>${l.image ? `<img class="lesson-image" src="${esc(l.image)}" alt="小组作品照片">` : ''}<button type="button" class="btn-secondary" data-delete-lesson="${esc(l.id)}">删除这条记录</button></article>`).join('')}</details></section>
      <section class="research-card"><div class="step">04 · 前后比较</div><h3>同一批学生的检测变化</h3><p class="hint">使用 R001 等随机研究编号，不填写姓名或学号。只对有效配对计算平均得分率；缺测留空。前后测需覆盖相同目标、难度可比，不以这些数据单独推断因果。</p><form id="researchComparisonForm"><div class="grid">${input('researchPreDate', '前测日期', study.comparison?.preDate || '', 'date', 'required')}${input('researchPostDate', '后测日期', study.comparison?.postDate || '', 'date', 'required')}${input('researchDelayedDate', '延后测日期（选填）', study.comparison?.delayedDate || '', 'date')}</div>${area('researchComparisonBasis', '检测内容、难度可比性与实施条件说明', study.comparison?.basis || '', 'required maxlength="2000"')}<div class="actions">${button('researchComparisonTemplate', '下载前后测模板')}<label>读取 CSV / TSV<input id="researchComparisonFile" type="file" accept=".csv,.tsv,.txt"></label></div>${area('researchComparisonSource', '粘贴前后测数据（重新导入将替换本单元比较数据）', '', 'maxlength="180000"')}<div class="actions">${button('researchCheckComparison', '预览有效配对')}<button type="submit" class="btn-primary">保存前后比较</button></div><div id="researchComparisonPreview"></div></form>${study.comparison ? `<h4>已保存：前测 → 后测</h4>${metrics(study.comparison.summary.post)}<h4>已保存：前测 → 延后测</h4>${metrics(study.comparison.summary.delayed)}` : ''}</section>`;
  }
  async function update(item, message) { study = item; if (!study.aiRuns.some(r => r.id === draftRunId)) draftRunId = study.planSourceRunId || null; studies = (await api('/research/studies')).items; render(); status(message, 'success'); }
  function on(id, event, fn) { $(id)?.addEventListener(event, fn); }
  function submit(id, fn) { on(id, 'submit', e => { e.preventDefault(); action(fn, id); }); }
  function click(id, fn, own = '', allowDirty = false) { on(id, 'click', () => action(fn, own, allowDirty)); }
  const route = suffix => `/research/studies/${study.id}${suffix}`;
  async function readFile(file, target) {
    if (!file) return; if (file.size > 600000) throw new Error('文件过大，请只导入本研究单元需要的数据');
    const bytes = await file.arrayBuffer(); let value;
    try { value = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { value = new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
    $(target).value = value; $(target).dispatchEvent(new Event('input', { bubbles: true })); status('已读取，请校验预览');
  }
  function bind() {
    root.querySelectorAll('form').forEach(form => form.addEventListener('input', () => { if (form.id !== 'researchKeyForm') dirty.add(form.id); }));
    submit('researchKeyForm', async () => { const key = $('researchKey').value.trim(); $('researchKey').value = ''; settings = await api('/research/settings', 'PUT', { apiKey: key }); $('researchKeyState').textContent = '已配置个人密钥'; status('密钥已加密保存', 'success'); });
    click('researchDeleteKey', async () => { if (!confirm('删除本人的 DeepSeek 密钥？')) return; settings = await api('/research/settings', 'DELETE'); $('researchKeyState').textContent = '尚未配置密钥'; status('密钥已删除', 'success'); }, '', true);
    submit('researchCreate', async () => { const data = await api('/research/studies', 'POST', { title: $('researchTitle').value, classId: $('researchClass').value, date: $('researchDate').value }); await update(data.item, '研究单元已建立'); });
    root.querySelectorAll('[data-study]').forEach(b => b.onclick = () => { if (canLeave()) action(async () => { study = (await api(`/research/studies/${b.dataset.study}`)).item; draftRunId = null; render(); }); });
    if (!study) return;
    click('researchRefresh', async () => { study = (await api(route(''))).item; draftRunId = null; render(); status('已重新加载'); });
    click('researchDelete', async () => { if (!confirm('删除此研究单元及其中的档案、照片和 AI 历史？此操作不可撤销。')) return; await api(route(`?revision=${study.revision}`), 'DELETE'); study = null; studies = (await api('/research/studies')).items; render(); status('研究单元已删除'); });
    click('researchExport', async () => { const fresh = (await api(route(''))).item; download('研究档案.json', JSON.stringify({ schema: 'myclass-research-v1', exportedAt: new Date().toISOString(), study: fresh }, null, 2), 'application/json'); status('已导出已保存的研究档案（不含 API 密钥）', 'success'); }, '', true);
    on('researchQuestionTemplate', 'click', () => downloadTemplate('questions'));
    on('researchComparisonTemplate', 'click', () => downloadTemplate('comparison'));
    on('researchQuestionFile', 'change', e => action(() => readFile(e.target.files[0], 'researchQuestionSource'), 'researchImportForm', true));
    on('researchComparisonFile', 'change', e => action(() => readFile(e.target.files[0], 'researchComparisonSource'), 'researchComparisonForm', true));
    on('researchQuestionSource', 'input', () => { importPreview = null; $('researchImportPreview').replaceChildren(); });
    on('researchComparisonSource', 'input', () => { comparisonPreview = null; $('researchComparisonPreview').replaceChildren(); });
    click('researchCheckQuestions', async () => { const source = $('researchQuestionSource').value; const data = await api('/research/import-preview', 'POST', { source }); importPreview = { source }; $('researchImportPreview').innerHTML = `<p>共 ${data.questions.length} 道题，前 10 道预览：</p>` + table(['题号','满分','班级得分率','有效人数','知识点'], data.questions.slice(0,10).map(q => [q.no,q.maxScore,rate(q.classRate),q.participants ?? '未提供',q.knowledge || '待标注'])); status('校验通过，请确认导入'); }, 'researchImportForm', true);
    submit('researchImportForm', async () => { if (!importPreview || importPreview.source !== $('researchQuestionSource').value || !$('researchReplace').checked) throw new Error('请先校验预览并勾选确认'); const data = await api(route('/questions'), 'POST', { source: importPreview.source, revision: study.revision, replace: true }); await update(data.item, '试题已导入，请补全题干和评分标准'); });
    root.querySelectorAll('[data-edit-question]').forEach(b => b.onclick = () => { if (dirty.has('researchQuestionForm') && !confirm('放弃当前未保存的试题修改？')) return; showQuestion(Number(b.dataset.editQuestion)); });
    click('researchPreviewAi', async () => {
      if (dirty.has('researchQuestionForm') || dirty.has('researchImportForm')) throw new Error('请先保存试题修改或完成导入，再预览 AI 发送内容');
      if (!settings.configured) { $('researchSettings').open = true; throw new Error('请先填写个人 DeepSeek API Key'); }
      const questionNos = [...root.querySelectorAll('[data-question]:checked')].map(el => study.questions[Number(el.dataset.question)].no);
      preview = await api(route('/ai-preview'), 'POST', { questionNos, redactTerms: $('researchRedact').value });
      $('researchAiPreview').innerHTML = `<h4>将发送给 DeepSeek 的完整请求</h4><pre>${esc(JSON.stringify(preview.request, null, 2))}</pre><p class="hint">仅发送上述内容；预览 10 分钟内有效。API Key 作为认证头由服务端发送，不包含在正文中。</p><label class="check"><input id="researchAiConsent" type="checkbox">我已核对并移除身份信息，同意将上述内容发送给 DeepSeek，并使用个人 API 额度。</label>${button('researchGenerateAi','确认发送并生成',true)}`;
      click('researchGenerateAi', async () => {
        if (!$('researchAiConsent').checked) throw new Error('请先核对内容并勾选发送确认');
        if (dirty.size && !confirm('生成成功后将重新加载已保存档案并载入草案，放弃当前未保存内容。是否继续？')) return;
        const data = await api(route('/ai-generate'), 'POST', { previewId: preview.id, consent: true });
        if (data.conflict) { $('researchPlan').value = data.draft; dirty.add('researchPlanForm'); status(data.error, 'error'); return; }
        draftRunId = data.runId; await update(data.item, 'AI 草案已保存，请逐项审核后采用');
        $('researchPlan').value = study.aiRuns.find(r => r.id === draftRunId).content; dirty.add('researchPlanForm'); $('researchPlan').scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, '', true);
      status('请检查完整请求，尤其是题干中的身份信息');
    }, '', true);
    on('researchRedact', 'input', () => { preview = null; $('researchAiPreview').replaceChildren(); });
    root.querySelectorAll('[data-question]').forEach(el => el.addEventListener('change', () => { preview = null; $('researchAiPreview').replaceChildren(); }));
    root.querySelectorAll('[data-use-draft]').forEach(b => b.onclick = () => { if (dirty.has('researchPlanForm') && !confirm('用这份草案替换编辑区未保存内容？')) return; const r = study.aiRuns[Number(b.dataset.useDraft)]; draftRunId = r.id; $('researchPlan').value = r.content; $('researchPlanReviewed').checked = false; dirty.add('researchPlanForm'); $('researchPlan').scrollIntoView({ behavior: 'smooth' }); });
    submit('researchPlanForm', async () => { const data = await api(route('/plan'), 'PUT', { revision: study.revision, plan: $('researchPlan').value, reviewed: $('researchPlanReviewed').checked, runId: draftRunId }); await update(data.item, '教学方案已审核保存'); });
    click('researchPlanDownload', async () => { if (!study.plan) throw new Error('请先审核并保存教学方案'); download('探究任务单.html', `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>通用技术探究任务单</title><style>body{max-width:900px;margin:2rem auto;padding:1rem;font:20px/1.8 system-ui;color:#17252b}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}h1{font-size:28px}</style><h1>通用技术探究任务单</h1><pre>${esc(study.plan)}</pre></html>`, 'text/html;charset=utf-8'); status('已下载已保存方案，可上传为网页课件'); }, '', true);
    submit('researchLessonForm', async () => {
      const image = await prepareImage($('researchImage').files[0]);
      const data = await api(route('/lessons'), 'POST', { revision: study.revision, date: $('researchLessonDate').value, group: $('researchGroup').value, initial: $('researchInitial').value, evidence: $('researchEvidence').value, improvement: $('researchImprovement').value, reflection: $('researchReflection').value, image, ratings: Object.fromEntries(['question','evidence','design','reflection'].map(k => [k, $('researchRating-' + k).value])) });
      await update(data.item, '课次档案已保存');
    });
    root.querySelectorAll('[data-delete-lesson]').forEach(b => b.onclick = () => action(async () => { if (!confirm('删除这条课次记录及照片？')) return; const data = await api(route(`/lessons/${b.dataset.deleteLesson}?revision=${study.revision}`), 'DELETE'); await update(data.item, '记录已删除'); }));
    click('researchCheckComparison', async () => { const source = $('researchComparisonSource').value; const data = await api('/research/import-preview', 'POST', { kind: 'comparison', source }); comparisonPreview = { source }; $('researchComparisonPreview').innerHTML = `<h4>待保存：前测 → 后测</h4>${metrics(data.summary.post)}<h4>待保存：前测 → 延后测</h4>${metrics(data.summary.delayed)}`; status('已预览，请核对日期与可比性说明后保存'); }, 'researchComparisonForm', true);
    submit('researchComparisonForm', async () => { if (!comparisonPreview || comparisonPreview.source !== $('researchComparisonSource').value) throw new Error('请先预览有效配对'); const data = await api(route('/comparison'), 'PUT', { revision: study.revision, source: comparisonPreview.source, preDate: $('researchPreDate').value, postDate: $('researchPostDate').value, delayedDate: $('researchDelayedDate').value, basis: $('researchComparisonBasis').value }); await update(data.item, '前后比较已保存'); });
  }
  function showQuestion(index) {
    const q = study.questions[index]; preview = null; $('researchAiPreview').replaceChildren();
    $('researchQuestionEditor').innerHTML = `<form id="researchQuestionForm" class="research-card"><h4>编辑第 ${esc(q.no)} 题</h4><div class="grid">${input('rqNo','题号',q.no,'text','required maxlength="30"')}${input('rqMax','满分',q.maxScore,'number','required min="0.01" max="1000" step="any"')}${input('rqClassRate','班级得分率（0～100）',q.classRate,'number','min="0" max="100" step="any"')}${input('rqGradeRate','年级得分率（0～100）',q.gradeRate,'number','min="0" max="100" step="any"')}${input('rqZero','零分人数',q.zeroCount,'number','min="0" max="5000"')}${input('rqParticipants','有效人数',q.participants,'number','min="1" max="5000"')}</div>${area('rqStem','题干（可填写图示文字说明）',q.stem,'maxlength="6000"')}${area('rqAnswer','答案与评分标准',q.answer,'maxlength="4000"')}${input('rqKnowledge','知识点',q.knowledge,'text','maxlength="400"')}${input('rqAbility','能力要求',q.ability,'text','maxlength="400"')}${area('rqMisconception','待验证的错因（假设，不是定论）',q.misconception,'maxlength="1000"')}<button type="submit" class="btn-primary">保存试题标注</button></form>`;
    $('researchQuestionForm').addEventListener('input', () => dirty.add('researchQuestionForm'));
    submit('researchQuestionForm', async () => { const fields = { no:'rqNo',maxScore:'rqMax',classRate:'rqClassRate',gradeRate:'rqGradeRate',zeroCount:'rqZero',participants:'rqParticipants',stem:'rqStem',answer:'rqAnswer',knowledge:'rqKnowledge',ability:'rqAbility',misconception:'rqMisconception' }; const data = await api(route('/question'), 'PUT', { revision: study.revision, originalNo: q.no, question: Object.fromEntries(Object.entries(fields).map(([k,id]) => [k,$(id).value])) }); await update(data.item, '试题标注已保存'); });
    $('researchQuestionEditor').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  async function prepareImage(file) {
    if (!file) return '';
    if (!['image/jpeg','image/png'].includes(file.type) || file.size > 12 * 1024 * 1024) throw new Error('请选择 12 MB 以内的 JPEG/PNG 照片');
    let bitmap;
    try { bitmap = await createImageBitmap(file); } catch { throw new Error('无法读取这张照片，请重新导出为 JPEG/PNG 后上传'); }
    try {
      const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height)), canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d'); ctx.fillStyle = 'white'; ctx.fillRect(0,0,canvas.width,canvas.height); ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      for (const quality of [.8,.6,.4]) { const result = canvas.toDataURL('image/jpeg', quality); if (result.length < 480000) return result; }
      throw new Error('照片仍过大，请裁剪后重试');
    } finally { bitmap.close(); }
  }
  async function open(options) {
    config = options; const version = epoch;
    root.innerHTML = '<p id="researchStatus" class="status" role="status">正在读取研究档案…</p>'; busy = true;
    try {
      // Refuse before rendering a key field or transmitting research data over
      // plaintext HTTP, even if a reverse proxy is misconfigured.
      if (location.protocol !== 'https:' && !['localhost','127.0.0.1','[::1]'].includes(location.hostname)) {
        status('课题研究和 API 密钥需要安全连接。教室当前的 HTTP 投屏入口可继续使用。');
        const link = document.createElement('a');
        link.href = 'https://myclass.imst.xyz/myclass/admin.html';
        link.textContent = '打开 HTTPS 管理后台（需重新登录）';
        link.target = '_blank'; link.rel = 'noopener noreferrer'; link.className = 'btn-secondary';
        root.append(link);
        return;
      }
      const results = await Promise.all([api('/classes'), api('/research/studies'), api('/research/settings')]);
      if (version !== epoch) return;
      classes = results[0].items; studies = results[1].items; settings = results[2];
      if (study && studies.some(s => s.id === study.id)) study = (await api(route(''))).item; else study = null;
      draftRunId = study?.planSourceRunId || null; render();
    } catch (e) { if (version === epoch) status(e.message, 'error'); }
    finally { if (version === epoch) busy = false; }
  }
  window.addEventListener('beforeunload', e => { if (dirty.size || busy) { e.preventDefault(); e.returnValue = ''; } });
  window.MyClassResearch = { open, reset, canLeave };
})();
