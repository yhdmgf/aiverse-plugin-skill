---
name: aiverse-plugin-skill
description: "AiVerse 插件开发工具：plugin.json 清单 + JSON-RPC/二进制 IPC 进程运行时 + WebView 页面桥。用于开发 AiVerse 工具、Hook、外部会话源、主题包插件、执行后端、Agent 工作流、技能/子代理、MCP、编辑器语法与补全、LSP、插件页面、设置页、系统浮层与样式插件；含清单校验、侧载打包与商店发布前检查。适配 AiVerse main（插件 API 1.1.0，已对齐 ed5707c 源码）。"
---

# AiVerse 插件开发指南

开发 AiVerse App 的插件。一个插件是一个 zip 包，根目录必须有 `plugin.json`，宿主只加载清单里声明过的内容：**写错字段名、漏声明授权、引用文件不存在，安装阶段就会拒绝**，不会「部分生效」。

适配 AiVerse `main`（插件 API `1.1.0`，源码基线 `7569392`，2026-12-21）。本指南的字段、上限与行为**以宿主源码 `feature/plugins/`、`core/theme/` 与 `plugins/sdk` 为准**；官网 docs-site 已同步到 PR #769 / #770，PR #771 的新增事件与默认模型接口差异见文末「官网 docs-site 差异」。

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
| 工作区工具抽屉 | `workspaceTools` | 否 | 是 |
| 设置页 / 菜单动作 / 空态卡片 | `uiEntries` | 仅 `handler` 入口 | 取决于入口 |
| 插件详情里的配置界面 | `configPage` | 否 | 是 |
| App 外悬浮窗 | `overlay` | 否 | 是 |
| 编辑器语法、补全、LSP | `languages`、`completions`、`languageServers` | 否 | 否 |
| 纯外观（配色、圆角、透明度） | `styleTokens` | 否 | 否 |
| 整套主题包（应用/图标/终端/编辑器/背景） | `themes` | 否 | 否 |
| 接本机模型网关（仅静态声明） | `providers` | 否 | 否 |
| 接本机模型网关（改端口 / 补模型 / Key） | `providers` + 运行时 `host.providers.register` | 是 | 否 |

> [!NOTE]
> - `contributes` 可以整体省略，例如只写顶层 `styleTokens` 的纯外观插件。
> - 只要声明了 `tools`、`hooks`、`sessionSources`、`sessions`、`executionBackends`、`workflows`，或任一 `uiEntries` 带 `handler`，就必须提供 `runtime`；`themes`、`skills`、`agents`、`mcp`、`styleTokens` 等不需要。
> - 宿主对 `contributes` 的键做白名单校验；多余键按 `UNSUPPORTED_CONTRIBUTION` 拒绝安装。

---

## 标准开发流程

1. **定能力边界**：列出要用到的贡献类型，先写「最小可用清单」，不要一上来铺满所有字段。
2. **写 `plugin.json`**：按 manifest 参考逐个字段对照；`id` 用 `发布者.插件名`，`publisher` 必须等于第一段，`engines.pluginApi` 至少 `^1.1.0`。
3. **实现进程侧**（如需要）：`runtime` 指向构建产物；handler 用宿主约定的键名；只通过 `hostCall('host.x.y', params)` 访问宿主。
4. **实现页面侧**（如需要）：页面是普通 HTML，经 `/__aicode/aicode.js` 注入的 `aicode` 对象调用宿主；资源一律相对路径。
5. **构建**：TypeScript 用 esbuild 打成单文件；页面用 Vite 打成自包含 HTML（或至少把资源一起放进包）。
6. **本地门禁**：`node skills/aiverse-plugin-skill/scripts/plugin_release.ts ./my-plugin --check`——先做完整清单/包校验（字段、引用文件、上限、重名、路径），再按商店索引 schema 预检条目，全都通过才放行；不联网、不推送。
7. **真机验证**：侧载到 App 里验证 handler、页面、授权弹窗与权限边界（静态检查替代不了真机 WebView 与 Shizuku 行为）。侧载目录固定是 `~/.aiverse/plugin-dev/<目录名>/`（不是 `~/.aicode/plugin-dev`），并在插件页「开发中」标签里出现；**若该目录不存在、或插件页只有「已安装」「商店」两个标签，说明「开发者侧载」没开——提示用户打开 设置 → 插件 → 右上角 ⚙ 设置，启用「开发者侧载」，再 `mkdir -p ~/.aiverse/plugin-dev/<目录名>`**。静态检查替代不了真机 WebView 与 Shizuku 行为。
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

