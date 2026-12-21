# 外部会话源（sessionSources 与 sessions）

规则来源：`domain/PluginManifestParser.kt`、`domain/session/PluginSessionModels.kt`、`runtime/PluginSessionSourceService.kt`、`runtime/PluginSessionHostService.kt`、`runtime/PluginSessionRegistry.kt` 与 SDK `types/host.d.ts`。

插件可以把外部服务（如远端主机或第三方聊天）的会话接进 AiVerse 侧栏。当前源码同时支持两套协议：

| 贡献键 | 协议 | 调用方式 | 现状 |
|---|---|---|---|
| `contributes.sessionSources` | 旧版（legacy） | `ui.invoke` / `params.handler` | 原有能力保留 |
| `contributes.sessions` | 新版（sessions） | `sessions.invoke` / `params.handler` | 本轮新增；SDK 已放行 `sessions.invoke` |

同一插件可以同时声明两类条目，宿主会各自建分组。

## 一、新版 `contributes.sessions`

### 清单形状

```json
{
  "contributes": {
    "sessions": [
      {
        "id": "remote",
        "title": { "default": "Remote Agents", "zh-CN": "远程代理" },
        "description": "可选说明",
        "handlers": {
          "refresh": "sessions.refresh",
          "readMessages": "sessions.read",
          "watchMessages": "sessions.watch",
          "readAttachment": "sessions.attachment",
          "createSession": "sessions.create",
          "deleteSession": "sessions.delete",
          "renameSession": "sessions.rename",
          "pinSession": "sessions.pin"
        }
      }
    ]
  }
}
```

- `sessions` 数组最多 **32** 项；每项只允许 `id`、`title`、`description`、`handlers`，未知字段报 `UNSUPPORTED_FIELD`。
- `id` 规则 `^[A-Za-z][A-Za-z0-9_-]{0,63}$`，数组内唯一；完整 sourceKey 为 `<pluginId>:<localId>`，宿主展示会话 id 为 `<sourceKey>|<rawSessionId>`。
- `title` 必填本地化文本 ≤ 80；`description` 可选 ≤ 600，缺省空串。
- `handlers` 必填对象，只允许以下 8 个键，值必须匹配 handler 名正则 `^[A-Za-z][A-Za-z0-9_.-]{0,63}$`：
  - **`readMessages` 必填**（宿主读取会话分页历史）。
  - 可选：`refresh`、`watchMessages`、`readAttachment`、`createSession`、`deleteSession`、`renameSession`、`pinSession`。
- `sessions` 属于需要进程的贡献：清单声明了非空 `sessions` 时必须提供 `runtime`（`needsRuntime` 包含它）。`engines.pluginApi` 建议 `^1.1.0`，旧宿主会把 `sessions` 当未知贡献拒绝。

### 宿主调用

调用形式是 JSON-RPC `method: "sessions.invoke"` + `params: { handler, args }`；SDK `definePlugin()` 已支持。每个 handler 的 `args` 都带 `sourceId`（局部 id）与 `sourceKey`（`<pluginId>:<localId>`），`sessionId` 均为去掉 `<sourceKey>|` 前缀的原始 id。

