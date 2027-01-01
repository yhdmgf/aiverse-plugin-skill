# 主题包插件（contributes.themes）

插件可以把配色包作为「主题包」贡献出来：宿主从清单加载 JSON 规格，校验主题 JSON 与资产文件，在设置里提供按槽位选择；选择结果落入宿主统一的 `ThemePackSelection` 存储。

## 清单声明

```json
{
  "contributes": {
    "themes": [
      { "id": "midnight", "file": "themes/midnight.json" }
    ]
  }
}
```

- `themes` 是引用型数组，**1–8 项**；每项只允许 `id`（正则同其他局部 id，`^[A-Za-z][A-Za-z0-9_-]{0,63}$`、数组内唯一）与 `file`（包内安全相对路径、必须以 `.json` 结尾）；未知字段报 `UNSUPPORTED_FIELD`，重复 id 报 `DUPLICATE_ID`。
- 声明非空 `themes` 时清单必须是**纯主题插件**：`themes` 不需要 `runtime`，但不能同时声明 `runtime`、顶层 `configPage`、`contributes.configPage` 或任何其它 `contributes` 贡献（`skills`、`agents`、`languages`、`completions`、`languageServers`、`workspaceTools`、`uiEntries`、`tools`、`hooks`、`mcp`、`executionBackends`、`workflows`、`sessions`、`sessionSources`、`shizuku`、`overlay`、`backup`、`modelAccess`、`providers`、`modes`、`styleTokens`），否则分别报 `FIELD_INVALID` / `UNSUPPORTED_CONTRIBUTION`；空数组也报 `FIELD_INVALID`。插件 ID 在宿主侧拼为 `<pluginId>:<localId>`。
- 主题是 `pluginApi 1.1.0` 才有的贡献；旧宿主会当成未知字段拒绝，建议写 `"engines": { "pluginApi": "^1.1.0" }`。
- 加载时每个主题文件 ≤ **128 KiB**，解析失败、资产缺失或校验失败都会让安装/ reload 报 `CONTENT_INVALID`。

## 主题 JSON 规格（schemaVersion 1）

顶层只允许：`schemaVersion`、`name`、`app`、`icons`、`glyphs`、`iconColors`、`terminal`、`editor`、`background`（未知字段按 kotlinx 默认严格解析会失败）。

```json
{
  "schemaVersion": 1,
  "name": "Midnight",
  "app": {
    "light": { "primary": "#6750A4", "secondary": "#625B71", "tertiary": "#7D5260", "background": "#FFFBFE", "surface": "#FFFBFE", "surfaceVariant": "#E7E0EC", "onSurface": "#1C1B1F", "onSurfaceVariant": "#49454F", "outline": "#79747E", "outlineVariant": "#CAC4D0" },
    "dark": { "primary": "#D0BCFF", "secondary": "#CCC2DC", "tertiary": "#EFB8C8", "background": "#1C1B1F", "surface": "#1C1B1F", "surfaceVariant": "#49454F", "onSurface": "#E6E1E5", "onSurfaceVariant": "#CAC4D0", "outline": "#938F99", "outlineVariant": "#49454F" }
  },
  "terminal": {
    "background": "#111318", "foreground": "#E6E1E5", "cursor": "#D0BCFF",
    "ansi": ["#1C1B1F", "#F2B8B5", "#A5D6A7", "#FFE082", "#90CAF9", "#CE93D8", "#80DEEA", "#E6E1E5", "#49454F", "#FF8A80", "#C5E1A5", "#FFF59D", "#BBDEFB", "#E1BEE7", "#B2EBF2", "#FFFFFF"]
  },
  "editor": {
    "light": { "background": "#FFFFFF", "foreground": "#1C1B1F", "comment": "#6E7781", "string": "#0A3069", "keyword": "#CF222E", "number": "#0550AE", "function": "#8250DF", "type": "#953800", "variable": "#1C1B1F", "constant": "#0550AE", "operator": "#1C1B1F", "selection": "#B3D7FF" },
    "dark": { "background": "#1C1B1F", "foreground": "#E6E1E5", "comment": "#8B949E", "string": "#A5D6FF", "keyword": "#FF7B72", "number": "#79C0FF", "function": "#D2A8FF", "type": "#FFA657", "variable": "#E6E1E5", "constant": "#79C0FF", "operator": "#E6E1E5" }
  },
  "icons": {
    "chat.menu": { "file": "assets/chat.png", "lightColor": "#1C1B1F", "darkColor": "#E6E1E5" }
  },
  "glyphs": {
    "search": { "file": "assets/search.png" }
  },
  "iconColors": {
    "light": { "normal": "#1C1B1F", "muted": "#79747E", "selected": "#6750A4" },
    "dark": { "normal": "#E6E1E5", "muted": "#938F99", "selected": "#D0BCFF" }
  },
  "background": { "file": "assets/bg.webp", "opacity": 0.15 }
}
```

字段规则：

