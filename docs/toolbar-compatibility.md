# 大屏工具栏兼容性重构

日期：2026-11-01。适用入口：`web/index.html` 大屏页，包括用 iPad 打开该页面的场景。

## 2026-11-02 紧凑化与掌托调整

- 删除“手掌接触自动变橡皮擦”：大接触面不再把当前触点临时当板擦，工具选择只由工具栏决定；手写笔书写期间及抬笔后 500ms 内的非笔触点仍会被忽略。
- 保留 44px 触摸高度，收紧工具栏的横向内边距、字号和间距；1024px 宽度选择班级后仍保持一行，收起按钮不再独占一行。
- 「本页视频 / 结束投屏」槽位在两者都隐藏时不再占位，避免 96px 空槽把工具栏挤换行；「黑板」与槽位、收起按钮同组，极窄屏换行时收起按钮也不会单独成行。
- `web/index.html` 的资源版本号同步更新，部署后刷新大屏即可生效。
- 验证：`node scripts/test-responsive-toolbar.cjs`（Chromium/WebKit、八种宽度）、`node scripts/test-web-annotation-toolbar.cjs`、`node scripts/test-viewer-toolbar.cjs` 均通过。

## 行为与实现

- 课件、摄像头和黑板共用按钮基础样式：显式关闭原生 appearance，普通按钮 12px 圆角，颜色按钮为 44px 圆形，主要按钮触摸区域不小于 44px。
- 宽屏保持一行；空间不足时自然换行，保留实际按钮尺寸。移除工具栏的 CSS zoom、尺寸观察器和 DOM 变化观察器，以及原先三档不断压缩按钮的规则。
- 工具栏与菜单使用不透明深色底，移除这一组件内的多层 backdrop-filter；合并重复的按钮、菜单及选中状态样式。
- 「本页视频」与「结束投屏」放入同一个固定尺寸 Grid 槽位，消除结束按钮覆盖收起按钮的问题，翻页时不改变布局。收起后只保留展开按钮。
- 菜单仅在点击和窗口尺寸变化时检查边界，支持 iPad 窄分屏，避免板擦/颜色/线型选项伸出屏幕。无持续测量或缩放。
- 页面启用 viewport-fit=cover，工具栏保留安全区间距；CSS 和 JS URL 已更新版本以绕过旧资源缓存。

当前 Windows WebKit 未复现用户真机上的所有按钮变方现象，因此不将某一项 Safari 绘制机制认定为已证实的唯一根因。旧实现的重复样式、缩放依赖及结束按钮重叠已在代码/截图中确认并移除。

## 验证

所有浏览器测试使用 `server/testSupport.js` 的隔离服务，不读取正式用户数据。

| 命令 | 结果 |
| --- | --- |
| `node scripts/test-responsive-toolbar.cjs` | Chromium/Edge 与 WebKit 均通过。1920、1366、1180、1024、810、768、640、384px 八种宽度，检查按钮圆角、色块圆形、44px 尺寸、遮挡、分页稳定、板擦/线型/颜色菜单、收起展开、黑板切换及结束投屏。WebKit 使用 iPad 设备配置和真实 tap 事件。12 次定时采样确认无工具栏抖动。 |
| `node scripts/test-web-annotation-toolbar.cjs` | 通过。五种宽度翻页稳定，课件/黑板板擦菜单、实际笔迹尺寸、清空/撤销及 Escape 关闭正常。 |
| `node scripts/test-viewer-toolbar.cjs` | 通过。PDF、视频、ZIP、摄像头和等待状态切换后，工具栏与实际落笔恢复正常。 |
| `node scripts/test-student-draw.cjs` | 通过。真实测试名册、抽取进度、跨课堂切换和手机同步正常。 |
| `node web/embedded-video.browser.cjs` | 通过。内嵌视频按钮可点击、真实视频播放、手机遥控、返回后页码/缩放/笔迹保留正常。 |
| `node --check web/app.js`、`git diff --check` | 通过。 |

截图默认保存至系统临时目录 `myclass-toolbar-compat`，可用 `TOOLBAR_TEST_OUTPUT` 指定目录。

限制：Windows Playwright WebKit 不提供 WebRTC，因此兼容测试只绕过该能力检查，测试真实 PDF 与工具栏；自动全屏调用也被替换为空操作。此测试不验证真机 Safari 的视频流、系统全屏或 GPU 合成。最终 iPad 真机效果需在设备上确认。

只修改 Web 前端，不涉及 Android 代码或 APK；部署只需更新静态文件并刷新大屏页即可加载新资源。
