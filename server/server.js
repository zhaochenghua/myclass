const fs = require('fs');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');
const setupWebSocket = require('./websocket');
const { RoomManager } = require('./roomManager');
const { normalizeAnnotation } = require('./annotationStore');
const { createCoursewareStore } = require('./coursewareStore');
const { createChenjiSession } = require('./chenjiSession');
const { createChenjiCredentialStore } = require('./chenjiCredentials');
const { createChenjiCoursewareGenerator } = require('./chenjiCourseware');
const { createMistakeBookPdfZipExporter } = require('./mistakeBookPdfZip');
const { decodeCoursewareFileName, resolveFriendlyUploadFileName } = require('./coursewareFilename');
const { extractCoursewareZip } = require('./coursewareZip');
const { createPdfPageRenderer, isServerPdfRenderAvailable } = require('./pdfPageRenderer');
const { preparePdfForPublish } = require('./pdfDecrypt');
const { createCoursewareAdjustments } = require('./coursewareAdjustments');
const { expandAnimations, PROFILE: ANIMATION_PROFILE, STATIC_PROFILE } = require('./expandAnimations');
const { createClassStore } = require('./classStore');
const { createScheduleStore, buildIcsFromSchedule } = require('./scheduleStore');
const { createUsageStore, chinaDay } = require('./usageStore');
const { createGuestAccounts } = require('./guestAccounts');
const { createFontStore } = require('./fontStore');
const { mountFontRoutes } = require('./fontHttp');
const { extractDocumentFonts, FONT_DETECTION_VERSION } = require('./documentFonts');
const { MAX_NOTE_CHARS } = require('./pptxNotes');
const { isFamilyInstalled } = require('./fontNames');
const { createFontRegeneration } = require('./fontRegeneration');
const { VIDEO_EXTENSIONS, transcodeVideoToMp4 } = require('./videoTranscode');

const SERVER_IP = process.env.SERVER_IP || '10.30.13.1';
const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 3000);
const PATH_PREFIX = normalizePrefix(process.env.PATH_PREFIX || '/myclass');
const PUBLIC_BASE_URL = removeTrailingSlash(
  // Android 的网络安全配置允许校园网固定 IP 的 HTTP；下载地址也必须与此一致，
  // 否则更新器会因为 ai.nbsdszx.cn 的明文 HTTP 被 Android 拒绝。
  process.env.PUBLIC_BASE_URL || `http://${SERVER_IP}${PATH_PREFIX}`
);
// 版本号必须以 server/data/versions.json 为准（由 Android 构建脚本自动写入）。
// 不要为 appVersion 在此硬编码默认值，否则容易被误认为改这里就能生效。
const DEFAULT_WINDOWS_VERSION = process.env.WINDOWS_VERSION || '0.1.22';
const DEFAULT_IOS_VERSION = process.env.IOS_VERSION || '1.0.0-20260902';
const VERSIONS_PATH = path.join(__dirname, 'data', 'versions.json');
let versionsCache = { mtimeMs: -1, data: null };

// 版本号从 data/versions.json 动态读取（带 mtime 缓存），改文件即生效，无需重启
function readVersions() {
  let stat;
  try {
    stat = fs.statSync(VERSIONS_PATH);
  } catch {
    console.warn('[versions] 未找到 server/data/versions.json，appVersion 将显示为空，请通过构建脚本生成');
    return {
      appVersion: '',
      legacyAppVersion: '',
      windowsVersion: DEFAULT_WINDOWS_VERSION,
      iosVersion: DEFAULT_IOS_VERSION
    };
  }
  if (versionsCache.data && versionsCache.mtimeMs === stat.mtimeMs) {
    return versionsCache.data;
  }
  let data = {
    appVersion: '',
    legacyAppVersion: '',
    windowsVersion: DEFAULT_WINDOWS_VERSION,
    iosVersion: DEFAULT_IOS_VERSION
  };
  try {
    const raw = JSON.parse(fs.readFileSync(VERSIONS_PATH, 'utf8'));
    if (typeof raw.appVersion === 'string' && raw.appVersion.trim()) {
      data.appVersion = raw.appVersion.trim();
    }
    if (typeof raw.legacyAppVersion === 'string' && raw.legacyAppVersion.trim()) {
      data.legacyAppVersion = raw.legacyAppVersion.trim();
    }
    if (typeof raw.windowsVersion === 'string' && raw.windowsVersion.trim()) {
      data.windowsVersion = raw.windowsVersion.trim();
    }
    if (typeof raw.iosVersion === 'string' && raw.iosVersion.trim()) {
      data.iosVersion = raw.iosVersion.trim();
    }
  } catch {}
  versionsCache = { mtimeMs: stat.mtimeMs, data };
  return data;
}

function getDownloadBaseUrl(req) {
  // Public access terminates HTTPS at the reverse proxy; use the validated Host,
  // not the backend HTTP protocol or an untrusted X-Forwarded-Host header.
  return req && !isInternalViewerHost(req.hostname)
    ? `https://${req.hostname}${PATH_PREFIX}`
    : PUBLIC_BASE_URL;
}

function getApkUrl(req) {
  const { appVersion } = readVersions();
  return `${getDownloadBaseUrl(req)}/myclass.apk?v=${encodeURIComponent(appVersion)}`;
}

function getLegacyApkUrl(req) {
  const { legacyAppVersion } = readVersions();
  const suffix = legacyAppVersion ? `?v=${encodeURIComponent(legacyAppVersion)}` : '';
  return `${getDownloadBaseUrl(req)}/myclass-legacy.apk${suffix}`;
}

function getDownloadQrUrl(req, platform) {
  if (platform === 'android') {
    const { appVersion } = readVersions();
    const suffix = appVersion ? `&v=${encodeURIComponent(appVersion)}` : '';
    return `${getDownloadBaseUrl(req)}/download.html?platform=android${suffix}`;
  }
  if (platform === 'android-legacy') {
    const { legacyAppVersion } = readVersions();
    const suffix = legacyAppVersion ? `&v=${encodeURIComponent(legacyAppVersion)}` : '';
    return `${getDownloadBaseUrl(req)}/download.html?platform=android-legacy${suffix}`;
  }
  return getPackageUrl(req, platform);
}

function isInAppBlockedBrowser(req) {
  const ua = String(req.get('user-agent') || '');
  if (/MicroMessenger|DingTalk/i.test(ua)) return true;
  if (/\bQQ\//i.test(ua) && !/MQQBrowser/i.test(ua)) return true;
  return false;
}

function getPackageUrl(req, platform) {
  if (platform === 'android') return getApkUrl(req);
  if (platform === 'android-legacy') return getLegacyApkUrl(req);
  if (platform === 'windows') {
    return `${getDownloadBaseUrl(req)}/myclass-windows.exe?v=${encodeURIComponent(readVersions().windowsVersion)}`;
  }
  if (platform === 'windows-upload') return `${getDownloadBaseUrl(req)}/public/myclass-upload-win.zip`;
  if (platform === 'tv') return `${getDownloadBaseUrl(req)}/public/myclass-tv.apk`;
  // Linux 课件上传插件：dpkg 安装包由 uos/build-deb.sh 生成，部署在 web/public 下。
  // 统信 UOS / Deepin 已适配；银河麒麟（peony）为待实测分支，见 uos/myclass-upload-kylin.desktop。
  if (platform === 'linux') return `${getDownloadBaseUrl(req)}/public/myclass-upload.deb`;
  return null;
}

// iPhone 网页版必须走 https：iOS Safari 只允许在安全上下文中访问摄像头。
// 若 PUBLIC_BASE_URL 已是 https 则直接复用（例如域名证书），否则回退到 IP 自签证书地址。
const IOS_BASE_URL = removeTrailingSlash(
  process.env.IOS_BASE_URL ||
    (PUBLIC_BASE_URL.startsWith('https://')
      ? PUBLIC_BASE_URL
      : `https://${SERVER_IP}${PATH_PREFIX}`)
);
// HTTPS 监听端口，0 表示关闭；证书不存在时同样不会启动。
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 0);
const TLS_KEY_PATH = process.env.TLS_KEY || path.join(__dirname, 'data', 'tls', 'server.key');
const TLS_CERT_PATH = process.env.TLS_CERT || path.join(__dirname, 'data', 'tls', 'server.crt');

function getIosUrl(req) {
  const { iosVersion } = readVersions();
  const base = req && !isInternalViewerHost(req.hostname) ? getDownloadBaseUrl(req) : IOS_BASE_URL;
  return `${base}/ios/?v=${encodeURIComponent(iosVersion)}`;
}
// A classroom displayed on the campus IP must still provide a publicly trusted
// HTTPS entry for WeChat. Keep this origin stable so saved phone tokens work.
const CLASSROOM_BASE_URL = removeTrailingSlash(process.env.CLASSROOM_BASE_URL || 'https://sz.imst.xyz' + PATH_PREFIX);
function getClassroomUrl(room) {
  const url = new URL(`${CLASSROOM_BASE_URL}/ios/`);
  url.searchParams.set('code', room.code);
  url.searchParams.set('entry', room.entryKey);
  return url.href;
}
const ROOM_TTL_MS = Number(process.env.ROOM_TTL_MS || 2 * 60 * 60 * 1000);
// 大屏断开后保留房间（连接码）的宽限期，默认 5 分钟，设为 0 可恢复“断开即失效”
const VIEWER_GRACE_MS = Number(process.env.VIEWER_GRACE_MS || 5 * 60 * 1000);
const ALLOWED_HOSTS = new Set(
  (process.env.ALLOWED_HOSTS || `${SERVER_IP},localhost,127.0.0.1,ai.nbsdszx.cn,sz.imst.xyz`)
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
);

// -- 用户系统 --
const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const secretPath = path.join(dataDir, '.auth_secret');
let AUTH_SECRET = process.env.AUTH_SECRET;
if (!AUTH_SECRET) {
  try { AUTH_SECRET = fs.readFileSync(secretPath, 'utf8').trim(); } catch {}
  if (!AUTH_SECRET) {
    AUTH_SECRET = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, AUTH_SECRET, 'utf8');
  }
}
const INACTIVE_USER_DELETE_DAYS = Number(process.env.INACTIVE_USER_DELETE_DAYS || 60);
const usersPath = path.join(dataDir, 'users.json');
const { readUsers, writeUsers } = require('./userStore').createUserStore(usersPath);
const classStore = createClassStore(path.join(dataDir, 'classes.json'));
const scheduleStore = createScheduleStore(path.join(dataDir, 'schedules.json'));
const usageStore = createUsageStore(path.join(dataDir, 'usage'));
usageStore.initialize().catch(error => console.error('Usage statistics unavailable:', error.message));
function recordUsage(user, metric, details) {
  if (user?.temporary) return;
  // Analytics failure must never reject a login, upload or classroom message.
  usageStore.record(user, metric, details).catch(error => console.error('Usage recording failed:', error.message));
}

const app = express();
const server = http.createServer(app);
const webRoot = path.resolve(__dirname, '..', 'web');
const publicRoot = path.join(webRoot, 'public');
const apkPath = path.join(publicRoot, 'myclass.apk');
const legacyApkPath = path.join(publicRoot, 'myclass-legacy.apk');
const windowsInstallerPath = path.join(publicRoot, 'myclass-windows.exe');
const coursewareRoot = path.resolve(process.env.COURSEWARE_ROOT || path.join(publicRoot, 'courseware'));
const coursewareAdjustments = createCoursewareAdjustments(coursewareRoot);
const tempRoot = path.join(__dirname, 'tmp', 'courseware');
const pdfPageRenderer = createPdfPageRenderer({ cacheRoot: path.join(tempRoot, 'pdf-page-cache') });
const COURSEWARE_MAX_BYTES = Number(process.env.COURSEWARE_MAX_BYTES || 2 * 1024 * 1024 * 1024);
const COURSEWARE_REQUEST_TIMEOUT_MS = Number(
  process.env.COURSEWARE_REQUEST_TIMEOUT_MS || 30 * 60 * 1000
);
// 视频上传后统一转成浏览器通用的 H.264/AAC 1080p MP4，不保留原始视频。
const VIDEO_TRANSCODE_ENABLED = !['0', 'false', 'off', 'no'].includes(
  String(process.env.VIDEO_TRANSCODE || '1').trim().toLowerCase()
);
const upload = multer({
  dest: tempRoot,
  limits: {
    fileSize: COURSEWARE_MAX_BYTES
  }
});

const mistakeZipUploadRoot = path.join(tempRoot, 'mistake-book-zip-uploads');
fs.mkdirSync(mistakeZipUploadRoot, { recursive: true });
const mistakeZipUpload = multer({
  dest: mistakeZipUploadRoot,
  limits: {
    fileSize: 32 * 1024 * 1024,
    files: 2510,
    fields: 16
  }
});

