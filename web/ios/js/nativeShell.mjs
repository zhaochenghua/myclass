// 安卓壳（WebView）专用桥接。
//
// 只有存在 window.MyClassNative（由安卓壳注入）时 app.js 才会动态加载本模块，
// iPhone / 普通浏览器完全不受影响。壳里补的是网页做不到的几件事：
//   1. 屏幕共享：WebView 没有 getDisplayMedia，由原生采集并建立 WebRTC 连接；
//      offer / ICE 仍通过网页现有的 WebSocket 信令收发，课件、板书、点名不受影响。
//   2. 「分享给 MyClass」：原生把外部应用交来的文件放进收件箱，这里取回并走现有上传流程。
//   3. 音量键翻页：课件播放页可见时通知原生拦截音量键，按键由原生转成网页的 keydown。
//   4. 保存微课：告诉原生 <a download> 的文件名（blob 下载回调里拿不到）。
//
// 原生 → 网页的事件统一从 window.MyClassNativeEvents.dispatch(json) 进来：
//   share | state{active,reason} | offer{sdp} | ice{...} | orientation{landscape} | status{text} | stopped{reason}

const SHARE_URL = '/__myclass_native__/share/';
const SHARE_POLL_MS = 1500;

export function setupNativeShell(ctx) {
  const native = window.MyClassNative;
  if (!native) return null;
  // 安卓壳里隐藏网页顶部显示栏与悬浮/工具栏内的「全屏/退出全屏」按钮
  // （全局默认沉浸全屏，开关已收进「设置」页，不重复占用课堂工具栏空间）。
  if (!document.getElementById('myclass-shell-style')) {
    const style = document.createElement('style');
    style.id = 'myclass-shell-style';
    style.textContent = '#orientationRoot > .display-bar, #displayFullscreen, .home-fullscreen { display: none !important; }';
    document.head.appendChild(style);
  }
  let capabilities = {};
  try { capabilities = JSON.parse(native.capabilities?.() || '{}'); } catch { /* 旧版壳没有 capabilities */ }

  const controller = {
    screenActive: false,
    answer: (sdp) => native.screenAnswer(sdp),
    ice: (candidate) => native.screenIce(JSON.stringify(candidate)),
    renegotiate: () => native.screenRenegotiate(),
    stop: (options) => stopScreen(options)
  };

  // ------------------------------------------------------------ 屏幕共享

  const screen = { panel: null, status: null, starting: false };

  function ensurePanel() {
    if (screen.panel) return screen.panel;
    const panel = document.createElement('div');
    panel.hidden = true;
    panel.style.cssText = 'position:fixed;top:0;right:0;bottom:0;left:0;inset:0;width:100%;height:100%;z-index:2500;' +
      'display:none;flex-direction:column;align-items:center;justify-content:center;gap:18px;' +
      'background:#0b1220;color:#fff;text-align:center;padding:24px;font-size:16px;box-sizing:border-box';
    const title = document.createElement('div');
    title.textContent = '共享屏幕';
    title.style.cssText = 'font-size:26px;font-weight:600';
    const status = document.createElement('div');
    status.style.cssText = 'opacity:.85;line-height:1.6;max-width:28em;margin:18px 0';
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.className = 'btn btn-primary';
    stop.textContent = '停止共享并返回菜单';
    stop.style.cssText = 'min-width:240px;min-height:52px;font-size:18px';
    stop.addEventListener('click', () => stopScreen({ notify: true, toastText: '屏幕共享已停止' }));
    panel.append(title, status, stop);
    document.body.appendChild(panel);
    screen.panel = panel;
    screen.status = status;
    return panel;
  }

  function showPanel(text) {
    const panel = ensurePanel();
    screen.status.textContent = text;
    panel.hidden = false;
    panel.style.display = 'flex';
  }

  function hidePanel() {
    if (!screen.panel) return;
    screen.panel.hidden = true;
    screen.panel.style.display = 'none';
  }

  function startScreen() {
    const state = ctx.state();
    if (!state.joined) { ctx.toast('请先连接教室端', { warn: true }); return; }
    if (controller.screenActive || screen.starting) { showPanel('屏幕共享中'); return; }
    ctx.prepareScreenShare();
    screen.starting = true;
    showPanel('正在请求屏幕录制授权…');
    native.startScreenShare(JSON.stringify({ iceServers: state.config?.rtc?.iceServers || [] }));
  }

  function stopScreen({ notify = true, toastText = '' } = {}) {
    const wasRunning = controller.screenActive || screen.starting;
    controller.screenActive = false;
    screen.starting = false;
    hidePanel();
    if (!wasRunning) return;
    try { native.stopScreenShare(); } catch { /* 壳已销毁 */ }
    if (notify) ctx.state().signaling?.sendStop();
    if (toastText) ctx.toast(toastText);
  }

  function sendOrientation(landscape) {
    ctx.state().signaling?.sendOrientation({
      orientation: landscape ? 'landscape' : 'portrait',
      rotationDegrees: landscape ? 90 : 0,
      cameraFacing: 'unknown',
      frameLocked: false,
      lockedFrameZoomRatio: 1,
      lockedFrameCropX: 0,
      lockedFrameCropY: 0,
      lockedFrameCropWidth: 1,
      lockedFrameCropHeight: 1
    });
  }

  function injectMenuButton() {
    if (!capabilities.screenShare || document.getElementById('menuScreenShare')) return;
    const anchor = document.getElementById('menuCourseware');
    if (!anchor?.parentElement) return;
    const button = document.createElement('button');
    button.className = 'btn menu-tile';
    button.id = 'menuScreenShare';
    button.type = 'button';
    button.innerHTML =
      '<span class="menu-tile-icon tone-sky" aria-hidden="true">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
      '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 13V7m0 0-3 3m3-3 3 3M8 21h8"/></svg>' +
      '</span>' +
      '<span class="menu-tile-text"><strong>屏幕共享</strong><small>将平板或手机画面实时投到大屏</small></span>' +
      '<span class="menu-tile-arrow" aria-hidden="true">›</span>';
    button.addEventListener('click', startScreen);
    anchor.parentElement.insertBefore(button, anchor);
  }

  // ------------------------------------------------------------ 原生事件

  const handlers = {
    share: () => pollShares(),
    clipboard: (event) => {
      if (event?.text) {
        ctx.checkClipboardLink?.({
          text: String(event.text),
          timestamp: Number(event.timestamp) || 0,
          manual: event.manual === true
        });
      }
    },
    state: (event) => {
      screen.starting = false;
      if (event.active) {
        controller.screenActive = true;
        showPanel('屏幕共享中\n请切换到要展示的应用，点通知栏可回到这里停止共享');
        screen.status.style.whiteSpace = 'pre-line';
      } else {
        controller.screenActive = false;
        hidePanel();
        if (event.reason) ctx.toast(event.reason, { warn: true });
      }
    },
    offer: (event) => {
      if (ctx.state().signaling?.sendOffer(event.sdp) !== true) {
        ctx.toast('信令未连接，屏幕共享暂时无法发送', { warn: true });
      }
    },
    ice: (event) => {
      ctx.state().signaling?.sendIceCandidate({
        candidate: event.candidate,
        sdpMid: event.sdpMid || null,
        sdpMLineIndex: event.sdpMLineIndex
      });
    },
    orientation: (event) => sendOrientation(event.landscape === true),
    status: (event) => {
      if (controller.screenActive && screen.status && event.text) {
        screen.status.textContent = `${event.text}\n请切换到要展示的应用，点通知栏可回到这里停止共享`;
      }
    },
    stopped: (event) => stopScreen({ notify: true, toastText: event.reason || '屏幕共享已停止' }),
    stylusButton: (event) => {
      window.dispatchEvent(new CustomEvent('myclass-native-stylus-button', { detail: event || {} }));
    },
    openSchedule: (event) => {
      ctx.openSchedule?.(event?.tab || 'week');
    },
    schedulePermissionChanged: () => {
      ctx.onSchedulePermissionChanged?.();
    }
  };

  function clickIfVisible(selector) {
    const el = typeof selector === 'string' ? document.querySelector(selector) : selector;
    if (!el || el.hidden || el.closest('[hidden]')) return false;
    el.click();
    return true;
  }

  /**
   * 处理安卓系统返回手势/返回键。
   * 返回 true 表示已在网页内消费（关闭弹窗或返回上一级页面）；
   * 返回 false 表示当前位于顶层页面，交给壳按“再按一次退出”处理。
   */
  function handleBack() {
    const overlay = document.getElementById('overlay');
    if (overlay && !overlay.hidden) {
      clickIfVisible('#overlayCancel');
      return true;
    }

    if (clickIfVisible('.sched-submodal-shade #ceCancelBtn')) return true;
    if (clickIfVisible('.sched-submodal-shade #saCloseBtn')) return true;
    if (clickIfVisible('#scheduleManagerModal #schedCloseBtn')) return true;
    if (clickIfVisible('.cj-cls-overlay .cj-cls-close')) return true;
    if (clickIfVisible('.qr-scanner-modal .qr-scanner-close')) return true;
    if (clickIfVisible('.app-dialog .app-dialog-close')) return true;
    if (clickIfVisible('.quick-page-modal .quick-page-cancel')) return true;
    if (clickIfVisible('.document-preview .pill')) return true;

    const modalClosers = [
      ['#recordSavedDialog', '#recordSavedDone'],
      ['#updateDialog', '#updateLater'],
      ['#cwUploadDialog', '#cwUploadClose'],
      ['#clipboardDialog', '#clipboardClose'],
      ['#chenjiDialog', '#chenjiClose'],
      ['#recordLibraryDialog', '#recordLibraryClose'],
      ['#classroomDialog', '#classroomClose']
    ];
    for (const [modalSel, closeSel] of modalClosers) {
      const modal = document.querySelector(modalSel);
      if (modal && !modal.hidden) {
        clickIfVisible(closeSel);
        return true;
      }
    }

    const boardSheet = document.getElementById('boardSheet');
    if (boardSheet && !boardSheet.hidden) {
      clickIfVisible('#boardClose');
      return true;
    }

    if (screen.panel && !screen.panel.hidden) {
      stopScreen({ notify: true, toastText: '屏幕共享已停止' });
      return true;
    }

    const screenName = ctx.state().screen;
    if (screenName === 'Record') {
      if (ctx.isRecording?.()) {
        ctx.toast('录课中，请使用界面的“返回”或“完成”按钮');
        return true;
      }
      return clickIfVisible('#recordBack');
    }

    const backButtons = {
      RecordList: '#recordListBack',
      Live: '#liveBack',
      MediaSource: '#mediaSourceBack',
      MediaCast: '#mediaBack',
      MediaQueue: '#mediaQueueBack',
      CoursewareSource: '#cwSourceBack',
      CoursewareList: '#cwListBack',
      CoursewarePlay: '#cwLeaveButton'
    };
    if (backButtons[screenName]) {
      return clickIfVisible(backButtons[screenName]);
    }

    if (screenName === 'Menu') {
      ctx.toast('正在上课中，如需离开请点「下课」');
      return true;
    }

    if (screenName === 'Auth' && clickIfVisible('#authBackToLogin')) {
      return true;
    }

    return false;
  }

  window.MyClassNativeEvents = {
    dispatch(json) {
      let event;
      try { event = typeof json === 'string' ? JSON.parse(json) : json; } catch { return; }
      try { handlers[event?.type]?.(event); } catch (error) { console.warn('native event failed', error); }
    },
    /** 原生把音量键转成网页已有的翻页键（见 app.js handleCoursewarePagingKey）。 */
    key(name) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    },
    back() {
      try { return handleBack(); } catch (error) { console.warn('native back failed', error); return false; }
    }
  };

  // ------------------------------------------------------------ 音量键翻页

  const playView = document.getElementById('viewCoursewarePlay');
  const recordView = document.getElementById('viewRecord');
  if ((playView || recordView) && capabilities.pagingKeys) {
    const sync = () => {
      const active = Boolean((playView && !playView.hidden) || (recordView && !recordView.hidden));
      native.setPagingKeys(active);
    };
    const obs = new MutationObserver(sync);
    if (playView) obs.observe(playView, { attributes: true, attributeFilter: ['hidden'] });
    if (recordView) obs.observe(recordView, { attributes: true, attributeFilter: ['hidden'] });
    sync();
  }

  // ------------------------------------------------------------ 保存微课：文件名

  document.addEventListener('click', (event) => {
    const link = event.target?.closest?.('a[download]');
    if (link?.download) native.suggestDownloadName?.(link.download);
  }, true);

  // ------------------------------------------------------------ 分享收件箱

  let polling = false;
  const failed = new Set();
  let notifiedWaiting = false;

  function canUploadNow() {
    const state = ctx.state();
    if (!state.token || !state.coursewareClient || state.uploadAbort) return false;
    // 直播、录制、登录/断网页面期间不打断老师。
    return !['Live', 'Record', 'Network', 'Auth'].includes(state.screen);
  }

  async function pollShares() {
    if (polling || !capabilities.shares) return;
    let items;
    try { items = JSON.parse(native.pendingShares() || '[]'); } catch { return; }
    items = items.filter((item) => !failed.has(item.id));
    if (!items.length) { notifiedWaiting = false; return; }
    if (!canUploadNow()) {
      if (!notifiedWaiting && ctx.state().screen === 'Auth') {
        notifiedWaiting = true;
        ctx.toast(`已收到 ${items.length} 个文件，登录后自动上传`);
      }
      return;
    }
    polling = true;
    try {
      const item = items[0];
      try {
        const response = await fetch(SHARE_URL + encodeURIComponent(item.id), { cache: 'no-store' });
        if (!response.ok) throw new Error(`读取分享文件失败（${response.status}）`);
        const blob = await response.blob();
        const file = new File([blob], item.name, { type: item.mime || blob.type || 'application/octet-stream' });
        // 先标记完成再上传：上传有自己的进度、取消和错误提示，失败后让老师手动重选，
        // 比无限重试同一个坏文件更可控。
        native.completeShare(item.id);
        await ctx.uploadFile(file);
      } catch (error) {
        failed.add(item.id);
        ctx.toast(error.message || '分享的文件处理失败', { warn: true, duration: 3500 });
      }
    } finally {
      polling = false;
    }
  }

  setInterval(pollShares, SHARE_POLL_MS);
  injectMenuButton();
  pollShares();
  if (capabilities.clipboard) {
    setTimeout(() => { ctx.checkClipboardLink?.(); }, 300);
  }
  return controller;
}
