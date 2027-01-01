import { TeachingBoard } from './teachingBoard.mjs?v=20261226-ink1';
import {
  bindStylusShortcuts,
  bindStylusShortcutTester,
  extractStylusButtons,
  maskToSignature,
  loadStylusShortcutConfig,
  saveStylusShortcutConfig,
  syncNativeStylusShortcutMode,
  resolveStylusSlot,
  STYLUS_SHORTCUT_ACTIONS
} from './stylusShortcuts.mjs?v=20261224-wacompan2';
import { RecordingBoard } from './recordingBoard.mjs?v=20261226-ink1';
import {
  WHITEBOARD_PATTERNS,
  getWhiteboardPattern,
  loadSavedWhiteboardPattern,
  saveWhiteboardPattern,
  drawWhiteboardPattern,
  renderWhiteboardPatternDataUrl
} from './whiteboardPatterns.mjs?v=20261226-wbpat2';
import { stylusOnly, setStylusOnly, fingerTouches, warnOnFingerPen } from './stylusInput.mjs?v=20261118';
import { setupGlobalStylusCursor, showPenPosition, setShowPenPosition } from './stylusCursor.mjs?v=20261224-penpos1';
import { createNarrowToolbar } from './narrowToolbar.mjs?v=20261224-cwdock1';
let lessonToolbars=[];
import { createEmbeddedVideos } from './embeddedVideos.mjs?v=20261226-vidins1';
let embeddedVideoControls = null;
import { createPresenter } from './presenter.mjs?v=20261222-prep2';
let presenterControls = null;
import { setupClipboardLink } from './clipboardLink.mjs?v=20261223-clip1';
import { loadChenjiExams, loadChenjiClasses, buildChenjiCourseware } from './chenji.mjs?v=20261226-cjfix1';
import { createHomeNavigation } from './homeNav.mjs?v=20261217-home';
import { loadPageMapping, pageMapping, slidePage, slideCount } from './coursewarePages.mjs?v=20261022-reader';
import { layoutPoint, layoutRect, layoutSize, setupDisplayControls } from './orientation.mjs?v=20261221-fs1';
import { buildStoreZipBlob } from './simpleZip.mjs?v=20261223-batchops1';
import { createDocumentPreview } from './documentPreview.mjs?v=20261226-vidins1';
import { showAppDialog, showPasswordDialog, dismissAppDialog } from './dialogs.mjs?v=20261228-pdfpw1';
import { createQuickPagePicker } from './quickPage.mjs?v=20261224-srvpdf1';
import { createQrScanner } from './qrScanner.mjs?v=20261220-qr2';
import { createVideoScrubber } from './videoRemote.mjs?v=20261224-embedvid1';
import { openImageCropper, openCoursewareSnipDialog } from './imageCropper.mjs?v=20261222-prep3';
import { openChenjiAnswerPicker } from './chenjiAnswerPicker.mjs?v=20261226-cjfix1';
import { createScheduleManager } from './scheduleManager.mjs?v=20270101-theme1';
// iPhone 网页版教师端主流程。
// 界面状态机与 Android MainActivity 一致：
//   auth -> home(备课 / 上课 / 设置) -> 课堂菜单 -> (live | courseware | record)

import {
  $,
  storage,
  toast,
  showView as showBaseView,
  showOverlay,
  hideOverlay,
  setOverlayText,
  setOverlayProgress,
  formatBytes,
  clamp,
  deviceAngle,
  isStandalone,
  isIos
} from './util.js?v=20260919f';
import { SignalingClient, resolveWebSocketUrl } from './signaling.js?v=20261221-imgfit1';
import { createClassroom } from './classroom.js?v=20270101-sched10';
import { LivePublisher } from './publisher.js';
import { MediaPipeline } from './pipeline.js?v=20261222-neutral1';
import { mediaPreviewGeometry } from './mediaGeometry.js?v=20260920a';
import { CoursewareClient, coursewareFormatLabel } from './courseware.js?v=20261228-pdfpw1';
import { mediaKind, prepareImageFile, ensureMediaUploaded } from './mediaFiles.mjs?v=20261012-ios3';
import { AnnotationBoard, drawAnnotationStroke, stylusBusy, PEN_WIDTH_LEVELS, PEN_TYPES } from './annotation.js?v=20261226-ink1';
import { MicroLessonRecorder, MICRO_LESSON_FPS, microLessonRecordingSupported, recordFrameSize, microLessonLibrary } from './microLesson.js?v=20261221-share1';
import { openPdfDocument, renderPdfPage, destroyPdfDocument, preferredCoursewareRenderEdge, warmPdfJs } from './pdfview.js?v=20261224-srvpdf1';
import { ListPreviews, playbackProgress } from './listPreviews.mjs?v=20261223-thumbann1';
import { createCoursewareLinks } from './coursewareLinks.mjs?v=20261022-reader';

let mediaListPreviews = null;
let coursewareListPreviews = null;
let recordListPreviews = null;
let coursewareLinkControls = null;
let documentPreview = null;
let quickPagePicker = null;
let scheduleManager = null;
let recordQuickPagePicker = null;
let recordListFilter = 'all';
let qrScanner = null;
/** 大屏回传的黑板/白板状态：按钮文字与高亮以它为准，避免两端显示不一致 */
let boardSession = null;
/** 登录后的主界面：底部胶囊切换与三个横向面板 */
let homeNav = null;
/** 顶部方向/全屏控制器；主界面设置页与课堂显示条共用同一份状态 */
let displayControls = null;
/** 本节课黑板上的笔迹：收起手机板书时保留，再打开还是这些内容（大屏那边也一直保留） */

/** 手机端板书：整屏覆盖层 + 固定坐标画布，笔迹实时发给大屏黑板 */
function openBoard(background, notify = true) {
  if (!state.joined) { toast('还没有连接课堂', { warn: true }); return; }
  const mode = background === 'light' ? 'light' : 'dark';
  if (boardSession) { switchBoardTheme(mode); return; }
  const sheet = $('boardSheet');
  const canvas = $('boardCanvas');
  sheet.hidden = false;
  const board = new TeachingBoard({ canvas,
    emit: payload => state.signaling?.send({ ...payload, page:board.page, color: payload.colorHex, type: 'board.annotation' }),
    onHover: position => sendTeacherHover(position, 'board', board.page),
    control: (action, extra) => state.signaling?.send({type:'board.control',action,page:board.page,...extra}),
    onChange: refreshBoardToolbar
  });
  const reference=globalThis.createBoardSync({board:()=>({currentPage:board.page}),canvas:()=>$('boardReferenceHost'),overlay:()=>$('boardReferenceHost'),
    getRect: layoutRect, getPoint: layoutPoint,
    send:message=>board.control('reference',{reference:message.reference})});
  board.penType = PEN_TYPES.includes(state.penType) ? state.penType : 'pen';
  boardSession = { board, reference, background: mode };
  state.board.active = true;
  state.board.background = mode;
  applyBoardTheme();
  refreshBoardToolbar();
  syncBoardButtons();
  if(notify)state.signaling?.sendBlackboardState(true, mode);
  board.control('request');
}

function closeBoard(notify = true) {
  if (!boardSession) return;
  // 笔迹由大屏保留；重开时请求当前页的权威快照。
  boardSession.board.finish();
  boardSession.board.setEnabled(false);
  boardSession.reference.destroy();
  boardSession = null;
  $('boardSheet').hidden = true;
  state.board.active = false;
  syncBoardButtons();
  if(notify)state.signaling?.sendBlackboardState(false, state.board.background);
}

function switchBoardTheme(background) {
  if (!boardSession) return;
  const mode = background === 'light' ? 'light' : 'dark';
  if (boardSession.background === mode) return;
  boardSession.background = mode;
  state.board.background = mode;
  applyBoardTheme();
  state.signaling?.sendBlackboardState(true, mode);
}

function applyBoardTheme() {
  const light = state.board.background === 'light';
  $('boardSheet').classList.toggle('is-light', light);
  if (boardSession) { boardSession.board.light = light; boardSession.board.draw(); }
  if ($('boardTitle')) $('boardTitle').textContent = light ? '白板' : '黑板';
  $('boardSwitchButton').textContent = light ? '黑板' : '白板';
}

function refreshBoardToolbar() {
  const board = boardSession?.board;
  const count = board?.strokes?.length || 0;
  $('boardPanButton').textContent = board?.panMode ? '书写' : '移动';
  const widthIndex = PEN_WIDTH_LEVELS.indexOf(board?.width);
  $('boardWidthButton').textContent = PEN_WIDTH_LABELS[widthIndex >= 0 ? widthIndex : 1];
  $('boardEraserButton').classList.toggle('is-active', board?.eraser === true);
  $('boardUndoButton').disabled = !board?.ready;
  $('boardClearButton').disabled = !board?.ready || count === 0;
  $('boardInsertButton').disabled = !board?.ready;
  updatePenTypeButtons($('boardSheet')?.querySelector('.board-tools'), board);
}

function handleViewerBlackboardState(message) {
  state.board.active = message?.active === true;
  state.board.background = message?.background === 'light' ? 'light' : 'dark';
  // 大屏本地关掉了黑板（或有另一台设备操作）：手机这块也要跟着收起来
  if (boardSession && !state.board.active) {
    closeBoard(false);
  }
  if(!boardSession && state.board.active && ['CoursewarePlay','MediaCast'].includes(state.screen))openBoard(state.board.background,false);
  if (boardSession) { boardSession.background = state.board.background; applyBoardTheme(); }
  syncBoardButtons();
}

function syncBoardButtons() {
  document.querySelectorAll('[data-board-mode]').forEach(button => {
    const mode = button.dataset.boardMode === 'light' ? 'light' : 'dark';
    const active = state.board.active && state.board.background === mode;
    button.textContent = active ? (mode === 'dark' ? '关闭黑板' : '关闭白板') : (mode === 'dark' ? '黑板' : '白板');
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    button.disabled = !state.joined;
  });
}

function toggleBoard(mode) {
  const background = mode === 'light' ? 'light' : 'dark';
  if (!state.joined) { toast('还没有连接课堂', { warn: true }); return; }
  const nextActive = !(state.board.active && state.board.background === background);
  state.board.active = nextActive;
  state.board.background = background;
  syncBoardButtons();
  state.signaling?.sendBlackboardState(nextActive, background);
  toast(!nextActive ? '已关闭黑板/白板' : (background === 'light' ? '大屏已切换到白板' : '大屏已切换到黑板'));
}

function showView(name) {
  dismissAppDialog();
  qrScanner?.close();
  documentPreview?.close();
  quickPagePicker?.close();
  recordQuickPagePicker?.close();
  closePrepActionDialog();
  closePrepRenameDialog();
  if (name !== 'Home') {
    const active = document.activeElement;
    if (active && $('viewHome')?.contains(active)) active.blur?.();
  }
  if (name !== 'MediaQueue') { mediaListPreviews?.destroy(); mediaListPreviews = null; }
  if (name !== 'CoursewareList') {
    coursewareListPreviews?.destroy();
    coursewareListPreviews = null;
    if (coursewareListState.batchMode) {
      coursewareListState.batchMode = false;
      coursewareListState.selectedIds.clear();
    }
  }
  if (name !== 'RecordList') { recordListPreviews?.destroy(); recordListPreviews = null; }
  // 兜底：切走录制页时如果还在录（断线、被跳回别的页），直接丢弃这一段，避免后台空转
  if (name !== 'Record' && recordSession.recorder) stopRecordForNavigation();
  // 进入任何页面都刷新一次黑板按钮（连接状态、大屏回传的状态可能刚变）
  syncBoardButtons();
  showBaseView(name);
  // 只有登录后的主界面隐藏顶部显示条：方向、全屏已收进设置页；
  // 课堂、录制、扫描直达等流程仍保留原来的顶部显示条。
  $('orientationRoot').dataset.homeActive = String(name === 'Home');
}

/** 离开录制页时统一收尾：丢弃未保存的录制并停掉计时 */
function stopRecordForNavigation() {
  recordSession.recorder?.cancel();
  recordSession.recorder = null;
  stopRecordTimer();
  recordSession.busy = false;
}

// 摄像头采集与推流参数。原先由功能菜单里的「画质」选项切换，实际只影响
// getUserMedia 的期望长边与 WebRTC 码率，课堂投屏下看不出差别，已固定为原"标准"档。
const CAMERA_WIDTH = 1280;
const CAMERA_HEIGHT = 960;
const CAMERA_FPS = 24;
const LIVE_MAX_BITRATE = 6000000;

const state = {
  config: null,
  apiBase: '',
  token: null,
  username: null,
  temporary: false,
  signaling: null,
  pipeline: null,
  publisher: null,
  coursewareClient: null,
  roomCode: null,
  joined: false,
  screen: 'Auth',
  homeTab: 'class',
  liveMode: 'camera', // camera | image
  liveActive: false,
  torchOn: false,
  courseware: null,
  // 图片视频投屏队列（与 Android 一致：上传后由大屏加载，投屏中可直接切换）
  media: { queue: [], index: -1, preloading: false, uploading: false, serverList: false, origin: 'Menu' },
  // 大屏端视频播放状态（遥控器界面用）
  video: { playing: false, position: 0, duration: 0, muted: false, volume: 100 },
  // 画笔标注：图片投屏与课件投屏各一块画板
  mediaBoard: null,
  cwBoard: null,
  // 课件标注按页缓存笔迹与插图（与 Android coursewarePdfStrokes 一致）
  cwStrokes: { store: new Map(), images: new Map(), page: 0 },
  cwPdf: {
    doc: null,
    url: '',
    pageCount: 0,
    rendering: false,
    pendingPage: 0,
    renderedPage: 0,
    ignoreRemotePageUntil: 0,
    cache: new Map(),
    renderGen: 0,
    renderTask: null,
    prefetchGen: 0,
    prefetchTask: null,
    prefetchTimer: 0
  },
  // 课件预览视口（与安卓端 ZoomableImageView 的 userScale / translateX / translateY 同构）
  cwView: {
    scale: 1,
    translateX: 0,
    translateY: 0,
    // iPad 整页可显示时用它驱动大屏逐屏滚动（同安卓 bigScrollActive / bigProgressY）
    bigScrollActive: false,
    bigProgressY: 0,
    lastNotifyAt: 0
  },
  resumeLiveAfterJoin: false,
  // 大屏黑板/白板（手机端只开关，笔迹仍在大屏触摸屏上写）
  board: { active: false, background: 'dark' },
  pendingCoursewareClose: false,
  // 图片/视频投屏期间课件"挂起"：state.courseware 仍保留，但不再采信大屏回传的课件状态
  coursewareSuspended: false,
  // 笔画粗细（三档）与笔型（钢笔 / 艺术钢笔 / 荧光笔）
  penWidth: PEN_WIDTH_LEVELS[1],
  penType: 'pen',
  // 这份课件是从哪个页面打开的（'CoursewareList' 表示服务器课件列表）；
  // 结束播放时据此回到列表，而不是一律回主菜单
  coursewareOrigin: null,
  uploadAbort: null,
  lastHiddenAt: 0
};
const HOME_TABS = ['prepare', 'class', 'settings'];
/** 只有后台管理返回这类明确导航会带 ?home=，且只消费一次；普通登录/刷新仍默认上课 */
let pendingHomeTab = (() => {
  try {
    const value = new URL(window.location.href).searchParams.get('home');
    return HOME_TABS.includes(value) ? value : null;
  } catch { return null; }
})();
let scannedEntry = (() => {
  const params = new URL(window.location.href).searchParams;
  const code = params.get('code'), entry = params.get('entry');
  return /^\d{4}$/.test(code || '') && /^[a-f0-9]{48}$/.test(entry || '') ? { code, entry } : null;
})();
const GUEST_SESSION_KEY = 'myclass.ios.guest';
function savedGuestSession() {
  try {
    const guest = JSON.parse(sessionStorage.getItem(GUEST_SESSION_KEY));
    return guest?.entry === scannedEntry?.entry ? guest : null;
  } catch { return null; }
}
function clearScannedEntry() {
  scannedEntry = null;
  const url = new URL(window.location.href);
  url.searchParams.delete('code'); url.searchParams.delete('entry');
  window.history.replaceState(null, '', url.href);
}
let viewerCoursewareViewport = null;

// ---------------------------------------------------------------- 引导
const classroom = createClassroom(state, {
  getRecommendedClass: (list) => scheduleManager?.getRecommendedLessonClass?.(list),
  onChange: () => {
    // 切换上课班级后，同步刷新课堂菜单的「续讲上节课件」入口与最新课件进度
    updateMenuResumeTile();
    if (state.token && !state.temporary) {
      scheduleManager?.refreshClassProgressOnly?.();
    }
    // 切换上课班级后，播放列表里的“上次进度”要换成新班级的进度；
    // 课件管理页有独立的查看班级，不跟着变。
    if (!coursewareManageMode && state.joined && state.token && state.screen === 'CoursewareList') {
      loadServerCourseware({ forManage: false });
    }
  }
});
let campusChecking = false;

// 校园服务自检的超时时间：超过就判为失败，老师可点“重新检测”。
const CAMPUS_TIMEOUT_MS = 5000;

// 最近一次自检失败的原因（{ url, reason }）。Network 屏会把它显示出来，
// 现场就能分辨是“超时”“连不上（多半是证书不受信任）”“HTTP 403”还是“被认证页拦截”。
let campusFailure = null;

/** 相对路径按“当前入口”解析：/myclass/ios/ 下的 ../health → /myclass/health */
function campusUrl(relative) {
  try {
    return new URL(relative, window.location.href).href;
  } catch {
    return relative;
  }
}

/** 抛错时捎带上排查信息，供 Network 屏展示 */
function campusError(url, reason) {
  const error = new Error(reason);
  error.campusFailure = { url, reason };
  return error;
}

/** 区分“超时”和“连不上”：后者常见于不在同一网段，或 https 自签证书未被信任 */
function describeFetchError(error) {
  if (error?.name === 'AbortError') return `超过 ${CAMPUS_TIMEOUT_MS / 1000} 秒没有响应`;
  if (error instanceof TypeError) return '无法建立连接（网络不通，或 https 证书未被信任）';
  return error?.message || '未知错误';
}

async function campusFetch(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CAMPUS_TIMEOUT_MS);
  try { return await fetch(url, { ...options, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}

function showNetwork(message = '') {
  state.screen = 'Network';
  showView('Network');
  const messageNode = $('networkMessage');
  const detailNode = $('networkDetail');
  let detail = '';
  if (message) {
    messageNode.textContent = message;
  } else if (navigator.onLine === false) {
    messageNode.textContent = '当前没有网络，请连接校园 Wi-Fi 后重试。';
  } else if (campusFailure) {
    messageNode.textContent = `无法访问投屏服务：${campusFailure.reason}`;
    detail = `请求地址：${campusFailure.url}`;
  } else {
    messageNode.textContent = '无法访问校园服务器，请确认已连接校园 Wi-Fi；若已连接，请检查网络或服务器状态。';
  }
  detailNode.textContent = detail;
  detailNode.hidden = detail === '';
}

/** Network 屏兜底：清掉 Service Worker 与 Cache Storage 后重新打开。
    主屏幕图标打不开、浏览器打开正常时，多半是旧图标 + 旧缓存，走这里即可，
    不必让老师去删图标（清缓存入口原先只在设置菜单里，进不去菜单就用不上）。 */
async function clearCacheAndReopen() {
  $('networkRetry').disabled = true;
  $('networkClearCache').disabled = true;
  showNetwork('正在清除缓存并重新打开…');
  await clearAppCaches();
  const url = new URL(window.location.href);
  // 此时还没有 state.config，用时间戳保证这次一定绕开 HTTP 缓存
  url.searchParams.set('v', String(Date.now()));
  window.location.replace(url.href);
}

async function bootstrap() {
  // 先把地址栏里上一次重载留下的 ?v= 抹掉，避免它被“添加到主屏幕”存进图标地址
  cleanCacheBustParam();
  // 标注画板只依赖 DOM，最先初始化：即使后续配置/登录失败，画笔相关代码也不会拿到空画板
  setupAnnotationBoards();
  bindStaticEvents();
  registerServiceWorker();
  $('networkRetry').addEventListener('click', () => {
    if (typeof window.MyClassNative?.reconnectServer === 'function') {
      window.MyClassNative.reconnectServer();
      return;
    }
    void connectCampus();
  });
  $('networkClearCache').addEventListener('click', clearCacheAndReopen);
  window.addEventListener('online', () => { if (state.screen === 'Network') connectCampus(); });
  window.addEventListener('offline', () => { if (['Auth', 'Home'].includes(state.screen)) showNetwork(); });
  await connectCampus();
}

async function connectCampus() {
  if (campusChecking) return;
  campusChecking = true;
  $('networkRetry').disabled = true;
  showNetwork('正在检测校园投屏服务…');
  const healthUrl = campusUrl('../health');
  try {
    let health;
    try {
      health = await campusFetch(healthUrl, { cache: 'no-store' });
    } catch (error) {
      throw campusError(healthUrl, describeFetchError(error));
    }
    if (!health.ok) throw campusError(healthUrl, `服务器返回 HTTP ${health.status}`);
    let payload;
    try {
      payload = await health.json();
    } catch {
      // 校园网认证页 / 代理可能以 200 返回一段 HTML，此时拿到的不是投屏服务
      throw campusError(healthUrl, '返回内容不是投屏服务（可能被认证页或代理拦截）');
    }
    if (payload.service !== 'myclass') throw campusError(healthUrl, `服务标识不匹配（${payload.service ?? '未知'}）`);
    state.config = await loadConfig();
    campusFailure = null;
  } catch (error) {
    campusFailure = error?.campusFailure ?? { url: healthUrl, reason: describeFetchError(error) };
    showNetwork();
    campusChecking = false;
    $('networkRetry').disabled = false;
    return;
  }
  state.apiBase = new URL('../api', window.location.href).href.replace(/\/$/, '');
  state.coursewareClient = new CoursewareClient({ apiBase: state.apiBase, token: null });
  if (!state.pipeline) setupPipeline();

  updateDisplayedVersion();
  $('connectServerHint').textContent = `投屏及管理地址：${window.location.host}/myclass`;

  // 启动即做一次版本自检：服务端已升级而本机仍是旧代码时提示更新
  checkForUpdate();
  // PWA 常年挂在后台不重启：回到前台 / 从浏览器缓存恢复时重新拉一次 /api/config，
  // 否则 state.config 还是旧的版本号，光调用 checkForUpdate 永远发现不了新版本。
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refreshConfigAndCheckUpdate();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void refreshConfigAndCheckUpdate();
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') void refreshConfigAndCheckUpdate();
  }, 10 * 60 * 1000);

  const guest = savedGuestSession();
  const token = guest?.token || storage.get('token');
  if (!token) {
    campusChecking = false;
    $('networkRetry').disabled = false;
    showAuth();
    return;
  }

  state.token = token;
  state.coursewareClient.setToken(token);
  showNetwork('校园网络已连接，正在恢复登录…');
  let me;
  try {
    me = await apiMe();
  } catch (error) {
    if (error.status === 401) {
      clearAuth(); showAuth(); toast('登录已过期，请重新登录', { warn: true });
    } else {
      campusFailure = error?.campusFailure ?? { url: `${state.apiBase}/auth/me`, reason: describeFetchError(error) };
      showNetwork();
    }
    campusChecking = false;
    $('networkRetry').disabled = false;
    return;
  }
  state.username = me.username;
  state.temporary = me.temporary === true;
  if (!state.temporary) storage.set('username', me.username);
  if (me.theme === 'light' || me.theme === 'dark') {
    applyUiTheme(me.theme, { persist: true, syncServer: false, announce: false });
  }
  updateDisplayedVersion();
  campusChecking = false;
  $('networkRetry').disabled = false;
  enterAfterAuth();
}

async function loadConfig() {
  const url = campusUrl('../api/config');
  let response;
  try {
    response = await campusFetch(url, { cache: 'no-store' });
  } catch (error) {
    throw campusError(url, describeFetchError(error));
  }
  if (!response.ok) throw campusError(url, `服务器返回 HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw campusError(url, '返回内容不是服务配置（可能被认证页或代理拦截）');
  }
}

const UI_THEME_KEY = 'myclass.ui.theme';

function applyUiTheme(theme, { persist = true, syncServer = false, announce = false } = {}) {
  const mode = theme === 'light' ? 'light' : 'dark';
  if (mode === 'light') {
    document.documentElement.dataset.theme = 'light';
  } else {
    delete document.documentElement.dataset.theme;
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', mode === 'light' ? '#f1f5f9' : '#071012');
  document.querySelectorAll('[data-settings-theme]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.settingsTheme === mode));
  });
  if (persist) {
    try { localStorage.setItem(UI_THEME_KEY, mode); } catch { /* ignore */ }
  }
  if (syncServer && state.token && state.apiBase && !state.temporary) {
    fetch(`${state.apiBase}/auth/theme`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${state.token}`
      },
      body: JSON.stringify({ theme: mode }),
      cache: 'no-store'
    }).catch(() => {});
  }
  if (announce) {
    toast(mode === 'light' ? '已切换为浅色主题（全端同步生效）' : '已切换为深色主题（全端同步生效）', { duration: 1800 });
  }
}

async function apiMe() {
  const response = await campusFetch(`${state.apiBase}/auth/me`, {
    headers: { Authorization: `Bearer ${state.token}` },
    cache: 'no-store'
  });
  if (!response.ok) throw Object.assign(new Error('验证登录失败'), { status: response.status });
  return response.json();
}

function clearAuth() {
  dismissAppDialog();
  classroom.reset();
  resetManageClasses();
  state.token = null;
  state.username = null;
  state.temporary = false;
  try { sessionStorage.removeItem(GUEST_SESSION_KEY); } catch {}
  storage.remove('token');
  storage.remove('username');
  state.coursewareClient?.setToken(null);
  // 后台管理页使用独立的 admin_token，切换用户时一并清掉，避免用旧账号自动进入
  try { localStorage.removeItem('admin_token'); } catch { /* 隐私模式下忽略 */ }
}

// ---------------------------------------------------------------- 认证

let authMode = 'login';
let authBusy = false;

function clearAuthErrors() {
  for (const id of ['authUsername', 'authPassword', 'authPasswordConfirm']) {
    $(id).removeAttribute('aria-invalid');
    $(id + 'Error').hidden = true;
    $(id + 'Error').textContent = '';
  }
  $('authError').hidden = true;
  $('authError').textContent = '';
}

function authError(message, field) {
  const error = field ? $(field + 'Error') : $('authError');
  error.textContent = message;
  error.hidden = false;
  if (field) {
    $(field).setAttribute('aria-invalid', 'true');
    $(field).focus();
  }
}

function resetAuthPasswords() {
  for (const id of ['authPassword', 'authPasswordConfirm']) { $(id).value = ''; $(id).type = 'password'; }
  $('authForm').querySelectorAll('[data-password-toggle]').forEach(button => {
    button.textContent = '显示';
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-label', button.dataset.passwordToggle === 'authPassword' ? '显示密码' : '显示确认密码');
  });
}

function renderAuthForm() {
  const register = authMode === 'register';
  $('authTitle').textContent = register ? '注册账号' : '登录上课';
  $('authHint').textContent = register
    ? '设置账号和密码，注册成功后自动登录'
    : scannedEntry ? `课堂 ${scannedEntry.code} · 请选择登录或不登录上课` : '登录后保留课件，下次扫码自动登录';
  $('authUsername').placeholder = register ? '请设置账号，如：张老师' : '请输入注册时设置的账号';
  $('authPassword').placeholder = register ? '请设置 4–32 位密码' : '请输入密码';
  $('authPassword').autocomplete = register ? 'new-password' : 'current-password';
  $('authPasswordConfirm').required = register;
  for (const id of ['authConfirmField', 'authUsernameHint', 'authPasswordHint', 'authRegister', 'authLoginPrompt']) $(id).hidden = !register;
  for (const id of ['authLogin', 'authRegisterPrompt']) $(id).hidden = register;
  for (const id of ['authGuest', 'authGuestHint']) $(id).hidden = register || !scannedEntry;
  $('authLogin').textContent = scannedEntry ? '登录并上课' : '登录';
  $('authRegister').textContent = scannedEntry ? '注册并上课' : '注册并登录';
  $('authGuest').textContent = '不登录上课';
}

function setAuthBusy(busy, action) {
  authBusy = busy;
  $('authForm').querySelectorAll('input,button').forEach(element => { element.disabled = busy; });
  renderAuthForm();
  if (busy) $(action === 'guest' ? 'authGuest' : authMode === 'register' ? 'authRegister' : 'authLogin').textContent =
    action === 'guest' ? '正在进入课堂…' : authMode === 'register' ? '正在注册…' : '正在登录…';
}

function switchAuthMode(mode) {
  if (authBusy) return;
  authMode = mode;
  clearAuthErrors();
  resetAuthPasswords();
  renderAuthForm();
  (mode === 'login' && $('authUsername').value.trim() ? $('authPassword') : $('authUsername')).focus();
}

async function performAuth(isRegister) {
  if (authBusy) return;
  clearAuthErrors();
  const username = $('authUsername').value.trim();
  const password = $('authPassword').value;

  if (!username) return authError(isRegister ? '请先设置一个账号，可以直接用姓名。' : '请输入账号。', 'authUsername');
  if (username.length < 2) return authError('账号至少需要 2 个字。', 'authUsername');
  if (!password) return authError(isRegister ? '请设置登录密码。' : '请输入密码。', 'authPassword');
  if (password.length < 4) return authError('密码至少需要 4 位。', 'authPassword');
  if (isRegister) {
    if (username.length > 20 || !/^[一-龥a-zA-Z0-9_]+$/.test(username)) return authError('账号支持中英文、数字和下划线，长度为 2–20 个字。', 'authUsername');
    if (password.length > 32) return authError('密码最多支持 32 位。', 'authPassword');
    if (!$('authPasswordConfirm').value) return authError('请再次输入刚才设置的密码。', 'authPasswordConfirm');
    if ($('authPasswordConfirm').value !== password) return authError('两次输入的密码不一致，请重新输入。', 'authPasswordConfirm');
  }

  setAuthBusy(true);

  try {
    const response = await campusFetch(`${state.apiBase}/auth/${isRegister ? 'register' : 'login'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(payload.error || `HTTP ${response.status}`), { status: response.status });

    state.token = payload.token;
    state.username = payload.username;
    state.temporary = false;
    resetManageClasses();
    storage.set('token', payload.token);
    storage.set('username', payload.username);
    if (payload.theme === 'light' || payload.theme === 'dark') {
      applyUiTheme(payload.theme, { persist: true, syncServer: false, announce: false });
    }
    state.coursewareClient?.setToken(payload.token);
    resetAuthPasswords();
    if ($('authForm').contains(document.activeElement)) document.activeElement.blur();
    enterAfterAuth();
    toast(isRegister ? '注册成功，已自动登录' : '登录成功');
  } catch (error) {
    // Keep the form and its contents visible so teachers can correct or retry.
    setAuthBusy(false);
    if (isRegister && error.status === 409) authError('这个账号已注册，请返回登录，或换一个账号。', 'authUsername');
    else if (!isRegister && error.status === 401) authError('账号或密码不正确，请检查后重试。');
    else authError(error.status ? error.message || '操作失败，请重试。' : '网络连接不稳定，请检查网络后重试。填写内容已保留。');
  } finally {
    setAuthBusy(false);
  }
}

function showAuth() {
  hideOverlay();
  state.screen = 'Auth';
  showView('Auth');
  authMode = 'login';
  clearAuthErrors();
  resetAuthPasswords();
  renderAuthForm();
}

function enterAfterAuth() {
  if (!scannedEntry) { showConnect(); return; }
  showOverlay(`正在连接课堂 ${scannedEntry.code}…`);
  connectToRoom(scannedEntry.code);
}

async function useGuestAccount() {
  if (!scannedEntry || authBusy) return;
  clearAuthErrors();
  setAuthBusy(true, 'guest');
  try {
    const response = await campusFetch(`${state.apiBase}/auth/guest`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(scannedEntry) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || '创建临时账户失败');
    state.token = payload.token;
    state.username = payload.username;
    state.temporary = true;
    state.coursewareClient.setToken(payload.token);
    try { sessionStorage.setItem(GUEST_SESSION_KEY, JSON.stringify({ token: payload.token, entry: scannedEntry.entry })); } catch {}
    resetAuthPasswords();
    enterAfterAuth();
  } catch (error) { authError(error.message || '连接失败，请重试'); }
  finally { setAuthBusy(false); }
}

function clearHomeIntentParam() {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('home')) return;
    url.searchParams.delete('home');
    window.history.replaceState(null, '', url.href);
  } catch { /* 个别 WebView 不允许 replaceState：留在地址里也只消费一次 */ }
}

/** 读取一次性返回标签并清除地址参数；普通进入一律回上课 */
function takeHomeTab() {
  const tab = pendingHomeTab && HOME_TABS.includes(pendingHomeTab) ? pendingHomeTab : 'class';
  pendingHomeTab = null;
  clearHomeIntentParam();
  return tab;
}

function discardHomeIntent() {
  pendingHomeTab = null;
  clearHomeIntentParam();
}

function showHome(tab = 'class') {
  const target = HOME_TABS.includes(tab) ? tab : 'class';
  hideOverlay();
  state.homeTab = target;
  state.screen = 'Home';
  showView('Home');
  homeNav?.select(target, { animate: false });
  syncSettingsUI();
  scheduleManager?.updateSettingsCardSummary?.();
  if (state.token) {
    setTimeout(() => {
      clipboardLinkControls?.checkAuto?.();
      scheduleManager?.syncFromServer?.();
    }, 250);
  }
}

function openAdminConsole(returnTab = 'class') {
  // 后台管理页与 iOS 端使用不同的 localStorage 键；把当前登录态带过去，
  // 老师不需要在后台再登录一次。返回时后台把 home 参数带回（见 admin.js）。
  try {
    if (state.token) localStorage.setItem('admin_token', state.token);
    else localStorage.removeItem('admin_token');
  } catch { /* 隐私模式下忽略 */ }
  const params = new URLSearchParams({ from: 'ios' });
  if (HOME_TABS.includes(returnTab) && returnTab !== 'class') params.set('home', returnTab);
  window.location.href = `../admin.html?${params.toString()}`;
}

function switchUserAccount() {
  pendingHomeTab = null;
  clearHomeIntentParam();
  disconnectAndBack();
  clearAuth();
  showAuth();
}

async function confirmSwitchUserAccount() {
  if (!state.username) { switchUserAccount(); return; }
  const confirmed = await showAppDialog({
    title: '切换用户',
    message: `将退出当前账号「${state.username}」并返回登录页。未保存的内容会丢失。`,
    confirmText: '切换用户',
    cancelText: '取消'
  });
  if (confirmed === true) switchUserAccount();
}

function showConnect() {
  const tab = takeHomeTab();
  showHome(tab);
  $('connectHint').textContent = '请输入教室大屏上的 4 位连接码';
  if (tab !== 'class') return;
  setTimeout(() => {
    if (state.screen === 'Home' && state.homeTab === 'class' && $('clipboardDialog').hidden) {
      $('roomCodeInput')?.focus();
    }
  }, 120);
}

function getPendingClassResumeProgress() {
  if (state.courseware || !state.joined || state.temporary || !state.coursewareClient) return null;
  const classId = classroom.currentClassId();
  const className = classroom.currentClassName();
  if (!classId && !className) return null;
  const prog = scheduleManager?.getClassLastProgress?.(classId, className);
  if (!prog || (!prog.coursewareId && !prog.title && !prog.fileName)) return null;
  if (typeof prog.remaining === 'number' && prog.remaining <= 0) return null;
  return { ...prog, classId: classId || prog.classId || '', className: className || prog.className || '' };
}

function updateMenuResumeTile() {
  const btn = $('menuResumeCourseware');
  if (!btn) return;
  const titleEl = btn.querySelector('strong');
  const subEl = btn.querySelector('small');
  if (state.courseware) {
    btn.hidden = false;
    if (titleEl) titleEl.textContent = '继续播放课件';
    if (subEl) {
      const pg = Number(state.courseware.page) || 1;
      subEl.textContent = `回到大屏课件：《${state.courseware.title || '课件'}》第 ${pg} 页`;
    }
    return;
  }
  const prog = getPendingClassResumeProgress();
  if (prog) {
    btn.hidden = false;
    const name = prog.title || prog.fileName || '课件';
    const pageInfo = prog.pageCount > 0
      ? `第 ${prog.page}/${prog.pageCount} 页${typeof prog.remaining === 'number' && prog.remaining > 0 ? `，余 ${prog.remaining} 页` : ''}`
      : `第 ${prog.page} 页`;
    if (titleEl) titleEl.textContent = `续讲上节课件（${prog.className || '当前班'}）`;
    if (subEl) subEl.textContent = `《${name}》${pageInfo}`;
    return;
  }
  btn.hidden = true;
}

function showMenu() {
  if (!state.joined) {
    showConnect();
    return;
  }
  state.screen = 'Menu';
  showView('Menu');
  const version = displayAppVersion();
  $('menuVersion').textContent = state.temporary ? '临时使用 · 下课后清除全部资料' : `已登录：${state.username || ''}${version ? ` · v${version}` : ''}`;
  $('menuStatus').textContent = `已连接课堂 ${state.roomCode || ''}`;
  updateMenuResumeTile();
  // 离开投屏/课件页时收起画笔，避免回到菜单后工具栏残留
  setMediaPenMode(false);
  setCoursewarePenMode(false);
}

/**
 * 临时切出课件播放页：回菜单，但课件继续留在大屏播放（本地预览也不释放），
 * 之后从菜单的「继续播放课件」回来。区别于「结束播放」——那个会真的结束并释放。
 */
function leaveCoursewareToMenu() {
  persistCoursewareProgress(state.courseware, { immediate: true });
  showMenu();
  toast('课件仍在大屏播放，可从「继续播放课件」回来');
}

async function resumeClassLastCourseware(prog) {
  if (!state.joined || !state.coursewareClient || !prog) return;
  const token = state.token, room = state.roomCode;
  showOverlay('正在打开上节课件...');
  try {
    const items = await state.coursewareClient.list(prog.classId || classroom.currentClassId());
    if (!state.joined || state.token !== token || state.roomCode !== room) { hideOverlay(); return; }
    const target = (Array.isArray(items) ? items : []).find((it) => (
      (prog.coursewareId && it.id === prog.coursewareId)
      || (prog.fileName && it.fileName === prog.fileName)
      || (prog.title && it.title === prog.title)
    ));
    hideOverlay();
    if (!target) {
      toast('上节课件已删除或变更，已为你打开课件列表', { warn: true });
      void loadServerCourseware({ forManage: false });
      return;
    }
    await openCourseware(target, { skipResumePrompt: true, forceStartPage: prog.page || 1 });
  } catch (error) {
    hideOverlay();
    toast(error?.message || '打开上节课件失败，请从「播放课件」进入', { warn: true });
  }
}

/** 从菜单回到课件播放页：支持续讲本节暂离课件，或一键续讲当前班级上节未讲完的课件 */
function resumeCourseware() {
  const cw = state.courseware;
  if (!cw) {
    const prog = getPendingClassResumeProgress();
    if (prog) {
      void resumeClassLastCourseware(prog);
      return;
    }
    toast('当前没有正在播放的课件', { warn: true });
    return;
  }
  state.coursewareSuspended = false;
  // 大屏已经切回课件，图片/视频投屏这一轮结束：清掉本地投屏队列，
  // 否则之后开摄像头时还会以为"正在投屏"而多发一次 courseware.close
  resetMediaCastState();
  state.screen = 'CoursewarePlay';
  showView('CoursewarePlay');
  updateCoursewareStatus();
  state.signaling?.sendCoursewareOpen({
    url: cw.url,
    title: cw.title,
    page: cw.page || 1,
    screen: cw.screen || 1,
    linkUrl: cw.linkUrl,
    fitMode: 'fit-width'
  });
  // 本地预览还在就按当前页重画一遍（离开期间页码可能已变），不在就重新准备
  if (state.cwPdf.doc) renderCoursewarePage(cw.page || 1);
  else prepareCoursewarePreview().catch(() => {});
}

// ---------------------------------------------------------------- 信令

function ensureSignaling() {
  if (state.signaling) return state.signaling;

  const signaling = new SignalingClient({
    wsUrl: resolveWebSocketUrl(state.config?.wsPath),
    handlers: {
      onJoinAccepted: handleJoinAccepted,
      onStudentSelection: classroom.receive,
      onStudentRoll: classroom.result,
      onViewerConnection: online => {
        classroom.viewer(online);
        if(boardSession){boardSession.board.suspend();if(online)boardSession.board.control('request');}
      },
      onJoinRejected: (message) => {
        hideOverlay();
        state.joined = false;
        classroom.reset();
        toast(message, { warn: true });
        state.roomCode = null;
        if (state.temporary) endTemporarySession();
        else if (/登录已过期/.test(message)) { clearAuth(); showAuth(); }
        else { clearScannedEntry(); showConnect(); }
      },
      onKicked: (message) => {
        toast(message, { warn: true });
        leaveRoom();
        finishLessonLocally();
      },
      onServerClosed: (message) => {
        toast(message, { warn: true });
        leaveRoom();
        finishLessonLocally();
      },
      onAnswer: async (sdp) => {
        try {
          if (nativeShell?.screenActive) nativeShell.answer(sdp);
          else await state.publisher?.acceptAnswer(sdp);
        } catch (error) {
          toast('建立视频连接失败', { warn: true });
        }
      },
      onRemoteIceCandidate: async (candidate) => {
        if (nativeShell?.screenActive) nativeShell.ice(candidate);
        else await state.publisher?.addIceCandidate(candidate).catch(() => {});
      },
      onCoursewareState: handleCoursewareState,
      onCoursewareVideoState: handleCoursewareVideoState,
      onViewerCoursewareOpen: handleViewerCoursewareOpen,
      onViewerCoursewareClose: handleViewerCoursewareClose,
      onViewerAnnotation: handleViewerAnnotation,
      onViewerCoursewareViewport: handleViewerCoursewareViewport,
      onViewerBlackboardState: handleViewerBlackboardState,
      onBoardSync: message => {
        if(!boardSession)return;
        if(message.action==='reference')boardSession.reference.updateReference(message.reference);
        else if(message.action==='error')toast(message.message,{warn:true});
        else boardSession.board.receive(message);
      },
      onAnnotationsSnapshot: restoreFileAnnotations,
      onEmbeddedVideo: message => embeddedVideoControls?.receive(message),
      onSignalError: (message) => toast(message, { warn: true }),
      onDisconnected: () => {
        dismissAppDialog();
        boardSession?.board.suspend();
        if (state.screen === 'Live' && state.liveActive) state.resumeLiveAfterJoin = true;
        if (state.joined) $('connectHint').textContent = '连接已断开，正在重新连接...';
        state.joined = false;
      }
    }
  });

  state.signaling = signaling;
  signaling.connect();
  return signaling;
}

function handleJoinAccepted() {
  hideOverlay();
  state.joined = true;
  // 安卓壳屏幕共享中断线重连：服务器端已丢掉旧的媒体协商，重新发 offer。
  if (nativeShell?.screenActive) nativeShell.renegotiate();
  classroom.joined();
  if(boardSession) { boardSession.board.control('request');return; }
  $('connectHint').textContent = '连接成功';
  toast('连接成功');

  if (state.pendingCoursewareClose) {
    state.pendingCoursewareClose = false;
    stopCoursewareSignals();
    toast('课件播放已结束');
    showMenu();
    return;
  }

  if (state.screen === 'Live') {
    if (document.visibilityState !== 'hidden') handleResume({ force: true });
    return;
  }

  if (state.screen === 'CoursewarePlay' && state.courseware && !state.coursewareSuspended) {
    const cw = state.courseware;
    state.signaling?.sendCoursewareOpen({ url: cw.url, title: cw.title,
      page: cw.page || 1, screen: cw.screen || 1, linkUrl: cw.linkUrl, fitMode: 'fit-width' });
    notifyCoursewareViewport(true);
    return;
  }

  // 图片视频投屏中断线重连：重新把当前文件推给大屏（视频不重发 open，避免从头播放）
  if (resumeMediaCast()) return;

  // iOS 选图后若发生页面重载，已选图片（压缩后）已存入 sessionStorage，
  // 加入房间后自动恢复图片直播，避免“退回菜单、无任何提示”。
  if (restorePendingImage()) return;

  showMenu();
}

// iOS 选图后若发生页面重载，已选图片（压缩后）已存入 sessionStorage，
// 加入房间后自动恢复图片直播，避免“退回菜单、无任何提示”。
function restorePendingImage() {
  const dataUrl = sessionStorage.getItem(PENDING_IMAGE_KEY);
  if (!dataUrl) return false;
  sessionStorage.removeItem(PENDING_IMAGE_KEY);
  (async () => {
    try {
      const blob = await (await fetch(dataUrl)).blob();
      await showImageLive(new File([blob], 'image.jpg', { type: 'image/jpeg' }));
    } catch {
      toast('恢复图片失败，请重新选择图片', { warn: true });
    }
  })();
  return true;
}

function connectToRoom(code) {
  if (!/^\d{4}$/.test(code)) {
    toast('请输入 4 位数字连接码', { warn: true });
    return;
  }
  // 一旦开始连接课堂，后台管理带回来的“回到备课”意图就作废；下课后回上课。
  discardHomeIntent();
  state.roomCode = code;
  $('connectHint').textContent = '正在连接...';
  ensureSignaling().join(code, state.token, scannedEntry?.code === code ? scannedEntry.entry : undefined);
}

function leaveRoom() {
  dismissAppDialog();
  nativeShell?.stop({ notify: false });
  closeBoard();
  classroom.reset();
  clearCourseware();
  closeHtmlCoursewareScreen(false);
  resetMediaCastState();
  state.pendingCoursewareClose = false;
  state.joined = false;
  state.roomCode = null;
  state.resumeLiveAfterJoin = false;
  state.signaling?.close();
  state.signaling = null;
  stopLive({ notify: false });
}

function disconnectAndBack() {
  state.signaling?.send({ type: 'lesson.end' });
  stopLive({ notify: true });
  stopCourseware({ silent: true });
  closeHtmlCoursewareScreen(false);
  resetMediaCastState();
  leaveRoom();
  finishLessonLocally();
}

function endTemporarySession() {
  const token = state.token;
  // This endpoint also reclaims an account when joining failed before binding.
  if (token) fetch(`${state.apiBase}/auth/guest/end`, { method: 'POST', keepalive: true,
    headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  leaveRoom();
  state.uploadAbort?.abort();
  resetMediaCastState();
  stopCourseware({ silent: true });
  closeHtmlCoursewareScreen(false);
  try { sessionStorage.removeItem(PENDING_IMAGE_KEY); } catch {}
  clearAuth();
  clearScannedEntry();
  showAuth();
}

function finishLessonLocally() {
  hideOverlay();
  if (state.temporary) { endTemporarySession(); return; }
  clearScannedEntry();
  showConnect();
}

// ---------------------------------------------------------------- 推流

function setupPipeline() {
  const pipeline = new MediaPipeline({
    canvas: $('previewCanvas'),
    video: $('sourceVideo'),
    image: $('sourceImage'),
    onTrackChange: (track) => {
      if (state.publisher?.active) {
        state.publisher.replaceTrack(track);
      }
      updateLiveUI();
    },
    onPresentationChange: () => sendOrientationNow()
  });
  state.pipeline = pipeline;
}

function createPublisher() {
  return new LivePublisher({
    iceServers: state.config?.rtc?.iceServers || [],
    maxBitrate: LIVE_MAX_BITRATE,
    onIceCandidate: (candidate) => state.signaling?.sendIceCandidate(candidate),
    onStateChange: () => updateLiveStatus(),
    onError: (message) => toast(message, { warn: true })
  });
}

async function startLive() {
  if (!state.joined) {
    toast('请先连接教室端', { warn: true });
    return;
  }
  if (!state.pipeline?.track) {
    toast('画面尚未就绪，请稍候', { warn: true });
    return;
  }
  if (state.publisher?.active) return;

  state.publisher = createPublisher();
  try {
    const sdp = await state.publisher.publish(state.pipeline.track);
    if (!state.signaling?.sendOffer(sdp)) {
      throw new Error('信令未连接');
    }
    state.liveActive = true;
    updateLiveUI();
    sendOrientationNow();
  } catch (error) {
    state.publisher?.stop();
    state.publisher = null;
    state.liveActive = false;
    updateLiveUI();
    toast(error.message || '开始直播失败', { warn: true });
  }
}

async function restartLive() {
  stopLive({ notify: false });
  await new Promise((resolve) => setTimeout(resolve, 400));
  if (state.screen === 'Live') await startLive();
}

function stopLive({ notify = true } = {}) {
  state.resumeLiveAfterJoin = false;
  state.publisher?.stop();
  state.publisher = null;
  if (state.liveActive) {
    state.liveActive = false;
  }
  if (notify && state.joined) {
    state.signaling?.sendStop();
  }
  updateLiveUI();
}

function sendOrientationNow() {
  if (!state.joined || !state.pipeline) return;
  state.signaling?.sendOrientation(state.pipeline.presentation());
  updateZoomBadge();
}

// ---------------------------------------------------------------- 直播页

async function openCameraLive() {
  // 正在投屏图片/视频时改开摄像头：先结束投屏，避免大屏停留在旧内容
  if (state.media.index >= 0) stopMediaCast();
  state.liveMode = 'camera';
  state.screen = 'Live';
  showView('Live');
  setLiveMessage('正在打开摄像头...');
  updateLiveUI();

  try {
    await state.pipeline.openCamera({
      facing: state.pipeline.facing || 'back',
      width: CAMERA_WIDTH,
      height: CAMERA_HEIGHT,
      fps: CAMERA_FPS
    });
    delete $('liveStatus').dataset.userMessage;
    updateTorchButton();
    updateLiveUI();
    updateLiveStatus();
    sendOrientationNow();
  } catch (error) {
    toast(error.message || '无法打开摄像头', { warn: true, duration: 4000 });
    setLiveMessage(error.message || '无法打开摄像头');
  }
}

// iOS（尤其“添加到主屏”的 PWA 模式）对临时创建、未挂载到 DOM 的 <input type=file>
// 行为异常：选择图片后既不触发 change，又可能重载页面（选图结果丢失、退回菜单且无提示）。
// 这里把 input 持久挂到 DOM，并选图后立即压缩存入 sessionStorage 以便重载后自动恢复。
const PENDING_IMAGE_KEY = 'myclass.pendingImage';
let persistentImageInput = null;

async function openImagePicker() {
  if (!persistentImageInput) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    // 真实存在于 DOM（但不能 display:none，否则 iOS 不触发选择）
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '0';
    input.style.opacity = '0';
    input.style.width = '1px';
    input.style.height = '1px';
    input.addEventListener('change', handleImagePicked);
    document.body.appendChild(input);
    persistentImageInput = input;
  }
  persistentImageInput.value = ''; // 允许重复选择同一张
  persistentImageInput.click();
}

async function handleImagePicked(event) {
  const input = event.currentTarget;
  const file = input.files?.[0];
  if (!file) {
    toast('未选择到图片，请重试', { warn: true });
    return;
  }
  try {
    // 压缩到长边 1920 的 JPEG，既减小推流体积，也便于断点恢复
    const dataUrl = await fileToResizedDataUrl(file, 1920);
    sessionStorage.setItem(PENDING_IMAGE_KEY, dataUrl);
    const blob = await (await fetch(dataUrl)).blob();
    await showImageLive(new File([blob], file.name || 'image.jpg', { type: 'image/jpeg' }));
  } catch (error) {
    toast(error.message || '无法读取所选图片', { warn: true });
  }
}

async function fileToResizedDataUrl(file, maxEdge) {
  const prepared = await prepareImageFile(file, { maxEdge });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(prepared);
  });
}

async function showImageLive(file) {
  state.liveMode = 'image';
  state.screen = 'Live';
  showView('Live');
  setLiveMessage('正在载入图片...');
  updateLiveUI();

  try {
    await state.pipeline.showImage(file);
    delete $('liveStatus').dataset.userMessage;
    updateTorchButton();
    updateLiveUI();
    sendOrientationNow();
    // 图片是静态画面，直接开始推流，避免大屏停在上一帧
    await startLive();
    // 进入直播成功，清除待恢复标记（避免重载恢复时重复）
    sessionStorage.removeItem(PENDING_IMAGE_KEY);
  } catch (error) {
    toast(error.message || '无法读取所选图片', { warn: true });
    setLiveMessage(error.message || '读取图片失败');
  }
}

function exitLive() {
  stopLive({ notify: true });
  state.pipeline?.stop();
  state.torchOn = false;
  showMenu();
}

function updateLiveUI() {
  const toggle = $('liveToggle');
  const isImage = state.liveMode === 'image';
  toggle.textContent = state.liveActive ? '停止直播' : '开始直播';
  toggle.classList.toggle('is-live', state.liveActive);
  // 画面轨道就绪后才允许推流，避免摄像头还在打开时点了没反应
  toggle.disabled = !state.joined || !state.pipeline?.track;

  const cameraMode = !isImage;
  $('switchCameraButton').hidden = !cameraMode;
  $('torchButton').hidden = !cameraMode;
  $('rotateButton').hidden = isImage;
  $('lockFrameButton').hidden = isImage;
  $('lockFrameButton').textContent = state.pipeline?.locked ? '解除锁定' : '锁定画面';
  $('lockFrameButton').classList.toggle('is-active', state.pipeline?.locked === true);
  updateZoomBadge();
  updateLiveStatus();
}

function updateZoomBadge() {
  const badge = $('liveZoom');
  const zoom = state.pipeline?.zoom || 1;
  badge.hidden = zoom <= 1.02;
  badge.textContent = `${zoom.toFixed(1)}x`;
}

function updateTorchButton() {
  const button = $('torchButton');
  const supported = state.pipeline?.torchSupported() === true;
  button.disabled = !supported;
  button.textContent = supported ? (state.torchOn ? '关闭补光' : '补光灯') : '补光灯(不支持)';
  button.classList.toggle('is-active', supported && state.torchOn);
}

function updateLiveStatus() {
  const node = $('liveStatus');
  if (!node) return;
  if (!state.liveActive) {
    if (node.dataset.userMessage) return;
    if (!state.joined) {
      node.textContent = '未连接教室端';
      return;
    }
    node.textContent = '未开始直播';
    return;
  }
  delete node.dataset.userMessage;
  const ice = state.publisher?.iceConnectionState || '';
  if (ice === 'connected' || ice === 'completed') {
    const canvas = $('previewCanvas');
    node.textContent = `直播中 · ${canvas.width}×${canvas.height}`;
  } else if (ice === 'failed') {
    node.textContent = '视频连接失败，请重新开启直播';
  } else if (ice === 'disconnected') {
    node.textContent = '视频连接中断，等待恢复...';
  } else {
    node.textContent = '正在建立视频连接...';
  }
}

function setLiveMessage(message) {
  const node = $('liveStatus');
  node.dataset.userMessage = '1';
  node.textContent = message;
}

// ---- 手势：双指缩放 / 单指拖动 / 点击对焦 ----

function bindLiveGestures() {
  const stage = $('liveStage');
  let pinchActive = false;
  let lastPinchDistance = 0;
  let lastSingle = null;
  let moved = false;
  let pinched = false; // 本轮手势中是否发生过双指捏合（用于抑制松手后的误判点击）

  // 直接取 event.touches 快照，避免自己维护指针表时 identifier 不同步
  const pointsOf = (event) =>
    Array.from(event.touches || []).map((touch) => ({
      id: touch.identifier,
      ...layoutPoint(touch)
    }));

  const distanceOf = (points) => {
    if (points.length < 2) return 0;
    return Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
  };

  stage.addEventListener('touchstart', (event) => {
    // 手写笔正在写：掌托 / 手指一律不参与缩放平移，避免写字时画面乱跳
    if (stylusBusy()) { lastSingle = null; return; }
    const points = pointsOf(event);
    if (points.length >= 2) {
      // 双指捏合：以最近一次有效间距为基准做连续缩放，
      // 不依赖跨事件的起始状态，兼容浏览器把多点 touchstart 拆成多个单点事件的情况
      pinchActive = true;
      pinched = true;
      lastPinchDistance = distanceOf(points);
      lastSingle = null;
      moved = false;
      return;
    }
    if (points.length === 1 && !pinchActive) {
      lastSingle = { x: points[0].x, y: points[0].y };
      moved = false;
    }
  }, { passive: true });

  stage.addEventListener('touchmove', (event) => {
    const points = pointsOf(event);

    if (points.length >= 2) {
      pinchActive = true;
      const current = distanceOf(points);
      if (current > 0 && lastPinchDistance > 0) {
        const factor = current / lastPinchDistance;
        if (Math.abs(factor - 1) > 0.001) state.pipeline?.zoomBy(factor);
      }
      lastPinchDistance = current;
      updateZoomBadge();
      return;
    }

    if (points.length !== 1 || !lastSingle) return;
    const dx = points[0].x - lastSingle.x;
    const dy = points[0].y - lastSingle.y;
    if (!moved && Math.hypot(dx, dy) < 6) return;
    moved = true;

    const rect = layoutRect(stage);
    state.pipeline?.panBy(dx / rect.width, dy / rect.height);
    // 始终跟随手指，避免到达边界后位移量累积
    lastSingle = { x: points[0].x, y: points[0].y };
  }, { passive: true });

  stage.addEventListener('touchend', (event) => {
    const remaining = pointsOf(event);
    // 捏合/拖动过的松手不视为点击，避免缩放后复位视图或误触对焦
    const isTap = !pinched && !moved && event.changedTouches.length > 0;
    if (remaining.length < 2) {
      pinchActive = false;
      lastPinchDistance = 0;
      lastSingle = remaining.length === 1 ? { x: remaining[0].x, y: remaining[0].y } : null;
    }
    if (remaining.length === 0) {
      // 整轮手势结束，下次手势重新开始记录
      pinched = false;
      moved = false;
    }
    if (isTap) {
      handleTap(event.changedTouches[0]);
    }
  }, { passive: true });

  stage.addEventListener('touchcancel', () => {
    pinchActive = false;
    lastPinchDistance = 0;
    lastSingle = null;
    moved = false;
    pinched = false;
  }, { passive: true });

  // 桌面/触控板调试用：滚轮缩放
  stage.addEventListener('wheel', (event) => {
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.08 : 1 / 1.08;
    state.pipeline?.zoomBy(factor);
    updateZoomBadge();
  }, { passive: false });
}

function handleTap(touch) {
  if (state.pipeline?.sourceKind !== 'camera') return;
  const stage = $('liveStage');
  const rect = layoutRect(stage);
  const point = layoutPoint(touch);
  const x = (point.x - rect.left) / rect.width;
  const y = (point.y - rect.top) / rect.height;

  if (state.pipeline.locked || state.pipeline.zoom > 1.02) {
    // 放大状态下单击用于复位视图，避免误触发对焦
    state.pipeline.resetView();
    updateZoomBadge();
    return;
  }

  showFocusRing(point.x - rect.left, point.y - rect.top);
  state.pipeline.focusAt(x, y).then((ok) => {
    if (ok) setLiveMessage('已对焦');
    setTimeout(() => {
      delete $('liveStatus').dataset.userMessage;
      updateLiveStatus();
    }, 1200);
  });
}

function showFocusRing(x, y) {
  const ring = $('focusRing');
  ring.style.left = `${x}px`;
  ring.style.top = `${y}px`;
  ring.hidden = false;
  ring.classList.add('is-visible');
  setTimeout(() => {
    ring.classList.remove('is-visible');
    setTimeout(() => {
      ring.hidden = true;
    }, 200);
  }, 700);
}

// ---------------------------------------------------------------- 图片视频投屏
// 与 Android 端一致：本机文件先上传到服务器，再由大屏端直接加载播放（不经 WebRTC 编码），
// 一次可多选，投屏过程中用“上一个/下一个/列表”切换，无需重新选择文件。

const VIDEO_PATTERN = /\.(mp4|mov|m4v|avi|webm|mkv|3gp)(\?|$)/i;
const IMAGE_PATTERN = /\.(jpe?g|png|gif|webp|bmp)(\?|$)/i;

function mediaKindOf(nameOrUrl) {
  return mediaKind(nameOrUrl);
}

/**
 * 列表里的文件类型标签：优先显示扩展名（JPG / PNG / MP4 …），
 * 文件名 / 地址里看不出扩展名时退回按 kind 判断的「图片 / 视频 / 文件」。
 * 本机待上传的文件还没有 url，只能从文件名推。
 */
function mediaTypeLabel(item) {
  const source = String(item?.name || item?.title || item?.url || '').split('?')[0];
  const ext = source.includes('.') ? source.split('.').pop() : '';
  if (ext && ext.length <= 5) return ext.toUpperCase();
  if (item?.kind === 'video') return '视频';
  if (item?.kind === 'image') return '图片';
  return '文件';
}

/** 类型标签的配色分类：PDF / 图片 / 视频 / 其它（拿不到扩展名时用 kind 兜底） */
function mediaTypeTone(label, kind) {
  const value = `${label || ''} ${kind || ''}`.toLowerCase();
  if (value.includes('pdf')) return 'is-pdf';
  if (/(jpg|jpeg|png|gif|webp|bmp|heic|heif|图片|image)/.test(value)) return 'is-image';
  if (/(mp4|mov|m4v|avi|webm|mkv|3gp|视频|video)/.test(value)) return 'is-video';
  return '';
}

// iOS（尤其主屏 PWA）对临时创建、未挂载到 DOM 的 <input type=file> 行为异常，
// 因此与单图投屏一样把 input 持久挂到 DOM。
let mediaFileInput = null;
let mediaCameraInput = null;
let mediaPreviewUrl = null;

function showMediaSource() {
  state.screen = 'MediaSource';
  showView('MediaSource');
}

function openMediaPicker() {
  if (!mediaFileInput) {
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'mediaPickerInput';
    input.accept = 'image/jpeg,image/png,image/gif,image/webp,video/*';
    input.multiple = true;
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '0';
    input.style.opacity = '0';
    input.style.width = '1px';
    input.style.height = '1px';
    input.addEventListener('change', handleMediaPicked);
    document.body.appendChild(input);
    mediaFileInput = input;
  }
  mediaFileInput.value = '';
  mediaFileInput.click();
}

/**
 * 拍照投屏：与安卓端的「拍照」入口对应。
 * iPhone Safari 会因 capture="environment" 直接调起相机拍照；拍完仍是系统的
 * “使用照片 / 重拍”确认页（网页层无法去除，也无法像原生那样连拍 + 缩略图删除）；
 * iPad 与桌面浏览器会忽略 capture，退化成普通文件选择器（只能从相册里选）。
 * 选好的照片追加到投屏队列后面并立即投屏，因此可以反复“拍照”把多张接在一起。
 */
function openMediaCamera() {
  if (!state.joined) {
    toast('请先连接教室端', { warn: true });
    return;
  }
  if (!mediaCameraInput) {
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'mediaCameraInput';
    input.accept = 'image/jpeg,image/png';
    input.setAttribute('capture', 'environment');
    // 同 openMediaPicker：必须真实挂到 DOM，否则 iOS 不触发选择
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '0';
    input.style.opacity = '0';
    input.style.width = '1px';
    input.style.height = '1px';
    input.addEventListener('change', handleMediaPicked);
    document.body.appendChild(input);
    mediaCameraInput = input;
  }
  mediaCameraInput.value = ''; // 清空，允许连拍多张
  mediaCameraInput.click();
}

async function handleMediaPicked(event) {
  const files = Array.from(event.currentTarget.files || []);
  if (files.length === 0) {
    toast('未选择到文件，请重试', { warn: true });
    return;
  }
  // 连续多次选择时追加到已有队列后面，已投屏的内容不受影响
  const startIndex = state.media.queue.length;
  for (const file of files) {
    state.media.queue.push({
      file,
      name: file.name || 'media',
      kind: mediaKind(file.name, file.type),
      status: 'pending',
      url: '',
      title: '',
      id: null,
      rotation: 0,
      scale: 1,
      panX: 0,
      panY: 0
    });
  }
  await castMediaItem(startIndex);
}

/** 当前文件的旋转角度（0 / 90 / 180 / 270），修正拍照方向不对的图片 */
function currentMediaRotation() {
  return state.media.queue[state.media.index]?.rotation || 0;
}

/** 旋转当前图片 90°：本地预览与大屏同步旋转 */
function rotateCurrentMedia() {
  const item = state.media.queue[state.media.index];
  if (!item || item.kind === 'video') return;
  item.rotation = ((item.rotation || 0) + 90) % 360;
  item.scale=1;item.panX=0;item.panY=0;
  applyMediaPreviewRotation();
  sendMediaViewport();
  toast(`已旋转 ${item.rotation}°，大屏同步`);
}

/** 把当前图片的视口（缩放/平移/旋转）同步给大屏，与大屏端约定一致：
 *  scale 为相对适应屏幕的放大倍数，centerX/centerY 为视口中心归一化坐标 */
function sendMediaViewport() {
  const item = state.media.queue[state.media.index];
  if (!item || item.kind === 'video') return;
  state.media.followBlockedUntil=performance.now()+500;
  clearTimeout(state.media.followTimer);
  state.signaling?.sendCoursewareImageViewport({
    scale: item.scale || 1,
    centerX: 0.5 + (item.panX || 0),
    centerY: 0.5 + (item.panY || 0),
    rotation: item.rotation || 0
  });
}

function handleViewerCoursewareViewport(message) {
  const width = Number(message.width);
  const height = Number(message.height);
  const bounds = ['left', 'top', 'right', 'bottom'].map(key => Number(message[key]));
  if (![width, height].every(value => Number.isFinite(value) && value > 0 && value <= 100000) ||
      !bounds.every(value => Number.isFinite(value) && value >= 0 && value <= 1) ||
      bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) return;
  const item=state.media.queue[state.media.index];
  if(state.screen==='MediaCast' && item?.kind==='image' && message.url===item.url && message.imageView) {
    const v=message.imageView;
    if(![v.scale,v.centerX,v.centerY].every(Number.isFinite) || ![0,90,180,270].includes(v.rotation))return;
    state.media.viewerAspect=width/height;
    clearTimeout(state.media.followTimer);
    // Local gesture echoes must not rewind a newer finger position.
    if(!state.media.gestureActive && performance.now()>(state.media.followBlockedUntil||0)) {
      item.scale=clamp(v.scale,1,8);item.panX=v.centerX-.5;item.panY=v.centerY-.5;item.rotation=v.rotation;
    } else {
      state.media.followTimer=setTimeout(()=>handleViewerCoursewareViewport(message),550);
    }
    applyMediaPreviewRotation();
    return;
  }
  const cw = state.courseware;
  if (!cw || state.coursewareSuspended || message.url !== cw.url || Number(message.page) !== cw.page) return;
  viewerCoursewareViewport = { url: cw.url, page: cw.page, aspect: height / width,
    left: bounds[0], top: bounds[1], right: bounds[2], bottom: bounds[3] };
  if(coursewarePhoneLayout() && !state.cwGestureActive) {
    const max=coursewareMaxTranslation();
    const progress=(start,end)=>end-start>=.999?0:clamp(start/(1-(end-start)),0,1);
    state.cwView.translateX=max.x*(1-2*progress(bounds[0],bounds[2]));
    state.cwView.translateY=max.y*(1-2*progress(bounds[1],bounds[3]));
    state.cwView.bigProgressY=progress(bounds[1],bounds[3]);
    applyCoursewareView({notify:false});
  }
  updateCoursewareViewportOverlay();
}

function currentViewerCoursewareViewport() {
  const remote = viewerCoursewareViewport;
  const cw = state.courseware;
  return cw && !state.coursewareSuspended && remote?.url === cw.url && remote.page === cw.page ? remote : null;
}

function updateCoursewareViewportOverlay() {
  const overlay = $('cwViewerViewport');
  overlay.hidden = true;
  const remote = currentViewerCoursewareViewport();
  const surface = coursewareSurface();
  if (!remote || !surface || surface.hidden || state.screen !== 'CoursewarePlay' || state.cwPdf.rendering) return;
  const stage = coursewareStage();
  const stageRect = layoutRect(stage);
  const content = layoutRect(surface);
  if (!content.width || !content.height || !stage.clientWidth || !stage.clientHeight) return;
  const originX = stageRect.left + stage.clientLeft;
  const originY = stageRect.top + stage.clientTop;
  const phoneWidth = Math.max(0, clamp((originX + stage.clientWidth - content.left) / content.width, 0, 1) -
    clamp((originX - content.left) / content.width, 0, 1));
  const phoneHeight = Math.max(0, clamp((originY + stage.clientHeight - content.top) / content.height, 0, 1) -
    clamp((originY - content.top) / content.height, 0, 1));
  const remoteWidth = remote.right - remote.left;
  const remoteHeight = remote.bottom - remote.top;
  // Match Android MainActivity.refreshCoursewareViewportOverlay visibility thresholds.
  if (phoneWidth - remoteWidth <= 0.08 && phoneHeight - remoteHeight <= 0.08 &&
      phoneWidth * phoneHeight <= remoteWidth * remoteHeight * 1.12) return;
  overlay.style.left = `${content.left - originX + remote.left * content.width}px`;
  overlay.style.top = `${content.top - originY + remote.top * content.height}px`;
  overlay.style.width = `${remoteWidth * content.width}px`;
  overlay.style.height = `${remoteHeight * content.height}px`;
  overlay.hidden = false;
}

const MAX_MEDIA_ZOOM = 8;
const MIN_MEDIA_ZOOM = 1;

/** 双指捏合缩放当前图片（factor 为相对上一间距的倍数） */
function zoomByMedia(factor, focus = null, dx = 0, dy = 0) {
  const item = state.media.queue[state.media.index];
  if (!item || item.kind !== 'image') return;
  const previous=item.scale||1;
  const next = clamp(previous * factor, MIN_MEDIA_ZOOM, MAX_MEDIA_ZOOM);
  const geometry=currentMediaGeometry(item),box=layoutRect($('mediaViewport'));
  if(!geometry.baseWidth || !geometry.baseHeight)return;
  const ratio=next/previous;
  const fx=focus?focus.x-box.left-box.width/2:0,fy=focus?focus.y-box.top-box.height/2:0;
  item.panX=((item.panX||0)*previous*geometry.baseWidth*ratio+(ratio-1)*fx-dx)/(next*geometry.baseWidth);
  item.panY=((item.panY||0)*previous*geometry.baseHeight*ratio+(ratio-1)*fy-dy)/(next*geometry.baseHeight);
  item.scale = next;
  clampMediaPan(item);
  applyMediaPreviewRotation();
  updateMediaZoomStatus();
  sendMediaViewport();
}

/** 屏幕像素位移转换成旋转后图片的归一化视口中心，单/双指共用。 */
function panByMedia(dx, dy) {
  const item = state.media.queue[state.media.index];
  if (!item || item.kind !== 'image') return;
  const geometry = currentMediaGeometry(item);
  if (!geometry.baseWidth || !geometry.baseHeight) return;
  item.panX = (item.panX || 0) - dx / (geometry.baseWidth * item.scale);
  item.panY = (item.panY || 0) - dy / (geometry.baseHeight * item.scale);
  clampMediaPan(item);
  applyMediaPreviewRotation();
  updateMediaZoomStatus();
  sendMediaViewport();
}

/** 平移范围随放大倍数收紧，避免露出图片外的黑边 */
function clampMediaPan(item) {
  const {baseWidth,baseHeight}=currentMediaGeometry(item),box=layoutRect($('mediaViewport')),scale=item.scale||1;
  if(!baseWidth || !baseHeight)return;
  const limitX=Math.max(0,(1-box.width/(baseWidth*scale))/2);
  const limitY=Math.max(0,(1-box.height/(baseHeight*scale))/2);
  item.panX = clamp(item.panX || 0, -limitX, limitX);
  item.panY = clamp(item.panY || 0, -limitY, limitY);
}

/** 缩放时在状态栏临时显示倍数，复位后清空（正常投屏不再常驻提示文字） */
function updateMediaZoomStatus() {
  const item = state.media.queue[state.media.index];
  if (!item || item.kind !== 'image') return;
  const s = item.scale || 1;
  setMediaStatus(s > 1.02 ? `缩放 ${s.toFixed(2)}x（双指/滚轮缩放，拖动平移）` : '');
}

/**
 * 预览图变换：旋转 + 缩放 + 平移（与大屏端 refit 思路一致）。
 * 90/270 时画面宽高互换，需要按容器重新适应，否则旋转后会超出预览区域。
 */
function currentMediaGeometry(item) {
  const img = $('mediaPreview');
  const box = layoutRect($('mediaViewport'));
  return mediaPreviewGeometry(img.offsetWidth, img.offsetHeight, box.width, box.height,
    img.naturalWidth, img.naturalHeight, item.rotation || 0);
}

function applyMediaPreviewRotation() {
  const img = $('mediaPreview');
  const item = state.media.queue[state.media.index];
  if (!img || img.hidden || !item) return;
  const host = $('mediaPreviewBox'), viewport = $('mediaViewport');
  const style = getComputedStyle(host);
  const availableWidth = Math.max(1, host.clientWidth - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0));
  const availableHeight = Math.max(1, host.clientHeight - parseFloat(style.paddingTop || 0) - parseFloat(style.paddingBottom || 0));
  // 充分利用移动端舞台全部宽高，避免按大屏比例裁窄后双指缩放时左右被黑边裁切
  viewport.style.width = `${availableWidth}px`;
  viewport.style.height = `${availableHeight}px`;
  if (img.naturalWidth && img.naturalHeight) {
    const fit = Math.min(availableWidth / img.naturalWidth, availableHeight / img.naturalHeight);
    img.style.width = `${img.naturalWidth * fit}px`;
    img.style.height = `${img.naturalHeight * fit}px`;
  }
  clampMediaPan(item);
  const rotation = item.rotation || 0;
  const scale = item.scale || 1;
  const panX = item.panX || 0;
  const panY = item.panY || 0;
  const { refit, baseWidth, baseHeight } = currentMediaGeometry(item);
  img.style.transformOrigin = 'center center';
  // 与大屏一致：最外层平移使用屏幕坐标，不能随图片一起旋转。
  img.style.transform =
    `translate(${-panX * scale * baseWidth}px, ${-panY * scale * baseHeight}px) rotate(${rotation}deg) scale(${scale * refit})`;
  // 图片显示矩形变化后，标注画布要跟着重绘（笔迹坐标以图片显示矩形为基准）
  state.mediaBoard?.invalidate();
}

/** 图片投屏页手势：双指捏合缩放 + 双指拖动平移 + 单指平移 + 滚轮（桌面调试），仅对图片生效 */
function bindMediaGestures() {
  const stage = $('mediaPreviewBox');
  if (!stage) return;
  let pinchActive = false;
  let lastDist = 0;
  let lastSingle = null;
  let lastCenter = null; // 双指中点，用于双指平移（画笔模式下单指被绘制占用，只能靠双指平移）

  const pointsOf = (event) => {
    const list = fingerTouches(event);
    return list.map(layoutPoint);
  };
  const distOf = (pts) => Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  const centerOf = (pts) => ({
    x: (pts[0].x + pts[1].x) / 2,
    y: (pts[0].y + pts[1].y) / 2
  });
  const currentItem = () => state.media.queue[state.media.index];
  const imageShown = () => {
    const it = currentItem();
    return !!it && it.kind === 'image' && !$('mediaPreview').hidden;
  };

  // ---- 切换手势：点动（左半边上一张 / 右半边下一张）+ 横向滑动 ----
  // 阈值与课件翻页共用同一套常量（CW_TAP_* / CW_SWIPE_* / CW_PINCH_*），行为保持一致：
  // 点动＝几乎没移动且按得不久，抬手立即生效；滑动＝横向位移足够大且明显大于纵向。
  // 画笔模式单指要留给写字，两种手势都要求双指；队列只有一张时不做任何事。
  let paging = null;
  const beginPaging = (pts) => {
    paging = {
      fingers: pts.length,
      start: pts.length >= 2 ? centerOf(pts) : { x: pts[0].x, y: pts[0].y },
      startPoints: pts.map((p) => ({ x: p.x, y: p.y })),
      startedAt: Date.now(),
      bestDx: 0,
      bestDy: 0,
      moved: false,
      pinched: false
    };
  };
  const trackPaging = (pts) => {
    if (!paging || pts.length === 0) return;
    // 中途加/减手指：既不算点动、也不再累计滑动位移
    if (pts.length !== paging.fingers) {
      paging.moved = true;
      return;
    }
    for (let i = 0; i < pts.length; i += 1) {
      const from = paging.startPoints[i];
      if (Math.hypot(pts[i].x - from.x, pts[i].y - from.y) > CW_TAP_MOVE_SLOP_PX) {
        paging.moved = true;
      }
    }
    const center = pts.length >= 2 ? centerOf(pts) : pts[0];
    const dx = center.x - paging.start.x;
    const dy = center.y - paging.start.y;
    if (Math.abs(dx) > Math.abs(paging.bestDx)) {
      paging.bestDx = dx;
      paging.bestDy = dy;
    }
  };
  const finishPaging = () => {
    const gesture = paging;
    paging = null;
    if (!gesture) return;
    if (state.media.queue.length < 2) return;
    if (state.mediaBoard?.penMode === true && gesture.fingers < 2) return;
    if (gesture.pinched) return;

    // 一、点动切换：抬手立即切（等双击判定窗口会明显发懒）
    if (!gesture.moved && Date.now() - gesture.startedAt <= CW_TAP_MAX_DURATION_MS) {
      const box = layoutRect(stage);
      switchMediaBy(gesture.start.x < box.left + box.width / 2 ? -1 : 1);
      return;
    }

    // 二、横向滑动切换（放大后横向拖动是平移，不切换）
    const item = currentItem();
    if (!item || (item.scale || 1) > 1.01) return;
    if (Math.abs(gesture.bestDx) < CW_SWIPE_MIN_DISTANCE_PX) return;
    if (Math.abs(gesture.bestDx) <= Math.abs(gesture.bestDy) * CW_SWIPE_AXIS_RATIO) return;
    switchMediaBy(gesture.bestDx < 0 ? 1 : -1);
  };

  stage.addEventListener('touchstart', (event) => {
    if (!imageShown()) return;
    // 手写笔正在写：掌托 / 手指不参与翻页和缩放
    if (stylusBusy()) { lastSingle = null; return; }
    const pts = pointsOf(event);
    state.media.gestureActive=pts.length>0;
    if (pts.length > 0) beginPaging(pts);
    if (pts.length >= 2) {
      // 第二根手指落下：先结束当前笔画，再进入双指缩放/平移（与 Android 一致）
      state.mediaBoard?.endActiveStroke(true);
      pinchActive = true;
      lastDist = distOf(pts);
      lastCenter = centerOf(pts);
      lastSingle = null;
    } else if (pts.length === 1) {
      lastSingle = { x: pts[0].x, y: pts[0].y };
      lastCenter = null;
    }
  }, { passive: true });

  stage.addEventListener('touchmove', (event) => {
    if (!imageShown()) return;
    if (stylusBusy()) { lastSingle=null;lastCenter=null;lastDist=0;paging=null;return; }
    const pts = pointsOf(event);
    trackPaging(pts);
    if (pts.length >= 2) {
      pinchActive = true;
      const current = distOf(pts);
      const center = centerOf(pts);
      if (current > 0 && lastDist > 0) {
        // 两指间距明显变化 → 这一轮算"捏合缩放"，不再当成点动 / 滑动切换
        if (Math.abs(current - lastDist) >= CW_PINCH_SLOP_PX && paging) paging.pinched = true;
        zoomByMedia(current / lastDist,lastCenter||center,lastCenter?center.x-lastCenter.x:0,lastCenter?center.y-lastCenter.y:0);
      }
      lastDist = current;
      lastCenter = center;
      lastSingle = null;
      event.preventDefault();
      return;
    }
    // 画笔模式下单指用于绘制，不再平移画面
    if (state.mediaBoard?.penMode && !stylusOnly()) return;
    if (pts.length === 1 && lastSingle) {
      const dx = pts[0].x - lastSingle.x;
      const dy = pts[0].y - lastSingle.y;
      const box = layoutRect(stage);
      if (box.width && box.height) panByMedia(dx, dy);
      lastSingle = { x: pts[0].x, y: pts[0].y };
      event.preventDefault();
    }
  }, { passive: false });

  stage.addEventListener('touchend', (event) => {
    const remaining = pointsOf(event);
    state.media.gestureActive=remaining.length>0;
    if (remaining.length < 2) {
      pinchActive = false;
      lastDist = 0;
      lastCenter = null;
      lastSingle = remaining.length === 1 ? { x: remaining[0].x, y: remaining[0].y } : null;
    } else {
      // 还剩两根及以上手指：以最新两点重设基准，避免抬起一指后画面跳一下
      lastDist = distOf(remaining);
      lastCenter = centerOf(remaining);
    }
    if (remaining.length === 0) {
      lastSingle = null;
      // 手指全部抬起后再判断点动 / 滑动切换（与课件翻页一致）
      finishPaging();
    }
  }, { passive: true });

  stage.addEventListener('touchcancel', () => {
    state.media.gestureActive=false;
    pinchActive = false;
    lastDist = 0;
    lastSingle = null;
    lastCenter = null;
    paging = null; // 被系统打断的这一轮不算切换
  }, { passive: true });

  // 桌面/触控板调试用：滚轮缩放
  stage.addEventListener('wheel', (event) => {
    if (!imageShown()) return;
    event.preventDefault();
    zoomByMedia(event.deltaY < 0 ? 1.08 : 1 / 1.08,layoutPoint(event));
  }, { passive: false });
  new ResizeObserver(()=>{if(imageShown())applyMediaPreviewRotation();}).observe(stage);
}

/** 投屏队列中的第 index 个文件：已上传的直接切换，未上传的先上传 */
async function castMediaItem(index) {
  const item = state.media.queue[index];
  if (!item) return;
  if (item.url) {
    switchToReadyMediaItem(index);
    return;
  }
  await uploadAndCastMediaItem(index);
}

function switchMediaBy(delta) {
  const total = state.media.queue.length;
  if (total < 2) return;
  const current = state.media.index >= 0 && state.media.index < total ? state.media.index : 0;
  castMediaItem((current + delta + total) % total);
}

/** 已上传过的文件：直接通知大屏切换，本地同步显示预览或视频遥控器 */
function switchToReadyMediaItem(index) {
  const item = state.media.queue[index];
  if (!item) return;
  state.media.index = index;
  // 注意：不清 state.courseware —— 课件只是被图片/视频投屏挂起，之后还能「继续播放课件」
  suspendCourseware();
  // 换一张图就是换一份标注：收起画笔并清空本地笔迹
  setMediaPenMode(false);
  state.mediaBoard?.reset();

  stopLive({ notify: false });
  if (state.joined) state.signaling?.sendStop();
  if (state.joined) state.signaling?.sendCoursewareOpen({
    url: item.url,
    title: item.title || item.name,
    page: 1,
    screen: 1
  });
  // 大屏打开新图时会复位变换，这里把当前角度补发一次，避免手机端已旋转而大屏回到 0°
  if (state.joined) sendMediaViewport();
  resetVideoState();

  state.screen = 'MediaCast';
  showView('MediaCast');
  updateMediaCastUI();
  // 探活：让大屏回传一次当前播放状态
  if (item.kind === 'video') state.signaling?.sendCoursewareVideoControl('query');
  preloadRestOfMediaQueue();
}

/** 上传请求体发完后服务器开始转码/处理，此时不能再取消，隐藏“取消”避免误解。 */
function setOverlayCancelVisible(visible) {
  const cancel = $('overlayCancel');
  if (!cancel) return;
  cancel.hidden = !visible;
  if (!visible) cancel.onclick = null;
}

async function uploadAndCastMediaItem(index) {
  const item = state.media.queue[index];
  if (!item) return;
  state.media.index = index;
  item.status = 'uploading';
  state.media.uploading = true;
  // 同上：课件挂起而不是丢弃，投屏结束后仍可「继续播放课件」
  suspendCourseware();
  stopLive({ notify: false });

  state.screen = 'MediaCast';
  showView('MediaCast');
  updateMediaCastUI(`正在上传：${item.name}`);

  showOverlay(`正在上传：${item.name}`, {
    progress: true,
    onCancel: () => item.controller?.abort()
  });

  try {
    const task = ensureMediaUploaded(item, state.coursewareClient,
      (ratio) => {
        setOverlayProgress(ratio);
        if (ratio >= 1) setOverlayCancelVisible(false);
        setOverlayText(ratio >= 1
          ? `已上传：${item.name}\n${item.kind === 'video' ? '服务器正在转码压缩视频（最高 1080p）…' : '服务器正在处理…'}`
          : `正在上传：${item.name}\n${Math.round(ratio * 100)}%`);
      }
    );
    state.uploadAbort = item.controller;
    await task;
    if (!state.media.queue.includes(item)) return;
    hideOverlay();
    state.media.uploading = false;
    if (state.media.index !== index) {
      // 期间用户已切到别的文件：结果只入队，不覆盖当前界面
      preloadRestOfMediaQueue();
      return;
    }
    switchToReadyMediaItem(index);
  } catch (error) {
    if (!state.media.queue.includes(item)) return;
    hideOverlay();
    state.media.uploading = false;
    item.status = 'failed';
    if (error.message !== '__ABORTED__') {
      toast(error.message || '文件上传失败', { warn: true, duration: 3500 });
    }
    updateMediaCastUI(`上传失败：${item.name}`);
    preloadRestOfMediaQueue();
  } finally {
    state.uploadAbort = null;
  }
}

/** 后台依次上传队列中尚未上传的文件，切换时即可秒开（不弹遮罩、不打断当前投屏） */
async function preloadRestOfMediaQueue() {
  if (state.media.preloading) return;
  state.media.preloading = true;
  const queue = state.media.queue;
  try {
    for (let index = 0; index < queue.length; index += 1) {
      if (queue !== state.media.queue) break;
      const item = queue[index];
      if (!item || item.url || item.status === 'failed') continue;
      try {
        await ensureMediaUploaded(item, state.coursewareClient);
      } catch {
        item.status = 'failed';
      }
      if (state.screen === 'MediaQueue') renderMediaQueue();
    }
  } finally {
    state.media.preloading = false;
    if (queue !== state.media.queue && state.media.queue.some(item => item.status === 'pending')) preloadRestOfMediaQueue();
  }
}

function showMediaQueue() {
  state.screen = 'MediaQueue';
  showView('MediaQueue');
  renderMediaQueue();
}

function renderMediaQueue() {
  const body = $('mediaQueueBody');
  mediaListPreviews?.destroy();
  mediaListPreviews = new ListPreviews(body, { getSession: () => ({ apiBase: state.apiBase, token: state.token }) });
  body.innerHTML = '';
  if (state.media.queue.length === 0) {
    body.innerHTML = `<p class="list-empty">${state.media.serverList ? '服务器暂无图片视频' : '还没有选择图片或视频'}</p>`;
    return;
  }
  if (state.media.queue.some((item) => item.id)) {
    const hint = document.createElement('p');
    hint.className = 'list-scope';
    hint.textContent = '长按条目可转发、重命名或删除';
    body.appendChild(hint);
  }

  state.media.queue.forEach((item, index) => {
    const row = document.createElement('div');
    row.className = 'cw-item';

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'cw-item-main';
    if (index === state.media.index) main.classList.add('is-current');

    // 文件类型标签（图片视频列表原来只有投屏状态，看不出是图片还是视频）
    const typeText = mediaTypeLabel(item);
    const type = document.createElement('span');
    type.className = `cw-item-type ${mediaTypeTone(typeText, item.kind)}`.trim();
    type.textContent = typeText;

    const text = document.createElement('span');
    text.className = 'cw-item-text';

    const title = document.createElement('span');
    title.className = 'cw-item-title';
    const name = document.createElement('span');
    name.textContent = `${index + 1}. ${item.title || item.name}`;
    title.append(type, name);

    const meta = document.createElement('span');
    meta.className = 'cw-item-meta';
    meta.textContent = mediaStatusText(item, index);

    text.append(title, meta);
    main.append(mediaListPreviews.add(item, typeText), text);
    const press = item.id ? attachCoursewareLongPress(row, item) : null;
    main.addEventListener('click', () => {
      if (press?.consumeLongPress()) return;
      castMediaItem(index);
    });
    row.appendChild(main);
    body.appendChild(row);
  });
}

function mediaStatusText(item, index) {
  if (index === state.media.index) return '● 正在投屏';
  switch (item.status) {
    case 'ready':
      return '已就绪';
    case 'uploading':
      return '上传中...';
    case 'failed':
      return '上传失败，点按重试';
    default:
      return '待上传';
  }
}

function backFromMediaQueue() {
  if (state.media.index >= 0 && state.media.queue[state.media.index]) {
    state.screen = 'MediaCast';
    showView('MediaCast');
    updateMediaCastUI();
    return;
  }
  showMediaSource();
}

/** 服务器已暂存的图片/视频：直接作为可切换队列展示，点按即投 */
async function loadServerMedia() {
  state.screen = 'MediaQueue';
  showView('MediaQueue');
  $('mediaQueueBody').innerHTML = '<p class="list-empty">正在加载服务器图片视频...</p>';

  try {
    const items = await state.coursewareClient.list();
    const media = items.filter((item) => mediaKindOf(item.url || item.originalUrl) !== 'other');
    resetMediaCastState();
    state.media.queue = media.map((item) => ({
      file: null,
      name: item.title || 'media',
      kind: mediaKindOf(item.url || item.originalUrl),
      status: 'ready',
      url: item.url,
      originalUrl: item.originalUrl || '',
      fileName: item.fileName || '',
      title: item.title || item.fileName || 'media',
      id: item.id || null,
      rotation: 0,
      scale: 1,
      panX: 0,
      panY: 0
    }));
    state.media.index = -1;
    state.media.serverList = true;
    renderMediaQueue();
  } catch (error) {
    $('mediaQueueBody').innerHTML = `<p class="list-empty">${error.message || '加载失败'}</p>`;
  }
}

/** 投屏状态行：没有话要说时整行不占位，避免常驻一行废话挤占底部按钮空间 */
function setMediaStatus(text) {
  const node = $('mediaStatus');
  node.textContent = text || '';
  node.hidden = !text;
}

function updateMediaCastUI(statusOverride) {
  const item = state.media.queue[state.media.index];
  const total = state.media.queue.length;
  $('mediaTitle').textContent = item ? (item.title || item.name) : '图片视频投屏';

  const isVideo = item?.kind === 'video';
  $('mediaViewport').hidden=isVideo || !item;
  $('mediaVideoPanel').hidden = !isVideo;
  // 旋转只对图片有意义（视频自带方向信息）
  $('mediaImageActions').hidden = isVideo || !item;
  // 旋转按钮保持固定文案"旋转 90°"，当前角度由 rotateCurrentMedia 的提示条反馈
  updateMediaPreview(item, isVideo);

  const switchRow = $('mediaSwitchRow');
  switchRow.hidden = total < 2;
  $('viewMediaCast')?.classList.toggle('is-single-media', total < 2);
  if (total >= 2) $('mediaListButton').textContent = `列表 ${state.media.index + 1}/${total}`;

  if (statusOverride) {
    setMediaStatus(statusOverride);
  } else if (!item) {
    setMediaStatus('尚未选择文件');
  } else if (isVideo) {
    updateVideoPanelUI();
  } else {
    // 一切正常时不显示任何文字：投屏成功本身是看得见的，只有断线才需要提示。
    // 切换方式由底部的上一个 / 下一个 / 列表按钮自解释。
    setMediaStatus(state.joined ? '' : '正在重新连接教室端...');
  }
}

let videoScrubber = null;

function ensureVideoScrubber() {
  if (!videoScrubber) {
    videoScrubber = createVideoScrubber({
      stageCanvas: $('mediaVideoPreviewCanvas'),
      stageEmpty: $('mediaVideoStageEmpty'),
      bubble: $('mediaSeekPreview'),
      bubbleCanvas: $('mediaSeekPreviewCanvas'),
      bubbleTime: $('mediaSeekPreviewTime'),
      seekInput: $('mediaSeek'),
      formatTime: formatMediaTime
    });
  }
  return videoScrubber;
}

function setRangeFill(input, percent) {
  if (!input) return;
  const pct = clamp(Number(percent) || 0, 0, 100);
  input.style.setProperty('--range-pct', `${pct.toFixed(2)}%`);
}

function updateMediaPreview(item, isVideo) {
  const img = $('mediaPreview');
  if (mediaPreviewUrl) {
    URL.revokeObjectURL(mediaPreviewUrl);
    mediaPreviewUrl = null;
  }
  if (!item || isVideo) {
    img.hidden = true;
    img.removeAttribute('src');
    img.style.transform = '';
    // 视频没有可标注的内容，顺带收起画笔
    state.mediaBoard?.setEnabled(false);
    if (item && isVideo) ensureVideoScrubber().load(item);
    else videoScrubber?.clear();
    return;
  }
  videoScrubber?.clear();
  // 图片尺寸要等加载完才知道，旋转后的自适应缩放必须在 onload 里再算一次
  img.onload = () => applyMediaPreviewRotation();
  // 本机文件用本地 blob 预览（省流量），服务器文件用远程地址
  if (item.preparedFile || item.file) {
    mediaPreviewUrl = URL.createObjectURL(item.preparedFile || item.file);
    img.src = mediaPreviewUrl;
  } else {
    img.src = item.url;
  }
  img.hidden = false;
  state.mediaBoard?.setEnabled(true);
  applyMediaPreviewRotation();
}

const SVG_PLAY_ICON = '<polygon points="7 4.5 20 12 7 19.5 7 4.5"/>';
const SVG_PAUSE_ICON = '<rect x="6" y="4.5" width="4.5" height="15" rx="1.2"/><rect x="13.5" y="4.5" width="4.5" height="15" rx="1.2"/>';

function updateVideoPanelUI() {
  const video = state.video;
  const playBtn = $('mediaPlayToggle');
  const playIcon = $('mediaPlayIcon');
  const playLabel = $('mediaPlayLabel');
  if (playBtn) playBtn.classList.toggle('is-playing', video.playing);
  if (playIcon) playIcon.innerHTML = video.playing ? SVG_PAUSE_ICON : SVG_PLAY_ICON;
  if (playLabel) playLabel.textContent = video.playing ? '暂停' : '播放';

  const totalText = video.duration > 0 ? formatMediaTime(video.duration) : '--:--';
  const totalEl = $('mediaTimeTotal');
  if (totalEl) totalEl.textContent = totalText;

  const isScrubbing = Boolean(videoScrubber?.isScrubbing());
  if (!isScrubbing) {
    const curEl = $('mediaTimeCurrent');
    if (curEl) curEl.textContent = formatMediaTime(video.position);
    const ratio = video.duration > 0 ? clamp(video.position / video.duration, 0, 1) : 0;
    const seekEl = $('mediaSeek');
    if (seekEl) {
      seekEl.value = String(Math.round(ratio * 1000));
      setRangeFill(seekEl, ratio * 100);
    }
  }

  const effectiveVol = video.muted ? 0 : video.volume;
  $('mediaMute').textContent = (video.muted || video.volume <= 0) ? '🔇' : (video.volume < 50 ? '🔉' : '🔊');
  const volEl = $('mediaVolume');
  if (volEl) {
    volEl.value = String(video.volume);
    setRangeFill(volEl, effectiveVol);
  }
  const volValEl = $('mediaVolumeValue');
  if (volValEl) volValEl.textContent = `${effectiveVol}%`;

  const badge = $('mediaVideoBadge');
  if (badge) badge.classList.toggle('is-playing', state.joined && video.duration > 0 && video.playing);

  if (!state.joined) {
    if (badge) badge.textContent = '重连中';
    setMediaStatus('正在重新连接教室端...');
  } else if (video.duration <= 0) {
    if (badge) badge.textContent = '加载中';
    setMediaStatus('大屏正在加载视频...');
  } else if (video.playing) {
    if (badge) badge.textContent = video.muted ? '播放中（静音）' : '大屏播放中';
    setMediaStatus('');
  } else {
    if (badge) badge.textContent = '已暂停';
    setMediaStatus('');
  }
}

function handleCoursewareVideoState(message) {
  const wasPlaying = state.video.playing;
  state.video.playing = message?.playing === true;
  state.video.position = Math.max(0, Number(message?.position) || 0);
  const duration = Number(message?.duration) || 0;
  if (duration > 0) state.video.duration = duration;
  state.video.muted = message?.muted === true;
  const volume = Number(message?.volume);
  if (Number.isFinite(volume)) state.video.volume = clamp(Math.round(volume), 0, 100);
  if (state.screen === 'MediaCast') {
    updateMediaCastUI();
    // 刚暂停或首次拿到时长时刷新一下主预览帧，让平板画面和大屏停在同一处
    if (wasPlaying && !state.video.playing && state.video.position > 0) {
      videoScrubber?.syncPreviewAt(state.video.position, { force: true });
    }
  }
}

function sendVideoControl(action, options = {}) {
  if (!state.joined) {
    toast('请先连接教室端', { warn: true });
    return;
  }
  state.signaling?.sendCoursewareVideoControl(action, options);
}

function seekVideoBy(deltaSeconds) {
  const video = state.video;
  if (video.duration <= 0) {
    toast('暂未获取到视频时长');
    return;
  }
  const target = clamp(video.position + deltaSeconds, 0, video.duration);
  video.position = target;
  sendVideoControl('seek', { position: target });
  videoScrubber?.syncPreviewAt(target, { force: true });
  updateMediaCastUI();
}

function seekVideoToRatio(ratio) {
  const video = state.video;
  if (video.duration <= 0) return;
  const target = clamp(ratio * video.duration, 0, video.duration);
  video.position = target;
  sendVideoControl('seek', { position: target });
  videoScrubber?.syncPreviewAt(target, { force: true });
  updateMediaCastUI();
}

function formatMediaTime(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const minutes = Math.floor(total / 60);
  const secs = total % 60;
  if (minutes >= 60) {
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${minutes}:${String(secs).padStart(2, '0')}`;
}

function resetVideoState() {
  state.video.playing = false;
  state.video.position = 0;
  state.video.duration = 0;
}

/** 通知大屏结束当前投屏（不发就重连补发一次），但不改变本机界面 */
function endMediaCastSignals() {
  const stopSent = state.signaling?.sendStop() === true;
  const closeSent = state.signaling?.sendCoursewareClose() === true;
  if (!stopSent && !closeSent && state.roomCode) {
    state.pendingCoursewareClose = true;
    ensureSignaling().join(state.roomCode, state.token);
  }
}

function stopMediaCast() {
  const backToList = state.media.origin === 'CoursewareList' && !!state.coursewareClient;
  endMediaCastSignals();
  resetMediaCastState();
  if (backToList) {
    loadServerCourseware({ forManage: false, preserveScroll: true }).catch(() => showMenu());
  } else {
    showMenu();
  }
}

function resetMediaCastState() {
  for (const item of state.media.queue) item.controller?.abort();
  if (mediaPreviewUrl) {
    URL.revokeObjectURL(mediaPreviewUrl);
    mediaPreviewUrl = null;
  }
  setMediaPenMode(false);
  state.mediaBoard?.setEnabled(false);
  state.mediaBoard?.reset();
  state.media.queue = [];
  state.media.index = -1;
  state.media.serverList = false;
  state.media.origin = 'Menu';
  videoScrubber?.clear();
  resetVideoState();
}

/** 断线重连成功后：把当前文件重新推给大屏（视频不重发 open，避免从头播放） */
function resumeMediaCast() {
  const item = state.media.queue[state.media.index];
  if (item && !item.url && state.screen === 'MediaCast') return true;
  if (!item?.url) return false;
  if (item.kind === 'video' && state.video.duration > 0) {
    state.signaling?.sendCoursewareVideoControl('query');
  } else {
    state.signaling?.sendCoursewareOpen({
      url: item.url,
      title: item.title || item.name,
      page: 1,
      screen: 1
    });
  }
  if (item.kind === 'image') sendMediaViewport();
  if (state.screen === 'MediaCast' || state.screen === 'MediaQueue') {
    state.screen = 'MediaCast';
    showView('MediaCast');
    updateMediaCastUI();
  }
  return true;
}

// ---------------------------------------------------------------- 画笔标注
// 与 Android 端一致：iPad 上直接标注 → 通过 courseware.annotation 增量同步到大屏；
// 大屏端的标注动作（viewer.annotation）也会回传并在本地回放，两端笔迹栈保持一致。
// 图片投屏 page = 0（由大屏按当前页处理），课件投屏传当前页码。

const MEDIA_BAR = {
  colors: 'mediaAnnotationColors',
  width: 'mediaWidthButton',
  eraser: 'mediaEraserButton',
  undo: 'mediaUndoButton',
  clear: 'mediaClearButton'
};
const CW_BAR = {
  colors: 'cwAnnotationColors',
  width: 'cwWidthButton',
  eraser: 'cwEraserButton',
  undo: 'cwUndoButton',
  clear: 'cwClearButton'
};

function setupAnnotationBoards() {
  if (state.mediaBoard && state.cwBoard) return; // 已初始化
  try {
    createAnnotationBoards();
  } catch (error) {
    // 画板初始化失败不应影响直播等主流程，这里给出可见提示便于排查
    console.error('[MyClass] 标注画板初始化失败', error);
    toast('标注功能初始化失败，请刷新页面重试', { warn: true, duration: 4000 });
  }
}

const PEN_WIDTH_LABELS = ['细', '中', '粗'];
const PEN_WIDTH_STORAGE_KEY = 'myclass.penWidth';

/** 笔画粗细：图标上三条线按当前档位高亮，不占文字宽度 */
function renderAnnotationPenWidth() {
  const index = Math.max(0, PEN_WIDTH_LEVELS.indexOf(state.penWidth));
  document.querySelectorAll('.width-tool').forEach((button) => {
    button.querySelectorAll('line').forEach((line, i) => line.setAttribute('opacity', i === index ? '1' : '.35'));
    const label = `笔画粗细：${PEN_WIDTH_LABELS[index]}（点击切换）`;
    button.title = label;
    button.setAttribute('aria-label', label);
  });
}

function setAnnotationPenWidth(width) {
  const index = PEN_WIDTH_LEVELS.indexOf(width);
  state.penWidth = PEN_WIDTH_LEVELS[index >= 0 ? index : 1];
  state.mediaBoard?.setPenWidth(state.penWidth);
  state.cwBoard?.setPenWidth(state.penWidth);
  try { localStorage.setItem(PEN_WIDTH_STORAGE_KEY, String(state.penWidth)); } catch {}
  renderAnnotationPenWidth();
  syncPenSettingsUI();
}

function cycleAnnotationPenWidth() {
  const index = Math.max(0, PEN_WIDTH_LEVELS.indexOf(state.penWidth));
  setAnnotationPenWidth(PEN_WIDTH_LEVELS[(index + 1) % PEN_WIDTH_LEVELS.length]);
}

function restoreAnnotationPenWidth() {
  let stored = NaN;
  try { stored = Number(localStorage.getItem(PEN_WIDTH_STORAGE_KEY)); } catch {}
  const migrated = stored >= 6 ? PEN_WIDTH_LEVELS[PEN_WIDTH_LEVELS.length - 1] : stored;
  const width = PEN_WIDTH_LEVELS.includes(migrated) ? migrated : PEN_WIDTH_LEVELS[1];
  setAnnotationPenWidth(width);
  renderAnnotationPenWidth();
}

const PEN_TYPE_STORAGE_KEY = 'myclass.penType';
const PEN_TYPE_LABELS = { pen: '钢笔', calligraphy: '艺术笔', highlighter: '荧光笔' };

function updatePenTypeButtons(root, board) {
  if (!root) return;
  const activeType = (board && PEN_TYPES.includes(board.penType)) ? board.penType : (PEN_TYPES.includes(state.penType) ? state.penType : 'pen');
  const eraser = board?.eraser === true;
  root.querySelectorAll('[data-pen-type]').forEach((button) => {
    // 开启圆弧工具时同样保留当前笔型高亮，明确显示圆弧所使用的笔型（钢笔/艺术笔/荧光笔）
    const active = !eraser && button.dataset.penType === activeType;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function refreshPenTypeControls() {
  updatePenTypeButtons($('mediaAnnotationBar'), state.mediaBoard);
  updatePenTypeButtons($('cwAnnotationBar'), state.cwBoard);
  updatePenTypeButtons($('recordPenBar'), recordSession.board);
  updatePenTypeButtons($('boardSheet')?.querySelector('.board-tools'), boardSession?.board);
}

function applyPenTypeToBoards({ keepArcMode = false } = {}) {
  const boards = new Set([
    state.mediaBoard,
    state.cwBoard,
    recordSession.pageBoard,
    recordSession.infiniteBoard,
    recordSession.board,
    boardSession?.board
  ].filter(Boolean));
  boards.forEach((board) => {
    if (!keepArcMode) board.setArcMode?.(null);
    board.setPenType?.(state.penType);
    board.setEraser?.(false);
    if ('panMode' in board) board.panMode = false;
    if (board.editImages) board.editImages = false;
  });
}

function setAnnotationPenType(type) {
  const nextType = PEN_TYPES.includes(type) ? type : 'pen';
  const inRecordArc = state.screen === 'Record' && Boolean(recordSession.board?.arcMode);
  // 圆弧模式下点选「不同笔型」保留圆弧并立即切换圆弧笔型；再点「当前笔型」则退出圆弧回到自由书写
  const keepArcMode = inRecordArc && nextType !== state.penType;
  state.penType = nextType;
  try { localStorage.setItem(PEN_TYPE_STORAGE_KEY, state.penType); } catch {}
  applyPenTypeToBoards({ keepArcMode });
  if (recordSession.board?.setPenMode) recordSession.board.setPenMode(true);
  refreshPenTypeControls();
  refreshAnnotationBar(MEDIA_BAR);
  refreshAnnotationBar(CW_BAR);
  refreshRecordBar();
  refreshBoardToolbar();
  syncPenSettingsUI();
}

function restoreAnnotationPenType() {
  let stored = 'pen';
  try { stored = localStorage.getItem(PEN_TYPE_STORAGE_KEY) || 'pen'; } catch {}
  state.penType = PEN_TYPES.includes(stored) ? stored : 'pen';
  applyPenTypeToBoards();
  refreshPenTypeControls();
  syncPenSettingsUI();
}

function syncStylusOnlyUI() {
  const enabled = stylusOnly();
  const menuButton = $('stylusOnlyButton');
  if (menuButton) {
    menuButton.textContent = enabled ? '专用笔：开' : '专用笔：关';
    menuButton.setAttribute('aria-pressed', String(enabled));
  }
  $('settingsStylusOnly')?.setAttribute('aria-checked', String(enabled));
  const hint = $('settingsStylusHint');
  if (hint) {
    hint.textContent = enabled
      ? '已开启：只能用设备识别的手写笔书写，手指负责移动和缩放。'
      : '开启后只能用设备识别的手写笔书写，手指负责移动和缩放。';
  }
  if (enabled) {
    if (recordSession.pageBoard && !recordSession.pageBoard.editImages) recordSession.pageBoard.setPenMode(true);
    if (recordSession.infiniteBoard && !recordSession.infiniteBoard.editImages) recordSession.infiniteBoard.setPenMode(true);
  }
  if (recordSession.board) refreshRecordBar();
}

// 「显示笔位置」开关只控制本设备上的笔尖指示点，只存本机 localStorage，不影响大屏显示和录课
function syncPenPositionUI() {
  const enabled = showPenPosition();
  $('settingsPenPosition')?.setAttribute('aria-checked', String(enabled));
  const hint = $('settingsPenPositionHint');
  if (hint) {
    hint.textContent = enabled
      ? '手写笔悬停或书写时在本设备显示笔尖位置指示点，录课时更便于学生看清讲解位置；仅对本设备生效。'
      : '已关闭本设备的笔尖位置指示点并恢复系统光标；录课时建议开启以便学生看清讲解位置，仅对本设备生效。';
  }
}

/** 设置页与书写工具栏共用 state / localStorage，任一处修改都通过这里刷新选中态 */
function syncPenSettingsUI() {
  const type = PEN_TYPES.includes(state.penType) ? state.penType : 'pen';
  document.querySelectorAll('[data-settings-pen-type]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.settingsPenType === type));
  });
  const widthIndex = Math.max(0, PEN_WIDTH_LEVELS.indexOf(state.penWidth));
  document.querySelectorAll('[data-settings-pen-width]').forEach((button) => {
    button.setAttribute('aria-pressed', String(Number(button.dataset.settingsPenWidth) === widthIndex));
  });
  syncStylusOnlyUI();
  syncPenPositionUI();
}

function syncSettingsUI() {
  const username = $('settingsUsername');
  if (username) username.textContent = state.username || '未登录';
  const accountHint = $('settingsAccountHint');
  if (accountHint) {
    accountHint.textContent = state.temporary
      ? '当前是临时账号，下课后会清除这节课的全部资料。'
      : '课件、班级与录制记录归属于当前账号。';
  }
  if (displayControls) {
    const active = displayControls.isFullscreen();
    // 备课、上课主界面的全屏入口：未全屏显示，全屏后隐藏；退出全屏后恢复。
    document.querySelectorAll('[data-home-fullscreen]').forEach((button) => { button.hidden = active; });
    const mode = displayControls.getMode();
    document.querySelectorAll('[data-settings-orientation]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.settingsOrientation === mode));
    });
    const fullscreen = $('settingsFullscreen');
    if (fullscreen) {
      fullscreen.textContent = active ? '退出全屏' : '全屏显示';
      fullscreen.setAttribute('aria-pressed', String(active));
    }
  }
  syncPenSettingsUI();
}

function toggleStylusOnlyMode() {
  state.mediaBoard?.endActiveStroke(true);
  state.cwBoard?.endActiveStroke(true);
  recordSession.board?.endActiveStroke(true);
  setStylusOnly(!stylusOnly());
  syncPenSettingsUI();
  showAppDialog({
    title: stylusOnly() ? '专用笔已开启' : '专用笔已关闭',
    message: stylusOnly()
      ? '图片、课件、微课及黑板白板只能用设备识别的手写笔书写或擦除，手指单指移动、双指缩放。普通电容笔会被识别为手指。\n\n手写笔落下书写时忽略掌托触点。'
      : '已恢复手指和手写笔书写，双指仍可移动、缩放。',
    confirmText: '知道了',
    cancelText: null
  });
}

function createAnnotationBoards() {
  state.mediaBoard = new AnnotationBoard({
    canvas: $('mediaAnnotationCanvas'),
    getSurface: () => ($('mediaPreview').hidden ? null : $('mediaPreview')),
    // 第一笔落下时的图片缩放，用于锚定整页笔迹粗细
    getZoom: () => state.media.queue[state.media.index]?.scale || 1,
    emit: (payload) => sendAnnotation(payload, 0),
    onHover: position => sendTeacherHover(position, 'courseware', 0),
    onChange: () => {
      refreshAnnotationBar(MEDIA_BAR);
      syncAnnotationCanvas(MEDIA_BAR);
    }
  });

  state.cwBoard = new AnnotationBoard({
    canvas: $('cwAnnotationCanvas'),
    getSurface: coursewareSurface,
    // 第一笔落下时的课件缩放，用于锚定整页笔迹粗细
    getZoom: () => state.cwView.scale || 1,
    emit: (payload) => sendAnnotation(payload, state.courseware?.page || 1),
    onHover: position => sendTeacherHover(position, 'courseware', state.courseware?.page || 1),
    onChange: () => {
      refreshAnnotationBar(CW_BAR);
      syncAnnotationCanvas(CW_BAR);
    }
  });

  bindAnnotationBar(MEDIA_BAR, state.mediaBoard);
  bindAnnotationBar(CW_BAR, state.cwBoard);
  restoreAnnotationPenWidth();
  restoreAnnotationPenType();
}

function boardOfBar(bar) {
  return bar === MEDIA_BAR ? state.mediaBoard : state.cwBoard;
}

function bindAnnotationBar(bar, board) {
  $(bar.colors)
    .querySelectorAll('.annotation-color')
    .forEach((dot) => {
      dot.addEventListener('click', () => {
        board.setColor(dot.dataset.color); // 选颜色自动退出板擦
        refreshAnnotationBar(bar);
      });
    });
  $(bar.eraser).addEventListener('click', () => {
    board.setEraser(!board.eraser);
    refreshAnnotationBar(bar);
  });
  // 笔画粗细：图标按钮循环切换 细 / 中 / 粗
  $(bar.width)?.addEventListener('click', () => cycleAnnotationPenWidth());
  // 笔型：普通钢笔 / 艺术钢笔 / 荧光笔
  $(bar.colors)
    .closest('.annotation-bar')
    ?.querySelectorAll('[data-pen-type]')
    .forEach((button) => button.addEventListener('click', () => setAnnotationPenType(button.dataset.penType)));
  // 换图 / 换课件后把当前档位与笔型同步给新画布
  board.setPenWidth(state.penWidth);
  board.setPenType(state.penType);
  $(bar.undo).addEventListener('click', () => {
    if (!board.undo()) toast('没有可撤销的笔迹');
  });
  $(bar.clear).addEventListener('click', () => {
    if (!board.clear()) toast('没有可清空的笔迹');
  });
}

/** 有笔迹或处于画笔模式时显示标注画布；非画笔模式下画布不接收触摸，手势照常生效 */
function syncAnnotationCanvas(bar) {
  const board = boardOfBar(bar);
  const canvas = $(bar === MEDIA_BAR ? 'mediaAnnotationCanvas' : 'cwAnnotationCanvas');
  if (!board || !canvas) return;
  // 手势模式也保留透明画布（pointer-events:none），用于显示定位圆点与课件插图
  canvas.hidden = !(board.enabled || board.count > 0 || (board.images?.length || 0) > 0);
  canvas.classList.toggle('is-pen', board.penMode || board.editImages);
  if (bar === CW_BAR) coursewareLinkControls?.setInteractive(!board.penMode);
}

function refreshAnnotationBar(bar) {
  const board = boardOfBar(bar);
  if (!board) return;
  $(bar.colors)
    .querySelectorAll('.annotation-color')
    .forEach((dot) => {
      dot.classList.toggle('is-active', !board.eraser && dot.dataset.color === board.color);
    });
  $(bar.eraser).classList.toggle('is-active', board.eraser);
  updatePenTypeButtons($(bar.colors).closest('.annotation-bar'), board);
  const hasStrokes = board.count > 0;
  $(bar.undo).disabled = !hasStrokes;
  $(bar.clear).disabled = !hasStrokes;
}

/** 把画板产生的动作翻译成信令消息（page 由调用场景决定） */
function sendAnnotation(payload, page) {
  const signaling = state.signaling;
  if (!signaling?.isOpen()) return;
  switch (payload.action) {
    case 'begin':
      signaling.sendAnnotationBegin(
        payload.strokeId,
        payload.colorHex,
        payload.width,
        payload.isEraser,
        payload.points[0],
        page,
        payload.mode || 'solid'
      );
      break;
    case 'points':
      signaling.sendAnnotationPoints(payload.strokeId, payload.points, page);
      break;
    case 'straight':
      signaling.sendAnnotationStraight(payload.strokeId, payload.points, page, payload.lineMode === true);
      break;
    case 'end':
      signaling.sendAnnotationEnd(payload.strokeId, page);
      break;
    case 'undo':
      signaling.sendAnnotationUndo(page);
      break;
    case 'clear':
      signaling.sendAnnotationClear(page);
      break;
    default:
      break;
  }
}

// Hover is a latest-position signal. Drop it while the WebSocket queue is backed up;
// the next pen movement or 400ms heartbeat will send the freshest coordinate.
function sendTeacherHover(position, target, page) {
  const signaling = state.signaling;
  if (!signaling?.isOpen()) return;
  const socket = signaling.socket;
  if (position && Number(socket?.bufferedAmount || 0) > 512) return;
  const payload = { type: 'teacher.pointer', target, page, visible: Boolean(position) };
  if (target === 'courseware') payload.url = signaling.annotationUrl || '';
  if (position) Object.assign(payload, { x: position.x, y: position.y, radius: position.radius });
  signaling.send(payload);
}

/** Server restores saved notes after opening a file; never emits clear/ink. */
function restoreFileAnnotations(message) {
  const matches = url => {
    try { return url && new URL(url, location.href).href === new URL(message.url, location.href).href; } catch { return false; }
  };
  const strokes = [...(message.strokes || []), ...(message.active || [])].map(s => ({
    ...s, id: s.key || s.strokeId, colorHex: s.color || '#D00000', width: Number(s.width) || 4,
    points: s.points || [], page: Number(s.page) || 1
  }));
  if (state.screen === 'MediaCast' && matches(state.media.queue[state.media.index]?.url)) {
    state.mediaBoard?.replaceStrokes(strokes);
    state.mediaBoard?.setImages(Array.isArray(message.images) ? message.images.filter(i => (Number(i.page) || 1) === 1) : []);
  } else if (matches(state.courseware?.url) && !state.coursewareSuspended) {
    state.cwStrokes.store.clear();
    state.cwStrokes.images.clear();
    for (const stroke of strokes) {
      const pageStrokes = state.cwStrokes.store.get(stroke.page) || [];
      pageStrokes.push(stroke); state.cwStrokes.store.set(stroke.page, pageStrokes);
    }
    for (const img of (Array.isArray(message.images) ? message.images : [])) {
      const pg = Number(img.page) || 1;
      const list = state.cwStrokes.images.get(pg) || [];
      list.push(img);
      state.cwStrokes.images.set(pg, list);
    }
    const page = state.courseware.page || 1;
    state.cwStrokes.page = page;
    state.cwBoard?.replaceStrokes(state.cwStrokes.store.get(page) || []);
    state.cwBoard?.setImages(state.cwStrokes.images.get(page) || []);
    syncAnnotationCanvas(CW_BAR);
  }
}

/** 大屏端画笔回传：直接回放动作，保持两端笔迹一致 */
function handleViewerAnnotation(payload) {
  if (!payload || typeof payload.action !== 'string') return;
  if (state.screen === 'MediaCast') {
    state.mediaBoard?.applyRemote(payload);
    return;
  }
  if (state.screen === 'CoursewarePlay') {
    const page = Number(payload.page) || 0;
    // page = 0 表示旧版大屏或未分页场景，按当前页处理
    if (page > 0 && page !== (state.courseware?.page || 1)) return;
    state.cwBoard?.applyRemote(payload);
  }
}

// ---- 图片投屏标注 ----

function setMediaPenMode(on) {
  const board = state.mediaBoard;
  if (!board) return;
  board.setPenMode(on);
  syncAnnotationCanvas(MEDIA_BAR);
  $('mediaAnnotationBar').hidden = !on;
  $('viewMediaCast')?.classList.toggle('is-pen-open', !!on);
  const button = $('mediaPenButton');
  button.textContent = on ? '手势' : '画笔';
  button.dataset.toolIcon = on ? 'hand' : 'pen';
  button.setAttribute('aria-pressed', String(on));
  button.classList.toggle('is-active', on);
  if (on) board.render();
  refreshAnnotationBar(MEDIA_BAR);
  lessonToolbars.forEach(t=>t.update());
}

function toggleMediaPen() {
  const board = state.mediaBoard;
  if (!board) return;
  const item = state.media.queue[state.media.index];
  if (!item || item.kind !== 'image') {
    toast('只有图片可以标注', { warn: true });
    return;
  }
  const next = !board.penMode;
  setMediaPenMode(next);
  if (next && !stylusOnly()) toast('画笔模式：单指绘制，双指缩放拖动');
}

/** 宽屏横屏时显示设置条并入图片投屏标题栏；把画笔放到自动旋转按钮左侧，与课件播放页一致 */
function syncMediaPenPlacement() {
  const header = document.querySelector('#viewMediaCast > .list-header');
  const displayBar = document.querySelector('.display-bar');
  const pen = $('mediaPenButton');
  if (!header || !displayBar || !pen) return;
  if (displayBar.parentElement === header) {
    if (pen.parentElement !== header || pen.nextElementSibling !== displayBar) {
      header.insertBefore(pen, displayBar);
    }
    return;
  }
  if (pen.parentElement !== header) return;
  const actions = $('mediaImageActions');
  if (!actions) return;
  actions.insertBefore(pen, $('mediaCameraButton') || null);
}

// ---- 课件投屏标注 ----

function coursewareSurface() {
  const canvas = $('cwPageCanvas');
  if (!canvas.hidden) return canvas;
  const image = $('cwPageImage');
  if (!image.hidden) return image;
  return null;
}

function coursewarePreviewKind(cw) {
  if (!cw?.url) return 'none';
  if (cw.linkUrl) return 'link';
  if (/\.pdf(\?|$)/i.test(cw.url)) return 'pdf';
  if (IMAGE_PATTERN.test(cw.url)) return 'image';
  return 'other';
}

function setCoursewarePenMode(on) {
  const board = state.cwBoard;
  if (!board) {
    setupAnnotationBoards();
    return;
  }
  if (on && !board.enabled) {
    toast('当前课件不支持在本设备标注', { warn: true });
    return;
  }
  board.setPenMode(on);
  syncAnnotationCanvas(CW_BAR);
  $('cwAnnotationBar').hidden = !on;
  $('viewCoursewarePlay')?.classList.toggle('is-pen-open', !!on);
  const button = $('cwPenButton');
  button.textContent = on ? '手势' : '画笔';
  button.dataset.toolIcon = on ? 'hand' : 'pen';
  button.setAttribute('aria-pressed', String(on));
  button.classList.toggle('is-active', on);
  if (on) board.render();
  refreshAnnotationBar(CW_BAR);
  lessonToolbars.forEach(t=>t.update());
}

/** 打开课件后准备本地预览（PDF 渲染成位图，从而复用与图片一致的标注能力） */
async function prepareCoursewarePreview() {
  const cw = state.courseware;
  if (!cw) return;

  state.cwStrokes.store.clear();
  state.cwStrokes.images.clear();
  state.cwStrokes.page = cw.page || 1;
  state.cwBoard?.reset();
  setCoursewarePenMode(false);

  const kind = coursewarePreviewKind(cw);
  if (kind === 'pdf') {
    await loadCoursewarePdf(cw);
    return;
  }
  if (kind === 'image') {
    $('cwPageCanvas').hidden = true;
    const image = $('cwPageImage');
    // 图片类课件与 PDF 页一样走 FitWidth：宽度充满舞台，长图可拖动查看
    image.onload = () => {
      applyCoursewareSurfaceRatio(image, image.naturalWidth, image.naturalHeight);
      state.cwBoard?.invalidate();
      resetCoursewareViewport({ atBottom: false });
    };
    image.src = cw.url;
    image.hidden = false;
    $('cwStageHint').hidden = true;
    state.cwBoard?.setEnabled(true);
    state.cwBoard?.invalidate();
    resetCoursewareViewport({ atBottom: false });
    return;
  }

  $('cwPageCanvas').hidden = true;
  $('cwPageImage').hidden = true;
  $('cwStageHint').hidden = false;
  $('cwStageHint').textContent =
    kind === 'link' ? '链接课件由大屏直接打开，不支持在本设备标注' : '该课件暂不支持在本设备预览标注';
  state.cwBoard?.setEnabled(false);
}

const CW_PDF_CACHE_MAX = 4;

function releaseCanvasBuffer(canvas) {
  if (!canvas) return;
  canvas.width = 1;
  canvas.height = 1;
}

function blitCanvas(dst, src) {
  if (!dst || !src) return;
  if (dst.width !== src.width) dst.width = src.width;
  if (dst.height !== src.height) dst.height = src.height;
  const ctx = dst.getContext('2d', { alpha: false });
  if (ctx) ctx.drawImage(src, 0, 0);
}

function cancelCoursewarePdfPrefetch() {
  state.cwPdf.prefetchGen += 1;
  clearTimeout(state.cwPdf.prefetchTimer);
  state.cwPdf.prefetchTimer = 0;
  try { state.cwPdf.prefetchTask?.cancel?.(); } catch { /* ignore */ }
  state.cwPdf.prefetchTask = null;
}

function cancelCoursewarePdfRender() {
  state.cwPdf.renderGen += 1;
  try { state.cwPdf.renderTask?.cancel?.(); } catch { /* ignore */ }
  state.cwPdf.renderTask = null;
}

function clearCoursewarePdfCache() {
  cancelCoursewarePdfPrefetch();
  cancelCoursewarePdfRender();
  for (const buf of state.cwPdf.cache.values()) releaseCanvasBuffer(buf);
  state.cwPdf.cache.clear();
}

function storeCoursewarePdfCache(page, buf, anchorPage) {
  const cache = state.cwPdf.cache;
  if (cache.has(page)) {
    const prev = cache.get(page);
    if (prev !== buf) releaseCanvasBuffer(prev);
    cache.delete(page);
  }
  cache.set(page, buf);
  while (cache.size > CW_PDF_CACHE_MAX) {
    let victim = null;
    let maxDist = -1;
    for (const k of cache.keys()) {
      if (k === page || k === anchorPage) continue;
      const dist = Math.abs(k - anchorPage);
      if (dist > maxDist) { maxDist = dist; victim = k; }
    }
    if (victim === null) victim = cache.keys().next().value;
    releaseCanvasBuffer(cache.get(victim));
    cache.delete(victim);
  }
}

function scheduleCoursewarePdfPrefetch(doc, currentPage, { upgradeCurrent = false } = {}) {
  cancelCoursewarePdfPrefetch();
  const total = state.cwPdf.pageCount || doc?.numPages || 0;
  if (!doc || total < 1) return;
  const gen = state.cwPdf.prefetchGen;
  const candidates = [];
  if (upgradeCurrent && !state.cwPdf.cache.has(currentPage)) {
    candidates.push(currentPage);
  }
  for (const p of [currentPage + 1, currentPage - 1, currentPage + 2]) {
    if (p >= 1 && p <= total && !state.cwPdf.cache.has(p) && !candidates.includes(p)) {
      candidates.push(p);
    }
  }
  if (!candidates.length) return;

  state.cwPdf.prefetchTimer = setTimeout(async () => {
    state.cwPdf.prefetchTimer = 0;
    const edge = preferredCoursewareRenderEdge();
    for (const pg of candidates) {
      if (gen !== state.cwPdf.prefetchGen || state.cwPdf.doc !== doc || state.cwPdf.rendering || !state.courseware) return;
      if (state.cwPdf.cache.has(pg)) continue;
      const offscreen = document.createElement('canvas');
      try {
        await renderPdfPage(doc, pg, offscreen, edge, {
          onTask: (task) => { state.cwPdf.prefetchTask = task; }
        });
        state.cwPdf.prefetchTask = null;
        if (gen !== state.cwPdf.prefetchGen || state.cwPdf.doc !== doc) {
          releaseCanvasBuffer(offscreen);
          return;
        }
        storeCoursewarePdfCache(pg, offscreen, currentPage);
        // 若刚完成的是当前页的后台高清升级，无缝替换画布内容，不重置缩放/平移/笔迹
        if (pg === currentPage && state.cwPdf.renderedPage === currentPage && state.courseware) {
          const canvas = $('cwPageCanvas');
          blitCanvas(canvas, offscreen);
          applyCoursewareSurfaceRatio(canvas, canvas.width, canvas.height);
          state.cwBoard?.invalidate();
        }
      } catch {
        state.cwPdf.prefetchTask = null;
        releaseCanvasBuffer(offscreen);
        if (gen !== state.cwPdf.prefetchGen || state.cwPdf.doc !== doc) return;
      }
    }
  }, upgradeCurrent ? 30 : 80);
}

async function loadCoursewarePdf(cw) {
  const hint = $('cwStageHint');
  $('cwPageCanvas').hidden = true;
  $('cwPageImage').hidden = true;

  if (state.cwPdf.doc && state.cwPdf.url === cw.url) {
    cw.mapping = state.cwPdf.mapping;
    hint.hidden = true;
    await renderCoursewarePage(state.courseware?.page || 1);
    return;
  }

  hint.hidden = false;
  hint.textContent = '正在加载课件预览...';
  try {
    const doc = await openPdfDocument(cw.url);
    if (state.courseware !== cw) {
      destroyPdfDocument(doc);
      return;
    }
    clearCoursewarePdfCache();
    destroyPdfDocument(state.cwPdf.doc);
    state.cwPdf.doc = doc;
    state.cwPdf.mapping = null;
    state.cwPdf.url = cw.url;
    state.cwPdf.pageCount = doc.numPages || 0;
    if (state.courseware && doc.numPages > 0 && state.courseware.pageCount !== doc.numPages) {
      state.courseware.pageCount = doc.numPages;
    }
    // 页码映射改为后台并行拉取，不阻塞首屏画面出图
    loadPageMapping(cw.url, doc.numPages).then((mapping) => {
      if (state.cwPdf.doc !== doc) return;
      state.cwPdf.mapping = mapping;
      if (state.courseware === cw) {
        cw.mapping = mapping;
        updateCoursewareStatus();
      }
    }).catch(() => {});
    hint.hidden = true;
    await renderCoursewarePage(state.courseware?.page || 1);
    updateCoursewareStatus();
  } catch (error) {
    hint.hidden = false;
    hint.textContent = `课件预览加载失败：${error.message || '未知错误'}`;
    state.cwBoard?.setEnabled(false);
  }
}

/** 渲染第 page 页；atBottom = true 时落在页面底部（向前翻页，便于向上逐屏回顾） */
async function renderCoursewarePage(page, { atBottom = false } = {}) {
  const doc = state.cwPdf.doc;
  if (!doc) return;
  const total = state.cwPdf.pageCount || doc.numPages || 1;
  const target = clamp(Math.round(page) || 1, 1, total);

  // 立刻打断正在进行的后台预加载与过时页面渲染，避免连按翻页时排队等待
  cancelCoursewarePdfPrefetch();
  cancelCoursewarePdfRender();
  const gen = state.cwPdf.renderGen;

  const canvas = $('cwPageCanvas');
  const cached = state.cwPdf.cache.get(target);
  if (cached) {
    blitCanvas(canvas, cached);
    if (!state.courseware) return;
    canvas.hidden = false;
    state.cwPdf.renderedPage = target;
    $('cwStageHint').hidden = true;
    applyCoursewareSurfaceRatio(canvas, canvas.width, canvas.height);
    applyCoursewarePageAnnotations(target);
    coursewareLinkControls?.render(target);
    state.cwBoard?.setEnabled(true);
    resetCoursewareViewport({ atBottom });
    state.cwBoard?.invalidate();
    updateCoursewareViewportOverlay();
    scheduleCoursewarePdfPrefetch(doc, target);
    return;
  }

  state.cwPdf.rendering = true;
  updateCoursewareViewportOverlay();
  // 旧安卓平板走本地 PDF.js 兜底时采用两段式渐进渲染；走服务端直出图时直接一次出 1280px 高清图（~0.25s）
  const progressiveFast = Boolean(window.__myclassLegacyMode && !doc.__serverPdf);
  const firstPassEdge = progressiveFast ? 640 : preferredCoursewareRenderEdge();
  const offscreen = document.createElement('canvas');
  try {
    await renderPdfPage(doc, target, offscreen, firstPassEdge, {
      onTask: (task) => { state.cwPdf.renderTask = task; }
    });
    if (gen !== state.cwPdf.renderGen || state.cwPdf.doc !== doc || !state.courseware) {
      releaseCanvasBuffer(offscreen);
      return;
    }
    if (!progressiveFast) {
      storeCoursewarePdfCache(target, offscreen, target);
    }
    blitCanvas(canvas, offscreen);
    if (progressiveFast) {
      releaseCanvasBuffer(offscreen);
    }
    canvas.hidden = false;
    // 演讲者视图会直接复制这张已经渲染好的页面，避免再渲染一遍。
    state.cwPdf.renderedPage = target;
    $('cwStageHint').hidden = true;
    // 显式锁定显示比例：canvas 按页面比例铺满舞台宽度（FitWidth）
    applyCoursewareSurfaceRatio(canvas, canvas.width, canvas.height);
    applyCoursewarePageAnnotations(target);
    coursewareLinkControls?.render(target);
    state.cwBoard?.setEnabled(true);
    // 换页后复位视口并同步大屏（同安卓 showPage → setImage → resetViewport）
    resetCoursewareViewport({ atBottom });
    state.cwBoard?.invalidate();
  } catch (error) {
    releaseCanvasBuffer(offscreen);
    if (gen !== state.cwPdf.renderGen || error?.name === 'RenderingCancelledException') return;
    $('cwStageHint').hidden = false;
    $('cwStageHint').textContent = `第 ${target} 页渲染失败`;
  } finally {
    if (gen === state.cwPdf.renderGen) {
      state.cwPdf.renderTask = null;
      state.cwPdf.rendering = false;
      updateCoursewareViewportOverlay();
      if (state.courseware && state.cwPdf.doc === doc && state.cwPdf.renderedPage === target) {
        scheduleCoursewarePdfPrefetch(doc, target, { upgradeCurrent: progressiveFast });
      }
    }
  }
}

/** 翻页时按页存取笔迹（与 Android MainActivity 中 coursewarePdfStrokes 一致） */
function applyCoursewarePageAnnotations(page) {
  const board = state.cwBoard;
  if (!board) return;
  const store = state.cwStrokes.store;
  const previous = state.cwStrokes.page;
  if (previous && previous !== page) {
    const saved = board.currentStrokes();
    if (saved.length > 0) store.set(previous, saved);
    else store.delete(previous);
  }
  state.cwStrokes.page = page;
  board.replaceStrokes(store.get(page) || []);
  board.setImages(state.cwStrokes.images.get(page) || []);
  syncAnnotationCanvas(CW_BAR);
}

function releaseCoursewarePreview() {
  clearCoursewarePdfCache();
  destroyPdfDocument(state.cwPdf.doc);
  state.cwPdf.doc = null;
  state.cwPdf.url = '';
  state.cwPdf.pageCount = 0;
  state.cwPdf.pendingPage = 0;
  state.cwPdf.renderedPage = 0;
  state.cwStrokes.store.clear();
  state.cwStrokes.images.clear();
  state.cwStrokes.page = 0;
  setCoursewarePenMode(false);
  state.cwBoard?.setEnabled(false);
  state.cwBoard?.reset();
  resetCwViewState();
  $('cwPageCanvas').hidden = true;
  $('cwPageImage').hidden = true;
  $('cwAnnotationCanvas').hidden = true;
  $('cwAnnotationBar').hidden = true;
  $('viewCoursewarePlay')?.classList.remove('is-pen-open');
  closeCwMorePopover();
  $('cwStageHint').hidden = false;
  $('cwStageHint').textContent = '正在打开课件...';
  coursewareLinkControls?.clear();
}

function clearCourseware() {
  state.courseware = null;
  state.coursewareSuspended = false;
  state.coursewareOrigin = null;
  releaseCoursewarePreview();
}

/**
 * 图片 / 视频投屏开始时把当前课件挂起：**保留** state.courseware（含当前页码、页数），
 * 投屏结束后仍能从功能菜单「继续播放课件」回到原来那一页。
 * 挂起期间不再采信大屏回传的 courseware.state —— 那些消息带的是图片/视频的页码
 * （大屏端图片/视频也走课件通道），采信会把课件的页码改掉。
 */
function suspendCourseware() {
  state.coursewareSuspended = Boolean(state.courseware);
}

// ------------------------------------------------- 课件预览视口（缩放 / 平移 / 逐屏）
// 与安卓端 ZoomableImageView（FitWidth + userScale / translateX / translateY）完全同构：
//  - 内容按宽度充满舞台显示（FitWidth），长页可上下拖动查看；
//  - 缩放 / 平移实时同步大屏（progress 协议 + page），两端屏幕比例不同也能保持一致；
//  - 「上一页 / 下一页」先逐屏滚动，滚到页面边界才真正翻页。
// 坐标口径：translate 为"内容中心相对舞台中心"的像素位移，
// 变换链与 ZoomableImageView.onDraw 的 translate → scale 完全一致。

const CW_MAX_SCALE = 8; // 同 ZoomableImageView.MAX_SCALE
const CW_NOTIFY_INTERVAL_MS = 80; // 同 ZoomableImageView.NOTIFY_INTERVAL_MS
// 注：安卓端的「双击 2.5x 放大」在 iOS 端不做了 —— 双击放大与「点动翻页」争的是同一个双击
// 判定窗口，留着它就必须让每次点动翻页都等 ~340ms（实测明显发懒）。缩放仍可用双指捏合。
const CW_TAP_MOVE_SLOP_PX = 12; // 手指移动超过这么多就不算"点动"（是拖动 / 平移）
const CW_PINCH_SLOP_PX = 20; // 两指间距变化超过这么多才算"捏合缩放"（双指滑动时手指会漂移几个像素）
const CW_PAN_SLOP_PX = 12; // 两指中心移动超过这么多就算"平移 / 滑动"
const CW_TAP_MAX_DURATION_MS = 500; // 按住超过这么久再抬手也不算"点动"（手指搭在屏幕上、擦屏不翻页）
const CW_SWIPE_MIN_DISTANCE_PX = 60; // 滑动翻页的最小横向位移
const CW_SWIPE_AXIS_RATIO = 1.5; // 横向位移要明显大于纵向，否则当成"长页上下拖动"
const CW_SCREEN_STEP_RATIO = 0.92; // 逐屏滚动留 8% 重叠，避免相邻屏内容割裂
const BIG_SCREEN_H_OVER_W = 9 / 16; // 大屏按 16:9 横屏估算（同安卓 stepBigScreen）

function coursewareStage() {
  return $('cwStage');
}

function coursewareStageSize() {
  const stage = coursewareStage();
  if (!stage) return { width: 0, height: 0 };
  const rect = layoutRect(stage);
  return { width: rect.width, height: rect.height };
}

/** 内容的布局尺寸（不含 transform），对应安卓端的 fitWidth / fitHeight */
function coursewareBaseSize() {
  const surface = coursewareSurface();
  if (!surface || surface.hidden) return { width: 0, height: 0 };
  return { width: surface.offsetWidth || 0, height: surface.offsetHeight || 0 };
}

/** 内容原始像素尺寸（位图 / 图片），用于估算大屏是否为长页 */
function coursewareNaturalSize() {
  const canvas = $('cwPageCanvas');
  if (!canvas.hidden && canvas.width && canvas.height) {
    return { width: canvas.width, height: canvas.height };
  }
  const image = $('cwPageImage');
  if (!image.hidden && image.naturalWidth && image.naturalHeight) {
    return { width: image.naturalWidth, height: image.naturalHeight };
  }
  return { width: 0, height: 0 };
}

/** 本地预览已就绪：后续翻页由 iPad 主导（同安卓 coursewarePdfPaging != null） */
function coursewarePreviewReady() {
  if (!state.courseware || state.cwBoard?.enabled !== true) return false;
  const base = coursewareBaseSize();
  return base.width > 0 && base.height > 0;
}

// ---- 显示区域比例：FitWidth 还是"整页放下" ----
// 横向课件（4:3 / 16:9 这类 PPT 页）在横屏舞台上按宽度铺满时，只要舞台比课件更扁
// 就会被裁掉底部一点点：手机横屏最明显（844×390 的手机去掉右侧竖栏后舞台宽高比约
// 1.8~2.2，而 16:9 课件只有 1.78）。裁掉的画面只是表面问题——requestCoursewareScreenStep
// 会据此判定"一屏放不下"，先做本地逐屏滚动，于是同一张课件要点两次才翻得过去。
// 因此横向课件改为收窄到"整页刚好放得下"（左右各留一点黑边），一次翻页；
// 竖向长课件（A4 试卷等）保持按宽度铺满 + 逐屏滚动，否则收窄后小得没法看。
const CW_FIT_PAGE_MIN_ASPECT = 1.2; // 宽高比 ≥ 1.2 视为横向课件（4:3 = 1.33，16:9 = 1.78）
const CW_FIT_WIDTH_SAFETY_PX = 1; // 收窄时再多留 1px，避免亚像素舍入把高度重新顶出舞台
const CW_FIT_TABLET_MAX_WIDTH_LOSS = 0.03; // 平板舞台与课件比例接近，只处理"差几个像素"的情况

/** 是否手机横屏布局（与紧凑工具栏的 500px 高度上限一致） */
function coursewarePhoneLayout() {
  const { width, height } = layoutSize();
  return width > height && height <= 500;
}

/**
 * 决定课件在舞台里的显示宽度：默认交给 CSS 的 width:100%（FitWidth），
 * 需要"整页放下"时写死一个像素宽度。舞台尺寸变化后必须重新调用。
 */
function applyCoursewareFit() {
  const surface = coursewareSurface();
  if (!surface) return;
  surface.style.removeProperty('width');
  const natural = coursewareNaturalSize();
  const stage = coursewareStageSize();
  if (!natural.width || !natural.height || !stage.width || !stage.height) return;

  const aspect = natural.width / natural.height;
  if (aspect < CW_FIT_PAGE_MIN_ASPECT) return; // 竖向长课件：保持 FitWidth + 逐屏滚动
  if (stage.width / aspect <= stage.height) return; // 按宽度铺开本来就放得下

  const fitWidth = stage.height * aspect;
  const widthLoss = 1 - fitWidth / stage.width;
  // 手机横屏的舞台明显比课件扁，宁可多让一点宽度也要保证整页完整、一次翻页；
  // 平板舞台与课件比例接近，只在几乎不损失宽度时才收窄。
  const maxLoss = coursewarePhoneLayout() ? 1 : CW_FIT_TABLET_MAX_WIDTH_LOSS;
  if (widthLoss > maxLoss) return; // 收窄代价太大，宁可裁切（仍可逐屏滚动）

  surface.style.width = `${Math.max(1, Math.floor(fitWidth - CW_FIT_WIDTH_SAFETY_PX))}px`;
}

/** 显式锁定显示比例：canvas / img 都按页面比例显示（默认铺满舞台宽度） */
function applyCoursewareSurfaceRatio(surface, width, height) {
  if (!surface || !width || !height) return;
  surface.style.aspectRatio = `${width} / ${height}`;
  applyCoursewareFit();
}

function coursewareMaxTranslation() {
  const view = state.cwView;
  const base = coursewareBaseSize();
  const stage = coursewareStageSize();
  if (!base.width || !base.height || !stage.width || !stage.height) return { x: 0, y: 0 };
  return {
    x: Math.max(0, (base.width * view.scale - stage.width) / 2),
    y: Math.max(0, (base.height * view.scale - stage.height) / 2)
  };
}

function clampCoursewareTranslation() {
  const view = state.cwView;
  const max = coursewareMaxTranslation();
  view.translateX = clamp(view.translateX, -max.x, max.x);
  view.translateY = clamp(view.translateY, -max.y, max.y);
}

function applyCoursewareView({ notify = true, force = false } = {}) {
  const surface = coursewareSurface();
  if (!surface) return;
  clampCoursewareTranslation();
  const view = state.cwView;
  surface.style.transformOrigin = 'center center';
  surface.style.transform =
    `translate(${view.translateX}px, ${view.translateY}px) scale(${view.scale})`;
  // 显示矩形变化后按新矩形重画笔迹（笔迹坐标以内容显示矩形为基准）
  state.cwBoard?.invalidate();
  coursewareLinkControls?.update();
  updateCoursewareViewportOverlay();
  updateCoursewareStatus();
  if (notify) notifyCoursewareViewport(force);
}

function notifyCoursewareViewport(force = false) {
  const view = state.cwView;
  const base = coursewareBaseSize();
  const stage = coursewareStageSize();
  if (!base.width || !base.height || !stage.width || !stage.height) return;
  const signaling = state.signaling;
  if (!signaling?.isOpen()) return;
  const now = Date.now();
  if (!force && now - view.lastNotifyAt < CW_NOTIFY_INTERVAL_MS) return;
  view.lastNotifyAt = now;
  const max = coursewareMaxTranslation();
  // 滚动进度：0 = 顶部/左侧对齐，1 = 底部/右侧对齐；整页可显示时为 0（顶部对齐）。
  // 用进度而非"视口中心位置"归一化，可消除两端屏幕比例不同造成的错位。
  const progressX = max.x > 0.5 ? (max.x - view.translateX) / (2 * max.x) : 0;
  const progressY =
    max.y > 0.5
      ? (max.y - view.translateY) / (2 * max.y)
      : view.bigScrollActive
        ? view.bigProgressY
        : 0;
  signaling.sendCoursewareImageViewport({
    scale: view.scale,
    centerX: Math.round(progressX * 10000) / 10000,
    centerY: Math.round(progressY * 10000) / 10000,
    rotation: 0, // 课件页方向固定，同安卓硬编码 0
    page: Number(state.courseware?.page) || 0,
    progress: true
  });
}

/** 一次手势内同时完成"围绕焦点缩放"与"平移"，只重绘一次（同安卓 handleTwoFingerGesture） */
function applyCoursewareGesture({ factor = 1, focusX = 0, focusY = 0, dx = 0, dy = 0 }) {
  const view = state.cwView;
  const previous = view.scale;
  const next = clamp(previous * factor, 1, CW_MAX_SCALE);
  if (next !== previous) {
    const ratio = next / previous;
    view.translateX = (view.translateX - focusX) * ratio + focusX;
    view.translateY = (view.translateY - focusY) * ratio + focusY;
    view.scale = next;
  }
  view.translateX += dx;
  view.translateY += dy;
  applyCoursewareView();
}

/** 清空视口状态与残留 transform / 比例（关闭课件、释放本地预览时用） */
function resetCwViewState() {
  viewerCoursewareViewport = null;
  $('cwViewerViewport').hidden = true;
  const view = state.cwView;
  view.scale = 1;
  view.translateX = 0;
  view.translateY = 0;
  view.bigScrollActive = false;
  view.bigProgressY = 0;
  view.lastNotifyAt = 0;
  for (const element of [$('cwPageCanvas'), $('cwPageImage')]) {
    if (!element) continue;
    element.style.removeProperty('transform');
    element.style.removeProperty('aspect-ratio');
    // 宽度可能被 applyCoursewareFit 写成固定像素，一并清掉，恢复 CSS 的 width:100%
    element.style.removeProperty('width');
  }
}

/** 换页 / 打开课件后复位视口（安卓 ZoomableImageView.resetViewport） */
function resetCoursewareViewport({ atBottom = false, notify = true } = {}) {
  const view = state.cwView;
  view.scale = 1;
  view.translateX = 0;
  view.translateY = 0;
  view.bigScrollActive = false;
  view.bigProgressY = 0;
  const base = coursewareBaseSize();
  const stage = coursewareStageSize();
  if (base.height && stage.height) {
    // 宽度充满后页面可能高于舞台：默认从顶部开始显示；
    // 向前翻页（atBottom）时落在上一页底部，继续按"上一页"可向上逐屏回顾。
    const maxY = Math.max(0, (base.height - stage.height) / 2);
    view.translateY = atBottom ? -maxY : maxY;
    if (atBottom && maxY <= 0.5) {
      // iPad 整页可显示：交给"大屏滚动模式"把大屏对齐到上一页底部
      view.bigScrollActive = true;
      view.bigProgressY = 1;
    }
  }
  applyCoursewareView({ notify, force: true });
}

/** 舞台尺寸变化后重新适配（安卓 ZoomableImageView.onSizeChanged） */
function refitCoursewareViewport() {
  // 舞台宽高变了，"整页放下"要收窄多少也跟着变（旋转屏幕/进出横屏都会走到这里）
  applyCoursewareFit();
  const view = state.cwView;
  if (view.scale <= 1.01) {
    const base = coursewareBaseSize();
    const stage = coursewareStageSize();
    if (base.height && stage.height) {
      view.translateX = 0;
      view.translateY = (base.height - stage.height) / 2; // 未放大时回到顶部对齐
    }
  }
  applyCoursewareView({ force: true });
}

/**
 * 「下一屏 / 上一屏」滚动（同安卓 ZoomableImageView.requestScreenStep）
 * @returns true 表示应当真正翻页（已滚到边界、整页一屏能显示完、或处于放大状态）
 */
function requestCoursewareScreenStep(direction) {
  const view = state.cwView;
  const base = coursewareBaseSize();
  const stage = coursewareStageSize();
  if (!base.width || !base.height || !stage.height) return true;

  // 放大状态：直接翻页，缩放由渲染新页时的 resetCoursewareViewport 复位
  if (view.scale > 1.01) return true;

  const displayHeight = base.height * view.scale;
  const viewHeight = stage.height;
  // 1px 容差：applyCoursewareFit 收窄后的课件高度可能因亚像素舍入比舞台高出不到 1px，
  // 那种情况必须当成"整页可显示"，否则一张课件要点两次才翻得过去。
  if (displayHeight <= viewHeight + 1) {
    // iPad 整页可显示：大屏（横屏）往往是长页，改用大屏滚动进度驱动大屏逐屏下滚，
    // 滚到底再翻页，避免 iPad 整页直接翻页导致大屏不滚动。
    return stepCoursewareBigScreen(direction);
  }

  view.bigScrollActive = false;
  const maxY = (displayHeight - viewHeight) / 2;
  const atBottom = view.translateY <= -maxY + 0.5;
  const atTop = view.translateY >= maxY - 0.5;
  if (direction > 0 && atBottom) return true;
  if (direction < 0 && atTop) return true;
  const step = viewHeight * CW_SCREEN_STEP_RATIO;
  if (2 * maxY <= step) return true;

  view.translateY = clamp(
    view.translateY - direction * step,
    -maxY,
    maxY
  );
  applyCoursewareView({ force: true });
  return false;
}

/**
 * 大屏滚动模式：iPad 整页可显示、但按 16:9 估算大屏是长页时，
 * 用 bigProgressY 驱动大屏逐屏滚动，滚到底/顶才返回 true 让 iPad 翻页。
 * 同安卓 ZoomableImageView.stepBigScreen。
 */
function stepCoursewareBigScreen(direction) {
  const view = state.cwView;
  const natural = coursewareNaturalSize();
  if (!natural.width || !natural.height) return true;

  const pageAspectHOverW = natural.height / natural.width;
  const bigScreenAspect = currentViewerCoursewareViewport()?.aspect || BIG_SCREEN_H_OVER_W;
  const bigMaxYRatio = (pageAspectHOverW - bigScreenAspect) / 2;
  if (bigMaxYRatio <= 0) {
    // 大屏也是整页
    view.bigScrollActive = false;
    view.bigProgressY = 0;
    return true;
  }
  if (!view.bigScrollActive) {
    view.bigScrollActive = true;
    view.bigProgressY = 0;
  }
  if (
    (direction > 0 && view.bigProgressY >= 1 - 1e-4) ||
    (direction < 0 && view.bigProgressY <= 1e-4)
  ) {
    // 已到边界：本次才翻页。
    // 此处不能上报视口：当前页尚未换掉，上报会把大屏拉回"本页顶部"，
    // 造成翻页前闪一下本页顶部的画面（安卓在此处同样刻意不上报）。
    view.bigScrollActive = false;
    view.bigProgressY = 0;
    return true;
  }
  const stepRatio = (bigScreenAspect * CW_SCREEN_STEP_RATIO) / (2 * bigMaxYRatio);
  if (stepRatio >= 1) {
    view.bigScrollActive = false;
    view.bigProgressY = 0;
    return true;
  }
  view.bigProgressY = clamp(view.bigProgressY + direction * stepRatio, 0, 1);
  notifyCoursewareViewport(true);
  updateCoursewareStatus();
  return false;
}

function dragCoursewareViewerViewport(distanceY, adoptReportedPosition) {
  const remote = currentViewerCoursewareViewport();
  const view = state.cwView;
  const base = coursewareBaseSize();
  const stage = coursewareStageSize();
  if (!remote || !base.height || base.height * view.scale > stage.height + 1) return false;
  const visibleFraction = remote.bottom - remote.top;
  if (visibleFraction >= 0.999) return false;
  const travel = base.height * view.scale * (1 - visibleFraction);
  if (travel <= 1) return false;
  // Adopt the latest screen position only when a real drag starts, as Android does.
  if (adoptReportedPosition) {
    view.bigProgressY = remote.bottom >= 0.999 ? 1 : remote.top <= 0.001 ? 0 :
      clamp(remote.top / (1 - visibleFraction), 0, 1);
  }
  view.bigScrollActive = true;
  view.bigProgressY = clamp(view.bigProgressY + distanceY / travel, 0, 1);
  notifyCoursewareViewport();
  updateCoursewareStatus();
  return true;
}

/**
 * 课件舞台手势：双指缩放 / 平移、单指平移（放大后）、点动翻页、滑动翻页。
 * 与安卓 ZoomableImageView 的区别：不做双击放大（它和点动翻页争同一个双击判定窗口）。
 */
function bindCoursewareGestures() {
  const stage = coursewareStage();
  if (!stage) return;
  let twoFingerActive = false;
  let lastCenter = null;
  let lastSpan = 0;
  let lastSingle = null;
  let viewerDragStarted = false;
  // 两指手势的模式（见 touchmove）：null = 还没分清 | 'pinch' = 捏合缩放 | 'pan' = 平移 / 滑动
  let pinchMode = null;
  let pinchStartSpan = 0;
  let pinchStartCenter = null;

  const pointsOf = (event) => fingerTouches(event).map(layoutPoint);
  const distOf = (pts) => Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  const centerOf = (pts) => ({ x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 });
  const focusOf = (point) => {
    const rect = layoutRect(stage);
    return {
      x: point.x - (rect.left + rect.width / 2),
      y: point.y - (rect.top + rect.height / 2)
    };
  };

  // ---- 翻页手势：点动 + 滑动 ----
  // 点动：几乎没移动（≤ CW_TAP_MOVE_SLOP_PX）且按得不久（≤ CW_TAP_MAX_DURATION_MS），
  //       左半边上一页、右半边下一页；松手立即生效，不做任何延迟。
  // 滑动：横向位移 ≥ CW_SWIPE_MIN_DISTANCE_PX 且大于纵向 1.5 倍，左滑下一页、右滑上一页。
  // 两者互斥：点动要求"几乎没动"，滑动要求"横向拖了很远"，同一次触摸只会命中一种。
  // 画笔模式单指要留给写字，两种手势都得用双指（非画笔模式一根手指就够，多一根也认）。
  // 启用专用笔后手指不会写字，因此画笔模式下仍允许单指点动左右半边翻页（单指拖动不翻页）。
  let paging = null; // 本次触摸的翻页手势状态
  // centerOf 只处理两指，单指要单独取点（否则单指拖动会抛异常）
  const gesturePoint = (pts) => (pts.length >= 2 ? centerOf(pts) : { x: pts[0].x, y: pts[0].y });
  const beginPaging = (pts) => {
    paging = {
      fingers: pts.length,
      start: gesturePoint(pts),
      startPoints: pts.map((p) => ({ x: p.x, y: p.y })),
      startedAt: Date.now(),
      bestDx: 0,
      bestDy: 0,
      moved: false,
      pinched: false // 这一轮被判定成捏合缩放后就不再翻页
    };
  };
  const trackPaging = (pts) => {
    if (!paging || pts.length === 0) return;
    // 手势中途加/减了手指：既不算点动、也不再按滑动累计位移。否则"抬起两根手指中的一根"
    // 会让剩下那根手指与起始中心的距离突然变得很大，被误判成横滑而翻页。
    if (pts.length !== paging.fingers) {
      paging.moved = true;
      return;
    }
    // 点动的位移要按手指各自算：双指捏合时中心可能几乎不动，但手指一定在动
    for (let i = 0; i < pts.length; i += 1) {
      const from = paging.startPoints[i];
      if (Math.hypot(pts[i].x - from.x, pts[i].y - from.y) > CW_TAP_MOVE_SLOP_PX) {
        paging.moved = true;
      }
    }
    const center = gesturePoint(pts);
    const dx = center.x - paging.start.x;
    const dy = center.y - paging.start.y;
    if (Math.abs(dx) > Math.abs(paging.bestDx)) {
      paging.bestDx = dx;
      paging.bestDy = dy;
    }
  };
  const finishPaging = () => {
    const gesture = paging;
    paging = null;
    if (!gesture) return;
    const isTap = !gesture.moved && Date.now() - gesture.startedAt <= CW_TAP_MAX_DURATION_MS;
    // 画笔模式下单指是写字（会落下一个点），翻页得用双指；
    // 专用笔开启后手指不能写字：单指点按画面左/右半边翻页，拖动仍交给平移 / 缩放。
    if (state.cwBoard?.penMode === true && gesture.fingers < 2 && !(stylusOnly() && isTap)) return;
    // 这一轮被判定成捏合缩放：只缩放，不翻页
    if (gesture.pinched) return;

    // 一、点动翻页：抬手立即翻（要等双击判定窗口的话，每次翻页都会慢半拍）
    if (isTap) {
      const rect = layoutRect(stage);
      const previous = gesture.start.x < rect.left + rect.width / 2;
      navigateCourseware(previous ? -1 : 1);
      return;
    }

    // 二、滑动翻页（放大后横向拖动是平移，不翻页）
    if (state.cwView.scale > 1.01) return;
    if (Math.abs(gesture.bestDx) < CW_SWIPE_MIN_DISTANCE_PX) return;
    if (Math.abs(gesture.bestDx) <= Math.abs(gesture.bestDy) * CW_SWIPE_AXIS_RATIO) return;
    navigateCourseware(gesture.bestDx < 0 ? 1 : -1);
  };

  stage.addEventListener('touchstart', (event) => {
    if (!coursewarePreviewReady()) return;
    // 手写笔正在写：掌托 / 手指不参与翻页和缩放
    if (stylusBusy()) { lastSingle = null; return; }
    const pts = pointsOf(event);
    state.cwGestureActive=pts.length>0;
    if(!pts.length)return;
    beginPaging(pts);
    viewerDragStarted = false;
    if (pts.length >= 2) {
      // 第二根手指落下：先结束当前笔画，再进入双指缩放 / 平移（与安卓一致）
      state.cwBoard?.endActiveStroke(true);
      twoFingerActive = true;
      lastSpan = distOf(pts);
      lastCenter = centerOf(pts);
      lastSingle = null;
      // 重新判定这一轮两指手势是"捏合缩放"还是"平移 / 滑动"
      pinchMode = null;
      pinchStartSpan = lastSpan;
      pinchStartCenter = lastCenter;
    } else if (pts.length === 1) {
      lastSingle = { x: pts[0].x, y: pts[0].y };
      lastCenter = null;
      lastSpan = 0;
    }
  }, { passive: true });

  stage.addEventListener('touchmove', (event) => {
    if (!coursewarePreviewReady()) return;
    if (stylusBusy()) { lastSingle=null;lastCenter=null;lastSpan=0;twoFingerActive=false;paging=null;return; }
    const pts = pointsOf(event);
    trackPaging(pts);
    if (pts.length >= 2 && twoFingerActive) {
      const center = centerOf(pts);
      const span = distOf(pts);
      const focus = focusOf(center);
      // 两指手势先分清是捏合还是平移：定下来之后这一轮就不再改（平移永远生效，只有缩放被锁）
      if (!pinchMode) {
        if (Math.abs(span - pinchStartSpan) >= CW_PINCH_SLOP_PX) pinchMode = 'pinch';
        else if (
          Math.hypot(center.x - pinchStartCenter.x, center.y - pinchStartCenter.y) >= CW_PAN_SLOP_PX
        ) {
          pinchMode = 'pan';
        }
        // 认定是捏合的这一轮不翻页（否则"捏合一下又翻页"）
        if (pinchMode === 'pinch' && paging) paging.pinched = true;
      }
      applyCoursewareGesture({
        factor: pinchMode === 'pinch' && lastSpan > 0 && span > 0 ? span / lastSpan : 1,
        focusX: focus.x,
        focusY: focus.y,
        dx: lastCenter ? center.x - lastCenter.x : 0,
        dy: lastCenter ? center.y - lastCenter.y : 0
      });
      lastCenter = center;
      lastSpan = span;
      lastSingle = null;
      event.preventDefault();
      return;
    }
    // 画笔模式：单指留给绘制，缩放 / 平移靠双指（不必来回切模式）
    if (state.cwBoard?.penMode && !stylusOnly()) return;
    if (pts.length === 1 && lastSingle) {
      if (paging && !paging.moved) return;
      const dy = pts[0].y - lastSingle.y;
      if (dragCoursewareViewerViewport(-dy, !viewerDragStarted)) viewerDragStarted = true;
      else applyCoursewareGesture({ dx: pts[0].x - lastSingle.x, dy });
      lastSingle = { x: pts[0].x, y: pts[0].y };
      event.preventDefault();
    }
  }, { passive: false });

  const release = (event, cancelled = false) => {
    const remaining = pointsOf(event);
    state.cwGestureActive=remaining.length>0;
    twoFingerActive = false;
    lastSpan = 0;
    lastCenter = null;
    lastSingle = remaining.length === 1 ? { x: remaining[0].x, y: remaining[0].y } : null;
    if (remaining.length === 0) {
      notifyCoursewareViewport(true);
      // 手指全部抬起后再判断点动 / 滑动翻页（被系统打断的 touchcancel 不算）
      if (cancelled) paging = null;
      else finishPaging();
    }
  };
  stage.addEventListener('touchend', (event) => release(event), { passive: true });
  stage.addEventListener('touchcancel', (event) => release(event, true), { passive: true });

  // 桌面 / 触控板调试用：滚轮缩放
  stage.addEventListener('wheel', (event) => {
    if (!coursewarePreviewReady()) return;
    const rect = layoutRect(stage);
    applyCoursewareGesture({
      factor: event.deltaY < 0 ? 1.08 : 1 / 1.08,
      focusX: layoutPoint(event).x - (rect.left + rect.width / 2),
      focusY: layoutPoint(event).y - (rect.top + rect.height / 2)
    });
    notifyCoursewareViewport(true);
    event.preventDefault();
  }, { passive: false });
}

// ---------------------------------------------------------------- 课件

function showCoursewareSource() {
  state.screen = 'CoursewareSource';
  showView('CoursewareSource');
}

let coursewareManageMode = false;
let coursewareListRequest = 0;
// 课件管理页独立选择“查看哪个班的进度”，不影响正在上课的班级。
let manageClasses = [];
let manageClassesLoaded = false;
let manageClassId = '';
let manageClassesRequest = 0;

function resetManageClasses() {
  manageClasses = [];
  manageClassesLoaded = false;
  manageClassId = '';
  manageClassesRequest += 1;
}

function renderManageClassOptions() {
  const select = $('cwManageClass');
  if (!select) return;
  select.replaceChildren(new Option('不选择班级（通用进度）', ''),
    ...manageClasses.map(item => new Option(`${item.name}（${(item.students || []).length} 人）`, item.id)));
  select.value = manageClassId;
}

async function ensureManageClasses() {
  if (manageClassesLoaded) return manageClasses;
  if (!state.token) {
    manageClassesLoaded = true;
    manageClasses = [];
    renderManageClassOptions();
    return manageClasses;
  }
  const requestId = ++manageClassesRequest;
  const response = await fetch(`${state.apiBase}/classes`, {
    headers: { Authorization: `Bearer ${state.token}` },
    cache: 'no-store'
  });
  if (!response.ok) {
    throw new Error(response.status === 401 ? '登录已过期，请重新登录' : '班级加载失败，请重试');
  }
  const data = await response.json();
  if (requestId !== manageClassesRequest) return manageClasses;
  manageClasses = Array.isArray(data.items) ? data.items : [];
  manageClassesLoaded = true;
  if (manageClassId && !manageClasses.some(item => item.id === manageClassId)) manageClassId = '';
  renderManageClassOptions();
  return manageClasses;
}

// ---------------------------------------------------------------- 从晨计生成课件
// 手机/平板直接向晨计平台取考试、班级、试题与作答分布，后端只负责渲染 PDF 课件。
const chenji = {
  open: false,
  generating: false,
  controller: null,
  requestId: 0,
  session: null,
  exams: [],
  exam: null,
  subjects: [],
  subject: null,
  classes: [],
  classItem: null,
  version: '',
  previousFocus: null,
  account: '',
  needsCredentials: false,
  loginBusy: false
};

function setChenjiStatus(text, { error = false } = {}) {
  const status = $('chenjiStatus');
  if (!status) return;
  status.textContent = text || '';
  status.classList.toggle('is-error', Boolean(error));
}

function setChenjiOptions(select, options, placeholder) {
  const fragment = document.createDocumentFragment();
  if (placeholder !== undefined) fragment.appendChild(new Option(placeholder, ''));
  for (const item of options) fragment.appendChild(new Option(item.label, item.value));
  select.replaceChildren(fragment);
}

function beginChenjiRequest() {
  chenji.controller?.abort();
  chenji.controller = new AbortController();
  chenji.requestId += 1;
  return { signal: chenji.controller.signal, id: chenji.requestId };
}

function resetChenjiSelections() {
  chenji.session = null;
  chenji.exams = [];
  chenji.exam = null;
  chenji.subjects = [];
  chenji.subject = null;
  chenji.classes = [];
  chenji.classItem = null;
  chenji.version = '';
  chenji.generating = false;
  chenji.account = '';
  chenji.needsCredentials = false;
  chenji.loginBusy = false;
  $('chenjiCredentials').hidden = true;
  $('chenjiChangeAccount').hidden = true;
  $('chenjiAccount').value = '';
  $('chenjiAccount').disabled = false;
  $('chenjiPassword').value = '';
  $('chenjiPassword').disabled = false;
  $('chenjiLogin').disabled = false;
  $('chenjiLogin').textContent = '登录晨计';
  $('chenjiExam').disabled = true;
  $('chenjiExam').replaceChildren(new Option('加载中…', ''));
  $('chenjiSubjectField').hidden = true;
  $('chenjiSubject').disabled = true;
  $('chenjiSubject').replaceChildren();
  $('chenjiClass').disabled = true;
  $('chenjiClass').replaceChildren(new Option('请先选择考试', ''));
  $('chenjiGenerate').disabled = true;
  $('chenjiGenerate').textContent = '一键生成课件';
  $('chenjiHint').textContent = '课件包含每道试题、参考答案，以及该班级学生在各选项上的正确率统计。';
}

function showChenjiCredentials({ account = '', message = '' } = {}) {
  chenji.needsCredentials = true;
  chenji.loginBusy = false;
  $('chenjiCredentials').hidden = false;
  $('chenjiChangeAccount').hidden = true;
  $('chenjiExam').disabled = true;
  $('chenjiExam').replaceChildren(new Option('请先登录晨计', ''));
  $('chenjiSubjectField').hidden = true;
  $('chenjiSubject').disabled = true;
  $('chenjiSubject').replaceChildren();
  $('chenjiClass').disabled = true;
  $('chenjiClass').replaceChildren(new Option('请先登录晨计并选择考试', ''));
  $('chenjiGenerate').disabled = true;
  $('chenjiAccount').disabled = false;
  $('chenjiPassword').disabled = false;
  $('chenjiLogin').disabled = false;
  $('chenjiLogin').textContent = '登录晨计';
  if (account) $('chenjiAccount').value = account;
  $('chenjiPassword').value = '';
  const shownMessage = message || '首次使用请输入你的晨计账号和密码';
  setChenjiStatus(shownMessage, { error: /失败|错误|无效|失效/.test(shownMessage) });
  const focusTarget = $('chenjiAccount').value.trim() ? $('chenjiPassword') : $('chenjiAccount');
  setTimeout(() => { if (chenji.open && !$('chenjiCredentials').hidden) focusTarget.focus(); }, 0);
}

function hideChenjiCredentials() {
  chenji.needsCredentials = false;
  $('chenjiCredentials').hidden = true;
  $('chenjiPassword').value = '';
}

function handleChenjiChangeAccount() {
  if (chenji.loginBusy || chenji.generating) return;
  chenji.controller?.abort();
  chenji.requestId += 1;
  chenji.session = null;
  chenji.exams = [];
  chenji.exam = null;
  chenji.subjects = [];
  chenji.subject = null;
  chenji.classes = [];
  chenji.classItem = null;
  chenji.version = '';
  showChenjiCredentials({ account: chenji.account, message: '请输入要更换的晨计账号和密码' });
}

function handleChenjiLogin() {
  if (chenji.loginBusy || chenji.generating || !chenji.open) return;
  const account = $('chenjiAccount').value.trim();
  const password = $('chenjiPassword').value;
  if (!account || !password) {
    setChenjiStatus('请输入完整的晨计账号和密码', { error: true });
    (account ? $('chenjiPassword') : $('chenjiAccount')).focus();
    return;
  }
  void startChenjiExamLoad({ account, password });
}

function closeChenjiDialog() {
  if (!chenji.open) return;
  chenji.open = false;
  chenji.requestId += 1;
  chenji.controller?.abort();
  chenji.controller = null;
  chenji.generating = false;
  $('chenjiPassword').value = '';
  $('chenjiDialog').hidden = true;
  chenji.previousFocus?.focus?.();
}

function openChenjiDialog() {
  if (!state.token) {
    toast('请先登录后再生成课件', { warn: true });
    return;
  }
  if (!state.coursewareClient) return;
  chenji.open = true;
  chenji.previousFocus = document.activeElement;
  resetChenjiSelections();
  setChenjiStatus('正在确认晨计登录状态…');
  $('chenjiDialog').hidden = false;
  $('chenjiClose').focus();
  void startChenjiExamLoad();
}

async function startChenjiExamLoad({ account, password } = {}) {
  const submitted = account !== undefined || password !== undefined;
  const token = state.token;
  const apiBase = state.apiBase;
  const { signal, id } = beginChenjiRequest();
  if (submitted) {
    chenji.loginBusy = true;
    $('chenjiAccount').disabled = true;
    $('chenjiPassword').disabled = true;
    $('chenjiLogin').disabled = true;
    $('chenjiLogin').textContent = '正在登录…';
    setChenjiStatus('正在登录晨计并获取考试列表…');
  } else {
    setChenjiStatus('正在确认晨计登录状态并获取考试列表…');
  }
  try {
    const data = await loadChenjiExams({ apiBase, token, signal, account, password });
    if (id !== chenji.requestId || !chenji.open) return;
    chenji.session = data.session;
    chenji.exams = data.exams;
    chenji.account = String(data.session.account || account || chenji.account || '');
    hideChenjiCredentials();
    $('chenjiChangeAccount').hidden = false;
    setChenjiOptions($('chenjiExam'), chenji.exams.map(exam => ({ value: exam.id, label: exam.name })), '请选择考试');
    $('chenjiExam').disabled = chenji.exams.length === 0;
    if (!chenji.exams.length) {
      setChenjiStatus('暂无可用考试：晨计未找到已发布学情的任教学科考试', { error: true });
      return;
    }
    setChenjiStatus(`已获取 ${chenji.exams.length} 场考试，请选择考试`);
  } catch (error) {
    if (id !== chenji.requestId || !chenji.open || error?.name === 'AbortError') return;
    if (error?.needsCredentials) {
      showChenjiCredentials({
        account: error.account || chenji.account || $('chenjiAccount').value.trim(),
        message: error.message || '首次使用请输入你的晨计账号和密码'
      });
      return;
    }
    if (submitted) {
      showChenjiCredentials({
        account: $('chenjiAccount').value.trim() || account || '',
        message: `登录失败：${error.message || '请检查晨计账号和密码'}`
      });
    } else {
      setChenjiStatus(`加载考试失败：${error.message || '未知错误'}`, { error: true });
    }
  } finally {
    if (id === chenji.requestId) {
      chenji.loginBusy = false;
      $('chenjiLogin').textContent = '登录晨计';
      if (chenji.needsCredentials) {
        $('chenjiAccount').disabled = false;
        $('chenjiPassword').disabled = false;
        $('chenjiLogin').disabled = false;
      }
    }
  }
}

async function handleChenjiExamChange() {
  if (!chenji.open || chenji.generating) return;
  const exam = chenji.exams.find(item => item.id === $('chenjiExam').value) || null;
  chenji.exam = exam;
  chenji.subjects = [];
  chenji.subject = null;
  chenji.classes = [];
  chenji.classItem = null;
  chenji.version = '';
  $('chenjiSubjectField').hidden = true;
  $('chenjiSubject').disabled = true;
  $('chenjiSubject').replaceChildren();
  $('chenjiClass').disabled = true;
  $('chenjiClass').replaceChildren(new Option(exam ? '加载中…' : '请先选择考试', ''));
  $('chenjiGenerate').disabled = true;
  if (!exam) {
    setChenjiStatus('请选择考试');
    return;
  }
  const { signal, id } = beginChenjiRequest();
  setChenjiStatus(`正在获取「${exam.name}」的班级信息…`);
  try {
    const info = await loadChenjiClasses({ session: chenji.session, exam, signal });
    if (id !== chenji.requestId || !chenji.open) return;
    chenji.version = info.version;
    chenji.subjects = info.subjects;
    chenji.subject = info.subjects[0] || null;
    setChenjiOptions($('chenjiSubject'), info.subjects.map(subject => ({ value: subject.id, label: subject.name })));
    if (chenji.subject) $('chenjiSubject').value = chenji.subject.id;
    const multipleSubjects = info.subjects.length > 1;
    $('chenjiSubjectField').hidden = !multipleSubjects;
    $('chenjiSubject').disabled = !multipleSubjects;
    populateChenjiClasses();
    setChenjiStatus(`已选择「${exam.name}」${chenji.subject?.name ? ` · ${chenji.subject.name}` : ''}，请选择班级`);
  } catch (error) {
    if (id !== chenji.requestId || !chenji.open || error?.name === 'AbortError') return;
    $('chenjiClass').replaceChildren(new Option('班级加载失败', ''));
    setChenjiStatus(`加载班级失败：${error.message || '未知错误'}`, { error: true });
  }
}

function populateChenjiClasses() {
  const select = $('chenjiClass');
  chenji.classes = Array.isArray(chenji.subject?.classes) ? chenji.subject.classes : [];
  chenji.classItem = null;
  if (!chenji.classes.length) {
    select.disabled = true;
    select.replaceChildren(new Option('该科目暂无已上传成绩的班级', ''));
  } else {
    setChenjiOptions(select, chenji.classes.map(item => ({
      value: item.id,
      label: `${item.name}（已上传 ${item.uploaded}${item.total ? `/${item.total}` : ''} 人）`
    })), '请选择班级');
    select.disabled = false;
    select.value = '';
  }
  $('chenjiGenerate').disabled = true;
}

function handleChenjiSubjectChange() {
  if (!chenji.open || chenji.generating) return;
  chenji.subject = chenji.subjects.find(item => item.id === $('chenjiSubject').value) || null;
  populateChenjiClasses();
  if (chenji.exam) {
    setChenjiStatus(`已选择「${chenji.exam.name}」${chenji.subject?.name ? ` · ${chenji.subject.name}` : ''}，请选择班级`);
  }
}

function handleChenjiClassChange() {
  if (!chenji.open || chenji.generating) return;
  chenji.classItem = chenji.classes.find(item => item.id === $('chenjiClass').value) || null;
  const ready = Boolean(chenji.classItem && chenji.exam && chenji.subject);
  $('chenjiGenerate').disabled = !ready;
  if (ready) {
    setChenjiStatus(`将从晨计获取「${chenji.exam.name}」 · ${chenji.subject.name} · ${chenji.classItem.name} 的试题与班级作答统计，并生成逐题讲解课件`);
  } else if (chenji.exam && chenji.subject) {
    setChenjiStatus(`已选择「${chenji.exam.name}」${chenji.subject.name ? ` · ${chenji.subject.name}` : ''}，请选择班级`);
  }
}

async function generateChenjiCoursewareFromDialog() {
  if (!chenji.open || chenji.generating) return;
  const { session, exam, subject, classItem } = chenji;
  if (!session || !exam || !subject || !classItem) {
    toast('请先选择考试和班级', { warn: true });
    return;
  }
  const token = state.token;
  const apiBase = state.apiBase;
  const { signal, id } = beginChenjiRequest();
  chenji.generating = true;
  $('chenjiExam').disabled = true;
  $('chenjiSubject').disabled = true;
  $('chenjiClass').disabled = true;
  $('chenjiGenerate').disabled = true;
  $('chenjiGenerate').textContent = '正在生成…';
  $('chenjiHint').textContent = '正在获取试题、答案和班级作答统计，并在后端生成 PDF 课件，请稍候…';
  setChenjiStatus(`正在获取「${exam.name}」 · ${subject.name} · ${classItem.name} 的试题与班级作答统计…`);
  try {
    const result = await buildChenjiCourseware({
      apiBase,
      token,
      session,
      exam,
      examInfo: { version: chenji.version },
      subject,
      classInfo: classItem,
      signal,
      onProgress: progress => {
        if (id !== chenji.requestId || !chenji.open) return;
        if (progress?.stage === 'images' && progress.total > 0) {
          setChenjiStatus(`正在从设备端下载试题图片（${progress.done}/${progress.total}）…`);
        } else if (progress?.stage === 'render') {
          setChenjiStatus('试题与图片已就绪，正在由本地服务器生成 PDF 课件…');
        }
      }
    });
    if (id !== chenji.requestId || !chenji.open) return;
    chenji.generating = false;
    closeChenjiDialog();
    if (result.imageFailed > 0) {
      toast(`已生成《${result.title}》（${result.imageFailed} 张图片未成功下载）`, { warn: true });
    } else {
      toast(`已生成《${result.title}》`);
    }
    await loadServerCourseware({ forManage: coursewareManageMode, classId: coursewareManageMode ? manageClassId : null });
  } catch (error) {
    if (id !== chenji.requestId || !chenji.open || error?.name === 'AbortError') return;
    chenji.generating = false;
    setChenjiStatus(`生成失败：${error.message || '未知错误'}`, { error: true });
    $('chenjiExam').disabled = false;
    $('chenjiSubject').disabled = chenji.subjects.length <= 1;
    $('chenjiClass').disabled = !chenji.classes.length;
    $('chenjiGenerate').textContent = '一键生成课件';
    $('chenjiGenerate').disabled = !(chenji.classItem && chenji.exam && chenji.subject);
    $('chenjiHint').textContent = '课件包含每道试题、参考答案，以及该班级学生在各选项上的正确率统计。';
    toast(error.message || '生成课件失败', { warn: true });
  }
}

async function loadServerCourseware({ forManage = false, classId = null, preserveScroll = false } = {}) {
  coursewareManageMode = forManage;
  coursewareListState.batchMode = false;
  coursewareListState.selectedIds.clear();
  if (!state.coursewareClient) return;
  const requestId = ++coursewareListRequest;
  const targetScroll = preserveScroll ? Math.max(0, Number(coursewareListState.savedScrollTop) || 0) : 0;
  if (!preserveScroll) coursewareListState.savedScrollTop = 0;
  state.screen = 'CoursewareList';
  showView('CoursewareList');
  // 进入课件列表后静默预热 PDF 引擎，避免点开课件时再花 2~3 秒解析 Worker
  setTimeout(() => warmPdfJs(), 350);
  syncCoursewareBatchUi();
  const manageFilter = $('cwManageClassFilter');
  if (manageFilter) manageFilter.hidden = !forManage;
  const chenjiButton = $('cwChenjiButton');
  if (chenjiButton) chenjiButton.hidden = false;
  if (forManage) {
    try {
      await ensureManageClasses();
      if (requestId !== coursewareListRequest) return;
    } catch (error) {
      if (requestId === coursewareListRequest) toast(error.message || '班级加载失败，仍显示通用进度', { warn: true });
    }
  }
  const requestedClassId = classId !== null ? classId : (forManage ? manageClassId : classroom.currentClassId());
  const requestedClassName = forManage
    ? (manageClasses.find(item => item.id === requestedClassId)?.name || '')
    : classroom.currentClassName();
  if (!preserveScroll || coursewareListState.items.length === 0) {
    $('cwListBody').innerHTML = '<p class="list-empty">正在加载服务器暂存课件...</p>';
  } else {
    renderCoursewareList(coursewareListState.items, forManage, requestedClassName, { restoreScrollTop: targetScroll });
  }

  try {
    const items = await state.coursewareClient.list(requestedClassId);
    if (requestId !== coursewareListRequest || state.screen !== 'CoursewareList') return;
    renderCoursewareList(items, forManage, requestedClassName, { restoreScrollTop: targetScroll });
  } catch (error) {
    if (requestId !== coursewareListRequest || state.screen !== 'CoursewareList') return;
    $('cwListBody').innerHTML = `<p class="list-empty">${error.message || '加载失败'}</p>`;
  }
}

const coursewareListState = {
  items: [],
  forManage: false,
  className: '',
  batchMode: false,
  selectedIds: new Set(),
  batchBusy: false,
  savedScrollTop: 0
};

function syncCoursewareBatchUi() {
  const { items, forManage, batchMode, selectedIds, batchBusy } = coursewareListState;
  const batchBtn = $('cwListBatch');
  const refreshBtn = $('cwListRefresh');
  const normalFooter = $('cwNormalFooter');
  const batchFooter = $('cwBatchFooter');
  const selectAllBtn = $('cwBatchSelectAll');
  const shareBtn = $('cwBatchShare');
  const deleteBtn = $('cwBatchDelete');
  const canBatch = Boolean(forManage && items.length > 0);
  const viewEl = $('viewCoursewareList');
  if (viewEl) viewEl.classList.toggle('is-batch-mode', Boolean(batchMode && canBatch));
  if (batchBtn) {
    batchBtn.hidden = !canBatch;
    batchBtn.textContent = batchMode ? '完成' : '批量操作';
    batchBtn.disabled = batchBusy;
  }
  if (refreshBtn) refreshBtn.hidden = batchMode;
  if (normalFooter) normalFooter.hidden = batchMode;
  if (batchFooter) batchFooter.hidden = !batchMode;
  const validIds = new Set(items.map((it) => it.id));
  for (const id of [...selectedIds]) {
    if (!validIds.has(id)) selectedIds.delete(id);
  }
  const selectedCount = selectedIds.size;
  const shareableCount = items.filter((it) => selectedIds.has(it.id) && !it.linkUrl).length;
  const allSelected = items.length > 0 && selectedCount === items.length;
  if (selectAllBtn) {
    selectAllBtn.textContent = allSelected ? '取消全选' : '全选';
    selectAllBtn.disabled = batchBusy || items.length === 0;
  }
  if (shareBtn) {
    shareBtn.textContent = batchBusy ? '处理中…' : `转发 (${shareableCount})`;
    shareBtn.disabled = batchBusy || shareableCount === 0;
  }
  if (deleteBtn) {
    deleteBtn.textContent = batchBusy ? '处理中…' : `删除 (${selectedCount})`;
    deleteBtn.disabled = batchBusy || selectedCount === 0;
  }
}

function setCoursewareBatchMode(enabled) {
  const scrollTop = $('cwListBody')?.scrollTop || 0;
  const next = Boolean(enabled && coursewareListState.forManage && coursewareListState.items.length > 0);
  coursewareListState.batchMode = next;
  coursewareListState.selectedIds.clear();
  renderCoursewareList(coursewareListState.items, coursewareListState.forManage, coursewareListState.className, { restoreScrollTop: scrollTop });
}

async function batchDeleteSelectedCourseware() {
  if (coursewareListState.batchBusy || !state.coursewareClient) return;
  const ids = [...coursewareListState.selectedIds];
  if (!ids.length) return;
  const tokenSnapshot = state.token;
  const ok = await showAppDialog({
    title: '批量删除课件',
    message: `确定删除已选的 ${ids.length} 份课件？删除后不能恢复。`,
    confirmText: '确认删除',
    cancelText: '取消',
    danger: true
  });
  if (ok !== true || state.token !== tokenSnapshot) return;

  coursewareListState.batchBusy = true;
  syncCoursewareBatchUi();
  const deleteBtn = $('cwBatchDelete');
  const deletedIds = new Set();
  const failures = [];
  try {
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      if (state.token !== tokenSnapshot) break;
      if (deleteBtn) deleteBtn.textContent = `删除中 ${i + 1}/${ids.length}…`;
      try {
        await state.coursewareClient.remove(id);
        deletedIds.add(id);
      } catch (error) {
        failures.push(error?.message || '删除失败');
      }
    }
    if (deletedIds.size > 0) {
      coursewareListState.items = coursewareListState.items.filter((it) => !deletedIds.has(it.id));
      recordListItems = recordListItems.filter((it) => !deletedIds.has(it.id));
      for (const id of deletedIds) {
        coursewareListState.selectedIds.delete(id);
        const mediaIdx = state.media.queue.findIndex((it) => it.id === id);
        if (mediaIdx >= 0) {
          if (mediaIdx === state.media.index) {
            endMediaCastSignals();
            state.media.index = -1;
          } else if (state.media.index > mediaIdx) {
            state.media.index -= 1;
          }
          state.media.queue.splice(mediaIdx, 1);
        }
        if (state.courseware?.id === id) state.courseware = null;
        if (state.lastCourseware?.id === id) state.lastCourseware = null;
      }
    }
    if (!failures.length || coursewareListState.items.length === 0) {
      coursewareListState.batchMode = false;
      coursewareListState.selectedIds.clear();
    }
  } finally {
    coursewareListState.batchBusy = false;
    renderCoursewareList(coursewareListState.items, coursewareListState.forManage, coursewareListState.className);
  }
  if (failures.length && deletedIds.size) {
    toast(`已删除 ${deletedIds.size} 份，${failures.length} 份删除失败（${failures[0]}）`, { warn: true });
  } else if (failures.length) {
    toast(`批量删除失败：${failures[0]}`, { warn: true });
  } else if (deletedIds.size > 0) {
    toast(`已删除 ${deletedIds.size} 份课件`);
  }
}

async function batchShareSelectedCourseware() {
  if (coursewareListState.batchBusy) return;
  const selected = coursewareListState.items.filter((it) => coursewareListState.selectedIds.has(it.id));
  const shareable = selected.filter((it) => !it.linkUrl);
  if (!shareable.length) {
    toast('已选项目中没有可转发的文件（网页链接不支持文件转发）', { warn: true });
    return;
  }
  if (shareable.length === 1) {
    await sharePrepCourseware(shareable[0]);
    return;
  }

  let annotatedMode = false;
  const hasAnnotatable = shareable.some((it) => Number(it.annotatedPages) > 0 || recordCoursewareKind(it) === 'pdf');
  if (hasAnnotatable) {
    const choice = await showAppDialog({
      title: `批量转发 ${shareable.length} 份课件`,
      message: '请选择转发版本：「带批注精简转发」会为含批注的课件合成手写批注与页内插图；「转发原文件」直接发送原始课件。',
      confirmText: '带批注精简转发',
      cancelText: '转发原文件'
    });
    if (choice === null) return;
    annotatedMode = choice === true;
  }

  coursewareListState.batchBusy = true;
  syncCoursewareBatchUi();
  showOverlay(`正在准备转发 (1 / ${shareable.length})…`);
  const files = [];
  const failures = [];
  try {
    for (let i = 0; i < shareable.length; i++) {
      const item = shareable[i];
      setOverlayText(`正在准备转发 (${i + 1} / ${shareable.length})：${item.title || item.fileName || '课件'}`);
      try {
        const useAnnot = annotatedMode && (Number(item.annotatedPages) > 0 || recordCoursewareKind(item) === 'pdf');
        const { file } = await prepareShareCoursewareFile(item, { annotatedMode: useAnnot });
        if (file) files.push(file);
      } catch (error) {
        failures.push(item.title || item.fileName || '课件');
      }
    }
    if (!files.length) {
      hideOverlay();
      toast('未能准备可转发的文件，请重试', { warn: true });
      return;
    }
    if (files.length === 1) {
      hideOverlay();
      await deliverShareFile(files[0], files[0].name);
    } else {
      await deliverShareFiles(files, `MyClass课件(${files.length}份)`);
    }
    if (failures.length) {
      toast(`已准备 ${files.length} 份，另有 ${failures.length} 份失败`, { warn: true });
    }
    setCoursewareBatchMode(false);
  } catch (error) {
    hideOverlay();
    toast(error?.message || '批量转发失败，请重试', { warn: true });
  } finally {
    hideOverlay();
    coursewareListState.batchBusy = false;
    syncCoursewareBatchUi();
  }
}

function sortCoursewareItems(items) {
  return [...items].sort((a, b) => {
    const aPinned = a?.pinned ? String(a.pinnedAt || '') : '';
    const bPinned = b?.pinned ? String(b.pinnedAt || '') : '';
    if (Boolean(aPinned) !== Boolean(bPinned)) return aPinned ? -1 : 1;
    if (aPinned && bPinned && aPinned !== bPinned) return bPinned.localeCompare(aPinned);
    return String(b?.createdAt || '').localeCompare(String(a?.createdAt || ''));
  });
}

/** 统一的长按 / 右键手势绑定：各处课件列表与备课标题共用，弹出转发 / 重命名 / 删除菜单 */
function attachCoursewareLongPress(element, itemOrGetter) {
  let pressTimer = 0;
  let startX = 0;
  let startY = 0;
  let longPressTriggered = false;
  const resolveItem = () => (typeof itemOrGetter === 'function' ? itemOrGetter() : itemOrGetter);
  const cancelPress = () => {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = 0;
    }
  };
  element.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.target?.closest?.('.cw-item-pin')) return;
    const target = resolveItem();
    if (!target?.id) return;
    longPressTriggered = false;
    startX = event.clientX;
    startY = event.clientY;
    cancelPress();
    pressTimer = window.setTimeout(() => {
      pressTimer = 0;
      longPressTriggered = true;
      try { navigator.vibrate?.(18); } catch { /* ignore */ }
      openPrepActionDialog(target);
    }, 450);
  });
  element.addEventListener('pointermove', (event) => {
    if (!pressTimer) return;
    if (Math.hypot(event.clientX - startX, event.clientY - startY) > 10) cancelPress();
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
    element.addEventListener(type, cancelPress);
  }
  element.addEventListener('contextmenu', (event) => {
    if (event.target?.closest?.('.cw-item-pin')) return;
    const target = resolveItem();
    if (!target?.id) return;
    event.preventDefault();
    cancelPress();
    longPressTriggered = true;
    openPrepActionDialog(target);
  });
  return {
    consumeLongPress() {
      if (!longPressTriggered) return false;
      longPressTriggered = false;
      return true;
    }
  };
}

/** 统一的缩略图 + 置顶按钮列：课件列表、手写备课、录制微课共用 */
function buildCoursewareThumbCol(item, thumbnail) {
  const thumbCol = document.createElement('div');
  thumbCol.className = 'cw-item-thumb-col';
  if (thumbnail) thumbCol.appendChild(thumbnail);
  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = `cw-item-pin${item.pinned ? ' is-pinned' : ''}`;
  pinBtn.setAttribute('aria-pressed', String(Boolean(item.pinned)));
  pinBtn.textContent = item.pinned ? '已置顶' : '置顶';
  pinBtn.title = item.pinned ? '取消置顶' : '置顶到列表顶部';
  pinBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    void toggleCoursewarePin(item, pinBtn);
  });
  thumbCol.appendChild(pinBtn);
  return thumbCol;
}

async function toggleCoursewarePin(item, button) {
  if (!state.coursewareClient || !item?.id || button?.disabled) return;
  const nextPinned = !item.pinned;
  if (button) button.disabled = true;
  try {
    const result = await state.coursewareClient.setPinned(item.id, nextPinned);
    const pinned = result?.pinned === true;
    const pinnedAt = result?.pinnedAt || null;
    const patch = (list) => sortCoursewareItems(list.map((it) => (it.id === item.id ? { ...it, pinned, pinnedAt } : it)));
    if (coursewareListState.items.length) coursewareListState.items = patch(coursewareListState.items);
    if (recordListItems.length) recordListItems = patch(recordListItems);
    if (state.screen === 'CoursewareList') {
      renderCoursewareList(coursewareListState.items, coursewareListState.forManage, coursewareListState.className);
      if (pinned) $('cwListBody')?.scrollTo?.({ top: 0, behavior: 'smooth' });
    } else if (state.screen === 'RecordList') {
      renderRecordList(recordListItems, '');
      if (pinned) $('recordListBody')?.scrollTo?.({ top: 0, behavior: 'smooth' });
    }
    toast(pinned ? `已置顶《${item.title || item.fileName || '课件'}》` : '已取消置顶');
  } catch (error) {
    if (button) button.disabled = false;
    toast(error.message || '置顶操作失败', { warn: true });
  }
}

function renderCoursewareList(items, forManage, className = '', { restoreScrollTop = null } = {}) {
  const sorted = sortCoursewareItems(Array.isArray(items) ? items : []);
  coursewareListState.items = sorted;
  coursewareListState.forManage = Boolean(forManage);
  coursewareListState.className = className || '';
  if (!forManage || sorted.length === 0) {
    coursewareListState.batchMode = false;
    coursewareListState.selectedIds.clear();
  }
  const inBatch = Boolean(coursewareListState.batchMode && forManage);
  syncCoursewareBatchUi();

  const body = $('cwListBody');
  coursewareListPreviews?.destroy();
  coursewareListPreviews = new ListPreviews(body, { getSession: () => ({ apiBase: state.apiBase, token: state.token }) });
  body.innerHTML = '';
  const hint = document.createElement('p');
  hint.className = 'list-scope';
  hint.textContent = inBatch
    ? '点击课件即可勾选或取消勾选，支持批量转发或删除'
    : (className
      ? (forManage
        ? `查看班级：${className} · 长按课件可转发、重命名或删除`
        : `当前班级：${className} · 长按课件可转发、重命名或删除`)
      : '长按课件可转发、重命名或删除');
  body.appendChild(hint);

  if (sorted.length === 0) {
    body.insertAdjacentHTML('beforeend', '<p class="list-empty">暂无课件</p>');
    return;
  }

  for (const item of sorted) {
    const isSelected = inBatch && coursewareListState.selectedIds.has(item.id);
    const row = document.createElement('div');
    row.className = `cw-item${item.pinned ? ' is-pinned' : ''}${isSelected ? ' is-batch-selected' : ''}`;

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'cw-item-main';
    main.innerHTML = `
      <span class="cw-item-text">
        <span class="cw-item-title"><span class="cw-item-type"></span><span class="cw-item-name"></span></span>
        <span class="cw-item-meta"></span>
        <span class="cw-item-progress-label"></span>
      </span>
    `;
    const cwTypeText = coursewareFormatLabel(item);
    const cwType = main.querySelector('.cw-item-type');
    cwType.textContent = cwTypeText;
    cwType.className = `cw-item-type ${mediaTypeTone(cwTypeText)}`.trim();

    main.querySelector('.cw-item-name').textContent = item.title || item.fileName || '未命名课件';
    main.querySelector('.cw-item-meta').textContent =
      `${formatBytes(item.size)} · ${formatDate(item.createdAt)}`;
    const thumbnail = coursewareListPreviews.add(item, cwTypeText,
      (inBatch || item.linkUrl || item.kind === 'html')
        ? null
        : () => documentPreview.open(item, { showPrep: forManage && recordableCourseware(item) }));
    if (thumbnail) {
      if (item.linkUrl) thumbnail.classList.add('is-link');
      else if (item.kind === 'html' || /\.html?(\?|$)/i.test(item.url || '')) thumbnail.classList.add('is-html');
    }
    const progress = /\.pdf(?:[?#]|$)/i.test(item.url || '') ? playbackProgress(item) : null;
    if (progress) {
      main.classList.add('has-playback-progress');
      main.style.setProperty('--playback-progress', `${progress.ratio * 100}%`);
      main.querySelector('.cw-item-progress-label').textContent = `上次第 ${progress.page} / ${progress.pageCount} 页 · ${Math.round(progress.ratio * 100)}%`;
    } else main.querySelector('.cw-item-progress-label').hidden = true;

    if (inBatch) {
      row.classList.add('is-batch-item');
      const checkWrap = document.createElement('label');
      checkWrap.className = 'cw-item-check';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = isSelected;
      checkbox.setAttribute('aria-label', `选择 ${item.title || item.fileName || '课件'}`);
      const checkBoxVisual = document.createElement('span');
      checkBoxVisual.className = 'cw-item-check-box';
      checkBoxVisual.setAttribute('aria-hidden', 'true');
      checkBoxVisual.textContent = isSelected ? '✓' : '';
      checkWrap.append(checkbox, checkBoxVisual);
      const toggleItem = (checked) => {
        if (coursewareListState.batchBusy) return;
        if (checked) coursewareListState.selectedIds.add(item.id);
        else coursewareListState.selectedIds.delete(item.id);
        checkbox.checked = checked;
        checkBoxVisual.textContent = checked ? '✓' : '';
        row.classList.toggle('is-batch-selected', checked);
        syncCoursewareBatchUi();
      };
      checkbox.addEventListener('change', () => toggleItem(checkbox.checked));
      row.addEventListener('click', (event) => {
        if (event.target?.closest?.('.cw-item-check')) return;
        toggleItem(!checkbox.checked);
      });
      row.appendChild(checkWrap);
      row.appendChild(thumbnail);
      row.appendChild(main);
    } else {
      const press = attachCoursewareLongPress(row, item);
      main.addEventListener('click', () => {
        if (press.consumeLongPress()) return;
        coursewareListState.savedScrollTop = $('cwListBody')?.scrollTop || 0;
        if (forManage) {
          documentPreview.open(item, { showPrep: recordableCourseware(item) });
          return;
        }
        openCourseware(item);
      });
      row.appendChild(buildCoursewareThumbCol(item, thumbnail));
      row.appendChild(main);
    }
    body.appendChild(row);
  }

  if (restoreScrollTop !== null && restoreScrollTop > 0) {
    const applyScroll = () => { body.scrollTop = restoreScrollTop; };
    applyScroll();
    requestAnimationFrame(applyScroll);
  }
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function coursewareDownloadName(item, source) {
  const extensionPart = String(source).split('?')[0].split('#')[0].split('.').pop();
  const extension = extensionPart && /^[A-Za-z0-9]{1,6}$/.test(extensionPart) ? extensionPart : '';
  const base = (String(item.title || item.fileName || '课件')
    .replace(/[\\/:*?"<>|\r\n]/g, '_')
    .trim()
    .replace(/\.+$/, '')
    .slice(0, 80)) || '课件';
  if (extension && !base.toLowerCase().endsWith(`.${extension.toLowerCase()}`)) {
    return `${base}.${extension}`;
  }
  return base;
}

function pickCoursewareFile() {
  const input = $('viewCoursewareSource').hidden ? $('cwListFileInput') : $('cwFileInput');
  input.value = '';
  input.click();
}

function isPdfPasswordError(error) {
  return Boolean(error && (error.needsPassword || error.code === 'PDF_PASSWORD_REQUIRED' || error.code === 'PDF_PASSWORD_INCORRECT'));
}

async function promptPdfUploadPassword(file, error) {
  const wrong = error?.code === 'PDF_PASSWORD_INCORRECT';
  return showPasswordDialog({
    title: '该 PDF 已加密',
    message: `「${file?.name || 'PDF 文件'}」受密码保护，请输入打开密码。服务器解密后保存，后续大屏与平板均可直接打开播放。`,
    placeholder: '请输入 PDF 打开密码',
    errorText: wrong ? (error?.message || 'PDF 密码错误，请重新输入') : '',
    confirmText: '解锁并上传',
    cancelText: '取消'
  });
}

async function uploadCourseware(file, pdfPassword = '') {
  if (!file) return;
  const controller = new AbortController();
  state.uploadAbort = controller;
  showOverlay(`${pdfPassword ? '正在解密并上传' : '正在上传'}：${file.name}`, {
    progress: true,
    onCancel: () => controller.abort()
  });

  try {
    const result = await state.coursewareClient.upload(
      file,
      (ratio) => {
        setOverlayProgress(ratio);
        if (ratio >= 1) setOverlayCancelVisible(false);
        const type = mediaKind(file.name, file.type);
        const isZip = /\.zip$/i.test(file.name || '');
        setOverlayText(ratio >= 1
          ? `已上传：${file.name}\n${pdfPassword ? '服务器正在解密并处理 PDF…' : (isZip ? '服务器正在解压并批量导入课件…' : (type === 'video' ? '服务器正在转码压缩视频（最高 1080p）…' : '服务器正在处理…'))}`
          : `${pdfPassword ? '正在解密并上传' : '正在上传'}：${file.name}\n${Math.round(ratio * 100)}%（${formatBytes(file.size)}）`);
      },
      controller.signal,
      '',
      { pdfPassword }
    );
    setOverlayCancelVisible(false);
    setOverlayText('上传完成');
    setOverlayProgress(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    hideOverlay();
    if (result?.batch && Number(result.importedCount) > 0) {
      const notes = [];
      if (Number(result.skippedCount) > 0) notes.push(`跳过 ${result.skippedCount} 个非课件`);
      if (Number(result.failedCount) > 0) notes.push(`${result.failedCount} 份失败`);
      toast(`已从压缩包批量导入 ${result.importedCount} 份课件${notes.length ? `（${notes.join('，')}）` : ''}`, {
        warn: Number(result.failedCount) > 0,
        duration: 4000
      });
      await loadServerCourseware({ forManage: coursewareManageMode });
      return;
    }
    toast('课件已上传');

    // 从备课的课件管理上传：留在管理列表并刷新，不把未上课的老师带去播放页。
    if (coursewareManageMode && state.screen === 'CoursewareList') {
      await loadServerCourseware({ forManage: true });
      return;
    }
    if (state.joined) {
      openCourseware({ id: result.id, url: result.url, title: result.title || file.name });
    } else {
      toast('请先连接教室端再打开课件', { warn: true });
      showCoursewareSource();
    }
  } catch (error) {
    hideOverlay();
    state.uploadAbort = null;
    if (isPdfPasswordError(error)) {
      const entered = await promptPdfUploadPassword(file, error);
      if (entered !== null) {
        return uploadCourseware(file, entered);
      }
      toast('已取消上传加密 PDF');
      return;
    }
    if (error.message !== '__ABORTED__') {
      toast(error.message || '课件上传失败', { warn: true, duration: 3500 });
    }
  } finally {
    state.uploadAbort = null;
  }
}

// ---------------------------------------------------------------- 网页课件（HTML）
// 大屏以沙箱 iframe 显示老师上传的 HTML；手机只发控制消息，不执行网页脚本。
let htmlCoursewareBar = null;

function ensureHtmlCoursewareBar() {
  if (htmlCoursewareBar) return htmlCoursewareBar;
  const bar = document.createElement('div');
  bar.hidden = true;
  bar.style.cssText = 'position:fixed;left:10px;right:10px;bottom:calc(env(safe-area-inset-bottom) + 10px);' +
    'z-index:1400;display:flex;align-items:center;gap:6px;padding:8px 10px;border-radius:12px;' +
    'background:rgba(15,23,42,.95);color:#fff;box-shadow:0 10px 30px #0008;font-size:14px';
  const title = document.createElement('span');
  title.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
  const action = (text, handler) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.style.cssText = 'flex:0 0 auto;padding:6px 10px;border-radius:8px;border:1px solid #64748b;' +
      'background:#1e293b;color:#fff;font:inherit;cursor:pointer';
    button.addEventListener('click', handler);
    return button;
  };
  bar.append(title,
    action('刷新', () => state.signaling?.send({ type: 'courseware.html.reload' })),
    action('新窗口', () => state.signaling?.send({ type: 'courseware.html.window' })),
    action('关闭', () => closeHtmlCoursewareScreen()));
  $('displayContent').appendChild(bar);
  htmlCoursewareBar = { bar, title };
  return htmlCoursewareBar;
}

function openHtmlCourseware(item) {
  const url = item.htmlUrl || item.url;
  if (!url) {
    toast('网页课件地址无效', { warn: true });
    return;
  }
  const title = item.title || item.fileName || '网页课件';
  if (state.signaling?.send({ type: 'courseware.open', kind: 'html', url, title }) !== true) {
    toast('请先连接教室端', { warn: true });
    return;
  }
  const view = ensureHtmlCoursewareBar();
  view.title.textContent = title;
  view.bar.hidden = false;
  // 工具条是行内 display:flex，hidden 属性会被行内样式覆盖，必须显式切换 display
  view.bar.style.display = 'flex';
  toast('网页课件已在大屏打开');
}

function closeHtmlCoursewareScreen(notify = true) {
  if (htmlCoursewareBar) {
    htmlCoursewareBar.bar.hidden = true;
    htmlCoursewareBar.bar.style.display = 'none';
  }
  if (notify) state.signaling?.send({ type: 'courseware.close' });
}

async function openCourseware(item, { skipResumePrompt = false, forceStartPage = null } = {}) {
  if (!state.joined) {
    toast('请先连接教室端', { warn: true });
    return;
  }
  if (state.screen === 'CoursewareList') {
    coursewareListState.savedScrollTop = $('cwListBody')?.scrollTop || 0;
  }
  if (item.kind === 'html' || /\.html?(\?|$)/i.test(item.url || '')) {
    openHtmlCourseware(item);
    return;
  }
  if (mediaKindOf(item.url || item.originalUrl) === 'video') {
    openCoursewareVideo(item);
    return;
  }

  const saved = Number(item.playbackProgress?.page) || 1;
  const savedClass = classroom.currentClassName();
  const savedScope = savedClass ? `（${savedClass}）` : '';
  let startPage = 1;
  if (skipResumePrompt && Number(forceStartPage) >= 1) {
    startPage = Math.max(1, Math.floor(Number(forceStartPage)));
  } else if (saved > 1) {
    const token = state.token, signaling = state.signaling, room = state.roomCode;
    const choice = await showAppDialog({ title: '继续上次播放？', message: `上次播放到第 ${saved} 页${savedScope}。`, confirmText: '继续播放', cancelText: '从第一页开始' });
    if (choice === null || !state.joined || state.token !== token || state.signaling !== signaling || state.roomCode !== room || classroom.currentClassName() !== savedClass) return;
    if (choice) startPage = saved;
  }
  // 改播课件时清掉图片视频队列，避免投屏界面残留切换按钮
  resetMediaCastState();
  stopLive({ notify: false });
  state.signaling?.sendStop();

  state.courseware = {
    id: item.id || null,
    url: item.url,
    title: item.title || item.fileName || '课件',
    page: startPage,
    pageCount: Number(item.pageCount) || Number(item.playbackProgress?.pageCount) || 1,
    screen: 1,
    screenCount: 1,
    fitMode: 'fit-page',
    linkUrl: item.linkUrl || null
  };
  state.coursewareSuspended = false;
  // 记住入口：从「服务器课件列表」点进来的，结束播放后回到列表；其余回主菜单
  state.coursewareOrigin = state.screen === 'CoursewareList' ? 'CoursewareList' : 'Menu';

  state.signaling?.sendCoursewareOpen({
    url: state.courseware.url,
    title: state.courseware.title,
    page: startPage,
    screen: 1,
    linkUrl: state.courseware.linkUrl,
    fitMode: 'fit-width'
  });

  state.screen = 'CoursewarePlay';
  showView('CoursewarePlay');
  updateCoursewareStatus();
  // 本地渲染课件页面，供 iPad 上直接标注（失败不影响大屏播放）
  prepareCoursewarePreview().catch(() => {});
  toast(state.courseware.linkUrl ? '链接课件已推送到大屏' : '课件已打开');
}

/** 视频类课件直接进入带播放/暂停/进度条/音量的视频遥控页，结束后按原入口返回 */
function openCoursewareVideo(item) {
  const origin = state.screen === 'CoursewareList' ? 'CoursewareList' : 'Menu';
  clearCourseware();
  resetMediaCastState();
  state.media.origin = origin;
  state.media.queue = [{
    file: null,
    name: item.title || item.fileName || '视频课件',
    kind: 'video',
    status: 'ready',
    url: item.url,
    originalUrl: item.originalUrl || '',
    fileName: item.fileName || '',
    title: item.title || item.fileName || '视频课件',
    id: item.id || null,
    rotation: 0,
    scale: 1,
    panX: 0,
    panY: 0
  }];
  state.media.index = 0;
  state.media.serverList = false;
  switchToReadyMediaItem(0);
  toast('视频课件已打开，可在下方控制播放');
}

// ------------------------------------------------- 录制微课
// 与安卓端同口径：从功能菜单进入 → 选课件（列表首位固定「白板」）→ 全屏边讲边写。
// 成片不是录屏：把「课件页 + 笔迹层」逐帧重画到合成画布，再和麦克风一起交给系统
// MediaRecorder 编码（见 microLesson.js）。所以工具栏、系统弹窗都不会进画面。

const RECORD_FPS = MICRO_LESSON_FPS;
const RECORD_IMAGE_PATTERN = /\.(jpe?g|png|gif|webp|bmp)(\?|$)/i;

/** 最近一次拉到的课件列表：图片模式要按列表顺序把整组图片串成"页" */
let recordListItems = [];
/** 录制微课从哪进入：备课（没有课堂）或功能菜单（已连接课堂） */
let recordReturnTab = 'menu';

const recordSession = {
  active: false,
  // record（录制微课）| annotate（手写备课）
  mode: 'record',
  item: null,
  // whiteboard | pdf | image
  kind: 'whiteboard',
  pdf: null,
  pdfCache: new Map(),
  pdfPrefetchGen: 0,
  pdfPrefetchTask: null,
  pdfPrefetchTimer: 0,
  page: 1,
  pageCount: 1,
  imageIds: [],
  imageUrls: [],
  imageTitles: [],
  loadedImagePages: new Set(),
  images: new Map(),
  // 每张图片各自的旋转角度（学生发来的照片经常有横躺的）
  rotate: new Map(),
  strokes: new Map(),
  pageImages: new Map(),
  pageVideos: [],
  videoConversion: null,
  board: null,
  recorder: null,
  compose: null,
  composeCtx: null,
  savedFile: null,
  rendering: false,
  busy: false,
  // 手写备课持久化状态
  annotateSessionId: '',
  mapping: null,
  pendingActions: [],
  failedBatches: [],
  pendingPageImages: new Map(),
  pageImagesSaveTimer: 0,
  saveChain: Promise.resolve(),
  whiteboardDraft: null,
  whiteboardRunId: 0,
  bgPattern: loadSavedWhiteboardPattern(),
  viewSaveTimer: 0,
  pendingViewSave: null,
  instantViewSnapshot: null,
  pendingResizeAnchor: null,
  resetPanInput: null,
  // 录制合成画布是否需要重画：只有笔迹/翻页/缩放变化时才画，空闲时不占主线程
  composeDirty: true,
  lastComposeAt: 0,
  timerId: 0
};

function newAnnotateSessionId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch { /* ignore */ }
  return `prep-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function setAnnotateSaveStatus(kind, text) {
  if (recordSession.mode !== 'annotate') return;
  const badge = $('recordTimer');
  if (!badge) return;
  badge.textContent = text;
  badge.classList.remove('is-recording', 'is-saved', 'is-saving', 'is-save-error');
  if (kind) badge.classList.add(`is-${kind}`);
}

const WHITEBOARD_DRAFT_ID = '__wb_draft__';

function startFreshWhiteboardDraft() {
  const s = recordSession;
  s.whiteboardRunId += 1;
  s.whiteboardDraft = { id: s.whiteboardRunId, itemId: '', item: null, promise: null };
  return s.whiteboardDraft;
}

function renderBlankWhiteboardPageCanvas() {
  const canvas = $('recordPageCanvas');
  if (!canvas) return;
  canvas.style.width = '';
  canvas.style.height = '';
  canvas.width = 1600;
  canvas.height = 900;
  const ctx = canvas.getContext('2d');
  drawWhiteboardPattern(ctx, recordSession.bgPattern, canvas.width, canvas.height);
  canvas.hidden = false;
}

function isCurrentRecordPageEditableBg() {
  const s = recordSession;
  if (s.whiteboardActive) return true;
  if (s.kind === 'whiteboard') return true;
  if (s.kind === 'pdf' && s.item?.id) {
    const inserted = Array.isArray(s.item.insertedPages) ? s.item.insertedPages : [];
    if (inserted.includes(Number(s.page) || 1)) return true;
  }
  return false;
}

async function resolveAnnotateItemId(itemId, draft, { apiBase, token }) {
  if (itemId !== WHITEBOARD_DRAFT_ID) return itemId;
  if (!draft) throw new Error('白板会话已失效');
  if (draft.itemId) return draft.itemId;
  if (!draft.promise) {
    draft.promise = (async () => {
      const blankPageDataUrl = renderWhiteboardPatternDataUrl(recordSession.bgPattern, 1600, 900);
      const res = await fetch(`${apiBase}/prep-board/to-pdf`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ pageCount: 1, blankPageDataUrl })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.item?.id) throw new Error(data?.error || `HTTP ${res.status}`);
      draft.itemId = data.item.id;
      draft.item = data.item;
      if (recordSession.whiteboardDraft === draft && state.screen === 'Record' && !recordSession.whiteboardActive) {
        recordSession.item = data.item;
        recordSession.kind = 'pdf';
        recordSession.page = 1;
        recordSession.pageCount = Math.max(1, Number(data.pageCount) || 1);
        $('recordTitle').textContent = data.item.title || data.item.fileName || '备课白板';
        refreshRecordBar();
      }
      recordListItems = sortCoursewareItems([data.item, ...recordListItems.filter((it) => it.id !== data.item.id)]);
      if (coursewareListState.items.length) {
        coursewareListState.items = sortCoursewareItems([data.item, ...coursewareListState.items.filter((it) => it.id !== data.item.id)]);
      }
      return draft.itemId;
    })().catch((error) => {
      draft.promise = null;
      throw error;
    });
  }
  return draft.promise;
}

function currentAnnotateTarget() {
  const s = recordSession;
  if (s.whiteboardActive) return null;
  if (s.kind === 'pdf' && s.item?.id) return { id: s.item.id, page: s.page || 1, draft: null };
  if (s.kind === 'whiteboard' && s.mode === 'annotate') {
    const draft = s.whiteboardDraft || startFreshWhiteboardDraft();
    return { id: draft.itemId || WHITEBOARD_DRAFT_ID, page: 1, draft };
  }
  if (s.kind === 'image') {
    const id = s.imageIds[s.page - 1];
    return id ? { id, page: 1, draft: null } : null;
  }
  return null;
}

function recordCurrentSlideNumber() {
  const s = recordSession;
  const p = Math.max(1, Number(s.page) || 1);
  const statePages = s.videoConversion?.statePages || s.mapping?.statePages;
  if (Array.isArray(statePages) && statePages.length >= p) {
    const mapped = Number(statePages[p - 1]);
    if (Number.isInteger(mapped) && mapped >= 1) return mapped;
  }
  return p;
}

function videosOnCurrentRecordPage() {
  const s = recordSession;
  if (s.whiteboardActive || !Array.isArray(s.pageVideos) || !s.pageVideos.length) return [];
  const slide = recordCurrentSlideNumber();
  return s.pageVideos.filter(v => Number(v?.slide) === slide);
}

async function fetchCoursewareVideos(itemId) {
  if (!itemId || !state.apiBase || !state.token) return { conversion: null, videos: [] };
  try {
    const res = await fetch(`${state.apiBase}/courseware/${encodeURIComponent(itemId)}/videos`, {
      headers: { Authorization: `Bearer ${state.token}` },
      cache: 'no-store'
    });
    if (!res.ok) return { conversion: null, videos: [] };
    const data = await res.json();
    return {
      conversion: data?.conversion || null,
      videos: Array.isArray(data?.videos) ? data.videos : []
    };
  } catch {
    return { conversion: null, videos: [] };
  }
}

async function fetchCoursewareAnnotationsMap(itemId) {
  const strokes = new Map();
  const images = new Map();
  if (!itemId || !state.apiBase || !state.token) return { strokes, images };
  try {
    const res = await fetch(`${state.apiBase}/courseware/${encodeURIComponent(itemId)}/annotations`, {
      headers: { Authorization: `Bearer ${state.token}` },
      cache: 'no-store'
    });
    if (!res.ok) return { strokes, images };
    const data = await res.json();
    for (const raw of [...(data.strokes || []), ...(data.active || [])]) {
      const page = Number(raw.page) || 1;
      const list = strokes.get(page) || [];
      list.push({
        ...raw,
        id: raw.key || raw.strokeId,
        colorHex: raw.color || raw.colorHex || '#D00000',
        width: Number(raw.width) || 4,
        points: raw.points || [],
        page
      });
      strokes.set(page, list);
    }
    for (const img of (Array.isArray(data.images) ? data.images : [])) {
      const page = Number(img.page) || 1;
      const list = images.get(page) || [];
      list.push(img);
      images.set(page, list);
    }
  } catch { /* 离线或旧服务端忽略 */ }
  return { strokes, images };
}

function scheduleCoursewareImagesSave() {
  const s = recordSession;
  if (s.whiteboardActive || !s.pageBoard) return;
  const currentList = s.pageBoard.currentImages();
  if (currentList.length) s.pageImages.set(s.page, currentList);
  else s.pageImages.delete(s.page);
  if (s.mode !== 'annotate') return;
  const target = currentAnnotateTarget();
  if (!target) return;
  const key = `${target.id}:${target.page}`;
  s.pendingPageImages.set(key, {
    itemId: target.id,
    draft: target.draft || null,
    page: target.page,
    localPage: s.page,
    images: s.pageBoard.exportImages()
  });
  setAnnotateSaveStatus('saving', '正在保存…');
  clearTimeout(s.pageImagesSaveTimer);
  s.pageImagesSaveTimer = window.setTimeout(() => {
    void flushCoursewareImagesSave();
  }, 450);
}

function flushCoursewareImagesSave() {
  const s = recordSession;
  clearTimeout(s.pageImagesSaveTimer);
  s.pageImagesSaveTimer = 0;
  if (s.mode !== 'annotate' || !s.pendingPageImages.size || !state.apiBase || !state.token) {
    return s.saveChain;
  }
  const entries = [...s.pendingPageImages.entries()];
  s.pendingPageImages.clear();
  const token = state.token;
  const apiBase = state.apiBase;
  s.saveChain = s.saveChain.then(async () => {
    for (const [key, entry] of entries) {
      try {
        const realId = await resolveAnnotateItemId(entry.itemId, entry.draft, { apiBase, token });
        const res = await fetch(`${apiBase}/courseware/${encodeURIComponent(realId)}/images`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({ page: entry.page, images: entry.images })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json().catch(() => null);
        if (Array.isArray(data?.images)) {
          if (data.images.length) s.pageImages.set(entry.localPage, data.images);
          else s.pageImages.delete(entry.localPage);
          const cur = currentAnnotateTarget();
          const curId = cur?.id === WHITEBOARD_DRAFT_ID ? cur?.draft?.itemId : cur?.id;
          if (cur && curId === realId && cur.page === entry.page && s.pageBoard) {
            s.pageBoard.applySavedImages(data.images);
          }
        }
      } catch {
        s.pendingPageImages.set(key, entry);
        setAnnotateSaveStatus('save-error', '保存失败 · 点此重试');
        return;
      }
    }
    if (!s.pendingActions.length && !s.failedBatches.length && !s.pendingPageImages.size) {
      setAnnotateSaveStatus('saved', '已自动保存');
    }
  });
  return s.saveChain;
}

function queueCoursewareAnnotation(payload) {
  const s = recordSession;
  if (s.mode !== 'annotate' || s.whiteboardActive || !payload?.action) return;
  const target = currentAnnotateTarget();
  if (!target) return;
  const action = { ...payload, page: target.page };
  if (action.strokeId) action.strokeId = `${s.annotateSessionId}:${action.strokeId}`;
  if (action.colorHex && !action.color) action.color = action.colorHex;
  s.pendingActions.push({ itemId: target.id, draft: target.draft || null, action });
  setAnnotateSaveStatus('saving', '正在保存…');
  if (['end', 'undo', 'clear'].includes(action.action) || s.pendingActions.length >= 24) {
    flushCoursewareAnnotations();
  }
}

function flushCoursewareAnnotations() {
  const s = recordSession;
  if (s.mode !== 'annotate' || !s.pendingActions.length) return s.saveChain;
  const queued = s.pendingActions.splice(0, s.pendingActions.length);
  // 按 itemId + draft 分组顺序提交，保证每份课件笔迹严格有序
  const groups = [];
  for (const entry of queued) {
    const last = groups[groups.length - 1];
    if (last && last.itemId === entry.itemId && last.draft === entry.draft) last.actions.push(entry.action);
    else groups.push({ itemId: entry.itemId, draft: entry.draft || null, actions: [entry.action] });
  }
  const token = state.token;
  const apiBase = state.apiBase;
  s.saveChain = s.saveChain.then(async () => {
    for (const group of groups) {
      try {
        const realId = await resolveAnnotateItemId(group.itemId, group.draft, { apiBase, token });
        const res = await fetch(`${apiBase}/courseware/${encodeURIComponent(realId)}/annotations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({ actions: group.actions })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch {
        s.failedBatches.push(group);
        setAnnotateSaveStatus('save-error', '保存失败 · 点此重试');
        return;
      }
    }
    if (!s.pendingActions.length && !s.failedBatches.length && !s.pendingPageImages.size) {
      setAnnotateSaveStatus('saved', '已自动保存');
    }
  });
  return s.saveChain;
}

async function retryFailedAnnotateSaves() {
  const s = recordSession;
  if (s.mode !== 'annotate') return;
  if (s.failedBatches.length) {
    const retry = s.failedBatches.splice(0, s.failedBatches.length);
    for (const g of retry) {
      for (const a of g.actions) s.pendingActions.push({ itemId: g.itemId, draft: g.draft || null, action: a });
    }
    setAnnotateSaveStatus('saving', '正在重试…');
    await flushCoursewareAnnotations();
  }
  if (s.pendingPageImages.size) await flushCoursewareImagesSave();
}

function recordPdfUrl(item, revision = 0) {
  const base = item?.url || '';
  const rev = Number(revision || item?.pageRevision) || 0;
  if (!base || !rev) return base;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}rev=${rev}`;
}

function captureCanvasJpeg(sourceCanvas, maxEdge = 1600) {
  if (!sourceCanvas || !sourceCanvas.width || !sourceCanvas.height) return '';
  const scale = Math.min(1, maxEdge / Math.max(sourceCanvas.width, sourceCanvas.height));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(sourceCanvas.width * scale));
  out.height = Math.max(1, Math.round(sourceCanvas.height * scale));
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(sourceCanvas, 0, 0, out.width, out.height);
  return out.toDataURL('image/jpeg', 0.9);
}

async function reloadRecordPdfAfterPageChange(item, targetPage, revision) {
  const session = recordSession;
  clearRecordPdfCache();
  if (session.pdf) destroyPdfDocument(session.pdf);
  session.pdf = null;
  if (session.whiteboardActive) {
    session.whiteboardActive = false;
    session.infiniteBoard?.setEnabled(false);
    session.board = session.pageBoard;
  }
  session.item = item;
  session.kind = 'pdf';
  session.imageIds = [];
  session.imageUrls = [];
  session.imageTitles = [];
  session.loadedImagePages.clear();
  session.images.clear();
  session.rotate.clear();
  session.strokes.clear();
  session.pageImages.clear();
  session.pageVideos = [];
  session.videoConversion = null;
  $('recordTitle').textContent = item.title || item.fileName || '课件';
  const [doc, savedData, videosData] = await Promise.all([
    openPdfDocument(recordPdfUrl(item, revision)),
    item.id ? fetchCoursewareAnnotationsMap(item.id) : Promise.resolve({ strokes: new Map(), images: new Map() }),
    item.id ? fetchCoursewareVideos(item.id) : Promise.resolve({ conversion: null, videos: [] })
  ]);
  if (state.screen !== 'Record') {
    destroyPdfDocument(doc);
    return;
  }
  session.pdf = doc;
  session.pageCount = Math.max(1, doc.numPages || 1);
  session.mapping = await loadPageMapping(item.url, session.pageCount).catch(() => null);
  session.pageVideos = videosData.videos || [];
  session.videoConversion = videosData.conversion || null;
  for (const [pg, list] of savedData.strokes) session.strokes.set(pg, list);
  for (const [pg, list] of savedData.images) session.pageImages.set(pg, list);
  const nextPage = clamp(Number(targetPage) || 1, 1, session.pageCount);
  session.page = nextPage;
  await renderRecordPage(nextPage);
}

async function insertRecordPage() {
  const session = recordSession;
  if (session.mode !== 'annotate' || session.busy || session.rendering) return;
  if (!state.apiBase || !state.token) { toast('登录状态已失效，请重新登录', { warn: true }); return; }
  const isBlankWb = !session.whiteboardActive && session.kind === 'whiteboard';
  const isPageMode = !session.whiteboardActive && (session.kind === 'pdf' || session.kind === 'image');
  if (!isBlankWb && !isPageMode) return;

  session.busy = true;
  refreshRecordBar();
  showOverlay(isBlankWb || session.kind === 'image' ? '正在生成 2 页 PDF 课件…' : '正在插入空白页…');
  try {
    session.board?.endActiveStroke(true);
    await Promise.all([flushCoursewareAnnotations(), flushCoursewareImagesSave()]);

    // 若用户在空白白板上尚未落笔就直接点「插入页」，创建一个含所选底纹的 2 页 PDF（不合并笔迹）
    const blankPageDataUrl = renderWhiteboardPatternDataUrl(session.bgPattern, 1600, 900);
    if (session.kind === 'whiteboard' && !session.item?.id) {
      const res = await fetch(`${state.apiBase}/prep-board/to-pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
        body: JSON.stringify({ pageCount: 2, blankPageDataUrl })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `生成失败（HTTP ${res.status}）`);
      if (session.whiteboardDraft) {
        session.whiteboardDraft.itemId = data.item.id;
        session.whiteboardDraft.item = data.item;
      }
      recordListItems = sortCoursewareItems([data.item, ...recordListItems.filter((it) => it.id !== data.item.id)]);
      await reloadRecordPdfAfterPageChange(data.item, data.targetPage || 2, data.revision);
      const pName = getWhiteboardPattern(session.bgPattern).name;
      toast(`已生成 2 页「${pName}」课件并跳至第 2 页`);
      return;
    }

    const oldPage = session.page || 1;
    const targetId = session.kind === 'image' ? session.imageIds[oldPage - 1] : session.item?.id;
    if (!targetId) throw new Error('当前课件不支持插入页面');
    const body = { action: 'insert', page: session.kind === 'image' ? 1 : oldPage, blankPageDataUrl };
    if (session.kind === 'image') {
      body.firstPageDataUrl = captureCanvasJpeg($('recordImageCanvas'));
    }
    const res = await fetch(`${state.apiBase}/courseware/${encodeURIComponent(targetId)}/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.error || `插入页失败（HTTP ${res.status}）`);
    if (data?.item?.id) {
      const idx = recordListItems.findIndex((it) => it.id === data.item.id);
      if (idx >= 0) recordListItems[idx] = { ...recordListItems[idx], ...data.item };
      else recordListItems = sortCoursewareItems([data.item, ...recordListItems]);
    }
    await reloadRecordPdfAfterPageChange(data.item, data.targetPage || oldPage + 1, data.revision);
    const pName = getWhiteboardPattern(session.bgPattern).name;
    toast(data.converted ? `已将图片转为 2 页 PDF 课件并附带「${pName}」页` : `已在第 ${oldPage} 页后插入「${pName}」页`);
  } catch (error) {
    toast(error?.message || '插入页失败，请重试', { warn: true, duration: 3500 });
  } finally {
    hideOverlay();
    session.busy = false;
    refreshRecordBar();
  }
}

async function deleteRecordPage() {
  const session = recordSession;
  if (session.mode !== 'annotate' || session.busy || session.rendering) return;
  if (session.whiteboardActive || session.kind !== 'pdf' || !session.item?.id) return;
  if (session.pageCount <= 1) {
    toast('至少保留 1 页，无法删除最后一页', { warn: true });
    return;
  }
  const targetPage = session.page || 1;
  const ok = await showAppDialog({
    title: `删除第 ${targetPage} 页？`,
    message: '将从这份课件中永久删除该页及其批注与插图，后续页码自动前移。',
    confirmText: '确认删除',
    cancelText: '取消',
    danger: true
  });
  if (ok !== true) return;

  session.busy = true;
  refreshRecordBar();
  showOverlay(`正在删除第 ${targetPage} 页…`);
  try {
    session.board?.endActiveStroke(true);
    await Promise.all([flushCoursewareAnnotations(), flushCoursewareImagesSave()]);
    const res = await fetch(`${state.apiBase}/courseware/${encodeURIComponent(session.item.id)}/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ action: 'delete', page: targetPage })
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.error || `删除页失败（HTTP ${res.status}）`);
    if (data?.item?.id) {
      const idx = recordListItems.findIndex((it) => it.id === data.item.id);
      if (idx >= 0) recordListItems[idx] = { ...recordListItems[idx], ...data.item };
    }
    await reloadRecordPdfAfterPageChange(data.item, data.targetPage || Math.min(targetPage, session.pageCount - 1), data.revision);
    toast(`已删除第 ${targetPage} 页`);
  } catch (error) {
    toast(error?.message || '删除页失败，请重试', { warn: true, duration: 3500 });
  } finally {
    hideOverlay();
    session.busy = false;
    refreshRecordBar();
  }
}

/** 标记合成画面变了（下个动画帧重画），供录制帧循环判断 */
function markRecordDirty() {
  recordSession.composeDirty = true;
}

function recordComposeNeeded() {
  // Continuous input can keep a pending RAF forever; flush it when composing
  // instead of starving the recording until the idle heartbeat.
  if (recordSession.composeDirty) return true;
  return performance.now() - (recordSession.lastComposeAt || 0) > 400;
}

async function openMicroLessonList(mode = recordSession.mode || 'record') {
  if (!state.coursewareClient) return;
  const isAnnotate = mode === 'annotate';
  recordSession.mode = isAnnotate ? 'annotate' : 'record';
  state.screen = 'RecordList';
  showView('RecordList');
  $('recordListTitle').textContent = isAnnotate ? '手写备课' : '录制微课';
  $('recordListLibrary').hidden = isAnnotate;
  recordListFilter = 'all';
  if ($('recordListFilter')) {
    $('recordListFilter').hidden = !isAnnotate;
    $('recordListFilter').querySelectorAll('[data-record-filter]').forEach((btn) => {
      const active = btn.dataset.recordFilter === recordListFilter;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }
  $('recordListFootnote').textContent = isAnnotate
    ? '选择课件开始手写备课，长按课件可转发、重命名或删除；选「白板」可随时演算画图。'
    : '选一个课件开始录制，长按课件可转发、重命名或删除；没有课件时选「白板」直接边写边讲。';
  $('recordListBody').innerHTML = '<p class="list-empty">正在加载服务器课件...</p>';
  let items = [];
  let message = '';
  try {
    items = await state.coursewareClient.list(classroom.currentClassId());
    if (state.screen !== 'RecordList') return;
  } catch (error) {
    if (state.screen !== 'RecordList') return;
    message = error.message || (isAnnotate ? '课件列表加载失败，可直接打开白板备课' : '课件列表加载失败，可直接用白板录制');
  }
  renderRecordList(items, message);
}

/** 微课能用的只有 PDF（有页）和图片（一页一张）；视频、网页、链接进不了画板 */
function recordCoursewareKind(item) {
  if (!item || !item.url) return '';
  if (item.linkUrl || item.kind === 'html') return '';
  if (/\.html?(\?|$)/i.test(item.url)) return '';
  if (/\.pdf(\?|$)/i.test(item.url)) return 'pdf';
  if (RECORD_IMAGE_PATTERN.test(item.url)) return 'image';
  return '';
}

function recordableCourseware(item) {
  return recordCoursewareKind(item) !== '';
}

function renderRecordList(items, message) {
  const body = $('recordListBody');
  recordListItems = sortCoursewareItems(Array.isArray(items) ? items : []);
  // 和课件列表一样用懒加载缩略图：PDF 渲染首页、图片直接出图
  recordListPreviews?.destroy();
  recordListPreviews = new ListPreviews(body, { getSession: () => ({ apiBase: state.apiBase, token: state.token }) });
  body.innerHTML = '';
  if (message) body.insertAdjacentHTML('beforeend', `<p class="list-scope">${message}</p>`);
  body.appendChild(recordListRow(
    null,
    '白板',
    recordSession.mode === 'annotate'
      ? '全新空白白板，绘制后自动存为课件，每次进入均为空白'
      : '空白背景，没有课件时也能边写边讲'
  ));
  const recordable = recordListItems.filter(recordableCourseware);
  const filtered = recordSession.mode === 'annotate' && recordListFilter === 'annotated'
    ? recordable.filter((item) => Number(item.annotatedPages) > 0)
    : recordable;
  if (filtered.length === 0 && !message) {
    body.insertAdjacentHTML('beforeend', recordSession.mode === 'annotate' && recordListFilter === 'annotated'
      ? '<p class="list-empty">还没有写过手写批注的课件，切回「全部课件」选择一份开始备课</p>'
      : '<p class="list-empty">还没有课件，点下面的「上传课件」把题目或学生发来的图片传上来</p>');
  }
  for (const item of filtered) {
    const kind = recordCoursewareKind(item);
    const format = coursewareFormatLabel(item);
    const pages = Number(item.pageCount)
      || Number(item.playbackProgress?.pageCount)
      || Number(item.conversion?.statePages?.length)
      || Number(item.conversion?.slideCount)
      || 0;
    const subtitle = kind === 'image'
      ? format
      : (pages > 0 ? `${format} · ${pages} 页` : format);
    body.appendChild(recordListRow(item, item.title || item.fileName || '未命名课件', subtitle));
  }
}

function recordListRow(item, title, subtitle) {
  const row = document.createElement('div');
  row.className = `cw-item${item?.pinned ? ' is-pinned' : ''}`;
  const kind = item ? recordCoursewareKind(item) : '';
  const format = item ? coursewareFormatLabel(item) : '白板';
  let thumb = null;
  if (item && recordListPreviews) {
    thumb = recordListPreviews.add(item, format);
  }
  if (!thumb) {
    thumb = document.createElement('div');
    thumb.className = 'file-thumbnail';
    thumb.textContent = format;
    if (!item) thumb.classList.add('is-whiteboard');
  }
  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'cw-item-main';
  main.innerHTML = `
    <span class="cw-item-text">
      <span class="cw-item-title"><span class="cw-item-name"></span></span>
      <span class="cw-item-meta"></span>
    </span>
  `;
  main.querySelector('.cw-item-name').textContent = title;
  const meta = main.querySelector('.cw-item-meta');
  meta.textContent = subtitle;
  const annotatedPages = Number(item?.annotatedPages) || 0;
  if (annotatedPages > 0) {
    const noteBadge = document.createElement('span');
    noteBadge.className = 'cw-prep-badge is-annotated';
    noteBadge.textContent = kind === 'image' ? '已批注' : `已批注 ${annotatedPages} 页`;
    meta.appendChild(noteBadge);
  }
  const press = item ? attachCoursewareLongPress(row, item) : null;
  main.addEventListener('click', () => {
    if (press?.consumeLongPress()) return;
    openMicroLessonItem(item).catch((error) => toast(error.message || '课件打开失败', { warn: true }));
  });
  row.appendChild(item ? buildCoursewareThumbCol(item, thumb) : thumb);
  row.appendChild(main);
  return row;
}

/** 微课录制入口：若课件已有备课笔迹或插图，由老师决定「带笔迹和插图录制」还是「全新空白录制」。 */
async function openMicroLessonItem(item) {
  let loadSavedPrep = false;
  if (recordSession.mode === 'record' && item && (Number(item.annotatedPages) || 0) > 0) {
    const choice = await showAppDialog({
      title: '选择微课录制方式',
      message: '该课件已有备课笔迹或插图，请选择录制起点：\n• 带笔迹和插图录制：载入已保存的笔迹与插图，在此基础上继续讲解\n• 全新空白录制：在无笔迹无插图的原课件上全新开始（不会删除已保存的备课内容）',
      confirmText: '带笔迹和插图录制',
      cancelText: '全新空白录制'
    });
    if (choice === null) return;
    loadSavedPrep = choice === true;
  }
  await startMicroLesson(item, { loadSavedPrep });
}

let prepActionItem = null;
let prepRenameItem = null;

function openPrepActionDialog(item) {
  if (!item?.id) return;
  prepActionItem = item;
  $('prepActionTitle').textContent = item.title || item.fileName || item.name || '课件操作';
  const shareBtn = $('prepActionShare');
  if (shareBtn) shareBtn.hidden = Boolean(item.linkUrl);
  $('prepActionDialog').hidden = false;
}

function closePrepActionDialog() {
  prepActionItem = null;
  if ($('prepActionDialog')) $('prepActionDialog').hidden = true;
}

function openPrepRenameDialog(item) {
  if (!item?.id) return;
  prepRenameItem = item;
  const input = $('prepRenameInput');
  input.value = item.title || item.fileName || '';
  $('prepRenameDialog').hidden = false;
  window.setTimeout(() => {
    input.focus();
    input.select?.();
  }, 40);
}

function closePrepRenameDialog() {
  prepRenameItem = null;
  if ($('prepRenameDialog')) $('prepRenameDialog').hidden = true;
}

function guessCoursewareMime(url, fallback = 'application/octet-stream') {
  const clean = String(url || '').split('?')[0].toLowerCase();
  if (clean.endsWith('.pdf')) return 'application/pdf';
  if (clean.endsWith('.pptx')) return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  if (clean.endsWith('.ppt')) return 'application/vnd.ms-powerpoint';
  if (clean.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (clean.endsWith('.doc')) return 'application/msword';
  if (clean.endsWith('.png')) return 'image/png';
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.gif')) return 'image/gif';
  if (clean.endsWith('.bmp')) return 'image/bmp';
  if (clean.endsWith('.mp4')) return 'video/mp4';
  if (clean.endsWith('.mov')) return 'video/quicktime';
  if (clean.endsWith('.webm')) return 'video/webm';
  if (clean.endsWith('.html') || clean.endsWith('.htm')) return 'text/html';
  return fallback;
}

function renderStrokesToTransparentPng(strokes, width, height) {
  if (!Array.isArray(strokes) || !strokes.length || width <= 0 || height <= 0) return '';
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  const rect = { left: 0, top: 0, width, height };
  for (const stroke of strokes) drawAnnotationStroke(ctx, stroke, rect);
  return canvas.toDataURL('image/png');
}

async function deliverShareFile(file, title = '') {
  if (hasNativeFileShare()) {
    const blobUrl = URL.createObjectURL(file);
    try {
      window.MyClassNative.shareBlob(blobUrl, file.name, file.type);
    } finally {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 180000);
    }
    return;
  }
  if (typeof navigator.share === 'function') {
    let canShare = true;
    try {
      canShare = typeof navigator.canShare !== 'function' || navigator.canShare({ files: [file] });
    } catch { canShare = false; }
    if (canShare) {
      try {
        await navigator.share({ files: [file], title: title || file.name });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
  }
  downloadRecordFile(file);
  toast(window.MyClassNative
    ? '已保存到本机（升级新版 App 可直接一键转发到微信/QQ/钉钉）'
    : '当前浏览器不支持直接转发，已开始下载到本地', { duration: 4000 });
}

async function exportAnnotatedImageBlob(item, strokes, pageImages) {
  const baseImg = await new Promise((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('读取原图片失败'));
    el.src = new URL(item.url, window.location.href).href;
  });
  const maxEdge = 2048;
  const scale = Math.min(1, maxEdge / Math.max(1, baseImg.naturalWidth, baseImg.naturalHeight));
  const w = Math.max(1, Math.round(baseImg.naturalWidth * scale));
  const h = Math.max(1, Math.round(baseImg.naturalHeight * scale));
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(baseImg, 0, 0, w, h);

  // 1. 页内插图（在笔迹下方）
  for (const meta of (pageImages || [])) {
    if (!meta?.url) continue;
    try {
      const overlayImg = await new Promise((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('load failed'));
        el.src = new URL(meta.url, window.location.href).href;
      });
      ctx.drawImage(overlayImg, meta.x * w, meta.y * h, meta.w * w, meta.h * h);
    } catch { /* ignore */ }
  }

  // 2. 独立离屏笔迹层（保证板擦 destination-out 只擦笔迹不擦图片）
  if (strokes?.length) {
    const inkCanvas = document.createElement('canvas');
    inkCanvas.width = w;
    inkCanvas.height = h;
    const inkCtx = inkCanvas.getContext('2d');
    const rect = { left: 0, top: 0, width: w, height: h };
    for (const stroke of strokes) drawAnnotationStroke(inkCtx, stroke, rect);
    ctx.drawImage(inkCanvas, 0, 0, w, h);
  }

  return new Promise((resolve, reject) => {
    out.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('合成图片失败'))), 'image/jpeg', 0.92);
  });
}

async function deliverShareFiles(files, bundleLabel = 'MyClass课件') {
  if (!Array.isArray(files) || !files.length) return;
  if (files.length === 1) {
    hideOverlay();
    await deliverShareFile(files[0], files[0].name);
    return;
  }
  // 手机浏览器（如 iOS Safari / Chrome）优先用系统多文件分享面板直接一次转发多个文件
  if (!hasNativeFileShare() && typeof navigator.share === 'function') {
    let canMulti = true;
    try {
      canMulti = typeof navigator.canShare !== 'function' || navigator.canShare({ files });
    } catch { canMulti = false; }
    if (canMulti) {
      hideOverlay();
      try {
        await navigator.share({ files, title: bundleLabel });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
  }
  // Android 壳单文件通道及桌面浏览器：自动打包为一个 ZIP 压缩包再转发/下载，避免多次弹窗或被拦截
  setOverlayText(`正在打包 ${files.length} 份课件为压缩包…`);
  const zipBlob = await buildStoreZipBlob(files);
  const stamp = formatDate(new Date().toISOString()).replace(/-/g, '');
  const zipName = `MyClass课件打包_${stamp}_${files.length}份.zip`;
  const zipFile = new File([zipBlob], zipName, { type: 'application/zip' });
  hideOverlay();
  await deliverShareFile(zipFile, bundleLabel);
}

async function prepareShareCoursewareFile(item, { annotatedMode = false } = {}) {
  const source = recordPdfUrl(item) || item.url || '';
  if (!source) throw new Error('课件地址无效');
  const kind = recordCoursewareKind(item);
  const cleanStem = String(item.title || item.fileName || '课件')
    .replace(/\.[^.]{1,8}$/, '')
    .replace(/[\\/:*?"<>|\r\n]/g, '-')
    .trim()
    .slice(0, 72) || '课件';

  let tempPdf = null;
  try {
    if (annotatedMode && kind === 'pdf') {
      const savedData = item.id
        ? await fetchCoursewareAnnotationsMap(item.id)
        : { strokes: new Map(), images: new Map() };
      const overlays = {};
      if (savedData.strokes.size > 0) {
        const reuseDoc = state.screen === 'Record' && recordSession.item?.id === item.id && recordSession.pdf
          ? recordSession.pdf
          : null;
        const doc = reuseDoc || await openPdfDocument(new URL(source, window.location.href).href);
        if (!reuseDoc) tempPdf = doc;
        for (const [pageNum, strokes] of savedData.strokes) {
          if (!strokes.length || pageNum < 1 || pageNum > doc.numPages) continue;
          const pdfPage = await doc.getPage(pageNum);
          const vp = pdfPage.getViewport({ scale: 1 });
          pdfPage.cleanup?.();
          const maxEdge = 1600;
          const scale = Math.min(2, maxEdge / Math.max(1, vp.width, vp.height));
          const w = Math.max(1, Math.round(vp.width * scale));
          const h = Math.max(1, Math.round(vp.height * scale));
          const png = renderStrokesToTransparentPng(strokes, w, h);
          if (png) overlays[String(pageNum)] = png;
        }
      }
      const res = await fetch(`${state.apiBase}/courseware/${encodeURIComponent(item.id)}/export`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${state.token}`
        },
        body: JSON.stringify({ overlays })
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.error || `合成导出失败（HTTP ${res.status}）`);
      }
      const exportedPages = Number(res.headers.get('X-Export-Pages')) || 0;
      const sourcePages = Number(res.headers.get('X-Source-Pages')) || 0;
      const blob = await res.blob();
      const file = new File([blob], `${cleanStem}-含批注.pdf`, { type: 'application/pdf' });
      return { file, exportedPages, sourcePages };
    }

    if (annotatedMode && kind === 'image') {
      const savedData = item.id
        ? await fetchCoursewareAnnotationsMap(item.id)
        : { strokes: new Map(), images: new Map() };
      const hasOverlay = (savedData.strokes.get(1)?.length || 0) > 0 || (savedData.images.get(1)?.length || 0) > 0;
      if (hasOverlay) {
        const blob = await exportAnnotatedImageBlob(item, savedData.strokes.get(1) || [], savedData.images.get(1) || []);
        const file = new File([blob], `${cleanStem}-含批注.jpg`, { type: 'image/jpeg' });
        return { file, exportedPages: 0, sourcePages: 0 };
      }
    }

    const originalSource = item.originalUrl || source;
    const originalFetchUrl = originalSource === item.url ? source : originalSource;
    const fileName = coursewareDownloadName(item, originalSource)
      .replace(/[\\/:*?"<>|\r\n]/g, '-');
    const response = await fetch(new URL(originalFetchUrl, window.location.href).href, { cache: 'no-store' });
    if (!response.ok) throw new Error(`读取课件失败（HTTP ${response.status}）`);
    const blob = await response.blob();
    const mime = guessCoursewareMime(originalSource, (blob.type || '').split(';')[0].trim() || 'application/octet-stream');
    const file = new File([blob], fileName, { type: mime });
    return { file, exportedPages: 0, sourcePages: 0 };
  } finally {
    if (tempPdf) destroyPdfDocument(tempPdf);
  }
}

async function sharePrepCourseware(item) {
  if (!item || item.linkUrl) {
    toast('该课件不支持转发文件', { warn: true });
    return;
  }
  const source = recordPdfUrl(item) || item.url || '';
  if (!source) {
    toast('课件地址无效', { warn: true });
    return;
  }
  // 若正在画板里转发当前课件，先落盘待保存的笔迹和插图
  if (state.screen === 'Record' && recordSession.mode === 'annotate' && !recordSession.whiteboardActive) {
    recordSession.board?.endActiveStroke(true);
    await Promise.all([flushCoursewareAnnotations(), flushCoursewareImagesSave()]);
  }

  const kind = recordCoursewareKind(item);
  let annotatedMode = false;
  if (kind === 'pdf') {
    const choice = await showAppDialog({
      title: '转发课件',
      message: '「带批注精简转发」会合成手写批注与页内插图，并自动略过无批注的动画过程页（保留每张幻灯片最终页、有批注页和插入页）。',
      confirmText: '带批注精简转发',
      cancelText: '转发原文件'
    });
    if (choice === null) return;
    annotatedMode = choice === true;
  } else if (kind === 'image') {
    const savedPreview = item.id ? await fetchCoursewareAnnotationsMap(item.id) : { strokes: new Map(), images: new Map() };
    const hasOverlay = (savedPreview.strokes.get(1)?.length || 0) > 0 || (savedPreview.images.get(1)?.length || 0) > 0;
    if (hasOverlay) {
      const choice = await showAppDialog({
        title: '转发图片',
        message: '这张图片包含手写批注或页内插图，请选择要转发的版本：',
        confirmText: '带批注转发',
        cancelText: '转发原图'
      });
      if (choice === null) return;
      annotatedMode = choice === true;
    }
  }

  showOverlay(annotatedMode ? '正在合成带批注文件…' : '正在准备转发文件…');
  try {
    const { file, exportedPages, sourcePages } = await prepareShareCoursewareFile(item, { annotatedMode });
    hideOverlay();
    if (exportedPages > 0 && sourcePages > exportedPages) {
      toast(`已精简合成 ${exportedPages} 页（原 ${sourcePages} 页）`);
    }
    await deliverShareFile(file, item.title || file.name);
  } catch (error) {
    hideOverlay();
    toast(error?.message || '转发失败，请重试', { warn: true });
  }
}

/** 统一的课件删除逻辑：同步清理课件列表、手写备课列表与图片视频投屏队列 */
async function deleteCoursewareItem(item) {
  if (!item?.id || !state.coursewareClient) return;
  const token = state.token;
  if (await showAppDialog({
    title: '删除课件',
    message: `确定删除《${item.title || item.fileName || item.name || '未命名课件'}》？删除后不能恢复。`,
    confirmText: '删除',
    danger: true
  }) !== true || state.token !== token) return;
  try {
    await state.coursewareClient.remove(item.id);
    coursewareListState.items = coursewareListState.items.filter((it) => it.id !== item.id);
    recordListItems = recordListItems.filter((it) => it.id !== item.id);

    const mediaIdx = state.media.queue.findIndex((it) => it.id === item.id);
    if (mediaIdx >= 0) {
      if (mediaIdx === state.media.index) {
        endMediaCastSignals();
        state.media.index = -1;
      } else if (state.media.index > mediaIdx) {
        state.media.index -= 1;
      }
      state.media.queue.splice(mediaIdx, 1);
    }

    if (state.screen === 'Record' && (recordSession.item?.id === item.id || recordSession.whiteboardDraft?.itemId === item.id)) {
      recordSession.whiteboardDraft = null;
      toast('已删除');
      exitRecord();
      return;
    }
    if (state.screen === 'CoursewareList') {
      renderCoursewareList(coursewareListState.items, coursewareListState.forManage, coursewareListState.className);
    } else if (state.screen === 'RecordList') {
      renderRecordList(recordListItems, '');
    } else if (state.screen === 'MediaQueue') {
      renderMediaQueue();
    } else if (state.screen === 'MediaCast' && state.media.index >= 0) {
      updateMediaCastUI();
    }
    toast('已删除');
  } catch (error) {
    toast(error?.message || '删除失败', { warn: true });
  }
}

async function startMicroLesson(item, { initialPage = 0, loadSavedPrep = false } = {}) {
  const isAnnotate = recordSession.mode === 'annotate';
  const shouldLoadSaved = isAnnotate || Boolean(loadSavedPrep);
  if (!isAnnotate && !microLessonRecordingSupported()) {
    toast('当前浏览器不支持录制微课，请升级系统后重试', { warn: true });
    return;
  }
  const session = recordSession;
  session.loadSavedPrep = shouldLoadSaved;
  session.infiniteBoard?.destroy();
  session.infiniteBoard = null;
  session.whiteboardActive = false;
  if (session.pageBoard) session.board = session.pageBoard;
  session.item = item || null;
  session.kind = item ? recordCoursewareKind(item) : 'whiteboard';
  session.page = 1;
  session.pageCount = 1;
  session.imageIds = [];
  session.imageUrls = [];
  session.imageTitles = [];
  session.loadedImagePages.clear();
  session.images.clear();
  session.rotate.clear();
  session.strokes.clear();
  session.pageImages.clear();
  session.pageVideos = [];
  session.videoConversion = null;
  session.busy = false;
  session.savedFile = null;
  session.annotateSessionId = newAnnotateSessionId();
  session.mapping = null;
  session.pendingActions = [];
  session.failedBatches = [];
  session.pendingPageImages.clear();
  clearTimeout(session.pageImagesSaveTimer);
  session.pageImagesSaveTimer = 0;
  session.whiteboardDraft = null;
  clearRecordPdfCache();
  if (session.pdf) destroyPdfDocument(session.pdf);
  session.pdf = null;

  state.screen = 'Record';
  showView('Record');
  setRecordFullscreen(false);
  $('recordActions').hidden = isAnnotate;
  if (isAnnotate) {
    setAnnotateSaveStatus('saved', '已自动保存');
  } else {
    $('recordTimer').textContent = '00:00';
    $('recordTimer').classList.remove('is-recording', 'is-saved', 'is-saving', 'is-save-error');
  }
  $('recordHint').hidden = false;
  $('recordHint').textContent = item ? '正在打开课件...' : '';
  $('recordPageCanvas').hidden = true;
  $('recordImageCanvas').hidden = true;
  $('recordBoard').hidden = true;
  $('recordRotateButton').hidden = session.kind !== 'image';
  ensureRecordBoard();
  session.pageBoard = session.board;
  session.infiniteBoard = new RecordingBoard($('recordInfiniteCanvas'), () => {
    markRecordDirty();
  });
  session.infiniteBoard.emit = () => {
    session.infiniteBoard.pendingLocal.clear();
  };
  session.infiniteBoard.onChange = () => {
    refreshRecordBar();
  };
  session.infiniteBoard.onArcStatusChange = () => {
    syncRecordArcHint();
  };
  session.infiniteBoard.setPenWidth(state.penWidth);
  session.infiniteBoard.setPenType(state.penType);
  session.infiniteBoard.setColor(session.pageBoard.color);
  session.infiniteBoard.setPattern(session.bgPattern);
  session.infiniteBoard.setEnabled(false);

  if (session.kind === 'whiteboard') {
    if (isAnnotate) {
      // 手写备课白板：直接基于 16:9 纯白画布 + 独立笔迹/插图图层（与最终纯白 PDF 严格同比例）；
      // 首次落笔或插图时自动创建纯白背景 PDF 课件，笔迹与插图均保持未合并可编辑状态。
      startFreshWhiteboardDraft();
      $('recordTitle').textContent = '备课白板';
      $('recordHint').hidden = true;
      $('recordBoard').hidden = true;
      $('recordInfiniteCanvas').hidden = true;
      renderBlankWhiteboardPageCanvas();
      session.whiteboardActive = false;
      session.board = session.pageBoard;
      session.board.setEnabled(true);
      session.board.setPenMode(true);
      session.board.replaceStrokes([]);
      session.board.setImages([]);
      session.board.render();
      setAnnotateSaveStatus('saved', '空白白板 · 书写后自动存为课件');
      updateRecordPageBar();
      setRecordWhiteboardInitialView();
      syncRecordCanvas();
      refreshRecordBar();
      return;
    }
    $('recordTitle').textContent = '白板';
    $('recordHint').hidden = true;
    $('recordBoard').hidden = false;
    session.board.setEnabled(true);
    session.board.replaceStrokes([]);
    session.board.render();
    updateRecordPageBar();
    setRecordWhiteboard(true);
    return;
  }

  if (session.kind === 'image') {
    // 图片模式：服务器里的图片按列表顺序串成"页"，上一页/下一页就是在图片之间切换
    const images = recordListItems.filter((it) => recordCoursewareKind(it) === 'image');
    session.imageIds = images.map((it) => it.id || '');
    session.imageUrls = images.map((it) => it.url);
    session.imageTitles = images.map((it) => it.title || it.fileName || '图片');
    session.pageCount = Math.max(1, session.imageUrls.length);
    session.page = clamp(images.findIndex((it) => it.url === item.url) + 1, 1, session.pageCount);
    $('recordTitle').textContent = session.imageTitles[session.page - 1] || '图片';
    await renderRecordPage(session.page);
    return;
  }

  $('recordTitle').textContent = item.title || item.fileName || '课件';
  try {
    const [doc, savedData, videosData] = await Promise.all([
      openPdfDocument(recordPdfUrl(item)),
      shouldLoadSaved && item.id ? fetchCoursewareAnnotationsMap(item.id) : Promise.resolve({ strokes: new Map(), images: new Map() }),
      isAnnotate && item.id ? fetchCoursewareVideos(item.id) : Promise.resolve({ conversion: null, videos: [] })
    ]);
    if (state.screen !== 'Record' || session.item !== item) {
      destroyPdfDocument(doc);
      return;
    }
    session.pdf = doc;
    session.pageCount = Math.max(1, doc.numPages || 1);
    session.mapping = await loadPageMapping(item.url, session.pageCount).catch(() => null);
    session.pageVideos = videosData.videos || [];
    session.videoConversion = videosData.conversion || null;
    if (state.screen !== 'Record' || session.item !== item) return;
    if (shouldLoadSaved) {
      for (const [pg, list] of savedData.strokes) session.strokes.set(pg, list);
      for (const [pg, list] of savedData.images) session.pageImages.set(pg, list);
    }
    const remembered = isAnnotate && item.id ? Number(storage.get(`prepPage.${item.id}`)) || 1 : 1;
    const startPage = clamp(initialPage > 0 ? initialPage : remembered, 1, session.pageCount);
    session.page = startPage;
    await renderRecordPage(startPage);
  } catch (error) {
    $('recordHint').hidden = false;
    $('recordHint').textContent = `课件打开失败：${error.message || '未知错误'}`;
  }
}

function ensureRecordBoard() {
  const session = recordSession;
  resetRecordViewport();
  if (session.board) {
    session.board.reset();
    session.board.setEnabled(true);
    session.board.setPenWidth(state.penWidth);
    session.board.setPenType(state.penType);
    session.board.setPenMode(true);
    syncRecordCanvas();
    refreshRecordBar();
    return;
  }
  const board = new AnnotationBoard({
    canvas: $('recordAnnotationCanvas'),
    getSurface: recordSurface,
    getZoom: () => recordSession.view?.zoom || 1,
    emit: (payload) => queueCoursewareAnnotation(payload),
    onHover: markRecordDirty,
    onChange: () => refreshRecordBar(),
    onArcStatusChange: () => syncRecordArcHint(),
    onImagesChange: () => { markRecordDirty(); scheduleCoursewareImagesSave(); refreshRecordBar(); }
  });
  board.setPenWidth(state.penWidth);
  board.setPenType(state.penType);
  board.setEnabled(true);
  board.setPenMode(true);
  session.board = board;
  syncRecordCanvas();
  refreshRecordBar();
}

/** 当前要取景的内容元素：课件页画布、图片画布，或白板背景 */
function recordSurface() {
  const session = recordSession;
  if (session.whiteboardActive) return $('recordInfiniteCanvas');
  if (session.kind === 'image') {
    const canvas = $('recordImageCanvas');
    return canvas.hidden ? null : canvas;
  }
  const pageCanvas = $('recordPageCanvas');
  if (pageCanvas && !pageCanvas.hidden) return pageCanvas;
  const board = $('recordBoard');
  return board.hidden ? null : board;
}

// 右下角缩略图导航：几何换算与当前画面/预览方块同步，拖动方块移动取景区域
let recordMinimapRAF = 0;
let recordMinimapLayer = null;
function scheduleRecordMinimap() {
  if (recordMinimapRAF) return;
  recordMinimapRAF = requestAnimationFrame(() => {
    recordMinimapRAF = 0;
    updateRecordMinimap();
  });
}
function recordMinimapGeometry(zoomOverride) {
  const session = recordSession;
  const stage = $('recordStage'), surface = recordSurface();
  if (!stage || !surface || session.whiteboardActive || session.board?.editImages) return null;
  const v = layoutRect(stage), r = layoutRect(surface);
  if (!r.width || !r.height || !v.width || !v.height) return null;
  const view = session.view ||= { x: 0, y: 0, zoom: 1 };
  const domZ = view.zoom || 1, z = zoomOverride ?? domZ;
  const bW = r.width / domZ, bH = r.height / domZ;
  const L0 = r.left - view.x + (domZ - 1) * bW / 2;
  const T0 = r.top - view.y + (domZ - 1) * bH / 2;
  const scale = Math.min(168 / bW, 116 / bH);
  const mapW = Math.max(64, Math.round(bW * scale));
  const mapH = Math.max(48, Math.round(bH * scale));
  return { v, view, z, bW, bH, L0, T0, mapW, mapH };
}
function updateRecordMinimap(g) {
  const host = $('recordMinimap');
  if (!host) return;
  g ||= recordMinimapGeometry();
  if (!g) {
    host.hidden = true;
    return;
  }
  const { v, view, z, bW, bH, L0, T0, mapW, mapH } = g;
  const vx = bW / 2 + (v.left - L0 - bW / 2 - view.x) / z;
  const vy = bH / 2 + (v.top - T0 - bH / 2 - view.y) / z;
  const rx = clamp(vx / bW * mapW, 0, mapW);
  const ry = clamp(vy / bH * mapH, 0, mapH);
  const rw = clamp(v.width / z / bW * mapW, 0, mapW - rx);
  const rh = clamp(v.height / z / bH * mapH, 0, mapH - ry);
  // 未放大且整页已完整可见时自动隐藏缩略图，避免遮挡课件右下角内容；放大或白板默认 2 倍时自动显示
  if (z <= 1.02 && rw >= mapW - 2 && rh >= mapH - 2) {
    host.hidden = true;
    return;
  }
  host.hidden = false;
  host.style.width = mapW + 'px';
  host.style.height = mapH + 'px';
  const canvas = $('recordMinimapCanvas');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = Math.round(mapW * dpr), ch = Math.round(mapH * dpr);
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, mapW, mapH);
    const surface = recordSurface();
    try {
      if (surface && surface.tagName === 'CANVAS' && surface.width && surface.height) {
        ctx.drawImage(surface, 0, 0, mapW, mapH);
      }
      // 按完整笔迹数据重绘缩略图（只截屏幕标注画布会导致可视框外没有笔迹），复用离屏画布避免每帧分配 GPU 内存
      const board = recordSession.board;
      if (board && (board.strokes?.length || board.remoteStrokes?.size || board.activeStroke || board.images?.length)) {
        if (!recordMinimapLayer) recordMinimapLayer = document.createElement('canvas');
        if (recordMinimapLayer.width !== cw || recordMinimapLayer.height !== ch) {
          recordMinimapLayer.width = cw;
          recordMinimapLayer.height = ch;
        }
        const lctx = recordMinimapLayer.getContext('2d');
        if (lctx) {
          lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          lctx.clearRect(0, 0, mapW, mapH);
          for (const item of board.images || []) {
            if (item.image && (item.image.naturalWidth || item.image.width)) {
              lctx.drawImage(item.image, item.x * mapW, item.y * mapH, item.w * mapW, item.h * mapH);
            }
          }
          const rect = { left: 0, top: 0, width: mapW, height: mapH };
          for (const stroke of board.strokes || []) drawAnnotationStroke(lctx, stroke, rect);
          for (const stroke of board.remoteStrokes?.values() || []) drawAnnotationStroke(lctx, stroke, rect);
          if (board.activeStroke) drawAnnotationStroke(lctx, board.activeStroke, rect);
          ctx.drawImage(recordMinimapLayer, 0, 0, mapW, mapH);
        }
      }
    } catch {}
  }
  const box = $('recordMinimapView');
  box.style.left = rx + 'px';
  box.style.top = ry + 'px';
  box.style.width = rw + 'px';
  box.style.height = rh + 'px';
}
// 手写备课白板默认放大 2 倍并定位到左上角 1/4，写满后可拖动缩略图方框或按住中键/Space 拖动继续写
function setRecordWhiteboardInitialView() {
  const g = recordMinimapGeometry(2);
  if (!g) return;
  const maxX = g.v.left - g.L0 + (g.z - 1) * g.bW / 2;
  const maxY = g.v.top - g.T0 + (g.z - 1) * g.bH / 2;
  applyRecordView(maxX, maxY, 2, g);
}
// 当前可视区域在整页中的归一化中心与缩放；pageWidthPx 记录整页当前屏幕显示宽度，
// 切换全屏/尺寸变化时按它换算新缩放，保持屏幕上的书写比例不变，只多露出新区域而不裁掉左右
function currentRecordViewSnapshot() {
  const g = recordMinimapGeometry();
  if (!g) return null;
  const { v, view, z, bW, bH, L0, T0 } = g;
  const vx = bW / 2 + (v.left - L0 - bW / 2 - view.x) / z;
  const vy = bH / 2 + (v.top - T0 - bH / 2 - view.y) / z;
  return {
    cx: clamp((vx + v.width / z / 2) / bW, 0, 1),
    cy: clamp((vy + v.height / z / 2) / bH, 0, 1),
    left: clamp(vx / bW, 0, 1),
    top: clamp(vy / bH, 0, 1),
    zoom: z,
    pageWidthPx: z * bW
  };
}
function restoreRecordViewCenter(saved, anchor = 'center') {
  if (!saved || !Number.isFinite(saved.cx) || !Number.isFinite(saved.cy) || !Number.isFinite(saved.zoom)) return false;
  const base = recordMinimapGeometry(clamp(saved.zoom, 1, 8));
  if (!base) return false;
  const zoom = Number.isFinite(saved.pageWidthPx) && saved.pageWidthPx > 0
    ? clamp(saved.pageWidthPx / base.bW, 1, 8)
    : clamp(saved.zoom, 1, 8);
  const g = recordMinimapGeometry(zoom);
  if (!g) return false;
  let tx, ty;
  if (anchor === 'top-left' && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
    // 以原可视区域左上角为参考：退出全屏后保持顶部内容完整可见
    tx = g.v.left - g.L0 - g.bW / 2 - g.z * (saved.left * g.bW - g.bW / 2);
    ty = g.v.top - g.T0 - g.bH / 2 - g.z * (saved.top * g.bH - g.bH / 2);
  } else {
    tx = g.v.left + g.v.width / 2 - g.L0 - g.bW / 2 - g.z * (saved.cx * g.bW - g.bW / 2);
    ty = g.v.top + g.v.height / 2 - g.T0 - g.bH / 2 - g.z * (saved.cy * g.bH - g.bH / 2);
  }
  applyRecordView(tx, ty, zoom, g);
  return true;
}
function recordViewStorageKey() {
  const s = recordSession;
  if (s.mode !== 'annotate') return '';
  if (s.kind === 'whiteboard' || s.whiteboardActive) return 'wb';
  if (s.kind === 'image') {
    const id = s.imageIds[(s.page || 1) - 1] || s.item?.id;
    return id ? `img.${id}` : '';
  }
  if (!s.item?.id) return '';
  return `item.${s.item.id}.${s.page || 1}`;
}
function scheduleRecordViewSave() {
  const key = recordViewStorageKey();
  if (!key) return;
  const snap = currentRecordViewSnapshot();
  if (!snap) return;
  recordSession.instantViewSnapshot = { ...snap, key };
  // 空白新建白板只保留内存即时视角用于全屏/旋转稳定，不落 localStorage，避免下次新建空白白板错位到旧坐标
  if (key === 'wb') return;
  recordSession.pendingViewSave = { key, snap: { cx: snap.cx, cy: snap.cy, zoom: snap.zoom } };
  if (recordSession.viewSaveTimer) return;
  recordSession.viewSaveTimer = setTimeout(() => {
    recordSession.viewSaveTimer = 0;
    const pending = recordSession.pendingViewSave;
    recordSession.pendingViewSave = null;
    if (pending) storage.set(`recordView.${pending.key}`, pending.snap);
  }, 200);
}
function restoreRecordViewForCurrent() {
  const key = recordViewStorageKey();
  if (!key || key === 'wb') return false;
  return restoreRecordViewCenter(storage.get(`recordView.${key}`));
}
function clampRecordFloatTools() {
  const host = $('recordFloatTools'), stage = $('recordStage');
  if (!host || host.hidden || !stage) return;
  const sr = layoutRect(stage), hr = layoutRect(host);
  if (!sr.width || !sr.height) return;
  host.style.left = clamp(parseFloat(host.style.left) || 0, 0, Math.max(0, sr.width - hr.width - 6)) + 'px';
  host.style.top = clamp(parseFloat(host.style.top) || 0, 0, Math.max(0, sr.height - hr.height - 6)) + 'px';
}
function setRecordFullscreen(active) {
  const view = $('viewRecord'), btn = $('recordFullscreenButton');
  if (!view || !btn) return;
  const next = Boolean(active);
  if (view.classList.contains('is-fullscreen-writing') === next) return;
  const savedCenter = state.screen === 'Record' ? currentRecordViewSnapshot() : null;
  const anchor = next ? 'center' : 'top-left';
  view.classList.toggle('is-fullscreen-writing', next);
  btn.classList.toggle('is-active', next);
  btn.setAttribute('aria-pressed', next ? 'true' : 'false');
  btn.title = next ? '退出全屏书写' : '全屏书写';
  btn.setAttribute('aria-label', btn.title);
  const floatHost = $('recordFloatTools');
  if (floatHost) {
    floatHost.hidden = !next;
    if (next) {
      floatHost.style.left = '12px';
      floatHost.style.top = '12px';
      if ($('recordFloatPanel')) $('recordFloatPanel').hidden = true;
      $('recordFloatBall')?.setAttribute('aria-expanded', 'false');
      clampRecordFloatTools();
    }
  }
  // 进入全屏时按中心还原，保证当前可见区域仍可见；退出全屏时以左上角为参考，
  // 避免顶部内容被裁掉，底部多出的部分可拖动查看；同时记住 anchor 供下一帧 ResizeObserver 沿用
  if (savedCenter) {
    recordSession.pendingResizeAnchor = { anchor, expiresAt: performance.now() + 400 };
    restoreRecordViewCenter(savedCenter, anchor);
  }
  if (state.screen === 'Record') scheduleRecordMinimap();
  // 界面未处于浏览器全屏时一并请求全屏；不主动退出浏览器全屏
  try {
    if (next && !document.fullscreenElement && document.documentElement.requestFullscreen) {
      void document.documentElement.requestFullscreen().catch(() => {});
    }
  } catch {}
}
function syncRecordFloatTools() {
  const panel = $('recordFloatPanel');
  if (!panel || panel.hidden) return;
  const board = recordSession.board;
  const activeColor = board && !board.eraser ? board.color : '';
  for (const btn of $('recordFloatColors')?.querySelectorAll('button') || []) {
    btn.classList.toggle('is-active', btn.dataset.color === activeColor);
  }
  const activePenType = (board && PEN_TYPES.includes(board.penType)) ? board.penType : state.penType;
  for (const btn of $('recordFloatPenTypes')?.querySelectorAll('button') || []) {
    const active = !board?.eraser && btn.dataset.penType === activePenType;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  const widthIndex = PEN_WIDTH_LEVELS.indexOf(board?.penWidth ?? state.penWidth);
  for (const btn of $('recordFloatWidths')?.querySelectorAll('button') || []) {
    btn.classList.toggle('is-active', Number(btn.dataset.widthIndex) === widthIndex);
  }
  const hasStrokes = Boolean(board && board.count > 0);
  const arcMode = board?.arcMode || null;
  for (const btn of panel.querySelectorAll('[data-float-action]')) {
    const action = btn.dataset.floatAction;
    if (action === 'pen') {
      const active = Boolean(board?.penMode && !board?.eraser && !arcMode);
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    } else if (action === 'arc-three') {
      const active = arcMode === 'three-point';
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    } else if (action === 'arc-center') {
      const active = arcMode === 'center-radius';
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    } else if (action === 'eraser') {
      const active = Boolean(board?.eraser);
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    } else if (action === 'undo') {
      btn.disabled = !hasStrokes && !board?.arcTool?.inProgress;
    } else if (action === 'clear') {
      btn.disabled = !hasStrokes;
    } else if (action === 'redo') {
      btn.disabled = !board?.canRedo;
    }
  }
}
function bindRecordFloatTools() {
  const host = $('recordFloatTools'), ball = $('recordFloatBall'), panel = $('recordFloatPanel');
  if (!host || !ball || !panel) return;
  const setPanelOpen = open => {
    panel.hidden = !open;
    ball.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) syncRecordFloatTools();
    clampRecordFloatTools();
  };
  const penTypes = $('recordFloatPenTypes');
  if (penTypes) {
    for (const type of PEN_TYPES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.penType = type;
      btn.textContent = PEN_TYPE_LABELS[type] || type;
      btn.title = `笔型：${btn.textContent}`;
      btn.addEventListener('click', () => {
        setAnnotationPenType(type);
      });
      penTypes.appendChild(btn);
    }
  }
  const widths = $('recordFloatWidths');
  if (widths) {
    PEN_WIDTH_LEVELS.forEach((width, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.widthIndex = String(index);
      btn.title = `笔迹粗细：${PEN_WIDTH_LABELS[index]}`;
      btn.innerHTML = `<span class="width-dot"></span>${PEN_WIDTH_LABELS[index]}`;
      btn.addEventListener('click', () => {
        setAnnotationPenWidth(width);
        recordSession.board?.setPenWidth(state.penWidth);
        refreshRecordBar();
      });
      widths.appendChild(btn);
    });
  }
  const colors = $('recordFloatColors');
  if (colors) {
    for (const dot of $('recordColors')?.querySelectorAll('.annotation-color') || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.color = dot.dataset.color;
      btn.style.setProperty('--float-color', dot.dataset.color);
      btn.title = dot.getAttribute('aria-label') || '';
      btn.addEventListener('click', () => {
        recordSession.board?.setColor(dot.dataset.color);
        refreshRecordBar();
      });
      colors.appendChild(btn);
    }
  }
  panel.addEventListener('click', event => {
    const btn = event.target.closest('[data-float-action]');
    if (!btn || btn.disabled) return;
    const board = recordSession.board;
    const action = btn.dataset.floatAction;
    if (action === 'pen') {
      board?.setArcMode?.(null);
      board?.setPenMode(true);
      board?.setEraser(false);
      markRecordDirty();
      refreshRecordBar();
    } else if (action === 'arc-three' || action === 'arc-center') {
      const targetMode = action === 'arc-three' ? 'three-point' : 'center-radius';
      const next = board?.arcMode === targetMode ? null : targetMode;
      board?.setArcMode?.(next);
      refreshRecordBar();
      if (next) setPanelOpen(false);
    } else if (action === 'eraser') {
      const next = !board?.eraser;
      board?.setPenMode(true);
      board?.setEraser(next);
      refreshRecordBar();
    } else if (action === 'undo') {
      if (!board?.undo()) toast('没有可撤销的笔迹');
      markRecordDirty();
      refreshRecordBar();
    } else if (action === 'redo') {
      if (!board?.redo()) toast('没有可重做的笔迹');
      markRecordDirty();
      refreshRecordBar();
    } else if (action === 'clear') {
      $('recordClearButton')?.click();
    } else if (action === 'insert') {
      $('recordInsertImage')?.click();
    } else if (action === 'reset') {
      if (recordSession.whiteboardActive) {
        recordSession.infiniteBoard?.resetViewport();
      } else {
        resetRecordViewport();
        scheduleRecordViewSave();
      }
      refreshRecordBar();
    }
  });
  $('recordFloatClose')?.addEventListener('click', () => setPanelOpen(false));
  let drag = null;
  ball.addEventListener('pointerdown', event => {
    event.preventDefault();
    event.stopPropagation();
    const pt = layoutPoint(event);
    drag = { id: event.pointerId, x: pt.x, y: pt.y, left: parseFloat(host.style.left) || 0, top: parseFloat(host.style.top) || 0, moved: false };
    try { ball.setPointerCapture?.(event.pointerId); } catch {}
  });
  window.addEventListener('pointermove', event => {
    if (!drag || (drag.id !== undefined && event.pointerId !== drag.id)) return;
    const pt = layoutPoint(event);
    const dx = pt.x - drag.x, dy = pt.y - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    host.style.left = (drag.left + dx) + 'px';
    host.style.top = (drag.top + dy) + 'px';
    clampRecordFloatTools();
  });
  window.addEventListener('pointerup', event => {
    if (!drag || (drag.id !== undefined && event.pointerId !== drag.id)) return;
    const moved = drag.moved;
    drag = null;
    if (!moved) setPanelOpen(panel.hidden);
  });
  window.addEventListener('pointercancel', () => { drag = null; });
}
function applyRecordView(tx, ty, zoomOverride, g) {
  g ||= recordMinimapGeometry(zoomOverride);
  if (!g) return;
  const maxX = g.v.left - g.L0 + (g.z - 1) * g.bW / 2;
  const minX = maxX - (g.z * g.bW - g.v.width);
  const maxY = g.v.top - g.T0 + (g.z - 1) * g.bH / 2;
  const minY = maxY - (g.z * g.bH - g.v.height);
  const nx = minX > maxX ? (minX + maxX) / 2 : clamp(tx, minX, maxX);
  const ny = minY > maxY ? (minY + maxY) / 2 : clamp(ty, minY, maxY);
  g.view.zoom = g.z;
  g.view.x = nx;
  g.view.y = ny;
  const surface = recordSurface();
  surface.style.transformOrigin = 'center';
  surface.style.transform = `translate(${nx}px, ${ny}px) scale(${g.z})`;
  recordSession.board?.invalidate();
  markRecordBaseDirty();
  updateRecordMinimap(g);
  scheduleRecordViewSave();
}
function bindRecordMinimap() {
  const host = $('recordMinimap');
  if (!host) return;
  let drag = null;
  host.addEventListener('pointerdown', event => {
    const g = recordMinimapGeometry();
    if (!g) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = layoutRect(host), pt = layoutPoint(event);
    const mx = pt.x - rect.left, my = pt.y - rect.top;
    const box = $('recordMinimapView');
    const bx = parseFloat(box.style.left) || 0, by = parseFloat(box.style.top) || 0;
    const bw = parseFloat(box.style.width) || 0, bh = parseFloat(box.style.height) || 0;
    // 点击方块外时先把预览区域中心移到点击处
    if (mx < bx || mx > bx + bw || my < by || my > by + bh) {
      applyRecordView(
        g.view.x - (mx - bx - bw / 2) * g.z * g.bW / g.mapW,
        g.view.y - (my - by - bh / 2) * g.z * g.bH / g.mapH
      );
    }
    drag = { id: event.pointerId, mx, my, x: recordSession.view.x, y: recordSession.view.y, g };
    try { host.setPointerCapture?.(event.pointerId); } catch {}
  });
  host.addEventListener('pointermove', event => {
    if (!drag || (drag.id !== undefined && event.pointerId !== drag.id)) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = layoutRect(host), pt = layoutPoint(event);
    const dx = pt.x - rect.left - drag.mx, dy = pt.y - rect.top - drag.my;
    const g = drag.g;
    applyRecordView(
      drag.x - dx * g.z * g.bW / g.mapW,
      drag.y - dy * g.z * g.bH / g.mapH,
      undefined,
      g
    );
  });
  const end = event => {
    if (!drag || (event && drag.id !== undefined && event.pointerId !== drag.id)) return;
    drag = null;
  };
  host.addEventListener('pointerup', end);
  host.addEventListener('pointercancel', end);
}

/** 元素相对画板的位置与尺寸（取景与合成都按这个口径） */
function recordRelativeRect(element) {
  const stage = $('recordStage');
  if (!element || !stage) return null;
  const stageRect = layoutRect(stage);
  const rect = layoutRect(element);
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    left: rect.left - stageRect.left,
    top: rect.top - stageRect.top,
    width: rect.width,
    height: rect.height
  };
}

const RECORD_PDF_CACHE_MAX = 3;

function cancelRecordPdfPrefetch() {
  recordSession.pdfPrefetchGen += 1;
  clearTimeout(recordSession.pdfPrefetchTimer);
  recordSession.pdfPrefetchTimer = 0;
  try { recordSession.pdfPrefetchTask?.cancel?.(); } catch { /* ignore */ }
  recordSession.pdfPrefetchTask = null;
}

function clearRecordPdfCache() {
  cancelRecordPdfPrefetch();
  for (const buf of recordSession.pdfCache.values()) releaseCanvasBuffer(buf);
  recordSession.pdfCache.clear();
}

function storeRecordPdfCache(page, buf, anchorPage) {
  const cache = recordSession.pdfCache;
  if (cache.has(page)) {
    const prev = cache.get(page);
    if (prev !== buf) releaseCanvasBuffer(prev);
    cache.delete(page);
  }
  cache.set(page, buf);
  while (cache.size > RECORD_PDF_CACHE_MAX) {
    let victim = null;
    let maxDist = -1;
    for (const k of cache.keys()) {
      if (k === page || k === anchorPage) continue;
      const dist = Math.abs(k - anchorPage);
      if (dist > maxDist) { maxDist = dist; victim = k; }
    }
    if (victim === null) victim = cache.keys().next().value;
    releaseCanvasBuffer(cache.get(victim));
    cache.delete(victim);
  }
}

function scheduleRecordPdfPrefetch(doc, currentPage) {
  cancelRecordPdfPrefetch();
  const total = recordSession.pageCount || doc?.numPages || 0;
  if (!doc || total <= 1) return;
  const gen = recordSession.pdfPrefetchGen;
  const candidates = [currentPage + 1, currentPage - 1]
    .filter((p) => p >= 1 && p <= total && !recordSession.pdfCache.has(p));
  if (!candidates.length) return;
  recordSession.pdfPrefetchTimer = setTimeout(async () => {
    recordSession.pdfPrefetchTimer = 0;
    const edge = Math.min(1600, preferredCoursewareRenderEdge());
    for (const pg of candidates) {
      if (gen !== recordSession.pdfPrefetchGen || recordSession.pdf !== doc || recordSession.rendering || state.screen !== 'Record') return;
      if (recordSession.pdfCache.has(pg)) continue;
      const offscreen = document.createElement('canvas');
      try {
        await renderPdfPage(doc, pg, offscreen, edge, {
          onTask: (task) => { recordSession.pdfPrefetchTask = task; }
        });
        recordSession.pdfPrefetchTask = null;
        if (gen !== recordSession.pdfPrefetchGen || recordSession.pdf !== doc) {
          releaseCanvasBuffer(offscreen);
          return;
        }
        storeRecordPdfCache(pg, offscreen, currentPage);
      } catch {
        recordSession.pdfPrefetchTask = null;
        releaseCanvasBuffer(offscreen);
        if (gen !== recordSession.pdfPrefetchGen || recordSession.pdf !== doc) return;
      }
    }
  }, 80);
}

async function renderRecordPage(page) {
  const session = recordSession;
  if (session.rendering) return;
  cancelRecordPdfPrefetch();
  resetRecordViewport();
  session.rendering = true;
  try {
    if (session.kind === 'image') {
      const imageId = session.imageIds[page - 1];
      const needAnnotations = Boolean(session.loadSavedPrep) && imageId && !session.loadedImagePages.has(page);
      const [image, savedData] = await Promise.all([
        loadRecordImage(page),
        needAnnotations ? fetchCoursewareAnnotationsMap(imageId) : Promise.resolve(null)
      ]);
      if (state.screen !== 'Record' || session.page !== page) return;
      if (needAnnotations && savedData) {
        session.loadedImagePages.add(page);
        const list = savedData.strokes.get(1) || [];
        if (list.length) session.strokes.set(page, list);
        const imgList = savedData.images.get(1) || [];
        if (imgList.length) session.pageImages.set(page, imgList);
      }
      $('recordPageCanvas').hidden = true;
      $('recordBoard').hidden = true;
      $('recordHint').hidden = true;
      $('recordImageCanvas').hidden = false;
      renderRecordImageCanvas(image);
      session.board.setEnabled(true);
      session.board.replaceStrokes(session.strokes.get(page) || []);
      session.board.setImages(session.pageImages.get(page) || []);
      session.board.render();
      markRecordBaseDirty();
      return;
    }
    if (!session.pdf) return;
    const canvas = $('recordPageCanvas');
    const cached = session.pdfCache.get(page);
    if (cached) {
      blitCanvas(canvas, cached);
    } else {
      const offscreen = document.createElement('canvas');
      const edge = Math.min(1600, preferredCoursewareRenderEdge());
      await renderPdfPage(session.pdf, page, offscreen, edge);
      if (state.screen !== 'Record' || !session.pdf) {
        releaseCanvasBuffer(offscreen);
        return;
      }
      storeRecordPdfCache(page, offscreen, page);
      blitCanvas(canvas, offscreen);
    }
    if (state.screen !== 'Record') return;
    canvas.hidden = false;
    $('recordImageCanvas').hidden = true;
    $('recordBoard').hidden = true;
    $('recordHint').hidden = true;
    session.board.setEnabled(true);
    session.board.replaceStrokes(session.strokes.get(page) || []);
    session.board.setImages(session.pageImages.get(page) || []);
    session.board.render();
    if (session.mode === 'annotate' && session.item?.id) {
      storage.set(`prepPage.${session.item.id}`, String(page));
    }
    markRecordBaseDirty();
    scheduleRecordPdfPrefetch(session.pdf, page);
  } catch (error) {
    $('recordHint').hidden = false;
    $('recordHint').textContent = session.kind === 'image'
      ? `第 ${page} 张图片加载失败：${error.message || '未知错误'}`
      : `第 ${page} 页渲染失败`;
  } finally {
    session.rendering = false;
    updateRecordPageBar();
    refreshRecordBar();
    restoreRecordViewForCurrent();
  }
}

/** 拉取（并缓存）第 page 张图片 */
function loadRecordImage(page) {
  const session = recordSession;
  const cached = session.images.get(page);
  if (cached) return Promise.resolve(cached);
  const url = session.imageUrls[page - 1];
  if (!url) return Promise.reject(new Error('图片不存在'));
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      session.images.set(page, image);
      resolve(image);
    };
    image.onerror = () => reject(new Error('图片加载失败，请检查校园网络'));
    image.src = url;
  });
}

/**
 * 把当前图片按"整页放得下"画进画布，旋转在画布里完成。
 * 用画布而不是 CSS transform，是为了让标注画布拿到的内容矩形始终是正的。
 */
function renderRecordImageCanvas(image) {
  const session = recordSession;
  const canvas = $('recordImageCanvas');
  const stageRect = layoutRect($('recordStage'));
  if (!stageRect.width || !image.naturalWidth) return;
  const degrees = (((session.rotate.get(session.page) || 0) % 360) + 360) % 360;
  const sideways = degrees === 90 || degrees === 270;
  const contentWidth = sideways ? image.naturalHeight : image.naturalWidth;
  const contentHeight = sideways ? image.naturalWidth : image.naturalHeight;
  const scale = Math.min(stageRect.width / contentWidth, stageRect.height / contentHeight);
  const displayWidth = Math.max(1, Math.round(contentWidth * scale));
  const displayHeight = Math.max(1, Math.round(contentHeight * scale));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(displayWidth * dpr);
  canvas.height = Math.round(displayHeight * dpr);
  canvas.style.width = `${displayWidth}px`;
  canvas.style.height = `${displayHeight}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, displayWidth, displayHeight);
  // 旋转前的绘制盒子：转 90/270 时宽高互换
  const preWidth = sideways ? displayHeight : displayWidth;
  const preHeight = sideways ? displayWidth : displayHeight;
  ctx.save();
  ctx.translate(displayWidth / 2, displayHeight / 2);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.drawImage(image, -preWidth / 2, -preHeight / 2, preWidth, preHeight);
  ctx.restore();
}

/** 旋转图片：笔迹跟着一起转，避免写过的字贴在错的方位 */
function rotateRecordImage() {
  const session = recordSession;
  if (session.kind !== 'image') return;
  const degrees = (((session.rotate.get(session.page) || 0) + 90) % 360);
  session.rotate.set(session.page, degrees);
  rotateRecordStrokes(degrees % 180 === 90);
  const image = session.images.get(session.page);
  if (image) {
    renderRecordImageCanvas(image);
    session.board.render();
  }
  markRecordBaseDirty();
}

/** 归一化坐标绕中心旋转 90°（顺时针 / 逆时针） */
function rotateRecordStrokes(clockwise) {
  const board = recordSession.board;
  if (!board || board.count === 0) return;
  const transformed = board.currentStrokes().map((stroke) => ({
    ...stroke,
    points: stroke.points.map((point) => (clockwise
      ? { ...point, x: 1 - point.y, y: point.x }
      : { ...point, x: point.y, y: 1 - point.x }))
  }));
  board.replaceStrokes(transformed);
}

function updateRecordPageBar() {
  const session = recordSession;
  const unit = session.kind === 'image' ? '张' : '页';
  const label = $('recordPageLabel');
  const jumpable = session.kind === 'pdf' && session.pageCount > 1 && !session.whiteboardActive;
  label.textContent = `第 ${session.page} / ${session.pageCount} ${unit}${jumpable ? ' ▾' : ''}`;
  label.disabled = !jumpable;
  label.classList.toggle('is-jumpable', jumpable);
  $('recordPrevPage').disabled = session.page <= 1;
  $('recordNextPage').disabled = session.page >= session.pageCount;
  $('recordPageRow').hidden = session.whiteboardActive || session.pageCount <= 1;
  $('recordRotateButton').hidden = session.whiteboardActive || session.kind !== 'image';
  if (session.kind === 'image' && !session.whiteboardActive) {
    $('recordTitle').textContent = session.imageTitles[session.page - 1] || '图片';
  }
}

function recordJumpToPage(targetPage) {
  const session = recordSession;
  if (session.rendering || session.whiteboardActive) return;
  if (!session.pdf && session.kind !== 'image') return;
  const target = clamp(Number(targetPage) || 1, 1, session.pageCount);
  if (target === session.page) return;
  session.board?.endActiveStroke(true);
  flushCoursewareAnnotations();
  flushCoursewareImagesSave();
  const saved = session.board.currentStrokes();
  if (saved.length > 0) session.strokes.set(session.page, saved);
  else session.strokes.delete(session.page);
  const savedImgs = session.board.currentImages ? session.board.currentImages() : [];
  if (savedImgs.length > 0) session.pageImages.set(session.page, savedImgs);
  else session.pageImages.delete(session.page);
  session.page = target;
  renderRecordPage(target);
}

function recordGoToPage(delta) {
  recordJumpToPage(recordSession.page + delta);
}

async function switchPrepToMicroLesson() {
  const session = recordSession;
  if (session.mode !== 'annotate' || session.busy) return;
  if (!microLessonRecordingSupported()) {
    toast('当前设备暂不支持录制微课', { warn: true });
    return;
  }
  session.board?.endActiveStroke(true);
  await Promise.all([flushCoursewareAnnotations(), flushCoursewareImagesSave()]);
  const hasAnyPrep = (session.board?.count || 0) > 0
    || (session.board?.images?.length || 0) > 0
    || session.strokes.size > 0
    || session.pageImages.size > 0;
  let keepPrep = true;
  if (hasAnyPrep) {
    const choice = await showAppDialog({
      title: '转入微课录制',
      message: '已保存当前备课笔迹和插图，请选择录制起点：\n• 带笔迹和插图录制：保留当前笔迹与插图继续讲解\n• 全新空白录制：在无笔迹无插图的原课件上重新录制（不会删除已保存的备课内容）',
      confirmText: '带笔迹和插图录制',
      cancelText: '全新空白录制'
    });
    if (choice === null) return;
    keepPrep = choice === true;
  }
  session.mode = 'record';
  session.loadSavedPrep = keepPrep;
  $('recordActions').hidden = false;
  $('recordTimer').textContent = '00:00';
  $('recordTimer').classList.remove('is-recording', 'is-saved', 'is-saving', 'is-save-error');
  if (session.whiteboardActive) $('recordTitle').textContent = '白板';
  if (!keepPrep) {
    session.strokes.clear();
    session.pageImages.clear();
    session.board?.replaceStrokes([]);
    session.board?.setImages?.([]);
    session.board?.render();
    markRecordBaseDirty();
  }
  refreshRecordBar();
  toast('已切换到微课录制，点「开始录制」即可边写边讲');
}

/** 合成画布尺寸：按内容显示区域的宽高比，长边不超过 1280 */
/**
 * 录制取景 = 舞台上**可见且可书写**的整块区域。
 * 只取课件页面本身的话，页面四周（同样能落笔）的字不会进画面；
 * 现在按"所见即所录"，屏幕上能画的每一处都会被录进去。
 */
function recordFrameRect() {
  return recordRelativeRect($('recordStage'));
}

/**
 * 合成一帧录制画面。
 *
 * 老设备（如 iPad mini 4）上，每帧"清屏 + 页面 + 笔迹"三块整屏绘制太贵，会把主线程占满、
 * 写字发涩。这里改成增量合成：
 * - 背景层（底色 + 课件页 / 图片）只在换页、旋转、开始录制时重建并整屏画一次；
 * - 之后每帧只在当前笔画包围框内补画背景和笔迹，包含平滑与压感调整影响的旧点；
 * - 撤销 / 清空 / 橡皮这类"整块变了"的操作让笔迹层要求整屏重画。
 */
function drawRecordFrame() {
  const session = recordSession;
  const canvas = session.compose;
  const ctx = session.composeCtx;
  if (!canvas || !ctx) return;
  if (session.whiteboardActive) {
    session.infiniteBoard.draw();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = getWhiteboardPattern(session.bgPattern).bg; ctx.fillRect(0, 0, canvas.width, canvas.height);
    const source = $('recordInfiniteCanvas');
    const fit = Math.min(canvas.width / source.width, canvas.height / source.height);
    ctx.drawImage(source, (canvas.width - source.width * fit) / 2, (canvas.height - source.height * fit) / 2, source.width * fit, source.height * fit);
    session.composeDirty = false; session.lastComposeAt = performance.now();
    return;
  }
  session.board?.flushPendingRender();
  const stage = $('recordStage');
  const content = recordRelativeRect(stage);
  if (!content) return;
  const scale = Math.min(canvas.width / content.width, canvas.height / content.height);
  const offsetX = (canvas.width - content.width * scale) / 2;
  const offsetY = (canvas.height - content.height * scale) / 2;
  const annotation = $('recordAnnotationCanvas');

  if (session.baseDirty || !session.baseCanvas) {
    rebuildRecordBase(session, content, scale, offsetX, offsetY);
  }

  const board = session.board;
  const ink = board?.takeInkDirty ? board.takeInkDirty() : 'full';
  if (ink === null && !session.baseFullDraw) {
    // 画面没变（例如只是按了一下还没落笔）：不合成，视频轨沿用上一帧。
    // 但每 300ms 整屏重贴一次，保证录制器一直有新帧、成片时间轴不卡住。
    const now = performance.now();
    if (now - (session.lastIdlePaintAt || 0) >= 300) {
      session.lastIdlePaintAt = now;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(session.baseCanvas, 0, 0, canvas.width, canvas.height);
      if (annotation) ctx.drawImage(annotation, 0, 0, canvas.width, canvas.height);
    }
    session.composeDirty = false;
    session.lastComposeAt = now;
    return;
  }

  const full = ink === 'full' || session.baseFullDraw;
  if (full) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(session.baseCanvas, 0, 0, canvas.width, canvas.height);
    if (annotation) {
      ctx.drawImage(annotation, 0, 0, canvas.width, canvas.height);
    }
    session.baseFullDraw = false;
  } else {
    const stageRect = layoutRect(stage);
    const annRel = recordRelativeRect(annotation);
    if (!annRel || annRel.width <= 0 || annRel.height <= 0) {
      session.composeDirty = false;
      session.lastComposeAt = performance.now();
      return;
    }
    // 与整屏合成使用同一个映射；输出尺寸取整后，横纵比例可能略有不同。
    const scaleX = canvas.width / annRel.width;
    const scaleY = canvas.height / annRel.height;
    const left = stageRect.left + annRel.left;
    const top = stageRect.top + annRel.top;
    const dx = Math.max(0, Math.floor((ink.left - left) * scaleX) - 2);
    const dy = Math.max(0, Math.floor((ink.top - top) * scaleY) - 2);
    const right = Math.min(canvas.width, Math.ceil((ink.right - left) * scaleX) + 2);
    const bottom = Math.min(canvas.height, Math.ceil((ink.bottom - top) * scaleY) + 2);
    // 只裁剪重画范围，不把原始笔迹小块拉伸到补边、取整后的目标矩形。
    // 保持整幅贴图的采样位置，避免落笔时局部错位、抬笔整屏刷新后又恢复。
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(dx, dy, Math.max(0, right - dx), Math.max(0, bottom - dy));
    ctx.clip();
    ctx.drawImage(session.baseCanvas, 0, 0, canvas.width, canvas.height);
    ctx.drawImage(annotation, 0, 0, canvas.width, canvas.height);
    ctx.restore();
  }
  // 这一帧已经合成完：清掉脏标记，下一帧只有在画面真的变了时才重画
  session.composeDirty = false;
  session.lastComposeAt = performance.now();
}

/** 重建录制背景层：底色 + 当前课件页 / 图片（不含笔迹） */
function rebuildRecordBase(session, content, scale, offsetX, offsetY) {
  const canvas = session.compose;
  if (!canvas) return;
  if (!session.baseCanvas) {
    session.baseCanvas = document.createElement('canvas');
    session.baseCtx = session.baseCanvas.getContext('2d', { alpha: false });
  }
  const base = session.baseCanvas;
  if (base.width !== canvas.width || base.height !== canvas.height) {
    base.width = canvas.width;
    base.height = canvas.height;
  }
  const ctx = session.baseCtx;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = session.item ? '#000000' : '#ffffff';
  ctx.fillRect(0, 0, base.width, base.height);
  ctx.save();
  ctx.translate(offsetX, offsetY);
  ctx.scale(scale, scale);
  ctx.translate(-content.left, -content.top);
  const page = $('recordPageCanvas');
  const pageRect = recordRelativeRect(page);
  if (pageRect && !page.hidden) ctx.drawImage(page, pageRect.left, pageRect.top, pageRect.width, pageRect.height);
  const imageCanvas = $('recordImageCanvas');
  const imageRect = recordRelativeRect(imageCanvas);
  if (imageRect && !imageCanvas.hidden) {
    ctx.drawImage(imageCanvas, imageRect.left, imageRect.top, imageRect.width, imageRect.height);
  }
  ctx.restore();
  session.baseDirty = false;
  session.baseFullDraw = true;
}

/** 背景层需要重建（换页、旋转、开始录制、画面尺寸变化） */
function markRecordBaseDirty() {
  recordSession.baseDirty = true;
  recordSession.composeDirty = true;
}

async function startRecordRecording() {
  const session = recordSession;
  if (session.recorder || session.busy) return;
  const content = recordFrameRect();
  if (!content) {
    toast('画面还没有准备好，请稍后再试', { warn: true });
    return;
  }
  // 录课前若关闭了「显示笔位置」，弹窗提醒开启，方便学生看清老师当前讲解的位置
  if (!showPenPosition()) {
    session.busy = true;
    refreshRecordBar();
    let choice = null;
    try {
      choice = await showAppDialog({
        title: '建议开启「显示笔位置」',
        message: '当前「显示笔位置」选项已关闭。录课时开启笔位置指示，学生能清楚看到老师当前讲解和指向的位置，录课效果会更好。\n\n是否立即开启并开始录制？',
        confirmText: '开启并开始录制',
        cancelText: '暂不开启，直接录制'
      });
    } finally {
      session.busy = false;
      refreshRecordBar();
    }
    if (choice === null || state.screen !== 'Record') return;
    if (choice === true) {
      setShowPenPosition(true);
      syncPenPositionUI();
      toast('已开启「显示笔位置」');
    }
  }
  const size = recordFrameSize(content.width, content.height);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  session.compose = canvas;
  session.composeCtx = ctx;
  session.baseCanvas = null;
  session.baseDirty = true;
  session.baseFullDraw = true;
  session.composeDirty = true;
  session.lastComposeAt = 0;
  session.busy = true;
  refreshRecordBar();
  try {
    const stream = canvas.captureStream(RECORD_FPS);
    const recorder = new MicroLessonRecorder({
      canvas,
      stream,
      drawFrame: drawRecordFrame,
      shouldDraw: recordComposeNeeded,
      fps: RECORD_FPS
    });
    const audio = await recorder.start();
    if (state.screen !== 'Record') {
      recorder.cancel();
      return;
    }
    session.recorder = recorder;
    if (!audio) toast('没有麦克风权限，这段微课只有画面', { warn: true });
    startRecordTimer();
  } catch (error) {
    toast(error.message || '无法开始录制', { warn: true });
  } finally {
    session.busy = false;
    refreshRecordBar();
  }
}

function startRecordTimer() {
  stopRecordTimer();
  const tick = () => {
    const ms = recordSession.recorder?.durationMs || 0;
    $('recordTimer').textContent = formatRecordTime(ms);
  };
  tick();
  recordSession.timerId = window.setInterval(tick, 500);
}

function stopRecordTimer() {
  if (recordSession.timerId) {
    window.clearInterval(recordSession.timerId);
    recordSession.timerId = 0;
  }
}

function formatRecordTime(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const minutes = String(Math.floor(total / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function closeRecordPopovers() {
  const pairs = [
    [$('recordColorPopover'), $('recordColorButton')],
    [$('recordArcPopover'), $('recordArcButton')]
  ];
  for (const [pop, trigger] of pairs) {
    if (pop && !pop.hidden) pop.hidden = true;
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  }
}

function positionRecordPopover(popover, trigger) {
  if (!popover || !trigger) return;
  const tr = trigger.getBoundingClientRect();
  const pr = popover.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth || 360;
  const vh = window.innerHeight || document.documentElement.clientHeight || 640;
  const pad = 8;
  const inRightRail = tr.left > vw * 0.62 && vh <= 500 && vw > vh;
  let left;
  let top;
  if (inRightRail) {
    left = tr.left - pr.width - 8;
    top = tr.top + (tr.height - pr.height) / 2;
  } else {
    left = tr.left + (tr.width - pr.width) / 2;
    top = tr.top - pr.height - 8;
    if (top < pad) top = tr.bottom + 8;
  }
  left = Math.max(pad, Math.min(vw - pr.width - pad, left));
  top = Math.max(pad, Math.min(vh - pr.height - pad, top));
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
}

function toggleRecordPopover(popover, trigger) {
  if (!popover || !trigger) return;
  const opening = popover.hidden;
  closeRecordPopovers();
  if (!opening) return;
  popover.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  positionRecordPopover(popover, trigger);
}

function syncRecordArcHint() {
  const hint = $('recordArcHint');
  const textEl = $('recordArcHintText');
  if (!hint || !textEl) return;
  const board = recordSession.board;
  const mode = board?.arcMode;
  const show = state.screen === 'Record' && Boolean(mode) && Boolean(board?.penMode) && !board?.eraser && !board?.editImages;
  hint.hidden = !show;
  if (show) {
    const penLabel = PEN_TYPE_LABELS[board.penType] || PEN_TYPE_LABELS[state.penType] || '钢笔';
    const raw = board.arcTool?.getStatusText?.() || (mode === 'center-radius' ? '圆心圆弧：点击圆心' : '三点圆弧：点击起点');
    textEl.textContent = raw.replace('：', `（${penLabel}）：`);
  }
}

function refreshRecordBar() {
  scheduleRecordMinimap();
  const session = recordSession;
  const board = session.board;
  const recorder = session.recorder;
  const recording = recorder?.recording === true;
  const paused = recorder?.paused === true;
  const active = recording || paused;
  $('recordToggle').textContent = recording ? '暂停录制' : paused ? '继续录制' : '开始录制';
  $('recordToggle').classList.toggle('is-recording', recording);
  $('recordToggle').disabled = session.busy;
  $('recordRestart').disabled = !active || session.busy;
  $('recordFinish').disabled = !active || session.busy;
  $('recordTimer').classList.toggle('is-recording', recording);
  const whiteboard = !!session.whiteboardActive;
  $('recordWhiteboardButton').hidden = session.mode === 'annotate' || !session.item;
  const wbLabel = whiteboard ? '返回课件' : '白板';
  $('recordWhiteboardButton').textContent = wbLabel;
  $('recordWhiteboardButton').title = wbLabel;
  $('recordWhiteboardButton').setAttribute('aria-label', wbLabel);
  $('recordWhiteboardButton').classList.toggle('is-active', whiteboard);
  $('recordWhiteboardButton').disabled = session.rendering || session.busy;
  $('recordInsertImage').hidden = false;
  const insertLabel = session.mode === 'annotate' ? '插图/微课' : '插入图片';
  $('recordInsertImage').textContent = insertLabel;
  $('recordInsertImage').title = insertLabel;
  $('recordInsertImage').setAttribute('aria-label', insertLabel);
  $('recordEditImage').hidden = !(board?.images?.length > 0);
  if ($('recordPageVideosBtn')) {
    const pageVids = videosOnCurrentRecordPage();
    $('recordPageVideosBtn').hidden = session.mode !== 'annotate' || whiteboard || pageVids.length === 0;
    if (pageVids.length > 0) {
      const vidLabel = pageVids.length > 1 ? `▶ 本页视频(${pageVids.length})` : '▶ 本页视频';
      $('recordPageVideosBtn').textContent = vidLabel;
      $('recordPageVideosBtn').title = vidLabel;
      $('recordPageVideosBtn').setAttribute('aria-label', vidLabel);
    }
  }
  const canChangePattern = whiteboard || session.mode === 'annotate';
  if ($('recordBgPattern')) {
    const curPat = getWhiteboardPattern(session.bgPattern);
    $('recordBgPattern').hidden = !canChangePattern;
    $('recordBgPattern').disabled = session.busy || session.rendering;
    $('recordBgPattern').classList.toggle('is-active', curPat.id !== 'blank');
    $('recordBgPattern').title = `白板底纹：${curPat.name}（${curPat.subject}）`;
  }
  if ($('recordChalkWhite')) {
    const showChalk = getWhiteboardPattern(session.bgPattern).isDark || board?.color === '#FFFFFF';
    $('recordChalkWhite').hidden = !showChalk;
  }
  const canInsertPage = session.mode === 'annotate' && !whiteboard && (
    session.kind === 'whiteboard' || session.kind === 'pdf' || session.kind === 'image'
  );
  const canDeletePage = session.mode === 'annotate' && !whiteboard && session.kind === 'pdf';
  if ($('recordInsertPage')) {
    $('recordInsertPage').hidden = !canInsertPage;
    $('recordInsertPage').disabled = session.busy || session.rendering;
  }
  if ($('recordDeletePage')) {
    $('recordDeletePage').hidden = !canDeletePage;
    $('recordDeletePage').disabled = session.busy || session.rendering || session.pageCount <= 1;
  }
  $('recordResetBoard').hidden = !whiteboard;
  const editingImg = !!board?.editImages;
  $('recordImageTools').hidden = !editingImg;
  if (editingImg) {
    const hasSel = !!board?.selected;
    for (const id of ['recordImageSmaller', 'recordImageLarger', 'recordImageRotate', 'recordImageCrop', 'recordImageDelete']) {
      if ($(id)) $(id).disabled = !hasSel;
    }
  }
  if ($('recordToMicroLesson')) {
    $('recordToMicroLesson').hidden = session.mode !== 'annotate' || !microLessonRecordingSupported();
  }
  if (board) {
    $('recordColors')
      .querySelectorAll('.annotation-color')
      .forEach((dot) => dot.classList.toggle('is-active', !board.eraser && dot.dataset.color === board.color));
    if ($('recordColorSwatch')) {
      $('recordColorSwatch').style.setProperty('--swatch-color', board.color || '#D00000');
    }
    if ($('recordColorButton')) {
      const activeDot = $('recordColors')?.querySelector(`.annotation-color[data-color="${board.color}"]`);
      const colorName = activeDot?.getAttribute('aria-label') || '当前颜色';
      $('recordColorButton').title = `画笔颜色：${colorName}（点击展开选择）`;
      $('recordColorButton').setAttribute('aria-label', `画笔颜色：${colorName}（点击展开选择）`);
    }
    $('recordEraserButton').classList.toggle('is-active', board.eraser);
    updatePenTypeButtons($('recordPenBar'), board);
    const arcMode = board.arcMode || null;
    if ($('recordArcButton')) {
      const arcShort = arcMode === 'three-point'
        ? '三点圆弧'
        : arcMode === 'center-radius'
          ? '圆心圆弧'
          : '圆弧';
      const arcLabel = arcMode === 'three-point'
        ? '绘制圆弧：三点圆弧（点击切换/退出）'
        : arcMode === 'center-radius'
          ? '绘制圆弧：圆心半径（点击切换/退出）'
          : '绘制圆弧（三点 / 圆心半径）';
      if ($('recordArcLabel')) $('recordArcLabel').textContent = arcShort;
      $('recordArcButton').classList.toggle('is-active', Boolean(arcMode));
      $('recordArcButton').setAttribute('aria-pressed', String(Boolean(arcMode)));
      $('recordArcButton').title = arcLabel;
      $('recordArcButton').setAttribute('aria-label', arcLabel);
    }
    $('recordArcPopover')?.querySelectorAll('[data-arc-mode]').forEach((btn) => {
      const activeMode = btn.dataset.arcMode === arcMode;
      btn.classList.toggle('is-active', activeMode);
      btn.setAttribute('aria-pressed', String(activeMode));
    });
    if ($('recordArcExitOption')) $('recordArcExitOption').hidden = !arcMode;
    const hasStrokes = board.count > 0;
    $('recordUndoButton').disabled = !hasStrokes && !board.arcTool?.inProgress;
    if ($('recordRedoButton')) $('recordRedoButton').disabled = !board.canRedo;
    $('recordClearButton').disabled = !hasStrokes;
    const isStylusOnly = stylusOnly();
    if (isStylusOnly && !board.penMode && !board.editImages) {
      board.setPenMode(true);
    }
    const penMode = board.penMode;
    const penBtn = $('recordPenButton');
    penBtn.hidden = isStylusOnly;
    penBtn.textContent = penMode ? '手势' : '画笔';
    const penLabel = penMode ? '切换为手势（当前为书写）' : '切换为画笔（当前为手势）';
    penBtn.title = penLabel;
    penBtn.setAttribute('aria-label', penLabel);
    penBtn.setAttribute('aria-pressed', String(penMode));
    penBtn.classList.toggle('is-active', penMode);
    syncRecordCanvas();
    syncRecordArcHint();
  }
  syncRecordFloatTools();
}

function syncRecordCanvas() {
  const board = recordSession.board;
  const canvas = $('recordAnnotationCanvas');
  if (!board || !canvas) return;
  canvas.hidden = recordSession.whiteboardActive || !(board.enabled || board.count > 0 || (board.images?.length || 0) > 0);
  $('recordInfiniteCanvas').hidden = !recordSession.whiteboardActive;
  canvas.classList.toggle('is-pen', board.penMode || board.editImages);
  scheduleRecordMinimap();
}

async function finishRecord() {
  const session = recordSession;
  const recorder = session.recorder;
  if (!recorder) {
    exitRecord();
    return;
  }
  if (session.busy) return;
  const wasPaused = recorder.paused;
  session.busy = true;
  recorder.pause();
  refreshRecordBar();
  const save = await showAppDialog({ title: '保存这段微课？', message: `已录制 ${formatRecordTime(recorder.durationMs)}。关闭提示可继续录制。`, confirmText: '保存微课', cancelText: '放弃录制' });
  if (session.recorder !== recorder) return;
  if (save === null) {
    session.busy = false;
    if (!wasPaused) recorder.resume();
    refreshRecordBar();
    return;
  }
  if (save === false) {
    session.busy = false;
    discardRecord();
    return;
  }
  session.busy = true;
  refreshRecordBar();
  const result = await recorder.stop();
  if (session.recorder !== recorder) return;
  session.recorder = null;
  stopRecordTimer();
  session.busy = false;
  if (!result || !result.blob || result.blob.size === 0) {
    toast('微课生成失败，请重试', { warn: true });
    refreshRecordBar();
    return;
  }
  // 先落盘（下载到「文件」+ 存进浏览器自己的微课库），再弹窗给「分享到其他软件」的入口
  const file = buildRecordFile(result);
  session.savedFile = file;
  const saved = saveRecordRecording(file);
  await rememberRecordInLibrary(file, result);
  showRecordSavedDialog(file, result, saved);
  // 同时往服务器传一份，传完课件列表里就能直接播放
  uploadRecordSilently(file);
}

/** 后台静默上传成片到课件列表（不弹进度遮罩，失败也不打断老师） */
async function uploadRecordSilently(file) {
  if (!state.coursewareClient || !state.token) return;
  const info = $('recordSavedInfo');
  const appendInfo = (text) => {
    if (info && !$('recordSavedDialog').hidden) info.textContent = `${info.textContent}\n${text}`;
  };
  try {
    await state.coursewareClient.upload(file);
    appendInfo('已上传到课件列表，连上大屏就能直接播放。');
    toast('微课已上传到课件列表');
  } catch (error) {
    console.warn('微课上传失败', error);
    appendInfo('上传课件列表没成功，可稍后在课件管理里用「本地上传」补传。');
  }
}
/** 微课默认名称：微课 + 课件名（白板 / 图片名）+ 日期时间 */
function recordEntryTitle() {
  const session = recordSession;
  let source = '白板';
  if (session.kind === 'image') source = session.imageTitles[session.page - 1] || '图片';
  else if (session.item) source = session.item.title || session.item.fileName || '课件';
  const stamp = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `微课 ${source} ${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())}`
    + ` ${pad(stamp.getHours())}:${pad(stamp.getMinutes())}`;
}

async function rememberRecordInLibrary(file, result) {
  if (!microLessonLibrary.supported()) return;
  try {
    await microLessonLibrary.add({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      title: recordEntryTitle(),
      name: file.name,
      size: file.size,
      durationMs: result.durationMs,
      createdAt: Date.now(),
      blob: file
    });
  } catch (error) {
    toast(`本地微课库保存失败：${error.message || '存储空间不足'}`, { warn: true, duration: 3500 });
  }
}

function normalizeRecordMime(rawMime, fileName = '') {
  const base = String(rawMime || '').split(';')[0].trim().toLowerCase();
  if (base && base !== 'application/octet-stream') return base;
  return /\.webm$/i.test(String(fileName || '')) ? 'video/webm' : 'video/mp4';
}

function sanitizeRecordFileName(rawName, mime = 'video/mp4') {
  const clean = String(rawName || '')
    .replace(/[\\/:*?"<>|\r\n]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  const ext = /webm/i.test(mime) ? 'webm' : 'mp4';
  if (!clean) return `微课.${ext}`;
  return /\.(mp4|webm)$/i.test(clean) ? clean : `${clean}.${ext}`;
}

function toShareableRecordFile(blobOrFile, rawName, rawMime) {
  const mime = normalizeRecordMime(rawMime || blobOrFile?.type, rawName || blobOrFile?.name);
  const name = sanitizeRecordFileName(rawName || blobOrFile?.name, mime);
  return new File([blobOrFile], name, { type: mime });
}

function hasNativeFileShare() {
  return typeof window.MyClassNative?.shareBlob === 'function';
}

function buildRecordFile(result) {
  const mime = normalizeRecordMime(result.mimeType);
  const extension = /webm/i.test(mime) ? 'webm' : 'mp4';
  // 文件名就是微课名称（服务器按它给课件列表取标题），去掉冒号等非法字符以兼容微信/QQ/钉钉转发
  const name = sanitizeRecordFileName(`${recordEntryTitle()}.${extension}`, mime);
  return new File([result.blob], name, { type: mime });
}

/** 保存成片：走浏览器下载（iOS 上落到「文件」的下载项），不经过服务器 */
function saveRecordRecording(file) {
  try {
    downloadRecordFile(file);
    return true;
  } catch {
    return false;
  }
}

function downloadRecordFile(file) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** 保存完成后的小窗：可直接分享到微信等其他软件，点「完成」回列表 */
function showRecordSavedDialog(file, result, saved) {
  $('recordSavedInfo').textContent =
    `${formatRecordTime(result.durationMs)} · ${formatBytes(file.size)}`
    + (result.audioEnabled ? ' · 含麦克风声音' : ' · 只有画面')
    + (saved ? '' : ' · 未能自动保存，请用「分享」选择保存位置');
  $('recordSavedDialog').hidden = false;
  $('recordShareButton').hidden = !recordCanShareFiles();
}

function hideRecordSavedDialog() {
  $('recordSavedDialog').hidden = true;
}

function recordCanShareFiles() {
  if (!recordSession.savedFile) return false;
  if (hasNativeFileShare()) return true;
  if (typeof navigator.share !== 'function') return false;
  try {
    const shareFile = toShareableRecordFile(recordSession.savedFile);
    return typeof navigator.canShare !== 'function'
      || navigator.canShare({ files: [shareFile] });
  } catch {
    return false;
  }
}

async function shareMicroLessonFile(blobOrFile, rawName, title = '') {
  const shareFile = toShareableRecordFile(blobOrFile, rawName, blobOrFile?.type);
  if (hasNativeFileShare()) {
    const blobUrl = URL.createObjectURL(shareFile);
    try {
      window.MyClassNative.shareBlob(blobUrl, shareFile.name, shareFile.type);
    } finally {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 180000);
    }
    return;
  }
  if (typeof navigator.share === 'function') {
    let canShare = true;
    try {
      canShare = typeof navigator.canShare !== 'function' || navigator.canShare({ files: [shareFile] });
    } catch {
      canShare = false;
    }
    if (canShare) {
      try {
        await navigator.share({ files: [shareFile], title: title || shareFile.name });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
  }
  downloadRecordFile(shareFile);
  toast(window.MyClassNative
    ? '已保存到相册/影片/MyClass（升级新版 App 可直接一键转发到微信/QQ/钉钉）'
    : '已保存到手机，当前浏览器不支持直接分享文件', { duration: 4000 });
}

/** 分享到其他软件：系统分享面板（微信 / QQ / 钉钉 / 存储到文件…） */
async function shareRecordFile() {
  const file = recordSession.savedFile;
  if (!file) {
    hideRecordSavedDialog();
    exitRecord();
    return;
  }
  await shareMicroLessonFile(file, file.name, file.name);
}

// ------------------------------------------------- "已存微课"：播放 / 删除 / 转发

let recordLibraryUrl = '';

async function openRecordLibrary() {
  $('recordLibraryDialog').hidden = false;
  const list = $('recordLibraryList');
  list.innerHTML = '<p class="list-empty">正在读取…</p>';
  $('recordLibraryHint').textContent = '点标题播放，可删除或转发给其他人。';
  resetRecordLibraryPlayer();
  try {
    const entries = await microLessonLibrary.list();
    renderRecordLibrary(entries);
  } catch (error) {
    list.innerHTML = `<p class="list-empty">${error.message || '读取微课库失败'}</p>`;
  }
}

function closeRecordLibrary() {
  $('recordLibraryDialog').hidden = true;
  resetRecordLibraryPlayer();
}

function resetRecordLibraryPlayer() {
  const video = $('recordLibraryVideo');
  video.pause();
  video.removeAttribute('src');
  video.load();
  video.hidden = true;
  if (recordLibraryUrl) {
    URL.revokeObjectURL(recordLibraryUrl);
    recordLibraryUrl = '';
  }
}

function renderRecordLibrary(entries) {
  const list = $('recordLibraryList');
  list.innerHTML = '';
  if (!entries || entries.length === 0) {
    list.innerHTML = '<p class="list-empty">还没有保存过微课。录完点「完成 → 保存」就会出现在这里。</p>';
    $('recordLibraryHint').textContent = '已存的微课会一直留在这里，直到你手动删除。';
    return;
  }
  entries.forEach((entry) => {
    const row = document.createElement('div');
    row.className = 'record-library-row';
    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'record-library-main';
    main.innerHTML = '<span class="record-library-title"></span><span class="record-library-meta"></span>';
    main.querySelector('.record-library-title').textContent = entry.title || '微课';
    main.querySelector('.record-library-meta').textContent =
      `${formatBytes(entry.size)} · ${formatRecordTime(entry.durationMs)} · ${formatDate(entry.createdAt)}`;
    main.addEventListener('click', () => playRecordLibraryEntry(entry));
    const share = document.createElement('button');
    share.type = 'button';
    share.className = 'tool';
    share.textContent = '转发';
    share.addEventListener('click', () => shareRecordLibraryEntry(entry));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'tool';
    remove.textContent = '删除';
    remove.addEventListener('click', () => deleteRecordLibraryEntry(entry));
    row.append(main, share, remove);
    list.appendChild(row);
  });
}

function playRecordLibraryEntry(entry) {
  const video = $('recordLibraryVideo');
  resetRecordLibraryPlayer();
  recordLibraryUrl = URL.createObjectURL(entry.blob);
  video.src = recordLibraryUrl;
  video.hidden = false;
  video.play().catch(() => {});
}

async function shareRecordLibraryEntry(entry) {
  await shareMicroLessonFile(entry.blob, entry.name || '微课.mp4', entry.title || entry.name || '微课');
}

async function deleteRecordLibraryEntry(entry) {
  if (await showAppDialog({ title: '删除微课', message: `删除《${entry.title || '微课'}》？删除后不能恢复。`, confirmText: '删除', danger: true }) !== true) return;
  try {
    await microLessonLibrary.remove(entry.id);
    const entries = await microLessonLibrary.list();
    renderRecordLibrary(entries);
    toast('已删除');
  } catch (error) {
    toast(error.message || '删除失败', { warn: true });
  }
}

async function restartRecordRecording() {
  const session = recordSession;
  const recorder = session.recorder;
  if (!recorder || session.busy) return;
  const wasPaused = recorder.paused;
  session.busy = true;
  recorder.pause();
  refreshRecordBar();
  const restart = await showAppDialog({ title: '重新录制？', message: '将丢弃当前这段微课，从现在的画面重新开始。', confirmText: '重新录制', cancelText: '保留当前录制', danger: true });
  if (session.recorder !== recorder) return;
  session.busy = false;
  if (restart !== true) {
    if (!wasPaused) recorder.resume();
    refreshRecordBar();
    return;
  }
  recorder.cancel();
  session.recorder = null;
  stopRecordTimer();
  $('recordTimer').textContent = '00:00';
  await startRecordRecording();
}

function discardRecord() {
  recordSession.recorder?.cancel();
  recordSession.recorder = null;
  stopRecordTimer();
  toast('已放弃这段录制');
  exitRecord();
}

function hasAnyPrepContent(session) {
  if ((session.board?.count || 0) > 0) return true;
  if (Array.isArray(session.board?.images) && session.board.images.length > 0) return true;
  if (Array.isArray(session.pageVideos) && session.pageVideos.length > 0) return true;
  for (const [page, list] of session.strokes.entries()) {
    if (page === session.page) continue;
    if (Array.isArray(list) && list.length > 0) return true;
  }
  for (const [page, list] of session.pageImages.entries()) {
    if (page === session.page) continue;
    if (Array.isArray(list) && list.length > 0) return true;
  }
  return false;
}

function exitRecord() {
  const session = recordSession;
  session.resetPanInput?.();
  clearTimeout(session.viewSaveTimer);
  session.viewSaveTimer = 0;
  session.pendingViewSave = null;
  session.instantViewSnapshot = null;
  session.pendingResizeAnchor = null;
  setRecordFullscreen(false);
  const wasAnnotate = session.mode === 'annotate';
  session.board?.endActiveStroke(true);
  const draft = wasAnnotate ? session.whiteboardDraft : null;
  const discardEmptyDraft = Boolean(draft) && !hasAnyPrepContent(session);
  let finalizePromise = Promise.resolve();
  if (discardEmptyDraft) {
    // 空白白板（含写后全部清空/撤销且无插图）：取消待提交定时保存，等在途创建/保存结束后直接删除该空白课件。
    clearTimeout(session.annotationsSaveTimer);
    session.annotationsSaveTimer = 0;
    clearTimeout(session.pageImagesSaveTimer);
    session.pageImagesSaveTimer = 0;
    const pending = [session.saveChain, draft.promise].filter(Boolean);
    const client = state.coursewareClient;
    finalizePromise = Promise.allSettled(pending).then(async () => {
      const emptyId = draft.itemId;
      if (!emptyId || !client) return;
      try {
        await client.remove(emptyId);
        recordListItems = recordListItems.filter((it) => it.id !== emptyId);
        coursewareListState.items = coursewareListState.items.filter((it) => it.id !== emptyId);
        try { storage.remove(`prepPage.${emptyId}`); } catch { /* ignore */ }
      } catch {
        /* 删除失败时不阻塞返回 */
      }
    });
  } else {
    finalizePromise = Promise.all([
      flushCoursewareAnnotations(),
      flushCoursewareImagesSave()
    ]);
  }
  hideRecordSavedDialog();
  session.recorder?.cancel();
  session.recorder = null;
  stopRecordTimer();
  session.board?.reset();
  session.board?.setEnabled(false);
  session.infiniteBoard?.destroy(); session.infiniteBoard = null; session.whiteboardActive = false;
  session.whiteboardDraft = null;
  session.board = session.pageBoard;
  clearRecordPdfCache();
  if (session.pdf) destroyPdfDocument(session.pdf);
  session.pdf = null;
  session.strokes.clear();
  session.pageImages.clear();
  session.pageVideos = [];
  session.videoConversion = null;
  if ($('recordVideoPickerDialog')) $('recordVideoPickerDialog').hidden = true;
  if ($('recordPageVideosDialog')) $('recordPageVideosDialog').hidden = true;
  for (const vidId of ['recordVideoPickerPreview', 'recordPageVideosPlayer']) {
    const p = $(vidId);
    if (p) {
      try { p.pause(); p.removeAttribute('src'); p.load(); } catch {}
      p.hidden = true;
    }
  }
  session.loadedImagePages.clear();
  session.images.clear();
  session.rotate.clear();
  session.imageIds = [];
  session.imageUrls = [];
  session.imageTitles = [];
  session.savedFile = null;
  session.item = null;
  session.mapping = null;
  session.kind = 'whiteboard';
  session.page = 1;
  session.pageCount = 1;
  session.compose = null;
  session.composeCtx = null;
  session.busy = false;
  closeRecordPopovers();
  session.pageBoard?.setArcMode?.(null);
  session.infiniteBoard?.setArcMode?.(null);
  if ($('recordArcHint')) $('recordArcHint').hidden = true;
  recordQuickPagePicker?.close();
  $('recordPageCanvas').hidden = true;
  $('recordImageCanvas').hidden = true;
  $('recordBoard').hidden = true;
  $('recordInfiniteCanvas').hidden = true;
  $('recordImageTools').hidden = true;
  $('recordMinimap').hidden = true;
  if ($('recordInsertDialog')) $('recordInsertDialog').hidden = true;
  $('recordActions').hidden = false;
  $('recordTimer').textContent = '00:00';
  $('recordTimer').classList.remove('is-recording', 'is-saved', 'is-saving', 'is-save-error');
  if (wasAnnotate) {
    void finalizePromise.finally(() => {
      openMicroLessonList();
    });
  } else {
    openMicroLessonList();
  }
}

function resetRecordViewport() {
  recordSession.view={x:0,y:0,zoom:1};
  recordSession.instantViewSnapshot=null;
  for(const id of ['recordPageCanvas','recordImageCanvas','recordBoard'])$(id).style.transform='';
  scheduleRecordMinimap();
}

function captureRecordPicture() {
  const s = recordSession;
  s.board?.endActiveStroke(true);
  // The live pointer is a tool indicator, not part of the inserted illustration.
  const penMode = s.board.penMode;
  s.board.setPenMode(false);
  s.board.setPenMode(penMode);
  const saved = { compose: s.compose, composeCtx: s.composeCtx, baseCanvas: s.baseCanvas, baseCtx: s.baseCtx };
  const picture = document.createElement('canvas'), rect = recordFrameRect();
  const size = recordFrameSize(rect.width, rect.height);
  picture.width = size.width; picture.height = size.height;
  try {
    s.compose = picture; s.composeCtx = picture.getContext('2d'); s.baseCanvas = null; s.baseDirty = true;
    drawRecordFrame();
  } finally { Object.assign(s, saved); markRecordBaseDirty(); }
  return picture;
}

function setRecordWhiteboard(active, picture = null) {
  const s = recordSession;
  s.board?.endActiveStroke(true);
  if (active && !s.whiteboardActive) s.sourcePenMode = s.pageBoard.penMode;
  s.whiteboardActive = active;
  s.board = active ? s.infiniteBoard : s.pageBoard;
  s.infiniteBoard.setEnabled(active); s.pageBoard.setEnabled(!active);
  if (!active) s.pageBoard.setPenMode(s.sourcePenMode ?? true);
  $('recordPageCanvas').hidden = active || s.kind !== 'pdf';
  $('recordImageCanvas').hidden = active || s.kind !== 'image';
  $('recordBoard').hidden = true;
  $('recordHint').hidden = true;
  $('recordTitle').textContent = active ? '白板' : s.item?.title || '课件';
  if (picture) s.infiniteBoard.addImage(picture);
  s.board.render(); markRecordBaseDirty(); updateRecordPageBar(); refreshRecordBar();
}

function bindRecordTools() {
  const session = recordSession;
  bindRecordMinimap();
  bindRecordFloatTools();
  $('recordFullscreenButton').addEventListener('click', () => {
    setRecordFullscreen(!$('viewRecord').classList.contains('is-fullscreen-writing'));
  });
  $('recordTimer').addEventListener('click', () => {
    if (session.mode === 'annotate') void retryFailedAnnotateSaves();
  });
  $('recordWhiteboardButton').addEventListener('click', () => {
    if (session.rendering || session.busy) return;
    if (session.whiteboardActive) setRecordWhiteboard(false);
    else setRecordWhiteboard(true, session.mode === 'record' ? captureRecordPicture() : null);
  });
  const currentImageBoard = () => (session.whiteboardActive ? session.infiniteBoard : session.pageBoard);
  let videoPickerPreviewUrl = '';
  function resetVideoPickerPreview() {
    const player = $('recordVideoPickerPreview');
    if (player) {
      try { player.pause(); player.removeAttribute('src'); player.load(); } catch {}
      player.hidden = true;
    }
    if (videoPickerPreviewUrl) {
      URL.revokeObjectURL(videoPickerPreviewUrl);
      videoPickerPreviewUrl = '';
    }
  }
  function closeVideoPickerDialog() {
    if ($('recordVideoPickerDialog')) $('recordVideoPickerDialog').hidden = true;
    resetVideoPickerPreview();
  }
  function closePageVideosDialog() {
    if ($('recordPageVideosDialog')) $('recordPageVideosDialog').hidden = true;
    const player = $('recordPageVideosPlayer');
    if (player) {
      try { player.pause(); player.removeAttribute('src'); player.load(); } catch {}
      player.hidden = true;
    }
  }

  async function insertVideoIntoCurrentPage({ file = null, sourceCoursewareId = '', title = '' } = {}) {
    if (session.mode !== 'annotate' || session.whiteboardActive) {
      toast('请在手写备课的课件页中插入视频或微课', { warn: true });
      return false;
    }
    if (!state.apiBase || !state.token) {
      toast('登录状态已失效，请重新登录', { warn: true });
      return false;
    }
    if (session.kind === 'image') {
      toast('单张图片暂不支持挂载视频，请先点「插入页」转为 PDF 课件后再插入微课', { warn: true, duration: 4000 });
      return false;
    }
    const target = currentAnnotateTarget();
    if (!target) {
      toast('请先打开一份课件再插入视频或微课', { warn: true });
      return false;
    }
    const pageNum = Math.max(1, Number(target.page || session.page) || 1);
    session.busy = true;
    refreshRecordBar();
    showOverlay(file ? '正在上传并处理视频，请稍候…' : '正在挂载视频到当前页…');
    try {
      const realId = await resolveAnnotateItemId(target.id, target.draft, {
        apiBase: state.apiBase,
        token: state.token
      });
      let res;
      if (sourceCoursewareId) {
        res = await fetch(`${state.apiBase}/courseware/${encodeURIComponent(realId)}/videos`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${state.token}`
          },
          body: JSON.stringify({
            sourceCoursewareId,
            page: pageNum,
            title: title || ''
          })
        });
      } else if (file) {
        const form = new FormData();
        form.append('file', file, file.name || '微课.mp4');
        form.append('page', String(pageNum));
        if (title) form.append('title', title);
        if (file.name) form.append('fileName', file.name);
        res = await fetch(`${state.apiBase}/courseware/${encodeURIComponent(realId)}/videos`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${state.token}` },
          body: form
        });
      } else {
        throw new Error('请选择要插入的视频或微课');
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `插入视频失败（HTTP ${res.status}）`);
      session.pageVideos = Array.isArray(data?.videos) ? data.videos : session.pageVideos;
      setAnnotateSaveStatus('saved', '已自动保存');
      refreshRecordBar();
      const addedTitle = data?.video?.title || title || '视频';
      toast(`已插入「${addedTitle}」到第 ${pageNum} 页，上课时翻到该页即可播放`, { duration: 3600 });
      return true;
    } catch (error) {
      toast(error?.message || '插入视频失败', { warn: true, duration: 4000 });
      return false;
    } finally {
      hideOverlay();
      session.busy = false;
      refreshRecordBar();
    }
  }

  async function openRecordVideoPicker() {
    const dialog = $('recordVideoPickerDialog');
    const listEl = $('recordVideoPickerList');
    if (!dialog || !listEl) return;
    resetVideoPickerPreview();
    listEl.innerHTML = '<p class="list-empty">正在读取已存微课与课件视频…</p>';
    dialog.hidden = false;
    try {
      const [localEntries, serverItems] = await Promise.all([
        microLessonLibrary.supported() ? microLessonLibrary.list().catch(() => []) : Promise.resolve([]),
        (async () => {
          if (state.coursewareClient) {
            const fetched = await state.coursewareClient.list(classroom.currentClassId()).catch(() => null);
            if (Array.isArray(fetched) && fetched.length) recordListItems = fetched;
          }
          return (recordListItems || []).filter(it => coursewarePreviewKind(it) === 'video' && !it.linkUrl);
        })()
      ]);
      const combined = [
        ...(localEntries || []).map(entry => ({
          kind: 'local',
          title: entry.title || entry.name || '已存微课',
          meta: `${formatRecordTime(entry.durationMs)} · ${formatBytes(entry.size)}`,
          badge: '已存微课',
          entry
        })),
        ...(serverItems || []).map(item => ({
          kind: 'server',
          title: item.title || item.fileName || '视频课件',
          meta: item.size ? formatBytes(item.size) : '服务器课件',
          badge: '课件视频',
          item
        }))
      ];
      listEl.replaceChildren();
      if (!combined.length) {
        listEl.innerHTML = '<p class="list-empty">暂无已存微课或视频课件，可点「本地视频 / 微课文件」直接从相册或文件夹上传。</p>';
        return;
      }
      for (const candidate of combined) {
        const row = document.createElement('div');
        row.className = 'record-library-item';
        const info = document.createElement('div');
        info.className = 'record-library-main';
        const strong = document.createElement('strong');
        strong.textContent = candidate.title;
        const badge = document.createElement('span');
        badge.className = 'record-video-tag';
        badge.textContent = candidate.badge;
        strong.appendChild(badge);
        const small = document.createElement('small');
        small.textContent = candidate.meta;
        info.append(strong, small);

        const actions = document.createElement('div');
        actions.className = 'record-library-actions';
        const previewBtn = document.createElement('button');
        previewBtn.type = 'button';
        previewBtn.className = 'pill';
        previewBtn.textContent = '预览';
        previewBtn.onclick = () => {
          const player = $('recordVideoPickerPreview');
          if (!player) return;
          resetVideoPickerPreview();
          if (candidate.kind === 'local' && candidate.entry?.blob) {
            videoPickerPreviewUrl = URL.createObjectURL(candidate.entry.blob);
            player.src = videoPickerPreviewUrl;
          } else if (candidate.kind === 'server' && candidate.item?.url) {
            player.src = candidate.item.url;
          }
          player.hidden = false;
          player.play().catch(() => {});
        };
        const insertBtn = document.createElement('button');
        insertBtn.type = 'button';
        insertBtn.className = 'btn btn-primary';
        insertBtn.textContent = '插入本页';
        insertBtn.onclick = async () => {
          closeVideoPickerDialog();
          if (candidate.kind === 'local') {
            const rawBlob = candidate.entry?.blob;
            if (!rawBlob) { toast('该微课文件已失效', { warn: true }); return; }
            const uploadFile = toShareableRecordFile(rawBlob, candidate.entry.name || candidate.title, rawBlob.type);
            await insertVideoIntoCurrentPage({ file: uploadFile, title: candidate.title });
          } else {
            await insertVideoIntoCurrentPage({
              sourceCoursewareId: candidate.item.id,
              title: candidate.title
            });
          }
        };
        actions.append(previewBtn, insertBtn);
        row.append(info, actions);
        listEl.appendChild(row);
      }
    } catch (error) {
      listEl.innerHTML = `<p class="list-empty">${error?.message || '读取视频列表失败'}</p>`;
    }
  }

  function renderRecordPageVideosModal() {
    const dialog = $('recordPageVideosDialog');
    const listEl = $('recordPageVideosList');
    const titleEl = $('recordPageVideosTitle');
    const player = $('recordPageVideosPlayer');
    if (!dialog || !listEl) return;
    const list = videosOnCurrentRecordPage();
    const slideNo = recordCurrentSlideNumber();
    if (titleEl) titleEl.textContent = `第 ${slideNo} 页视频（${list.length}）`;
    listEl.replaceChildren();
    if (!list.length) {
      if (player) {
        try { player.pause(); player.removeAttribute('src'); player.load(); } catch {}
        player.hidden = true;
      }
      listEl.innerHTML = '<p class="list-empty">本页暂无视频，可点击下方按钮插入视频或微课。</p>';
      return;
    }
    const playVideoItem = (v) => {
      if (!player || !v?.url) return;
      let absUrl = v.url;
      try { absUrl = new URL(v.url, new URL(session.item?.url || location.href, location.href)).href; } catch {}
      player.src = absUrl;
      player.hidden = false;
      player.play().catch(() => {});
    };
    list.forEach((v, idx) => {
      const row = document.createElement('div');
      row.className = 'record-library-item';
      const info = document.createElement('button');
      info.type = 'button';
      info.className = 'record-library-main';
      const strong = document.createElement('strong');
      strong.textContent = v.title || `第 ${slideNo} 页视频 ${idx + 1}`;
      const tag = document.createElement('span');
      tag.className = `record-video-tag${v.source === 'pptx' ? ' is-pptx' : ''}`;
      tag.textContent = v.source === 'pptx' ? 'PPT原带' : '手动插入';
      strong.appendChild(tag);
      const small = document.createElement('small');
      small.textContent = '点击播放预览 · 上课时翻到本页即可投屏播放';
      info.append(strong, small);
      info.onclick = () => playVideoItem(v);

      const actions = document.createElement('div');
      actions.className = 'record-library-actions';
      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'pill';
      playBtn.textContent = '播放';
      playBtn.onclick = () => playVideoItem(v);
      actions.appendChild(playBtn);

      if (v.source === 'inserted' && v.id && session.item?.id) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'pill pill-danger';
        delBtn.textContent = '删除';
        delBtn.onclick = async () => {
          const confirmed = await showAppDialog({
            title: '移除本页视频',
            message: `确定从第 ${slideNo} 页移除「${v.title || '视频'}」？`,
            confirmText: '移除',
            danger: true
          });
          if (confirmed !== true) return;
          try {
            const res = await fetch(`${state.apiBase}/courseware/${encodeURIComponent(session.item.id)}/videos/${encodeURIComponent(v.id)}`, {
              method: 'DELETE',
              headers: { Authorization: `Bearer ${state.token}` }
            });
            const data = await res.json().catch(() => null);
            if (!res.ok) throw new Error(data?.error || `移除失败（HTTP ${res.status}）`);
            session.pageVideos = Array.isArray(data?.videos) ? data.videos : [];
            refreshRecordBar();
            renderRecordPageVideosModal();
            toast('已移除该视频');
          } catch (error) {
            toast(error?.message || '移除失败', { warn: true });
          }
        };
        actions.appendChild(delBtn);
      }
      row.append(info, actions);
      listEl.appendChild(row);
    });
    if (player && player.hidden && list[0]) {
      playVideoItem(list[0]);
    }
  }

  $('recordInsertImage').addEventListener('click', () => {
    if (!currentImageBoard()) return;
    const isAnnotate = session.mode === 'annotate' && !session.whiteboardActive;
    if ($('recordInsertTitle')) $('recordInsertTitle').textContent = isAnnotate ? '插入图片 / 微课' : '插入图片';
    if ($('recordInsertHint')) {
      $('recordInsertHint').textContent = isAnnotate
        ? '支持插入图片素材，或将本地视频/微课挂载到当前课件页，上课时翻到该页即可直接播放：'
        : '支持框选裁剪或直接插入课堂典型素材：';
    }
    for (const id of ['recordInsertVideoDivider', 'recordInsertVideoLocal', 'recordInsertVideoLibrary']) {
      if ($(id)) $(id).hidden = !isAnnotate;
    }
    $('recordInsertDialog').hidden = false;
  });
  $('recordInsertClose')?.addEventListener('click', () => { $('recordInsertDialog').hidden = true; });
  $('recordInsertDialog')?.addEventListener('click', (event) => {
    if (event.target === $('recordInsertDialog')) $('recordInsertDialog').hidden = true;
  });
  $('recordInsertVideoLocal')?.addEventListener('click', () => {
    $('recordInsertDialog').hidden = true;
    if (session.kind === 'image') {
      toast('单张图片暂不支持挂载视频，请先点「插入页」转为 PDF 课件后再插入微课', { warn: true, duration: 4000 });
      return;
    }
    const input = $('recordVideoInput');
    if (!input) return;
    input.value = '';
    input.click();
  });
  $('recordInsertVideoLibrary')?.addEventListener('click', () => {
    $('recordInsertDialog').hidden = true;
    if (session.kind === 'image') {
      toast('单张图片暂不支持挂载视频，请先点「插入页」转为 PDF 课件后再插入微课', { warn: true, duration: 4000 });
      return;
    }
    void openRecordVideoPicker();
  });
  $('recordVideoInput')?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const cleanTitle = String(file.name || '').replace(/\.[^.]+$/, '').trim();
    await insertVideoIntoCurrentPage({ file, title: cleanTitle });
  });
  $('recordVideoPickerClose')?.addEventListener('click', closeVideoPickerDialog);
  $('recordVideoPickerDialog')?.addEventListener('click', (event) => {
    if (event.target === $('recordVideoPickerDialog')) closeVideoPickerDialog();
  });
  $('recordPageVideosBtn')?.addEventListener('click', () => {
    if (!$('recordPageVideosDialog')) return;
    renderRecordPageVideosModal();
    $('recordPageVideosDialog').hidden = false;
  });
  $('recordPageVideosClose')?.addEventListener('click', closePageVideosDialog);
  $('recordPageVideosDialog')?.addEventListener('click', (event) => {
    if (event.target === $('recordPageVideosDialog')) closePageVideosDialog();
  });
  $('recordPageVideosAdd')?.addEventListener('click', () => {
    closePageVideosDialog();
    $('recordInsertImage')?.click();
  });

  async function replaceCurrentPagePattern(patternId) {
    if (!session.item?.id || !state.apiBase || !state.token) return;
    session.busy = true;
    refreshRecordBar();
    showOverlay(`正在切换为「${getWhiteboardPattern(patternId).name}」底纹…`);
    try {
      session.board?.endActiveStroke(true);
      await Promise.all([flushCoursewareAnnotations(), flushCoursewareImagesSave()]);
      const blankPageDataUrl = renderWhiteboardPatternDataUrl(patternId, 1600, 900);
      const res = await fetch(`${state.apiBase}/courseware/${encodeURIComponent(session.item.id)}/pages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
        body: JSON.stringify({ action: 'replace-bg', page: session.page || 1, blankPageDataUrl })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `切换底纹失败（HTTP ${res.status}）`);
      if (data?.item?.id) {
        const idx = recordListItems.findIndex((it) => it.id === data.item.id);
        if (idx >= 0) recordListItems[idx] = { ...recordListItems[idx], ...data.item };
      }
      await reloadRecordPdfAfterPageChange(data.item, session.page || 1, data.revision);
      toast(`本页底纹已切换为「${getWhiteboardPattern(patternId).name}」`);
    } catch (error) {
      toast(error?.message || '切换底纹失败，请重试', { warn: true });
    } finally {
      hideOverlay();
      session.busy = false;
      refreshRecordBar();
    }
  }

  async function selectWhiteboardPattern(patternId) {
    const pattern = getWhiteboardPattern(saveWhiteboardPattern(patternId));
    session.bgPattern = pattern.id;
    // 切换深色黑板时自动给暗灰笔切到粉笔白；切回浅色底纹时把粉笔白切回深红，避免看不清笔迹
    const activeBoard = session.board;
    if (pattern.isDark && activeBoard?.color === '#222222') {
      activeBoard.setColor('#FFFFFF');
    } else if (!pattern.isDark && activeBoard?.color === '#FFFFFF') {
      activeBoard.setColor('#D00000');
    }
    if (session.whiteboardActive) {
      session.infiniteBoard?.setPattern(pattern.id);
      markRecordDirty();
      refreshRecordBar();
      toast(`白板底纹已切换为「${pattern.name}」`);
      return;
    }
    if (session.kind === 'whiteboard') {
      renderBlankWhiteboardPageCanvas();
      markRecordBaseDirty();
      refreshRecordBar();
      toast(`白板底纹已切换为「${pattern.name}」`);
      return;
    }
    if (isCurrentRecordPageEditableBg()) {
      await replaceCurrentPagePattern(pattern.id);
      return;
    }
    refreshRecordBar();
    toast(`已设为「插入页」默认底纹：${pattern.name}（点「插入页」即可新增该底纹页）`);
  }

  function openWhiteboardPatternDialog() {
    const dialog = $('recordPatternDialog');
    const grid = $('recordPatternGrid');
    const hint = $('recordPatternHint');
    const foot = $('recordPatternFoot');
    const insertNowBtn = $('recordPatternInsertNow');
    if (!dialog || !grid) return;
    const directEditable = isCurrentRecordPageEditableBg();
    const canInsertNew = session.mode === 'annotate' && !session.whiteboardActive && (session.kind === 'pdf' || session.kind === 'image');
    if (hint) {
      hint.textContent = directEditable
        ? '点击立即切换当前白板页底纹（不同学科按需选用，自动记忆）：'
        : '当前页为原课件内容，选择底纹后点「插入页」或下方按钮即可在当前页后插入该学科底纹页：';
    }
    if (foot) foot.hidden = directEditable || !canInsertNew;
    if (insertNowBtn) {
      const cur = getWhiteboardPattern(session.bgPattern);
      insertNowBtn.textContent = `用「${cur.name}」底纹立即插入新页`;
    }
    grid.replaceChildren();
    for (const p of WHITEBOARD_PATTERNS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `wb-pattern-item${p.id === session.bgPattern ? ' is-selected' : ''}`;
      btn.dataset.patternId = p.id;
      const thumb = document.createElement('canvas');
      thumb.className = 'wb-pattern-thumb';
      thumb.width = 240;
      thumb.height = 135;
      drawWhiteboardPattern(thumb.getContext('2d'), p.id, thumb.width, thumb.height);
      const meta = document.createElement('div');
      meta.className = 'wb-pattern-meta';
      const strong = document.createElement('strong');
      strong.textContent = p.name;
      const tag = document.createElement('span');
      tag.textContent = p.subject;
      meta.append(strong, tag);
      btn.append(thumb, meta);
      btn.addEventListener('click', async () => {
        if (directEditable) {
          dialog.hidden = true;
          await selectWhiteboardPattern(p.id);
        } else {
          session.bgPattern = saveWhiteboardPattern(p.id);
          grid.querySelectorAll('.wb-pattern-item').forEach((el) => {
            el.classList.toggle('is-selected', el.dataset.patternId === p.id);
          });
          if (insertNowBtn) insertNowBtn.textContent = `用「${p.name}」底纹立即插入新页`;
          refreshRecordBar();
        }
      });
      grid.appendChild(btn);
    }
    dialog.hidden = false;
  }

  $('recordBgPattern')?.addEventListener('click', () => {
    if (session.busy || session.rendering) return;
    openWhiteboardPatternDialog();
  });
  $('recordPatternClose')?.addEventListener('click', () => {
    if ($('recordPatternDialog')) $('recordPatternDialog').hidden = true;
  });
  $('recordPatternDialog')?.addEventListener('click', (event) => {
    if (event.target === $('recordPatternDialog')) $('recordPatternDialog').hidden = true;
  });
  $('recordPatternInsertNow')?.addEventListener('click', () => {
    if ($('recordPatternDialog')) $('recordPatternDialog').hidden = true;
    void insertRecordPage();
  });
  $('recordInsertLocal')?.addEventListener('click', () => {
    $('recordInsertDialog').hidden = true;
    const input = $('recordImageInput');
    input.value = '';
    input.click();
  });
  $('recordInsertCourseware')?.addEventListener('click', async () => {
    $('recordInsertDialog').hidden = true;
    const board = currentImageBoard();
    const wasWhiteboard = session.whiteboardActive;
    const openedPage = session.page;
    if (!board) return;
    try {
      let items = recordListItems;
      if ((!items || !items.length) && state.coursewareClient) {
        items = await state.coursewareClient.list(classroom.currentClassId()).catch(() => []);
        if (items.length) recordListItems = items;
      }
      const cropped = await openCoursewareSnipDialog({
        root: $('displayContent'),
        items,
        currentItem: session.item,
        currentPage: session.page || 1
      });
      if (!cropped) return;
      if (board !== currentImageBoard() || session.whiteboardActive !== wasWhiteboard || (!wasWhiteboard && session.page !== openedPage) || state.screen !== 'Record') return;
      board.addImage(cropped);
      markRecordDirty();
      refreshRecordBar();
      toast('已插入截取画面，可拖动/双指缩放调整，点「完成」开始书写');
    } catch (error) {
      toast(error?.message || '截取课件画面失败', { warn: true });
    }
  });
  $('recordInsertChenji')?.addEventListener('click', async () => {
    $('recordInsertDialog').hidden = true;
    const board = currentImageBoard();
    const wasWhiteboard = session.whiteboardActive;
    const openedPage = session.page;
    if (!board) return;
    if (!state.token) {
      toast('请先登录后再连接晨计平台', { warn: true });
      return;
    }
    try {
      const result = await openChenjiAnswerPicker({
        root: $('displayContent'),
        apiBase: state.apiBase,
        token: state.token,
        ownerKey: state.user?.id || state.user?.username || state.token,
        initialSession: chenji.session,
        onSessionUpdate: (nextSession) => {
          if (nextSession?.token) {
            chenji.session = nextSession;
            chenji.account = String(nextSession.account || chenji.account || '');
          }
        }
      });
      if (!result?.canvases?.length) return;
      if (board !== currentImageBoard() || session.whiteboardActive !== wasWhiteboard || (!wasWhiteboard && session.page !== openedPage) || state.screen !== 'Record') return;
      const list = result.canvases;
      list.forEach((canvas, idx) => {
        board.addImage(canvas);
        if (list.length > 1 && idx > 0 && board.selected) {
          // 批量插入多张学生答题时稍微错开位置，方便课堂对比讲解
          if (wasWhiteboard) {
            const step = Math.min(48, Math.max(24, (board.selected.w || 320) * 0.08));
            board.selected.x += step * idx;
            board.selected.y += step * idx;
          } else {
            const step = 0.045;
            board.selected.x = clamp(board.selected.x + step * idx, 0, Math.max(0, 1 - board.selected.w));
            board.selected.y = clamp(board.selected.y + step * idx, 0, Math.max(0, 1 - board.selected.h));
          }
          board.render?.();
        }
      });
      markRecordDirty();
      refreshRecordBar();
      toast(list.length > 1
        ? `已插入 ${list.length} 份学生答题，可拖动/双指缩放排布，点「完成」开始书写`
        : '已插入学生答题，可拖动/双指缩放调整，点「完成」开始书写');
    } catch (error) {
      toast(error?.message || '从晨计平台插入答题图失败', { warn: true });
    }
  });
  $('recordImageInput').addEventListener('change', async event => {
    const board = currentImageBoard();
    const wasWhiteboard = session.whiteboardActive;
    const openedPage = session.page;
    const files = [...(event.target.files || [])];
    event.target.value = '';
    if (!board || !files.length) return;
    for (const file of files) {
      const url = URL.createObjectURL(file);
      try {
        const image = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error('图片无法打开')); i.src = url; });
        if (board !== currentImageBoard() || session.whiteboardActive !== wasWhiteboard || (!wasWhiteboard && session.page !== openedPage) || state.screen !== 'Record') return;
        const cropped = await openImageCropper({
          root: $('displayContent'),
          source: image,
          title: '裁剪要插入的图片',
          confirmText: '确认插入'
        });
        if (!cropped) continue;
        if (board !== currentImageBoard() || session.whiteboardActive !== wasWhiteboard || (!wasWhiteboard && session.page !== openedPage) || state.screen !== 'Record') return;
        board.addImage(cropped);
        markRecordDirty();
        toast('已插入图片，可拖动/双指缩放调整，点「完成」开始书写');
      } catch (error) { toast(error.message || '图片无法打开', { warn: true }); }
      finally { URL.revokeObjectURL(url); }
    }
    refreshRecordBar();
  });
  $('recordEditImage').addEventListener('click', () => {
    const board = currentImageBoard();
    if (!board || !board.images?.length) return;
    board.endActiveStroke();
    if (!board.selected) board.selected = board.images.at(-1);
    board.editImages = true;
    board.render();
    refreshRecordBar();
  });
  $('recordImageDone').addEventListener('click', () => {
    const board = currentImageBoard();
    if (!board) return;
    board.editImages = false;
    board.render();
    refreshRecordBar();
  });
  $('recordImageSmaller').addEventListener('click', () => { currentImageBoard()?.resizeImage(1 / 1.2); markRecordDirty(); });
  $('recordImageLarger').addEventListener('click', () => { currentImageBoard()?.resizeImage(1.2); markRecordDirty(); });
  $('recordImageRotate')?.addEventListener('click', () => { currentImageBoard()?.rotateImage(); markRecordDirty(); });
  $('recordImageCrop')?.addEventListener('click', async () => {
    const board = currentImageBoard();
    const sel = board?.selected;
    if (!sel?.image) return;
    const cropped = await openImageCropper({
      root: $('displayContent'),
      source: sel.image,
      title: '重新裁剪图片',
      confirmText: '确认裁剪'
    });
    if (!cropped || board !== currentImageBoard() || board.selected !== sel) return;
    board.replaceSelectedImage(cropped);
    markRecordDirty();
    refreshRecordBar();
  });
  $('recordImageDelete').addEventListener('click', () => { currentImageBoard()?.removeImage(); markRecordDirty(); refreshRecordBar(); });
  $('recordInsertPage')?.addEventListener('click', () => { void insertRecordPage(); });
  $('recordDeletePage')?.addEventListener('click', () => { void deleteRecordPage(); });
  // 在备课画板顶部标题上同样支持长按调出转发 / 重命名 / 删除菜单
  const recordTitleEl = $('recordTitle');
  if (recordTitleEl) {
    attachCoursewareLongPress(recordTitleEl, () => {
      if (session.mode !== 'annotate' || session.whiteboardActive) return null;
      if (session.kind === 'image') {
        const id = session.imageIds[(session.page || 1) - 1];
        return recordListItems.find((it) => it.id === id) || null;
      }
      return session.item || null;
    });
  }
  $('recordResetBoard').addEventListener('click', () => session.infiniteBoard.resetViewport());
  // 任何落笔/拖动都算画面变了：录制时按这个标记重画合成帧，
  // 没在写的时候不再每 67ms 合成一次，主线程专心处理笔迹。
  const stage = $('recordStage');
  let recordTouches=[];
  stage.addEventListener('touchstart',event=>{
    if(session.whiteboardActive || session.board?.editImages)return;
    if(stylusBusy())return;
    recordTouches=fingerTouches(event).map(layoutPoint);
    if(recordTouches.length>1)session.board?.endActiveStroke(true);
  },{passive:true});
  stage.addEventListener('touchmove',event=>{
    if(session.whiteboardActive || session.board?.editImages)return;
    if(stylusBusy()){recordTouches=[];return;}
    const points=fingerTouches(event).map(layoutPoint),surface=recordSurface();
    if(!surface || !points.length || points.length!==recordTouches.length){recordTouches=points;return;}
    if(points.length===1 && session.board?.penMode && !stylusOnly())return;
    const center=p=>({x:p.reduce((s,v)=>s+v.x,0)/p.length,y:p.reduce((s,v)=>s+v.y,0)/p.length});
    const before=center(recordTouches),after=center(points),r=layoutRect(surface);
    const view=session.view ||= {x:0,y:0,zoom:1};
    const span=p=>Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y);
    const next=points.length>1?clamp(view.zoom*span(points)/Math.max(1,span(recordTouches)),1,8):view.zoom;
    const ratio=next/view.zoom;
    applyRecordView(
      view.x + (1-ratio)*(before.x-r.left-r.width/2)+after.x-before.x,
      view.y + (1-ratio)*(before.y-r.top-r.height/2)+after.y-before.y,
      next
    );
    recordTouches=points;event.preventDefault();
  },{passive:false});
  // 鼠标滚轮直接缩放当前手写备课画面；Wacom 上侧键默认「平移/卷动」在笔活跃且已放大时执行平移而非误缩放
  stage.addEventListener('wheel', event => {
    if (session.whiteboardActive || session.board?.editImages) return;
    const surface = recordSurface();
    if (!surface) return;
    event.preventDefault();
    const view = session.view ||= { x: 0, y: 0, zoom: 1 };
    const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 400 : 1;
    if (stylusBusy() && !event.ctrlKey && !event.metaKey && view.zoom > 1.02) {
      let dx = (Number(event.deltaX) || 0) * unit;
      let dy = (Number(event.deltaY) || 0) * unit;
      if (event.shiftKey && !dx) { dx = dy; dy = 0; }
      if (dx || dy) applyRecordView(view.x - dx, view.y - dy);
      return;
    }
    const r = layoutRect(surface), pt = layoutPoint(event);
    const delta = Math.max(-240, Math.min(240, (Number(event.deltaY) || 0) * unit));
    const zoom = clamp(view.zoom * Math.exp(-delta * 0.0016), 1, 8);
    const ratio = zoom / view.zoom;
    applyRecordView(
      view.x + (1 - ratio) * (pt.x - r.left - r.width / 2),
      view.y + (1 - ratio) * (pt.y - r.top - r.height / 2),
      zoom
    );
  }, { passive: false });
  // 中键 / Space+左键 / 专用笔模式下鼠标左键 / Wacom 平移键拖动平移画面，另支持 WASD 与方向键移动画布
  let spacePan = false, panDrag = null;
  const isPanEvent = e => {
    if (e.pointerType === 'mouse') {
      return e.button === 1 || (e.button === 0 && (spacePan || stylusOnly()));
    }
    if (e.pointerType === 'pen') {
      const mask = extractStylusButtons(e);
      if (!mask) return false;
      const sig = maskToSignature(mask);
      const cfg = loadStylusShortcutConfig();
      const slot = resolveStylusSlot(sig, cfg);
      return Boolean(slot && cfg[slot] === 'pan');
    }
    return false;
  };
  const panKeys = new Set();
  let panKeyFrame = 0, panKeyLast = 0;
  const panKeyMove = now => {
    if (!panKeys.size || state.screen !== 'Record' || session.whiteboardActive || session.board?.editImages) {
      panKeys.clear();
      panKeyFrame = 0;
      return;
    }
    const speed = Math.min(50, now - (panKeyLast || now)) * 0.9;
    panKeyLast = now;
    const view = session.view ||= { x: 0, y: 0, zoom: 1 };
    let dx = 0, dy = 0;
    if (panKeys.has('KeyW') || panKeys.has('ArrowUp')) dy += speed;
    if (panKeys.has('KeyS') || panKeys.has('ArrowDown')) dy -= speed;
    if (panKeys.has('KeyA') || panKeys.has('ArrowLeft')) dx += speed;
    if (panKeys.has('KeyD') || panKeys.has('ArrowRight')) dx -= speed;
    if (dx || dy) applyRecordView(view.x + dx, view.y + dy);
    panKeyFrame = requestAnimationFrame(panKeyMove);
  };
  const isTyping = () => {
    const el = document.activeElement;
    return Boolean(el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || '') || el.isContentEditable));
  };
  const hasOpenModal = () => Boolean(
    document.querySelector('.app-dialog-shade, .cropper-modal, .quick-page-modal, .chenji-answer-modal') ||
    ['recordInsertDialog', 'recordSavedDialog', 'recordLibraryDialog', 'prepActionDialog', 'updateDialog', 'classroomDialog']
      .some(id => $(id) && !$(id).hidden)
  );
  session.resetPanInput = () => {
    spacePan = false;
    panDrag = null;
    panKeys.clear();
    stage.style.cursor = '';
  };
  window.addEventListener('keydown', e => {
    if (state.screen !== 'Record' || isTyping() || hasOpenModal()) return;
    if (e.code === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if ($('viewRecord')?.classList.contains('is-fullscreen-writing')) {
        e.preventDefault();
        setRecordFullscreen(false);
      }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (session.whiteboardActive || session.board?.editImages) return;
    if (e.code === 'Space') {
      e.preventDefault();
      spacePan = true;
      stage.style.cursor = 'grab';
      return;
    }
    if (/^(KeyW|KeyA|KeyS|KeyD|ArrowUp|ArrowDown|ArrowLeft|ArrowRight)$/.test(e.code)) {
      e.preventDefault();
      panKeys.add(e.code);
      if (!panKeyFrame) { panKeyLast = performance.now(); panKeyFrame = requestAnimationFrame(panKeyMove); }
    }
  });
  window.addEventListener('keyup', e => {
    if (e.code === 'Space') { spacePan = false; stage.style.cursor = ''; }
    panKeys.delete(e.code);
  });
  window.addEventListener('blur', () => {
    session.resetPanInput?.();
  });
  // 开始书写时自动收起悬浮球工具面板（保留悬浮球本身）
  stage.addEventListener('pointerdown', e => {
    if (e.target.closest?.('.record-minimap, .record-float-tools, .record-fullscreen-btn')) return;
    const panel = $('recordFloatPanel');
    if (panel && !panel.hidden) {
      panel.hidden = true;
      $('recordFloatBall')?.setAttribute('aria-expanded', 'false');
    }
  }, { capture: true });
  stage.addEventListener('pointerdown', e => {
    if (session.whiteboardActive || session.board?.editImages || !isPanEvent(e)) return;
    if (e.target.closest?.('.record-minimap, .record-float-tools, .record-fullscreen-btn')) return;
    e.preventDefault();
    e.stopPropagation();
    const pt = layoutPoint(e), view = session.view ||= { x: 0, y: 0, zoom: 1 };
    panDrag = { id: e.pointerId, x: pt.x, y: pt.y, tx: view.x, ty: view.y };
    try { stage.setPointerCapture?.(e.pointerId); } catch {}
    stage.style.cursor = 'grabbing';
  }, { capture: true });
  stage.addEventListener('pointermove', e => {
    if (!panDrag || (panDrag.id !== undefined && e.pointerId !== panDrag.id)) return;
    e.preventDefault();
    e.stopPropagation();
    const pt = layoutPoint(e);
    applyRecordView(panDrag.tx + pt.x - panDrag.x, panDrag.ty + pt.y - panDrag.y);
  }, { capture: true });
  const endPan = e => {
    if (!panDrag || (e && panDrag.id !== undefined && e.pointerId !== panDrag.id)) return;
    panDrag = null;
    stage.style.cursor = spacePan ? 'grab' : '';
  };
  stage.addEventListener('pointerup', endPan, { capture: true });
  stage.addEventListener('pointercancel', endPan, { capture: true });
  for(const type of ['touchend','touchcancel'])stage.addEventListener(type,event=>{recordTouches=fingerTouches(event).map(layoutPoint);},{passive:true});
  if (stage) {
    ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach((type) => {
      stage.addEventListener(type, markRecordDirty, { capture: true, passive: true });
    });
  }
  $('recordColorButton')?.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleRecordPopover($('recordColorPopover'), $('recordColorButton'));
  });
  $('recordColors')
    .querySelectorAll('.annotation-color')
    .forEach((dot) => {
      dot.addEventListener('click', () => {
        session.board?.setColor(dot.dataset.color);
        closeRecordPopovers();
        refreshRecordBar();
      });
    });
  $('recordArcButton')?.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleRecordPopover($('recordArcPopover'), $('recordArcButton'));
  });
  $('recordArcPopover')?.addEventListener('click', (event) => {
    const modeBtn = event.target.closest('[data-arc-mode]');
    if (modeBtn) {
      const board = session.board;
      if (!board) return;
      const mode = modeBtn.dataset.arcMode;
      const next = board.arcMode === mode ? null : mode;
      board.setArcMode?.(next);
      closeRecordPopovers();
      refreshRecordBar();
      return;
    }
    if (event.target.closest('#recordArcExitOption')) {
      session.board?.setArcMode?.(null);
      closeRecordPopovers();
      refreshRecordBar();
    }
  });
  $('recordArcCancelBtn')?.addEventListener('click', () => {
    session.board?.setArcMode?.(null);
    refreshRecordBar();
  });
  document.addEventListener('pointerdown', (event) => {
    const target = event.target;
    if (target?.closest?.('#recordColorPopover, #recordColorButton, #recordArcPopover, #recordArcButton')) return;
    closeRecordPopovers();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || state.screen !== 'Record') return;
    if (($('recordColorPopover') && !$('recordColorPopover').hidden) || ($('recordArcPopover') && !$('recordArcPopover').hidden)) {
      closeRecordPopovers();
      return;
    }
    const board = session.board;
    if (board?.arcTool?.inProgress) {
      board.cancelArc?.();
      refreshRecordBar();
    } else if (board?.arcMode) {
      board.setArcMode?.(null);
      refreshRecordBar();
    }
  });
  window.addEventListener('resize', closeRecordPopovers);
  $('recordPenButton').addEventListener('click', () => {
    const board = session.board;
    if (!board) return;
    board.setPenMode(!board.penMode);
    refreshRecordBar();
  });
  $('recordEraserButton').addEventListener('click', () => {
    const board = session.board;
    if (!board) return;
    board.setEraser(!board.eraser);
    refreshRecordBar();
  });
  $('recordRotateButton').addEventListener('click', () => {
    rotateRecordImage();
    refreshRecordBar();
  });
  $('recordWidthButton').addEventListener('click', () => {
    cycleAnnotationPenWidth();
    session.board?.setPenWidth(state.penWidth);
    refreshRecordBar();
  });
  $('recordUndoButton').addEventListener('click', () => {
    if (!session.board?.undo()) toast('没有可撤销的笔迹');
    markRecordDirty();
    refreshRecordBar();
  });
  $('recordRedoButton')?.addEventListener('click', () => {
    if (!session.board?.redo()) toast('没有可重做的笔迹');
    markRecordDirty();
    refreshRecordBar();
  });
  $('recordClearButton').addEventListener('click', async () => {
    if (!session.board?.count) { toast('没有可清空的笔迹'); return; }
    if (session.mode === 'annotate') {
      const ok = await showAppDialog({
        title: session.whiteboardActive ? '清空备课白板？' : '清空本页批注？',
        message: '清空后本页笔迹将被移除，无法通过重做恢复。',
        confirmText: '确认清空',
        cancelText: '取消',
        danger: true
      });
      if (ok !== true) return;
    }
    if (!session.board?.clear()) toast('没有可清空的笔迹');
    markRecordDirty();
    refreshRecordBar();
  });
  $('recordPageLabel')?.addEventListener('click', () => {
    if (session.kind === 'pdf' && session.pageCount > 1 && !session.whiteboardActive) {
      recordQuickPagePicker?.open();
    }
  });
  $('recordToMicroLesson')?.addEventListener('click', () => { void switchPrepToMicroLesson(); });
  $('recordListFilter')?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-record-filter]');
    if (!btn) return;
    const next = btn.dataset.recordFilter === 'annotated' ? 'annotated' : 'all';
    if (next === recordListFilter) return;
    recordListFilter = next;
    $('recordListFilter').querySelectorAll('[data-record-filter]').forEach((node) => {
      const active = node.dataset.recordFilter === recordListFilter;
      node.classList.toggle('is-active', active);
      node.setAttribute('aria-pressed', String(active));
    });
    renderRecordList(recordListItems, '');
  });
  $('recordListUpload').addEventListener('click', () => {
    const input = $('recordListFileInput');
    input.value = '';
    input.click();
  });
  $('recordListFileInput').addEventListener('change', () => {
    const file = $('recordListFileInput').files?.[0];
    if (file) uploadRecordCourseware(file);
  });
  $('recordSavedDone').addEventListener('click', () => {
    hideRecordSavedDialog();
    exitRecord();
  });
  $('recordShareButton').addEventListener('click', () => shareRecordFile());
  $('recordListLibrary').addEventListener('click', () => openRecordLibrary());
  $('recordLibraryClose').addEventListener('click', () => closeRecordLibrary());
  $('recordLibraryDialog').addEventListener('click', (event) => {
    if (event.target === $('recordLibraryDialog')) closeRecordLibrary();
  });
  $('prepActionClose')?.addEventListener('click', closePrepActionDialog);
  $('prepActionDialog')?.addEventListener('click', (event) => {
    if (event.target === $('prepActionDialog')) closePrepActionDialog();
  });
  $('prepActionShare')?.addEventListener('click', () => {
    const item = prepActionItem;
    closePrepActionDialog();
    if (item) void sharePrepCourseware(item);
  });
  $('prepActionRename')?.addEventListener('click', () => {
    const item = prepActionItem;
    closePrepActionDialog();
    if (item) openPrepRenameDialog(item);
  });
  $('prepActionDelete')?.addEventListener('click', () => {
    const item = prepActionItem;
    closePrepActionDialog();
    if (item) void deleteCoursewareItem(item);
  });
  $('prepRenameClose')?.addEventListener('click', closePrepRenameDialog);
  $('prepRenameCancel')?.addEventListener('click', closePrepRenameDialog);
  $('prepRenameDialog')?.addEventListener('click', (event) => {
    if (event.target === $('prepRenameDialog')) closePrepRenameDialog();
  });
  $('prepRenameForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const item = prepRenameItem;
    if (!item?.id || !state.coursewareClient) return;
    const nextTitle = $('prepRenameInput').value.trim();
    if (!nextTitle) {
      toast('名称不能为空', { warn: true });
      $('prepRenameInput').focus();
      return;
    }
    const saveBtn = $('prepRenameSave');
    saveBtn.disabled = true;
    try {
      const updated = await state.coursewareClient.rename(item.id, nextTitle);
      const finalTitle = updated?.title || nextTitle;
      coursewareListState.items = coursewareListState.items.map((it) => (it.id === item.id ? { ...it, title: finalTitle } : it));
      recordListItems = recordListItems.map((it) => (it.id === item.id ? { ...it, title: finalTitle } : it));
      state.media.queue = state.media.queue.map((it) => (it.id === item.id ? { ...it, title: finalTitle, name: finalTitle } : it));
      if (recordSession.item?.id === item.id) {
        recordSession.item = { ...recordSession.item, title: finalTitle };
        if (state.screen === 'Record' && !recordSession.whiteboardActive) {
          $('recordTitle').textContent = finalTitle;
        }
      }
      closePrepRenameDialog();
      if (state.screen === 'CoursewareList') {
        renderCoursewareList(coursewareListState.items, coursewareListState.forManage, coursewareListState.className);
      } else if (state.screen === 'RecordList') {
        renderRecordList(recordListItems, '');
      } else if (state.screen === 'MediaQueue') {
        renderMediaQueue();
      } else if (state.screen === 'MediaCast') {
        updateMediaCastUI();
      }
      toast('已重命名');
    } catch (error) {
      toast(error?.message || '重命名失败', { warn: true });
    } finally {
      saveBtn.disabled = false;
    }
  });
}

/** 录制微课列表里上传课件：传完刷新列表并直接开录（图片会带上整组图片一起翻页） */
async function uploadRecordCourseware(file, pdfPassword = '') {
  if (!file || !state.coursewareClient) return;
  const allowOffice = recordSession.mode === 'annotate';
  const okExt = allowOffice
    ? /\.(pdf|ppt|pptx|doc|docx|jpe?g|png|gif|webp|bmp)$/i
    : /\.(pdf|jpe?g|png|gif|webp|bmp)$/i;
  if (recordCoursewareKind({ url: file.name }) === '' && !okExt.test(file.name)) {
    toast(allowOffice ? '手写备课支持 PDF、PPT、Word 课件和图片' : '微课只支持 PDF 课件和图片', { warn: true });
    return;
  }
  const controller = new AbortController();
  state.uploadAbort = controller;
  showOverlay(`${pdfPassword ? '正在解密并上传' : '正在上传'}：${file.name}`, { progress: true, onCancel: () => controller.abort() });
  try {
    const result = await state.coursewareClient.upload(
      file,
      (ratio) => {
        setOverlayProgress(ratio);
        if (ratio >= 1) setOverlayCancelVisible(false);
        setOverlayText(ratio >= 1
          ? `已上传：${file.name}\n${pdfPassword ? '服务器正在解密并处理 PDF…' : '服务器正在处理…'}`
          : `${pdfPassword ? '正在解密并上传' : '正在上传'}：${file.name}\n${Math.round(ratio * 100)}%（${formatBytes(file.size)}）`);
      },
      controller.signal,
      '',
      { pdfPassword }
    );
    setOverlayCancelVisible(false);
    setOverlayText('上传完成');
    setOverlayProgress(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    hideOverlay();
    toast('课件已上传');
    if (state.screen !== 'RecordList') return;
    const items = await state.coursewareClient.list(classroom.currentClassId());
    if (state.screen !== 'RecordList') return;
    const target = items.find((item) => item.url === result.url)
      || { id: result.id, url: result.url, title: result.title || file.name };
    renderRecordList(items, '');
    await startMicroLesson(target);
  } catch (error) {
    hideOverlay();
    state.uploadAbort = null;
    if (isPdfPasswordError(error)) {
      const entered = await promptPdfUploadPassword(file, error);
      if (entered !== null) {
        return uploadRecordCourseware(file, entered);
      }
      toast('已取消上传加密 PDF');
      return;
    }
    if (error.message !== '__ABORTED__') {
      toast(error.message || '课件上传失败', { warn: true, duration: 3500 });
    }
  } finally {
    state.uploadAbort = null;
  }
}

function closeCwMorePopover() {
  const pop = $('cwMorePopover');
  const btn = $('cwMoreButton');
  if (pop && !pop.hidden) pop.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function updateCoursewareStatus() {
  const cw = state.courseware;
  if (!cw) return;
  $('cwPlayTitle').textContent = cw.title;
  const moreTitle = $('cwMoreTitle');
  if (moreTitle) moreTitle.textContent = cw.title || '课件';
  const cur = slidePage(cw);
  const total = slideCount(cw);
  // 状态只显示页码。原先还会跟在后面的"第 x / y 屏"和"1.5x"都去掉了：那个屏数是按当前缩放/
  // 滚动折算出来的，一次捏合就从"第 1 / 1 屏"变成"第 1 / 5 屏"，文字一长就把底部横条挤到
  // 第二行（实测 iPad mini 在 1 行 / 2 行之间跳、整屏跟着上下移），放大倍数在画面上也看得到。
  $('cwPlayStatus').textContent = `第 ${cur} / ${total} 页`;
  const quickPageNum = $('cwQuickPage')?.querySelector('.cw-quick-page');
  if (quickPageNum) quickPageNum.textContent = `${cur} / ${total}`;
}

function handleCoursewareState(message) {
  if (!state.courseware) return;
  // 图片/视频投屏期间大屏也在用课件通道，回传的是图片/视频的页码，别污染挂起的课件
  if (state.coursewareSuspended) return;
  if (message.url && message.url !== state.courseware.url) return;
  const remotePage = Math.max(1, Number(message.page) || 1);
  // 本地刚发起翻页时，大屏可能还没渲染完就回传了旧页码，
  // 直接采信会把 iPad 的页码改回去造成来回跳页（同安卓对 courseware.state 的处理）。
  const pagingLocally = Date.now() < (state.cwPdf.ignoreRemotePageUntil || 0);
  if (remotePage !== state.courseware.page && !pagingLocally) {
    state.courseware.page = remotePage;
    renderCoursewarePage(remotePage);
    persistCoursewareProgress(state.courseware);
  }
  // 本地 PDF 已加载时页数以本地为准（最准确）
  state.courseware.pageCount = Math.max(
    Number(state.cwPdf.pageCount) || 0,
    Math.max(1, Number(message.pageCount) || 1)
  );
  state.courseware.mapping = pageMapping(message.conversion, state.courseware.pageCount) || state.courseware.mapping;
  state.courseware.screen = Math.max(1, Number(message.screen) || 1);
  state.courseware.screenCount = Math.max(1, Number(message.screenCount) || 1);
  if (message.fitMode) state.courseware.fitMode = message.fitMode;
  if (state.screen === 'CoursewarePlay') updateCoursewareStatus();
}

function handleViewerCoursewareOpen(message) {
  if (!message?.url) return;
  // 大屏端直接打开的课件：同步显示翻页界面，不回发 open 避免循环
  state.courseware = {
    id: null,
    url: message.url,
    title: message.title || '课件',
    page: Math.max(1, Number(message.page) || 1),
    pageCount: 1,
    screen: Math.max(1, Number(message.screen) || 1),
    screenCount: 1,
    fitMode: 'fit-page',
    linkUrl: null
  };
  state.coursewareSuspended = false;
  state.screen = 'CoursewarePlay';
  showView('CoursewarePlay');
  updateCoursewareStatus();
  // 大屏端直接打开的课件也要在本地渲染，才能用 iPad 标注
  prepareCoursewarePreview().catch(() => {});
}

function handleViewerCoursewareClose() {
  if (state.screen === 'MediaCast' || state.screen === 'MediaQueue') {
    // 大屏端关闭了正在投屏的图片/视频：不回发关闭信号，避免循环
    resetMediaCastState();
    showMenu();
    return;
  }
  if (state.screen !== 'CoursewarePlay') return;
  // 不回发关闭信号，避免与大屏端形成循环
  clearCourseware();
  showMenu();
}

/**
 * 上一页 / 下一页的统一入口（同安卓 MainActivity.pagingOrStep）：
 * 本地预览可用时由 iPad 主导——先在页面内逐屏滚动，滚到边界才真正翻页；
 * 没有本地预览（链接课件、预览加载失败等）才退化成 courseware.navigate 由大屏处理。
 */
function navigateCourseware(delta) {
  if (!state.joined || !state.courseware) return;
  if (coursewarePreviewReady()) {
    if (requestCoursewareScreenStep(delta)) flipCoursewarePage(delta);
    else updateCoursewareStatus();
    return;
  }
  state.signaling?.sendCoursewareNavigate(delta);
}

/** 真正翻页：本地换页并同步大屏（同安卓 showPage） */
function flipCoursewarePage(delta) {
  const cw = state.courseware;
  const total = Math.max(1, Number(state.cwPdf.pageCount) || Number(cw.pageCount) || 1);
  const current = Number(cw.page) || 1;
  const target = clamp(current + delta, 1, total);
  if (target === current) {
    // 已经在首页 / 末页：只刷新提示，不再重复发信令
    updateCoursewareStatus();
    toast(delta > 0 ? '已经是最后一页' : '已经是第一页');
    return;
  }
  jumpToCoursewarePage(target, { atBottom: delta < 0 });
}

let progressSaveTimer = 0;

function persistCoursewareProgress(cw, { immediate = false } = {}) {
  if (!cw || !cw.url || !state.coursewareClient || !/\.pdf(\?|$)/i.test(cw.url)) {
    return Promise.resolve(false);
  }
  const page = Math.max(1, Math.floor(Number(cw.page) || 1));
  const pageCount = Math.max(page, Math.floor(Number(state.cwPdf.pageCount) || Number(cw.pageCount) || 1));
  const classId = classroom.currentClassId() || '';
  // 同步更新本地列表缓存，避免立刻返回后看到旧页码
  if (coursewareListState.items.length) {
    const updatedAt = new Date().toISOString();
    for (const entry of coursewareListState.items) {
      if ((cw.id && entry.id === cw.id) || entry.url === cw.url) {
        entry.playbackProgress = { page, pageCount, updatedAt };
      }
    }
  }
  const send = () => state.coursewareClient.saveProgress({
    id: cw.id || '',
    url: cw.url,
    page,
    pageCount,
    classId
  }).then((res) => {
    scheduleManager?.refreshClassProgressOnly?.();
    return res;
  }).catch(() => false);

  clearTimeout(progressSaveTimer);
  progressSaveTimer = 0;
  if (immediate) return send();
  return new Promise((resolve) => {
    progressSaveTimer = setTimeout(() => {
      progressSaveTimer = 0;
      send().then(resolve);
    }, 350);
  });
}

/** 切换到指定页：本地立刻换页 + 同步大屏（翻页与跳页共用，避免两端页码不一致） */
function jumpToCoursewarePage(target, { atBottom = false } = {}) {
  const cw = state.courseware;
  if (!cw) return;
  // 这段时间忽略大屏回传的旧页码，避免刚跳过去又被拉回来
  state.cwPdf.ignoreRemotePageUntil = Date.now() + 1500;
  cw.page = target;
  cw.screen = 1;
  // 课件一律走 courseware.page：大屏会优先把 courseware.navigate 解释成"翻屏"而不是"翻页"
  state.signaling?.sendCoursewarePage(target);
  if (coursewarePreviewKind(cw) === 'pdf') {
    renderCoursewarePage(target, { atBottom });
  } else {
    resetCoursewareViewport({ atBottom });
  }
  updateCoursewareStatus();
  persistCoursewareProgress(cw);
}

function stopCoursewareSignals() {
  const stopSent = state.signaling?.sendStop() === true;
  const closeSent = state.signaling?.sendCoursewareClose() === true;
  return stopSent || closeSent;
}

async function stopCourseware({ silent = false } = {}) {
  const cw = state.courseware;
  if (!cw) return;
  // 从服务器课件列表点进去的，结束后回到列表继续挑课件；本地文件 / 菜单入口仍回主菜单
  const backToList = state.coursewareOrigin === 'CoursewareList' && !!state.coursewareClient;
  const snapshot = { id: cw.id, url: cw.url, page: cw.page, pageCount: Math.max(Number(state.cwPdf.pageCount) || 0, Number(cw.pageCount) || 1) };
  const saveTask = persistCoursewareProgress(snapshot, { immediate: true });
  clearCourseware();
  if (silent) return;
  if (!stopCoursewareSignals() && state.roomCode) {
    state.pendingCoursewareClose = true;
    ensureSignaling().join(state.roomCode, state.token);
  }
  await saveTask;
  if (backToList) {
    loadServerCourseware({ forManage: false, preserveScroll: true }).catch(() => showMenu());
  } else {
    showMenu();
  }
}

// 长按连续翻页
function bindPageLongPress(buttonId, delta) {
  const button = $(buttonId);
  let holdTimer = null;
  let repeatTimer = null;
  let longPressed = false;

  const stop = () => {
    clearTimeout(holdTimer);
    clearInterval(repeatTimer);
    holdTimer = null;
    repeatTimer = null;
  };

  button.addEventListener('touchstart', () => {
    longPressed = false;
    holdTimer = setTimeout(() => {
      longPressed = true;
      repeatTimer = setInterval(() => navigateCourseware(delta), 260);
    }, 420);
  }, { passive: true });

  button.addEventListener('touchend', () => {
    stop();
    // 长按刚结束时浏览器还会补发一次 click，用标志位避免多翻一页
    setTimeout(() => {
      longPressed = false;
    }, 350);
  });
  button.addEventListener('touchcancel', () => {
    stop();
    longPressed = false;
  });
  button.addEventListener('click', () => {
    if (longPressed) return;
    navigateCourseware(delta);
  });
}

// ---------------------------------------------------------------- 其他交互

/**
 * 外接键盘 / 蓝牙翻页笔翻页（对应安卓端的音量键翻页）。
 *
 * 音量键做不到：iOS 上音量键由系统独占，网页收不到任何 keydown（安卓网页同样收不到，
 * 安卓端能用是因为那是原生 App 在 dispatchKeyEvent 里拦下来的）。网页端能拿到的是
 * 蓝牙翻页笔 / 外接键盘发出的 PageUp / PageDown（部分翻页笔发方向键）。
 * 万一某个浏览器确实派发了音量键事件，也按安卓的规则处理（音量+ 上一页、音量- 下一页）。
 */
function handleCoursewarePagingKey(event) {
  if (document.querySelector('.document-preview, .quick-page-modal, .lesson-tools:not([hidden])')) return;
  const inCoursewarePlay = state.screen === 'CoursewarePlay' && state.courseware && state.joined;
  const inRecordPaging = state.screen === 'Record' && !recordSession.whiteboardActive && (recordSession.pdf || recordSession.kind === 'image');
  if (!inCoursewarePlay && !inRecordPaging) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  // 正在输入页码 / 密码时不抢按键
  if (event.target?.closest?.('input, select, textarea, [contenteditable]')) return;

  let delta = 0;
  switch (event.key) {
    case 'PageDown':
    case 'ArrowRight':
    case 'ArrowDown':
    case 'AudioVolumeDown': // 同安卓：音量- 下一页
      delta = 1;
      break;
    case 'PageUp':
    case 'ArrowLeft':
    case 'ArrowUp':
    case 'AudioVolumeUp': // 同安卓：音量+ 上一页
      delta = -1;
      break;
    default:
      return;
  }
  event.preventDefault();
  if (inRecordPaging) recordGoToPage(delta);
  else navigateCourseware(delta);
}

// ------------------------------------------------- iOS 视口复位（键盘收起后的点击错位）
// iOS 为了把聚焦的输入框顶到键盘上方会偏移可视视口；用键盘上的"完成"收起键盘时
// **输入框仍然保持 focus**，于是画面看着正常、点击却整体落到别处（表现为"所有按钮都失效"）。
// body 已用 position: fixed 钉住，这里再兜一道复位。

function isEditingText() {
  return Boolean(document.activeElement?.matches?.('input, textarea, select, [contenteditable]'));
}

/** 键盘是否还占着视口：弹起时可视视口高度明显小于窗口高度（iOS 的 innerHeight 不变） */
function keyboardVisible() {
  const vv = window.visualViewport;
  // 40px 容差：兼容地址栏/工具条带来的小差异
  return Boolean(vv && vv.height > 0 && vv.height < window.innerHeight - 40);
}

function resetViewportOffset() {
  // 不留 `if (window.scrollX || window.scrollY)` 这种判断：收起键盘后可能只偏移了可视视口
  //（scrollY 仍读到 0），按旧判断会直接跳过，从此每次点击都错位。
  window.scrollTo(0, 0);
  const root = document.documentElement;
  const body = document.body;
  if (root) { root.scrollTop = 0; root.scrollLeft = 0; }
  if (body) { body.scrollTop = 0; body.scrollLeft = 0; }
}

function keepDocumentPinned() {
  // 只有"正在编辑 + 键盘确实还在"时才让位（此时 iOS 需要把输入框顶到键盘上方）。
  // 光看 focus 是不够的：收起键盘后输入框仍持有 focus，旧实现因此一直以为还在输入，
  // 偏移从来没被复位过。
  if (isEditingText() && keyboardVisible()) return;
  resetViewportOffset();
}

/** 复位 + 两次补刀：iOS 收起键盘是异步的，偏移往往晚几十毫秒才落定 */
function pinDocumentSoon() {
  keepDocumentPinned();
  setTimeout(keepDocumentPinned, 80);
  setTimeout(keepDocumentPinned, 320);
}

function bindStaticEvents() {
  homeNav = createHomeNavigation($('viewHome'), {
    onChange: (tab) => { if (state.screen === 'Home') state.homeTab = tab; }
  });
  $('stylusOnlyButton').addEventListener('click', toggleStylusOnlyMode);
  document.addEventListener('stylus-mode-change', syncPenSettingsUI);
  window.addEventListener('appdisplaychange', syncSettingsUI);
  syncSettingsUI();
  document.querySelectorAll('#recordPenBar [data-pen-type], .board-tools [data-pen-type], #recordImageTools [data-pen-type]').forEach((button) => {
    button.addEventListener('click', () => setAnnotationPenType(button.dataset.penType));
  });
  for(const [id,entering] of [['cwPenButton',()=>!state.cwBoard?.penMode],['mediaPenButton',()=>!state.mediaBoard?.penMode],['recordPenButton',()=>!recordSession.board?.penMode],['boardPanButton',()=>boardSession?.board.panMode]])
    warnOnFingerPen($(id),entering,message=>toast(message,{warn:true,duration:4500}));
  documentPreview = createDocumentPreview($('displayContent'), {
    getSession: () => ({ apiBase: state.apiBase, token: state.token }),
    onSaved: (item, result) => {
      // List entries are reused when the teacher starts the next lesson.
      item.url = result.url;
    },
    onOpenPrep: (item, { page = 0 } = {}) => {
      if (!item || !recordableCourseware(item)) return;
      if (recordCoursewareKind(item) === 'image' && !recordListItems.some(it => it.url === item.url)) {
        recordListItems = [item, ...recordListItems];
      }
      recordSession.mode = 'annotate';
      startMicroLesson(item, { initialPage: page }).catch((error) => toast(error.message || '课件打开失败', { warn: true }));
    }
  });
  quickPagePicker = createQuickPagePicker({ root: $('displayContent'),
    getCourseware: () => state.courseware,
    getPdf: () => state.cwPdf.url === state.courseware?.url ? state.cwPdf.doc : null,
    isConnected: () => state.joined,
    onSelect: page => jumpToCoursewarePage(page),
    onUnavailable: () => toast('课件预览加载完成后可快速翻页')
  });
  recordQuickPagePicker = createQuickPagePicker({ root: $('displayContent'),
    actionLabel: '松手跳转',
    getCourseware: () => (state.screen === 'Record' && recordSession.kind === 'pdf' && !recordSession.whiteboardActive && recordSession.item
      ? { url: recordSession.item.url, page: recordSession.page, pageCount: recordSession.pageCount, mapping: recordSession.mapping }
      : null),
    getPdf: () => recordSession.pdf,
    isConnected: () => state.screen === 'Record' && recordSession.kind === 'pdf' && !recordSession.whiteboardActive,
    hasAnnotations: (page) => (page === recordSession.page
      ? ((recordSession.board?.count || 0) > 0 || (recordSession.board?.images?.length || 0) > 0)
      : ((recordSession.strokes.get(page)?.length || 0) > 0 || (recordSession.pageImages.get(page)?.length || 0) > 0)),
    onSelect: page => recordJumpToPage(page),
    onUnavailable: () => toast('课件加载完成后可快速跳页')
  });
  embeddedVideoControls = createEmbeddedVideos({
    root: $('displayContent'),
    container: document.querySelector('.cw-footer .classroom-actions'), remote: true,
    // 只有 PDF 课件才可能有内嵌视频：图片课件也走课件播放页，但它没有 .metadata，
    // 不加这个判断就会在图片上冒出一个"视频信息"按钮。
    getContext: () => state.screen === 'CoursewarePlay' && state.courseware && !state.coursewareSuspended
      && coursewarePreviewKind(state.courseware) === 'pdf'
      ? { url: state.courseware.url, page: state.courseware.page } : null,
    send: payload => state.signaling?.send(payload) ?? false
  });
  coursewareLinkControls = createCoursewareLinks({
    getRect: layoutRect,
    container: $('cwLinkOverlay'),
    getSurface: coursewareSurface,
    getDocument: () => state.cwPdf.doc,
    onExternal: url => window.open(url, '_blank', 'noopener,noreferrer'),
    onInternal: page => jumpToCoursewarePage(page)
  });
  // 演讲者视图：与内嵌视频同一排按钮；备注按原幻灯片编号返回，
  // 动画展开后同一张幻灯片的多个状态页共用一段备注。
  presenterControls = createPresenter({
    root: $('displayContent'),
    container: document.querySelector('.cw-footer .classroom-actions'),
    getContext: () => state.screen === 'CoursewarePlay' && state.courseware && !state.coursewareSuspended
      && coursewarePreviewKind(state.courseware) === 'pdf'
      ? { url: state.courseware.url, page: state.courseware.page,
        pageCount: Number(state.cwPdf.pageCount) || Number(state.courseware.pageCount) || 1,
        slide: slidePage(state.courseware), slideTotal: slideCount(state.courseware) } : null,
    getSession: () => ({ apiBase: state.apiBase, token: state.token }),
    getDocument: () => (state.cwPdf.url === state.courseware?.url ? state.cwPdf.doc : null),
    slideFor: page => state.courseware?.mapping?.statePages?.[page - 1] || page,
    navigate: page => jumpToCoursewarePage(page),
    // 当前幻灯片的内嵌视频：演讲者视图里提供“本页视频”入口（视频仍在大屏播放）。
    hasVideo: slide => embeddedVideoControls?.hasVideosOnCurrentSlide(slide) === true,
    openVideo: () => embeddedVideoControls?.open(),
    // 主界面已经渲染好的当前页，演讲者视图直接复制，避免重复渲染等待。
    getMainPreview: () => ({
      page: state.cwPdf.renderedPage || 0,
      rendering: state.cwPdf.rendering,
      canvas: $('cwPageCanvas')
    })
  });
  clipboardLinkControls = setupClipboardLink({
    getSession: () => ({
      token: state.token,
      apiBase: state.apiBase,
      ownerKey: state.user?.id || state.user?.username || ''
    }),
    canAutoPrompt: () => {
      if (!state.token || state.uploadAbort) return false;
      const overlay = $('overlay');
      if (overlay && !overlay.hidden) return false;
      return ['Home', 'Menu', 'CoursewareList', 'CoursewareSource', 'RecordList'].includes(state.screen);
    },
    onSaved: () => { if (state.screen === 'CoursewareList') return loadServerCourseware({ forManage: coursewareManageMode }); }
  });
  // 蓝牙翻页笔 / 外接键盘翻页（视图隐藏时下面这些按钮不存在，所以挂在 document 上）
  document.addEventListener('keydown', handleCoursewarePagingKey);

  $('authForm').addEventListener('submit', event => {
    event.preventDefault();
    performAuth(authMode === 'register');
  });
  $('authGuest').addEventListener('click', useGuestAccount);
  $('authShowRegister').addEventListener('click', () => switchAuthMode('register'));
  $('authBackToLogin').addEventListener('click', () => switchAuthMode('login'));
  $('authForm').addEventListener('input', event => {
    const field = event.target.id;
    if (!['authUsername', 'authPassword', 'authPasswordConfirm'].includes(field)) return;
    $(field).removeAttribute('aria-invalid');
    $(field + 'Error').hidden = true;
    $('authError').hidden = true;
  });
  $('authForm').querySelectorAll('[data-password-toggle]').forEach(button => {
    button.addEventListener('click', () => {
      const field = $(button.dataset.passwordToggle), visible = field.type === 'password';
      field.type = visible ? 'text' : 'password';
      button.textContent = visible ? '隐藏' : '显示';
      button.setAttribute('aria-pressed', String(visible));
      button.setAttribute('aria-label', `${visible ? '隐藏' : '显示'}${field.id === 'authPassword' ? '密码' : '确认密码'}`);
    });
  });

  $('connectButton').addEventListener('click', () => connectToRoom($('roomCodeInput').value.trim()));
  const roomCodeInput = $('roomCodeInput'), roomCodeClear = $('roomCodeClear');
  const syncRoomCodeClear = () => { roomCodeClear.hidden = !roomCodeInput.value; };
  qrScanner = createQrScanner({
    toast,
    onResult: ({ code, entry }) => {
      if (entry) scannedEntry = { code, entry };
      roomCodeInput.value = code;
      syncRoomCodeClear();
      connectToRoom(code);
    }
  });
  $('connectScanButton')?.addEventListener('click', () => qrScanner.open());
  roomCodeInput.addEventListener('input', (event) => {
    event.target.value = event.target.value.replace(/\D/g, '').slice(0, 4);
    syncRoomCodeClear();
  });
  roomCodeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') connectToRoom($('roomCodeInput').value.trim());
  });
  roomCodeClear.addEventListener('click', () => {
    roomCodeInput.value = '';
    syncRoomCodeClear();
    roomCodeInput.focus();
  });
  // 备课入口：复用现有课件管理、微课录制和后台管理。
  $('prepareCourseware').addEventListener('click', () => {
    // 重新进入课件管理时刷新班级列表，后台刚改过班级也能看到。
    manageClassesLoaded = false;
    loadServerCourseware({ forManage: true });
  });
  $('prepareAnnotate')?.addEventListener('click', () => {
    recordReturnTab = 'prepare';
    openMicroLessonList('annotate');
  });
  $('prepareRecord').addEventListener('click', () => {
    recordReturnTab = 'prepare';
    openMicroLessonList('record');
  });
  $('prepareAdmin').addEventListener('click', () => openAdminConsole('prepare'));

  // 设置页：账号、方向/全屏和笔设置。方向与全屏走同一个 displayControls，
  // 笔型、粗细继续调用书写工具栏用的 setter，保证两边一致并持久化。
  $('settingsSwitchUser').addEventListener('click', () => { void confirmSwitchUserAccount(); });
  document.querySelectorAll('[data-settings-orientation]').forEach((button) => {
    button.addEventListener('click', () => { displayControls?.setMode(button.dataset.settingsOrientation); });
  });
  $('settingsFullscreen').addEventListener('click', () => { void displayControls?.toggleFullscreen(); });
  // 备课、上课页右上角的全屏按钮与设置页共用同一份全屏状态。
  document.querySelectorAll('[data-home-fullscreen]').forEach((button) => {
    button.addEventListener('click', () => { void displayControls?.toggleFullscreen(); });
  });
  document.querySelectorAll('[data-settings-pen-type]').forEach((button) => {
    button.addEventListener('click', () => setAnnotationPenType(button.dataset.settingsPenType));
  });
  document.querySelectorAll('[data-settings-pen-width]').forEach((button) => {
    button.addEventListener('click', () => {
      const width = PEN_WIDTH_LEVELS[Number(button.dataset.settingsPenWidth)];
      if (width !== undefined) setAnnotationPenWidth(width);
    });
  });
  $('settingsStylusOnly').addEventListener('click', toggleStylusOnlyMode);
  $('settingsPenPosition').addEventListener('click', () => {
    setShowPenPosition(!showPenPosition());
    syncPenPositionUI();
  });

  // 外观主题切换（深色 / 浅色护眼白瓷）：登录后随账号云端同步，全局生效
  let initialUiTheme = 'dark';
  try {
    if (localStorage.getItem(UI_THEME_KEY) === 'light') initialUiTheme = 'light';
  } catch { /* ignore */ }
  applyUiTheme(initialUiTheme, { persist: false, syncServer: false, announce: false });
  document.querySelectorAll('[data-settings-theme]').forEach((button) => {
    button.addEventListener('click', () => {
      applyUiTheme(button.dataset.settingsTheme, { persist: true, syncServer: true, announce: true });
    });
  });

  // Wacom / 手写笔笔身双按键快捷功能配置、一键学习绑定与原始信号诊断
  let learningStylusSlot = null;
  const syncStylusShortcutSettings = () => {
    const cfg = loadStylusShortcutConfig();
    syncNativeStylusShortcutMode(cfg);
    if ($('settingsStylusBtn1')) $('settingsStylusBtn1').value = cfg.primary;
    if ($('settingsStylusBtn2')) $('settingsStylusBtn2').value = cfg.secondary;
    $('settingsStylusLearn1')?.classList.toggle('is-learning', learningStylusSlot === 'primary');
    $('settingsStylusLearn2')?.classList.toggle('is-learning', learningStylusSlot === 'secondary');
    if ($('settingsStylusLearn1')) {
      $('settingsStylusLearn1').textContent = learningStylusSlot === 'primary'
        ? '请按下侧键…'
        : (cfg.primarySig ? `下侧键(${cfg.primarySig})` : '识别下侧键');
    }
    if ($('settingsStylusLearn2')) {
      $('settingsStylusLearn2').textContent = learningStylusSlot === 'secondary'
        ? '请按上侧键…'
        : (cfg.secondarySig ? `上侧键(${cfg.secondarySig})` : '识别上侧键');
    }
  };
  syncStylusShortcutSettings();
  $('settingsStylusBtn1')?.addEventListener('change', (event) => {
    saveStylusShortcutConfig({ primary: event.target.value });
    toast(`下侧键已设为：${STYLUS_SHORTCUT_ACTIONS[event.target.value] || ''}`, { duration: 1400 });
  });
  $('settingsStylusBtn2')?.addEventListener('change', (event) => {
    saveStylusShortcutConfig({ secondary: event.target.value });
    toast(`上侧键已设为：${STYLUS_SHORTCUT_ACTIONS[event.target.value] || ''}`, { duration: 1400 });
  });
  $('settingsStylusLearn1')?.addEventListener('click', () => {
    learningStylusSlot = learningStylusSlot === 'primary' ? null : 'primary';
    syncStylusShortcutSettings();
    const hint = $('settingsStylusKeyTest');
    if (hint && learningStylusSlot) {
      hint.textContent = '等待识别「下侧键」：请将笔悬停在本卡片上，按一下 Wacom 笔身下侧键…';
      hint.classList.add('is-detected');
    }
  });
  $('settingsStylusLearn2')?.addEventListener('click', () => {
    learningStylusSlot = learningStylusSlot === 'secondary' ? null : 'secondary';
    syncStylusShortcutSettings();
    const hint = $('settingsStylusKeyTest');
    if (hint && learningStylusSlot) {
      hint.textContent = '等待识别「上侧键」：请将笔悬停在本卡片上，按一下 Wacom 笔身上侧键…';
      hint.classList.add('is-detected');
    }
  });
  $('settingsStylusResetKeys')?.addEventListener('click', () => {
    learningStylusSlot = null;
    saveStylusShortcutConfig({ primary: 'undo', secondary: 'pan', primarySig: '', secondarySig: '' });
    syncStylusShortcutSettings();
    const hint = $('settingsStylusKeyTest');
    if (hint) {
      hint.textContent = '已恢复默认：下侧键=撤销上一笔，上侧键=按住拖动/平移画布。';
      hint.classList.remove('is-detected');
    }
  });
  bindStylusShortcutTester(document.querySelector('.settings-card-stylus'), {
    getLearningSlot: () => learningStylusSlot,
    onDetect: ({ sig, rawInfo }) => {
      const hint = $('settingsStylusKeyTest');
      if (learningStylusSlot) {
        const slot = learningStylusSlot;
        const patch = slot === 'primary' ? { primarySig: sig } : { secondarySig: sig };
        const cfg = saveStylusShortcutConfig(patch);
        learningStylusSlot = null;
        syncStylusShortcutSettings();
        const slotName = slot === 'primary' ? '下侧键（按键 1）' : '上侧键（按键 2）';
        const actionLabel = STYLUS_SHORTCUT_ACTIONS[cfg[slot]] || '未设置';
        if (hint) {
          hint.textContent = `已绑定 ${slotName} ← ${sig} [${rawInfo}] → 功能：${actionLabel}`;
          hint.classList.add('is-detected');
        }
        toast(`${slotName}已识别绑定`, { duration: 1500 });
        return;
      }
      const cfg = loadStylusShortcutConfig();
      const slot = resolveStylusSlot(sig, cfg);
      const slotName = slot === 'primary' ? '下侧键（按键 1）' : slot === 'secondary' ? '上侧键（按键 2）' : '未绑定按键';
      const actionLabel = slot ? (STYLUS_SHORTCUT_ACTIONS[cfg[slot]] || '未设置') : '请点上方“识别”按钮绑定';
      if (hint) {
        hint.textContent = `捕获信号 ${sig} [${rawInfo}] → ${slotName}：${actionLabel}`;
        hint.classList.add('is-detected');
      }
    }
  });

  $('cwManageClass').addEventListener('change', () => {
    manageClassId = $('cwManageClass').value;
    loadServerCourseware({ forManage: true, classId: manageClassId });
  });

  // 黑板/白板：画笔栏、直播工具行共用 data-board-mode，点开就是手机+大屏一起进板书
  document.querySelectorAll('[data-board-mode]').forEach(button => {
    button.addEventListener('click', () => openBoard(button.dataset.boardMode));
  });
  $('boardClose').addEventListener('click', () => closeBoard());
  $('boardInsertButton').addEventListener('click',()=>boardSession?.board.control('insert'));
  $('boardSwitchButton').addEventListener('click', () => switchBoardTheme(state.board.background === 'light' ? 'dark' : 'light'));
  $('boardEraserButton').addEventListener('click', () => {
    const board = boardSession?.board;
    if (!board) return;
    board.panMode = false; board.eraser = !board.eraser; refreshBoardToolbar();
    $('boardEraserButton').classList.toggle('is-active', board.eraser);
  });
  $('boardPanButton').addEventListener('click', () => { const b = boardSession?.board; if (b) { b.panMode = !b.panMode; refreshBoardToolbar(); } });
  $('boardResetButton').addEventListener('click', () => boardSession?.board.resetViewport());
  $('boardWidthButton').addEventListener('click', () => { const b = boardSession?.board; if (b) { const i = PEN_WIDTH_LEVELS.indexOf(b.width); b.width = PEN_WIDTH_LEVELS[(i + 1) % PEN_WIDTH_LEVELS.length]; refreshBoardToolbar(); } });
  $('boardUndoButton').addEventListener('click', () => boardSession?.board.undo());
  $('boardClearButton').addEventListener('click', () => boardSession?.board.clear());
  $('boardColors').addEventListener('click', event => {
    const dot = event.target.closest('[data-color]');
    const board = boardSession?.board;
    if (!dot || !board) return;
    board.panMode = false; board.color = dot.dataset.color; refreshBoardToolbar();
    board.eraser = false;
    $('boardEraserButton').classList.remove('is-active');
    document.querySelectorAll('#boardColors .annotation-color').forEach(item => {
      item.classList.toggle('is-active', item === dot);
    });
  });
  $('menuCamera').addEventListener('click', () => openCameraLive());
  $('menuMedia').addEventListener('click', () => showMediaSource());
  $('menuCourseware').addEventListener('click', () => showCoursewareSource());
  $('recordListBack').addEventListener('click', () => {
    // 备课进入的录制流程回备课；课堂内进入的仍回功能菜单。
    if (recordReturnTab === 'prepare') showHome('prepare');
    else showMenu();
  });
  $('recordListRefresh').addEventListener('click', () => openMicroLessonList());
  $('recordToggle').addEventListener('click', () => {
    const recorder = recordSession.recorder;
    if (!recorder) {
      startRecordRecording();
      return;
    }
    if (recorder.paused) recorder.resume();
    else recorder.pause();
    refreshRecordBar();
  });
  $('recordRestart').addEventListener('click', () => restartRecordRecording());
  $('recordFinish').addEventListener('click', () => finishRecord());
  $('recordBack').addEventListener('click', () => {
    if (recordSession.recorder) finishRecord();
    else exitRecord();
  });
  $('recordPrevPage').addEventListener('click', () => recordGoToPage(-1));
  $('recordNextPage').addEventListener('click', () => recordGoToPage(1));
  bindRecordTools();
  $('menuDisconnect').addEventListener('click', () => disconnectAndBack());
  $('updateLater').addEventListener('click', () => dismissUpdateDialog());
  $('updateReload').addEventListener('click', () => applyUpdate({ clearCache: false }));
  $('updateClear').addEventListener('click', () => applyUpdate({ clearCache: true }));

  $('liveBack').addEventListener('click', () => exitLive());
  $('liveToggle').addEventListener('click', () => {
    if (state.liveActive) stopLive({ notify: true });
    else startLive();
  });
  $('switchCameraButton').addEventListener('click', async () => {
    setLiveMessage('正在切换镜头...');
    try {
      await state.pipeline.switchCamera();
      updateTorchButton();
      updateLiveUI();
      sendOrientationNow();
      delete $('liveStatus').dataset.userMessage;
      updateLiveStatus();
    } catch (error) {
      toast(error.message || '切换镜头失败', { warn: true });
    }
  });
  $('lockFrameButton').addEventListener('click', () => {
    let locked;
    try { locked = state.pipeline.toggleLock(); }
    catch (error) { toast(error.message || '锁定画面失败，请重试', { warn: true }); return; }
    setLiveMessage(locked ? '画面已锁定' : '画面已恢复实时');
    updateLiveUI();
    if (!locked) {
      setTimeout(() => {
        delete $('liveStatus').dataset.userMessage;
        updateLiveStatus();
      }, 1200);
    }
  });
  $('torchButton').addEventListener('click', async () => {
    const next = !state.torchOn;
    const ok = await state.pipeline.setTorch(next);
    if (!ok) {
      toast('当前设备暂不支持网页开启补光灯，请使用环境光或手动打开手电筒', { warn: true, duration: 3500 });
      return;
    }
    state.torchOn = next;
    updateTorchButton();
  });
  $('rotateButton').addEventListener('click', () => {
    const rotation = state.pipeline.rotateOnce();
    setLiveMessage(`画面旋转 ${rotation}°`);
    setTimeout(() => {
      delete $('liveStatus').dataset.userMessage;
      updateLiveStatus();
    }, 1000);
  });
  $('resetZoomButton').addEventListener('click', () => {
    state.pipeline.resetView();
    updateZoomBadge();
  });

  $('mediaCameraSourceButton').addEventListener('click', () => openMediaCamera());
  $('mediaLocalButton').addEventListener('click', () => openMediaPicker());
  $('mediaServerButton').addEventListener('click', () => loadServerMedia());
  $('mediaSourceBack').addEventListener('click', () => showMenu());

  $('mediaBack').addEventListener('click', () => {
    if (state.media.origin === 'CoursewareList' && state.coursewareClient) {
      loadServerCourseware({ forManage: false, preserveScroll: true }).catch(() => showMenu());
    } else {
      showMenu();
    }
  });
  $('mediaRotate').addEventListener('click', () => rotateCurrentMedia());
  // 投屏过程中也能随手拍一张（与安卓端底部横条的「拍照」一致）
  $('mediaCameraButton').addEventListener('click', () => openMediaCamera());
  $('mediaPrev').addEventListener('click', () => switchMediaBy(-1));
  $('mediaNext').addEventListener('click', () => switchMediaBy(1));
  $('mediaListButton').addEventListener('click', () => showMediaQueue());
  $('mediaEndButton').addEventListener('click', () => stopMediaCast());

  $('mediaVideoStage')?.addEventListener('click', () => sendVideoControl('toggle'));
  $('mediaPlayToggle').addEventListener('click', () => sendVideoControl('toggle'));
  $('mediaSeekBack').addEventListener('click', () => seekVideoBy(-10));
  $('mediaSeekForward').addEventListener('click', () => seekVideoBy(10));
  const seekInput = $('mediaSeek');
  const startScrub = () => {
    const ratio = Number(seekInput.value) / 1000;
    ensureVideoScrubber().beginScrub(ratio, state.video.duration);
  };
  const finishScrub = () => {
    if (!videoScrubber?.isScrubbing()) return;
    videoScrubber.endScrub();
  };
  seekInput.addEventListener('pointerdown', startScrub);
  seekInput.addEventListener('touchstart', startScrub, { passive: true });
  seekInput.addEventListener('input', (event) => {
    const ratio = clamp(Number(event.target.value) / 1000, 0, 1);
    setRangeFill(seekInput, ratio * 100);
    if (state.video.duration > 0) {
      const curEl = $('mediaTimeCurrent');
      if (curEl) curEl.textContent = formatMediaTime(ratio * state.video.duration);
    }
    ensureVideoScrubber().updateScrub(ratio, state.video.duration);
  });
  seekInput.addEventListener('change', (event) => {
    const ratio = clamp(Number(event.target.value) / 1000, 0, 1);
    setRangeFill(seekInput, ratio * 100);
    finishScrub();
    seekVideoToRatio(ratio);
  });
  seekInput.addEventListener('pointerup', finishScrub);
  seekInput.addEventListener('pointercancel', finishScrub);
  seekInput.addEventListener('touchend', finishScrub, { passive: true });
  seekInput.addEventListener('touchcancel', finishScrub, { passive: true });
  $('mediaMute').addEventListener('click', () => {
    const next = !state.video.muted;
    state.video.muted = next;
    sendVideoControl('mute', { muted: next });
    updateMediaCastUI();
  });
  const volInput = $('mediaVolume');
  volInput.addEventListener('input', (event) => {
    const volume = clamp(Number(event.target.value), 0, 100);
    setRangeFill(volInput, volume);
    const volValEl = $('mediaVolumeValue');
    if (volValEl) volValEl.textContent = `${volume}%`;
  });
  volInput.addEventListener('change', (event) => {
    const volume = clamp(Number(event.target.value), 0, 100);
    state.video.volume = volume;
    if (volume <= 0) state.video.muted = true;
    else state.video.muted = false;
    sendVideoControl('volume', { volume });
    updateMediaCastUI();
  });

  $('mediaPenButton').addEventListener('click', () => toggleMediaPen());

  $('mediaQueueBack').addEventListener('click', () => backFromMediaQueue());
  $('mediaQueueAdd').addEventListener('click', () => openMediaPicker());

  $('cwServerButton').addEventListener('click', () => loadServerCourseware());
  $('cwUploadButton').addEventListener('click', () => pickCoursewareFile());
  $('cwSourceBack').addEventListener('click', () => showMenu());
  $('cwFileInput').addEventListener('change', (event) => uploadCourseware(event.target.files?.[0]));

  $('cwListBack').addEventListener('click', () => {
    if (coursewareListState.batchMode) {
      setCoursewareBatchMode(false);
      return;
    }
    // 备课里的课件管理返回备课；课堂里打开的列表仍回功能菜单。
    if (coursewareManageMode) showHome('prepare');
    else showMenu();
  });
  $('cwListBatch')?.addEventListener('click', () => {
    setCoursewareBatchMode(!coursewareListState.batchMode);
  });
  $('cwBatchSelectAll')?.addEventListener('click', () => {
    if (coursewareListState.batchBusy) return;
    const allSelected = coursewareListState.items.length > 0
      && coursewareListState.selectedIds.size === coursewareListState.items.length;
    coursewareListState.selectedIds.clear();
    if (!allSelected) {
      for (const item of coursewareListState.items) coursewareListState.selectedIds.add(item.id);
    }
    renderCoursewareList(coursewareListState.items, coursewareListState.forManage, coursewareListState.className);
  });
  $('cwBatchShare')?.addEventListener('click', () => {
    void batchShareSelectedCourseware();
  });
  $('cwBatchDelete')?.addEventListener('click', () => {
    void batchDeleteSelectedCourseware();
  });
  $('cwListRefresh').addEventListener('click', () => {
    if (coursewareManageMode) manageClassesLoaded = false;
    loadServerCourseware({ forManage: coursewareManageMode });
  });
  let cwUploadPreviousFocus = null;
  function openCwUploadDialog() {
    if (!state.token) {
      toast('请先登录后再上传课件', { warn: true });
      return;
    }
    cwUploadPreviousFocus = document.activeElement;
    $('cwUploadDialog').hidden = false;
    $('cwUploadPickFile').focus();
  }
  function closeCwUploadDialog({ restoreFocus = true } = {}) {
    const dialog = $('cwUploadDialog');
    if (dialog.hidden) return;
    dialog.hidden = true;
    if (restoreFocus) cwUploadPreviousFocus?.focus?.();
    cwUploadPreviousFocus = null;
  }
  $('cwListUpload').addEventListener('click', openCwUploadDialog);
  $('cwUploadClose').addEventListener('click', () => closeCwUploadDialog());
  $('cwUploadDialog').addEventListener('click', (event) => {
    if (event.target === $('cwUploadDialog')) closeCwUploadDialog();
  });
  $('cwUploadPickFile').addEventListener('click', () => {
    closeCwUploadDialog({ restoreFocus: false });
    pickCoursewareFile();
  });
  $('cwUploadPickLink').addEventListener('click', () => {
    closeCwUploadDialog({ restoreFocus: false });
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('cwUploadDialog').hidden) {
      event.preventDefault();
      closeCwUploadDialog();
    }
  });
  $('cwListFileInput').addEventListener('change', (event) => uploadCourseware(event.target.files?.[0]));
  $('cwChenjiButton').addEventListener('click', openChenjiDialog);
  $('chenjiClose').addEventListener('click', closeChenjiDialog);
  $('chenjiCancel').addEventListener('click', closeChenjiDialog);
  $('chenjiDialog').addEventListener('click', (event) => {
    if (event.target === $('chenjiDialog')) closeChenjiDialog();
  });
  $('chenjiLogin').addEventListener('click', handleChenjiLogin);
  $('chenjiChangeAccount').addEventListener('click', handleChenjiChangeAccount);
  for (const id of ['chenjiAccount', 'chenjiPassword']) {
    $(id).addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        handleChenjiLogin();
      }
    });
  }
  $('chenjiExam').addEventListener('change', handleChenjiExamChange);
  $('chenjiSubject').addEventListener('change', handleChenjiSubjectChange);
  $('chenjiClass').addEventListener('change', handleChenjiClassChange);
  $('chenjiGenerate').addEventListener('click', generateChenjiCoursewareFromDialog);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && chenji.open) {
      event.preventDefault();
      closeChenjiDialog();
    }
  });

  // 临时切出（课件继续在大屏播放）↔ 菜单里的「继续播放课件」回来；要真正结束用「结束播放」
  $('cwLeaveButton').addEventListener('click', () => { closeCwMorePopover(); leaveCoursewareToMenu(); });
  $('menuResumeCourseware').addEventListener('click', () => resumeCourseware());
  $('cwPenButton').addEventListener('click', () => { closeCwMorePopover(); setCoursewarePenMode(!state.cwBoard?.penMode); });

  // 平板横屏「更多」弹出菜单
  const cwMoreBtn = $('cwMoreButton');
  const cwMorePop = $('cwMorePopover');
  if (cwMoreBtn && cwMorePop) {
    cwMoreBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const open = cwMorePop.hidden;
      cwMorePop.hidden = !open;
      cwMoreBtn.setAttribute('aria-expanded', String(open));
    });
    $('cwMoreEndButton')?.addEventListener('click', () => {
      closeCwMorePopover();
      stopCourseware();
    });
    cwMorePop.addEventListener('click', (event) => {
      if (event.target.closest('[data-board-mode], [data-classroom-settings]')) {
        closeCwMorePopover();
      }
    });
    document.addEventListener('pointerdown', (event) => {
      if (cwMorePop.hidden) return;
      if (event.target.closest('#cwMorePopover, #cwMoreButton')) return;
      closeCwMorePopover();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !cwMorePop.hidden) closeCwMorePopover();
    });
  }

  bindPageLongPress('cwPrevPage', -1);
  bindPageLongPress('cwNextPage', 1);
  $('cwQuickPage').addEventListener('click', () => quickPagePicker.open());
  $('cwCloseButton').addEventListener('click', () => stopCourseware());

  bindLiveGestures();
  bindMediaGestures();
  // 课件预览的缩放 / 平移 / 点动与滑动翻页（缺了这一步 iPad 上只能看不能操作画面）
  bindCoursewareGestures();

  // Wacom / 手写笔双按键快捷功能：支持切换板擦、撤销、换色、换笔型、改粗细、翻页与清空。
  // 绑定在各页面舞台容器上，这样课件放映即使未点开画笔，也能直接用笔身按键翻页或一键进板擦。
  const cycleColorButton = (colorsId, currentColor) => {
    const dots = [...($(colorsId)?.querySelectorAll('[data-color]') || [])];
    if (!dots.length) return;
    const index = dots.findIndex(dot => dot.dataset.color.toLowerCase() === String(currentColor || '').toLowerCase());
    const next = dots[(index + 1) % dots.length];
    next?.click();
    if (next) toast(`已换色：${next.getAttribute('aria-label') || '下一色'}`, { duration: 1000 });
  };
  const cyclePenTypeButton = (barSelector, currentType) => {
    const buttons = [...document.querySelectorAll(`${barSelector} .pen-type-btn`)];
    if (!buttons.length) return;
    const index = buttons.findIndex(btn => btn.dataset.penType === currentType);
    const next = buttons[(index + 1) % buttons.length];
    next?.click();
    if (next) toast(`已切换：${next.textContent.trim()}`, { duration: 1000 });
  };

  for (const [targetId, resolve] of [
    ['cwStage', () => state.screen === 'CoursewarePlay' && {
      board: state.cwBoard,
      ensurePen: () => { if (!state.cwBoard?.penMode) setCoursewarePenMode(true); },
      eraser: () => {
        if (!state.cwBoard?.penMode) {
          setCoursewarePenMode(true);
          if (state.cwBoard && !state.cwBoard.eraser) $('cwEraserButton')?.click();
        } else {
          $('cwEraserButton')?.click();
        }
        toast(state.cwBoard?.eraser ? '已切换：板擦' : '已切换：画笔', { duration: 1000 });
      },
      undo: () => { $('cwUndoButton')?.click(); toast('已撤销', { duration: 900 }); },
      color: () => { if (!state.cwBoard?.penMode) setCoursewarePenMode(true); cycleColorButton('cwAnnotationColors', state.cwBoard?.color); },
      penType: () => { if (!state.cwBoard?.penMode) setCoursewarePenMode(true); cyclePenTypeButton('#cwAnnotationBar', state.cwBoard?.penType); },
      width: () => { if (!state.cwBoard?.penMode) setCoursewarePenMode(true); $('cwWidthButton')?.click(); },
      nextPage: () => navigateCourseware(1),
      prevPage: () => navigateCourseware(-1),
      clear: () => $('cwClearButton')?.click()
    }],
    ['mediaPreviewBox', () => state.screen === 'MediaCast' && {
      board: state.mediaBoard,
      eraser: () => {
        if (!state.mediaBoard?.penMode) {
          setMediaPenMode(true);
          if (state.mediaBoard && !state.mediaBoard.eraser) $('mediaEraserButton')?.click();
        } else {
          $('mediaEraserButton')?.click();
        }
        toast(state.mediaBoard?.eraser ? '已切换：板擦' : '已切换：画笔', { duration: 1000 });
      },
      undo: () => { $('mediaUndoButton')?.click(); toast('已撤销', { duration: 900 }); },
      color: () => { if (!state.mediaBoard?.penMode) setMediaPenMode(true); cycleColorButton('mediaAnnotationColors', state.mediaBoard?.color); },
      penType: () => { if (!state.mediaBoard?.penMode) setMediaPenMode(true); cyclePenTypeButton('#mediaAnnotationBar', state.mediaBoard?.penType); },
      width: () => { if (!state.mediaBoard?.penMode) setMediaPenMode(true); $('mediaWidthButton')?.click(); },
      nextPage: () => { if (!$('mediaNext')?.hidden && !$('mediaNext')?.disabled) $('mediaNext').click(); },
      prevPage: () => { if (!$('mediaPrev')?.hidden && !$('mediaPrev')?.disabled) $('mediaPrev').click(); },
      clear: () => $('mediaClearButton')?.click()
    }],
    ['recordStage', () => state.screen === 'Record' && {
      board: recordSession.board,
      teaching: recordSession.whiteboardActive,
      eraser: () => {
        $('recordEraserButton')?.click();
        toast(recordSession.board?.eraser ? '已切换：板擦' : '已切换：画笔', { duration: 1000 });
      },
      undo: () => { $('recordUndoButton')?.click(); toast('已撤销', { duration: 900 }); },
      color: () => cycleColorButton('recordColors', recordSession.board?.color),
      penType: () => cyclePenTypeButton('#recordPenBar', recordSession.board?.penType),
      width: () => $('recordWidthButton')?.click(),
      nextPage: () => { if (!$('recordNextPage')?.hidden && !$('recordNextPage')?.disabled) $('recordNextPage').click(); },
      prevPage: () => { if (!$('recordPrevPage')?.hidden && !$('recordPrevPage')?.disabled) $('recordPrevPage').click(); },
      clear: () => $('recordClearButton')?.click()
    }],
    ['boardCanvas', () => boardSession && {
      board: boardSession.board,
      teaching: true,
      eraser: () => {
        $('boardEraserButton')?.click();
        toast(boardSession?.board?.eraser ? '已切换：板擦' : '已切换：画笔', { duration: 1000 });
      },
      undo: () => { $('boardUndoButton')?.click(); toast('已撤销', { duration: 900 }); },
      color: () => cycleColorButton('boardColors', boardSession?.board?.color),
      penType: () => cyclePenTypeButton('#boardSheet', boardSession?.board?.penType),
      width: () => $('boardWidthButton')?.click(),
      clear: () => $('boardClearButton')?.click()
    }]
  ]) {
    bindStylusShortcuts($(targetId), () => {
      const context = resolve();
      if (!context) return null;
      const board = context.board;
      return {
        finish: () => {
          if (!board) return;
          if (context.teaching) { board.finish?.(); board.pointers?.clear?.(); }
          else board.endActiveStroke?.(true);
        },
        run: (actionKey) => {
          const fn = context[actionKey];
          if (typeof fn === 'function') fn();
        }
      };
    });
  }

  for(const [prefix,viewId] of [['cw','viewCoursewarePlay'],['media','viewMediaCast']]) {
    const view=$(viewId),footer=view.querySelector('.list-footer');
    const isCw=prefix==='cw';
    const nodes=ids=>()=>ids.map(id=>$(id));
    const roll=footer.querySelector('[data-student-roll]'),classes=footer.querySelector('[data-classroom-settings]');
    const boardButtons=[...(isCw?footer:$(prefix+'AnnotationBar')).querySelectorAll('[data-board-mode]')];
    const more=[...footer.querySelectorAll('.embedded-launch,.presenter-launch')];
    lessonToolbars.push(createNarrowToolbar({view,compact:isCw,onUpdate:syncMediaPenPlacement,
      primary:isCw?[$('cwPrevPage'),$('cwNextPage'),$('cwPenButton'),$('cwUndoButton'),$('cwClearButton'),roll,$('cwLeaveButton')]:[],
      bottom:isCw?[footer.querySelector('.embedded-launch')].filter(Boolean):[],
      penPrimary:isCw?[$('cwUndoButton')]:[],penMode:()=>!!(isCw?state.cwBoard:state.mediaBoard)?.penMode,groups:[
      {pen:true,className:'palette-row',nodes:nodes([prefix+'AnnotationColors',...(isCw?[]:[prefix+'ClearButton'])])},
      {pen:true,className:'ink-row',nodes:()=>[...(isCw?[]:[roll]),$(prefix+'WidthButton'),$(prefix+'EraserButton'),$(prefix+'UndoButton')]},
      {className:'board-row',pen:!isCw,nodes:()=>boardButtons},
      {className:'status-row',nodes:()=>isCw?[roll,$('cwClearButton'),$('cwPlayStatus')]:[]},
      {className:'class-row',visible:()=>isCw || !$('mediaImageActions').hidden,nodes:()=>[$(prefix+'PenButton'),classes,...(isCw?[]:[$('mediaRotate'),$('mediaCameraButton')])]},
      {className:'paging-row',visible:()=>isCw || !$('mediaSwitchRow').hidden,nodes:nodes(isCw?['cwPrevPage','cwNextPage','cwQuickPage']:['mediaPrev','mediaListButton','mediaNext'])},
      {className:'more-row',nodes:()=>more},
      {className:'session-row',nodes:nodes(isCw?['cwLeaveButton','cwCloseButton']:['mediaBack','mediaEndButton'])}
    ]}));
    for(const suffix of ['EraserButton','UndoButton']) {
      const button=$(prefix+suffix);button.setAttribute('aria-label',suffix==='EraserButton'?'板擦':'撤销');button.title=button.getAttribute('aria-label');
    }
  }
  lessonToolbars.forEach(t=>t.update());

  window.addEventListener('orientationchange', () => {
    setTimeout(() => handleOrientationChange(), 300);
  });
  const refitDisplay = () => {
    // 容器尺寸变化后标注画布要重新按新尺寸绘制
    state.mediaBoard?.render();
    state.cwBoard?.render();
    // 课件预览要按新舞台尺寸重新适配并回到顶部对齐（同安卓 onSizeChanged）
    if (state.screen === 'CoursewarePlay') refitCoursewareViewport();
  };
  window.addEventListener('resize', () => { sendOrientationNow(); refitDisplay(); });
  window.addEventListener('appdisplaychange', refitDisplay);

  // 舞台尺寸不一定伴随 window resize：底部横条换行、键盘/分屏压缩视口都会只改舞台。
  // 不重新适配的话，"整页放下"的宽度会停留在按旧舞台算出来的值上（可能又被裁掉底部）。
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      if (state.screen !== 'Record') return;
      const session = recordSession;
      const image = session.kind === 'image' ? session.images.get(session.page) : null;
      if (image) renderRecordImageCanvas(image);
      session.board?.requestFullRedraw();
      session.board?.render();
      markRecordBaseDirty();
      const snap = session.instantViewSnapshot;
      if (snap && snap.key && snap.key === recordViewStorageKey()) {
        const pending = session.pendingResizeAnchor;
        const anchor = pending && pending.expiresAt > performance.now() ? pending.anchor : 'center';
        restoreRecordViewCenter(snap, anchor);
      }
      clampRecordFloatTools();
      scheduleRecordMinimap();
    }).observe($('recordStage'));
    const stage = coursewareStage();
    if (stage) {
      new ResizeObserver(() => {
        if (state.screen === 'CoursewarePlay') refitCoursewareViewport();
      }).observe(stage);
    }
  }

  // iOS 的视口偏移复位（键盘收起后点击整体错位），实现见上面的 keepDocumentPinned 一组函数
  window.addEventListener('scroll', keepDocumentPinned, { passive: true });
  window.visualViewport?.addEventListener('scroll', keepDocumentPinned);
  // 收起键盘是异步的：resize 之后偏移还会晚一点落定，所以顺带补两次
  window.visualViewport?.addEventListener('resize', pinDocumentSoon);
  document.addEventListener('focusout', () => setTimeout(pinDocumentSoon, 0));
  // 兜底：每次按下之前都确认没有残留偏移，避免这一次点击又落到别处
  document.addEventListener('pointerdown', keepDocumentPinned, { passive: true, capture: true });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      state.lastHiddenAt = Date.now();
      return;
    }
    // 从后台回来时 iOS 可能还带着切走前的视口偏移（比如带着键盘切到别的 App）
    pinDocumentSoon();
    if (state.screen === 'Network') connectCampus();
    else handleResume();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) handleResume(); });
  window.addEventListener('online', () => state.signaling?.resume());

}

let lastOrientationCategory = null;

function orientationCategory() {
  const angle = deviceAngle();
  return angle === 90 || angle === 270 ? 'landscape' : 'portrait';
}

/**
 * 屏幕在竖屏/横屏之间切换时，iOS 摄像头流的内容方向不会自动跟随
 * （Android 靠 WebRTC CVO 动态旋转，网页版 canvas 没有该机制）。
 * 因此重新采集一次，让 iOS 按当前方向初始化流，保证画面正立。
 */
async function handleOrientationChange() {
  sendOrientationNow();
  updateLiveStatus();

  const category = orientationCategory();
  if (category === lastOrientationCategory) return;
  lastOrientationCategory = category;

  // 仅在摄像头直播页（含预览与正在直播）时重建；图片投屏不需要
  if (state.screen !== 'Live' || state.liveMode !== 'camera') return;
  if (state.pipeline?.sourceKind !== 'camera') return;

  setLiveMessage('正在调整画面方向...');
  try {
    await state.pipeline.reopenCamera();
    sendOrientationNow();
    delete $('liveStatus').dataset.userMessage;
    updateLiveUI();
    updateLiveStatus();
  } catch (error) {
    setLiveMessage('方向调整失败，可点“旋转”修正');
  }
}

/** 从后台回到前台：恢复摄像头与推流（iOS 切后台会释放摄像头） */
let resumeTask = null;
function handleResume({ force = false } = {}) {
  state.signaling?.resume();
  if (!state.joined || state.screen !== 'Live' || document.visibilityState === 'hidden') return;
  if (resumeTask) return resumeTask;
  resumeTask = resumeLive({ force }).finally(() => { resumeTask = null; });
  return resumeTask;
}

async function resumeLive({ force }) {
  if (!force && Date.now() - state.lastHiddenAt < 800) return;
  const shouldPublish = state.liveActive || state.resumeLiveAfterJoin;
  if (state.liveMode === 'image') {
    if (shouldPublish) await restartLive();
    return;
  }

  // 后台期间方向可能已变化，先同步（类别变化时内部会重建流并上报）
  if (orientationCategory() !== lastOrientationCategory) {
    await handleOrientationChange();
  }

  const track = state.pipeline?.cameraStream?.getVideoTracks?.()[0];
  if (!track || track.readyState === 'ended' || track.muted) {
    setLiveMessage('正在恢复摄像头...');
    try {
      await state.pipeline.openCamera({
        facing: state.pipeline.facing || 'back',
        width: CAMERA_WIDTH,
        height: CAMERA_HEIGHT,
        fps: CAMERA_FPS,
        preserveLockedFrame: true
      });
      if (shouldPublish && state.joined && state.screen === 'Live') await restartLive();
      delete $('liveStatus').dataset.userMessage;
      updateLiveStatus();
    } catch {
      setLiveMessage('摄像头恢复失败，请返回重试');
    }
    return;
  }

  if (shouldPublish) {
    const iceState = state.publisher?.iceConnectionState || '';
    if (force || state.resumeLiveAfterJoin || iceState === 'failed' || iceState === 'disconnected' || iceState === 'closed') {
      await restartLive();
    }
  }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (!window.isSecureContext) return;
  window.addEventListener('load', () => {
    dropLegacyServiceWorker()
      .then(() => navigator.serviceWorker.register('../sw.js'))
      .catch(() => {
        /* 注册失败不影响使用 */
      });
  });
}

/** 注销旧版注册在 `<前缀>/ios/` 作用域下的 Service Worker。
    那个作用域收不到"不带结尾斜杠"的老入口（`<前缀>/ios` 只是 `<前缀>/ios/` 的前缀），
    主屏幕图标按这个地址启动时拿不到任何离线兜底。新 SW 位于 `<前缀>/sw.js`，默认作用域
    覆盖整个前缀目录；但"作用域更长者优先"，不注销旧注册的话它仍会接管 `<前缀>/ios/`。 */
async function dropLegacyServiceWorker() {
  try {
    const keepScope = new URL('../', window.location.href).pathname;
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(
      registrations
        .filter((registration) => new URL(registration.scope).pathname !== keepScope)
        .map((registration) => registration.unregister())
    );
  } catch {
    /* 忽略：注销失败不影响本次注册 */
  }
}

function displayAppVersion() {
  try {
    const nativeVer = typeof window.MyClassNative?.version === 'function'
      ? String(window.MyClassNative.version() || '').trim()
      : '';
    if (nativeVer) return nativeVer;
  } catch { /* ignore */ }
  return String(state.config?.iosVersion || state.config?.apkVersion || '').trim();
}

function updateDisplayedVersion() {
  const version = displayAppVersion();
  const versionText = version ? `v${version}` : '';
  $('authVersion').textContent = versionText;
  $('connectVersion').textContent = versionText;
  $('menuVersion').textContent = state.temporary
    ? '临时使用 · 下课后清除全部资料'
    : `已登录：${state.username || ''}${versionText ? ` · ${versionText}` : ''}`;
}

// 本机“上次运行的版本号”。与服务端 /api/config 的 iosVersion 不一致，说明服务器已升级。
const VERSION_STORAGE_KEY = 'seenVersion';
// 老师在更新提示里点过“稍后”的版本号。只放内存里的标记会随页面重载丢失，
// 于是同一版本每次打开都再弹一次；存下来后同一个版本只提示一次。
const DISMISSED_VERSION_KEY = 'dismissedVersion';
let updatePromptDismissed = false;

function serverVersion() {
  return String(state.config?.iosVersion || state.config?.apkVersion || '').trim();
}

function seenVersion() {
  return String(storage.get(VERSION_STORAGE_KEY) || '').trim();
}

function dismissedVersion() {
  return String(storage.get(DISMISSED_VERSION_KEY) || '').trim();
}

/** 启动自检：服务端版本与本机上次运行的版本不一致时提示更新 */
function checkForUpdate() {
  const latest = serverVersion();
  if (!latest) return;
  const seen = seenVersion();
  if (!seen) {
    // 首次运行（或刚清过缓存）：只记录，不打扰
    storage.set(VERSION_STORAGE_KEY, latest);
    return;
  }
  if (seen === latest) return;
  if (dismissedVersion() === latest) return; // 这个版本老师点过“稍后”，不再每次弹
  showUpdateDialog(seen, latest);
}

let lastUpdateConfigAt = 0;

/** 回前台 / 从浏览器缓存恢复时重新拉一次配置，再比对版本 */
async function refreshConfigAndCheckUpdate() {
  const now = Date.now();
  if (now - lastUpdateConfigAt < 15000) return;
  lastUpdateConfigAt = now;
  try {
    const config = await loadConfig();
    if (config && typeof config === 'object') state.config = { ...state.config, ...config };
  } catch {
    // 网络异常时保留旧配置，下次回前台再试
  }
  checkForUpdate();
}

/** 去掉地址栏里的缓存穿透参数（applyUpdate / “清除缓存并重新打开”写入的 ?v=）。
    它只对写入后的那一次重载有意义：留着会让“添加到主屏幕”存下一个带参数的地址，
    也容易让人以为页面地址不对。只替换当前历史条目，不新增记录。 */
function cleanCacheBustParam() {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('v')) return;
    url.searchParams.delete('v');
    window.history.replaceState(null, '', url.href);
  } catch {
    /* 忽略：个别 WebView 不允许 replaceState，留着参数也不影响使用 */
  }
}

function showUpdateDialog(current, latest, options = {}) {
  if (updatePromptDismissed && options.force !== true) return;
  const upToDate = current === latest;
  $('updateTitle').textContent = upToDate ? '已是最新版本' : '发现新版本';
  $('updateCurrent').textContent = `v${current}`;
  $('updateLatest').textContent = `v${latest}`;
  $('updateHint').textContent = upToDate
    ? '若界面仍是旧版或显示异常，可点“清除缓存并更新”。'
    : '建议点“重新加载”；若界面仍是旧版，请点“清除缓存并更新”。';
  $('updateDialog').hidden = false;
}

function dismissUpdateDialog() {
  updatePromptDismissed = true;
  // 记住“这个版本已经问过了”，否则下次打开还会再弹一次
  const latest = serverVersion();
  if (latest) storage.set(DISMISSED_VERSION_KEY, latest);
  $('updateDialog').hidden = true;
}

/** 清空 Cache Storage 与 Service Worker：老师无需再手动进设置清理 */
async function clearAppCaches() {
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
  } catch {
    /* ignore */
  }
  try {
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((registration) => registration.unregister()));
    }
  } catch {
    /* ignore */
  }
}

/** 让已注册的 Service Worker 立刻回源检查，避免继续命中旧缓存 */
async function nudgeServiceWorker() {
  try {
    const registration = await navigator.serviceWorker?.getRegistration?.();
    await registration?.update?.();
  } catch {
    /* ignore */
  }
}

/** 应用更新：记录最新版本号后带缓存穿透参数重新加载 */
async function applyUpdate({ clearCache = false } = {}) {
  const latest = serverVersion();
  if (latest) {
    storage.set(VERSION_STORAGE_KEY, latest);
    storage.remove(DISMISSED_VERSION_KEY); // 已经更新到最新，之前的“稍后”标记作废
  }
  $('updateDialog').hidden = true;
  showOverlay(clearCache ? '正在清除缓存并更新…' : '正在重新加载…');
  if (clearCache) await clearAppCaches();
  else await nudgeServiceWorker();
  const url = new URL(window.location.href);
  if (latest) url.searchParams.set('v', latest);
  window.location.replace(url.href);
}

// ---------------------------------------------------------------- 安卓壳（WebView）

/** 安卓壳注入了 window.MyClassNative 才加载桥接模块；iPhone / 浏览器不受任何影响。 */
let clipboardLinkControls = null;
let nativeShell = null;
function setupAndroidShell() {
  if (!window.MyClassNative) return;
  import('./nativeShell.mjs?v=20261231-sched1').then(({ setupNativeShell }) => {
    nativeShell = setupNativeShell({
      state: () => state,
      toast,
      uploadFile: (file) => uploadCourseware(file),
      isRecording: () => Boolean(recordSession.recorder),
      checkClipboardLink: (payload) => clipboardLinkControls?.checkAuto?.(payload),
      openSchedule: (tab) => {
        if (state.token) showHome('settings');
        scheduleManager?.open?.(tab || 'week');
      },
      onSchedulePermissionChanged: () => scheduleManager?.onNativePermissionChanged?.(),
      // 屏幕共享前先让出大屏：结束摄像头直播和图片视频投屏
      prepareScreenShare: () => {
        if (state.media.index >= 0) stopMediaCast();
        stopLive({ notify: false });
      }
    });
  }).catch((error) => console.warn('[MyClass] 安卓壳桥接加载失败', error));
}

// ---------------------------------------------------------------- 启动

scheduleManager = createScheduleManager({
  getToken: () => state.token,
  getApiBase: () => state.apiBase,
  onProgressUpdated: () => updateMenuResumeTile(),
  toast
});
$('settingsOpenSchedule')?.addEventListener('click', () => scheduleManager.open('week'));
$('settingsOpenScheduleAi')?.addEventListener('click', () => scheduleManager.open('ai'));
$('settingsOpenScheduleOverrides')?.addEventListener('click', () => scheduleManager.open('overrides'));
$('settingsOpenScheduleReminder')?.addEventListener('click', () => scheduleManager.open('reminder'));
scheduleManager.updateSettingsCardSummary();

displayControls = setupDisplayControls({ toast });
setupGlobalStylusCursor();
bootstrap();
setupAndroidShell();
// 记录初始方向类别，供旋转时判断是否需要重建摄像头流
lastOrientationCategory = orientationCategory();

if (!isIos() && !window.MyClassNative) {
  console.info('[MyClass] 以通用移动端兼容模式运行');
}
if (isStandalone()) {
  console.info('[MyClass] 以全屏 App 模式运行');
}

// 轻量只读钩子：供自动化测试 / 网页内调试使用，不暴露任何凭据
window.__myclassApp = {
  get screen() {
    return state.screen;
  },
  get pipeline() {
    return state.pipeline;
  },
  get joined() {
    return state.joined;
  },
  openCamera: () => openCameraLive(),
  showImage: (file) => showImageLive(file)
};