function parseMistakeZipRequest(req, res, next) {
  if (req.is('multipart/form-data')) {
    mistakeZipUpload.fields([
      { name: 'manifest', maxCount: 1 },
      { name: 'asset', maxCount: 2500 }
    ])(req, res, err => {
      if (!err) return next();
      const status = err.code === 'LIMIT_FILE_SIZE' || err.code === 'LIMIT_FILE_COUNT' ? 413 : 400;
      next(publicError(status, err.code === 'LIMIT_FILE_COUNT'
        ? '导出的图片数量过多（超过 2500 张），请分批导出'
        : `导出数据过大或格式无效（${err.message || err.code}）`));
    });
    return;
  }
  next();
}

fs.mkdirSync(coursewareRoot, { recursive: true });
fs.mkdirSync(tempRoot, { recursive: true });
const PPT_ANIMATION_MODE = process.env.PPT_ANIMATION_MODE || 'expand';
if (!['expand', 'static'].includes(PPT_ANIMATION_MODE)) throw new Error('PPT_ANIMATION_MODE must be expand or static');
const fontStore = createFontStore();
const fontsReady = fontStore.initialize();
fontsReady.catch(error => console.error('Font storage unavailable:', error.message));
// Cap expensive re-conversions per request; the admin page asks again while
// courseware remains, so a long batch never blocks one HTTP response for long.
const FONT_REGENERATE_LIMIT = Math.max(1, Number(process.env.FONT_REGENERATE_LIMIT || 10));
const FONT_SCAN_LIMIT = Math.max(0, Number(process.env.FONT_SCAN_LIMIT || 10));

// Detect fonts the document needs but the server cannot render. Returns an
// array of missing family names, or null when the platform cannot query fonts.
async function detectMissingFonts(file, ext) {
  if (!['.pptx', '.docx'].includes(ext)) return [];
  const families = await fontStore.knownFamilies();
  if (!families) return null;
  const { supported, fonts } = await extractDocumentFonts(file, ext);
  if (!supported) return null;
  return fonts.filter(name => !isFamilyInstalled(name, families));
}

const coursewareStore = createCoursewareStore({
  root: coursewareRoot,
  prefix: PATH_PREFIX,
  convertOfficeToPdf,
  detectMissingFonts,
  fontDetectionVersion: FONT_DETECTION_VERSION,
  officeProfile: ext => {
    const base = ['.ppt', '.pptx'].includes(ext) ? (PPT_ANIMATION_MODE === 'expand' ? ANIMATION_PROFILE : STATIC_PROFILE) : '';
    return fontStore.revision() ? `${base || 'office'}-f${fontStore.revision()}` : base;
  },
  listLimit: Number(process.env.COURSEWARE_LIST_LIMIT || 0)
});
const {
  list: listStoredCourseware,
  remember: rememberCourseware,
  remove: deleteStoredCourseware,
  rename: renameStoredCourseware,
  setPinned: setCoursewarePinned,
  readIndex: readCoursewareIndex
} = coursewareStore;

const guestAccounts = createGuestAccounts({ readUsers, writeUsers,
  removeData: async id => {
    for (const item of await readCoursewareIndex()) {
      if (item.userId === id) await coursewareAdjustments.remove(item.id);
    }
    await coursewareStore.removeOwner(id);
    await classStore.removeOwner(id);
    await scheduleStore.removeOwner(id);
  }
});
guestAccounts.ready.catch(error => console.error('Temporary account recovery failed:', error.message));
const chenjiCredentials = createChenjiCredentialStore({
  root: path.join(dataDir, 'chenji-accounts'),
  secret: process.env.CHENJI_CREDENTIAL_KEY || AUTH_SECRET
});
const chenjiSession = createChenjiSession({ credentials: chenjiCredentials });
const chenjiCourseware = createChenjiCoursewareGenerator({
  publishCourseware,
  tempRoot: path.join(tempRoot, 'chenji')
});
const mistakeBookPdfZip = createMistakeBookPdfZipExporter({
  webRoot,
  tempRoot: path.join(tempRoot, 'mistake-book-zip')
});

// The admin font page shows which fonts courseware still lacks and re-converts
// affected Office files once an installed font can be applied.
const fontRegeneration = createFontRegeneration({
  fontStore, coursewareStore, limit: FONT_REGENERATE_LIMIT, scanLimit: FONT_SCAN_LIMIT,
  // The administrator's site-wide prompt needs account names for affected
  // courseware owners; ordinary teachers never receive this overview.
  listUsers: readUsers
});

server.requestTimeout = COURSEWARE_REQUEST_TIMEOUT_MS;
server.timeout = COURSEWARE_REQUEST_TIMEOUT_MS;
server.headersTimeout = Math.min(120000, COURSEWARE_REQUEST_TIMEOUT_MS);

app.disable('x-powered-by');
app.use(`${PATH_PREFIX}/api/courseware/:id/adjustments`, requireAuth, express.json({ limit: '16mb' }));
app.use(`${PATH_PREFIX}/api/chenji/courseware`, express.json({ limit: '80mb' }));
app.use(`${PATH_PREFIX}/api/mistake-book/export-zip`, express.json({ limit: '120mb' }));
app.use(`${PATH_PREFIX}/api/courseware/:id/annotations`, express.json({ limit: '4mb' }));
app.use(`${PATH_PREFIX}/api/courseware/:id/images`, express.json({ limit: '16mb' }));
app.use(`${PATH_PREFIX}/api/courseware/:id/pages`, express.json({ limit: '16mb' }));
app.use(`${PATH_PREFIX}/api/courseware/:id/export`, express.json({ limit: '48mb' }));
app.use(`${PATH_PREFIX}/api/prep-board/annotations`, express.json({ limit: '16mb' }));
app.use(`${PATH_PREFIX}/api/prep-board/to-pdf`, express.json({ limit: '16mb' }));
app.use(express.json({ limit: '256kb' }));

app.use((req, res, next) => {
  if (!isAllowedHost(req.headers.host)) {
    res.status(403).send('Forbidden host');
    return;
  }

  if (!isAllowedOrigin(req.headers.origin)) {
    res.status(403).send('Forbidden origin');
    return;
  }

  // 仅对允许来源返回跨域头，Android WebSocket/同源浏览器请求不依赖该头。
  if (req.headers.origin) {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }

  next();
});

mountFontRoutes(app, { prefix: PATH_PREFIX, requireAuth, store: fontStore, tempRoot,
  missingState: fontRegeneration.state, regenerate: fontRegeneration.regenerate });

app.get('/', (req, res) => {
  res.redirect(`${PATH_PREFIX}/`);
});

// Classroom viewers use the campus IP; leave iOS HTTPS, API and downloads unchanged.
app.get([PATH_PREFIX, `${PATH_PREFIX}/`, `${PATH_PREFIX}/index.html`], (req, res, next) => {
  if (!['ai.nbsdszx.cn', 'ai.imst.xyz'].includes(req.hostname)) return next();
  const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  res.redirect(302, `http://${SERVER_IP}${PATH_PREFIX}/${query}`);
});

app.get(`${PATH_PREFIX}/health`, (req, res) => {
  res.json({ ok: true, service: 'myclass', pathPrefix: PATH_PREFIX });
});

app.get(`${PATH_PREFIX}/api/config`, (req, res) => {
  const { appVersion, legacyAppVersion, windowsVersion, iosVersion } = readVersions();
  const iosUrl = getIosUrl(req);
  res.set('Cache-Control', 'no-store');
  res.json({
    title: '上课投屏平台',
    apkVersion: appVersion,
    apkUrl: getApkUrl(req),
    legacyApkVersion: legacyAppVersion,
    legacyApkUrl: getLegacyApkUrl(req),
    windowsVersion,
    windowsUrl: getPackageUrl(req, 'windows'),
    windowsUploadUrl: getPackageUrl(req, 'windows-upload'),
    tvUrl: getPackageUrl(req, 'tv'),
    linuxUrl: getPackageUrl(req, 'linux'),
    iosVersion,
    iosUrl,
    serverPdfRender: isServerPdfRenderAvailable(),
    iosRequiresCertificate: isInternalViewerHost(new URL(iosUrl).hostname),
    showDownloadLinks: true,
    wsPath: `${PATH_PREFIX}/ws`,
    roomTtlSeconds: Math.floor(ROOM_TTL_MS / 1000),
    video: {
      width: 1920,
      height: 1440,
      fps: 24
    },
    rtc: {
      iceServers: [
        {
          // coturn 同端口同时提供 STUN，让跨网段但 NAT 支持端口映射时能 srflx 直连，减少走中继
          urls: ['stun:10.30.13.1:3478']
        },
        {
          urls: [
            'turn:10.30.13.1:3478?transport=udp',
            'turn:10.30.13.1:3478?transport=tcp'
          ],
          username: 'myclass',
          credential: 'myclass2026turn'
        }
      ]
    }
  });
});

app.get([`${PATH_PREFIX}/api/apk-qrcode.svg`, `${PATH_PREFIX}/api/download-qrcode.svg`], async (req, res, next) => {
  try {
    const platform = req.path.endsWith('/apk-qrcode.svg') ? 'android' : req.query.platform;
    const url = getDownloadQrUrl(req, platform);
    if (!url) return res.status(400).json({ error: '请选择安卓、Windows、Linux 或安卓 TV' });
    const svg = await QRCode.toString(url, {
      type: 'svg',
      margin: 2,
      width: 360,
      color: {
        dark: '#061014',
        light: '#f7fbff'
      }
    });
    res.set('Cache-Control', 'no-store').type('image/svg+xml').send(svg);
  } catch (error) {
    next(error);
  }
});

// iPhone 网页版入口二维码（扫码后在 Safari 打开，可"添加到主屏幕"当 App 用）
app.get(`${PATH_PREFIX}/api/ios-qrcode.svg`, async (req, res, next) => {
  try {
    const svg = await QRCode.toString(getIosUrl(req), {
      type: 'svg',
      margin: 2,
      width: 360,
      color: {
        dark: '#061014',
        light: '#f7fbff'
      }
    });
    res.set('Cache-Control', 'no-store').type('image/svg+xml').send(svg);
  } catch (error) {
    next(error);
  }
});

app.get(`${PATH_PREFIX}/api/classroom-qrcode.svg`, async (req, res, next) => {
  try {
    const room = roomManager.rooms.get(String(req.query.code || ''));
    if (!room || room.entryKey !== req.query.entry || room.expiresAt <= Date.now()) {
      return res.status(410).json({ error: '二维码已失效，请等待大屏刷新' });
    }
    const svg = await QRCode.toString(getClassroomUrl(room), { type: 'svg', margin: 3, width: 360 });
    res.set('Cache-Control', 'no-store').type('image/svg+xml').send(svg);
  } catch (error) { next(error); }
});

app.post(`${PATH_PREFIX}/api/auth/guest`, async (req, res, next) => {
  try {
    const { code, entry } = req.body || {};
    const room = typeof code === 'string' && roomManager.rooms.get(code);
    if (!room || !entry || room.entryKey !== entry || room.expiresAt <= Date.now() || !room.viewerSocket) {
      return res.status(410).json({ error: '二维码已失效，请重新扫描大屏二维码' });
    }
    const user = await guestAccounts.create(room);
    if (roomManager.rooms.get(code) !== room || room.entryKey !== entry || room.expiresAt <= Date.now() || !room.viewerSocket) {
      await guestAccounts.destroy([user.id]);
      return res.status(410).json({ error: '课堂已结束，请重新扫码' });
    }
    room.guestIds.push(user.id);
    res.set('Cache-Control', 'no-store').json({ token: user.token, username: user.username, temporary: true });
  } catch (error) { next(error); }
});

// Also permits abandoning a temporary account before its WebSocket joined.
app.post(`${PATH_PREFIX}/api/auth/guest/end`, async (req, res, next) => {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    const user = guestAccounts.get(token);
    if (user) {
      const room = [...roomManager.rooms.values()].find(room => room.entryKey === user.roomKey);
      if (room?.teacherInfo?.id === user.id) roomManager.endLesson(room.teacherSocket);
      await guestAccounts.destroy([user.id]);
    }
    res.set('Cache-Control', 'no-store').json({ ok: true });
  } catch (error) { next(error); }
});

function normalizeUiTheme(value) {
  return value === 'light' ? 'light' : 'dark';
}

