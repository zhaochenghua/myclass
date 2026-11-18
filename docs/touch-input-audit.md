# 大屏触摸与断触排查（2026-11-18）

## 版本结论

- 服务器 `/opt/1panel/apps/openresty/openresty/www/sites/10.30.13.1/index/myclass`、Gitee `main` 和本地 HEAD 均为 `254c8ad97b02c1d09d9e7af5ca3f5e661861477f`，服务器工作区干净。
- 教室入口 `http://10.30.13.1/myclass/app.js` 返回 200，响应正文 SHA256 与服务器磁盘一致：`1848303297cd61ff3a125a23f1302d387479268e0eab8847a7d2538bbcb49ab2`。响应带 `Cache-Control: no-cache`。
- 因此服务器是最新**已提交**版本，但不包含本地已有的、尚未提交的手型缩放改动。浏览器已经打开的旧页面也不会因磁盘更新自动替换 JavaScript。
- 排查结束时修改仍在本地。随后用户明确要求部署；发布只包含独立提取的本轮修复、脚本版本号、回归测试及本文，不包含原有 Android、手型缩放等工作区改动。独立补丁已应用于生产基线并通过连续书写及教室校准测试。

## 事件链路与职责

| 层次 | 代码入口 | 职责 |
| --- | --- | --- |
| 校准与命中 | `web/touchCalibration.js` | 原始坐标校正；必要时转发到校准后的目标；标记已校正事件，避免重复偏移 |
| 指针生命周期 | `bindCanvasPointers` | 课件批注与黑板共用；登记落点、去重投递、画布外接续、取消/失焦/漏抬起收尾 |
| 书写与双指仲裁 | `handleHandwritingTouch` | 只允许一个本机书写者；确认双指相反方向移动后才转缩放；残留触点不能自行变成笔 |
| 内容操作 | `begin/continue/finishAnnotationStroke`、对应 Blackboard 函数 | 选择笔迹、平移或圈选路径；坐标映射、保存、撤销与同步 |
| 采样与绘制 | `handwritingSamples`、`inkRenderer.js` | 恢复合并采样、保留落笔/收笔点、按帧绘制与缓存历史笔迹 |

重构合并了两个画布的重复指针监听，删除了把 `lostpointercapture` 当作结束事件的路径，以及视频平移对该事件的额外收尾监听。没有再叠加延时重连笔画或自动连接不同 pointerId 的补丁。

## 已复现并修复的问题

1. **残留杂触点锁住后续落笔。** 原逻辑在书写者抬起后仍保留旧 `ownerId`，只要另一个红外触点一直存在，后来的落笔就全被吞掉。现在抬笔释放所有权；只有新的 `pointerdown` 能开始下一笔，残留触点的移动不能自动成为笔。已确认的缩放手势仍须全部抬起后才能恢复书写。
2. **捕获丢失被误判成抬笔。** `lostpointercapture` 只代表事件目标变化，不代表手指离开屏幕。原代码立即保存并删除活动笔迹，之后即使继续收到移动也不能写。现在仅 `pointerup` / `pointercancel` 结束该触点，已登记触点通过 document 的后备监听继续接收移动，且同一事件只处理一次。
3. **远端笔迹阻止本机起笔。** `activeStrokes.size` 同时统计手机端和本机笔迹。现在只用数字 pointerId 判断本机是否已有书写者，远端字符串 ID 不再锁住大屏。
4. **漏报抬起和失焦留下悬空笔迹。** 新的主触点会结束同设备类型的旧指针；窗口失焦/页面隐藏也收尾。鼠标或电子笔在无按键的悬停移动中不继续写字。
5. **捕获 API 异常使起笔中断。** 两个画布的起笔捕获改为可失败调用；失败时依靠上述后备事件监听继续处理。

这些是可以确定的软件缺陷，尚不能据此断言德语班那次现场断触只由其中某一个导致。没有教室设备的原始事件记录，也无法远程验证红外框遮挡、USB/驱动丢报。真正的 `pointercancel` 仍会结束笔画，不把未知的触点盲目接成一笔。

用户补充：在教室红外大屏上用手指书写，只有该教室出现问题，另一个教室未发现；怀疑红外边框灰尘。该现象与杂触点诱发软件锁笔相符，但不能替代设备现场验证。

## 验证

使用 Edge / Chromium 的 CDP 真实触摸事件，跑隔离服务器，不读取或修改生产教室数据。漏报抬起的故障注入使用合成的新主触点；失焦也采用故障注入。捕获丢失则实际调用浏览器 `releasePointerCapture`。

- 新增 `scripts/test-touch-continuity.cjs`：两个画布 × 七场景，共 14 项。生产基线和本地修改前均有 12 项失败；修复后全部通过。覆盖残留触点后重新落笔、捕获丢失和画布外接续、远端同时书写、取消、新主触点恢复、捕获不可用、失焦。
- `scripts/test-handwriting-pinch.cjs`：PDF、图片、实时摄像、锁定摄像、屏幕共享、黑板六场景全部通过；覆盖笔/橡皮、短笔同步、杂触点、真实双指缩放、第三指、取消、鼠标和远端笔迹共存。旧测试把“残留触点期间任何新落笔都禁止”写成了预期；已改为“残留触点移动不写，新落笔可以写”。
- `scripts/test-infrared-ink.cjs`：校准后的合并采样、收笔点、像素稳定性、擦除/撤销/清空通过。6 万历史采样点的稠密页面书写不重画历史笔迹。
- `scripts/test-hand-pan-pinch.cjs`：六场景手型平移/缩放、防固定杂触点与跳点通过（该脚本是本轮之前已有的未提交文件）。
- `scripts/test-touch-calibration{,-edge,-choice,-scope,-room}.cjs`：校准、保持/停用偏移、鼠标/笔/触摸、两个工具栏、边缘命中、画布底部书写全部通过。
- `scripts/test-ink-speed.cjs`、`scripts/test-toolbar-collapse.cjs`：通过。
- `node --test web/locked-video-pan.test.cjs web/safe-pinch.test.cjs web/view-tools.test.cjs`：21 项通过。
- 语法检查与修改文件的 `git diff --check`：通过。
- 扩展运行 `node --test web/*.test.cjs` 时，25 项通过、1 项失败：既有 `web/ios-media.test.cjs` 的隔离 VM 没有提供 `stylusBusy`，报 ReferenceError。相关 iOS 源文件与夹具均未在本轮修改，HEAD 中已经存在这一缺失；不属于大屏修复的回归。

截图位于本机临时目录 `myclass-touch-continuity`、`myclass-handwriting-pinch-proof`、`myclass-infrared-ink-proof` 等。新旧版本失败证据均保留。

## 后续部署与现场验证

本轮运行时代码仅修改 `web/app.js` 和 `web/index.html`（脚本查询版本更新为 `20261118-touch-continuity`）。生产基线验证使用的是独立提取的修复，不含原有未提交的手型缩放实现；部署时应保持这个边界，不能直接把整个脏工作区提交或上传。

依照现有部署流程，生产更新应从本地提交并推送 Gitee 后，服务器执行快进拉取。静态网页修改不需要重启 Node；教室端需刷新页面。德语班设备仍需做一次连续书写、手指停留时重新落笔、画布边缘书写和双指缩放的现场验证。
