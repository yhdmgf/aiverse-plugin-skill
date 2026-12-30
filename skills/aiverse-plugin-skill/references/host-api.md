# 进程侧 host.* 接口

插件进程通过 `hostCall("host.方法", { 参数 })` 调用宿主（等价于发一条 JSON-RPC 请求，等 `id` 匹配的响应）。以下按宿主实际方法统计，当前共 **113 个**方法；页面侧同名能力与入参限制见 [pages-slots.md](pages-slots.md)。SDK 类型声明已同步端口（`port` / `localPort` / `host` + 旧字段兼容）、`setDraft` / `getDraft`、登录、终端轮询、工作区默认模型（`workspaces.setDefaultModel`）、按请求执行通道 `channel`、聊天队列方法（`sendMessage.interject` / `listQueuedMessages` / `cancelMessage` / `editMessage` / `sendFile`）、`ui.openFile` / `ui.pickFile`、`shizuku.exec` 的 `push` / `pull` 与 `app.info().pluginApi` 等最新签名。

错误码是稳定字符串，常见：`PARAM_MISSING`、`PARAM_INVALID`、`PATH_DENIED`、`TOO_LARGE`、`METHOD_UNKNOWN`、`METHOD_UNSUPPORTED`、`PLUGIN_INACTIVE`、`MODEL_ACCESS_NOT_DECLARED`、`CANCELLED`、`TIMEOUT`、`REQUEST_EXISTS`、`NOT_REMEMBERABLE`、`PORT_LIMIT`、`PORT_FORWARD_FAILED`、`MESSAGE_NOT_FOUND`、`MESSAGE_NOT_EDITABLE`、`CHANNEL_UNAVAILABLE`、`SESSION_NOT_FOUND`、`NOT_FOUND`、`FILE_UNSHAREABLE`、`INSTALL_PERMISSION_REQUIRED`、`NO_ACTIVITY`、`FILE_PICKER_BUSY`、`FILE_PICKER_TIMEOUT`。

## 路径与数据目录

- 本地模式：真实绝对路径就是容器内路径（与终端一致）；SSH 模式：`host.fs.*` 默认操作远端路径（可用 `channel` 单次覆盖）。
- `~` 展开到 home；裸相对路径挂到工作区根；`data://` 映射到插件自己的数据目录（卸载即清除）。
- 路径 ≤ 1024 字符，不能修改受保护根目录。

## 执行通道 channel

`host.fs.*`（全部 11 个方法）、`host.bash`、`host.terminal.run`、`host.chat.sendFile` 与 `host.ui.openFile` 支持可选 `channel`：

- `follow`（默认，省略或 `null` 等价）跟随当前执行模式；`local` 固定手机本地容器；`remote` 固定当前 SSH 服务器（仅 App 处于远程模式可用，否则报 `CHANNEL_UNAVAILABLE`）。
- 只影响本次调用，不修改全局执行模式；非字符串或非法值报 `PARAM_INVALID`。
- 远程模式下显式 `local` 不绑定本地工作区，工作区根回退到本地容器 HOME。
- `host.terminal.run` 创建的终端标签绑定创建时的通道，后续 `poll` / `write` / `stop` / `close` 均沿用该通道。

## 文件 `host.fs.*`（11）

| 方法 | 入参 | 限制 / 返回 |
|---|---|---|
| `host.fs.read` | `path`, `offset?`, `limit?` | 不传 `limit` 且整文件超 512 KiB 报 `TOO_LARGE`；传 `limit` 可按字节窗口分段读取；返回 `{content, size, returned, nextOffset}`（`size` 为文件总字节数，`nextOffset` 读到尾等于 `size`） |
| `host.fs.write` | `path`, `content` | 内容 ≤ 1 MiB，原子写 |
| `host.fs.append` | `path`, `content` | 追加后总大小 ≤ 1 MiB |
| `host.fs.list` | `path` | 最多 500 条 |
| `host.fs.stat` | `path` | `{exists, isDir, size, mtime}` |
| `host.fs.mkdir` | `path` | 含父目录 |
| `host.fs.delete` | `path` | 文件或目录 |
| `host.fs.rename` | `from`, `to` | 目标存在报 `FILE_EXISTS` |
| `host.fs.copy` | `from`, `to`, `overwrite?` | 默认不覆盖 |
| `host.fs.readBinary` / `writeBinary` | `path` / `path`, `base64` | 读 ≤ 512 KiB，写解码后 ≤ 1 MiB |

