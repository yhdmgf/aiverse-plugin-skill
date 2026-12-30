# 页面桥、槽位与插件页面

插件页面（槽位 `page`、`workspaceTools.pageFile`、`configPage`、overlay `page`）由宿主 WebView 加载。资源只经虚拟域提供：

- `https://appassets.androidplatform.net/plugin/` → 插件安装目录
- `https://appassets.androidplatform.net/__aicode/` → 宿主主题与页面桥（`theme.css` / `aicode.js`）
- 不暴露本地文件系统

页面 CSP：脚本只允许包内与内联；样式、图片、字体允许 https；`connect-src` 允许 http / https；**禁止 iframe、object、远程脚本**；页面资源不走浏览器缓存，插件更新后不会继续用旧内容。

## 引入

新插件推荐直接用官方脚手架创建，Vue、vue-router 与 `@jieapi/plugin-sdk/ui` 都由项目自己依赖并随页面打包：

```bash
npm create aicode-plugin@latest
```

页面 HTML 壳只保留宿主的主题变量和页面桥：

```html
<link rel="stylesheet" href="/__aicode/theme.css" />
<script src="/__aicode/aicode.js"></script>
<script type="module" src="./index.ts"></script>
```

Vue 入口自行安装并注册组件库：

```ts
import { createApp } from 'vue';
import { createRouter, createWebHashHistory } from 'vue-router';
import { AicodeUI } from '@jieapi/plugin-sdk/ui';
import '@jieapi/plugin-sdk/ui.css';
import App from './index.vue';

const router = createRouter({ history: createWebHashHistory(), routes: [] });
createApp(App).use(AicodeUI).use(router).mount('#app');
```

宿主暴露 `window.aicode`；页面桥内部注入与回调名统一使用 `aicode` 前缀（`__aicodeBridge`、`__aicodeResolve`、`__aicodeEvent`、`__aicodeBack`、`__aicodeOverlayMessage`）。桥调用返回 Promise（`events.on` 同步返回取消函数，`ui.onBack` / `fs.watch` 返回的 Promise 解析为取消函数，`applyTheme` 为同步方法）；页面 SDK 没有通用 `call(method, params)` 入口，失败时 reject 的 Error 带 `code`。宿主对普通页面实际分发 **102 个**宿主分支（其中 11 个不是 `host.*` 同名：`context`、`toast`、`ui.close`、`ui.overlay`、`sheet.setHeight`、`plugin.invoke`、`fs.watch` / `fs.unwatch`、`style.getTokens` / `setTokens` / `clearTokens`），浮层页另分发 9 个分支（与普通桥去重后合计 **107 个**）；页面 SDK 共 105 个调用点（宿主实现但 SDK 未暴露 `log`、`webview.login`）。

```js
const ctx = await aicode.context();
await aicode.toast("已同步");
const out = await aicode.bash("ls -1", { timeout: 10 });
aicode.events.on((event) => console.log(event.name, event.payload));
```

## 宿主机提供的基础资源

| 资源 | 用途 |
|---|---|
| `aicode.js` | 页面桥脚本 |
| `theme.css` | 按当前主题实时生成的 CSS 变量 |
| `eruda.min.js` | 页面内调试控制台 |
| `markdown/` | Markdown 渲染资源（存量页面兼容；新页面建议用 `@jieapi/plugin-sdk/ui`） |

> [!IMPORTANT]
> `vue.global.prod.js`、`vue-router.global.prod.js`、`aicode-ui-vue.js`、`ui.css` 只用于兼容旧插件。新插件不要引用这些宿主内置资产；1.0.9 起上游将移除 App 内置 Vue，依赖它们的旧页面会无法正常显示。请改为项目内引入 `vue`、`vue-router`、`@jieapi/plugin-sdk/ui` 并随插件打包。

