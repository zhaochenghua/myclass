const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  screen,
  session,
  shell
} = require('electron');
const { execFile, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { WebSocket } = require('ws');
const { createDesktopTools } = require('./desktop-tools');

const DEFAULT_SERVER_URL = 'http://10.30.13.1/myclass';
const APP_ICON_PATH = path.join(__dirname, 'assets', 'icon.ico');
// 信令保活：每 5 秒发一次 client.ping，20 秒收不到任何消息即判定为半开连接
// （Wi-Fi 漫游、网线被拔、AP 重启后 TCP 仍可能是 ESTABLISHED，服务端的
// ping/pong 要 45~60 秒才判定死亡），主动断开并走重连逻辑更快恢复投屏。
const SIGNALING_PING_INTERVAL_MS = 5000;
const SIGNALING_STALE_MS = 20000;
const API_REQUEST_TIMEOUT_MS = 15000;
// 主界面把设置项排成两列后内容约 520 高；这里只是首帧的兜底高度，
// 之后由渲染进程上报 .app-shell 实际高度（fitWindowToContentHeight）贴合内容。
const DEFAULT_WINDOW_HEIGHT = 600;
const MIN_WINDOW_HEIGHT = 540;
const MIN_CONTENT_HEIGHT = 480;
// 资源管理器右键菜单：只在这些扩展名上出现“发送到 MyClass”，与
// server/coursewareStore.js 的 EXTENSIONS 保持一致。
const SEND_TO_MENU_LABEL = '发送到 MyClass';
const SEND_TO_MENU_KEY = 'MyClassSendTo';
const SEND_TO_EXTENSIONS = [
  '.pdf', '.zip', '.html', '.htm',
  '.ppt', '.pptx', '.doc', '.docx',
  '.mp4', '.mov', '.avi', '.webm', '.mkv', '.3gp',
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'
];
const SUPPORTED_COURSEWARE_EXTENSIONS = new Set(SEND_TO_EXTENSIONS);
const UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;
// 自动更新：启动后探测一次（避开界面初始化），之后每 6 小时复查。
// 安装包约 80MB，只会在老师点了「立即升级」之后才下载。
const UPDATE_CHECK_DELAY_MS = 8000;
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const UPDATE_DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000;
// 正在投屏时不弹升级框打断课堂，改成 15 分钟后再试。
const UPDATE_PROJECTING_RETRY_MS = 15 * 60 * 1000;

let mainWindow = null;
let tray = null;
let isQuitting = false;
let selectedSourceId = null;
let selectedSourceType = null;
let signaling = null;
let localAudioMutedByApp = false;
let localAudioPreviousMute = null;
let audioStateFilePath = null;
let restoringAudioForQuit = false;
let desktopTools = null;
let cursorHighlightTimer = null;
let knownNonPresentationSourceId = null;
let lastAutoSwitchFromId = null;
// 账号令牌只保存在主进程：渲染进程只能拿到用户名和角色，上传课件与打开
// 后台管理都由主进程带 Authorization 头完成。
let authState = { token: '', username: '', role: 'user', serverUrl: '' };
// 渲染进程当前的服务器地址（设置里可修改），用于判断登录态是否仍然有效。
let rendererServerUrl = DEFAULT_SERVER_URL;
let pendingSendPaths = [];
let uploadRunning = false;
let adminWindow = null;
let rendererReady = false;
const pendingRendererEvents = [];
// DIP bounds of the currently captured window, refreshed at most once per
// second (the PowerShell query is the only way to get an arbitrary HWND's
// on-screen rect; windows move rarely, so a stale rect for <1s is fine).
let selectedWindowRectCache = null;
let lastWindowRectQueryAt = 0;
let windowRectQueryInFlight = false;
// 自动更新状态：避免并发检查，并记录老师选择「稍后」的版本号，静默检查时不再打扰。
let updateTimer = null;
let updateRetryTimer = null;
let updateCheckInFlight = false;
let updateDownloading = false;
let updateSkippedVersion = '';

const AUDIO_ENDPOINT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class MyClassAudioEndpoint {
    private enum DataFlow { Render = 0, Capture = 1, All = 2 }
    private enum Role { Console = 0, Multimedia = 1, Communications = 2 }
    private enum ClsCtx { All = 23 }

    [ComImport]
    [Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumerator { }

    [ComImport]
    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator {
        int EnumAudioEndpoints(DataFlow dataFlow, int stateMask, out IntPtr devices);
        int GetDefaultAudioEndpoint(DataFlow dataFlow, Role role, out IMMDevice device);
    }

    [ComImport]
    [Guid("D666063F-1587-4E43-81F1-B948E807363F")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice {
        int Activate(ref Guid iid, ClsCtx clsCtx, IntPtr activationParams, out IAudioEndpointVolume endpoint);
        int OpenPropertyStore(int access, out IntPtr properties);
        int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        int GetState(out int state);
    }

    [ComImport]
    [Guid("5CDF2C82-841E-4546-9722-0CF74078229A")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioEndpointVolume {
        int RegisterControlChangeNotify(IntPtr notify);
        int UnregisterControlChangeNotify(IntPtr notify);
        int GetChannelCount(out uint count);
        int SetMasterVolumeLevel(float level, ref Guid eventContext);
        int SetMasterVolumeLevelScalar(float level, ref Guid eventContext);
        int GetMasterVolumeLevel(out float level);
        int GetMasterVolumeLevelScalar(out float level);
        int SetChannelVolumeLevel(uint channel, float level, ref Guid eventContext);
        int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid eventContext);
        int GetChannelVolumeLevel(uint channel, out float level);
        int GetChannelVolumeLevelScalar(uint channel, out float level);
        int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid eventContext);
        int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
        int GetVolumeStepInfo(out uint step, out uint stepCount);
        int VolumeStepUp(ref Guid eventContext);
        int VolumeStepDown(ref Guid eventContext);
        int QueryHardwareSupport(out uint supportMask);
        int GetHardwareSupport(out uint supportMask);
        int GetVolumeRange(out float minDb, out float maxDb, out float incrementDb);
    }

    private static IAudioEndpointVolume GetEndpoint() {
        var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
        IMMDevice device = null;
        try {
            Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia, out device));
            var iid = typeof(IAudioEndpointVolume).GUID;
            IAudioEndpointVolume endpoint;
            Marshal.ThrowExceptionForHR(device.Activate(ref iid, ClsCtx.All, IntPtr.Zero, out endpoint));
            return endpoint;
        } finally {
            if (device != null) Marshal.ReleaseComObject(device);
            Marshal.ReleaseComObject(enumerator);
        }
    }

    public static bool GetMute() {
        var endpoint = GetEndpoint();
        try {
            bool mute;
            Marshal.ThrowExceptionForHR(endpoint.GetMute(out mute));
            return mute;
        } finally {
            Marshal.ReleaseComObject(endpoint);
        }
    }

    public static void SetMute(bool mute) {
        var endpoint = GetEndpoint();
        try {
            var context = Guid.Empty;
            Marshal.ThrowExceptionForHR(endpoint.SetMute(mute, ref context));
        } finally {
            Marshal.ReleaseComObject(endpoint);
        }
    }
}
'@
`;

const WINDOW_ENUMERATOR_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Diagnostics;

public static class MyClassWindowEnumerator {
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    private static string JsonEscape(string value) {
        if (value == null) return "";
        var sb = new StringBuilder();
        foreach (char c in value) {
            switch (c) {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 32) { sb.Append("\\u").Append(((int)c).ToString("x4")); }
                    else { sb.Append(c); }
                    break;
            }
        }
        return sb.ToString();
    }

    public static string EnumerateJson() {
        var result = new StringBuilder();
        result.Append("[");
        bool first = true;
        EnumWindows((hWnd, lParam) => {
            var title = new StringBuilder(512);
            GetWindowTextW(hWnd, title, title.Capacity);
            var className = new StringBuilder(256);
            GetClassNameW(hWnd, className, className.Capacity);
            uint pid = 0;
            GetWindowThreadProcessId(hWnd, out pid);
            RECT rect;
            if (!GetWindowRect(hWnd, out rect)) {
                rect.Left = rect.Top = rect.Right = rect.Bottom = 0;
            }
            string processName = "";
            try {
                processName = Process.GetProcessById((int)pid).ProcessName;
            } catch { }
            if (!first) result.Append(",");
            first = false;
            result.Append("{\"hwnd\":").Append(hWnd.ToInt64())
                  .Append(",\"title\":\"").Append(JsonEscape(title.ToString())).Append("\"")
                  .Append(",\"className\":\"").Append(JsonEscape(className.ToString())).Append("\"")
                  .Append(",\"pid\":").Append(pid)
                  .Append(",\"processName\":\"").Append(JsonEscape(processName)).Append("\"")
                  .Append(",\"visible\":").Append(IsWindowVisible(hWnd) ? "true" : "false")
                  .Append(",\"iconic\":").Append(IsIconic(hWnd) ? "true" : "false")
                  .Append(",\"x\":").Append(rect.Left)
                  .Append(",\"y\":").Append(rect.Top)
                  .Append(",\"width\":").Append(Math.Max(0, rect.Right - rect.Left))
                  .Append(",\"height\":").Append(Math.Max(0, rect.Bottom - rect.Top))
                  .Append("}");
            return true;
        }, IntPtr.Zero);
        result.Append("]");
        return result.ToString();
    }
}
'@
`;