## Shell 与终端（8）

| 方法 | 入参 | 限制 |
|---|---|---|
| `host.bash` | `command`（≤ 4000 字符）, `timeout?`, `channel?` | 默认 30 秒，1–300 秒；返回 `{output, exitCode, truncated}` |
| `host.terminal.run` | `command`, `title?`, `channel?` | 新建共享终端标签并绑定创建时的通道，页面关闭不停止 |
| `host.terminal.poll` | `tabId`, `offset` | 只保留最近 128 KiB；返回 `{output, offset, state, exitCode?, truncated}`，`state` 为 `running` / `finished` / `cancelled`，命令结束后返回真实 `exitCode`（被 `terminal.stop` 中断为 `cancelled`），输出中宿主追加的退出标记行会被剥离 |
| `host.terminal.write` | `tabId`, `text`, `appendNewline?` | 文本 ≤ 4000 字符 |
| `host.terminal.stop` | `tabId` | Ctrl-C，2 秒未退则关闭 |
| `host.terminal.close` | `tabId` | 关闭标签 |
| `host.terminal.list` | — | 只列本插件创建的标签 |
| `host.shizuku.exec` | `command`, `timeout?`, `push?`, `pull?` | `command` ≤ 4096 字符；默认 120 秒，钳制 1–1800 秒；输出经临时文件 FD 回传，不再按字符数截断（`truncated` 恒 `false`）；需 `contributes.shizuku` 并获授权 |

`host.shizuku.exec` 的 `push` / `pull` 支持工作区与宿主临时目录互传文件：

- `push` 与 `pull` 每项为 `{path, name?}`：`push` 的 `path` 是工作区源文件，`pull` 的 `path` 是写回工作区后的目标路径；`name` 是宿主临时目录中的文件名，省略时取 `path` 的文件名，必须是不含 `/` 的单级文件名（不能是 `.` / `..`，也不能含 NUL），同组内不能重名。`path` 支持工作区路径、`~` 与 `data://`。
- `push` / `pull` 各自最多 16 项；推送文件必须是普通文件且单个 ≤ 64 MiB。
- 命令执行前宿主把 `push` 源文件复制到 `/data/local/tmp/aiverse-shizuku/<name>`；命令结束后把宿主临时目录中的 `pull` `<name>` 写回 `pull.path`（覆盖目标文件），最后清理临时文件。
- 参数或文件名不合法、推送文件不存在或超限返回 `PARAM_INVALID`；搬运失败返回 `SHIZUKU_FAILED`（命令已执行但拉回失败时同样报此错）。

## SSH（2，需 `contributes.ssh`）

| 方法 | 入参 | 说明 |
|---|---|---|
| `host.ssh.list` | — | 列出**全部已保存的 SFTP 协议 SSH 连接**：`{servers: [{id, name}]}`；声明 `ssh` 不按服务器收窄范围 |
| `host.ssh.exec` | `serverId`, `command`, `timeout?` | `serverId` 须为已保存的 SFTP 连接（否则 `SSH_SERVER_NOT_FOUND`）；`command` ≤ 4096 字符；默认 120 秒，钳制 1–1800 秒；stdout + stderr 合并为 `output`；独立连接，用完即关 |

## 端口映射（3）

`host.ports.forward` 接受官方形状 `{ port, localPort?, host? }`（`port` 为服务器侧目标端口 1–65535，默认 `host` 为 `127.0.0.1`，`localPort` 是期望的手机侧端口，实际以返回为准），兼容旧字段 `requestedPort` / `targetHost` / `targetPort`；返回 `{ id, localPort, remoteHost, remotePort, url, direct }`（`url = http://127.0.0.1:<localPort>`，`direct` 当前恒为 `false`），并附带旧字段 `requestedPort` / `targetHost` / `targetPort`。同一插件对同一 `host:port` 重复 `forward` 会复用已有映射。`host.ports.close` 用 `{ id }` 关闭（兼容旧字段 `port` / `requestedPort`）→ `{ closed }`；`host.ports.list` → 上述完整映射对象数组。仅绑定 `127.0.0.1`，进程退出时全部回收。

