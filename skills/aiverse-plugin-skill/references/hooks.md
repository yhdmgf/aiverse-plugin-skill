# 生命周期 Hooks

Hook 让插件在宿主的关键节点执行代码。清单里每条 hook 声明 `event`、`handler`，并按事件类型选择 `mode`：

- `observe`（默认）：只读通知，返回值忽略。
- `transform`：必须返回变更对象，可改写参数、结果或 HTTP 请求。
- `review`：代使用者审核权限请求，返回 `allow` / `deny` / `pass`。

**模式与事件必须匹配**，写错会在安装时被拒绝：`agent.tool.before`、`agent.tool.after`、`agent.http.before`、`chat.message.display` 只能是 `transform`；`agent.permission.review` 只能是 `review`；其余只能是 `observe`。

## 事件总表（35 个）

| 事件 | 时机 | 模式 |
|---|---|---|
| `app.started` | App 主进程启动完成 | observe |
| `app.foreground.changed` | App 前后台切换 | observe |
| `workspace.changed` | 当前工作区切换 | observe |
| `chat.session.created` | 新建会话后（`source`: `user` / `plugin` / `subagent`） | observe |
| `chat.session.selected` | 切换到另一个会话（含外部插件会话） | observe |
| `chat.session.deleted` | 会话删除成功后（本地级联删除的子会话逐个通知；外部会话源会话被宿主删除也会通知） | observe |
| `chat.session.rewound` | 会话回滚到某条消息并实际执行后（`option`: `code` / `conversation` / `both`） | observe |
| `chat.model.changed` | 会话模型变更（含外部插件会话） | observe |
| `chat.mode.changed` | 会话模式（BUILD/PLAN/AUTO/EXPERT）变更（`source`: `user` / `agent` / `goal`，含外部插件会话） | observe |
| `chat.reasoning_effort.changed` | 会话推理强度实际变化（本地会话 UI/Web 切换或切模型后自动收敛档位；外部会话在聊天页切换档位） | observe |
| `chat.messages.changed` | 消息落库或外部工作流回合结束后（80ms 合并；不含编辑、删除与回滚） | observe |
| `chat.queue.changed` | 会话待执行消息入队、取消或编辑后触发；不携带消息正文，队列详情通过 `chat.listQueuedMessages` 查询 | observe |
| `chat.message.edited` | 使用者编辑消息正文后（本地与外部会话都触发；外部另带编辑后 `content`） | observe |
| `chat.messages.deleted` | 使用者删除消息后（本地与外部会话都触发；删用户消息时含连带后续消息） | observe |
| `chat.approval.changed` | 审批状态变化（工具 / 计划 / 提问） | observe |
| `provider.model.added` | 用户保存插件提供商配置后，模型列表新增模型（只发给拥有该提供商的插件） | observe |
| `provider.model.removed` | 用户保存插件提供商配置后，模型列表移除模型（只发给拥有该提供商的插件） | observe |
| `chat.message.display` | 本机原生聊天助手展示文本渲染前（只影响展示） | transform |
| `agent.run.started` | 一轮对话开始处理 | observe |
| `agent.run.finished` | 一轮对话结束（成功 / 失败 / 取消） | observe |
| `agent.request.started` | 一次模型请求即将发出 | observe |
| `agent.request.finished` | 一次模型响应结束 | observe |
| `agent.tool.started` | 工具调用真正开始执行 | observe |
| `agent.tool.finished` | 工具调用结束 | observe |
| `agent.compaction` | 上下文被压缩 | observe |
| `agent.tool.before` | 工具执行前、权限判定前 | transform |
| `agent.tool.after` | 工具成功结束后 | transform |
| `agent.http.before` | 实际发出 provider HTTP 请求前 | transform |
| `agent.permission.review` | 宿主判定为 ASK、弹窗前 | review |
| `plugin.installed` | 安装或版本替换完成（只发给该插件） | observe |
| `plugin.uninstalled` | 卸载生效前（目录仍可访问） | observe |
| `plugin.enabled` | 启用生效后 | observe |
| `plugin.disabled` | 停用生效前（插件仍可运行） | observe |
| `backup.export.before` | 备份写入归档前 | observe |
| `backup.import.finished` | 还原完成、区段已解到暂存目录 | observe |