// Returns the on-screen bounds of one window in PHYSICAL pixels together with
// the window's DPI. The query process explicitly opts into per-monitor v2 DPI
// awareness so GetWindowRect/DwmGetWindowAttribute return true physical pixels
// (no DPI virtualization); the main process divides by dpi/96 to get DIP,
// matching screen.getCursorScreenPoint()/display.bounds which are DIP.
const WINDOW_RECT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class MyClassWindowRect {
    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern uint GetDpiForWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("dwmapi.dll")]
    private static extern int DwmGetWindowAttribute(IntPtr hWnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    private static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

    public static string GetRectJson(IntPtr hWnd) {
        if (hWnd == IntPtr.Zero || !IsWindow(hWnd)) {
            return "{\"ok\":false}";
        }
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        RECT rect;
        if (DwmGetWindowAttribute(hWnd, DWMWA_EXTENDED_FRAME_BOUNDS, out rect, Marshal.SizeOf(typeof(RECT))) != 0) {
            if (!GetWindowRect(hWnd, out rect)) {
                return "{\"ok\":false}";
            }
        }
        uint dpi = GetDpiForWindow(hWnd);
        if (dpi == 0) { dpi = 96; }
        return "{\"ok\":true,\"x\":" + rect.Left + ",\"y\":" + rect.Top +
               ",\"width\":" + Math.Max(0, rect.Right - rect.Left) +
               ",\"height\":" + Math.Max(0, rect.Bottom - rect.Top) +
               ",\"dpi\":" + dpi + "}";
    }
}
'@
`;

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

app.on('second-instance', (_event, argv) => {
  // 右键“发送到 MyClass”会带着文件参数启动第二个实例，交给已在运行的窗口处理。
  const sendPaths = extractSendPaths(argv);
  if (sendPaths.length > 0) {
    handleSendRequest(sendPaths);
    return;
  }
  showMainWindow();
});

function normalizeBaseUrl(value) {
  const input = String(value || DEFAULT_SERVER_URL).trim();
  return (input || DEFAULT_SERVER_URL).replace(/\/+$/, '');
}

function getAudioStatePath() {
  if (!audioStateFilePath) {
    audioStateFilePath = path.join(app.getPath('userData'), 'local-audio-state.json');
  }
  return audioStateFilePath;
}

function saveAudioState() {
  try {
    const target = getAudioStatePath();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify({
      mutedByApp: localAudioMutedByApp,
      previousMute: localAudioPreviousMute
    }), 'utf8');
  } catch (error) {
    console.warn('[Audio] failed to save mute state:', error.message);
  }
}

function clearAudioState() {
  try {
    fs.rmSync(getAudioStatePath(), { force: true });
  } catch (error) {
    console.warn('[Audio] failed to clear mute state:', error.message);
  }
}

// powershell.exe 的 stderr 在管道下是 CLIXML 序列化的错误记录，直接回传给界面
// 会出现 "#< CLIXML <Objs ..." 这种原文。这里取回可读的错误行。
function readPowerShellError(raw) {
  const text = String(raw || '');
  if (!text.includes('#< CLIXML')) {
    return text.trim();
  }
  const messages = [];
  const pattern = /<S S="Error">([\s\S]*?)<\/S>/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    messages.push(match[1]
      // PowerShell 把换行等控制字符写成 _x000D__x000A_ 形式
      .replace(/_x([0-9A-Fa-f]{4})_/g, (_all, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&'));
  }
  return messages.join('\n').replace(/\u001b\[[0-9;]*m/g, '').trim();
}

// 0x80070490 (Element not found) 表示系统当前没有可用的默认播放设备，例如
// 静音了所有输出、HDMI/耳机刚被拔掉、远程桌面或无音频驱动的机器。
function describeAudioFailure(raw, fallback) {
  const detail = readPowerShellError(raw) || String(fallback || '').trim();
  if (/0x80070490|Element not found|找不到元素|元素未找到/i.test(detail)) {
    const error = new Error('未找到可用的播放设备');
    error.code = 'AUDIO_DEVICE_MISSING';
    error.detail = detail.slice(0, 600);
    return error;
  }
  const firstLine = detail
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('At line') && !line.startsWith('+'));
  const message = firstLine || fallback || '无法控制 Windows 声音输出';
  const error = new Error(message.length > 160 ? `${message.slice(0, 157)}...` : message);
  error.detail = detail.slice(0, 600);
  return error;
}

function runAudioPowerShell(action, mute = false) {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('本机声音控制目前只支持 Windows'));
  }

  const actionScript = action === 'get'
    ? '$muted = [MyClassAudioEndpoint]::GetMute(); Write-Output $muted'
    : `[MyClassAudioEndpoint]::SetMute(${mute ? '$true' : '$false'})`;
  const encodedCommand = Buffer.from(
    `${AUDIO_ENDPOINT_SCRIPT}\n${actionScript}\n`,
    'utf16le'
  ).toString('base64');

  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-OutputFormat',
        'Text',
        '-EncodedCommand',
        encodedCommand
      ],
      { windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(describeAudioFailure(stderr, error.message));
          return;
        }
        resolve(stdout.trim());
      }
    );
  });
}

function audioDeviceMissingResult(enabled) {
  return {
    ok: true,
    enabled,
    skipped: true,
    warning: '未找到可用的播放设备，已跳过静音本机声音（大屏声音不受影响）'
  };
}

async function setLocalAudioOutput(enabled) {
  if (process.platform !== 'win32') {
    throw new Error('本机声音控制目前只支持 Windows');
  }

  if (enabled) {
    if (!localAudioMutedByApp) {
      return { ok: true, enabled: true };
    }
    try {
      await runAudioPowerShell('set', localAudioPreviousMute ?? false);
    } catch (error) {
      // 设备已经不可用了，本来就没有声音需要恢复。
      if (error.code !== 'AUDIO_DEVICE_MISSING') {
        throw error;
      }
      localAudioMutedByApp = false;
      localAudioPreviousMute = null;
      clearAudioState();
      return audioDeviceMissingResult(true);
    }
    localAudioMutedByApp = false;
    localAudioPreviousMute = null;
    clearAudioState();
    return { ok: true, enabled: true };
  }

  try {
    if (!localAudioMutedByApp) {
      const currentMute = await runAudioPowerShell('get');
      localAudioPreviousMute = /^true$/i.test(currentMute);
    }
    await runAudioPowerShell('set', true);
  } catch (error) {
    if (error.code !== 'AUDIO_DEVICE_MISSING') {
      throw error;
    }
    localAudioMutedByApp = false;
    localAudioPreviousMute = null;
    clearAudioState();
    return audioDeviceMissingResult(false);
  }
  localAudioMutedByApp = true;
  saveAudioState();
  return { ok: true, enabled: false };
}

async function restoreInterruptedAudioState() {
  try {
    const state = JSON.parse(fs.readFileSync(getAudioStatePath(), 'utf8'));
    if (state?.mutedByApp && typeof state.previousMute === 'boolean') {
      await runAudioPowerShell('set', state.previousMute);
    }
    clearAudioState();
  } catch (error) {
    // 没有播放设备（0x80070490）时无需恢复，也不应打扰老师。
    if (error.code !== 'ENOENT' && error.code !== 'AUDIO_DEVICE_MISSING') {
      console.warn('[Audio] failed to restore previous mute state:', error.message);
    }
  }
}

function toWebSocketUrl(baseUrl, wsPath = '/myclass/ws') {
  const parsed = new URL(baseUrl);
  const protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${parsed.host}${wsPath.startsWith('/') ? wsPath : `/${wsPath}`}`;
}

async function fetchServerConfig(baseUrl) {
  const normalized = normalizeBaseUrl(baseUrl);
  const config = await requestJson(`${normalized}/api/config`);
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('服务器配置无效，请检查服务器地址');
  }
  return {
    baseUrl: normalized,
    config,
    wsUrl: toWebSocketUrl(normalized, config.wsPath || '/myclass/ws')
  };
}

function sendRenderer(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  // 用右键菜单“发送到 MyClass”冷启动时，文件参数在页面加载完之前就到了，
  // 先排队，等 did-finish-load 之后再统一投递，避免事件丢失。
  if (!rendererReady) {
    pendingRendererEvents.push([channel, payload]);
    return;
  }
  mainWindow.webContents.send(channel, payload);
}

