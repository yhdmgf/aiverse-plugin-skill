# AiVerse Plugin Skill

面向 面向 [aiverse 1.0.8（插件 API 1.1.0，SDK 0.3.0）](https://github.com/yhdmgf/aiverse) 的插件开发 Skill。覆盖清单声明、25 类贡献、14 个槽位值（13 个界面槽位 + `backup.data` 数据槽）、35 个 Hook、113 个宿主方法、运行时 JSON-RPC / 二进制 IPC（含外部会话源、主题包、执行后端、插件 Agent 工作流、自定义面板、自定义工作模式、聊天队列、按请求执行通道与本地调试桥），配套零依赖的发布流水线工具（内置清单与索引校验）。

## 功能特性

- **清单全量校验**（`--check` 内置）：对齐宿主清单校验规则，校验 15 个顶层字段、`id` / `publisher` 规则、严格 semver 与 `pluginApi` 范围、25 类贡献（含 `sessions` / `themes` / `executionBackends` / `workflows` / `dashboards` / `modes`）、槽位组合、Hook 模式、`styleTokens` 范围、颜色与气泡样式、主题包规格与资产、引用文件存在与大小。
- **包审计**（`--check` 内置）：检查 zip 体积、文件数、单文件与解压总量、路径层级、重复文件（含大小写）、声明文件单文件上限。
- **运行时协议说明**：stdio 单行 JSON-RPC 2.0 + 二进制 IPC（握手、帧格式、流式/上传、NDJSON 回退）、7 种 invoke 下发方法（含 `dashboard.invoke` / `sessions.invoke`）、自定义面板按需显示与工具栏弹层同步刷新、Adaptive Card 排版与 SDK `Card` 构建器、依赖缓存、并发 8、超时与熔断规则。
- **执行后端与工作流**：`executionBackends`（二进制文件流、execStream/execHealth、终端、工作区）与 `workflows`（SDK 异步生成器、二进制流、recentMessages、全部附件读取、压缩与标题）的清单字段与进程协议。
- **外部会话源与主题包**：旧版 `sessionSources` 与新版 `sessions`（`sessions.invoke`）双协议、主题包 JSON 规格（`contributes.themes`，含 `glyphs` 图形图标与 `*` 兜底）与槽位选择。
- **宿主 API 对照**：113 个方法的参数、配额与权限耦合（Shizuku 文件搬运 / SSH / 模型 / 端口 / 会话源 / 工作区 / 工作流附件 / 浮层 / 聊天队列 / 按请求执行通道 / 文件打开与选择）。
- **本地调试桥**：开发者侧载下通过 `~/.aiverse/lib/plugin-dev/dev-cli.mjs` 调用真实开发插件（`status` / `invoke` / `logs` / `reload` / `page` / `test`），支持 `hostMocks` 临时覆盖与 fixture 测试。
- **页面桥与槽位**：`/__aicode/aicode.js` 页面桥、CSP、13 个界面槽位（含 `backup.data` 共 14 个槽位值）、抽屉高度、主题变量、`aicode.*` 调用表；Vue 页面自行打包 `vue`、`vue-router` 和 `@jieapi/plugin-sdk/ui`，页面桥内部名统一为 `aicode`；开发模式下本地容器由 Vite 页面开发服务器提供 `http://127.0.0.1:<port>` 热更新。
- **Hook 开发**：35 个事件（新增 `chat.queue.changed`）、三种模式、载荷字段、transform 改写语义、`chat.message.display` 展示替换与授权、备份与还原流程。
- **仓库导入与安装校验**：GitHub 仓库 / Release 资产 / 直链导入，Release 预发布标记与 SemVer 预发布判断，下载后校验包内清单 `id` / `version` / `repository` 与所选仓库一致。
- **交付产物**：清单 SHA-256、构建与商店发布检查清单。
- **发布流水线**：取令牌（`~/.aiverse/git-credentials`）→ 选/建源码仓库 → 推源码并补齐工作流与打包脚本 → tag 触发 Actions 发 Release 资产 → 向 `yhdmgf/aiverseRules` 提只改 `index.json` 的单插件 PR → 跟踪 CI 并区分「本插件报错」与「无关报错」。

## 内置工具

Skill 只带一个脚本 `plugin_release.ts`，无需构建、无需安装 npm 依赖，直接使用 Node.js 内置 TypeScript 支持执行（Node.js ≥ 22.18）：

```bash
# 本地门禁：清单/包校验 + 商店索引条目预检（不联网，不生成任何链接）
node skills/aiverse-plugin-skill/scripts/plugin_release.ts ./my-plugin --check

# 完整发布：推源码 → tag 触发 Actions 发 Release 资产 → 向 yhdmgf/aiverseRules 提只改 index.json 的单插件 PR
node skills/aiverse-plugin-skill/scripts/plugin_release.ts ./my-plugin \
  --repo <owner>/<repo> --tags tool
```

- `plugin_release.ts`：唯一的命令行工具。`--check` 先在本地做两步——① 完整清单/包校验（对齐宿主清单校验规则：字段、`id`/`publisher`、semver 与 `pluginApi` 范围、25 类贡献、槽位、Hook、`styleTokens`、主题包与引用文件、包内重名），② 商店索引预检（小写 ASCII id、`publisher` = id 首段、拒绝保留作者 `aiverse`、标签枚举、`min_plugin_api_version`）；然后才进入联网发布：从 App 的 `git-credentials` 读令牌 → 选/建源码仓库 → 推 `<id>/` 源码并补齐 Release 工作流与打包脚本 → 打 tag `{id}/{version}` 等 Release 资产 `{id}_{version}.zip` → 向 `yhdmgf/aiverseRules` 提只改 `index.json` 的单插件 PR → 轮询 CI。`--dry-run` 只打印步骤，`--json` 输出机器可读报告。

## 推荐工作流

1. **定能力**：先决定用 Skill、工具、页面还是 Hook，避免为了一个按钮引入常驻进程。
2. **写清单**：从最小 `plugin.json` 起步，`pluginApi` 写 `^1.1.0`。
3. **实现运行时**：单文件入口 + `handlers` 表，返回 `{ content, message }`。
4. **做页面**（可选）：用 `npm create aicode-plugin@latest` 脚手架，引 `/__aicode/aicode.js`，Vue、vue-router 与 `@jieapi/plugin-sdk/ui` 随项目打包。
5. **加 Hook**（可选）：优先 observe；只有确实要改写才用 transform。
6. **本地门禁**：`node skills/aiverse-plugin-skill/scripts/plugin_release.ts ./my-plugin --check` 通过（清单字段、引用文件、包结构、重名与大小 + 商店索引预检）。
7. **真机侧载**：项目放到 `~/.aiverse/plugin-dev/<dir>/`，在插件页「开发中」标签打开项目开关时，会先安装依赖并按需构建（主题包插件直接读取主题资源预处理），再登记并启用（独立 `dev-` 前缀 ID，不替换已安装版本；启用后在「已安装」中接管同 ID 正式插件展示并带 `dev` 徽章，关闭开关后正式版重新显示；保存自动构建重载，本地页面热更新）；开发模式还可用 `node ~/.aiverse/lib/plugin-dev/dev-cli.mjs` 调本地调试桥验证 handler、日志与页面）。看不到「开发中」标签或目录不存在时，提示用户打开 设置 → 插件 → 右上角 ⚙ 设置 → 开启「开发者侧载」，再建目录。
8. **发布**：`node scripts/plugin_release.ts ./my-plugin --check` 过门禁后，去掉 `--check` 走完整流水线：推源码 → Actions 发 Release 资产 → 向 `yhdmgf/aiverseRules` 提仅改 `index.json` 的单插件 PR → 等远程校验。

## 安装

```bash
npx skills add yhdmgf/aiverse-plugin-skill -y -g
```

## 目录

```text
aiverse-plugin-skill/
├── README.md
└── skills/aiverse-plugin-skill/
    ├── SKILL.md
    ├── package.json
    ├── references/
    │   ├── manifest.md
    │   ├── runtime-tools.md
    │   ├── binary-ipc.md
    │   ├── sessions.md
    │   ├── themes.md
    │   ├── execution-backends.md
    │   ├── workflows.md
    │   ├── host-api.md
    │   ├── pages-slots.md
    │   ├── hooks.md
    │   ├── dev-debug.md
    │   ├── packaging-release.md
    │   └── publish.md
    ├── scripts/
    │   └── plugin_release.ts
    └── tests/
        ├── plugin_tools.test.ts
        ├── plugin_release.test.ts
        └── fixtures/hello/
```

## 测试

```bash
cd skills/aiverse-plugin-skill
node --test tests/*.test.ts
```

## 相关资源

- [AiVerse 源码仓库](https://github.com/yhdmgf/aiverse)
- [AiVerse 官网](https://www.aivapp.cn)
- [插件开发总览](https://www.aivapp.cn/advanced/plugin/)
- [快速开始](https://www.aivapp.cn/advanced/plugin/quick-start)
- [入门与交付](https://www.aivapp.cn/advanced/plugin/start)
- [清单字段](https://www.aivapp.cn/advanced/plugin/manifest)
- [贡献与授权](https://www.aivapp.cn/advanced/plugin/contributions)
- [运行时协议](https://www.aivapp.cn/advanced/plugin/runtime)
- [AI 工具与运行时](https://www.aivapp.cn/advanced/plugin/tools-runtime)
- [宿主 API](https://www.aivapp.cn/advanced/plugin/host-api)
- [Hooks](https://www.aivapp.cn/advanced/plugin/hooks)
- [页面桥与槽位](https://www.aivapp.cn/advanced/plugin/page)
- [页面与宿主接口](https://www.aivapp.cn/advanced/plugin/ui-pages)
- [页面样式与组件](https://www.aivapp.cn/advanced/plugin/ui-components)
- [打包、导入与排错](https://www.aivapp.cn/advanced/plugin/packaging)
- [TypeScript + Vue 开发与构建](https://www.aivapp.cn/advanced/plugin/source-build)
- [SDK 与示例插件](https://www.aivapp.cn/advanced/plugin/sdk)
- [插件索引仓库](https://github.com/yhdmgf/aiverseRules)

## 许可证

本项目采用 [GPL-3.0](LICENSE) 许可证。
