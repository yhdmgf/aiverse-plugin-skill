# 插件 Agent 工作流（contributes.workflows）

插件可以提供自己的 Agent 工作流：注册后出现在工作流注册表，用户 / 会话把 `workflowId` 绑到 `<pluginId>:<localId>` 时，对话回合由插件进程驱动。规则来源：`PluginManifestParser.kt`、`PluginAgentWorkflowAdapter.kt`、`PluginWorkflowRegistrar.kt`、`PluginWorkflowEventBus.kt`、`PluginWorkflowAttachmentRegistry.kt`。

## 注册与生命周期

- 启用插件后，`PluginWorkflowRegistrar` 把每个 `workflows[]` 注册进 `AgentWorkflowRegistry`，描述符：`id = <pluginId>:<localId>`、`displayName = title.resolve("zh")`、`pluginId`、上述 `capabilities`。
- 注册表始终保留内置工作流 `builtin:stateful-agent`；`AgentRunManager` 按会话的 `workflowId` 解析，会话未绑定或插件已停用时回退内置工作流。`workflowId` 为空时不会选到插件工作流。
- 插件停用、卸载或移除工作流声明时自动注销，并撤销该插件所有附件句柄（删除缓存目录）。
- 清单声明了非空 `workflows` 时**必须**提供 `runtime`。

## 进程侧协议

宿主调用工作流 handler 时发的 JSON-RPC 请求是：

```json
{
  "jsonrpc": "2.0",
  "id": "1",
  "method": "workflow.invoke",
  "params": { "handler": "workflow.start", "args": { "...": "见下" } }
}
```

> [!WARNING]
> `@jieapi/plugin-sdk` 0.2.0 的 `definePlugin()` 只放行 `tool.invoke` / `hook.invoke` / `ui.invoke`，收到 `workflow.invoke` 会回 `METHOD_UNKNOWN`。在 SDK 放行前，声明 `workflows` 的插件需要自己处理 stdin 的 JSON-RPC 请求（或自行在 SDK 侧放行）。

### `handlers.startTurn`

入参 `args`：

| 字段 | 说明 |
|---|---|
| `sessionId` | 当前会话 id（可能为空串） |
| `turnId` | 本轮 UUID；后续事件与附件都用它关联 |
| `userRequest` | 用户输入文本 |
| `mode` | 当前模式小写，如 `agent` / `plan` |
| `workspacePath` | 当前工作区根路径（可能为空） |
| `workflowState?` | 上次持久化的状态；若像 JSON 对象 / 数组会解析成结构化值，否则为字符串 |
| `attachments?` | 仅 `capabilities.attachments: true` 且本轮存在用户输入图片时出现：`[{ id, name, mimeType, size, isImage }]`（见下） |
| `availableTools` | 本回合可用工具名数组 |

返回方式：

- 返回 `{ "events": [ ... ] }`：按顺序回放事件。
- 返回单个事件对象（含 `type`）：按一个事件处理。
- 返回 `{ "content": "..." }` 或 `{ "text": "..." }`：没有终止事件时补一条助手文本。
- 返回 `{ "workflowState": ... }`：宿主发出 `WorkflowStateChanged` 持久化（JSON 字符串 / 原始值均可）。
- 如果整个过程没有收到终止事件（`turn.completed` / `turn.failed` 等），宿主自动发 `Completed`。

`startTurn` 的 JSON-RPC 调用超时是 **300 秒**；真实流式输出应通过事件通知推送（见下），不要一直等到函数返回。

### 流式事件：`plugin.event` 通知

插件进程中途通过通知（无 `id`）推事件，宿主按 `turnId` 路由给当前轮次：

```json
{"jsonrpc":"2.0","method":"plugin.event","params":{"name":"workflow.event","payload":{"turnId":"<turnId>","type":"assistant.delta","text":"你好"}}}
```

也接受 `method: "workflow.event"`、`params` 直接带 `turnId` 与 `type` 的写法。用 SDK 的 `emit("workflow.event", { turnId, type, ... })` 即可（`emit` 本身不受 `SUPPORTED_METHODS` 限制）。

事件 `type` 与宿主行为：

