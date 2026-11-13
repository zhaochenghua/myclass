# Windows 0.2.4（20261113）

- 自动检测升级包：客户端启动 8 秒后读一次 `/api/config` 的 `windowsVersion`，之后每 6 小时复查；只有服务器版本高于本地 `app.getVersion()` 才弹窗，版本按数字段比较（`0.2.10 > 0.2.9`，不会把旧包当新版本）。弹窗给「立即升级 / 稍后」；选稍后只跳过该版本，手动检查仍会提示。
- 升级包下载与安装：确认后下载到 `%TEMP%\MyClass-Setup-<version>.exe`，支持 302 跳转、实时进度（设置页百分比 + 任务栏进度条）、30 分钟超时、下载不完整自动清理；下载完成后二次确认，`/S` 静默安装并走 `app.quit()` 退出（`before-quit` 会把被本程序静音的本机声音还原，不会留在静音状态）。
- 不打断课堂：正在投屏时不弹升级框，改为 15 分钟后重试；设置页新增「当前版本 vX.X.X / 检查更新」入口与下载进度提示。
- 大屏画面适配开关：学生大屏端标注工具栏新增「等比 / 拉伸」按钮。教室大屏多为 16:9、笔记本常见 16:10 / 3:2，等比显示会左右留黑边；切到拉伸后画面按整块视口铺满（`object-fit: fill`），笔记本上的内容全部在屏内，只是比例被略拉开。选择写入 `localStorage`，下次进教室保持。该按钮只作用于投屏画面，课件模式下自动隐藏。
- 一键复位：工具栏新增「复位」按钮，投屏画面回到 1 倍并居中（清空内联宽高、定位与 `object-fit`）；课件模式下回到图片 / PDF 的初始适配（PDF 从页顶开始，与手机端 FitWidth 一致）。没有缩放或位移时按钮自动置灰，HTML 课件等不可缩放场景隐藏。

验证：`cd windows && npm run check` 通过；`windows/npm test`（新增 `update.test.cjs`）7 项通过——版本比较、真实 HTTP 下载（跳转 / 进度 / 404 清理）、确认升级、选择稍后不重复弹窗、投屏中延后、已是最新、缺安装包地址；`web/view-tools.test.cjs` 4 项、`web/locked-video-pan.test.cjs` 12 项通过（含新增「16:10 投到 16:9 大屏，拉伸铺满不留黑边」）；`server` 端 `node --test` 144 通过 / 2 跳过。真实启动 Electron 客户端 15 秒冒烟无报错，自动检查命中线上 `/api/config`（当时 `windowsVersion=0.2.3`）后正确地未弹窗。

未验证：安装包「下载→静默安装→自动重启」的端到端升级链路（需要已装 0.2.3 的机器实测），以及仓库内 Playwright 系列用例（本机未安装 `playwright`）。安装包未做代码签名，`signtool` 步骤为 electron-builder 默认的空签名配置。

产物：`MyClass-Setup-0.2.4.exe`（x64 NSIS，85.1MB），已复制为 `web/public/myclass-windows.exe`，`server/data/versions.json` 的 `windowsVersion` 为 0.2.4（下载地址自动带 `?v=0.2.4` 刷新缓存）。发版约定：替换安装包必须同时改 `windowsVersion`，只换包不改版本号客户端不会提示升级。

> 本次构建说明：`windows/dist/win-unpacked` 被正在运行的旧客户端占用，`electron-builder` 清理中间目录被系统安全删除机制拦截，因此改用 `-c.directories.output=<临时目录>` 输出后复制，未影响仓库内 `dist/`。