// -- 认证接口 --
app.post(`${PATH_PREFIX}/api/auth/register`, async (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
      res.status(400).json({ error: '用户名和密码不能为空' });
      return;
    }
    const name = username.trim();
    if (name.length < 2 || name.length > 20 || !/^[\u4e00-\u9fa5a-zA-Z0-9_]+$/.test(name)) {
      res.status(400).json({ error: '用户名仅支持中英文数字下划线，2-20位' });
      return;
    }
    if (password.length < 4 || password.length > 32) {
      res.status(400).json({ error: '密码需要4-32位' });
      return;
    }
    const users = await readUsers();
    if (users.find((u) => u.username === name)) {
      res.status(409).json({ error: '用户名已被注册' });
      return;
    }
    const now = new Date().toISOString();
    const user = {
      id: crypto.randomUUID(),
      username: name,
      passwordHash: hashPassword(password),
      token: crypto.randomBytes(32).toString('hex'),
      role: 'user',
      theme: 'dark',
      createdAt: now,
      lastLoginAt: now
    };
    users.push(user);
    await writeUsers(users);
    res.json({ token: user.token, username: user.username, role: user.role, theme: normalizeUiTheme(user.theme) });
  } catch (error) {
    next(error);
  }
});

app.post(`${PATH_PREFIX}/api/auth/login`, async (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) {
      res.status(400).json({ error: '用户名和密码不能为空' });
      return;
    }
    const users = await readUsers();
    const user = users.find((u) => u.username === username.trim());
    if (!user || user.passwordHash !== hashPassword(password)) {
      res.status(401).json({ error: '用户名或密码错误' });
      return;
    }
    // Keep an existing token valid when the same account logs in again.
    // Otherwise another device/login invalidates an active classroom session.
    if (!user.token) {
      user.token = crypto.randomBytes(32).toString('hex');
    }
    user.lastLoginAt = new Date().toISOString();
    await writeUsers(users);
    const role = user.role || (user.username === 'admin' ? 'admin' : 'user');
    const theme = normalizeUiTheme(user.theme);
    recordUsage(user, 'logins');
    res.json({ token: user.token, username: user.username, role, theme });
  } catch (error) {
    next(error);
  }
});

app.get(`${PATH_PREFIX}/api/auth/me`, requireAuth, async (req, res) => {
  res.set('Cache-Control', 'no-store').json({
    id: req.user.id,
    username: req.user.username,
    role: req.user.role,
    theme: normalizeUiTheme(req.user.theme),
    temporary: req.user.temporary === true
  });
});

// 保存当前教师的全局界面主题偏好（dark / light），跨手机端与后台管理页面同步生效
app.put(`${PATH_PREFIX}/api/auth/theme`, requireAuth, async (req, res, next) => {
  try {
    const raw = req.body?.theme;
    if (raw !== 'dark' && raw !== 'light') {
      res.status(400).json({ error: '无效的主题参数，仅支持 dark 或 light' });
      return;
    }
    if (req.user.temporary) {
      res.json({ ok: true, theme: raw });
      return;
    }
    const users = await readUsers();
    const user = users.find((u) => u.id === req.user.id);
    if (!user) { res.status(404).json({ error: '用户不存在' }); return; }
    user.theme = raw;
    await writeUsers(users);
    res.json({ ok: true, theme: raw });
  } catch (error) { next(error); }
});

// 修改自己的密码（需验证旧密码）
app.put(`${PATH_PREFIX}/api/auth/password`, requireAuth, async (req, res, next) => {
  try {
    const { oldPassword, newPassword } = req.body || {};
    if (!oldPassword || !newPassword) {
      res.status(400).json({ error: '请提供旧密码和新密码' });
      return;
    }
    if (newPassword.length < 4 || newPassword.length > 32) {
      res.status(400).json({ error: '新密码需4-32位' });
      return;
    }
    const users = await readUsers();
    const user = users.find((u) => u.id === req.user.id);
    if (!user) { res.status(404).json({ error: '用户不存在' }); return; }
    if (user.passwordHash !== hashPassword(oldPassword)) {
      res.status(400).json({ error: '旧密码不正确' });
      return;
    }
    user.passwordHash = hashPassword(newPassword);
    user.token = crypto.randomBytes(32).toString('hex');
    await writeUsers(users);
    res.json({ ok: true, token: user.token });
  } catch (error) { next(error); }
});

// 更新个人信息（用户名）
app.put(`${PATH_PREFIX}/api/auth/profile`, requireAuth, async (req, res, next) => {
  try {
    const { username } = req.body || {};
    if (!username || typeof username !== 'string') {
      res.status(400).json({ error: '用户名不能为空' });
      return;
    }
    const name = username.trim();
    if (name.length < 2 || name.length > 20 || !/^[\u4e00-\u9fa5a-zA-Z0-9_]+$/.test(name)) {
      res.status(400).json({ error: '用户名仅支持中英文数字下划线，2-20位' });
      return;
    }
    const users = await readUsers();
    if (users.find((u) => u.username === name && u.id !== req.user.id)) {
      res.status(409).json({ error: '用户名已被占用' });
      return;
    }
    const user = users.find((u) => u.id === req.user.id);
    if (!user) { res.status(404).json({ error: '用户不存在' }); return; }
    user.username = name;
    await writeUsers(users);
    res.json({ ok: true, username: name });
  } catch (error) { next(error); }
});

// -- 管理员接口（需管理员权限） --
app.get(`${PATH_PREFIX}/api/admin/usage`, requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const from = req.query.from ?? chinaDay(Date.now() - 29 * 86400000);
    const to = req.query.to ?? chinaDay(Date.now());
    const users = await readUsers();
    const report = await usageStore.report({ from, to, users });
    const rooms = [...roomManager.rooms.values()];
    const usersById = new Map(users.map(user => [user.id, user]));
    const teachers = rooms.filter(room => room.teacherSocket?.readyState === 1).map(room => {
      const user = usersById.get(room.teacherInfo?.id);
      return {
        id: room.teacherInfo?.id || null,
        username: user?.username || room.teacherInfo?.username || '未登录设备',
        role: user ? (user.role || (user.username === 'admin' ? 'admin' : 'user')) :
          room.teacherInfo?.id ? 'deleted' : 'anonymous',
        roomCode: room.code,
        viewerOnline: room.viewerSocket?.readyState === 1
      };
    }).sort((a, b) => a.username.localeCompare(b.username, 'zh-CN') || a.roomCode.localeCompare(b.roomCode));
    report.online = {
      classrooms: rooms.filter(room => room.viewerSocket?.readyState === 1).length,
      teacherDevices: teachers.length,
      users: new Set(teachers.filter(teacher => teacher.id).map(teacher => teacher.id)).size,
      teachers
    };
    try {
      const [cwList, classSum, fontInfo, chenjiFiles] = await Promise.all([
        coursewareStore.list(null).catch(() => []),
        classStore.summary().catch(() => ({ classCount: 0, studentCount: 0, homeworkCount: 0, teacherCount: 0 })),
        fontStore.list({ id: req.user.id, role: 'admin' }).catch(() => ({ items: [] })),
        fs.promises.readdir(path.join(dataDir, 'chenji-accounts')).catch(() => [])
      ]);
      const typeCounts = { document: 0, image: 0, video: 0, html: 0, link: 0, other: 0 };
      let coursewareBytes = 0;
      for (const cw of Array.isArray(cwList) ? cwList : []) {
        coursewareBytes += Number(cw.size) || 0;
        const kind = cw.kind || 'other';
        if (kind === 'document' || kind === 'pdf' || kind === 'ppt') typeCounts.document++;
        else if (kind === 'image') typeCounts.image++;
        else if (kind === 'video') typeCounts.video++;
        else if (kind === 'html') typeCounts.html++;
        else if (kind === 'link') typeCounts.link++;
        else typeCounts.other++;
      }
      const uploadedFonts = (Array.isArray(fontInfo?.items) ? fontInfo.items : []).filter(f => f.source === 'uploaded').length;
      const chenjiBoundUsers = chenjiFiles.filter(name => name.endsWith('.json') && !name.startsWith('.')).length;
      report.platform = {
        coursewareCount: Array.isArray(cwList) ? cwList.length : 0,
        coursewareBytes,
        coursewareTypes: typeCounts,
        classCount: classSum.classCount,
        studentCount: classSum.studentCount,
        homeworkCount: classSum.homeworkCount,
        classTeacherCount: classSum.teacherCount,
        chenjiBoundUsers,
        uploadedFonts
      };
    } catch {
      report.platform = null;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(report);
  } catch (error) { next(error); }
});

// 客户端功能使用埋点（如错题集打印、微课导出等纯前端操作）
app.post(`${PATH_PREFIX}/api/usage/event`, requireAuth, async (req, res) => {
  const metric = String(req.body?.metric || '').trim();
  if (!['mistakePrints', 'exports'].includes(metric)) {
    res.status(400).json({ error: '无效统计事件' });
    return;
  }
  const count = Number(req.body?.count);
  recordUsage(req.user, metric, { count: Number.isFinite(count) ? count : 1 });
  res.json({ ok: true });
});

// 批量导出所有学生独立错题集 PDF 并打包为 ZIP（离线服务器通过本地 Chromium 渲染，支持 multipart 二进制分片上传与 JSON 兼容模式）
app.post(`${PATH_PREFIX}/api/mistake-book/export-zip`, requireAuth, parseMistakeZipRequest, async (req, res, next) => {
  let result = null;
  let cleaned = false;
  const uploadedPaths = [];
  if (req.files && typeof req.files === 'object') {
    for (const list of Object.values(req.files)) {
      if (Array.isArray(list)) {
        for (const f of list) {
          if (f?.path) uploadedPaths.push(f.path);
        }
      }
    }
  }
  const cleanupUploads = () => {
    for (const p of uploadedPaths) {
      fs.promises.unlink(p).catch(() => {});
    }
  };
  const cleanupOnce = () => {
    if (cleaned) return;
    cleaned = true;
    cleanupUploads();
    if (result) result.cleanup();
  };
  try {
    let payload = req.body;
    const manifestFile = req.files?.manifest?.[0];
    if (manifestFile) {
      let manifest;
      try {
        manifest = JSON.parse(await fs.promises.readFile(manifestFile.path, 'utf8'));
      } catch {
        throw publicError(400, '导出清单数据格式无效');
      }
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
        throw publicError(400, '导出清单数据格式无效');
      }
      payload = {
        ...manifest,
        uploadedAssets: Array.isArray(req.files?.asset) ? req.files.asset : []
      };
    }

    result = await mistakeBookPdfZip.buildZip(payload);
    // 已移入 workDir 的资源不再需要临时上传目录中的副本，manifest 也已读取完毕
    cleanupUploads();

    recordUsage(req.user, 'mistakePrints', { count: result.docCount });
    recordUsage(req.user, 'exports', { count: 1 });
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': result.contentDisposition,
      'Content-Length': String(result.size),
      'Cache-Control': 'no-store'
    });
    res.on('finish', cleanupOnce);
    res.on('close', cleanupOnce);
    result.stream.on('error', err => {
      cleanupOnce();
      if (!res.headersSent) next(err);
      else res.destroy(err);
    });
    result.stream.pipe(res);
  } catch (error) {
    cleanupOnce();
    next(error);
  }
});

app.get(`${PATH_PREFIX}/api/admin/users`, requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const users = await readUsers();
    res.json({ users: users.map((u) => ({ id: u.id, username: u.username, role: u.role || (u.username === 'admin' ? 'admin' : 'user'), createdAt: u.createdAt, lastLoginAt: u.lastLoginAt })) });
  } catch (error) { next(error); }
});

app.put(`${PATH_PREFIX}/api/admin/users/:id/password`, requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const { password } = req.body || {};
    if (!password || typeof password !== 'string' || password.length < 4 || password.length > 32) {
      res.status(400).json({ error: '密码需4-32位' });
      return;
    }
    const users = await readUsers();
    const user = users.find((u) => u.id === req.params.id);
    if (!user) { res.status(404).json({ error: '用户不存在' }); return; }
    user.passwordHash = hashPassword(password);
    // 重置 token 使旧登录失效
    user.token = null;
    await writeUsers(users);
    res.json({ ok: true });
  } catch (error) { next(error); }
});

app.delete(`${PATH_PREFIX}/api/admin/users/:id`, requireAuth, requireAdmin, async (req, res, next) => {
  try {
    if (req.params.id === req.user.id) {
      res.status(400).json({ error: '不能删除自己' });
      return;
    }
    const users = await readUsers();
    const index = users.findIndex((u) => u.id === req.params.id);
    if (index === -1) { res.status(404).json({ error: '用户不存在' }); return; }
    const removed = users.splice(index, 1)[0];
    await classStore.removeOwner(removed.id);
    await scheduleStore.removeOwner(removed.id);
    await writeUsers(users);

    res.json({ ok: true });
  } catch (error) { next(error); }
});