## 聊天与会话 `host.chat.*`（23）

全部限定当前工作区。

| 方法 | 关键参数 | 说明 |
|---|---|---|
| `listSessions` | `includeSubagents?`, `limit?` | 会话列表 |
| `createSession` | `title?`, `mode?` | 新建会话；`mode` 支持 `build` / `plan` / `auto` |
| `listMessages` | `sessionId`, `limit`, `before` / `after` 二选一 | 历史消息，`hasMore` 指示分页 |
| `sendMessage` | `sessionId`, `text`, `interject?` | 真正发送一轮对话，消耗 token；`text` ≤ 32000 字符；返回 `{sessionId, messageId, accepted}`；会话忙碌时默认入队等待，`interject: true` 改为用户插话搭车送达（空闲时按普通发送；忙碌时下一批工具结果送达，本轮无工具调用则结束后开新一轮） |
| `listQueuedMessages` | `sessionId` | 查看当前待执行队列；返回 `{sessionId, messages: [{messageId, text, createdAt, position}]}` |
| `cancelMessage` | `sessionId`, `messageId?` 或 `all?` | 取消排队消息；`all: true` 清空队列，否则必须给 `messageId`，未匹配报 `MESSAGE_NOT_FOUND`；返回 `{sessionId, cancelled}`（`cancelled` 为取消数量） |
| `editMessage` | `sessionId`, `messageId`, `text` | 编辑消息；`text` 非空且 ≤ 32000 字符；优先改排队消息（`queued: true`），否则编辑已落库的用户消息（`queued: false`，非 USER 角色报 `MESSAGE_NOT_EDITABLE`，找不到报 `MESSAGE_NOT_FOUND`）；返回 `{sessionId, messageId, queued, ok}` |
| `sendFile` | `sessionId`, `path`, `name?`, `mimeType?`, `text?`, `channel?` | 按 `channel` 读取源文件并作为附件发送；文件不存在或不是文件报 `NOT_FOUND`，超过「发送文件大小上限」报 `TOO_LARGE`；返回 `{sessionId, messageId, fileName, path, sizeBytes, accepted}` |
| `setDraft` | `sessionId?`, `text`, `append?`, `at?` | `at: "cursor"` 写入当前光标 / 选区；返回 `{sessionId?, accepted}` |
| `getDraft` | `sessionId?` | 读取输入框文本草稿（不含附件），返回 `{sessionId, text}`；省略 `sessionId` 时取当前工作区最近选中的会话，不要求聊天页存活，无法解析会话返回 `SESSION_NOT_FOUND` |
| `stop` / `openSession` | `sessionId` | 中止当前轮次 / 切换会话；返回 `{sessionId, accepted}` |
| `getSession` | `sessionId` | 会话详情 |
| `setModel` | `sessionId`, `providerId`, `model` | 切换会话模型 |
| `renameSession` / `pinSession` / `deleteSession` | `sessionId`（改名带 `title`，置顶带 `pinned`） | 改名 / 置顶返回 `{ok, session}`；删除返回 `{sessionId, accepted}` |
| `getRunState` | `sessionId` | 返回 `{sessionId, run, queuedCount}`；`queuedCount` 为当前待执行排队消息数 |
| `waitForRun` | `sessionId`, `timeoutMs?` | 等本轮结束，返回 `{sessionId, timedOut, run}`，`timedOut` 表示超时；`timeoutMs` 默认 120000，范围 1000–600000 |
| `listApprovals` | `sessionId` | 返回 `{sessionId, tool, question, plan}`，无待处理项为 `null` |
| `resolveToolApproval` | `sessionId`, `requestId`, `choice` | `once` / `allow` / `always` / `reject` / `deny` |
| `resolveQuestion` | `sessionId`, `requestId`, `answers: [{question, selected: [...], customText?}]` | 回答问答卡；`customText` 去空白非空时 ≤ 2000 字符；无待答问题抛 `APPROVAL_NOT_FOUND` |
| `resolvePlanApproval` | `sessionId`, `requestId`, `choice` | 计划确认 |

