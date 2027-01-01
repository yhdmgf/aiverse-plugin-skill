# 运行时、JSON-RPC 与工具

插件的业务进程由 `runtime` 启动，工作目录是插件安装目录。宿主与进程之间默认用 **stdin / stdout 单行 JSON-RPC 2.0** 通信，一行一条，不能跨行；进程启动后若握手成功会切到本机 **二进制 IPC socket**（帧协议、流式与上传见 [binary-ipc.md](binary-ipc.md)），不可用时自动回退 NDJSON。TS 项目通常用 `@jieapi/plugin-sdk`（包版本 `^0.3.0`，已放行全部 7 种 invoke 方法；`pluginApi` 对应 `^1.1.0`）封装。

## 启动方式

| 类型 | 默认命令 | 入口后缀 | 入口上限 |
|---|---|---|---|
| `javascript` | `node <entry>` | `.js` / `.mjs` / `.cjs` | 2 MiB |
| `python` | `python3 <entry>` | `.py` | 2 MiB |

- `command` 会覆盖默认命令，数组直接交给 `execve`，不经 shell。
- 进程环境变量：`AICODE_PLUGIN_ID`、`AICODE_PLUGIN_VERSION`、`AICODE_DATA_DIR`（即 `data://`）、`AICODE_WORKSPACE`；IPC 可用时另有 `AICODE_IPC_SOCKET`、`AICODE_IPC_TOKEN`；插件商店设置的下载镜像（`downloadMirror`）非空时另下发 `AICODE_GITHUB_MIRROR`（镜像变更需重启进程后生效）。
- `resident: true` 不参与 10 分钟空闲回收；停用 / 卸载 / 版本替换 / App 退出仍会关闭。
- 声明了 `runtime.dependencies` 时，Node.js 依赖默认使用 npm，可在插件页右上角设置里的「插件依赖包管理器」切换为 pnpm（老用户没有该设置时按 npm 处理；切换只影响之后的依赖准备和开发构建，不会自动重装已安装插件）。
- **npm / pip（默认）**：仍使用宿主依赖缓存（按依赖清单文件及其同目录的 `package-lock.json` / `npm-shrinkwrap.json` / `requirements.lock` 内容哈希生成指纹，目录在 `aiverseDir/dependencies/<pluginId>/<fingerprint>`，带 `.complete` 标记）。命中则把缓存的 `node_modules` / `.venv` 直接链接进插件安装目录，跳过安装；未命中在 `dependencies/.staging/` 里安装，成功后提交缓存并清理旧/孤立缓存。
- **pnpm（可选）**：依赖指纹覆盖 `runtime.type`、tool、依赖清单文件及同目录的 `pnpm-lock.yaml` / `package-lock.json` / `npm-shrinkwrap.json` / `requirements.lock`。若插件安装目录的 `node_modules` 存在且 `.aiverse-pnpm-fingerprint` 等于当前指纹，直接复用；否则在 `dependencies/.staging/` 生成仅含生产 `dependencies` 的 `package.json`，存在 `package-lock.json` 且无 `pnpm-lock.yaml` 时先执行 `pnpm import >/dev/null 2>&1 || true`，再执行 `pnpm install --prod --no-frozen-lockfile`；成功后把 staging 的 `node_modules` 直接移入插件安装目录并写入 `.aiverse-pnpm-fingerprint`。pnpm 不再写入宿主 `dependencies/` 缓存，依赖去重依靠容器全局 pnpm store 的硬链接共享。安装命令：

| tool | 命令 |
|---|---|
| `npm`（npm，默认） | 在 staging 中写入仅含生产 `dependencies` 的 `package.json`；执行 `npm install --no-save --package-lock=false --no-audit --no-fund` |
| `npm`（pnpm，可选） | 在 staging 中写入仅含生产 `dependencies` 的 `package.json`，按条件 `pnpm import` 后执行 `pnpm install --prod --no-frozen-lockfile` |
| `pip` | `python3 -m venv .venv && .venv/bin/pip install --disable-pip-version-check -r <file>` |