| 字段 | 必填 | 规则 |
|---|---|---|
| `schemaVersion` | 是 | 只能为 `1` |
| `name` | 是 | 1–80 字符，不含 ISO 控制字符 |
| `app` | 否 | `{ light, dark }`，各 10 个 `#RRGGBB` 种子色：`primary`、`secondary`、`tertiary`、`background`、`surface`、`surfaceVariant`、`onSurface`、`onSurfaceVariant`、`outline`、`outlineVariant`；`light.background` 亮度必须 ≥ 0.5，`dark.background` 亮度必须 < 0.5 |
| `icons` | 否 | 最多 256 项；key 符合 `^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$`（至少一个点，如 `chat.menu`）且 ≤ 80 字符；每项含 `file?`（.png/.webp ≤ 256 KiB，最大边 ≤ 256 px，必须带透明通道）、`lightColor?`、`darkColor?` 至少一个；颜色必须是 `#RRGGBB` |
| `glyphs` | 否 | 最多 256 项；键为内置图形名（Feather 及 Lucide 补充图形，如 `search`、`trash-2`、`pin`、`octagon-alert`、`wand-sparkles`，大小写、下划线、空格与连字符不敏感；归一化为小写 kebab-case，大写与数字前补 `-`，如 `Trash2` → `trash-2`）或 `*` 兜底，归一化后键长 ≤ 80；每项含 `file?`（.png/.webp ≤ 256 KiB，最大边 ≤ 256 px，必须带透明通道）、`lightColor?`、`darkColor?` 至少一个；颜色必须是 `#RRGGBB`；未知图形名或归一化后重复的键会校验失败 |
| `iconColors` | 否 | `{ light?, dark? }`，每组可选 `normal`、`muted`、`selected` 三个 `#RRGGBB`；两组不能同时为空 |
| `terminal` | 否 | `{ background, foreground, cursor, ansi[16] }`，全部 `#RRGGBB`；`ansi` 必须恰好 16 个 |
| `editor` | 否 | `{ light?, dark? }` 至少一个；每组必填 `background`、`foreground`、`comment`、`string`、`keyword`、`number`、`function`、`type`、`variable`、`constant`、`operator`，可选 `selection`；`light.background` 亮度 ≥ 0.5，`dark.background` 亮度 < 0.5 |
| `background` | 否 | `{ file, opacity? }`；图片 .png/.webp/.jpg/.jpeg ≤ 4 MiB，最大边 ≤ 8192 px 且总像素 ≤ 2400 万；`opacity` 范围 0–0.2，默认 0.15 |

- 以上至少提供一个外观槽位（`app` / `icons` / `glyphs` / `iconColors` / `terminal` / `editor` / `background` 任一有数据），否则报 `CONTAINS_INVALID`（`theme: no appearance data`）。
- `icons` / `glyphs` 中只填 `file` 的图标按图片原色显示；按当前明暗模式取 `lightColor` / `darkColor` 着色，当前模式未配置对应颜色时位图保留原色。
- 图标按以下顺序取值：`icons` 位置键（仅覆盖宿主已接入且列出的位置键）→ `glyphs` 图形名（同一内置图形的所有使用点共享）→ `glyphs["*"]`（未列出的内置图形兜底）→ 带位置键调用时应用 `iconColors` 角色色 → 内置图标。`iconColors` 不会给主题自带的位图着色；未落入上述匹配的内置图标、品牌与警示图标保持内置。
- 所有资产路径：长度 1–200、最多 8 层、不含反斜杠/控制字符、不能有空段/`.`/`..`，且解析后必须仍在主题文件所在插件目录内；文件必须存在且非空。
- 颜色统一 `#RRGGBB`（6 位 hex）。`app` 与 `editor` 的底色亮度检查用于宿主判断明暗主题。
- Lucide 补充图形包括 `pin`、`pin-off`、`sparkles`、`wand-sparkles`、`badge-check`、`atom`、`clipboard-paste`、`lightbulb`、`megaphone`、`octagon-alert`、`construction`；其中 `wand-sparkles` 自 PR #943（1.0.8 后续构建）起可用，更旧宿主会按未知图标拒绝主题包。

## 槽位与选择

槽位枚举 `ThemePackSlot`：`APP`（应用配色）、`ICONS`（图标覆盖/配色）、`TERMINAL`（终端配色）、`EDITOR`（编辑器配色）、`BACKGROUND`（背景图）——注意 `icons`、`glyphs` 与 `iconColors` 合起来供应 `ICONS` 槽位。

- 只有**已启用**插件的主题包会出现在可用列表（按 `spec.name` 排序，包含启用中的开发版主题包，记录 ID 为 `dev-<id>`）；停用、卸载、更新后旧选择的 `revision` 对不上会自动失效。
- 宿主「设置 → 外观 → 个性化 → 主题包」独立页面支持**分槽位独立选择**：同一个插件可以只提供部分槽位；旧版插件详情里的「选择主题包」开关等价于把该主题包提供的全部槽位一起应用。
- 选定后宿主会把主题文件与资产复制到准备目录并记录 `installRevision`（开发版预处理到独立的主题包缓存，不会改动开发目录源码）；运行中生效的终端/编辑器配色与背景图（含不透明度）都来自当前槽位选择和当前插件代次。
- **开发模式主题包**：宿主直接读取 `~/.aiverse/plugin-dev/<目录>` 中的清单、主题 JSON 与资产，完成主题资源预处理后登记开发版；重载或更新时使用新的 `revision` 并清理旧预处理缓存，支持分槽位选择。主题包清单仍必须为纯主题插件。
- 主题包背景图与个人背景图一样受「外观 → 背景图」的「全局显示」开关控制：默认开启，开启时侧边栏与设置页也叠加显示背景水印；关闭后只在聊天页（以及单独开启的设置页背景时）显示。
- SDK 侧没有控制主题包选择的宿主方法，主题由用户在设置中启用和选择。
- 宿主加载主题规格时不做运行时进程调用，因此 `contributes.themes` 不需要 `runtime`；但主题是独占型贡献，不能与需要进程或其它贡献放在同一个清单里，纯主题插件只声明 `contributes.themes`。