---
name: aiverse-plugin-skill
version: 0.5.2
description: "AiVerse 插件开发工具：plugin.json 清单 + JSON-RPC/二进制 IPC 进程运行时 + WebView 页面桥。用于开发 AiVerse 工具、Hook、外部会话源、主题包插件、执行后端、Agent 工作流、技能/子代理、MCP、编辑器语法与补全、LSP、插件页面、设置页、系统浮层与样式插件；含清单校验、侧载打包与商店发布前检查。适配 AiVerse 插件实现（插件 API 1.1.0，SDK 0.3.0；页面桥命名按 PR #823 统一为 aicode；已同步 PR #863 插件自定义模式、PR #865 气泡样式令牌与 PR #879 的聊天队列 / sendFile / 按请求执行通道 channel / createSession auto 模式 / 仓库导入安装校验、主题包 glyphs 图形图标、PR #921 开发模式主题包与首次开启顺序、PR #932 本地调试桥 / getDraft / openFile / pickFile / Shizuku push-pull / pluginApi / 底部安全区；依赖默认 npm，可切 pnpm）。"
---

# AiVerse 插件开发指南

开发 AiVerse App 的插件。一个插件是一个 zip 包，根目录必须有 `plugin.json`，宿主只加载清单里声明过的内容：**写错字段名、漏声明授权、引用文件不存在，安装阶段就会拒绝**，不会「部分生效」。

适配 AiVerse 插件实现（插件 API `1.1.0`；包含 PR #791 / #792 的插件自定义面板与输入工具栏入口、PR #794 / #795 / #796 的卡片排版增强与面板按需显示、PR #800 的旧版面板 `title` 兼容忽略、PR #814 的官方脚手架与自行打包 Vue、PR #816 的插件开发模式、PR #838 / #848 的开发插件状态同步、PR #841 的仓库/链接导入；页面桥内部名统一为 `aicode` 对应 PR #823；插件自定义模式与气泡样式令牌对应 PR #863 / #865（均已合并）；已同步 PR #879 的聊天队列、`sendFile`、按请求执行通道 `channel`、`createSession` 的 `auto` 模式与仓库导入安装校验；支持在文件管理器「打开方式」打开 zip 或由其它应用分享 zip 导入插件；已适配 PR #910 配套的 Lucide 补充图标与 PR #943 的 `wand-sparkles` 魔法棒图标；已同步 PR #921 的开发模式主题包与首次开启流程；已同步 PR #932 的本地调试桥、getDraft、ui.openFile / pickFile、Shizuku push / pull、pluginApi 与底部安全区）。本指南的字段、上限与行为**以宿主实际实现与 SDK 类型声明为准**。

## 模块参考文档

- 清单全字段与安装校验：[references/manifest.md](references/manifest.md)
- 运行时、JSON-RPC、依赖缓存、工具与委托执行：[references/runtime-tools.md](references/runtime-tools.md)
- 二进制 IPC、流式传输、事件合并与 GitHub 镜像：[references/binary-ipc.md](references/binary-ipc.md)
- 外部会话源（旧版 `sessionSources` 与新版 `sessions`）：[references/sessions.md](references/sessions.md)
- 主题包（`themes`、主题 JSON 规格与槽位选择）：[references/themes.md](references/themes.md)
- 插件执行后端（`executionBackends` + `backend.invoke` + `host.workspaces.*`）：[references/execution-backends.md](references/execution-backends.md)
- 插件 Agent 工作流（`workflows` + `workflow.invoke` + 附件读取）：[references/workflows.md](references/workflows.md)
- 进程侧 `host.*` 接口与授权：[references/host-api.md](references/host-api.md)
- 页面桥、槽位入口、配置页与浮层：[references/pages-slots.md](references/pages-slots.md)
- 生命周期 Hook 与备份：[references/hooks.md](references/hooks.md)
- 开发模式本地调试桥（CLI、hostMocks 与 fixture 测试）：[references/dev-debug.md](references/dev-debug.md)
- 构建、侧载、打包与排错：[references/packaging-release.md](references/packaging-release.md)
- 发布到商店：令牌、源码仓库、工作流发 Release、索引 PR 与远程校验：[references/publish.md](references/publish.md)

---

## 扩展形态选型

先确定插件要「加什么」，再决定要不要进程、要不要页面：

| 目标 | 用到的贡献 | 需要 runtime | 需要页面 |
|---|---|---|---|
| 给 AI 加可调用工具 | `tools` | 是 | 否 |
| 注入操作规范 / 审查角色 | `skills`、`agents` | 否 | 否 |
| 接外部 MCP 服务 | `mcp` | 否 | 否 |
| 监听运行、拦截请求、代审核 | `hooks` | 是 | 否 |
| 侧栏外部会话、远端历史 | `sessionSources`（旧版）或 `sessions`（新版） | 是 | 否 |
| 注册新的执行后端（文件 / 命令 / 终端 / 工作区） | `executionBackends` | 是 | 否 |
| 用插件进程驱动 Agent 对话回合 | `workflows` | 是 | 否 |
| 聊天输入框上方自定义面板 / 工具栏动作弹层 | `dashboards`、`uiEntries`（`chat.input.toolbar`） | 是 | 否（宿主渲染 Adaptive Card） |
| 工作区工具抽屉 | `workspaceTools` | 否 | 是 |
| 设置页 / 菜单动作 / 空态卡片 | `uiEntries` | 仅 `handler` 入口 | 取决于入口 |
| 插件详情里的配置界面 | `configPage` | 否 | 是 |
| App 外悬浮窗 | `overlay` | 否 | 是 |
| 编辑器语法、补全、LSP | `languages`、`completions`、`languageServers` | 否 | 否 |
| 聊天模式菜单增加插件自定义模式 | `modes` | 否 | 否 |
| 纯外观（配色、圆角、透明度、气泡样式） | `styleTokens` | 否 | 否 |
| 整套主题包（应用/图标/终端/编辑器/背景） | `themes` | 否 | 否 |
| 接本机模型网关（仅静态声明） | `providers` | 否 | 否 |
| 接本机模型网关（改端口 / 补模型 / Key） | `providers` + 运行时 `host.providers.register` | 是 | 否 |

