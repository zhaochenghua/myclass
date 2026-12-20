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
    const cached=await page.evaluate(async()=>{const names=await caches.keys();const c=await caches.open(names.find(n=>n.startsWith('myclass-ios-')));return (await c.keys()).map(r=>new URL(r.url).pathname+new URL(r.url).search);});
    const references=await page.evaluate(()=>[...document.querySelectorAll('script[src],link[rel="stylesheet"]')].map(el=>new URL(el.src||el.href).pathname.replace(/^.*\/myclass\//,'')+new URL(el.src||el.href).search));
    for(const asset of [...references,'ios/js/homeNav.mjs?v=20261217-home','ios/js/orientation.mjs?v=20261217-home','ios/js/fullscreen.mjs?v=20261123-micfullscreen','ios/js/recordingBoard.mjs?v=20261123-recordboard','ios/js/teachingBoard.mjs?v=20261123-recordboard','ios/js/signaling.js?v=20261122-scan','ios/js/teachingBoard.mjs?v=20261122-display','ios/js/stylusInput.mjs?v=20261118','ios/js/narrowToolbar.mjs?v=20261122-display','ios/js/orientation.mjs?v=20261123-micfullscreen','ios/js/annotation.js?v=20261122-display'])
      assert.ok(cached.some(url=>url.endsWith('/'+asset)),asset+' missing from offline shell');
    await context.setOffline(true);await page.reload();
    await page.waitForFunction(()=>!!window.__myclassApp);
    await page.waitForFunction(()=>document.getElementById('networkRetry')&&!document.getElementById('networkRetry').disabled);
    assert.equal(await page.evaluate(()=>typeof createBoardSync),'function');
    assert.ok(await page.evaluate(()=>!!document.getElementById('stylusOnlyButton').textContent));
    await page.locator('#displayOrientation').click();
    await page.locator('[data-display-mode="landscape"]').click();
    assert.equal(await page.locator('#orientationRoot').getAttribute('data-rotated'),'true');
    await page.goto(server.base+'/ios?code=1234&entry='+'a'.repeat(48));
    await page.waitForFunction(()=>document.getElementById('networkRetry')&&!document.getElementById('networkRetry').disabled);
    assert.equal(new URL(page.url()).searchParams.get('code'),'1234');
    assert.equal(new URL(page.url()).searchParams.get('entry'),'a'.repeat(48));
    assert.deepEqual(errors,[]);console.log('PASS iOS shell update, all new modules cached, shared board renderer and offline reload');
  } finally {await browser?.close();await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