样式类名与 App 设置页对齐：`.aicode-page`（无内边距）、`.aicode-page-header` / `.aicode-page-title`（吸顶 64 高，标题 22）、`.aicode-group` / `.aicode-group-header`、`.aicode-card`（圆角 14）、`.aicode-row`、`.aicode-markdown`、`.aicode-field` / `.aicode-input` / `.aicode-textarea`（触控目标 ≥ 44）。使用 Vue 时，这些样式由 `@jieapi/plugin-sdk/ui.css` 随项目打包；纯静态页面不要引用宿主 `/__aicode/ui.css`，需要的样式请写进插件自己的 CSS。

主题变量统一使用 `--aicode-*` 前缀：`page-bg`、`card-surface`、`surface`、`surface-variant`、`on-surface`、`on-surface-variant`、`subtle-text`、`subtle-border`、`primary`、`on-primary`、`primary-container`、`primary-soft`、`tertiary`、`tertiary-soft`、`error`、`success`、`warning`、`outline`、`text-field-border`、`space-xs` 4 / `space-sm` 8 / `space-md` 12 / `space-lg` 16 / `space-xl` 24、`radius-xs` 4 … `radius-xl` 16、`font-scale`、`font-sans`、`font-mono`、`touch-target` 44、`safe-area-bottom`（底部系统导航栏 / 手势条安全区，CSS 像素；页面未铺到屏幕底部时为 `0px`）。

全屏插件页的 WebView 铺到屏幕最底部，Android WebView 的 `env(safe-area-inset-bottom)` 为 `0`；贴底元素与底部弹层用 `padding-bottom: calc(9px + var(--aicode-safe-area-bottom, env(safe-area-inset-bottom)))` 一类写法自留安全区。页面 SDK 样式中的 `.aicode-sheet` 已用 `padding-bottom: var(--aicode-safe-area-bottom, env(safe-area-inset-bottom))`，自绘底部弹层 / 贴底按钮需自行同样处理。

```css
main {
  display: flex;
  flex-direction: column;
  gap: var(--aicode-space-md);
  max-width: 860px;
  margin: 0 auto;
  padding: var(--aicode-space-md) var(--aicode-space-lg) 36px;
}
```

## 页面专属能力

| 调用 | 说明 |
|---|---|
| `aicode.context()` | `{pluginId, pageId, slot?, sessionId?, path?, isDirectory?, selection?, language?, lineStart?, lineEnd?, version, pluginApi, languageTag, theme, workspaceName, contextKey, visible, home, workspace, dataDir}` |
| `aicode.toast(message)` | 系统 Toast |
| `aicode.ui.close()` | 关闭当前页面 |
| `aicode.ui.onBack(handler)` | 返回键处理；后注册先执行，返回 `true` 表示已消费 |
| `aicode.ui.setOverlay(visible, rect)` | 页面内全屏弹层 |
| `aicode.invoke(handler, args)` | 调用同一插件进程的 handler（`ui.invoke`），不支持跨插件；`handler` 须匹配 `^[A-Za-z][A-Za-z0-9_.-]{0,63}$`，`args` JSON 文本 ≤ 256 KiB，单次超时 60 秒 |
| `aicode.sheet.setHeight(ratio)` | 仅 `presentation: "sheet"`：上报内容高度（相对屏幕 `0.1`–`1`，低于 `0.1` 钳到 `0.1`），宿主收敛抽屉并返回实际 `height`；超过 `max` 部分交 WebView 内部滚动 |
| `aicode.fs.watch(path, options?, handler)` | 订阅工作区文件变更；`handler(change)` 收到 `fs.changed` 事件 payload；返回 `Promise<unsubscribe>`（页面关闭也会自动取消）。`options` 可带 `recursive`、`contextKey`、`channel`（`follow` 默认 / `local` / `remote`，通道规则同 `aicode.fs.*`）；内部会调用 `fs.unwatch({subscriptionId})`；每页最多 16 个订阅（超限 `TOO_MANY_WATCHES`），ID 须匹配 `^[A-Za-z0-9_-]{1,64}$` 且唯一（否则 `PARAM_INVALID`），页面已关闭 `PAGE_CLOSED`；失败回调 `{subscriptionId, path, error:{code, message}}`（兜底 `WATCH_FAILED`） |
| `aicode.applyTheme(variables)` | 把主题变量写到根元素 |
| `aicode.style.getTokens()` / `setTokens(...)` / `clearTokens()` | 读取 / 覆盖 / 清空 `styleTokens` 运行时令牌（对应桥 `style.*`）；字段同 `styleTokens` 的 22 个字段，含 `userBubbleStyle` / `assistantBubbleStyle`（9 个样式 id）；非法字段或样式 id reject `PARAM_INVALID` |