> 观察型 30 个、transform 4 个（`agent.tool.before` / `agent.tool.after` / `agent.http.before` / `chat.message.display`）、review 1 个（`agent.permission.review`）。`chat.message.display` 还需要用户单独授权，见下文。

## 载荷

所有 `agent.*` 事件都带公共字段：

| 字段 | 说明 |
|---|---|
| `runId` | 本轮运行标识，同一轮各事件一致 |
| `sessionId` | 会话标识；主会话与子代理各一个 |
| `scope` | `main` / `subagent` |
| `agentName` | 子代理名；主会话为 `null` |
| `mode` | `BUILD` / `PLAN` / `AUTO` / `EXPERT` |

各事件额外字段：

| 事件 | 字段 |
|---|---|
| `agent.run.started` | `status: "started"`、`toolCalls: 0`、`errorCode: null` |
| `agent.run.finished` | `status`（`success` / `error` / `cancelled`）、`toolCalls`、`errorCode` |
| `agent.request.started` | `requestId`、`messageCount`、`toolCount`、`estimatedInputTokens` |
| `agent.request.finished` | `requestId`、`status`、`inputTokens`、`outputTokens`、`toolCalls`、`durationMs`、`stopReason`、`errorCode` |
| `agent.tool.started` | `callId`、`toolName` |
| `agent.tool.finished` | `callId`、`toolName`、`status`、`durationMs` |
| `agent.compaction` | `compacted: true`、`estimatedInputTokens` |
| `agent.tool.before` | `callId`、`toolName`、`arguments` |
| `agent.tool.after` | `callId`、`toolName`、`status: "success"`、`data` |
| `agent.http.before` | `requestId`、`url`、`method`、`headers`、`body` |
| `agent.permission.review` | `callId`、`toolName`、`arguments`、`appForeground` |
| `app.started` | `launchId`、`startedAt`、`appVersion`、`process`（无 agent 公共字段） |
| `app.foreground.changed` | `isForeground`（无 agent 公共字段） |
| `workspace.changed` | `previousWorkspaceKey`、`workspaceKey`、`backendId`（后两者无工作区时为 `null`；无 agent 公共字段） |
| `chat.session.created` | `sessionId`、`source`（`user` = 界面/Web 新建，`plugin` = 插件调用 `host.chat.createSession`，`subagent` = 子代理会话；无 agent 公共字段） |
| `chat.session.selected` | `sessionId`、`sessionSource`（`local` / `external`；外部会话另带 `pluginId`、`sourceKey`；无 agent 公共字段） |
| `chat.session.deleted` | `sessionId`、`sessionSource`；外部会话另带 `pluginId`、`sourceKey`（无 agent 公共字段） |
| `chat.session.rewound` | `sessionId`、`messageId`、`option`（`code` / `conversation` / `both`；外部仅回滚会话为 `conversation`）、`sessionSource`；外部另带 `pluginId`、`sourceKey`（无 agent 公共字段） |
| `chat.model.changed` | `sessionId`、`providerId`、`model`、`previousProviderId`、`previousModel`（字段值可为 `null`）、`sessionSource`；外部另带 `pluginId`、`sourceKey`（无 agent 公共字段） |
| `chat.mode.changed` | `sessionId`、`mode`、`previousMode`、`source`（`user` = 工具栏切换，`agent` = Agent 在计划模式切换，`goal` = `/goal` 强制回 BUILD）、`sessionSource`；外部另带 `pluginId`、`sourceKey`（无 agent 公共字段） |
| `chat.reasoning_effort.changed` | `sessionId`、`previousEffort`、`effort`（可为 `null` / 档位名）、`sessionSource`（`local` / `external`；外部会话另带 `pluginId`、`sourceKey`；无 agent 公共字段） |
| `chat.messages.changed` | `sessionId`（无 agent 公共字段） |
| `chat.queue.changed` | `sessionId`、`sessionSource: "local"`（无 agent 公共字段） |
| `chat.message.edited` | `sessionId`、`messageId`、`sessionSource`；外部会话另带编辑后的 `content`、`pluginId`、`sourceKey`（本地不带正文；无 agent 公共字段） |
| `chat.messages.deleted` | `sessionId`、`messageIds`、`sessionSource`；外部会话另带 `pluginId`、`sourceKey`（无 agent 公共字段） |
| `chat.approval.changed` | `sessionId`、`requestId`、`kind`（`tool` / `plan` / `question`）、`status`（`pending` / `resolved` / `cancelled`；无 agent 公共字段） |
| `provider.model.added` / `provider.model.removed` | `providerId`、`model`、`source: "user"`（不推页面；只发给拥有该提供商的插件自身） |
| `chat.message.display` | `sessionId`、`messageId`、`text`（无 agent 公共字段） |
| `plugin.*` | `pluginId`、`version`；`installed` 另带 `installedAt`、`previousVersion`（首次安装为 `null`） |
| `backup.export.before` | `dir` = `data://backup-export` |
| `backup.import.finished` | `dir` = `data://backup-import`、`files`、`stats` |