function flushRendererEvents() {
  rendererReady = true;
  const queued = pendingRendererEvents.splice(0, pendingRendererEvents.length);
  for (const [channel, payload] of queued) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, payload);
    }
  }
}

// ---------- 账号 ----------
function getAuthStatePath() {
  return path.join(app.getPath('userData'), 'account.json');
}

function loadAuthState() {
  try {
    const saved = JSON.parse(fs.readFileSync(getAuthStatePath(), 'utf8'));
    authState = {
      token: typeof saved?.token === 'string' ? saved.token : '',
      username: typeof saved?.username === 'string' ? saved.username : '',
      role: saved?.role === 'admin' ? 'admin' : 'user',
      serverUrl: typeof saved?.serverUrl === 'string' && saved.serverUrl
        ? normalizeBaseUrl(saved.serverUrl)
        : ''
    };
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('[Account] failed to read saved account:', error.message);
    }
    authState = { token: '', username: '', role: 'user', serverUrl: '' };
  }
}

function saveAuthState() {
  try {
    const target = getAuthStatePath();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(authState), 'utf8');
  } catch (error) {
    console.warn('[Account] failed to save account:', error.message);
  }
}

function clearAuthState() {
  authState = { token: '', username: '', role: 'user', serverUrl: '' };
  try {
    fs.rmSync(getAuthStatePath(), { force: true });
  } catch (error) {
    console.warn('[Account] failed to clear account:', error.message);
  }
}

function publicAuthState() {
  return {
    loggedIn: Boolean(authState.token),
    username: authState.username,
    role: authState.role
  };
}

async function requestJson(url, options = {}) {
  // The deadline covers both headers and body: captive portals and broken
  // proxies can accept a connection without ever completing the response.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      ...options,
      signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal,
      headers: { Accept: 'application/json', ...(options.headers || {}) }
    });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch {
      if (response.ok) throw new Error('服务器返回了无效数据，请检查服务器地址或完成网络登录');
    }
    if (!response.ok) {
      const error = new Error(data?.error || `服务器返回 HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return data;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('服务器请求超时，请检查网络和服务器地址后重试');
    if (error instanceof TypeError) throw new Error('无法连接服务器，请检查网络、服务器地址和证书设置');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- 自动更新 ----------
// 版本号来自服务器 /api/config 的 windowsVersion（由 server/data/versions.json 维护），
// 只有当它比本地 app.getVersion() 大时才提示，避免把旧包当成新版本反复弹窗。
function versionNumbers(value) {
  return String(value || '')
    .trim()
    .replace(/^v/i, '')
    .split('-')[0]
    .split('.')
    .map((part) => {
      const number = Number.parseInt(part, 10);
      return Number.isFinite(number) ? number : 0;
    });
}

function isNewerVersion(latest, current) {
  const next = versionNumbers(latest);
  if (!next.length) return false;
  const now = versionNumbers(current);
  for (let i = 0; i < Math.max(next.length, now.length); i += 1) {
    const left = next[i] || 0;
    const right = now[i] || 0;
    if (left !== right) return left > right;
  }
  return false;
}

async function fetchWindowsRelease(baseUrl) {
  const { config } = await fetchServerConfig(baseUrl || rendererServerUrl);
  return {
    version: typeof config?.windowsVersion === 'string' ? config.windowsVersion.trim() : '',
    url: typeof config?.windowsUrl === 'string' ? config.windowsUrl.trim() : ''
  };
}

function showMessageBox(options) {
  return mainWindow && !mainWindow.isDestroyed()
    ? dialog.showMessageBox(mainWindow, options)
    : dialog.showMessageBox(options);
}

function showMessage(message, title = 'MyClass 投屏') {
  return showMessageBox({ type: 'info', buttons: ['知道了'], noLink: true, title, message });
}

function sendUpdateState(payload) {
  sendRenderer('update-state', payload);
  if (mainWindow && !mainWindow.isDestroyed()) {
    const percent = Number(payload?.percent);
    mainWindow.setProgressBar(payload?.stage === 'downloading' && Number.isFinite(percent)
      ? Math.max(0, Math.min(1, percent / 100))
      : -1);
  }
}

function downloadInstaller(url, target, onProgress) {
  return new Promise((resolve, reject) => {
    const transport = url.startsWith('https:') ? https : http;
    const request = transport.get(url, { headers: { 'User-Agent': `MyClass/${app.getVersion()}` } }, (response) => {
      const status = response.statusCode || 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        downloadInstaller(new URL(response.headers.location, url).toString(), target, onProgress)
          .then(resolve, reject);
        return;
      }
      if (status !== 200) {
        response.resume();
        reject(new Error(`下载安装包失败（HTTP ${status}）`));
        return;
      }
      const total = Number(response.headers['content-length'] || 0);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const file = fs.createWriteStream(target);
      let received = 0;
      let settled = false;
      const fail = (error) => {
        if (settled) return;
        settled = true;
        file.destroy();
        fs.rm(target, { force: true }, () => {});
        reject(error);
      };
      response.on('data', (chunk) => {
        received += chunk.length;
        if (total > 0) onProgress(Math.min(99, Math.round((received / total) * 100)));
      });
      response.on('error', fail);
      file.on('error', fail);
      file.on('finish', () => {
        if (settled) return;
        if (total > 0 && received < total) {
          fail(new Error('安装包下载不完整，请重试'));
          return;
        }
        settled = true;
        onProgress(100);
        resolve(target);
      });
      response.pipe(file);
    });
    request.setTimeout(UPDATE_DOWNLOAD_TIMEOUT_MS, () => {
      request.destroy(new Error('下载安装包超时，请检查网络后重试'));
    });
    request.on('error', reject);
  });
}

function launchInstaller(installerPath) {
  try {
    // NSIS 静默安装（/S）：安装程序沿用注册表里的原安装目录，装完直接启动新版本。
    const child = spawn(installerPath, ['/S'], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch (error) {
    console.warn('[Update] 无法启动安装程序:', error.message);
    sendUpdateState({ stage: 'error', message: '无法启动安装程序，请在网页版手动下载最新安装包' });
    return false;
  }
  updateDownloading = false;
  closeSignaling({ notify: false });
  // 给安装程序留出自解压时间，避免覆盖仍在使用的文件。走 app.quit() 而不是 app.exit()，
  // 保证 before-quit 里把被本程序静音的本机声音恢复到原状。
  setTimeout(() => {
    isQuitting = true;
    app.quit();
  }, 1200);
  return true;
}

async function installUpdate({ version, url }) {
  const target = path.join(app.getPath('temp'), `MyClass-Setup-${version}.exe`);
  updateDownloading = true;
  sendUpdateState({ stage: 'downloading', percent: 0, version });
  try {
    await downloadInstaller(url, target, (percent) => {
      sendUpdateState({ stage: 'downloading', percent, version });
    });
  } catch (error) {
    updateDownloading = false;
    sendUpdateState({ stage: 'error', message: error.message, version });
    await showMessage(`新版本下载失败：${error.message}`, '升级失败');
    return false;
  }
  updateDownloading = false;
  const confirm = await showMessageBox({
    type: 'question',
    buttons: ['立刻安装', '稍后'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
    title: '下载完成',
    message: `MyClass 投屏 ${version} 已下载完成`,
    detail: '点击「立刻安装」后程序会自动退出并安装新版本，投屏会短暂中断。'
  });
  if (confirm.response !== 0) {
    sendUpdateState({ stage: 'ready', percent: 100, version });
    return false;
  }
  return launchInstaller(target);
}

async function checkForUpdates({ manual = false } = {}) {
  const currentVersion = app.getVersion();
  if (updateDownloading) {
    return { ok: true, currentVersion, downloading: true, hasUpdate: false };
  }
  if (updateCheckInFlight) {
    return { ok: true, currentVersion, checking: true, hasUpdate: false };
  }
  updateCheckInFlight = true;
  try {
    const release = await fetchWindowsRelease();
    if (!release.version || !isNewerVersion(release.version, currentVersion)) {
      if (manual) await showMessage(`当前已是最新版本（v${currentVersion}）`, '检查更新');
      return { ok: true, currentVersion, latestVersion: release.version || currentVersion, hasUpdate: false };
    }
    if (!release.url) {
      if (manual) await showMessage('服务器没有提供安装包地址，请稍后再试', '检查更新');
      return { ok: true, currentVersion, latestVersion: release.version, hasUpdate: false };
    }
    if (!manual && updateSkippedVersion === release.version) {
      return { ok: true, currentVersion, latestVersion: release.version, hasUpdate: false, deferred: true };
    }
    // 上课投屏中不弹框打断，等投屏结束后（或 15 分钟后）再提示。
    if (!manual && signaling) {
      scheduleUpdateRetry(UPDATE_PROJECTING_RETRY_MS);
      return { ok: true, currentVersion, latestVersion: release.version, hasUpdate: true, deferred: true };
    }
    const confirm = await showMessageBox({
      type: 'info',
      buttons: ['立即升级', '稍后'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      title: '发现新版本',
      message: `MyClass 投屏 ${release.version} 已发布（当前 v${currentVersion}）`,
      detail: '升级会下载约 80MB 的安装包，下载完成后自动退出并安装，投屏会短暂中断。'
    });
    if (confirm.response !== 0) {
      updateSkippedVersion = release.version;
      return { ok: true, currentVersion, latestVersion: release.version, hasUpdate: true, deferred: true };
    }
    await installUpdate({ version: release.version, url: release.url });
    return { ok: true, currentVersion, latestVersion: release.version, hasUpdate: true, installing: true };
  } catch (error) {
    console.warn('[Update] 检查更新失败:', error.message);
    if (manual) await showMessage(`检查更新失败：${error.message}`, '检查更新');
    return { ok: false, error: error.message, currentVersion };
  } finally {
    updateCheckInFlight = false;
  }
}

function scheduleUpdateRetry(delay) {
  if (updateRetryTimer) clearTimeout(updateRetryTimer);
  updateRetryTimer = setTimeout(() => {
    updateRetryTimer = null;
    checkForUpdates().catch((error) => console.warn('[Update] 延后检查失败:', error.message));
  }, delay);
  updateRetryTimer.unref?.();
}

function scheduleUpdateChecks() {
  if (updateTimer) clearInterval(updateTimer);
  const firstCheck = setTimeout(() => {
    checkForUpdates().catch((error) => console.warn('[Update] 启动检查失败:', error.message));
  }, UPDATE_CHECK_DELAY_MS);
  firstCheck.unref?.();
  updateTimer = setInterval(() => {
    checkForUpdates().catch((error) => console.warn('[Update] 定时检查失败:', error.message));
  }, UPDATE_CHECK_INTERVAL_MS);
  updateTimer.unref?.();
}

async function submitCredentials(pathName, { username, password, baseUrl }) {
  const accountName = String(username || '').trim();
  if (!accountName) {
    throw new Error('请输入用户名');
  }
  if (!password) {
    throw new Error('请输入密码');
  }
  const server = normalizeBaseUrl(baseUrl || rendererServerUrl);
  const data = await requestJson(`${server}/api/auth/${pathName}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: accountName, password })
  });
  if (!data?.token) {
    throw new Error('服务器没有返回登录令牌');
  }
  authState = {
    token: data.token,
    username: data.username || accountName,
    role: data.role === 'admin' ? 'admin' : 'user',
    serverUrl: server
  };
  saveAuthState();
  return publicAuthState();
}