动作入口的上下文：`files.tree.menu` 带 `path` / `isDirectory`；`editor.selection.menu` 还带编辑器结构化字段（见下节）。页面 `aicode.context()` 新增 `pluginApi`（宿主插件 API 版本，如 `1.1.0`），动作入口上下文未变。

## 与进程同名的能力

页面命名空间与 `host.*` 同名能力一一对应（除下方注明的页面封装参数转发差异外，入参与限制相同；`host.chat.setModel` 没有页面封装，页面 `aicode.chat` 共 22 个方法）：

- `aicode.app.info()` / `isForeground()`（`app.info()` 返回含 `pluginApi`）
- `aicode.fs.*`（read / write / append / list / stat / mkdir / delete / rename / copy / readBinary / writeBinary；参数可带 `contextKey` 与可选 `channel`，但页面封装的 `aicode.fs.rename` / `aicode.fs.copy` 未转发 `channel`，仅透传 `contextKey`，`copy` 另透传 `overwrite`；read 额外支持 `offset` / `limit`，返回 `{content, size, returned, nextOffset}`；不传 `limit` 且整文件超 512 KiB 报 `TOO_LARGE`）
- `aicode.bash(command, options)`：`options.timeout` 与可选 `channel`
- `aicode.terminal.*`：`terminal.run` 接受可选 `channel`，创建的标签绑定创建时通道，后续 `poll` / `write` / `stop` / `close` 均沿用该通道
- `aicode.shizuku.exec(command, options)`（`options.push` / `options.pull` 支持工作区与宿主临时目录互传文件，规则见 [host-api.md](host-api.md)）、`aicode.ssh.list()` / `exec(options)`（`ssh.list` 只返回 SFTP 连接 `{servers:[{id,name}]}`）
- `aicode.chat.*`（22 个：listSessions / createSession / listMessages / sendMessage / listQueuedMessages / cancelMessage / editMessage / sendFile / setDraft / getDraft / stop / openSession / getSession / renameSession / pinSession / deleteSession / getRunState / waitForRun / listApprovals / resolveToolApproval / resolveQuestion / resolvePlanApproval；无 `setModel`；`createSession` 的 `mode` 支持 `build` / `plan` / `auto`；`sendMessage` 接受 `options.interject`，会话忙碌时默认入队、`interject: true` 改为用户插话搭车送达，返回 `{sessionId, accepted, messageId}`；`listQueuedMessages` 返回 `{sessionId, messages:[{messageId, text, createdAt, position}]}`；`cancelMessage` 接受 `options.messageId` 或 `options.all: true`，返回 `{sessionId, cancelled}`，两者均未提供报 `PARAM_INVALID`，未匹配报 `MESSAGE_NOT_FOUND`；`editMessage` 的 `text` 非空且 ≤ 32000 字符，优先改排队消息（`queued: true`），否则改已落库用户消息（`queued: false`），仅 USER 角色可编辑，否则 `MESSAGE_NOT_EDITABLE`，找不到报 `MESSAGE_NOT_FOUND`；`sendFile(sessionId, path, options?)` 支持 `name` / `mimeType` / `text` / `channel`，返回 `{sessionId, messageId, fileName, path, sizeBytes, accepted}`；`setDraft` 的页面封装不转发 `at: 'cursor'`（仅进程侧 `host.chat.setDraft` 支持），`text` ≤ 32000 字符；`getDraft(options?)` 返回 `{sessionId, text}`（不含附件），`options.sessionId` 缺省当前会话，不要求聊天页存活，无当前会话返回 `SESSION_NOT_FOUND`；`renameSession` / `pinSession` 返回 `{ok, session}`，`waitForRun` 返回 `{sessionId, timedOut, run}`，`listApprovals` 返回 `{sessionId, tool, question, plan}`，`getRunState` 返回 `{sessionId, run, queuedCount}`；`sendMessage` / `sendFile` / `setDraft` / `stop` / `openSession` / `deleteSession` 需要聊天页存活，否则 `CHAT_UI_UNAVAILABLE`；`resolveToolApproval` 接受 `allow` / `deny` 别名；`resolvePlanApproval` 的 `reject` 是 `refine` 别名）
- `aicode.model.*`（含页面便捷方法 `stream`）
- `aicode.providers.*`
- `aicode.sessionSource.setMessages` / `pushEvent`
- `aicode.tools.*`、`aicode.mcp.status()`
- `aicode.http.request(options)`
- `aicode.clipboard.read()` / `write(text)`
- `aicode.share.text` / `image` / `file`（`image` / `file` 接受当前可访问路径，≤ 20 MiB，SSH 远程路径会先复制到本地；超限 `TOO_LARGE`）
- `aicode.secrets.get` / `set` / `delete` / `list`（`key` 匹配 `^[A-Za-z0-9._-]{1,64}$`，值按 UTF-8 ≤ 64 KiB；`get` 返回 `{value}`，不存在为空串）
- `aicode.permissions.request` / `cancel`
- `aicode.askUser.pick(options)`：`{sessionId, title?, options, version?}`，`title` ≤ 200，`options` 1–20 项（`id` 非空唯一 ≤ 100、`label` 非空 ≤ 200、`description` ≤ 500）；选中 `{selected}`，取消 `{canceled:true}`，`version > 1` 返回 `{status:"UNSUPPORTED"}`
- `aicode.overlay.*`（浮层页面另有 `self()`、`moveBy(dx, dy)`、`resize(w, h, options)`、`setDragRegion(rect)`、`setVisibilityPolicy(policy)`、`onMessage(handler)`）
- `aicode.tip(options)`、`aicode.log.write(level, message, options)`（与 `aicode.log` 同义：`level` 仅 debug/info/warn/error、message ≤ 2000、`tag` ≤ 64 且缺省 `plugin:<pluginId>`）、`aicode.ui.openUrl(url)`
- `aicode.ui.openFile(path, options?)` / `aicode.ui.pickFile(options?)`：`openFile` 支持 `channel`（含在通道绑定方法内），APK（`.apk` / `.apks` / `.xapk`）走系统安装器并返回 `{ok, install}`；`pickFile` 拉起系统文件选择器，把选中文件复制到 `data://picked/`（最多 20 个，重名自动改名），返回 `{files:[{name,path,size,mimeType}]}`，用户取消为空数组；`mimeTypes` 默认 `["*/*"]`（最多 20 项、每项 ≤ 128 字符且不含控制字符）。需要 App 前台（否则 `NO_ACTIVITY`），并发请求 `FILE_PICKER_BUSY`，120 秒未选择 `FILE_PICKER_TIMEOUT`；错误码同进程侧（`NOT_FOUND` / `INSTALL_PERMISSION_REQUIRED` / `NO_ACTIVITY` / `FILE_UNSHAREABLE` / `PARAM_INVALID`）

