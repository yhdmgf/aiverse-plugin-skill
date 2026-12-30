# 本地调试桥

开发者侧载开启时，宿主会在 `127.0.0.1` 的随机端口启动本地调试桥，把 App 中正在运行的开发插件（真实插件进程、宿主 API、页面桥与 WebView）暴露给容器终端。AI 与测试脚本可以借此调用 handler / Hook、读取插件日志、触发重载，并在无头 WebView 中打开页面执行 JavaScript 与截图。

> 前提：先在「设置 → 插件 → 开发者侧载」开启侧载并启用对应开发项目。调试桥只对开发者侧载的 `dev-` 插件生效；关闭侧载会停止服务、删除发现文件并回收调试 WebView。CLI 通过容器里的 `~/.aiverse` 发现桥接信息，适用于本地容器模式；远程 SSH 模式下终端不在同一容器，无法访问宿主的发现文件。

## 发现文件与鉴权

- 只监听 `127.0.0.1` 的随机端口，每次启动生成随机 token。
- 发现文件为 `~/.aiverse/run/plugin-dev-bridge.json`，包含 `version`、`host`、`port`、`token`、`pid`。
- 所有 HTTP 请求必须带 `X-Aiverse-Dev-Token: <token>`，CLI 会自动读取发现文件。
- 调试桥还会把单文件 CLI 释放到 `~/.aiverse/lib/plugin-dev/dev-cli.mjs`（Node.js 18+ 可直接运行，无额外依赖）。

在插件项目目录内运行 CLI 时，默认读取当前目录 `plugin.json` 的 `id`；在其它目录运行用 `--project <目录名|插件ID>` 指定开发项目。项目引用支持开发版 ID（如 `dev-community.demo-kit`）、清单裸 ID 或开发目录名。

## 命令

```bash
node ~/.aiverse/lib/plugin-dev/dev-cli.mjs <命令> [选项]
```

| 命令 | 作用 |
|---|---|
| `status` | 列出开发项目、是否已登记 / 启用 / 活跃、版本、页面 / 工具 / Hook 与页面开发服务器端口 |
| `invoke <handler>` | 调用插件 handler：`--method` 默认 `tool.invoke`，支持 `tool` / `hook` / `ui` / `dashboard` / `backend` / `workflow` / `sessions` 别名；`--args '<json>'` 或 `--args-file <file>`；`--timeout <ms>`（默认 120000，钳制 1000–600000）；`--host-mocks <file>` |
| `logs` | 读取最近日志：`--since <seq>`、`--limit <n>`（最多 500 条，默认 200）、`-f` / `--follow` 持续输出新增 |
| `reload` | 重扫开发项目，需要时重新构建并重载，随后对齐页面开发服务器；失败返回 `RELOAD_FAILED` |
| `page open [page]` | 在无头 WebView 中打开插件页面并等待加载；省略 `page` 时取第一个页面（配置页优先），可按页面 `localId`、`pageFile`、文件名或去掉 `.html` 的文件名匹配 |
| `page eval <js...>` | 在当前调试页面执行 JS 函数体；`--timeout <ms>` 默认 60000、最大 300000；`return` 的返回值按 JSON 返回 |
| `page snapshot [--mode html\|text\|screenshot]` | 页面快照；默认 `text`，截图写到 `~/.aiverse/dev-debug/screenshots/` 并返回 `{path, width, height, bytes}` |
| `page close` | 关闭调试页面 |
| `test <fixture.json> [...]` | 批量执行 fixture 用例，全部通过退出码为 0 |

示例：

```bash
alias aiverse-plugin-dev='node ~/.aiverse/lib/plugin-dev/dev-cli.mjs'
aiverse-plugin-dev invoke tools.echo --args '{"text":"hi"}'
aiverse-plugin-dev invoke hooks.runFinished --method hook --args '{"status":"completed"}'
aiverse-plugin-dev logs -f
aiverse-plugin-dev reload
aiverse-plugin-dev page open config
aiverse-plugin-dev page eval 'return document.title'
aiverse-plugin-dev page snapshot --mode screenshot
```