- 依赖加载：pnpm 模式下插件安装目录里的 `node_modules` 是真实目录（不是指向宿主缓存的符号链接）；npm / pip 模式下可能是符号链接。都不要在打包时收进 zip（侧载/打包本身也会跳过它们）。刚切换包管理器或升级插件版本后，旧依赖可能需要重新点「准备依赖」。
- 容器与自动安装：容器缺少 Node.js 或 python3 时提示前往终端执行「环境安装」；环境安装会在包含 Node.js 时自动安装 pnpm（固定 `npm install -g pnpm@10 --no-audit --no-fund`，通过 `pnpm --version` 校验可执行，失败再尝试 corepack 准备 `pnpm@10`）。pnpm 12 起改为原生二进制，在 Android PRoot 容器内可能无法执行并表现为 `pnpm: not found`。插件依赖准备或开发构建时若缺少可用 pnpm 且已有 node，也会先按同样方式自动安装（180 秒超时；corepack 60 秒），仍失败才提示安装 pnpm 或切回 npm；不会静默改用 npm。

## 消息形状

宿主 → 插件：

```json
{"jsonrpc":"2.0","id":"1","method":"tool.invoke","params":{"handler":"tools.echo","args":{"text":"hi"}}}
{"jsonrpc":"2.0","id":"2","method":"hook.invoke","params":{"handler":"hooks.before","args":{}}}
{"jsonrpc":"2.0","id":"3","method":"ui.invoke","params":{"handler":"actions.sync","args":{}}}
{"jsonrpc":"2.0","id":"4","method":"backend.invoke","params":{"handler":"backend.fs","args":{"backendId":"demo.remote:ssh","op":"readFile","path":"/repo/a.txt"}}}
{"jsonrpc":"2.0","id":"5","method":"workflow.invoke","params":{"handler":"workflow.start","args":{"sessionId":"s1","turnId":"t1"}}}
{"jsonrpc":"2.0","id":"6","method":"sessions.invoke","params":{"handler":"sessions.refresh","args":{"sourceId":"remote","sourceKey":"demo.remote:remote"}}}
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

- 宿主下发 `tool.invoke`（AI 插件工具 / 委托执行）、`hook.invoke`、`ui.invoke`（槽位动作、页面 `aicode.invoke`、旧版 `sessionSources` handler、浮层 `overlay.message`、tip 按钮回调；动作入口也可返回 Adaptive Card）、`dashboard.invoke`（`contributes.dashboards` 面板渲染与 `submit` 回调）、`backend.invoke`（执行后端）、`workflow.invoke`（Agent 工作流）、`sessions.invoke`（新版外部会话源）。SDK 当前 `SUPPORTED_METHODS` 已包含这 7 种，按 `params.handler` 路由到 handler 表。
- 兼容两种入参：带 `params.handler` 时以 `params.args` 调用对应 handler；没有 `params.handler` 时 SDK 也允许 `handlers[method]` 直接作为处理器（此时参数为整个 `params`）。找不到时回 `METHOD_UNKNOWN`。
- `workflow.invoke` 的 handler 可以返回 `AsyncIterable`（异步生成器），SDK 会逐个 `emitWorkflowEvent(turnId, item)` 转发事件，迭代返回值作为最终 result（二进制 IPC 路径另见 [binary-ipc.md](binary-ipc.md)）。
- `result` 为 `undefined` 时宿主收到 `null`；抛错转成 `error`（`error.code || "PLUGIN_ERROR"`）。
- `stderr` 会转入应用日志（tag `plugin:<pluginId>`）；handler 还可以返回 `logs` 数组（≤ 50 行、单行 ≤ 500 字符），同样写入该插件日志。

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
| `definePlugin({ handlers })` | 注册 handler 并启动消息循环 / IPC 服务，每个进程调用一次 |
| `hostCall<T>(method, params?)` | 调用宿主方法，错误时 Promise reject（IPC 就绪后自动走 IPC） |
| `emit(name, payload?, rawPayload?)` | 向同插件页面推事件；第三参数可带 `Uint8Array` 走二进制事件 |
| `emitWorkflowEvent(turnId, event)` | 以 `workflow.event` 通知发送一个工作流事件 |
| `log(message)` | 写 stderr，转入应用日志（tag `plugin:<pluginId>`） |
| `workspaces.upsert/set/remove(backendId, …)` | `host.workspaces.*` 的类型化封装 |
| `workspaces.setDefaultModel(backendId, providerId, model, workspaceId?)` | `host.workspaces.setDefaultModel` 的位置参数封装；省略 `workspaceId` 时写入后端级默认 |
| `providers.register/setApiKey/listModels/addModel(params)` | 本插件运行时注册的供应商维护封装 |
| `sessions.upsert/remove/replaceAll/setLoading/setError/setThinking/requestQuestion/cancelQuestion` | `host.sessions.*` 类型化封装（`upsert` 按 `sessionId` 增量新增/覆盖，`replaceAll` 整体替换） |
| `workflows.readAttachment(attachmentId, turnId, options?)` | 工作流附件分块读取封装 |
| `sessionSource.setMessages(options)` / `pushEvent(options)` | 旧版会话源推送封装 |
| `createEventCoalescer(options)` | 按 key + 时间窗合并高频 `emit` 事件 |
| `githubMirror()` / `githubUrl(url, mirror?)` | 读取 `AICODE_GITHUB_MIRROR`（或显式第二参）并改写 GitHub 下载地址 |
| `PluginIpcServer`、`binaryResult`、`isBinaryResult`、`encodeFrame`、`FrameDecoder`、`PluginRequestContext`、`CoalescedEventSender` 等 | 二进制 IPC 与帧工具（见 [binary-ipc.md](binary-ipc.md)） |
| `PluginHandler` / `PluginArgs` / `PluginRequestContext` | handler 与入参 / 上下文类型 |
| `Card` / `CardNode` / `CardTextOptions` 等 | Adaptive Card 构建器与元素类型（见下文「Adaptive Card 与 SDK Card 构建器」） |
| `DashboardArgs` / `DashboardContextArgs` / `DashboardCard` / `UiActionResult` | 自定义面板与工具栏弹层 handler 入参 / 返回值及 Adaptive Card 类型 |

handler 键必须与清单里 `tools[].handler`、`hooks[].handler`、`uiEntries[].handler`、`dashboards[].handler`、`sessionSources[].handlers.*`、`sessions[].handlers.*`、`executionBackends[].handlers.*`、`workflows[].handlers.*` 完全一致。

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

## 自定义面板、工具栏弹层与 Adaptive Card

`contributes.dashboards` 的 handler 经 `dashboard.invoke` 调用：

- `kind: "render"`：渲染卡片，args 为 `{kind, id, context}`（`id` 为面板局部 ID）。
- `kind: "action"`：处理卡片内 `action: "submit"` 按钮的回调，args 额外带 `action: {id}` 与 `formValues`（同卡片内 `Input.*` 节点的值）。
- `context` 与供应商面板脚本的环境变量同构（`model`、`workspacePath`、`workspaceName`、`sessionId`、token 统计与调用聚合、上下文用量、模型能力/价格、`agentState`、`sessionMode`、`reasoningEffort`、`refreshReason` 等）。
- 返回 Adaptive Card 对象或其 JSON 文本；返回 `null` 表示本次不展示。面板默认不占位：首次渲染出卡片后才显示，之后 `render` 或 `action` 返回 `null` 会隐藏并让出位置，下一次按 `refreshOn` 再询问时返回卡片又会重新出现。刷新期间若已有上一次成功渲染的卡片，会继续显示上一张并在顶行右侧转圈，不把展开正文替换成加载行或收起。卡片为空或只有空 `body` 仍按错误处理（不要把解析失败当成隐藏）。
- 限制：渲染超时 15 秒、回调超时 30 秒；卡片文本 >1 MiB 报 `DASHBOARD_CARD_TOO_LARGE`，表单值 >256 KiB 报 `DASHBOARD_FORM_TOO_LARGE`，空卡片报 `DASHBOARD_CARD_EMPTY`，面板/插件不可用报 `DASHBOARD_UNAVAILABLE`。

`chat.input.toolbar` 入口的 handler 仍经 `ui.invoke` 调用：

- 初始参数与普通动作入口一致（`entryId`、`slot` 及命中 `picker` 时的 `selected` 等），并在聊天页额外带当前会话的 `context`；返回 Adaptive Card 对象或把卡片放在 `card` 字段，宿主用底部弹层渲染（弹层没有固定标题，内容从卡片第一行起）。
- 卡片内 `action: "submit"` 按钮以同一 handler 回调，额外带 `kind: "action"`、`action: {id}` 与 `formValues`，仍调用 `ui.invoke` 且带 `context`；没有顶层的 `id` 字段（面板才有）。`openUrl` 与 `copy` 在面板和弹层中都生效。
- 弹层打开期间，宿主会在会话就绪、每次模型请求返回、一轮任务结束时静默重拉同一 handler（不带 `action`，带最新 `context`），返回的新卡片替换内容并保留已填表单值。
- 超时：`ui.invoke` 动作入口单次 120 秒（包括工具栏首次调用、自动刷新与提交）；`dashboard.invoke` 单独是渲染 15 秒、回调 30 秒。
- 卡片内 `Input.choiceset`（别名 `InputSelect`、`Select`、`Dropdown`）是下拉单选，`Input.select` 不是有效节点类型。

```ts
import { definePlugin, type DashboardArgs, type DashboardCard } from "@jieapi/plugin-sdk";

