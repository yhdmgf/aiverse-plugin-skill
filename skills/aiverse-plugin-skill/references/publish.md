# 发布到商店

插件写完到出现在商店里，中间是一条固定的流水线。`scripts/plugin_release.ts` 把它做成了可重跑的命令；本文说明每一步在做什么、依赖什么账号与令牌、失败时怎么改。

```text
本地门禁(lint + 索引条目预检)
   → 取令牌(密钥与凭证 / --token)
   → 选源码仓库(复用名字含 plugins 的仓库，或新建 <publisher>-plugins)
   → 推源码到 <id>/ 目录 + 补齐「发版两件套」(工作流 + 打包脚本)
   → 打 tag {id}/{version} → GitHub Actions 打包并创建 Release 资产 {id}_{version}.zip
   → Fork yhdmgf/aiverseRules，只改 index.json，开单插件 PR
   → 轮询 PR 的 check-runs：本插件相关报错就重改，无关/原有报错忽略
```

## 一、令牌：一个就够

- 只需要**一个** GitHub 令牌，权限覆盖「建仓库 + 推送源码（含 workflow 文件）+ 建 tag / Release + fork 公共仓库并开 PR + 读 check-runs」。
- **classic PAT**：勾 `repo` 与 `workflow`（`workflow` 是推送 `.github/workflows/*` 必需的，少了会 404/403）。
  **fine-grained token**：Administration: read/write（创建仓库）、Contents: read/write、Workflows: read/write、Pull requests: read/write、Checks: read；对公共仓库 fork / 开 PR 的覆盖有限，优先 classic。
- **存在哪里**：App「设置 → 密钥与凭证」添加 `github.com` 的凭据；宿主把凭据写到 `filesDir/aiverse/git-credentials`，容器里看就是 `~/.aiverse/git-credentials`。每行一条 `https://user:token@host`，落盘时做了 Base64 + 整体反转的混淆（不是加密）。
- **脚本取令牌的顺序**：`--token` → 环境变量 `GITHUB_TOKEN` / `GH_TOKEN` → 解析 `~/.aiverse/git-credentials` 里的 `github.com` 条目 → 都没有时提示用户粘贴令牌（交互终端）；非交互返回 `TOKEN_MISSING`，提示去「密钥与凭证」添加或运行时传 `--token`。
- 脚本不会打印令牌；但 `git-credentials` 只是混淆，别把该文件提交进仓库或贴进日志。

## 二、选源码仓库

1. 用令牌 `GET /user` 拿到登录名，再列该账号自己的仓库（`/user/repos`）。
2. 筛出**名字含 `plugins`**（不分大小写）、不是 fork、未归档的仓库作为候选。
3. 有候选 → **让用户选**：复用哪一个，或者新建；无候选 → 直接新建 `<publisher>-plugins`（public）。
4. 仓库结构对齐 `yhdmgf/aiverse-plugins`：根目录下每个插件一个 `<id>/` 目录（`plugin.json`、`dist/`、`pages/`、`schemas/`、`skills/`…），根目录另外放「发版两件套」：

| 路径 | 作用 |
|---|---|
| `.github/workflows/release-plugin.yml` | 工作流：push tag `*/*` 或手动触发；解析插件目录与 id/version；校验 tag 版本 == `plugin.json` 的 `version`；`python3 scripts/package_plugin.py <dir>`；上传 artifact；`softprops/action-gh-release@v2` 挂上 `.artifacts/{id}_{version}.zip`。需要 `permissions: contents: write` |
| `scripts/package_plugin.py` | 打包脚本：把插件目录打成 `.artifacts/{id}_{version}.zip`，zip 根直接是 `plugin.json`；跳过 `node_modules`、`.git`、`.github`、`__pycache__`、`.artifacts`、`.cache` 与 `.DS_Store`、lock 文件、`README.md` |
| `.gitignore` | 忽略 `.artifacts/`、`__pycache__/`、`*.pyc` |

脚本只**补缺**：仓库里已经有的同名文件（主人可能改过）不会被覆盖；插件源码按内容比对，有变化才提交。

## 三、发版：tag 触发工作流

- 把插件目录推到仓库的 `<id>/` 下（Git Data API 一次提交多个文件；空仓库会建初始提交和 `main`）。
- 打 tag `{id}/{version}` 并推送（如 `alice.echo/1.0.0`）→ 触发 `Release plugin` 工作流 → 生成 Release，资产名 `{id}_{version}.zip`。
- 校验条件：**tag 的版本段必须等于 `plugin.json` 的 `version`**，不等工作流直接失败；资产必须是正式 Release（非 draft），名称为 `{id}_{version}.zip`，大小 ≤ 16 MiB（商店校验会下载它）。
- 脚本的完成判断：`GET /releases/tags/{tag}` 非 draft 且资产列表里有 `{id}_{version}.zip`；超时给出 Actions 链接。
- 已存在同名资产时跳过打 tag；改了代码要重新发布，必须先把 `plugin.json` 的 `version` 往上加。

