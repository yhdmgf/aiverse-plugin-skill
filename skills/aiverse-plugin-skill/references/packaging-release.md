# 构建、打包与发布

## 一、构建运行时

推荐用官方脚手架创建 TypeScript + Vue 项目：

```bash
npm create aicode-plugin@latest my-plugin -- --id community.demo-kit --name "Demo Kit"
```

脚手架使用 `create-aicode-plugin` 内置模板，生成 `runtime.entry: dist/main.js`、`configPage` / `uiEntries[].page: dist/pages/index.html`，依赖 `@jieapi/plugin-sdk ^0.3.0`、Vue 3、vue-router 与 `@jieapi/plugin-sdk/ui`，页面与组件库随项目打包；`--no-pages` 可省略页面示例。生成的 `plugin.json` 已把 `id`、`publisher`、`name` 填好，`repository` 与 `description` 仍需自己核对。

宿主按 `runtime.entry` 加载入口，进程里只有 Node 内置模块 + 声明过的依赖。入口必须是单文件可加载的 JS（ESM 或 CJS 均可，宿主按扩展名与 `"type"` 解析）。用 esbuild 打成单文件最简单：

```bash
npx esbuild src/index.ts --bundle --platform=node --format=esm \
  --target=node20 --outfile=dist/main.js
```

用 Vite 构建页面（多页）：

```ts
// vite.config.ts
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { resolve } from "node:path";

export default defineConfig({
  root: "src/pages",
  base: "./",
  plugins: [vue()],
  build: {
    outDir: resolve(__dirname, "dist/pages"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        panel: resolve(__dirname, "src/pages/panel.html"),
        settings: resolve(__dirname, "src/pages/settings.html")
      }
    }
  }
});
```

```bash
npm run typecheck && npx vite build && npx esbuild src/index.ts --bundle --platform=node --format=esm --outfile=dist/main.js
```

要点：

- 页面 `base` 用 `./`，否则打出的 `/assets/xxx.js` 在虚拟域下 404。
- HTML 壳只引用宿主基础资源 `/__aicode/theme.css` 与 `/__aicode/aicode.js`；Vue、vue-router、`@jieapi/plugin-sdk/ui` 和 `@jieapi/plugin-sdk/ui.css` 要打进页面产物，不要引用宿主旧资产 `vue.global.prod.js`、`aicode-ui-vue.js`、`/__aicode/ui.css`。
- 不要打包 `node_modules` / `.venv` 到 zip：宿主运行期会把依赖缓存目录链接进插件安装目录（见 [runtime-tools.md](runtime-tools.md)），侧载/打包也会跳过它们；原生依赖（如 sqlite、sharp）要么换成纯 JS 方案，要么确认目标容器架构并随包携带编译产物。
- `runtime.type` 源码只接受 `javascript`（默认，配 `entry`）与 `python`（配 `entry`，依赖走 `dependencies`）；**没有 `command` 类型**，旧文档里的 `runtime.type: "command"` 写法会被拒绝。

## 二、开发者侧载

### 路径与开关（源码为准）

- 侧载目录是**固定路径**：容器里看是 `~/.aiverse/plugin-dev/`，宿主侧是 `filesDir/aiverse/plugin-dev`（由 PRoot 把 `filesDir/aiverse` 绑定到容器 `~/.aiverse`）。`~/.aicode/plugin-dev` 是旧名，已废弃。
- 宿主**不会自动创建**这个目录。目录不存在时「开发中」页只有空态（「开发目录里还没有插件」），列表为空。
- 开关叫「开发者侧载」，默认**关闭**，持久化在 DataStore `plugin_dev_settings` 的 `developer_sideload`。
- 开关在**插件页顶栏右上角的 ⚙（设置）**里，和右上角「＋」导入按钮在同一排；打开后弹出的是插件设置面板（索引来源、镜像、更新提醒、开发者侧载、开发目录）。
- 关闭时插件页只有「已安装」「商店」两个标签，**「开发中」标签根本不存在**；打开开关后才会出现第三个标签，顺序是 已安装 → 开发中 → 商店，同时开始扫描目录并挂文件监听。

