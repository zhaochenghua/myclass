// 移动端视频遥控预览与拖动缩略图模块：
// 使用隐藏 <video> + HTTP Range 按需抽帧，配合内存缓存与单并发队列，
// 拖动进度条时实时在浮窗与主预览区显示对应画面，零服务端改造，兼容 Chrome 74+ 与 iOS Safari。

const CACHE_MAX_ENTRIES = 48;

export function createVideoScrubber({
  stageCanvas,
  stageEmpty,
  bubble,
  bubbleCanvas,
  bubbleTime,
  seekInput,
  formatTime,
  onDuration
}) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.preload = 'metadata';
  video.crossOrigin = 'anonymous';
  video.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:2px;height:2px;opacity:0;pointer-events:none';
  document.body.appendChild(video);

  let currentUrl = '';
  let objectUrl = '';
  let ready = false;
  let duration = 0;
  let seeking = false;
  let pendingTime = null;
  let scrubbing = false;
  let hasDrawnFrame = false;
  let seekWatchdog = 0;
  const frameCache = new Map();

  function revokeObjectUrl() {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = '';
    }
  }

  function clearCanvas(canvas) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function setEmptyVisible(visible) {
    if (stageEmpty) stageEmpty.hidden = !visible;
  }

  function cacheKey(seconds) {
    const step = duration > 180 ? 2 : duration > 60 ? 1 : 0.5;
    return Math.round(seconds / step) * step;
  }

  function putCache(key, source) {
    if (frameCache.has(key)) frameCache.delete(key);
    const thumb = document.createElement('canvas');
    const vw = source.videoWidth || source.width || 320;
    const vh = source.videoHeight || source.height || 180;
    const targetW = 320;
    const targetH = Math.max(90, Math.round((targetW * vh) / Math.max(1, vw)));
    thumb.width = targetW;
    thumb.height = Math.min(320, targetH);
    const ctx = thumb.getContext('2d');
    if (ctx) {
      try {
        ctx.drawImage(source, 0, 0, thumb.width, thumb.height);
      } catch {
        return null;
      }
    }
    frameCache.set(key, thumb);
    while (frameCache.size > CACHE_MAX_ENTRIES) {
      const oldest = frameCache.keys().next().value;
      frameCache.delete(oldest);
    }
    return thumb;
  }

  function drawToTarget(targetCanvas, source) {
    if (!targetCanvas || !source) return;
    const sw = source.videoWidth || source.width || 0;
    const sh = source.videoHeight || source.height || 0;
    if (!sw || !sh) return;
    const cw = targetCanvas.width;
    const ch = targetCanvas.height;
    const ctx = targetCanvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#05080b';
    ctx.fillRect(0, 0, cw, ch);
    const scale = Math.min(cw / sw, ch / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    const dx = (cw - dw) / 2;
    const dy = (ch - dh) / 2;
    try {
      ctx.drawImage(source, dx, dy, dw, dh);
    } catch {
      /* 跨域或尚未解码完成时静默忽略 */
    }
  }

  function paintFrame(source) {
    if (!source) return;
    drawToTarget(stageCanvas, source);
    if (scrubbing && bubbleCanvas) {
      drawToTarget(bubbleCanvas, source);
    }
    hasDrawnFrame = true;
    setEmptyVisible(false);
  }

  function finishSeekCycle() {
    clearTimeout(seekWatchdog);
    seekWatchdog = 0;
    seeking = false;
    if (pendingTime !== null && ready) {
      const next = pendingTime;
      pendingTime = null;
      requestFrame(next);
    }
  }

  function requestFrame(seconds) {
    if (!ready || !Number.isFinite(seconds)) return;
    const maxT = duration > 0.2 ? duration - 0.1 : Math.max(0, duration);
    const clamped = Math.max(0, Math.min(maxT, seconds));
    const key = cacheKey(clamped);
    const cached = frameCache.get(key);
    if (cached) {
      paintFrame(cached);
      return;
    }
    if (seeking) {
      pendingTime = clamped;
      return;
    }
    seeking = true;
    clearTimeout(seekWatchdog);
    seekWatchdog = setTimeout(finishSeekCycle, 2200);
    try {
      if (Math.abs((video.currentTime || 0) - clamped) < 0.08 && video.readyState >= 2) {
        const thumb = putCache(key, video);
        if (thumb) paintFrame(thumb);
        finishSeekCycle();
        return;
      }
      video.currentTime = clamped;
    } catch {
      finishSeekCycle();
    }
  }

  video.addEventListener('loadedmetadata', () => {
    ready = true;
    if (Number.isFinite(video.duration) && video.duration > 0) {
      duration = video.duration;
      if (typeof onDuration === 'function') onDuration(duration);
    }
    const target = pendingTime !== null ? pendingTime : Math.min(1, duration * 0.05);
    pendingTime = null;
    requestFrame(target);
  });

  video.addEventListener('seeked', () => {
    if (ready && video.videoWidth > 0) {
      const key = cacheKey(video.currentTime || 0);
      const thumb = putCache(key, video);
      if (thumb) paintFrame(thumb);
      else paintFrame(video);
    }
    finishSeekCycle();
  });

  video.addEventListener('error', () => {
    ready = false;
    finishSeekCycle();
  });

  function positionBubble(ratio) {
    if (!bubble || !seekInput) return;
    const r = Math.max(0, Math.min(1, Number(ratio) || 0));
    const trackW = seekInput.clientWidth || 260;
    const bubbleW = bubble.offsetWidth || 168;
    const thumbPad = 12;
    const rawLeft = thumbPad + r * Math.max(0, trackW - thumbPad * 2);
    const half = bubbleW / 2;
    const clampedLeft = Math.max(half, Math.min(trackW - half, rawLeft));
    bubble.style.left = `${clampedLeft}px`;
  }

  function load(item) {
    const nextUrl = item?.url || '';
    const file = item?.preparedFile || item?.file || null;
    const sourceKey = file ? `file:${file.name}:${file.size}:${file.lastModified}` : nextUrl;
    if (sourceKey && sourceKey === currentUrl) return;

    currentUrl = sourceKey;
    ready = false;
    duration = 0;
    seeking = false;
    pendingTime = null;
    hasDrawnFrame = false;
    clearTimeout(seekWatchdog);
    seekWatchdog = 0;
    frameCache.clear();
    revokeObjectUrl();
    clearCanvas(stageCanvas);
    clearCanvas(bubbleCanvas);
    setEmptyVisible(true);

    if (!file && !nextUrl) {
      video.removeAttribute('src');
      try { video.load(); } catch { /* ignore */ }
      return;
    }
    if (file) {
      objectUrl = URL.createObjectURL(file);
      video.src = objectUrl;
    } else {
      video.src = nextUrl;
    }
    try { video.load(); } catch { /* ignore */ }
  }

  function clear() {
    currentUrl = '';
    ready = false;
    duration = 0;
    seeking = false;
    pendingTime = null;
    scrubbing = false;
    hasDrawnFrame = false;
    clearTimeout(seekWatchdog);
    seekWatchdog = 0;
    frameCache.clear();
    revokeObjectUrl();
    if (bubble) bubble.hidden = true;
    clearCanvas(stageCanvas);
    clearCanvas(bubbleCanvas);
    setEmptyVisible(true);
    video.removeAttribute('src');
    try { video.load(); } catch { /* ignore */ }
  }

  function beginScrub(ratio, totalDuration) {
    scrubbing = true;
    const dur = totalDuration > 0 ? totalDuration : duration;
    const sec = Math.max(0, Math.min(dur, (Number(ratio) || 0) * dur));
    if (bubbleTime) bubbleTime.textContent = formatTime(sec);
    if (bubble) {
      bubble.hidden = false;
      positionBubble(ratio);
    }
    if (dur > 0) requestFrame(sec);
  }

  function updateScrub(ratio, totalDuration) {
    if (!scrubbing) beginScrub(ratio, totalDuration);
    const dur = totalDuration > 0 ? totalDuration : duration;
    const sec = Math.max(0, Math.min(dur, (Number(ratio) || 0) * dur));
    if (bubbleTime) bubbleTime.textContent = formatTime(sec);
    if (bubble) {
      bubble.hidden = false;
      positionBubble(ratio);
    }
    if (dur > 0) requestFrame(sec);
  }

  function endScrub() {
    scrubbing = false;
    if (bubble) bubble.hidden = true;
  }

  /** 播放位置跳跃或大屏暂停时同步更新主预览图（避免频繁抢占网络，仅在未拖动时按需刷新） */
  function syncPreviewAt(seconds, { force = false } = {}) {
    if (scrubbing || !ready) return;
    if (!force && hasDrawnFrame) return;
    if (Number.isFinite(seconds) && seconds >= 0) {
      requestFrame(seconds);
    }
  }

  return {
    load,
    clear,
    beginScrub,
    updateScrub,
    endScrub,
    syncPreviewAt,
    getDuration: () => duration,
    isScrubbing: () => scrubbing
  };
}
