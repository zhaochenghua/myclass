// Run after incremental installDebug + assembleDebugAndroidTest (debugAbi=x86_64).
const {spawn}=require('node:child_process');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const adb='C:/Users/zch/.local/android-sdk/platform-tools/adb.exe';
function run(exe,args){return new Promise((resolve,reject)=>{const p=spawn(exe,args,{windowsHide:true});let output='';p.stdout.on('data',d=>output+=d);p.stderr.on('data',d=>output+=d);p.on('error',reject);p.on('close',code=>code?reject(Error(output)):resolve(output));});}
const ps=script=>run('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-Command',script]);
(async()=>{
 const out=path.join(os.tmpdir(),'myclass-image-viewport-android');await fs.mkdir(out,{recursive:true});
 await run(adb,['-s','emulator-5554','install','-r',path.resolve('android/AndroidStudioProject/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk')]);
 await run(adb,['-s','emulator-5554','logcat','-c']);
 const child=spawn(adb,['-s','emulator-5554','shell','am','instrument','-w','-e','imageViewport','true','cn.edu.nb3.myclass.test/cn.edu.nb3.myclass.ImportFlowInstrumentation'],{windowsHide:true});
 let log='',capture=null;child.stdout.on('data',d=>{log+=d;process.stdout.write(d);if(log.includes('IMAGE_VIEWPORT_READY')&&!capture)capture=ps(`& 'C:/Users/zch/.local/android-dev/ui.ps1'; & 'C:/Users/zch/.local/android-dev/shot.ps1' -Out '${path.join(out,'image-viewport.png')}'`);});child.stderr.on('data',d=>log+=d);
 await new Promise((resolve,reject)=>{child.on('close',resolve);child.on('error',reject)});
 const ui=await capture;if(ui)console.log(ui);await fs.writeFile(path.join(out,'instrumentation.txt'),log);
 const crashes=await run(adb,['-s','emulator-5554','logcat','-d','-s','AndroidRuntime:E']);
 if(!log.includes('PASS:')||/FATAL EXCEPTION|ANR in/.test(crashes)){
  console.log(await ps(`& 'C:/Users/zch/.local/android-dev/shot.ps1' -Out '${path.join(out,'failure.png')}'`));console.log(crashes);throw Error(log);
 }
 assert.ok(ui?.includes('图片缩放同步测试通过'),'target view missing');console.log('PASS native runtime; no crashes. Evidence: '+out);
})().catch(e=>{console.error(e);process.exitCode=1});
