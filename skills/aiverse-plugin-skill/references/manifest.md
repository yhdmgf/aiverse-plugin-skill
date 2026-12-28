# plugin.json 清单参考

`plugin.json` 是插件的唯一入口。宿主只加载清单里列出的内容，并对字段做白名单校验；**无法识别的字段和贡献类型会直接拒绝安装，不会静默忽略**。

## 最小可用清单

```json
{
  "manifestVersion": 1,
  "id": "demo.hello",
  "name": { "default": "Hello", "zh-CN": "你好" },
  "version": "1.0.0",
  "publisher": "demo",
  "repository": "https://github.com/demo/aiverse-plugin-hello",
  "description": { "default": "A minimal plugin.", "zh-CN": "最小插件。" },
  "license": "MIT",
  "engines": { "pluginApi": "^1.1.0" },
  "contributes": {
    "skills": [{ "id": "guide", "file": "skills/guide.md" }]
  }
}
```

只有外观令牌的插件可以连 `contributes` 一起省略。

## 顶层字段（15 个）

| 字段 | 必填 | 规则 |
|---|---|---|
| `$schema` | 否 | 只给编辑器用，宿主忽略内容 |
| `manifestVersion` | 是 | 整数 `1` |
| `id` | 是 | `发布者.插件名`，见下 |
| `name` | 是 | 本地化文本，≤ 80 |
| `version` | 是 | 严格 semver |
| `publisher` | 是 | `^[a-z][a-z0-9-]{0,31}$`，必须等于 `id` 第一段 |
| `repository` | 是 | `https` 绝对地址，≤ 300，不带账号 / 查询 / 锚点 |
| `description` | 是 | 本地化文本，≤ 600，可含换行 |
| `license` | 是 | 1–100 字符 |
| `icon` | 否 | 包内 `.png` / `.webp`（≤ 256 KiB）或内置图标名 |
| `engines` | 是 | 只接受 `{ "pluginApi": "范围" }` |
| `runtime` | 条件必填 | 有 tools / hooks / sessionSources / sessions / executionBackends / workflows / dashboards / 动作入口时必填；纯 themes（主题包）不需要，且主题清单禁止同时声明 runtime |
| `contributes` | 否 | 见下；纯 `styleTokens` 插件可省略其他内容（contributes 本身仍要有键）；声明非空 `themes` 时整个清单必须是纯主题包，不能再加任何其它贡献 |
| `configPage` | 否 | 包内 `.html` / `.htm`；写在 `contributes.configPage` 也可，两处都有时以 contributes 为准 |
| `styleTokens` | 否 | 与 `contributes.styleTokens` 同义，后者优先 |

任何多余键都会得到 `UNSUPPORTED_FIELD`。

### id 与 publisher

- `id`：`^[\p{L}][\p{L}\p{N}_-]{0,31}\.[\p{L}][\p{L}\p{N}_-]{0,31}$`
  - 两段各 ≤ 32 字符；允许 Unicode 字母，所以第二段可以用中文。
  - 第一段受 `publisher` 约束，实际只能是小写 ASCII。
  - 要上商店的话再收紧一档：商店索引 schema 只收全小写的 `^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$`，且第一段不能是官方保留的 `aiverse`（详见 [publish.md](publish.md)）。
  - `id` 同时是安装目录名；`aicode.*` 为官方保留；清单 `id` 不能以 `dev-` 开头（开发模式由宿主在记录 ID 前自动加 `dev-`，清单本身仍写裸 ID）。
- `publisher`：`^[a-z][a-z0-9-]{0,31}$`，且必须与 `id` 第一段完全一致。

### version 与版本范围

- `version` 必须是 `主.次.修订`，可带 `-预发布` 与 `+构建元数据`；构建元数据解析后丢弃；不允许前导零。
- `engines.pluginApi` 支持空格分隔的多个比较子，**全部满足**才算兼容：
  - `^1.1.0`、`~1.1.0`、`>=1.1.0 <2.0.0`、`>1.1.0`、`<=2.0.0`、`<2.0.0`、`=1.1.0`、`1.1.0`
  - 不支持 `1.x`、`*`、`||`、`1.0.0 - 2.0.0`
