# MyClass Windows 课件上传插件

像 Linux（UOS / Deepin）右键插件一样轻量好用的 Windows 资源管理器右键上传插件。

## 特点
- **单文件免依赖（约 200 KB 内，含高清图标）**：基于 Windows 系统自带 .NET Framework 4.x 编译，Win7/Win10/Win11 开箱即用，无需安装 Python 或其他运行库。
- **双击即安装，无需管理员权限**：把 `myclass-upload.exe` 复制到 `%LOCALAPPDATA%\MyClassUpload\`，自动注册：
  - 资源管理器文件右键菜单：**「上传到 MyClass 课件库」**（多选多个文件自动合并为一次批量上传）
  - 右键 **「发送到 → 上传到 MyClass 课件库」**（Win11 也可一键直达）
  - 开始菜单快捷方式 **「MyClass 课件上传」**（随时切换账号、拖拽上传或一键卸载）
- **校内优先 + 校外自动切换**：自动探测 `http://10.30.13.1/myclass`，校内不通自动切换 `https://myclass.imst.xyz/myclass`，支持自定义服务器地址。
- **安全保存登录态**：只保存登录 token（不保存明文密码），支持大文件（最大 2 GB）流式上传与实时进度显示。

## 支持格式
`PDF`、`PPT / PPTX`、`DOC / DOCX`、`ZIP`、`HTML`、常见图片与视频（与手机端 / Linux 端完全一致）。

## 本地编译
在 Windows PowerShell 中执行：

```powershell
.\windows-upload\build.ps1
```

产物自动输出到 `windows-upload\dist\myclass-upload.exe` 并打包为 `web\public\myclass-upload-win.zip`（含 `myclass-upload.exe` 与 `使用说明.txt`，避免浏览器拦截直接 `.exe` 下载）。
