# 生命周期 Hooks

Hook 让插件在宿主的关键节点执行代码。清单里每条 hook 声明 `event`、`handler`，并按事件类型选择 `mode`：

- `observe`（默认）：只读通知，返回值忽略。
- `transform`：必须返回变更对象，可改写参数、结果或 HTTP 请求。
- `review`：代使用者审核权限请求，返回 `allow` / `deny` / `pass`。

**模式与事件必须匹配**，写错会在安装时被拒绝：`agent.tool.before`、`agent.tool.after`、`agent.http.before` 只能是 `transform`；`agent.permission.review` 只能是 `review`；其余只能是 `observe`。

## 事件总表（18 个）

| 事件 | 时机 | 模式 |
|---|---|---|
| `app.started` | App 主进程启动完成 | observe |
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

> [!WARNING]
> 官网 hooks 文档还列了 `app.foreground.changed`、`workspace.changed`、`chat.session.created`、`chat.messages.changed`、`chat.message.display` 等事件，但当前 `main` 的 `PluginHookEvents` **没有实现**。写进清单会得到 `FIELD_INVALID`，不会被派发。

## 载荷

所有 `agent.*` 事件都带公共字段：

| 字段 | 说明 |
|---|---|
| `runId` | 本轮运行标识，同一轮各事件一致 |
| `sessionId` | 会话标识；主会话与子代理各一个 |
| `scope` | `main` / `subagent` |
| `agentName` | 子代理名；主会话为 `null` |
| `mode` | `BUILD` / `PLAN` / `AUTO` |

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
| `plugin.*` | `pluginId`、`version`；`installed` 另带 `installedAt`、`previousVersion` |
| `backup.export.before` | `dir` = `data://backup-export` |
| `backup.import.finished` | `dir` = `data://backup-import`、`files`、`stats` |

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

- 必须同时声明 `contributes.backup`（`{ "purpose": "..." }`），并由使用者单独授权。
- `export` 时把额外数据写进 `payload.dir`，宿主负责打包；`import` 时从同一目录读回。
- 数据量控制在单文件 8 MiB、单插件 64 MiB 内；超限文件会被跳过并写日志。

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

观察型 hook 不需要返回值；抛错会计入熔断计数。需要写日志时可直接 `console.error`，或返回 `{ logs: [...] }`（≤ 50 行、单行 ≤ 500 字符）。