页面侧 `aicode.fs.*`（`rename` / `copy` 的页面封装不转发 `channel`，见上）、`aicode.fs.watch`、`aicode.bash`、`aicode.terminal.run`、`aicode.chat.sendFile` 与 `aicode.ui.openFile` 的 `channel` 只影响本次调用，不改变全局执行模式：`follow`（默认）/ `local` / `remote`；非远程模式显式 `remote` 报 `CHANNEL_UNAVAILABLE`，非法值报 `PARAM_INVALID`；远程模式下显式 `local` 不绑定本地工作区，工作区根回退到本地容器 HOME。

页面**没有**端口映射（`host.ports.*` 仅进程侧）。

## 事件

进程 `emit(name, payload)` 的事件会转发给同插件已打开的页面；`aicode.events.on(handler)` 收到 `{name, payload}`，返回取消订阅函数。宿主还会推送：

- 运行状态：`chat.run.started` / `chat.run.finished`；
- 页面生命周期：`ui.lifecycle`；
- 只读观察事件（14 个）：`app.foreground.changed`、`workspace.changed`、`chat.session.created`、`chat.session.selected`、`chat.session.deleted`、`chat.session.rewound`、`chat.model.changed`、`chat.mode.changed`、`chat.reasoning_effort.changed`、`chat.messages.changed`、`chat.queue.changed`、`chat.message.edited`、`chat.messages.deleted`、`chat.approval.changed`。