### 给 AI 的判定顺序

1. 先看 `~/.aiverse/plugin-dev` 是否存在（`ls -d ~/.aiverse/plugin-dev` 或列 `~/.aiverse/`）。
2. **目录不存在，或插件页没有「开发中」标签** → 不要自己猜路径、也不要改用 `~/.aicode/plugin-dev`；直接提示用户：
   > 打开 设置 → 插件 → 右上角 ⚙ 设置，打开「开发者侧载」开关；然后在终端执行 `mkdir -p ~/.aiverse/plugin-dev/<项目目录>`（或把项目放到这个目录）。
3. 目录已在但没有项目 → 把项目目录放进去，每个子目录根部要有 `plugin.json`。
4. 已有项目但没启用 → 进「开发中」→ 打开项目右侧的开关；尚未登记的项目会先在开发目录准备依赖并按需构建，再直接登记并启用（不再走 zip 安装预览）；主题包直接读取开发目录的主题资源预处理后登记。

### 开发模式行为

- **独立环境**：开发版记录 ID 自动加 `dev-` 前缀（例如 `community.demo-kit` 的开发版是 `dev-community.demo-kit`），有自己的数据目录，不会替换或影响同 ID 的已安装插件，两者的工具可同时启用。只有**启用中的开发版**才注入「已安装」列表并接管同 ID 正式插件展示（带 `dev` 徽章）；「开发中」与「已安装」共享同一个启停开关，关闭开关即撤回注入、同 ID 正式版重新露出，开发版数据仍保留。点进详情是与已安装插件相同的管理页，已登记时底部显示「重载」与「卸载」。清单里的 `id` 仍写裸 ID，不能自己写 `dev-` 前缀。
- **首次开启流程**（尚未登记的项目）：打开开关 → 存在 `package.json` 时先按插件页右上角设置里的「插件依赖包管理器」在项目目录安装依赖（默认 npm，老用户没有该设置时也按 npm，可切换 pnpm；npm 执行 `npm install --no-audit --no-fund`，pnpm 在存在 `package-lock.json` 且无 `pnpm-lock.yaml` 时先 `pnpm import`，再执行 `pnpm install --no-frozen-lockfile`）→ `package.json` 有 `build` 脚本时执行对应构建命令（`npm run build` 或 `pnpm run build`，本地页面开发服务器可用时带 `AICODE_SKIP_PAGE_BUILD=1` 跳过页面构建）→ 尚未登记则读取开发目录清单登记开发版、已登记则重载 → 对齐页面开发服务器。选择 pnpm 但缺少或不可执行且容器有 node 时会先用 npm 自动安装固定版本 `pnpm@10` 并校验可执行性，失败再尝试 corepack 准备 `pnpm@10`，仍失败才报错并提示切回 npm；pnpm 12 起原生二进制在 Android PRoot 容器内可能无法执行。任一步失败开关保持实际状态并显示错误，不会先把未就绪项目登记再自动回落；关闭开关只停用，不删源码。
- **依赖与主题包**：开发版直接使用项目目录里已有的 `node_modules` / `.venv`，详情页没有「准备依赖」按钮（Python 项目需自行在项目目录准备 `.venv`）。开发版支持主题包插件：宿主直接读取开发目录的清单、主题 JSON 与资产，预处理到独立主题包缓存并登记，不修改开发目录；重载/更新使用新的 `revision` 并清理旧预处理缓存，支持分槽位选择。主题包清单仍必须是纯主题插件。
- **保存与重载**：开启期间递归监听开发目录（500 ms 防抖），已登记项目保存源码后自动重读清单、按需执行项目的 `build` 脚本后再重载（首次安装/重载进行中会跳过文件监听触发的并发重载）；未登记项目只刷新列表，不会自动启用。下拉「开发中」列表会手动重扫并触发同样的检查；详情页「重载」也可手动触发。
- **页面热更新**：仅在本地容器且项目存在 `src/pages/*.html` 时，宿主启动 Vite 页面开发服务器（`http://127.0.0.1:<端口>`，端口自动避让），WebView 直接加载未编译的页面源码并支持热更新；桥放行该来源，`/__aicode/` 宿主资源仍由宿主虚拟域提供。远程 SSH 模式不启动页面开发服务器，页面使用构建产物，修改后需等待自动构建完成再重载。
- **本地调试桥**：开发者侧载开启时监听侧载开关，在 `127.0.0.1` 随机端口启动调试桥，并释放 CLI 到 `~/.aiverse/lib/plugin-dev/dev-cli.mjs`；关闭侧载即停止、删除发现文件并回收调试 WebView。发现文件为 `~/.aiverse/run/plugin-dev-bridge.json`（端口与随机 token），适用于本地容器终端；命令、hostMocks 与 fixture 见 [dev-debug.md](dev-debug.md)。
- **卸载开发版**：详情页「卸载」会移除开发版登记并删除其数据，不影响开发目录源码，也不影响同 ID 的已安装正式插件；下次在「开发中」打开开关会重新登记。
- **删除开发项目**：列表里的删除会停页面开发服务器、注销开发版记录并删除开发目录源码，不影响同 ID 的已安装插件。
- 侧载项目不参与在线更新。
- `~/.aiverse/plugin-dev` 是受保护的根路径：插件通过 `host.fs.*` 不能删除或整体覆盖这个目录本身，但可以操作它的子路径。