- 宿主当前 `PluginApi.VERSION = 1.1.0`；范围不包含它时返回 `API_INCOMPATIBLE`。
- 使用 `executionBackends`、`workflows`、`sessions`、`themes`、`languages`、`completions`、`languageServers`、`dashboards` 或 `uiEntries[].when` 的插件应写 `^1.1.0`；旧版 App 会把这些当未知字段拒绝安装。

### 本地化文本

`name`、`description` 与各贡献的 `title` / `description` 都接受：

```json
"name": "Hello"
"name": { "default": "Hello", "zh-CN": "你好", "en": "Hello" }
```

- 对象写法 1–16 个键；键为 `default` 或语言标签 `^[a-z]{2,3}(-[a-z0-9]{2,8})*$`。
- `zh_CN`、`zh-cn` 会归一为 `zh-cn`；归一后重复视为非法。
- 值必须非空、不超长、不含控制字符（`description` 允许换行）。

### 图标

- 以 `.png` / `.webp` 结尾：按包内相对路径处理，文件必须存在且 ≤ 256 KiB。
- 其它值按内置图标名处理，正则 `^[a-z][a-z0-9-]{0,31}$`。
- `.svg`、`.jpg`、`.jpeg` 会被直接拒绝，不会退化成图标名。

## runtime

```json
{
  "type": "javascript",
  "entry": "dist/main.js",
  "command": ["node", "--max-old-space-size=256", "dist/main.js"],
  "dependencies": { "tool": "npm", "file": "package.json" },
  "resident": true
}
```

| 字段 | 必填 | 规则 |
|---|---|---|
| `type` | 是 | `javascript` 或 `python` |
| `entry` | 是 | 安全相对路径；JS 用 `.js` / `.mjs` / `.cjs`，Python 用 `.py`；≤ 2 MiB |
| `command` | 否 | 1–16 段，每段 1–200 字符，不以 `/` 开头、不含 `..`、不含控制字符；默认 `node <entry>` / `python3 <entry>` |
| `dependencies` | 否 | `tool` 为 `npm`（`file` 必须 `.json`）或 `pip`（必须 `.txt`） |
| `resident` | 否 | `true` 时不参与空闲回收 |

`runtime` 内只允许这 5 个键。

## contributes

`contributes` 是对象，允许的键**恰好 25 个**；每个数组上限 64 项（`dashboards` 为 2、`modes` 为 16；`executionBackends`、`sessions`、`workflows` 为 32；`languages`、`completions`、`languageServers` 为 16；`themes` 为 1–8 且仅限纯主题包），对象型贡献各 1 个。写了 `contributes` 但里面一项都没有，视为无效。

### 引用型：skills / agents / mcp

```json
{ "id": "guide", "file": "skills/guide.md" }
```

| 键 | 规则 |
|---|---|
| `id` | `^[A-Za-z][A-Za-z0-9_-]{0,63}$`，同数组内唯一 |
| `file` | 包内相对路径；skills / agents 为 `.md`，mcp 为 `.json` |