function loginAccount(credentials) {
  return submitCredentials('login', credentials || {});
}

function registerAccount(credentials) {
  return submitCredentials('register', credentials || {});
}

function logoutAccount() {
  clearAuthState();
  closeAdminWindow();
  return publicAuthState();
}

// ---------- 课件上传 ----------
function uploadCourseware({ filePath, token, serverUrl, onProgress }) {
  const stat = fs.statSync(filePath);
  const fileName = path.basename(filePath);
  const boundary = `----MyClassWindows${crypto.randomBytes(10).toString('hex')}`;
  // 中文名走 displayNameBase64；multipart 里的 filename 只保留 ASCII，
  // 防止服务端按 latin1 解出乱码文件名。
  const asciiName = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'courseware';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="displayNameBase64"\r\n\r\n`
    + `${Buffer.from(fileName, 'utf8').toString('base64')}\r\n`
    + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${asciiName}"\r\n`
    + 'Content-Type: application/octet-stream\r\n\r\n',
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const contentLength = head.length + stat.size + tail.length;
  const target = new URL(`${normalizeBaseUrl(serverUrl)}/api/courseware`);
  const transport = target.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    const request = transport.request(target, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': contentLength,
        Accept: 'application/json',
        'X-Upload-Id': crypto.randomUUID()
      }
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = null;
        }
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(data || {});
          return;
        }
        const error = new Error(data?.error || `上传失败（HTTP ${response.statusCode}）`);
        error.status = response.statusCode;
        reject(error);
      });
    });
    request.setTimeout(UPLOAD_TIMEOUT_MS, () => {
      request.destroy(new Error('上传超时，请检查网络后重试'));
    });
    request.on('error', reject);
    request.write(head);

    const stream = fs.createReadStream(filePath);
    let sent = head.length;
    let lastReportAt = 0;
    stream.on('data', (chunk) => {
      sent += chunk.length;
      const now = Date.now();
      if (now - lastReportAt >= 300) {
        lastReportAt = now;
        // 进度只到 99%，剩下 1% 留给服务端转换课件。
        onProgress?.(Math.min(99, Math.round((sent / contentLength) * 100)));
      }
    });
    stream.on('error', (error) => {
      stream.destroy();
      request.destroy(error);
    });
    stream.on('end', () => {
      onProgress?.(100);
      request.end(tail);
    });
    stream.pipe(request, { end: false });
  });
}

function describeSendFile(filePath) {
  try {
    return { name: path.basename(filePath), path: filePath, size: fs.statSync(filePath).size };
  } catch {
    return { name: path.basename(filePath), path: filePath, size: 0 };
  }
}

async function uploadPendingSendFiles() {
  if (pendingSendPaths.length === 0) {
    return { uploaded: 0, total: 0 };
  }
  if (!authState.token) {
    sendRenderer('send-files-need-login', {
      files: pendingSendPaths.map(describeSendFile),
      message: `登录后即可把 ${pendingSendPaths.length} 个文件发送到 MyClass 课件库`
    });
    return { uploaded: 0, total: pendingSendPaths.length, needsLogin: true };
  }
  // 连续右键发送多个文件时排队处理，避免两次上传并行。
  if (uploadRunning) {
    return { uploaded: 0, total: pendingSendPaths.length, queued: true };
  }

  uploadRunning = true;
  const total = pendingSendPaths.length;
  let uploaded = 0;
  let processed = 0;
  try {
    while (pendingSendPaths.length > 0) {
      const filePath = pendingSendPaths[0];
      const name = path.basename(filePath);
      const progress = { name, index: processed + 1, total };
      sendRenderer('upload-state', { ...progress, phase: 'start', percent: 0 });
      try {
        const result = await uploadCourseware({
          filePath,
          token: authState.token,
          serverUrl: authState.serverUrl,
          onProgress: (percent) => sendRenderer('upload-state', { ...progress, phase: 'progress', percent })
        });
        pendingSendPaths.shift();
        processed += 1;
        uploaded += 1;
        sendRenderer('upload-state', {
          ...progress,
          phase: 'done',
          percent: 100,
          title: result?.title || name
        });
      } catch (error) {
        if (error.status === 401) {
          // 令牌失效：保留队列，重新登录后继续上传。
          clearAuthState();
          sendRenderer('upload-state', { ...progress, phase: 'error', message: '登录已过期' });
          sendRenderer('auth-expired', { message: '登录已过期，请重新登录后再发送课件' });
          return { uploaded, total, needsLogin: true };
        }
        pendingSendPaths.shift();
        processed += 1;
        sendRenderer('upload-state', { ...progress, phase: 'error', message: error.message });
      }
    }
  } finally {
    uploadRunning = false;
  }

  sendRenderer('upload-state', { phase: 'all-done', uploaded, total });
  if (tray) {
    tray.setToolTip(`MyClass 投屏 - 已发送 ${uploaded} 个课件`);
  }
  return { uploaded, total };
}

// 客户端里的“上传课件”按钮：走系统文件选择框，之后与右键“发送到 MyClass”
// 完全同一条上传通道（未登录时先排队，登录后自动续传）。
async function pickCoursewareFiles() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { canceled: true, total: 0 };
  }
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: '上传课件到 MyClass',
    buttonLabel: '上传',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '课件文件', extensions: SEND_TO_EXTENSIONS.map((ext) => ext.slice(1)) },
      { name: '所有文件', extensions: ['*'] }
    ]
  });
  if (canceled || !Array.isArray(filePaths) || filePaths.length === 0) {
    return { canceled: true, total: 0 };
  }
  handleSendRequest(filePaths);
  return { canceled: false, total: filePaths.length };
}

function extractSendPaths(argv) {
  const args = Array.isArray(argv) ? argv.slice(1) : [];
  const flagIndex = args.findIndex((arg) => arg === '--send' || arg === '--send-files');
  if (flagIndex === -1) {
    return [];
  }
  return args.slice(flagIndex + 1).filter((arg) => arg && !arg.startsWith('--'));
}

