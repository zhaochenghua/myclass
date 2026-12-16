# MyClass 仓库协作规则（AI 必读）

本文件会被 CodeBuddy 在新对话开始时自动加载。开始任何任务前先确认仓库状态：

```bash
git status -sb
git branch --show-current
git fetch origin --prune
```

## 1. 双分支模型（2026-12-16 起）

| 分支 | 用途 | 运行环境与入口 |
|---|---|---|
| `main` | 校内局域网版 | 校内 `10.30.13.1` HTTP + 校内自签 CA（1Panel-CA）证书流程；保留 `web/certificate.*` 等校内专用文件 |
| `public` | 公网 HTTPS 版 | 公网 `https://myclass.imst.xyz/myclass/`；已有公网可信 HTTPS 证书，不使用校内自签证书流程 |

- 两个分支都允许在对应环境的机器上更新代码并推送，但只修改当前环境对应的分支。
- **禁止把 `public` 合并回 `main`**：会覆盖校内配置。
- 公网专属改动只提交在 `public`；校内专属改动只提交在 `main`。
- 不要 `git push --force`，不要重写已推送历史（rebase/reset + force），除非用户明确要求。
- 纯部署目录只允许 `git pull --ff-only`（快进）更新，不要在部署目录直接提交或强推；除非用户明确说明该目录就是当前分支的开发机。

## 2. 新功能与双向维护流程

公共新功能优先在 `main` 开发（或从 `main` 拉功能分支），自测通过后再同步到 `public`：

```bash
# 1. 在主干开发并推送
git switch main
git pull --ff-only
# ...修改代码并测试...
git commit -m "feat/fix: ..."
git push origin main

# 2. 同步到公网版
git switch public
git pull --ff-only
git merge main
# 只解决环境差异文件冲突，严禁把 public 反向合并进 main
# ...重新跑测试...
git push origin public
```

- 同一分支在内外网两端都可能推送：推送前先 `git pull --ff-only`；若已分叉，按提示合并或 `git pull --rebase`，解决后正常推送，禁止强推覆盖。
- 若只是公网专属配置/文案改动，直接提交到 `public`，不要把 `public` 合回 `main`。
- 若某个差异在两个分支反复产生冲突，应把它抽成环境配置，而不是长期两边各改一份。

## 3. 两个分支的环境差异（合并时不要误覆盖）

`public` 相对 `main` 的必要差异：

- `server/server.js`：
  - 公网默认 `PUBLIC_BASE_URL=https://myclass.imst.xyz/myclass`
  - `IOS_BASE_URL` 复用公网 `PUBLIC_BASE_URL`
  - `CLASSROOM_BASE_URL=https://myclass.imst.xyz/myclass`
  - 不保留 `SERVER_IP`、校内 IP 重定向、`10.30.13.1` coturn；使用 `STUN_URLS` / `TURN_URL` 等公网配置
  - `ALLOWED_HOSTS` 使用公网域名集合
- 品牌与文案：
  - `web/index.html`、`web/ios/index.html`、`web/ios/manifest.webmanifest`、`web/style.css` 等保留公网品牌/版权/ICP 备案文案，不写校内学校名称
- 校内自签证书流程：
  - `public` **不含** `web/certificate.html`、`web/certificate.css`、`web/certificate-help.js`、`web/certificate-qr.svg`
  - 公网页面、`web/sw.js` 不得引用或缓存这些文件
  - `main` 保留全部校内证书引导与 `certificate-*` 资源
- `web/research.js`：HTTP 下的 HTTPS 管理后台跳转地址为 `https://myclass.imst.xyz/myclass/admin.html`
- `web/sw.js`：公网缓存名 `myclass-ios-v122-20261124-public`；不缓存校内证书资源；资源清单与 `web/ios/index.html` 和模块 `import` 的 `?v=` 保持一致
- `server/data/versions.json`：跟随各环境实际部署版本
- 测试中的域名差异：`server/downloadVisibility.test.js`、`server/hostAccess.test.js`、`server/scanEntry.test.js` 使用公网域名 `myclass.imst.xyz`（内部主机示例 `192.168.1.50`）；不要改回 `10.30.13.1`
- `main` 保留校内全部逻辑，不要为了公网调试删除 `main` 的校内代码

## 4. 修改与验证要求

- 服务端改动必须至少运行：

```bash
cd server
npm run check
npm test
```

- 修改 `web/` 时检查页面引用的脚本、样式路径是否存在；若改动 iOS 资源版本，必须同步更新 `web/ios/index.html`、模块 `import` 的 `?v=`、`web/sw.js` 的 `SHELL_FILES` 与 `CACHE_NAME`。
- 提交前确认 `git status` 只有本次预期改动，不要把运行期数据、安装包或令牌带进去。
- 涉及 `public` 的合并，合并后再跑一遍测试；涉及 `server/*.js` 改动时提醒需要重启服务（静态 `web/**` 改动通常只需刷新/缓存更新）。

## 5. 凭据与本地数据（禁止提交/禁止删除）

- `gitee令牌`、`*令牌*`、`*_token*.txt`、`.env`、`.env.*`、`server/data/.auth_secret` 等凭据禁止提交、禁止打印到日志/聊天/URL。
- 本仓库本地 credential helper 会读取工作区根目录的 `gitee令牌` 文件；不要把它写进 `.git/config` 或输出命令中。
- 不提交运行期数据与产物：
  - `server/data/*`（仅 `server/data/versions.json` 可跟踪）
  - `server/node_modules/`、`server/tmp/`
  - `web/public/` 下的 APK/EXE 安装包、`web/public/courseware/`
  - `web/pen-test/`、`.codebuddy/`、`__pycache__/`
- **不要删除 `.codebuddy/`** 及其中的技能文件；不要执行 `git clean -fdx`。
- 不要执行 `git reset --hard`、`git checkout -- .` 等可能丢弃课件/用户数据/配置的破坏性命令；需要撤销时先确认并只针对明确文件操作。
- 不要修改或清理 `server/data/` 下的用户数据、班级数据、研究数据、用量数据与课件目录。
- 不要触碰用户没有要求操作的生产端口/服务进程；测试用临时端口，并只清理自己启动的进程。

## 6. 参考文档

- 三方/部署交接说明：`docs/deployment-sync-handover.md`（其中旧版“main 单分支/服务器只读”描述仅适用于校内 `main` 流程，双分支规则以本文件为准）
- 项目功能与部署总览：`README.md`
