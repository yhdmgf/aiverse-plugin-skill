# 插件 Agent 工作流（contributes.workflows）

插件可以提供自己的 Agent 工作流：注册后出现在工作流注册表，用户 / 会话把 `workflowId` 绑到 `<pluginId>:<localId>` 时，对话回合由插件进程驱动。规则来源：`PluginManifestParser.kt`、`PluginAgentWorkflowAdapter.kt`、`PluginWorkflowRegistrar.kt`、`PluginWorkflowEventBus.kt`、`PluginWorkflowAttachmentRegistry.kt`。

## 注册与生命周期

- 启用插件后，`PluginWorkflowRegistrar` 把每个 `workflows[]` 注册进 `AgentWorkflowRegistry`，描述符：`id = <pluginId>:<localId>`、`displayName = title.resolve("zh")`、`pluginId`、上述 `capabilities`。
- 注册表始终保留内置工作流 `builtin:stateful-agent`；`AgentRunManager` 按会话的 `workflowId` 解析，会话未绑定或插件已停用时回退内置工作流。`workflowId` 为空时不会选到插件工作流。
- 插件停用、卸载或移除工作流声明时自动注销，并撤销该插件所有附件句柄（删除缓存目录）。
- 清单声明了非空 `workflows` 时**必须**提供 `runtime`。
- **外部插件会话绑定**：外部会话可在 `refresh` / `upsert` 会话行声明 `workflowId`（必须是本插件工作流）与可选 `mode`（`BUILD` / `PLAN` / `AUTO` / `EXPERT`，忽略大小写），用户也可在聊天页切换 / 清空工作流；有效绑定时，发消息由宿主直接执行该工作流的 `startTurn` 回合，并把本回合的用户提问、assistant 与 tool 消息持久化到宿主覆盖存储，打开会话时与插件回放按 id 或同角色同正文合并去重（仅覆盖存储的用户提问插回对应回复前）；删除外部会话（`deleteSession` / `host.sessions.remove`）或卸载插件时一并清理（详见 [sessions.md](sessions.md)）。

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

> SDK 0.2.0 源码已放行 `workflow.invoke`，推荐直接用 SDK 处理器；宿主优先通过二进制 IPC 以异步流方式调用 `startTurn`（30 分钟超时），二进制不可用时自动回退 NDJSON 事件总线（300 秒超时）。两种路径见下文。

### `handlers.startTurn`

入参 `args`：

| 字段 | 说明 |
|---|---|
| `sessionId` | 当前会话 id（可能为空串） |
| `turnId` | 本轮 UUID；后续事件与附件都用它关联 |
| `userRequest` | 用户输入文本 |
| `mode` | 当前模式小写：`build` / `plan` / `auto` / `expert` |
| `workspacePath` | 当前工作区根路径（可能为空） |
| `providerId?` / `model?` | 当前会话所选供应商 / 模型（非空时才出现） |
| `reasoningEffort?` | 当前会话推理强度（非空时才出现） |
| `workflowState?` | 上次持久化的状态；若像 JSON 对象 / 数组会解析成结构化值，否则为字符串 |
| `recentMessages` | 最近历史消息，最多 **20** 条（取历史末尾）；每条的 `content` / `reasoning` 截断到 4,000 字符，工具参数序列化后截断到 4,000 字符并附 `argumentsTruncated: true`（见下） |
| `attachments?` | 仅 `capabilities.attachments: true` 且本轮有用户附件（普通文件 + 图片）时出现：`[{ id, name, mimeType, size, isImage }]`（见下） |
| `availableTools` | 本回合可用工具名数组 |

`recentMessages` 条目形状：

```json
{ "id": "m1", "role": "user", "content": "..." }
{ "id": "m2", "role": "assistant", "content": "...", "reasoning": "...", "toolCalls": [{ "id": "c1", "name": "read_file", "arguments": { "path": "a.ts" } }] }
{ "id": "m3", "role": "tool", "toolName": "read_file", "toolCallId": "c1", "content": "..." }
```

返回方式：

- 返回 `{ "events": [ ... ] }`：按顺序回放事件。
- 返回单个事件对象（含 `type`）：按一个事件处理。
- 返回 `{ "content": "..." }` 或 `{ "text": "..." }`：没有终止事件时补一条助手文本。
- 返回 `{ "workflowState": ... }`：宿主发出 `WorkflowStateChanged` 持久化（JSON 字符串 / 原始值均可）。
- 如果整个过程没有收到终止事件（`turn.completed` / `turn.failed` 等），宿主自动发 `Completed`。
- 生成器的返回值只在 NDJSON 事件回退路径下会被当作上述 result 处理；二进制流路径请把状态写进事件。

