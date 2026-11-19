const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {startTestServer}=require('../server/testSupport');
(async()=>{
  const server=await startTestServer({withWeb:true});let browser;
  try {
    browser=await chromium.launch({channel:'msedge',headless:true});
    const context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(server.base+'/ios/');await page.waitForFunction(()=>!document.getElementById('viewAuth').hidden);
    await page.evaluate(()=>navigator.serviceWorker.ready);
    const cached=await page.evaluate(async()=>{const names=await caches.keys();const c=await caches.open(names.find(n=>n.includes('v79')));return (await c.keys()).map(r=>new URL(r.url).pathname+new URL(r.url).search);});
    for(const asset of ['board-sync.js?v=20261118-ios','ios/js/app.js?v=20261119-image','ios/style.css?v=20261119-image','ios/js/teachingBoard.mjs?v=20261118-sync','ios/js/stylusInput.mjs?v=20261118','ios/js/narrowToolbar.mjs?v=20261118','inkRenderer.js?v=20261115-board-ink1'])
      assert.ok(cached.some(url=>url.endsWith('/'+asset)),asset+' missing from offline shell');
    await context.setOffline(true);await page.reload();
    await page.waitForFunction(()=>document.getElementById('networkRetry')&&!document.getElementById('networkRetry').disabled);
    assert.equal(await page.evaluate(()=>typeof createBoardSync),'function');
    assert.ok(await page.evaluate(()=>!!document.getElementById('stylusOnlyButton').textContent));
    assert.deepEqual(errors,[]);console.log('PASS iOS shell update, all new modules cached, shared board renderer and offline reload');
  } finally {await browser?.close();await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