`sendMessage` / `sendFile` / `setDraft` / `stop` / `openSession` / `deleteSession` 需要聊天页存活（否则 `CHAT_UI_UNAVAILABLE`）；`getDraft` 直接读草稿存储，不要求聊天页存活。聊天页请求队列已满返回 `CHAT_BUSY`。`sendFile` 未传 `text` 时使用宿主默认的「已接收文件：<fileName>（<containerPath>）」文案。

## 模型句柄 `host.model.*`（7，需 `contributes.modelAccess`）

插件拿不到 Key；请求经宿主适配器发出，计入对应供应商用量。

| 方法 | 说明 |
|---|---|
| `listProviders` | 可用供应商，不含 Key / 地址 / 自定义头 |
| `listModels` | 指定供应商的模型，不联网 |
| `create` | 创建句柄；`name` ≤ 64、`systemPrompt` ≤ 64 KiB；`params` 支持 `temperature`（0–2）、`maxOutputTokens`（1–65536，发送前再钳到模型上限）、`reasoningEffort`（≤ 32 字符） |
| `start` | 发起流式调用，请求体 ≤ 3 Mi 字符 |
| `read` | `{streamId, cursor?, maxEvents?, waitMs?}`：`cursor` 默认 0，`maxEvents` 默认 100（1–500），`waitMs` 默认 10000（0–20000 毫秒）；事件类型 `text` / `reasoning` / `toolCall` / `retry` / `keySwitch`（`usage` 仅随终态 `final.usage` 返回） |
| `cancel` / `close` | 取消流 / 释放句柄 |

每个插件最多同时 16 个句柄、8 条流。未声明 `modelAccess` 调用返回 `MODEL_ACCESS_NOT_DECLARED`。

## 插件提供商 `host.providers.*`（8）

只作用于本插件注册的提供商；`providerId` 可传局部 ID 或 `plugin:<插件ID>:<局部ID>`。

- `register(providerId, name, format, baseUrl, options?)`：`format` 为 `openai` / `anthropic` / `gemini`；`options` 仅 `openai`（`useResponseApi`、`useResponseWebSocket`）与 `gemini`（`useResponseApi`）有意义。
- `unregister`、`setBaseUrl`、`setApiKey`（空串清除，只加密落盘、不回显；返回 `{providerId, hasKey}`，值按 UTF-8 ≤ 16 KiB）。`register` 的 `name` 1–80 字符；每插件最多 64 个提供商、每个最多 500 个模型（超出 `MODEL_LIMIT`），模型名/显示名 ≤ 200；`contextTokens` 1–10,000,000，token/预算上限字段 ≤ 100,000,000，价格 0–1,000,000。
- `listModels`、`addModel`、`deleteModel`、`setModelContext`。

宿主会给插件的 provider 请求自动带 `X-AiCode-Session-Id`，网关可用它路由到当前会话。

## 宿主工具 `host.tools.*`（4）

| 方法 | 说明 |
|---|---|
| `host.tools.list` | 返回当前对 AI 暴露的工具 `{tools}`（最多 200 项，`includeSchema` 时附 `inputSchema`；只读） |
| `host.tools.execute` | 执行内置 / MCP 工具；`plugin__` 工具与依赖会话的工具被拒绝；受权限策略约束 |
| `host.tools.pending` | 本插件发起的待审批请求 |
| `host.tools.resolve` | 回传使用者选择 |

应用内浏览器就是内置工具 `browser`，`arguments` 形如 `{ "action": "navigate", "url": "https://example.com" }`，动作包括 `navigate`、`click`、`type`、`getText`、`screenshot`、`evaluate`、`scroll`、`back`、`forward`、`reload`。

## 外部会话源推送（6 + 6 别名，需 `contributes.sessionSources` 或 `contributes.sessions`）

`host.sessionSource.setSessions`、`setMessages`、`pushEvent`、`setLoading`、`setError`、`setThinking`。