> SSH 模式下 `host.fs.*` 与终端指向远端，但侧载扫描的开发者目录仍是宿主本机这个目录；开发期请用本地容器模式侧载。

## 三、打 zip

```bash
zip -r ../my-plugin-1.0.0.zip plugin.json dist schemas skills
```

- **zip 根部必须直接是 `plugin.json`**，不能多一层 `my-plugin/`。
- 只放清单引用的文件与它们的依赖资源：`dist/`、`pages/` 的 assets、`schemas/`、`skills/`、`agents/`、`mcp/`、`locales/`、`themes/`（主题 JSON 及其引用的图标/背景资产）、`runtime.dependencies` 需要的 `package.json` / 锁文件（使用 pnpm 时包含 `pnpm-lock.yaml`）/ `requirements.txt`。
- 排除 `src/`、`node_modules`、`.git`、测试数据、`.env`、密钥。
- 主仓库内的示例项目可用 `python3 scripts/package-plugins.py <目录名>`，产物落在 `plugin-packages/<插件ID>-<版本>.zip`。

打包完先本地体检：

```bash
node scripts/plugin_release.ts . --check
```

## 四、包限制（超一项整包拒绝）

| 项 | 上限 |
|---|---|
| zip 体积 | 64 MiB |
| 文件数 | 2000 |
| 单文件 | 32 MiB |
| 解压后总大小 | 128 MiB |
| 路径长度 / 层级 | 200 字符 / 8 层 |
| 商店下载 zip | 16 MiB |

路径不能是绝对路径，不能含 `..`、`.`、空段或反斜杠；不允许重复文件（含仅大小写不同）。zip 上限按压缩后计算，静态链接二进制压缩比低，规划体积按解压后算。

声明文件单文件上限：清单 256 KiB、运行时入口 2 MiB、Skill / Agent Markdown 512 KiB、工具 Schema 256 KiB、MCP 256 KiB、图标 256 KiB、语法 2 MiB、补全词表 256 KiB、configPage / uiEntries 页面 / overlay 页面 / `workspaceTools.pageFile` 均 2 MiB；主题 JSON 128 KiB、主题图标 / 图形 256 KiB（≤256px 且需透明）、主题背景 4 MiB（≤8192px 且总像素 ≤2400 万）。

## 五、导入验证

