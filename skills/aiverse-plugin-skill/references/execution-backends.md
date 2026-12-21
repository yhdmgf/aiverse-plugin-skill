# 插件执行后端（contributes.executionBackends）

插件可以把一个「执行后端」注册进宿主的全局 `ExecutionBackendRegistry`：模型 / Agent 选到该后端后，文件读写、命令执行、终端都转发给插件进程的 handler。规则来源：`PluginManifestParser.kt`、`PluginExecutionBackendAdapter.kt`、`PluginExecutionBackendRegistrar.kt`、`PluginBackendSupport.kt`、`PluginFileAccessProvider.kt`、`PluginCommandEngine.kt`、`PluginTerminalSessionProvider.kt`、`PluginBackendWorkspace.kt`、`PluginWorkspaceHostService.kt`、`WorkspaceRepository.kt`。

## 注册与生命周期

- 启用插件后，`PluginExecutionBackendRegistrar` 监听已启用插件，把每个 `executionBackends[]` 包装为 `ExecutionBackend` 注册；插件停用、卸载或移除声明时自动 `unregister` 并清空其工作区。
- 后端 ID 是 `<pluginId>:<localId>`（如 `demo.remote:ssh`）；工作区、`host.workspaces.*` 的 `backendId` 都用这个完整 ID。
- 清单声明了非空 `executionBackends` 时**必须**提供 `runtime`。
- 启用/同步时若声明了 `handlers.workspaceList`，注册器调用它并把结果写入 `PluginWorkspaceRegistry`；`WorkspaceRepository` 的状态流与 `refreshWorkspaces()` 会把插件工作区并入工作区列表（与本地工作区同名时本地优先），注册/变更后会同步刷新。
- `WorkspaceRepository` 在选中插件后端工作区、在该后端下新建/删除工作区时，会分别调用适配器的 `selectWorkspace` / `createWorkspace` / `deleteWorkspace`（对应 `workspaceSelect` / `workspaceCreate` / `workspaceDelete` handler）；handler 返回 `false` 或 `null` 时按现有流程降级。
- 插件版本升级/停用时 `PluginExecutionBackendRegistrar` 会卸载旧适配器、清理工作区，重新注册新版本。

## 进程侧协议：`backend.invoke`

宿主调用插件 handler 的请求是 JSON-RPC `method: "backend.invoke"`，优先通过二进制 IPC，失败时回退 NDJSON（见 [binary-ipc.md](binary-ipc.md)）：

```json
{
  "jsonrpc": "2.0",
  "id": "2",
  "method": "backend.invoke",
  "params": { "handler": "backend.fs", "args": { "backendId": "demo.remote:ssh", "op": "readFile", "path": "/repo/README.md" } }
}
```

> SDK `definePlugin()` 已放行 `backend.invoke`（`SUPPORTED_METHODS` 含 6 种方法），handler 第二个参数 `context` 可拿 `payload` / `payloadStream` / `signal`。不用 SDK 时自行处理 stdin 或 IPC 均可。

返回值统一由 `unwrapMeta` 解包：

- 二进制 IPC 下，handler 返回 `Uint8Array` 或 `binaryResult(payload, meta?)` 时 `payload` 走二进制；普通对象进 `meta`（或 `{result:{...}}`）。
- NDJSON 或只有 meta 时，读 `{result:{...}}` 内层；没有内层且 meta 为空时尝试把 `payload` 按 UTF-8 JSON 解析。
- 返回 `{ "ok": false, "error": { "message": "..." } }` 或抛 JSON-RPC 错误时转成宿主异常，错误码原样透传。
- 通用 `extractBytes` 顺序：`payload` → `base64` / `payloadBase64` → `content`（UTF-8）。

### `handlers.fs`：文件操作

每次调用 `args` 都带 `backendId`、`op`、`path`，按 `op` 追加字段。**`writeFile` / `writeBytes` / `writeStream` 会把文件内容放进请求二进制 payload**（旧插件仍可在 `args` 里读 `content` / `payloadBase64` 以兼容 NDJSON 回退）：

