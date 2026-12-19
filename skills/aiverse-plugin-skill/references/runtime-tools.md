# 运行时、JSON-RPC 与工具

插件的业务进程由 `runtime` 启动，工作目录是插件安装目录。宿主与进程之间用 **stdin / stdout 单行 JSON-RPC 2.0** 通信，一行一条，不能跨行；TS 项目通常用 `@jieapi/plugin-sdk`（当前 `^0.2.0`，对应 `pluginApi ^1.0.0`，新能力写 `^1.1.0`）封装。

## 启动方式

| 类型 | 默认命令 | 入口后缀 | 入口上限 |
|---|---|---|---|
| `javascript` | `node <entry>` | `.js` / `.mjs` / `.cjs` | 2 MiB |
| `python` | `python3 <entry>` | `.py` | 2 MiB |

- `command` 会覆盖默认命令，数组直接交给 `execve`，不经 shell。
- 进程环境变量：`AICODE_PLUGIN_ID`、`AICODE_DATA_DIR`（即 `data://`）、`AICODE_WORKSPACE`。
- `resident: true` 不参与 10 分钟空闲回收；停用 / 卸载 / 版本替换 / App 退出仍会关闭。
- 声明了 `runtime.dependencies` 时，宿主在插件目录执行固定命令准备依赖：

| tool | 命令 |
|---|---|
| `npm` | 有 `package-lock.json` 用 `npm ci`，否则 `npm install --no-audit --no-fund` |
| `pip` | `python3 -m venv .venv && .venv/bin/pip install --disable-pip-version-check -r <file>` |

## 消息形状

宿主 → 插件：

```json
{"jsonrpc":"2.0","id":"1","method":"tool.invoke","params":{"handler":"tools.echo","args":{"text":"hi"}}}
{"jsonrpc":"2.0","id":"2","method":"hook.invoke","params":{"handler":"hooks.before","args":{}}}
{"jsonrpc":"2.0","id":"3","method":"ui.invoke","params":{"handler":"actions.sync","args":{}}}
{"jsonrpc":"2.0","id":"4","method":"backend.invoke","params":{"handler":"backend.fs","args":{"backendId":"demo.remote:ssh","op":"readFile","path":"/repo/a.txt"}}}
{"jsonrpc":"2.0","id":"5","method":"workflow.invoke","params":{"handler":"workflow.start","args":{"sessionId":"s1","turnId":"t1"}}}
```

插件 → 宿主返回：

```json
{"jsonrpc":"2.0","id":"1","result":{"text":"hi"}}
{"jsonrpc":"2.0","id":"2","error":{"code":"PLUGIN_ERROR","message":"something failed"}}
```

插件主动请求宿主：

```json
{"jsonrpc":"2.0","id":"host-1","method":"host.fs.read","params":{"path":"data://notes.md"}}
```

插件通知页面（无 `id`，只处理 `plugin.event`；`workflow.event` 会被宿主工作流总线单独接管）：

```json
{"jsonrpc":"2.0","method":"plugin.event","params":{"name":"records.changed","payload":{"count":4}}}
{"jsonrpc":"2.0","method":"plugin.event","params":{"name":"workflow.event","payload":{"turnId":"t1","type":"assistant.delta","text":"你好"}}}
```

- 宿主下发 `tool.invoke`、`hook.invoke`、`ui.invoke`、`backend.invoke`（执行后端，见 [execution-backends.md](execution-backends.md)）、`workflow.invoke`（Agent 工作流，见 [workflows.md](workflows.md)）；会话源、页面动作、提示条按钮也走 `tool.invoke` / `ui.invoke`，都按 `params.handler` 路由到 handler 表。
- **SDK 0.2.0 限制**：`definePlugin()` 的 `SUPPORTED_METHODS` 只含 `tool.invoke` / `hook.invoke` / `ui.invoke`，收到 `backend.invoke` / `workflow.invoke` 会回 `METHOD_UNKNOWN`；要用这两个新贡献需要自己写 stdin 分发（或等 SDK 更新）。
- `result` 为 `undefined` 时宿主收到 `null`；抛错转成 `error`。
- `stderr` 会转入应用日志；handler 还可以返回 `logs` 数组（≤ 50 行、单行 ≤ 500 字符）。

## 最小运行时（无 SDK）

```js
const readline = require("node:readline");
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");

const handlers = {
  "tools.echo": async (args) => ({ message: `Hello, ${args.name || "world"}!` }),
  "actions.sync": async () => ({ message: "已同步" })
};

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (!message || typeof message.method !== "string" || message.id == null) return;
  const handler = handlers[message.params?.handler];
  if (!handler) {
    return send({
      jsonrpc: "2.0", id: message.id,
      error: { code: "HANDLER_NOT_FOUND", message: message.params?.handler }
    });
  }
  Promise.resolve()
    .then(() => handler(message.params.args || {}))
    .then(
      (result) => send({ jsonrpc: "2.0", id: message.id, result: result ?? null }),
      (error) => send({
        jsonrpc: "2.0", id: message.id,
        error: { code: error.code || "PLUGIN_ERROR", message: String(error.message || error) }
      })
    );
});
```