| `type` | 关键字段 | 宿主映射 |
|---|---|---|
| `assistant.delta` | `text` 或 `delta`（增量），或 `accumulated`（累计）；`messageId?` | 助手文本流式增量 |
| `reasoning.delta` | 同上 | 思考内容增量 |
| `assistant.message` | `content?`、`reasoning?`、`signature?`、`toolCalls?: [{id,name,arguments?}]`、`inputTokens?` / `outputTokens?` / `cachedInputTokens?`、`usage?: {input,output,cachedInput}`、`messageId?`、`workflowState?`、`thinkingBlocksJson?` | 完整助手消息；重置本轮缓冲与工具进度；带 `workflowState` 时一并持久化 |
| `tool.preparing` | `toolName` | 工具准备中 |
| `tool.started` | `callId` 或 `id`、`toolName`、`argsPreview?`（或 `arguments` 序列化成预览，≤500 字符） | 工具开始 |
| `tool.progress` | `callId` 或 `id`、`toolName?`、`chunk` / `text` 或 `accumulated` | 工具进度文本（按 `callId` 累计） |
| `tool.finished` / `tool.completed` | `callId` 或 `id`、`toolName?`、`status?`、`isError?`、`error?`、`result?`、`argsPreview?` | 工具结束；`status: "error"` 或 `isError: true` 记为失败；`result` 非字符串时转 JSON 文本 |
| `retrying` | `attempt`（默认 1）、`maxRetries`（默认 1）、`statusCode?`、`kind?` / `code?` | 重试提示；`kind` 映射 `rate_limit` / `server_overloaded` / `server_error` / `timeout` / `connection_refused` / `dns_failed` / `connection_reset` / `ssl_error` / `network`，或按状态码 429 / 503 / ≥500 推断 |
| `keySwitched` | `newIndex` 或 `index`（默认 1）、`total`（默认 1） | 切换 Key 提示 |
| `contextUsage` | `inputTokens`、`inputBudget` 或 `contextLimit`、`estimated?` | 上下文用量 |
| `compaction.started` | `estimatedTokens?` | 压缩开始 |
| `compaction.finished` | 可带 `workflowState?` | 压缩结束 |
| `compaction.failed` | `message` 或 `reason` | 压缩失败 |
| `modeChanged` | `mode`（`agent` / `plan` 等，大小写不敏感） | 模式切换 |
| `turn.failed` / `workflow.failed` / `failed` / `error` | `error` 或 `message`、`code?` | 终止为失败（错误码缺省沿用 `code`） |
| `turn.completed` / `workflow.completed` / `completed` | 可带 `workflowState?` | 终止为完成（带 `workflowState` 时先持久化） |
| `turn.cancelled` / `workflow.cancelled` | `reason?` | 终止为失败，错误码 `CANCELLED` |

- `workflowState` 在 `assistant.message` / `compaction.finished` / 终止事件 / `startTurn` 返回值里出现时，宿主发出 `AgentEvent.WorkflowStateChanged` 保存。
- 未知 `type` 或缺少必要字段（如 `tool.started` 缺 `callId` / `toolName`）的事件会被忽略。

### `handlers.cancelTurn`

用户中止回合（协程取消）时，宿主在不可取消上下文中用 **10 秒**超时调用 `cancelTurn`：

```json
{ "sessionId": "...", "turnId": "...", "reason": "cancelled" }
```

### `handlers.compact` 与 `handlers.generateTitle`

- `compact`（`capabilities.compaction: true` 时按需提供）：入参 `{ sessionId }`，返回 `{ compacted?: boolean, workflowState? }`；未声明 handler 时宿主视为不支持压缩（返回 false）。
- `generateTitle`（`capabilities.titleGeneration: true` 时按需提供）：入参 `{ sessionId, request }`，返回 `{ title: string }`；未声明 handler 时返回 `null`。
- 两者失败不抛给用户，按未压缩 / 无标题降级。

## 能力开关的真实效果

- `streaming`、`tools`、`compaction`、`titleGeneration`、`attachments` 都会写入 `WorkflowCapabilities` 供宿主判断。
- `attachments: true` 时宿主才暂存本轮用户输入图片并传 `attachments` 描述符；**当前源码只收集 `context.inputImages`**（用户附带的图片），不收集普通文件附件。
- 暂存限制（`PluginWorkflowAttachmentRegistry`）：单轮最多 **8** 个文件、单文件 ≤ **16 MiB**、单轮总计 ≤ **32 MiB**、同时最多 **16** 个打开轮次；文件存在 App `cacheDir/plugin-workflow-attachments/<turnId>/`，轮次结束 / 取消 / 插件停用时删除。

### `host.workflows.readAttachment`（1，进程侧）

工作流 handler 用 `hostCall("host.workflows.readAttachment", { attachmentId, turnId, offset?, maxBytes? })` 分块读取本轮暂存附件：

| 项 | 说明 |
|---|---|
| `attachmentId` | 描述符里的 `id`；未知 / 不属于本插件 / 轮次不匹配 / 已结束 / 插件停用 → `ATTACHMENT_EXPIRED` |
| `turnId` | 当前轮次 id |
| `offset` | 默认 0；负数或超过文件大小 → `PARAM_INVALID` |
| `maxBytes` | 默认 256 KiB，会被钳到 1 B–256 KiB |
| 返回 | `{ data: Base64, offset, size, eof, name, mimeType }` |

- 只能在 `startTurn` 同步返回或轮次进行期间读取；轮次结束（包括返回结果后）句柄即失效。
- 该方法是 `host.*` 命名空间下的普通宿主调用，SDK 的 `hostCall` 映射里有它（不受 `workflow.invoke` 的 SDK 分发问题影响）。

## 最小插件侧骨架（不依赖 SDK 分发）

```js
const readline = require("node:readline");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method !== "workflow.invoke") return; // 宿主单向请求；host.* 响应需另行处理
  const { handler, args } = msg.params;
  if (handler === "workflow.start") {
    send({ jsonrpc: "2.0", method: "plugin.event", params: { name: "workflow.event", payload: { turnId: args.turnId, type: "assistant.delta", text: "处理中…" } } });
    send({ jsonrpc: "2.0", id: msg.id, result: { content: "完成", workflowState: { last: args.turnId } } });
  } else if (handler === "workflow.cancel") {
    send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
  }
});
```