| `op` | 额外入参 / 二进制 | 宿主读取的返回 |
|---|---|---|
| `readFile` | — | `payload`（原始字节按 UTF-8）；或 meta `content` / `base64` |
| `writeFile` | `overwrite`, `encoding`；payload = 文件字节 | 可忽略；`ok:false` 视为失败 |
| `stat` | — | `exists`、`isDirectory` / `isDir`、`isFile`、`size`、`lastModified` / `mtime`、`permissions` |
| `permissions` | — | `permissions`（缺省 `---`） |
| `fingerprint` | — | `fingerprint`；`unsupported:true` 或缺失时宿主会在 ≤ 8 MiB 文件上回退 `readBytes` 算 SHA-256 |
| `listFiles` | — | `entries: [{name, isDirectory/isDir, size, lastModified/mtime, permissions}]` |
| `listFilesRecursive` | `maxDepth` | `paths` 或 `files`；`unsupported:true` 或结构不符时宿主逐层 `listFiles` 回退 |
| `readBytes` | 可选 `maxBytes` | 二进制 payload 或 `base64` / `payloadBase64` / `content`；超过 `maxBytes` 抛 `FileReadTooLargeException` |
| `writeBytes` | `overwrite`；payload = 字节 | 可忽略 |
| `readStream` | — | 用 `Flow`/异步生成器逐块 yield 字节（`STREAM_DATA` payload）；用于大文件读取、逐行读取与复制到本地 |
| `writeStream` | `overwrite`；请求通过 `uploadBinary` 上传字节流（`context.payloadStream`） | meta `bytesWritten`，缺省取返回 payload 长度 |
| `resolvePath` | `followFinalLink` | `path`（缺失回退入参 `path`） |
| `delete` | — | 可忽略 |
| `deleteRecursively` | — | 可忽略 |
| `rename` | `newPath` | 可忽略 |
| `copy` / `move` | `newPath`, `overwrite` | 可忽略 |
| `mkdirs` | — | 可忽略 |

- 错误码映射：`NOT_FOUND` / `ENOENT` → `NoSuchFileException`；`FILE_EXISTS` / `EEXIST` → `FileAlreadyExistsException`；`TOO_LARGE` → `FileReadTooLargeException`；其余转 `IOException`。
- `capabilities.filesystem: false` 时宿主直接拒绝文件操作，不调用 handler。

### `handlers.exec` / `execStream` / `execHealth`：命令与健康检查

- `exec`：入参 `{ backendId, command, projectPath?, timeoutMs, unbounded? }`（`timeoutMs` 钳到 1–`CommandEngine.MAX_TIMEOUT_MS`，默认 120 秒；超时 RPC 另加 5 秒开销）。返回 `{ output, exitCode?, truncated? }`（也兼容 `stdout` / `content`）。`unbounded:true` 时宿主把 `MAX_UNBOUNDED_CHARS` 之外的输出截断并设 `outputTruncated`。异常时返回 `CommandResult("Error: ...", null)`，不抛给界面。
- `execStream`（可选）：通过二进制流式调用，逐块 yield。每块可以是 `{type:"exit", exitCode}`（或 meta 直接带 `exitCode`）表示退出；其它块取 meta `text` 或 payload UTF-8，按行发 `CommandEvent.Line`。流里没发退出事件时宿主补 `Exit(0)`；二进制不可用会自动回退一次同步 `exec`。
- `execHealth`（可选）：调用 `ensureInstalled()` 时调用，入参 `{backendId}`，15 秒超时；返回 `{ready? | healthy? | ok?}`（缺省 true）、`provisioned?`、`shell?`、`message?` / `reason?`。`ready:false` 或异常让后端进入失败状态并抛错。没声明 `execHealth` 时命令能力直接视为就绪。
- `capabilities.command: false` 时不走任何命令 handler，`runCommand*` 返回「当前执行后端不支持命令执行」。

### `handlers.terminal`：共享终端标签

只有 `capabilities.terminal: true` 且声明了 `handlers.terminal` 时才挂载 `PluginTerminalSessionProvider`。所有调用带 `backendId` 与 `op`：

| `op` | 入参 | 返回 |
|---|---|---|
| `start` | `command`, `title?`, `notify`, `sourceSessionId?` | `{ tabId }`；缺 `tabId` 报错 |
| `send` | `tabId`, `input`, `appendNewline` | `{ ok? }`（缺省 true） |
| `write` | `tabId`, `text` | `{ ok? }` |
| `writeBytes` | `tabId`, `payloadBase64` | `{ ok? }`（字节以 Base64 放进 args） |
| `read` | `tabId` | `{ exists?, output / text / content }`；`exists:false` 返回 null |
| `list` | — | `{ tabs: [{id, title?, isBackground?, running?, command?, ownerPluginId?}] }`；带 `ownerPluginId` 的条目会被跳过 |
| `close` | `tabId` | `{ ok? }` |

终端相关调用是阻塞式 `runBlocking(Dispatchers.IO)` 包装，失败返回 `false` / `null` / 空列表。

### `handlers.workspaceList` / `workspaceCreate` / `workspaceDelete` / `workspaceSelect`