- 技能 / 子代理 Markdown 单文件 ≤ 512 KiB；正文为空会被判 `CONTENT_INVALID`。技能名由宿主生成为 `<插件ID>:<内容id>`，文件里的 `name` 被忽略；启用后技能出现在系统提示词技能清单、`/` 菜单与「设置 → 技能」的「插件提供」分组，子代理列在「设置 → 子代理」的「插件提供」分组（只能查看，不能在该页编辑/删除，随插件启停）。
- 子代理定义里不允许写 `provider` / `model`——插件子代理一律继承父会话。`mode` 可用 `build` / `plan` / `auto` / `expert`（忽略大小写及 `-` / `_`），仅可收紧不可放大；`inject` 可用 `base`、`mainRules`、`skills`、`memory`、`projectRules`（默认 `[base, skills, memory, projectRules]`；单独写 `none` 不注入任何内容）；`reasoningEffort` 支持 `none` / `auto` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`（忽略大小写，非法或省略继承主会话）。
- MCP 文件 ≤ 256 KiB，必须能解析出非空 `mcpServers`；服务器名会被命名空间化为 `plugin__<id>__<refId>__<name>`。插件安装、启用、停用或更新后宿主会自动重新加载 MCP 配置；stdio 服务器在当前工作区的容器或 SSH 后端启动进程。

### tools

```json
{
  "id": "echo",
  "title": { "default": "Echo" },
  "description": "Echo the name.",
  "inputSchema": "schemas/echo.json",
  "handler": "tools.echo"
}
```

- 只允许 `id`、`title`、`description`、`inputSchema`、`handler`。
- `inputSchema` ≤ 256 KiB，JSON 根必须是 `{ "type": "object" }`。
- `handler` 对应运行时 handler 表的键；声明不会执行，首次调用才启动进程。
- 对模型暴露的名字是 `plugin__<清洗后的插件ID>__<清洗后的局部ID>`。

### hooks

```json
{ "id": "guard", "event": "agent.tool.before", "handler": "hooks.guard", "mode": "transform" }
```

- `mode` 只能是 `observe` / `transform` / `review`，缺省 `observe`。
- `mode` 必须与事件匹配：`agent.tool.before`、`agent.tool.after`、`agent.http.before`、`chat.message.display` 只能是 `transform`；`agent.permission.review` 只能是 `review`；其余事件只能是 `observe`。
- 写备份事件（`backup.*`）必须同时声明 `contributes.backup`。
- `chat.message.display` 需要用户在插件详情中显式开启「聊天展示授权」，未授权时不会收到事件。
- 事件全集（35 个）与载荷见 [hooks.md](hooks.md)。

### uiEntries

```json
{
  "id": "panel",
  "slot": "settings.general",
  "title": { "default": "Panel" },
  "page": "pages/panel.html",
  "presentation": "sheet",
  "sheet": { "height": { "mode": "content", "initial": 0.5, "max": 0.9 } }
}
```

只允许：`id`、`slot`、`title`、`page`、`handler`、`confirm`、`icon`、`picker`、`presentation`、`sheet`、`when`。

- `page` 与 `handler` 必须且只能出现一个；`backup.data` 两者都不接受。
- 页面必须 `.html` / `.htm` 且 ≤ 2 MiB；`presentation` 缺省 `fullscreen`，`sheet` 仅用于页面入口。
- `sheet`：写法为 `{ "height": { "mode", "initial", "max" } }`；`mode` 为 `content` / `fixed`；`initial` 默认 0.4、`max` 默认 0.92，比例需 0.1–1，`max` 会自动抬到不小于 `initial`。
- `confirm: true` 只适用于 `handler` 动作。
- `icon` ≤ 32 字符，缺省 `book`。
- `picker.items` ≤ 20 项：`id` ≤ 100、`label` ≤ 200、`description` ≤ 500，`id` 唯一。
- `when` 只对 `editor.selection.menu` 生效：`extensions` / `filenames` 至少一项，各 ≤ 16 项；扩展名 `^[a-z0-9]{1,16}$`，文件名 `^[A-Za-z0-9_.+-]{1,64}$`。
- `chat.input.toolbar` 只接受 `handler` 动作，入口显示为输入框工具栏「+」左侧的图标按钮，`icon` 建议明确指定；动作 handler 可返回 Adaptive Card（整体或放在 `card` 字段），宿主用底部弹层渲染（弹层没有固定标题），卡片内 `submit` 按钮以同一 handler 回调；聊天页调用 `ui.invoke` 时会额外带当前会话的 `context`。
- 同一插件每个槽位最多 2 个入口（`backup.data` 为 1）。

### dashboards

```json
{
  "dashboards": [
    {
      "id": "quota",
      "handler": "dashboard.render",
      "refreshOn": ["session", "done", "manual", "button"]
    }
  ]
}
```

- 最多 2 项，需要 `runtime`；宿主同时最多展示 4 个面板（供应商面板之后），内容由 handler 返回 Adaptive Card。
- 解析器只读取 `id`、`handler`、`refreshOn`；旧版 `title` 以及其他未识别字段会被忽略，不报 `UNSUPPORTED_FIELD`，新清单只写这三个字段。`id` 为局部 ID、同数组唯一；`handler` 匹配 `^[A-Za-z][A-Za-z0-9_.-]{0,63}$`；面板没有固定标题，收起态与展开态都由卡片本身体现。
- `refreshOn` 可选：`session` / `llm` / `done` / `manual` / `button`（忽略大小写），不可重复；缺省或空数组为 `session`、`done`、`manual`、`button`。
- 面板默认不占位：handler 首次返回卡片后才显示；渲染（`kind:"render"`）或提交回调（`kind:"action"`）返回 `null` 表示本次不展示并让出位置，下次按 `refreshOn` 再询问时返回卡片会重新出现。
- 同一 handler 处理渲染和卡片内 `submit` 回调（`kind:"action"` 时带 `action.id` 与 `formValues`），便于在进程内保持状态；详见 [runtime-tools.md](runtime-tools.md)。

### modes（插件自定义工作模式）

```json
{
  "modes": [
    {
      "id": "review",
      "name": { "default": "Code Review", "zh-CN": "代码审查" },
      "description": { "default": "Read-only review.", "zh-CN": "只读审查。" },
      "icon": "shield",
      "baseMode": "plan",
      "prompt": "content/review.md",
      "toolsAllow": ["readFile", "list", "search"],
      "toolsDeny": ["writeFile", "Bash"]
    }
  ]
}
```

- 数组最多 16 项，**不需要 `runtime`**；每项只允许 `id`、`name`、`description`、`icon`、`baseMode`、`prompt`、`toolsAllow`、`toolsDeny`。
- `id` 为局部 ID（同数组唯一）；`name` 必填、本地化文本 ≤ 80；`description` 可选、本地化文本 ≤ 600，默认空串。
- `icon` 可选，内置图标名匹配 `^[a-z][a-z0-9-]{0,31}$`，默认 `sliders`；`baseMode` 可选，只能是 `build` / `plan` / `expert`，默认 `build`，传 `auto` 报 `FIELD_INVALID`。
- `prompt` 可选，包内 `.md` 相对路径；文件必须存在且正文不能为空（≤ 512 KiB），正文在角色身份之后、静态规则之前注入系统提示词。
- `toolsAllow` / `toolsDeny` 可选，各最多 64 项，每项匹配 `^[A-Za-z][A-Za-z0-9_.-]{0,63}$`；白名单为空不限制，黑名单优先，自定义模式始终排除 `planMode`。
- 插件启用后，每个模式以 `<插件ID>:<局部ID>` 为键出现在聊天模式菜单的「插件模式」分组；选中后会话记录 `customModeId`，权限按 `baseMode` 对应的内置模式判定；仅本地会话可用，外部插件会话不支持切换。
- 插件停用、卸载或删除模式后模式立即失效；会话保存的键找不到时回退到已保存的基础模式。
- 配置页可用页面桥 `aicode.fs.write` 写入 `data://modes.json` 覆盖清单默认值：根对象为 `{ "modes": [...] }`，整份列表替换清单声明（不是逐项合并）；`prompt` 直接写提示词正文（≤ 128 KiB 字符）。文件 ≤ 256 KiB、最多 16 项；文件缺失、解析失败或超限时回退清单声明，不合法条目会被忽略（覆盖文件里 `baseMode` 必填、缺省或非法会跳过该条目；`name` 字符串 ≤ 200、本地化值 ≤ 600，与清单声明的 80 上限不同）。打开模式菜单或发送消息前宿主会重读。