- `workspace.changed` 的两个 key 是 `backendId:id:path` 的不透明 SHA-256 摘要，不是路径，不应解析或当路径使用。`chat.*` 的 `providerId` / `model` 及 `previous*` 在未绑定或首次变化时可能为 `null`。
- 只读事件 payload 不包含消息正文、工具参数、工具结果和模型输出；唯一例外是外部会话的 `chat.message.edited` 会用 `content` 带编辑后的正文，供所属来源插件同步自己的消息存储。`chat.*` 仅开放当前工作区会话：本地会话按宿主记录归属，外部会话按工作区绑定归属；payload 用 `sessionSource` 区分两者，外部事件另带 `pluginId`、`sourceKey`；外部来源内部自行发生的变更不当作本地写入。
- `chat.*` 观察事件只针对当前工作区的会话派发：会话不属于当前工作区、或后台运行绑定其他工作区时直接丢弃，不会串到前台项目；`chat.messages.changed` 在 80ms 内合并同一会话的连续变更。外部插件会话不在本地会话表中，但 `chat.session.selected` / `chat.session.deleted` / `chat.session.rewound` / `chat.model.changed` / `chat.mode.changed` / `chat.reasoning_effort.changed` / `chat.message.edited` / `chat.messages.deleted` 可凭显式来源身份或 `workspacePath` 解析工作区并通过归属校验；其余 `chat.*`（含 `chat.messages.changed`、`chat.queue.changed`）仍要求本地会话。`chat.queue.changed` 只针对本地会话的待执行队列，在入队、取消或编辑后触发，不携带消息正文，队列详情用 `chat.listQueuedMessages` 查询。
- 插件页面也可通过 `aicode.events.on` 收到同名观察事件（与 observe Hook 共用 payload，共 14 个：`app.foreground.changed`、`workspace.changed` 与 12 个 `chat.*`，见 [pages-slots.md](pages-slots.md)），但只投递给当前可见且属于当前工作区的页面（`app.foreground.changed` 不受工作区限制）；页面隐藏或工作区不匹配时事件被丢弃、不排队。`provider.model.added` / `provider.model.removed` 不推给页面。
- 删除类 `chat.session.deleted` 在删除成功后发出：本地级联删除的子会话逐条通知（含空会话回收、删除工作区会话清理）；外部会话删除后仍凭显式来源身份派发。`chat.session.rewound` 的 `option` 是实际回滚范围：只恢复代码检查点为 `code`、只回滚会话为 `conversation`、两者都执行为 `both`；外部会话仅支持会话回滚，统一为 `conversation`。`chat.messages.deleted` 的 `messageIds` 包含删除用户消息时连带移除的后续消息。`chat.messages.changed` 在消息落库后派发（同长度内容修改、非末尾消息更新/重生成、后台会话落库都会触发），外部会话工作流回合持久化结束后也会派发一次。
- `provider.model.added` / `provider.model.removed` 由用户在设置中保存插件提供商配置时触发：宿主比较保存前后模型集合，新增/移除的每个模型各发一条；`providerId` 为 `plugin:<pluginId>:<localId>`，只发给拥有该提供商的插件自身。`chat.approval.changed` 覆盖工具授权（`tool`）、计划审批（`plan`）与结构化提问（`question`），每个挂起请求有独立 `requestId`，从 `pending` 到 `resolved` 或 `cancelled`，多个请求排队时逐条派发。
- `chat.reasoning_effort.changed` 在实际改变档位时派发（相同时不派发）：本地会话由 `SessionUseCase.updateReasoningEffort` 更新（包括 UI / Web 手动切换推理强度，以及切模型后自动收敛档位）；外部会话在聊天页切换档位时由 `AIAgentViewModel.setSessionReasoningEffort` 调用 `PluginSessionSourceService.updateReasoningEffort` 更新摘要并派发（`sessionSource=external`，带 `pluginId`、`sourceKey`）；`previousEffort` 为 `null` 表示此前未记录。
- `plugin.installed` / `plugin.enabled` 异步派发；`plugin.disabled` / `plugin.uninstalled` 在状态变更前同步等待（≤ 10 秒，超时或失败后继续）；这四个事件只发给插件自身。`backup.import.finished` 仅在还原成功且该插件区段非空时派发。
- 以上与宿主实际派发一致。`chat.reasoning_effort.changed` 已覆盖本地会话与外部会话；外部会话切换时会同时更新活跃外部会话摘要的 `reasoningEffort`。