- **本地 zip 导入**：「设置 → 插件 → 右上角 +」→「从本地导入」→ 选 zip → 安装预览（列出全部贡献与授权项）→ 确认。也可在文件管理器中用「打开方式」打开 zip，或在其它应用把 zip 分享给 AiVerse，直接进入同一导入流程。
- **仓库或链接导入**：「设置 → 插件 → 右上角 +」→「从仓库或链接导入」：
  - 仓库模式支持 `owner/repo`、`https://github.com/owner/repo` 以及 releases / tree / blob / issues / pulls 子页地址；读取仓库非草稿 Release 中 `{id}_{version}.zip` 资产。Release 被标记为预发布或版本带预发布后缀时按预发布版处理，同 ID 取最高版本（正式版优先于预发布版，全部为预发布版时才回退预发布版）。仓库包含多个插件时列出供选择，只有一个时直接进入安装预览；找不到符合命名规则的资产会提示未找到可安装版本。下载后校验包内清单 `id` / `version` 与所选 Release 资产声明一致、`repository` 与本次输入的仓库一致，不一致按 `CONTENT_INVALID` 拒绝，不进入预览。
  - 链接模式支持任意 `http(s)` 插件包下载直链及 GitHub Release 资产链接（`https://github.com/owner/repo/releases/download/...`），下载后走同一套安装预览。
  - 非官方 GitHub 仓库会在输入框下方显示第三方代码风险提示；来源显示为 GitHub 仓库或插件包直链。
- **深链导入**：`aiverse://plugin?url=<zip 直链>`，必须是 http(s) 直链（宿主用 `HttpURLConnection` 下载，会跟随重定向最多 2 次、不限制域名），服务端要允许下载；下载到缓存后走与「＋ 导入」完全相同的预览确认流程，安装成功后跳到已安装列表。
- 同 `id` 新版本覆盖安装；停用只关能力不删数据；卸载删插件目录与 `data://`。
- 安装前宿主会完整校验清单和所有引用文件，任一项不合格直接拒绝，不进入预览。

## 六、商店索引（以 yhdmgf/aiverseRules 仓库当前实现为准）

默认索引：`https://raw.githubusercontent.com/yhdmgf/aiverserules/main/index.json`（可在设置里加多个来源，直连不套镜像）。

**仓库现在只维护一个 `index.json`**（外加 `schema/index.schema.json`、`scripts/validate_index.py` 与 `.github/workflows/validate-index.yml`）。旧文档写的 `packages/`、`sources/`、`icons/` 目录已经不在了，别再往那个仓库塞源码或 zip；源码和 zip 都留在作者自己的仓库（zip 挂在 GitHub Release 资产上）。

`index.json`：≤ 2 MiB，`schema_version` 固定 `1`，条目 ≤ 5000，`id` 全表唯一。

| 字段 | 约束 |
|---|---|
| `id` | 必填；`^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$`，≤ 96；**只收小写 ASCII**；第一段 = `author`，且不能是官方保留的 `aiverse` |
| `name` / `description` | 必填；字符串或语言映射（1–16 键），≤ 120 / 2000；与包内 `plugin.json` 的同语言文本必须一致 |
| `author` | 必填；`^[a-z][a-z0-9-]*$`，≤ 48；必须等于 `id` 第一段、包内 `publisher` |
| `repository` | 必填；`https://github.com/<owner>/<repo>`；必须等于包内 `plugin.json` 的 `repository` |
| `version` | 可选（建议写）；严格 SemVer，不带 `v`；必须等于包内 `version` |
| `min_plugin_api_version` | 可选；严格 SemVer；按包内 `engines.pluginApi` 的下界填 |
| `logo` / `homepage` / `package_url` | 可选；必须 https；`package_url` 直链条目同样要 `repository` 与包内一致 |
| `license` | 可选；1–128 字符 |
| `tags` | 可选；1–4 个且不重复，取值 `provider` / `tool` / `skill` / `agent` / `mcp` / `ui` / `integration` / `editor` / `other` |

顶层与条目都 `additionalProperties: false`，多写字段直接校验失败。

下载与安装：App 按条目 `id` + `version` 到源码仓库的 Release 里找资产 `{id}_{version}.zip`（`package_url` 存在则直接下该直链）。下载 zip ≤ 16 MiB；安装前校验清单 `publisher` = `author`、清单 `repository` = 条目 `repository`，不一致拒绝安装。

## 七、提交到商店

现在只有一条路：**向 `yhdmgf/aiverseRules` 提只改 `index.json` 的 PR**。旧文档里的 `api.aivapp.cn/upload` 上传接口、`sources/` / `packages/` / `icons/` 目录结构都已不存在。