### workspaceTools

```json
{
  "id": "sync",
  "title": { "default": "Sync" },
  "description": "Open the sync console.",
  "icon": "refresh",
  "category": "工具",
  "pageFile": "pages/sync.html"
}
```

- 只允许 `id`、`title`、`description`、`icon`、`category`、`pageFile`。
- `icon` / `category` 各 ≤ 32 字符；缺省 `play` / `通用`。
- `pageFile` 必须是包内 `.html` / `.htm`，≤ 2 MiB。

### sessionSources（旧版）

```json
{
  "id": "remote",
  "title": { "default": "Remote" },
  "handlers": {
    "listSessions": "sessions.list",
    "readSession": "sessions.read",
    "refresh": "sessions.refresh"
  }
}
```

- 只允许 `id`、`title`、`handlers`；数组最多 64 项。
- `handlers` 只允许：`listSessions`、`readSession`、`sendMessage`、`interruptSession`、`createSession`、`refresh`。
- `listSessions` 与 `readSession` 必填，其它可选。

### sessions（新版）

```json
{
  "id": "remote",
  "title": { "default": "Remote Agents" },
  "description": "可选说明",
  "handlers": {
    "refresh": "sessions.refresh",
    "readMessages": "sessions.read",
    "watchMessages": "sessions.watch"
  }
}
```