function handleSendRequest(paths) {
  const unique = [...new Set(paths.filter(Boolean))];
  if (unique.length === 0) {
    showMainWindow();
    return;
  }
  const supported = [];
  const rejected = [];
  for (const filePath of unique) {
    const ext = path.extname(filePath).toLowerCase();
    if (SUPPORTED_COURSEWARE_EXTENSIONS.has(ext) && fs.existsSync(filePath)) {
      supported.push(filePath);
    } else {
      rejected.push(path.basename(filePath));
    }
  }

  showMainWindow();

  if (rejected.length > 0) {
    sendRenderer('send-files-rejected', {
      names: rejected,
      message: `暂不支持发送：${rejected.join('、')}`
    });
  }
  if (supported.length === 0) {
    return;
  }

  // 连续右键发送时排队，不覆盖上一批还没上传完的文件。
  pendingSendPaths = [...new Set([...pendingSendPaths, ...supported])];
  const serverChanged = authState.token
    && normalizeBaseUrl(authState.serverUrl) !== normalizeBaseUrl(rendererServerUrl);
  if (!authState.token || serverChanged) {
    sendRenderer('send-files-need-login', {
      files: pendingSendPaths.map(describeSendFile),
      message: serverChanged
        ? '服务器地址已修改，请重新登录后再发送课件'
        : `登录后即可把 ${pendingSendPaths.length} 个文件发送到 MyClass 课件库`
    });
    return;
  }
  uploadPendingSendFiles().catch((error) => {
    sendRenderer('upload-state', { phase: 'error', name: '', message: error.message });
  });
}

// ---------- 资源管理器右键菜单 ----------
function sendToMenuCommandLine() {
  return app.isPackaged
    ? `"${process.execPath}" --send "%1"`
    : `"${process.execPath}" "${path.join(__dirname, 'main.js')}" --send "%1"`;
}

function runReg(args, { quiet = false } = {}) {
  return new Promise((resolve) => {
    execFile('reg.exe', args, { windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        // 查询时“键不存在”是正常情况（首次运行还没有菜单项）。
        if (!quiet) {
          console.warn('[Shell] reg 写入失败:', args[0], (stderr || error.message || '').trim());
        }
        resolve('');
        return;
      }
      resolve(String(stdout || ''));
    });
  });
}

function regFileEscape(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

// 用 .reg 文件 + reg import 写入：命令行里的 " 在 reg.exe 自己的参数解析中会
// 被吃掉，导致 command 值写不进去（右键菜单点了没反应）。
async function importSendToMenuRegistry(command, icon) {
  const lines = ['Windows Registry Editor Version 5.00', ''];
  for (const ext of SEND_TO_EXTENSIONS) {
    const key = `HKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations\\${ext}\\shell\\${SEND_TO_MENU_KEY}`;
    lines.push(`[${key}]`);
    lines.push(`"MUIVerb"="${regFileEscape(SEND_TO_MENU_LABEL)}"`);
    lines.push(`"Icon"="${regFileEscape(icon)}"`);
    lines.push('');
    lines.push(`[${key}\\command]`);
    lines.push(`@="${regFileEscape(command)}"`);
    lines.push('');
  }
  const regFile = path.join(app.getPath('temp'), `myclass-sendto-${process.pid}.reg`);
  // .reg 必须是带 BOM 的 UTF-16LE，否则 reg.exe 会按 ANSI 解析出乱码标题。
  fs.writeFileSync(regFile, Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(lines.join('\r\n'), 'utf16le')
  ]));
  try {
    return await runReg(['import', regFile]);
  } finally {
    fs.rmSync(regFile, { force: true });
  }
}

function querySendToMenuCommand(ext) {
  return runReg([
    'query',
    `HKCU\\Software\\Classes\\SystemFileAssociations\\${ext}\\shell\\${SEND_TO_MENU_KEY}\\command`,
    '/ve'
  ], { quiet: true });
}

// 注册 HKCU 下的 SystemFileAssociations 动词：Windows 10 和 Windows 11 的
// “显示更多选项”里都会出现“发送到 MyClass”，且不需要管理员权限。
// 每次启动都整体重写并逐个校验：早先只抽查 .pdf 就整体跳过，结果 .doc/.docx
// 这类被 WPS、钉钉等同区域注册表项影响的扩展名掉队后再也补不回来。
async function registerSendToMenu() {
  if (process.platform !== 'win32') {
    return;
  }
  const command = sendToMenuCommandLine();
  const imported = await importSendToMenuRegistry(command, process.execPath);
  if (!imported) {
    console.warn('[Shell] 写入右键菜单失败，请在资源管理器中手动确认');
    return;
  }

  const missing = (await Promise.all(SEND_TO_EXTENSIONS.map(async (ext) => {
    const value = await querySendToMenuCommand(ext);
    return value.includes(command) ? null : ext;
  }))).filter(Boolean);
  if (missing.length > 0) {
    console.warn('[Shell] 右键菜单写入后校验失败，缺失：', missing.join(' '));
    return;
  }
  console.log('[Shell] 已注册文件右键菜单：', SEND_TO_MENU_LABEL, SEND_TO_EXTENSIONS.join(' '));
}

// ---------- 后台管理窗口 ----------
function closeAdminWindow() {
  if (adminWindow && !adminWindow.isDestroyed()) {
    adminWindow.close();
  }
  adminWindow = null;
}

function openAdminConsole() {
  if (!authState.token) {
    throw new Error('请先登录 MyClass 账号');
  }
  const target = `${normalizeBaseUrl(authState.serverUrl)}/admin.html?from=windows`;
  if (adminWindow && !adminWindow.isDestroyed()) {
    adminWindow.loadURL(target);
    adminWindow.show();
    adminWindow.focus();
    return { ok: true };
  }

  adminWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'MyClass 后台管理',
    icon: APP_ICON_PATH,
    autoHideMenuBar: true,
    backgroundColor: '#f5f5f7',
    webPreferences: {
      preload: path.join(__dirname, 'admin-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  adminWindow.setMenuBarVisibility(false);
  adminWindow.loadURL(target);
  // 后台里的外链（字体下载说明、帮助文档等）交给系统浏览器。
  adminWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });
  adminWindow.on('closed', () => {
    adminWindow = null;
  });
  return { ok: true };
}

async function restoreLocalAudioOutput() {
  if (!localAudioMutedByApp || typeof localAudioPreviousMute !== 'boolean') {
    return;
  }
  try {
    await runAudioPowerShell('set', localAudioPreviousMute);
  } catch (error) {
    // 播放设备已不存在（拔掉 HDMI、切到无音频的远程会话等）时没有声音要恢复，
    // 不能因此阻断停止投屏或退出程序。
    if (error.code !== 'AUDIO_DEVICE_MISSING') {
      throw error;
    }
  }
  localAudioMutedByApp = false;
  localAudioPreviousMute = null;
  clearAudioState();
}

function sendSignalingMessage(payload) {
  if (!signaling || !signaling.socket || signaling.socket.readyState !== WebSocket.OPEN) {
    return false;
  }
  signaling.socket.send(JSON.stringify(payload));
  return true;
}

function stopSignalingKeepAlive(connection) {
  if (connection?.pingTimer) {
    clearInterval(connection.pingTimer);
    connection.pingTimer = null;
  }
}

function closeSignaling({ notify = true } = {}) {
  if (!signaling) {
    return;
  }
  const current = signaling;
  current.manualClose = true;
  stopSignalingKeepAlive(current);
  if (current.reconnectTimer) {
    clearTimeout(current.reconnectTimer);
    current.reconnectTimer = null;
  }
  if (current.socket) {
    current.socket.close(1000, 'client closed');
  }
  signaling = null;
  if (notify) {
    sendRenderer('signaling-state', { state: 'closed' });
  }
}

function scheduleReconnect(connection) {
  if (connection.manualClose || signaling !== connection || connection.reconnectTimer) {
    return;
  }
  const delay = Math.min(10000, 1000 * Math.max(1, connection.attempts));
  connection.reconnectTimer = setTimeout(() => {
    connection.reconnectTimer = null;
    if (connection.manualClose || signaling !== connection) {
      return;
    }
    openSignalingSocket(connection);
  }, delay);
}

function openSignalingSocket(connection) {
  if (connection.manualClose || signaling !== connection) {
    return;
  }
  if (connection.socket) {
    connection.socket.removeAllListeners();
    connection.socket = null;
  }

  sendRenderer('signaling-state', { state: 'connecting' });
  const socket = new WebSocket(connection.wsUrl, {
    handshakeTimeout: 10000,
    perMessageDeflate: false
  });
  connection.socket = socket;

  socket.on('open', () => {
    if (signaling !== connection) {
      socket.close();
      return;
    }
    connection.attempts = 0;
    connection.lastMessageAt = Date.now();
    connection.wasReconnect = connection.everOpened === true;
    connection.everOpened = true;
    startSignalingKeepAlive(connection, socket);
    sendRenderer('signaling-state', { state: 'connected', reconnected: connection.wasReconnect });
    sendSignalingMessage({ type: 'teacher.join', code: connection.code });
  });

  socket.on('message', (rawMessage) => {
    connection.lastMessageAt = Date.now();
    let message;
    try {
      message = JSON.parse(rawMessage.toString());
    } catch {
      return;
    }

    sendRenderer('signaling-message', message);
    if (message.type === 'teacher.kicked' || message.type === 'room.expired' || message.type === 'viewer.disconnected') {
      connection.manualClose = true;
    }
  });

  socket.on('error', (error) => {
    sendRenderer('signaling-error', { message: error.message || '信令连接失败' });
  });

  socket.on('close', () => {
    stopSignalingKeepAlive(connection);
    if (signaling !== connection) {
      return;
    }
    connection.socket = null;
    sendRenderer('signaling-state', { state: 'closed' });
    if (!connection.manualClose) {
      connection.attempts += 1;
      scheduleReconnect(connection);
    }
  });
}