`host.sessions.upsert` 按 `sessionId` 增量新增或覆盖指定会话（其它已有会话保留，单项最多 1000 条，返回 `{ok, count}`）；`host.sessions.replaceAll` 才是整体替换，等价于 `host.sessionSource.setSessions`；`host.sessions.remove`、`setLoading`、`setError`、`setThinking` 与 `host.sessionSource.*` 对应方法一致。两套命名都同时支持旧版 `sessionSources` 与新版 `sessions` 来源（`sourceId` 或 `sourceKey`，取最后一段匹配）。参数与限制见 [sessions.md](sessions.md)。

SDK 导出 `sessions` 辅助对象（`upsert/remove/replaceAll/setLoading/setError/setThinking/requestQuestion/cancelQuestion`）与 `sessionSource`（`setMessages/pushEvent`）；`workspaces` 辅助对象对应下面的 `host.workspaces.*`（含 `setDefaultModel`）；`workflows.readAttachment` 对应下面的附件读取。

## 系统能力（16）

| 方法 | 说明 |
|---|---|
| `host.clipboard.read` / `write` | 剪贴板文本：读返回 `{text}`（空或非文本为空串），写返回 `{ok}`；按 UTF-8 字节上限 1 MiB |
| `host.share.text` / `image` / `file` | 系统分享：`text` ≤ 100000 字符；图片 / 文件支持当前可访问路径（工作区或本地文件，远程 SSH 路径会先复制到本地缓存），≤ 20 MiB |
| `host.ui.openUrl` | 只用系统浏览器打开 http(s)，拿不到 Cookie |
| `host.ui.openFile` | 用系统对应 App 打开文件；APK（`.apk` / `.apks` / `.xapk`）走系统安装器，返回 `{ok, install}`；路径规则同 `host.fs.*`，支持 `channel` |
| `host.ui.pickFile` | 拉起系统文件选择器，返回 `{files:[{name, path, size, mimeType}]}`；选中文件复制到插件数据目录 `data://picked/` |
| `host.webview.login` | 应用内登录页取 Cookie，见下 |
| `host.app.info` | `{packageName, versionName, versionCode, pluginApi, sdkInt, languageTag, isForeground}` |
| `host.app.isForeground` | 是否前台 |
| `host.log` / `host.log.write` | 同一实现的两个名字：`level` 仅 `debug` / `info` / `warn` / `error`，`message` ≤ 2000 字符，`tag?` ≤ 64 字符，缺省 `plugin:<pluginId>`，返回 `{ok}` |
| `host.notify` | 系统通知，按插件独立 tag（`plugin:<pluginId>[:key]`）；`title` ≤ 100、非空，`body` ≤ 1000，`key?` ≤ 64 且不能含控制字符；缺权限或通知关闭抛 `NOTIFICATION_PERMISSION_DENIED` / `NOTIFICATION_DISABLED`，成功返回 `{ok}` |
| `host.tip` | 聊天内提示条：`title?` ≤ 80、`text` ≤ 500、`action.label` ≤ 24；同插件仅留最新一条，队列最多 3 条；`action.handler`（`^[A-Za-z][A-Za-z0-9_.-]{0,63}$`）以 `ui.invoke` 回调（`{tipId, action:"primary"}`，10 秒超时），失败仅记录日志 |
| `host.http.request` | 宿主代理 HTTP，见下 |

### `host.ui.openFile` / `host.ui.pickFile`

- **打开文件**：`path` 规则同 `host.fs.*`（远程路径按 `channel` 先复制本地副本）；`.apk` / `.apks` / `.xapk` 走系统安装器并返回 `install: true`，其余按 MIME 交给系统 App。文件不存在 / 不是文件 / 无法复制返回 `NOT_FOUND`；缺少安装未知应用权限时跳转系统设置并返回 `INSTALL_PERMISSION_REQUIRED`；无处理应用返回 `NO_ACTIVITY`；文件无法分享返回 `FILE_UNSHAREABLE`。
- **文件选择器**：需要 App 处于前台（否则 `NO_ACTIVITY`）；`multiple` 默认 false，`mimeTypes` 默认 `["*/*"]`，最多 20 项、每项 ≤ 128 字符且不能含控制字符（否则 `PARAM_INVALID`）；选中文件复制到插件数据目录 `data://picked/`（最多 20 个，重名自动改名），返回的 `path` 可直接用于 `host.fs.*` / `host.ui.openFile`；用户取消返回空数组；同一时间只允许一个待处理请求（`FILE_PICKER_BUSY`），120 秒未选择返回 `FILE_PICKER_TIMEOUT`。