- 最多 **32** 项；每项只允许 `id`、`title`、`description`、`handlers`，未知字段报 `UNSUPPORTED_FIELD`。
- `title` 必填本地化 ≤ 80；`description` 可选 ≤ 600（缺省空串）。
- `handlers` 只允许：`readMessages`（必填）、`refresh`、`watchMessages`、`readAttachment`、`createSession`、`deleteSession`、`renameSession`、`pinSession`。调用走 `sessions.invoke`。
- 与旧版 `sessionSources` 可共存；完整协议与当前接通范围见 [sessions.md](sessions.md)。

### executionBackends

```json
{
  "id": "remote",
  "title": { "default": "Remote Backend" },
  "description": "通过插件进程访问远端工作区",
  "capabilities": { "filesystem": true, "command": true, "terminal": false, "workspaceDiscovery": "hybrid" },
  "handlers": {
    "fs": "backend.fs",
    "exec": "backend.exec",
    "workspaceList": "backend.workspaces"
  }
}
```

- 最多 32 项，同一数组内 `id` 唯一；`id` 规则同其他数组项。
- `title`（也接受别名 `name`）必填，≤ 80；`description` 可选，≤ 600。
- `capabilities` 可省略；只识别以下布尔字段（缺省值）：`filesystem`（true）、`command`（true）、`terminal`（false）、`fileWatch`（false）、`portForward`（false）、`isRemoteEnvironment`（true）。
  - `workspaceDiscovery`：`scan`（默认）/ `register` / `hybrid`。
  - `projectConfigLocation`：`workspaceDir` / `appPrivateDir`（默认）；`projectConfigLocation` 为 `workspaceDir` 时 `isRemoteEnvironment` 必须为 `false`，否则安装校验报 `contributes.executionBackends[i].projectConfigLocation` 无效。
- `handlers` 必填对象；名字都需匹配 `^[A-Za-z][A-Za-z0-9_.-]{0,63}$`：
  - `filesystem: true` 时必须提供 `handlers.fs`；`command: true` 时必须提供 `handlers.exec`；`terminal: true` 时必须提供 `handlers.terminal`。
  - 可选：`execStream`、`execHealth`、`workspaceList`、`workspaceCreate`、`workspaceDelete`、`workspaceSelect`。
- 解析器不拒绝 `executionBackends[]` 项内、`capabilities` 内与 `handlers` 内的未知键（顶层与 `contributes` 仍然严格）。运行时协议见 [execution-backends.md](execution-backends.md)。

### workflows

```json
{
  "id": "chat",
  "title": { "default": "Plugin Workflow" },
  "description": "由插件进程驱动的对话回合",
  "capabilities": { "streaming": true, "tools": true, "attachments": true },
  "handlers": {
    "startTurn": "workflow.start",
    "cancelTurn": "workflow.cancel",
    "compact": "workflow.compact",
    "generateTitle": "workflow.title"
  }
}
```

- 最多 32 项，同一数组内 `id` 唯一。
- `title` 必填，≤ 80；`description` 可选，≤ 600。
- `capabilities` 可省略，只识别布尔字段：`streaming`（true）、`tools`（true）、`compaction`（false）、`titleGeneration`（false）、`attachments`（false）；`attachments: false` 时宿主在附件入口 / 入队前拒绝附件，绑定该工作流的会话不能发送附件。
- `handlers` 必填对象；`startTurn` 与 `cancelTurn` 必填，`compact`、`generateTitle` 可选（能力开启时按需提供），名字规则同上。
- 运行时协议见 [workflows.md](workflows.md)。