- 清单校验（`--check` 第一步）：白名单字段、`id`/`publisher` 正则、semver 与 `pluginApi` 范围、本地化文本、图标、runtime、23 类贡献（含 `executionBackends` / `workflows` / `sessions` / `themes`）、槽位组合、Hook 事件与模式、`styleTokens`、引用文件存在性与大小、包内路径与重名；通过时输出清单 SHA-256。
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

### `contributes` 的 23 个键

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
| `providers` | 数组 | 64 | 否（启用时宿主按清单写入） |
| `languages` | 数组 | 16 | 否 |
| `completions` | 数组 | 16 | 否 |
| `languageServers` | 数组 | 16 | 否 |
| `shizuku` / `ssh` / `backup` / `modelAccess` | 授权对象 | 各 1 | 否 |
| `overlay` | 对象 | 1（≤ 3 个浮层） | 否 |
| `configPage` | 字符串 | 1 | 否 |
| `styleTokens` | 对象 | 20 字段 | 否 |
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
- `dependencies.tool` 为 `npm` 时 `file` 必须是 `.json`，为 `pip` 时必须是 `.txt`。
- `resident: true` 的进程不参与 10 分钟空闲回收，但停用 / 卸载 / 版本替换 / App 退出仍会关闭。
- 运行时入口上限 **2 MiB**（`PluginContentLoader.MAX_RUNTIME_BYTES`）。

### 13 个宿主槽位

`settings.general`、`settings.ai`、`settings.environment`、`settings.permissions`、`settings.data`、`settings.help`、`drawer.footer`、`chat.header.menu`、`chat.welcome`、`chat.session.menu`、`files.tree.menu`、`editor.selection.menu`、`backup.data`。

- `page` 与 `handler` 必须且只能出现一个；`backup.data` 两者都不接受。
- 设置页槽位只接受页面；文件树 / 编辑器选区只接受动作；`backup.data` 必须配合 `contributes.backup` 与 `backup.export.before`。
- 同一插件在每个槽位最多 2 个入口（`backup.data` 为 1）。

### Hook 的 34 个事件