// Each teacher manages only their own rosters, including administrator accounts.
app.get(`${PATH_PREFIX}/api/classes`, requireAuth, async (req, res, next) => {
  try { res.set('Cache-Control', 'no-store').json({ items: await classStore.list(req.user.id) }); }
  catch (error) { next(error); }
});

// 教师上课日历、作息表、临时调课与提醒配置（按教师账号隔离持久化）
app.get(`${PATH_PREFIX}/api/schedule`, requireAuth, async (req, res, next) => {
  try {
    const schedule = await scheduleStore.get(req.user.id);
    res.set('Cache-Control', 'no-store').json({ schedule });
  } catch (error) { next(error); }
});
app.put(`${PATH_PREFIX}/api/schedule`, requireAuth, async (req, res, next) => {
  try {
    const payload = req.body?.schedule && typeof req.body.schedule === 'object' ? req.body.schedule : req.body;
    const schedule = await scheduleStore.save(req.user.id, payload);
    res.set('Cache-Control', 'no-store').json({ schedule });
  } catch (error) { next(error); }
});
app.get(`${PATH_PREFIX}/api/schedule/class-progress`, requireAuth, async (req, res, next) => {
  try {
    const progress = await scheduleStore.latestProgressByClass(req.user.id, { coursewareStore, classStore });
    res.set('Cache-Control', 'no-store').json(progress);
  } catch (error) { next(error); }
});
// 临时 .ics 日历文件分发（5 分钟有效）：供 iOS Safari 直接拉起系统「日历」一键导入，避免 URL 携带登录令牌
const icsExportCache = new Map();
function pruneIcsExportCache() {
  const now = Date.now();
  for (const [k, v] of icsExportCache.entries()) {
    if (!v || v.expiresAt <= now) icsExportCache.delete(k);
  }
  while (icsExportCache.size > 64) {
    const oldestKey = icsExportCache.keys().next().value;
    if (!oldestKey) break;
    icsExportCache.delete(oldestKey);
  }
}
app.post(`${PATH_PREFIX}/api/schedule/ics-export`, requireAuth, (req, res) => {
  const ics = typeof req.body?.ics === 'string' ? req.body.ics : '';
  if (!ics || !ics.includes('BEGIN:VCALENDAR') || !ics.includes('END:VCALENDAR')) {
    return res.status(400).json({ error: '无效的日历文件内容' });
  }
  if (Buffer.byteLength(ics, 'utf8') > 1024 * 1024) {
    return res.status(413).json({ error: '日历文件过大' });
  }
  pruneIcsExportCache();
  const token = crypto.randomBytes(18).toString('hex');
  const rawName = String(req.body?.filename || 'myclass-schedule.ics').replace(/[^a-zA-Z0-9._-]/g, '_');
  const filename = rawName.endsWith('.ics') ? rawName : `${rawName}.ics`;
  icsExportCache.set(token, {
    ics,
    filename,
    expiresAt: Date.now() + 5 * 60 * 1000
  });
  res.set('Cache-Control', 'no-store').json({
    url: `${PATH_PREFIX}/api/schedule/ics/${token}.ics`,
    filename
  });
});
app.get(`${PATH_PREFIX}/api/schedule/ics/:token.ics`, (req, res) => {
  pruneIcsExportCache();
  const token = String(req.params.token || '').trim();
  const entry = /^[a-f0-9]{36}$/.test(token) ? icsExportCache.get(token) : null;
  if (!entry || entry.expiresAt <= Date.now()) {
    return res.status(404).type('text/plain; charset=utf-8').send('日历导出链接已过期，请返回 MyClass 重新导出。');
  }
  res.set({
    'Content-Type': 'text/calendar; charset=utf-8',
    'Content-Disposition': `inline; filename="${entry.filename}"`,
    'Cache-Control': 'no-store'
  });
  res.send(entry.ics);
});
// 苹果日历 / 系统日历长期自动订阅（webcal:// / https://）：加课、减课、停课、调课自动同步更新
app.get(`${PATH_PREFIX}/api/schedule/subscription`, requireAuth, async (req, res, next) => {
  try {
    const token = await scheduleStore.getOrCreateIcsToken(req.user.id);
    res.set('Cache-Control', 'no-store').json({
      token,
      path: `${PATH_PREFIX}/api/schedule/sub/${token}.ics`
    });
  } catch (error) { next(error); }
});
app.post(`${PATH_PREFIX}/api/schedule/subscription/reset`, requireAuth, async (req, res, next) => {
  try {
    const token = await scheduleStore.getOrCreateIcsToken(req.user.id, { rotate: true });
    res.set('Cache-Control', 'no-store').json({
      token,
      path: `${PATH_PREFIX}/api/schedule/sub/${token}.ics`
    });
  } catch (error) { next(error); }
});
app.get(`${PATH_PREFIX}/api/schedule/sub/:token.ics`, async (req, res, next) => {
  try {
    const hit = await scheduleStore.findByIcsToken(req.params.token);
    if (!hit) {
      return res.status(404).type('text/plain; charset=utf-8').send('日历订阅链接无效或已重置，请在 MyClass 重新获取。');
    }
    const ics = buildIcsFromSchedule(hit.schedule);
    res.set({
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="myclass-schedule.ics"',
      'Cache-Control': 'no-cache, must-revalidate'
    });
    res.send(ics);
  } catch (error) { next(error); }
});
app.post(`${PATH_PREFIX}/api/classes`, requireAuth, async (req, res, next) => {
  try { res.status(201).json({ item: await classStore.create(req.user.id, req.body) }); }
  catch (error) { next(error); }
});
app.get(`${PATH_PREFIX}/api/classes/:id`, requireAuth, async (req, res, next) => {
  try { res.set('Cache-Control', 'no-store').json({ item: await classStore.get(req.user.id, req.params.id) }); }
  catch (error) { next(error); }
});
app.post(`${PATH_PREFIX}/api/classes/:id/draw`, requireAuth, async (req, res, next) => {
  try { res.set('Cache-Control', 'no-store').json(await classStore.draw(req.user.id, req.params.id, req.body?.mode)); }
  catch (error) { next(error); }
});
// 已抽学生记录：供教师在班级管理中回顾课堂提问情况
app.get(`${PATH_PREFIX}/api/classes/:id/draw-log`, requireAuth, async (req, res, next) => {
  try {
    const limit = Number.parseInt(req.query.limit, 10);
    res.set('Cache-Control', 'no-store').json(await classStore.drawLog(req.user.id, req.params.id, { limit }));
  } catch (error) { next(error); }
});
app.delete(`${PATH_PREFIX}/api/classes/:id/draw-log`, requireAuth, async (req, res, next) => {
  try { res.json(await classStore.clearDrawLog(req.user.id, req.params.id)); }
  catch (error) { next(error); }
});
// 作业状态按钮可由教师按班级自定义；已用于历史记录的状态停用而不是删除。
app.get(`${PATH_PREFIX}/api/classes/:id/homework-statuses`, requireAuth, async (req, res, next) => {
  try { res.set('Cache-Control', 'no-store').json(await classStore.homeworkStatusList(req.user.id, req.params.id)); }
  catch (error) { next(error); }
});
app.post(`${PATH_PREFIX}/api/classes/:id/homework-statuses`, requireAuth, async (req, res, next) => {
  try { res.status(201).json(await classStore.createHomeworkStatus(req.user.id, req.params.id, req.body)); }
  catch (error) { next(error); }
});
app.put(`${PATH_PREFIX}/api/classes/:id/homework-statuses/:statusId`, requireAuth, async (req, res, next) => {
  try { res.json(await classStore.updateHomeworkStatus(req.user.id, req.params.id, req.params.statusId, req.body)); }
  catch (error) { next(error); }
});
app.delete(`${PATH_PREFIX}/api/classes/:id/homework-statuses/:statusId`, requireAuth, async (req, res, next) => {
  try { res.json(await classStore.removeHomeworkStatus(req.user.id, req.params.id, req.params.statusId)); }
  catch (error) { next(error); }
});
// 作业登记：教师课后按学生点选本次作业状态，并按历次记录生成统计。
app.get(`${PATH_PREFIX}/api/classes/:id/homework/stats`, requireAuth, async (req, res, next) => {
  try { res.set('Cache-Control', 'no-store').json(await classStore.homeworkStats(req.user.id, req.params.id)); }
  catch (error) { next(error); }
});
app.get(`${PATH_PREFIX}/api/classes/:id/homework`, requireAuth, async (req, res, next) => {
  try { res.set('Cache-Control', 'no-store').json(await classStore.homeworkList(req.user.id, req.params.id)); }
  catch (error) { next(error); }
});
app.post(`${PATH_PREFIX}/api/classes/:id/homework`, requireAuth, async (req, res, next) => {
  try {
    const item = await classStore.createHomework(req.user.id, req.params.id, req.body);
    recordUsage(req.user, 'homeworks', { uniqueId: item.id });
    res.status(201).json({ item });
  }
  catch (error) { next(error); }
});
app.get(`${PATH_PREFIX}/api/classes/:id/homework/:homeworkId`, requireAuth, async (req, res, next) => {
  try { res.set('Cache-Control', 'no-store').json({ item: await classStore.homeworkGet(req.user.id, req.params.id, req.params.homeworkId) }); }
  catch (error) { next(error); }
});
app.patch(`${PATH_PREFIX}/api/classes/:id/homework/:homeworkId`, requireAuth, async (req, res, next) => {
  try { res.json(await classStore.setHomeworkRecords(req.user.id, req.params.id, req.params.homeworkId, req.body)); }
  catch (error) { next(error); }
});
app.delete(`${PATH_PREFIX}/api/classes/:id/homework/:homeworkId`, requireAuth, async (req, res, next) => {
  try { res.json(await classStore.removeHomework(req.user.id, req.params.id, req.params.homeworkId)); }
  catch (error) { next(error); }
});
app.get(`${PATH_PREFIX}/api/classes/:id/touch-calibration`, requireAuth, async (req, res, next) => {
  try {
    const item = await classStore.get(req.user.id, req.params.id);
    res.set('Cache-Control', 'no-store').json({ profile: item.touchCalibration || null, revision: item.touchCalibrationRevision || 0 });
  } catch (error) { next(error); }
});
app.put(`${PATH_PREFIX}/api/classes/:id/touch-calibration`, requireAuth, async (req, res, next) => {
  try { res.json(await classStore.setCalibration(req.user.id, req.params.id, req.body)); }
  catch (error) { next(error); }
});
app.put(`${PATH_PREFIX}/api/classes/:id`, requireAuth, async (req, res, next) => {
  try { res.json({ item: await classStore.update(req.user.id, req.params.id, req.body) }); }
  catch (error) { next(error); }
});
app.delete(`${PATH_PREFIX}/api/classes/:id`, requireAuth, async (req, res, next) => {
  try {
    await classStore.remove(req.user.id, req.params.id, Number(req.query.revision));
    // 班级删除后清理对应的课件播放进度，避免留下永远选不到的班级数据。
    await coursewareStore.removeClassPlayback(req.user.id, req.params.id)
      .catch(error => console.warn('清理班级课件进度失败:', error.message));
    res.json({ ok: true });
  } catch (error) { next(error); }
});

// -- 课件接口（需认证） --
app.get(`${PATH_PREFIX}/api/courseware`, requireAuth, async (req, res, next) => {
  try {
    // 普通用户只能查看自己的+共享课件；管理员可查看全部
    const isAdmin = req.user.role === 'admin';
    const userId = (req.query.all === 'true' && isAdmin) ? null : req.user.id;
    // 课件列表在按班级上课时只返回该班的播放进度；不传则沿用未选班级的通用进度。
    const classId = typeof req.query.classId === 'string' ? req.query.classId : '';
    if (classId && !/^[A-Za-z0-9_-]{1,64}$/.test(classId)) {
      res.status(400).json({ error: '无效班级' });
      return;
    }
    const items = await Promise.all((await listStoredCourseware(userId, classId))
      .filter(item => !req.user.temporary || item.userId === req.user.id)
      .map(item => coursewareAdjustments.decorate(item)));
    if (req.query.all === 'true' && isAdmin) {
      const users = await readUsers();
      const userMap = Object.fromEntries(users.map(u => [u.id, u.username]));
      items.forEach(item => {
        item.owner = userMap[item.userId] || (item.userId === 'admin' ? '所有人' : (item.userId || '未知'));
      });
    }
    res.set('Cache-Control', 'no-store').json({ items });
  } catch (error) {
    next(error);
  }
});