### themes（主题包）

```json
{ "id": "midnight", "file": "themes/midnight.json" }
```

- 引用型数组，**1–8 项**；每项只允许 `id`、`file`，`file` 必须是包内 `.json` 文件。
- 声明非空 `themes` 时必须是**纯主题清单**：禁止顶层 `runtime`、`configPage` 与 `contributes.configPage`，也禁止再声明 skills / agents / languages / completions / languageServers / workspaceTools / uiEntries / dashboards / modes / tools / hooks / mcp / executionBackends / workflows / sessions / sessionSources / shizuku / overlay / backup / modelAccess / providers / styleTokens（分别报 `FIELD_INVALID` / `UNSUPPORTED_CONTRIBUTION`）。
- 主题 JSON 格式（`schemaVersion: 1`、`app` / `icons` / `glyphs` / `iconColors` / `terminal` / `editor` / `background`）、亮度与资产限制见 [themes.md](themes.md)。
- **不需要 `runtime`**；安装/加载时解析并校验 JSON 与资产，失败报 `CONTENT_INVALID`；无需进程即可在设置中按槽位选用。

### 授权对象：shizuku / ssh / backup / modelAccess

```json
{ "purpose": "执行 Android shell 命令以读取系统信息" }
```

- 只允许 `purpose`，1–200 字符。
- 只声明不等于已授权：使用者需在插件详情里单独开启。

### overlay

```json
{
  "purpose": "显示实时下载进度",
  "surfaces": [
    { "id": "progress", "page": "pages/overlay.html", "width": 280, "height": 160, "draggable": true, "snap": "x" }
  ]
}
```

- `surfaces` 1–3 个；每项只允许 `id`、`page`、`width`、`height`、`draggable`、`snap`。
- `width` 48–720 dp（默认 240），`height` 48–1200 dp（默认 320）。
- `snap`：`none` / `x` / `y` / `both`，默认 `none`。

### providers

```json
{
  "id": "local",
  "name": { "default": "Local Gateway" },
  "description": { "default": "Local OpenAI-compatible gateway." },
  "format": "openai",
  "baseUrl": "http://127.0.0.1:8080/v1"
}
```

- 只允许 `id`、`name`、`description`、`format`、`baseUrl`；`format` 目前只接受 `openai`。
- `baseUrl` 必须是 `http(s)` 绝对地址、含主机、不带账号信息，≤ 2048 字符。
- 清单 `providers` 不需要 `runtime`：插件启用时宿主按清单写入供应商列表（只补缺失、不覆盖使用者改过的名称/模型/Key/代理），停用或卸载时移除，清单删掉的条目下次启用时清掉；只在需要改端口、补模型或维护 Key 时才要运行时 `host.providers.register`（它还支持 `anthropic` / `gemini`）。
- 插件 provider 的请求会自动带 `X-AiCode-Session-Id` 请求头，值为当前 App 会话 ID。

### languages / completions / languageServers

```json
{
  "id": "vue",
  "name": { "default": "Vue" },
  "scopeName": "source.vue",
  "grammar": "grammars/vue.json",
  "extensions": ["vue"]
}
```

