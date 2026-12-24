// Only the campus deployment uses the school's private CA.
(() => {
  if (window.MyClassNative) return;
  if (!['10.30.13.1', 'ai.nbsdszx.cn'].includes(location.hostname)) return;
  const base = new URL('.', document.currentScript.src);
  const mobile = location.pathname.startsWith(base.pathname + 'ios');
  if (!mobile) return;
  const secureUrl = new URL('https://10.30.13.1/myclass/ios/');
  if (mobile) {
    const query = new URLSearchParams(location.search);
    for (const key of ['code', 'entry']) {
      if (query.has(key)) secureUrl.searchParams.set(key, query.get(key));
    }
  }
  const targets = document.querySelectorAll('#viewNetwork .panel-main, #viewAuth .panel-side, #viewConnect .panel-main, #viewMenu .panel-side');
  for (const target of targets) {
    // HTTPS 下连接码入口页、登录页、功能菜单页不再提示证书与 HTTPS 引导
    if (window.isSecureContext && target.closest('#viewConnect, #viewAuth, #viewMenu')) continue;
    const box = document.createElement('div');
    box.className = 'certificate-help';
    const message = document.createElement('p');
    message.textContent = !window.isSecureContext
      ? '当前为 HTTP：图片和课件可直接投屏，不能使用摄像头和麦克风。需要直播或录课时，请使用安卓 App，或在 iPhone / iPad 安装信任证书后打开 HTTPS。'
      : '扫码即可投屏图片和课件，无需安装证书。需要摄像头、麦克风或录课时，可使用安卓 App，或在 iPhone / iPad 安装信任证书后打开 HTTPS。';
    const guide = document.createElement('a');
    guide.href = new URL('certificate.html', base).href;
    guide.textContent = 'iPhone / iPad 安装证书';
    guide.target = '_blank';
    guide.rel = 'noopener noreferrer';
    const secure = document.createElement('a');
    secure.href = secureUrl.href;
    secure.textContent = '打开 HTTPS 手机端';
    const android = document.createElement('a');
    android.href = new URL('myclass.apk', base).href;
    android.textContent = '安卓下载 App';
    android.download = '';
    box.append(message, android, guide, secure);
    target.append(box);
  }
})();
