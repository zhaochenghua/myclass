// Isolated browser test. All identities/data/keys are synthetic; the AI response
// is mocked locally. The real provider request contract is tested in research.test.js.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startTestServer } = require('../server/testSupport');
const { createResearchStore } = require('../server/researchStore');

(async () => {
  const server = await startTestServer({ withWeb: true });
  const output = path.join(os.tmpdir(), 'myclass-research-proof'); await fs.mkdir(output, { recursive: true });
  let browser, page;
  try {
    let c = (await (await server.api('/classes','alice','POST',{name:'研究测试班'})).json()).item;
    await server.api(`/classes/${c.id}`,'alice','PUT',{name:c.name,students:[{number:'280601',name:'张三'}],revision:c.revision});
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
    const errors = [], external = []; page.on('pageerror', e => errors.push(e.message)); page.on('request', r => { if (/deepseek\.com/.test(r.url())) external.push(r.url()); });
    page.on('dialog', d => d.accept());
    await page.addInitScript(() => localStorage.setItem('admin_token','alice-test-token'));
    await page.goto(server.base + '/admin.html');
    await page.getByRole('button',{name:'课题研究',exact:true}).click();
    await page.locator('#researchTitle').fill('结构与稳定性试点'); await page.locator('#researchClass').selectOption(c.id);
    await page.locator('#researchCreate button').click();
    await page.getByText('研究单元已建立',{exact:true}).waitFor();
    await page.locator('#researchSettings summary').click();
    const key='sk-browser-fake-key-1234567890'; await page.locator('#researchKey').fill(key); await page.locator('#researchKeyForm button').click();
    await page.getByText('密钥已加密保存',{exact:true}).waitFor(); assert.equal(await page.locator('#researchKey').inputValue(),'');
    const csv='题号,满分,班级得分率,年级得分率,零分人数,有效人数,题干,答案与评分标准\n32,2,20%,18.75%,15,20,"张三在研究测试班设计支架，13812345678，分析底座对稳定性的影响。",依据可重复实验与变量控制评分';
    await page.locator('#researchQuestionSource').fill(csv); await page.locator('#researchCheckQuestions').click();
    await page.getByText('校验通过，请确认导入',{exact:true}).waitFor(); await page.locator('#researchReplace').check(); await page.locator('#researchImportForm button[type=submit]').click();
    await page.getByText('试题已导入，请补全题干和评分标准',{exact:true}).waitFor();
    await page.locator('[data-edit-question="0"]').click(); await page.locator('#rqKnowledge').fill('结构与稳定性'); await page.locator('#rqAbility').fill('变量控制与证据推理'); await page.locator('#researchQuestionForm button').click();
    await page.getByText('试题标注已保存',{exact:true}).waitFor();
    await page.locator('[data-question="0"]').check(); await page.locator('#researchPreviewAi').click();
    await page.locator('#researchAiConsent').waitFor(); const previewText=await page.locator('#researchAiPreview pre').innerText();
    for(const secret of ['张三','研究测试班','13812345678',key]) assert.ok(!previewText.includes(secret),secret);
    await page.locator('#researchGenerateAi').click(); await page.getByText('请先核对内容并勾选发送确认',{exact:true}).waitFor();
    const store=createResearchStore(path.join(server.directory,'server','data','research'));
    const draft='一、探究问题：底座如何影响稳定性？\n二、预测—控制变量—重复实验—用证据修改方案。\n三、四维量规：问题提出、证据运用、设计改进、反思迁移。\n<script>window.researchXss=true</script>';
    await page.route('**/api/research/studies/*/ai-generate', async route => {
      const id=new URL(route.request().url()).pathname.split('/').at(-2), s=await store.get('alice',id);
      const item=await store.mutate('alice',id,s.revision,s => { s.aiRuns.push({id:'browser-mock-run',createdAt:new Date().toISOString(),model:'deepseek-chat',sourceRevision:s.revision,request:JSON.parse(previewText),content:draft,reviewed:false}); });
      await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({item,runId:'browser-mock-run'})});
    });
    await page.locator('#researchAiConsent').check(); await page.locator('#researchGenerateAi').click();
    await page.getByText('AI 草案已保存，请逐项审核后采用',{exact:true}).waitFor();
    assert.equal(await page.locator('#researchPlan').inputValue(),draft); assert.equal(await page.evaluate(() => window.researchXss),undefined);
    await page.locator('#researchPlanReviewed').check(); await page.locator('#researchPlanForm button[type=submit]').click();
    await page.getByText('教学方案已审核保存',{exact:true}).waitFor();
    const planDownload=page.waitForEvent('download'); await page.locator('#researchPlanDownload').click(); const htmlFile=path.join(output,'task-sheet.html'); await (await planDownload).saveAs(htmlFile);
    const html=await fs.readFile(htmlFile,'utf8'); assert.ok(html.includes('&lt;script&gt;')); assert.ok(!html.includes('<script>'));
    // The downloaded task sheet can enter the existing courseware pipeline.
    const upload=new FormData(); upload.append('file',new Blob([html],{type:'text/html'}),'探究任务单.html'); upload.append('share','false');
    const uploaded=await fetch(server.base+'/api/courseware',{method:'POST',headers:{Authorization:'Bearer alice-test-token'},body:upload}); assert.equal(uploaded.status,200);
    await page.locator('#researchGroup').fill('G01'); await page.locator('#researchInitial').fill('初始认为只与底座有关'); await page.locator('#researchEvidence').fill('保持材料一致，比较三种底座与两种重心，共重复实验三轮'); await page.locator('#researchImprovement').fill('依据数据修改支架底座和配重');
    await page.locator('#researchRating-evidence').selectOption('3');
    const samplePng=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=320;c.height=180;const x=c.getContext('2d');x.fillStyle='white';x.fillRect(0,0,320,180);x.fillStyle='navy';x.fillRect(100,40,120,100);return c.toDataURL('image/png').split(',')[1];});
    await page.locator('#researchImage').setInputFiles({name:'sample.png',mimeType:'image/png',buffer:Buffer.from(samplePng,'base64')});
    await page.locator('#researchLessonForm button[type=submit]').click(); await page.getByText('课次档案已保存',{exact:true}).waitFor();
    await page.locator('#researchPreDate').fill('2026-11-01'); await page.locator('#researchPostDate').fill('2026-11-23'); await page.locator('#researchComparisonBasis').fill('同一批学生，同一知识目标与评分标准，前后题目情境不同');
    await page.locator('#researchComparisonSource').fill('研究编号,前测,后测,满分\nR001,0,5,10\nR002,5,10,10\nR003,,8,10');
    await page.locator('#researchCheckComparison').click(); await page.getByText('已预览，请核对日期与可比性说明后保存',{exact:true}).waitFor(); await page.locator('#researchComparisonForm button[type=submit]').click();
    await page.getByText('前后比较已保存',{exact:true}).waitFor(); assert.ok((await page.locator('#tab-research').innerText()).includes('50 个百分点'));
    const archiveDownload=page.waitForEvent('download'); await page.locator('#researchExport').click(); const archiveFile=path.join(output,'research-test.json'); await (await archiveDownload).saveAs(archiveFile);
    const archive=JSON.parse(await fs.readFile(archiveFile,'utf8')); assert.equal(archive.study.lessons.length,1); assert.ok(archive.study.lessons[0].image.startsWith('data:image/jpeg;')); assert.equal(archive.study.comparison.summary.post.n,2); assert.equal(archive.study.aiRuns[0].reviewed,true); assert.ok(!JSON.stringify(archive).includes(key));
    await page.locator('#tab-research').screenshot({path:path.join(output,'desktop.png')});
    await page.setViewportSize({width:390,height:844}); await page.locator('#tab-research').screenshot({path:path.join(output,'mobile.png')});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2),false,'mobile must not overflow');
    await page.locator('#researchRefresh').click(); await page.getByText('已重新加载',{exact:true}).waitFor(); assert.equal(await page.locator('#researchPlan').inputValue(),draft);
    assert.equal(await page.evaluate(secret => Object.values(localStorage).some(v=>v.includes(secret)) || Object.values(sessionStorage).some(v=>v.includes(secret)),key),false);
    await page.locator('#logoutButton').click(); await page.locator('#loginPanel').waitFor({state:'visible'}); assert.equal(await page.locator('#tab-research').innerText(),'');
    assert.deepEqual(errors,[]); assert.deepEqual(external,[]);
    console.log('Research browser flow passed: import, labeling, consent, mocked AI, review, safe HTML courseware, photo archive, paired comparison, export, mobile and logout.');
    console.log('Evidence: '+output);
  } catch (e) {
    if (page) { console.error('Research status:', await page.locator('#researchStatus').textContent().catch(()=>'')); await page.screenshot({path:path.join(output,'failure.png'),fullPage:true}).catch(()=>{}); }
    throw e;
  } finally { await browser?.close(); await server.close(); }
})().catch(e => { console.error(e); process.exitCode=1; });