观察事件与同名 observe Hook 共用 payload（见 [hooks.md](hooks.md)）；宿主只投递给当前可见且属于当前工作区的页面（`app.foreground.changed` 不受工作区限制），页面隐藏或工作区不匹配时事件被丢弃且不排队，恢复显示后应主动读取当前状态。外部插件会话的 `chat.session.selected` / `chat.session.deleted` / `chat.session.rewound` / `chat.model.changed` / `chat.mode.changed` / `chat.reasoning_effort.changed` / `chat.message.edited` / `chat.messages.deleted` 只要工作区匹配同样投递；`chat.session.created` 的 `source` 可能为 `user` / `plugin` / `subagent`，`chat.mode.changed` 的 `source` 可能为 `user` / `agent` / `goal`，`chat.*` payload 带 `sessionSource`，外部事件另带 `pluginId` / `sourceKey`。`provider.model.added` / `provider.model.removed` 是插件进程专属 Hook，不会推送给页面。`chat.queue.changed` 只针对本地会话的待执行队列，入队 / 取消 / 编辑后触发，不携带消息正文，队列详情通过 `aicode.chat.listQueuedMessages` 读取。

## 14 个槽位

| `slot` | 位置 | 接受 | 每插件上限 |
|---|---|---|---|
| `settings.general` | 设置「通用」末尾 | 仅 `page` | 2 |
| `settings.ai` | 设置「AI 配置」末尾 | 仅 `page` | 2 |
| `settings.environment` | 设置「运行环境」末尾 | 仅 `page` | 2 |
| `settings.permissions` | 设置「权限与后台」末尾 | 仅 `page` | 2 |
| `settings.data` | 设置「数据与诊断」末尾 | 仅 `page` | 2 |
| `settings.help` | 设置「帮助与关于」末尾 | 仅 `page` | 2 |
| `drawer.footer` | 侧栏底部 | `page` / `handler` | 2 |
| `chat.header.menu` | 聊天顶栏「更多」菜单 | `page` / `handler` | 2 |
| `chat.input.toolbar` | 聊天输入框工具栏「+」左侧 | 仅 `handler` | 2 |
| `chat.welcome` | 聊天空态建议区 | `page` / `handler` | 2 |
| `chat.session.menu` | 会话长按菜单 | `page` / `handler` | 2 |
| `files.tree.menu` | 文件树长按菜单 | 仅 `handler` | 2 |
| `editor.selection.menu` | 编辑器选区浮动菜单 | 仅 `handler` | 2 |
| `backup.data` | 备份页导出数据 | 仅数据选项 | 1 |

入口只在插件启用时出现，排序由宿主决定。`chat.input.toolbar` 仍走 `ui.invoke`：聊天页点击时会带 `entryId`、`slot` 以及当前会话的 `context`，动作可返回 Adaptive Card（整体返回或放在 `card` 字段），宿主用无固定标题的底部弹层渲染；卡片内 `action: "submit"` 按钮会以 `kind: "action"`、`action.id`、`formValues` 再次调用同一 handler（仍带 `context`），返回的新卡片替换弹层内容。弹层打开期间，宿主会在会话就绪、每次模型请求返回、一轮任务结束时静默重拉同一 handler，并保留已填的表单值。