### `host.http.request`

- 参数：`url`（≤ 4096 字符，仅 http/https）、`method`（默认 GET；仅 `GET` / `POST` / `PUT` / `PATCH` / `DELETE` / `HEAD`）、`headers?`（≤ 64 项，名称 `^[A-Za-z0-9-]{1,64}$`，值 ≤ 8192 字符且仅可见 ASCII/制表符，禁止 `Host` / `Content-Length` / `Connection` / `Transfer-Encoding` / `Expect` / `Upgrade`）、`body?`（≤ 1 MiB；`GET`/`HEAD` 不可带）、`timeout?`（秒，默认 30，范围 1–60）。
- 不跟随重定向、不注入宿主凭据；响应体最多 1 MiB；未设 `Content-Type` 时按 `application/json` 发送；`POST` / `PUT` / `PATCH` 无 body 时发送空体；响应头多值以 `, ` 合并。
- 返回 `{status, headers, body, truncated}`。

### `host.webview.login`

- 应用内打开登录页，用户点「保存」后回传该域 Cookie（含 HttpOnly）。
- 必须使用者确认，且校验域名白名单；凭证只在内存传递，不落盘、不写日志。
- `loginUrl` 的 host 必须等于 `targetDomain` 或是其子域。
- 可选 `cookieName`（只回传指定 Cookie）、`timeoutMs`（默认 5 分钟，10 秒–10 分钟）、`localStorageKeys`（≤ 10 个）、`userAgent`（仅默认值，使用者选择优先）。
- 返回 `{url, finalUrl, cookies}`；声明了 `localStorageKeys` 时附 `localStorage`。
- 关闭 / 取消报 `CANCELLED`，超时报 `TIMEOUT`，同一插件并发请求报 `REQUEST_EXISTS`。
- `cookies` 是 `{name: value}` 对象；`localStorage` 是 `{key: value}`（只含声明的键）。
- `url` 与 `loginUrl` 都接受，同时提供时 `url` 优先；`targetDomain` 的优先级为 `cookieUrls` 首个 host > `targetDomain` > 登录页自身 host（同时给了 `cookieUrls` 和 `targetDomain` 时也取前者）。
- **后续请求不会自动带 Cookie**：登录成功后把 `cookies` 存进 `host.secrets`，每次手动拼 `Cookie` 头。

## 密钥存储 `host.secrets.*`（4）

`get` / `set` / `delete` / `list`。`key` 须匹配 `^[A-Za-z0-9._-]{1,64}$`，值按 UTF-8 计 ≤ 64 KiB；按插件 ID 隔离、加密落盘；`list` 只返回键名，`get` 返回 `{value}`（不存在的键为空串），`set` / `delete` 返回 `{ok}`。写入（`set` / `delete`）前校验已有存储文件；文件损坏或 schema 版本不支持时返回 `STORAGE_FAILED`，不会覆盖或清空原有数据。

## 浮层 `host.overlay.*`（4，需 `contributes.overlay` 与系统悬浮窗权限）

`create(surface)`、`update(overlayId, …)`、`close(overlayId | surface)`、`postMessage(overlayId | surface, payload)`。`create` 的 `visibilityPolicy` 缺省 `always`；同一插件同一 `surface` 重复 `create` 复用已有窗口（仅同步 `visibilityPolicy`），不新增。浮层页面的消息以 `overlay.message` 回到进程，handler 的 `args` 为 `{overlayId, payload}`，单次超时 30 秒，失败只写日志。App 有系统「显示在其他应用上层」权限时首次 `create` 自动记录插件级授权，无需提前在详情页开启；缺系统权限返回 `OVERLAY_SYSTEM_PERMISSION_MISSING`，未声明返回 `OVERLAY_NOT_DECLARED`，每插件最多 3 个 / 全局 8 个窗口，超限返回 `OVERLAY_LIMIT`。

