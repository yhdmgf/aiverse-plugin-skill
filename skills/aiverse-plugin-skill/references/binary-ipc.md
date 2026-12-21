# 二进制 IPC 与流式传输

规则来源：`runtime/PluginBinaryChannel.kt`、`PluginBinaryCodec.kt`、`PluginProcessTransport.kt`、`PluginRuntimeManager.kt` 与 SDK `src/ipc.ts`。SDK 包版本仍是 `0.2.0`，但源码已包含这套实现。

## 启动与握手

- 宿主在 `<aiverseDir>/ipc/<8位hex>.sock` 建本地 socket；如果容器内路径按 UTF-8 超过 100 字节，则整个进程回退 NDJSON，不下发 IPC 环境变量。
- 进程环境变量新增 `AICODE_IPC_SOCKET`（容器内 socket 路径）与 `AICODE_IPC_TOKEN`（16 随机字节的 hex）；未设置时 SDK 只用 NDJSON。
- SDK `definePlugin()` 优先创建 `PluginIpcServer` 连接 socket；监听就绪后往 stdout 发 JSON-RPC 通知 `{"jsonrpc":"2.0","method":"ipc.ready","params":{"socket":"..."}}`。
- 连接后宿主先发 `PING` 帧（streamId 0，meta `{token, window: 262144}`），SDK 校验 `token` 后回 `PONG`（`{ok:true, window?}`）；失败或超时会断开并标记 IPC 不可用。
- 握手完成前，SDK 的 `hostCall` / `emit` 仍走 NDJSON；握手完成后改走 IPC。宿主下发的请求（`tool.invoke` 等）从 stdin 或 IPC 都可能到达，SDK 两边都监听。
- NDJSON 仍是回退通道：宿主调用会带 `PLUGIN_IPC_UNAVAILABLE` / `PLUGIN_IPC_NOT_CONNECTED` / `PLUGIN_IPC_CLOSED` 时回退到 stdin/stdout；二进制 payload 回退时会放进 `args.payloadBase64`，结果从 `base64` 或 `payloadBase64` 读回。

## 帧格式

- 16 字节头，网络字节序：magic `0x4143`（"AC"）、version `1`、type（1 字节）、streamId（uint32）、metaLen（uint32）、payloadLen（uint32）。
- 帧类型：`REQ(1)`、`RESP(2)`、`ERR(3)`、`STREAM_DATA(4)`、`STREAM_END(5)`、`EVENT(6)`、`PING(7)`、`PONG(8)`、`WINDOW_UPDATE(9)`。
- meta 是 UTF-8 JSON，≤ 1 MiB；单帧 payload ≤ 16 MiB；单条流累计 ≤ 64 MiB；默认分块 64 KiB。宿主侧同时最多 8 路调用、缓冲预算 48 MiB、流窗口 256 KiB，靠 `WINDOW_UPDATE` 补充信用。
- 请求 meta：`{method, params?: {handler, args}, streamed?, timeoutMs?}`；事件帧 meta：`{name, payload}`。
- 错误帧 meta 形如 `{code, message}`；调用超时抛 `PLUGIN_TIMEOUT`，并发或缓冲预算超限抛 `IPC_LIMIT`，payload / 流累计超过上限抛 `PAYLOAD_TOO_LARGE`。

## SDK 侧 handler 约定

SDK `PluginHandler = (args, context?: PluginRequestContext) => ...`，`PluginRequestContext` 字段：

| 字段 | 说明 |
|---|---|
| `method` | 当前 JSON-RPC 方法（如 `backend.invoke`、`workflow.invoke`） |
| `streamId` | IPC 流 ID（NDJSON 路径下为 0 或未提供） |
| `signal` | 调用取消信号（宿主取消/超时会 abort） |
| `payload` | 随请求一次送来的完整二进制（`Buffer` / `Uint8Array`，没有则为空） |
| `payloadStream` | 上传型调用（`uploadBinary`）时逐块读取的 `AsyncIterable<Uint8Array>`；handler 返回前必须消费完，否则报 `UPLOAD_INCOMPLETE` |

handler 返回值决定发送方式：