- `languages` ≤ 16：`scopeName` 按 Schema 需以 `source.` 或 `text.` 开头（宿主解析器实际接受 1–128 字符标识符）；`grammar` ≤ 2 MiB；扩展名或文件名至少一项；扩展名每项 `^[a-z0-9]{1,16}$`、文件名每项 `^[A-Za-z0-9_.+-]{1,64}$`，各最多 16 项。
- `completions` ≤ 16：词表 `.json` ≤ 256 KiB，需有非空 `words` 数组（≤ 2000 项，每项 ≤ 64 字符、不含空白）。
- `languageServers` ≤ 16：`languageId` 如 `go`；`command[0]` 必须是容器 PATH 里的简单命令名，参数不能含 `/`、`\`、`..`；`install[0]` 必须是受支持的包管理器（npm / pnpm / yarn / bun / pip / pipx / uv / go / cargo …）；`initializationOptions`、`settings` 序列化后 ≤ 32 KiB。

### styleTokens

22 个字段，数值必须是整数：

| 类别 | 字段 | 范围 |
|---|---|---|
| 圆角 | `chatInputRadius`、`cardRadius`、`buttonRadius`、`fieldRadius`、`bubbleRadius`、`imageRadius` | 0–48 |
| 透明度 | `userBubbleOpacity`、`assistantBubbleOpacity`、`chatPanelOpacity`、`topBarOpacity`、`drawerOpacity` | 10–100 |
| 尺寸 | `chatInputMinHeight` | 0–160 |
| 阴影 | `chatInputShadow` | 0–40 |
| 颜色 | `bubbleUserColor`、`bubbleUserTextColor`、`topBarColor`、`topBarTextColor`、`drawerColor`、`drawerTextColor`、`iconColor` | 语义名或 `#RRGGBB` / `#AARRGGBB` |
| 气泡样式 | `userBubbleStyle`、`assistantBubbleStyle` | 9 个样式 id 之一：`no_bubble`、`classic_outline`、`soft_shadow`、`minimal_white`、`dark_mode`、`comic`、`fresh_green`、`heartbeat`、`original` |

语义颜色：`primary`、`onPrimary`、`secondary`、`tertiary`、`surface`、`surfaceVariant`、`background`、`onSurface`、`onSurfaceVariant`、`outline`、`error`、`success`、`warning`、`info`、`cardSurface`、`pageBackground`。

- 气泡样式分别作用于使用者消息与 AI 回复，例如 `userBubbleStyle: "comic"`、`assistantBubbleStyle: "no_bubble"`；非法 id 会使整个清单无效。
- 优先级：运行时覆盖值 > 清单声明 > 使用者设置 > 默认值；`aicode.style.setTokens` 接受同样 22 个字段。

## 安装期错误码

| 错误码 | 含义 |
|---|---|
| `ARCHIVE_*` | zip 无法解压、过大、文件过多、单文件过大、路径不安全、条目重名 |
| `MANIFEST_MISSING` / `MANIFEST_TOO_LARGE` / `MANIFEST_NOT_JSON` | 清单缺失、超 256 KiB、不是 JSON 对象 |
| `FIELD_MISSING` / `FIELD_INVALID` | 必填缺失 / 类型或格式不对 |
| `UNSUPPORTED_MANIFEST_VERSION` | `manifestVersion` 不是 1 |
| `UNSUPPORTED_FIELD` | 顶层、runtime、工具项等出现未知字段 |
| `UNSUPPORTED_CONTRIBUTION` | `contributes` 出现未知键，或 runtime.type 不支持 |
| `API_INCOMPATIBLE` | `engines.pluginApi` 不包含宿主 1.1.0 |
| `DUPLICATE_ID` | 同一数组内 `id` 重复（MCP 服务器重名也算） |
| `FILE_MISSING` | 清单引用的文件不存在或逃出插件目录 |
| `CONTENT_INVALID` | 文件过大、JSON 结构不对、技能正文为空、子代理绑定了模型、主题包 JSON / 资产非法或缺失 |
| `REPOSITORY_MISMATCH` | 商店安装时清单 `repository` 与索引条目不一致 |
| `THEME_DEV_UNSUPPORTED` | 主题包插件不能在开发模式下登记 |
| `DEV_DEPENDENCIES_MISSING` | 开发项目声明的依赖尚未在项目目录安装 |
| `DEV_BUILD_FAILED` | 开发项目自动构建失败 |

## 安装流程

```text
plugin.zip
  → 解压校验（大小 / 路径 / 重复条目）
  → 解析 plugin.json（白名单、正则、范围、引用路径）
  → 读取引用文件（存在性、大小、JSON 结构；主题包另做规格与资产校验）
  → 安装预览（列出贡献与需要授权的项）
  → 使用者确认 → 写入 plugins/<id>/
  → 启用后按贡献类型生效
```

同一 `id` 新版本覆盖安装；停用只关闭能力、不删数据；卸载删除插件目录与 `plugins/data/<id>/`。
