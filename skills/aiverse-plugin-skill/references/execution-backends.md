# 插件执行后端（contributes.executionBackends）

插件可以把一个「执行后端」注册进宿主的全局 `ExecutionBackendRegistry`：模型 / Agent 选到该后端后，文件读写、命令执行、终端都转发给插件进程的 handler。规则来源：`PluginManifestParser.kt`、`PluginExecutionBackendAdapter.kt`、`PluginExecutionBackendRegistrar.kt`、`PluginWorkspaceHostService.kt`、`PluginWorkspaceRegistry.kt`。

## 注册与生命周期

- 启用插件后，`PluginExecutionBackendRegistrar` 监听已启用插件，把每个 `executionBackends[]` 包装为 `ExecutionBackend` 注册；插件停用、卸载或移除声明时自动 `unregister` 并清空其工作区。
- 后端 ID 是 `<pluginId>:<localId>`（如 `demo.remote:ssh`）；工作区、`host.workspaces.*` 的 `backendId` 都用这个完整 ID。
- 清单声明了非空 `executionBackends` 时**必须**提供 `runtime`。
- 启用/同步时宿主会调用一次 `handlers.workspaceList`（若声明）并把结果写入 `PluginWorkspaceRegistry`；`WorkspaceRepository.refreshWorkspaces()` 会把插件工作区并入工作区列表（与已有本地工作区同名时本地优先）。
  - 注意：`WorkspaceRepository` 只在刷新时读取 `allWorkspaces()`，没有订阅注册表流；`host.workspaces.*` 写入后不会主动触发侧栏刷新。
  - 适配器里的 `createWorkspace` / `deleteWorkspace` / `selectWorkspace` 目前没有被注册器调用。

## 进程侧协议：`backend.invoke`

宿主调用插件 handler 时发的 JSON-RPC 请求是：

```json
{
  "jsonrpc": "2.0",
  "id": "1",
  "method": "backend.invoke",
  "params": { "handler": "backend.fs", "args": { "backendId": "demo.remote:ssh", "op": "readFile", "path": "/repo/README.md" } }
}
```

返回值统一由 `unwrap` 处理：

- handler 直接返回结果对象（或把结果包在 `{ "result": {...} }` 里）。
- 返回 `{ "ok": false, "error": { "message": "..." } }` 时宿主抛 `BACKEND_CALL_FAILED`。
- 其他异常转成 JSON-RPC `error`，错误码原样透传。

> [!WARNING]
> `@jieapi/plugin-sdk` 0.2.0 的 `definePlugin()` 只放行 `tool.invoke` / `hook.invoke` / `ui.invoke`（`SUPPORTED_METHODS`），收到 `backend.invoke` 会回 `METHOD_UNKNOWN`。在 SDK 放行前，声明 `executionBackends` 的插件需要自己处理 stdin 的 JSON-RPC 请求（或自行在 SDK 侧放行）。

### `handlers.fs`：文件操作

每次调用 `args` 都带 `backendId`、`op`、`path`，按 `op` 追加字段；返回对象按下列字段取值：

| `op` | 额外入参 | 返回值中宿主读取的字段 |
|---|---|---|
| `readFile` | — | `content`（文本）；否则 `base64` / `payloadBase64` / `content` 解码后按 UTF-8 |
| `writeFile` | `overwrite`, `encoding`, `content` | 可忽略 |
| `stat` | — | `exists`、`isDirectory` / `isDir`、`isFile`、`size`、`lastModified` / `mtime`、`permissions` |
| `listFiles` | — | `entries: [{ name, isDirectory / isDir, size, lastModified / mtime, permissions }]` |
| `listFilesRecursive` | `maxDepth` | `paths` 或 `files`；返回 `unsupported: true` 或结构不符时宿主回退为逐层 `listFiles` |
| `readBytes` | 可选 `maxBytes` | `base64` / `payloadBase64` / `content`；超过 `maxBytes` 宿主抛 `FileReadTooLargeException` |
| `writeBytes` | `overwrite`, `payloadBase64` | 可忽略 |
| `resolvePath` | `followFinalLink` | `path`（缺失时回退入参 `path`） |
| `delete` | — | 可忽略 |
| `deleteRecursively` | — | 可忽略 |
| `rename` | `newPath` | 可忽略 |
| `copy` | `newPath`, `overwrite` | 可忽略 |
| `move` | `newPath`, `overwrite` | 可忽略 |
| `mkdirs` | — | 可忽略 |

能力开关 `filesystem: false` 时宿主拒绝文件操作（`IOException`），即使声明了 `handlers.fs` 也不会调用。

### `handlers.exec`：命令执行