app.delete(`${PATH_PREFIX}/api/courseware/:id`, requireAuth, async (req, res, next) => {
  try {
    // 管理员可删除任意课件，普通用户只能删除自己的
    const isAdmin = req.user.role === 'admin';
    const deleted = await deleteStoredCourseware(req.params.id, isAdmin ? null : req.user.id);
    if (!deleted) {
      res.status(404).json({ error: '课件不存在或无权删除' });
      return;
    }
    await coursewareAdjustments.remove(req.params.id);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

// -- 课件演讲者备注（PPTX 提取 + 教师本人修改） --
// 备注跟着课件页走，但只给手持设备（Android / iPhone / iPad）看：大屏投影时
// 学生看不到备注。修改按「课件 id + 用户」保存，共享课件不会把一位老师的
// 讲稿串到另一位老师那里；提取失败只降级为「没有备注」，不影响课件播放。
function canReadCourseware(user, item) {
  if (user.temporary) return item?.userId === user.id;
  return Boolean(item) && (user.role === 'admin' || !item.userId || ['admin', 'legacy', user.id].includes(item.userId));
}

async function findVisibleCourseware(user, id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id)) return null;
  const item = (await readCoursewareIndex()).find(entry => entry.id === id);
  return canReadCourseware(user, item) ? item : null;
}

app.get(`${PATH_PREFIX}/api/courseware/:id/adjustments`, requireAuth, async (req, res, next) => {
  try {
    const item = await findVisibleCourseware(req.user, req.params.id);
    if (!item) return res.status(404).json({ error: '课件不存在或无权查看' });
    const editable = req.user.role === 'admin' || item.userId === req.user.id;
    res.set('Cache-Control', 'no-store').json({ ...(await coursewareAdjustments.read(item)), editable });
  } catch (error) { next(error); }
});
app.put(`${PATH_PREFIX}/api/courseware/:id/adjustments`, requireAuth, async (req, res, next) => {
  try {
    const item = await findVisibleCourseware(req.user, req.params.id);
    if (!item || (req.user.role !== 'admin' && item.userId !== req.user.id)) {
      return res.status(403).json({ error: '只能调整自己上传的课件' });
    }
    res.json(await coursewareAdjustments.save(item, req.body || {}));
  } catch (error) { next(error); }
});

app.get(`${PATH_PREFIX}/api/courseware/:id/notes`, requireAuth, async (req, res, next) => {
  try {
    const item = await findVisibleCourseware(req.user, req.params.id);
    if (!item) return res.status(404).json({ error: '课件不存在或无权查看' });
    res.set('Cache-Control', 'no-store');
    if (!coursewareStore.notesSupported(item)) return res.json({ supported: false, slides: [] });
    try {
      res.json({ supported: true, slides: await coursewareStore.notes(item, req.user.id) });
    } catch (error) {
      console.warn('PPTX 备注读取失败:', error.message);
      res.json({ supported: false, slides: [], warning: '备注提取失败，课件仍可正常播放' });
    }
  } catch (error) { next(error); }
});

app.put(`${PATH_PREFIX}/api/courseware/:id/notes`, requireAuth, async (req, res, next) => {
  try {
    const item = await findVisibleCourseware(req.user, req.params.id);
    if (!item) return res.status(404).json({ error: '课件不存在或无权修改备注' });
    if (!coursewareStore.notesSupported(item)) return res.status(400).json({ error: '仅 PPT/PDF 课件支持备注' });
    const { slide, text } = req.body || {};
    const slideCount = Number(item.conversion?.slideCount) || 0;
    if (!Number.isInteger(slide) || slide < 1 || (slideCount > 0 ? slide > slideCount : slide > 10000)) {
      return res.status(400).json({ error: '页码无效' });
    }
    if (typeof text !== 'string' || text.length > MAX_NOTE_CHARS) {
      return res.status(400).json({ error: '备注内容无效或过长' });
    }
    const saved = await coursewareStore.saveNote(item, req.user.id, slide, text);
    res.json({ ok: true, ...saved });
  } catch (error) { next(error); }
});

// 手写备课 / 课件预览：离线读写与上课批注共用同一份 AnnotationStore 笔迹日志
app.get(`${PATH_PREFIX}/api/courseware/:id/annotations`, requireAuth, async (req, res, next) => {
  try {
    const item = await findVisibleCourseware(req.user, req.params.id);
    if (!item) return res.status(404).json({ error: '课件不存在或无权查看' });
    res.set('Cache-Control', 'no-store');
    const notes = await coursewareStore.fileNotes(req.user.id, item.url);
    res.json(notes || { strokes: [], active: [] });
  } catch (error) { next(error); }
});

app.post(`${PATH_PREFIX}/api/courseware/:id/annotations`, requireAuth, async (req, res, next) => {
  try {
    const item = await findVisibleCourseware(req.user, req.params.id);
    if (!item) return res.status(404).json({ error: '课件不存在或无权批注' });
    if (guestAccounts.isTemporaryId(req.user.id) && item.userId !== req.user.id) {
      return res.status(403).json({ error: '临时账号不能批注公共课件' });
    }
    const body = req.body || {};
    const actions = Array.isArray(body.actions) ? body.actions : [body];
    if (!actions.length || actions.length > 200) {
      return res.status(400).json({ error: '批注动作数量无效' });
    }
    for (const raw of actions) {
      let normalized;
      try { normalized = normalizeAnnotation(raw, raw?.page); }
      catch (err) { return res.status(400).json({ error: err.message || '无效笔迹' }); }
      const saved = await coursewareStore.fileNotes(req.user.id, item.url, normalized, 'teacher');
      if (!saved) return res.status(400).json({ error: '该文件类型不支持手写批注' });
    }
    recordUsage(req.user, 'prepSaves', { uniqueId: `cw:${item.id}` });
    res.json({ ok: true });
  } catch (error) { next(error); }
});

app.put(`${PATH_PREFIX}/api/courseware/:id/images`, requireAuth, async (req, res, next) => {
  try {
    const item = await findVisibleCourseware(req.user, req.params.id);
    if (!item) return res.status(404).json({ error: '课件不存在或无权编辑' });
    if (guestAccounts.isTemporaryId(req.user.id) && item.userId !== req.user.id) {
      return res.status(403).json({ error: '临时账号不能修改公共课件' });
    }
    const result = await coursewareStore.saveCoursewareImages(item, req.body?.page, req.body?.images);
    res.json({ ok: true, ...result });
  } catch (error) { next(error); }
});

app.get(`${PATH_PREFIX}/api/courseware/:id/videos`, requireAuth, async (req, res, next) => {
  try {
    const item = await findVisibleCourseware(req.user, req.params.id);
    if (!item) return res.status(404).json({ error: '课件不存在或无权查看' });
    res.set('Cache-Control', 'no-store');
    const { videos } = await coursewareStore.embeddedVideos(item);
    res.json({
      conversion: item.conversion || null,
      videos: videos.map(({ file, filePath, ...video }) => video)
    });
  } catch (error) { next(error); }
});

app.post(`${PATH_PREFIX}/api/courseware/:id/videos`, requireAuth, upload.single('file'), async (req, res, next) => {
  let transcodedPath = '';
  try {
    const item = await findVisibleCourseware(req.user, req.params.id);
    if (!item) return res.status(404).json({ error: '课件不存在或无权编辑' });
    if (guestAccounts.isTemporaryId(req.user.id) && item.userId !== req.user.id) {
      return res.status(403).json({ error: '临时账号不能修改公共课件' });
    }
    const page = Number(req.body?.page || 1);
    const requestedTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';

    // 方式一：直接复用服务器上已有的视频课件（免重复上传）
    const sourceCoursewareId = typeof req.body?.sourceCoursewareId === 'string' ? req.body.sourceCoursewareId.trim() : '';
    if (!req.file && sourceCoursewareId) {
      const sourceItem = await findVisibleCourseware(req.user, sourceCoursewareId);
      if (!sourceItem || sourceItem.linkUrl) return res.status(404).json({ error: '源视频课件不存在' });
      const srcPathName = new URL(sourceItem.url, 'http://localhost').pathname;
      const srcExt = path.extname(srcPathName).toLowerCase();
      if (!VIDEO_EXTENSIONS.has(srcExt)) return res.status(400).json({ error: '所选课件不是视频文件' });
      const srcDiskFile = path.join(coursewareRoot, path.basename(srcPathName));
      const result = await coursewareStore.addInsertedVideo(item, {
        page,
        title: requestedTitle || sourceItem.title || sourceItem.fileName || '',
        filePath: srcDiskFile,
        fileName: sourceItem.fileName || path.basename(srcPathName)
      });
      recordUsage(req.user, 'prepSaves', { uniqueId: `cw:${item.id}` });
      return res.json({ ok: true, ...result });
    }

    // 方式二：上传本地视频或本机已录制的微课文件
    if (!req.file) return res.status(400).json({ error: '请选择要插入的视频或微课文件' });
    let currentPath = req.file.path;
    let currentName = await resolveFriendlyUploadFileName(req.file.path, preferredCoursewareName(req.file, req.body));
    let ext = path.extname(currentName).toLowerCase();
    if (!VIDEO_EXTENSIONS.has(ext)) {
      const mime = String(req.file.mimetype || '').toLowerCase();
      if (mime.startsWith('video/webm')) { ext = '.webm'; currentName = `${currentName}.webm`; }
      else if (mime.startsWith('video/quicktime')) { ext = '.mov'; currentName = `${currentName}.mov`; }
      else if (mime.startsWith('video/')) { ext = '.mp4'; currentName = `${currentName}.mp4`; }
      else return res.status(400).json({ error: '仅支持插入视频文件（MP4、MOV、WebM 等）' });
    }
    if (VIDEO_TRANSCODE_ENABLED) {
      transcodedPath = path.join(tempRoot, `${crypto.randomUUID()}.inserted.mp4`);
      try {
        await transcodeVideoToMp4(currentPath, transcodedPath);
        currentPath = transcodedPath;
        currentName = `${path.basename(currentName, ext)}.mp4`;
      } catch (error) {
        console.warn('插入视频转码失败:', error.message);
        if (error.code === 'FFMPEG_NOT_FOUND') {
          throw publicError(503, '服务器未安装视频转码组件（ffmpeg），请联系管理员');
        }
        if (error.code === 'FFMPEG_TIMEOUT') {
          throw publicError(422, '视频转码超时，请缩短或裁剪视频后重试');
        }
        throw publicError(422, '视频转码失败，请确认视频没有损坏后重试');
      }
    }
    const result = await coursewareStore.addInsertedVideo(item, {
      page,
      title: requestedTitle,
      filePath: currentPath,
      fileName: currentName
    });
    recordUsage(req.user, 'prepSaves', { uniqueId: `cw:${item.id}` });
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  } finally {
    if (req.file?.path) await fs.promises.rm(req.file.path, { force: true }).catch(() => {});
    if (transcodedPath) await fs.promises.rm(transcodedPath, { force: true }).catch(() => {});
  }
});

app.delete(`${PATH_PREFIX}/api/courseware/:id/videos/:videoId`, requireAuth, async (req, res, next) => {
  try {
    const item = await findVisibleCourseware(req.user, req.params.id);
    if (!item) return res.status(404).json({ error: '课件不存在或无权编辑' });
    if (guestAccounts.isTemporaryId(req.user.id) && item.userId !== req.user.id) {
      return res.status(403).json({ error: '临时账号不能修改公共课件' });
    }
    const result = await coursewareStore.removeInsertedVideo(item, req.params.videoId);
    res.json({ ok: true, ...result });
  } catch (error) { next(error); }
});

app.post(`${PATH_PREFIX}/api/courseware/:id/pages`, requireAuth, async (req, res, next) => {
  try {
    const isAdmin = req.user.role === 'admin';
    const result = await coursewareStore.modifyPages(
      req.params.id,
      isAdmin ? null : req.user.id,
      {
        action: req.body?.action,
        page: req.body?.page,
        firstPageDataUrl: req.body?.firstPageDataUrl,
        blankPageDataUrl: req.body?.blankPageDataUrl
      }
    );
    res.json({ ok: true, ...result });
  } catch (error) { next(error); }
});

app.post(`${PATH_PREFIX}/api/courseware/:id/export`, requireAuth, async (req, res, next) => {
  try {
    const item = await findVisibleCourseware(req.user, req.params.id);
    if (!item) return res.status(404).json({ error: '课件不存在或无权导出' });
    const result = await coursewareStore.exportAnnotatedPdf(item, {
      overlays: req.body?.overlays || {}
    });
    recordUsage(req.user, 'exports');
    res.set({
      'Content-Type': 'application/pdf',
      'Cache-Control': 'no-store',
      'X-Export-Pages': String(result.pageCount),
      'X-Source-Pages': String(result.totalPages)
    });
    res.send(result.bytes);
  } catch (error) { next(error); }
});

app.post(`${PATH_PREFIX}/api/prep-board/to-pdf`, requireAuth, async (req, res, next) => {
  try {
    const result = await coursewareStore.createPdfFromWhiteboard(req.user.id, {
      title: req.body?.title,
      firstPageDataUrl: req.body?.firstPageDataUrl,
      blankPageDataUrl: req.body?.blankPageDataUrl,
      pageCount: req.body?.pageCount,
      coursewareId: req.body?.coursewareId
    });
    recordUsage(req.user, 'exports');
    res.json({ ok: true, ...result });
  } catch (error) { next(error); }
});

app.get(`${PATH_PREFIX}/api/prep-board/annotations`, requireAuth, async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const board = await coursewareStore.prepBoard(req.user.id);
    res.json({ strokes: board.strokes, images: board.images });
  } catch (error) { next(error); }
});