`invoke` 走 App 内真实的插件运行时，参数校验、限额、错误码、权限判断与实际调用一致；插件源码被保存后仍按侧载流程自动构建重载，重载期间正在进行的调用可能失败一次，重试即可。调试页面在插件重载后会失效，需要重新 `page open`。

## 临时覆盖宿主方法（hostMocks）

部分宿主能力依赖手机上的用户交互（权限弹窗、聊天页、文件选择器）或 Android 环境（Shizuku、浮层）。`invoke` 可以用 `--host-mocks <file>` 在本次调用期间覆盖这些 `host.*` 方法（只影响插件进程里的 `hostCall`，未覆盖的方法仍走真实宿主）：

```json
{
  "host.shizuku.exec": { "result": { "output": "ok", "exitCode": 0, "truncated": false } },
  "host.chat.sendMessage": { "error": { "code": "CHAT_UI_UNAVAILABLE", "message": "mocked" } }
}
```

- `{"result": <任意 JSON>}`：按成功结果返回。
- `{"error": {"code": "...", "message": "..."}}`：按宿主错误抛出，插件侧调用 reject。
- 直接给其它 JSON 值时原样作为成功结果返回。
- 覆盖只在该次调用期间生效，结束后自动清除；非 `host.*` 键报 `PARAM_INVALID`。

## fixture 测试

`test` 按顺序执行用例，支持 handler 调用用例与页面用例：

```json
{
  "plugin": "community.demo-kit",
  "hostMocks": {},
  "cases": [
    {
      "name": "echo 返回文本",
      "handler": "tools.echo",
      "args": { "text": "hi" },
      "expectResult": { "text": "hi", "length": 2 }
    },
    {
      "name": "未知 handler 报错",
      "handler": "tools.nope",
      "expectError": "HANDLER_NOT_FOUND"
    },
    {
      "name": "页面标题",
      "open": "config",
      "eval": "return document.title",
      "expectValue": "Demo Kit"
    }
  ]
}
```

- `plugin` 可写在文件顶层，也可在单个 case 指定（优先于顶层）。
- handler 用例可带 `method`、`args`、`timeoutMs`、`hostMocks`、`expectResult` 或 `expectError`。
- `expectResult` / `expectValue` 为子集匹配：对象只比较写出的键，数组要求等长并逐项递归比较。
- `expectError` 可写错误码字符串，或 `{ "code": "...", "messageIncludes": "..." }`。
- `hostMocks` 可写在文件顶层（对所有用例生效）或单个 case 内（覆盖顶层同名方法）。
- 页面用例：`open` 打开页面（也可省略 `open` 只执行 `eval`），`eval` 在同一调试页面执行 JS，可用 `expectValue` 断言返回值。

## 调试页面说明

- 每个开发插件在宿主中保留一个不进正式页面缓存的 WebView；页面开发服务器运行中时加载 Vite 源码地址，否则加载构建产物；页面里的 `aicode.*` 调用走真实宿主接口。
- `page eval` 的 JS 是 async 函数体，必须 `return` 才返回结果，返回值需可 JSON 序列化；页面里的 `console.error` / `console.warn` 会进入 `logs`。
- 调试页面使用简化的主题变量（不注入宿主配色），主要用于验证交互与数据逻辑；截图以软件层绘制，渲染细节可能与设备正常显示略有差异。
- 常见错误码：`UNAUTHORIZED`（token 错）、`PLUGIN_NOT_FOUND` / `PLUGIN_INACTIVE`、`RUNTIME_UNAVAILABLE`（无 runtime）、`PROJECT_NOT_FOUND`、`PAGE_NOT_FOUND`、`PAGE_LOAD_FAILED`、`PAGE_NOT_OPEN`、`PAGE_STALE`（重载后需重新 `page open`）、`EVAL_TIMEOUT` / `EVAL_FAILED`、`RELOAD_FAILED`、`PARAM_INVALID`。
