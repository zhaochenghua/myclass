// 手机端黑板笔迹 → 大屏黑板（像素级验证）
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { startTestServer } = require('../server/testSupport');

(async () => {
  const server = await startTestServer({ withWeb: true });
  const wsUrl = server.base.replace(/^http/, 'ws') + '/ws';
  let browser, teacher;
  const inbox = [];
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => { Element.prototype.requestFullscreen = async () => {}; });
    await page.goto(server.base + '/');
    await page.waitForFunction(() => /^\d{4}$/.test(document.getElementById('roomCode').textContent));
    const code = await page.evaluate(() => document.getElementById('roomCode').textContent.trim());

    teacher = new WebSocket(wsUrl);
    teacher.on('message', raw => inbox.push(JSON.parse(raw.toString())));
    await once(teacher, 'open');
    teacher.send(JSON.stringify({ type: 'teacher.join', code }));
    for (let i = 0; i < 40 && !inbox.some(m => m.type === 'join.accepted'); i += 1) await new Promise(r => setTimeout(r, 50));

    teacher.send(JSON.stringify({ type: 'blackboard.state', active: true, background: 'light' }));
    await page.waitForTimeout(400);

    const sample = (x, y) => page.evaluate(({ x, y }) => {
      const canvas = document.getElementById('blackboardCanvas');
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const d = canvas.getContext('2d').getImageData(Math.round(x * ratio), Math.round(y * ratio), 1, 1).data;
      return [d[0], d[1], d[2]];
    }, { x, y });

    // 手机端从 (0.2,0.3) 划到 (0.8,0.3)，颜色 #0057B8
    const send = payload => teacher.send(JSON.stringify(payload));
    send({ type: 'board.annotation', action: 'begin', strokeId: 's1', color: '#0057B8', width: 0.02, mode: 'solid',
      points: [{ x: 0.2, y: 0.3, t: 0, p: 0.5 }] });
    send({ type: 'board.annotation', action: 'points', strokeId: 's1',
      points: [{ x: 0.5, y: 0.3, t: 10, p: 0.5 }, { x: 0.8, y: 0.3, t: 20, p: 0.5 }] });
    send({ type: 'board.annotation', action: 'end', strokeId: 's1' });
    await page.waitForTimeout(500);

    const onStroke = await sample(640, 240);
    const offStroke = await sample(640, 520);
    assert.ok(onStroke[2] > 120 && onStroke[0] < 120, '大屏应出现手机端画的蓝色笔迹：' + onStroke);
    assert.ok(offStroke[0] > 230 && offStroke[1] > 230 && offStroke[2] > 230, '笔迹之外应保持白板底色：' + offStroke);

    // 撤销后笔迹消失
    send({ type: 'board.annotation', action: 'undo' });
    await page.waitForTimeout(400);
    const afterUndo = await sample(640, 240);
    assert.ok(afterUndo[0] > 230 && afterUndo[2] > 230, '撤销后应恢复白板底色：' + afterUndo);

    // New phones use a fixed 16:9 document, never the current viewer viewport.
    send({type:'board.annotation',action:'begin',strokeId:'fixed',aspect:16/9,color:'#0057B8',width:6/900,points:[{x:.2,y:.5}]});
    send({type:'board.annotation',action:'points',strokeId:'fixed',points:[{x:.8,y:.5}]});
    send({type:'board.annotation',action:'end',strokeId:'fixed'});
    await page.waitForTimeout(100);
    const fixed = await page.evaluate(()=>state.blackboard.pages[0].strokes.at(-1));
    assert.equal(fixed.points[0].y,400);
    assert.ok(Math.abs(fixed.width-4.8)<1e-6);
    assert.equal(fixed.uniformInk,true);
    await page.evaluate(()=>{state.blackboard.panX=100;state.blackboard.scale=2;renderBlackboard();});
    send({type:'board.annotation',action:'begin',strokeId:'fixed2',aspect:16/9,color:'#0057B8',width:6/900,points:[{x:.2,y:.5}]});
    send({type:'board.annotation',action:'end',strokeId:'fixed2'});
    await page.waitForTimeout(100);
    const second = await page.evaluate(()=>state.blackboard.pages[0].strokes.at(-1));
    assert.deepEqual(second.points,fixed.points.slice(0,1),'viewer pan cannot change phone world coordinates');
    send({type:'board.annotation',action:'clear'});
    await page.waitForTimeout(100);

    // 关掉黑板后不再落笔（避免误画到课件上）
    send({ type: 'blackboard.state', active: false });
    await page.waitForTimeout(400);
    send({ type: 'board.annotation', action: 'begin', strokeId: 's2', color: '#D00000', width: 0.02, points: [{ x: 0.5, y: 0.5 }] });
    await page.waitForTimeout(300);
    const strokes = await page.evaluate(() => state.blackboard.pages[0].strokes.length);
    assert.equal(strokes, 0, '黑板关闭时手机笔迹应被忽略');

    assert.deepEqual(errors, []);
    console.log('PASS: 手机端黑板笔迹落到大屏（含撤销与关闭保护）');
  } finally {
    teacher?.close();
    await browser?.close();
    await server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