app.put(`${PATH_PREFIX}/api/prep-board/annotations`, requireAuth, async (req, res, next) => {
  try {
    const result = await coursewareStore.savePrepBoard(req.user.id, req.body?.strokes, req.body?.images);
    recordUsage(req.user, 'prepSaves', { uniqueId: 'prep-board' });
    res.json({ ok: true, ...result });
  } catch (error) { next(error); }
});

// 课件置顶 / 取消置顶（按当前教师账号独立保存）
app.put(`${PATH_PREFIX}/api/courseware/:id/pin`, requireAuth, express.json(), async (req, res, next) => {
  try {
    const { pinned } = req.body || {};
    if (typeof pinned !== 'boolean') {
      res.status(400).json({ error: '请提供有效的置顶状态' });
      return;
    }
    const item = await findVisibleCourseware(req.user, req.params.id);
    if (!item) {
      res.status(404).json({ error: '课件不存在或无权操作' });
      return;
    }
    const result = await setCoursewarePinned(item.id, req.user.id, pinned);
    if (!result) {
      res.status(404).json({ error: '课件不存在' });
      return;
    }
    res.set('Cache-Control', 'no-store').json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

// 解析安全的本地课件 PDF 物理路径（仅允许 coursewareRoot 下的 .pdf 文件）
function resolveSafeCoursewarePdfPath(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  let pathname = '';
  try {
    pathname = decodeURIComponent(new URL(rawUrl, 'http://local').pathname);
  } catch {
    return '';
  }
  const expectedPrefix = `${PATH_PREFIX}/public/courseware/`;
  if (!pathname.startsWith(expectedPrefix)) return '';
  const rel = pathname.slice(expectedPrefix.length);
  if (!rel || rel.includes('/') || rel.includes('\\') || rel.includes('..') || !/\.pdf$/i.test(rel)) return '';
  const resolved = path.resolve(coursewareRoot, rel);
  if (!resolved.startsWith(path.resolve(coursewareRoot) + path.sep)) return '';
  return resolved;
}

// 服务端按需 PDF 元信息（~15ms，供旧安卓平板免加载 PDF.js 直接获取页数和页面比例）
app.get(`${PATH_PREFIX}/api/courseware/pdf-meta`, async (req, res, next) => {
  try {
    if (!pdfPageRenderer.available()) {
      res.json({ ok: false, serverRender: false });
      return;
    }
    const pdfPath = resolveSafeCoursewarePdfPath(String(req.query.url || ''));
    if (!pdfPath || !fs.existsSync(pdfPath)) {
      res.status(404).json({ error: 'PDF 文件不存在' });
      return;
    }
    const meta = await pdfPageRenderer.readMeta(pdfPath);
    if (!meta.pageCount) {
      // 若系统缺少 pdfinfo，从索引兜底读 pageCount
      const items = await coursewareStore.readIndex();
      let pathname = '';
      try { pathname = new URL(String(req.query.url || ''), 'http://local').pathname; } catch { pathname = ''; }
      const matched = items.find((entry) => entry.url === pathname);
      meta.pageCount = Number(matched?.pageCount) || Number(matched?.conversion?.statePages?.length) || 0;
    }
    if (!meta.pageCount) {
      res.json({ ok: false, serverRender: false });
      return;
    }
    res.set('Cache-Control', 'no-store').json({
      ok: true,
      serverRender: true,
      pageCount: meta.pageCount,
      pageWidth: meta.pageWidth,
      pageHeight: meta.pageHeight,
      v: meta.mtimeMs
    });
  } catch (error) {
    next(error);
  }
});

// 服务端按页渲染压缩 JPEG 图片（配合磁盘缓存，旧安卓平板 0.3~0.5s 秒出图）
app.get(`${PATH_PREFIX}/api/courseware/page-image`, async (req, res, next) => {
  try {
    if (!pdfPageRenderer.available()) {
      res.status(501).json({ error: '服务器未启用服务端 PDF 渲染' });
      return;
    }
    const pdfPath = resolveSafeCoursewarePdfPath(String(req.query.url || ''));
    if (!pdfPath || !fs.existsSync(pdfPath)) {
      res.status(404).json({ error: 'PDF 文件不存在' });
      return;
    }
    const page = Math.floor(Number(req.query.page) || 1);
    const width = Number(req.query.w) || 1280;
    const jpgPath = await pdfPageRenderer.renderPageJpeg(pdfPath, { page, width });
    res.set('Cache-Control', 'public, max-age=3600');
    res.type('image/jpeg').sendFile(jpgPath);
  } catch (error) {
    next(error);
  }
});

// 保存课件播放页码进度（手机/平板翻页或结束播放时主动落盘，避免大屏未回传前退出导致丢失）
app.put(`${PATH_PREFIX}/api/courseware/progress`, requireAuth, express.json(), async (req, res, next) => {
  try {
    const body = req.body || {};
    const page = Math.floor(Number(body.page));
    let pageCount = Math.floor(Number(body.pageCount));
    const classId = typeof body.classId === 'string' ? body.classId.trim() : '';
    let url = typeof body.url === 'string' ? body.url.trim() : '';
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if ((!url || !Number.isInteger(pageCount) || pageCount < 1) && (id || url)) {
      const items = await coursewareStore.readIndex();
      let pathname = '';
      if (url) {
        try { pathname = new URL(url, 'http://local').pathname; } catch { pathname = ''; }
      }
      const matched = items.find((entry) => (id && entry.id === id) || (pathname && entry.url === pathname));
      if (matched) {
        if (!url) url = matched.url;
        if (!Number.isInteger(pageCount) || pageCount < 1) {
          pageCount = Number(matched.pageCount) || Number(matched.conversion?.statePages?.length) || page;
        }
      }
    }
    if (!url || !Number.isInteger(page) || page < 1 || !Number.isInteger(pageCount) || pageCount < page) {
      res.status(400).json({ error: '无效的播放进度参数' });
      return;
    }
    const saved = await coursewareStore.savePlayback(req.user.id, url, page, pageCount, classId);
    res.set('Cache-Control', 'no-store').json({ ok: Boolean(saved), page, pageCount });
  } catch (error) {
    next(error);
  }
});

// 课件重命名
app.put(`${PATH_PREFIX}/api/courseware/:id/rename`, requireAuth, express.json(), async (req, res, next) => {
  try {
    const { title } = req.body || {};
    if (!title || typeof title !== 'string' || !title.trim()) {
      res.status(400).json({ error: '标题不能为空' });
      return;
    }
    const newTitle = title.trim();
    if (newTitle.length > 100) {
      res.status(400).json({ error: '标题不能超过100个字符' });
      return;
    }
    const isAdmin = req.user.role === 'admin';
    const renamed = await renameStoredCourseware(req.params.id, newTitle, isAdmin ? null : req.user.id);
    if (!renamed) {
      res.status(404).json({ error: '课件不存在或无权重命名' });
      return;
    }
    res.json({ ok: true, title: newTitle });
  } catch (error) {
    next(error);
  }
});

app.post(`${PATH_PREFIX}/api/courseware`, requireAuth, upload.single('file'), async (req, res, next) => {
  // Keep cleanup behind conversion/publishing even if the phone aborts its HTTP
  // connection. A response close alone does not mean conversion has stopped.
  const release = req.user.temporary ? guestAccounts.hold((req.headers.authorization || '').slice(7)) : null;
  let convertedPath = '';
  try {
    if (req.user.temporary && !release) throw Object.assign(new Error('课堂已结束，请重新扫码'), { status: 401 });
    if (!req.file) {
      res.status(400).json({ error: '请选择课件文件' });
      return;
    }
    // share=true → 所有人可见(owner=admin)；否则仅上传者可见(owner=userId)
    const ownerId = req.body.share === 'true' && !req.user.temporary ? 'admin' : req.user.id;
    const uploadId = req.get('X-Upload-Id') || '';
    const pdfPassword = typeof req.body?.pdfPassword === 'string' ? req.body.pdfPassword.slice(0, 256) : '';
    const uploadName = await resolveFriendlyUploadFileName(req.file.path, preferredCoursewareName(req.file, req.body));
    const originalExt = path.extname(uploadName).toLowerCase();

    async function publishSingleUploadedFile(fileObj, rawName, itemUploadId, itemPdfPassword = '') {
      let currentFile = fileObj;
      let currentName = await resolveFriendlyUploadFileName(fileObj.path, rawName);
      const ext = path.extname(currentName);
      let itemConvertedPath = '';
      try {
        if (ext.toLowerCase() === '.pdf') {
          const decryptedPath = path.join(tempRoot, `${crypto.randomUUID()}.decrypted.pdf`);
          const dec = await preparePdfForPublish(currentFile.path, decryptedPath, itemPdfPassword);
          if (dec.decrypted) {
            itemConvertedPath = decryptedPath;
            currentFile = {
              ...currentFile,
              path: decryptedPath,
              size: dec.size
            };
            await fs.promises.rm(fileObj.path, { force: true }).catch(() => {});
          }
        }
        if (VIDEO_EXTENSIONS.has(ext.toLowerCase()) && VIDEO_TRANSCODE_ENABLED) {
          itemConvertedPath = path.join(tempRoot, `${crypto.randomUUID()}.transcoded.mp4`);
          try {
            const converted = await transcodeVideoToMp4(currentFile.path, itemConvertedPath);
            const uploadStem = path.basename(currentName, ext);
            currentName = `${uploadStem}.mp4`;
            currentFile = {
              ...currentFile,
              path: itemConvertedPath,
              originalname: currentName,
              mimetype: 'video/mp4',
              size: converted.size
            };
            await fs.promises.rm(fileObj.path, { force: true }).catch(error => {
              console.warn('清理视频源文件失败:', error.message);
            });
          } catch (error) {
            console.warn('视频转码失败:', error.message);
            if (error.code === 'FFMPEG_NOT_FOUND') {
              throw publicError(503, '服务器未安装视频转码组件（ffmpeg），请联系管理员');
            }
            if (error.code === 'FFMPEG_TIMEOUT') {
              throw publicError(422, '视频转码超时，请缩短或裁剪视频后重试');
            }
            throw publicError(422, '视频转码失败，请确认视频没有损坏后重试');
          }
        }
        const item = await publishCourseware(currentFile, req.body, ownerId, itemUploadId, currentName);
        recordUsage(req.user, 'uploads', { bytes: item.size, uniqueId: item.id });
        return item;
      } finally {
        if (itemConvertedPath) {
          await fs.promises.rm(itemConvertedPath, { force: true }).catch(() => {});
        }
      }
    }

    // ZIP 压缩包：自动解压并批量导入其中所有支持的课件文件
    if (originalExt === '.zip') {
      const extracted = await extractCoursewareZip(req.file.path, {
        tempRoot,
        maxTotalBytes: Math.max(COURSEWARE_MAX_BYTES * 2, 2 * 1024 * 1024 * 1024)
      });
      try {
        if (!extracted.entries.length) {
          throw publicError(400, '压缩包内没有可导入的课件文件（支持 PDF、PPT、Word、HTML、图片、视频）');
        }
        const importedItems = [];
        const errors = [];
        const missingFonts = [];
        for (let i = 0; i < extracted.entries.length; i++) {
          const entry = extracted.entries[i];
          const entryUploadId = uploadId ? `${uploadId}-${i + 1}`.slice(0, 80) : '';
          try {
            const item = await publishSingleUploadedFile(
              { path: entry.filePath, originalname: entry.fileName, size: entry.size, mimetype: 'application/octet-stream' },
              entry.fileName,
              entryUploadId
            );
            importedItems.push(item);
            for (const family of (item.missingFonts || [])) {
              if (!missingFonts.includes(family)) missingFonts.push(family);
            }
          } catch (error) {
            errors.push(`${entry.fileName}：${error?.publicMessage || error?.message || '导入失败'}`);
          }
        }
        if (!importedItems.length) {
          throw publicError(422, errors[0] || '压缩包内课件全部导入失败');
        }
        res.json({
          ...importedItems[0],
          batch: true,
          importedCount: importedItems.length,
          skippedCount: extracted.skippedCount,
          failedCount: errors.length,
          items: importedItems,
          errors,
          ...(missingFonts.length ? { missingFonts } : {})
        });
        return;
      } finally {
        await extracted.cleanup();
      }
    }

    const result = await publishSingleUploadedFile(req.file, uploadName, uploadId, pdfPassword);
    res.json(result);
  } catch (error) {
    next(error);
  } finally {
    for (const tempPath of new Set([req.file?.path, convertedPath])) {
      if (!tempPath) continue;
      await fs.promises.rm(tempPath, { force: true }).catch(error => {
        console.warn('清理课件上传临时文件失败:', error.message);
      });
    }
    release?.();
  }
});

// -- 晨计生成课件（前端直连晨计登录/取数/拉图，后端纯离线存取凭据与渲染 PDF） --
app.get(`${PATH_PREFIX}/api/chenji/credentials`, requireAuth, async (req, res, next) => {
  try {
    if (req.user.temporary) return res.status(403).json({ error: '晨计生成课件仅供正式账号使用' });
    const creds = await chenjiCredentials.read(req.user.id);
    if (!creds) {
      res.status(428).set('Cache-Control', 'no-store').json({
        error: '首次使用请输入你的晨计账号和密码',
        code: 'CHENJI_CREDENTIALS_REQUIRED',
        needsCredentials: true
      });
      return;
    }
    res.set('Cache-Control', 'no-store').json({
      account: creds.account,
      password: creds.password
    });
  } catch (error) { next(error); }
});
app.put(`${PATH_PREFIX}/api/chenji/credentials`, requireAuth, async (req, res, next) => {
  try {
    if (req.user.temporary) return res.status(403).json({ error: '晨计生成课件仅供正式账号使用' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const saved = await chenjiCredentials.save(req.user.id, {
      account: body.account,
      password: body.password
    });
    res.set('Cache-Control', 'no-store').json(saved);
  } catch (error) { next(error); }
});
app.delete(`${PATH_PREFIX}/api/chenji/credentials`, requireAuth, async (req, res, next) => {
  try {
    if (req.user.temporary) return res.status(403).json({ error: '晨计生成课件仅供正式账号使用' });
    await chenjiCredentials.remove(req.user.id);
    res.set('Cache-Control', 'no-store').json({ ok: true });
  } catch (error) { next(error); }
});
app.post(`${PATH_PREFIX}/api/chenji/session`, requireAuth, async (req, res, next) => {
  try {
    if (req.user.temporary) return res.status(403).json({ error: '晨计生成课件仅供正式账号使用' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await chenjiSession.createSession(req.user.id, {
      account: body.account,
      password: body.password
    });
    res.set('Cache-Control', 'no-store').json(result);
  } catch (error) {
    if (error.needsCredentials) {
      res.status(error.status || 428).json({
        error: error.publicMessage || error.message,
        code: error.code,
        needsCredentials: true,
        ...(error.account ? { account: error.account } : {})
      });
      return;
    }
    next(error);
  }
});
app.post(`${PATH_PREFIX}/api/chenji/courseware`, requireAuth, async (req, res, next) => {
  try {
    if (req.user.temporary) return res.status(403).json({ error: '晨计生成课件仅供正式账号使用' });
    const result = await chenjiCourseware.generate(req.user.id, req.body);
    recordUsage(req.user, 'uploads', { bytes: result.item.size, uniqueId: result.item.id });
    recordUsage(req.user, 'chenjiCourseware', { uniqueId: result.item.id });
    res.set('Cache-Control', 'no-store').json(result);
  } catch (error) { next(error); }
});

// 链接课件上传（不包含文件，仅标题+URL）
app.get(`${PATH_PREFIX}/api/courseware/link/exists`, requireAuth, async (req, res, next) => {
  try {
    if (typeof req.query.url !== 'string' || req.query.url.length > 8192) return res.status(400).json({ error: '无效链接' });
    res.set('Cache-Control', 'no-store').json({ exists: await coursewareStore.hasLink(req.user.id, req.query.url) });
  } catch (error) { next(error); }
});
app.post(`${PATH_PREFIX}/api/courseware/link`, requireAuth, express.json(), async (req, res, next) => {
  try {
    const { title, url } = req.body;
    const uploadRequestId = req.get('X-Upload-Id') || '';
    if (uploadRequestId && !/^[a-zA-Z0-9-]{1,80}$/.test(uploadRequestId)) {
      res.status(400).json({ error: '无效上传编号' });
      return;
    }
    if (!title || !url) {
      res.status(400).json({ error: '请提供 title 和 url' });
      return;
    }
    // 基本 URL 校验
    let parsed;
    try { parsed = new URL(url); } catch {
      res.status(400).json({ error: '无效的 URL' });
      return;
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      res.status(400).json({ error: '仅支持 http/https 链接' });
      return;
    }
    const id = crypto.randomUUID();
    const result = {
      id,
      userId: req.user.id,
      title,
      fileName: url,
      size: 0,
      linkUrl: url,
      url,
      createdAt: new Date().toISOString()
    };
    if (uploadRequestId) result.uploadRequestId = uploadRequestId;
    const saved = await rememberCourseware(result);
    recordUsage(req.user, 'uploads', { uniqueId: saved.id });
    res.json(saved);
  } catch (error) {
    next(error);
  }
});

app.get(`${PATH_PREFIX}/myclass.apk`, (req, res) => {
  if (isInAppBlockedBrowser(req) && req.query.direct !== '1') {
    res.redirect(302, `${PATH_PREFIX}/download.html?platform=android`);
    return;
  }
  if (!fs.existsSync(apkPath)) {
    res
      .status(404)
      .type('text/plain')
      .send('myclass.apk 尚未生成，请先完成 Android 构建。');
    return;
  }
  res.download(apkPath, `myclass-${safeDownloadVersion(readVersions().appVersion)}.apk`);
});

app.get(`${PATH_PREFIX}/myclass-legacy.apk`, (req, res) => {
  if (isInAppBlockedBrowser(req) && req.query.direct !== '1') {
    res.redirect(302, `${PATH_PREFIX}/download.html?platform=android-legacy`);
    return;
  }
  if (!fs.existsSync(legacyApkPath)) {
    res
      .status(404)
      .type('text/plain')
      .send('myclass-legacy.apk 尚未放置。');
    return;
  }
  const v = readVersions().legacyAppVersion;
  res.download(legacyApkPath, v ? `myclass-legacy-${safeDownloadVersion(v)}.apk` : 'myclass-legacy.apk');
});

app.get(`${PATH_PREFIX}/myclass-windows.exe`, (req, res) => {
  if (!fs.existsSync(windowsInstallerPath)) {
    res
      .status(404)
      .type('text/plain')
      .send('Windows 投屏程序尚未生成，请先完成 Windows 构建。');
    return;
  }
  res.download(windowsInstallerPath, `myclass-windows-${safeDownloadVersion(readVersions().windowsVersion)}.exe`);
});

app.use(
  `${PATH_PREFIX}/vendor/pdfjs`,
  express.static(path.join(__dirname, 'node_modules', 'pdfjs-dist'), {
    etag: true,
    maxAge: '1h',
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.mjs')) {
        res.setHeader('Content-Type', 'application/javascript');
      }
    }
  })
);

// Keep public file URLs stable when courseware is stored on a separate volume.
// Metadata and the shared object pool must not be served as public assets.
app.use(PATH_PREFIX, (req, res, next) => {
  let normalized;
  try {
    normalized = path.posix.normalize(decodeURIComponent(req.path).replace(/\\/g, '/'));
  } catch {
    res.sendStatus(400);
    return;
  }
  // express.static decodes paths too; reject alternate encodings that would
  // otherwise bypass the dedicated courseware mount and fall through to webRoot.
  if ((normalized === '/public/courseware' || normalized.startsWith('/public/courseware/')) && normalized !== req.path) {
    res.sendStatus(404);
    return;
  }
  next();
});
// Same public capability URL as the PDF; expose only its page mapping, never the index.
app.get(`${PATH_PREFIX}/public/courseware/:file.metadata`, async (req, res, next) => {
  try {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\.pdf$/.test(req.params.file)) return res.sendStatus(404);
    const url = `${PATH_PREFIX}/public/courseware/${req.params.file}`;
    const item = (await readCoursewareIndex()).find(item => item.url === url);
    if (!item) return res.sendStatus(404);
    res.setHeader('Cache-Control', 'no-cache');
    // PDF page mapping must stay fast even when an old PPTX needs extraction.
    if (req.query.embedded === '1') {
      try {
        const { videos } = await coursewareStore.embeddedVideos(item);
        res.json({ conversion: item.conversion || null, videos: videos.map(({ file, filePath, ...video }) => video) });
      } catch (error) {
        console.warn('Embedded video metadata:', error.message);
        res.json({ conversion: item.conversion || null, videos: [], videoWarning: '内嵌视频提取失败，课件仍可正常翻页' });
      }
    } else res.json({ conversion: item.conversion || null });
  } catch (error) { next(error); }
});
app.get(`${PATH_PREFIX}/public/courseware/:file.img/:image`, async (req, res, next) => {
  try {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(req.params.file)) return res.sendStatus(404);
    const filePath = coursewareStore.coursewareImageFile(req.params.file, req.params.image);
    if (!filePath) return res.sendStatus(404);
    const item = (await readCoursewareIndex()).find(entry => entry.id === req.params.file);
    if (!item) return res.sendStatus(404);
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(filePath, { dotfiles: 'allow' }, (err) => {
      if (err && !res.headersSent) res.sendStatus(404);
    });
  } catch (error) { next(error); }
});

app.get(`${PATH_PREFIX}/public/courseware/:file.video/:index`, async (req, res, next) => {
  try {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(req.params.file) || !/^\d{1,3}$/.test(req.params.index)) return res.sendStatus(404);
    const item = (await readCoursewareIndex()).find(item => item.id === req.params.file);
    if (!item) return res.sendStatus(404);
    const { directory, videos } = await coursewareStore.embeddedVideos(item);
    const video = videos[Number(req.params.index)];
    if (!video || !(await readCoursewareIndex()).some(entry => entry.id === item.id)) return res.sendStatus(404);
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Cache-Control', 'no-cache');
    res.sendFile(video.filePath || path.join(directory, video.file), { dotfiles: 'allow', acceptRanges: true });
  } catch (error) { next(error); }
});
app.get(`${PATH_PREFIX}/public/courseware/:file.pdf`, async (req, res, next) => {
  if (!req.query.adjustment) return next();
  try {
    const url = `${PATH_PREFIX}/public/courseware/${req.params.file}.pdf`;
    const item = (await readCoursewareIndex()).find(entry => entry.url === url);
    if (!item) return res.sendStatus(404);
    const file = await coursewareAdjustments.revisionFile(item, req.query.adjustment);
    res.sendFile(file, { dotfiles: 'allow', maxAge: '1y', immutable: true });
  } catch (error) { next(error); }
});
app.use(`${PATH_PREFIX}/public/courseware`, (req, res, next) => {
  if (!/^\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\.(pdf|zip|html?|pptx?|docx?|mp4|mov|m4v|avi|webm|mkv|3gp|jpe?g|png|gif|webp|bmp)$/i.test(req.path)) {
    res.sendStatus(404);
    return;
  }
  next();
}, express.static(coursewareRoot, {
  index: false,
  fallthrough: false,
  etag: true,
  maxAge: '1h',
  setHeaders: (res, filePath) => {
    // 老师上传的任意 HTML：即使绕过 iframe 直接在浏览器打开，也用 CSP 沙箱
    // 限制成不透明源，拿不到课堂页面/管理页的同源存储与账号数据。
    if (/\.html?$/i.test(filePath)) {
      res.setHeader('Content-Security-Policy',
        'sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock');
      res.setHeader('X-Content-Type-Options', 'nosniff');
    }
  }
}));

// Also serve .mjs from web root for bundled pdfjs
app.use(
  PATH_PREFIX,
  express.static(webRoot, {
    etag: true,
    maxAge: '5m',
    index: 'index.html',
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('index.html') || filePath.endsWith('app.js') || filePath.endsWith('admin.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
      if (filePath.endsWith('.mjs')) {
        res.setHeader('Content-Type', 'application/javascript');
      }
    }
  })
);

// HTTP 与 HTTPS 共用一个 RoomManager，保证两种协议下拿到的连接码属于同一间教室。
const roomManager = new RoomManager({
  recordUsage,
  onLessonEnd: (ids, pending) => guestAccounts.destroy(ids, pending),
  savePlayback: (...args) => coursewareStore.savePlayback(...args),
  fileNotes: async (userId, url, ...args) => {
    // Shared-file journals belong to their permanent owner. A guest may only
    // persist handwriting on files owned by this temporary account.
    if (guestAccounts.isTemporaryId(userId)) {
      let pathname;
      try { pathname = new URL(url, 'http://local').pathname; } catch { return null; }
      const item = (await readCoursewareIndex()).find(item => item.url === pathname);
      if (item?.userId !== userId) return null;
    }
    return coursewareStore.fileNotes(userId, url, ...args);
  },
  roomTtlMs: ROOM_TTL_MS,
  viewerGraceMs: VIEWER_GRACE_MS
});

const websocketOptions = {
  pathPrefix: PATH_PREFIX,
  roomTtlMs: ROOM_TTL_MS,
  viewerGraceMs: VIEWER_GRACE_MS,
  apkUrl: getApkUrl(),
  roomManager,
  isAllowedHost,
  isAllowedOrigin,
  readCoursewareIndex,
  verifyTeacherToken: async (token) => {
    if (!token) return null;
    const users = await readUsers();
    const user = guestAccounts.get(token) || users.find((u) => u.token === token && !u.temporary);
    if (!user) return null;
    if (user.temporary) return user;
    user.lastLoginAt = new Date().toISOString();
    await writeUsers(users);
    return { id: user.id, username: user.username, token: user.token };
  }
};

setupWebSocket(server, websocketOptions);

app.use((error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const isMulterSizeError = error.code === 'LIMIT_FILE_SIZE';
  const status = isMulterSizeError ? 413 : error.statusCode || error.status || 500;
  res.status(status).json({
    error: isMulterSizeError
      ? `课件文件过大，请控制在 ${formatBytes(COURSEWARE_MAX_BYTES)} 以内`
      : error.publicMessage || error.message || '服务器处理失败',
    ...(error.code && error.publicMessage ? { code: error.code } : {}),
    ...(error.needsPassword ? { needsPassword: true } : {})
  });
});

server.listen(PORT, HOST, () => {
  console.log(`MyClass server listening on http://${HOST}:${server.address().port}${PATH_PREFIX}/`);
  console.log(`APK QR points to ${getApkUrl()}`);
});

// iOS Safari 只在安全上下文（https）中开放摄像头，
// 因此可选地再起一个 HTTPS 监听供 iPhone 网页版使用。
function startHttpsServer() {
  if (!HTTPS_PORT) {
    return;
  }
  if (!fs.existsSync(TLS_KEY_PATH) || !fs.existsSync(TLS_CERT_PATH)) {
    console.warn(
      `[HTTPS] 未找到证书（${TLS_KEY_PATH} / ${TLS_CERT_PATH}），跳过 HTTPS 监听。`
    );
    console.warn('[HTTPS] 执行 scripts/generate-selfsigned-cert.sh 生成自签证书后重启即可。');
    return;
  }

  const httpsServer = https.createServer(
    {
      key: fs.readFileSync(TLS_KEY_PATH),
      cert: fs.readFileSync(TLS_CERT_PATH)
    },
    app
  );
  httpsServer.requestTimeout = COURSEWARE_REQUEST_TIMEOUT_MS;
  httpsServer.timeout = COURSEWARE_REQUEST_TIMEOUT_MS;
  httpsServer.headersTimeout = Math.min(120000, COURSEWARE_REQUEST_TIMEOUT_MS);

  setupWebSocket(httpsServer, websocketOptions);

  httpsServer.listen(HTTPS_PORT, HOST, () => {
    console.log(`MyClass HTTPS listening on https://${HOST}:${HTTPS_PORT}${PATH_PREFIX}/`);
    console.log(`iOS web app URL: ${getIosUrl()}`);
  });
}

startHttpsServer();

function normalizePrefix(prefix) {
  const withSlash = prefix.startsWith('/') ? prefix : `/${prefix}`;
  return removeTrailingSlash(withSlash);
}

function removeTrailingSlash(value) {
  return value.endsWith('/') ? value.slice(0, -1) : value;
}

// Select campus links for private-IP access and public links for domain access.
function isInternalViewerHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || host === SERVER_IP) return true;
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 10 || parts[0] === 127 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168);
}

