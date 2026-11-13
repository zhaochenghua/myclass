const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('myclass', {
  getServerConfig: (baseUrl) => ipcRenderer.invoke('server-config', baseUrl),
  listSources: () => ipcRenderer.invoke('list-sources'),
  selectSource: (source) => ipcRenderer.invoke('select-source', source),
  sourceAvailable: (sourceId) => ipcRenderer.invoke('source-available', sourceId),
    findFollowWindow: () => ipcRenderer.invoke('find-follow-window'),
  setLocalAudioOutput: (enabled) => ipcRenderer.invoke('set-local-audio-output', enabled),
  connectSignaling: (options) => ipcRenderer.invoke('signaling-connect', options),
  sendSignaling: (payload) => ipcRenderer.send('signaling-send', payload),
  disconnectSignaling: () => ipcRenderer.send('signaling-disconnect'),
  getAppVersion: () => ipcRenderer.invoke('app-version'),
  checkForUpdate: () => ipcRenderer.invoke('check-update'),
  onUpdateState: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('update-state', listener);
    return () => ipcRenderer.removeListener('update-state', listener);
  },
  setCursorHighlight: (enabled) => ipcRenderer.invoke('cursor-highlight', enabled),
  getInkScreenSource: () => ipcRenderer.invoke('ink-screen-source'),
  setScreenInk: (enabled) => ipcRenderer.invoke('screen-ink', enabled),
  toggleInkPointer: () => ipcRenderer.invoke('screen-ink-pointer'),
  stopScreenInk: () => ipcRenderer.send('screen-ink-stop'),
  onToggleScreenInk: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('toggle-screen-ink', listener);
    return () => ipcRenderer.removeListener('toggle-screen-ink', listener);
  },
  onScreenInkState: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('screen-ink-state', listener);
    return () => ipcRenderer.removeListener('screen-ink-state', listener);
  },
  onDesktopToolError: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on('desktop-tool-error', listener);
    return () => ipcRenderer.removeListener('desktop-tool-error', listener);
  },
  // 页面内容高度上报给主进程，让窗口外框和内容对齐。
  resizeToContentHeight: (height) => ipcRenderer.send('content-height', height),
  getAccountState: () => ipcRenderer.invoke('account-state'),
  loginAccount: (credentials) => ipcRenderer.invoke('account-login', credentials),
  registerAccount: (credentials) => ipcRenderer.invoke('account-register', credentials),
  logoutAccount: () => ipcRenderer.invoke('account-logout'),
  openAdminConsole: () => ipcRenderer.invoke('open-admin'),
  setServerUrl: (url) => ipcRenderer.send('renderer-server-url', url),
  // 右键“发送到 MyClass”触发的课件上传由主进程完成，登录后继续发送。
  uploadPendingFiles: () => ipcRenderer.invoke('send-pending-files'),
  pickCourseware: () => ipcRenderer.invoke('pick-courseware'),
  cancelPendingFiles: () => ipcRenderer.send('cancel-pending-files'),
  onSendFilesNeedLogin: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('send-files-need-login', listener);
    return () => ipcRenderer.removeListener('send-files-need-login', listener);
  },
  onSendFilesRejected: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('send-files-rejected', listener);
    return () => ipcRenderer.removeListener('send-files-rejected', listener);
  },
  onUploadState: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('upload-state', listener);
    return () => ipcRenderer.removeListener('upload-state', listener);
  },
  onAuthExpired: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('auth-expired', listener);
    return () => ipcRenderer.removeListener('auth-expired', listener);
  },
  setTrayStatus: (text) => ipcRenderer.send('tray-status', text),
  hideWindow: () => ipcRenderer.send('window-hide'),
  quit: () => ipcRenderer.send('app-quit'),
  onSignalingMessage: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on('signaling-message', listener);
    return () => ipcRenderer.removeListener('signaling-message', listener);
  },
  onSignalingState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('signaling-state', listener);
    return () => ipcRenderer.removeListener('signaling-state', listener);
  },
  onSignalingError: (callback) => {
    const listener = (_event, error) => callback(error);
    ipcRenderer.on('signaling-error', listener);
    return () => ipcRenderer.removeListener('signaling-error', listener);
  },
  onTrayStop: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('tray-stop', listener);
    return () => ipcRenderer.removeListener('tray-stop', listener);
  },
  onTraySwitchSource: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('tray-switch-source', listener);
    return () => ipcRenderer.removeListener('tray-switch-source', listener);
  },
  onToggleCursorHighlight: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('toggle-cursor-highlight', listener);
    return () => ipcRenderer.removeListener('toggle-cursor-highlight', listener);
  },
  onCursorScene: (callback) => {
    const listener = (_event, scene) => callback(scene);
    ipcRenderer.on('cursor-scene', listener);
    return () => ipcRenderer.removeListener('cursor-scene', listener);
  }
});