> [!NOTE]
> - `contributes` 可以整体省略，例如只写顶层 `styleTokens` 的纯外观插件。
> - 只要声明了 `tools`、`hooks`、`sessionSources`、`sessions`、`executionBackends`、`workflows`、`dashboards`，或任一 `uiEntries` 带 `handler`，就必须提供 `runtime`；`themes`、`skills`、`agents`、`mcp`、`modes`、`styleTokens` 等不需要。
> - 宿主对 `contributes` 的键做白名单校验；多余键按 `UNSUPPORTED_CONTRIBUTION` 拒绝安装。

---

## 标准开发流程

1. **定能力边界**：列出要用到的贡献类型，先写「最小可用清单」，不要一上来铺满所有字段。
2. **写 `plugin.json`**：按 manifest 参考逐个字段对照；`id` 用 `发布者.插件名`，`publisher` 必须等于第一段，`engines.pluginApi` 至少 `^1.1.0`。
3. **实现进程侧**（如需要）：`runtime` 指向构建产物；handler 用宿主约定的键名；只通过 `hostCall('host.x.y', params)` 访问宿主。
4. **实现页面侧**（如需要）：推荐用 `npm create aicode-plugin@latest` 脚手架，Vue + vue-router + `@jieapi/plugin-sdk/ui` 随页面打包；经 `/__aicode/aicode.js` 注入的 `aicode` 对象调用宿主，资源一律相对路径。不要引用宿主内置 Vue、`aicode-ui-vue.js` 或 `/__aicode/ui.css`。
5. **构建**：TypeScript 用 esbuild 打成单文件；页面用 Vite 构建，Vue、路由和组件库打进页面产物，只保留 `theme.css`、`aicode.js` 等宿主基础资源。
6. **本地门禁**：`node skills/aiverse-plugin-skill/scripts/plugin_release.ts ./my-plugin --check`——先做完整清单/包校验（字段、引用文件、上限、重名、路径），再按商店索引 schema 预检条目，全都通过才放行；不联网、不推送。
7. **真机验证**：侧载到 App 里验证 handler、页面、授权弹窗与权限边界（静态检查替代不了真机 WebView 与 Shizuku 行为）。侧载目录固定是 `~/.aiverse/plugin-dev/<目录名>/`（不是 `~/.aicode/plugin-dev`），并在插件页「开发中」标签里出现；**若该目录不存在、或插件页只有「已安装」「商店」两个标签，说明「开发者侧载」没开——提示用户打开 设置 → 插件 → 右上角 ⚙ 设置，启用「开发者侧载」，再 `mkdir -p ~/.aiverse/plugin-dev/<目录名>`**。在「开发中」打开项目开关时先按需安装依赖并构建，再从开发目录登记并启用（独立 `dev-` 前缀 ID，不影响已安装同 ID 插件；启用后与「已安装」共享同一个启停开关，并在「已安装」列表中接管同 ID 正式插件展示（带 `dev` 徽章；关闭开关后正式版重新显示）；保存源码自动构建重载，本地页面可热更新；开发模式还可用 `node ~/.aiverse/lib/plugin-dev/dev-cli.mjs` 调本地调试桥验证 handler、日志与页面，详见 [references/dev-debug.md](references/dev-debug.md)）。
8. **发布**：`plugin_release.ts` 一条命令走完——取令牌（`~/.aiverse/git-credentials`，没有则让用户粘贴）→ 选/建名字含 plugins 的源码仓库 → 推 `<id>/` 源码并补齐工作流 + 打包脚本 → 打 tag `{id}/{version}` 由 Actions 发 Release 资产 `{id}_{version}.zip` → 向 `yhdmgf/aiverseRules` 提只改 `index.json` 的单插件 PR → 跟踪远程校验，报错涉及本插件就改完重跑。产物命名 `{id}_{version}.zip` ≤ 16 MiB；新版本必须递增 `version`；**id 第一段 / `publisher` 不能是官方保留的 `aiverse`**。

---

## 内置工具

Skill 只带一个脚本 `skills/aiverse-plugin-skill/scripts/plugin_release.ts`（清单校验已并入其中）。要求 Node.js 22.18+，直接用 Node 原生 TypeScript type stripping 执行，**不需要 `npm install`**。