function safeDownloadVersion(value) {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_');
}

async function publishCourseware(file, fields = {}, userId, uploadRequestId = '', displayName = '') {
  await fontsReady;
  return coursewareStore.publish(file, displayName || preferredCoursewareName(file, fields), userId, uploadRequestId);
}

async function convertOfficeToPdf(inputPath, ext, outputPdfPath, id) {
  if (['.ppt', '.pptx'].includes(ext)) {
    return expandAnimations(inputPath, ext, outputPdfPath, {
      executable: libreOfficeExecutable(), tempRoot, staticOnly: PPT_ANIMATION_MODE !== 'expand',
      timeoutMs: Number(process.env.PPT_ANIMATION_TIMEOUT_MS || 180000),
      maxStates: Number(process.env.PPT_ANIMATION_MAX_STATES || 500)
    });
  }
  const sourcePath = path.join(tempRoot, `${id}${ext}`);
  const outputDir = path.join(tempRoot, id);
  await fs.promises.mkdir(outputDir, { recursive: true });
  try {
    await fs.promises.copyFile(inputPath, sourcePath);
    await runLibreOffice([
      '--headless',
      '--nologo',
      '--nofirststartwizard',
      '--convert-to',
      'pdf',
      '--outdir',
      outputDir,
      sourcePath
    ]);

    const convertedPath = path.join(outputDir, `${id}.pdf`);
    if (!fs.existsSync(convertedPath)) {
      throw publicError(500, 'LibreOffice 未生成 PDF，请检查课件格式');
    }
    // The configured courseware directory may be on a different filesystem.
    await fs.promises.copyFile(convertedPath, outputPdfPath);
  } finally {
    await fs.promises.rm(outputDir, { recursive: true, force: true });
    await fs.promises.rm(sourcePath, { force: true });
  }
}

