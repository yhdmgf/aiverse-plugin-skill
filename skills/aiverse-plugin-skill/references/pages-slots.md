# 页面桥、槽位与插件页面

插件页面（槽位 `page`、`workspaceTools.pageFile`、`configPage`、overlay `page`）由宿主 WebView 加载。资源只经虚拟域提供：

- `https://appassets.androidplatform.net/plugin/` → 插件安装目录
- `https://appassets.androidplatform.net/__aicode/` → 宿主 UI 资产
- 不暴露本地文件系统

页面 CSP：脚本只允许包内与内联；样式、图片、字体允许 https；`connect-src` 允许 http / https；**禁止 iframe、object、远程脚本**；页面资源不走浏览器缓存，插件更新后不会继续用旧内容。

## 引入

```html
<script src="/__aicode/aicode.js"></script>
<script src="/__aicode/vue.global.prod.js"></script>
<script src="/__aicode/aicode-ui-vue.js"></script>
<link rel="stylesheet" href="/__aicode/ui.css" />
<link rel="stylesheet" href="/__aicode/theme.css" />
```

宿主暴露 `window.aicode`，并提供同对象别名 `window.aiverse`。所有方法返回 Promise；底层入口 `aicode.call(method, params)`，失败时 reject 的 Error 带 `code`。源码里 `PluginWebBridge` 实际分发 **95 个**宿主分支（其中 11 个不是 `host.*` 同名：`context`、`toast`、`ui.close`、`ui.overlay`、`sheet.setHeight`、`plugin.invoke`、`fs.watch` / `fs.unwatch`、`style.getTokens` / `setTokens` / `clearTokens`），浮层页另由 `PluginOverlayBridge` 处理 `overlay.self` 等；官网标题写「100 个分支」是含前端别名 / 封装的口径。

```js
const ctx = await aicode.context();
await aicode.toast("已同步");
const out = await aicode.bash("ls -1", { timeout: 10 });
aicode.events.on((event) => console.log(event.name, event.payload));
```

## 宿主 UI 资产

| 资源 | 用途 |
|---|---|
| `aicode.js` | 页面桥脚本 |
| `vue.global.prod.js` | 全局 Vue 构建 |
| `aicode-ui-vue.js` | 宿主 UI 组件库（先加载 Vue） |
| `ui.css` | 宿主 UI 样式 |
| `theme.css` | 按当前主题实时生成的 CSS 变量 |
| `eruda.min.js` | 页面内调试控制台 |
| `markdown/` | Markdown 渲染资源 |

样式类名与 App 设置页对齐：`.aicode-page`（无内边距）、`.aicode-page-header` / `.aicode-page-title`（吸顶 64 高，标题 22）、`.aicode-group` / `.aicode-group-header`、`.aicode-card`（圆角 14）、`.aicode-row`、`.aicode-markdown`、`.aicode-field` / `.aicode-input` / `.aicode-textarea`（触控目标 ≥ 44）。

主题变量同时提供 `--aiverse-*` 与 `--aicode-*` 前缀：`page-bg`、`card-surface`、`surface`、`surface-variant`、`on-surface`、`on-surface-variant`、`subtle-text`、`subtle-border`、`primary`、`on-primary`、`primary-container`、`primary-soft`、`tertiary`、`tertiary-soft`、`error`、`success`、`warning`、`outline`、`text-field-border`、`space-xs` 4 / `space-sm` 8 / `space-md` 12 / `space-lg` 16 / `space-xl` 24、`radius-xs` 4 … `radius-xl` 16、`font-scale`、`font-sans`、`font-mono`、`touch-target` 44。

```css
main {
  display: flex;
  flex-direction: column;
  gap: var(--aiverse-space-md);
  max-width: 860px;
  margin: 0 auto;
  padding: var(--aiverse-space-md) var(--aiverse-space-lg) 36px;
}
```

## 页面专属能力

| 调用 | 说明 |
|---|---|
| `aicode.context()` | `{pluginId, pageId, slot?, sessionId?, path?, isDirectory?, selection?, language?, lineStart?, lineEnd?, version, languageTag, theme, workspaceName, contextKey, visible, home, workspace, dataDir}` |
| `aicode.toast(message)` | 系统 Toast |
| `aicode.ui.close()` | 关闭当前页面 |
| `aicode.ui.onBack(handler)` | 返回键处理；后注册先执行，返回 `true` 表示已消费 |
| `aicode.ui.setOverlay(visible, rect)` | 页面内全屏弹层 |
| `aicode.invoke(handler, args)` | 调用同一插件进程的 handler（`ui.invoke`），不支持跨插件 |
| `aicode.sheet.setHeight(ratio)` | 仅 `presentation: "sheet"`：上报内容高度（相对屏幕 0..1），宿主收敛抽屉 |
| `aicode.fs.watch(path, options?, handler)` | 订阅工作区文件变更；`handler(change)` 收到 `fs.changed` 事件 payload；返回 `Promise<unsubscribe>`（页面关闭也会自动取消）。`options` 可带 `recursive`、`contextKey`；内部会调用 `fs.unwatch({subscriptionId})` |
| `aicode.applyTheme(variables)` | 把主题变量写到根元素 |
| `aicode.style.getTokens()` / `setTokens(...)` / `clearTokens()` | 读取 / 覆盖 / 清空 `styleTokens` 运行时令牌（对应桥 `style.*`） |