| handler | 何时调用 | 入参 | 返回值 / 现行为 |
|---|---|---|---|
| `refresh` | 宿主刷新会话列表时（20 秒超时） | `{sourceId, sourceKey}` | 若返回 `{sessions:[...]}` 且非空，宿主直接替换该来源的会话列表；没声明 `refresh` 不算错误，可由插件主动推送 |
| `readMessages` | 打开/翻页读取会话历史（60 秒超时） | `{sourceId, sourceKey, sessionId, cursor?, maxMessages}`，`maxMessages` 钳制 1–100 | `{messages | items: [...], sessionId?, title?, status?, hasMore?, nextCursor?}` |
| `watchMessages` | 开始跟随某会话时调用一次（60 秒超时） | `{sourceId, sourceKey, sessionId}` | 当前宿主**忽略返回值**，调用结果仅作为通知；增量更新请通过 `host.sessions.*` 推送或让前端继续 `readMessages` 刷新。SDK 类型里的 `ExternalSessionWatchEvent` / `afterCursor` 目前未接入宿主 |
| `readAttachment` | 读取已加载消息中的附件块（30 秒超时） | `{sourceId, sourceKey, sessionId, messageId, attachmentId, offset?, maxBytes?}`；`maxBytes` 钳制 1–256 KiB | `{data, offset, size, eof, mimeType}`，`data` 为 Base64；单块默认且最大 256 KiB，单附件上限 32 MiB |
| `createSession` | 新建外部会话 | `{sourceId, sourceKey, title?}` | 返回 `{session}` 或会话对象；宿主解析后同步侧栏 |
| `deleteSession` | 删除外部会话 | `{sourceId, sourceKey, sessionId}` | 返回 `{ok?}` / `{deleted?}`（缺省视为成功）；宿主移除侧栏项并清理附件缓存 |
| `renameSession` | 重命名外部会话 | `{sourceId, sourceKey, sessionId, title}`（`title` 不能为空白，否则 `PLUGIN_SESSION_TITLE_EMPTY`） | 返回 `{session?}` / `{title?}`；宿主更新标题 |
| `pinSession` | 置顶 / 取消置顶 | `{sourceId, sourceKey, sessionId, pinned, isPinned}` | 返回 `{session?}` / `{pinned?}`；宿主更新置顶状态 |

> 新版 `sessions` 的列表、历史、附件读取与会话管理均已接通；`watchMessages` 仍作为通知调用并忽略返回值。旧版 `sessionSources` 的 `sendMessage` / `interruptSession` 仍只走旧协议，新版 `sessions` 打开发送会报 `PLUGIN_SESSION_SEND_UNSUPPORTED`。
>
> `readAttachment` 只接受当前来源、当前会话中**已加载消息**的附件块；附件块必须提供稳定 `id`（≤ 256 字符），可用 `size` 声明总字节数，缺省按读取块累计，超过 32 MiB 拒绝（`PLUGIN_SESSION_ATTACHMENT_NOT_FOUND` 等错误）。宿主不接受插件给出的 `path` / `url`，也不会跨会话复用缓存。聊天页会把外部历史附件映射为真实附件卡片，按 256 KiB 分块回读并校验会话身份；会话切换、来源移除或插件版本变化后旧缓存失效。未声明 `readAttachment`、附件缺少 `id` 或来源不支持读取时，附件保持 `[附件：文件名]` 文本降级。

### 会话摘要与会话页格式

`refresh` 响应里的 `sessions` 每项可给：

| 字段 | 说明 |
|---|---|
| `sessionId` / `id` | 原始会话 id（带 `<sourceKey>|` 前缀会被自动剥离） |
| `title` | 缺省显示占位「…」 |
| `status` | 缺省由 `running` 决定 `running` / `idle`；`running: true` 优先 |
| `updatedAt` | 毫秒时间戳 |
| `group` | 缺省 `hostName · workspaceTitle · sourceTitle` 拼出 |
| `hostName` / `workspaceTitle` | 用于默认分组 |
| `capabilities` | 字符串数组，原样透传给界面 |
| `providerId` / `model` / `executionMode` | 透传 |
| `isPinned` / `pinned` | 置顶标记 |
| `workflowId` | 可选；声明该外部会话绑定的插件工作流 id（同插件 `<pluginId>:<localId>`，trim 后 ≤ 200 字符，空白忽略），两套会话协议都会解析。宿主校验工作流存在且归属同一插件后才生效；用户在聊天页切到该插件的其他工作流或清空后，以宿主内存覆盖为准，直到插件重新推送会话列表 |
| `mode` | 可选；`BUILD` / `PLAN` / `AUTO` / `EXPERT`（trim、大小写不敏感；非法值忽略），两套会话协议都会解析。打开会话时作为初始模式，未声明或非法按 `BUILD`；宿主在聊天页切换后更新活跃会话摘要并用于 `chat.mode.changed` 的 `previousMode` |
| `reasoningEffort` | 可选；`NONE` / `AUTO` / `MINIMAL` / `LOW` / `MEDIUM` / `HIGH` / `XHIGH` / `MAX`（trim、大小写不敏感），两套会话协议都会解析。打开会话时作为初始思考强度，未声明或非法按 `MEDIUM`；宿主在聊天页切换后更新活跃会话摘要并发出 `chat.reasoning_effort.changed`（`previousEffort` / `effort` / `sessionSource=external`，外部另带 `pluginId`、`sourceKey`） |