```bash
# 1. 本地门禁：完整清单/包校验 + 商店索引条目预检（不联网）
node skills/aiverse-plugin-skill/scripts/plugin_release.ts ./my-plugin --check

# 2. 完整发布：推源码 → tag 触发 Actions 发 Release 资产 → 向 aiverseRules 提只改 index.json 的单插件 PR
node skills/aiverse-plugin-skill/scripts/plugin_release.ts ./my-plugin \
  --repo <owner>/<repo> --tags tool
```

- 清单校验（`--check` 第一步）：白名单字段、`id`/`publisher` 正则、semver 与 `pluginApi` 范围、本地化文本、图标、runtime、25 类贡献（含 `executionBackends` / `workflows` / `sessions` / `themes` / `dashboards` / `modes`）、槽位组合、Hook 事件与模式、`styleTokens`（含 9 个气泡样式 id）、引用文件存在性与大小、包内路径与重名；通过时输出清单 SHA-256。
- 索引预检（`--check` 第二步）：按商店索引 schema 校验条目——`id` / `author` 只收小写 ASCII、`publisher` = `id` 第一段、**不能以官方保留的 `aiverse` 开头**、`name`/`description` 上限、标签取值、`min_plugin_api_version` 取 `engines.pluginApi` 下界。
- 令牌：`--token` → `GITHUB_TOKEN` → `~/.aiverse/git-credentials` 的 `github.com` 条目（App「设置 → 密钥与凭证」写入处，Base64+反转混淆）→ 都没有时提示用户粘贴；`repo` + `workflow` 权限即可。
- 源码仓库：列账号下名字含 `plugins` 的仓库让用户选（也可 `--repo` 指定），没有就新建 `<publisher>-plugins`；仓库结构同 `yhdmgf/aiverse-plugins`（`<id>/` + `.github/workflows/release-plugin.yml` + `scripts/package_plugin.py` + `.gitignore`）。
- 发版：打 tag `{id}/{version}` 触发工作流，Release 出现资产 `{id}_{version}.zip` 后继续。
- PR：只改 `yhdmgf/aiverseRules` 的 `index.json`，**每个 PR 只涉及一个插件**（新增追加末尾 / 更新原位）；已有同分支 PR 会直接更新；CI 失败只处理带本插件 id 的报错，无关/原有报错忽略。
- 其他开关：`--dry-run` 只打印步骤，`--json` 输出机器可读报告，`--skip-source` / `--skip-release` / `--skip-pr` / `--skip-watch` 分段执行，`--help` 查看全部选项。

---

## 核心规范速查

### 清单硬约束

- 顶层只允许 15 个键：`$schema`、`manifestVersion`、`id`、`name`、`version`、`publisher`、`repository`、`description`、`license`、`icon`、`engines`、`runtime`、`configPage`、`styleTokens`、`contributes`。
- `manifestVersion` 必须是整数 `1`。
- `id`：`^[\p{L}][\p{L}\p{N}_-]{0,31}\.[\p{L}][\p{L}\p{N}_-]{0,31}$`；两段各 ≤ 32 字符，允许 Unicode 字母。
- `publisher`：`^[a-z][a-z0-9-]{0,31}$`，且必须等于 `id` 第一段。
- `version`：严格 `主.次.修订`，可带预发布与构建元数据；不允许前导零。
- `repository`：`https`、有主机与非空路径、不带账号 / 查询 / 锚点，≤ 300 字符。
- `name` ≤ 80、`description` ≤ 600（可含换行）、`license` ≤ 100；本地化对象 1–16 个键，`zh_CN` 会归一为 `zh-cn`。
- `icon`：`.png` / `.webp` 包内路径（≤ 256 KiB），或内置图标名 `^[a-z][a-z0-9-]{0,31}$`；`.svg` / `.jpg` 直接拒绝。

### `contributes` 的 25 个键

| 键 | 形态 | 上限 | 需要 runtime |
|---|---|---|---|
| `tools` | 数组 | 64 | 是 |
| `skills` / `agents` | 数组 | 64 | 否 |
| `mcp` | 数组 | 64 | 否 |
| `hooks` | 数组 | 64 | 是 |
| `sessionSources` | 数组 | 64 | 是（旧版协议） |
| `sessions` | 数组 | 32 | 是（新版协议，`readMessages` 必填） |
| `executionBackends` | 数组 | 32 | 是 |
| `workflows` | 数组 | 32 | 是 |
| `workspaceTools` | 数组 | 64 | 否 |
| `uiEntries` | 数组 | 64 | 仅 `handler` 入口 |
| `dashboards` | 数组 | 2 | 是（`dashboard.invoke`） |
| `modes` | 数组 | 16 | 否 |
| `providers` | 数组 | 64 | 否（启用时宿主按清单写入） |
| `languages` | 数组 | 16 | 否 |
| `completions` | 数组 | 16 | 否 |
| `languageServers` | 数组 | 16 | 否 |
| `shizuku` / `ssh` / `backup` / `modelAccess` | 授权对象 | 各 1 | 否 |
| `overlay` | 对象 | 1（≤ 3 个浮层） | 否 |
| `configPage` | 字符串 | 1 | 否 |
| `styleTokens` | 对象 | 22 字段 | 否 |
| `themes` | 数组 | 1–8（仅纯主题插件） | 否（纯 JSON + 资产，不能混入其他贡献） |