动作入口的上下文：`files.tree.menu` 带 `path` / `isDirectory`；`editor.selection.menu` 带 `selection` / `language` / `lineStart` / `lineEnd`。

## 与进程同名的能力

页面命名空间与 `host.*` 一一对应，入参与限制相同：

- `aicode.app.info()` / `isForeground()`
- `aicode.fs.*`（read / write / append / list / stat / mkdir / delete / rename / copy / readBinary / writeBinary；参数可带 `contextKey`，read 额外支持 `offset` / `limit`）
- `aicode.bash(command, options)`
- `aicode.terminal.*`
- `aicode.shizuku.exec(command, options)`、`aicode.ssh.list()` / `exec(options)`（`ssh.list` 只返回 SFTP 连接 `{servers:[{id,name}]}`）
- `aicode.chat.*`（18 个）
- `aicode.model.*`（含页面便捷方法 `stream`）
- `aicode.providers.*`
- `aicode.sessionSource.setMessages` / `pushEvent`
- `aicode.tools.*`、`aicode.mcp.status()`
- `aicode.http.request(options)`
- `aicode.clipboard.read()` / `write(text)`
- `aicode.share.text` / `image` / `file`
- `aicode.secrets.*`
- `aicode.permissions.request` / `cancel`
- `aicode.askUser.pick(options)`
- `aicode.overlay.*`（浮层页面另有 `self()`、`moveBy(dx, dy)`、`resize(w, h, options)`、`setDragRegion(rect)`、`setVisibilityPolicy(policy)`、`onMessage(handler)`）
- `aicode.tip(options)`、`aicode.log.write(level, message, options)`（与 `aicode.log` 同义）、`aicode.ui.openUrl(url)`
- `aicode.call(method, params)`：通用入口，例如 `webview.login`、`ports.*` 等没有专用封装的分支都走它；`aicode.js` 里 `call` 已直接挂在 `window.aicode.call`

页面**没有**端口映射（`host.ports.*` 仅进程侧）。

## 事件

进程 `emit(name, payload)` 的事件会转发给同插件已打开的页面；`aicode.events.on(handler)` 收到 `{name, payload}`，返回取消订阅函数。宿主还会推送 `chat.run.started`、`chat.run.finished` 与页面生命周期 `ui.lifecycle`。

## 13 个槽位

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
| `chat.welcome` | 聊天空态建议区 | `page` / `handler` | 2 |
| `chat.session.menu` | 会话长按菜单 | `page` / `handler` | 2 |
| `files.tree.menu` | 文件树长按菜单 | 仅 `handler` | 2 |
| `editor.selection.menu` | 编辑器选区浮动菜单 | 仅 `handler` | 2 |
| `backup.data` | 备份页导出数据 | 仅数据选项 | 1 |

入口只在插件启用时出现，排序由宿主决定。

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

- `workspaceTools`：`pageFile` 指向的 HTML 出现在右侧「项目工具」抽屉；入口带 `icon`、`category`，标题与说明支持本地化。
- `configPage`：只出现在「设置 → 插件 → 插件详情 → 配置」，首次切到配置标签时加载；可用页面桥全部能力。
- 两者都是普通页面，资源路径必须相对；构建时把 HTML 与 assets 一起放进包。

## 浮层页面

- 清单声明 `contributes.overlay.surfaces`，页面由 WebView 加载，但不在应用内布局里。
- 浮层页用 `aicode.overlay.self()` 拿自身信息；`moveBy` / `resize` / `setDragRegion` / `setVisibilityPolicy` 控制行为；`onMessage` 收进程 `postMessage` 的消息，页面消息以 `overlay.message` 回到进程。
- `setVisibilityPolicy("always" | "foreground" | "background")` 决定 App 切后台时是否继续显示。
- 需要单独授权；授权前 `create` 会失败。

## 最小页面

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="stylesheet" href="/__aicode/ui.css" />
  </head>
  <body>
    <main class="aicode-page">
      <header class="aicode-page-header"><h1 class="aicode-page-title">Hello</h1></header>
      <section class="aicode-group">
        <div class="aicode-card">
          <div class="aicode-row" id="info">加载中…</div>
        </div>
      </section>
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

- `backup.data` 目前宿主没有可挂载的导出项：声明后不会显示在备份页，但仍要求 `contributes.backup` 与 `backup.export.before`。
- 页面资源不走缓存，但**页面桥实例按 `插件ID@版本` 缓存**；同版本重载页面不会重建桥，调试时改版本号或重装。
- `aicode.invoke` 只能调本插件 handler；需要调别的插件，走 `host.tools.execute`（且受权限策略约束）。