let note = "";
definePlugin({
  handlers: {
    "dashboard.render": (raw) => {
      const args = raw as DashboardArgs;
      if (args.kind === "action" && args.action.id === "save") note = String(args.formValues.note ?? "");
      const card: DashboardCard = {
        type: "AdaptiveCard",
        body: [
          { type: "InputText", id: "note", label: "备注", defaultValue: note },
          { type: "ActionButton", title: "保存", action: "submit", id: "save" },
        ],
      };
      return card;
    },
  },
});
```

### Adaptive Card 与 SDK Card 构建器

卡片根对象：`type: "AdaptiveCard"`、`version`（缺省 `"1.5"`）、`compact`（收起态；缺省由宿主取 `body` 前几项生成）、`gap`（展开态 `body` 顶层间距，dp，缺省 8）、`body` 数组。元素可用 `"visible": false` 或 `"isVisible": false` 隐藏；面板无固定标题，收起行与展开正文全部由卡片排版。

| 元素 / 选项 | 插件需知道的要点 |
|---|---|
| `TextBlock` | 支持 `text`、`size`、`weight`、`color`、`isSubtle`、`maxLines`、`lineHeight`、`strike`（删除线）、`horizontalAlignment`、`verticalAlignment`、`padding` / `margin`、`flex` |
| `Row` | `items`、`gap`、`verticalAlignment`；未声明 `weight` / `flex` 的子元素按内容宽度（文本也不撑满容器），`Column` / `ColumnSet` 缺省占一份剩余宽度，要弹性用 `flex`；`TextBlock` 的 `weight` 是字重，不能用数值当权重 |
| `Column` / `ColumnSet` | 支持 `gap`、`padding` / `margin`、`minHeight` / `maxHeight`、`separator`、`width` / `widthDp`、水平与纵向对齐（`verticalContentAlignment`：`Top` / `Center` / `Bottom`） |
| `Container` | 支持 `style`、`cornerRadius`、`gap`、`padding` / `margin`、`border`（`false` 不描边；语义色或 `#RRGGBB` 覆盖边框色；缺省按样式），`bleed` |
| `Badge` | `text`、`style`、`icon`、`size`（文字与图标字号，sp，缺省 11）、`border`（缺省 `true`；`false` 只留底色） |
| `FactSet` | `facts: [{title, value}]`、`size`（缺省 12）、`gap`（行距，dp，缺省 4） |
| `Image` | 内置 `icon` 查全量 297 个内置图标（Feather 286 个 + Lucide 补充 11 个，不区分大小写、`_` / `-`，如 `bar-chart-2`、`help-circle`、`pin`、`sparkles`、`octagon-alert`、`wand-sparkles`）；自定义图标用 `path`（SVG path 的 `d`）+ `viewBox`（边长或 `"0 0 w h"`），`size` 以长边为准等比缩放，填充色由 `color` 决定 |
| `Divider` | `spacing`：`None` / `Small` / `Medium` / `Large` |
| `ProgressBar` / `Metric` / `StatusDot` / `ActionButton` / `Input.*` | 见官方自定义面板文档；`Input.*` 的值随同卡片内 `submit` 以 `formValues[id]` 回到 handler |