function runLibreOffice(args) {
  const executable = libreOfficeExecutable();
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      windowsHide: true
    });
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, Number(process.env.COURSEWARE_CONVERT_TIMEOUT_MS || 120000));

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      if (error.code === 'ENOENT') {
        reject(publicError(500, '服务器未找到 LibreOffice，请安装或配置 LIBREOFFICE_PATH'));
      } else {
        reject(error);
      }
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      // Wait for the converter to exit before cleaning its working directory.
      if (timedOut) {
        reject(publicError(504, 'LibreOffice 转换超时'));
      } else if (code === 0) {
        resolve();
      } else {
        reject(publicError(500, `LibreOffice 转换失败：${stderr.trim() || code}`));
      }
    });
  });
}

function libreOfficeExecutable() {
  const configured = process.env.LIBREOFFICE_PATH || process.env.SOFFICE_PATH;
  if (configured) {
    return configured;
  }

  const candidates = os.platform() === 'win32'
    ? [
        'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
        'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe'
      ]
    : [
        '/usr/bin/libreoffice',
        '/usr/local/bin/libreoffice',
        '/usr/bin/soffice',
        '/usr/local/bin/soffice'
      ];

  return candidates.find((candidate) => fs.existsSync(candidate)) || 'soffice';
}

function publicError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.publicMessage = message;
  return error;
}

// iOS Photos/Files may hand the browser a temporary file without an extension
// (for example File.name="video", type="video/quicktime"). Restore the missing
// suffix from the multipart MIME type so the normal extension whitelist accepts it.
const UPLOAD_MIME_EXTENSIONS = Object.freeze({
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/mov': '.mov',
  'video/x-quicktime': '.mov',
  'video/x-m4v': '.m4v',
  'video/m4v': '.m4v',
  'video/webm': '.webm',
  'video/x-matroska': '.mkv',
  'video/mkv': '.mkv',
  'video/3gpp': '.3gp',
  'video/x-msvideo': '.avi',
  'video/avi': '.avi',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'application/pdf': '.pdf'
});

function withUploadExtension(name, mimetype) {
  const value = String(name || '');
  const ext = path.extname(value);
  if (ext && ext !== '.') return value;
  const stem = value.replace(/\.+$/, '') || 'courseware';
  const mime = String(mimetype || '').split(';')[0].trim().toLowerCase();
  const inferred = UPLOAD_MIME_EXTENSIONS[mime];
  return inferred ? `${stem}${inferred}` : value;
}

function preferredCoursewareName(file, fields) {
  const fromApp = decodeCoursewareFileName(decodeBase64Utf8(fields?.displayNameBase64));
  const fromMultipart = decodeCoursewareFileName(file.originalname);
  return withUploadExtension(sanitizeCoursewareName(fromApp || fromMultipart || 'courseware'), file.mimetype);
}

function decodeBase64Utf8(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return '';
  }

  try {
    const decoded = Buffer.from(value, 'base64').toString('utf8').trim();
    return decoded.includes('\uFFFD') ? '' : decoded;
  } catch (error) {
    return '';
  }
}

function sanitizeCoursewareName(value) {
  const name = String(value || '')
    .replace(/\0/g, '')
    .replace(/\\/g, '/')
    .trim();
  return path.basename(name) || 'courseware';
}

function formatBytes(bytes) {
  const mb = bytes / 1024 / 1024;
  return `${Math.round(mb)}MB`;
}

function isAllowedHost(hostHeader) {
  if (!hostHeader) {
    return true;
  }
  const host = hostHeader.split(':')[0].toLowerCase();
  return ALLOWED_HOSTS.has(host);
}

function isAllowedOrigin(origin) {
  if (!origin) {
    return true;
  }

  try {
    const url = new URL(origin);
    return ALLOWED_HOSTS.has(url.hostname.toLowerCase());
  } catch (error) {
    return false;
  }
}

function hashPassword(password) {
  return crypto.createHmac('sha256', AUTH_SECRET).update(password).digest('hex');
}

// -- 认证中间件 --
async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) {
    res.status(401).json({ error: '请先登录' });
    return;
  }
  const users = await readUsers();
  const user = guestAccounts.get(token) || users.find((u) => u.token === token && !u.temporary);
  if (!user) {
    res.status(401).json({ error: '登录已过期，请重新登录' });
    return;
  }
  if (user.temporary) {
    const release = guestAccounts.hold(token);
    if (!release) return res.status(401).json({ error: '临时课堂已结束，请重新扫码' });
    res.once('finish', release);
    res.once('close', release);
    if (req.path.startsWith(`${PATH_PREFIX}/api/auth/`) && !req.path.endsWith('/me') && !req.path.endsWith('/theme')) {
      return res.status(403).json({ error: '临时账户不支持修改账号，请使用正式账户登录' });
    }
  } else {
    user.lastLoginAt = new Date().toISOString();
    await writeUsers(users);
  }
  // 兼容旧数据：无 role 字段时按用户名判断
  const role = user.role || (user.username === 'admin' ? 'admin' : 'user');
  req.user = { id: user.id, username: user.username, role, ...(user.temporary ? { temporary: true } : {}) };
  next();
}

// -- 管理员权限中间件 --
async function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') {
    res.status(403).json({ error: '权限不足，仅管理员可操作' });
    return;
  }
  next();
}

// -- 自动清理不活跃账号下的课件（保留账号、班级与研究数据，仅释放课件存储空间） --
async function cleanupInactiveUsers() {
  try {
    const users = await readUsers();
    const cutoff = Date.now() - INACTIVE_USER_DELETE_DAYS * 24 * 60 * 60 * 1000;
    const inactiveIds = new Set();
    for (const u of users) {
      if (!u || u.temporary || u.role === 'admin' || u.id === 'admin') continue;
      const lastLogin = new Date(u.lastLoginAt).getTime();
      if (!Number.isFinite(lastLogin) || lastLogin >= cutoff) continue;
      inactiveIds.add(u.id);
    }
    if (inactiveIds.size === 0) return;
    const index = await readCoursewareIndex();
    const cleanedOwners = new Set();
    let deletedCourseware = 0;
    for (const item of index) {
      if (inactiveIds.has(item.userId)) {
        const deleted = await deleteStoredCourseware(item.id, item.userId).catch(() => false);
        if (deleted) {
          await coursewareAdjustments.remove(item.id).catch(() => {});
          cleanedOwners.add(item.userId);
          deletedCourseware += 1;
        }
      }
    }
    if (deletedCourseware > 0) {
      console.log(`清理了 ${cleanedOwners.size} 个不活跃账号下的 ${deletedCourseware} 份课件（账号已保留）`);
    }
  } catch (error) {
    console.error('清理不活跃账号课件失败:', error.message);
  }
}

// 启动时清理，并每日定期检查一次
cleanupInactiveUsers();
setInterval(cleanupInactiveUsers, 24 * 60 * 60 * 1000).unref();