> **绑定插件工作流后的发送行为**：`workflowId` 有效时，用户发消息优先由宿主执行该工作流的 `startTurn` 回合（优先于 `executionMode: "remote"` 与插件会话 `sendMessage`），流式事件投影到插件会话覆盖层。工作流 `capabilities.attachments: false`（默认）时，附件会在输入 / 入队前被拒绝并保留草稿并提示当前工作流不支持附件；`true` 才走插件工作流附件暂存与 `readAttachment` 链路。宿主把本回合产出的用户提问、assistant 与 tool 消息持久化到 App 私有 `filesDir/plugin-workflow-messages/<sha256(sourceKey + NUL + sessionId)>.json`（不写 Room），下次打开会话时与插件回放的消息合并，并按 id 或（同角色且去首尾空白后正文相同）去重；只存在于覆盖存储的用户提问会按时间戳插回对应助手回复之前。删除外部会话（`deleteSession` / `host.sessions.remove`）或卸载插件时，该会话 / 插件的覆盖消息一并清理。

`readMessages` 响应统一用 `parsePage` 解析：

- `messages`（也接受 `items`）数组，每项至少 `id` 与 `role`（缺省 `assistant`）；`createdAt?`、`status?`（缺省 `done`）、`blocks?`。
- 没有 `blocks` 时兼容扁平字段：`reasoning?`、`content` / `text`、`toolCalls?: [{id|callId, name, status, arguments|args, result|output}]`、`toolResult?` → 自动组装成块。
- `blocks` 块类型：`text`、`reasoning` / `thinking`、`tool` / `tool_call`、`attachment` / `file` / `image`（`kind?`、`name?`/`fileName?`、`mimeType?`、`path?`/`url?`、`id?`、`size?`）、`notice` / `system` / `info`；未知类型若带 `text` 按文本块。`id` 是稳定附件 ID，`size` 是可选总字节数；读取附件必须使用 `id`，不能使用 `path` / `url`。
- 返回 `sessionId`、`title`（也接受 `session.title`）、`status`（也接受 `session.status`）、`hasMore`、`nextCursor`。

### 推送界面状态：`host.sessionSource.*` / `host.sessions.*`

两套方法名都落到同一来源注册表，且都会校验 `sourceId` 必须是本插件已启用的 `sessionSources` **或** `sessions` 条目（`sourceKey` 也接受，取最后一段）；区别在于 `host.sessions.upsert` 是增量新增 / 覆盖，`host.sessions.replaceAll` 才与 `host.sessionSource.setSessions` 一样整体替换：

| 方法 | 入参 | 说明 |
|---|---|---|
| `host.sessions.upsert` | `{sourceId, sessions \| items}` | 按 `sessionId` 增量新增 / 覆盖指定会话，其它已有会话保留；单项最多 1000 条；返回 `{ok, count}` |
| `host.sessions.replaceAll` / `host.sessionSource.setSessions` | `{sourceId, sessions \| items}` | 整体替换该来源的会话列表，单项最多 1000 条；返回 `{ok, count}` |
| `host.sessions.remove` | `{sourceId, sessionIds}` | 移除指定 sessionId 并清理这些会话的覆盖工作流消息；返回 `{ok, count}` |
| `host.sessions.setLoading` / `host.sessionSource.setLoading` | `{sourceId, loading}` | 来源加载态 |
| `host.sessions.setError` / `host.sessionSource.setError` | `{sourceId, error}` | 来源错误文案（≤ 1000 字符） |
| `host.sessions.setThinking` / `host.sessionSource.setThinking` | `{sourceId, sessionId, visible, text?}` | 「正在思考」文案（≤ 200，缺省「…」） |
| `host.sessionSource.setMessages` | `{sourceId, sessionId, page: {messages: [...], ...}, revision?}` | 以 `snapshot` 事件发布整页消息；超过 100 条或序列化 > 4 MiB 报 `PARAM_INVALID` |
| `host.sessionSource.pushEvent` | `{sourceId, sessionId, type, ...}` | `type` 仅 `tool-start` / `tool-output` / `tool-end` / `message` / `turn-end`；`tool-*` 必须有 `callId`；整体 > 1 MiB 拒绝 |
| `host.sessions.requestQuestion` / `cancelQuestion` | 见 [host-api.md](host-api.md) | 原生结构化问答卡 |