## transform：可写事件

### `agent.tool.before`

返回：

```json
{ "decision": "deny", "reason": "禁止执行 rm -rf" }
{ "arguments": { "path": "/safe/path" } }
{ "delegate": { "handler": "tools.remote" } }
```

- 在权限判定之前执行；改写参数后，宿主按最终参数重新走完整权限判断，**原批准不沿用**。
- `delegate` 只选择执行方，不要在 before 里直接执行；宿主收齐参数并重新判定后才以 `tool.invoke` 调用。
- 首个合法委托固定归属其插件、版本与 handler。

### `agent.tool.after`

返回 `{ "data": ... }` 改写成功结果的数据。只处理成功结果；不能把错误改为成功，也不能伪造附件或图片。

### `agent.http.before`

返回 `{ "url": ..., "headers": ..., "body": ... }` 改写请求。

- 只处理共享 HTTP 客户端中请求体 ≤ 4 MiB、去前导空白后以 `{` 开头的 POST；GET、超限或其它正文格式跳过。
- 网络重试或换 Key 可能重复触发，handler 应保持幂等。
- 敏感请求头只以 `{{Token}}` 占位符出现；原样回传且仍发往原 origin 时宿主才恢复真实值。
- 请求体完整可见（可能含对话内容），只应安装可信来源的插件。
- 超时预算比普通 hook 更紧：单次 3 秒，整轮 5 秒。

### `chat.message.display`

只替换**本机原生聊天助手消息的展示文本**，不改写数据库、上下文、标题或模型输入；不作用于用户消息，也不作用于外部会话消息。插件要收到事件需同时满足：

1. 清单声明一条 `event: "chat.message.display"`、`mode: "transform"` 的 hook，且插件已启用；
2. 使用者在该插件详情里显式打开「聊天展示授权」开关。授权按 `pluginId` + `pluginVersion` + `installRevision`（旧数据回退 `installedAt` + `archiveSha256`）记录，插件升级/重装后版本或代次不匹配会跳过，需要重新授权。

协议：

- 源文本限制：展示转换服务只处理 ≤ 200,000 字符的助手消息，分派前还会跳过空文本或 > 32 KiB（`MAX_CHAT_DISPLAY_CHARS = 32 * 1024`）的文本；每个声明并已授权的插件收到的都是**同一份原文** `{sessionId, messageId, text}`，不是上一个插件的输出。
- 返回格式：`{ "replacements": [{ "token": "{{AICODE_REDACT:<pluginId>:<id>}}", "text": "要显示的文字" }] }`（`replacements` 为数组，最多 **256** 条，每项 `token` 与 `text` 都是字符串）。
- 只允许替换文本中**属于本插件命名空间**的占位符：正则 `^\{\{AICODE_REDACT:([^:}]+):([^}]+)\}\}$`，捕获组 1 必须等于该插件 `pluginId`；其他插件的占位符原样保留，未出现在原文中的 token 被忽略。
- 替换后总长度（各 replacement `text` 之和、替换后的输出）都不能超过 32 KiB，超限整份结果作废；结构非法或格式错误按不替换处理。所有插件按序对原文应用各自的替换，最终若与原文不同才把展示文本投影到 UI；每次会话最多缓存 200 条转换结果，失败会回退原文展示。
- 不触发权限弹窗；未授权的插件不会收到事件。
- 超时：单插件 2 秒，全部插件合计 3 秒；超时或出错的插件跳过，不影响其他插件与原文展示。
- 典型用法：插件在 `agent.tool.after` 或其他钩子里把敏感信息替换成 `{{AICODE_REDACT:<pluginId>:xxx}}` 占位符写入助手消息，再由 `chat.message.display` 把占位符换成对用户安全的展示文本。