## 授权卡片与提问（4 + 1）

| 方法 | 说明 |
|---|---|
| `host.permissions.request` | `sessionId` ≤ 1024（当前工作区或本插件外部会话）、`requestId` ≤ 256（等待中同插件唯一，重复 `REQUEST_EXISTS`）、`title` ≤ 200、`description` ≤ 4000、`operation` ≤ 8000 字符且 `kind` ≤ 100、`timeoutMs` 1 秒–10 分钟；返回 `allow` / `deny` / `cancel` |
| `host.permissions.cancel` | `requestId` ≤ 256；返回 `{cancelled}` |
| `host.sessions.requestQuestion` | 向用户发起原生结构化问答卡（与模型侧同一套问答面板），见下 |
| `host.sessions.cancelQuestion` | 撤回尚未回答的提问；返回 `{requestId, sessionId, status:"not_found", cancelled:false}` 或 `{..., status:"cancelled", cancelled:true}` |
| `host.askUser.pick` | 宿主渲染单选；`title` ≤ 200，1–20 个选项（`id` 非空唯一 ≤ 100、`label` 非空 ≤ 200、`description` ≤ 500），`version` 默认 1；返回 `{selected}` / `{canceled:true}`，`version > 1` 返回 `{status:"UNSUPPORTED"}` |

卡片只对本次有效，不产生永久授权，也不能覆盖宿主工具的 DENY / PLAN。

### `host.sessions.requestQuestion`

- 入参：`sessionId`（兼容 `sourceKey|sessionId` 复合串，取最后一段）、`requestId`（1–200 字符，插件内幂等）、`questions`、`timeoutMs?`（默认 5 分钟，钳制 5 秒–10 分钟）。
- `questions`：1–4 项；每项 `{ question(≤500), header?(≤64), options(2–4 项，label 唯一、≤200，description? ≤1000), multiSelect?(默认 false) }`。
- 返回 `{ requestId, sessionId, status, ... }`，**结果类状态不 reject**：
  - `answered`：附 `answers: [{ question, selected: string[], customText? }]`。
  - `dismissed`：用户选择补充说明，转交自定义输入。
  - `cancelled`：`cancelQuestion` 撤回、其他终止，附 `reason: "request_cancelled"`（`cancelQuestion` 也会把等待中的 `requestQuestion` 以该原因结束）。
  - `timeout`：等待超时。
  - `already_resolved`：同 `(pluginId, sessionId, requestId)` 已完成过；附 `previousStatus`、`reason?`。
- 参数错误抛 `PARAM_INVALID`；同一 `requestId` 仍在等待抛 `REQUEST_EXISTS`；同一会话同时等待 ≥ 3 个抛 `QUESTION_LIMIT`。
- 会话必须属于当前工作区且存在，否则按会话校验错误返回。

## 工作区与工作流附件（5）

| 方法 | 说明 |
|---|---|
| `host.workspaces.set` / `upsert` / `remove` | 维护插件执行后端的工作区列表（需 `executionBackends`），详见 [execution-backends.md](execution-backends.md) |
| `host.workspaces.setDefaultModel` | `{backendId, workspaceId?, providerId, model}`：为插件执行后端的工作区（省略/空白 `workspaceId` 为后端级）设置默认模型；校验后端与提供商归属本插件，见 [execution-backends.md](execution-backends.md) |
| `host.workflows.readAttachment` | 在插件工作流回合内分块读取本轮暂存附件（需 `workflows` + `attachments: true`），详见 [workflows.md](workflows.md) |

这 5 个方法已按最新源码实现；SDK 另提供 `workspaces.*`（含 `setDefaultModel`）与 `workflows.readAttachment` 封装。新版会话源与二进制 IPC 不新增 `host.*` 方法，只新增进程侧 `sessions.invoke` 调用方式与环境变量（见 [sessions.md](sessions.md)、[binary-ipc.md](binary-ipc.md)）。
