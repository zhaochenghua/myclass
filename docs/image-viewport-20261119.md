# 图片投屏缩放与视角同步修复

Android：1.11.1-2026111901；iOS/PWA：1.7.1-2026111901。

## 原因与行为

- Android 图片页把滚动进度当作图片中心发送，导致大屏偏移。图片页现在发送实际中心坐标；PDF 继续使用滚动进度协议。
- iOS 原先围绕图片中心缩放，且两个方向共用错误的平移范围。现在围绕双指上一帧的中点缩放，同时叠加中点移动，再按实际图片与视口尺寸限制平移。滚轮围绕鼠标位置缩放。
- Android 同时捏合和平移时原先以新中点缩放后又叠加移动，导致焦点漂移；现在使用旧中点换算。
- 手机与大屏舞台比例不同，单纯复制倍数和中心无法保持可见范围相同。图片投屏的手机预览现在使用大屏实际比例的居中窗口，两端显示相同区域；窗口外允许留边，不裁掉大屏可见的内容。PDF 和微课的布局不受此项影响。
- 大屏原先仅回报 PDF 可见区域，现在也回报图片的尺寸、缩放、中心、旋转和可见范围。服务端校验新增字段后转发。手机操作时暂缓回包，结束后采用最新视角，不反向重复发送。
- 小图在大屏的适应尺寸原先受原图分辨率限制；现在与手机一样以实际舞台尺寸适应。转屏、工具栏改变尺寸后保留归一化中心；Android 重建图片页面时恢复原有视角。

## 测试

- `scripts/test-image-viewport.cjs`：Chromium 与 WebKit 均通过。真实 iOS 页面与大屏通过隔离 WebSocket 服务连接，覆盖 600×900、1600×400、600×600 图片，四边移动、非中心缩放焦点、旋转、手机横竖屏/平板、大屏尺寸变化及大屏操作回传。比较两端实际 DOM 可见矩形，误差阈值 0.7%。
- Android `ImageViewportCheck`：真实 `ZoomableImageView` 在 Pixel_7_API36 模拟器运行，注入双指同时缩放/平移及单指拖动，验证焦点、四边可达、不同设备比例下可见矩形一致和中心坐标协议。截图与日志在临时目录 `myclass-image-viewport-android`。
- Android 首轮数值断言通过，但截图被启动期间的系统界面 ANR 对话框遮住。保留截图和系统事件日志后处理系统对话框，第二轮数值断言、目标控件、截图和应用崩溃检查全部通过。未修改真实账户数据。
- `test-ios-recent-features.cjs` 两种引擎、`test-ios-resume-viewport.cjs`、`test-ios-offline-shell.cjs`、`test-board-sync.cjs`、服务端测试及 Android 单元测试回归。

运行浏览器脚本前按项目环境设置 Playwright 的 `NODE_PATH`；设置 `MYCLASS_WEBKIT=1` 切换 WebKit。Android 使用增量 `installDebug`、`assembleDebugAndroidTest -PdebugAbi=x86_64` 后执行 `node scripts/test-android-image-viewport.cjs`。

## 发布

更新 APK、Git、服务器以及 iOS Service Worker v79。因为服务端新增图片视角字段的校验转发，需要重启本项目 Node 服务。升级后大屏刷新一次；Android 安装新版 APK，iOS 退出后重新打开，必要时“清除缓存并更新”。