## review：代审核

`agent.permission.review` 在宿主判定为 ASK、弹窗前触发：

```json
{ "decision": "allow" }
{ "decision": "deny", "reason": "命令会删除工作区" }
{ "decision": "pass" }
```

- `pass` 表示交回宿主照常询问使用者。
- 审批等待的是人，超时 5 分钟；超时或插件失败按 `pass` 处理（不放大权限）。
- `appForeground` 可用于「后台自动拒绝高风险请求」这类策略。

## 备份与还原

```json
{
  "hooks": [
    { "id": "on-export", "event": "backup.export.before", "handler": "hooks.onExportBefore" },
    { "id": "on-import", "event": "backup.import.finished", "handler": "hooks.onImport" }
  ]
}
```

- 必须同时声明 `contributes.backup`（`{ "purpose": "..." }`），并由使用者单独授权；未授权不派发事件。
- 可在 `backup.data` 槽位声明数据选项（仅 `id` / `title` / `icon`），并同时声明 `contributes.backup` 与 `backup.export.before` hook：备份页「选择导出数据」组末尾会列出该项，未授权时禁用并提示需要备份权限，授权后默认勾选并参与导出/还原。
- `export` 时把额外数据写进 `payload.dir`（`data://backup-export`，建议分 `global/…` 与 `project/…`），宿主打包为 `plugins/<pluginId>/…`；`import` 时从 `data://backup-import` 读回，若宿主本次已恢复 MCP（`stats.mcpServers > 0`）应跳过自己区段里的 `mcp.json`。
- 数据量控制在单文件 8 MiB、单插件 64 MiB 内（`BackupManagerImpl.MAX_PLUGIN_FILE_BYTES` / `MAX_PLUGIN_TOTAL_BYTES`）：宿主在读取前与读取过程中都限制大小，超限文件跳过并写日志，达到单插件总量后不再打包后续文件；还原端同样校验上限。
- `backup.import.finished` 仅在还原成功且该插件区段非空时派发；事件由宿主同步等待，失败或超时只写日志，不阻塞备份与还原。

```js
const handlers = {
  "hooks.onExportBefore": async (payload) => {
    await hostCall("host.fs.write", {
      path: payload.dir + "/global/memory/note.md",
      content: await hostCall("host.fs.read", { path: "data://note.md" }).then((r) => r.content)
    });
    return { logs: ["extra data staged"] };
  },
  "hooks.onImport": async (payload) => {
    const file = await hostCall("host.fs.read", { path: payload.dir + "/global/memory/note.md" });
    await hostCall("host.fs.write", { path: "data://note.md", content: file.content });
    return { logs: [`restored ${payload.files} files`] };
  }
};
```

## 超时、并发与熔断

| 场景 | 限制 |
|---|---|
| 观察型 hook | 30 秒 |
| transform hook | 10 秒（整轮合计 20 秒） |
| HTTP transform | 3 秒（合计 5 秒） |
| `chat.message.display` | 单插件 2 秒，全部插件合计 3 秒 |
| review | 5 分钟 |
| 停用 / 卸载生命周期 | 10 秒，同步等待 |
| 并发 hook RPC | 最多 8 个 |
| 熔断 | 连续失败 3 次后打开 60 秒 |

hook 超时只影响本次调用，不杀常驻进程；熔断期间该 hook 直接被跳过。

## 观察型 hook 示例

```js
const handlers = {
  "hooks.onRunFinished": async (payload) => {
    if (payload.status !== "success") return;
    await hostCall("host.fs.append", {
      path: "data://runs.log",
      content: `${payload.runId}\t${payload.toolCalls}\n`
    });
  }
};
```

观察型 hook 不需要返回值；抛错会计入熔断计数。需要写日志时可直接 `console.error`，或返回 `{ logs: [...] }`（≤ 50 行、单行 ≤ 500 字符）。`stderr`、返回的 `logs` 和 SDK `log()` 都会写入应用日志，tag 为 `plugin:<pluginId>`，与宿主默认记录的插件交互日志共用。
