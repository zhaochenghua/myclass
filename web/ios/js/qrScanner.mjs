// 网页端扫码连接教室大屏（兼容 Android WebView / Chrome 与 iOS Safari / PWA）。
//
// 解码策略：
//  1. 优先使用浏览器原生的 BarcodeDetector（Android Chrome / WebView 硬件加速，零开销）；
//  2. 不支持时（如 iOS Safari）按需加载本地 jsQR.js，在离屏 canvas 上逐帧识别。
// 不依赖外部 CDN，校园局域网离线可用。

const JSQR_URL = './js/jsQR.js?v=20261220-qr1';
const SCAN_INTERVAL_MS = 160;
const MAX_SCAN_EDGE = 640;

let jsqrPromise = null;
let nativeDetectorPromise = null;

/** 从二维码文本中提取教室连接码（4 位数字）和可选的 entryKey（48 位十六进制）。 */
export function parseClassroomQr(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  if (/^\d{4}$/.test(text)) return { code: text, entry: null };
  try {
    const url = new URL(text);
    const code = url.searchParams.get('code') || '';
    if (!/^\d{4}$/.test(code)) return null;
    const rawEntry = url.searchParams.get('entry') || '';
    const entry = /^[a-f0-9]{48}$/i.test(rawEntry) ? rawEntry.toLowerCase() : null;
    return { code, entry };
  } catch {
    return null;
  }
}

function getNativeDetector() {
  if (nativeDetectorPromise) return nativeDetectorPromise;
  nativeDetectorPromise = (async () => {
    if (typeof window.BarcodeDetector !== 'function') return null;
    try {
      const formats = await window.BarcodeDetector.getSupportedFormats();
      if (Array.isArray(formats) && formats.includes('qr_code')) {
        return new window.BarcodeDetector({ formats: ['qr_code'] });
      }
    } catch { /* 回退到 jsQR */ }
    return null;
  })();
  return nativeDetectorPromise;
}

function loadJsQr() {
  if (typeof window.jsQR === 'function') return Promise.resolve(window.jsQR);
  if (jsqrPromise) return jsqrPromise;
  jsqrPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = JSQR_URL;
    script.async = true;
    script.onload = () => {
      if (typeof window.jsQR === 'function') resolve(window.jsQR);
      else reject(new Error('二维码识别模块加载失败'));
    };
    script.onerror = () => {
      jsqrPromise = null;
      reject(new Error('无法加载二维码识别模块'));
    };
    document.head.appendChild(script);
  });
  return jsqrPromise;
}

