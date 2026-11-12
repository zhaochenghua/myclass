// 后台管理窗口专用预加载脚本。
// web/admin.js 从 localStorage 的 admin_token 读取登录令牌，这里在页面脚本
// 执行之前就把主进程保存的令牌写进去，老师从客户端打开后台时不需要再登录。
const { ipcRenderer } = require('electron');

try {
  const token = ipcRenderer.sendSync('admin-page-token');
  if (token) {
    window.localStorage.setItem('admin_token', token);
  }
} catch (error) {
  // 写入失败时后台页会显示自己的登录框，不影响使用。
}