TypeScript 插件可直接用 SDK 导出的 `Card` 构建器（`Card.build(body, { compact?, gap? })` 返回 `DashboardCard`）：

| 方法 | 对应节点 / 作用 |
|---|---|
| `Card.text(text, { size, fontWeight, color, subtle, align, maxLines, lineHeight, strike, flex })` | `TextBlock` |
| `Card.row(items, { gap, valign, minHeight, maxHeight })` / `Card.column(items, { width, widthDp, separator, gap, align, valign, minHeight, maxHeight })` / `Card.columns(items, { gap, align, valign, minHeight, maxHeight })` | `Row` / `Column` / `ColumnSet` |
| `Card.container(items, { style, radius, border, bleed, gap, minHeight, maxHeight })` | `Container` |
| `Card.icon(name, { size, color })` / `Card.svg(path, { viewBox, size, color })` | 内置图标（Feather + Lucide 补充）/ 自定义 SVG path |
| `Card.progress(value, { color, trackColor, height, radius, animated, showPercent, text, textColor })` | `ProgressBar` |
| `Card.facts([[title, value]], { size, gap })` | `FactSet` |
| `Card.badge(text, style, { icon, size, border })` / `Card.dot(color, size)` / `Card.divider(spacing)` | `Badge` / `StatusDot` / `Divider` |
| `Card.spacer(height)` / `Card.fill()` | `Spacer`（后者 `flex: 1` 占满剩余宽度） |
| `Card.button(title, { action, id, url, value, icon, style, color })` | `ActionButton` |
| `Card.metric({ label, value, unit, subText, percent, color, trend })` | `Metric` |
| `Card.input(id, { label, placeholder, defaultValue, multiline })` | `Input.text` |