数组项的 `id` 统一用 `^[A-Za-z][A-Za-z0-9_-]{0,63}$`，同一数组内不能重复。

### runtime

```json
{
  "type": "javascript",
  "entry": "dist/main.js",
  "command": ["node", "--max-old-space-size=256", "dist/main.js"],
  "dependencies": { "tool": "npm", "file": "package.json" },
  "resident": true
}
```

- `type` 只能是 `javascript`（默认 `node <entry>`）或 `python`（默认 `python3 <entry>`）。
- `command` 1–16 段，每段 ≤ 200 字符，不能以 `/` 开头、不能含 `..`；直接 `execve`，不经 shell。
- `dependencies.tool` 为 `npm` 时 `file` 必须是 `.json`，为 `pip` 时必须是 `.txt`；`tool` 为 `npm` 时实际安装命令由插件页右上角设置里的「插件依赖包管理器」决定（默认 npm，可切换 pnpm，老用户默认 npm），`pip` 不受影响。
- `resident: true` 的进程不参与 10 分钟空闲回收，但停用 / 卸载 / 版本替换 / App 退出仍会关闭。
- 运行时入口上限 **2 MiB**。

### 14 个宿主槽位

`settings.general`、`settings.ai`、`settings.environment`、`settings.permissions`、`settings.data`、`settings.help`、`drawer.footer`、`chat.header.menu`、`chat.input.toolbar`、`chat.welcome`、`chat.session.menu`、`files.tree.menu`、`editor.selection.menu`、`backup.data`。

- `page` 与 `handler` 必须且只能出现一个；`backup.data` 两者都不接受。
- 设置页槽位只接受页面；文件树 / 编辑器选区 / `chat.input.toolbar` 只接受动作；`backup.data` 必须配合 `contributes.backup` 与 `backup.export.before`。
- `chat.input.toolbar` 动作走 `ui.invoke`，聊天页会带当前会话 `context`；动作可返回 Adaptive Card（整体返回或放在 `card` 字段），宿主用无固定标题的底部弹层渲染，卡片内 `submit` 按钮以同一 handler 回调并带 `kind` / `action` / `formValues` / `context`；弹层打开期间跟随自动刷新时机静默重拉。
- 同一插件在每个槽位最多 2 个入口（`backup.data` 为 1）。

### Hook 的 35 个事件

- 观察型（30 个）：`app.started`、`app.foreground.changed`、`workspace.changed`、`chat.session.created`、`chat.session.selected`、`chat.session.deleted`、`chat.session.rewound`、`chat.model.changed`、`chat.mode.changed`、`chat.reasoning_effort.changed`、`chat.messages.changed`、`chat.queue.changed`、`chat.message.edited`、`chat.messages.deleted`、`chat.approval.changed`、`provider.model.added`、`provider.model.removed`、`agent.run.started`、`agent.run.finished`、`agent.request.started`、`agent.request.finished`、`agent.tool.started`、`agent.tool.finished`、`agent.compaction`、`plugin.installed`、`plugin.uninstalled`、`plugin.enabled`、`plugin.disabled`、`backup.export.before`、`backup.import.finished`。
- 改写型（必须 `mode: "transform"`，4 个）：`agent.tool.before`、`agent.tool.after`、`agent.http.before`、`chat.message.display`。
- 代审核（必须 `mode: "review"`）：`agent.permission.review`。
- 备份：`backup.export.before`、`backup.import.finished`，必须同时声明 `contributes.backup`。
- `chat.message.display` 需用户在插件详情打开「聊天展示授权」，只改展示不改数据库；返回 `{replacements:[{token,text}]}`，且 token 必须是 `{{AICODE_REDACT:<本插件ID>:<id>}}`，单插件 2 秒 / 合计 3 秒。
- `provider.model.added` / `provider.model.removed` 只在用户保存插件提供商的模型列表且新增/移除模型时触发，只发给拥有该提供商的插件自身，不推送到页面。

### 授权耦合

| 调用的接口 | 必须声明 |
|---|---|
| `host.shizuku.*` | `contributes.shizuku` |
| `host.ssh.*` | `contributes.ssh` |
| `host.model.*` | `contributes.modelAccess` |
| `host.sessionSource.*` / `host.sessions.*`（除 `requestQuestion` / `cancelQuestion`） | `contributes.sessionSources` 或 `contributes.sessions` |
| `host.workspaces.*` | `contributes.executionBackends`（且 `backendId` 属于本插件） |
| `host.workflows.readAttachment` | `contributes.workflows`（`attachments: true` 且在该轮次内） |
| `host.overlay.*` / `aicode.overlay.*` | `contributes.overlay` |
| `backup.*` hook | `contributes.backup` |

### 包与发布限制

| 项目 | 限制 |
|---|---|
| zip 安装包 | ≤ 64 MiB；解压后 ≤ 128 MiB |
| 文件数 | ≤ 2000；单文件 ≤ 32 MiB |
| 包内路径 | 相对、≤ 200 字符、≤ 8 层，不含 `..` / 反斜杠 / 控制字符 |
| 商店下载包 | 压缩后 ≤ 16 MiB |
| 商店资源名 | `{id}_{version}.zip`，挂在 GitHub Release 资产上 |
| 商店一致性 | 清单 `publisher` = 索引 `author`；清单 `repository` = 索引 `repository` |
| 页面类 HTML | configPage / uiEntries 页面 / overlay 页面 / `workspaceTools.pageFile` 均 ≤ 2 MiB |
| 编辑器补全词表 | ≤ 256 KiB |