function startSignalingKeepAlive(connection, socket) {
  stopSignalingKeepAlive(connection);
  connection.pingTimer = setInterval(() => {
    if (signaling !== connection || connection.socket !== socket || socket.readyState !== WebSocket.OPEN) {
      stopSignalingKeepAlive(connection);
      return;
    }
    if (Date.now() - (connection.lastMessageAt || 0) > SIGNALING_STALE_MS) {
      // 服务端长时间无响应：直接 terminate，让 'close' 走自动重连。
      console.warn('[Signaling] no response for', SIGNALING_STALE_MS, 'ms, forcing reconnect');
      stopSignalingKeepAlive(connection);
      socket.terminate();
      return;
    }
    try {
      socket.send(JSON.stringify({ type: 'client.ping', at: Date.now() }));
    } catch {
      // 'close' 事件会跟进处理
    }
  }, SIGNALING_PING_INTERVAL_MS);
}

async function connectSignaling({ baseUrl, code }) {
  closeSignaling({ notify: false });
  const server = await fetchServerConfig(baseUrl);
  signaling = {
    ...server,
    code: String(code),
    socket: null,
    attempts: 0,
    reconnectTimer: null,
    manualClose: false
  };
  openSignalingSocket(signaling);
  return server;
}

function getCaptureSourceType(source) {
  return String(source.id || '').startsWith('window:') ? 'window' : 'screen';
}

function parseWindowHandle(sourceId) {
  const match = /^window:(\d+)/.exec(String(sourceId || ''));
  return match ? Number.parseInt(match[1], 10) : null;
}

function normalizeProcessName(name) {
  return String(name || '').toLowerCase().replace(/\.exe$/, '');
}

function isPresentationProcess(win) {
  const name = normalizeProcessName(win?.processName);
    if (name === 'powerpnt' || name === 'pptview' || name === 'wpppresentation' || name.startsWith('wpp')) {
    return true;
  }
  if (name.startsWith('wps')) {
    const title = String(win?.title || '');
    return /WPS\s*演示|演示文稿|\.pptx?|\.dps/i.test(title);
  }
  return false;
}

function isPresentationShowWindow(win) {
  if (!win || !win.visible) {
    return false;
  }
  const className = String(win.className || '').toLowerCase();
  const title = String(win.title || '');
  // Microsoft PowerPoint runs the slide show in a top-level window with the
  // "screenClass" window class; WPS Presentation (wpp.exe) can be recognised by
  // the slide-show title below even though its window class is not public.
  if (className === 'screenclass') {
    return true;
  }
  if (/幻灯片放映|slide show|全屏放映|演示放映|演讲者视图/i.test(title)) {
    return true;
  }
  if (/^WPS\s*演示\s*[-–]\s*\[/i.test(title)) return true;
  return false;
}

function isFullscreenWindow(win) {
  if (!win || !win.width || !win.height) {
    return false;
  }
  const displays = screen.getAllDisplays();
  return displays.some((display) => {
    const scale = display.scaleFactor || 1;
    const bounds = display.bounds;
    const physical = {
      x: Math.round(bounds.x * scale),
      y: Math.round(bounds.y * scale),
      width: Math.round(bounds.width * scale),
      height: Math.round(bounds.height * scale)
    };
    const dipMatch = Math.abs(win.x - bounds.x) <= 24
      && Math.abs(win.y - bounds.y) <= 24
      && Math.abs(win.width - bounds.width) <= 24
      && Math.abs(win.height - bounds.height) <= 24;
    const physicalMatch = Math.abs(win.x - physical.x) <= 24
      && Math.abs(win.y - physical.y) <= 24
      && Math.abs(win.width - physical.width) <= 24
      && Math.abs(win.height - physical.height) <= 24;
      const workArea = display.workArea || bounds;
      const workAreaMatch = Math.abs(win.x - workArea.x) <= 24
        && Math.abs(win.y - workArea.y) <= 24
        && Math.abs(win.width - workArea.width) <= 24
        && Math.abs(win.height - workArea.height) <= 24;
    return dipMatch || physicalMatch || workAreaMatch;
  });
}

function getWindowEnumeratorAssemblyPath() {
  const assemblyPath = path.join(app.getPath('userData'), 'myclass-window-enumerator-v1.dll');
  fs.mkdirSync(path.dirname(assemblyPath), { recursive: true });
  return assemblyPath;
}

function extractWindowEnumeratorCSharp() {
  // The C# source is stored as a PowerShell Add-Type here-string so it can be
  // compiled once and cached as a DLL. Strip the PowerShell wrapper to reuse it.
  return WINDOW_ENUMERATOR_SCRIPT
    .replace(/^\s*\$ErrorActionPreference\s*=\s*'Stop'\s*\r?\n/, '')
    .replace(/^\s*Add-Type -TypeDefinition @'\s*\r?\n/, '')
    .replace(/\r?\n'@\s*$/, '');
}

function buildWindowEnumeratorCommand() {
  const assemblyPath = getWindowEnumeratorAssemblyPath();
  const escapedAssemblyPath = assemblyPath.replace(/'/g, "''");
  const csharpSource = extractWindowEnumeratorCSharp();
  return `$ErrorActionPreference = 'Stop'
$assemblyPath = '${escapedAssemblyPath}'

$compiled = $false
if (-not (Test-Path $assemblyPath)) {

$source = @'
${csharpSource}
'@
  Add-Type -TypeDefinition $source -OutputAssembly $assemblyPath

  $compiled = $true
}
if (-not $compiled) {
  Add-Type -Path $assemblyPath
}
[Console]::Out.Write([MyClassWindowEnumerator]::EnumerateJson())`;
}



function runWindowEnumerator() {
  if (process.platform !== 'win32') {
    return Promise.resolve([]);
  }
  const encodedCommand = Buffer.from(
    buildWindowEnumeratorCommand(),
    'utf16le'
  ).toString('base64');
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encodedCommand
      ],
      { windowsHide: true, timeout: 20000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error((stderr || error.message || '无法枚举 Windows 窗口').trim()));
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          resolve(Array.isArray(parsed) ? parsed : []);
        } catch {
          reject(new Error('窗口枚举结果解析失败'));
        }
      }
    );
  });
}

function getWindowRectAssemblyPath() {
  const assemblyPath = path.join(app.getPath('userData'), 'myclass-window-rect-v1.dll');
  fs.mkdirSync(path.dirname(assemblyPath), { recursive: true });
  return assemblyPath;
}

function extractWindowRectCSharp() {
  // Same PowerShell-wrapper stripping as the window enumerator above.
  return WINDOW_RECT_SCRIPT
    .replace(/^\s*\$ErrorActionPreference\s*=\s*'Stop'\s*\r?\n/, '')
    .replace(/^\s*Add-Type -TypeDefinition @'\s*\r?\n/, '')
    .replace(/\r?\n'@\s*$/, '');
}

function buildWindowRectCommand(hwnd) {
  const assemblyPath = getWindowRectAssemblyPath();
  const escapedAssemblyPath = assemblyPath.replace(/'/g, "''");
  const csharpSource = extractWindowRectCSharp();
  return `$ErrorActionPreference = 'Stop'
$assemblyPath = '${escapedAssemblyPath}'

$compiled = $false
if (-not (Test-Path $assemblyPath)) {

$source = @'
${csharpSource}
'@
  Add-Type -TypeDefinition $source -OutputAssembly $assemblyPath

  $compiled = $true
}
if (-not $compiled) {
  Add-Type -Path $assemblyPath
}
[Console]::Out.Write([MyClassWindowRect]::GetRectJson([IntPtr]${hwnd}))`;
}

function runWindowRectQuery(hwnd) {
  if (process.platform !== 'win32' || !hwnd) {
    return Promise.resolve(null);
  }
  const encodedCommand = Buffer.from(
    buildWindowRectCommand(hwnd),
    'utf16le'
  ).toString('base64');
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encodedCommand
      ],
      { windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        try {
          resolve(JSON.parse(stdout.trim()));
        } catch {
          resolve(null);
        }
      }
    );
  });
}