- 观察型（29 个）：`app.started`、`app.foreground.changed`、`workspace.changed`、`chat.session.created`、`chat.session.selected`、`chat.session.deleted`、`chat.session.rewound`、`chat.model.changed`、`chat.mode.changed`、`chat.reasoning_effort.changed`、`chat.messages.changed`、`chat.message.edited`、`chat.messages.deleted`、`chat.approval.changed`、`provider.model.added`、`provider.model.removed`、`agent.run.started`、`agent.run.finished`、`agent.request.started`、`agent.request.finished`、`agent.tool.started`、`agent.tool.finished`、`agent.compaction`、`plugin.installed`、`plugin.uninstalled`、`plugin.enabled`、`plugin.disabled`、`backup.export.before`、`backup.import.finished`。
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
- **SDK 方法**：`SUPPORTED_METHODS` 已含 `tool.invoke` / `hook.invoke` / `ui.invoke` / `backend.invoke` / `workflow.invoke` / `sessions.invoke`；新增 `workspaces`、`sessions`、`workflows.readAttachment`、`emitWorkflowEvent`、`createEventCoalescer`、`githubMirror`、`githubUrl`、`PluginIpcServer`、`PluginRequestContext` 等导出。
- **新版会话源**：`contributes.sessions`（`sessions.invoke`，`readMessages` 必填）与旧版 `sessionSources` 并存；`refresh` / `readMessages` / `readAttachment` / `createSession` / `deleteSession` / `renameSession` / `pinSession` 均已接通，`watchMessages` 仅作为通知调用，打开发送仍不支持。详见 [sessions.md](references/sessions.md)。
- **主题包**：`contributes.themes` 加载 `schemaVersion: 1` 的 JSON 规格（`app` / `icons` / `iconColors` / `terminal` / `editor` / `background`），支持设置中按槽位选择；1–8 项且必须为纯主题包（不能带 runtime 或其它贡献）。详见 [themes.md](references/themes.md)。
- **执行后端**：能力位按清单透传；新增 `execStream`（二进制流）、`execHealth`、`readStream` / `writeStream` 二进制文件流、`permissions` / `fingerprint` 文件操作；`workspaceList/Create/Delete/Select` 均已接入 `WorkspaceRepository`。详见 [execution-backends.md](references/execution-backends.md)。
- **工作流**：`startTurn` 新增 `providerId` / `model` / `reasoningEffort` 与最多 20 条 `recentMessages`；附件同时收集普通文件与图片；SDK 支持异步生成器流式事件；二进制流超时 30 分钟（NDJSON 回退 300 秒）。详见 [workflows.md](references/workflows.md)。
- **依赖缓存与镜像**：`runtime.dependencies` 按依赖清单/锁文件指纹缓存到 `dependencies/<pluginId>/<fingerprint>` 并链接 `node_modules` / `.venv`；插件进程新增 `AICODE_PLUGIN_VERSION` 与可选的 `AICODE_GITHUB_MIRROR`。
- **编辑器动作 edits**：`editor.selection.menu` 动作可返回 `{message, edits:[{startLine,startColumn,endLine,endColumn,newText}]}` 回写编辑器（1 基、end 半开，≤100 条，版本/越界/重叠整批拒绝）。详见 [pages-slots.md](references/pages-slots.md)。
- **聊天展示授权**：`chat.message.display` 改为真实可用的 transform 事件，需用户授权，只替换本插件 `{{AICODE_REDACT:<pluginId>:...}}` 占位符。详见 [hooks.md](references/hooks.md)。
- **观察事件补齐**：`workspace.changed` / `chat.model.changed` / `chat.mode.changed` / `chat.approval.changed` / `plugin.installed` 带 `previous*` 等完整字段；`chat.*` 只派发当前工作区会话，`chat.messages.changed` 80ms 合并；页面 `aicode.events.on` 可收到 13 个只读观察事件（仅当前可见且属于当前工作区的页面，隐藏丢弃不排队）。详见 [hooks.md](references/hooks.md) 与 [pages-slots.md](references/pages-slots.md)。
- **备份页数据槽**：`backup.data` 已挂载到备份页「选择导出数据」，需 `contributes.backup` + `backup.export.before`，授权后可勾选并参与导出/还原；备份导出单文件 ≤ 8 MiB、单插件 ≤ 64 MiB，宿主在读取前与读取过程中限流。详见 [hooks.md](references/hooks.md)。
- **静态 providers**：`contributes.providers` 由宿主在启用时直接写入，无需 `runtime`；只有运行时 `host.providers.register` / 改端口 / 补模型 / 维护 Key 才需要进程。详见 [manifest.md](references/manifest.md)。
- **工作区工具抽屉接入**：右侧「项目工具」抽屉与「全部工具」库打通，把插件 `workspaceTools` 添加到当前项目后点击即可加载 `pageFile`；项目配置存 `<工作区>/.aiverse/tools.json`，插件停用 / 卸载 / 更新后不再提供的工具会自动从项目配置清理。
- **兼容接口补齐**：`host.ports.*` 采用官方 `{port, localPort?, host?} → {id, localPort, remoteHost, remotePort, url, direct}` 形状并兼容旧字段；`host.sessions.upsert` 改为按 `sessionId` 增量新增/覆盖（`replaceAll` 才整体替换）；`host.terminal.poll` 在命令结束后返回 `state: "finished"` 与真实 `exitCode`（被停止为 `cancelled`）。
- **外部会话工作流回合**：`refresh` / `upsert` 会话行新增 `workflowId`（同插件工作流）与可选 `mode`（插件声明的初始模式，忽略大小写）；绑定时发消息优先由宿主执行 `startTurn`，流式事件投影到覆盖层；用户提问、assistant、tool 消息都持久化到 App 私有 `plugin-workflow-messages` 覆盖存储，并与插件回放按 id 或同角色同正文去重合并；删除外部会话或卸载插件会清理覆盖消息；不支持附件的插件工作流会在附件入口/入队前拒绝附件并保留草稿。详见 [sessions.md](references/sessions.md) 与 [workflows.md](references/workflows.md)。
- **观察事件补全**：观察事件补齐至 29 个（总数 34）：新增 `chat.session.deleted`、`chat.session.rewound`、`chat.message.edited`、`chat.messages.deleted`、`chat.reasoning_effort.changed`；`chat.session.created` 的 `source` 为 `user` / `plugin` / `subagent`，`chat.mode.changed` 的 `source` 为 `user` / `agent` / `goal`；payload 带 `sessionSource`（`local` / `external`），外部会话事件另带 `pluginId`、`sourceKey`；`chat.reasoning_effort.changed` 同时覆盖本地会话与外部会话（外部会话在聊天页切换档位时更新摘要并派发）；外部会话支持 8 类会话/消息事件，页面可收到 13 个只读观察事件（`provider.model.*` 只走 Hook，不推页面）。详见 [hooks.md](references/hooks.md) 与 [pages-slots.md](references/pages-slots.md)。
- **提供商模型事件**：用户保存插件提供商配置时按模型增删比较派发 `provider.model.added` / `provider.model.removed`，载荷 `{providerId, model, source:"user"}`，只派发给拥有该提供商的插件自身。详见 [hooks.md](references/hooks.md)。
- **工作区默认模型**：新增宿主方法 `host.workspaces.setDefaultModel` 与 SDK `workspaces.setDefaultModel(backendId, providerId, model, workspaceId?)`（需 `executionBackends`，providerId 必须属于本插件）；支持工作区级与后端级默认，新建会话/空会话回退与 Agent 解析 provider 时优先于全局默认；插件卸载或移除后端时清理。详见 [execution-backends.md](references/execution-backends.md) 与 [host-api.md](references/host-api.md)。
- **插件日志**：宿主默认记录每个插件与 App 的交互（进程启停、stderr、工具/Hook/槽位调用与耗时、页面与浮层宿主调用及错误码、页面 `console.error/.warn`、主框架加载失败），统一 tag 为 `plugin:<id>`；插件详情右上角日志按钮只看该插件；SDK `log()`、页面 `aicode.log.write`、handler `logs` 与宿主记录共用该 tag。详见 [packaging-release.md](references/packaging-release.md)。
- **主题包独占与密钥保护**：声明非空 `contributes.themes` 时清单必须是纯主题插件（1–8 项，禁止 `runtime` / `configPage` / 其它贡献）；`host.secrets.set/delete` 遇到损坏或不支持 schema 的存储文件返回 `STORAGE_FAILED`，不覆盖原数据。详见 [themes.md](references/themes.md) 与 [host-api.md](references/host-api.md)。