## 四、索引 PR：只改 `index.json`

**先纠正旧文档**：`yhdmgf/aiverseRules` 现在只维护 `index.json`（加 `schema/`、`scripts/validate_index.py`、`.github/workflows/validate-index.yml`）。旧的 `packages/`、`sources/`、`icons/` 目录和 `api.aivapp.cn/upload` 上传接口都已不存在——源码和 zip 留在作者自己的仓库，zip 挂在 GitHub Release 上。

### 条目怎么来

`plugin_release.ts` 从包内 `plugin.json` 生成，不手写：

| 索引字段 | 来源 / 约束 |
|---|---|
| `id` | 清单 `id`；`^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$`，≤ 96，**只收小写 ASCII** |
| `name` / `description` | 清单原文（字符串或语言映射，1–16 键），≤ 120 / 2000，必须与包内同语言文本一致 |
| `author` | 清单 `publisher`；`^[a-z][a-z0-9-]*$`，≤ 48；等于 `id` 第一段 |
| `repository` | `https://github.com/<owner>/<repo>`，与包内清单一致 |
| `version` | 清单 `version`，严格 SemVer |
| `min_plugin_api_version` | 由 `engines.pluginApi` 范围推出的下界（`^1.1.0` → `1.1.0`），可 `--min-api` 覆盖 |
| `license` | 清单 `license`（有则写，≤ 128） |
| `tags` | 可选，最多 4 个不重复：`provider` / `tool` / `skill` / `agent` / `mcp` / `ui` / `integration` / `editor` / `other`；App 端把未知标签（包括 `editor`）归一为 `other` |
| `logo` / `homepage` | 可选 https URL（`--logo` / `--homepage`） |

**id 规则要特别注意**：

- 清单解析器允许 `id` 带大写 / Unicode，但**商店索引 schema 只收小写 ASCII**（`^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$`）。写清单时就用小写。
- **`aiverse` 是官方保留作者名**：`id` 第一段、`publisher` 都不能是 `aiverse`（官方插件在 `yhdmgf/aiverse-plugins` 维护）。用你自己的 GitHub 账号名（小写）作为第一段。`plugin_release.ts` 会直接报 `INDEX_AUTHOR_RESERVED`。

### PR 的硬规矩

- **一个 PR 最多只能新增、更新或删除一个插件**（合计 ≤ 1）。`validate_index.py` 的 `changed_plugins` 会数变化条目，> 1 报「请拆分 PR」。不同插件用不同分支、不同 PR。
- 新增条目**必须追加到 `plugins` 数组末尾**；更新是同 `id` 原位替换；删除是整条移除。
- **PR 作者必须是源码仓库的个人所有者**（`owner.type == User` 且 `owner.id == PR 作者`）；删除插件或更换仓库地址时同样由原仓库所有者操作；仓库改过名要在本 PR 里把 `repository` 改成新地址。
- 顶层与条目都 `additionalProperties: false`。

### 脚本怎么做 PR

1. Fork `yhdmgf/aiverseRules`（没有就建并等它就绪），把 fork 的 `main` 同步到上游。
2. 读 fork 的 `index.json`，规划变更（新增追加 / 更新原位）。
3. 建或重置分支 `plugin/{id}-{version}`；只提交 `index.json` 一个文件的修改。
4. 已有同 head 的 open PR 就 `PATCH` 标题与正文（重跑时更新同一个 PR）；否则开新 PR（标题 `feat(plugin): 新增 <id> <version>` / `chore(plugin): 更新 <id> 到 <version>`）。

## 五、远程校验与「继续重新改」

PR 打开 / 同步 / 编辑都会触发 `.github/workflows/validate-index.yml` → `python3 scripts/validate_index.py --index <PR 试合并结果> --base-index index.json --pr-author-id <PR 作者ID>`。

它查什么：

- schema 与唯一性、是否只动一个插件、新增是否在末尾；
- PR 作者是否为源码仓库个人所有者、仓库是否迁移更名；
- 源码仓库是否存在 Release 资产 `{id}_{version}.zip`（≤ 16 MiB）；
- 下载资产、读 zip 根 `plugin.json`：`id` / `version` / `publisher` / `repository` 与索引逐项相等；`name` / `description` 每种语言文本与索引一致（索引未覆盖包内语言只是 warning）。