## SDK 写法

```ts
// src/index.ts
import { definePlugin } from "@jieapi/plugin-sdk";
import { tools } from "./handlers/tools";

definePlugin({ handlers: tools });
```

```ts
// src/handlers/tools.ts
import { hostCall, type PluginHandler } from "@jieapi/plugin-sdk";

export const tools: Record<string, PluginHandler> = {
  "tools.echo": async (args) => {
    const text = String(args.text ?? "");
    await hostCall("host.fs.write", { path: "data://echo.txt", content: text });
    return { text };
  }
};
```

| 导出 | 用途 |
|---|---|
| `definePlugin({ handlers })` | 注册 handler 并启动消息循环，每个进程调用一次 |
| `hostCall<T>(method, params?)` | 调用宿主方法，错误时 Promise reject |
| `emit(name, payload?)` | 向同插件页面推事件 |
| `log(message)` | 写 stderr，转入应用日志 |
| `PluginHandler` / `PluginArgs` | handler 与入参类型 |

handler 键必须与清单里 `tools[].handler`、`hooks[].handler`、`uiEntries[].handler`、`sessionSources[].handlers.*`、`executionBackends[].handlers.*`、`workflows[].handlers.*` 完全一致。

## 工具

- 对模型暴露名：`plugin__<清洗后的插件ID>__<清洗后的工具id>`，如 `demo.hello` 的 `echo` → `plugin__demo_hello__echo`。
- 参数由 `inputSchema`（JSON Schema，根 `type: "object"`）描述；宿主不替你补默认值。
- 首次调用有授权提示；PLAN 模式按外部工具拦截；每次调用重新判断权限，上次批准不会放行下次。
- 单次工具调用超时 **120 秒**；超时结束本次调用，但不终止常驻进程。
- 页面也能调用同一 handler：`aicode.invoke("tools.echo", { text: "hello" })`。
- 工具声明不会执行 handler；首次调用才启动进程。

## 委托执行

`agent.tool.before` 的 transform hook 可返回：

```json
{ "delegate": { "handler": "tools.remote" } }
```

- 只选择执行方，不要在 before 里直接执行。
- 宿主收齐最终参数并重新完成权限与模式检查后，以 `tool.invoke` 调用该 handler；委托不扩大 PLAN / DENY 的权限。
- 首个合法委托固定归属其插件、版本与 handler，后续 hook 仍可改参数或拒绝，但不能抢占执行方。
- 委托 handler 会收到 `operation: "start" | "next" | "cancel"`；单次操作 35 秒（cancel 2 秒），整轮最长 30 分钟。

## 外部会话源 handler

`sessionSources[].handlers` 的请求都走 `tool.invoke`，`params.args` 形状：

| handler | 用途 |
|---|---|
| `listSessions` | 返回会话分组与列表；可增量推送 |
| `readSession` | 分页读取指定会话历史消息 |
| `sendMessage` | 在外部会话中发送消息 |
| `interruptSession` | 中止当前轮次 |
| `createSession` | 新建外部会话 |
| `refresh` | 宿主触发列表刷新 |

运行时侧用 `host.sessionSource.setSessions`、`setMessages`、`pushEvent`、`setLoading`、`setError`、`setThinking` 增量维护界面；发送通道与展示解耦。

## 超时与熔断

| 场景 | 限制 |
|---|---|
| 工具调用 | 120 秒 |
| 观察型 hook | 30 秒 |
| transform hook | 10 秒（整轮合计 20 秒） |
| HTTP transform（`agent.http.before`） | 3 秒（合计 5 秒） |
| 代审核 review | 5 分钟 |
| 执行后端调用（`backend.invoke`） | 默认 120 秒，随命令 `timeoutMs` 透传 |
| 工作流 `startTurn` | 300 秒（流式输出走 `plugin.event` 通知） |
| 工作流 `cancelTurn` | 10 秒 |
| 停用 / 卸载生命周期 hook | 10 秒 |
| 并发 hook RPC | 最多 8 个 |
| 熔断 | 连续失败 3 次后打开 60 秒 |

超时按单次调用计，不会因为一次超时杀掉整个常驻进程；但 hook 连续失败会触发熔断，期间该 hook 不再执行。

## 构建产物约定

- 运行时打成单文件（esbuild，CommonJS，目标 Node 12 即可），`dist/main.js` 与清单入口一致。
- 页面由 Vite 产出 HTML + 资源；若 HTML 内联全部 JS/CSS，包最小、路径问题最少。
- `node_modules`、`.venv` 留在插件目录供运行进程引用，但**不要打进发布 zip**；侧载打包会跳过它们。
- TypeScript 只影响开发；宿主只加载构建产物，源码写错类型不会在安装时提示。