元素类构建方法（`text` / `row` / `column` / `columns` / `container` / `icon` / `svg` / `button` / `input`）共用 `flex`、`padding`、`margin` 与 `visible`；`padding` / `margin` 可传数字、`[纵向, 横向]` 或 `{ top, right, bottom, left }`。

## 外部会话源 handler

- 旧版 `sessionSources[].handlers` 走 `ui.invoke`：`listSessions`、`readSession`、`sendMessage`、`interruptSession`、`createSession`、`refresh`。
- 新版 `sessions[].handlers` 走 `sessions.invoke`：`readMessages`（必填）、`refresh`、`watchMessages`、`readAttachment`、`createSession`、`deleteSession`、`renameSession`、`pinSession`。
- 两套协议都通过 `host.sessions.*`（旧名 `host.sessionSource.*`）推送列表、消息与运行态。详细入参、返回结构与当前接通状态见 [sessions.md](sessions.md)。

## 超时与熔断

| 场景 | 限制 |
|---|---|
| 工具调用 | 120 秒 |
| 动作入口 `ui.invoke`（含 `chat.input.toolbar` 首次、自动刷新与提交） | 120 秒 |
| 观察型 hook | 30 秒 |
| transform hook | 10 秒（整轮合计 20 秒） |
| HTTP transform（`agent.http.before`） | 3 秒（合计 5 秒） |
| 代审核 review | 5 分钟 |
| 执行后端调用（`backend.invoke`） | 默认 120 秒，随命令 `timeoutMs` 透传 |
| 工作流 `startTurn` | 二进制流式调用 30 分钟；NDJSON 事件回退路径 300 秒 |
| 工作流 `cancelTurn` | 10 秒（`compact` / `generateTitle` 默认 300 秒） |
| 新版/旧版外部会话 handler | 60 秒；`refresh` 20 秒 |
| 自定义面板 `dashboard.invoke` | 渲染 15 秒；`submit` 回调 30 秒 |
| 聊天展示 `chat.message.display` | 单插件 2 秒，全部插件合计 3 秒 |
| 停用 / 卸载生命周期 hook | 10 秒 |
| 并发 hook RPC | 最多 8 个 |
| 熔断 | 连续失败 3 次后打开 60 秒 |

超时按单次调用计，不会因为一次超时杀掉整个常驻进程；但 hook 连续失败会触发熔断，期间该 hook 不再执行。

## 构建产物约定

- 运行时打成单文件（esbuild，CommonJS，目标 Node 12 即可），`dist/main.js` 与清单入口一致。
- 页面由 Vite 产出 HTML + 资源；若 HTML 内联全部 JS/CSS，包最小、路径问题最少。
- `node_modules`、`.venv` 由依赖缓存链接进插件目录供运行进程引用（可能是指向 `dependencies/` 缓存的符号链接），**不要打进发布 zip**；打包会跳过它们。开发模式不打包，直接使用开发目录里已有的 `node_modules` / `.venv`（没有「准备依赖」按钮）。
- TypeScript 只影响开发；宿主只加载构建产物，源码写错类型不会在安装时提示。