SDK 在 `index.ts` 导出了 `sessions` 辅助对象，均有类型签名：`sessions.upsert(sourceId, sessions)`、`sessions.remove(sourceId, sessionIds)`、`sessions.replaceAll(sourceId, sessions)`、`sessions.setLoading(sourceId, loading)`、`sessions.setError(sourceId, error?)`、`sessions.setThinking(sourceId, sessionId, visible, text?)`、`sessions.requestQuestion(params)`、`sessions.cancelQuestion(params)`；`host.sessionSource.setMessages` / `pushEvent` 对应 SDK 导出的 `sessionSource.setMessages(options)` / `sessionSource.pushEvent(options)`。

## 二、旧版 `contributes.sessionSources`

```json
{
  "id": "remote",
  "title": { "default": "Remote" },
  "handlers": {
    "listSessions": "sessions.list",
    "readSession": "sessions.read",
    "refresh": "sessions.refresh",
    "sendMessage": "sessions.send",
    "interruptSession": "sessions.interrupt",
    "createSession": "sessions.create"
  }
}
```

- 只允许 `id`、`title`、`handlers`；`handlers` 只允许 `listSessions`、`readSession`、`sendMessage`、`interruptSession`、`createSession`、`refresh`，其中 `listSessions` 与 `readSession` 必填。数组上限 64 项。
- 宿主用 `ui.invoke` 按 `params.handler` 调这些 handler；入参：
  - `listSessions`：`{offset: 0, limit: 200}` → `{sessions:[...], errors?:[...]}`。
  - `readSession`：`{sessionId, cursor?, maxMessages}` → 同上的会话页结构。
  - `refresh`：`{sourceId}`（20 秒超时）；插件随后用 `host.sessionSource.setSessions` 推送。
  - `sendMessage`：`{sessionId, message, operationId, attachments?}`；消息文本 ≤ 32,000 字符，附件最多 8 个；返回受理结果，消息内容由插件继续拉取/推送。
  - `interruptSession`：`{sessionId}`。
- 旧版实时跟随由宿主调用 `sessionSource.follow` handler（`{sessionId}`），离开会话调用 `sessionSource.unfollow`（`{sessionId}`），不是清单声明的方法。
- `createSession`：宿主以 `{title?}` 调用（经 `ui.invoke`）；返回 `{session}` 或会话对象，解析后同步侧栏分组（与新版 `sessions` 共用实现）。
- 推送接口与新版共用上表 `host.sessionSource.*` / `host.sessions.*`。

## 超时与错误

| 场景 | 超时 / 行为 |
|---|---|
| `refresh` | 20 秒；失败把 `PLUGIN_SESSION_REFRESH_FAILED:<原因>` 写入来源错误 |
| `readAttachment` | 30 秒 |
| 其它新版 handler、旧版 handler | 60 秒 |
| 未声明 `refresh` 的旧版来源 | 标记错误 `PLUGIN_SESSION_REFRESH_UNSUPPORTED`；新版允许省略 |
| 来源不存在 / 插件未启用 | `PLUGIN_SESSION_SOURCE_NOT_FOUND` / `PLUGIN_INACTIVE` |
| 新版会话 `sendMessage` | `PLUGIN_SESSION_SEND_UNSUPPORTED` |
| 未声明旧版 `sendMessage` / `interruptSession` | `PLUGIN_SESSION_SEND_UNSUPPORTED` / `PLUGIN_SESSION_INTERRUPT_UNSUPPORTED` |
| 无效响应（非对象） | `PLUGIN_SESSION_INVALID_RESPONSE` |

插件停用后来源不再出现在列表，外部消息也不会写入 Room 数据库；切换插件版本/重装会重建该来源分组。