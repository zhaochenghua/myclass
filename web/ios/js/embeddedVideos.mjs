// 课件内嵌视频播放与遥控模块：
// - 大屏端（remote=false）：100% 全屏黑底影院播放 + 自动隐藏半透明顶栏 + 实时同步进度/音量回移动端；
// - 移动端（remote=true）：复用 createVideoScrubber（HTTP Range 按需抽帧），支持 16:9 画面预览、
//   进度条拖动实时缩略图浮窗、播放/暂停/快退快进 10 秒、以及大屏音量与静音控制。
// 独立浮层永远不改动底层课件页码、缩放与手写批注。
import { createVideoScrubber } from './videoRemote.mjs?v=20261224-embedvid1';

function formatClock(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

const PLAY_ICON = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="currentColor"><polygon points="7 4.5 20 12 7 19.5 7 4.5"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="currentColor"><rect x="6" y="4.5" width="4.5" height="15" rx="1.2"/><rect x="13.5" y="4.5" width="4.5" height="15" rx="1.2"/></svg>';

export function createEmbeddedVideos({ container, getContext, send, remote = false, root = document.body }) {
  const style = document.createElement('style');
  style.textContent = `
    .embedded-launch {padding:8px 12px;border:1px solid #64748b;border-radius:8px;background:#174b47;color:white;cursor:pointer;font:inherit;white-space:nowrap}
    .embedded-overlay {position:fixed;top:0;right:0;bottom:0;left:0;inset:0;width:100%;height:100%;z-index:1400;background:rgba(4,9,13,0.92);display:flex;align-items:center;justify-content:center;padding:14px;box-sizing:border-box}
    .embedded-overlay[hidden],.embedded-launch[hidden] {display:none!important}
    .embedded-overlay.is-viewer-playing {padding:0;background:#000}
    .embedded-card {position:relative;width:100%;max-width:720px;max-height:100%;overflow:auto;background:#0d151d;color:#eef5f8;padding:16px;border:1px solid rgba(255,255,255,0.14);border-radius:16px;box-sizing:border-box;box-shadow:0 20px 56px rgba(0,0,0,0.72)}
    .embedded-overlay.is-viewer-playing .embedded-card {width:100%;height:100%;max-width:none;max-height:none;padding:0;border:0;border-radius:0;background:#000;overflow:hidden;box-shadow:none}
    .embedded-overlay.is-remote-playing .embedded-card {max-width:860px;padding:12px 14px;display:flex;flex-direction:column;gap:10px;overflow:hidden}
    .embedded-head {display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}
    .embedded-title {margin:0;flex:1 1 auto;min-width:0;font-size:1rem;font-weight:700;color:#f4fafc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .embedded-head-actions {display:flex;align-items:center;gap:8px;flex:0 0 auto}
    .embedded-overlay.is-viewer-playing .embedded-head {position:absolute;top:0;left:0;right:0;z-index:6;padding:14px 18px 28px;background:linear-gradient(to bottom,rgba(0,0,0,0.8),rgba(0,0,0,0));transition:opacity 0.28s ease}
    .embedded-overlay.is-viewer-playing.is-hud-hidden .embedded-head {opacity:0;pointer-events:none}
    .embedded-overlay.is-viewer-playing .embedded-title {font-size:1.15rem;text-shadow:0 2px 10px rgba(0,0,0,0.8)}
    .embedded-card video {display:block;position:relative;inset:auto;width:100%;height:100%;max-height:100%;object-fit:contain;background:#000;transform:none}
    .embedded-card video[hidden] {display:none!important}
    .embedded-status {margin:6px 0 0;font-size:0.88rem;line-height:1.45;color:#cbd5e1;overflow-wrap:anywhere}
    .embedded-status:empty {display:none}
    .embedded-overlay.is-viewer-playing .embedded-status {position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:7;margin:0;max-width:80%;padding:14px 22px;border-radius:14px;background:rgba(9,16,22,0.88);border:1px solid rgba(94,234,212,0.35);color:#f8fafc;font-size:1.05rem;text-align:center;box-shadow:0 12px 36px rgba(0,0,0,0.65);pointer-events:none}
    .embedded-choices {display:flex;flex-direction:column;gap:8px;margin-top:12px}
    .embedded-choices:empty {display:none}
    .embedded-choices button {width:100%;min-height:46px;padding:10px 16px;text-align:left;font:inherit;font-size:0.95rem;font-weight:650;background:rgba(24,41,54,0.92);color:#f4fafc;border:1px solid rgba(148,163,184,0.35);border-radius:12px;cursor:pointer}
    .embedded-close,.embedded-switch {min-height:38px;padding:6px 14px;font:inherit;font-size:0.88rem;font-weight:650;background:rgba(30,45,58,0.92);color:#f4fafc;border:1px solid rgba(148,163,184,0.38);border-radius:10px;cursor:pointer;white-space:nowrap}
    .embedded-switch[hidden] {display:none!important}
    .embedded-overlay.is-viewer-playing .embedded-close {min-height:44px;padding:8px 18px;font-size:0.98rem;background:rgba(15,23,32,0.78);border-color:rgba(255,255,255,0.35);border-radius:999px}
    .embedded-remote-body {display:flex;flex-direction:column;gap:10px;min-height:0;flex:1 1 auto}
    .embedded-remote-body[hidden] {display:none!important}
    .embedded-remote-stage {position:relative;width:100%;height:196px;max-height:42vh;min-height:130px;border-radius:12px;overflow:hidden;background:#05080b;border:1px solid rgba(255,255,255,0.12);display:flex;align-items:center;justify-content:center}
    @supports (aspect-ratio: 16 / 9) {.embedded-remote-stage {height:auto;aspect-ratio:16 / 9}}
    .embedded-remote-stage canvas {width:100%;height:100%;display:block;object-fit:contain}
    .embedded-remote-empty {position:absolute;top:0;right:0;bottom:0;left:0;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:#94a3b8;font-size:0.85rem;pointer-events:none}
    .embedded-remote-empty[hidden] {display:none!important}
    .embedded-remote-badge {position:absolute;top:8px;left:8px;padding:3px 10px;border-radius:999px;background:rgba(5,10,14,0.78);border:1px solid rgba(255,255,255,0.16);color:#dbe7ef;font-size:0.75rem;font-weight:650;pointer-events:none}
    .embedded-remote-badge.is-playing {color:#86f9da;border-color:rgba(94,234,212,0.45)}
    .embedded-remote-controls {display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-radius:14px;background:rgba(17,26,34,0.92);border:1px solid rgba(255,255,255,0.1)}
    .embedded-seek-block {display:flex;flex-direction:column;gap:5px}
    .embedded-seek-wrap {position:relative;display:flex;align-items:center;height:36px;touch-action:none}
    .embedded-seek-bubble {position:absolute;bottom:42px;left:50%;transform:translateX(-50%);width:168px;padding:4px;border-radius:10px;background:rgba(8,14,19,0.96);border:1px solid rgba(94,234,212,0.55);box-shadow:0 12px 28px rgba(0,0,0,0.75);pointer-events:none;z-index:12;display:flex;flex-direction:column;align-items:center;gap:3px}
    .embedded-seek-bubble[hidden] {display:none!important}
    .embedded-seek-bubble canvas {width:160px;height:90px;border-radius:6px;background:#000;display:block}
    .embedded-seek-bubble-time {font-size:0.78rem;font-weight:700;font-variant-numeric:tabular-nums;color:#86f9da}
    .embedded-range {width:100%;height:32px;margin:0;background:transparent;cursor:pointer;accent-color:#2dd4bf;-webkit-appearance:auto;appearance:auto}
    .embedded-seek-range {touch-action:none}
    .embedded-time-row {display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:0.82rem;color:#cbd5e1;font-variant-numeric:tabular-nums}
    .embedded-time-hint {font-size:0.74rem;color:#8fa3b4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .embedded-transport-row {display:flex;align-items:center;justify-content:center;gap:12px}
    .embedded-transport-btn {min-width:82px;height:46px;padding:0 12px;border-radius:12px;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.06);color:#f4fafc;font:inherit;font-size:0.9rem;font-weight:650;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:4px;white-space:nowrap}
    .embedded-play-btn {min-width:128px;height:50px;padding:0 20px;border-radius:999px;border:1px solid rgba(134,249,218,0.55);background:linear-gradient(135deg,#7cf7d4,#2dd4bf);color:#031c17;font:inherit;font-size:0.98rem;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;box-shadow:0 6px 20px rgba(45,212,191,0.28);white-space:nowrap}
    .embedded-volume-row {display:flex;align-items:center;gap:10px}
    .embedded-mute-btn {width:40px;height:38px;flex:0 0 auto;border-radius:10px;border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.05);color:#f4fafc;font-size:1.05rem;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
    .embedded-volume-val {flex:0 0 3.2em;text-align:right;font-size:0.84rem;font-weight:650;color:#cbd5e1;font-variant-numeric:tabular-nums}
    @media (orientation: landscape) and (min-width: 560px) and (max-height: 640px) {
      .embedded-overlay.is-remote-playing {padding:8px}
      .embedded-overlay.is-remote-playing .embedded-card {max-width:920px;padding:10px 12px;gap:8px}
      .embedded-remote-body {display:grid;grid-template-columns:minmax(0,1.08fr) minmax(0,1fr);align-items:center;gap:12px}
      .embedded-remote-stage {max-height:calc(var(--layout-height,100vh) - 90px);height:100%;min-height:160px}
      .embedded-remote-controls {padding:10px 12px;gap:8px}
      .embedded-play-btn {min-width:112px;height:44px;font-size:0.92rem}
      .embedded-transport-btn {min-width:70px;height:42px;font-size:0.84rem}
      .embedded-time-hint {display:none}
    }
    html.legacy-flex-gap .embedded-head-actions > * + *,
    html.legacy-flex-gap .embedded-transport-row > * + *,
    html.legacy-flex-gap .embedded-volume-row > * + * {margin-left:10px}
    html.legacy-flex-gap .embedded-choices > * + *,
    html.legacy-flex-gap .embedded-remote-controls > * + * {margin-top:8px}
  `;
  document.head.append(style);

  const launch = document.createElement('button');
  launch.className = 'embedded-launch';
  launch.type = 'button';
  launch.hidden = true;
  container.append(launch);

  const overlay = document.createElement('div');
  overlay.className = 'embedded-overlay';
  overlay.hidden = true;
  overlay.innerHTML = `<section class="embedded-card" role="dialog" aria-modal="true" aria-label="课件内嵌视频">
    <div class="embedded-head">
      <p class="embedded-title"></p>
      <div class="embedded-head-actions">
        <button type="button" class="embedded-switch" hidden>切换视频</button>
        <button type="button" class="embedded-close">返回课件</button>
      </div>
    </div>
    <div class="embedded-choices"></div>
    <video playsinline controls preload="metadata" hidden></video>
    <div class="embedded-remote-body" hidden>
      <div class="embedded-remote-stage">
        <canvas class="embedded-stage-canvas" width="640" height="360"></canvas>
        <div class="embedded-remote-empty">
          <svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="19" height="14" rx="2.5"/><polygon points="10 9 16 12 10 15 10 9" fill="currentColor" stroke="none"/></svg>
          <span>正在加载画面预览…</span>
        </div>
        <span class="embedded-remote-badge">准备中</span>
      </div>
      <div class="embedded-remote-controls">
        <div class="embedded-seek-block">
          <div class="embedded-seek-wrap">
            <div class="embedded-seek-bubble" hidden>
              <canvas class="embedded-bubble-canvas" width="160" height="90"></canvas>
              <span class="embedded-seek-bubble-time">0:00</span>
            </div>
            <input class="embedded-range embedded-seek-range" type="range" min="0" max="1000" value="0" aria-label="视频进度" />
          </div>
          <div class="embedded-time-row">
            <span class="embedded-time-cur">0:00</span>
            <span class="embedded-time-hint">拖动进度条可预览画面</span>
            <span class="embedded-time-dur">--:--</span>
          </div>
        </div>
        <div class="embedded-transport-row">
          <button type="button" class="embedded-transport-btn embedded-back-btn">−10秒</button>
          <button type="button" class="embedded-play-btn" aria-label="暂停"><span class="embedded-play-icon">${PAUSE_ICON}</span><span class="embedded-play-label">暂停</span></button>
          <button type="button" class="embedded-transport-btn embedded-fwd-btn">+10秒</button>
        </div>
        <div class="embedded-volume-row">
          <button type="button" class="embedded-mute-btn" aria-label="静音切换">🔊</button>
          <input class="embedded-range embedded-vol-range" type="range" min="0" max="100" value="100" aria-label="大屏音量" />
          <span class="embedded-volume-val">100%</span>
        </div>
      </div>
    </div>
    <p class="embedded-status" role="status"></p>
  </section>`;
  root.append(overlay);

  const video = overlay.querySelector('video');
  const status = overlay.querySelector('.embedded-status');
  const title = overlay.querySelector('.embedded-title');
  const choices = overlay.querySelector('.embedded-choices');
  const switchBtn = overlay.querySelector('.embedded-switch');
  const closeBtn = overlay.querySelector('.embedded-close');
  const remoteBody = overlay.querySelector('.embedded-remote-body');
  const stageCanvas = overlay.querySelector('.embedded-stage-canvas');
  const stageEmpty = overlay.querySelector('.embedded-remote-empty');
  const remoteBadge = overlay.querySelector('.embedded-remote-badge');
  const seekBubble = overlay.querySelector('.embedded-seek-bubble');
  const bubbleCanvas = overlay.querySelector('.embedded-bubble-canvas');
  const bubbleTime = overlay.querySelector('.embedded-seek-bubble-time');
  const seekRange = overlay.querySelector('.embedded-seek-range');
  const timeCur = overlay.querySelector('.embedded-time-cur');
  const timeDur = overlay.querySelector('.embedded-time-dur');
  const backBtn = overlay.querySelector('.embedded-back-btn');
  const playBtn = overlay.querySelector('.embedded-play-btn');
  const playIcon = overlay.querySelector('.embedded-play-icon');
  const playLabel = overlay.querySelector('.embedded-play-label');
  const fwdBtn = overlay.querySelector('.embedded-fwd-btn');
  const muteBtn = overlay.querySelector('.embedded-mute-btn');
  const volRange = overlay.querySelector('.embedded-vol-range');
  const volVal = overlay.querySelector('.embedded-volume-val');

  let context = null;
  let metadata = null;
  let generation = 0;
  let active = null;
  let previousFocus = null;
  let warning = '';
  let pending = null;
  let hudTimer = 0;
  let lastStateSentAt = 0;
  let pendingSeekPosition = null;
  let lastSeekCommit = { at: 0, pos: -1 };

  // 移动端遥控状态
  let remoteState = {
    position: 0,
    duration: 0,
    paused: false,
    volume: 1,
    muted: false,
    seekingUntil: 0,
    lastPreviewSyncAt: 0
  };
  let scrubber = null;

  // 与服务端 websocket.js 保持一致：只比对 pathname，避免大屏 http 与手机 https 或带查询串导致状态消息被误丢弃
  const sameUrl = (a, b) => {
    try { return new URL(a, location.href).pathname === new URL(b, location.href).pathname; }
    catch { return false; }
  };
  const slide = () => metadata?.conversion?.statePages?.[(context?.page || 1) - 1] || context?.slide || context?.page || 1;
  const available = () => (metadata?.videos || []).filter(v => v.slide === slide());

  function signal(action, extra = {}) {
    return send({
      type: remote ? 'courseware.embedded-video' : 'viewer.embedded-video',
      action,
      url: context?.url,
      index: extra.index !== undefined ? extra.index : active?.index,
      ...extra
    });
  }

  function revealViewerHud(autoHide = true) {
    clearTimeout(hudTimer);
    overlay.classList.remove('is-hud-hidden');
    if (autoHide && !remote && active && !video.paused && !status.textContent) {
      hudTimer = setTimeout(() => {
        if (!remote && active && !video.paused && !status.textContent) {
          overlay.classList.add('is-hud-hidden');
        }
      }, 3200);
    }
  }

  function emitViewerState(force = false) {
    if (remote || !active) return;
    const now = Date.now();
    if (!force && now - lastStateSentAt < 450) return;
    lastStateSentAt = now;
    signal('state', {
      index: active.index,
      position: Number.isFinite(video.currentTime) ? video.currentTime : 0,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      paused: !!video.paused,
      volume: Number.isFinite(video.volume) ? video.volume : 1,
      muted: !!video.muted
    });
  }

  function ensureScrubber() {
    if (!scrubber && remote) {
      scrubber = createVideoScrubber({
        stageCanvas,
        stageEmpty,
        bubble: seekBubble,
        bubbleCanvas,
        bubbleTime,
        seekInput: seekRange,
        formatTime: formatClock,
        onDuration: dur => {
          if (dur > 0 && !(remoteState.duration > 0)) {
            remoteState.duration = dur;
            renderRemoteUI();
          }
        }
      });
    }
    return scrubber;
  }

  function renderRemoteUI() {
    if (!remote) return;
    const dur = remoteState.duration > 0 ? remoteState.duration : (scrubber?.getDuration?.() || 0);
    const pos = Math.max(0, dur > 0 ? Math.min(dur, remoteState.position) : remoteState.position);
    const scrubbing = !!scrubber?.isScrubbing?.();

    if (!scrubbing) {
      timeCur.textContent = formatClock(pos);
      if (dur > 0) seekRange.value = String(Math.round((pos / dur) * 1000));
      else seekRange.value = '0';
    }
    timeDur.textContent = dur > 0 ? formatClock(dur) : '--:--';

    const playing = !remoteState.paused;
    playIcon.innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
    playLabel.textContent = playing ? '暂停' : '播放';
    playBtn.setAttribute('aria-label', playing ? '暂停' : '播放');
    remoteBadge.textContent = playing ? '大屏播放中' : '大屏已暂停';
    remoteBadge.classList.toggle('is-playing', playing);

    const volPct = Math.round(Math.max(0, Math.min(1, remoteState.volume)) * 100);
    volRange.value = String(volPct);
    volVal.textContent = remoteState.muted ? '静音' : `${volPct}%`;
    muteBtn.textContent = (remoteState.muted || volPct === 0) ? '🔇' : '🔊';
  }

  function show() {
    if (overlay.hidden) previousFocus = document.activeElement;
    overlay.hidden = false;
    closeBtn.focus();
  }

  function resetOverlayModes() {
    clearTimeout(hudTimer);
    overlay.classList.remove('is-viewer-playing', 'is-remote-playing', 'is-hud-hidden');
  }

  function close(notify = false) {
    if (overlay.hidden && !active) return;
    if (notify && active) signal('close');
    active = null;
    pendingSeekPosition = null;
    resetOverlayModes();
    overlay.hidden = true;
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.hidden = true;
    remoteBody.hidden = true;
    switchBtn.hidden = true;
    choices.replaceChildren();
    status.textContent = '';
    scrubber?.clear();
    previousFocus?.focus();
    previousFocus = null;
  }

  function showChoices(list) {
    resetOverlayModes();
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.hidden = true;
    remoteBody.hidden = true;
    switchBtn.hidden = true;
    scrubber?.clear();
    active = null;
    show();
    title.textContent = '选择本页视频';
    status.textContent = '';
    choices.replaceChildren();
    list.forEach(item => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = item.title;
      b.onclick = () => start(item);
      choices.append(b);
    });
  }

  function start(item, notify = true) {
    close(false);
    active = item;
    show();
    title.textContent = item.title;
    status.textContent = '';
    choices.replaceChildren();
    switchBtn.hidden = available().length <= 1;

    if (remote) {
      overlay.classList.add('is-remote-playing');
      remoteBody.hidden = false;
      remoteState = {
        position: 0,
        duration: 0,
        paused: false,
        volume: 1,
        muted: false,
        seekingUntil: 0,
        lastPreviewSyncAt: 0
      };
      renderRemoteUI();
      try {
        const base = context?.url ? new URL(context.url, location.href) : new URL(location.href);
        const absUrl = new URL(item.url, base).href;
        ensureScrubber()?.load({ url: absUrl });
      } catch {
        ensureScrubber()?.load({ url: item.url });
      }
      if (notify && signal('open', { index: item.index }) === false) {
        status.textContent = '尚未连接大屏，请连接后重试。';
      }
    } else {
      pendingSeekPosition = null;
      overlay.classList.add('is-viewer-playing');
      video.hidden = false;
      video.src = item.url;
      revealViewerHud(true);
      video.play().then(() => {
        if (!active) return;
        status.textContent = '';
        revealViewerHud(true);
        emitViewerState(true);
      }).catch(() => {
        if (active) {
          status.textContent = '请点击视频上的播放按钮开始播放。';
          revealViewerHud(false);
          emitViewerState(true);
        }
      });
      // 仅大屏主动打开时通知移动端；响应移动端 open 打开时不回声 open，避免把移动端预览器重置清空
      if (notify) signal('open', { index: item.index });
      emitViewerState(true);
    }
  }

  function open() {
    const list = available();
    if (!list.length) {
      resetOverlayModes();
      video.hidden = true;
      remoteBody.hidden = true;
      switchBtn.hidden = true;
      choices.replaceChildren();
      show();
      title.textContent = '内嵌视频';
      status.textContent = warning || '当前页没有可播放的视频。';
      return;
    }
    if (list.length === 1) start(list[0]);
    else showChoices(list);
  }

  launch.onclick = open;
  closeBtn.onclick = () => close(true);
  switchBtn.onclick = () => {
    const list = available();
    if (list.length > 1) {
      if (active) signal('close');
      showChoices(list);
    }
  };

  // 移动端遥控交互
  playBtn.onclick = () => {
    if (!remote || !active) return;
    const nextPaused = !remoteState.paused;
    remoteState.paused = nextPaused;
    renderRemoteUI();
    signal(nextPaused ? 'pause' : 'play');
    if (nextPaused) scrubber?.syncPreviewAt(remoteState.position, { force: true });
  };
  backBtn.onclick = () => {
    if (!remote || !active) return;
    const target = Math.max(0, remoteState.position - 10);
    remoteState.position = target;
    remoteState.seekingUntil = Date.now() + 800;
    renderRemoteUI();
    signal('back');
    scrubber?.syncPreviewAt(target, { force: true });
  };
  fwdBtn.onclick = () => {
    if (!remote || !active) return;
    const dur = remoteState.duration > 0 ? remoteState.duration : (scrubber?.getDuration?.() || 0);
    const target = dur > 0 ? Math.min(dur, remoteState.position + 10) : remoteState.position + 10;
    remoteState.position = target;
    remoteState.seekingUntil = Date.now() + 800;
    renderRemoteUI();
    signal('forward');
    scrubber?.syncPreviewAt(target, { force: true });
  };

  function getRemoteDuration() {
    return remoteState.duration > 0 ? remoteState.duration : (scrubber?.getDuration?.() || 0);
  }
  function handleSeekStart() {
    if (!remote || !active) return;
    const ratio = Number(seekRange.value) / 1000;
    const dur = getRemoteDuration();
    if (dur > 0) timeCur.textContent = formatClock(ratio * dur);
    ensureScrubber()?.beginScrub(ratio, dur);
  }
  function handleSeekInput() {
    if (!remote || !active) return;
    const ratio = Number(seekRange.value) / 1000;
    const dur = getRemoteDuration();
    if (dur > 0) timeCur.textContent = formatClock(ratio * dur);
    ensureScrubber()?.updateScrub(ratio, dur);
  }
  function handleSeekCommit(event) {
    if (!remote || !active) return;
    const wasScrubbing = !!scrubber?.isScrubbing?.();
    if ((event?.type === 'pointerup' || event?.type === 'touchend' || event?.type === 'pointercancel') && !wasScrubbing) return;
    const ratio = Number(seekRange.value) / 1000;
    const dur = getRemoteDuration();
    ensureScrubber()?.endScrub();
    if (dur > 0) {
      const target = Math.max(0, Math.min(dur, ratio * dur));
      const now = Date.now();
      if (now - lastSeekCommit.at < 150 && Math.abs(target - lastSeekCommit.pos) < 0.15) return;
      lastSeekCommit = { at: now, pos: target };
      remoteState.position = target;
      remoteState.seekingUntil = now + 900;
      timeCur.textContent = formatClock(target);
      signal('seek', { position: target });
      scrubber?.syncPreviewAt(target, { force: true });
    }
  }
  seekRange.addEventListener('pointerdown', handleSeekStart);
  seekRange.addEventListener('touchstart', handleSeekStart, { passive: true });
  seekRange.addEventListener('input', handleSeekInput);
  seekRange.addEventListener('change', handleSeekCommit);
  seekRange.addEventListener('pointerup', handleSeekCommit);
  seekRange.addEventListener('touchend', handleSeekCommit, { passive: true });
  seekRange.addEventListener('pointercancel', handleSeekCommit);

  volRange.addEventListener('input', () => {
    if (!remote || !active) return;
    const vol = Math.max(0, Math.min(1, Number(volRange.value) / 100));
    remoteState.volume = vol;
    if (vol > 0 && remoteState.muted) remoteState.muted = false;
    renderRemoteUI();
    signal('volume', { volume: remoteState.volume, muted: remoteState.muted });
  });
  muteBtn.onclick = () => {
    if (!remote || !active) return;
    remoteState.muted = !remoteState.muted;
    renderRemoteUI();
    signal('volume', { volume: remoteState.volume, muted: remoteState.muted });
  };

  // 大屏端交互与状态回传
  overlay.addEventListener('pointermove', () => { if (!remote && active) revealViewerHud(true); });
  overlay.addEventListener('pointerdown', () => { if (!remote && active) revealViewerHud(true); });
  video.addEventListener('loadedmetadata', () => {
    if (pendingSeekPosition !== null && Number.isFinite(pendingSeekPosition)) {
      const maxT = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : pendingSeekPosition;
      video.currentTime = Math.max(0, Math.min(maxT, pendingSeekPosition));
      pendingSeekPosition = null;
    }
    emitViewerState(true);
  });
  video.addEventListener('play', () => {
    status.textContent = '';
    revealViewerHud(true);
    emitViewerState(true);
  });
  video.addEventListener('pause', () => {
    revealViewerHud(false);
    emitViewerState(true);
  });
  video.addEventListener('seeked', () => emitViewerState(true));
  video.addEventListener('volumechange', () => emitViewerState(true));
  video.addEventListener('timeupdate', () => emitViewerState(false));
  video.addEventListener('ended', () => close(true));
  video.addEventListener('error', () => {
    if (active) {
      status.textContent = '视频暂时无法播放。请检查网络；若原视频为 WMV/AVI 或特殊编码，请在 PPTX 中替换为 H.264/AAC 编码的 MP4 后重新上传。';
      revealViewerHud(false);
    }
  });

  overlay.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Escape') close(true);
    if (event.key === 'Tab') {
      const nodes = [...overlay.querySelectorAll('button, input')].filter(n => !n.hidden && !n.disabled && n.offsetParent !== null);
      if (!nodes.length) return;
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });

  async function update() {
    const next = getContext();
    if (!next?.url || (context && (!sameUrl(next.url, context.url) || next.page !== context.page))) close(!remote);
    if (!next?.url) {
      context = null; metadata = null; generation++;
      if (!launch.hidden) launch.hidden = true;
      return;
    }
    const changed = !context || !sameUrl(next.url, context.url);
    context = { ...next };
    if (changed) {
      const epoch = ++generation; metadata = null; warning = '';
      if (!launch.hidden) launch.hidden = true;
      try {
        const endpoint = new URL(next.url, location.href); endpoint.pathname += '.metadata'; endpoint.searchParams.set('embedded', '1');
        const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 120000);
        let response;
        try { response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal }); } finally { clearTimeout(timer); }
        if (!response.ok) {
          if (response.status === 404) { if (epoch !== generation) return; metadata = { videos: [] }; }
          else throw new Error('metadata');
        } else {
          const data = await response.json(); if (epoch !== generation) return;
          metadata = data; warning = data.videoWarning || '';
        }
      } catch { if (epoch !== generation) return; warning = '视频信息加载失败，请重新打开课件后重试。'; }
    }
    const count = available().length;
    const hidden = !count && !warning;
    const label = count ? `▶ 本页视频${count > 1 ? `（${count}）` : ''}` : '视频信息';
    // The 350 ms poll must not rewrite identical nodes: the classroom toolbar
    // observes its subtree and would re-fit (and re-rasterize) on every tick.
    if (launch.hidden !== hidden) launch.hidden = hidden;
    if (launch.textContent !== label) launch.textContent = label;
    if (pending && metadata) { const message = pending; pending = null; receive(message); }
  }
  const timer = setInterval(() => void update(), 350); void update();

  function receive(message) {
    if (!context || !metadata) { pending = message; return; }
    if (!sameUrl(message.url, context.url)) return;
    if (message.action === 'close') { close(false); return; }
    if (message.action === 'open') {
      if (active && active.index === message.index) {
        if (!remote) emitViewerState(true);
        return;
      }
      const item = available().find(v => v.index === message.index);
      if (item) start(item, false);
      return;
    }
    if (remote && message.action === 'state') {
      if (!active || (message.index != null && message.index !== active.index)) return;
      const now = Date.now();
      if (Number.isFinite(message.duration) && message.duration > 0) {
        remoteState.duration = message.duration;
      }
      const prevPaused = remoteState.paused;
      if (typeof message.paused === 'boolean') remoteState.paused = message.paused;
      if (Number.isFinite(message.volume)) remoteState.volume = message.volume;
      if (typeof message.muted === 'boolean') remoteState.muted = message.muted;
      if (Number.isFinite(message.position) && now >= remoteState.seekingUntil && !scrubber?.isScrubbing?.()) {
        const jumped = Math.abs(message.position - remoteState.position) >= 3;
        remoteState.position = message.position;
        const shouldRefreshFrame = jumped
          || (remoteState.paused && !prevPaused)
          || (now - remoteState.lastPreviewSyncAt >= 2000);
        if (shouldRefreshFrame) {
          remoteState.lastPreviewSyncAt = now;
          scrubber?.syncPreviewAt(message.position, { force: true });
        }
      }
      renderRemoteUI();
      return;
    }
    if (!remote && active && (message.index == null || message.index === active.index)) {
      if (message.action === 'play') {
        video.play().catch(() => {
          status.textContent = '请点击大屏视频播放按钮。';
          revealViewerHud(false);
        });
      } else if (message.action === 'pause') {
        video.pause();
      } else if (message.action === 'back') {
        video.currentTime = Math.max(0, (video.currentTime || 0) - 10);
        emitViewerState(true);
      } else if (message.action === 'forward' && Number.isFinite(video.duration)) {
        video.currentTime = Math.min(video.duration, (video.currentTime || 0) + 10);
        emitViewerState(true);
      } else if (message.action === 'seek' && Number.isFinite(message.position)) {
        if (video.readyState < 1) {
          pendingSeekPosition = message.position;
        } else {
          const maxT = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : message.position;
          video.currentTime = Math.max(0, Math.min(maxT, message.position));
          pendingSeekPosition = null;
        }
        emitViewerState(true);
      } else if (message.action === 'volume') {
        if (Number.isFinite(message.volume)) video.volume = Math.max(0, Math.min(1, message.volume));
        if (typeof message.muted === 'boolean') video.muted = message.muted;
        emitViewerState(true);
      }
    }
  }

  return {
    receive,
    /** 指定幻灯片（默认当前页）是否有可播放的视频；演讲者视图直接传入自己的页码。 */
    hasVideosOnCurrentSlide: slideOverride => {
      const target = Number(slideOverride) >= 1 ? Number(slideOverride) : slide();
      return (metadata?.videos || []).some(video => video.slide === target);
    },
    /** 打开视频选择 / 遥控面板；演讲者视图直接调用，不依赖底部按钮。 */
    open,
    destroy() {
      clearInterval(timer);
      clearTimeout(hudTimer);
      generation++;
      close(false);
      overlay.remove();
      launch.remove();
      style.remove();
    }
  };
}
