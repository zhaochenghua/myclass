// Shared with the iPhone/iPad app; it must live inside the iOS Service Worker scope.
const coursewarePages = import('./ios/js/coursewarePages.mjs');
const coursewareLinkControls = import('./ios/js/coursewareLinks.mjs?v=20261015-links').then(({ createCoursewareLinks }) => createCoursewareLinks({
  container: document.getElementById('coursewareLinkOverlay'),
  getSurface: () => document.getElementById('coursewareCanvas'),
  getDocument: () => state.courseware?.pdfDocument,
  onExternal: url => window.open(url, '_blank', 'noopener,noreferrer'),
  onInternal: page => showCoursewarePage(page)
})).catch(() => ({ clear() {}, render() {}, update() {}, setInteractive() {} }));
const embeddedVideos = import('./ios/js/embeddedVideos.mjs?v=20261226-vidins1').then(({ createEmbeddedVideos }) => createEmbeddedVideos({
  container: document.getElementById('toolbarSessionActions'),
  // 内嵌视频只有 PDF 课件才有（图片/视频/压缩包都不存在 .metadata 接口），
  // 否则大屏在投屏图片时也会冒出"视频信息"按钮。
  getContext: () => state.presentationMode === 'courseware' && state.courseware && currentContentKind() === 'pdf'
    ? { url: state.courseware.url, page: state.courseware.page } : null,
  send: payload => sendMessage(payload)
})).catch(() => ({ receive() {} }));
// 手写笔迹轮廓：perfect-freehand（MIT）。动态加载，加载完成前先用下面的兜底算法渲染，
// 避免首屏笔画直接消失。
let freehandStroke = null;
import('./ios/js/perfect-freehand.mjs')
  .then((module) => {
    freehandStroke = module.default;
    if (typeof scheduleAnnotationRedraw === 'function') scheduleAnnotationRedraw();
  })
  .catch(() => {});
let studentRoller = null;
// 笔画粗细三档（CSS px）：细 / 中 / 粗。工具栏用图标切换，不写字省位置。
const PEN_WIDTH_LEVELS = [4, 6, 9];
// 大屏本地落笔的宽度系数：教室大屏上同样的档位比手持设备粗一倍，这里统一减半。
// 只作用于大屏自己画的笔画（标注与黑板）；手持端 Android / iPhone 网页版
// 仍按各自档位的全宽落笔，不受影响。
const VIEWER_PEN_WIDTH_SCALE = 0.5;
const PEN_MODE_META = {
  solid: {
    short: '实线',
    title: '实线',
    svg: '<line x1="3" y1="6" x2="33" y2="6" stroke-width="3"/>'
  },
  calligraphy: {
    short: '艺术笔',
    title: '艺术笔（横细竖粗）',
    svg: '<path d="M3 8.5 C10 2.5 16 9.5 23 5 S30 3 33 6" stroke-width="3"/>'
  },
  dashed: {
    short: '虚线',
    title: '虚线',
    svg: '<line x1="3" y1="6" x2="33" y2="6" stroke-width="3" stroke-dasharray="6 4.5"/>'
  },
  dashdot: {
    short: '点划',
    title: '点划线',
    svg: '<line x1="3" y1="6" x2="33" y2="6" stroke-width="3" stroke-dasharray="6 3.5 0.6 3.5"/>'
  },
  highlighter: {
    short: '荧光',
    title: '荧光笔',
    svg: '<line x1="4" y1="6" x2="32" y2="6" stroke-width="8" opacity="0.58"/>'
  }
};
// A document reload starts a new visit; a socket reconnect does not.
let viewerJoinedThisPage = false;
const state = {
  socket: null,
  peerConnection: null,
  // Queue ICE candidates that arrive before the remote description.
  pendingRemoteCandidates: [],
  config: null,
  reconnectTimer: null,
  reconnectAttempts: 0,
  relayCheckTimer: null,
  lastRelayMode: null,
  teacherConnected: false,
  roomCode: null,

  presentationMode: 'waiting',
  lockedVideoPan: { x: 0, y: 0, scale: 1, pointers: new Map() },
  // 画面适配：fit=等比显示（比例正确，比例不同时留黑边），stretch=拉伸铺满整屏（不留黑边）
  videoFitMode: 'fit',
  courseware: null,
  pendingTeacherViewport: null,
  presentationRevision: 0,
  videoOrientation: {
    orientation: 'portrait',
    rotationDegrees: 0,
    cameraFacing: 'unknown'
  },
  framePresentation: {
    frameLocked: false,
    screenSharing: false,
    lockedFrameZoomRatio: 1,
    cropX: 0,
    cropY: 0,
    cropWidth: 1,
    cropHeight: 1
  },
  annotations: {
    strokes: [],
    images: [],
    imageCache: new Map(),
    activeStrokes: new Map(),  // Local ink and independently synchronized remote strokes.
    currentColor: '#D00000',
    tool: 'pen',
    mode: 'solid',  // solid | calligraphy | dashed | dashdot | highlighter
    lineMode: false,  // true=直线 false=曲线（与线型正交）
    eraserWidth: 40,  // 板擦直径(px)
    // 笔画粗细三档（CSS px）。笔锋的粗细变化在这个量级才看得出来，4 太细
    penWidth: PEN_WIDTH_LEVELS[1]
  },
  blackboard: {
    active: false,
    background: 'dark',        // 'dark' 黑板 | 'light' 白板
    pages: [{ strokes: [] }],  // 每页保存已完成笔画
    currentPage: 0,
    activeStrokes: new Map(),  // Current local stroke, keyed by pointer ID.
    tool: 'pen',               // 'pen' | 'eraser' | 'hand' | 'select'
    eraserWidth: 40,           // 板擦半径(px)
    currentColor: '#D00000',   // 黑板专用颜色（默认深红色）
    mode: 'solid',             // solid | calligraphy | dashed | dashdot | highlighter
    lineMode: false,           // true=直线 false=曲线（与线型正交）
    // 圈选系统
    selection: {
      lassoPoints: [],          // 正在绘制的套索多边形点
      drawing: false,           // 是否正在绘制套索
      confirmedIndices: [],     // 已确认选中的笔画索引（按 page.strokes 顺序）
      bbox: null,               // 选中笔画的包围盒 { minX, minY, maxX, maxY }
      dragging: false,          // 是否正在拖拽移动选中笔画
      dragStartWX: 0, dragStartWY: 0, // 拖拽起始世界坐标
      dragSnapshot: null,       // 拖拽前的笔画深拷贝（用于实时渲染）
    },
    panX: 0, panY: 0,          // 视口在世界坐标中的偏移(px)
    scale: 1,                  // 缩放级别
    MIN_SCALE: 0.3,
    MAX_SCALE: 5.0,
    // 活动指针位置缓存（用于双指缩放检测）
    _activePointers: new Map(), // pointerId → { x: clientX, y: clientY }
    _pinch: {
      active: false,
      startDist: 0,
      startScale: 1,
      centerX: 0, centerY: 0   // 捏合中心的画布坐标(px)
    },
    // 临时平移手势状态
    _panActive: false,
    _panPointerId: null,
    _panStartX: 0, _panStartY: 0,
    _panStartPanX: 0, _panStartPanY: 0
  },
  coursewarePan: {
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    startOffsetX: 0,
    startOffsetY: 0,
    MIN_SCALE: 1.0,
    MAX_SCALE: 4.0,
    _activePointers: new Map(),
    _pinch: {
      active: false,
      startDist: 0,
      startScale: 1,
      centerX: 0,
      centerY: 0,
      startOffsetX: 0,
      startOffsetY: 0
    }
  },
  // 投屏图片在大屏端的本地视口，与手机端同一套归一化语义：
  // scale = 相对“适应屏幕”的放大倍数，centerX/centerY = 视口中心在图片中的相对位置。
  // 手机端上报与大屏端本地手势共用这一份状态，保证两端换算口径一致。
  imageView: {
    scale: 1,
    centerX: 0.5,
    centerY: 0.5,
    rotation: 0,
    fitMode: 'fit-contain',
    MIN_SCALE: 1,
    MAX_SCALE: 8,
    // 单指/鼠标拖动平移
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    startCenterX: 0.5,
    startCenterY: 0.5,
    _activePointers: new Map(),
    _pinch: {
      active: false,
      startDist: 0,
      startScale: 1
    }
  },
  downloadOriginalUrl: null,
  teacherToken: null,
  syncedFromTeacher: false,
  directTeach: false,
  coursewareFromViewer: false,
  teacherCoursewareList: [],
  videoPlayer: {
    active: false,
    idleTimer: null,
    scrubbing: false,
    lastReportAt: 0,
    // 因浏览器自动播放策略被迫静音启动，需等用户手势后才能恢复声音
    autoplayMuted: false,
    // 用户主动静音（点过静音按钮或把音量拉到 0）
    userMuted: false,
    // 静音前的音量（0~100），取消静音时恢复用
    lastVolumePct: 100,
    // 页面已拿到用户手势（点击/按键）
    userActivated: false,
    gestureBound: false
  }
};

let pdfJsPromise = null;

const elements = {
  joinView: document.getElementById('joinView'),
  screenEndButton: document.getElementById('screenEndButton'),
  toolbarSessionActions: document.getElementById('toolbarSessionActions'),
  videoView: document.getElementById('videoView'),
  roomCode: document.getElementById('roomCode'),
  clockTime: document.getElementById('clockTime'),
  statusText: document.getElementById('statusText'),
  videoStatus: document.getElementById('videoStatus'),
  relayBadge: document.getElementById('relayBadge'),
  remoteVideo: document.getElementById('remoteVideo'),
  coursewareCanvas: document.getElementById('coursewareCanvas'),
  annotationCanvas: document.getElementById('annotationCanvas'),
  annotationToolbar: document.getElementById('annotationToolbar'),
  htmlCourseware: document.getElementById('htmlCourseware'),
  htmlCoursewareFrame: document.getElementById('htmlCoursewareFrame'),
  htmlCoursewareBar: document.getElementById('htmlCoursewareBar'),
  htmlCoursewareTitle: document.getElementById('htmlCoursewareTitle'),
  htmlCoursewareReload: document.getElementById('htmlCoursewareReload'),
  htmlCoursewareWindow: document.getElementById('htmlCoursewareWindow'),
  htmlCoursewareClose: document.getElementById('htmlCoursewareClose'),
  penToolButton: document.getElementById('penToolButton'),
  panToolButton: document.getElementById('panToolButton'),
  videoFitButton: document.getElementById('videoFitButton'),
  resetViewButton: document.getElementById('resetViewButton'),
  annotationEraserButton: document.getElementById('annotationEraserButton'),
  annotationEraserCursor: document.getElementById('annotationEraserCursor'),
  angleIndicator: document.getElementById('angleIndicator'),
  angleValue: document.getElementById('angleValue'),
  lengthValue: document.getElementById('lengthValue'),
  annotationColorsContainer: document.getElementById('annotationColors'),
  undoAnnotationButton: document.getElementById('undoAnnotationButton'),
  clearAnnotationButton: document.getElementById('clearAnnotationButton'),
  annotationColorButtons: Array.from(document.querySelectorAll('#annotationColorsDropdown .annotation-color[data-color]')),
  annotationMoreColorsButton: document.getElementById('annotationMoreColorsButton'),
  annotationMoreColorsMenu: document.getElementById('annotationMoreColorsMenu'),
  annotationColorsDropdown: document.getElementById('annotationColorsDropdown'),
  annotationModeButton: document.getElementById('annotationModeButton'),
  annotationModeMenu: document.getElementById('annotationModeMenu'),
  annotationWidthButton: document.getElementById('annotationWidthButton'),
  blackboardWidthButton: document.getElementById('blackboardWidthButton'),
  annotationLineToggle: document.getElementById('annotationLineToggle'),
  fullscreenButton: document.getElementById('annotationFullscreenButton'),
  coursewareDropdown: document.getElementById('coursewareDropdown'),
  coursewareMenuButton: document.getElementById('coursewareMenuButton'),
  coursewareDropdownMenu: document.getElementById('coursewareDropdownMenu'),
  downloadOriginalMenuItem: document.getElementById('downloadOriginalMenuItem'),
  switchCoursewareMenuItem: document.getElementById('switchCoursewareMenuItem'),
  prevPageButton: document.getElementById('prevPageButton'),
  nextPageButton: document.getElementById('nextPageButton'),
  startClassButton: document.getElementById('startClassButton'),
  startClassModal: document.getElementById('startClassModal'),
  startClassCancel: document.getElementById('startClassCancel'),
  directTeachButton: document.getElementById('directTeachButton'),
  directTeachUser: document.getElementById('directTeachUser'),
  directTeachLogout: document.getElementById('directTeachLogout'),
  coursewarePicker: document.getElementById('coursewarePicker'),
  coursewareGrid: document.getElementById('coursewareGrid'),
  closePickerButton: document.getElementById('closePickerButton'),
  loginModal: document.getElementById('loginModal'),
  teacherLoginForm: document.getElementById('teacherLoginForm'),
  teacherLoginError: document.getElementById('teacherLoginError'),
  teacherUsername: document.getElementById('teacherUsername'),
  teacherPassword: document.getElementById('teacherPassword'),
  teacherLoginCancel: document.getElementById('teacherLoginCancel'),
  teacherLoginSubmit: document.getElementById('teacherLoginSubmit'),
  homeFullscreenButton: document.getElementById('homeFullscreenButton'),
  quickBlackboardButton: document.getElementById('quickBlackboardButton'),
  blackboardOverlay: document.getElementById('blackboardOverlay'),
  blackboardCanvas: document.getElementById('blackboardCanvas'),
  blackboardToggleButton: document.getElementById('blackboardToggleButton'),
  blackboardPrevPageButton: document.getElementById('blackboardPrevPageButton'),
  blackboardNextPageButton: document.getElementById('blackboardNextPageButton'),
  blackboardNewPageButton: document.getElementById('blackboardNewPageButton'),
  blackboardDelPageButton: document.getElementById('blackboardDelPageButton'),
  blackboardCloseButton: document.getElementById('blackboardCloseButton'),
  blackboardPageIndicator: document.getElementById('blackboardPageIndicator'),
  blackboardUndoButton: document.getElementById('blackboardUndoButton'),
  blackboardClearButton: document.getElementById('blackboardClearButton'),
  blackboardBackgroundButton: document.getElementById('blackboardBackgroundButton'),
  blackboardToolbar: document.querySelector('.blackboard-toolbar'),
  blackboardEraserButton: document.getElementById('blackboardEraserButton'),
  blackboardEraserCursor: document.getElementById('blackboardEraserCursor'),
  blackboardHandButton: document.getElementById('blackboardHandButton'),
  blackboardSelectButton: document.getElementById('blackboardSelectButton'),
  blackboardDeleteSelButton: document.getElementById('blackboardDeleteSelButton'),
  blackboardColorButtons: Array.from(document.querySelectorAll('#blackboardColors .annotation-color')),
  blackboardMoreColorsButton: document.getElementById('blackboardMoreColorsButton'),
  blackboardMoreColorsMenu: document.getElementById('blackboardMoreColorsMenu'),
  blackboardColorsContainer: document.getElementById('blackboardColors'),
  blackboardColorsDropdown: document.getElementById('blackboardColorsDropdown'),
  blackboardModeButton: document.getElementById('blackboardModeButton'),
  blackboardModeMenu: document.getElementById('blackboardModeMenu'),
  blackboardLineToggle: document.getElementById('blackboardLineToggle'),
  // 图片投屏
  imagePlayerOverlay: document.getElementById('imagePlayerOverlay'),
  coursewareImage: document.getElementById('coursewareImage'),
  // 视频播放器
  videoPlayerOverlay: document.getElementById('videoPlayerOverlay'),
  coursewareVideo: document.getElementById('coursewareVideo'),
  videoControls: document.getElementById('videoControls'),
  videoPlayPause: document.getElementById('videoPlayPause'),
  videoProgressContainer: document.getElementById('videoProgressContainer'),
  videoProgressTrack: document.getElementById('videoProgressTrack'),
  videoProgressFill: document.getElementById('videoProgressFill'),
  videoProgressThumb: document.getElementById('videoProgressThumb'),
  videoTime: document.getElementById('videoTime'),
  videoMuteBtn: document.getElementById('videoMuteBtn'),
  videoVolumeSlider: document.getElementById('videoVolumeSlider'),
  videoFullscreenBtn: document.getElementById('videoFullscreenBtn'),
  videoCloseBtn: document.getElementById('videoCloseBtn'),
  videoPlayerError: document.getElementById('videoPlayerError'),
  videoHint: document.getElementById('videoHint'),
  // 课件连接码角标
  coursewareConnIndicator: document.getElementById('coursewareConnIndicator'),
  coursewareConnCode: document.getElementById('coursewareConnCode'),
  // 各平台统一下载入口
  downloadAppButton: document.getElementById('downloadAppButton'),
  downloadModal: document.getElementById('downloadModal'),
  downloadModalClose: document.getElementById('downloadModalClose'),
  downloadPlatforms: Array.from(document.querySelectorAll('[data-download-platform]')),
  downloadPackagePanel: document.getElementById('downloadPackagePanel'),
  downloadPackageTitle: document.getElementById('downloadPackageTitle'),
  downloadDescription: document.getElementById('downloadDescription'),
  downloadQr: document.getElementById('downloadQr'),
  downloadVersion: document.getElementById('downloadVersion'),
  downloadPackageLink: document.getElementById('downloadPackageLink'),
  downloadUrlText: document.getElementById('downloadUrlText'),
  downloadLegacyNote: document.getElementById('downloadLegacyNote'),
  downloadLegacyLink: document.getElementById('downloadLegacyLink'),
  iosDownloadPanel: document.getElementById('iosDownloadPanel'),
  uploadPluginPanel: document.getElementById('uploadPluginPanel'),
  uploadPluginUosLink: document.getElementById('uploadPluginUosLink'),
  uploadPluginWinLink: document.getElementById('uploadPluginWinLink'),
  iosQr: document.getElementById('iosQr'),
  iosUrlText: document.getElementById('iosUrlText'),
  iosCaQr: document.getElementById('iosCaQr'),
  classroomEntry: document.getElementById('classroomEntry'),
  classroomQr: document.getElementById('classroomQr'),
  endLessonButton: document.getElementById('endLessonButton'),
};

// Keep raster cache state initialized before bootstrap can request a redraw.
const annotationInkCache = { canvas: document.createElement('canvas'), key: null };
const blackboardInkCache = { canvas: document.createElement('canvas'), key: null };
let blackboardInkFrame = 0;

bootstrap();

let webToastTimer = 0;
function showWebToast(message, durationMs = 4200) {
  if (!message) return;
  let el = document.getElementById('webToast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'webToast';
    el.className = 'web-toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add('is-visible');
  clearTimeout(webToastTimer);
  webToastTimer = setTimeout(() => {
    el.classList.remove('is-visible');
  }, durationMs);
}

function resetDownloadLinkFeedback(anchor) {
  if (!anchor) return;
  clearTimeout(Number(anchor.dataset.dlTimer1) || 0);
  clearTimeout(Number(anchor.dataset.dlTimer2) || 0);
  delete anchor.dataset.dlTimer1;
  delete anchor.dataset.dlTimer2;
  delete anchor.dataset.downloading;
  anchor.classList.remove('is-downloading');
  anchor.removeAttribute('aria-busy');
  if (anchor.dataset.dlOrigText) {
    anchor.textContent = anchor.dataset.dlOrigText;
    delete anchor.dataset.dlOrigText;
  }
}

function bindDownloadLinkFeedback(anchor, { getLabel = null, cooldownMs = 4500 } = {}) {
  if (!anchor || anchor.dataset.dlBound) return;
  anchor.dataset.dlBound = '1';
  anchor.addEventListener('click', (event) => {
    const href = anchor.getAttribute('href') || '';
    if (!href || href === '#') return;
    if (anchor.dataset.downloading === '1') {
      event.preventDefault();
      event.stopPropagation();
      showWebToast('已在下载中，请留意浏览器下载栏，无需重复点击', 3500);
      return;
    }
    const origText = anchor.textContent;
    const label = (typeof getLabel === 'function' ? getLabel() : '') || origText.trim() || '文件';
    anchor.dataset.downloading = '1';
    anchor.dataset.dlOrigText = origText;
    anchor.classList.add('is-downloading');
    anchor.setAttribute('aria-busy', 'true');
    anchor.textContent = '正在启动下载…';
    showWebToast(`已开始下载「${label}」，请留意浏览器下载提示（无需重复点击）`, cooldownMs);
    anchor.dataset.dlTimer1 = String(setTimeout(() => {
      if (anchor.dataset.downloading === '1') {
        anchor.textContent = '已开始下载（查看浏览器下载栏）';
      }
    }, 1100));
    anchor.dataset.dlTimer2 = String(setTimeout(() => {
      resetDownloadLinkFeedback(anchor);
    }, cooldownMs));
  });
}

function setupDownloadEntry() {
  const { apkUrl, apkVersion, legacyApkUrl, legacyApkVersion, windowsUrl, windowsVersion, windowsUploadUrl, tvUrl, iosUrl, iosVersion, linuxUrl } = state.config;
  const packages = {
    android: { title: '安卓/鸿蒙投屏 App', description: '全新曜黑大字界面，与 iOS 端实时同步，内置校内证书、扫码连接、屏幕共享、分享上传课件与音量键翻页。', url: apkUrl, version: apkVersion },
    windows: { title: 'Windows 投屏程序', description: '在 Windows 电脑上下载安装，也可用手机扫码获取下载地址。', url: windowsUrl, version: windowsVersion },
    tv: { title: '安卓 TV 大屏接收端', description: '安装在安卓电视或大屏上接收投屏，可下载安装包后通过 U 盘安装。', url: tvUrl }
  };
  const packageLinkLabels = {
    android: '下载 APK 安装包',
    tv: '下载 APK 安装包',
    windows: '下载 Windows 安装程序'
  };
  if (elements.downloadLegacyLink && legacyApkUrl) {
    elements.downloadLegacyLink.href = legacyApkUrl;
    elements.downloadLegacyLink.textContent = legacyApkVersion ? `下载经典旧版 APK（${legacyApkVersion}）` : '下载经典旧版 APK';
  }
  if (elements.uploadPluginUosLink) elements.uploadPluginUosLink.href = linuxUrl;
  if (elements.uploadPluginWinLink) elements.uploadPluginWinLink.href = windowsUploadUrl;
  bindDownloadLinkFeedback(elements.downloadPackageLink, { getLabel: () => elements.downloadPackageTitle?.textContent || '客户端安装包' });
  bindDownloadLinkFeedback(elements.downloadLegacyLink, { getLabel: () => '经典旧版 APK' });
  bindDownloadLinkFeedback(elements.uploadPluginUosLink, { getLabel: () => '统信版课件上传插件' });
  bindDownloadLinkFeedback(elements.uploadPluginWinLink, { getLabel: () => 'Windows 版课件上传插件' });
  const selectPlatform = (platform) => {
    resetDownloadLinkFeedback(elements.downloadPackageLink);
    elements.downloadPlatforms.forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.downloadPlatform === platform));
    });
    const isIos = platform === 'ios';
    const isUploadPlugin = platform === 'upload-plugin';
    elements.downloadPackagePanel.hidden = isIos || isUploadPlugin;
    elements.iosDownloadPanel.hidden = !isIos;
    if (elements.uploadPluginPanel) elements.uploadPluginPanel.hidden = !isUploadPlugin;
    if (isIos || isUploadPlugin) return;
    const item = packages[platform];
    elements.downloadPackageTitle.textContent = item.title;
    elements.downloadDescription.textContent = item.description;
    elements.downloadVersion.textContent = item.version ? `版本 ${item.version}` : '';
    elements.downloadPackageLink.href = item.url;
    elements.downloadPackageLink.download = '';
    elements.downloadPackageLink.textContent = packageLinkLabels[platform] || '下载安装包';
    elements.downloadUrlText.textContent = item.url;
    if (elements.downloadLegacyNote) {
      elements.downloadLegacyNote.hidden = platform !== 'android' || !legacyApkUrl;
    }
    elements.downloadQr.hidden = false;
    elements.downloadQr.alt = `${item.title}下载二维码`;
    elements.downloadQr.src = `./api/download-qrcode.svg?platform=${encodeURIComponent(platform)}&v=${encodeURIComponent(item.version || 'latest')}`;
  };
  elements.iosQr.src = `./api/ios-qrcode.svg?v=${encodeURIComponent(iosVersion)}`;
  elements.iosUrlText.textContent = iosUrl.replace(/\?v=.*$/, '');
  elements.iosUrlText.href = iosUrl;
  const requiresCertificate = state.config?.iosRequiresCertificate !== false;
  elements.iosDownloadPanel.querySelector('.ios-phase-cert').hidden = !requiresCertificate;
  elements.iosDownloadPanel.querySelector('.ios-phases').classList.toggle('ios-phases-single', !requiresCertificate);
  elements.iosDownloadPanel.querySelector('.ios-phase-app .ios-phase-num').textContent = requiresCertificate ? '2' : '1';
  elements.iosDownloadPanel.querySelector('.ios-subtitle').textContent = requiresCertificate
    ? '仅投屏图片和课件可直接看第 2 步；需要摄像头、麦克风或录课时，每台 iPhone / iPad 首次需先完成第 1 步。'
    : '用系统相机扫描二维码，在 Safari 中打开并添加到主屏幕即可全屏使用。';
  if (requiresCertificate) elements.iosCaQr.src = './ios-ca-qr.svg';
  elements.downloadPlatforms.forEach(button => {
    button.addEventListener('click', () => selectPlatform(button.dataset.downloadPlatform));
  });
  selectPlatform('android');
  const close = () => {
    elements.downloadModal.hidden = true;
    elements.downloadAppButton.focus();
  };
  elements.downloadAppButton.addEventListener('click', () => {
    elements.downloadModal.hidden = false;
    elements.downloadPlatforms.find(button => button.getAttribute('aria-pressed') === 'true').focus();
  });
  elements.downloadModalClose.addEventListener('click', close);
  elements.downloadModal.addEventListener('click', (event) => {
    if (event.target === elements.downloadModal) close();
  });
  elements.downloadModal.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key !== 'Tab') return;
    const focusable = Array.from(elements.downloadModal.querySelectorAll('button, a[href]'))
      .filter(element => element.getClientRects().length > 0);
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault(); first.focus();
    }
  });
}

function checkBrowserCompatibility() {
  const issues = [];
  if (typeof RTCPeerConnection === 'undefined' && typeof webkitRTCPeerConnection === 'undefined') {
    issues.push('浏览器不支持WebRTC，请使用Chrome/Edge/Firefox最新版');
  }
  if (!('srcObject' in document.createElement('video'))) {
    issues.push('浏览器不支持视频流播放');
  }
  if (typeof WebSocket === 'undefined') {
    issues.push('浏览器不支持WebSocket');
  }
  return issues;
}

async function bootstrap() {
  // 屏蔽右键菜单，避免上课时误触弹出浏览器菜单
  document.addEventListener('contextmenu', (e) => e.preventDefault());
  // 浏览器兼容性检测
  const compatIssues = checkBrowserCompatibility();
  if (compatIssues.length > 0) {
    setWaitingStatus(compatIssues.join('；'));
    elements.roomCode.textContent = '错误';
    return;
  }
  try {
    state.config = await loadConfig();
    setupDownloadEntry();
    // 开始上课：先弹出「打开课件 / 电子黑板」二选一
    elements.startClassButton.addEventListener('click', () => {
      elements.startClassModal.hidden = false;
    });
    elements.startClassCancel.addEventListener('click', () => {
      elements.startClassModal.hidden = true;
    });
    // 打开课件（未登录时先登录）
    elements.directTeachButton.addEventListener('click', () => {
      elements.startClassModal.hidden = true;
      if (state.teacherToken) {
        showTeacherCoursewarePicker();
      } else {
        elements.loginModal.hidden = false;
      }
    });
    // 电子黑板
    elements.quickBlackboardButton.addEventListener('click', () => {
      elements.startClassModal.hidden = true;
      toggleBlackboard(true);
    });
    elements.teacherLoginCancel.addEventListener('click', () => {
      elements.loginModal.hidden = true;
    });
    elements.teacherLoginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = elements.teacherLoginSubmit;
      btn.disabled = true; btn.textContent = '登录中...';
      elements.teacherLoginError.hidden = true;
      try {
        const res = await fetch('./api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: elements.teacherUsername.value.trim(),
            password: elements.teacherPassword.value
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '登录失败');
        state.teacherToken = data.token;
        studentRoller?.setTeacher(data.token);
        state.syncedFromTeacher = false;
        state.directTeach = true;
        // 登录后保留「打开课件」按钮：课件关掉以后还要靠它再次打开，
        // 隐藏掉就只剩"已登录"，没有入口了
        elements.directTeachButton.hidden = false;
        elements.directTeachUser.textContent = `已登录：${data.username}`;
        elements.directTeachUser.hidden = false;
        elements.directTeachLogout.hidden = false;
        elements.loginModal.hidden = true;
        elements.teacherUsername.value = '';
        elements.teacherPassword.value = '';
        loadTeacherCourseware();
      } catch (err) {
        elements.teacherLoginError.textContent = err.message;
        elements.teacherLoginError.hidden = false;
      }
      btn.disabled = false; btn.textContent = '登录';
    });
    elements.directTeachLogout.addEventListener('click', () => {
      if (state.syncedFromTeacher) sendMessage({ type: 'lesson.end' });
      state.teacherToken = null;
      studentRoller?.setTeacher(null);
      state.syncedFromTeacher = false;
      state.directTeach = false;
      elements.directTeachButton.hidden = false;
      elements.directTeachUser.hidden = true;
      elements.directTeachLogout.hidden = true;
      elements.coursewarePicker.hidden = true;
    });
    elements.endLessonButton.addEventListener('click', () => sendMessage({ type: 'lesson.end' }));
    elements.closePickerButton.addEventListener('click', () => {
      elements.coursewarePicker.hidden = true;
    });
    // 只负责切换，文案一律交给 fullscreenchange 同步。
    // 「首次点击自动全屏」进入全屏时不会经过这里，若在此乐观改文案，
    // 会出现"按钮写着全屏、实际已在全屏"的错位，用户点它反而被当成退出全屏。
    elements.homeFullscreenButton.addEventListener('click', () => {
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      } else {
        document.documentElement.requestFullscreen().catch(() => {});
      }
    });
    document.addEventListener('fullscreenchange', updateHomeFullscreenButton);
    elements.remoteVideo.addEventListener('loadedmetadata', updateVideoPresentation);
    elements.remoteVideo.addEventListener('resize', () => {
      if (state.framePresentation.screenSharing) resetLockedVideoPan();
      updateVideoPresentation();
    });
    window.addEventListener('resize', handleViewportResize);
    new ResizeObserver(() => reportViewerCoursewareViewport()).observe(elements.videoView);
    document.addEventListener('fullscreenchange', reportViewerCoursewareViewport);
    document.addEventListener('visibilitychange', reportViewerCoursewareViewport);
    // Repair a missed report after reconnect, background suspension or a layout
    // that was temporarily zero-sized. Hidden/non-PDF views send nothing.
    setInterval(reportViewerCoursewareViewport, 1500);
    // 首次点击页面任意位置自动全屏（排除自身已是全屏入口的按钮、会跳转的链接与各类弹窗）
    const autoFullscreen = (e) => {
      if (e.target.closest('#touchCalibrationButton, #touchCalibrationOverlay')) {
        document.removeEventListener('click', autoFullscreen);
        return;
      }
      if (e.target.closest('#downloadAppButton, #downloadModal, #homeFullscreenButton, #action-btn-admin, #startClassButton, #startClassModal, #loginModal, #teacherLoginForm, #coursewarePicker, #coursewareDropdownMenu, #studentRollControls, #classPickerModal, #studentCountModal, .cj-cls-overlay, .action-btn-prepare, .action-btn-exam, .action-btn-exit')) return;
      document.documentElement.requestFullscreen().catch(() => {});
      document.removeEventListener('click', autoFullscreen);
    };
    document.addEventListener('click', autoFullscreen);
    // 用户首次交互后取消静音（绕过浏览器自动播放策略，独立于全屏逻辑）
    const unmuteOnFirstInteraction = () => {
      if (!elements.remoteVideo.muted) return;
      elements.remoteVideo.muted = false;
      elements.remoteVideo.play().catch(() => {});
    };
    document.addEventListener('click', unmuteOnFirstInteraction, { once: true });
    document.addEventListener('touchstart', unmuteOnFirstInteraction, { once: true });
    document.addEventListener('keydown', unmuteOnFirstInteraction, { once: true });
    // 手机端断开后大屏的兜底「结束投屏」：手机上按不到时，大屏自己退出
    elements.screenEndButton?.addEventListener('click', endScreenPresentation);
    setInterval(updateScreenEndButton, 700);
    bindCanvasPointers(elements.annotationCanvas, beginAnnotationStroke, continueAnnotationStroke, finishAnnotationStroke);
    elements.annotationCanvas.addEventListener('wheel', zoomLockedVideoWheel, { passive: false });
    elements.annotationCanvas.addEventListener('dblclick', resetLockedVideoOnDoubleClick);
    // 投屏图片的滚轮缩放与双击复位
    elements.annotationCanvas.addEventListener('wheel', handleImageWheel, { passive: false });
    elements.annotationCanvas.addEventListener('dblclick', handleImageDoubleClick);
    // 网页课件控制条：刷新 / 独立窗口打开 / 关闭
    elements.htmlCoursewareReload?.addEventListener('click', reloadHtmlCourseware);
    elements.htmlCoursewareWindow?.addEventListener('click', openHtmlCoursewareWindow);
    elements.htmlCoursewareClose?.addEventListener('click', () => closeHtmlCourseware());
    setupToolbarCollapse(elements.annotationToolbar, document.getElementById('annotationToolbarCollapse'));
    setupToolbarCollapse(elements.blackboardToolbar, document.getElementById('blackboardToolbarCollapse'));
    setupCoursewareToolbarClearance();
    setupToolbarMenus();
    // 槽位里的按钮显示/隐藏后立即重算占位，避免空槽把收起按钮挤到下一行
    if (elements.toolbarSessionActions) {
      new MutationObserver(updateToolbarSessionSlot).observe(elements.toolbarSessionActions, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['hidden']
      });
      updateToolbarSessionSlot();
    }
    // 黑板事件
    bindCanvasPointers(elements.blackboardCanvas, beginBlackboardStroke, continueBlackboardStroke, finishBlackboardStroke);
    elements.blackboardToggleButton.addEventListener('click', toggleBlackboard);
    elements.blackboardCloseButton.addEventListener('click', () => toggleBlackboard(false));
    elements.blackboardBackgroundButton?.addEventListener('click', () => {
      applyBlackboardBackground(state.blackboard.background === 'light' ? 'dark' : 'light');
      announceBlackboardState();
    });
    elements.blackboardPrevPageButton.addEventListener('click', () => navigateBlackboardPage(-1));
    elements.blackboardNextPageButton.addEventListener('click', () => navigateBlackboardPage(1));
    elements.blackboardNewPageButton.addEventListener('click', addBlackboardPage);
    elements.blackboardDelPageButton.addEventListener('click', deleteBlackboardPage);
    elements.blackboardUndoButton.addEventListener('click', undoBlackboardStroke);
    elements.blackboardClearButton.addEventListener('click', clearBlackboard);
    setupEraserSizeMenu(elements.blackboardEraserButton, state.blackboard, () => setBlackboardTool('eraser'), elements.blackboardEraserCursor);
    elements.blackboardHandButton.addEventListener('click', toggleBlackboardHand);
    elements.blackboardSelectButton.addEventListener('click', toggleBlackboardSelect);
    elements.blackboardDeleteSelButton.addEventListener('click', deleteBlackboardSelection);
    elements.blackboardColorButtons.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (btn === elements.blackboardMoreColorsButton) {
          // 与画笔工具栏一致：调色板开着时再点一次就是收起，避免菜单状态错位后点不动
          if (elements.blackboardMoreColorsMenu.classList.contains('is-open')) {
            setBlackboardMoreColorsOpen(false);
            return;
          }
          const modeOpen = elements.blackboardModeMenu.classList.contains('is-open');
          setBlackboardColor(btn.dataset.color);
          if (modeOpen) {
            elements.blackboardModeMenu.classList.remove('is-open');
            setBlackboardMoreColorsOpen(true);
          } else {
            setBlackboardMoreColorsOpen(false);
            elements.blackboardModeMenu.classList.add('is-open');
          }
          return;
        }
        const menu = elements.blackboardModeMenu;
        if (btn.dataset.color === state.blackboard.currentColor && menu.classList.contains('is-open')) {
          menu.classList.remove('is-open');
          return;
        }
        setBlackboardColor(btn.dataset.color);
        menu.classList.add('is-open');
      });
    });
    elements.blackboardMoreColorsMenu.querySelectorAll('.annotation-color').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        setBlackboardMoreColorsOpen(false);
        setBlackboardColor(btn.dataset.color);
        elements.blackboardModeMenu.classList.add('is-open');
      });
    });
    elements.blackboardModeButton?.addEventListener('click', (e) => {
      e.stopPropagation();
      setBlackboardMoreColorsOpen(false);
      const open = elements.blackboardModeMenu.classList.toggle('is-open');
      elements.blackboardModeButton.setAttribute('aria-expanded', String(open));
      if (state.blackboard.tool !== 'pen') setBlackboardTool('pen');
    });
    elements.blackboardModeMenu.querySelectorAll('.toolbar-dropdown-item').forEach((item) => {
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        setBlackboardMode(item.dataset.mode);
        elements.blackboardModeMenu.classList.remove('is-open');
        elements.blackboardModeButton?.setAttribute('aria-expanded', 'false');
      });
    });
    document.addEventListener('click', (e) => {
      const dropdown = elements.blackboardColorsDropdown;
      if (dropdown && !dropdown.contains(e.target)) {
        elements.blackboardModeMenu.classList.remove('is-open');
        elements.blackboardModeButton?.setAttribute('aria-expanded', 'false');
        setBlackboardMoreColorsOpen(false);
      }
    });
    // 直线/曲线切换按钮
    elements.annotationLineToggle.addEventListener('click', () => {
      if (state.annotations.tool === 'eraser') setAnnotationTool('pen');
      state.annotations.lineMode = !state.annotations.lineMode;
      updateLineToggleButtons();
    });
    elements.blackboardLineToggle.addEventListener('click', () => {
      if (state.blackboard.tool === 'eraser') setBlackboardTool('pen');
      state.blackboard.lineMode = !state.blackboard.lineMode;
      updateLineToggleButtons();
    });
    updateLineToggleButtons();
    // 初始化模式菜单图标颜色为当前选中颜色
    updateModeMenuIconColor(elements.annotationModeMenu, state.annotations.currentColor);
    updateModeMenuIconColor(elements.blackboardModeMenu, state.blackboard.currentColor);
    window.addEventListener('resize', resizeBlackboardCanvas);
    // 黑板板擦光标跟踪（文档级，绕过 canvas 指针捕获；同时响应 pointerdown 与 pointermove 以适配触摸屏/触摸板）
    const trackBlackboardEraserCursor = (rawEvent) => {
      const event = TouchCalibration.eventFor(rawEvent);
      if (!state.blackboard.active || state.blackboard.tool !== 'eraser') return;
      if (event.pointerType === 'touch' && !event.isPrimary && !state.blackboard.activeStrokes.has(event.pointerId)) return;
      updateEraserCursorPosition(elements.blackboardEraserCursor, event, state.blackboard.eraserWidth);
    };
    document.addEventListener('pointerdown', trackBlackboardEraserCursor);
    document.addEventListener('pointermove', trackBlackboardEraserCursor);
    if (elements.penToolButton) {
      elements.penToolButton.addEventListener('click', () => setAnnotationTool('pen'));
    }
    elements.panToolButton.addEventListener('click', () => setAnnotationTool('pan'));
    elements.videoFitButton?.addEventListener('click', () => toggleVideoFitMode());
    elements.resetViewButton?.addEventListener('click', () => resetPresentationView());
    setupEraserSizeMenu(elements.annotationEraserButton, state.annotations, () => setAnnotationTool('eraser'), elements.annotationEraserCursor);
    // 普通标注板擦光标跟踪（文档级，绕过 canvas 指针捕获；同时响应 pointerdown 与 pointermove 以适配触摸屏/触摸板）
    const trackAnnotationEraserCursor = (rawEvent) => {
      const event = TouchCalibration.eventFor(rawEvent);
      if (state.annotations.tool !== 'eraser') return;
      if (event.pointerType === 'touch' && !event.isPrimary && !state.annotations.activeStrokes.has(event.pointerId)) return;
      updateEraserCursorPosition(elements.annotationEraserCursor, event, state.annotations.eraserWidth);
    };
    document.addEventListener('pointerdown', trackAnnotationEraserCursor);
    document.addEventListener('pointermove', trackAnnotationEraserCursor);
    elements.undoAnnotationButton.addEventListener('click', undoAnnotationStroke);
    elements.clearAnnotationButton.addEventListener('click', clearAnnotations);
    elements.fullscreenButton.addEventListener('click', toggleFullscreen);
    // 课件下拉菜单
    elements.coursewareMenuButton.addEventListener('click', (e) => {
      e.stopPropagation();
      elements.coursewareDropdownMenu.classList.toggle('is-open');
    });
    elements.downloadOriginalMenuItem.addEventListener('click', (e) => {
      e.stopPropagation();
      elements.coursewareDropdownMenu.classList.remove('is-open');
      downloadOriginalFile();
    });
    elements.switchCoursewareMenuItem.addEventListener('click', (e) => {
      e.stopPropagation();
      elements.coursewareDropdownMenu.classList.remove('is-open');
      showTeacherCoursewarePicker();
    });
    // 点击其他区域关闭下拉菜单
    document.addEventListener('click', () => {
      elements.coursewareDropdownMenu.classList.remove('is-open');
    });
    elements.prevPageButton.addEventListener('click', () => navigatePage(-1));
    elements.nextPageButton.addEventListener('click', () => navigatePage(1));
    document.addEventListener('fullscreenchange', updateFullscreenButton);
    elements.annotationColorButtons.forEach((button) => {
      button.addEventListener('click', (e) => {
        e.stopPropagation();
        if (button === elements.annotationMoreColorsButton) {
          const modeMenu = elements.annotationModeMenu;
          // 调色板已经开着时，再点一次就是收起——不再去切模式菜单。
          // 以前只看模式菜单状态，两个菜单状态一错位，就会出现"点了没反应"或
          // "调色板关不掉"，校准转发下更容易被放大。
          if (elements.annotationMoreColorsMenu.classList.contains('is-open')) {
            setMoreColorsOpen(false);
            return;
          }
          const modeOpen = modeMenu.classList.contains('is-open');
          setAnnotationColor(button.dataset.color);
          if (modeOpen) {
            modeMenu.classList.remove('is-open');
            setMoreColorsOpen(true);
          } else {
            setMoreColorsOpen(false);
            modeMenu.classList.add('is-open');
          }
          return;
        }
        setMoreColorsOpen(false);
        const menu = elements.annotationModeMenu;
        if (button.dataset.color === state.annotations.currentColor && menu.classList.contains('is-open')) {
          menu.classList.remove('is-open');
          return;
        }
        setAnnotationColor(button.dataset.color);
        menu.classList.add('is-open');
      });
    });
    elements.annotationModeButton?.addEventListener('click', (e) => {
      e.stopPropagation();
      setMoreColorsOpen(false);
      const open = elements.annotationModeMenu.classList.toggle('is-open');
      elements.annotationModeButton.setAttribute('aria-expanded', String(open));
      if (state.annotations.tool !== 'pen') setAnnotationTool('pen');
    });
    elements.annotationModeMenu.querySelectorAll('.toolbar-dropdown-item').forEach((item) => {
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        setAnnotationMode(item.dataset.mode);
        elements.annotationModeMenu.classList.remove('is-open');
        elements.annotationModeButton?.setAttribute('aria-expanded', 'false');
      });
    });
    elements.annotationWidthButton?.addEventListener('click', (e) => {
      e.stopPropagation();
      cycleAnnotationPenWidth();
    });
    elements.blackboardWidthButton?.addEventListener('click', (e) => {
      e.stopPropagation();
      cycleAnnotationPenWidth();
    });
    document.addEventListener('click', (e) => {
      const dropdown = elements.annotationColorsDropdown;
      if (dropdown && !dropdown.contains(e.target)) {
        elements.annotationModeMenu.classList.remove('is-open');
        elements.annotationModeButton?.setAttribute('aria-expanded', 'false');
        setMoreColorsOpen(false);
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        elements.annotationModeMenu.classList.remove('is-open');
        elements.annotationModeButton?.setAttribute('aria-expanded', 'false');
        setMoreColorsOpen(false);
      }
    });
    updateAnnotationButtons();
    updateAnnotationColorButtons();
    updateAnnotationModeButtons();
    restoreAnnotationPenWidth();
    restoreVideoFitMode();
    updateBlackboardColorButtons();
    updateBlackboardModeButtons();
    updateAnnotationToolButtons();
    setupStudentRoller();
    startClock();
    connectSignaling();
  } catch (error) {
    setWaitingStatus('服务配置加载失败，请检查服务端是否启动');
  }
}

function startClock() {
  const pad = (n) => String(n).padStart(2, '0');
  const update = () => {
    const now = new Date();
    elements.clockTime.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  };
  update();
  // 计算到下一分钟的毫秒数，对齐整分钟更新
  const now = new Date();
  const msToNextMinute = (60 - now.getSeconds()) * 1000 - now.getMilliseconds();
  setTimeout(() => {
    update();
    setInterval(update, 60000);
  }, msToNextMinute);
}

function setupStudentRoller() {
  const DURATION = 1800;
  const MIN_NO = 1;
  const MAX_NO = 80;
  const btn = document.getElementById('rollStudentButton');
  const result = document.getElementById('rollStudentResult');
  const big = document.getElementById('rollStudentBig');
  const bigNum = big.querySelector('.roll-student-big-num');
  const detail = document.getElementById('rollStudentDetail');
  const classButton = document.getElementById('classPickerButton');
  const classModal = document.getElementById('classPickerModal');
  const classSelect = document.getElementById('teachingClassSelect');
  const modeSelect = document.getElementById('studentDrawMode');
  const notice = document.getElementById('studentRollNotice');
  const classError = document.getElementById('classPickerError');
  let rolling = false;
  let preparing = false;
  let timer = null;
  let hideTimer = null;
  let noticeTimer = null;
  let token = null;
  let generation = 0;
  let classes = [];
  let selectedClassId = '';
  let displayMode = 'name';
  let selectionConfirmed = false;
  let classesLoading = Promise.resolve();
  let requestId = null;
  // 班级人数，首次使用抽学号时设置，默认 50
  let studentCount = 50;
  let countConfigured = false;
  let drawOwnerId = 'anonymous';
  const drawRounds = StudentRoster.createRoundDraw(Math.random, {
    load(scope) {
      try {
        const saved = JSON.parse(localStorage.getItem(`myclass.studentDraw.v1:${scope}`));
        if (saved && Array.isArray(saved.drawn) && Array.isArray(saved.recent) && Number.isSafeInteger(saved.number) && saved.number > 0) return saved;
      } catch {}
      return null;
    },
    save(scope, progress) {
      try { localStorage.setItem(`myclass.studentDraw.v1:${scope}`, JSON.stringify(progress)); } catch {}
    }
  });

  // ---- 设置人数模态框 ----
  const modal = document.getElementById('studentCountModal');
  const slider = document.getElementById('studentCountSlider');
  const thumb = document.getElementById('studentCountThumb');
  const fill = document.getElementById('studentCountFill');
  const display = document.getElementById('studentCountDisplay');
  const confirmBtn = document.getElementById('studentCountConfirm');
  const cancelBtn = document.getElementById('studentCountCancel');
  const minus1 = document.getElementById('studentCountMinus1');
  const minus10 = document.getElementById('studentCountMinus10');
  const plus1 = document.getElementById('studentCountPlus1');
  const plus10 = document.getElementById('studentCountPlus10');
  // 待执行的抽学号回调（确定后触发）；为 null 时仅修改人数
  let pendingRoll = null;
  // 打开模态框时的人数快照，用于取消时还原
  let openedCount = studentCount;

  // Reuse the same controls on the waiting page, blackboard and video player.
  const controls = document.getElementById('studentRollControls');
  const dock = document.getElementById('studentRollDock');
  const slot = document.getElementById('studentRollToolbarSlot');
  const blackboardSlot = document.getElementById('studentRollBlackboardSlot');
  const videoSlot = document.getElementById('studentRollVideoSlot');
  const positionControls = () => {
    const blackboardVisible = !elements.blackboardOverlay.hidden;
    const videoVisible = !elements.videoPlayerOverlay.hidden;
    const toolbarVisible = !elements.videoView.hidden && !elements.annotationToolbar.hidden && elements.blackboardOverlay.hidden;
    const teaching = !elements.videoView.hidden || !elements.blackboardOverlay.hidden || !elements.videoPlayerOverlay.hidden;
    const parent = blackboardVisible ? blackboardSlot : videoVisible ? videoSlot : toolbarVisible ? slot : dock;
    if (controls.parentElement !== parent) parent.appendChild(controls);
    btn.hidden = result.hidden = !teaching;
    dock.hidden = parent !== dock || (!teaching && classButton.hidden);
  };
  const observer = new MutationObserver(positionControls);
  [elements.videoView, elements.annotationToolbar, elements.blackboardOverlay, elements.videoPlayerOverlay].forEach(element => observer.observe(element, { attributes: true, attributeFilter: ['hidden'] }));
  positionControls();

  function feedback(message, status, remoteId = requestId) {
    notice.textContent = message;
    notice.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice.hidden = true; }, 5000);
    if (remoteId) sendMessage({ type: 'student.roll.result', requestId: remoteId, status, message });
  }

  function updateClassControls() {
    const selected = classes.find(item => item.id === selectedClassId);
    TouchCalibration.setContext({ token, classId: selectedClassId, name: selected?.name || '' });
    classButton.textContent = selected ? `班级：${selected.name}` : '班级：不选择';
    classButton.title = selected?.name || '选择任教班级或按人数抽学号';
    btn.textContent = selectedClassId ? (displayMode === 'name' ? '抽姓名' : '抽学号') : '抽学号';
    result.classList.toggle('has-roster', !!selectedClassId);
    result.setAttribute('aria-label', selectedClassId ? '设置班级与抽取方式' : '设置抽取人数');
    result.title = selectedClassId ? '点击选择班级或切换姓名／学号' : '点击设置/修改班级人数';
    positionControls();
  }

  async function classRequest(route = '', options = {}) {
    const currentToken = token;
    const response = await fetch(`./api/classes${route}`, { ...options, cache: 'no-store', headers: { Authorization: `Bearer ${currentToken}`, 'Content-Type': 'application/json' } });
    const data = await response.json();
    if (currentToken !== token) throw new Error('教师已切换，请重新选择班级');
    if (!response.ok) throw new Error(data.error || '班级加载失败，请重试');
    return data;
  }

  function renderClassOptions() {
    classSelect.replaceChildren(new Option('不选择班级（按人数抽学号）', ''));
    classes.forEach(item => classSelect.add(new Option(`${item.name}（${item.students.length} 人）`, item.id)));
    classSelect.value = selectedClassId;
    modeSelect.value = displayMode;
    modeSelect.disabled = !classSelect.value;
  }

  async function openClassPicker() {
    if (rolling || preparing || !token) return;
    const currentGeneration = generation;
    classModal.hidden = false;
    classError.hidden = true;
    document.getElementById('classPickerConfirm').disabled = true;
    renderClassOptions();
    try {
      const data = await classRequest();
      if (generation !== currentGeneration) return;
      classes = data.items;
      renderClassOptions();
    } catch (error) {
      if (generation !== currentGeneration) return;
      classError.textContent = error.message;
      classError.hidden = false;
    } finally {
      if (generation === currentGeneration) document.getElementById('classPickerConfirm').disabled = !classError.hidden;
    }
  }

  classSelect.addEventListener('change', () => { modeSelect.disabled = !classSelect.value; });
  classButton.addEventListener('click', openClassPicker);
  const applySelection = useSelected => {
    selectedClassId = useSelected ? classSelect.value : '';
    displayMode = modeSelect.value;
    selectionConfirmed = true;
    classModal.hidden = true;
    result.textContent = '??';
    updateClassControls();
    reportSelection();
  };
  document.getElementById('classPickerConfirm').addEventListener('click', () => applySelection(true));
  document.getElementById('classPickerCancel').addEventListener('click', () => applySelection(false));
  document.getElementById('classPickerImportChenji')?.addEventListener('click', async () => {
    if (!token || rolling || preparing) return;
    try {
      const { openChenjiClassImporter } = await import('./ios/js/chenjiClassImporter.mjs?v=20261223-cjclass1');
      const result = await openChenjiClassImporter({
        apiBase: './api',
        token,
        existingClasses: classes,
        theme: 'dark'
      });
      if (!result?.item) return;
      const data = await classRequest();
      classes = data.items;
      selectedClassId = classes.some(item => item.id === result.item.id) ? result.item.id : selectedClassId;
      renderClassOptions();
      classError.hidden = true;
      document.getElementById('classPickerConfirm').disabled = false;
      feedback(result.updated
        ? `已更新班级「${result.item.name}」（${result.studentCount} 人）`
        : `已导入班级「${result.item.name}」（${result.studentCount} 人）`, 'ok', null);
    } catch (error) {
      classError.textContent = error?.message || '打开晨计导入失败，请重试';
      classError.hidden = false;
    }
  });

  async function setTeacher(nextToken, offerPicker = true) {
    if (nextToken === token) return;
    token = nextToken;
    drawOwnerId = nextToken ? null : 'anonymous';
    const currentGeneration = ++generation;
    clearTimeout(timer);
    clearTimeout(hideTimer);
    if (requestId) feedback('教师已切换，本次抽取已取消', 'error');
    requestId = null;
    rolling = preparing = false;
    btn.disabled = false;
    classButton.disabled = false;
    classes = [];
    selectedClassId = '';
    selectionConfirmed = false;
    studentCount = 50;
    countConfigured = false;
    classModal.hidden = modal.hidden = true;
    document.getElementById('classPickerConfirm').disabled = false;
    big.classList.remove('show', 'rolling', 'done');
    big.setAttribute('aria-hidden', 'true');
    result.classList.remove('rolling', 'done');
    result.textContent = '??';
    classButton.hidden = !token;
    updateClassControls();
    if (!token) return;
    classesLoading = (async () => {
      try {
        const [data, identityResponse] = await Promise.all([
          classRequest(), fetch('./api/auth/me', { cache: 'no-store', headers: { Authorization: `Bearer ${token}` } })
        ]);
        if (!identityResponse.ok) throw new Error('教师身份加载失败，请重新连接');
        const identity = await identityResponse.json();
        if (generation !== currentGeneration) return;
        drawOwnerId = identity.id;
        classes = data.items;
        classButton.hidden = !classes.length;
        positionControls();
        if (classes.length) { renderClassOptions(); classError.hidden = true; classModal.hidden = !offerPicker; }
      } catch (error) {
        if (generation === currentGeneration) feedback(`班级加载失败：${error.message}。可点班级按钮重试。`, 'error');
      }
    })();
    await classesLoading;
  }

  async function requestRoll(remoteId = null) {
    if (elements.videoView.hidden && elements.blackboardOverlay.hidden && elements.videoPlayerOverlay.hidden) {
      feedback('请先开始投屏或打开课件，再抽学生回答', 'error', remoteId);
      return;
    }
    if (rolling || preparing) { feedback('正在抽取，请稍候', 'busy', remoteId); return; }
    preparing = true;
    btn.disabled = classButton.disabled = true;
    requestId = remoteId;
    const currentGeneration = generation;
    try {
      await classesLoading;
      if (generation !== currentGeneration) return;
      if (token && !drawOwnerId) throw new Error('教师身份未加载，请重新连接后抽取');
      if (classes.length && !selectionConfirmed) {
        renderClassOptions();
        classModal.hidden = false;
        feedback('请先在大屏选择班级，或点击“不选择班级”', 'needs-setup');
        return;
      }
      if (!classModal.hidden) { feedback('请先在大屏确认班级设置', 'needs-setup'); return; }
      if (!selectedClassId && !countConfigured) {
        openCountModal(null);
        feedback('请先在大屏设置班级人数，确定后再点抽学号', 'needs-setup');
        return;
      }
      if (!modal.hidden) { feedback('请先在大屏确认班级人数', 'needs-setup'); return; }
      const selected = selectedClassId ? (await classRequest(`/${encodeURIComponent(selectedClassId)}`)).item : null;
      if (generation !== currentGeneration) return;
      const candidates = StudentRoster.candidates(selected, displayMode, studentCount);
      const outcome = selectedClassId ? await classRequest(`/${encodeURIComponent(selectedClassId)}/draw`, {
        method: 'POST', body: JSON.stringify({ mode: displayMode })
      }) : null;
      if (generation !== currentGeneration) return;
      startRoll(candidates, JSON.stringify([drawOwnerId, 'numbers']), outcome);
      feedback('正在抽取…', 'started');
    } catch (error) {
      if (generation === currentGeneration) feedback(error.message, 'error');
    } finally {
      if (generation === currentGeneration) {
        preparing = false;
        if (!rolling) { btn.disabled = classButton.disabled = false; requestId = null; }
      }
    }
  }
  function reportSelection(remoteId = '', error = '') {
    sendMessage({ type: 'student.selection.state', requestId: remoteId, classId: selectedClassId,
      mode: displayMode, count: studentCount, confirmed: selectionConfirmed && (!!selectedClassId || countConfigured), error });
  }

  async function receiveSelection(message) {
    const currentGeneration = generation;
    if (message.type === 'student.selection.get') {
      await classesLoading;
      if (generation === currentGeneration) reportSelection(message.requestId);
      return;
    }
    if (rolling || preparing) { reportSelection(message.requestId, '正在抽取，请结束后再切换班级'); return; }
    preparing = true;
    btn.disabled = classButton.disabled = true;
    try {
      await classesLoading;
      if (generation !== currentGeneration) return;
      const selected = message.classId ? (await classRequest(`/${encodeURIComponent(message.classId)}`)).item : null;
      if (generation !== currentGeneration) return;
      if (selected) {
        classes = classes.filter(item => item.id !== selected.id).concat(selected);
        classButton.hidden = false;
      }
      selectedClassId = selected?.id || '';
      displayMode = message.mode;
      studentCount = message.count;
      selectionConfirmed = countConfigured = true;
      classModal.hidden = true;
      closeCountModal();
      result.textContent = '??';
      updateClassControls();
      reportSelection(message.requestId);
    } catch (error) {
      if (generation === currentGeneration) reportSelection(message.requestId, error.message);
    } finally {
      if (generation === currentGeneration) { preparing = false; btn.disabled = classButton.disabled = false; }
    }
  }
  studentRoller = { setTeacher, requestRoll, receiveSelection };

  function renderCount(value) {
    value = Math.max(MIN_NO, Math.min(MAX_NO, value));
    const ratio = (value - MIN_NO) / (MAX_NO - MIN_NO);
    // 横向滑块：左为最小，右为最大
    thumb.style.left = (ratio * 100) + '%';
    fill.style.width = (ratio * 100) + '%';
    display.textContent = String(value);
    return value;
  }

  function pointToValue(clientX) {
    const rect = slider.getBoundingClientRect();
    let ratio = (clientX - rect.left) / rect.width;
    ratio = Math.max(0, Math.min(1, ratio));
    return Math.round(MIN_NO + ratio * (MAX_NO - MIN_NO));
  }

  // onConfirm: 传入函数则在确定后执行（如首次抽号）；传 null 则仅保存人数
  function openCountModal(onConfirm) {
    pendingRoll = onConfirm;
    openedCount = studentCount;
    renderCount(studentCount);
    modal.hidden = false;
  }

  function closeCountModal() {
    modal.hidden = true;
    pendingRoll = null;
  }

  // 拖动交互（指针事件，支持触摸/鼠标）
  let dragging = false;
  const startDrag = (e) => {
    dragging = true;
    slider.setPointerCapture?.(e.pointerId);
    studentCount = renderCount(pointToValue(e.clientX));
    e.preventDefault();
  };
  const moveDrag = (e) => {
    if (!dragging) return;
    studentCount = renderCount(pointToValue(e.clientX));
  };
  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    slider.releasePointerCapture?.(e.pointerId);
  };
  slider.addEventListener('pointerdown', startDrag);
  slider.addEventListener('pointermove', moveDrag);
  slider.addEventListener('pointerup', endDrag);
  slider.addEventListener('pointercancel', endDrag);

  // 大号 ± 按钮（支持长按连按，触屏友好）
  function bindStepper(el, delta) {
    let holdTimer = null;
    let repeatTimer = null;
    const activate = () => {
      studentCount = renderCount(studentCount + delta);
    };
    const startHold = (e) => {
      e.preventDefault();
      // 捕获指针，确保 pointerup 一定回到本按钮，避免移出后计时器泄漏
      el.setPointerCapture?.(e.pointerId);
      activate();
      holdTimer = setTimeout(() => {
        repeatTimer = setInterval(activate, 120);
      }, 400);
    };
    const stopHold = () => {
      clearTimeout(holdTimer);
      clearInterval(repeatTimer);
      holdTimer = repeatTimer = null;
    };
    el.addEventListener('pointerdown', startHold);
    el.addEventListener('pointerup', stopHold);
    el.addEventListener('pointercancel', stopHold);
  }
  bindStepper(minus1, -1);
  bindStepper(minus10, -10);
  bindStepper(plus1, 1);
  bindStepper(plus10, 10);

  confirmBtn.addEventListener('click', () => {
    const cb = pendingRoll;
    // 确定即采纳当前 studentCount（已通过滑块/按钮实时更新）
    closeCountModal();
    countConfigured = true;
    selectionConfirmed = true;
    reportSelection();
    if (cb) cb();
  });
  cancelBtn.addEventListener('click', () => {
    // 取消：还原为打开前的人数
    studentCount = openedCount;
    closeCountModal();
  });

  function startRoll(candidates, scope, savedOutcome = null) {
    if (rolling) return;
    rolling = true;
    btn.disabled = true;
    const startTime = Date.now();
    clearTimeout(hideTimer);
    big.setAttribute('aria-hidden', 'false');
    const previewPool = savedOutcome ? candidates : drawRounds.preview(scope, candidates);
    const pick = () => previewPool[Math.floor(Math.random() * previewPool.length)];
    const showCandidate = candidate => {
      result.textContent = bigNum.textContent = candidate.text;
      detail.textContent = candidate.detail;
      bigNum.style.fontSize = `min(${Math.min(34, 50 / Math.max(2, Array.from(candidate.text).length))}vmin, 34vh)`;
    };

    result.classList.remove('done');
    result.classList.add('rolling');
    // 居中超大显示开始滚动
    bigNum.textContent = '??';
    big.classList.remove('done');
    big.classList.add('rolling', 'show');

    const tick = () => {
      const elapsed = Date.now() - startTime;
      if (elapsed >= DURATION) {
        result.classList.remove('rolling');
        big.classList.remove('rolling');
        const outcome = savedOutcome || drawRounds.draw(scope, candidates);
        const final = outcome.candidate;
        showCandidate(final);
        const progress = `第 ${outcome.round} 轮 · ${outcome.remaining ? `剩余 ${outcome.remaining} 人` : '已抽完，下次开始新一轮'}`;
        detail.textContent = [final.detail, progress].filter(Boolean).join(' · ');
        result.classList.add('done');
        big.classList.add('done');
        // 抽完后缩回右下角（保留短暂展示再隐藏）
        hideTimer = setTimeout(() => {
          big.classList.remove('show');
          big.setAttribute('aria-hidden', 'true');
        }, 1400);
        feedback(`抽中：${final.text}${final.detail ? `（${final.detail}）` : ' 号'}；${progress}`, 'done');
        requestId = null;
        rolling = false;
        btn.disabled = classButton.disabled = false;
        return;
      }
      showCandidate(pick());
      const interval = elapsed < 200 ? 50 : elapsed < 800 ? 100 : elapsed < 1400 ? 180 : 280;
      timer = setTimeout(tick, interval);
    };

    tick();
  }

  btn.addEventListener('click', () => requestRoll());

  // 圆圈始终可点击修改人数（?? 状态与已设置状态均可）
  result.classList.add('configured');
  result.title = '点击设置/修改班级人数';

  // 点击抽学号右侧圆圈：仅设置/修改班级人数，确定后不自动抽号
  result.addEventListener('click', () => {
    if (rolling || preparing) return;
    if (selectedClassId) openClassPicker();
    else openCountModal(null);
  });
  result.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); result.click(); }
  });
}

async function loadConfig() {
  const response = await fetch('./api/config', { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`config http ${response.status}`);
  }
  return response.json();
}

const ROOM_CODE_STORAGE_KEY = 'myclass.viewer.roomCode';
const RECOVERY_KEY_STORAGE_KEY = 'myclass.viewerRecoveryKey';
const VIEWER_TAB_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
let viewerTabChannel = null;

function readStoredRoomCode() {
  try {
    return window.sessionStorage.getItem(ROOM_CODE_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

function readStoredRecoveryKey() {
  try {
    return window.sessionStorage.getItem(RECOVERY_KEY_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

function storeRoomCode(code) {
  try {
    // 清除旧版写在 localStorage 里的共享连接码，避免同屏多标签页互相串码
    window.localStorage.removeItem(ROOM_CODE_STORAGE_KEY);
    if (code) {
      window.sessionStorage.setItem(ROOM_CODE_STORAGE_KEY, String(code));
    }
  } catch {
    // 隐私模式等场景下 storage 不可用，忽略即可
  }
}

function clearTabRoomSession() {
  try {
    window.sessionStorage.removeItem(ROOM_CODE_STORAGE_KEY);
    window.sessionStorage.removeItem(RECOVERY_KEY_STORAGE_KEY);
  } catch {
    // 忽略
  }
}

function setupViewerTabChannel() {
  if (viewerTabChannel || typeof window.BroadcastChannel !== 'function') return;
  try {
    viewerTabChannel = new window.BroadcastChannel('myclass.viewer.tabs');
    viewerTabChannel.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || msg.from === VIEWER_TAB_ID) return;
      if (msg.type === 'probe' && viewerJoinedThisPage) {
        const myCode = state.roomCode || readStoredRoomCode();
        const myKey = readStoredRecoveryKey();
        if ((msg.code && myCode && String(msg.code) === String(myCode)) ||
            (msg.recoveryKey && myKey && msg.recoveryKey === myKey)) {
          viewerTabChannel.postMessage({
            type: 'claimed',
            from: VIEWER_TAB_ID,
            to: msg.from,
            code: myCode,
            recoveryKey: myKey
          });
        }
      }
    });
  } catch {
    viewerTabChannel = null;
  }
}

/** 检测当前标签页是否是从已打开的大屏页“复制标签页”而来（浏览器会克隆 sessionStorage） */
function detectClaimedByAnotherTab(code, recoveryKey) {
  if (!code && !recoveryKey) return Promise.resolve(false);
  setupViewerTabChannel();
  if (!viewerTabChannel) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const done = (claimed) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      viewerTabChannel?.removeEventListener('message', onMsg);
      resolve(claimed);
    };
    const onMsg = (event) => {
      const msg = event.data;
      if (msg?.type === 'claimed' && msg.to === VIEWER_TAB_ID) done(true);
    };
    const timer = setTimeout(() => done(false), 80);
    viewerTabChannel.addEventListener('message', onMsg);
    try {
      viewerTabChannel.postMessage({ type: 'probe', from: VIEWER_TAB_ID, code, recoveryKey });
    } catch {
      done(false);
    }
  });
}

function connectSignaling() {
  clearTimeout(state.reconnectTimer);
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsPath = state.config?.wsPath || '/myclass/ws';
  const socket = new WebSocket(`${protocol}//${window.location.host}${wsPath}`);
  state.socket = socket;
  let lastReceived = Date.now();
  let heartbeat = null;
  let disconnected = false;
  const connectTimeout = setTimeout(() => recover(), 15000);
  const recover = () => {
    clearTimeout(connectTimeout);
    clearInterval(heartbeat);
    if (state.socket !== socket || disconnected) return;
    disconnected = true;
    state.socket = null;
    socket.close();
    cleanupPeerConnection();
    state.teacherConnected = false;
    setConnectionNotice('网络中断，正在恢复课堂，请稍候…');
    const delay = Math.min(5000, 800 * 2 ** state.reconnectAttempts++);
    state.reconnectTimer = setTimeout(connectSignaling, delay);
  };

  socket.addEventListener('open', async () => {
    if (state.socket !== socket) return;
    clearTimeout(connectTimeout);
    state.reconnectAttempts = 0;
    setupViewerTabChannel();
    // 断线重连或本标签页刷新时带回本页的连接码；若检测到是“复制标签页”与已有页面冲突，则清空重申新码。
    let savedCode = readStoredRoomCode();
    let recoveryKey = readStoredRecoveryKey();
    if (!viewerJoinedThisPage && (savedCode || recoveryKey)) {
      const claimed = await detectClaimedByAnotherTab(savedCode, recoveryKey);
      if (state.socket !== socket) return;
      if (claimed) {
        clearTabRoomSession();
        savedCode = null;
        recoveryKey = null;
      }
    }
    sendMessage({ type: 'viewer.join', roomCode: savedCode, recoveryKey, supportsRecovery: true,
      freshPage: !viewerJoinedThisPage });
    setWaitingStatus(savedCode ? '正在恢复课堂...' : '正在创建课堂...');
    heartbeat = setInterval(() => {
      if (state.socket !== socket) { clearInterval(heartbeat); return; }
      if (document.hidden) { lastReceived = Date.now(); return; }
      if (Date.now() - lastReceived > 20000) { recover(); return; }
      sendMessage({ type: 'client.ping', at: Date.now() });
    }, 5000);
  });

  socket.addEventListener('message', (event) => {
    if (state.socket !== socket) return;
    lastReceived = Date.now();
    try {
      handleSignalMessage(JSON.parse(event.data)).catch(error => {
        console.error('课堂消息处理失败', error);
        setConnectionNotice('课堂显示异常，请刷新大屏恢复');
      });
    } catch (error) { console.warn('无效课堂消息', error); }
  });

  socket.addEventListener('close', (event) => {
    // 若被同码连接替换，主动放弃原连接码以申请独立新码，避免两个大屏页互相踢下线
    if (event?.code === 4000) {
      clearTabRoomSession();
      viewerJoinedThisPage = false;
    }
    recover();
  });

  socket.addEventListener('error', () => {
    if (state.socket !== socket) return;
    setWaitingStatus('信令连接异常，请检查网络');
  });
}

function setConnectionNotice(text) {
  let notice = document.getElementById('connectionNotice');
  if (!notice) {
    notice = document.createElement('div');
    notice.id = 'connectionNotice';
    notice.setAttribute('role', 'status');
    notice.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:10000;padding:12px 24px;border-radius:8px;background:#9a3412;color:white;font-size:20px;pointer-events:none';
    document.body.appendChild(notice);
  }
  // 网页课件在顶部中央有自己的“刷新/新窗口/关闭”控制条，提示条让到它下方，
  // 否则手机断线时提示条会把控制条整条盖住，老师无法在大屏上关闭课件。
  notice.style.top = htmlCourseware.active ? '4.2rem' : '12px';
  notice.textContent = text;
  notice.hidden = !text;
}

// 只有手机端会发出的消息类型：收到即说明手机在线
const TEACHER_ACTIVITY_TYPES = new Set([
  'teacher.pointer',
  'courseware.open', 'courseware.navigate', 'courseware.page', 'courseware.close',
  'courseware.video.control', 'courseware.image.viewport', 'courseware.annotation',
  'courseware.original', 'courseware.embedded-video', 'webrtc.offer', 'webrtc.ice-candidate',
  'teacher.orientation', 'teacher.video-fit', 'teacher.stop', 'student.roll',
  'student.selection.set', 'student.selection.get'
]);
async function handleSignalMessage(message) {
  if (Number.isFinite(message.presentationRevision)) state.presentationRevision = message.presentationRevision;
  // 手机端发来的任何一条消息都证明它还连着。
  // 关键场景：手机在直播中打开 PDF 会先发 teacher.stop（停推流）再发 courseware.open，
  // teacher.stop 把 teacherConnected 清成了 false，若不在这里补回来，
  // 大屏会误以为手机已离线，从而冒出「结束投屏」按钮。
  if (TEACHER_ACTIVITY_TYPES.has(message.type)) state.teacherConnected = true;
  switch (message.type) {
    case 'server.pong':
      break;
    case 'courseware.embedded-video':
      (await embeddedVideos).receive(message);
      break;
    case 'annotations.saved':
      break;
    case 'annotations.snapshot':
      restoreFileAnnotations(message);
      break;
    case 'room.snapshot':
      restoreClassroomPresentation(message.presentation);
      setConnectionNotice(message.presentation?.truncated ? '笔迹过多，较早的笔迹未能恢复' : '');
      break;
    case 'room.created':
      viewerJoinedThisPage = true;
      setConnectionNotice('');
      if (message.recoveryKey) {
        try { sessionStorage.setItem('myclass.viewerRecoveryKey', message.recoveryKey); } catch {}
      }
      state.roomCode = message.code;
      storeRoomCode(message.code);
      elements.roomCode.textContent = message.code;
      document.title = `上课投屏平台 · ${message.code}`;
      updateClassroomQr(message.entryKey);
      elements.coursewareConnCode.textContent = message.code;
      setWaitingStatus(message.resumed ? '已恢复原连接码，等待教师连接...' : '等待教师连接...');
      break;
    case 'teacher.online':
      if (state.teacherToken && state.teacherToken !== message.token) resetLessonPresentation();
      elements.endLessonButton.hidden = false;
      boardSync?.report(true);
      reportViewerCoursewareViewport();
      // 手机端重连后要立刻知道黑板是否开着，否则按钮显示会和实际相反
      announceBlackboardState();
      setConnectionNotice('');
      state.teacherConnected = true;
      if (message.username && message.token) {
        // 教师手机端已登录，大屏同步登录态（使用真实 token）
        // 不自动弹出课件列表，保留"打开课件"按钮供教师主动操作
        state.teacherToken = message.token;
        studentRoller?.setTeacher(message.token, !message.supportsStudentSelection);
        state.syncedFromTeacher = true;
        state.directTeach = true;
        elements.directTeachUser.textContent = message.temporary ? '临时使用 · 下课后清除全部资料' : `已登录：${message.username}`;
        elements.directTeachUser.hidden = false;
        elements.directTeachLogout.hidden = false;
      } else {
        studentRoller?.setTeacher(null);
        hideDirectTeachUI();
      }
      updateCoursewareConnectionIndicator();
      setWaitingStatus('教师已连接，等待直播...');
      break;
    case 'lesson.ended':
      resetLessonPresentation();
      state.teacherConnected = false;
      state.teacherToken = null;
      state.syncedFromTeacher = false;
      state.directTeach = false;
      studentRoller?.setTeacher(null);
      hideDirectTeachUI();
      showDirectTeachUI();
      elements.endLessonButton.hidden = true;
      updateClassroomQr(message.entryKey);
      showJoinView();
      setWaitingStatus('已下课，等待下一次连接');
      break;
    case 'student.roll':
      studentRoller?.requestRoll(message.requestId);
      break;
    case 'student.selection.set':
    case 'student.selection.get':
      studentRoller?.receiveSelection(message);
      break;
    case 'teacher.offline':
      setConnectionNotice(htmlCourseware.active
        ? '手机连接中断，网页课件仍可继续使用；正在等待自动重连…'
        : '手机连接中断，等待自动重连…');
      state.teacherConnected = false;
      // 保留已同步的登录态和本地课件操作权限。手机锁屏/没电时，
      // 大屏仍应能切换已授权课件、关闭课件并返回主页；教师恢复后再同步状态。
      if (state.syncedFromTeacher && state.teacherToken) {
        state.directTeach = true;
        elements.directTeachUser.textContent = '已登录（手机暂时断开）';
        elements.directTeachUser.hidden = false;
        elements.directTeachLogout.hidden = false;
      }
      cleanupPeerConnection();
      showDirectTeachUI();
      if (htmlCourseware.active) {
        // 网页课件由大屏自己的服务器提供，不依赖手机推流或信令：
        // 手机锁屏/断线后继续显示，触摸交互和大屏右上角的刷新/关闭都保持可用。
        showHtmlCoursewareStage();
        updateCoursewareConnectionIndicator();
        setWaitingStatus('手机已断开，网页课件仍可继续使用');
      } else if (state.presentationMode === 'courseware') {
        updateCoursewareConnectionIndicator();
        setWaitingStatus('教师设备已断开，可继续翻页查看课件');
      } else {
        showJoinView();
        setWaitingStatus('教师已断开，等待重新连接...');
      }
      break;
    case 'webrtc.offer':
      await handleOffer(message.sdp);
      break;
    case 'webrtc.ice-candidate':
      await addRemoteCandidate(message.candidate);
      break;
    case 'teacher.orientation':
      handleTeacherOrientation(message);
      break;
    case 'teacher.video-fit':
      // 教师在客户端里选的适配方式：不写本机 localStorage，
      // 否则下次换一台笔记本投屏时，大屏会沿用上一台机器的设置。
      setVideoFitMode(message.mode === 'stretch' ? 'stretch' : 'fit', { persist: false });
      break;
    case 'courseware.open':
      state.coursewareFromViewer = false;
      if (isHtmlCoursewareMessage(message)) {
        openHtmlCourseware(message);
        break;
      }
      if (htmlCourseware.active) closeHtmlCourseware('网页课件已关闭');
      if (state.blackboard.active) toggleBlackboard(false);
      openCourseware(message);
      break;
    case 'courseware.html.reload':
      reloadHtmlCourseware();
      break;
    case 'courseware.html.window':
      // 手机端按“新窗口”时，大屏先弹确认框，避免浏览器拦截无手势的弹窗
      if (htmlCourseware.active) showLinkPrompt(htmlCourseware.title, htmlCourseware.url);
      break;
    case 'courseware.navigate':
      if (htmlCourseware.active) break;
      if (state.blackboard.active) toggleBlackboard(false);
      navigateCourseware(message.delta);
      break;
    case 'courseware.page':
      if (htmlCourseware.active) break;
      if (state.blackboard.active) toggleBlackboard(false);
      showCoursewarePage(message.page);
      break;
    case 'courseware.close':
      state.coursewareFromViewer = false;
      if (htmlCourseware.active) closeHtmlCourseware('网页课件已关闭');
      else closeCourseware('课件已结束');
      break;
    case 'courseware.video.control':
      handleCoursewareVideoControl(message);
      break;
    case 'courseware.image.viewport':
      handleCoursewareImageViewport(message);
      break;
    case 'courseware.annotation':
      handleTeacherAnnotation(message);
      break;
    case 'teacher.pointer':
      handleTeacherHoverPointer(message);
      break;
    case 'courseware.original':
      handleCoursewareOriginal(message);
      break;
    case 'blackboard.state':
      applyRemoteBlackboardState(message);
      break;
    case 'board.control':
      boardSync?.receive(message);
      break;
    case 'board.annotation':
      handleBoardAnnotation(message);
      break;
    case 'teacher.stop':
      state.coursewareFromViewer = false;
      // teacher.stop 只表示停止推流，手机端仍然在线，绝不能清 teacherConnected：
      // 手机在直播中打开 PDF 就是先 stop 再 open，清掉会让大屏误判手机离线
      cleanupPeerConnection();
      if (state.presentationMode === 'courseware') {
        closeCourseware('课件已结束');
      } else {
        closeCourseware('直播已停止，等待教师重新开始...');
      }
      break;
    case 'room.expired':
      setWaitingStatus('连接码已过期，正在创建新课堂...');
      break;
    case 'error':
      if (String(message.message).includes('笔记')) alert(message.message);
      setWaitingStatus(message.message || '服务端返回错误');
      break;
    default:
      break;
  }
}

function updateClassroomQr(entryKey) {
  if (!entryKey || !state.roomCode) return;
  elements.classroomEntry.hidden = false;
  elements.classroomQr.src = `./api/classroom-qrcode.svg?code=${encodeURIComponent(state.roomCode)}&entry=${encodeURIComponent(entryKey)}`;
}

function resetLessonPresentation() {
  cleanupPeerConnection();
  closeCourseware('已下课');
  if (state.blackboard.active) toggleBlackboard(false);
  state.blackboard.pages = [{ strokes: [] }];
  state.blackboard.currentPage = 0;
  state.blackboard.activeStrokes.clear();
  clearBlackboardSelection();
  boardSync?.opened();
  elements.coursewareGrid.replaceChildren();
}

async function handleOffer(sdp) {
  // Orientation may arrive before the asynchronously created offer.
  cleanupPeerConnection(false);
  state.pendingRemoteCandidates = [];
  const peerConnection = createPeerConnection();
  if (!peerConnection) return;
  state.peerConnection = peerConnection;

  elements.videoStatus.textContent = '正在建立视频连接...';
  try {
    await peerConnection.setRemoteDescription({
      type: 'offer',
      sdp
    });
    if (state.peerConnection !== peerConnection) return;
    const pendingCandidates = state.pendingRemoteCandidates.splice(0);
    for (const candidate of pendingCandidates) {
      if (state.peerConnection !== peerConnection) return;
      try { await peerConnection.addIceCandidate(candidate); }
      catch (error) { console.warn('add queued ICE candidate failed', error); }
    }
    const answer = await peerConnection.createAnswer();
    if (state.peerConnection !== peerConnection) return;
    await peerConnection.setLocalDescription(answer);
    if (state.peerConnection !== peerConnection) return;
    sendMessage({
      type: 'webrtc.answer',
      sdp: answer.sdp
    });
    elements.videoStatus.textContent = '正在建立视频连接...';
  } catch (error) {
    if (state.peerConnection !== peerConnection) return;
    console.error('handleOffer failed:', error);
    elements.videoStatus.textContent = '建立视频连接失败，请刷新页面重试';
    cleanupPeerConnection();
  }
}

function createPeerConnection() {
  const RTCPC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
  if (!RTCPC) {
    elements.videoStatus.textContent = '浏览器不支持WebRTC，请使用Chrome或Edge最新版';
    return null;
  }

  const config = {
    iceServers: state.config?.rtc?.iceServers || []
  };

  const peerConnection = new RTCPC(config);

  // 教师端推送的媒体轨到达后，浏览器立即切换到全屏视频。
  peerConnection.addEventListener('track', (event) => {
    if (state.peerConnection !== peerConnection) return;
    configureLowLatencyReceiver(event.receiver);

    // 处理 stream：某些浏览器 event.streams 可能为空
    let stream = null;
    if (event.streams && event.streams.length > 0) {
      stream = event.streams[0];
    }
    if (!stream && event.track) {
      stream = elements.remoteVideo.srcObject || new MediaStream();
      if (!stream.getTracks().includes(event.track)) stream.addTrack(event.track);
    }

    if (stream) {
      if (elements.remoteVideo.srcObject !== stream) {
        elements.remoteVideo.srcObject = stream;
      }
      if (event.track?.kind === 'audio') return;
      showVideoView();
      updateVideoPresentation();
      elements.videoStatus.textContent = '';
      // 视频元素初始为 muted，muted autoplay 不受浏览器策略限制，可直接播放
      const playPromise = elements.remoteVideo.play();
      if (playPromise) {
        playPromise.catch(() => {
          if (state.peerConnection !== peerConnection) return;
          // 极少数情况 muted autoplay 也被阻止，等待用户点击恢复
          elements.videoStatus.textContent = '点击画面开始播放';
          const resumeOnClick = () => {
            document.removeEventListener('click', resumeOnClick);
            if (state.peerConnection !== peerConnection || state.presentationMode !== 'video') return;
            elements.remoteVideo.muted = false;
            elements.remoteVideo.play().then(() => {
              elements.videoStatus.textContent = '';
            }).catch(() => {});
            document.removeEventListener('click', resumeOnClick);
          };
          document.addEventListener('click', resumeOnClick);
        });
      }
    } else {
      console.warn('track event received but no stream available');
      elements.videoStatus.textContent = '收到视频信号但无法获取画面流，请刷新页面重试';
    }
  });

  peerConnection.addEventListener('icecandidate', (event) => {
    if (state.peerConnection !== peerConnection) return;
    if (event.candidate) {
      sendMessage({
        type: 'webrtc.ice-candidate',
        candidate: event.candidate.toJSON()
      });
    }
  });

  // ICE 连接状态 — 提供诊断信息
  peerConnection.addEventListener('iceconnectionstatechange', () => {
    if (state.peerConnection !== peerConnection) return;
    const iceState = peerConnection.iceConnectionState;
    if (iceState === 'checking') {
      elements.videoStatus.textContent = '正在建立视频连接...';
    } else if (iceState === 'connected' || iceState === 'completed') {
      elements.videoStatus.textContent = '';
    } else if (iceState === 'failed') {
      elements.videoStatus.textContent = '视频连接失败，请在手机上重新开启直播';
    } else if (iceState === 'disconnected') {
      elements.videoStatus.textContent = '视频连接中断，等待恢复...';
    }
  });

  // 整体连接状态
  peerConnection.addEventListener('connectionstatechange', () => {
    if (state.peerConnection !== peerConnection) return;
    const status = peerConnection.connectionState;
    if (status === 'connected') {
      state.teacherConnected = true;
      updateCoursewareConnectionIndicator();
      elements.videoStatus.textContent = '';
      console.log('[WebRTC] 连接已建立，正在检测直连/中继模式...');
      startRelayBadgeCheck();
    } else if (status === 'failed') {
      stopRelayBadgeCheck();
      elements.videoStatus.textContent = '视频连接失败，请在手机上重新开启直播';
    } else if (status === 'disconnected') {
      stopRelayBadgeCheck();
      elements.videoStatus.textContent = '视频连接已断开，等待教师重新开始...';
    }
  });

  return peerConnection;
}

function configureLowLatencyReceiver(receiver) {
  if (!receiver) {
    return;
  }
  try {
    if ('playoutDelayHint' in receiver) {
      receiver.playoutDelayHint = 0;
    }
  } catch (error) {
    console.debug('low latency receiver setup skipped', error);
  }
}

async function addRemoteCandidate(candidate) {
  if (!candidate) return;
  if (!state.peerConnection || !state.peerConnection.remoteDescription) {
    state.pendingRemoteCandidates.push(candidate);
    return;
  }
  try {
    await state.peerConnection.addIceCandidate(candidate);
  } catch (error) {
    console.warn('addIceCandidate failed', error);
  }
}

// ---- 中继模式提示 ----
// 通过 getStats 检测当前选中的 ICE 候选对是否经过 TURN 中继（relay）
async function updateRelayBadge() {
  const pc = state.peerConnection;
  if (!pc) {
    return;
  }
  if (pc.connectionState !== 'connected') {
    if (elements.relayBadge) {
      elements.relayBadge.hidden = true;
    }
    return;
  }
  try {
    const stats = await pc.getStats();
    let relay = false;
    stats.forEach((report) => {
      if (report.type !== 'candidate-pair') {
        return;
      }
      // 只统计已成功的候选对（部分实现可能没有 state 字段，兜底处理）
      if (report.state && report.state !== 'succeeded') {
        return;
      }
      const local = report.localCandidateId ? stats.get(report.localCandidateId) : null;
      const remote = report.remoteCandidateId ? stats.get(report.remoteCandidateId) : null;
      if (
        (local && local.candidateType === 'relay') ||
        (remote && remote.candidateType === 'relay')
      ) {
        relay = true;
      }
    });
    if (elements.relayBadge) {
      elements.relayBadge.hidden = !relay;
    }

    // 控制台输出：直连 / 中继，仅在模式变化时打印一次，避免刷屏
    const mode = relay ? '中继模式' : '直连模式';
    if (state.lastRelayMode !== mode) {
      state.lastRelayMode = mode;
      console.log(`[WebRTC] 连接模式：${mode}`);
    }
  } catch (error) {
    // 连接关闭瞬间 getStats 可能抛错，忽略即可
  }
}

function startRelayBadgeCheck() {
  stopRelayBadgeCheck();
  updateRelayBadge();
  state.relayCheckTimer = setInterval(updateRelayBadge, 3000);
}

function stopRelayBadgeCheck() {
  if (state.relayCheckTimer) {
    clearInterval(state.relayCheckTimer);
    state.relayCheckTimer = null;
  }
  if (elements.relayBadge) {
    elements.relayBadge.hidden = true;
  }
}

function cleanupPeerConnection(resetPresentation = true) {
  stopRelayBadgeCheck();
  if (state.peerConnection) {
    const previous = state.peerConnection;
    state.peerConnection = null;
    previous.close();
  }
  state.pendingRemoteCandidates = [];
  elements.remoteVideo.srcObject = null;
  resetLockedVideoPan();
  if (resetPresentation) state.framePresentation = {
    frameLocked: false,
    screenSharing: false,
    lockedFrameZoomRatio: 1,
    cropX: 0,
    cropY: 0,
    cropWidth: 1,
    cropHeight: 1
  };
  updateVideoPresentation();
}

function isHtmlCoursewareMessage(message) {
  if (!message) return false;
  if (message.kind === 'html') return true;
  return /\.html?(\?|$)/i.test(String(message.url || message.htmlUrl || ''));
}

/** 把网页课件舞台重新显示出来（重复 open、大屏断线恢复时也保证可见） */
function showHtmlCoursewareStage() {
  if (!htmlCourseware.active) return;
  elements.htmlCourseware.hidden = false;
  elements.htmlCoursewareBar.hidden = false;
  document.body.classList.add('is-streaming');
  elements.joinView.hidden = true;
  elements.videoView.hidden = false;
  elements.videoStatus.hidden = true;
  elements.annotationCanvas.hidden = false;
  elements.annotationToolbar.hidden = false;
  elements.panToolButton.hidden = false;
  const notice = document.getElementById('connectionNotice');
  if (notice) notice.style.top = '4.2rem';
  updateHtmlCoursewareInteraction();
}

/** 网页课件盖在现有画面之上：不销毁下面的课件/摄像头，关闭即恢复 */
function openHtmlCourseware(message) {
  const url = typeof message?.htmlUrl === 'string' && message.htmlUrl
    ? message.htmlUrl
    : (typeof message?.url === 'string' ? message.url : '');
  if (!url) return;
  const title = typeof message.title === 'string' ? message.title : (htmlCourseware.title || '网页课件');
  if (!htmlCourseware.active) {
    htmlCourseware.previous = {
      wasCourseware: state.presentationMode === 'courseware',
      joinHidden: elements.joinView.hidden,
      videoHidden: elements.videoView.hidden,
      toolbarHidden: elements.annotationToolbar.hidden,
      panHidden: elements.panToolButton.hidden,
      tool: state.annotations.tool
    };
    htmlCourseware.active = true;
    htmlCourseware.url = url;
    htmlCourseware.title = title;
    elements.htmlCoursewareTitle.textContent = title;
    elements.htmlCoursewareFrame.src = url;
    // 默认交给网页交互；老师点画笔/颜色时才由标注画布接管触摸
    setAnnotationTool('pan');
  } else {
    // 重复收到 open（手机重连、大屏重连后的快照）不能只更新标题：
    // 舞台可能已被其他流程收起，必须重新显示，否则大屏会停在首页。
    htmlCourseware.title = title;
    elements.htmlCoursewareTitle.textContent = title;
    if (htmlCourseware.url !== url) {
      htmlCourseware.url = url;
      elements.htmlCoursewareFrame.src = url;
    }
  }
  showHtmlCoursewareStage();
  drawAnnotations();
}

/** 只收起网页课件覆盖层：不改动下层视图，也不触发“结束投屏” */
function hideHtmlCoursewareOverlay() {
  if (!htmlCourseware.active) return false;
  htmlCourseware.active = false;
  htmlCourseware.url = '';
  htmlCourseware.previous = null;
  elements.htmlCourseware.hidden = true;
  elements.htmlCoursewareBar.hidden = true;
  elements.htmlCoursewareFrame.src = 'about:blank';
  elements.annotationCanvas.style.pointerEvents = '';
  // 提示条回到首页的默认位置，避免关闭网页课件后仍悬在页面中间
  const notice = document.getElementById('connectionNotice');
  if (notice) notice.style.top = '12px';
  return true;
}

function closeHtmlCourseware(statusText = '网页课件已关闭') {
  if (!htmlCourseware.active) return;
  const previous = htmlCourseware.previous || {};
  hideHtmlCoursewareOverlay();
  if (previous.wasCourseware) {
    // 回到打开前的课件：页码、缩放、笔迹都保持原样
    elements.videoView.hidden = false;
    elements.joinView.hidden = true;
    document.body.classList.add('is-streaming');
    elements.annotationToolbar.hidden = false;
    elements.panToolButton.hidden = !!previous.panHidden;
    setAnnotationTool(previous.tool === 'eraser' ? 'eraser' : 'pen');
    drawAnnotations();
    updateAnnotationButtons();
  } else {
    elements.panToolButton.hidden = true;
    closeCourseware(statusText);
  }
}

function reloadHtmlCourseware() {
  if (!htmlCourseware.active || !htmlCourseware.url) return;
  try {
    const url = new URL(htmlCourseware.url, location.href);
    url.searchParams.set('_reload', String(Date.now()));
    elements.htmlCoursewareFrame.src = url.href;
  } catch {
    elements.htmlCoursewareFrame.src = htmlCourseware.url;
  }
}

/** 部分互动课件在 iframe 里受限，可放到独立浏览器窗口打开 */
function openHtmlCoursewareWindow() {
  if (!htmlCourseware.active || !htmlCourseware.url) return;
  const opened = window.open(htmlCourseware.url, `myclass-html-${Date.now()}`, 'popup=yes,width=1280,height=860');
  if (!opened) {
    setConnectionNotice('浏览器拦截了新窗口：请允许弹窗后，再点大屏右上角的“新窗口打开”');
    return;
  }
  setConnectionNotice('网页课件已在新窗口打开，关闭该窗口即可回到大屏');
  setTimeout(() => setConnectionNotice(''), 5000);
}

/** 指针工具 = 触摸交给网页；画笔/板擦 = 标注画布接管触摸 */
function updateHtmlCoursewareInteraction() {
  if (!htmlCourseware.active) {
    elements.annotationCanvas.style.pointerEvents = '';
    return;
  }
  elements.annotationCanvas.style.pointerEvents = state.annotations.tool === 'pan' ? 'none' : 'auto';
}

function openCourseware(message) {
  clearTeacherHoverPointer();
  elements.videoStatus.classList.remove('courseware-error');
  displayedFileUrl = message.url;
  coursewareLinkControls.then(links => links.clear());
  const url = typeof message.url === 'string' ? message.url : '';
  if (!url) {
    return;
  }

  // 链接类型课件：弹窗提示用户在大屏端打开
  const linkUrl = typeof message.linkUrl === 'string' ? message.linkUrl : '';
  if (linkUrl) {
    showLinkPrompt(message.title || '课件', linkUrl);
    return;
  }

  setAnnotationTool('pen');
  state.pendingTeacherViewport = null;
  destroyCoursewareDocument(state.courseware);
  state.courseware = null;
  cleanupPeerConnection();
  resetAnnotations();

  // 视频文件：直接播放
  const isVideo = /\.(mp4|mov|m4v|avi|webm|mkv|3gp)(\?|$)/i.test(url);
  // 图片文件：原图渲染
  const isImage = /\.(jpe?g|png|gif|webp|bmp)(\?|$)/i.test(url);
  // ZIP 文件：不尝试渲染，仅提供下载
  const isZip = /\.zip(\?|$)/i.test(url);

  if (isVideo) {
    cleanupPeerConnection();
    resetAnnotations();
    showCoursewareViewForVideo({
      url,
      title: typeof message.title === 'string' ? message.title : '视频'
    });
    return;
  }

  // 图片文件：直接渲染原图（不走 PDF 转换），保证清晰度
  if (isImage) {
    cleanupPeerConnection();
    resetAnnotations();
    showCoursewareViewForImage({
      url,
      title: typeof message.title === 'string' ? message.title : '图片',
      fitMode: message.fitMode === 'fit-width' ? 'fit-width' : 'fit-contain'
    });
    return;
  }

  state.courseware = {
    url,
    title: typeof message.title === 'string' ? message.title : '课件',
    page: normalizePageNumber(message.page),
    screen: normalizePageNumber(message.screen),
    screenCount: 1,
    offsetX: 0,
    offsetY: 0,
    maxOffsetX: 0,
    maxOffsetY: 0,
    scale: 1,
    pageStepY: 0,
    fitMode: 'fit-page',
    // 渲染完成后才有真实尺寸；在此之前 pdf 不参与视口变换，避免用占位尺寸算错变换
    cssWidth: 0,
    cssHeight: 0,
    pageCount: isZip ? 0 : 0,
    pdfDocument: null,
    loadingTask: null,
    renderTask: null,
    renderGeneration: 0,
    displayedPage: 0,
    renderCache: new Map(),
    renderCacheBytes: 0,
    renderCacheKey: '',
    prefetchTask: null,
    prefetchGeneration: 0,
    prefetching: false
  };
  // 从消息中读取原始文件下载地址（服务端已注入）
  // ZIP 文件：直接用 url 作为下载链接
  if (isZip) {
    state.downloadOriginalUrl = url;
  } else if (typeof message.originalUrl === 'string' && message.originalUrl) {
    state.downloadOriginalUrl = message.originalUrl;
    state.courseware.downloadOriginalUrl = message.originalUrl;
  }
  if (isZip) {
    cleanupPeerConnection();
    resetAnnotations();
    showCoursewareViewForZip(state.courseware);
  } else {
    // 先切到课件画面（隐藏 video，显示 canvas）
    showCoursewareView();
    const courseware = state.courseware;
    loadCoursewareDocument(courseware).catch(error => {
      if (state.courseware === courseware) {
        showCoursewareError('课件加载失败，请检查网络后刷新重试');
        console.warn('课件加载失败', error);
      }
    });
  }
}

let displayedFileUrl = null;
// 网页课件（老师上传的 HTML）：只做覆盖层，不销毁下面的课件/摄像头，关闭即恢复。
// 批注用独立页码（-1），避免和下面的 PDF 页笔迹混在一起。
const HTML_ANNOTATION_PAGE = -1;
const htmlCourseware = { active: false, url: '', title: '', previous: null, tool: 'pen' };
function sameFileUrl(a, b) {
  if (!a || !b) return false;
  try { return new URL(a, location.href).href === new URL(b, location.href).href; } catch { return false; }
}
function setAnnotationOverlayImages(list) {
  const entries = Array.isArray(list) ? list : [];
  state.annotations.images = entries.map((raw) => {
    const img = {
      id: raw.id || '',
      page: Number(raw.page) || 1,
      x: Number(raw.x) || 0,
      y: Number(raw.y) || 0,
      w: Number(raw.w) || 0.4,
      h: Number(raw.h) || 0.4,
      url: raw.url || ''
    };
    if (img.url && !state.annotations.imageCache.has(img.url)) {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => {
        state.annotations.imageCache.set(img.url, el);
        scheduleAnnotationRedraw();
      };
      el.src = img.url;
    }
    return img;
  });
}

function restoreFileAnnotations(snapshot) {
  if (!sameFileUrl(displayedFileUrl, snapshot.url)) return;
  state.annotations.cleared = snapshot.cleared || {};
  setAnnotationOverlayImages(snapshot.images || []);
  state.annotations.strokes = [...(snapshot.strokes || []), ...(snapshot.active || [])].map(s => ({
    ...s, points: normalizeAnnotationPoints(s.points), color: s.isEraser ? '#000' : (s.color || '#ff4d6d'),
    width: Number(s.width) || 4, page: Number(s.page) || 1
  }));
  state.annotations.activeStrokes.clear();
  scheduleAnnotationRedraw();
  updateAnnotationButtons();
}
function restoreClassroomPresentation(snapshot) {
  if (!snapshot?.open) {
    hideHtmlCoursewareOverlay();
    if (state.presentationMode === 'courseware') {
      state.coursewareFromViewer = false;
      closeCourseware();
    }
    return;
  }
  const openMessage = snapshot.open;
  const htmlOpen = isHtmlCoursewareMessage(openMessage);
  const sameImage = sameFileUrl(displayedFileUrl, openMessage.url) && !elements.imagePlayerOverlay.hidden;
  if (htmlOpen) {
    // 网页课件由沙箱 iframe 承载：大屏刷新/重连后恢复时不能交给 PDF 加载器
    openHtmlCourseware(openMessage);
  } else if (htmlCourseware.active) {
    hideHtmlCoursewareOverlay();
  }
  // A repeated snapshot replaces the state; it must never append duplicate strokes.
  if (!htmlOpen) {
    if (state.courseware?.url === openMessage.url && state.courseware.pdfDocument) {
      showCoursewarePage(openMessage.page);
    } else if (!sameImage) {
      openCourseware(openMessage);
    }
  }
  const strokeFromSnapshot = s => ({
    ...s, pointerId: s.key, points: normalizeAnnotationPoints(s.points),
    color: s.isEraser ? '#000' : (s.color || '#ff4d6d'),
    width: Number(s.width) || 4, page: Number(s.page) || 1
  });
  state.annotations.cleared = snapshot.cleared || {};
  state.annotations.strokes = (snapshot.strokes || []).map(strokeFromSnapshot);
  state.annotations.activeStrokes.clear();
  for (const s of snapshot.active || []) {
    // Local pointer gestures cannot survive a page reload; preserve their partial ink.
    if (String(s.key).startsWith('teacher:')) {
      state.annotations.activeStrokes.set(s.key, strokeFromSnapshot(s));
    } else {
      state.annotations.strokes.push(strokeFromSnapshot(s));
    }
  }
  if (snapshot.viewport && !sameImage && !htmlOpen) handleCoursewareImageViewport(snapshot.viewport);
  scheduleAnnotationRedraw();
  updateAnnotationButtons();
}

function showCoursewareViewForZip(courseware) {
  coursewareLinkControls.then(links => links.clear());
  state.presentationMode = 'courseware';
  state.downloadOriginalUrl = courseware.url;
  showDownloadButtonIfAvailable();
  elements.remoteVideo.hidden = true;
  elements.imagePlayerOverlay.hidden = true;
  elements.coursewareCanvas.hidden = true;
  elements.videoView.dataset.orientation = 'landscape';
  elements.videoView.dataset.lockedZoomed = 'false';
  document.body.classList.add('is-streaming');
  elements.joinView.hidden = true;
  elements.videoView.hidden = false;
  elements.panToolButton.hidden = true;
  elements.prevPageButton.hidden = true;
  elements.nextPageButton.hidden = true;
  elements.videoStatus.hidden = false;
  elements.videoStatus.textContent = `${courseware.title}（压缩包，请下载后查看）`;
  elements.annotationCanvas.hidden = true;
  elements.annotationToolbar.hidden = true;
  updateCoursewareConnectionIndicator();
}

// ---- 图片投屏 ----

function showCoursewareViewForImage(info) {
  elements.blackboardToggleButton.hidden = false;
  coursewareLinkControls.then(links => links.clear());
  state.presentationMode = 'courseware';
  document.body.classList.add('is-streaming');
  elements.joinView.hidden = true;
  // 图片课件与 PDF 课件共用 videoView 展示框架：图片作为内容层显示，
  // 保留标注画布与底部画笔工具栏，便于教师在图片上圈画讲解。
  elements.videoView.hidden = false;
  elements.videoView.dataset.orientation = 'landscape';
  elements.videoView.dataset.lockedZoomed = 'false';
  elements.remoteVideo.hidden = true;
  elements.coursewareCanvas.hidden = true;
  elements.annotationCanvas.hidden = false;
  elements.annotationToolbar.hidden = false;
  elements.videoStatus.hidden = true;
  elements.videoPlayerOverlay.hidden = true;
  // 图片缩放/平移：手机端可控制，大屏端切到手型工具也能拖动（滚轮缩放、双击复位）
  elements.panToolButton.hidden = false;
  elements.prevPageButton.hidden = true;
  elements.nextPageButton.hidden = true;
  if ((state.teacherToken || state.downloadOriginalUrl) && elements.coursewareDropdown) elements.coursewareDropdown.hidden = false;

  // 打开新图片时复位缩放/平移，并裁剪溢出部分（避免沿用上一张的视口）
  elements.imagePlayerOverlay.style.overflow = 'hidden';
  resetImageViewState();
  setImageViewFitMode(info.fitMode === 'fit-width' ? 'fit-width' : 'fit-contain');
  elements.coursewareImage.style.width = '';
  elements.coursewareImage.style.height = '';
  elements.coursewareImage.style.transform = '';
  elements.coursewareImage.style.transformOrigin = '';
  elements.coursewareImage.onload = () => {
    if (state.pendingTeacherViewport) {
      handleCoursewareImageViewport(state.pendingTeacherViewport);
    } else if (state.imageView.fitMode === 'fit-width') {
      state.imageView.centerY = imageViewResetCenterY();
    }
    resizeAnnotationCanvas();
    applyCoursewareImageViewTransform();
  };
  elements.coursewareImage.src = info.url;
  elements.coursewareImage.alt = info.title || '图片';
  elements.imagePlayerOverlay.hidden = false;
  resizeAnnotationCanvas();
  updateCoursewareConnectionIndicator();
}

// ---- 视频课件播放器 ----

// 浏览器对“无用户手势的有声自动播放”有拦截策略（带 room 参数自动进入的大屏页面
// 常常没有任何点击），直接 play() 会被拒绝。此时先以静音启动拿到播放许可；
// 但取消静音必须等真实用户手势，否则浏览器会撤销播放许可、把视频直接暂停
// （表现为：大屏刚播起来就停，手机端显示“大屏已暂停”）。
function showVideoPlayerError(detail) {
  console.error('[Video] ' + detail);
  const el = elements.videoPlayerError;
  if (el) {
    el.textContent = detail;
    el.hidden = false;
  }
}

function hideVideoPlayerError() {
  if (elements.videoPlayerError) elements.videoPlayerError.hidden = true;
}

function syncVideoMuteButton() {
  elements.videoMuteBtn.textContent = elements.coursewareVideo.muted ? '🔇' : '🔊';
}

function showVideoHint(text) {
  const el = elements.videoHint;
  if (!el) return;
  el.textContent = text;
  el.hidden = !text;
}

function hasPageUserActivation() {
  return !!(navigator.userActivation && navigator.userActivation.hasBeenActive);
}

function restoreAutoplayAudio() {
  const v = elements.coursewareVideo;
  if (!state.videoPlayer.autoplayMuted) return;
  if (state.videoPlayer.userMuted) return;
  if (!state.videoPlayer.userActivated && !hasPageUserActivation()) return;
  v.muted = false;
  state.videoPlayer.autoplayMuted = false;
  showVideoHint('');
  syncVideoMuteButton();
}

// 等老师在大屏上点一次（点画面/按键/拖音量都算手势），再恢复声音
function bindGestureForAudio() {
  if (state.videoPlayer.gestureBound) return;
  state.videoPlayer.gestureBound = true;
  const onGesture = () => {
    state.videoPlayer.userActivated = true;
    restoreAutoplayAudio();
    document.removeEventListener('pointerdown', onGesture, true);
    document.removeEventListener('keydown', onGesture, true);
    document.removeEventListener('touchstart', onGesture, true);
  };
  document.addEventListener('pointerdown', onGesture, true);
  document.addEventListener('keydown', onGesture, true);
  document.addEventListener('touchstart', onGesture, true);
}

function startCoursewareVideo() {
  const v = elements.coursewareVideo;
  if (!v.paused && !v.ended) return;
  const p = v.play();
  if (!p) return;
  p.then(() => {
    // 有声播放成功：若之前因策略静音过且现在已有手势，则恢复声音
    restoreAutoplayAudio();
  }).catch(() => {
    // 无用户手势被拒绝：先静音拿到播放许可，声音留到手势之后再恢复
    v.muted = true;
    state.videoPlayer.autoplayMuted = true;
    syncVideoMuteButton();
    const retry = v.play();
    if (retry) {
      retry.then(() => {
        showVideoHint('已静音播放，点击画面即可开启声音');
        bindGestureForAudio();
        restoreAutoplayAudio();
      }).catch(() => {
        // 静音后仍无法播放：多半不是自动播放策略，而是视频格式/编码不被支持
        // 或视频源无法访问（404/服务器未就绪），直接在屏幕上提示原因
        showVideoPlayerError('无法开始播放：视频格式不被浏览器支持，或视频文件无法访问。\n建议将手机拍摄的视频转成 H.264 MP4（1080P/720P）后重新上传。');
      });
    }
  });
}

function showCoursewareViewForVideo(info) {
  state.presentationMode = 'courseware';
  state.videoPlayer.active = true;
  document.body.classList.add('is-streaming');
  elements.joinView.hidden = true;
  elements.videoView.hidden = true;
  elements.imagePlayerOverlay.hidden = true;
  elements.remoteVideo.hidden = true;
  elements.coursewareCanvas.hidden = true;
  elements.annotationCanvas.hidden = true;
  elements.annotationToolbar.hidden = true;
  elements.panToolButton.hidden = true;
  elements.prevPageButton.hidden = true;
  elements.nextPageButton.hidden = true;
  if ((state.teacherToken || state.downloadOriginalUrl) && elements.coursewareDropdown) elements.coursewareDropdown.hidden = false;

  // 先绑定事件（内部会 cloneNode 替换元素），再设置 src 避免被 cloneNode(false) 丢弃
  hideVideoPlayerError();
  bindVideoEvents();

  const video = elements.coursewareVideo;
  video.src = info.url;
  video.volume = elements.videoVolumeSlider.value / 100;
  video.currentTime = 0;
  // 沿用老师上次的静音选择；是否因策略静音需要重新判定
  video.muted = state.videoPlayer.userMuted;
  state.videoPlayer.autoplayMuted = false;
  showVideoHint('');
  syncVideoMuteButton();

  elements.videoPlayerOverlay.hidden = false;
  elements.videoPlayPause.textContent = '⏸';
  elements.videoTime.textContent = '0:00 / 0:00';
  elements.videoProgressFill.style.width = '0%';
  elements.videoProgressThumb.style.left = '0%';

  startCoursewareVideo();
  updateCoursewareConnectionIndicator();
}

function bindVideoEvents() {
  const video = elements.coursewareVideo;

  // 移除旧事件（避免重复绑定）
  const newVideo = video.cloneNode(false);
  video.parentNode.replaceChild(newVideo, video);
  elements.coursewareVideo = newVideo;

  const v = elements.coursewareVideo;

  v.addEventListener('timeupdate', () => {
    if (!state.videoPlayer.scrubbing && v.duration) {
      const pct = (v.currentTime / v.duration) * 100;
      elements.videoProgressFill.style.width = pct + '%';
      elements.videoProgressThumb.style.left = pct + '%';
      elements.videoTime.textContent = formatTime(v.currentTime) + ' / ' + formatTime(v.duration);
    }
    reportVideoState();
  });

  v.addEventListener('loadedmetadata', () => {
    elements.videoTime.textContent = '0:00 / ' + formatTime(v.duration);
    reportVideoState(true);
  });

  v.addEventListener('play', () => {
    elements.videoPlayPause.textContent = '⏸';
    reportVideoState(true);
  });

  v.addEventListener('pause', () => {
    elements.videoPlayPause.textContent = '▶';
    reportVideoState(true);
  });

  v.addEventListener('ended', () => {
    elements.videoPlayPause.textContent = '↺';
    reportVideoState(true);
  });

  v.addEventListener('seeked', () => {
    reportVideoState(true);
  });

  // 加载/解码错误必须上屏提示，避免“点了播放没反应”却找不到原因
  v.addEventListener('error', () => {
    const err = v.error;
    let detail;
    if (!err) {
      detail = '视频加载失败。';
    } else if (err.code === MediaError.MEDIA_ERR_DECODE) {
      detail = '视频解码失败：浏览器不支持该视频的编码格式（手机拍摄的 HEVC/H.265 常见）。\n请转成 H.264 MP4 后重新上传。';
    } else if (err.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
      detail = '视频格式或编码不被浏览器支持。\n请转成 H.264 MP4 后重新上传。';
    } else if (err.code === MediaError.MEDIA_ERR_NETWORK) {
      detail = '网络错误：视频加载中断，请确认视频文件仍可访问。';
    } else {
      detail = '视频加载失败（错误码 ' + err.code + '）。';
    }
    showVideoPlayerError(detail);
    reportVideoState(true);
  });
  v.addEventListener('canplay', hideVideoPlayerError);
  v.addEventListener('playing', hideVideoPlayerError);

  // 音量/静音变化（本地滑块、静音按钮或手机遥控）统一节流上报给手机端
  v.addEventListener('volumechange', () => reportVideoState());

  v.addEventListener('click', () => {
    if (v.paused) {
      if (v.ended) { v.currentTime = 0; }
      startCoursewareVideo();
    } else {
      v.pause();
    }
  });

  // 控制栏自动隐藏
  v.addEventListener('mousemove', resetVideoIdleTimer);
  v.addEventListener('touchstart', resetVideoIdleTimer);
  elements.videoControls.addEventListener('mousemove', (e) => { e.stopPropagation(); resetVideoIdleTimer(); });
  elements.videoControls.addEventListener('touchstart', (e) => { e.stopPropagation(); resetVideoIdleTimer(); });
  resetVideoIdleTimer();
}

function resetVideoIdleTimer() {
  elements.videoPlayerOverlay.classList.remove('idle');
  if (state.videoPlayer.idleTimer) clearTimeout(state.videoPlayer.idleTimer);
  state.videoPlayer.idleTimer = setTimeout(() => {
    if (!elements.coursewareVideo.paused) {
      elements.videoPlayerOverlay.classList.add('idle');
    }
  }, 3000);
}

function formatTime(seconds) {
  if (isNaN(seconds) || !isFinite(seconds)) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return m + ':' + (s < 10 ? '0' : '') + s;
}

function closeVideoPlayer() {
  const v = elements.coursewareVideo;
  v.pause();
  v.src = '';
  v.removeAttribute('src');
  state.videoPlayer.active = false;
  if (state.videoPlayer.idleTimer) clearTimeout(state.videoPlayer.idleTimer);
  elements.videoPlayerOverlay.hidden = true;
  elements.videoPlayerOverlay.classList.remove('idle');
  hideVideoPlayerError();
  showVideoHint('');
  state.videoPlayer.autoplayMuted = false;
  closeCourseware('视频播放已结束');
}

// ---- 手机端远程控制（视频播放 / 图片视口） ----

function reportVideoState(force = false) {
  if (!state.videoPlayer.active) return;
  const v = elements.coursewareVideo;
  const now = Date.now();
  if (!force && now - (state.videoPlayer.lastReportAt || 0) < 500) return;
  state.videoPlayer.lastReportAt = now;
  sendMessage({
    type: 'courseware.video.state',
    playing: !v.paused && !v.ended,
    position: Number.isFinite(v.currentTime) ? v.currentTime : 0,
    duration: Number.isFinite(v.duration) ? v.duration : 0,
    muted: v.muted,
    volume: Number.isFinite(v.volume) ? Math.round(v.volume * 100) : 100
  });
}

function handleCoursewareVideoControl(message) {
  if (!state.videoPlayer.active) return;
  const v = elements.coursewareVideo;
  const action = typeof message.action === 'string' ? message.action : '';
  if (action === 'play' || action === 'toggle') {
    if (v.paused) {
      if (v.ended) v.currentTime = 0;
      startCoursewareVideo();
    } else if (action === 'toggle') {
      v.pause();
    }
  } else if (action === 'pause') {
    v.pause();
  } else if (action === 'seek') {
    const position = Number(message.position);
    if (!Number.isFinite(position) || !Number.isFinite(v.duration) || v.duration <= 0) return;
    v.currentTime = Math.max(0, Math.min(v.duration, position));
  } else if (action === 'volume') {
    const volume = Number(message.volume);
    if (!Number.isFinite(volume)) return;
    setVideoVolume(Math.max(0, Math.min(100, volume)));
  } else if (action === 'mute') {
    setVideoMuted(!!message.muted);
  }
  reportVideoState(true);
}

/**
 * 从手机端设置大屏音量（0~100）。
 * 调到 0 表示静音；调到 >0 表示“要声音”，即使曾被浏览器自动播放策略强制静音，
 * 也会尽力恢复出声；若浏览器仍拒绝（无用户手势），会自动回落到静音继续播放，不中断画面。
 */
function setVideoVolume(pct) {
  const v = elements.coursewareVideo;
  state.videoPlayer.userActivated = true;
  if (pct > 0) state.videoPlayer.lastVolumePct = pct;
  if (pct <= 0) {
    // 音量归零视为用户主动静音
    v.muted = true;
    state.videoPlayer.userMuted = true;
    state.videoPlayer.autoplayMuted = false;
    showVideoHint('');
  } else {
    v.volume = pct / 100;
    state.videoPlayer.userMuted = false;
    if (elements.videoVolumeSlider && Math.abs(Number(elements.videoVolumeSlider.value) - pct) > 1) {
      elements.videoVolumeSlider.value = String(pct);
    }
    requestSound();
  }
  syncVideoMuteButton();
}

/** 从手机端切换静音。muted=true 静音；false 表示要声音（尽力恢复，见 requestSound）。 */
function setVideoMuted(muted) {
  const v = elements.coursewareVideo;
  state.videoPlayer.userActivated = true;
  if (muted) {
    // 记住当前音量，之后“取消静音”能恢复
    if (v.volume > 0) state.videoPlayer.lastVolumePct = Math.round(v.volume * 100);
    v.muted = true;
    state.videoPlayer.userMuted = true;
    state.videoPlayer.autoplayMuted = false;
    showVideoHint('');
  } else {
    state.videoPlayer.userMuted = false;
    if (v.volume <= 0) {
      const restorePct = state.videoPlayer.lastVolumePct > 0 ? state.videoPlayer.lastVolumePct : 100;
      v.volume = restorePct / 100;
      if (elements.videoVolumeSlider) elements.videoVolumeSlider.value = String(restorePct);
    }
    requestSound();
  }
  syncVideoMuteButton();
}

/**
 * 尽力开启声音：先解除静音，若视频因此被暂停（浏览器无用户手势时常见），
 * 立即重新走 startCoursewareVideo —— 它有声失败会自动回落到静音续播，保证不黑屏。
 */
function requestSound() {
  const v = elements.coursewareVideo;
  v.muted = false;
  state.videoPlayer.autoplayMuted = false;
  showVideoHint('');
  if (v.paused && !v.ended) {
    startCoursewareVideo();
  } else if (v.ended) {
    v.currentTime = 0;
    startCoursewareVideo();
  }
  // 个别浏览器在解除静音后一小段时间才把无手势的有声播放暂停，这里复查一次并救回
  setTimeout(() => {
    if (!v.muted && v.paused && !v.ended && state.videoPlayer.active) {
      startCoursewareVideo();
    }
  }, 300);
}

// 手机端上报的是归一化视口（缩放倍数 + 视口中心在图片中的相对位置 + 旋转角度），
// 大屏端按自身显示尺寸换算成本地像素变换，保证两端看到的区域一致。
//
// 慢速大屏上，手机每 80ms 上报一次视口，而重绘一帧可能要几百毫秒。若每条消息
// 都同步重绘，消息会越积越多，缩放看起来像一帧一帧慢慢追。这里只更新最新状态，
// 实际渲染合并到一次 requestAnimationFrame：渲染慢时中间帧自然被丢弃，直接
// 追到最新视口，抬起手指后不会再把整段缩放动画慢慢补完。
let teacherViewportRenderFrame = 0;

function scheduleCoursewareImageViewRender() {
  if (teacherViewportRenderFrame) return;
  teacherViewportRenderFrame = requestAnimationFrame(() => {
    teacherViewportRenderFrame = 0;
    // 等帧期间可能已经翻页；不要把上一页的视口画到新页上
    if (state.courseware?.pdfDocument && state.courseware.displayedPage !== state.courseware.page) return;
    applyCoursewareImageViewTransform();
  });
}

function handleCoursewareImageViewport(message) {
  if (Number(message.page) > 0 && state.courseware && Number(message.page) !== state.courseware.page) return;
  state.pendingTeacherViewport = message;
  if (state.courseware?.pdfDocument && state.courseware.displayedPage !== state.courseware.page) return;
  // 图片与 PDF 课件都接受手机端视口：统一写入 state.imageView 后按内容层渲染
  if (currentContentKind() === 'none') return;
  if (currentContentKind() === 'image') {
    setImageViewFitMode(message.progress ? 'fit-width' : 'fit-contain');
  }
  const view = state.imageView;
  const rawScale = Number(message.scale);
  const rawCenterX = Number(message.centerX);
  const rawCenterY = Number(message.centerY);
  view.scale = Number.isFinite(rawScale) ? clamp(rawScale, view.MIN_SCALE, view.MAX_SCALE) : 1;
  view.rotation = normalizeImageRotation(message.rotation);

  if (message.progress) {
    // 新协议：centerX/centerY 为"滚动进度"（0=左/顶，1=右/底）。
    // 大屏按自身屏幕比例换算回视口中心位置，从而两端屏幕比例不同时仍能一致地
    // 从顶部开始、并逐屏同步滚动（修复手机竖屏投大屏时大屏只显示页面中间的问题）。
    const { baseWidth, baseHeight } = imageViewBaseSize();
    if (baseWidth && baseHeight) {
      const rect = elements.videoView.getBoundingClientRect();
      const limitX = Math.max(0, (1 - rect.width / (baseWidth * view.scale)) / 2);
      const limitY = Math.max(0, (1 - rect.height / (baseHeight * view.scale)) / 2);
      const pX = Number.isFinite(rawCenterX) ? clamp(rawCenterX, 0, 1) : 0.5;
      const pY = Number.isFinite(rawCenterY) ? clamp(rawCenterY, 0, 1) : 0.5;
      view.centerX = 0.5 + (pX - 0.5) * 2 * limitX;
      view.centerY = 0.5 + (pY - 0.5) * 2 * limitY;
    } else {
      view.centerX = Number.isFinite(rawCenterX) ? clamp(rawCenterX, 0, 1) : 0.5;
      view.centerY = Number.isFinite(rawCenterY) ? clamp(rawCenterY, 0, 1) : 0.5;
    }
  } else {
    // 兼容旧端（如 iOS）：centerX/centerY 直接作为视口中心归一化坐标
    view.centerX = Number.isFinite(rawCenterX) ? clamp(rawCenterX, 0, 1) : 0.5;
    view.centerY = Number.isFinite(rawCenterY) ? clamp(rawCenterY, 0, 1) : 0.5;
  }

  clampImageViewCenter();
  scheduleCoursewareImageViewRender();
}

// ---- 手机端画笔同步 ----
// 手机端与大屏端画笔共用同一份笔迹（strokes / activeStrokes）与同一套坐标口径
// （0~1 归一化，基准为图片显示矩形），因此这里只需回放动作，渲染完全复用标注层。

/** 一帧内合并多次重绘，避免高频 points 消息把主线程打满 */
let teacherAnnotationFrame = 0;
function scheduleAnnotationRedraw(rebuild = true) {
  if (rebuild) annotationInkCache.key = null;
  if (teacherAnnotationFrame) return;
  teacherAnnotationFrame = requestAnimationFrame(() => {
    teacherAnnotationFrame = 0;
    drawAnnotations(false);
  });
}

function normalizeAnnotationPoints(rawPoints) {
  if (!Array.isArray(rawPoints)) return [];
  const points = [];
  for (const raw of rawPoints) {
    const x = Number(raw && raw.x);
    const y = Number(raw && raw.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    // t 用于速度笔锋；p 是手写笔压力（0~1），缺省时各端会退回速度模拟
    const t = Number(raw && raw.t);
    const point = { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
    if (Number.isFinite(t) && t >= 0) point.t = t;
    const p = Number(raw && raw.p);
    if (Number.isFinite(p) && p >= 0) point.p = clamp(p, 0, 1);
    points.push(point);
  }
  return points;
}

function teacherStrokeKey(strokeId) {
  return `teacher:${strokeId}`;
}

/** 撤销 / 清空前把手机端尚未结束的笔画落盘，保证撤销的是完整的一笔 */
function flushTeacherActiveStrokes() {
  for (const [key, stroke] of Array.from(state.annotations.activeStrokes.entries())) {
    if (!String(key).startsWith('teacher:') || !stroke) continue;
    if (stroke.points.length > 0) {
      state.annotations.strokes.push({
        color: stroke.color,
        width: stroke.width,
        isEraser: !!stroke.isEraser,
        mode: stroke.mode,
        lineMode: !!stroke.lineMode,
        points: stroke.points,
        page: stroke.page || currentCoursewarePage()
      });
    }
    state.annotations.activeStrokes.delete(key);
  }
}

// ---- 笔迹按页：课件每一页的标注独立保存 ----
// 课件翻页时笔迹不再清空，翻回来还在；撤销与清空只作用于当前页。

/** 当前课件页码；非课件场景返回 0，表示不区分页 */
function currentCoursewarePage() {
  // 网页课件的批注用独立页码，关闭后回到原课件时不会混入 PDF 页笔迹
  if (htmlCourseware.active) return HTML_ANNOTATION_PAGE;
  return state.courseware ? state.courseware.page : (!elements.imagePlayerOverlay.hidden ? 1 : 0);
}

/** 当前页的笔迹（page 为 0 的旧笔迹按当前页处理，兼容旧端） */
function strokesForCurrentPage() {
  const page = currentCoursewarePage();
  return state.annotations.strokes.filter((stroke) => !stroke.page || stroke.page === page);
}

/**
 * 移除当前页的笔迹。
 * @param {boolean} all true 清空当前页全部，false 只撤销最后一笔
 * @returns 是否真的移除了内容
 */
function removeStrokesForCurrentPage(all, page = currentCoursewarePage()) {
  const history = (state.annotations.cleared ||= {});
  const strokes = state.annotations.strokes;
  if (all) {
    const kept = strokes.filter((stroke) => stroke.page && stroke.page !== page);
    if (kept.length === strokes.length) return false;
    (history[page] ||= []).push(strokes.filter(stroke => !stroke.page || stroke.page === page));
    state.annotations.strokes = kept;
    return true;
  }
  for (let index = strokes.length - 1; index >= 0; index -= 1) {
    const stroke = strokes[index];
    if (!stroke.page || stroke.page === page) {
      strokes.splice(index, 1);
      return true;
    }
  }
  if (history[page]?.length) {
    strokes.push(...history[page].pop());
    return true;
  }
  return false;
}

let teacherHoverPointer = null;
let teacherHoverTimer = null;
let teacherHoverFadeTimer = null;
let teacherHoverElement = null;
let teacherHoverDiameter = 0;

function clearTeacherHoverPointer(immediate = true) {
  teacherHoverPointer = null;
  clearTimeout(teacherHoverTimer);
  clearTimeout(teacherHoverFadeTimer);
  if (!teacherHoverElement) return;
  if (immediate || teacherHoverElement.hidden) {
    teacherHoverElement.style.opacity = '0';
    teacherHoverElement.hidden = true;
    return;
  }
  teacherHoverElement.style.opacity = '0';
  teacherHoverFadeTimer = setTimeout(() => {
    if (!teacherHoverPointer && teacherHoverElement) teacherHoverElement.hidden = true;
  }, 290);
}

function handleTeacherHoverPointer(message) {
  // 手机端约每 16ms 刷新一次位置。这里不能每来一条就先把光点藏起来再显示：
  // 那样每条消息都要经历一次 hidden 切换和样式重算，快速移动时会看出抖动。
  clearTimeout(teacherHoverTimer);
  clearTimeout(teacherHoverFadeTimer);
  if (!message.visible || !['courseware', 'board'].includes(message.target) ||
      ![message.x, message.y, message.radius].every(Number.isFinite)) {
    clearTeacherHoverPointer(false);
    return;
  }
  teacherHoverPointer = message;
  updateTeacherHoverPointer();
  // 抬笔或离开感应区若丢失取消消息，短时间无更新即自动淡出，避免红点一直残留在大屏上。
  teacherHoverTimer = setTimeout(() => clearTeacherHoverPointer(false), 900);
}

function updateTeacherHoverPointer() {
  const pointer = teacherHoverPointer;
  if (!pointer) return;
  let x, y, radius;
  if (pointer.target === 'board') {
    if (!state.blackboard.active || pointer.page !== state.blackboard.currentPage) { clearTeacherHoverPointer(); return; }
    const rect = elements.blackboardCanvas.getBoundingClientRect();
    const frame = boardSync?.frame();
    if (!frame) { clearTeacherHoverPointer(); return; }
    x = rect.left + (frame.x + pointer.x * frame.width - state.blackboard.panX) * state.blackboard.scale;
    y = rect.top + (frame.y + pointer.y * frame.height - state.blackboard.panY) * state.blackboard.scale;
    radius = pointer.radius * frame.width * state.blackboard.scale;
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) { clearTeacherHoverPointer(); return; }
  } else {
    let sameFile = false;
    try { sameFile = new URL(pointer.url, location.href).pathname === new URL(displayedFileUrl, location.href).pathname; } catch {}
    if (state.blackboard.active || !sameFile || elements.annotationCanvas.hidden ||
        (pointer.page && pointer.page !== currentCoursewarePage())) { clearTeacherHoverPointer(); return; }
    const rect = elements.annotationCanvas.getBoundingClientRect();
    const content = currentVideoContentRect();
    if (!content) { clearTeacherHoverPointer(); return; }
    const point = sourcePointToCanvasPoint(pointer, rect, content, currentFrameCrop());
    x = rect.left + point.x;
    y = rect.top + point.y;
    radius = pointer.radius * content.width;
    if (!point.visible || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) { clearTeacherHoverPointer(); return; }
  }
  if (!teacherHoverElement) {
    teacherHoverElement = document.createElement('div');
    teacherHoverElement.id = 'teacherHoverPointer';
    teacherHoverElement.setAttribute('aria-hidden', 'true');
    // 用 transform 移动（合成层）而不是每条消息改 left/top/宽高，避免逐帧重排重绘；抬笔时平滑淡出。
    teacherHoverElement.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;border-radius:50%;' +
      'background:rgba(239,35,60,0.25);opacity:0;transition:opacity 260ms ease-out;will-change:transform,opacity;z-index:1000';
    document.body.appendChild(teacherHoverElement);
    teacherHoverDiameter = 0;
  }
  const diameter = Math.max(1, radius * 2);
  if (Math.abs(diameter - teacherHoverDiameter) > 0.2) {
    teacherHoverDiameter = diameter;
    teacherHoverElement.style.width = teacherHoverElement.style.height = `${diameter}px`;
  }
  teacherHoverElement.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
  teacherHoverElement.hidden = false;
  teacherHoverElement.style.opacity = '1';
}

function handleTeacherAnnotation(message) {
  // 黑板模式下手机端笔迹一律落到黑板上：不同版本 App 发的类型可能不一样，
  // 只要黑板开着，笔迹就该出现在老师眼前这块黑板上
  if (state.blackboard.active) { handleBoardAnnotation(message); return; }
  // 图片投屏与 PDF 课件都接受手机端笔迹；直播 / 黑板场景忽略，避免误画
  if (currentContentKind() === 'none' && !state.courseware) return;
  const action = message && message.action;
  const key = teacherStrokeKey(typeof message.strokeId === 'string' ? message.strokeId : '');

  if (action === 'begin') {
    const points = normalizeAnnotationPoints(message.points);
    if (points.length === 0) return;
    const isEraser = !!message.isEraser;
    state.annotations.activeStrokes.set(key, {
      pointerId: key,
      color: isEraser ? '#000' : (typeof message.color === 'string' ? message.color : state.annotations.currentColor),
      width: Number.isFinite(Number(message.width)) ? Number(message.width) : 4,
      isEraser,
      mode: isEraser ? null : (typeof message.mode === 'string' ? message.mode : 'solid'),
      lineMode: false,
      points,
      startScreen: null,
      page: Number(message.page) || currentCoursewarePage()
    });
    scheduleAnnotationRedraw();
    return;
  }

  if (action === 'points') {
    const stroke = state.annotations.activeStrokes.get(key);
    if (!stroke) return;
    const points = normalizeAnnotationPoints(message.points);
    if (points.length === 0) return;
    stroke.points.push(...points);
    scheduleAnnotationRedraw();
    return;
  }

  if (action === 'straight') {
    const stroke = state.annotations.activeStrokes.get(key);
    if (!stroke) return;
    const points = normalizeAnnotationPoints(message.points);
    if (points.length < 2) return;
    stroke.points = points;
    if (message.lineMode === true) stroke.lineMode = true;
    scheduleAnnotationRedraw();
    return;
  }

  if (action === 'end') {
    const stroke = state.annotations.activeStrokes.get(key);
    state.annotations.activeStrokes.delete(key);
    if (stroke && stroke.points.length > 0) {
      state.annotations.strokes.push({
        color: stroke.color,
        width: stroke.width,
        isEraser: !!stroke.isEraser,
        mode: stroke.mode,
        lineMode: !!stroke.lineMode,
        points: stroke.points,
        page: stroke.page || currentCoursewarePage()
      });
    }
    drawAnnotations();
    updateAnnotationButtons();
    return;
  }

  if (action === 'undo') {
    const page = Number(message.page) || currentCoursewarePage();
    flushTeacherActiveStrokes();
    removeStrokesForCurrentPage(false, page);
    drawAnnotations();
    updateAnnotationButtons();
    return;
  }

  if (action === 'clear') {
    // 按页清空：只清当前页，其它页的标注保留
    const page = Number(message.page) || currentCoursewarePage();
    flushTeacherActiveStrokes();
    removeStrokesForCurrentPage(true, page);
    for (const [key, s] of state.annotations.activeStrokes) {
      if (s.page === page) state.annotations.activeStrokes.delete(key);
    }
    drawAnnotations();
    updateAnnotationButtons();
  }
}

// ---- 大屏端画笔回传手机 ----
// 手机端画笔是单向同步过来的，大屏本地画的笔画同样需要回传，
// 否则两端笔迹栈会发散：大屏擦掉的线手机上还在，撤销也会撤错笔画。

let suppressViewerAnnotationSync = false;
let viewerStrokeSeq = 0;
const viewerStrokeIds = new Map();
const viewerPendingPoints = new Map();
let viewerLastSyncAt = 0;
const VIEWER_ANNOTATION_SYNC_INTERVAL_MS = 60;
const VIEWER_ANNOTATION_MAX_PENDING = 12;

/** 只有图片投屏与 PDF 课件场景手机端才有画板，直播 / 黑板场景回传没有意义 */
function viewerAnnotationEnabled() {
  return !suppressViewerAnnotationSync && currentContentKind() !== 'none';
}

function sendViewerAnnotation(payload) {
  sendMessage(Object.assign({ type: 'viewer.annotation', url: displayedFileUrl }, payload));
}

function syncViewerAnnotationBegin(pointerId, force = false) {
  if (!viewerAnnotationEnabled()) return;
  if (viewerStrokeIds.has(pointerId) || (!force && handwritingPinchPending(pointerId))) return;
  const stroke = state.annotations.activeStrokes.get(pointerId);
  if (!stroke || stroke.points.length === 0) return;
  const strokeId = `v${++viewerStrokeSeq}`;
  viewerStrokeIds.set(pointerId, strokeId);
  viewerPendingPoints.set(strokeId, stroke.points.slice(1));
  viewerLastSyncAt = Date.now();
  sendViewerAnnotation({
    action: 'begin',
    strokeId,
    color: stroke.color,
    width: stroke.width,
    isEraser: !!stroke.isEraser,
    mode: stroke.mode || 'solid',
    lineMode: !!stroke.lineMode,
    page: currentCoursewarePage(),
    points: [stroke.points[0]]
  });
}

function syncViewerAnnotationPoints(pointerId, point) {
  const strokeId = viewerStrokeIds.get(pointerId);
  if (!point || !viewerAnnotationEnabled()) return;
  if (!strokeId) {
    syncViewerAnnotationBegin(pointerId);
    return;
  }
  const buffer = viewerPendingPoints.get(strokeId) || [];
  buffer.push(point);
  viewerPendingPoints.set(strokeId, buffer);
  const now = Date.now();
  if (now - viewerLastSyncAt >= VIEWER_ANNOTATION_SYNC_INTERVAL_MS || buffer.length >= VIEWER_ANNOTATION_MAX_PENDING) {
    sendViewerAnnotation({ action: 'points', strokeId, points: buffer });
    viewerPendingPoints.set(strokeId, []);
    viewerLastSyncAt = now;
  }
}

function syncViewerAnnotationEnd(pointerId) {
  const strokeId = viewerStrokeIds.get(pointerId);
  if (!strokeId) return;
  viewerStrokeIds.delete(pointerId);
  const buffer = viewerPendingPoints.get(strokeId) || [];
  viewerPendingPoints.delete(strokeId);
  // 已经发过 begin 就必须补发 end，否则手机端会残留一条未结束的笔画
  if (suppressViewerAnnotationSync) return;
  if (buffer.length > 0) {
    sendViewerAnnotation({ action: 'points', strokeId, points: buffer });
  }
  sendViewerAnnotation({ action: 'end', strokeId, page: currentCoursewarePage() });
}

function syncViewerAnnotationUndo() {
  if (!viewerAnnotationEnabled()) return;
  sendViewerAnnotation({ action: 'undo', page: currentCoursewarePage() });
}

function syncViewerAnnotationClear() {
  if (!viewerAnnotationEnabled()) return;
  sendViewerAnnotation({ action: 'clear', page: currentCoursewarePage() });
}

/** 处理来自手机端的 undo / clear 时抑制回传，避免两端互相撤销形成回环 */
function withSuppressedViewerSync(fn) {
  suppressViewerAnnotationSync = true;
  try {
    fn();
  } finally {
    suppressViewerAnnotationSync = false;
  }
}

/** 旋转角度归一到 0 / 90 / 180 / 270（旧版手机端不下发该字段时为 0） */
function normalizeImageRotation(value) {
  const raw = Math.round(Number(value) || 0);
  const modulo = ((raw % 360) + 360) % 360;
  return Math.round(modulo / 90) * 90 % 360;
}

/**
 * 旋转后需要重新适应屏幕：未旋转时 CSS 已按 min(容器宽/图宽, 容器高/图高) 缩放，
 * 旋转后的适应比例不同，两者相除得到补偿系数，再乘到大屏的 scale 上。
 * 图片尚未加载（取不到原始尺寸）时按 1 处理，退化为原来的行为。
 */
function imageRotationRefitFactor(img, rotation) {
  if (rotation === 0) return 1;
  const intrinsicWidth = img.naturalWidth;
  const intrinsicHeight = img.naturalHeight;
  const overlay = elements.imagePlayerOverlay;
  const containerWidth = overlay?.clientWidth || 0;
  const containerHeight = overlay?.clientHeight || 0;
  if (!intrinsicWidth || !intrinsicHeight || !containerWidth || !containerHeight) return 1;
  const swapped = rotation === 90 || rotation === 270;
  const rotatedWidth = swapped ? intrinsicHeight : intrinsicWidth;
  const rotatedHeight = swapped ? intrinsicWidth : intrinsicHeight;
  const fitBefore = Math.min(containerWidth / intrinsicWidth, containerHeight / intrinsicHeight);
  const fitAfter = Math.min(containerWidth / rotatedWidth, containerHeight / rotatedHeight);
  if (!fitBefore) return 1;
  return fitAfter / fitBefore;
}

// ---- 投屏图片：大屏端本地缩放/平移 ----
// 手机端上报的视口与大屏端本地手势都写入 state.imageView，
// 再由 applyCoursewareImageViewTransform 统一渲染，保证两端换算口径一致。

/** 图片当前是否处于投屏显示状态 */
function isImageViewVisible() {
  return !elements.imagePlayerOverlay.hidden;
}

/** PDF 课件画布当前是否处于显示状态 */
function isCoursewarePdfVisible() {
  return !elements.coursewareCanvas.hidden && !!state.courseware && state.courseware.cssWidth > 0;
}

/**
 * 当前参与视口变换的内容层：图片投屏 / PDF 课件 / 无。
 * 两者共用 state.imageView 与同一套归一化换算（缩放倍数 + 视口中心 0~1），
 * 因此手机端上报的视口与大屏本地手势口径完全一致。
 */
function currentContentKind() {
  if (isImageViewVisible()) return 'image';
  if (isCoursewarePdfVisible()) return 'pdf';
  return 'none';
}

/** 手型工具 + 内容层（图片或 PDF）：此时指针事件用于平移/捏合，而不是画笔 */
function isImageViewPanMode() {
  return currentContentKind() !== 'none' && state.annotations.tool === 'pan';
}

/**
 * 图片在本端的显示基准尺寸（未放大、已按旋转换算到屏幕方向）。
 * baseWidth/baseHeight 与 centerX/centerY 同为屏幕方向的量，
 * 因此平移换算不需要再按旋转角度分支。
 */
function setImageViewFitMode(mode) {
  const next = mode === 'fit-width' ? 'fit-width' : 'fit-contain';
  state.imageView.fitMode = next;
  elements.imagePlayerOverlay.classList.toggle('is-fit-width', next === 'fit-width');
}

function imageViewResetCenterY() {
  if (state.imageView.fitMode !== 'fit-width') return 0.5;
  const { baseHeight } = imageViewBaseSize();
  if (!baseHeight) return 0.5;
  const rect = elements.videoView.getBoundingClientRect();
  const limitY = Math.max(0, (1 - rect.height / baseHeight) / 2);
  return 0.5 - limitY;
}

function imageViewBaseSize() {
  // PDF 课件：基准尺寸即整页适应后的 CSS 尺寸，页面方向固定不参与旋转换算
  if (currentContentKind() === 'pdf') {
    const courseware = state.courseware;
    return { baseWidth: courseware.cssWidth, baseHeight: courseware.cssHeight, refit: 1 };
  }
  const img = elements.coursewareImage;
  const viewport = elements.imagePlayerOverlay;
  const isFitWidth = state.imageView.fitMode === 'fit-width';
  if (img.naturalWidth && img.naturalHeight && viewport.clientWidth && viewport.clientHeight) {
    // 播放课件模式图片（progress=true）与 PDF 课件、平板端保持一致走 FitWidth（按宽度铺满，长图可滚动）；
    // 图片投屏模式保持 FitContain（整张图完整显示在屏幕内）。
    const fit = isFitWidth
      ? viewport.clientWidth / img.naturalWidth
      : Math.min(viewport.clientWidth / img.naturalWidth, viewport.clientHeight / img.naturalHeight);
    img.style.width = `${img.naturalWidth * fit}px`;
    img.style.height = `${img.naturalHeight * fit}px`;
  }
  const width = img.offsetWidth;
  const height = img.offsetHeight;
  if (!width || !height) return { baseWidth: 0, baseHeight: 0, refit: 1 };
  const rotation = state.imageView.rotation;
  const refit = isFitWidth ? 1 : imageRotationRefitFactor(img, rotation);
  const swapped = rotation === 90 || rotation === 270;
  return {
    baseWidth: (swapped ? height : width) * refit,
    baseHeight: (swapped ? width : height) * refit,
    refit
  };
}

/**
 * 限制视口中心，保证内容不会被拖出黑边：
 * 内容比视口小（或刚好铺满）的方向不允许平移，只有内容超出视口的方向才留出可平移范围。
 * 图片与 PDF 通用——课件宽度充满时横向可平移范围自然为 0，两侧不会露黑边。
 */
function clampImageViewCenter() {
  const view = state.imageView;
  const { baseWidth, baseHeight } = imageViewBaseSize();
  if (!baseWidth || !baseHeight) return;
  const rect = elements.videoView.getBoundingClientRect();
  const scale = view.scale || 1;
  const limitX = Math.max(0, (1 - rect.width / (baseWidth * scale)) / 2);
  const limitY = Math.max(0, (1 - rect.height / (baseHeight * scale)) / 2);
  view.centerX = clamp(view.centerX, 0.5 - limitX, 0.5 + limitX);
  view.centerY = clamp(view.centerY, 0.5 - limitY, 0.5 + limitY);
}

/**
 * 当前是否还有可拖动的范围（内容在某个方向超出视口）。
 * 图片投屏未放大时正好铺满视口，确实拖不动；
 * 但 PDF 课件是宽度充满，页面常常高于屏幕，即使未放大也应能上下拖动，
 * 因此不能用“是否放大”代替这个判断。
 */
function imageViewHasPanRange() {
  const view = state.imageView;
  const { baseWidth, baseHeight } = imageViewBaseSize();
  if (!baseWidth || !baseHeight) return false;
  const rect = elements.videoView.getBoundingClientRect();
  const scale = Math.max(view.scale || 1, view.MIN_SCALE);
  return baseWidth * scale > rect.width + 1 || baseHeight * scale > rect.height + 1;
}

/** 把 state.imageView 渲染成实际 transform（图片与 PDF 课件共用同一套换算） */
function applyCoursewareImageViewTransform() {
  const kind = currentContentKind();
  if (kind === 'none') return;
  const { baseWidth, baseHeight, refit } = imageViewBaseSize();
  if (!baseWidth || !baseHeight) return;
  const view = state.imageView;
  const offsetX = -view.scale * (view.centerX - 0.5) * baseWidth;
  const offsetY = -view.scale * (view.centerY - 0.5) * baseHeight;
  if (kind === 'pdf') {
    // PDF 页：画布已居中，只需表达缩放与平移（课件页方向固定，不参与旋转）
    const canvas = elements.coursewareCanvas;
    canvas.style.transformOrigin = 'center center';
    const lift = coursewareToolbarLift(baseHeight * view.scale, offsetY);
    canvas.style.transform = `translate(${offsetX}px, ${offsetY - lift}px) scale(${view.scale})`;
    drawAnnotations();
    coursewareLinkControls.then(links => links.update());
    reportViewerCoursewareViewport();
    updateViewTools();
    return;
  }
  const img = elements.coursewareImage;
  img.style.transformOrigin = 'center center';
  img.style.transform =
    `translate(${offsetX}px, ${offsetY}px) rotate(${view.rotation}deg) scale(${view.scale * refit})`;
  // 显示区域（含缩放/平移/旋转）已经变化，需要按新区域重绘笔迹，
  // 否则已画的标注会停留在变换前的位置，不随内容移动。
  drawAnnotations();
  reportViewerCoursewareViewport();
  updateViewTools();
}

// Report the rendered PDF/container intersection in page coordinates. Keep the
// trailing update so a stopped gesture or resize never leaves a stale rectangle.
let viewerViewportTimer = null;
function reportViewerCoursewareViewport() {
  if (viewerViewportTimer !== null) return;
  viewerViewportTimer = setTimeout(() => {
    viewerViewportTimer = null;
    // 图片和 PDF 都回报实际可见范围，不看 teacherConnected：
    // 那个标记跟推流/课件播放状态绑定，不能代表信令连接是否可用。
    const image = currentContentKind() === 'image';
    if ((!image && !isCoursewarePdfVisible()) || elements.videoView.hidden ||
        state.socket?.readyState !== WebSocket.OPEN) return;
    if (!image && state.courseware.displayedPage !== state.courseware.page) return;
    const viewport = (image ? elements.imagePlayerOverlay : elements.videoView).getBoundingClientRect();
    const content = (image ? elements.coursewareImage : elements.coursewareCanvas).getBoundingClientRect();
    if (viewport.width <= 0 || viewport.height <= 0 || content.width <= 0 || content.height <= 0) return;
    const left = clamp((viewport.left - content.left) / content.width, 0, 1);
    const top = clamp((viewport.top - content.top) / content.height, 0, 1);
    const right = clamp((viewport.right - content.left) / content.width, 0, 1);
    const bottom = clamp((viewport.bottom - content.top) / content.height, 0, 1);
    if (right <= left || bottom <= top) return;
    sendMessage({ type: 'viewer.courseware.viewport', width: viewport.width, height: viewport.height,
      left, top, right, bottom, url: image ? displayedFileUrl : state.courseware.url, page: image ? 1 : state.courseware.page,
      ...(image ? { imageView: {scale:state.imageView.scale,centerX:state.imageView.centerX,centerY:state.imageView.centerY,rotation:state.imageView.rotation} } : {}),
      presentationRevision: state.presentationRevision });
  }, 80);
}

/** 仅复位状态（不渲染），用于打开新图片、关闭课件等场景 */
function resetImageViewState() {
  const view = state.imageView;
  view.scale = 1;
  view.centerX = 0.5;
  view.centerY = 0.5;
  view.rotation = 0;
  view.active = false;
  view.pointerId = null;
  view._activePointers.clear();
  view._pinch.active = false;
  view._pinch.startDist = 0;
  elements.annotationCanvas.classList.remove('is-panning', 'is-pinching');
}

/** 复位视图并立即生效（图片与 PDF 课件通用） */
function resetImageView() {
  const kind = currentContentKind();
  if (kind === 'none') return;
  resetImageViewState();
  if (kind === 'pdf') state.imageView.centerY = coursewareResetCenterY();
  else if (kind === 'image') state.imageView.centerY = imageViewResetCenterY();
  applyCoursewareImageViewTransform();
}

/**
 * 缩放到指定倍数。传入 focusX/focusY（屏幕坐标）时保持该点下的图片内容不动，
 * 不传则以图片中心为焦点。
 */
function zoomImageViewAt(nextScale, focusX, focusY) {
  const view = state.imageView;
  const { baseWidth, baseHeight } = imageViewBaseSize();
  if (!baseWidth || !baseHeight) return;
  const next = clamp(Number(nextScale) || 1, view.MIN_SCALE, view.MAX_SCALE);
  const prev = view.scale || 1;
  if (Math.abs(next - prev) < 0.0005) return;
  const ratio = next / prev;
  const offsetX0 = -prev * (view.centerX - 0.5) * baseWidth;
  const offsetY0 = -prev * (view.centerY - 0.5) * baseHeight;
  let offsetX1 = ratio * offsetX0;
  let offsetY1 = ratio * offsetY0;
  if (Number.isFinite(focusX) && Number.isFinite(focusY)) {
    const rect = (currentContentKind() === 'pdf' ? elements.videoView : elements.imagePlayerOverlay).getBoundingClientRect();
    // 图片居中于 overlay，overlay 中心即图片布局中心
    const ex = focusX - (rect.left + rect.width / 2);
    const ey = focusY - (rect.top + rect.height / 2);
    offsetX1 = ex * (1 - ratio) + ratio * offsetX0;
    offsetY1 = ey * (1 - ratio) + ratio * offsetY0;
  }
  view.scale = next;
  view.centerX = 0.5 - offsetX1 / (next * baseWidth);
  view.centerY = 0.5 - offsetY1 / (next * baseHeight);
  clampImageViewCenter();
  applyCoursewareImageViewTransform();
}

/** 按屏幕位移平移视口（dx/dy 为屏幕像素，右/下为正） */
function panImageViewTo(startCenterX, startCenterY, dx, dy) {
  const view = state.imageView;
  const { baseWidth, baseHeight } = imageViewBaseSize();
  if (!baseWidth || !baseHeight) return;
  const scale = Math.max(view.scale || 1, view.MIN_SCALE);
  view.centerX = startCenterX - dx / (scale * baseWidth);
  view.centerY = startCenterY - dy / (scale * baseHeight);
  clampImageViewCenter();
  applyCoursewareImageViewTransform();
}

// ---- 投屏图片：指针手势（拖动平移 / 双指捏合）----

function beginImagePan(event) {
  const view = state.imageView;
  // 内容未超出视口时没有可平移的范围，留给双指缩放等手势处理
  if (!imageViewHasPanRange()) return;
  event.preventDefault();
  runCatching(() => elements.annotationCanvas.setPointerCapture(event.pointerId));
  view.active = true;
  view.pointerId = event.pointerId;
  view.startX = event.clientX;
  view.startY = event.clientY;
  view.startCenterX = view.centerX;
  view.startCenterY = view.centerY;
  elements.annotationCanvas.classList.add('is-panning');
}

function continueImagePan(event) {
  const view = state.imageView;
  event.preventDefault();
  panImageViewTo(
    view.startCenterX,
    view.startCenterY,
    event.clientX - view.startX,
    event.clientY - view.startY
  );
}

function finishImagePan(event) {
  const view = state.imageView;
  view.active = false;
  view.pointerId = null;
  elements.annotationCanvas.classList.remove('is-panning');
  runCatching(() => elements.annotationCanvas.releasePointerCapture(event.pointerId));
}

function abortImagePan() {
  const view = state.imageView;
  if (!view.active) return;
  view.active = false;
  view.pointerId = null;
  elements.annotationCanvas.classList.remove('is-panning');
}

// 两指事件依次到达，100ms 内两指各有至少 4px 位移才允许缩放。
function resetSafePinch(owner, pointers) {
  owner.safePinch = {
    points: new Map([...pointers].map(([id, p]) => [id, { ...p }])),
    motion: new Map()
  };
}

function stepSafePinch(owner, pointers, now = performance.now()) {
  const previous = owner.safePinch;
  const empty = { factor: 1, dx: 0, dy: 0, center: { x: 0, y: 0 } };
  if (!previous || pointers.size !== 2 || previous.points.size !== 2 ||
      [...pointers.keys()].some(id => !previous.points.has(id))) {
    resetSafePinch(owner, pointers);
    return empty;
  }
  const before = [...previous.points.values()];
  const after = [...pointers.values()];
  const deltas = [...pointers].map(([id, p]) => {
    const old = previous.points.get(id);
    return { id, x: p.x - old.x, y: p.y - old.y };
  });
  // 无论是否缩放都推进基准，避免单指拖动积累成突然放大。
  previous.points = new Map([...pointers].map(([id, p]) => [id, { ...p }]));
  const distance = p => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
  const oldDistance = distance(before), newDistance = distance(after);
  const ratio = newDistance / oldDistance;
  if (!Number.isFinite(ratio) || deltas.some(d => !Number.isFinite(d.x + d.y) || Math.hypot(d.x, d.y) > 80) ||
      oldDistance < 40 || newDistance < 40 || ratio > 1.25 || ratio < 0.8) {
    previous.motion.clear();
    return empty;
  }
  for (const d of deltas) {
    let m = previous.motion.get(d.id);
    if (!m || now - m.since > 100) m = { x: 0, y: 0, since: now };
    m.x += d.x;
    m.y += d.y;
    previous.motion.set(d.id, m);
  }
  const bothMoving = [...previous.motion.values()].every(m => Math.hypot(m.x, m.y) >= 4);
  const divisor = bothMoving ? 2 : 1;
  return {
    factor: bothMoving ? Math.max(0.96, Math.min(1.04, ratio)) : 1,
    dx: (deltas[0].x + deltas[1].x) / divisor,
    dy: (deltas[0].y + deltas[1].y) / divisor,
    center: { x: (after[0].x + after[1].x) / 2, y: (after[0].y + after[1].y) / 2 }
  };
}

function startImagePinch() {
  const view = state.imageView;
  const pointers = [...view._activePointers.values()];
  if (pointers.length < 2) return;
  const dist = pointerDist(pointers[0], pointers[1]);
  view._pinch.active = true;
  resetSafePinch(view._pinch, view._activePointers);
  view._pinch.startDist = dist > 0 ? dist : 1;
  view._pinch.startScale = view.scale || 1;
  elements.annotationCanvas.classList.add('is-pinching');
}

function continueImagePinch() {
  const view = state.imageView;
  const pointers = [...view._activePointers.values()];
  if (pointers.length < 2 || !view._pinch.startDist) {
    endImagePinch();
    return;
  }
  const step = stepSafePinch(view._pinch, view._activePointers);
  zoomImageViewAt(view.scale * step.factor, step.center.x, step.center.y);
  panImageViewTo(view.centerX, view.centerY, step.dx, step.dy);
}

function endImagePinch() {
  const view = state.imageView;
  const wasActive = view._pinch.active;
  view._pinch.active = false;
  view._pinch.startDist = 0;
  elements.annotationCanvas.classList.remove('is-pinching');
  if (!wasActive) return;
  clampImageViewCenter();
  applyCoursewareImageViewTransform();
  // 松开一指后仍有手指时接续为平移
  if (view._activePointers.size === 1) {
    const [pointerId, point] = [...view._activePointers][0];
    runCatching(() => elements.annotationCanvas.setPointerCapture(pointerId));
    view.active = true;
    view.pointerId = pointerId;
    view.startX = point.x;
    view.startY = point.y;
    view.startCenterX = view.centerX;
    view.startCenterY = view.centerY;
    if (imageViewHasPanRange()) elements.annotationCanvas.classList.add('is-panning');
  }
}

/**
 * 三个入口统一判断是否由图片手势消费事件，
 * 返回 true 表示不应再走画笔或 PDF 课件平移逻辑。
 */
function beginImageGesture(event) {
  if (!isImageViewPanMode()) return false;
  const view = state.imageView;
  runCatching(() => elements.annotationCanvas.setPointerCapture(event.pointerId));
  view._activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (view._activePointers.size >= 2) {
    abortImagePan();
    startImagePinch();
    return true;
  }
  if (event.isPrimary) beginImagePan(event);
  return true;
}

function continueImageGesture(event) {
  const view = state.imageView;
  const handling = view.active || view._pinch.active || view._activePointers.size > 0;
  if (!handling) return false;
  if (!view._activePointers.has(event.pointerId)) return true;
  view._activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (view._pinch.active) {
    continueImagePinch();
    return true;
  }
  if (view.active && view.pointerId === event.pointerId) {
    if (view._activePointers.size >= 2) {
      abortImagePan();
      startImagePinch();
      return true;
    }
    continueImagePan(event);
    return true;
  }
  // 其余指针（例如尚未触发捏合的第二指）不参与画笔绘制
  return true;
}

function finishImageGesture(event) {
  const view = state.imageView;
  if (!view.active && !view._pinch.active && !view._activePointers.has(event.pointerId)) {
    return false;
  }
  view._activePointers.delete(event.pointerId);
  if (view._pinch.active) {
    endImagePinch();
    return true;
  }
  if (view.active && view.pointerId === event.pointerId) {
    finishImagePan(event);
    return true;
  }
  return true;
}

/** 图片投屏时滚轮缩放（不受工具限制，方便讲解时快速放大局部） */
function handleImageWheel(event) {
  if (!isImageViewVisible()) return;
  event.preventDefault();
  const view = state.imageView;
  zoomImageViewAt(view.scale * Math.exp(-event.deltaY * 0.0015), event.clientX, event.clientY);
}

/** 手型工具下双击复位视图 */
function handleImageDoubleClick(event) {
  if (!isImageViewPanMode()) return;
  event.preventDefault();
  resetImageView();
}

// 进度条拖拽
elements.videoProgressContainer.addEventListener('mousedown', (e) => {
  state.videoPlayer.scrubbing = true;
  elements.videoProgressContainer.classList.add('scrubbing');
  scrubVideo(e);
});
elements.videoProgressContainer.addEventListener('touchstart', (e) => {
  state.videoPlayer.scrubbing = true;
  elements.videoProgressContainer.classList.add('scrubbing');
  scrubVideo(e.touches[0]);
});

document.addEventListener('mousemove', (e) => {
  if (state.videoPlayer.scrubbing) scrubVideo(e);
});
document.addEventListener('touchmove', (e) => {
  if (state.videoPlayer.scrubbing) scrubVideo(e.touches[0]);
}, { passive: false });
document.addEventListener('mouseup', () => {
  if (state.videoPlayer.scrubbing) {
    state.videoPlayer.scrubbing = false;
    elements.videoProgressContainer.classList.remove('scrubbing');
  }
});
document.addEventListener('touchend', () => {
  if (state.videoPlayer.scrubbing) {
    state.videoPlayer.scrubbing = false;
    elements.videoProgressContainer.classList.remove('scrubbing');
  }
});

function scrubVideo(e) {
  const rect = elements.videoProgressTrack.getBoundingClientRect();
  const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const v = elements.coursewareVideo;
  if (v.duration) {
    v.currentTime = pct * v.duration;
    elements.videoProgressFill.style.width = (pct * 100) + '%';
    elements.videoProgressThumb.style.left = (pct * 100) + '%';
    elements.videoTime.textContent = formatTime(v.currentTime) + ' / ' + formatTime(v.duration);
  }
}

// 播放/暂停
elements.videoPlayPause.addEventListener('click', () => {
  const v = elements.coursewareVideo;
  if (v.paused) {
    if (v.ended) { v.currentTime = 0; }
    startCoursewareVideo();
  } else {
    v.pause();
  }
});

// 静音：点击=取反；开声交给 setVideoMuted（大屏本地点击是真实用户手势，浏览器放行）
elements.videoMuteBtn.addEventListener('click', () => {
  setVideoMuted(!elements.coursewareVideo.muted);
});

// 音量：大屏本地调节与手机遥控走同一入口，保证两端状态一致并节流上报
elements.videoVolumeSlider.addEventListener('input', () => {
  setVideoVolume(Number(elements.videoVolumeSlider.value));
});

// 全屏
elements.videoFullscreenBtn.addEventListener('click', () => {
  if (document.fullscreenElement) {
    document.exitFullscreen();
  } else {
    elements.videoPlayerOverlay.requestFullscreen().catch(() => {});
  }
});

// 关闭
elements.videoCloseBtn.addEventListener('click', () => {
  closeVideoPlayer();
});

function showCoursewarePage(page) {
  clearTeacherHoverPointer();
  if (!state.courseware) {
    return;
  }
  const nextPage = normalizePageNumber(page);
  if (nextPage === state.courseware.page) {
    return;
  }
  state.courseware.page = nextPage;
  state.pendingTeacherViewport = null;
  state.courseware.screen = 1;
  state.courseware.offsetY = 0;
  // 笔迹按页保留：翻页只丢弃未结束的笔画，翻回来时本页标注还在
  state.annotations.activeStrokes.clear();
  renderCoursewarePage();
}

function navigateCourseware(deltaValue) {
  const courseware = state.courseware;
  if (!courseware?.pdfDocument) {
    return;
  }

  const delta = Number(deltaValue) < 0 ? -1 : 1;
  if (courseware.screenCount > 1) {
    const nextScreen = courseware.screen + delta;
    if (nextScreen >= 1 && nextScreen <= courseware.screenCount) {
      setCoursewareScreen(nextScreen);
      return;
    }
  }

  const nextPage = courseware.page + delta;
  if (nextPage < 1 || nextPage > courseware.pageCount) {
    sendCoursewareState();
    return;
  }

  courseware.page = nextPage;
  courseware.screen = delta > 0 ? 1 : Number.MAX_SAFE_INTEGER;
  courseware.offsetY = 0;
  // 笔迹按页保留：翻页只丢弃未结束的笔画，翻回来时本页标注还在
  state.annotations.activeStrokes.clear();
  renderCoursewarePage();
}

function navigatePage(delta) {
  const courseware = state.courseware;
  if (!courseware?.pdfDocument) {
    return;
  }

  const nextPage = courseware.page + (delta < 0 ? -1 : 1);
  if (nextPage < 1 || nextPage > courseware.pageCount) {
    return;
  }

  courseware.page = nextPage;
  courseware.screen = 1;
  courseware.offsetX = 0;
  courseware.offsetY = 0;
  courseware.scale = 1;
  state.coursewarePan._activePointers.clear();
  state.coursewarePan._pinch.active = false;
  // 笔迹按页保留：翻页只丢弃未结束的笔画，翻回来时本页标注还在
  state.annotations.activeStrokes.clear();
  renderCoursewarePage();
}

function updatePageNavButtons() {
  const courseware = state.courseware;
  if (!courseware?.pdfDocument) {
    elements.prevPageButton.disabled = true;
    elements.nextPageButton.disabled = true;
    return;
  }
  elements.prevPageButton.disabled = courseware.page <= 1;
  elements.nextPageButton.disabled = courseware.page >= courseware.pageCount;
}

function hideDirectTeachUI() {
  elements.directTeachButton.hidden = true;
  elements.directTeachUser.hidden = true;
  elements.directTeachLogout.hidden = true;
  elements.coursewarePicker.hidden = true;
  elements.startClassModal.hidden = true;
}

function showDirectTeachUI() {
  elements.directTeachButton.hidden = false;
}

/**
 * 大屏的兜底「结束投屏」按钮：只有"正在显示内容 + 手机端已断开"时才出现。
 * 手机在线时由手机控件结束，避免两处重复操作。
 */
function updateScreenEndButton() {
  const button = elements.screenEndButton;
  if (!button) return;
  // 网页课件不设 presentationMode，但它同样是一个可以独立结束的投屏画面
  const showing = state.presentationMode !== 'waiting' || htmlCourseware.active;
  // 视频与结束投屏共用固定槽位；收起工具栏不改变这两个按钮的互斥状态。
  const videoButton = elements.annotationToolbar?.querySelector('.embedded-launch');
  const videoVisible = !!videoButton && !videoButton.hidden;
  const hidden = !(showing && !state.teacherConnected) || videoVisible;
  // Avoid redundant DOM writes in the status timer.
  if (button.hidden !== hidden) button.hidden = hidden;
  updateToolbarSessionSlot();
}

/**
 * 固定槽位只在「本页视频」或「结束投屏」可见时占位。两个按钮都收起时
 * 还留着 96px 空槽，窄屏会把收起按钮单独挤到下一行。
 */
function updateToolbarSessionSlot() {
  const slot = elements.toolbarSessionActions;
  if (!slot) return;
  const visible = [...slot.children].some(child => !child.hidden);
  const hidden = !visible;
  if (slot.hidden !== hidden) slot.hidden = hidden;
}

/** 手机端已断开，大屏自己结束投屏并回到首页（房间与连接码保留） */
function endScreenPresentation() {
  state.teacherConnected = false;
  cleanupPeerConnection();
  resetAnnotations();
  closeCourseware('已结束投屏，等待教师重新连接...');
  updateScreenEndButton();
}

function closeCourseware(statusText = '课件播放已结束，等待教师连接...') {
  clearTeacherHoverPointer();
  // 任何“结束课件”的动作都必须一并收起网页课件覆盖层，否则会残留 active 状态，
  // 下次手机重连再开同一网页时大屏可能停在首页却以为课件已经打开。
  hideHtmlCoursewareOverlay();
  displayedFileUrl = null;
  state.pendingTeacherViewport = null;
  // 1. 先立即切回主页（必须最先执行，确保画面立刻切换）
  try { document.body.classList.remove('is-streaming'); } catch {}
  try { elements.joinView.hidden = false; } catch {}
  try { elements.videoView.hidden = true; } catch {}
  try { elements.coursewareCanvas.hidden = true; } catch {}
  try { elements.videoPlayerOverlay.hidden = true; } catch {}
  try { elements.imagePlayerOverlay.hidden = true; } catch {}
  try { elements.coursewareImage.src = ''; elements.coursewareImage.removeAttribute('src'); } catch {}
  resetImageViewState();
  if (state.videoPlayer.idleTimer) { clearTimeout(state.videoPlayer.idleTimer); state.videoPlayer.idleTimer = null; }
  try { elements.coursewareVideo.pause(); elements.coursewareVideo.src = ''; elements.coursewareVideo.removeAttribute('src'); } catch {}
  try { state.videoPlayer.active = false; } catch {}
  try { elements.panToolButton.hidden = true; } catch {}
  try { elements.prevPageButton.hidden = true; } catch {}
  try { elements.nextPageButton.hidden = true; } catch {}
  try { elements.remoteVideo.hidden = false; } catch {}

  // 2. 重置状态
  const willNotifyViewerClose = state.coursewareFromViewer;
  try { state.presentationMode = 'waiting'; } catch {}
  try { state.directTeach = false; } catch {}
  try { state.coursewareFromViewer = false; } catch {}

  // 通知手机端关闭课件翻页页面（仅大屏直接打开的课件才需要通知）
  if (willNotifyViewerClose) {
    sendMessage({ type: 'viewer.courseware.close' });
  }

  // 3. 安全清理课件资源
  try { destroyCoursewareDocument(state.courseware); } catch {}
  try { state.courseware = null; } catch {}
  try { clearCoursewareCanvas(); } catch {}
  try { resetAnnotations(); } catch {}

  // 4. 清理下载相关
  try { hideDownloadButton(); } catch {}

  // 5. 更新提示
  try { setWaitingStatus(statusText); } catch {}

  // 6. 恢复连接码显示（directTeach 模式下可能被覆盖为 ----）
  if (state.roomCode) {
    try { elements.roomCode.textContent = state.roomCode; } catch {}
  }
}

function updateCoursewareConnectionIndicator() {
  // 连接码始终保持可见，仅更新显示内容
  elements.coursewareConnCode.textContent = state.roomCode || '----';
}

function showCoursewareError(message) {
  elements.videoStatus.classList.add('courseware-error');
  elements.videoStatus.hidden = false;
  elements.videoStatus.textContent = message;
}

async function loadCoursewareDocument(courseware) {
  const pdfjsLib = await loadPdfJs();
  if (state.courseware !== courseware) {
    return;
  }

  elements.videoStatus.textContent = `${courseware.title} 正在加载...`;
  const loadingTask = pdfjsLib.getDocument({
    url: courseware.url,
    cMapUrl: './vendor/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: './vendor/pdfjs/standard_fonts/'
  });
  courseware.loadingTask = loadingTask;

  try {
    const pdfDocument = await loadingTask.promise;
    courseware.mapping = await (await coursewarePages).loadPageMapping(courseware.url, pdfDocument.numPages);
    if (state.courseware !== courseware) {
      pdfDocument.destroy();
      return;
    }
    courseware.pdfDocument = pdfDocument;
    courseware.pageCount = pdfDocument.numPages;
    courseware.page = clamp(courseware.page, 1, pdfDocument.numPages);
    renderCoursewarePage();
  } catch (error) {
    if (state.courseware === courseware) {
      showCoursewareError('课件加载失败，请重新选择课件');
    }
  }
}

/** 课件页渲染的超采样倍率：整页适应后显示尺寸偏小，多渲染一些像素保证放大后依然清晰 */
const COURSEWARE_RENDER_OVERSAMPLE = 1.5;
/** 课件页渲染的最长边上限，避免超大页面占用过多显存 */
const COURSEWARE_MAX_RENDER_EDGE = 4096;
const COURSEWARE_MAX_RENDER_PIXELS = 4 * 1024 * 1024;
const COURSEWARE_RENDER_CACHE_BYTES = 64 * 1024 * 1024;
const COURSEWARE_RENDER_CACHE_PAGES = 3;

function releaseCoursewareBuffer(buffer) {
  buffer.canvas.width = buffer.canvas.height = 1;
}

function removeCoursewareCachedPage(courseware, pageNumber) {
  const buffer = courseware.renderCache.get(pageNumber);
  if (!buffer) return;
  courseware.renderCache.delete(pageNumber);
  courseware.renderCacheBytes -= buffer.bytes;
  releaseCoursewareBuffer(buffer);
}

function clearCoursewareRenderCache(courseware) {
  for (const pageNumber of courseware.renderCache.keys()) removeCoursewareCachedPage(courseware, pageNumber);
}

function cancelCoursewarePrefetch(courseware) {
  courseware.prefetchGeneration++;
  courseware.prefetchTask?.cancel();
  courseware.prefetchTask = null;
  courseware.prefetching = false;
}

async function createCoursewarePageBuffer(courseware, pageNumber, layout, valid, onTask, background = false) {
  const page = await courseware.pdfDocument.getPage(pageNumber);
  if (!valid()) return null;
  const baseViewport = page.getViewport({ scale: 1 });
  const fitScale = layout.width / baseViewport.width;
  const cssViewport = page.getViewport({ scale: fitScale });
  let renderScale = fitScale * layout.outputScale * COURSEWARE_RENDER_OVERSAMPLE;
  const longestEdge = Math.max(baseViewport.width, baseViewport.height) * renderScale;
  if (longestEdge > COURSEWARE_MAX_RENDER_EDGE) renderScale *= COURSEWARE_MAX_RENDER_EDGE / longestEdge;
  const pixels = baseViewport.width * baseViewport.height * renderScale * renderScale;
  if (pixels > COURSEWARE_MAX_RENDER_PIXELS) renderScale *= Math.sqrt(COURSEWARE_MAX_RENDER_PIXELS / pixels);
  const renderViewport = page.getViewport({ scale: renderScale });
  const width = Math.max(1, Math.round(renderViewport.width));
  const height = Math.max(1, Math.round(renderViewport.height));
  const bytes = width * height * 4;
  // At high DPI the displayed page's cached copy may crowd out the next page.
  // Its pixels already live on screen, so release that copy before prefetching.
  if (background && courseware.renderCacheBytes + bytes > COURSEWARE_RENDER_CACHE_BYTES) {
    removeCoursewareCachedPage(courseware, courseware.displayedPage);
  }
  while (!background && (courseware.renderCacheBytes + bytes > COURSEWARE_RENDER_CACHE_BYTES ||
      courseware.renderCache.size >= COURSEWARE_RENDER_CACHE_PAGES)) {
    const oldest = courseware.renderCache.keys().next().value;
    if (oldest === undefined) break;
    removeCoursewareCachedPage(courseware, oldest);
  }
  if (background && (courseware.renderCacheBytes + bytes > COURSEWARE_RENDER_CACHE_BYTES ||
      courseware.renderCache.size >= COURSEWARE_RENDER_CACHE_PAGES)) return null;

  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const buffer = { canvas, bytes, cssWidth: Math.round(cssViewport.width), cssHeight: Math.round(cssViewport.height) };
  let complete = false;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const viewport = attempt ? page.getViewport({ scale: renderScale / 2 }) : renderViewport;
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const context = canvas.getContext('2d', { alpha: false });
        if (!context || context.isContextLost?.()) throw new Error('PDF canvas unavailable');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        const task = page.render({ canvasContext: context, viewport });
        onTask(task);
        await task.promise;
        if (context.isContextLost?.()) throw new Error('PDF canvas lost');
        buffer.bytes = canvas.width * canvas.height * 4;
        break;
      } catch (error) {
        if (!valid() || error?.name === 'RenderingCancelledException' || attempt || background) throw error;
        console.warn('PDF render failed; retrying at lower resolution', error);
      }
    }
    if (!valid()) return null;
    complete = true;
    return buffer;
  } finally {
    if (!complete) releaseCoursewareBuffer(buffer);
  }
}

function cacheCoursewareBuffer(courseware, pageNumber, buffer) {
  courseware.renderCache.set(pageNumber, buffer);
  courseware.renderCacheBytes += buffer.bytes;
}

async function prefetchCoursewarePages(courseware, pageNumber, layout) {
  const generation = ++courseware.prefetchGeneration;
  const valid = () => state.courseware === courseware && generation === courseware.prefetchGeneration;
  courseware.prefetching = true;
  try {
    // Prepare forward animation first; render neighbours serially to bound work.
    for (const neighbour of [pageNumber + 1, pageNumber - 1]) {
      if (!valid()) return;
      if (neighbour < 1 || neighbour > courseware.pageCount || courseware.renderCache.has(neighbour)) continue;
      const buffer = await createCoursewarePageBuffer(courseware, neighbour, layout, valid,
        task => { courseware.prefetchTask = task; }, true);
      if (buffer && !valid()) { releaseCoursewareBuffer(buffer); return; }
      if (buffer) cacheCoursewareBuffer(courseware, neighbour, buffer);
    }
  } catch {
    // Prefetch is optional. A failed neighbour is retried by normal navigation.
  } finally {
    if (valid()) { courseware.prefetchTask = null; courseware.prefetching = false; }
  }
}

async function renderCoursewarePage() {
  const courseware = state.courseware;
  if (!courseware) {
    return;
  }

  if (!courseware.pdfDocument) {
    elements.videoStatus.textContent = `${courseware.title} 正在加载...`;
    return;
  }

  courseware.page = clamp(courseware.page, 1, courseware.pageCount);
  const pageNumber = courseware.page;
  const generation = ++courseware.renderGeneration;
  const valid = () => state.courseware === courseware && generation === courseware.renderGeneration;
  let renderTask = null;
  cancelCoursewareRender(courseware);
  cancelCoursewarePrefetch(courseware);
  const containerRect = elements.videoView.getBoundingClientRect();
  const layout = { width: containerRect.width, height: containerRect.height, outputScale: Math.min(window.devicePixelRatio || 1, 2) };
  if (layout.width <= 0 || layout.height <= 0) return;
  const cacheKey = `${layout.width}:${layout.height}:${layout.outputScale}`;
  if (courseware.renderCacheKey !== cacheKey) {
    clearCoursewareRenderCache(courseware);
    courseware.renderCacheKey = cacheKey;
  }
  for (const cachedPage of courseware.renderCache.keys()) {
    if (Math.abs(cachedPage - pageNumber) > 1) removeCoursewareCachedPage(courseware, cachedPage);
  }

  try {
    let buffer = courseware.renderCache.get(pageNumber);
    if (!buffer) {
      buffer = await createCoursewarePageBuffer(courseware, pageNumber, layout, valid, task => {
        renderTask = courseware.renderTask = task;
      });
      if (!buffer) return;
      if (!valid()) { releaseCoursewareBuffer(buffer); return; }
      cacheCoursewareBuffer(courseware, pageNumber, buffer);
    }
    if (!valid()) return;

    // No await between replacing pixels, placement and ink: browsers present
    // only the fully rendered page, with its matching annotations and viewport.
    const canvas = elements.coursewareCanvas;
    if (canvas.width !== buffer.canvas.width) canvas.width = buffer.canvas.width;
    if (canvas.height !== buffer.canvas.height) canvas.height = buffer.canvas.height;
    canvas.getContext('2d', { alpha: false }).drawImage(buffer.canvas, 0, 0);
    courseware.displayedPage = pageNumber;
    elements.videoStatus.classList.remove('courseware-error');
    elements.videoStatus.hidden = true;
    courseware.fitMode = 'width-fill';
    courseware.cssWidth = buffer.cssWidth;
    courseware.cssHeight = buffer.cssHeight;
    // 分屏字段保留（状态上报与旧端兼容），但不再参与定位：
    // 整页适应后页面不会超出容器，需要看细节时缩放平移即可。
    courseware.maxOffsetX = 0;
    courseware.maxOffsetY = 0;
    courseware.pageStepY = Math.max(1, Math.round(containerRect.height * 0.9));
    courseware.screenCount = 1;
    courseware.screen = 1;
    courseware.offsetX = 0;
    courseware.offsetY = 0;
    courseware.scale = 1;
    updateCoursewareCanvasPlacement();
    resetCoursewareViewport();

    if (state.pendingTeacherViewport) handleCoursewareImageViewport(state.pendingTeacherViewport);
    updateCoursewareStatus();
    updatePageNavButtons();
    sendCoursewareState();
    updateVideoPresentation();
    coursewareLinkControls.then(links => { if (valid()) links.render(pageNumber); });
    void prefetchCoursewarePages(courseware, pageNumber, layout);
  } catch (error) {
    if (error?.name !== 'RenderingCancelledException' && valid()) {
      showCoursewareError('课件页面渲染失败');
    }
  } finally {
    if (state.courseware === courseware && renderTask && courseware.renderTask === renderTask) {
      courseware.renderTask = null;
    }
  }
}

function loadPdfJs() {
  if (!pdfJsPromise) {
    pdfJsPromise = (async () => {
      // Older classroom browsers need the UMD build and its matching worker.
      if (typeof Promise.withResolvers === 'function') {
        try {
          const lib = await import('./vendor/pdfjs/build/pdf.min.mjs?v=5.4.530');
          lib.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/build/pdf.worker.min.mjs?v=5.4.530';
          window.pdfjsLib = lib;
          return lib;
        } catch {
          // A browser may lack module syntax support even with newer APIs.
        }
      }
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = './vendor/pdfjs/build/pdf.min.js?v=3.11.174';
        script.onload = () => { script.remove(); resolve(); };
        script.onerror = () => { script.remove(); reject(new Error('PDF component failed to load')); };
        document.head.appendChild(script);
      });
      const lib = window.pdfjsLib;
      if (!lib?.getDocument) throw new Error('PDF component is unavailable');
      lib.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/build/pdf.worker.min.js?v=3.11.174';
      window.pdfjsLib = lib;
      return lib;
    })().catch(error => {
      pdfJsPromise = null;
      throw error;
    });
  }
  return pdfJsPromise;
}

function setCoursewareScreen(screen) {
  const courseware = state.courseware;
  if (!courseware) {
    return;
  }

  courseware.screen = clamp(Math.round(screen), 1, courseware.screenCount);
  courseware.offsetX = 0;
  courseware.offsetY = offsetYForCoursewareScreen(courseware, courseware.screen);
  courseware.scale = 1;
  state.coursewarePan._activePointers.clear();
  state.coursewarePan._pinch.active = false;
  updateCoursewareCanvasPlacement();
  updateCoursewareStatus();
  sendCoursewareState();
  drawAnnotations();
}

function offsetYForCoursewareScreen(courseware, screen) {
  if (courseware.screenCount <= 1) {
    return 0;
  }
  return clamp((screen - 1) * courseware.pageStepY, 0, courseware.maxOffsetY);
}

function screenForCoursewareOffset(courseware) {
  if (courseware.screenCount <= 1 || courseware.pageStepY <= 0) {
    return 1;
  }
  return clamp(Math.round(courseware.offsetY / courseware.pageStepY) + 1, 1, courseware.screenCount);
}

// Use only existing top letterboxing; never shrink or crop a slide to make room.
function coursewareToolbarLift(height, offsetY) {
  const toolbar = elements.annotationToolbar;
  if (toolbar.hidden || toolbar.classList.contains('is-collapsed') ||
      !elements.blackboardOverlay.hidden || elements.videoView.hidden) return 0;
  const viewport = elements.videoView.getBoundingClientRect();
  const top = (viewport.height - height) / 2 + offsetY;
  const toolbarTop = toolbar.getBoundingClientRect().top - viewport.top;
  return Math.min(Math.max(0, top), Math.max(0, top + height - toolbarTop + 8));
}

function setupCoursewareToolbarClearance() {
  let frame = null;
  const update = () => {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (isCoursewarePdfVisible()) applyCoursewareImageViewTransform();
    });
  };
  // Buttons appearing, wrapping, or collapsing can change the usable bottom edge.
  new ResizeObserver(update).observe(elements.annotationToolbar);
  const observer = new MutationObserver(update);
  observer.observe(elements.annotationToolbar, { attributes: true, attributeFilter: ['class', 'hidden'] });
  observer.observe(elements.blackboardOverlay, { attributes: true, attributeFilter: ['hidden'] });
}

function updateCoursewareCanvasPlacement() {
  const courseware = state.courseware;
  if (!courseware) {
    return;
  }

  const canvas = elements.coursewareCanvas;
  const containerRect = elements.videoView.getBoundingClientRect();
  canvas.style.width = `${courseware.cssWidth}px`;
  canvas.style.height = `${courseware.cssHeight}px`;
  // 统一视口模型：画布先居中，缩放与平移统一由 transform 表达，
  // 换算方式与图片投屏完全一致，保证手机端与大屏看到同一区域。
  canvas.style.left = `${Math.round((containerRect.width - courseware.cssWidth) / 2)}px`;
  canvas.style.top = `${Math.round((containerRect.height - courseware.cssHeight) / 2)}px`;
}

/** 课件换页 / 尺寸变化后复位视口：缩放回到 1 倍，宽度充满后从页面顶部开始显示 */
function resetCoursewareViewport() {
  resetImageViewState();
  // 页面高于屏幕时从顶部开始，符合阅读顺序（与手机端 FitWidth 的复位行为一致）
  state.imageView.centerY = coursewareResetCenterY();
  applyCoursewareImageViewTransform();
}

function updateCoursewareStatus() {
  const courseware = state.courseware;
  if (!courseware) {
    return;
  }

  const pageText = `第 ${courseware.mapping?.statePages[courseware.page - 1] || courseware.page} / ${courseware.mapping?.slideCount || courseware.pageCount} 页`;
  const screenText = courseware.screenCount > 1
    ? `，第 ${courseware.screen} / ${courseware.screenCount} 屏`
    : '';
  elements.videoStatus.textContent = `${courseware.title} ${pageText}${screenText}`;
}

function sendCoursewareState() {
  const courseware = state.courseware;
  if (!courseware) {
    return;
  }

  sendMessage({
    type: 'courseware.state',
    url: courseware.url,
    presentationRevision: state.presentationRevision,
    page: courseware.page,
    pageCount: courseware.pageCount,
    conversion: courseware.mapping,
    screen: courseware.screen,
    screenCount: courseware.screenCount,
    fitMode: courseware.fitMode
  });
  reportViewerCoursewareViewport();
}

function cancelCoursewareRender(courseware) {
  if (courseware?.renderTask) {
    courseware.renderTask.cancel();
    courseware.renderTask = null;
  }
}

function destroyCoursewareDocument(courseware) {
  cancelCoursewareRender(courseware);
  if (courseware) {
    courseware.renderGeneration++;
    cancelCoursewarePrefetch(courseware);
    clearCoursewareRenderCache(courseware);
  }
  if (courseware?.loadingTask) {
    courseware.loadingTask.destroy();
    courseware.loadingTask = null;
  }
  if (courseware?.pdfDocument) {
    courseware.pdfDocument.destroy();
    courseware.pdfDocument = null;
  }
}

function clearCoursewareCanvas() {
  const canvas = elements.coursewareCanvas;
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, canvas.width, canvas.height);
  canvas.removeAttribute('style');
  canvas.width = 1;
  canvas.height = 1;
  coursewareLinkControls.then(links => links.clear());
}

function normalizePageNumber(value) {
  const page = Number(value);
  return Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
}

function handleTeacherOrientation(message) {
  const rotationDegrees = Number(message.rotationDegrees);
  if (![0, 90, 180, 270].includes(rotationDegrees)) {
    return;
  }
  // Screen sharing is the only source that reports an unknown camera and an unlocked frame.
  // It may now be portrait as well (the virtual display follows the real screen orientation).
  const screenSharing = message.cameraFacing === 'unknown' && message.frameLocked === false;
  if (state.framePresentation.screenSharing !== screenSharing) resetLockedVideoPan();

  state.videoOrientation = {
    orientation:
      message.orientation === 'landscape' || rotationDegrees === 90 || rotationDegrees === 270
        ? 'landscape'
        : 'portrait',
    rotationDegrees,
    cameraFacing: ['front', 'back'].includes(message.cameraFacing)
      ? message.cameraFacing
      : 'unknown'
  };
  state.framePresentation = {
    frameLocked: message.frameLocked === true,
    screenSharing,
    lockedFrameZoomRatio: normalizedZoomRatio(message.lockedFrameZoomRatio),
    ...normalizedLockedFrameCrop(message)
  };
  updateVideoPresentation();
}

function updateVideoPresentation() {
  // 摄像头画面的真实横竖屏以解码后的 video 尺寸为准：个别浏览器/机型对
  // WebRTC 旋转元数据的处理与手机上报不一致时，避免把竖屏画面按 landscape
  // 的 cover 规则裁掉。屏幕共享仍按手机上报的采集方向处理。
  if (!state.framePresentation.screenSharing) {
    const decodedWidth = elements.remoteVideo.videoWidth;
    const decodedHeight = elements.remoteVideo.videoHeight;
    if (decodedWidth && decodedHeight) {
      state.videoOrientation.orientation = decodedWidth >= decodedHeight ? 'landscape' : 'portrait';
    }
  }
  const localView = isLocalVideoViewEnabled();
  if (!localView) resetLockedVideoPan();
  if (state.presentationMode === 'video') {
    elements.panToolButton.hidden = !localView;
    elements.panToolButton.title = '拖动画面，双指或滚轮缩放，双击复位';
  }
  elements.videoView.dataset.orientation = state.videoOrientation.orientation;
  elements.videoView.dataset.fit = state.videoFitMode;
  elements.videoView.dataset.lockedZoomed =
    state.framePresentation.frameLocked && state.framePresentation.lockedFrameZoomRatio > 1.03
      ? 'true'
      : 'false';
  if (localView) applyLockedVideoView();
  resizeAnnotationCanvas();
  drawAnnotations();
  updateAnnotationButtons();
  updateViewTools();
}

function handleViewportResize() {
  if (state.presentationMode === 'courseware') {
    renderCoursewarePage();
    resizeAnnotationCanvas();
    // 图片尺寸随窗口变化，需按新尺寸重算缩放/平移（内部会重绘笔迹）
    if (isImageViewVisible()) {
      clampImageViewCenter();
      applyCoursewareImageViewTransform();
      reportViewerCoursewareViewport(true);
      return;
    }
    reportViewerCoursewareViewport(true);
    drawAnnotations();
    return;
  }
  updateVideoPresentation();
}

function normalizedZoomRatio(value) {
  const ratio = Number(value);
  return Number.isFinite(ratio) && ratio > 1 ? ratio : 1;
}

function normalizedLockedFrameCrop(message) {
  const cropWidth = clamp(normalizedNumber(message.lockedFrameCropWidth, 1), 0.001, 1);
  const cropHeight = clamp(normalizedNumber(message.lockedFrameCropHeight, 1), 0.001, 1);
  const cropX = clamp(normalizedNumber(message.lockedFrameCropX, 0), 0, 1 - cropWidth);
  const cropY = clamp(normalizedNumber(message.lockedFrameCropY, 0), 0, 1 - cropHeight);
  if (cropWidth <= 0 || cropHeight <= 0) {
    return fullLockedFrameCrop();
  }
  return {
    cropX,
    cropY,
    cropWidth,
    cropHeight
  };
}

function normalizedNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function fullLockedFrameCrop() {
  return {
    cropX: 0,
    cropY: 0,
    cropWidth: 1,
    cropHeight: 1
  };
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function resizeAnnotationCanvas() {
  const canvas = elements.annotationCanvas;
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(rect.width * ratio));
  const height = Math.max(1, Math.round(rect.height * ratio));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
}

// Capture determines where events are delivered, not whether the contact is
// still down. Keep one lifecycle for both canvases; document listeners continue
// an owned pointer after capture is lost (including calibrated, forwarded input).
function bindCanvasPointers(canvas, begin, move, finish) {
  const pointers = new Map();
  const delivered = new WeakSet();
  const cancel = id => {
    const last = pointers.get(id);
    if (!last) return;
    pointers.delete(id);
    finish({ type: 'pointercancel', pointerId: id, pointerType: last.pointerType, preventDefault() {} });
    runCatching(() => canvas.releasePointerCapture(id));
  };
  canvas.addEventListener('pointerdown', raw => {
    if (raw.button !== 0) return;
    // A new primary contact starts a new device sequence. Retire any release
    // the driver failed to deliver; never let stale IDs lock the canvas.
    for (const [id, previous] of pointers) {
      if (id === raw.pointerId || (raw.isPrimary && previous.pointerType === raw.pointerType)) cancel(id);
    }
    const event = TouchCalibration.eventFor(raw);
    pointers.set(event.pointerId, event);
    begin(event);
  });
  const route = raw => {
    if (delivered.has(raw) || !pointers.has(raw.pointerId)) return;
    delivered.add(raw);
    const event = TouchCalibration.eventFor(raw);
    if (event.type === 'pointermove') {
      // Mouse/pen hover after a missed release must not extend a stroke.
      if (event.pointerType !== 'touch' && event.buttons === 0) { cancel(event.pointerId); return; }
      pointers.set(event.pointerId, event);
      move(event);
    } else {
      pointers.delete(event.pointerId);
      finish(event);
      runCatching(() => canvas.releasePointerCapture(event.pointerId));
    }
  };
  for (const type of ['pointermove', 'pointerup', 'pointercancel']) {
    canvas.addEventListener(type, route);
    document.addEventListener(type, route);
  }
  const cancelAll = () => { for (const id of pointers.keys()) cancel(id); };
  window.addEventListener('blur', cancelAll);
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelAll(); });
}

function hasLocalStroke(drawing) {
  return [...drawing.activeStrokes.keys()].some(id => typeof id === 'number');
}

const handwritingTouches = new WeakMap();

function handwritingPinchPending(pointerId) {
  const gesture = handwritingTouches.get(elements.annotationCanvas);
  return gesture?.ownerId === pointerId && !gesture.blocked && !gesture.active;
}

function resetHandwritingTouches(canvas) {
  const gesture = handwritingTouches.get(canvas);
  handwritingTouches.delete(canvas);
  if (gesture) for (const id of gesture.pointers.keys()) {
    runCatching(() => canvas.releasePointerCapture(id));
  }
}

// A second infrared contact may be a thumb or dust. Keep writing until both
// fingers demonstrate a pinch; never turn an established stroke into a gesture.
function handleHandwritingTouch(event, phase, blackboard = false) {
  const canvas = blackboard ? elements.blackboardCanvas : elements.annotationCanvas;
  const drawing = blackboard ? state.blackboard : state.annotations;
  let gesture = handwritingTouches.get(canvas);
  if (phase === 'down') {
    if (event.pointerType !== 'touch' || (!gesture?.active && !['pen', 'eraser'].includes(drawing.tool))) return false;
    if (!gesture) {
      gesture = {
        pointers: new Map(), active: false, candidate: null, blocked: false,
        ownerId: null,
        startedAt: event.timeStamp, travel: 0
      };
      handwritingTouches.set(canvas, gesture);
    }
    // The writer can lift and start another stroke while a stray IR contact
    // remains down. Only a NEW down can take ownership; never promote a palm
    // on move or revive a remaining finger after a confirmed pinch.
    if (gesture.ownerId === null && !gesture.active && !hasLocalStroke(drawing)) {
      gesture.ownerId = event.pointerId;
    }
    gesture.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    runCatching(() => canvas.setPointerCapture(event.pointerId));
    if (gesture.pointers.size === 2 && !gesture.active && !gesture.blocked) {
      const ids = [...gesture.pointers.keys()];
      const start = [...gesture.pointers.values()];
      if (gesture.ownerId !== null && event.timeStamp - gesture.startedAt <= 300 &&
          gesture.travel <= 40 && pointerDist(start[0], start[1]) >= 64) {
        gesture.candidate = { ids, start, startedAt: event.timeStamp };
      } else {
        gesture.blocked = true;
      }
    }
    if (event.pointerId === gesture.ownerId && !gesture.active) return false;
    event.preventDefault();
    return true;
  }
  if (!gesture?.pointers.has(event.pointerId)) return false;
  if (phase === 'up') {
    gesture.pointers.delete(event.pointerId);
    if (gesture.candidate?.ids.includes(event.pointerId)) {
      gesture.candidate = null;
      gesture.blocked = true;
    }
    if (blackboard) state.blackboard._activePointers.delete(event.pointerId);
    if (!gesture.pointers.size) handwritingTouches.delete(canvas);
    if (!gesture.active && event.pointerId === gesture.ownerId) {
      gesture.ownerId = null;
      gesture.blocked = true;
      return false;
    }
    event.preventDefault();
    runCatching(() => canvas.releasePointerCapture(event.pointerId));
    return true;
  }
  const previous = gesture.pointers.get(event.pointerId);
  if (!gesture.active && gesture.candidate && event.timeStamp - gesture.candidate.startedAt > 400) {
    gesture.candidate = null;
    gesture.blocked = true;
  }
  const candidate = gesture.candidate;
  const before = candidate?.ids.map(id => gesture.pointers.get(id));
  gesture.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (!gesture.active && !candidate && event.pointerId === gesture.ownerId) {
    gesture.travel += Math.hypot(event.clientX - previous.x, event.clientY - previous.y);
    if (gesture.travel > 40 || event.timeStamp - gesture.startedAt > 300) gesture.blocked = true;
  }
  const after = candidate?.ids.map(id => gesture.pointers.get(id));
  if (!gesture.active && candidate && candidate.ids.includes(event.pointerId)) {
    const [a, b] = candidate.start;
    const distance = pointerDist(a, b);
    const dx = (b.x - a.x) / distance, dy = (b.y - a.y) / distance;
    const first = (after[0].x - a.x) * dx + (after[0].y - a.y) * dy;
    const second = (after[1].x - b.x) * dx + (after[1].y - b.y) * dy;
    if (Math.abs(first) >= 8 && Math.abs(second) >= 8 && first * second < 0 &&
        Math.abs(pointerDist(after[0], after[1]) - distance) >= 24) {
      gesture.active = true;
      const stroke = drawing.activeStrokes.get(gesture.ownerId);
      drawing.activeStrokes.delete(gesture.ownerId);
      if (stroke?.lineMode) hideAngleIndicator();
      if (blackboard) {
        renderBlackboard();
        updateBlackboardPageIndicator();
      } else {
        drawAnnotations();
        updateAnnotationButtons();
      }
      // The trial stroke was never synchronized. Discard it and rebase the pinch.
      event.preventDefault();
      return true;
    }
  }
  if (!gesture.active && event.pointerId === gesture.ownerId) return false;
  event.preventDefault();
  if (!gesture.active || !candidate?.ids.includes(event.pointerId)) return true;
  const distance = pointerDist(before[0], before[1]);
  if (distance < 32) return true;
  const factor = pointerDist(after[0], after[1]) / distance;
  // Drop isolated coordinate spikes instead of magnifying them into a zoom.
  if (factor < 2 / 3 || factor > 1.5) return true;
  const from = pinchCenter(before[0], before[1]);
  const to = pinchCenter(after[0], after[1]);
  if (blackboard) {
    const board = state.blackboard;
    const rect = canvas.getBoundingClientRect();
    const next = clamp(board.scale * factor, board.MIN_SCALE, board.MAX_SCALE);
    board.panX += (from.x - rect.left) / board.scale - (to.x - rect.left) / next;
    board.panY += (from.y - rect.top) / board.scale - (to.y - rect.top) / next;
    board.scale = next;
    renderBlackboard();
  } else if (currentContentKind() !== 'none') {
    zoomImageViewAt(state.imageView.scale * factor, to.x, to.y);
  } else if (isLocalVideoViewEnabled()) {
    zoomLockedVideo(factor, from, to);
  }
  return true;
}

// ---- 手写笔防误触 ----
// 带手写笔的触摸大屏会同时收到 pointerType === 'pen'（笔）和 'touch'（手掌、手指）。
// 笔在写的时候，手指 / 掌托一律不参与绘制，也不触发缩放、平移、翻页；抬笔后再屏蔽一小段时间，
// 避免掌托边缘刚离开又落下时画出杂笔。
const STYLUS_GUARD_MS = 500;
let stylusActiveUntil = 0;

function noteStylus(event) {
  if (event && event.pointerType === 'pen') stylusActiveUntil = performance.now() + STYLUS_GUARD_MS;
}

function stylusBusy() {
  return performance.now() < stylusActiveUntil;
}

/** 非手写笔的触点是否需要让开：笔正在写（或刚抬笔）时返回 true */
function absorbPalmTouch(event) {
  noteStylus(event);
  return !!event && event.pointerType !== 'pen' && stylusBusy();
}

function beginAnnotationStroke(event) {
  noteStylus(event);
  if (absorbPalmTouch(event)) return;
  if (state.courseware?.pdfDocument && state.courseware.displayedPage !== state.courseware.page) return;
  if (handleHandwritingTouch(event, 'down')) return;
  if (beginLockedVideoPan(event)) return;
  // 投屏图片 + 手型工具：走图片自身的平移/捏合，与 PDF 课件的 coursewarePan 分开
  if (beginImageGesture(event)) return;
  // 课件模式 + 手型工具：记录指针位置供捏合检测
  if (state.presentationMode === 'courseware' && state.annotations.tool === 'pan') {
    state.coursewarePan._activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (state.coursewarePan._activePointers.size >= 2) {
      abortCoursewarePan();
      startCoursewarePinch();
      return;
    }
    if (event.isPrimary) beginCoursewarePan(event);
    return;
  }
  // 同一时间只保留一笔本机笔迹；笔写期间的掌托触点已在 absorbPalmTouch 中让开
  if (hasLocalStroke(state.annotations)) return;
  startAnnotationStroke(event);
}

function startAnnotationStroke(event) {
  const point = pointerEventToSourcePoint(event);
  if (!point) {
    return;
  }
  event.preventDefault();
  // 开始画图的瞬间立即收起线型选择下拉，避免遮挡投屏画面
  elements.annotationModeMenu.classList.remove('is-open');
  elements.annotationModeButton?.setAttribute('aria-expanded', 'false');
  setMoreColorsOpen(false);
  runCatching(() => elements.annotationCanvas.setPointerCapture(event.pointerId));
  const isEraser = state.annotations.tool === 'eraser';
  const isLine = !isEraser && state.annotations.lineMode;
  if (isEraser) {
    updateEraserCursorPosition(elements.annotationEraserCursor, event, state.annotations.eraserWidth);
  }
  // 记下起笔时间，后续每个点带上相对时间戳，供速度笔锋计算线宽
  point.t = 0;
  point.p = pointerPressure(event);
  const page = currentCoursewarePage();
  const penAnchor = pageInkAnchor(page, state.annotations.penWidth);
  const videoRect = currentVideoContentRect();
  // 板擦实际擦除边长严格对齐屏幕显示的板擦光标 CSS 尺寸（按当前内容宽度折算到 2000 归一化基准）
  const eraserStrokeWidth = videoRect && videoRect.width > 0
    ? clamp((state.annotations.eraserWidth * 2000) / videoRect.width, 1, 8000)
    : state.annotations.eraserWidth;
  state.annotations.activeStrokes.set(event.pointerId, {
    pointerId: event.pointerId,
    color: isEraser ? '#000' : state.annotations.currentColor,
    // 线宽 = 画笔档位 × 大屏系数 / 本页锚定缩放：同一页粗细一致，放大后落笔更细
    width: isEraser
      ? eraserStrokeWidth
      : Math.max(1, Math.min(200, state.annotations.penWidth * VIEWER_PEN_WIDTH_SCALE / penAnchor)),
    inkZoom: penAnchor,
    isEraser: isEraser,
    mode: isEraser ? null : state.annotations.mode,
    lineMode: isLine,
    points: [point],
    startedAt: event.timeStamp,
    startScreen: isLine ? { x: event.clientX, y: event.clientY } : null,
    page
  });
  syncViewerAnnotationBegin(event.pointerId);
  scheduleAnnotationRedraw(false);
}

function continueAnnotationStroke(event) {
  noteStylus(event);
  // 已开始的笔画继续追加采样点；笔写期间新落下的掌托触点让开
  if (!state.annotations.activeStrokes.has(event.pointerId) && absorbPalmTouch(event)) return;
  if (handleHandwritingTouch(event, 'move')) return;
  if (continueLockedVideoPan(event)) return;
  // 投屏图片：正在平移/捏合时优先处理，避免中途切工具导致手势错乱
  if (continueImageGesture(event)) return;
  // 课件模式 + 手型工具：持续更新指针位置，处理捏合/平移
  if (state.presentationMode === 'courseware' && state.annotations.tool === 'pan') {
    if (!state.coursewarePan._activePointers.has(event.pointerId)) return;
    state.coursewarePan._activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (state.coursewarePan._pinch.active) {
      continueCoursewarePinch();
      return;
    }
  }
  if (state.coursewarePan.active && state.coursewarePan.pointerId === event.pointerId) {
    // 平移中检测是否出现第二指
    if (state.coursewarePan._activePointers.size >= 2) {
      abortCoursewarePan();
      startCoursewarePinch();
      return;
    }
    continueCoursewarePan(event);
    return;
  }
  const stroke = state.annotations.activeStrokes.get(event.pointerId);
  if (!stroke) {
    return;
  }
  if (stroke.isEraser) {
    updateEraserCursorPosition(elements.annotationEraserCursor, event, state.annotations.eraserWidth);
  }
  const point = pointerEventToSourcePoint(event);
  if (!point) {
    return;
  }
  event.preventDefault();
  if (stroke.lineMode) {
    const lastPoint = stroke.points.at(-1);
    if (lastPoint && Math.hypot(point.x - lastPoint.x, point.y - lastPoint.y) < 0.0005) {
      return;
    }
    // 直线模式：只保留起点与当前点，水平/竖直自动吸附，实时显示长度与夹角
    const { storagePoint, screenPoint } = computeLineSnap(stroke.points[0], point, stroke.startScreen, event);
    stroke.points = [stroke.points[0], storagePoint];
    updateAngleIndicator(stroke.startScreen, screenPoint);
    syncViewerAnnotationPoints(event.pointerId, stroke.points.at(-1));
    scheduleAnnotationRedraw(false);
    return;
  }

  // 浏览器把一帧内的多个采样点合并进同一个 pointermove（getCoalescedEvents），
  // 只取 event 本身会让笔迹变成稀疏折线——这正是"没有测试页顺滑"的原因。
  const samples = handwritingSamples(event);
  const rect = currentVideoContentRect();
  const crop = currentFrameCrop();

  let added = false;
  for (const sample of samples) {
    const samplePoint = pointerEventToSourcePoint(sample, rect, crop);
    if (!samplePoint) continue;
    const last = stroke.points.at(-1);
    if (last && Math.hypot((samplePoint.x - last.x) * rect.width / crop.width,
      (samplePoint.y - last.y) * rect.height / crop.height) < 0.5) continue;
    samplePoint.t = Math.max(0, Math.round(sample.timeStamp - (stroke.startedAt ?? sample.timeStamp)));
    samplePoint.p = pointerPressure(sample);
    stroke.points.push(samplePoint);
    // Persist every recovered sample too, so reopening/synchronizing the page
    // does not replace the smooth local stroke with a sparse polyline.
    syncViewerAnnotationPoints(event.pointerId, samplePoint);
    added = true;
  }
  if (!added) return;
  scheduleAnnotationRedraw(false);
}

function finishAnnotationStroke(event) {
  noteStylus(event);
  if (event.type === 'pointerup' && state.annotations.activeStrokes.has(event.pointerId)) {
    continueAnnotationStroke(event);
  }
  if (handleHandwritingTouch(event, 'up')) return;
  if (finishLockedVideoPan(event)) return;
  // 投屏图片：清理本次手势的指针缓存，结束平移或捏合
  if (finishImageGesture(event)) return;
  // 课件模式 + 手型工具：清理指针并处理捏合结束
  if (state.presentationMode === 'courseware' && state.annotations.tool === 'pan') {
    state.coursewarePan._activePointers.delete(event.pointerId);
    if (state.coursewarePan._pinch.active) {
      endCoursewarePinch();
      return;
    }
  }
  if (state.coursewarePan.active && state.coursewarePan.pointerId === event.pointerId) {
    finishCoursewarePan(event);
    return;
  }
  completeAnnotationStroke(event);
}

function completeAnnotationStroke(event, releaseCapture = true) {
  const stroke = state.annotations.activeStrokes.get(event.pointerId);
  if (!stroke) {
    return;
  }
  event.preventDefault();
  // A normal short touch still needs its buffered ink sent before the stroke ends.
  syncViewerAnnotationBegin(event.pointerId, true);
  if (stroke.points.length > 0) {
    state.annotations.strokes.push({
      color: stroke.color,
      width: stroke.width,
      // 本页的锚定缩放要跟着笔画保留，后续笔画才知道该按哪个比例折算
      inkZoom: stroke.inkZoom,
      isEraser: !!stroke.isEraser,
      mode: stroke.mode,
      lineMode: !!stroke.lineMode,
      points: stroke.points,
      page: stroke.page || currentCoursewarePage()
    });
  }
  state.annotations.activeStrokes.delete(event.pointerId);
  syncViewerAnnotationEnd(event.pointerId);
  if (releaseCapture) runCatching(() => elements.annotationCanvas.releasePointerCapture(event.pointerId));
  if (stroke.lineMode) hideAngleIndicator();
  drawAnnotations();
  updateAnnotationButtons();
}

function finishLockedVideoPan(event) {
  const pointers = state.lockedVideoPan.pointers;
  const ids = event ? [event.pointerId] : [...pointers.keys()];
  let handled = false;
  for (const id of ids) {
    if (!pointers.delete(id)) continue;
    handled = true;
    runCatching(() => elements.annotationCanvas.releasePointerCapture(id));
  }
  if (!pointers.size) elements.annotationCanvas.classList.remove('is-panning');
  return handled;
}

function resetLockedVideoPan() {
  finishLockedVideoPan();
  Object.assign(state.lockedVideoPan, { x: 0, y: 0, scale: 1 });
  for (const key of ['width', 'height', 'left', 'top', 'right', 'bottom', 'objectFit', 'objectPosition']) {
    elements.remoteVideo.style[key] = '';
  }
}

function lockedVideoContentRect() {
  const viewport = elements.videoView.getBoundingClientRect();
  const pan = state.lockedVideoPan;
  const vw = elements.remoteVideo.videoWidth || viewport.width || 1;
  const vh = elements.remoteVideo.videoHeight || viewport.height || 1;
  let width;
  let height;
  if (videoFitIsStretch()) {
    // 拉伸模式：画面基准尺寸就是整块视口，内容不会被裁掉，只是比例随大屏变化
    width = viewport.width * pan.scale;
    height = viewport.height * pan.scale;
  } else {
    // 保持比例 = contain：只按 min 缩放，画面完整落在视口内，比例不一致时两侧或上下留黑边。
    // 这里不能用 cover（Math.max）——16:10 的笔记本画面投到 16:9 大屏时，
    // cover 会把画面撑得比视口高，上下超出可显示范围，得拖动才看得全，与“保持比例”的预期相反。
    const fit = Math.min(viewport.width / vw, viewport.height / vh);
    width = vw * fit * pan.scale;
    height = vh * fit * pan.scale;
  }
  return { left: viewport.left + (viewport.width - width) / 2 + pan.x,
    top: viewport.top + (viewport.height - height) / 2 + pan.y, width, height };
}

function applyLockedVideoView() {
  const viewport = elements.videoView.getBoundingClientRect();
  const pan = state.lockedVideoPan;
  let rect = lockedVideoContentRect();
  // 允许双向自由移动，包括画面尚未超出屏幕时；至少保留一部分画面可见。
  const maxX = Math.max(0, (viewport.width + rect.width) / 2 - Math.min(64, rect.width / 2));
  const maxY = Math.max(0, (viewport.height + rect.height) / 2 - Math.min(64, rect.height / 2));
  pan.x = clamp(pan.x, -maxX, maxX);
  pan.y = clamp(pan.y, -maxY, maxY);
  rect = lockedVideoContentRect();
  Object.assign(elements.remoteVideo.style, { width: `${rect.width}px`, height: `${rect.height}px`,
    left: `${rect.left - viewport.left}px`, top: `${rect.top - viewport.top}px`, right: 'auto', bottom: 'auto',
    objectFit: videoFitIsStretch() ? 'fill' : 'contain', objectPosition: '50% 50%' });
  drawAnnotations();
  updateViewTools();
}

function zoomLockedVideo(factor, from, to = from) {
  const pan = state.lockedVideoPan;
  const viewport = elements.videoView.getBoundingClientRect();
  const scale = clamp(pan.scale * factor, 0.25, 5);
  const ratio = scale / pan.scale;
  pan.x = to.x - (viewport.left + viewport.width / 2) - (from.x - (viewport.left + viewport.width / 2) - pan.x) * ratio;
  pan.y = to.y - (viewport.top + viewport.height / 2) - (from.y - (viewport.top + viewport.height / 2) - pan.y) * ratio;
  pan.scale = scale;
  applyLockedVideoView();
}

function isLocalVideoViewEnabled() {
  // Every live video is independently zoomable on the large screen. The
  // source type only affects the default fit mode, never whether controls exist.
  return state.presentationMode === 'video';
}

function canControlLockedVideo() {
  return isLocalVideoViewEnabled() && state.annotations.tool === 'pan';
}

function zoomLockedVideoWheel(event) {
  if (!canControlLockedVideo()) return;
  event.preventDefault();
  const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 800 : 1);
  zoomLockedVideo(Math.exp(-clamp(delta, -500, 500) * 0.002), { x: event.clientX, y: event.clientY });
}

function resetLockedVideoOnDoubleClick(event) {
  if (!canControlLockedVideo()) return;
  event.preventDefault();
  resetLockedVideoPan();
  applyLockedVideoView();
}

// ---------- 画面适配（等比 / 拉伸）与一键复位 ----------
// 教室大屏多是 16:9，笔记本常见 16:10 / 3:2。默认等比显示会左右留黑边，字看起来更小；
// 切到拉伸后画面铺满整块大屏，笔记本上的全部内容都在屏内，只是比例会被拉开一点。
const VIDEO_FIT_STORAGE_KEY = 'myclass.videoFit.v1';

function videoFitIsStretch() {
  return state.videoFitMode === 'stretch';
}

function restoreVideoFitMode() {
  let stored = '';
  try { stored = localStorage.getItem(VIDEO_FIT_STORAGE_KEY) || ''; } catch {}
  state.videoFitMode = stored === 'stretch' ? 'stretch' : 'fit';
  elements.videoView.dataset.fit = state.videoFitMode;
}

function setVideoFitMode(mode, { persist = true } = {}) {
  state.videoFitMode = mode === 'stretch' ? 'stretch' : 'fit';
  if (persist) {
    try { localStorage.setItem(VIDEO_FIT_STORAGE_KEY, state.videoFitMode); } catch {}
  }
  elements.videoView.dataset.fit = state.videoFitMode;
  if (isLocalVideoViewEnabled()) applyLockedVideoView();
  updateViewTools();
}

function toggleVideoFitMode() {
  if (!isLocalVideoViewEnabled()) return;
  setVideoFitMode(videoFitIsStretch() ? 'fit' : 'stretch');
}

/** PDF 课件「已复位」时页面中心应处的纵向位置：页面高于屏幕而从顶部开始显示 */
function coursewareResetCenterY() {
  const courseware = state.courseware;
  if (!courseware || !(courseware.cssHeight > 0)) return 0.5;
  const rect = elements.videoView.getBoundingClientRect();
  const limitY = Math.max(0, (1 - rect.height / courseware.cssHeight) / 2);
  return 0.5 - limitY;
}

/** 当前画面是否被缩放过或拖动过（决定「复位」按钮是否可用） */
function canResetPresentationView() {
  const view = state.imageView;
  if (state.presentationMode === 'video') {
    const pan = state.lockedVideoPan;
    return Math.abs(pan.scale - 1) > 0.001 || Math.abs(pan.x) > 0.5 || Math.abs(pan.y) > 0.5;
  }
  const kind = currentContentKind();
  if (kind === 'pdf') {
    return Math.abs(view.scale - 1) > 0.001 || Math.abs(view.centerX - 0.5) > 0.001 ||
      Math.abs(view.centerY - coursewareResetCenterY()) > 0.001;
  }
  if (kind === 'image') {
    return Math.abs(view.scale - 1) > 0.001 || Math.abs(view.centerX - 0.5) > 0.001 ||
      Math.abs(view.centerY - imageViewResetCenterY()) > 0.001 || Math.abs(view.rotation) > 0.001;
  }
  return false;
}

/** 一键还原：投屏画面回到 1 倍且居中；图片 / PDF 课件回到初始适配状态 */
function resetPresentationView() {
  if (state.presentationMode === 'video') {
    resetLockedVideoPan();
    applyLockedVideoView();
  } else {
    const kind = currentContentKind();
    if (kind === 'pdf') {
      resetCoursewareViewport();
    } else if (kind === 'image') {
      resetImageView();
    }
  }
  updateViewTools();
}

function updateViewTools() {
  const videoMode = isLocalVideoViewEnabled();
  const fitButton = elements.videoFitButton;
  if (fitButton) {
    // 「等比 / 拉伸」只作用于投屏画面，课件模式下没有意义
    fitButton.hidden = !videoMode;
    const stretch = videoFitIsStretch();
    const label = stretch ? '拉伸' : '等比';
    if (fitButton.textContent !== label) fitButton.textContent = label;
    fitButton.classList.toggle('is-active', stretch);
    fitButton.setAttribute('aria-pressed', String(stretch));
    fitButton.title = stretch
      ? '当前为拉伸显示：画面铺满整块大屏，比例会略有变化；再点一次恢复等比显示'
      : '笔记本与大屏比例不同时会出现黑边，点此拉伸画面铺满整屏（内容仍全部可见）';
  }
  const resetButton = elements.resetViewButton;
  if (resetButton) {
    const available = videoMode || currentContentKind() !== 'none';
    resetButton.hidden = !available;
    const disabled = !available || !canResetPresentationView();
    if (resetButton.disabled !== disabled) resetButton.disabled = disabled;
  }
}

function beginLockedVideoPan(event) {
  if (state.presentationMode !== 'video' || state.annotations.tool !== 'pan') return false;
  // Consume hand-tool input so it cannot fall through to annotation drawing.
  event.preventDefault();
  if (!isLocalVideoViewEnabled()) return true;
  elements.annotationCanvas.setPointerCapture(event.pointerId);
  state.lockedVideoPan.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  resetSafePinch(state.lockedVideoPan, state.lockedVideoPan.pointers);
  elements.annotationCanvas.classList.add('is-panning');
  return true;
}

function continueLockedVideoPan(event) {
  const pan = state.lockedVideoPan;
  const previous = pan.pointers.get(event.pointerId);
  if (!previous) return false;
  event.preventDefault();
  const before = [...pan.pointers.values()];
  pan.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (before.length >= 2) {
    const step = stepSafePinch(pan, pan.pointers);
    zoomLockedVideo(step.factor, step.center, { x: step.center.x + step.dx, y: step.center.y + step.dy });
  } else {
    pan.x += event.clientX - previous.x;
    pan.y += event.clientY - previous.y;
    applyLockedVideoView();
  }
  return true;
}

function beginCoursewarePan(event) {
  const courseware = state.courseware;
  if (!courseware) return;
  const scale = courseware.scale || 1;
  const effectiveMaxX = Math.max(0, courseware.cssWidth * scale - elements.videoView.getBoundingClientRect().width);
  const effectiveMaxY = Math.max(0, courseware.cssHeight * scale - elements.videoView.getBoundingClientRect().height);
  if (effectiveMaxX <= 0 && effectiveMaxY <= 0) return;
  event.preventDefault();
  elements.annotationCanvas.setPointerCapture(event.pointerId);
  state.coursewarePan.active = true;
  state.coursewarePan.pointerId = event.pointerId;
  state.coursewarePan.startX = event.clientX;
  state.coursewarePan.startY = event.clientY;
  state.coursewarePan.startOffsetX = courseware.offsetX;
  state.coursewarePan.startOffsetY = courseware.offsetY;
  elements.annotationCanvas.classList.add('is-panning');
}

function continueCoursewarePan(event) {
  const courseware = state.courseware;
  if (!courseware) return;
  event.preventDefault();
  const scale = courseware.scale || 1;
  const deltaX = event.clientX - state.coursewarePan.startX;
  const deltaY = event.clientY - state.coursewarePan.startY;
  const effectiveMaxX = Math.max(0, courseware.cssWidth * scale - elements.videoView.getBoundingClientRect().width);
  const effectiveMaxY = Math.max(0, courseware.cssHeight * scale - elements.videoView.getBoundingClientRect().height);
  courseware.offsetX = clamp(
    state.coursewarePan.startOffsetX - deltaX,
    0,
    effectiveMaxX
  );
  courseware.offsetY = clamp(
    state.coursewarePan.startOffsetY - deltaY,
    0,
    effectiveMaxY
  );
  courseware.screen = screenForCoursewareOffset(courseware);
  updateCoursewareCanvasPlacement();
  updateCoursewareStatus();
  drawAnnotations();
}

function finishCoursewarePan(event) {
  event.preventDefault();
  runCatching(() => elements.annotationCanvas.releasePointerCapture(event.pointerId));
  state.coursewarePan.active = false;
  state.coursewarePan.pointerId = null;
  elements.annotationCanvas.classList.remove('is-panning');
  sendCoursewareState();
}

// 取消当前课件平移（不清除指针捕捉，由后续操作接管）
function abortCoursewarePan() {
  if (!state.coursewarePan.active) return;
  state.coursewarePan.active = false;
  state.coursewarePan.pointerId = null;
  elements.annotationCanvas.classList.remove('is-panning');
}

// 启动课件双指缩放
function startCoursewarePinch() {
  const pointers = [...state.coursewarePan._activePointers.values()];
  if (pointers.length < 2) return;
  const courseware = state.courseware;
  if (!courseware) return;
  const r = elements.videoView.getBoundingClientRect();
  const dist = pointerDist(pointers[0], pointers[1]);
  const center = pinchCenter(pointers[0], pointers[1]);

  resetSafePinch(state.coursewarePan._pinch, state.coursewarePan._activePointers);
  state.coursewarePan._pinch.active = true;
  state.coursewarePan._pinch.startDist = dist > 0 ? dist : 1;
  state.coursewarePan._pinch.startScale = courseware.scale || 1;
  state.coursewarePan._pinch.startOffsetX = courseware.offsetX;
  state.coursewarePan._pinch.startOffsetY = courseware.offsetY;
  state.coursewarePan._pinch.centerX = center.x - r.left;
  state.coursewarePan._pinch.centerY = center.y - r.top;
  elements.annotationCanvas.classList.add('is-pinching');
}

// 持续课件双指缩放（以捏合中心为焦点，CSS transform 坐标系）
function continueCoursewarePinch() {
  const pointers = [...state.coursewarePan._activePointers.values()];
  if (pointers.length < 2) {
    endCoursewarePinch();
    return;
  }
  const courseware = state.courseware;
  if (!courseware) return;
  const r = elements.videoView.getBoundingClientRect();
  const step = stepSafePinch(state.coursewarePan._pinch, state.coursewarePan._activePointers);
  const oldScale = courseware.scale || 1;
  const newScale = clamp(oldScale * step.factor, state.coursewarePan.MIN_SCALE, state.coursewarePan.MAX_SCALE);
  const factor = newScale / oldScale - 1;
  courseware.offsetX += (step.center.x - r.left + courseware.offsetX) * factor - step.dx;
  courseware.offsetY += (step.center.y - r.top + courseware.offsetY) * factor - step.dy;
  courseware.scale = newScale;
  courseware.offsetX = clamp(courseware.offsetX, 0, Math.max(0, courseware.cssWidth * newScale - r.width));
  courseware.offsetY = clamp(courseware.offsetY, 0, Math.max(0, courseware.cssHeight * newScale - r.height));
  updateCoursewareCanvasPlacement();
  drawAnnotations();
}

// 结束课件双指缩放
function endCoursewarePinch() {
  const wasActive = state.coursewarePan._pinch.active;
  state.coursewarePan._pinch.active = false;
  state.coursewarePan._pinch.startDist = 0;
  elements.annotationCanvas.classList.remove('is-pinching');
  if (!wasActive) return;

  const courseware = state.courseware;
  if (!courseware) return;

  // 缩放结束后钳位偏移到合法范围
  const scale = courseware.scale || 1;
  const containerW = elements.videoView.getBoundingClientRect().width;
  const containerH = elements.videoView.getBoundingClientRect().height;
  const effMaxX = Math.max(0, courseware.cssWidth * scale - containerW);
  const effMaxY = Math.max(0, courseware.cssHeight * scale - containerH);
  courseware.offsetX = clamp(courseware.offsetX, 0, effMaxX);
  courseware.offsetY = clamp(courseware.offsetY, 0, effMaxY);

  updateCoursewareCanvasPlacement();
  drawAnnotations();
  if (courseware.screenCount > 1) {
    courseware.screen = screenForCoursewareOffset(courseware);
    updateCoursewareStatus();
  }

  // 若仍有剩余单指，启动平移接续
  if (state.coursewarePan._activePointers.size === 1) {
    const [pointerId, pt] = [...state.coursewarePan._activePointers][0];
    elements.annotationCanvas.setPointerCapture(pointerId);
    state.coursewarePan.active = true;
    state.coursewarePan.pointerId = pointerId;
    state.coursewarePan.startX = pt.x;
    state.coursewarePan.startY = pt.y;
    state.coursewarePan.startOffsetX = courseware.offsetX;
    state.coursewarePan.startOffsetY = courseware.offsetY;
    elements.annotationCanvas.classList.add('is-panning');
  }
}

function undoAnnotationStroke() {
  flushTeacherActiveStrokes();
  // 只撤销当前页的最后一笔，其它页的标注不受影响
  if (!removeStrokesForCurrentPage(false)) return;
  drawAnnotations();
  updateAnnotationButtons();
  syncViewerAnnotationUndo();
}

function clearAnnotations() {
  flushTeacherActiveStrokes();
  // 只清空当前页，其它页的标注保留（关闭课件时用 resetAnnotations 全清）
  if (!removeStrokesForCurrentPage(true)) return;
  state.annotations.activeStrokes.clear();
  drawAnnotations();
  updateAnnotationButtons();
  syncViewerAnnotationClear();
}

function resetAnnotations() {
  resetHandwritingTouches(elements.annotationCanvas);
  state.annotations.strokes = [];
  state.annotations.images = [];
  state.annotations.cleared = {};
  state.annotations.activeStrokes.clear();
  drawAnnotations();
  updateAnnotationButtons();
}

function updateEraserCursorPosition(cursor, event, size) {
  if (!cursor || !event) return;
  if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
    cursor.style.left = event.clientX + 'px';
    cursor.style.top = event.clientY + 'px';
  }
  cursor.style.width = size + 'px';
  cursor.style.height = size + 'px';
}

function updateModeMenuIconColor(menu, color) {
  if (!menu) return;
  menu.querySelectorAll('svg line, svg path').forEach((shape) => {
    shape.setAttribute('stroke', color);
  });
}

function renderModeIndicatorButton(button, mode, color, active) {
  if (!button) return;
  const key = Object.prototype.hasOwnProperty.call(PEN_MODE_META, mode) ? mode : 'solid';
  const meta = PEN_MODE_META[key];
  button.dataset.mode = key;
  button.classList.toggle('is-active', !!active);
  button.title = `笔刷：${meta.title}（点击切换）`;
  button.setAttribute('aria-label', `笔刷：${meta.title}`);
  const svg = button.querySelector('svg');
  if (svg) {
    svg.innerHTML = meta.svg;
    svg.querySelectorAll('line, path').forEach((shape) => shape.setAttribute('stroke', color || '#f4fbff'));
  }
  const label = button.querySelector('.pen-mode-label');
  if (label) label.textContent = meta.short;
}

function setAnnotationColor(color) {
  if (!color) {
    return;
  }
  state.annotations.currentColor = color;
  setAnnotationTool('pen');
  updateAnnotationColorButtons();
  updateAnnotationModeButtons();
  updateModeMenuIconColor(elements.annotationModeMenu, color);
}

function setAnnotationMode(mode) {
  state.annotations.mode = Object.prototype.hasOwnProperty.call(PEN_MODE_META, mode) ? mode : 'solid';
  setAnnotationTool('pen');
  updateAnnotationModeButtons();
}

function updateAnnotationModeButtons() {
  if (elements.annotationModeMenu) {
    elements.annotationModeMenu.querySelectorAll('.toolbar-dropdown-item[data-mode]').forEach((button) => {
      const active = button.dataset.mode === state.annotations.mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }
  renderModeIndicatorButton(
    elements.annotationModeButton,
    state.annotations.mode,
    state.annotations.currentColor,
    state.annotations.tool === 'pen'
  );
}

/** 笔画粗细三档：图标上的三条线按当前档位高亮，不占用文字宽度 */
const PEN_WIDTH_LABELS = ['细', '中', '粗'];
const PEN_WIDTH_STORAGE_KEY = 'myclass.penWidth';

function annotationPenWidthIndex() {
  const index = PEN_WIDTH_LEVELS.indexOf(state.annotations.penWidth);
  return index >= 0 ? index : 1;
}

function renderAnnotationPenWidth() {
  const index = annotationPenWidthIndex();
  const label = `笔画粗细：${PEN_WIDTH_LABELS[index]}（点击切换）`;
  // 课件工具栏与黑板工具栏共用同一个档位，两个按钮一起刷新
  document.querySelectorAll('.pen-width-button').forEach((button) => {
    button.querySelectorAll('line').forEach((line, i) => line.setAttribute('opacity', i === index ? '1' : '.35'));
    button.title = label;
    button.setAttribute('aria-label', label);
  });
}

function setAnnotationPenWidth(width, { persist = true } = {}) {
  const index = PEN_WIDTH_LEVELS.indexOf(width);
  state.annotations.penWidth = PEN_WIDTH_LEVELS[index >= 0 ? index : 1];
  if (persist) {
    try { localStorage.setItem(PEN_WIDTH_STORAGE_KEY, String(state.annotations.penWidth)); } catch {}
  }
  renderAnnotationPenWidth();
}

function cycleAnnotationPenWidth() {
  const next = (annotationPenWidthIndex() + 1) % PEN_WIDTH_LEVELS.length;
  setAnnotationPenWidth(PEN_WIDTH_LEVELS[next]);
}

function restoreAnnotationPenWidth() {
  let stored = NaN;
  try { stored = Number(localStorage.getItem(PEN_WIDTH_STORAGE_KEY)); } catch {}
  state.annotations.penWidth = PEN_WIDTH_LEVELS.includes(stored) ? stored : PEN_WIDTH_LEVELS[1];
  renderAnnotationPenWidth();
}

function updateLineToggleButtons() {  if (elements.annotationLineToggle) {
    elements.annotationLineToggle.textContent = state.annotations.lineMode ? '曲线' : '直线';
    elements.annotationLineToggle.classList.toggle('is-active', state.annotations.lineMode);
  }
  if (elements.blackboardLineToggle) {
    elements.blackboardLineToggle.textContent = state.blackboard.lineMode ? '曲线' : '直线';
    elements.blackboardLineToggle.classList.toggle('is-active', state.blackboard.lineMode);
  }
}

// Only position open popups on interaction/rotation. Toolbar layout is pure CSS;
// popups need this small edge correction in Safari versions without CSS anchors.
function setupToolbarMenus() {
  const bars = [elements.annotationToolbar, document.querySelector('.blackboard-toolbar')];
  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      for (const bar of bars) {
        for (const menu of bar.querySelectorAll('.toolbar-dropdown-menu.is-open')) {
          if (!menu.getClientRects().length) continue;
          menu.style.removeProperty('--toolbar-menu-shift');
          const bounds = menu.getBoundingClientRect();
          const shift = Math.max(8 - bounds.left, Math.min(0, document.documentElement.clientWidth - 8 - bounds.right));
          if (shift) menu.style.setProperty('--toolbar-menu-shift', `${shift}px`);
        }
      }
    });
  };
  // Capture also sees color/menu handlers which stop propagation.
  bars.forEach(bar => bar.addEventListener('click', schedule, true));
  window.addEventListener('resize', schedule);
}

/** 工具栏最右侧的“>”按钮：暂时收起工具栏，避免挡住投屏画面 */
function setupToolbarCollapse(toolbar, button) {
  if (!toolbar || !button) return;
  // 收起工具栏时，屏幕上其余常驻浮层（左上角时间、右上角连接码、
  // 网页课件顶部按钮条、等待提示等）也要一起收起，屏幕上只留这个展开按钮。
  // 条件里带上"工具栏与投屏视图都可见"：回到首页或工具栏被整体隐藏时，
  // 这个类自动失效，不会出现时间/连接码被忘在隐藏状态又没地方展开的死局。
  const syncChrome = () => {
    const collapsed = toolbar.classList.contains('is-collapsed') && !toolbar.hidden && !elements.videoView.hidden;
    document.body.classList.toggle('toolbar-chrome-collapsed', collapsed);
  };
  new MutationObserver(syncChrome).observe(elements.videoView, { attributes: true, attributeFilter: ['hidden'] });
  new MutationObserver(syncChrome).observe(toolbar, { attributes: true, attributeFilter: ['hidden'] });
  const toggle = () => {
    const collapsed = toolbar.classList.toggle('is-collapsed');
    button.textContent = collapsed ? '<' : '>';
    button.setAttribute('aria-expanded', String(!collapsed));
    const label = collapsed ? '展开工具栏' : '收起工具栏';
    button.setAttribute('aria-label', label);
    button.title = label;
    syncChrome();
  };
  // 触屏（尤其教室大屏用的红外触摸框）上 click 常常不可靠：
  // 手指轻微滑移被当成滚动、红外框多报一个触点变成"捏合"，浏览器就不再派发 click，
  // 于是要连点好几次。这里完全自己判定一次"短按":
  //   · 只认第一个按下去的手指（后面多出来的触点忽略，不当作捏合取消）；
  //   · 位移不超过 32px、按下不超过 1.5s 就算一次有效点按；
  //   · 抬起丢了（pointercancel）也照算，红外框偶尔会吞掉抬起事件。
  // 不做时间防抖：人手"收起后又马上展开"是正常操作，不能被吞掉。
  let downId = null;
  let downX = 0;
  let downY = 0;
  let downAt = 0;
  let moved = false;
  button.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (downId !== null) return;
    downId = event.pointerId;
    downX = event.clientX;
    downY = event.clientY;
    downAt = performance.now();
    moved = false;
    try { button.setPointerCapture(event.pointerId); } catch { /* 不支持就算了 */ }
  });
  button.addEventListener('pointermove', (event) => {
    if (downId === null || event.pointerId !== downId || moved) return;
    if (Math.hypot(event.clientX - downX, event.clientY - downY) > 32) moved = true;
  });
  const finishPointer = (event, cancelled) => {
    if (downId === null || event.pointerId !== downId) return;
    const elapsed = performance.now() - downAt;
    downId = null;
    if (moved || elapsed > 1500) return;
    if (!cancelled) {
      if (Math.hypot(event.clientX - downX, event.clientY - downY) > 32) return;
      event.preventDefault();
    }
    toggle();
  };
  button.addEventListener('pointerup', (event) => finishPointer(event, false));
  button.addEventListener('pointercancel', (event) => finishPointer(event, true));
  button.addEventListener('click', (event) => {
    // 键盘（Enter / 空格）触发时 detail 为 0；不支持 PointerEvent 的旧浏览器也走这里。
    if (event.detail !== 0 && window.PointerEvent) return;
    toggle();
  });
}
function setupEraserSizeMenu(button, settings, selectEraser, cursor) {
  const wrapper = document.createElement('div');
  wrapper.className = 'toolbar-dropdown eraser-size-dropdown';
  button.before(wrapper);
  wrapper.append(button);
  const menu = document.createElement('div');
  menu.className = 'toolbar-dropdown-menu eraser-size-menu';
  menu.id = button.id + 'SizeMenu';
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-label', '板擦大小');
  wrapper.append(menu);
  button.setAttribute('aria-controls', menu.id);
  button.setAttribute('aria-expanded', 'false');
  const close = () => {
    menu.classList.remove('is-open');
    button.setAttribute('aria-expanded', 'false');
  };
  const update = () => {
    menu.querySelectorAll('button').forEach(option => {
      const selected = Number(option.dataset.size) === settings.eraserWidth;
      option.classList.toggle('is-active', selected);
      option.setAttribute('aria-pressed', String(selected));
    });
    cursor.style.width = settings.eraserWidth + 'px';
    cursor.style.height = settings.eraserWidth + 'px';
  };
  for (const [label, size] of [['小', 20], ['中', 40], ['大', 80]]) {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'toolbar-dropdown-item';
    option.dataset.size = String(size);
    option.textContent = label;
    option.setAttribute('aria-label', label + '号板擦');
    option.addEventListener('click', () => {
      settings.eraserWidth = size;
      selectEraser();
      update();
      close();
    });
    menu.append(option);
  }
  button.addEventListener('click', () => {
    const open = !menu.classList.contains('is-open');
    selectEraser();
    update();
    menu.classList.toggle('is-open', open);
    button.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', event => { if (!wrapper.contains(event.target)) close(); });
  wrapper.addEventListener('keydown', event => {
    if (event.key === 'Escape') { close(); button.focus(); }
  });
  update();
}

function setAnnotationTool(tool) {
  state.annotations.tool = (tool === 'pan' || tool === 'eraser') ? tool : 'pen';
  // 离开手型工具时清理可能残留的图片平移/捏合，避免指针缓存影响后续画笔
  if (state.annotations.tool !== 'pan') {
    finishLockedVideoPan();
    abortImagePan();
    state.imageView._activePointers.clear();
    state.imageView._pinch.active = false;
    state.imageView._pinch.startDist = 0;
    elements.annotationCanvas.classList.remove('is-panning', 'is-pinching');
  }
  updateAnnotationToolButtons();
  updateHtmlCoursewareInteraction();
}

function updateAnnotationToolButtons() {
  const isPan = state.annotations.tool === 'pan';
  const isEraser = state.annotations.tool === 'eraser';
  // 画笔按钮已整合至颜色选择交互中
  if (elements.penToolButton) elements.penToolButton.hidden = true;
  elements.panToolButton.classList.toggle('is-active', isPan);
  elements.annotationEraserButton.classList.toggle('is-active', isEraser);
  elements.annotationCanvas.classList.toggle('is-pan-tool', isPan);
  elements.annotationCanvas.classList.toggle('is-eraser', isEraser);
  // 非画笔模式只移除调色盘选中圈，调色盘保持可见
  if (isPan || isEraser) {
    elements.annotationColorButtons.forEach((btn) => btn.classList.remove('is-active'));
  } else {
    updateAnnotationColorButtons();
  }
  updateAnnotationModeButtons();
  if (!isEraser) {
    elements.annotationEraserCursor.style.display = 'none';
  } else {
    elements.annotationEraserCursor.style.display = 'block';
  }
}

function updateAnnotationButtons() {
  const hasStrokes = strokesForCurrentPage().length > 0;
  elements.undoAnnotationButton.disabled = !hasStrokes && !state.annotations.cleared?.[currentCoursewarePage()]?.length;
  elements.clearAnnotationButton.disabled = !hasStrokes;
  updateViewTools();
}

function setMoreColorsOpen(open) {
  elements.annotationMoreColorsMenu.classList.toggle('is-open', open);
  elements.annotationMoreColorsButton.setAttribute('aria-expanded', String(open));
}

function setBlackboardMoreColorsOpen(open) {
  elements.blackboardMoreColorsMenu.classList.toggle('is-open', open);
  elements.blackboardMoreColorsButton.setAttribute('aria-expanded', String(open));
}

function updateAnnotationColorButtons() {
  elements.annotationColorButtons.forEach((button) => {
    button.classList.toggle('is-active', button.dataset.color === state.annotations.currentColor);
  });
  const extraColor = ['#E87500', '#7B2CBF', '#222222', '#FFFFFF'].includes(state.annotations.currentColor);
  elements.annotationMoreColorsButton.classList.toggle(
    'is-active',
    state.annotations.currentColor === '#00843D' || extraColor
  );
  elements.annotationMoreColorsButton.style.setProperty(
    '--annotation-selection-ring',
    extraColor ? state.annotations.currentColor : '#FFFFFF'
  );
  const selected = elements.annotationColorButtons.find(button => button.dataset.color === state.annotations.currentColor);
  elements.annotationMoreColorsButton.title = `点击选择深绿色线型，再次点击展开其他颜色（当前：${selected?.getAttribute('aria-label') || '深绿色'}）`;
}

/**
 * 指针压力（0~1）。手写笔给真实压力；红外触摸 / 鼠标固定 0.5，
 * 大屏用稳定等宽曲线绘制这类无压感笔迹。
 */
function pointerPressure(event) {
  if (!event || event.pointerType !== 'pen') return 0.5;
  const value = Number(event.pressure);
  if (!Number.isFinite(value) || value <= 0) return 0.5;
  return clamp(value, 0.01, 1);
}

function handwritingSamples(event) {
  let samples = [];
  try { samples = event.getCoalescedEvents?.() || []; } catch { /* Unsupported driver. */ }
  // Some drivers omit the dispatched endpoint from their coalesced batch.
  const last = samples.at(-1);
  if (!last || last.clientX !== event.clientX || last.clientY !== event.clientY) {
    samples = [...samples, event];
  }
  return samples;
}

function pointerEventToSourcePoint(event, videoRect = currentVideoContentRect(), crop = currentFrameCrop()) {
  if (!videoRect || videoRect.width <= 0 || videoRect.height <= 0) {
    return null;
  }
  const videoX = (event.clientX - videoRect.left) / videoRect.width;
  const videoY = (event.clientY - videoRect.top) / videoRect.height;
  if (videoX < 0 || videoX > 1 || videoY < 0 || videoY > 1) {
    return null;
  }
  return {
    x: clamp(crop.x + videoX * crop.width, 0, 1),
    y: clamp(crop.y + videoY * crop.height, 0, 1)
  };
}

// Completed ink is rasterized only after edits or viewport changes. Live input
// shares one animation frame and composites onto this base, including erasers.
function scheduleBlackboardRedraw() {
  if (blackboardInkFrame) return;
  blackboardInkFrame = requestAnimationFrame(() => {
    blackboardInkFrame = 0;
    renderBlackboard(false);
  });
}

function prepareInkCache(cache, canvas, key, rebuild, paint) {
  if (rebuild || cache.key !== key) {
    if (cache.canvas.width !== canvas.width) cache.canvas.width = canvas.width;
    if (cache.canvas.height !== canvas.height) cache.canvas.height = canvas.height;
    const context = cache.canvas.getContext('2d');
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    paint(context);
    cache.key = key;
  }
}

function drawAnnotations(rebuild = true) {
  updateTeacherHoverPointer();
  if (rebuild) annotationInkCache.key = null;
  resizeAnnotationCanvas();
  const canvas = elements.annotationCanvas;
  const context = canvas.getContext('2d');
  const canvasRect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, canvasRect.width, canvasRect.height);

  const videoRect = currentVideoContentRect();
  if (!videoRect) {
    return;
  }

  const crop = currentFrameCrop();
  // 课件按页保存笔迹：只绘制属于当前页的标注，翻页后自动切换
  const page = state.courseware?.displayedPage || currentCoursewarePage();
  const key = JSON.stringify([canvas.width, canvas.height, ratio, canvasRect.left, canvasRect.top,
    videoRect.left, videoRect.top, videoRect.width, videoRect.height, crop, page]);
  prepareInkCache(annotationInkCache, canvas, key, rebuild, base => {
    base.setTransform(ratio, 0, 0, ratio, 0, 0);
    for (const stroke of state.annotations.strokes) {
      if (stroke.page && stroke.page !== page) continue;
      drawAnnotationStroke(base, stroke, canvasRect, videoRect, crop);
    }
  });
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.drawImage(annotationInkCache.canvas, 0, 0);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  for (const stroke of state.annotations.activeStrokes.values()) {
    drawAnnotationStroke(context, stroke, canvasRect, videoRect, crop);
  }
  const pageImages = (state.annotations.images || []).filter(img => !img.page || img.page === page);
  if (pageImages.length) {
    context.save();
    context.globalCompositeOperation = 'destination-over';
    for (const img of pageImages) {
      const el = state.annotations.imageCache.get(img.url);
      if (!el || !(el.naturalWidth || el.width)) continue;
      context.drawImage(
        el,
        (videoRect.left - canvasRect.left) + img.x * videoRect.width,
        (videoRect.top - canvasRect.top) + img.y * videoRect.height,
        img.w * videoRect.width,
        img.h * videoRect.height
      );
    }
    context.restore();
  }
}

// ---- 手写笔宽 ----
// 线宽曲线、采样去重与平滑都在 web/inkRenderer.js（iOS / Android 用同一套参数移植），
// 这里只负责把「归一化坐标 → 画布像素」映射好再交给它。

/**
 * 把可变宽度的折线画成一个闭合轮廓再填充：一次 fill 完成整笔，
 * 比逐段 stroke 便宜得多（大屏每帧要重绘全页笔迹）。
 * @param {Array<{x:number,y:number,w:number}>} pts 画布坐标 + 该点线宽
 */
function traceInkOutline(context, pts) {
  const cleaned = [];
  for (const point of pts) {
    const last = cleaned[cleaned.length - 1];
    if (last && Math.abs(last.x - point.x) < 0.01 && Math.abs(last.y - point.y) < 0.01) {
      last.w = point.w;
      continue;
    }
    cleaned.push({ x: point.x, y: point.y, w: point.w });
  }
  if (cleaned.length === 0) return;
  if (cleaned.length === 1) {
    const only = cleaned[0];
    context.beginPath();
    context.arc(only.x, only.y, Math.max(only.w / 2, 0.5), 0, Math.PI * 2);
    context.fill();
    return;
  }

  const n = cleaned.length;
  const left = new Array(n);
  const right = new Array(n);
  for (let i = 0; i < n; i++) {
    const point = cleaned[i];
    const half = point.w / 2;
    let ox;
    let oy;
    if (i === 0) {
      const dx = cleaned[1].x - point.x;
      const dy = cleaned[1].y - point.y;
      const len = Math.hypot(dx, dy) || 1;
      ox = (-dy / len) * half;
      oy = (dx / len) * half;
    } else if (i === n - 1) {
      const dx = point.x - cleaned[i - 1].x;
      const dy = point.y - cleaned[i - 1].y;
      const len = Math.hypot(dx, dy) || 1;
      ox = (-dy / len) * half;
      oy = (dx / len) * half;
    } else {
      // 斜接：两条相邻线段法线的角平分线，长度 1/cos(θ/2)，角度过大时截断，避免尖刺
      const ax = point.x - cleaned[i - 1].x;
      const ay = point.y - cleaned[i - 1].y;
      const bx = cleaned[i + 1].x - point.x;
      const by = cleaned[i + 1].y - point.y;
      const la = Math.hypot(ax, ay) || 1;
      const lb = Math.hypot(bx, by) || 1;
      const n1x = -ay / la;
      const n1y = ax / la;
      const n2x = -by / lb;
      const n2y = bx / lb;
      const dot = n1x * n2x + n1y * n2y;
      const k = Math.max(1 + dot, 0.4);
      ox = ((n1x + n2x) / k) * half;
      oy = ((n1y + n2y) / k) * half;
    }
    left[i] = { x: point.x + ox, y: point.y + oy };
    right[i] = { x: point.x - ox, y: point.y - oy };
  }

  context.beginPath();
  context.moveTo(left[0].x, left[0].y);
  for (let i = 1; i < n; i += 1) context.lineTo(left[i].x, left[i].y);
  for (let i = n - 1; i >= 0; i -= 1) context.lineTo(right[i].x, right[i].y);
  context.closePath();
  context.fill();
}

/** 判断整笔是否有真实压感（首点偏离 0.5 或跨度 >= 0.015 即启用，消除起笔中途切分支的闪动） */
function strokeHasPressure(points) {
  if (globalThis.InkRenderer?.hasRealPressure) return globalThis.InkRenderer.hasRealPressure(points);
  let min = 1;
  let max = 0;
  let nonDefault = false;
  for (const point of points) {
    const value = Number(point.p);
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
    if (Math.abs(value - 0.5) >= 0.015) nonDefault = true;
  }
  return points.length > 0 && (max - min >= 0.015 || nonDefault);
}

/** perfect-freehand 参数：线宽由 InkRenderer 算好后以压力形式传入，这里只负责描边形状 */
function freehandOptions(size) {
  return {
    size,
    thinning: InkRenderer.constants.THINNING,
    smoothing: 0.5,
    streamline: 0.5,
    simulatePressure: false,
    start: { taper: 0, cap: true },
    end: { taper: 0, cap: true },
    last: true
  };
}

/** 把 InkRenderer.prepare() 的结果画到画布上；perfect-freehand 未就绪时退回可变宽度轮廓 */
function paintFreehand(context, prepared) {
  if (!prepared) return false;
  if (freehandStroke && prepared.points.length >= 2) {
    const outline = freehandStroke(prepared.points, freehandOptions(prepared.size));
    if (outline.length > 1) {
      context.beginPath();
      outline.forEach(([x, y], index) => (index === 0 ? context.moveTo(x, y) : context.lineTo(x, y)));
      context.closePath();
      context.fill();
      return true;
    }
  }
  if (prepared.source.length >= 2) {
    // 兜底：用同一份线宽画可变宽度轮廓，粗细曲线与 perfect-freehand 一致
    traceInkOutline(context, prepared.source.map((point, index) => ({
      x: point.x, y: point.y, w: prepared.widths[index]
    })));
    return true;
  }
  const only = prepared.source[0] || prepared.points[0];
  if (!only) return false;
  context.beginPath();
  context.arc(only.x, only.y, Math.max(prepared.size / 2, 0.5), 0, Math.PI * 2);
  context.fill();
  return true;
}

/**
 * 手写笔迹：先由 InkRenderer 做像素级去重 / 平滑 / 线宽曲线，再交给 perfect-freehand
 * 生成轮廓（MIT，Excalidraw 同款）。模块还没加载完或加载失败时用同一份线宽退回
 * traceInkOutline，保证不出现"整笔消失"。
 *
 * 有压感、无压感（红外屏 / 手指 / 电容笔）走的是同一条路径：无压感时线宽由书写速度
 * 决定，而不是降级成等宽直线——这是教室里最常见的情况。
 */
function drawFreehandStroke(context, stroke, canvasRect, videoRect, crop, width = stroke.width) {
  const hasPressure = strokeHasPressure(stroke.points);
  let run = [];
  const flush = () => {
    if (run.length === 0) return;
    paintFreehand(context, InkRenderer.prepare(run, width));
    run = [];
  };
  for (let i = 0; i < stroke.points.length; i += 1) {
    const canvasPoint = sourcePointToCanvasPoint(stroke.points[i], canvasRect, videoRect, crop);
    if (!canvasPoint.visible) {
      flush();
      continue;
    }
    run.push({
      x: canvasPoint.x,
      y: canvasPoint.y,
      p: hasPressure ? clamp(Number(stroke.points[i].p) || 0.5, 0, 1) : 0.5,
      t: Number(stroke.points[i].t) || 0
    });
  }
  flush();
}

/** 电子黑板：世界像素坐标，直接进同一条手写管线 */
function drawBlackboardFreehand(ctx, stroke) {
  const hasPressure = strokeHasPressure(stroke.points);
  paintFreehand(ctx, InkRenderer.prepare(stroke.points.map(point => ({
    x: point.x,
    y: point.y,
    p: hasPressure ? clamp(Number(point.p) || 0.5, 0, 1) : 0.5,
    t: Number(point.t) || 0
  })), stroke.width));
}

/**
 * 本页笔迹的"锚定缩放"：以本页第一笔落下时的图像缩放为准。
 *
 * 每笔宽度 = 画笔档位 / 锚定缩放，于是：
 *  - 单题图和整张试卷第一笔的屏幕线宽相同；
 *  - 想要更细就先把图放大再落第一笔（锚定缩放更大）；
 *  - 高分辨率整张试卷放大后绘制，笔迹不会跟着放大得又粗又糊。
 * 旧笔迹没有 inkZoom（从服务器恢复），用 `档位 / 首笔宽度` 反推。
 */
function pageInkAnchor(page, level) {
  const first = state.annotations.strokes.find(stroke =>
    !stroke.isEraser && (!stroke.page || stroke.page === page));
  if (first) {
    const stored = Number(first.inkZoom);
    if (Number.isFinite(stored) && stored > 0) return stored;
    if (Number(first.width) > 0) return clamp(level / first.width, 1, 8);
    return 1;
  }
  const zoom = Number(state.imageView?.scale);
  return Number.isFinite(zoom) && zoom > 0 ? Math.min(8, zoom) : 1;
}

/**
 * 笔迹线宽 = 内容宽度的千分比：4/6/9 → 0.27%/0.4%/0.6%；
 * 板擦沿用工具栏档位 20/40/80 → 1%/2%/4%（40 号仍是原来的 2%）。
 * 上一版是 0.4/0.6/0.9——整体细 1/3 后，原来的"中档"(0.6%) 成了最大档。
 *
 * 这样手机、iPad、大屏看到的线宽与页面的比例完全一致（以前 Android 用 dp×density、
 * 大屏和 iPad 用 CSS px，手机相对页面粗 3~5 倍）。内容矩形的宽度本身已经包含缩放，
 * 所以放大时线自动变粗、缩小时自动变细，不需要再乘缩放倍率。
 */
function annotationInkWidth(stroke, contentWidth) {
  // 板擦以前写死 2%：换"小/大"号只改了光标，实际擦除范围永远是 40 号那么大。
  const width = Number(stroke.width) || (stroke.isEraser ? 40 : 4);
  const ratio = width / (stroke.isEraser ? 2000 : 1500);
  return Math.max(0.8, ratio * Math.max(1, Number(contentWidth) || 1));
}

/**
 * 工程制图风格的虚线 / 点划线。必须配平头笔帽：圆头会在每段两端各伸出半个线宽，
 * 把点划线的间隙吃掉（原来的 1.2×线宽间隙实际只剩 0.2×），远看就是一条实线。
 */
function inkDashPattern(mode, width) {
  if (mode === 'dashed') return [width * 3.4, width * 2.2];
  if (mode === 'dashdot') return [width * 6.5, width * 2.2, width * 1.1, width * 2.2];
  return null;
}

/** 方块橡皮：沿点列按 size×size 的方块连续盖印（点列已换算到当前绘制坐标系） */
function stampSquareErase(context, points, size) {
  const side = Math.max(1, size);
  const half = side / 2;
  let previous = null;
  for (const point of points) {
    if (!previous) {
      context.fillRect(point.x - half, point.y - half, side, side);
    } else {
      const distance = Math.hypot(point.x - previous.x, point.y - previous.y);
      const steps = Math.max(1, Math.ceil(distance / Math.max(1, side * 0.4)));
      for (let i = 1; i <= steps; i += 1) {
        const x = previous.x + (point.x - previous.x) * (i / steps);
        const y = previous.y + (point.y - previous.y) * (i / steps);
        context.fillRect(x - half, y - half, side, side);
      }
    }
    previous = point;
  }
}

function drawAnnotationStroke(context, stroke, canvasRect, videoRect, crop) {
  const width = annotationInkWidth(stroke, videoRect.width);
  context.save();
  if (stroke.isEraser) {
    // 标注画布透明（叠在视频上）：方块橡皮沿笔迹盖印，再 destination-out 真正擦除下层笔画
    context.globalCompositeOperation = 'destination-out';
    context.fillStyle = '#000';
    const erasePoints = [];
    for (const point of stroke.points) {
      const canvasPoint = sourcePointToCanvasPoint(point, canvasRect, videoRect, crop);
      if (canvasPoint.visible) erasePoints.push(canvasPoint);
    }
    stampSquareErase(context, erasePoints, width);
    context.restore();
    return;
  }
  context.strokeStyle = stroke.color;
  context.fillStyle = stroke.color;
  context.lineWidth = width;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  if (stroke.mode === 'dashed') {
    context.lineCap = 'butt';
    context.setLineDash(inkDashPattern('dashed', width));
  } else if (stroke.mode === 'dashdot') {
    context.lineCap = 'butt';
    context.setLineDash(inkDashPattern('dashdot', width));
  } else if (stroke.mode === 'highlighter') {
    context.lineWidth = width * 5;
    context.globalAlpha = 0.45;
  }

  if (stroke.mode === 'calligraphy') {
    // 艺术钢笔：横细竖粗，按方向计算可变宽度轮廓
    const points = [];
    const drawPoints = () => {
      if (points.length && globalThis.InkRenderer?.fillCalligraphy) {
        globalThis.InkRenderer.fillCalligraphy(context, points.slice(), width);
      } else if (points.length > 1) {
        context.beginPath();
        points.forEach((point, index) => (index === 0 ? context.moveTo(point.x, point.y) : context.lineTo(point.x, point.y)));
        context.stroke();
      } else if (points.length === 1) {
        context.beginPath();
        context.arc(points[0].x, points[0].y, Math.max(width / 2, 0.5), 0, Math.PI * 2);
        context.fill();
      }
      points.length = 0;
    };
    for (const point of stroke.points) {
      const canvasPoint = sourcePointToCanvasPoint(point, canvasRect, videoRect, crop);
      if (!canvasPoint.visible) { drawPoints(); continue; }
      points.push({ x: canvasPoint.x, y: canvasPoint.y });
    }
    drawPoints();
    context.restore();
    return;
  }

  // 实线画笔走手写轮廓：线宽随压感 / 书写速度变化，起收笔收尖。
  // 板擦 / 荧光笔 / 虚线 / 直线工具保持等宽——它们不是"手写"，变宽反而怪。
  // 注意：这里不再区分有没有压感。红外屏 / 手指 / 电容笔的压力恒为 0.5，
  // 旧逻辑会把它降级成等宽二次曲线，教室里最常见的输入反而完全没有笔锋。
  const solidInk = !stroke.isEraser && (stroke.mode === 'solid' || !stroke.mode) && !stroke.lineMode;
  if (solidInk && stroke.points.length >= 2) {
    drawFreehandStroke(context, stroke, canvasRect, videoRect, crop, width);
    context.restore();
    return;
  }

  let segmentStarted = false;
  let visiblePoints = 0;
  context.beginPath();

  for (const point of stroke.points) {
    const canvasPoint = sourcePointToCanvasPoint(point, canvasRect, videoRect, crop);
    if (!canvasPoint.visible) {
      if (segmentStarted) {
        context.stroke();
        context.beginPath();
        segmentStarted = false;
      }
      continue;
    }

    visiblePoints += 1;
    if (!segmentStarted) {
      context.moveTo(canvasPoint.x, canvasPoint.y);
      segmentStarted = true;
    } else {
      context.lineTo(canvasPoint.x, canvasPoint.y);
    }
  }

  if (segmentStarted) {
    context.stroke();
  }

  if (visiblePoints === 1) {
    const onlyRaw = stroke.points.find((point) => sourcePointToCanvasPoint(point, canvasRect, videoRect, crop).visible);
    const onlyPoint = onlyRaw ? sourcePointToCanvasPoint(onlyRaw, canvasRect, videoRect, crop) : null;
    if (onlyPoint) {
      const dotWidth = solidInk && globalThis.InkRenderer?.initialWidth
        ? globalThis.InkRenderer.initialWidth(onlyRaw, width)
        : (stroke.mode === 'highlighter' ? width * 5 : width);
      context.beginPath();
      context.arc(onlyPoint.x, onlyPoint.y, Math.max(dotWidth / 2, 0.8), 0, Math.PI * 2);
      context.fill();
    }
  }

  context.restore();
}

function sourcePointToCanvasPoint(point, canvasRect, videoRect, crop) {
  const videoX = (point.x - crop.x) / crop.width;
  const videoY = (point.y - crop.y) / crop.height;
  const visible = videoX >= 0 && videoX <= 1 && videoY >= 0 && videoY <= 1;
  return {
    x: videoRect.left - canvasRect.left + videoX * videoRect.width,
    y: videoRect.top - canvasRect.top + videoY * videoRect.height,
    visible
  };
}

function currentFrameCrop() {
  return {
    x: state.framePresentation.cropX,
    y: state.framePresentation.cropY,
    width: state.framePresentation.cropWidth,
    height: state.framePresentation.cropHeight
  };
}

function currentVideoContentRect() {
  // 网页课件：笔迹坐标按整个舞台算，标注层正好盖在 iframe 上
  if (htmlCourseware.active) return elements.videoView.getBoundingClientRect();
  if (isLocalVideoViewEnabled()) return lockedVideoContentRect();
  if (state.presentationMode === 'courseware') {
    // 图片课件：标注绑定到图片内容区域（其 transform 已随手机端视口放大/平移，
    // getBoundingClientRect 会返回变换后的实际区域，笔迹自动跟随图片移动）
    if (!elements.imagePlayerOverlay.hidden) {
      const imageRect = elements.coursewareImage.getBoundingClientRect();
      if (imageRect.width > 0 && imageRect.height > 0) {
        return imageRect;
      }
    }
    return elements.coursewareCanvas.getBoundingClientRect();
  }

  const elementRect = elements.remoteVideo.getBoundingClientRect();
  const videoWidth = elements.remoteVideo.videoWidth;
  const videoHeight = elements.remoteVideo.videoHeight;
  if (!videoWidth || !videoHeight || !elementRect.width || !elementRect.height) {
    return elementRect;
  }

  const fit = getComputedStyle(elements.remoteVideo).objectFit;
  const scale = fit === 'cover'
    ? Math.max(elementRect.width / videoWidth, elementRect.height / videoHeight)
    : Math.min(elementRect.width / videoWidth, elementRect.height / videoHeight);
  const width = videoWidth * scale;
  const height = videoHeight * scale;
  return {
    left: elementRect.left + (elementRect.width - width) / 2,
    top: elementRect.top + (elementRect.height - height) / 2,
    width,
    height
  };
}

function runCatching(callback) {
  try {
    callback();
  } catch (error) {
    return undefined;
  }
  return undefined;
}

function sendMessage(payload) {
  if (state.socket?.readyState === WebSocket.OPEN) {
    state.socket.send(JSON.stringify(payload));
  }
}

function showJoinView() {
  hideHtmlCoursewareOverlay();
  resetLockedVideoPan();
  hideDownloadButton();
  destroyCoursewareDocument(state.courseware);
  state.presentationMode = 'waiting';
  state.courseware = null;
  clearCoursewareCanvas();
  document.body.classList.remove('is-streaming');
  elements.imagePlayerOverlay.hidden = true;
  elements.joinView.hidden = false;
  elements.videoView.hidden = true;
  elements.remoteVideo.hidden = false;
  elements.coursewareCanvas.hidden = true;
  elements.panToolButton.hidden = true;
  elements.prevPageButton.hidden = true;
  elements.nextPageButton.hidden = true;
}

function showVideoView() {
  elements.blackboardToggleButton.hidden = true;
  elements.videoStatus.classList.remove('courseware-error');
  coursewareLinkControls.then(links => links.clear());
  resetLockedVideoPan();
  state.presentationMode = 'video';
  setAnnotationTool('pen');
  elements.coursewareCanvas.hidden = true;
  elements.imagePlayerOverlay.hidden = true;
  elements.remoteVideo.hidden = false;
  document.body.classList.add('is-streaming');
  elements.joinView.hidden = true;
  elements.videoView.hidden = false;
  // Video/ZIP playback hides these; every annotatable view must restore both.
  elements.annotationCanvas.hidden = false;
  elements.annotationToolbar.hidden = false;
  elements.panToolButton.hidden = !isLocalVideoViewEnabled();
  elements.prevPageButton.hidden = true;
  elements.nextPageButton.hidden = true;
  elements.videoStatus.hidden = false;
  updateVideoPresentation();
}

function showCoursewareView() {
  elements.blackboardToggleButton.hidden = false;
  state.presentationMode = 'courseware';
  showDownloadButtonIfAvailable();
  if (state.teacherToken && elements.coursewareDropdown) elements.coursewareDropdown.hidden = false;
  elements.remoteVideo.hidden = true;
  elements.imagePlayerOverlay.hidden = true;
  elements.coursewareCanvas.hidden = false;
  elements.videoView.dataset.orientation = 'landscape';
  elements.videoView.dataset.lockedZoomed = 'false';
  document.body.classList.add('is-streaming');
  elements.joinView.hidden = true;
  elements.videoView.hidden = false;
  elements.annotationCanvas.hidden = false;
  elements.annotationToolbar.hidden = false;
  elements.panToolButton.hidden = false;
  elements.prevPageButton.hidden = false;
  elements.nextPageButton.hidden = false;
  elements.videoStatus.hidden = true;
  updatePageNavButtons();
  resizeAnnotationCanvas();
  updateCoursewareConnectionIndicator();
  updateViewTools();
}


function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => {});
  } else {
    document.exitFullscreen().catch(() => {});
  }
}

function updateFullscreenButton() {
  if (elements.fullscreenButton) {
    elements.fullscreenButton.textContent = document.fullscreenElement ? '退出全屏' : '全屏';
  }
}

// 首页「全屏」按钮文案：进入 / 退出都必须同步。
// 之前只在退出时重置，导致「首次点击自动全屏」后按钮仍写着"全屏"，
// 用户点它时被当成"退出全屏"，表现为"第一次点全屏反而退回未全屏"。
function updateHomeFullscreenButton() {
  if (elements.homeFullscreenButton) {
    elements.homeFullscreenButton.textContent = document.fullscreenElement ? '退出全屏' : '全屏';
  }
}

function handleCoursewareOriginal(message) {
  if (typeof message.originalUrl !== 'string' || !message.originalUrl) {
    return;
  }
  state.courseware = state.courseware || {};
  state.courseware.downloadOriginalUrl = message.originalUrl;
  state.downloadOriginalUrl = message.originalUrl;
  if (elements.coursewareDropdown) {
    elements.coursewareDropdown.hidden = false;
  }
}

let downloadOriginalCooldownUntil = 0;
function downloadOriginalFile() {
  const url = state.courseware?.downloadOriginalUrl || state.downloadOriginalUrl;
  if (!url) {
    return;
  }
  const now = Date.now();
  if (now < downloadOriginalCooldownUntil) {
    showWebToast('课件原文件已在下载中，请留意浏览器下载栏，无需重复点击', 3500);
    return;
  }
  downloadOriginalCooldownUntil = now + 4500;
  const menuItem = elements.downloadOriginalMenuItem;
  if (menuItem) {
    const origText = menuItem.dataset.dlOrigText || menuItem.textContent;
    menuItem.dataset.dlOrigText = origText;
    menuItem.disabled = true;
    menuItem.textContent = '已开始下载…';
    setTimeout(() => {
      menuItem.disabled = false;
      if (menuItem.dataset.dlOrigText) menuItem.textContent = menuItem.dataset.dlOrigText;
    }, 4500);
  }
  showWebToast('已开始下载课件原文件，请留意浏览器下载提示（无需重复点击）', 4500);
  // 将相对路径转为完整 URL 并通过隐藏 a 标签触发下载
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = '';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

function hideDownloadButton() {
  state.downloadOriginalUrl = null;
  if (elements.coursewareDropdown) {
    elements.coursewareDropdown.hidden = true;
    elements.coursewareDropdownMenu.classList.remove('is-open');
  }
}

function showDownloadButtonIfAvailable() {
  if (state.downloadOriginalUrl) {
    elements.coursewareDropdown.hidden = false;
  }
}

function setWaitingStatus(text) {
  elements.statusText.textContent = text;
  elements.videoStatus.textContent = text;
}

// -- 直接上课模式 --
async function loadTeacherCourseware() {
  if (!state.teacherToken) return;
  try {
    const res = await fetch('./api/courseware', {
      headers: { Authorization: `Bearer ${state.teacherToken}` }
    });
    if (!res.ok) throw new Error('获取课件失败');
    const data = await res.json();
    state.teacherCoursewareList = data.items || [];
    const items = state.teacherCoursewareList;
    if (!items.length) {
      elements.coursewareGrid.innerHTML = '<p style="color:var(--muted);text-align:center">暂无课件，请通过管理后台上传</p>';
    } else {
      elements.coursewareGrid.innerHTML = items.map((c, i) => {
        const fileName = c.fileName || c.url || '';
        const isVideo = /\.(mp4|mov|m4v|avi|webm|mkv|3gp)(\?|$)/i.test(fileName);
        const isLink = !!c.linkUrl;
        const isHtml = c.kind === 'html' || /\.html?(\?|$)/i.test(fileName);
        const isCourseware = /\.(ppt|pptx)(\?|$)/i.test(fileName);
        const isDocument = /\.(pdf|doc|docx|xls|xlsx)(\?|$)/i.test(fileName);
        let badge = '';
        if (isLink) badge = '<span class="courseware-link-badge">链接</span>';
        else if (isVideo) badge = '<span class="courseware-video-badge">视频</span>';
        else if (isHtml) badge = '<span class="courseware-doc-badge">网页</span>';
        else if (isCourseware) badge = '<span class="courseware-doc-badge">课件</span>';
        else if (isDocument) badge = '<span class="courseware-doc-badge">文档</span>';
        return `
        <div class="courseware-item" data-index="${i}">
          <div class="courseware-item-title">${badge}<span class="courseware-item-title-text">${escapeHtml(c.title)}</span></div>
          <div class="courseware-item-meta"><span class="courseware-item-meta-text">${escapeHtml(fileName)} · ${isLink ? '外部链接' : formatSize(c.size)}</span></div>
        </div>
        `;
      }).join('');
      elements.coursewareGrid.querySelectorAll('.courseware-item').forEach((item) => {
        item.addEventListener('click', () => {
          const idx = parseInt(item.dataset.index, 10);
          const cw = state.teacherCoursewareList[idx];
          if (cw) openDirectCourseware(cw);
        });
      });
    }
    showPicker();
  } catch (err) {
    alert(err.message);
  }
}

function showPicker() {
  elements.coursewarePicker.hidden = false;
}

function showTeacherCoursewarePicker() {
  loadTeacherCourseware();
}

function openDirectCourseware(cw) {
  elements.coursewarePicker.hidden = true;
  elements.roomCode.textContent = '----';
  setWaitingStatus('');
  state.directTeach = true;
  state.coursewareFromViewer = true;

  // 链接类型课件：弹窗提示用户在大屏端打开
  if (cw.linkUrl) {
    showLinkPrompt(cw.title, cw.linkUrl);
    return;
  }

  // 网页课件：大屏自己也能直接打开（沙箱 iframe + 右上角控制条）
  if (cw.kind === 'html' || /\.html?(\?|$)/i.test(cw.htmlUrl || cw.url || '')) {
    openHtmlCourseware({
      url: cw.htmlUrl || cw.url,
      title: cw.title || '网页课件'
    });
    return;
  }

  // 如果有原文件下载地址，直接设置
  if (cw.originalUrl && cw.originalUrl !== cw.url) {
    state.downloadOriginalUrl = cw.originalUrl;
  } else {
    state.downloadOriginalUrl = null;
  }
  openCourseware({ url: cw.url, title: cw.title, page: 1, screen: 1 });

  // 通知手机端同步打开课件翻页页面
  sendMessage({
    type: 'viewer.courseware.open',
    token: state.teacherToken,
    url: cw.url,
    title: cw.title,
    page: 1,
    screen: 1
  });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function formatSize(b) {
  if (!b) return '0B';
  if (b < 1024 * 1024) return Math.round(b / 1024) + 'KB';
  return (b / 1024 / 1024).toFixed(1) + 'MB';
}

// ---- 链接课件提示弹窗 ----
function showLinkPrompt(title, linkUrl) {
  // 移除已有弹窗
  const existing = document.querySelector('.link-prompt-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay link-prompt-overlay';
  overlay.innerHTML = `
    <div class="modal-card" style="width:420px;text-align:center">
      <h3>🔗 ${escapeHtml(title)}</h3>
      <p style="color:var(--muted);margin:0.5rem 0 1.2rem;word-break:break-all;font-size:0.85rem">${escapeHtml(linkUrl)}</p>
      <p style="margin:0 0 1.2rem">教师已推送链接课件，是否在新窗口打开？</p>
      <div class="modal-actions" style="justify-content:center">
        <button class="btn-secondary" id="link-prompt-cancel">取消</button>
        <button class="btn-primary" id="link-prompt-open" style="margin-left:0.75rem">打开链接</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  overlay.querySelector('#link-prompt-cancel').addEventListener('click', () => overlay.remove());
  overlay.querySelector('#link-prompt-open').addEventListener('click', () => {
    window.open(linkUrl, '_blank', 'noopener,noreferrer');
    overlay.remove();
  });
  // 点击遮罩关闭
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });
}

// ---- 黑板系统 ----
function toggleBlackboard(forceState, background) {
  clearTeacherHoverPointer();
  if (background !== undefined) applyBlackboardBackground(background);
  const open = typeof forceState === 'boolean' ? forceState : !state.blackboard.active;
  if (open === state.blackboard.active) {
    applyBlackboardSurface();
    renderBlackboard();
    announceBlackboardState();
    return;
  }
  resetHandwritingTouches(elements.blackboardCanvas);

  state.blackboard.active = open;
  elements.blackboardOverlay.hidden = !open;
  elements.blackboardToggleButton.classList.toggle('is-active', open);

  applyBlackboardSurface();
  if (open) {
    boardSync?.opened();
    flushBlackboardActiveStrokes();
    state.blackboard.activeStrokes.clear();
    state.blackboard.panX = 0;
    state.blackboard.panY = 0;
    state.blackboard.scale = 1;
    state.blackboard._panActive = false;
    state.blackboard._pinch.active = false;
    state.blackboard._activePointers.clear();
    clearBlackboardSelection();
    setBlackboardTool('pen');
    updateBlackboardColorButtons();
    resizeBlackboardCanvas();
    renderBlackboard();
    updateBlackboardPageIndicator();
  }
  announceBlackboardState();
}

/** 手机端黑板的归一化坐标(0~1) → 大屏黑板的世界坐标（跟随当前平移/缩放） */
function boardPointFromNormalized(point) {
  const canvas = elements.blackboardCanvas;
  const rect = canvas.getBoundingClientRect();
  // 刚打开黑板时画布可能还没量好尺寸，退到视口大小，避免把笔迹算到 (0,0)
  const width = rect.width || innerWidth;
  const height = rect.height || innerHeight;
  const scale = state.blackboard.scale || 1;
  return {
    x: state.blackboard.panX + point.x * (width / scale),
    y: state.blackboard.panY + point.y * (height / scale),
    t: Number(point.t) || 0,
    p: Number.isFinite(point.p) ? point.p : 0.5
  };
}

function boardWidthFromNormalized(width) {
  const rect = elements.blackboardCanvas.getBoundingClientRect();
  const scale = state.blackboard.scale || 1;
  return Math.max(1, (Number(width) || 0.006) * ((rect.height || innerHeight) / scale));
}

/**
 * 手机端在大屏黑板上写字：begin → points → end，松开后落到当前页；
 * undo / clear 只作用于当前页。手机端自己画的是本地预览，这里才是最终画面。
 */
function handleBoardAnnotation(message) {
  if (!state.blackboard.active) return;
  if (Number.isInteger(message.page) && message.page !== state.blackboard.currentPage) return;
  const action = message && message.action;
  const key = 'phone:' + (typeof message.strokeId === 'string' ? message.strokeId : '');
  const page = state.blackboard.pages[state.blackboard.currentPage];

  if (action === 'begin') {
    // A stable document frame, independent of the viewer pan/zoom.
    const rect = elements.blackboardCanvas.getBoundingClientRect();
    const aspect = Number(message.aspect);
    if (aspect && !page.phoneFrame) {
      const h = Math.min(rect.height, rect.width / aspect);
      page.phoneFrame = { x: (rect.width-h*aspect)/2, y: (rect.height-h)/2, width: h*aspect, height: h };
    }
    const frame = aspect ? page.phoneFrame : null;
    const convert = p => frame ? { ...p, x: frame.x+p.x*frame.width, y: frame.y+p.y*frame.height } : boardPointFromNormalized(p);
    const points = normalizeBoardPoints(message.points).map(convert);
    if (points.length === 0) return;
    state.blackboard.activeStrokes.set(key, {
      pointerId: key,
      syncId: key,
      color: message.isEraser ? blackboardCanvasColor() : (typeof message.color === 'string' ? message.color : state.blackboard.currentColor),
      width: frame ? message.width * frame.height : boardWidthFromNormalized(message.width),
      phoneFrame: frame,
      // Keep phone-board coordinates anchored to the fixed 16:9 frame. Pens
      // still use the shared freehand renderer below; erasers retain their
      // background-safe uniform behavior.
      uniformInk: Boolean(frame),
      isEraser: message.isEraser === true,
      mode: message.isEraser ? null : (typeof message.mode === 'string' ? message.mode : 'solid'),
      lineMode: message.lineMode === true,
      points,
      remote: true
    });
    renderBlackboard();
    return;
  }

  if (action === 'points') {
    const stroke = state.blackboard.activeStrokes.get(key);
    if (!stroke) return;
    const frame = stroke.phoneFrame;
    const points = normalizeBoardPoints(message.points).map(p => frame ? { ...p, x: frame.x+p.x*frame.width, y: frame.y+p.y*frame.height } : boardPointFromNormalized(p));
    if (points.length === 0) return;
    stroke.points.push(...points);
    renderBlackboard();
    return;
  }

  if (action === 'straight') {
    const stroke = state.blackboard.activeStrokes.get(key);
    if (!stroke) return;
    const frame = stroke.phoneFrame;
    const points = normalizeBoardPoints(message.points).map(p => frame ? { ...p, x: frame.x+p.x*frame.width, y: frame.y+p.y*frame.height } : boardPointFromNormalized(p));
    if (points.length < 2) return;
    stroke.points = points;
    if (message.lineMode === true) stroke.lineMode = true;
    renderBlackboard();
    return;
  }

  if (action === 'end') {
    const stroke = state.blackboard.activeStrokes.get(key);
    state.blackboard.activeStrokes.delete(key);
    boardSync?.acknowledge(key);
    if (stroke && stroke.points.length > 0) {
      delete stroke.remote;
      page?.strokes.push(stroke);
    }
    renderBlackboard();
    updateBlackboardPageIndicator();
    return;
  }

  if (action === 'undo') {
    if (page?.strokes.length) page.strokes.pop();
    renderBlackboard();
    return;
  }

  if (action === 'clear') {
    if (page) page.strokes.length = 0;
    renderBlackboard();
  }
}

function beginBlackboardStroke(event) {
  noteStylus(event);
  if (!state.blackboard.active) return;
  if (absorbPalmTouch(event)) return;
  if (handleHandwritingTouch(event, 'down', true)) return;

  if (state.blackboard.tool === 'hand' || state.blackboard.tool === 'select') {
    runCatching(() => elements.blackboardCanvas.setPointerCapture(event.pointerId));
    state.blackboard._activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  }

  // 手型工具：启动平移或双指缩放
  if (state.blackboard.tool === 'hand') {
    if (state.blackboard._activePointers.size >= 2) {
      abortBlackboardPan();
      startBlackboardPinch();
      return;
    }
    if (event.isPrimary) beginBlackboardPan(event);
    return;
  }

  // 圈选工具：启动套索绘制或拖拽
  if (state.blackboard.tool === 'select') {
    beginBlackboardSelect(event);
    return;
  }

  // 同一时间只保留一笔本机笔迹；笔写期间的掌托触点已在 absorbPalmTouch 中让开
  if (hasLocalStroke(state.blackboard)) return;
  startBlackboardStroke(event);
}

function startBlackboardStroke(event) {
  const point = blackboardPointerToPoint(event);
  if (!point) return;

  event.preventDefault();
  runCatching(() => elements.blackboardCanvas.setPointerCapture(event.pointerId));

  const isEraser = state.blackboard.tool === 'eraser';
  const isLine = !isEraser && state.blackboard.lineMode;
  elements.blackboardModeMenu?.classList.remove('is-open');
  elements.blackboardModeButton?.setAttribute('aria-expanded', 'false');
  setBlackboardMoreColorsOpen(false);
  if (isEraser) {
    updateEraserCursorPosition(elements.blackboardEraserCursor, event, state.blackboard.eraserWidth);
  }
  point.t = 0;
  point.p = pointerPressure(event);
  const boardScale = Math.max(0.05, Number(state.blackboard.scale) || 1);
  state.blackboard.activeStrokes.set(event.pointerId, {
    pointerId: event.pointerId,
    color: isEraser ? blackboardCanvasColor() : state.blackboard.currentColor,
    // 黑板缩放时将板擦屏幕像素除以当前 scale，确保实际擦除范围与显示的板擦光标严格 1:1 一致
    width: isEraser ? (state.blackboard.eraserWidth / boardScale)
      : (state.annotations.penWidth + 2) * VIEWER_PEN_WIDTH_SCALE,
    isEraser: isEraser,
    mode: isEraser ? null : state.blackboard.mode,
    lineMode: isLine,
    points: [point],
    startedAt: event.timeStamp,
    startScreen: isLine ? { x: event.clientX, y: event.clientY } : null
  });
  scheduleBlackboardRedraw();
}

function continueBlackboardStroke(event) {
  noteStylus(event);
  // 已开始的笔画继续追加采样点；笔写期间新落下的掌托触点让开
  if (!state.blackboard.activeStrokes.has(event.pointerId) && absorbPalmTouch(event)) return;
  if (!state.blackboard.active) return;
  if (handleHandwritingTouch(event, 'move', true)) return;

  if (state.blackboard._activePointers.has(event.pointerId)) {
    state.blackboard._activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  }

  // 圈选工具：套索绘制 或 拖拽移动
  if (state.blackboard.tool === 'select') {
    continueBlackboardSelect(event);
    return;
  }

  // 手型捏合缩放中
  if (state.blackboard._pinch.active) {
    continueBlackboardPinch();
    return;
  }

  // 手型平移中 → 检测是否出现第二指触发缩放
  if (state.blackboard._panActive && state.blackboard._panPointerId === event.pointerId) {
    if (state.blackboard._activePointers.size >= 2) {
      abortBlackboardPan();
      startBlackboardPinch();
      return;
    }
    continueBlackboardPan(event);
    return;
  }
  const stroke = state.blackboard.activeStrokes.get(event.pointerId);
  if (!stroke) return;
  if (stroke.isEraser) {
    updateEraserCursorPosition(elements.blackboardEraserCursor, event, state.blackboard.eraserWidth);
  }
  event.preventDefault();
  const point = blackboardPointerToPoint(event);
  if (!point) return;
  const lastPoint = stroke.points.at(-1);
  if (stroke.lineMode && lastPoint && Math.hypot(point.x - lastPoint.x, point.y - lastPoint.y) < 0.001) return;
  if (stroke.lineMode) {
    // 直线模式：只保留起点与当前点，水平/竖直自动吸附，实时显示长度与夹角
    const { storagePoint, screenPoint } = computeLineSnap(stroke.points[0], point, stroke.startScreen, event);
    stroke.points = [stroke.points[0], storagePoint];
    updateAngleIndicator(stroke.startScreen, screenPoint);
  } else {
    for (const sample of handwritingSamples(event)) {
      const next = blackboardPointerToPoint(sample);
      if (!next) continue;
      const last = stroke.points.at(-1);
      if (last && Math.hypot(next.x - last.x, next.y - last.y) * state.blackboard.scale < 0.5) continue;
      next.t = Math.max(0, Math.round(sample.timeStamp - (stroke.startedAt ?? sample.timeStamp)));
      next.p = pointerPressure(sample);
      stroke.points.push(next);
    }
  }
  scheduleBlackboardRedraw();
}

function finishBlackboardStroke(event) {
  noteStylus(event);
  if (!state.blackboard.active) return;
  if (event.type === 'pointerup' && state.blackboard.activeStrokes.has(event.pointerId)) {
    continueBlackboardStroke(event);
  }
  if (handleHandwritingTouch(event, 'up', true)) return;

  // 清理指针缓存
  state.blackboard._activePointers.delete(event.pointerId);

  // 圈选工具：套索完成 或 拖拽结束
  if (state.blackboard.tool === 'select') {
    finishBlackboardSelect(event);
    return;
  }

  // 捏合缩放结束
  if (state.blackboard._pinch.active) {
    endBlackboardPinch();
    return;
  }

  // 手型平移结束
  if (state.blackboard._panActive && state.blackboard._panPointerId === event.pointerId) {
    finishBlackboardPan(event);
    return;
  }
  completeBlackboardStroke(event);
}

function completeBlackboardStroke(event, releaseCapture = true) {
  const stroke = state.blackboard.activeStrokes.get(event.pointerId);
  if (!stroke) return;
  if (stroke.isEraser) {
    updateEraserCursorPosition(elements.blackboardEraserCursor, event, state.blackboard.eraserWidth);
  }
  event.preventDefault();
  if (stroke.points.length > 0) {
    const pages = state.blackboard.pages;
    pages[state.blackboard.currentPage].strokes.push({
      syncId: stroke.syncId,
      color: stroke.color,
      width: stroke.width,
      isEraser: !!stroke.isEraser,
      mode: stroke.mode,
      lineMode: !!stroke.lineMode,
      points: stroke.points
    });
  }
  state.blackboard.activeStrokes.delete(event.pointerId);
  if (releaseCapture) runCatching(() => elements.blackboardCanvas.releasePointerCapture(event.pointerId));
  if (stroke.lineMode) hideAngleIndicator();

  renderBlackboard();
  updateBlackboardPageIndicator();
}

const LINE_SNAP_THRESHOLD = 5; // 水平/竖直吸附阈值（度）

// 直线吸附：根据屏幕角度判断是否吸附到水平/竖直，返回存储坐标点和屏幕坐标点
function computeLineSnap(startPoint, point, startScreen, event) {
  const dx = event.clientX - startScreen.x;
  const dy = event.clientY - startScreen.y;
  const angle = Math.atan2(-dy, dx) * 180 / Math.PI;
  let storagePoint = point;
  let screenPoint = { x: event.clientX, y: event.clientY };
  // 水平吸附：角度接近 0° 或 ±180°
  if (Math.abs(angle) < LINE_SNAP_THRESHOLD || Math.abs(angle) > 180 - LINE_SNAP_THRESHOLD) {
    storagePoint = { x: point.x, y: startPoint.y };
    screenPoint = { x: event.clientX, y: startScreen.y };
  } else if (Math.abs(Math.abs(angle) - 90) < LINE_SNAP_THRESHOLD) {
    // 竖直吸附：角度接近 ±90°
    storagePoint = { x: startPoint.x, y: point.y };
    screenPoint = { x: startScreen.x, y: event.clientY };
  }
  return { storagePoint, screenPoint };
}

function updateAngleIndicator(startScreen, screenPoint) {
  if (!startScreen || !elements.angleIndicator) return;
  const dx = screenPoint.x - startScreen.x;
  const dy = screenPoint.y - startScreen.y;
  const length = Math.hypot(dx, dy);
  if (length < 2) return;
  // 与水平方向的夹角（屏幕 y 轴向下，取负使向上为正），范围 -180°~180°
  const angle = Math.atan2(-dy, dx) * 180 / Math.PI;
  elements.angleValue.textContent = `${angle.toFixed(1)}°`;
  elements.lengthValue.textContent = `${Math.round(length)}px`;
  elements.angleIndicator.style.left = `${screenPoint.x}px`;
  elements.angleIndicator.style.top = `${screenPoint.y}px`;
  elements.angleIndicator.classList.add('is-visible');
}

function hideAngleIndicator() {
  if (elements.angleIndicator) {
    elements.angleIndicator.classList.remove('is-visible');
  }
}

function blackboardPointerToPoint(event) {
  const rect = elements.blackboardCanvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const scale = state.blackboard.scale;
  // 屏幕坐标 → 世界坐标（除以缩放 + 视口偏移）
  const x = (event.clientX - rect.left) / scale + state.blackboard.panX;
  const y = (event.clientY - rect.top) / scale + state.blackboard.panY;
  return { x, y };
}

function resizeBlackboardCanvas() {
  const canvas = elements.blackboardCanvas;
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(rect.width * ratio));
  const height = Math.max(1, Math.round(rect.height * ratio));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
}

function renderBlackboard(rebuild = true) {
  updateTeacherHoverPointer();
  boardSync?.schedule();
  resizeBlackboardCanvas();
  const canvas = elements.blackboardCanvas;
  const ctx = canvas.getContext('2d');
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const panX = state.blackboard.panX;
  const panY = state.blackboard.panY;
  const scale = state.blackboard.scale;
  const s = scale * ratio;

  const page = state.blackboard.pages[state.blackboard.currentPage];
  const key = JSON.stringify([canvas.width, canvas.height, ratio, panX, panY, scale, state.blackboard.currentPage]);
  prepareInkCache(blackboardInkCache, canvas, key, rebuild, base => {
    base.setTransform(s, 0, 0, s, -panX * s, -panY * s);
    base.fillStyle = blackboardCanvasColor();
    base.fillRect(panX, panY, rect.width / scale, rect.height / scale);
    drawBlackboardGrid(base, rect);
    for (const stroke of page?.strokes || []) drawBlackboardStroke(base, stroke);
  });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(blackboardInkCache.canvas, 0, 0);
  ctx.setTransform(s, 0, 0, s, -panX * s, -panY * s);
  for (const stroke of state.blackboard.activeStrokes.values()) {
    drawBlackboardStroke(ctx, stroke);
  }

  // 渲染圈选
  renderBlackboardSelection(ctx);
}

function drawBlackboardStroke(ctx, stroke) {
  if (stroke.points.length === 0) return;
  ctx.save();
  if (stroke.isEraser && stroke.uniformInk) {
    ctx.strokeStyle = ctx.fillStyle = blackboardCanvasColor();
    ctx.lineWidth = stroke.width; ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath();
    stroke.points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
    if (stroke.points.length === 1) { const p = stroke.points[0]; ctx.arc(p.x,p.y,stroke.width/2,0,Math.PI*2); ctx.fill(); }
    else ctx.stroke();
    ctx.restore(); return;
  }
  if (stroke.isEraser) {
    // 方块橡皮：用当前背景色盖印（黑板没有透明层，只能覆盖）。
    // 必须取"当前"背景色：从黑板切到白板后，之前擦出来的印子也要跟着变白。
    ctx.fillStyle = blackboardCanvasColor();
    stampSquareErase(ctx, stroke.points, stroke.width);
    ctx.restore();
    return;
  }
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = stroke.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (stroke.mode === 'dashed') {
    ctx.lineCap = 'butt';
    ctx.setLineDash(inkDashPattern('dashed', stroke.width));
  } else if (stroke.mode === 'dashdot') {
    ctx.lineCap = 'butt';
    ctx.setLineDash(inkDashPattern('dashdot', stroke.width));
  } else if (stroke.mode === 'highlighter') {
    ctx.lineWidth = stroke.width * 5;
    ctx.globalAlpha = 0.45;
  }

  if (stroke.mode === 'calligraphy') {
    if (globalThis.InkRenderer?.fillCalligraphy) {
      globalThis.InkRenderer.fillCalligraphy(ctx, stroke.points, stroke.width);
    } else if (stroke.points.length > 1) {
      ctx.beginPath();
      ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
      for (let i = 1; i < stroke.points.length; i++) ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  // 黑板坐标是世界像素，和课件标注走同一套手写管线（去重 / 平滑 / 速度笔锋 / 起收笔收尖）。
  // 以前这里用 inkWidths + traceInkOutline：忽略压力、斜接多边形又不做抽稀，
  // 采样一密就是锯齿和毛刺——这是《红外触控书写优化》里最容易看出差距的一条路径。
  const solidInk = !stroke.isEraser && (stroke.mode === 'solid' || !stroke.mode) && !stroke.lineMode;
  if (solidInk && stroke.points.length >= 2) {
    drawBlackboardFreehand(ctx, stroke);
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
  for (let i = 1; i < stroke.points.length; i++) {
    ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
  }
  ctx.stroke();

  if (stroke.points.length === 1) {
    ctx.beginPath();
    const r = solidInk && globalThis.InkRenderer?.initialWidth
      ? globalThis.InkRenderer.initialWidth(stroke.points[0], stroke.width)
      : ((!stroke.isEraser && stroke.mode === 'highlighter') ? stroke.width * 5 : stroke.width);
    ctx.arc(stroke.points[0].x, stroke.points[0].y, Math.max(r / 2, 0.8), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function blackboardSurfaceColor() {
  return state.blackboard.background === 'light' ? '#f4f5f7' : '#1a1d23';
}

function blackboardCanvasColor() {
  return state.blackboard.background === 'light' ? '#ffffff' : '#2c2f36';
}

function blackboardGridColor() {
  return state.blackboard.background === 'light' ? 'rgba(15,23,42,0.10)' : 'rgba(255,255,255,0.055)';
}

/** 把黑板/白板的背景刷到 DOM 上（工具栏按钮状态、遮罩类名） */
function applyBlackboardSurface() {
  const light = state.blackboard.background === 'light';
  elements.blackboardOverlay.classList.toggle('is-light', light);
  elements.blackboardOverlay.style.setProperty('--blackboard-surface', blackboardSurfaceColor());
  elements.blackboardOverlay.style.setProperty('--blackboard-canvas', blackboardCanvasColor());
  if (elements.blackboardBackgroundButton) {
    elements.blackboardBackgroundButton.textContent = light ? '白板' : '黑板';
    elements.blackboardBackgroundButton.setAttribute('aria-pressed', String(light));
    elements.blackboardBackgroundButton.title = light ? '当前是白板，点击切回黑板' : '当前是黑板，点击切换到白板';
  }
  if (state.blackboard.active) renderBlackboard();
}

function applyBlackboardBackground(background) {
  const next = background === 'light' ? 'light' : 'dark';
  if (state.blackboard.background === next) return;
  state.blackboard.background = next;
  applyBlackboardSurface();
}

/** 手机端开关黑板时，大屏要把当前状态回传，手机按钮才能同步 */
function announceBlackboardState() {
  sendMessage({ type: 'viewer.blackboard.state', active: state.blackboard.active, background: state.blackboard.background });
}

function applyRemoteBlackboardState(message) {
  applyBlackboardBackground(message.background);
  // 手机端在大屏还停在等待页时开黑板：先把舞台切出来，否则黑板覆盖层没有可见的父容器。
  // 课件/图片场景不用切：黑板覆盖层 z-index 更高，关掉后原内容自然回来。
  if (message.active === true && elements.videoView.hidden) showVideoView();
  toggleBlackboard(message.active === true);
}

function drawBlackboardGrid(ctx, rect) {
  const panX = state.blackboard.panX;
  const panY = state.blackboard.panY;
  const scale = state.blackboard.scale;
  const gridSize = 48;
  const dotRadius = 1.2;
  const startX = Math.floor(panX / gridSize) * gridSize;
  const startY = Math.floor(panY / gridSize) * gridSize;
  const endX = panX + rect.width / scale;
  const endY = panY + rect.height / scale;

  ctx.fillStyle = blackboardGridColor();
  for (let x = startX; x <= endX; x += gridSize) {
    for (let y = startY; y <= endY; y += gridSize) {
      ctx.beginPath();
      ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function flushBlackboardActiveStrokes() {
  const pages = state.blackboard.pages;
  const page = pages[state.blackboard.currentPage];
  if (!page) return;
  for (const stroke of state.blackboard.activeStrokes.values()) {
    if (stroke.points.length > 0) {
      page.strokes.push({ syncId: stroke.syncId, color: stroke.color, width: stroke.width, isEraser: !!stroke.isEraser, uniformInk: stroke.uniformInk, lineMode: stroke.lineMode, mode: stroke.mode, points: stroke.points });
    }
  }
  state.blackboard.activeStrokes.clear();
}

function navigateBlackboardPage(delta) {
  flushBlackboardActiveStrokes();
  clearBlackboardSelection();
  const pages = state.blackboard.pages;
  const newPage = state.blackboard.currentPage + (delta < 0 ? -1 : 1);
  if (newPage < 0 || newPage >= pages.length) return;
  state.blackboard.currentPage = newPage;
  state.blackboard.activeStrokes.clear();
  state.blackboard.panX = 0;
  state.blackboard.panY = 0;
  renderBlackboard();
  updateBlackboardPageIndicator();
}

function addBlackboardPage() {
  flushBlackboardActiveStrokes();
  clearBlackboardSelection();
  const pages = state.blackboard.pages;
  // 在当前页之后插入新页
  const insertAt = state.blackboard.currentPage + 1;
  pages.splice(insertAt, 0, { strokes: [] });
  state.blackboard.currentPage = insertAt;
  state.blackboard.activeStrokes.clear();
  state.blackboard.panX = 0;
  state.blackboard.panY = 0;
  renderBlackboard();
  updateBlackboardPageIndicator();
}

function deleteBlackboardPage() {
  const pages = state.blackboard.pages;
  if (pages.length <= 1) return; // 至少保留一页
  flushBlackboardActiveStrokes();
  clearBlackboardSelection();
  const idx = state.blackboard.currentPage;
  pages.splice(idx, 1);
  if (state.blackboard.currentPage >= pages.length) {
    state.blackboard.currentPage = pages.length - 1;
  }
  state.blackboard.activeStrokes.clear();
  state.blackboard.panX = 0;
  state.blackboard.panY = 0;
  renderBlackboard();
  updateBlackboardPageIndicator();
}

function updateBlackboardPageIndicator() {
  const pages = state.blackboard.pages;
  const cur = state.blackboard.currentPage + 1;
  const page = pages[state.blackboard.currentPage];
  const hasStrokes = page && page.strokes.length > 0;
  elements.blackboardPageIndicator.textContent = `第 ${cur} / ${pages.length} 页`;
  elements.blackboardPrevPageButton.disabled = state.blackboard.currentPage <= 0;
  elements.blackboardNextPageButton.disabled = state.blackboard.currentPage >= pages.length - 1;
  elements.blackboardDelPageButton.disabled = pages.length <= 1;
  elements.blackboardUndoButton.disabled = !hasStrokes && !page?.cleared?.length;
  elements.blackboardClearButton.disabled = !hasStrokes;
}

function setBlackboardTool(tool) {
  // 切换工具时清除旧圈选状态
  if (tool !== 'select') clearBlackboardSelection();

  if (tool === 'eraser') {
    state.blackboard.tool = 'eraser';
  } else if (tool === 'hand') {
    state.blackboard.tool = 'hand';
  } else if (tool === 'select') {
    state.blackboard.tool = 'select';
  } else {
    state.blackboard.tool = 'pen';
  }

  const isEraser = state.blackboard.tool === 'eraser';
  const isHand = state.blackboard.tool === 'hand';
  const isPen = state.blackboard.tool === 'pen';
  const isSelect = state.blackboard.tool === 'select';

  elements.blackboardCanvas.classList.toggle('is-eraser', isEraser);
  elements.blackboardCanvas.classList.toggle('is-hand-tool', isHand);
  elements.blackboardCanvas.classList.toggle('is-select-tool', isSelect);
  elements.blackboardEraserButton.classList.toggle('is-active', isEraser);
  elements.blackboardHandButton.classList.toggle('is-active', isHand);
  elements.blackboardSelectButton.classList.toggle('is-active', isSelect);

  // 删除按钮仅在圈选工具有选中内容时显示
  elements.blackboardDeleteSelButton.style.display = (isSelect && state.blackboard.selection.confirmedIndices.length > 0) ? '' : 'none';

  // 非画笔模式只移除调色盘选中圈，调色盘保持可见
  if (isPen) {
    updateBlackboardColorButtons();
  } else {
    elements.blackboardColorButtons.forEach((btn) => btn.classList.remove('is-active'));
  }
  updateBlackboardModeButtons();

  if (!isEraser) {
    elements.blackboardEraserCursor.style.display = 'none';
  } else {
    elements.blackboardEraserCursor.style.display = '';
  }
}

function toggleBlackboardHand() {
  const newTool = state.blackboard.tool === 'hand' ? 'pen' : 'hand';
  setBlackboardTool(newTool);
}

function undoBlackboardStroke() {
  flushBlackboardActiveStrokes();
  clearBlackboardSelection();
  const page = state.blackboard.pages[state.blackboard.currentPage];
  if (page && page.strokes.length > 0) {
    page.strokes.pop();
  } else if (page?.cleared?.length) {
    page.strokes = page.cleared.pop();
  }
  renderBlackboard();
  updateBlackboardPageIndicator();
}

function clearBlackboard() {
  flushBlackboardActiveStrokes();
  clearBlackboardSelection();
  const page = state.blackboard.pages[state.blackboard.currentPage];
  if (page) {
    if (page.strokes.length) (page.cleared ||= []).push(page.strokes);
    page.strokes = [];
  }
  state.blackboard.activeStrokes.clear();
  renderBlackboard();
  updateBlackboardPageIndicator();
}

function beginBlackboardPan(event) {
  if (!state.blackboard.active) return;
  event.preventDefault();
  elements.blackboardCanvas.setPointerCapture(event.pointerId);
  state.blackboard._panActive = true;
  state.blackboard._panPointerId = event.pointerId;
  state.blackboard._panStartX = event.clientX;
  state.blackboard._panStartY = event.clientY;
  state.blackboard._panStartPanX = state.blackboard.panX;
  state.blackboard._panStartPanY = state.blackboard.panY;
  elements.blackboardCanvas.classList.add('is-panning');
}

function continueBlackboardPan(event) {
  if (!state.blackboard._panActive) return;
  event.preventDefault();
  const scale = state.blackboard.scale;
  const dx = (event.clientX - state.blackboard._panStartX) / scale;
  const dy = (event.clientY - state.blackboard._panStartY) / scale;
  state.blackboard.panX = state.blackboard._panStartPanX - dx;
  state.blackboard.panY = state.blackboard._panStartPanY - dy;
  renderBlackboard();
}

function finishBlackboardPan(event) {
  if (!state.blackboard._panActive) return;
  event.preventDefault();
  state.blackboard._panActive = false;
  state.blackboard._panPointerId = null;
  runCatching(() => elements.blackboardCanvas.releasePointerCapture(event.pointerId));
  elements.blackboardCanvas.classList.remove('is-panning');
}

// 取消当前平移（不清除指针捕捉，由后续操作接管）
function abortBlackboardPan() {
  if (!state.blackboard._panActive) return;
  state.blackboard._panActive = false;
  state.blackboard._panPointerId = null;
  elements.blackboardCanvas.classList.remove('is-panning');
}

function pointerDist(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function pinchCenter(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

// 启动双指缩放
function startBlackboardPinch() {
  const pointers = [...state.blackboard._activePointers.values()];
  if (pointers.length < 2) return;
  const r = elements.blackboardCanvas.getBoundingClientRect();
  const dist = pointerDist(pointers[0], pointers[1]);
  const center = pinchCenter(pointers[0], pointers[1]);

  resetSafePinch(state.blackboard._pinch, state.blackboard._activePointers);
  state.blackboard._pinch.active = true;
  state.blackboard._pinch.startDist = dist > 0 ? dist : 1;
  state.blackboard._pinch.startScale = state.blackboard.scale;
  state.blackboard._pinch.centerX = center.x - r.left;
  state.blackboard._pinch.centerY = center.y - r.top;
}

// 持续双指缩放（以捏合中心为焦点）
function continueBlackboardPinch() {
  const pointers = [...state.blackboard._activePointers.values()];
  if (pointers.length < 2) {
    endBlackboardPinch();
    return;
  }
  const r = elements.blackboardCanvas.getBoundingClientRect();
  const board = state.blackboard;
  const step = stepSafePinch(board._pinch, board._activePointers);
  const oldScale = board.scale;
  const newScale = clamp(oldScale * step.factor, board.MIN_SCALE, board.MAX_SCALE);
  const x = step.center.x - r.left, y = step.center.y - r.top;
  board.panX += x / oldScale - x / newScale - step.dx / newScale;
  board.panY += y / oldScale - y / newScale - step.dy / newScale;
  board.scale = newScale;
  renderBlackboard();
}

// 结束双指缩放
function endBlackboardPinch() {
  const wasActive = state.blackboard._pinch.active;
  state.blackboard._pinch.active = false;
  state.blackboard._pinch.startDist = 0;
  if (!wasActive) return;
  // 若仍有剩余单指，启动平移接续
  if (state.blackboard._activePointers.size === 1 && state.blackboard.tool === 'hand') {
    const [pointerId, pt] = [...state.blackboard._activePointers][0];
    elements.blackboardCanvas.setPointerCapture(pointerId);
    state.blackboard._panActive = true;
    state.blackboard._panPointerId = pointerId;
    state.blackboard._panStartX = pt.x;
    state.blackboard._panStartY = pt.y;
    state.blackboard._panStartPanX = state.blackboard.panX;
    state.blackboard._panStartPanY = state.blackboard.panY;
    elements.blackboardCanvas.classList.add('is-panning');
  }
}

function setBlackboardMode(mode) {
  state.blackboard.mode = Object.prototype.hasOwnProperty.call(PEN_MODE_META, mode) ? mode : 'solid';
  setBlackboardTool('pen');
  updateBlackboardModeButtons();
}

function updateBlackboardModeButtons() {
  if (elements.blackboardModeMenu) {
    elements.blackboardModeMenu.querySelectorAll('.toolbar-dropdown-item[data-mode]').forEach((button) => {
      const active = button.dataset.mode === state.blackboard.mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }
  renderModeIndicatorButton(
    elements.blackboardModeButton,
    state.blackboard.mode,
    state.blackboard.currentColor,
    state.blackboard.tool === 'pen'
  );
}

function setBlackboardColor(color) {
  if (!color) return;
  state.blackboard.currentColor = color;
  // 选颜色自动切回画笔
  setBlackboardTool('pen');
  updateBlackboardColorButtons();
  updateBlackboardModeButtons();
  updateModeMenuIconColor(elements.blackboardModeMenu, color);
}

function updateBlackboardColorButtons() {
  elements.blackboardColorButtons.forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.color === state.blackboard.currentColor);
  });
  const extraColor = ['#E87500', '#7B2CBF', '#222222', '#FFFFFF'].includes(state.blackboard.currentColor);
  elements.blackboardMoreColorsButton.classList.toggle(
    'is-active',
    state.blackboard.currentColor === '#00843D' || extraColor
  );
  elements.blackboardMoreColorsButton.style.setProperty(
    '--annotation-selection-ring',
    extraColor ? state.blackboard.currentColor : '#FFFFFF'
  );
}

function toggleBlackboardEraser() {
  const newTool = state.blackboard.tool === 'eraser' ? 'pen' : 'eraser';
  setBlackboardTool(newTool);
}

// ========== 圈选系统 ==========

function clearBlackboardSelection() {
  const sel = state.blackboard.selection;
  sel.lassoPoints = [];
  sel.drawing = false;
  sel.confirmedIndices = [];
  sel.bbox = null;
  sel.dragging = false;
  sel.dragStartWX = 0;
  sel.dragStartWY = 0;
  sel.dragSnapshot = null;
  elements.blackboardDeleteSelButton.style.display = 'none';
}

function toggleBlackboardSelect() {
  flushBlackboardActiveStrokes();
  if (state.blackboard.tool === 'select') {
    setBlackboardTool('pen');
  } else {
    setBlackboardTool('select');
  }
}

function beginBlackboardSelect(event) {
  const sel = state.blackboard.selection;

  // 如果已有确认的选中内容，尝试拖拽
  if (sel.confirmedIndices.length > 0) {
    const point = blackboardPointerToPoint(event);
    if (!point) return;
    // 判断点击是否落在已选区域的包围盒内
    if (sel.bbox && point.x >= sel.bbox.minX - 20 && point.x <= sel.bbox.maxX + 20
        && point.y >= sel.bbox.minY - 20 && point.y <= sel.bbox.maxY + 20) {
      // 启动拖拽
      event.preventDefault();
      elements.blackboardCanvas.setPointerCapture(event.pointerId);
      sel.dragging = true;
      sel.dragStartWX = point.x;
      sel.dragStartWY = point.y;
      sel.dragSnapshot = deepCopyStrokesForSelection();
      return;
    }
    // 点击在选区外 → 取消选中
    if (sel.confirmedIndices.length > 0) {
      clearBlackboardSelection();
      renderBlackboard();
      return;
    }
  }

  // 否则开始绘制套索
  const point = blackboardPointerToPoint(event);
  if (!point) return;

  // 清空旧结果
  sel.confirmedIndices = [];
  sel.bbox = null;
  sel.dragSnapshot = null;
  elements.blackboardDeleteSelButton.style.display = 'none';

  event.preventDefault();
  elements.blackboardCanvas.setPointerCapture(event.pointerId);
  sel.drawing = true;
  sel.lassoPoints = [point];
  renderBlackboard();
}

function continueBlackboardSelect(event) {
  const sel = state.blackboard.selection;

  // 拖拽移动中
  if (sel.dragging && sel.dragSnapshot) {
    event.preventDefault();
    const point = blackboardPointerToPoint(event);
    if (!point) return;
    const dx = point.x - sel.dragStartWX;
    const dy = point.y - sel.dragStartWY;
    applyDragOffsetToSnapshot(sel.dragSnapshot, dx, dy);
    sel.dragStartWX = point.x;
    sel.dragStartWY = point.y;
    renderBlackboard();
    return;
  }

  // 套索绘制中
  if (!sel.drawing) return;
  event.preventDefault();
  const point = blackboardPointerToPoint(event);
  if (!point) return;

  // 距离阈值，避免点过密
  const last = sel.lassoPoints[sel.lassoPoints.length - 1];
  if (last && Math.hypot(point.x - last.x, point.y - last.y) < 5) return;

  sel.lassoPoints.push(point);
  renderBlackboard();
}

function finishBlackboardSelect(event) {
  const sel = state.blackboard.selection;

  // 拖拽结束：提交
  if (sel.dragging) {
    sel.dragging = false;
    runCatching(() => elements.blackboardCanvas.releasePointerCapture(event.pointerId));
    commitDragSelection(sel.dragSnapshot);
    sel.dragSnapshot = null;
    renderBlackboard();
    return;
  }

  // 套索完成
  if (!sel.drawing) return;
  sel.drawing = false;
  runCatching(() => elements.blackboardCanvas.releasePointerCapture(event.pointerId));

  // 需要至少3个点才能形成闭合区域
  if (sel.lassoPoints.length < 3) {
    sel.lassoPoints = [];
    clearBlackboardSelection();
    renderBlackboard();
    return;
  }

  // 闭合套索（首尾相连）
  const poly = [...sel.lassoPoints];
  if (poly.length > 2) {
    poly.push({ x: poly[0].x, y: poly[0].y });
  }

  // 检测哪些笔画在套索内
  flushBlackboardActiveStrokes();
  const page = state.blackboard.pages[state.blackboard.currentPage];
  if (!page) {
    sel.lassoPoints = [];
    renderBlackboard();
    return;
  }

  const indices = [];
  for (let i = 0; i < page.strokes.length; i++) {
    // 跳过板擦笔迹本身
    if (page.strokes[i].isEraser) continue;
    // 跳过已被后续板擦笔迹完全覆盖的笔迹
    if (isStrokeFullyErased(i, page)) continue;
    if (isStrokeInPolygon(page.strokes[i], poly)) {
      indices.push(i);
    }
  }

  if (indices.length > 0) {
    sel.confirmedIndices = indices;
    sel.bbox = computeBBox(indices.map(i => page.strokes[i]));
    elements.blackboardDeleteSelButton.style.display = '';
  } else {
    clearBlackboardSelection();
  }

  sel.lassoPoints = [];
  renderBlackboard();
}

// 判断笔迹是否被后续的板擦笔迹完全覆盖（视觉上已被擦除）
function isStrokeFullyErased(strokeIndex, page) {
  const stroke = page.strokes[strokeIndex];
  if (!stroke || !stroke.points || stroke.points.length === 0) return true;

  // 遍历当前笔迹之后的所有板擦笔迹
  for (let j = strokeIndex + 1; j < page.strokes.length; j++) {
    const eraser = page.strokes[j];
    if (!eraser.isEraser) continue;
    if (!eraser.points || eraser.points.length < 2) continue;

    const eraserRadius = (eraser.width || 40) / 2;

    // 检查当前笔迹的所有点是否都在板擦覆盖范围内
    let allCovered = true;
    for (const pt of stroke.points) {
      if (!isPointWithinEraserPath(pt, eraser.points, eraserRadius)) {
        allCovered = false;
        break;
      }
    }
    if (allCovered) return true;
  }
  return false;
}

// 判断一个点是否在板擦路径覆盖范围内（点到任意线段的距离 <= 板擦半径）
function isPointWithinEraserPath(pt, eraserPoints, radius) {
  for (let k = 0; k < eraserPoints.length - 1; k++) {
    const seg = { x1: eraserPoints[k].x, y1: eraserPoints[k].y, x2: eraserPoints[k + 1].x, y2: eraserPoints[k + 1].y };
    if (pointToSegmentDistSq(pt.x, pt.y, seg.x1, seg.y1, seg.x2, seg.y2) <= radius * radius) {
      return true;
    }
  }
  // 单独检查最后一个孤立点（如果板擦只有一个点）
  if (eraserPoints.length === 1) {
    const dx = pt.x - eraserPoints[0].x;
    const dy = pt.y - eraserPoints[0].y;
    return dx * dx + dy * dy <= radius * radius;
  }
  return false;
}

// 点 (px,py) 到线段 (x1,y1)-(x2,y2) 的平方距离
function pointToSegmentDistSq(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ex = px - x1;
    const ey = py - y1;
    return ex * ex + ey * ey;
  }
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

// 射线法判断点是否在多边形内
function isPointInPolygon(px, py, polygon) {
  let inside = false;
  const n = polygon.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i].x, yi = polygon[i].y;
    const xj = polygon[j].x, yj = polygon[j].y;
    if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

// 判断笔画是否与套索有交集（至少一个点落在多边形内）
function isStrokeInPolygon(stroke, polygon) {
  if (!stroke.points || stroke.points.length === 0) return false;
  for (const p of stroke.points) {
    if (isPointInPolygon(p.x, p.y, polygon)) return true;
  }
  return false;
}

// 计算笔画集合的包围盒
function computeBBox(strokes) {
  if (!strokes || strokes.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of strokes) {
    if (!s.points) continue;
    for (const p of s.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return { minX, minY, maxX, maxY };
}

// 深拷贝选中的笔画（用于拖拽预览）
function deepCopyStrokesForSelection() {
  const page = state.blackboard.pages[state.blackboard.currentPage];
  if (!page) return [];
  return state.blackboard.selection.confirmedIndices.map(i => ({
    color: page.strokes[i].color,
    width: page.strokes[i].width,
    isEraser: !!page.strokes[i].isEraser,
    mode: page.strokes[i].mode,
    points: page.strokes[i].points.map(p => ({ x: p.x, y: p.y })),
  }));
}

// 对拖拽快照中的所有笔画点位施加偏移
function applyDragOffsetToSnapshot(snapshot, dx, dy) {
  for (const s of snapshot) {
    for (const p of s.points) {
      p.x += dx;
      p.y += dy;
    }
  }
}

// 提交拖拽：从原始page中删除旧笔画，插入偏移后的新笔画
function commitDragSelection(snapshot) {
  if (!snapshot || snapshot.length === 0) return;
  const page = state.blackboard.pages[state.blackboard.currentPage];
  if (!page) return;
  const indices = [...state.blackboard.selection.confirmedIndices].sort((a, b) => b - a);
  for (const i of indices) {
    page.strokes.splice(i, 1);
  }
  // 追加新笔画
  for (const s of snapshot) {
    page.strokes.push({
      color: s.color,
      width: s.width,
      isEraser: !!s.isEraser,
      mode: s.mode,
      points: s.points.map(p => ({ x: p.x, y: p.y })),
    });
  }
  // 新确认的索引是刚追加的这些
  state.blackboard.selection.confirmedIndices = [];
  for (let i = page.strokes.length - snapshot.length; i < page.strokes.length; i++) {
    state.blackboard.selection.confirmedIndices.push(i);
  }
  state.blackboard.selection.bbox = computeBBox(snapshot);
  if (state.blackboard.selection.confirmedIndices.length > 0) {
    elements.blackboardDeleteSelButton.style.display = '';
  }
}

// 删除圈选的笔画
function deleteBlackboardSelection() {
  flushBlackboardActiveStrokes();
  const page = state.blackboard.pages[state.blackboard.currentPage];
  if (!page) return;
  const indices = [...state.blackboard.selection.confirmedIndices].sort((a, b) => b - a);
  for (const i of indices) {
    page.strokes.splice(i, 1);
  }
  clearBlackboardSelection();
  renderBlackboard();
  updateBlackboardPageIndicator();
}

// 渲染圈选视觉
function renderBlackboardSelection(ctx) {
  const sel = state.blackboard.selection;
  const page = state.blackboard.pages[state.blackboard.currentPage];

  // 1. 渲染正在绘制的套索
  if (sel.drawing && sel.lassoPoints.length >= 2) {
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([8, 4]);
    ctx.beginPath();
    ctx.moveTo(sel.lassoPoints[0].x, sel.lassoPoints[0].y);
    for (let i = 1; i < sel.lassoPoints.length; i++) {
      ctx.lineTo(sel.lassoPoints[i].x, sel.lassoPoints[i].y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // 2. 拖拽预览：绘制偏移中的笔画
  if (sel.dragging && sel.dragSnapshot) {
    for (const s of sel.dragSnapshot) {
      drawBlackboardStroke(ctx, s);
    }
    // 绘制拖拽中的包围盒
    const bb = computeBBox(sel.dragSnapshot);
    if (bb) drawSelectionBBox(ctx, bb);
    return;
  }

  // 3. 已确认的选中笔画高亮
  if (sel.confirmedIndices.length > 0 && page) {
    // 对被选中的笔画绘制光晕
    for (const i of sel.confirmedIndices) {
      const s = page.strokes[i];
      if (!s || s.points.length === 0) continue;
      ctx.save();
      // 外层光晕
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
      ctx.lineWidth = s.width + 8;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      for (let j = 1; j < s.points.length; j++) {
        ctx.lineTo(s.points[j].x, s.points[j].y);
      }
      ctx.stroke();
      ctx.restore();
    }
    // 绘制包围盒
    if (sel.bbox) drawSelectionBBox(ctx, sel.bbox);
  }
}

// 绘制选中包围盒
function drawSelectionBBox(ctx, bbox) {
  const pad = 8;
  const w = bbox.maxX - bbox.minX + pad * 2;
  const h = bbox.maxY - bbox.minY + pad * 2;
  ctx.save();
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.8)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 3]);
  ctx.strokeRect(bbox.minX - pad, bbox.minY - pad, w, h);

  // 四个角拖拽手柄
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(56, 189, 248, 0.9)';
  const handleSize = 6;
  const corners = [
    { x: bbox.minX - pad, y: bbox.minY - pad },
    { x: bbox.maxX + pad, y: bbox.minY - pad },
    { x: bbox.minX - pad, y: bbox.maxY + pad },
    { x: bbox.maxX + pad, y: bbox.maxY + pad },
  ];
  for (const c of corners) {
    ctx.fillRect(c.x - handleSize / 2, c.y - handleSize / 2, handleSize, handleSize);
  }
  ctx.restore();
}


function normalizeBoardPoints(points) {
  return (Array.isArray(points) ? points : []).filter(p => Number.isFinite(p.x) && Number.isFinite(p.y))
    .map(p => ({ x:p.x,y:p.y,t:Number(p.t)||0,p:Number.isFinite(p.p)?p.p:.5 }));
}
var boardSync = createBoardSync({
  board:()=>state.blackboard, canvas:()=>elements.blackboardCanvas,
  overlay:()=>elements.blackboardOverlay, viewport:()=>elements.videoView,
  source:()=>currentContentKind()==='pdf' ? elements.coursewareCanvas : currentContentKind()==='image' ? elements.coursewareImage : null,
  annotations:()=>elements.annotationCanvas, connected:()=>state.socket?.readyState===WebSocket.OPEN,
  send:sendMessage, render:renderBlackboard
});
document.getElementById('blackboardInsertFrameButton')?.addEventListener('click',()=>boardSync.insert());