export function createQrScanner({ toast, onResult }) {
  let active = null;

  function close() {
    if (!active) return;
    const session = active;
    active = null;
    session.closed = true;
    clearTimeout(session.timer);
    document.removeEventListener('keydown', session.onKeydown);
    document.removeEventListener('visibilitychange', session.onVisibility);
    if (session.stream) {
      for (const track of session.stream.getTracks()) {
        try { track.stop(); } catch { /* ignore */ }
      }
    }
    session.video.srcObject = null;
    session.modal.remove();
  }

  async function open() {
    if (active) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      toast('当前浏览器不支持调用摄像头，请手动输入 4 位连接码', { warn: true, duration: 3500 });
      return;
    }

    const modal = document.createElement('div');
    modal.className = 'qr-scanner-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', '扫码连接教室大屏');

    const video = document.createElement('video');
    video.className = 'qr-scanner-video';
    video.setAttribute('playsinline', '');
    video.setAttribute('muted', '');
    video.muted = true;
    video.autoplay = true;

    const top = document.createElement('header');
    top.className = 'qr-scanner-top';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'pill qr-scanner-close';
    closeBtn.textContent = '取消';
    const title = document.createElement('span');
    title.className = 'qr-scanner-title';
    title.textContent = '扫码连接';
    const spacer = document.createElement('span');
    spacer.className = 'qr-scanner-spacer';
    top.append(closeBtn, title, spacer);

    const reticleWrap = document.createElement('div');
    reticleWrap.className = 'qr-scanner-reticle-wrap';
    const reticle = document.createElement('div');
    reticle.className = 'qr-scanner-reticle';
    const hint = document.createElement('p');
    hint.className = 'qr-scanner-hint';
    hint.textContent = '正在打开摄像头…';
    reticleWrap.append(reticle, hint);

    modal.append(video, top, reticleWrap);
    document.body.appendChild(modal);

    const session = {
      modal,
      video,
      hint,
      stream: null,
      timer: null,
      closed: false,
      onKeydown: (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
        }
      },
      onVisibility: () => {
        if (document.visibilityState === 'hidden') close();
      }
    };
    active = session;
    closeBtn.addEventListener('click', close);
    document.addEventListener('keydown', session.onKeydown);
    document.addEventListener('visibilitychange', session.onVisibility);

    try {
      const [stream, initialDetector, jsQR] = await Promise.all([
        navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 }
          }
        }),
        getNativeDetector(),
        loadJsQr().catch(() => null)
      ]);
      if (session.closed) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      session.stream = stream;
      video.srcObject = stream;
      // 尽量开启连续自动对焦，避免对着大屏/显示器时失焦
      const videoTrack = stream.getVideoTracks()[0];
      videoTrack?.applyConstraints?.({ advanced: [{ focusMode: 'continuous' }] })?.catch(() => {});
      await video.play().catch(() => {});

      let detector = initialDetector;
      if (!detector && !jsQR) {
        throw new Error('二维码识别模块不可用');
      }
      if (session.closed) return;

      hint.textContent = '请将教室大屏上的二维码放入框内';

      const canvas = document.createElement('canvas');
      const ctx2d = canvas.getContext('2d', { willReadFrequently: true });
      let lastInvalidAt = 0;
      let frameIndex = 0;

      const scanWithJsQr = () => {
        if (!jsQR || !ctx2d) return null;
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        // 交替扫描：奇数帧裁切中心取景框（原分辨率更清晰，适合远距离扫大屏），偶数帧扫整幅画面
        const useCrop = (frameIndex % 2) === 0;
        let sx = 0, sy = 0, sw = vw, sh = vh;
        if (useCrop) {
          const side = Math.round(Math.min(vw, vh) * 0.65);
          sx = Math.round((vw - side) / 2);
          sy = Math.round((vh - side) / 2);
          sw = side;
          sh = side;
        }
        const scale = Math.min(1, MAX_SCAN_EDGE / Math.max(sw, sh));
        const w = Math.max(1, Math.round(sw * scale));
        const h = Math.max(1, Math.round(sh * scale));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        ctx2d.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
        const image = ctx2d.getImageData(0, 0, w, h);
        const found = jsQR(image.data, w, h, { inversionAttempts: 'attemptBoth' });
        return found?.data || null;
      };

      const tick = async () => {
        if (session.closed) return;
        let rawText = null;
        try {
          if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
            if (detector) {
              try {
                const codes = await detector.detect(video);
                if (codes && codes.length > 0) rawText = codes[0].rawValue || '';
              } catch {
                // 部分国产安卓 WebView 虽然声明支持 BarcodeDetector，但缺少 GMS 模块会抛错，直接切到 jsQR
                detector = null;
              }
            }
            if (!rawText) {
              rawText = scanWithJsQr();
            }
            frameIndex++;
          }
        } catch { /* 单帧解码异常忽略，继续下一帧 */ }

        if (session.closed) return;
        if (rawText) {
          const parsed = parseClassroomQr(rawText);
          if (parsed) {
            close();
            onResult(parsed);
            return;
          }
          const now = Date.now();
          if (now - lastInvalidAt > 1800) {
            lastInvalidAt = now;
            hint.textContent = '未识别到教室连接码，请对准大屏上的二维码';
          }
        }
        session.timer = setTimeout(tick, SCAN_INTERVAL_MS);
      };

      session.timer = setTimeout(tick, SCAN_INTERVAL_MS);
    } catch (error) {
      close();
      const name = error?.name || '';
      const msg = name === 'NotAllowedError' || name === 'PermissionDeniedError'
        ? '未获得摄像头权限，请在系统设置中允许后重试'
        : (error?.message || '无法打开摄像头，请手动输入 4 位连接码');
      toast(msg, { warn: true, duration: 3500 });
    }
  }

  return { open, close, isOpen: () => Boolean(active) };
}