- 入参：`{ backendId, command, projectPath?, timeoutMs }`；`timeoutMs` 默认宿主 `CommandEngine.DEFAULT_TIMEOUT_MS`（120 秒）。
- 返回：`stdout`（也接受 `output` / `content`）、`exitCode?`、`truncated?`。
- 当前适配器的 `runCommandStream` 也复用同一个 `exec` handler（发一次请求后把整段输出作为一行 + 退出码发出）；清单里的 `execStream` / `execHealth` 会被解析，但**当前源码没有调用它们**。
- `capabilities.command: false` 时不应声明/依赖 `handlers.exec`。

### `handlers.terminal`：共享终端标签

所有调用都带 `backendId` 与 `op`；只有 `capabilities.terminal: true` 且声明了 `handlers.terminal` 时宿主才挂载终端提供者。

| `op` | 入参 | 返回 |
|---|---|---|
| `start` | `command`, `title?`, `notify`, `sourceSessionId?` | `{ tabId }`；缺 `tabId` 报错 |
| `send` | `tabId`, `input`, `appendNewline` | `{ ok? }` |
| `write` | `tabId`, `text` | `{ ok? }` |
| `writeBytes` | `tabId`, `payloadBase64` | `{ ok? }` |
| `read` | `tabId` | `{ exists? , output / text / content }` |
| `list` | — | `{ tabs: [{ id, title?, isBackground?, running?, command?, ownerPluginId? }] }`；带 `ownerPluginId` 的条目会被跳过 |
| `close` | `tabId` | `{ ok? }` |

### `handlers.workspaceList` / `workspaceCreate` / `workspaceDelete` / `workspaceSelect`

- `workspaceList` 入参 `{ backendId }`；返回 `{ workspaces: [...] }` 或 `{ items: [...] }`。每项必须有 `id`、`name`、`path`（缺 `name`/`path` 的项被跳过，缺 `id` 抛 `WORKSPACE_INVALID`）；可选 `available`（默认 true）、`group`、`capabilities: { createChild?, delete?, git? }`（默认 true）。`type` 缺省按 `isRemoteEnvironment` 映射为 `remote` / `internal`。
- `workspaceCreate` 入参 `{ backendId, name, parentId? }`，返回工作区对象或 `{ workspace }`。
- `workspaceDelete` 入参 `{ backendId, workspaceId }`，返回 `{ ok? }`。
- `workspaceSelect` 入参 `{ backendId, workspaceId, name, path }`，返回 `{ ok? }`。
- 后三个 handler 当前只被适配器方法暴露，宿主尚未主动调用（见上）。

## 能力声明与真实行为的差异

- `capabilities.fileWatch` 与 `portForward` 在清单里可写，但 `PluginExecutionBackendAdapter.capabilities` 固定为 `false`，目前不生效。
- `terminal` 缺省 `false`；开启会要求 `handlers.terminal`。`filesystem` / `command` 缺省 `true`，所以只做终端或只做工作区列表的后端要显式关掉它们。
- `isRemoteEnvironment`（默认 true）决定 `workspaceList` 与 `host.workspaces.*` 中未写 `type` 的工作区默认归为 `remote` 还是 `internal`。

## `host.workspaces.*`（3，进程侧）

要求插件处于启用状态，且 `backendId` 必须等于本插件某个后端的完整 ID `<pluginId>:<localId>`（源码按 `backend.key` 精确匹配；只写局部 id 会得到 `FORBIDDEN`）；写入 `PluginWorkspaceRegistry`。

| 方法 | 入参 | 返回 |
|---|---|---|
| `host.workspaces.set` | `backendId`, `items`（或 `workspaces`） | 整体替换该后端的工作区；`{ ok: true, count }` |
| `host.workspaces.upsert` | 同上 | 按 `id` 合并；`{ ok: true, count }` |
| `host.workspaces.remove` | `backendId`, `workspaceIds: string[]` | 删除指定 id；`{ ok: true, count }` |

- `items` ≤ 500 项；每项对象必须有非空 `name`、`path`、`id`（否者 `PARAM_INVALID` / `WORKSPACE_INVALID`）。
- `type` 可写 `internal` / `external_local` / `remote`，缺省由后端 `isRemoteEnvironment` 决定。
- `available` 默认 true；`group` 默认空串；`capabilities.createChild` / `delete` / `git` 必须是布尔（默认 true）。
- `backendId` 为空报 `PARAM_INVALID`；不属于本插件报 `FORBIDDEN`；插件未启用报 `PLUGIN_INACTIVE`。
- 页面侧**没有** workspace 方法，只能由进程调用；也无法通过页面直接改工作区列表。