- `workspaceList` 入参 `{ backendId }`；返回 `{ workspaces: [...] }` 或 `{ items: [...] }`。每项必须有 `id`、`name`、`path`（缺 `name`/`path` 的项跳过，缺 `id` 抛 `WORKSPACE_INVALID`）；可选 `available`（默认 true）、`group`、`capabilities: { createChild?, delete?, git? }`（必须布尔，默认 true；类型不对抛 `PARAM_INVALID`）。`type` 按 `isRemoteEnvironment` 映射为 `remote` / `internal`。
- `workspaceCreate` 入参 `{ backendId, name, parentId? }`，返回工作区对象或 `{ workspace }`；不合法/缺字段返回 null。
- `workspaceDelete` 入参 `{ backendId, workspaceId }`，返回 `{ ok? }`（缺省 true）。
- `workspaceSelect` 入参 `{ backendId, workspaceId, name, path }`，返回 `{ ok? }`（缺省 true）。
- 以上四个 handler 现在会在 `WorkspaceRepository` 刷新、选择、新建、删除工作区时被调用；插件没声明对应 handler 时宿主按本地/原有流程处理。

## 能力声明

- `capabilities` 字段（缺省）：`filesystem` true、`command` true、`terminal` false、`fileWatch` false、`portForward` false、`isRemoteEnvironment` true；`workspaceDiscovery` 为 `scan`（默认）/ `register` / `hybrid`；`projectConfigLocation` 为 `workspaceDir` / `appPrivateDir`（默认）。
- 能力开关已开启时必须提供对应 handler：`filesystem`→`fs`、`command`→`exec`、`terminal`→`terminal`；只做终端或只做工作区列表的后端要显式关掉 `filesystem` / `command`。
- **本轮变化**：`fileWatch`、`portForward` 不再被适配器强制写死为 `false`，而是按清单原值透传给宿主 `BackendCapabilities`；但执行后端协议目前**没有**文件监听 / 端口转发 handler，声明为 true 只会让能力位为 true，插件侧还没有对应调用通道，实际文件监听仍走宿主页面桥 `fs.watch` / 本地 `host.ports.*`。
- `isRemoteEnvironment` 决定 `workspaceList` 与 `host.workspaces.*` 中未写 `type` 的工作区默认归为 `remote` 还是 `internal`。
- `projectConfigLocation` 为 `workspaceDir` 时 `isRemoteEnvironment` 必须为 `false`（即 `workspaceDir` 只允许本地后端），否则安装校验直接拒绝该后端项。

## `host.workspaces.*`（4，进程侧）

要求插件处于启用状态，且 `backendId` 必须等于本插件某个后端的完整 ID `<pluginId>:<localId>`（源码按 `backend.key` 精确匹配；只写局部 id 会得到 `FORBIDDEN`）；写入 `PluginWorkspaceRegistry`。

| 方法 | 入参 | 返回 |
|---|---|---|
| `host.workspaces.set` | `backendId`, `workspaces`（兼容 `items`） | 整体替换该后端的工作区；`{ ok: true, count }` |
| `host.workspaces.upsert` | 同上 | 按 `id` 合并；`{ ok: true, count }` |
| `host.workspaces.remove` | `backendId`, `workspaceIds: string[]` | 删除指定 id；`{ ok: true, count }` |
| `host.workspaces.setDefaultModel` | `backendId`, `workspaceId?`, `providerId`, `model` | 设置该后端或指定工作区的默认模型；`{ ok: true, backendId, workspaceId?, providerId, model }` |

- 最多 500 项；每项对象必须有非空 `id`、`name`、`path`（否则 `PARAM_INVALID` / `WORKSPACE_INVALID`）。
- `type` 可写 `internal` / `external_local` / `remote`，缺省由后端 `isRemoteEnvironment` 决定；`available` 默认 true；`group` 默认空串；`capabilities.createChild` / `delete` / `git` 必须布尔（默认 true）。
- SDK 导出 `workspaces.upsert(backendId, workspaces)` / `workspaces.set(backendId, workspaces)` / `workspaces.remove(backendId, workspaceIds)` / `workspaces.setDefaultModel(backendId, providerId, model, workspaceId?)`。
- `backendId` 为空报 `PARAM_INVALID`；不属于本插件报 `FORBIDDEN`；插件未启用报 `PLUGIN_INACTIVE`。页面侧没有 workspace 方法，只能由进程调用。
- **默认模型（`setDefaultModel`）**：校验 `backendId` 属于本插件且启用、`providerId` / `model` 去空白非空（否则 `PARAM_INVALID`）；`providerId` 必须是本插件的插件提供商（`plugin:<本插件ID>:<局部ID>`），否则 `FORBIDDEN`。`workspaceId` 可省略或空白，表示后端级默认；有值时表示工作区级默认。写入内存 `PluginWorkspaceModelRegistry`（`backendId -> workspaceId / ""`），不落盘；工作区级优先，未命中回退后端级（`""`）。插件卸载、从启用列表移除或移除对应 executionBackend 时清理。新建会话（`createSession`）、空会话首次运行绑定模型与 Agent `resolveProviderConfig` 时，会在会话绑定模型之后、全局默认模型之前采用该默认；仅有 provider 已启用、有可用 Key 且模型在列表内才生效，缺失插件提供商时报 `plugin_default_provider_missing`，无效则继续回退全局默认。建议在 `app.started` 或后端注册后重新调用。