---

## 交付前检查清单

- [ ] 每个 `tools[].handler` 都在真机调用成功。
- [ ] 清单里调用的 `host.*` 都在 `host-api.md` 的 106 个方法内且已声明对应授权；SDK 0.2.0 源码已放行 6 种 invoke 方法。
- [ ] 页面在 WebView 里能加载，相对资源无 404；`aicode` 桥调用有 `try/catch`。
- [ ] 所有需要 `purpose` 的授权型贡献（Shizuku、SSH、浮层、备份、模型）都写了用途；浮层另需 App 的系统悬浮窗权限，首次创建会自动记录授权。
- [ ] 版本号已递增，`repository` 与商店条目一致，zip 命名符合 `{id}_{version}.zip`；`plugin_release.ts --check` 通过（内含清单校验；id 小写、第一段 = `publisher`、不是 `aiverse`）。
- [ ] 包里没有 `node_modules`、`.git`、测试数据、真实 Key。

## 官网 docs-site 差异（2026-12-21，源码基线 7569392）

官网 `/advanced/plugin/` 与本仓库 `docs-site` 已同步 PR #769 / #770（含外部会话、主题约束、日志与观察事件文档）；以下 `7569392`（PR #771）的新行为尚未写入 docs-site，以本技能与源码为准：