1. Fork `yhdmgf/aiverseRules`，把 fork 的 `main` 同步到上游。
2. 在 fork 建分支（如 `plugin/<id>-<version>`），只编辑 `index.json`：新增条目追加到 `plugins` 末尾，更新条目原位替换。
3. **一个 PR 只能新增、更新或删除一个插件**——`validate_index.py` 的 `changed_plugins` 会数出涉及几个插件，> 1 直接报错「请拆分 PR」。
4. 向 `main` 开 PR。CI `Validate plugin index` 会校验 schema、PR 作者必须是源码仓库的个人所有者、Release 资产 `{id}_{version}.zip` 存在（≤ 16 MiB）、zip 根有 `plugin.json` 且 `id` / `version` / `publisher` / `repository` / 本地化 `name`、`description` 与索引一致。
5. 校验失败时按 annotations 修：**报错信息带自己插件 id 前缀的才是要处理的**；上游原本就有的、别的插件的报错不归这次 PR 管，可以忽略。

完整流程、令牌来源与自动化脚本见 [publish.md](publish.md)。

## 八、插件日志与调试

宿主默认记录每个插件与 App 的每次交互，插件无需主动上报即可看到：

- 进程启动与退出、`stderr` 输出、工具 / Hook / 槽位动作的调用与耗时、页面与浮层对宿主能力的调用及错误码、页面脚本 `console.error` / `console.warn`、主框架加载失败。
- 所有插件相关日志 tag 都是 `plugin:<pluginId>`。**按插件查看**：设置 → 插件 → 打开插件详情 → 右上角日志按钮，直接进入日志页并只显示该插件记录，顶部胶囊可清除筛选；也可在设置 → 日志搜索插件 ID，或点击任意行 tag 只看该 tag。
- 自己写日志：运行时 SDK `log(message)`、页面 `aicode.log.write`、handler 返回 `logs`（≤ 50 行、单行 ≤ 500 字符）都写入同一个 `plugin:<pluginId>` tag。
- 页面按钮点了没反应：先看该插件日志中有无 `console error`（脚本报错）、`页面 xxx 失败: METHOD_UNKNOWN` / `PARAM_INVALID`（宿主能力调用被拒绝）或 `页面主框架加载失败`，再核对清单是否缺少对应 `handler`。

开发者侧载开启时还提供本地调试桥：在容器终端用 `node ~/.aiverse/lib/plugin-dev/dev-cli.mjs`（在插件项目目录内运行，或加 `--project <目录名|插件ID>`）调用 `status` / `invoke` / `logs` / `reload` / `page open|eval|snapshot|close` / `test`；`invoke` 支持 `--method`（`tool` / `hook` / `ui` / `dashboard` / `backend` / `workflow` / `sessions` 别名）、`--args` / `--args-file`、`--timeout` 与 `--host-mocks <file>`（仅在本次调用期间覆盖插件进程的 `host.*` 方法），`test` 按 fixture 执行 handler 调用与页面 eval 断言。发现文件 `~/.aiverse/run/plugin-dev-bridge.json` 中的端口和 token 由 CLI 自动读取；详见 [dev-debug.md](dev-debug.md)。

## 九、排错对照