### 近期新增能力速查（30e456a～7569392）

- **二进制 IPC**：`AICODE_IPC_SOCKET` / `AICODE_IPC_TOKEN`，SDK `definePlugin()` 自动建 `PluginIpcServer`、发 `ipc.ready`，握手后 `hostCall` / `emit` 走 IPC；支持二进制结果、流式 `AsyncIterable`、`uploadBinary` 与 NDJSON 自动回退。详见 [binary-ipc.md](references/binary-ipc.md)。
- **自定义面板与输入工具栏**：`contributes.dashboards`（≤2 项，字段仅 `id` / `handler` / `refreshOn`，无 `title`）与 `chat.input.toolbar` 槽位；`dashboard.invoke` / `ui.invoke` 的 handler 接收 `context`，返回 Adaptive Card（`null` 表示本次不展示并让出面板位置）；面板 `dashboard.invoke` 渲染 15 秒、回调 30 秒，`ui.invoke` 动作入口单次 120 秒，卡片 ≤1 MiB、表单 ≤256 KiB。面板默认不占位，首次返回卡片后才出现；刷新时若已有上一张成功卡片会保留展示并在顶行右侧转圈，不收起已展开正文。详见 [manifest.md](references/manifest.md)、[runtime-tools.md](references/runtime-tools.md) 与 [pages-slots.md](references/pages-slots.md)。
- **Adaptive Card 与 SDK `Card`**：根对象支持 `gap` / `compact`；`TextBlock.strike`、`Badge.size` / `border`、`Container.border`、`ColumnSet.verticalContentAlignment`、`FactSet.gap`、`Divider` 的 `None`、Row 的 `flex` 布局；内置 297 个图标（Feather 286 个 + 11 个 Lucide 补充）与自定义 SVG `path` / `viewBox`；SDK 导出 `Card` 构建器（`Card.build`、`text` / `row` / `column` / `container` / `icon` / `svg` / `badge` / `input` 等）。详见 [runtime-tools.md](references/runtime-tools.md)。
- **SDK 方法**：`SUPPORTED_METHODS` 已含 `tool.invoke` / `hook.invoke` / `ui.invoke` / `dashboard.invoke` / `backend.invoke` / `workflow.invoke` / `sessions.invoke`；新增 `workspaces`、`sessions`、`workflows.readAttachment`、`emitWorkflowEvent`、`createEventCoalescer`、`githubMirror`、`githubUrl`、`PluginIpcServer`、`PluginRequestContext` 等导出。
- **新版会话源**：`contributes.sessions`（`sessions.invoke`，`readMessages` 必填）与旧版 `sessionSources` 并存；`refresh` / `readMessages` / `readAttachment` / `createSession` / `deleteSession` / `renameSession` / `pinSession` 均已接通，`watchMessages` 仅作为通知调用，打开发送仍不支持。详见 [sessions.md](references/sessions.md)。
- **主题包**：`contributes.themes` 加载 `schemaVersion: 1` 的 JSON 规格（`app` / `icons` / `glyphs` / `iconColors` / `terminal` / `editor` / `background`），支持设置中按槽位选择；1–8 项且必须为纯主题包（不能带 runtime 或其它贡献）。详见 [themes.md](references/themes.md)。
- **执行后端**：能力位按清单透传；新增 `execStream`（二进制流）、`execHealth`、`readStream` / `writeStream` 二进制文件流、`permissions` / `fingerprint` 文件操作；`workspaceList/Create/Delete/Select` 均已接入宿主工作区生命周期。详见 [execution-backends.md](references/execution-backends.md)。
- **工作流**：`startTurn` 新增 `providerId` / `model` / `reasoningEffort` 与最多 20 条 `recentMessages`；附件同时收集普通文件与图片；SDK 支持异步生成器流式事件；二进制流超时 30 分钟（NDJSON 回退 300 秒）。详见 [workflows.md](references/workflows.md)。
- **依赖机制与镜像**：`runtime.dependencies` 的 Node.js 依赖默认用 npm，可在插件页右上角设置切换为 pnpm（老用户默认 npm；切换只影响后续依赖准备和开发构建）；环境安装会在包含 Node.js 时自动安装 pnpm。npm / pip 仍缓存在 `dependencies/<pluginId>/<fingerprint>` 并链接 `node_modules` / `.venv`；选择 pnpm 时在 staging 执行 `pnpm install --prod --no-frozen-lockfile`（有 `package-lock.json` 且无 `pnpm-lock.yaml` 时先 `pnpm import`），成功后把 `node_modules` 直接移入插件安装目录并写入 `.aiverse-pnpm-fingerprint`，复用容器全局 pnpm store 硬链接、不再写宿主依赖缓存。选择 pnpm 但缺少或不可执行时会先用现有 npm 自动安装固定版本 `pnpm@10` 并校验 `pnpm --version`（再尝试 corepack 准备 pnpm 10），失败才提示切回 npm；pnpm 12 起原生二进制在 Android PRoot 容器内可能无法执行。插件进程新增 `AICODE_PLUGIN_VERSION` 与可选的 `AICODE_GITHUB_MIRROR`。
- **编辑器动作 edits**：`editor.selection.menu` 动作可返回 `{message, edits:[{startLine,startColumn,endLine,endColumn,newText}]}` 回写编辑器（1 基、end 半开，≤100 条，版本/越界/重叠整批拒绝）。详见 [pages-slots.md](references/pages-slots.md)。
- **聊天展示授权**：`chat.message.display` 改为真实可用的 transform 事件，需用户授权，只替换本插件 `{{AICODE_REDACT:<pluginId>:...}}` 占位符。详见 [hooks.md](references/hooks.md)。
- **观察事件补齐**：`workspace.changed` / `chat.model.changed` / `chat.mode.changed` / `chat.approval.changed` / `plugin.installed` 带 `previous*` 等完整字段；`chat.*` 只派发当前工作区会话，`chat.messages.changed` 80ms 合并；页面 `aicode.events.on` 可收到 14 个只读观察事件（仅当前可见且属于当前工作区的页面，隐藏丢弃不排队）。详见 [hooks.md](references/hooks.md) 与 [pages-slots.md](references/pages-slots.md)。
- **备份页数据槽**：`backup.data` 已挂载到备份页「选择导出数据」，需 `contributes.backup` + `backup.export.before`，授权后可勾选并参与导出/还原；备份导出单文件 ≤ 8 MiB、单插件 ≤ 64 MiB，宿主在读取前与读取过程中限流。详见 [hooks.md](references/hooks.md)。
- **静态 providers**：`contributes.providers` 由宿主在启用时直接写入，无需 `runtime`；只有运行时 `host.providers.register` / 改端口 / 补模型 / 维护 Key 才需要进程。详见 [manifest.md](references/manifest.md)。
- **工作区工具抽屉接入**：右侧「项目工具」抽屉与「全部工具」库打通，把插件 `workspaceTools` 添加到当前项目后点击即可加载 `pageFile`；项目配置存 `<工作区>/.aiverse/tools.json`，插件停用、开发版重建 / 登记中、卸载或更新期间不再提供的工具只在抽屉中隐藏，不从 `tools.json` 删除，插件恢复提供并启用后重新显示；`tools.json` 读取失败时拒绝写入覆盖。工作区工具页面全屏显示，宿主不渲染标题栏，页面自绘顶部栏与关闭按钮（`aicode.ui.close()`），底部按 `--aicode-safe-area-bottom` 留安全区。
- **插件自定义工作模式**：`contributes.modes`（≤16 项，无需 runtime）定义名称、图标、基础权限（`build`/`plan`/`expert`，拒绝 `auto`）、包内 `.md` 提示词与工具白名单/黑名单；出现在聊天模式菜单「插件模式」分组，会话保存 `<插件ID>:<局部ID>`，插件停用时回退基础模式；配置页可写 `data://modes.json` 覆盖默认值。详见 [manifest.md](references/manifest.md)。
- **气泡样式令牌**：`styleTokens` 与 `aicode.style.setTokens` 新增 `userBubbleStyle` / `assistantBubbleStyle`，取值与 App「聊天气泡」相同的 9 个样式 id（`no_bubble`、`classic_outline`、`soft_shadow`、`minimal_white`、`dark_mode`、`comic`、`fresh_green`、`heartbeat`、`original`）。详见 [manifest.md](references/manifest.md) 与 [pages-slots.md](references/pages-slots.md)。
- **兼容接口补齐**：`host.ports.*` 采用官方 `{port, localPort?, host?} → {id, localPort, remoteHost, remotePort, url, direct}` 形状并兼容旧字段；`host.sessions.upsert` 改为按 `sessionId` 增量新增/覆盖（`replaceAll` 才整体替换）；`host.terminal.poll` 在命令结束后返回 `state: "finished"` 与真实 `exitCode`（被停止为 `cancelled`）。
- **外部会话工作流回合**：`refresh` / `upsert` 会话行新增 `workflowId`（同插件工作流）与可选 `mode`（插件声明的初始模式，忽略大小写）；绑定时发消息优先由宿主执行 `startTurn`，流式事件投影到覆盖层；用户提问、assistant、tool 消息都持久化到 App 私有 `plugin-workflow-messages` 覆盖存储，并与插件回放按 id 或同角色同正文去重合并；删除外部会话或卸载插件会清理覆盖消息；不支持附件的插件工作流会在附件入口/入队前拒绝附件并保留草稿。详见 [sessions.md](references/sessions.md) 与 [workflows.md](references/workflows.md)。
- **插件导入**：「设置 → 插件 → 右上角 +」支持本地 zip，也支持从 GitHub 仓库（`owner/repo`、仓库地址或 releases / tree / blob / issues / pulls 子页）读取非草稿 Release 里的 `{id}_{version}.zip` 资产（Release 标记为预发布或版本带预发布后缀时按预发布版处理，同 ID 取最高版本，正式版优先，全部为预发布版时才回退），或直接粘贴插件包 / Release 资产 `http(s)` 直链，也支持在文件管理器「打开方式」打开 zip 或由其它应用分享 zip 给 AiVerse；下载后校验包内清单 `id` / `version` 与所选 Release 资产一致且 `repository` 与本次输入的仓库一致，不一致按 `CONTENT_INVALID` 拒绝，不进入预览；多个插件时列出选择，非官方仓库会显示第三方代码风险提示。详见 [packaging-release.md](references/packaging-release.md)。
- **插件开发模式**：`~/.aiverse/plugin-dev/<目录>` 直接登记运行、不再打临时 zip；开发版记录 ID 带 `dev-` 前缀（清单裸 ID 仍不能以 `dev-` 开头），与已安装版本数据、ID 互相独立、可同时启用；只有启用中的开发版才注入「已安装」列表并接管同 ID 正式插件展示（带 `dev` 徽章），「开发中」与「已安装」共享同一个启停开关，关闭开关即撤回注入、同 ID 正式版重新露出但开发版数据保留；详情页已登记时提供「重载」与「卸载」，卸载只移除开发版登记和数据、不删源码；尚未登记的项目开启时先按插件页右上角设置里的「插件依赖包管理器」在项目目录安装依赖（默认 npm 执行 `npm install --no-audit --no-fund`；切换为 pnpm 时有 `package-lock.json` 且无 `pnpm-lock.yaml` 时先 `pnpm import`，再执行 `pnpm install --no-frozen-lockfile`），有 `build` 脚本时执行 `npm run build`（pnpm 为 `pnpm run build`；本地页面开发服务器可用时跳过页面构建），再登记并启用；已登记项目关闭后再开启只切换启用状态，不会重复安装依赖或构建；保存源码自动重载（需要构建时先构建再重载）；本地容器有 `src/pages/*.html` 时由 `http://127.0.0.1:<端口>` Vite 开发服务器托管页面并热更新，远程 SSH 用构建产物；开发版支持主题包插件，宿主直接读取开发目录中的主题 JSON 与资产并预处理到独立缓存（不修改源码目录），可按槽位选择，主题包清单仍须为纯主题插件；详情页没有「准备依赖」按钮。详见 [packaging-release.md](references/packaging-release.md)。
- **观察事件补全**：观察事件补齐至 30 个（总数 35）：新增 `chat.session.deleted`、`chat.session.rewound`、`chat.message.edited`、`chat.messages.deleted`、`chat.reasoning_effort.changed`、`chat.queue.changed`；`chat.session.created` 的 `source` 为 `user` / `plugin` / `subagent`，`chat.mode.changed` 的 `source` 为 `user` / `agent` / `goal`；payload 带 `sessionSource`（`local` / `external`），外部会话事件另带 `pluginId`、`sourceKey`；`chat.reasoning_effort.changed` 同时覆盖本地会话与外部会话（外部会话在聊天页切换档位时更新摘要并派发）；外部会话支持 8 类会话/消息事件，页面可收到 14 个只读观察事件（`chat.queue.changed` 仅本地会话队列、不携带正文，队列详情用 `listQueuedMessages`；`provider.model.*` 只走 Hook，不推页面）。详见 [hooks.md](references/hooks.md) 与 [pages-slots.md](references/pages-slots.md)。
- **提供商模型事件**：用户保存插件提供商配置时按模型增删比较派发 `provider.model.added` / `provider.model.removed`，载荷 `{providerId, model, source:"user"}`，只派发给拥有该提供商的插件自身。详见 [hooks.md](references/hooks.md)。
- **工作区默认模型**：新增宿主方法 `host.workspaces.setDefaultModel` 与 SDK `workspaces.setDefaultModel(backendId, providerId, model, workspaceId?)`（需 `executionBackends`，providerId 必须属于本插件）；支持工作区级与后端级默认，新建会话/空会话回退与 Agent 解析 provider 时优先于全局默认；插件卸载或移除后端时清理。详见 [execution-backends.md](references/execution-backends.md) 与 [host-api.md](references/host-api.md)。
- **插件日志**：宿主默认记录每个插件与 App 的交互（进程启停、stderr、工具/Hook/槽位调用与耗时、页面与浮层宿主调用及错误码、页面 `console.error/.warn`、主框架加载失败），统一 tag 为 `plugin:<id>`；插件详情右上角日志按钮只看该插件；SDK `log()`、页面 `aicode.log.write`、handler `logs` 与宿主记录共用该 tag。详见 [packaging-release.md](references/packaging-release.md)。
- **主题包独占与密钥保护**：声明非空 `contributes.themes` 时清单必须是纯主题插件（1–8 项，禁止 `runtime` / `configPage` / 其它贡献）；`host.secrets.set/delete` 遇到损坏或不支持 schema 的存储文件返回 `STORAGE_FAILED`，不覆盖原数据。详见 [themes.md](references/themes.md) 与 [host-api.md](references/host-api.md)。
- **聊天队列与附件**：`host.chat.sendMessage` 新增可选 `interject`（默认 false；会话忙碌时默认入队等待，`true` 改为用户插话搭车送达），返回 `{sessionId, messageId, accepted}`；`createSession` 的 `mode` 支持 `build` / `plan` / `auto`；新增 `listQueuedMessages`、`cancelMessage`、`editMessage`、`sendFile`、`getDraft`；`getRunState` 返回新增 `queuedCount`；`sendFile` / `sendMessage` 等需要聊天页存活（`CHAT_UI_UNAVAILABLE`），`getDraft` 不要求聊天页存活。页面 `aicode.chat` 同步支持（无 `setModel`，共 22 个方法）。详见 [host-api.md](references/host-api.md) 与 [pages-slots.md](references/pages-slots.md)。
- **按请求执行通道**：`host.fs.*` 全部 11 个方法、`host.bash`、`host.terminal.run`、`host.chat.sendFile`、`host.ui.openFile` 与页面 `aicode.fs.*` / `aicode.fs.watch` / `aicode.bash` / `aicode.terminal.run` / `aicode.chat.sendFile` / `aicode.ui.openFile` 支持可选 `channel`（`follow` 默认 / `local` / `remote`）；只影响本次调用，不修改全局执行模式；非远程模式显式 `remote` 报 `CHANNEL_UNAVAILABLE`，非法值 `PARAM_INVALID`；远程模式下显式 `local` 不绑定本地工作区，工作区根回退到本地容器 HOME；`terminal.run` 创建的标签绑定创建时的通道。详见 [host-api.md](references/host-api.md) 与 [pages-slots.md](references/pages-slots.md)。
- **本地调试桥与页面/系统接口**：开发者侧载时通过 `~/.aiverse/lib/plugin-dev/dev-cli.mjs` 使用本地调试桥（`status` / `invoke` / `logs` / `reload` / `page` / `test`），支持 `--host-mocks` 与 fixture 测试，详见 [dev-debug.md](references/dev-debug.md)。新增 `host.chat.getDraft`、`host.ui.openFile`、`host.ui.pickFile` 及同名页面封装 `aicode.chat.getDraft` / `aicode.ui.openFile` / `aicode.ui.pickFile`；`host.shizuku.exec` / `aicode.shizuku.exec` 支持 `push` / `pull` 与宿主临时目录互传文件；`app.info()`、页面与浮层 `context()` 增加 `pluginApi`；全屏插件页支持 `--aicode-safe-area-bottom` 底部安全区。详见 [host-api.md](references/host-api.md) 与 [pages-slots.md](references/pages-slots.md)。