`startTurn` 走二进制流式调用时超时 **30 分钟**（`WORKFLOW_TIMEOUT_MS`），走 NDJSON 事件回退时超时 **300 秒**；真实流式输出应及时 yield / 推送事件，不要一直等到函数返回。

### 流式事件：二进制流 或 `plugin.event` 通知

**首选（有 SDK 时）**：`workflow.invoke` handler 直接写成异步生成器，每个 `yield` 是一个工作流事件对象（`{type: "assistant.delta", ...}`）：

```ts
import { definePlugin } from "@jieapi/plugin-sdk";

definePlugin({
  handlers: {
    "workflow.start": async function* (args) {
      yield { type: "assistant.delta", text: "你好" };
      yield { type: "turn.completed", workflowState: { step: 1 } };
      return { ok: true }; // 二进制流路径下宿主不读取该返回值
    },
    "workflow.cancel": async () => ({ ok: true })
  }
});
```

- 二进制 IPC 可用时，SDK 把每个 yield 项作为 `STREAM_DATA` 帧的 meta 发送，宿主 `openWorkflowStream` 逐块解析为事件；迭代返回值进 `STREAM_END.meta.result`，但当前宿主**不消费**它——需要保存的状态或终止事件必须在 yield 的事件里发出（尤其 `turn.completed` / `turn.failed` / `workflowState`）。
- 二进制不可用回退 NDJSON 时，SDK 会逐个 `emitWorkflowEvent(turnId, item)`（即发 `plugin.event` 的 `workflow.event` 通知），迭代返回值作为 JSON-RPC `result` 按普通返回规则处理。
- 也可以不用生成器，而是中途用 `emitWorkflowEvent(args.turnId, event)` 或直接 `emit("workflow.event", { turnId, type, ... })` 推事件；宿主按 `turnId` 路由给当前轮次。

通知形态：

```json
{"jsonrpc":"2.0","method":"plugin.event","params":{"name":"workflow.event","payload":{"turnId":"<turnId>","type":"assistant.delta","text":"你好"}}}
```

也接受 `method: "workflow.event"`、`params` 直接带 `turnId` 与 `type` 的写法。

事件 `type` 与宿主行为：

| `type` | 关键字段 | 宿主映射 |
|---|---|---|
| `assistant.delta` | `text` 或 `delta`（增量），或 `accumulated`（累计）；`messageId?` | 助手文本流式增量 |
| `reasoning.delta` | 同上 | 思考内容增量 |
| `assistant.message` | `content?`、`reasoning?`、`signature?`、`toolCalls?: [{id,name,arguments?}]`、`inputTokens?` / `outputTokens?` / `cachedInputTokens?`、`usage?: {input,output,cachedInput}`、`messageId?`、`workflowState?`、`thinkingBlocksJson?` | 完整助手消息；重置本轮缓冲与工具进度；带 `workflowState` 时一并持久化 |
| `tool.preparing` | `toolName` | 工具准备中（SDK 类型写作 `callId`，宿主实际只读 `toolName`） |
| `tool.started` | `callId` 或 `id`、`toolName`、`argsPreview?`（或 `arguments` 序列化成预览，≤500 字符） | 工具开始 |
| `tool.progress` | `callId` 或 `id`、`toolName?`、`chunk` / `text` 或 `accumulated` | 工具进度文本（按 `callId` 累计） |
| `tool.finished` / `tool.completed` | `callId` 或 `id`、`toolName?`、`status?`、`isError?`、`error?`、`result?`、`argsPreview?` | 工具结束；`status: "error"` 或 `isError: true` 记为失败；`result` 非字符串时转 JSON 文本 |
| `retrying` | `attempt`（默认 1）、`maxRetries`（默认 1）、`statusCode?`、`kind?` / `code?` | 重试提示；`kind` 映射 `rate_limit` / `server_overloaded` / `server_error` / `timeout` / `connection_refused` / `dns_failed` / `connection_reset` / `ssl_error` / `network`，或按状态码 429 / 503 / ≥500 推断 |
| `keySwitched` | `newIndex` 或 `index`（默认 1）、`total`（默认 1） | 切换 Key 提示 |
| `contextUsage` | `inputTokens`、`inputBudget` 或 `contextLimit`、`estimated?` | 上下文用量 |
| `compaction.started` | `estimatedTokens?` | 压缩开始 |
| `compaction.finished` | 可带 `workflowState?` | 压缩结束 |
| `compaction.failed` | `message` 或 `reason` | 压缩失败 |
| `modeChanged` | `mode`（`build` / `plan` / `auto` / `expert`，大小写不敏感） | 模式切换 |
| `turn.failed` / `workflow.failed` / `failed` / `error` | `error` 或 `message`、`code?` | 终止为失败（错误码缺省沿用 `code`） |
| `turn.completed` / `workflow.completed` / `completed` | 可带 `workflowState?` | 终止为完成（带 `workflowState` 时先持久化） |
| `turn.cancelled` / `workflow.cancelled` | `reason?` | 终止为失败，错误码 `CANCELLED` |