async function findFollowWindowSource() {
  if (process.platform !== 'win32' || selectedSourceType !== 'window' || !selectedSourceId) {
    return null;
  }
  const selectedHwnd = parseWindowHandle(selectedSourceId);
  if (!selectedHwnd) {
    return null;
  if (knownNonPresentationSourceId === selectedSourceId) {
    return null;
  }

  }

  if (knownNonPresentationSourceId === selectedSourceId) {
    return null;
  }

  let windows;
  try {
    windows = await runWindowEnumerator();
  } catch (error) {
    console.warn('[FollowWindow] failed to enumerate windows:', error.message);
    return null;
  }

  const selectedWindow = windows.find((win) => win.hwnd === selectedHwnd);
  if (!selectedWindow || !isPresentationProcess(selectedWindow)) {
      knownNonPresentationSourceId = selectedSourceId;
    return null;
  }

  const selectedProcess = normalizeProcessName(selectedWindow.processName);

  const candidates = windows
    .filter((win) => win.hwnd !== selectedHwnd
        && win.hwnd !== lastAutoSwitchFromId
      && win.visible
      
        && !win.iconic
      && (selectedProcess.startsWith('wps') || selectedProcess.startsWith('wpp')
        ? (normalizeProcessName(win.processName).startsWith('wps') || normalizeProcessName(win.processName).startsWith('wpp'))
        : normalizeProcessName(win.processName) === selectedProcess)
      && (isPresentationShowWindow(win) || isFullscreenWindow(win)))
    .sort((a, b) => (b.width * b.height) - (a.width * a.height));

  const candidate = candidates[0];
  if (!candidate) {
    return null;
  }

  try {
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 1, height: 1 },
      fetchWindowIcons: false
    });
    const source = sources.find((item) => parseWindowHandle(item.id) === candidate.hwnd);
    if (!source) {
      return null;
    }
      lastAutoSwitchFromId = selectedHwnd;
    return { id: source.id, type: 'window', name: source.name };
  } catch (error) {
    console.warn('[FollowWindow] failed to list capture sources:', error.message);
    return null;
  }
}



async function listCaptureSources() {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 240, height: 135 },
    fetchWindowIcons: true
  });
  const mappedSources = sources
    .filter((source) => source.name?.trim())
    .map((source) => ({
      id: source.id,
      type: getCaptureSourceType(source),
      name: source.name.trim(),
      displayId: source.display_id || null,
      thumbnail: source.thumbnail.toDataURL()
    }));
  if (!selectedSourceId || !mappedSources.some((source) => source.id === selectedSourceId)) {
    const defaultSource = mappedSources.find((source) => source.type === 'screen') || mappedSources[0];
    selectedSourceId = defaultSource?.id || null;
    selectedSourceType = defaultSource?.type || null;
  } else {
    selectedSourceType = mappedSources.find((source) => source.id === selectedSourceId)?.type || null;
  }
  return {
    sources: mappedSources,
    selectedId: selectedSourceId,
    selectedType: selectedSourceType
  };
}

async function isCaptureSourceAvailable(sourceId) {
  if (!sourceId) {
    return false;
  }
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 1, height: 1 },
    fetchWindowIcons: false
  });
  return sources.some((source) => source.id === sourceId);
}

function installDisplayMediaHandler() {
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 160, height: 90 },
      fetchWindowIcons: true
    }).then((sources) => {
      // A removed monitor/closed window must never silently become a different
      // capture source (especially the whole desktop).
      const source = sources.find((item) => item.id === selectedSourceId);
      if (!source) {
        callback({});
        return;
      }
      const selection = { video: source };
      // Electron's Windows loopback source carries the computer's output audio.
      if (process.platform === 'win32' && request.audioRequested) {
        selection.audio = 'loopback';
      }
      callback(selection);
    }).catch(() => callback({}));
  });
}

// Native cursor halo follows WH_MOUSE_LL events; only window capture needs IPC.
function destroyCursorHighlightWindow() {
  if (cursorHighlightTimer) clearInterval(cursorHighlightTimer);
  cursorHighlightTimer = null;
  desktopTools?.setCursor(false).catch(error => console.warn('[Cursor]', error.message));
}

// Only window capture needs a region for compositing; screen capture includes
// the native halo. Convert physical HWND bounds using Electron's monitor map.
async function getCaptureRegionDIP() {
  if (selectedSourceType === 'window') {
    const openingSource = selectedSourceId;
    const hwnd = parseWindowHandle(selectedSourceId);
    if (!hwnd) {
      selectedWindowRectCache = null;
      return null;
    }
    const now = Date.now();
    if (!windowRectQueryInFlight && (!selectedWindowRectCache || now - lastWindowRectQueryAt > 1000)) {
      windowRectQueryInFlight = true;
      lastWindowRectQueryAt = now;
      try {
        const rect = await runWindowRectQuery(hwnd);
        if (selectedSourceId !== openingSource) return null;
        if (rect && rect.ok && rect.width > 0 && rect.height > 0) {
          selectedWindowRectCache = screen.screenToDipRect(null, {
            x: rect.x, y: rect.y, width: rect.width, height: rect.height
          });
        }
      } catch {
        // Keep the previous cache; the next tick retries after the throttle.
      } finally {
        windowRectQueryInFlight = false;
      }
    }
    return selectedWindowRectCache;
  }
  return null;
}

// Pushes the cursor point plus the capture region to the main window so the
// renderer can composite the emphasis ring into the video frames (window
// capture does not include the desktop overlay the ring is drawn in).
function sendCursorScene() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  getCaptureRegionDIP()
    .then((region) => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return;
      }
      if (!region) { mainWindow.webContents.send('cursor-scene', { inside: false }); return; }
      const cursor = screen.getCursorScreenPoint();
      const inside = cursor.x >= region.x && cursor.x <= region.x + region.width
        && cursor.y >= region.y && cursor.y <= region.y + region.height;
      mainWindow.webContents.send('cursor-scene', {
        cursor: { x: cursor.x, y: cursor.y },
        region: { x: region.x, y: region.y, width: region.width, height: region.height },
        inside
      });
    })
    .catch(() => {});
}

async function setCursorHighlight(enabled) {
  if (!enabled) { destroyCursorHighlightWindow(); return; }
  await desktopTools.setCursor(true);
  if (!cursorHighlightTimer) cursorHighlightTimer = setInterval(() => {
    if (selectedSourceType === 'window') sendCursorScene();
  }, 8);
}

async function screenForAnnotations() {
  let display;
  if (selectedSourceType === 'window') {
    const hwnd = parseWindowHandle(selectedSourceId);
    const rect = hwnd ? await runWindowRectQuery(hwnd) : null;
    if (!rect?.ok) throw new Error('找不到投屏窗口所在的显示器，请先选择整个显示器');
    display = screen.getDisplayMatching(screen.screenToDipRect(null, { x: rect.x, y: rect.y, width: rect.width, height: rect.height }));
  } else {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
    const selected = sources.find(source => source.id === selectedSourceId);
    display = screen.getAllDisplays().find(item => String(item.id) === selected?.display_id)
      || screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  }
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
  const source = sources.find(item => item.display_id === String(display.id));
  if (!source) throw new Error('无法采集标注所在的显示器');
  return { id: source.id, type: 'screen', name: source.name };
}

function createTrayIcon() {
  return nativeImage.createFromPath(APP_ICON_PATH);
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  keepWindowOnScreen();
  mainWindow.show();
  mainWindow.focus();
}

// All values are DIP, including workArea on mixed-DPI monitors. Re-evaluate
// minimum sizes too: a 540-DIP minimum cannot fit a 480-DIP work area.
function keepWindowOnScreen() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const bounds = mainWindow.getBounds();
  const { workArea } = screen.getDisplayMatching(bounds);
  mainWindow.setMinimumSize(Math.min(340, workArea.width), Math.min(MIN_WINDOW_HEIGHT, workArea.height));
  if (mainWindow.isMaximized() || mainWindow.isFullScreen()) return;
  const width = Math.min(bounds.width, workArea.width);
  const height = Math.min(bounds.height, workArea.height);
  const x = Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - width));
  const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height));
  if (x !== bounds.x || y !== bounds.y || width !== bounds.width || height !== bounds.height) {
    mainWindow.setBounds({ x, y, width, height });
  }
}