- 普通对象 / 数组 / 字符串：`RESP`，meta `{result}`；超过一块（约 64 KiB）时自动分片为 `RESP` + `STREAM_DATA` + `STREAM_END`。
- `Uint8Array`：二进制 `RESP`，payload 为字节；超过 16 MiB 必须改成 `AsyncIterable`。
- `binaryResult(payload, meta?)`：同时带二进制与自定义 meta（如执行后端 `readFile` 返回 `{payload, meta:{...}}`）。
- `AsyncIterable`：逐项发送 `STREAM_DATA`；每项可以是 `Uint8Array`、`{meta?, payload?}`，或对象直接作为 meta；迭代返回值放进 `STREAM_END` 的 `meta.result`。
- 抛错：`ERR` 帧，`code` 取 `error.code`，缺省 `PLUGIN_ERROR`。

`PluginIpcServer` 在 SDK 导出，可单独使用；`isBinaryResult` / `binaryResult` / `encodeFrame` / `FrameDecoder` 等帧工具也在 `@jieapi/plugin-sdk` 导出。

## 工作流流式输出

- 宿主先通过二进制 IPC 以 `workflow.invoke` 调用 `handlers.startTurn`（30 分钟超时），把每个 `STREAM_DATA` 的 meta 当作工作流事件解析（`meta.type` 存在即事件；否则取 `meta.event` 或把 payload UTF-8 JSON 解析成对象）。
- 回退 NDJSON 时，SDK 支持 `workflow.invoke` handler 直接返回 `AsyncIterable`：SDK 不把每个 yield 项作为结果，而是逐个调用 `emitWorkflowEvent(turnId, item)` 发 `workflow.event` 通知（`turnId` 取自参数 `args.turnId`），迭代返回值作为最终 JSON-RPC `result`。
- 注意：二进制流路径下宿主只消费流中的事件块，不读取 `STREAM_END` 的 `result`。因此异步生成器若需要保存 `workflowState` 或补发助手文本，请显式 `yield { type: "turn.completed", workflowState: ... }` 等终止事件，不要依赖生成器 `return` 值。
- 流中断 / 超时错误码属于 `PLUGIN_IPC_UNAVAILABLE`、`PLUGIN_IPC_NOT_CONNECTED`、`PLUGIN_IPC_CLOSED` 时宿主自动回退到事件总线路径。

## 宿主侧新调用接口（源码内部）

`PluginRuntimeManager` 新增：`invokeBinary(pluginId, version, runtime, handler, args, payload, method="backend.invoke", timeoutMs=120_000)`、`uploadBinary(...)`（默认 120 秒）、`openBinaryStream(...)`（默认 120 秒）、`invokeWorkflow(...)` / `openWorkflowStream(...)`（30 分钟）。这些按 `method` + `params.handler` 调用插件 handler，SDK 已放行 `tool.invoke`、`hook.invoke`、`ui.invoke`、`backend.invoke`、`workflow.invoke`、`sessions.invoke` 六种方法。

## 事件合并器与 GitHub 镜像辅助

- `createEventCoalescer({windowMs?, send, merge?})`：返回 `CoalescedEventSender`，默认 16ms 窗口，按 key 合并同名的连续事件后发送（`push(name, payload, keyOrOptions?)`、`flush(key?)`、`dispose()`）；带 `rawPayload` 时不合并。用于降低高频流式 `emit` 的消息量。
- `emit(name, payload, rawPayload?)`：第三个参数可带 `Uint8Array` 二进制载荷，SDK 会走 IPC `EVENT` 帧；NDJSON 时仍是 `plugin.event` 通知。宿主目前对 `plugin.event` 主要转发页面事件，`workflow.event` 走工作流总线。
- `githubMirror()`：读取 `AICODE_GITHUB_MIRROR`，未设置返回空串；宿主只在插件商店设置里的下载镜像（`downloadMirror`）非空时把镜像前缀下发到进程环境。
- `githubUrl(url, mirror?)`：默认使用 `AICODE_GITHUB_MIRROR`，也可由第二参显式指定镜像；空镜像或目标主机不在白名单时原样返回。只对 `github.com`、`raw.githubusercontent.com`、`objects.githubusercontent.com`、`codeload.github.com` 的地址套镜像，支持镜像字符串里的 `{url}` 占位符，否则直接前缀拼接；`api.github.com` 与登录页不会被改写。
- 环境变量还有 `AICODE_PLUGIN_VERSION`（此前只在旧文档遗漏）；镜像变更需重启插件进程后生效。