脚本轮询 PR 头提交的 check-runs，全部完成后看结论：

- 失败时读 `annotations`：消息里带**本次插件 id** 前缀的（`alice.echo: …`）、或「无法获取…试合并」都算**相关报错** → 退出码 1，告诉你要改什么；
- 其它插件的、上游原本就有的报错算**无关** → 忽略，只记一条 warning，不阻断；
- warning 级注解（如索引未覆盖包内语言）不阻断。

**重改流程**：按报错改 `plugin.json` / 版本 / 重新发版（新版本要等新资产）→ **重跑同一条命令**。脚本会重新同步 fork、重置 `plugin/{id}-{version}` 分支、重写 `index.json`、更新同一个 PR，然后重新等校验。

## 六、命令速查

```bash
# 只做本地发布门禁（不联网）：lint + 索引条目草稿
node scripts/plugin_release.ts ./my-plugin --check

# 全流程：复用/选择源码仓库 → 推源码 → 发 Release → 提 PR → 等 CI
node scripts/plugin_release.ts ./my-plugin --repo alice/alice-plugins --tags tool

# 没有候选仓库时自动新建 <publisher>-plugins
node scripts/plugin_release.ts ./my-plugin --yes

# 强制新建指定名字的仓库
node scripts/plugin_release.ts ./my-plugin --new-repo my-plugins

# 非交互环境显式给令牌
node scripts/plugin_release.ts ./my-plugin --token ghp_xxx --yes

# 只重提 PR（源码和 Release 都已就绪）
node scripts/plugin_release.ts ./my-plugin --skip-source --skip-release --yes
```

| 选项 | 说明 |
|---|---|
| `--check` / `--dry-run` | 只打印计划，不发修改请求 |
| `--repo <owner/repo>` | 指定源码仓库 |
| `--new-repo [name]` | 新建源码仓库 |
| `--yes` | 非交互：有候选就选它（优先 `<publisher>-plugins`），没有就新建 |
| `--token` / `--credentials` | 令牌或 `git-credentials` 路径 |
| `--tags a,b` / `--logo` / `--homepage` / `--min-api` | 索引可选字段 |
| `--skip-source` / `--skip-release` / `--skip-pr` / `--skip-watch` | 跳过对应阶段 |
| `--timeout` / `--ci-timeout` / `--interval` / `--ci-interval` | 等待与轮询参数（默认 240s / 300s / 5s / 10s） |
| `--pr-repo <owner/repo>` | 覆盖索引仓库（默认 `yhdmgf/aiverseRules`） |
| `--json` | 机器可读报告（日志走 stderr） |

## 七、排错

| 报告 | 原因 | 处理 |
|---|---|---|
| `TOKEN_MISSING` | 没传令牌，`~/.aiverse/git-credentials` 也没有 github.com 条目 | App「设置 → 密钥与凭证」添加 github.com 令牌，或 `--token` |
| `GITHUB_AUTH` 401 | 令牌过期 / 无效 | 重新在「密钥与凭证」里更新 |
| `REPO_EXISTS` | `--new-repo` 的名字已存在 | 改用 `--repo owner/name` 复用 |
| `SOURCE_PUSH_FAILED` 且提到 workflow | 令牌缺 `workflow` 权限 | classic PAT 勾 `workflow`，fine-grained 勾 Workflows: write |
| `RELEASE_TIMEOUT` | 工作流没产出资产 | 看仓库 Actions：tag 版本是否等于 `plugin.json` version、仓库里是否有 `.github/workflows/release-plugin.yml`、工作流是否有 `contents: write` |
| `ASSET_MISSING` | Release 里找不到 `{id}_{version}.zip` | 先完成发版，或检查资产名（必须是 `{id}_{version}.zip`，不带 `v`） |
| `INDEX_ID_INVALID` | 清单 `id` 带大写 / Unicode | 改成小写 ASCII 的 `作者.插件名` |
| `INDEX_AUTHOR_RESERVED` | 作者名用了官方保留的 `aiverse` | 把 `publisher` 与 `id` 第一段改成自己的 GitHub 账号名 |
| `CI_FAILED` | PR 校验报了与本插件相关的错 | 按 annotations 修，重跑命令更新同一个 PR |
| `CI_UNRELATED_FAILURE`（警告） | 失败来自其它插件或上游原有问题 | 不用管 |
| `CI_TIMEOUT` | 校验还没跑完 | 稍后重跑同一命令继续等（会复用同一分支与 PR） |