// 窗口高度跟随页面内容（渲染进程用 ResizeObserver 上报 .app-shell 高度）：
// 主界面内容约 700 高，固定 620 的窗口会让“开始投屏”以下要滚动才看得到。
// 上限取屏幕工作区，避免高 DPI 笔记本上窗口超出屏幕。
function fitWindowToContentHeight(requestedHeight) {
  keepWindowOnScreen();
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMaximized() || mainWindow.isFullScreen()) {
    return;
  }
  const height = Math.round(Number(requestedHeight) || 0);
  if (height <= 0) {
    return;
  }
  const bounds = mainWindow.getBounds();
  const [contentWidth, contentHeight] = mainWindow.getContentSize();
  const frameHeight = Math.max(bounds.height - contentHeight, 0);
  const { workArea } = screen.getDisplayMatching(bounds);
  const maxContent = Math.max(1, workArea.height - frameHeight);
  const target = Math.min(Math.max(height, MIN_CONTENT_HEIGHT), maxContent);
  // 4px 阈值避免内容轻微变化时窗口反复抖动。
  if (Math.abs(target - contentHeight) <= 4) {
    return;
  }
  mainWindow.setContentSize(contentWidth, target);
  const next = mainWindow.getBounds();
  const overflow = next.y + next.height - (workArea.y + workArea.height);
  if (overflow > 0) {
    mainWindow.setBounds({ y: Math.max(workArea.y, next.y - overflow) });
  }
}

function openSourceSwitcher() {
  showMainWindow();
  sendRenderer('tray-switch-source');
}

function createTray() {
  tray = new Tray(createTrayIcon());
  tray.setToolTip('MyClass 投屏');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '切换投屏窗口', click: openSourceSwitcher },
    { label: '屏幕标注 (Ctrl+Alt+G)', click: () => sendRenderer('toggle-screen-ink') },
    { label: '结束屏幕标注', click: () => desktopTools.setInk(false).catch(error => sendRenderer('desktop-tool-error', error.message)) },
    { label: '强调鼠标位置', click: () => sendRenderer('toggle-cursor-highlight') },
    { type: 'separator' },
    {
      label: '断开投屏',
      click: () => sendRenderer('tray-stop')
    },
    { label: '退出', click: () => { isQuitting = true; app.quit(); } }
  ]));
  tray.on('click', openSourceSwitcher);
}

function createWindow() {
  // 默认高度按主界面内容（约 700 CSS 像素）+ 标题栏留出，窗口仍可手动调整。
  const { workArea } = screen.getPrimaryDisplay();
  const initialHeight = Math.min(DEFAULT_WINDOW_HEIGHT, workArea.height);
  mainWindow = new BrowserWindow({
    width: Math.min(360, workArea.width),
    height: initialHeight,
    minWidth: Math.min(340, workArea.width),
    minHeight: Math.min(MIN_WINDOW_HEIGHT, workArea.height),
    // 面板式窗口（类似 QQ 主面板）：不允许手动拉伸，标题栏只保留最小化与关闭。
    // 高度仍由内容自适应逻辑通过 setContentSize 程序化调整。
    resizable: false,
    maximizable: false,
    show: false,
    alwaysOnTop: true,
    autoHideMenuBar: true,
    backgroundColor: '#f5f5f7',
    icon: APP_ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The window hides to the tray while projecting; keep requestAnimationFrame
      // (cursor-ring compositor) and the signaling timers running in background.
      backgroundThrottling: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', showMainWindow);
  mainWindow.webContents.on('did-start-loading', () => {
    rendererReady = false;
  });
  mainWindow.webContents.on('did-finish-load', flushRendererEvents);
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpc() {
  ipcMain.handle('server-config', (_event, baseUrl) => fetchServerConfig(baseUrl));
  ipcMain.handle('list-sources', () => listCaptureSources());
  ipcMain.handle('select-source', (_event, source) => {
    selectedWindowRectCache = null;
    lastWindowRectQueryAt = 0;
    selectedSourceId = String(source?.id || '') || null;
    selectedSourceType = source?.type === 'window' ? 'window' : 'screen';
      knownNonPresentationSourceId = null;
    return { id: selectedSourceId, type: selectedSourceType };
  });
  ipcMain.handle('source-available', (_event, sourceId) => isCaptureSourceAvailable(String(sourceId || '')));
    ipcMain.handle('find-follow-window', () => findFollowWindowSource());
  ipcMain.handle('set-local-audio-output', (_event, enabled) => setLocalAudioOutput(Boolean(enabled)));
  ipcMain.handle('signaling-connect', (_event, options) => connectSignaling(options));
  ipcMain.on('signaling-send', (_event, payload) => sendSignalingMessage(payload));
  ipcMain.on('signaling-disconnect', () => closeSignaling());
  ipcMain.handle('app-version', () => app.getVersion());
  ipcMain.handle('check-update', () => checkForUpdates({ manual: true }));
  ipcMain.handle('cursor-highlight', async (_event, enabled) => {
    await setCursorHighlight(Boolean(enabled));
    return { enabled: Boolean(enabled) };
  });
  ipcMain.handle('ink-screen-source', screenForAnnotations);
  ipcMain.handle('screen-ink', (_event, enabled) => desktopTools.setInk(Boolean(enabled)));
  ipcMain.handle('screen-ink-pointer', () => desktopTools.toggleInkPointer());
  ipcMain.on('screen-ink-stop', () => desktopTools.stopInk());
  ipcMain.on('window-hide', () => mainWindow?.hide());
  // 投屏时窗口会隐藏到托盘，用托盘提示文字让老师知道连接是否被自动恢复过。
  ipcMain.on('tray-status', (_event, text) => {
    if (tray) {
      tray.setToolTip(String(text || 'MyClass 投屏'));
    }
  });
  ipcMain.on('app-quit', () => {
    isQuitting = true;
    closeSignaling({ notify: false });
    app.quit();
  });

  // -- 账号 / 课件 --
  ipcMain.on('content-height', (_event, height) => fitWindowToContentHeight(height));

  // -- 账号 / 课件 --
  ipcMain.handle('account-state', () => publicAuthState());
  ipcMain.handle('account-login', (_event, credentials) => loginAccount(credentials));
  ipcMain.handle('account-register', (_event, credentials) => registerAccount(credentials));
  ipcMain.handle('account-logout', () => logoutAccount());
  ipcMain.handle('open-admin', () => openAdminConsole());
  ipcMain.handle('send-pending-files', () => uploadPendingSendFiles());
  ipcMain.handle('pick-courseware', () => pickCoursewareFiles());
  ipcMain.on('cancel-pending-files', () => {
    pendingSendPaths = [];
  });
  ipcMain.on('renderer-server-url', (_event, url) => {
    rendererServerUrl = normalizeBaseUrl(url);
  });
  // 后台管理页在页面脚本执行前通过预加载写好 admin_token，老师不用再登录一次。
  ipcMain.on('admin-page-token', (event) => {
    event.returnValue = authState.token || '';
  });
}

app.setAppUserModelId('cn.edu.nb3.myclass.windows');

if (hasSingleInstanceLock) {
  app.whenReady().then(async () => {
    await restoreInterruptedAudioState();
    installDisplayMediaHandler();
    desktopTools = createDesktopTools({ app,
      onInkState: active => sendRenderer('screen-ink-state', { active }),
      onError: error => sendRenderer('desktop-tool-error', error.message)
    });
    registerIpc();
    if (!globalShortcut.register('CommandOrControl+Alt+G', () => sendRenderer('toggle-screen-ink'))) {
      console.warn('[gInk] Ctrl+Alt+G is already in use; toolbar and tray actions remain available');
    }
    loadAuthState();
    createWindow();
    screen.on('display-added', keepWindowOnScreen);
    screen.on('display-removed', keepWindowOnScreen);
    screen.on('display-metrics-changed', keepWindowOnScreen);
    createTray();
    // 启动后自动探测新版本，之后按间隔复查；失败只写日志，不打扰老师。
    scheduleUpdateChecks();
    // 右键菜单按当前安装路径写入注册表；升级后路径变化会自动覆盖。
    registerSendToMenu().catch((error) => console.warn('[Shell] 注册右键菜单失败:', error.message));
    // 通过右键菜单“发送到 MyClass”冷启动时，文件路径就在 argv 里。
    const startupSendPaths = extractSendPaths(process.argv);
    if (startupSendPaths.length > 0) {
      handleSendRequest(startupSendPaths);
    }
    app.on('activate', showMainWindow);
  });
}

app.on('before-quit', (event) => {
  if (localAudioMutedByApp && !restoringAudioForQuit) {
    event.preventDefault();
    restoringAudioForQuit = true;
    restoreLocalAudioOutput()
      .catch((error) => console.warn('[Audio] failed to restore output on quit:', error.message))
      .finally(() => app.quit());
    return;
  }
  isQuitting = true;
  if (updateTimer) {
    clearInterval(updateTimer);
    updateTimer = null;
  }
  if (updateRetryTimer) {
    clearTimeout(updateRetryTimer);
    updateRetryTimer = null;
  }
  closeSignaling({ notify: false });
  destroyCursorHighlightWindow();
  globalShortcut.unregisterAll();
  desktopTools?.dispose();
});

app.on('window-all-closed', (event) => {
  // Keep the tray application alive on Windows and macOS.
  event.preventDefault();
});