| 现象 | 原因 | 处理 |
|---|---|---|
| 插件页没有「开发中」标签，或 `~/.aiverse/plugin-dev` 不存在 | 「开发者侧载」未开启；宿主不会自动建目录 | 设置 → 插件 → 右上角 ⚙ → 打开「开发者侧载」，再 `mkdir -p ~/.aiverse/plugin-dev/<目录名>` |
| `FIELD_INVALID: contributes.xxx` / `UNSUPPORTED_CONTRIBUTION` | 贡献键拼错或旧宿主不认识；`themes`、`sessions`、`executionBackends`、`workflows` 都是 1.1.0 才有的贡献 | 对照 manifest 的 25 个键；新贡献把 `engines.pluginApi` 提到 `^1.1.0`；主题包只能有 `themes`（1–8 项） |
| `FIELD_INVALID: hooks[i].event` | 事件名拼错或不在当前清单事件全集内 | 对照 hooks 的 35 个事件表 |
| `hook.mode` 不匹配 | transform 事件写成 observe / review（含 `chat.message.display` 必须是 transform） | 按事件表改 `mode` |
| `chat.message.display` 不生效 | 未在插件详情打开「聊天展示授权」，或插件升级/重装后授权代次不匹配 | 到插件详情重新打开开关；确认返回的是 `{replacements:[...]}` 且 token 使用本插件命名空间的 `{{AICODE_REDACT:<pluginId>:<id>}}` |
| 主题包安装提示 `CONTENT_INVALID` | 主题 JSON 字段/颜色/亮度不合法，或引用的图标/背景资产缺失、超限，或清单混入其它贡献 | 对照 [themes.md](themes.md) 检查 `schemaVersion`、`#RRGGBB`、亮度、尺寸与资产路径；去掉 `runtime` / `configPage` / 其它贡献 |
| 安装被拒：`FILE_MISSING` | 清单引用的页面 / schema / 入口不在包里 | 补进 zip，注意大小写 |
| 页面白屏 | assets 用了绝对路径 `/assets/...`，或 CSP 拦了远程脚本 | Vite `base: "./"`；脚本内联或放包内 |
| 页面桥 undefined | 没引 `aicode.js`，或不在宿主里打开 | 引 `/__aicode/aicode.js` 并做降级 |
| `METHOD_NOT_FOUND` | 调了不存在的方法（如 `host.fs.readText`） | 对照 host-api 的 113 个方法 |
| 打开文件 / 文件选择报 `NO_ACTIVITY` / `INSTALL_PERMISSION_REQUIRED` | App 不在前台，或没有可处理该文件的 App；APK 缺少「安装未知应用」权限 | 切到前台；为 APK 开启安装权限后重试；MIME 自行传给 `openFile` |
| 文件选择报 `FILE_PICKER_BUSY` / `FILE_PICKER_TIMEOUT` | 已有待处理选择请求，或 120 秒未选择 | 等前一个选择结束再试 |
| `CHANNEL_UNAVAILABLE` | 当前不是远程 SSH 模式，却显式传了 `channel: "remote"` | 先在 App 切到远程模式，或省略 `channel` / 改用 `follow` / `local` |
| `METHOD_UNKNOWN` | 用了旧 SDK 或不支持的方法名；当前 SDK 已放行 7 种方法 | 升级 SDK / 手写分发；确认调用的是 `tool.invoke` / `hook.invoke` / `ui.invoke` / `dashboard.invoke` / `backend.invoke` / `workflow.invoke` / `sessions.invoke` |
| 工具调用超时 | 单次工具 120 秒 | 拆分或改异步任务 |
| 插件被熔断 | 连续 3 次 hook 失败 | 修 handler；等 60 秒自动恢复 |
| 授权后被拒 | `permissions` 声明与实际调用不符 | 清单补对应权限并重装 |
| `plugin.installed` 收不到 | 该事件只发给插件自身 | 正常现象 |
| 商店条目不可安装 | 清单 `publisher` ≠ 索引 `author`，或清单 `repository` ≠ 索引 `repository` | 改条目重提（`plugin_release.ts` 会按清单生成） |

## 十、发布检查清单

- [ ] `plugin_release --check` 通过（清单校验 + 索引预检）
- [ ] 版本号已递增，`pluginApi` 范围仍覆盖目标宿主
- [ ] 权限声明与实际调用一致，没有多余权限
- [ ] 无明文密钥；`secrets` 用 `host.secrets.*`
- [ ] 页面在浅色 / 深色主题下都可读，触控目标 ≥ 44
- [ ] zip 根部是 `plugin.json`，体积、文件数、路径合规
- [ ] 在真机完成一次「安装 → 启用 → 使用 → 停用 → 卸载」全流程
- [ ] 商店条目 `author`、`repository`、`version` 与包内清单一致；一个 PR 只涉及这一个插件
- [ ] `plugin_release.ts --check` 通过（含 id 不以保留作者 `aiverse` 开头）