| 文档 | docs-site 现状 | 源码 `7569392` 实际行为 |
|---|---|---|
| `hooks.md`（中/英） | 仍写 31 个事件 / observe 26 个，缺少新事件行与说明 | 事件总数为 **34 个**（observe **29** 个）：新增 `chat.reasoning_effort.changed`、`provider.model.added`、`provider.model.removed` |
| `hooks.md` | 无 `chat.reasoning_effort.changed` 说明 | 本地会话的 UI / Web 修改推理强度（或切模型自动收敛档位）以及外部会话在聊天页切换档位且实际变化时派发，载荷 `sessionId`、`previousEffort`、`effort`、`sessionSource`；外部会话另带 `pluginId`、`sourceKey` |
| `hooks.md` | 无 `provider.model.*` 说明 | 用户保存插件提供商配置时按模型集合增删比较派发 `provider.model.added` / `provider.model.removed`，载荷 `{providerId, model, source:"user"}`，**只发给拥有该提供商的插件自身**，不推页面 |
| `page.md` / `ui-components.md`（中/英） | 页面只读观察事件列表仍缺 `chat.reasoning_effort.changed` | 页面可收到 13 个只读观察事件：补上 `chat.reasoning_effort.changed`（`provider.model.*` 是插件专属 Hook，不推页面） |
| `host-api.md`（中/英）、`index.md` | 写 105 个宿主方法，`host.workspaces.*` 只有 set/upsert/remove | 共 **106** 个方法：新增 `host.workspaces.setDefaultModel`（`backendId`、`workspaceId?`、`providerId`、`model`），校验后端/提供商归属本插件，返回 `{ok, backendId, workspaceId?, providerId, model}` |
| `execution-backends.md`（中/英） | `host.workspaces.*` 仍写 3 个方法，未提默认模型 | 新增第 4 个方法 `host.workspaces.setDefaultModel`；可设工作区级或后端级默认（`workspaceId` 省略/空白为后端级），工作区级优先、再回退后端级；写入内存注册表，插件卸载或后端移除时清理；新会话、空会话回退与 Agent 解析 provider 时在会话绑定之后、全局默认模型之前采用该默认；无效 provider/model 会被跳过，插件提供商不存在时报错 |
| `sdk.md`（中/英） | `workspaces` 封装只列 `upsert/set/remove` | SDK 新增 `workspaces.setDefaultModel(backendId, providerId, model, workspaceId?)` 与 `providers.register/setApiKey/listModels/addModel(params)`，`HostMethodMap` 增加 `host.workspaces.setDefaultModel` |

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
- 打包与排错：<https://www.aivapp.cn/advanced/plugin/packaging>
- 插件索引仓库：<https://github.com/yhdmgf/aiverseRules>
- 官方插件源码与发布工作流示例：<https://github.com/yhdmgf/aiverse-plugins>
- SDK 与示例插件：<https://www.aivapp.cn/advanced/plugin/sdk>
- 示例插件（19 个，含 `chat-display`、`editor-actions`、`editor-completions`、`language-demo`、`lsp-gopls`、`lsp-intelephense`、`theme-demo`、`backup-helper` 等）：<https://github.com/yhdmgf/AiVerse/tree/main/plugins/samples>
- 商店仓库：<https://github.com/yhdmgf/aiverseRules>

> 官网没有 `plugin-dev` 单页；插件文档都在 `/advanced/plugin/` 下，路径不带 `/docs` 前缀。