## 动作入口与 picker

```json
{
  "id": "export",
  "slot": "chat.session.menu",
  "title": { "default": "导出会话" },
  "handler": "actions.export",
  "confirm": true,
  "picker": {
    "items": [
      { "id": "md", "label": "Markdown" },
      { "id": "json", "label": "JSON" }
    ]
  }
}
```

点击入口先弹宿主单选；选中后把 `selected`（选中项 id）作为 handler 参数；取消则不执行。`items` 只是静态兜底，运行时可用 `aicode.askUser.pick` / `host.askUser.pick` 现生成。

`editor.selection.menu` 可加 `when` 过滤文件类型：

```json
"when": { "extensions": ["ts", "tsx"], "filenames": ["Dockerfile"] }
```

`extensions` / `filenames` 至少一项，各 ≤ 16 项；扩展名小写 `^[a-z0-9]{1,16}$`。

### 编辑器动作上下文与回写（edits）

`editor.selection.menu` 的动作入口（`handler`）在原有 `path`、`selection`、`language`、`lineStart`、`lineEnd` 之外新增字段：

| 字段 | 说明 |
|---|---|
| `editorSessionId` | 发起动作的编辑器会话 id（插件原样回传用） |
| `documentVersion` | 动作发起时的文档版本号；回写时版本不一致会拒绝（`STALE`） |
| `startColumn` / `endColumn` | 选区起止列号（1 基；end 半开） |
| `selectionTruncated` | 选区超过 16,000 字符时 `selection` 被截断（`MAX_PLUGIN_SELECTION_CHARS`） |
| `documentText` | 当前文档全文；超过 1,048,576 字符时为 `null`（`MAX_PLUGIN_DOCUMENT_CHARS`） |
| `documentTruncated` | 全文是否因过大未传递 |
| `lineCount` | 当前文档行数 |
| `dirty` | 编辑器是否有未保存修改 |

动作 handler 的返回值除 `message` 外可带 `edits`，把文本替换直接写回发起动作的编辑器：

```json
{
  "message": "已整理 2 处",
  "edits": [
    { "startLine": 3, "startColumn": 1, "endLine": 3, "endColumn": 12, "newText": "new line start" }
  ]
}
```

- 行列都是 **1 基**，`end` 为**半开**区间（`endLine/endColumn` 之前替换）；`newText` 是替换文本（可为空字符串表示删除）。
- 限制：最多 **100** 条 edit；单条 `newText` ≤ 1 MiB；全部 `newText` 字符合计 ≤ 2 MiB；所有字段缺失或 `edits` 为 `null`/空数组视为不修改；声明了 `edits` 但结构非法（缺字段、非整数行列、行列 < 1、end 早于 start、超限）整批作废。
- 宿主把 edits 按区间从后往前应用；任一区间越界（行/列超出文档）或区间彼此重叠，**整批放弃、不做部分写入**；写入前校验 `documentVersion` 是否仍等于当前版本，过期返回失败。编辑器浮层/离开后找不到会话则 `NO_SESSION`。
- 失败时界面提示 `plugin_runtime_failed`；成功时若返回 `message` 会以 Toast 展示。
- 这套 edits 只对 `editor.selection.menu` 的动作入口生效；其他槽位动作返回 `edits` 会被忽略（`onEdits` 未提供时视为失败提示）。

## 抽屉外壳（sheet）

```json
{
  "presentation": "sheet",
  "sheet": { "height": { "mode": "content", "initial": 0.5, "max": 0.9 } }
}
```

- `mode: "content"`：页面 ready 后调用 `aicode.sheet.setHeight(0.6)` 上报一次内容高度，抽屉随内容铺开、不超过 `max`；超出部分交 WebView 内部滚动。
- `mode: "fixed"`：按 `initial` 比例固定。
- 关闭：点遮罩、返回键、`aicode.ui.close()`。抽屉不响应拖拽手势，顶部手柄只是视觉提示。
- `initial` 默认 0.4、`max` 默认 0.92，比例 0.1–1；`max` 会自动抬到不小于 `initial`。

