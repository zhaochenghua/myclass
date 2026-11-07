# 课件预览位置调整

正式入口：iOS 网页版、Android「课件管理 → 预览」，每页右下角的小「调整」按钮。播放界面不提供编辑入口。Android 版本 1.10.24-2026110701，iOS 版本 1.6.16-2026110704。本次通过共享网页编辑器更新，Android 无需重新安装。

支持分离同一逻辑页多个动画画面中逐步新增的文字、矢量图形和图片，颜色不限，保留彩色图片的白色区域及透明度。新增内容覆盖文字或背景时，移开后露出原来的背景。同一步出现但彼此分离的字母、勾号可分别拖动，也可用方向按钮微调；贴连区域仍可能合并，一张图片按整体调整。没有账号、课件名称或页码特判。

分离以 PDF 绘制对象为依据：比较文字、路径和图像及其有效变换、颜色、剪裁等状态，匹配未变的旧对象，只渲染真正新增的对象，生成透明图层。资源编号跨页不稳定，字体按名称与属性归一化，图片按像素内容归一化。分离后逐像素校验「上一画面 + 新增图层」能否重建当前画面；不能重建时停止编辑。PDF.js 3/4 的绘制列表适配集中在 pdfAddition.mjs，临时过滤只用于编辑器独立打开的 PDF，并在 finally 中恢复。

适用范围仍是逐步新增的动画内容。首个基础画面中的元素、原内容移动或消失的动画、部分复杂混合或文字剪裁效果不能直接调整。只有单一画面、超过 16 个动画状态、背景或绘制对象无法可靠匹配时会说明原因。不会通过放宽画面校验强行拆分。

保存同时作用于本页后续相关动画画面，更新预览及下次播放。可重新打开继续编辑，也可「恢复本页」后保存。课件所有者和管理员可以保存，服务端校验权限及原文件/调整版本，避免并发覆盖。

服务端在课件目录的 .adjustments/<记录编号>/ 中存储调整清单和独立 PDF 版本。原始文件及共享内容对象保持不变，未修改页面直接复制；修改状态保留首个动画画面的背景并叠加透明区域（最长边 1000 像素）。保存采用与提取一致的等比坐标，避免短边像素取整造成偏移。历史版本保留到删除课件，保证已开始的播放不受影响；备份课件时应包含此目录。删除课件会清理对应调整。重新转换原课件后旧调整自动失效。

新对象引擎的区域 ID 以 pdf2: 开头。旧清单继续使用原红色分离方式与原坐标映射，确保已保存的位移能恢复；「恢复本页」并保存清除旧清单后，重新打开使用新引擎。

验证命令：

- `node --test web/ios/pdfAddition.test.mjs web/ios/slideAdjustment.test.mjs`：各种颜色的对象匹配、移动/消失拒绝、透明图层重建及旧红色分离回归。
- `npm test --prefix server`：服务端回归。
- 设置 Playwright 的 NODE_PATH 后运行 `node scripts/test-courseware-adjustments.cjs`：权限、冲突、区域、动画关联、原文件保留、保存/恢复/重置、删除清理及旧清单兼容。
- `node scripts/test-multicolor-adjustments.cjs`：Edge/WebKit 验证蓝字、黑字、绿色图形、覆盖文字和网格的彩色透明图片；检查图片移开后的背景、后续动画同步、未移动区域不变、保存与重开。--modern 验证生产 PDF.js，--hold 保留隔离服务供安卓验证。

Android 已使用 Pixel_7_API36 模拟器通过验证「预览 → 调整 → 选择区域 → 微调 → 保存 → 重开」，按 .codebuddy/skills/android-emulator-test/SKILL.md 取证。测试课件由代码生成，不使用真实老师的账号数据。蓝字、黑字、图片、绿色图形共 4 个区域可分别选择；图片右移 20 像素后保存并重开，位移保持，无崩溃或 ANR。截图及日志位于临时目录 myclass-multicolor-adjustments。

ios-test 保留原有本地草稿原型，正式持久保存功能使用 /ios/。

## Android 9 / 旧 WebView 的 PDF worker 兼容

旧入口误把 PDF.js 的普通 UMD 构建当作兼容构建，另一候选路径返回 404。改为优先加载真正的 `pdfjs/legacy/build/pdf.min.js` 与同目录、同版本 worker（3.11.174）。该 legacy worker 初始化仍使用 `Array.at`，旧 WebView 的主线程必须在加载库前补齐这个接口，保证独立 worker 失败时的 fake worker 能执行；legacy 库自身补齐 structuredClone。编辑器内两处数组末项读取改用下标。现代引擎失败后，整个会话保持使用兼容引擎，包括用于对象提取的 OPS。

`node scripts/test-multicolor-adjustments.cjs --legacy-fake-worker` 删除 Promise.withResolvers、Array.at、structuredClone 并禁用 Worker，验证打开、四种内容分离、保存和重开。`--legacy-worker` 验证独立 worker 启动异常后回退；`--modern --worker-fallback` 验证现代 worker 失败后切换整个会话；`--modern` 验证现代引擎回归。Edge/WebKit 均通过，保存后的背景与无关页面保持不变。

Android Pixel_7_API36 模拟器在隔离测试页注入同样的缺失 API / 禁用 worker 条件，增量构建后通过预览 → 调整 → 图片微调 → 保存 → 重开，保存清单确认图片 dx=2，应用进程无崩溃或 ANR。截图位于临时目录 myclass-multicolor-adjustments/Android-legacy-*.png。测试使用 Android 16 模拟器加兼容条件注入，未在实际三星 Android 9 设备运行。
