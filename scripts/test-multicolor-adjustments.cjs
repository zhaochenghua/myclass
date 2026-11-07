const {startTestServer}=require('../server/testSupport');
const {multicolorAdditionsPdf}=require('./fixtures/multicolor-additions.cjs');
const {chromium,webkit}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');

(async()=>{
  const original=Buffer.from(await multicolorAdditionsPdf());
  const server=await startTestServer({withWeb:true,port:process.argv.includes('--hold')?3107:0,seed:async({coursewareRoot})=>{
    await fs.mkdir(coursewareRoot,{recursive:true});await fs.writeFile(path.join(coursewareRoot,'colors.pdf'),original);
    await fs.writeFile(path.join(coursewareRoot,'index.json'),JSON.stringify([{id:'colors',userId:'alice',title:'多色文字与透明图片验证',url:'/myclass/public/courseware/colors.pdf',conversion:{slideCount:3,statePages:[1,1,1,1,1,2,3,3]}}]));
  }});
  const output=path.join(os.tmpdir(),'myclass-multicolor-adjustments');await fs.mkdir(output,{recursive:true});
  try{
    for(const [name,type,opts] of [['Edge',chromium,{channel:'msedge',headless:true}],['WebKit',webkit,{headless:true}]]){
      const browser=await type.launch(opts);
      try{
        const page=await browser.newPage({viewport:{width:1000,height:850},serviceWorkers:'block'}),errors=[];
        const fakeWorker=process.argv.includes('--legacy-fake-worker');
        const oldWorker=process.argv.includes('--legacy-worker');
        const legacy=fakeWorker||oldWorker;
        const fallback=process.argv.includes('--worker-fallback');
        const resources=[];
        page.on('request',request=>{if(request.url().includes('/vendor/pdfjs/'))resources.push(new URL(request.url()).pathname);});
        if(legacy)await page.addInitScript(forceFake=>{
          // Old WebViews lack these APIs. Force PDF.js's main-thread worker
          // fallback too: the reported failure occurs on this exact path.
          delete Promise.withResolvers;delete Array.prototype.at;delete window.structuredClone;
          if(forceFake)window.Worker=function(){throw new Error('Worker unavailable in compatibility test');};
        },fakeWorker);
        if(fallback){
          await page.addInitScript(()=>{window.Worker=function(){throw new Error('Worker unavailable in compatibility test');};});
        }
        if(process.argv.includes('--modern'))await page.route('**/vendor/pdfjs/**',async route=>{
          const resource=new URL(route.request().url());
          const response=await route.fetch({url:'http://10.30.13.1'+resource.pathname+resource.search});
          await route.fulfill({response});
        });
        if(fallback)await page.route('**/pdf.worker.min.mjs*',route=>route.fulfill({contentType:'text/javascript',body:'throw new Error("Modern worker unsupported in compatibility test")'}));
        if(oldWorker)await page.route('**/legacy/build/pdf.worker.min.js*',async route=>{
          const response=await route.fetch();
          // Worker globals are isolated from the page's compatibility patches.
          // Keep the same missing APIs in the real worker; its failure must
          // recover using the polyfilled main-thread worker.
          await route.fulfill({response,body:'if(typeof document==="undefined"){delete Array.prototype.at;delete self.structuredClone;throw new Error("Compatibility test: worker lacks Array.at");}\n'+await response.text()});
        });
        page.on('pageerror',e=>errors.push(e.message));await page.goto(server.base+'/ios/adjust.html');
        await page.evaluate(async base=>{
          while(typeof startAdjustment!=='function')await new Promise(r=>setTimeout(r,10));
          window.MyClassAdjustment={saved(){},close(){}};
          await startAdjustment({item:{id:'colors',title:'多色文字与透明图片验证'},entry:{slide:1,first:1,last:5},session:{apiBase:base+'/api',token:'alice-test-token'}});
        },server.base);
        await page.waitForFunction(()=>document.querySelector('.adjust-status')?.textContent.includes('识别到'),null,{timeout:60000}).catch(async error=>{
          await page.screenshot({path:path.join(output,name+'-failed.png')});
          console.error({errors,resources,body:await page.locator('body').innerText()});throw error;
        });
        const labels=await page.locator('.adjust-objects button').allTextContents();console.log(name,labels);assert.equal(labels.length,4);
        if(legacy||fallback){
          const engine=await page.evaluate(async()=>{
            const {loadPdfJs,pdfJsUsesLegacyBuild}=await import('./js/pdfview.js?v=20261107-legacyworker');
            const lib=await loadPdfJs();return {version:lib.version,legacy:pdfJsUsesLegacyBuild(),worker:lib.GlobalWorkerOptions.workerSrc};
          });
          console.log(name,'compatibility engine',engine);
          assert.equal(engine.version,'3.11.174');assert.equal(engine.legacy,true);
          assert(engine.worker.includes('/legacy/build/pdf.worker.min.js'));
          assert(resources.some(url=>url.endsWith('/legacy/build/pdf.worker.min.js')));
          assert(!resources.some(url=>url.endsWith('/pdfjs/build/pdf.min.js')));
        }
        await page.locator('.adjust-objects button').filter({hasText:/^BLUE /}).click();
        await page.getByRole('button',{name:'微调↑',exact:true}).evaluate(b=>{for(let i=0;i<10;i++)b.click();});
        await page.locator('.adjust-objects button').filter({hasText:/^图片 /}).click();
        await page.getByRole('button',{name:'微调→',exact:true}).evaluate(b=>{for(let i=0;i<100;i++)b.click();});
        await page.getByRole('button',{name:'保存调整',exact:true}).click();
        await page.getByText('已保存到课件，预览和下次播放将使用此调整。',{exact:true}).waitFor();
        const saved=await(await server.api('/courseware/colors/adjustments')).json();
        assert(saved.slides[1].layers.every(l=>l.id.startsWith('pdf2:')));
        assert(saved.slides[1].layers.some(l=>l.dx===200));assert(saved.slides[1].layers.some(l=>l.dy===-20));
        const url=(await(await server.api('/courseware')).json()).items[0].url;
        const checks=await page.evaluate(async url=>{
          const {openPdfDocument,renderPdfPage}=await import('./js/pdfview.js?v=20261107-legacyworker');
          const original=await openPdfDocument('/myclass/public/courseware/colors.pdf'),adjusted=await openPdfDocument(url);
          const base=document.createElement('canvas');await renderPdfPage(original,1,base,1000);
          const basePixels=base.getContext('2d').getImageData(0,0,base.width,base.height).data;
          const result=[];
          for(let n=1;n<=8;n++){
            const a=document.createElement('canvas'),b=document.createElement('canvas');await renderPdfPage(original,n,a,1000);await renderPdfPage(adjusted,n,b,1000);
            const x=a.getContext('2d').getImageData(0,0,a.width,a.height).data,y=b.getContext('2d').getImageData(0,0,b.width,b.height).data;
            let changed=0,outside=0,backgroundErrors=0;
            for(let i=0;i<x.length;i+=4){
              const px=i/4%a.width,py=Math.floor(i/4/a.width);
              if(Math.max(...[0,1,2].map(k=>Math.abs(x[i+k]-y[i+k])))>15){
                changed++;
                if(!(px>160&&px<280&&py>150&&py<205)&&!(n>=3&&px>=295&&px<=705&&py>=295&&py<=455))outside++;
              }
              // The vacated picture location includes text and grid lines.
              if(n>=3&&n<=5&&px>305&&px<495&&py>305&&py<445&&Math.max(...[0,1,2].map(k=>Math.abs(basePixels[i+k]-y[i+k])))>15)backgroundErrors++;
            }
            result.push({n,changed,outside,backgroundErrors});if(n===5)window.adjustedPicture=b.toDataURL();
          }
          return result;
        },url);
        console.log(name,checks);assert.equal(checks[0].changed,0);assert(checks.slice(1,5).every(c=>c.changed>100));
        assert(checks.every(c=>!c.outside&&!c.backgroundErrors));assert(checks.slice(5).every(c=>!c.changed));
        await fs.writeFile(path.join(output,name+'-saved.png'),Buffer.from((await page.evaluate(()=>window.adjustedPicture)).split(',')[1],'base64'));
        await page.screenshot({path:path.join(output,name+'-editor.png')});
        assert.deepEqual(await fs.readFile(path.join(server.directory,'courseware/colors.pdf')),original);
        // Reopening must restore both offsets, including a multicolour PNG.
        await page.getByRole('button',{name:'返回预览',exact:true}).click();
        await page.evaluate(async base=>startAdjustment({item:{id:'colors'},entry:{slide:1,first:1,last:5},session:{apiBase:base+'/api',token:'alice-test-token'}}),server.base);
        await page.waitForFunction(()=>document.querySelector('.adjust-status')?.textContent.includes('识别到'));
        assert.equal(await page.getByRole('button',{name:'恢复本页',exact:true}).isDisabled(),false);
        await page.getByRole('button',{name:'返回预览',exact:true}).click();
        await page.evaluate(async base=>startAdjustment({item:{id:'colors'},entry:{slide:3,first:7,last:8},session:{apiBase:base+'/api',token:'alice-test-token'}}),server.base);
        await page.waitForFunction(()=>document.querySelector('.adjust-status')?.textContent.includes('原有内容移动'));
        assert.equal(await page.getByRole('button',{name:'保存调整',exact:true}).isDisabled(),true);
        assert.deepEqual(errors.filter(message=>!(oldWorker&&message==='Compatibility test: worker lacks Array.at')),[]);
        assert.equal((await server.api('/courseware/colors/adjustments','alice','PUT',{slide:1,reset:true,sourceVersion:saved.sourceVersion,revision:saved.revision})).status,200);
      }finally{await browser.close();}
    }
    console.log('PASS: blue/black text, green vector, transparent multicolour image, restored background, persistent offsets, subsequent animation states, unchanged original/other slides, moved-content rejection. Evidence:',output);
    if(process.argv.includes('--hold')){console.log(JSON.stringify({base:server.base,directory:server.directory}));await new Promise(r=>{process.once('SIGINT',r);process.once('SIGTERM',r);});}
  }finally{await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