## 工作区工具与配置页

- `workspaceTools`：`pageFile` 指向的 HTML 出现在右侧「项目工具」抽屉；在抽屉「全部工具」库把插件工具添加到当前项目后即可在项目中点击打开（项目工具配置存 `<工作区>/.aiverse/tools.json`）；入口带 `icon`、`category`，标题与说明支持本地化。工作区工具页面全屏显示，宿主不渲染标题栏，页面自绘顶部栏与关闭按钮（关闭调用 `aicode.ui.close()`，系统返回键可用 `aicode.ui.onBack` 处理），底部按 `--aicode-safe-area-bottom` 留出安全区。插件停用、开发版重建 / 登记中、卸载或更新期间不再提供的工具只在抽屉中隐藏，不会从 `tools.json` 删除，插件恢复提供并启用后重新显示；`tools.json` 读取失败时拒绝写入覆盖。
- `configPage`：只出现在「设置 → 插件 → 插件详情 → 配置」，首次切到配置标签时加载；可用页面桥全部能力。
- 两者都是普通页面，资源路径必须相对；构建时把 HTML 与 assets 一起放进包。

## 浮层页面

- 清单声明 `contributes.overlay.surfaces`，页面由 WebView 加载，但不在应用内布局里。
- 浮层页的 `aicode.context()` 返回 `{pluginId, overlayId, pageId, version, pluginApi, density}`；用 `aicode.overlay.self()` 拿自身信息；`moveBy` / `resize` / `setDragRegion` / `setVisibilityPolicy` 控制行为；`onMessage` 收进程 `postMessage` 的消息，页面消息以 `overlay.message` 回到进程（`args` 为 `{overlayId, payload}`，超时 30 秒，失败只写日志）。
- `setVisibilityPolicy("always" | "foreground" | "background")` 决定 App 切后台时是否继续显示。
- App 须有系统「显示在其他应用上层」权限；首次 `create` 自动记录插件授权，无需提前在详情页开启。缺系统权限返回 `OVERLAY_SYSTEM_PERMISSION_MISSING`；每插件最多 3 个、全局最多 8 个窗口，超出返回 `OVERLAY_LIMIT`。

## 最小页面

Vue 页面直接使用脚手架模板即可；下面是**不依赖构建和宿主 UI 库**的最小静态页面示例，所有样式都在插件内自包含：

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="stylesheet" href="/__aicode/theme.css" />
    <style>
      body { margin: 0; padding: 16px; font-family: var(--aicode-font-sans, system-ui, sans-serif); }
      .card { padding: 14px 16px; border-radius: var(--aicode-radius-md, 12px); background: var(--aicode-card-surface, rgba(127,127,127,.08)); }
    </style>
  </head>
  <body>
    <main>
      <div class="card" id="info">加载中…</div>
    </main>
    <script src="/__aicode/aicode.js"></script>
    <script src="./panel.js"></script>
  </body>
</html>
```

页面脚本要处理桥不存在的情况（旧版宿主或直接双击打开 HTML）：

```js
if (!window.aicode) {
  document.getElementById("info").textContent = "请在 AiVerse 中打开";
} else {
  const info = await aicode.app.info();
  document.getElementById("info").textContent = `${info.versionName} (${info.versionCode})`;
}
```

## 注意

- `backup.data` 是备份页数据槽（仅 `id` / `title` / `icon`）：声明后列出在「选择导出数据」组末尾；需同时声明 `contributes.backup` 且有 `backup.export.before` hook，未取得备份授权时开关禁用并提示需要备份权限，授权后默认勾选并参与导出/还原。
- 页面资源不走缓存，但**页面桥实例按 `插件ID@版本` 缓存**；同版本重载页面不会重建桥，调试时改版本号或重装。
- `aicode.invoke` 只能调本插件 handler；需要调别的插件，走 `host.tools.execute`（且受权限策略约束）。
