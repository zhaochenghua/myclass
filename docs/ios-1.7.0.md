# iOS 1.7.0-2026111801

此版本更新 iPhone / iPad 网页版及主屏幕 PWA，入口为 `https://10.30.13.1/myclass/ios/`。

## 功能

- 功能菜单的班级设置旁新增“专用笔”，保存开关状态，统一作用于图片、课件、微课和黑板白板。开启后，仅浏览器识别为 `pen` 的设备可以书写和擦除，手指单指移动、双指缩放；书写时抑制掌托误触。手指打开画笔时提示，笔打开画笔或调整粗细时不提示。
- 黑白板使用无限坐标画布，手机与大屏双向同步笔迹、撤销、清空、页面、缩放和平移；断线恢复后请求大屏当前页快照。
- “插入画面”保留打开板书之前的课件画面。小窗支持移动、调整大小、图像平移、缩放、旋转和关闭，并同步到另一端。移除摄像头直播页的黑白板入口。
- 窄屏横屏按功能分组工具栏，抽学生与撤销同排，板擦和撤销使用图标，菜单与结束播放同排；可滚动访问全部工具，不为空的视频功能预留整行。旋转回竖屏后恢复原布局。
- 横屏长文档跟随大屏的滚动位置，避免视角消息循环发送。
- 更新离线资源清单，包含新增模块和共享板书渲染器。

## 验证

浏览器测试通过隔离服务器连接真实大屏页面与 iOS 页面；WebKit 教师端搭配 Edge 大屏（Windows WebKit 不提供 WebRTC）。测试不会修改真实课堂数据。

```powershell
$env:NODE_PATH='C:\Users\zch\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\node_modules'
node scripts/test-ios-recent-features.cjs
$env:MYCLASS_WEBKIT='1'
node scripts/test-ios-recent-features.cjs
Remove-Item Env:MYCLASS_WEBKIT
node scripts/test-teaching-board.cjs
node scripts/test-board-sync.cjs
node scripts/test-ios-resume-viewport.cjs
node scripts/test-ios-micro-lesson.cjs
node scripts/test-ios-offline-shell.cjs
node --test web/ios/*.test.mjs web/board-sync.test.cjs
node --test --test-reporter=dot server/*.test.js
```

覆盖 568×320、667×375、844×390 手机横屏、390×844 竖屏及平板布局；专用笔事件过滤、提示、手指手势、跨端笔迹和视角、小窗操作、页切换、WebSocket 重连、长 PDF、媒体标注、微课手势、开关持久化和离线重开。微课回归实际生成 MP4 并检查音视频轨道。

手写笔测试使用合成 PointerEvent 验证输入分流，尚未连接实体 iPad / Apple Pencil；不能将浏览器自动化结果视为实机笔压、延迟或掌托识别验证。

静态资源及 `iosVersion` 更新即时生效，不需重启课堂服务。旧 PWA 若未刷新，可完全退出后重开，或使用页面的“清除缓存并更新”。