- `workflowState` 在 `assistant.message` / `compaction.finished` / 终止事件 / `startTurn` 返回值里出现时，宿主发出 `AgentEvent.WorkflowStateChanged` 保存。
- 未知 `type` 或缺少必要字段（如 `tool.started` 缺 `callId` / `toolName`）的事件会被忽略。

### `handlers.cancelTurn`

用户中止回合（协程取消）时，宿主在不可取消上下文中用 **10 秒**超时调用 `cancelTurn`（`workflow.invoke` 普通 JSON-RPC 路径）：

```json
{ "sessionId": "...", "turnId": "...", "reason": "cancelled" }
```

### `handlers.compact` 与 `handlers.generateTitle`

- `compact`（`capabilities.compaction: true` 时按需提供）：入参 `{ sessionId }`，返回 `{ compacted?: boolean, workflowState? }`；未声明 handler 时宿主视为不支持压缩（返回 false）。
- `generateTitle`（`capabilities.titleGeneration: true` 时按需提供）：入参 `{ sessionId, request }`，返回 `{ title: string }`；未声明 handler 时返回 `null`。
- 两者失败不抛给用户，按未压缩 / 无标题降级。

## 能力开关的真实效果

- `streaming`、`tools`、`compaction`、`titleGeneration`、`attachments` 都会写入 `WorkflowCapabilities` 供宿主判断。
- `attachments: true` 时宿主暂存本轮用户附件并传 `attachments` 描述符：**现在同时收集 `context.inputAttachments`（普通文件）和 `context.inputImages`（图片）**，两处指向同一路径的图片会去重，避免重复暂存；普通文件 `isImage: false`，图片 `isImage: true`。
- **`attachments` 默认 `false` 时不是静默忽略附件**：当前会话绑定到不支持附件的插件工作流时，宿主会在附件入口 / 入队前直接拒绝附件，保留输入框草稿与待发送附件，并提示「当前工作流不支持附件，已保留输入内容」；内置工作流不受此限制。
- 暂存限制（`PluginWorkflowAttachmentRegistry`）：单轮最多 **8** 个文件、单文件 ≤ **16 MiB**、单轮总计 ≤ **32 MiB**、同时最多 **16** 个打开轮次；文件存在 App `cacheDir/plugin-workflow-attachments/<turnId>/`，轮次结束 / 取消 / 插件停用时删除。超限错误码：`ATTACHMENT_TOO_MANY`、`ATTACHMENT_TOO_LARGE`、`ATTACHMENT_EMPTY`、`ATTACHMENT_BUSY`、`ATTACHMENT_IO_ERROR`、`ATTACHMENT_EXPIRED`。

### `host.workflows.readAttachment`（1，进程侧）

工作流 handler 用 `hostCall("host.workflows.readAttachment", { attachmentId, turnId, offset?, maxBytes? })` 或 SDK 的 `workflows.readAttachment(attachmentId, turnId, options?)` 分块读取本轮暂存附件（普通文件与图片都适用）：

| 项 | 说明 |
|---|---|
| `attachmentId` | 描述符里的 `id`；未知 / 不属于本插件 / 轮次不匹配 / 已结束 / 插件停用 → `ATTACHMENT_EXPIRED` |
| `turnId` | 当前轮次 id |
| `offset` | 默认 0；负数或超过文件大小 → `PARAM_INVALID` |
| `maxBytes` | 默认 256 KiB，会被钳到 1 B–256 KiB |
| 返回 | `{ data: Base64, offset, size, eof, name, mimeType }` |

- 只能在 `startTurn` 同步返回或轮次进行期间读取；轮次结束（包括返回结果后）句柄即失效。
- 该方法是 `host.*` 命名空间下的普通宿主调用；二进制 IPC 就绪后走 IPC，否则走 NDJSON。

## 最小插件侧骨架（不依赖 SDK）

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