---

## 交付前检查清单

- [ ] 每个 `tools[].handler` 都在真机调用成功。
- [ ] 清单里调用的 `host.*` 都在 `host-api.md` 的 113 个方法内且已声明对应授权；SDK 0.3.0 已放行 7 种 invoke 方法。
- [ ] 页面在 WebView 里能加载，相对资源无 404；`aicode` 桥调用有 `try/catch`。
- [ ] 所有需要 `purpose` 的授权型贡献（Shizuku、SSH、浮层、备份、模型）都写了用途；浮层另需 App 的系统悬浮窗权限，首次创建会自动记录授权。
- [ ] 版本号已递增，`repository` 与商店条目一致，zip 命名符合 `{id}_{version}.zip`；`plugin_release.ts --check` 通过（内含清单校验；id 小写、第一段 = `publisher`、不是 `aiverse`）。
- [ ] 包里没有 `node_modules`、`.git`、测试数据、真实 Key。

## 官方资料

- 插件开发总览：<https://www.aivapp.cn/advanced/plugin/>
- 快速开始：<https://www.aivapp.cn/advanced/plugin/quick-start>
- 入门与交付：<https://www.aivapp.cn/advanced/plugin/start>
- 清单参考：<https://www.aivapp.cn/advanced/plugin/manifest>
- 贡献与授权：<https://www.aivapp.cn/advanced/plugin/contributions>
- 运行时协议：<https://www.aivapp.cn/advanced/plugin/runtime>
- 宿主 API：<https://www.aivapp.cn/advanced/plugin/host-api>
- 页面桥与槽位：<https://www.aivapp.cn/advanced/plugin/page>
- 模型句柄与流式调用：<https://www.aivapp.cn/advanced/plugin/model-handles>
- 外部会话源协议：<https://www.aivapp.cn/advanced/plugin/session>
- Shizuku 与插件提供商：<https://www.aivapp.cn/advanced/plugin/shizuku-providers>
- 技能、子代理与 MCP：<https://www.aivapp.cn/advanced/plugin/skills-agents-mcp>
- 系统浮层：<https://www.aivapp.cn/advanced/plugin/overlay>
- 生命周期 Hooks：<https://www.aivapp.cn/advanced/plugin/hooks>
- 本地调试桥：<https://www.aivapp.cn/advanced/plugin/dev-debug>
- 打包与排错：<https://www.aivapp.cn/advanced/plugin/packaging>
- 插件索引仓库：<https://github.com/yhdmgf/aiverseRules>
- 官方插件源码与发布工作流示例：<https://github.com/yhdmgf/aiverse-plugins>
- SDK 与示例插件：<https://www.aivapp.cn/advanced/plugin/sdk>
- 示例插件（20 个，含 `chat-display`、`editor-actions`、`editor-completions`、`language-demo`、`lsp-gopls`、`lsp-intelephense`、`theme-demo`、`dashboard-demo`、`backup-helper` 等）：<https://github.com/yhdmgf/AiVerse/tree/main/plugins/samples>
- 商店仓库：<https://github.com/yhdmgf/aiverseRules>

> 官网没有 `plugin-dev` 单页；插件文档都在 `/advanced/plugin/` 下，路径不带 `/docs` 前缀。
