#!/usr/bin/env node
/**
 * AiVerse 插件发布器（Skill 唯一内置工具）：清单/包校验 → 商店索引预检 → 源码仓库 → GitHub Actions 发 Release 资产 → 向商店索引仓库提 PR → 跟踪 CI。
 *
 * 清单校验已并入本文件：`--check` 会先跑完整的清单校验
 * （逐条对齐宿主清单解析与内容校验规则），再按商店索引
 * schema 预检条目，全部通过才进入联网的发布步骤。
 *
 * 流程（对齐 yhdmgf/aiverse-plugins 与 yhdmgf/aiverserules 当前实现）：
 *   1. 本地发布门禁：清单/包全量校验 + 商店索引条目预检（id 必须小写、author = publisher = id 首段、不能以 aiverse 开头…）
 *   2. 取令牌：--token / GITHUB_TOKEN / 容器内 ~/.aiverse/git-credentials 的 github.com 条目；都没有再提示用户粘贴
 *   3. 选源码仓库：列出账号下名字含 plugins 的仓库让用户选，或新建 <publisher>-plugins
 *   4. 把插件源码推到仓库的 <id>/ 目录，并补齐 .github/workflows/release-plugin.yml 与 scripts/package_plugin.py
 *   5. 打 tag <id>/<version>，由工作流打包并创建 Release，资产名 {id}_{version}.zip
 *   6. Fork yhdmgf/aiverserules，只改 index.json（新增追加到末尾 / 更新原位替换），每个 PR 只涉及一个插件
 *   7. 轮询 PR 的 check-runs：报错涉及本插件就失败退出（改完重跑会更新同一个 PR）；与本次改动无关的原有报错忽略
 *
 * 用法：
 *   node plugin_release.ts <插件目录> [选项]
 *     --check                只做本地发布门禁（清单校验 + 索引预检），打印索引条目草稿，不联网
 *     --official             官方插件：放行保留作者名 aiverse（第三方不要加）
 *     --repo <owner/repo>    指定源码仓库（跳过选择）
 *     --new-repo [name]      新建源码仓库（默认 <publisher>-plugins）
 *     --yes                  非交互：有候选仓库就选它，没有就新建
 *     --token <t>            GitHub 令牌（也可用 GITHUB_TOKEN 或 ~/.aiverse/git-credentials）
 *     --credentials <file>   覆盖 git-credentials 路径
 *     --tags a,b             商店标签（最多 4 个，取值见 INDEX_TAGS）
 *     --logo <url> / --homepage <url> / --min-api <ver>
 *     --skip-source / --skip-release / --skip-pr / --skip-watch
 *     --pr-repo <owner/repo> 覆盖索引仓库（默认 yhdmgf/aiverseRules）
 *     --timeout <秒>         等待 Release 的超时（默认 240）
 *     --ci-timeout <秒>      等待 PR 校验的超时（默认 300）
 *     --interval <秒>        Release 轮询间隔（默认 5）
 *     --ci-interval <秒>     校验轮询间隔（默认 10）
 *     --dry-run              只打印步骤，不发修改请求
 *     --json                 输出 JSON 报告
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/* ------------------------------------------------------------------ *
 * 清单与包校验（内部使用）
 * ------------------------------------------------------------------ */

export type Issue = {
	code: string;
	path: string;
	message: string;
	hint?: string;
};

export type LintOptions = {
	hostApi?: string;
	/** 只校验清单，不读取包内其它文件。 */
	manifestOnly?: boolean;
};

export type NormalizedManifest = Record<string, unknown>;

export type LintResult = {
	ok: boolean;
	manifest?: NormalizedManifest;
	errors: Issue[];
	warnings: Issue[];
	notes: Issue[];
	manifestSha256?: string;
	importLink?: string;
	stats?: {
		files: number;
		bytes: number;
		largest: { path: string; bytes: number } | null;
	};
};

/** 宿主插件 API 版本；`engines.pluginApi` 的范围必须包含它。 */
export const PLUGIN_API_VERSION = "1.1.0";

/** 与宿主安装器、侧载打包器保持一致的包上限。 */
export const PACKAGE_LIMITS = {
	archiveBytes: 64 * 1024 * 1024,
	entries: 2000,
	entryBytes: 32 * 1024 * 1024,
	totalBytes: 128 * 1024 * 1024,
	pathLength: 200,
	pathDepth: 8,
};

/** 清单引用文件的单文件上限（PluginContentLoader）。 */
export const FILE_LIMITS = {
	manifest: 256 * 1024,
	runtime: 2 * 1024 * 1024,
	/** configPage / uiEntries.page / overlay 页面：2 MiB */
	page: 2 * 1024 * 1024,
	/** workspaceTools.pageFile：2 MiB */
	workspaceToolPage: 2 * 1024 * 1024,
	schema: 256 * 1024,
	content: 512 * 1024,
	mcp: 256 * 1024,
	icon: 256 * 1024,
	grammar: 2 * 1024 * 1024,
	/** 编辑器补全词表：256 KiB */
	completion: 256 * 1024,
	theme: 128 * 1024,
	themeIcon: 256 * 1024,
	themeBackground: 4 * 1024 * 1024,
};

const TOP_LEVEL_KEYS = new Set([
	"$schema",
	"manifestVersion",
	"id",
	"name",
	"version",
	"publisher",
	"repository",
	"description",
	"license",
	"engines",
	"runtime",
	"contributes",
	"configPage",
	"styleTokens",
	"icon",
]);

const CONTRIBUTION_KEYS = new Set([
	"skills",
	"agents",
	"workspaceTools",
	"uiEntries",
	"dashboards",
	"modes",
	"tools",
	"hooks",
	"mcp",
	"sessionSources",
	"sessions",
	"executionBackends",
	"workflows",
	"themes",
	"shizuku",
	"ssh",
	"overlay",
	"backup",
	"modelAccess",
	"providers",
	"languages",
	"completions",
	"languageServers",
	"configPage",
	"styleTokens",
]);

const RUNTIME_KEYS = new Set(["type", "entry", "command", "dependencies", "resident"]);
const RUNTIME_DEPENDENCY_KEYS = new Set(["tool", "file"]);
const TOOL_KEYS = new Set(["id", "title", "description", "inputSchema", "handler"]);
const HOOK_KEYS = new Set(["id", "event", "handler", "mode"]);
const UI_ENTRY_KEYS = new Set([
	"id",
	"slot",
	"title",
	"page",
	"handler",
	"confirm",
	"icon",
	"picker",
	"presentation",
	"sheet",
	"when",
]);
const UI_ENTRY_WHEN_KEYS = new Set(["extensions", "filenames"]);
const DASHBOARD_REFRESH_REASONS = new Set(["session", "llm", "done", "manual", "button"]);
const WORKSPACE_TOOL_KEYS = new Set(["id", "title", "description", "icon", "category", "pageFile"]);
const MODE_KEYS = new Set(["id", "name", "description", "icon", "baseMode", "prompt", "toolsAllow", "toolsDeny"]);
const MODE_BASE_MODES = new Set(["build", "plan", "expert"]);
const MAX_MODES = 16;
const MAX_MODE_TOOLS = 64;
const SESSION_SOURCE_KEYS = new Set(["id", "title", "handlers"]);
const SESSIONS_KEYS = new Set(["id", "title", "description", "handlers"]);
const SESSIONS_HANDLER_KEYS = new Set([
	"refresh",
	"readMessages",
	"createSession",
	"deleteSession",
	"renameSession",
	"pinSession",
	"watchMessages",
	"readAttachment",
]);
const SESSION_SOURCE_HANDLER_KEYS = new Set([
	"listSessions",
	"readSession",
	"sendMessage",
	"interruptSession",
	"createSession",
	"refresh",
]);
const PROVIDER_KEYS = new Set(["id", "name", "description", "format", "baseUrl"]);
const OVERLAY_KEYS = new Set(["purpose", "surfaces"]);
const OVERLAY_SURFACE_KEYS = new Set(["id", "page", "width", "height", "draggable", "snap"]);
const LANGUAGE_KEYS = new Set(["id", "name", "scopeName", "grammar", "extensions", "filenames"]);
const COMPLETION_KEYS = new Set(["id", "file", "extensions", "filenames"]);
const LANGUAGE_SERVER_KEYS = new Set([
	"id",
	"name",
	"languageId",
	"extensions",
	"filenames",
	"command",
	"initializationOptions",
	"settings",
	"install",
]);

const STYLE_TOKEN_RANGES: Record<string, [number, number]> = {
	chatInputRadius: [0, 48],
	cardRadius: [0, 48],
	buttonRadius: [0, 48],
	fieldRadius: [0, 48],
	bubbleRadius: [0, 48],
	imageRadius: [0, 48],
	userBubbleOpacity: [10, 100],
	assistantBubbleOpacity: [10, 100],
	chatPanelOpacity: [10, 100],
	topBarOpacity: [10, 100],
	drawerOpacity: [10, 100],
	chatInputMinHeight: [0, 160],
	chatInputShadow: [0, 40],
};

const STYLE_TOKEN_COLORS = new Set([
	"bubbleUserColor",
	"bubbleUserTextColor",
	"topBarColor",
	"topBarTextColor",
	"drawerColor",
	"drawerTextColor",
	"iconColor",
]);

const STYLE_TOKEN_BUBBLE_STYLES = new Set([
	"no_bubble",
	"classic_outline",
	"soft_shadow",
	"minimal_white",
	"dark_mode",
	"comic",
	"fresh_green",
	"heartbeat",
	"original",
]);

const SEMANTIC_COLORS = new Set([
	"primary",
	"onPrimary",
	"secondary",
	"tertiary",
	"surface",
	"surfaceVariant",
	"background",
	"onSurface",
	"onSurfaceVariant",
	"outline",
	"error",
	"success",
	"warning",
	"info",
	"cardSurface",
	"pageBackground",
]);

/** 宿主槽位；与 PluginUiSlots 一一对应。 */
export const UI_SLOTS = [
	"settings.general",
	"settings.ai",
	"settings.environment",
	"settings.permissions",
	"settings.data",
	"settings.help",
	"drawer.footer",
	"chat.header.menu",
	"chat.input.toolbar",
	"chat.welcome",
	"chat.session.menu",
	"files.tree.menu",
	"editor.selection.menu",
	"backup.data",
] as const;

const ACTION_ONLY_SLOTS = new Set(["files.tree.menu", "editor.selection.menu", "chat.input.toolbar"]);
const DATA_ONLY_SLOTS = new Set(["backup.data"]);

/** 宿主支持的 hook 事件；与 PluginHookEvents 一一对应。 */
export const HOOK_EVENTS = [
	"app.started",
	"app.foreground.changed",
	"workspace.changed",
	"chat.session.created",
	"chat.session.selected",
	"chat.session.deleted",
	"chat.session.rewound",
	"chat.model.changed",
	"chat.mode.changed",
	"chat.reasoning_effort.changed",
	"chat.messages.changed",
	"chat.queue.changed",
	"chat.message.edited",
	"chat.messages.deleted",
	"chat.approval.changed",
	"provider.model.added",
	"provider.model.removed",
	"chat.message.display",
	"agent.run.started",
	"agent.run.finished",
	"agent.request.started",
	"agent.request.finished",
	"agent.tool.started",
	"agent.tool.finished",
	"agent.compaction",
	"agent.tool.before",
	"agent.tool.after",
	"agent.http.before",
	"agent.permission.review",
	"plugin.installed",
	"plugin.uninstalled",
	"plugin.enabled",
	"plugin.disabled",
	"backup.export.before",
	"backup.import.finished",
] as const;

const TRANSFORM_EVENTS = new Set(["agent.tool.before", "agent.tool.after", "agent.http.before", "chat.message.display"]);
const REVIEW_EVENTS = new Set(["agent.permission.review"]);
const BACKUP_EVENTS = new Set(["backup.export.before", "backup.import.finished"]);
const THEME_FORBIDDEN_CONTRIBUTIONS = [
	"skills",
	"agents",
	"languages",
	"completions",
	"languageServers",
	"workspaceTools",
	"uiEntries",
	"dashboards",
	"modes",
	"tools",
	"hooks",
	"mcp",
	"executionBackends",
	"workflows",
	"sessions",
	"sessionSources",
	"shizuku",
	"overlay",
	"backup",
	"modelAccess",
	"providers",
	"styleTokens",
];

const PACKAGE_MANAGERS = new Set([
	"npm",
	"pnpm",
	"yarn",
	"bun",
	"pip",
	"pip3",
	"pipx",
	"uv",
	"go",
	"cargo",
	"rustup",
	"gem",
	"composer",
	"dotnet",
	"opam",
	"apk",
	"apt",
	"apt-get",
	"dnf",
	"yum",
	"pacman",
	"zypper",
]);

const PLUGIN_ID = /^[\p{L}][\p{L}\p{N}_-]{0,31}\.[\p{L}][\p{L}\p{N}_-]{0,31}$/u;
const PUBLISHER = /^[a-z][a-z0-9-]{0,31}$/;
const LOCAL_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const HANDLER_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const BUILTIN_ICON = /^[a-z][a-z0-9-]{0,31}$/;
const LANGUAGE_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/;
const SCOPE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,127}$/;
const FILE_EXTENSION = /^[a-z0-9]{1,16}$/;
const FILE_NAME = /^[A-Za-z0-9_.+-]{1,64}$/;
const LSP_PROGRAM = /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}$/;
const HEX_COLOR = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const MAX_NAME = 80;
const MAX_DESCRIPTION = 600;
const MAX_LICENSE = 100;
const MAX_REPOSITORY = 300;
const MAX_LOCALES = 16;
const MAX_IDS_PER_TYPE = 64;
const MAX_DASHBOARDS = 2;
const MAX_LANGUAGES = 16;
const MAX_COMPLETIONS = 16;
const MAX_LANGUAGE_SERVERS = 16;
const MAX_PROVIDERS = 64;
const MAX_EXECUTION_BACKENDS = 32;
const MAX_WORKFLOWS = 32;
const MAX_SESSIONS = 32;
const MAX_OVERLAY_SURFACES = 3;
const MAX_PICKER_OPTIONS = 20;

const SKIPPED_DIRS = new Set([".git", "node_modules", ".venv", "__pycache__", ".idea"]);

/* ------------------------------------------------------------------ *
 * SemVer
 * ------------------------------------------------------------------ */

export type SemVer = { major: number; minor: number; patch: number; prerelease: string[] };

const LINT_SEMVER_RE =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function parseSemVer(value: unknown): SemVer | null {
	if (typeof value !== "string") return null;
	const match = value.trim().match(LINT_SEMVER_RE);
	if (!match) return null;
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		prerelease: match[4] ? match[4].split(".") : [],
	};
}

export function compareSemVer(a: SemVer, b: SemVer): number {
	for (const key of ["major", "minor", "patch"] as const) {
		if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
	}
	if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
	if (a.prerelease.length === 0) return 1;
	if (b.prerelease.length === 0) return -1;
	const length = Math.max(a.prerelease.length, b.prerelease.length);
	for (let i = 0; i < length; i += 1) {
		const left = a.prerelease[i];
		const right = b.prerelease[i];
		if (left === undefined) return -1;
		if (right === undefined) return 1;
		const leftNumber = /^\d+$/.test(left) ? Number(left) : null;
		const rightNumber = /^\d+$/.test(right) ? Number(right) : null;
		if (leftNumber !== null && rightNumber !== null) {
			if (leftNumber !== rightNumber) return leftNumber < rightNumber ? -1 : 1;
		} else if (leftNumber !== null) {
			return -1;
		} else if (rightNumber !== null) {
			return 1;
		} else if (left !== right) {
			return left < right ? -1 : 1;
		}
	}
	return 0;
}

type Comparator = { op: string; version: SemVer };

/** 解析宿主支持的范围写法：`^1.1.0`、`~1.1.0`、`>=1.1.0 <2.0.0`、精确版本。 */
export function parseRange(range: unknown): Comparator[] | null {
	if (typeof range !== "string" || !range.trim()) return null;
	if (/[|*xX]/.test(range) || range.includes(" - ")) return null;
	const tokens = range.trim().split(/\s+/);
	const comparators: Comparator[] = [];
	for (const token of tokens) {
		const match = token.match(/^(>=|<=|>|<|=|\^|~)?(.+)$/);
		if (!match) return null;
		const version = parseSemVer(match[2]);
		if (!version) return null;
		comparators.push({ op: match[1] ?? "=", version });
	}
	return comparators.length > 0 ? comparators : null;
}

export function rangeMatches(range: unknown, version: SemVer): boolean {
	const comparators = parseRange(range);
	if (!comparators) return false;
	return comparators.every(({ op, version: target }) => {
		const order = compareSemVer(version, target);
		switch (op) {
			case ">=":
				return order >= 0;
			case ">":
				return order > 0;
			case "<=":
				return order <= 0;
			case "<":
				return order < 0;
			case "=":
				return order === 0;
			case "~": {
				if (order < 0) return false;
				const upper: SemVer = { major: target.major, minor: target.minor + 1, patch: 0, prerelease: [] };
				return compareSemVer(version, upper) < 0;
			}
			case "^": {
				if (order < 0) return false;
				let upper: SemVer;
				if (target.major > 0) upper = { major: target.major + 1, minor: 0, patch: 0, prerelease: [] };
				else if (target.minor > 0) upper = { major: 0, minor: target.minor + 1, patch: 0, prerelease: [] };
				else upper = { major: 0, minor: 0, patch: target.patch + 1, prerelease: [] };
				return compareSemVer(version, upper) < 0;
			}
			default:
				return false;
		}
	});
}

/* ------------------------------------------------------------------ *
 * 基础工具
 * ------------------------------------------------------------------ */

function lintIsObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasControlChars(text: string, allowNewlines = false): boolean {
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		const isControl = code < 0x20 || code === 0x7f;
		if (isControl && !(allowNewlines && char === "\n")) return true;
	}
	return false;
}

/** 包内相对路径：不允许绝对路径、`.` / `..`、空段、反斜杠与控制字符。 */
export function isSafeRelativePath(value: string): boolean {
	if (!value || value.length > PACKAGE_LIMITS.pathLength) return false;
	if (value.startsWith("/") || value.includes("\\") || hasControlChars(value)) return false;
	const segments = value.split("/");
	if (segments.length > PACKAGE_LIMITS.pathDepth) return false;
	return segments.every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function normalizeLocaleKey(key: string): string {
	return key.trim().toLowerCase().replace(/_/g, "-");
}

function utf8Length(text: string): number {
	return Buffer.byteLength(text, "utf8");
}

/* ------------------------------------------------------------------ *
 * 清单校验
 * ------------------------------------------------------------------ */

type LocalizedResult = { ok: true; value: string | Record<string, string> } | { ok: false };

class Validator {
	errors: Issue[] = [];
	warnings: Issue[] = [];
	notes: Issue[] = [];
	hostApi: SemVer;

	constructor(hostApi: SemVer) {
		this.hostApi = hostApi;
	}

	err(code: string, pathValue: string, message: string, hint?: string): void {
		this.errors.push({ code, path: pathValue, message, hint });
	}

	warn(code: string, pathValue: string, message: string, hint?: string): void {
		this.warnings.push({ code, path: pathValue, message, hint });
	}

	note(code: string, pathValue: string, message: string): void {
		this.notes.push({ code, path: pathValue, message });
	}

	missing(pathValue: string): void {
		this.err("FIELD_MISSING", pathValue, "缺少必填字段");
	}

	invalid(pathValue: string, message = "字段格式不合法"): void {
		this.err("FIELD_INVALID", pathValue, message);
	}

	unsupported(pathValue: string, message = "宿主不支持的字段，安装会被拒绝"): void {
		this.err("UNSUPPORTED_FIELD", pathValue, message);
	}

	rejectUnknownKeys(obj: Record<string, unknown>, allowed: Set<string>, base: string): void {
		for (const key of Object.keys(obj)) {
			if (!allowed.has(key)) this.unsupported(base ? `${base}.${key}` : key);
		}
	}

	readLocalized(
		value: unknown,
		pathValue: string,
		maxLength: number,
		allowNewlines = false,
	): LocalizedResult {
		if (typeof value === "string") {
			const text = value.trim();
			if (!text || text.length > maxLength || hasControlChars(text, allowNewlines)) {
				this.invalid(pathValue, `本地化文本需为 1–${maxLength} 个字符且不含控制字符`);
				return { ok: false };
			}
			return { ok: true, value: text };
		}
		if (!lintIsObject(value)) {
			this.invalid(pathValue, "本地化文本必须是字符串或语言对象");
			return { ok: false };
		}
		const entries = Object.entries(value);
		if (entries.length === 0 || entries.length > MAX_LOCALES) {
			this.invalid(pathValue, `语言对象需 1–${MAX_LOCALES} 个键`);
			return { ok: false };
		}
		const result: Record<string, string> = {};
		let ok = true;
		for (const [tag, raw] of entries) {
			const key = normalizeLocaleKey(tag);
			const text = typeof raw === "string" ? raw.trim() : "";
			const tagOk = key === "default" || LANGUAGE_TAG.test(key);
			if (!tagOk || !text || text.length > maxLength || hasControlChars(text, allowNewlines)) {
				this.invalid(`${pathValue}.${tag}`);
				ok = false;
				continue;
			}
			if (result[key] !== undefined) {
				this.invalid(`${pathValue}.${tag}`, "归一化后语言标签重复");
				ok = false;
				continue;
			}
			result[key] = text;
		}
		return ok ? { ok: true, value: result } : { ok: false };
	}

	/** 与解析器一致：返回规范化后的清单，并记录全部错误。 */
	read(raw: unknown): NormalizedManifest | null {
		if (!lintIsObject(raw)) {
			this.err("MANIFEST_NOT_JSON", "", "plugin.json 的根必须是 JSON 对象");
			return null;
		}
		this.rejectUnknownKeys(raw, TOP_LEVEL_KEYS, "");

		if (!("manifestVersion" in raw)) this.missing("manifestVersion");
		else if (raw.manifestVersion !== 1) {
			if (typeof raw.manifestVersion !== "number") this.invalid("manifestVersion", "必须是整数 1");
			else this.err("UNSUPPORTED_MANIFEST_VERSION", "manifestVersion", `不支持的清单版本：${raw.manifestVersion}`);
		}

		const id = this.readId(raw);
		const name = this.readRequiredLocalized(raw, "name", MAX_NAME);
		const version = this.readVersion(raw);
		const publisher = this.readPublisher(raw, id);
		const repository = this.readRepository(raw);
		const description = this.readRequiredLocalized(raw, "description", MAX_DESCRIPTION, true);
		const license = this.readText(raw, "license", MAX_LICENSE);
		const icon = this.readIcon(raw);
		const engines = this.readEngines(raw);
		const runtime = this.readRuntime(raw);
		const contributes = this.readContributes(raw, runtime);
		const configPage = this.readHtmlPath(raw.configPage, "configPage");
		const styleTokens = this.readStyleTokens(raw.styleTokens, "styleTokens");

		const manifest: NormalizedManifest = {
			manifestVersion: 1,
			id: id ?? "",
			name: name ?? "",
			version: version ?? "",
			publisher: publisher ?? "",
			repository: repository ?? "",
			description: description ?? "",
			license: license ?? "",
			...(icon ? { icon } : {}),
			engines: { pluginApi: engines ?? "" },
			...(runtime ? { runtime } : {}),
			contributes: contributes ?? {},
		};
		if (configPage) manifest.configPage = configPage;
		if (styleTokens) manifest.styleTokens = styleTokens;
		if (typeof raw.$schema === "string") manifest.$schema = raw.$schema;

		if (this.errors.length > 0) return null;
		return manifest;
	}

	readId(raw: Record<string, unknown>): string | null {
		const value = raw.id;
		if (value === undefined) {
			this.missing("id");
			return null;
		}
		if (typeof value !== "string" || !PLUGIN_ID.test(value)) {
			this.invalid("id", "格式为 `发布者.插件名`，两段各不超过 32 字符");
			return null;
		}
		if (value.startsWith("dev-")) {
			this.invalid("id", "不能以 `dev-` 开头；开发模式由宿主在记录 ID 前自动加前缀");
			return null;
		}
		return value;
	}

	readPublisher(raw: Record<string, unknown>, id: string | null): string | null {
		const value = raw.publisher;
		if (value === undefined) {
			this.missing("publisher");
			return null;
		}
		if (typeof value !== "string" || !PUBLISHER.test(value)) {
			this.invalid("publisher", "只允许小写字母、数字与连字符");
			return null;
		}
		if (id && id.split(".")[0] !== value) {
			this.invalid("publisher", "publisher 必须等于 id 的第一段");
			return null;
		}
		return value;
	}

	readVersion(raw: Record<string, unknown>): string | null {
		const value = raw.version;
		if (value === undefined) {
			this.missing("version");
			return null;
		}
		if (!parseSemVer(value)) {
			this.invalid("version", "必须是严格的语义化版本，例如 1.0.0 / 1.1.0-beta.1");
			return null;
		}
		return String(value).trim();
	}

	readText(raw: Record<string, unknown>, key: string, maxLength: number): string | null {
		const value = raw[key];
		if (value === undefined) {
			this.missing(key);
			return null;
		}
		if (typeof value !== "string") {
			this.invalid(key);
			return null;
		}
		const text = value.trim();
		if (!text || text.length > maxLength || hasControlChars(text)) {
			this.invalid(key, `需为 1–${maxLength} 个字符且不含控制字符`);
			return null;
		}
		return text;
	}

	readRequiredLocalized(
		raw: Record<string, unknown>,
		key: string,
		maxLength: number,
		allowNewlines = false,
	): string | Record<string, string> | null {
		const value = raw[key];
		if (value === undefined) {
			this.missing(key);
			return null;
		}
		const result = this.readLocalized(value, key, maxLength, allowNewlines);
		return result.ok ? result.value : null;
	}

	readRepository(raw: Record<string, unknown>): string | null {
		const value = raw.repository;
		if (value === undefined) {
			this.missing("repository");
			return null;
		}
		if (typeof value !== "string") {
			this.invalid("repository");
			return null;
		}
		const text = value.trim();
		if (!text || text.length > MAX_REPOSITORY) {
			this.invalid("repository", `需为 1–${MAX_REPOSITORY} 个字符`);
			return null;
		}
		let url: URL;
		try {
			url = new URL(text);
		} catch {
			this.invalid("repository", "必须是合法的 https 地址");
			return null;
		}
		const valid =
			url.protocol === "https:" &&
			Boolean(url.hostname) &&
			url.username === "" &&
			url.password === "" &&
			url.search === "" &&
			url.hash === "" &&
			url.pathname.replace(/^\/+|\/+$/g, "") !== "" &&
			!hasControlChars(text);
		if (!valid) {
			this.invalid("repository", "必须是 https、含主机与非空路径，不能带账号、查询参数或锚点");
			return null;
		}
		return text;
	}

	readIcon(raw: Record<string, unknown>): string | undefined {
		const value = raw.icon;
		if (value === undefined) return undefined;
		const text = typeof value === "string" ? value.trim() : "";
		if (!text) {
			this.invalid("icon", "图标不能为空");
			return undefined;
		}
		const lower = text.toLowerCase();
		if (lower.endsWith(".png") || lower.endsWith(".webp")) {
			if (!isSafeRelativePath(text)) {
				this.invalid("icon", "包内图标的相对路径不安全");
				return undefined;
			}
			return text;
		}
		if (lower.endsWith(".svg") || lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
			this.invalid("icon", "清单图标只接受 .png / .webp，SVG 与 JPEG 会被拒绝");
			return undefined;
		}
		if (!BUILTIN_ICON.test(text)) {
			this.invalid("icon", "既不是内置图标名，也不是 .png / .webp 路径");
			return undefined;
		}
		return text;
	}

	readEngines(raw: Record<string, unknown>): string | null {
		const value = raw.engines;
		if (value === undefined) {
			this.missing("engines");
			return null;
		}
		if (!lintIsObject(value)) {
			this.invalid("engines");
			return null;
		}
		this.rejectUnknownKeys(value, new Set(["pluginApi"]), "engines");
		const range = value.pluginApi;
		if (range === undefined) {
			this.missing("engines.pluginApi");
			return null;
		}
		const comparators = parseRange(range);
		if (!comparators) {
			this.invalid("engines.pluginApi", "不支持的范围写法；只接受 ^ ~ >= > <= < = 与精确版本");
			return null;
		}
		if (!rangeMatches(range, this.hostApi)) {
			this.err(
				"API_INCOMPATIBLE",
				"engines.pluginApi",
				`范围 ${String(range)} 不包含宿主插件 API ${formatSemVer(this.hostApi)}`,
				"宿主当前为 1.1.0；新能力建议写 ^1.1.0",
			);
			return null;
		}
		return String(range).trim();
	}

	readRuntime(raw: Record<string, unknown>): Record<string, unknown> | null {
		const value = raw.runtime;
		if (value === undefined) return null;
		if (!lintIsObject(value)) {
			this.invalid("runtime");
			return null;
		}
		this.rejectUnknownKeys(value, RUNTIME_KEYS, "runtime");
		const type = typeof value.type === "string" ? value.type.trim() : "";
		if (!type) {
			if (value.type === undefined) this.missing("runtime.type");
			else this.invalid("runtime.type");
		} else if (type !== "javascript" && type !== "python") {
			this.err("UNSUPPORTED_CONTRIBUTION", "runtime.type", "只支持 javascript 或 python");
		}
		const entry = typeof value.entry === "string" ? value.entry.trim() : "";
		if (!entry) {
			if (value.entry === undefined) this.missing("runtime.entry");
			else this.invalid("runtime.entry");
		} else if (!isSafeRelativePath(entry)) {
			this.invalid("runtime.entry", "入口必须是安全的包内相对路径");
		} else if (type === "javascript" && !/\.(js|mjs|cjs)$/i.test(entry)) {
			this.invalid("runtime.entry", "javascript 入口必须是 .js / .mjs / .cjs");
		} else if (type === "python" && !/\.py$/i.test(entry)) {
			this.invalid("runtime.entry", "python 入口必须是 .py");
		}

		let command: string[] | undefined;
		if (value.command !== undefined) {
			if (!Array.isArray(value.command) || value.command.length === 0 || value.command.length > 16) {
				this.invalid("runtime.command", "命令需 1–16 段");
			} else {
				const parts: string[] = [];
				for (const [index, part] of value.command.entries()) {
					if (
						typeof part !== "string" ||
						!part.trim() ||
						part.length > 200 ||
						hasControlChars(part) ||
						part.trim().startsWith("/") ||
						part.includes("..")
					) {
						this.invalid(`runtime.command[${index}]`, "每段 1–200 字符，不能是绝对路径或包含 ..");
					} else {
						parts.push(part.trim());
					}
				}
				command = parts;
			}
		}

		let dependencies: Record<string, string> | undefined;
		if (value.dependencies !== undefined) {
			if (!lintIsObject(value.dependencies)) {
				this.invalid("runtime.dependencies");
			} else {
				this.rejectUnknownKeys(value.dependencies, RUNTIME_DEPENDENCY_KEYS, "runtime.dependencies");
				const tool = value.dependencies.tool;
				const file = value.dependencies.file;
				if (tool !== "npm" && tool !== "pip") {
					this.err("UNSUPPORTED_CONTRIBUTION", "runtime.dependencies.tool", "tool 只能是 npm 或 pip");
				} else if (
					typeof file !== "string" ||
					!isSafeRelativePath(file) ||
					!file.toLowerCase().endsWith(tool === "npm" ? ".json" : ".txt")
				) {
					this.invalid(
						"runtime.dependencies.file",
						tool === "npm" ? "npm 依赖文件须为 .json" : "pip 依赖文件须为 .txt",
					);
				} else {
					dependencies = { tool, file };
				}
			}
		}

		let resident = false;
		if (value.resident !== undefined) {
			if (typeof value.resident !== "boolean") this.invalid("runtime.resident", "resident 必须是布尔值");
			else resident = value.resident;
		}

		if (entry && type) {
			return {
				type,
				entry,
				...(command ? { command } : {}),
				...(dependencies ? { dependencies } : {}),
				...(resident ? { resident } : {}),
			};
		}
		return null;
	}

	readContributes(
		raw: Record<string, unknown>,
		runtime: Record<string, unknown> | null,
	): Record<string, unknown> | null {
		const value = raw.contributes;
		if (value === undefined) return {};
		if (!lintIsObject(value)) {
			this.invalid("contributes", "contributes 必须是对象");
			return null;
		}
		const before = this.errors.length;
		const rawThemes = value.themes;
		if (Array.isArray(rawThemes)) {
			if (rawThemes.length === 0 || rawThemes.length > 8) {
				this.err("FIELD_INVALID", "contributes.themes", "主题包数组必须为 1–8 项");
			}
			if (rawThemes.length > 0) {
				if (raw.runtime !== undefined) {
					this.err("FIELD_INVALID", "runtime", "主题包不能同时声明 runtime");
				}
				if (raw.configPage !== undefined) {
					this.err("FIELD_INVALID", "configPage", "主题包不能同时声明 configPage");
				}
				if (Object.prototype.hasOwnProperty.call(value, "configPage")) {
					this.err("UNSUPPORTED_CONTRIBUTION", "contributes.configPage", "主题包只能包含 contributes.themes");
				}
				for (const key of THEME_FORBIDDEN_CONTRIBUTIONS) {
					if (Object.prototype.hasOwnProperty.call(value, key)) {
						this.err("UNSUPPORTED_CONTRIBUTION", `contributes.${key}`, "主题包只能包含 contributes.themes");
					}
				}
			}
		}
		for (const key of Object.keys(value)) {
			if (!CONTRIBUTION_KEYS.has(key)) {
				this.err(
					"UNSUPPORTED_CONTRIBUTION",
					`contributes.${key}`,
					"宿主不支持的贡献类型，安装会被拒绝",
				);
			}
		}

		const contributes: Record<string, unknown> = {};
		const skills = this.readRefList(value.skills, "contributes.skills", ".md");
		if (skills) contributes.skills = skills;
		const agents = this.readRefList(value.agents, "contributes.agents", ".md");
		if (agents) contributes.agents = agents;
		const mcp = this.readRefList(value.mcp, "contributes.mcp", ".json");
		if (mcp) contributes.mcp = mcp;
		const tools = this.readTools(value.tools);
		if (tools) contributes.tools = tools;
		const hooks = this.readHooks(value.hooks);
		if (hooks) contributes.hooks = hooks;
		const uiEntries = this.readUiEntries(value.uiEntries);
		if (uiEntries) contributes.uiEntries = uiEntries;
		const dashboards = this.readDashboards(value.dashboards);
		if (dashboards) contributes.dashboards = dashboards;
		const modes = this.readModes(value.modes);
		if (modes) contributes.modes = modes;
		const workspaceTools = this.readWorkspaceTools(value.workspaceTools);
		if (workspaceTools) contributes.workspaceTools = workspaceTools;
		const sessionSources = this.readSessionSources(value.sessionSources);
		if (sessionSources) contributes.sessionSources = sessionSources;
		const sessions = this.readSessions(value.sessions);
		if (sessions) contributes.sessions = sessions;
		const executionBackends = this.readExecutionBackends(value.executionBackends);
		if (executionBackends) contributes.executionBackends = executionBackends;
		const workflows = this.readWorkflows(value.workflows);
		if (workflows) contributes.workflows = workflows;
		const themes = this.readRefList(value.themes, "contributes.themes", ".json");
		if (themes) contributes.themes = themes;
		const shizuku = this.readPurposeObject(value.shizuku, "contributes.shizuku");
		if (shizuku) contributes.shizuku = shizuku;
		const ssh = this.readPurposeObject(value.ssh, "contributes.ssh");
		if (ssh) contributes.ssh = ssh;
		const backup = this.readPurposeObject(value.backup, "contributes.backup");
		if (backup) contributes.backup = backup;
		const modelAccess = this.readPurposeObject(value.modelAccess, "contributes.modelAccess");
		if (modelAccess) contributes.modelAccess = modelAccess;
		const overlay = this.readOverlay(value.overlay);
		if (overlay) contributes.overlay = overlay;
		const providers = this.readProviders(value.providers);
		if (providers) contributes.providers = providers;
		const languages = this.readLanguages(value.languages);
		if (languages) contributes.languages = languages;
		const completions = this.readCompletions(value.completions);
		if (completions) contributes.completions = completions;
		const languageServers = this.readLanguageServers(value.languageServers);
		if (languageServers) contributes.languageServers = languageServers;
		const configPage = this.readHtmlPath(value.configPage, "contributes.configPage");
		if (configPage) contributes.configPage = configPage;
		const styleTokens = this.readStyleTokens(value.styleTokens, "contributes.styleTokens");
		if (styleTokens) contributes.styleTokens = styleTokens;

		if (this.errors.length > before) return null;

		const needsRuntime =
			(Array.isArray(contributes.tools) && contributes.tools.length > 0) ||
			(Array.isArray(contributes.hooks) && contributes.hooks.length > 0) ||
			(Array.isArray(contributes.sessionSources) && contributes.sessionSources.length > 0) ||
			(Array.isArray(contributes.sessions) && contributes.sessions.length > 0) ||
			(Array.isArray(contributes.executionBackends) && contributes.executionBackends.length > 0) ||
			(Array.isArray(contributes.workflows) && contributes.workflows.length > 0) ||
			(Array.isArray(contributes.dashboards) && contributes.dashboards.length > 0) ||
			(Array.isArray(contributes.uiEntries) &&
				(contributes.uiEntries as Record<string, unknown>[]).some((entry) => entry.handler != null));
		if (needsRuntime && !runtime) {
			this.missing("runtime");
			this.err(
				"FIELD_MISSING",
				"runtime",
				"声明了 tools / hooks / sessionSources / sessions / executionBackends / workflows / dashboards 或带 handler 的 uiEntries，但没有 runtime",
			);
		}

		if (Object.keys(contributes).length === 0) {
			this.invalid("contributes", "contributes 不能为空（纯外观插件可省略整个 contributes）");
		}

		if (hooks && !backup && hooks.some((hook) => BACKUP_EVENTS.has(String(hook.event)))) {
			this.missing("contributes.backup");
		}
		if (uiEntries && uiEntries.some((entry) => entry.slot === "backup.data")) {
			if (!backup) this.missing("contributes.backup");
			if (!hooks || !hooks.some((hook) => hook.event === "backup.export.before")) {
				this.missing("contributes.hooks");
				this.err(
					"FIELD_MISSING",
					"contributes.hooks",
					"backup.data 数据选项必须配合 backup.export.before hook 才能导出",
				);
			}
		}

		return contributes;
	}

	readRefList(value: unknown, pathValue: string, extension: string): Record<string, string>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid(pathValue, "必须是数组");
			return null;
		}
		if (value.length > MAX_IDS_PER_TYPE) {
			this.invalid(pathValue, `最多 ${MAX_IDS_PER_TYPE} 项`);
			return null;
		}
		const result: Record<string, string>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `${pathValue}[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath, "每一项必须是对象");
				ok = false;
				return;
			}
			this.rejectUnknownKeys(item, new Set(["id", "file"]), itemPath);
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			const file = typeof item.file === "string" ? item.file : null;
			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			if (!file || !isSafeRelativePath(file) || !file.toLowerCase().endsWith(extension)) {
				this.invalid(`${itemPath}.file`, `必须是包内 ${extension} 文件的相对路径`);
				ok = false;
			}
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `${pathValue}.${id}`, "同一类型内 id 重复");
				ok = false;
			}
			if (id && file) {
				seen.add(id);
				result.push({ id, file });
			}
		});
		return ok ? result : null;
	}

	readTools(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.tools", "必须是数组");
			return null;
		}
		if (value.length > MAX_IDS_PER_TYPE) {
			this.invalid("contributes.tools", `最多 ${MAX_IDS_PER_TYPE} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.tools[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			this.rejectUnknownKeys(item, TOOL_KEYS, itemPath);
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			const title = item.title === undefined ? null : this.readLocalized(item.title, `${itemPath}.title`, MAX_NAME);
			const description =
				item.description === undefined
					? { ok: true as const, value: "" }
					: this.readLocalized(item.description, `${itemPath}.description`, MAX_DESCRIPTION);
			const inputSchema =
				typeof item.inputSchema === "string" &&
				isSafeRelativePath(item.inputSchema) &&
				item.inputSchema.toLowerCase().endsWith(".json")
					? item.inputSchema
					: null;
			const handler =
				typeof item.handler === "string" && HANDLER_NAME.test(item.handler.trim())
					? item.handler.trim()
					: null;
			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			if (!title || !title.ok) {
				this.invalid(`${itemPath}.title`);
				ok = false;
			}
			if (!description.ok) {
				this.invalid(`${itemPath}.description`);
				ok = false;
			}
			if (!inputSchema) {
				this.invalid(`${itemPath}.inputSchema`, "必须是包内 .json 文件的相对路径");
				ok = false;
			}
			if (!handler) {
				this.invalid(`${itemPath}.handler`, "必须是 handler 表中的键");
				ok = false;
			}
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.tools.${id}`, "同一类型内 id 重复");
				ok = false;
			}
			if (id && title?.ok && description.ok && inputSchema && handler) {
				seen.add(id);
				result.push({
					id,
					title: title.value,
					description: description.value,
					inputSchema,
					handler,
				});
			}
		});
		return ok ? result : null;
	}

	readHooks(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.hooks", "必须是数组");
			return null;
		}
		if (value.length > MAX_IDS_PER_TYPE) {
			this.invalid("contributes.hooks", `最多 ${MAX_IDS_PER_TYPE} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.hooks[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			this.rejectUnknownKeys(item, HOOK_KEYS, itemPath);
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			const event = typeof item.event === "string" && HOOK_EVENTS.includes(item.event as never) ? item.event : null;
			const handler =
				typeof item.handler === "string" && HANDLER_NAME.test(item.handler.trim())
					? item.handler.trim()
					: null;
			let mode = "observe";
			if (item.mode !== undefined) {
				if (item.mode === "observe" || item.mode === "transform" || item.mode === "review") {
					mode = item.mode;
				} else {
					this.invalid(`${itemPath}.mode`, "mode 只能是 observe / transform / review");
					ok = false;
				}
			}
			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			if (!event) {
				this.invalid(`${itemPath}.event`, `必须是宿主支持的事件：${HOOK_EVENTS.join(" / ")}`);
				ok = false;
			}
			if (!handler) {
				this.invalid(`${itemPath}.handler`);
				ok = false;
			}
			if (event) {
				const expected = TRANSFORM_EVENTS.has(event)
					? "transform"
					: REVIEW_EVENTS.has(event)
						? "review"
						: "observe";
				if (mode !== expected) {
					this.invalid(
						`${itemPath}.mode`,
						`${event} 必须使用 mode: "${expected}"；可写事件声明错模式会直接拒绝安装`,
					);
					ok = false;
				}
			}
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.hooks.${id}`, "同一类型内 id 重复");
				ok = false;
			}
			if (id && event && handler) {
				seen.add(id);
				result.push({ id, event, handler, ...(mode !== "observe" ? { mode } : {}) });
			}
		});
		return ok ? result : null;
	}

	readUiEntries(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.uiEntries", "必须是数组");
			return null;
		}
		if (value.length > MAX_IDS_PER_TYPE) {
			this.invalid("contributes.uiEntries", `最多 ${MAX_IDS_PER_TYPE} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		const slotCount = new Map<string, number>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.uiEntries[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			this.rejectUnknownKeys(item, UI_ENTRY_KEYS, itemPath);
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			const title = item.title === undefined ? null : this.readLocalized(item.title, `${itemPath}.title`, MAX_NAME);
			const slot = typeof item.slot === "string" && UI_SLOTS.includes(item.slot as never) ? item.slot : null;
			const page =
				typeof item.page === "string" &&
				isSafeRelativePath(item.page) &&
				/\.(html|htm)$/i.test(item.page)
					? item.page
					: null;
			const handler =
				typeof item.handler === "string" && HANDLER_NAME.test(item.handler.trim())
					? item.handler.trim()
					: null;
			const confirm = item.confirm;
			const icon = typeof item.icon === "string" ? item.icon.trim() : "book";
			const presentation = item.presentation;
			const picker = this.readPicker(item.picker, `${itemPath}.picker`);
			const when = this.readWhen(item.when, `${itemPath}.when`);

			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			if (!title || !title.ok) {
				this.invalid(`${itemPath}.title`);
				ok = false;
			}
			if (!slot) {
				this.invalid(`${itemPath}.slot`, `必须是宿主槽位：${UI_SLOTS.join(" / ")}`);
				ok = false;
			}
			if (item.page !== undefined && !page) {
				this.invalid(`${itemPath}.page`, "必须是包内 .html / .htm 的相对路径");
				ok = false;
			}
			if (item.handler !== undefined && !handler) {
				this.invalid(`${itemPath}.handler`);
				ok = false;
			}
			if (confirm !== undefined && typeof confirm !== "boolean") {
				this.invalid(`${itemPath}.confirm`);
				ok = false;
			}
			if (!icon || icon.length > 32) {
				this.invalid(`${itemPath}.icon`, "图标名 1–32 字符");
				ok = false;
			}
			if (presentation !== undefined && presentation !== "fullscreen" && presentation !== "sheet") {
				this.invalid(`${itemPath}.presentation`, "presentation 只能是 fullscreen 或 sheet");
				ok = false;
			}
			if (item.sheet !== undefined && presentation !== "sheet") {
				this.invalid(`${itemPath}.sheet`, "sheet 只能与 presentation: \"sheet\" 一起使用");
				ok = false;
			}
			if (presentation === "sheet" && !page) {
				this.invalid(`${itemPath}.presentation`, "sheet 外壳只适用于页面入口");
				ok = false;
			}
			if (item.sheet !== undefined) {
				if (!lintIsObject(item.sheet)) {
					this.invalid(`${itemPath}.sheet`, "sheet 必须是对象");
					ok = false;
				} else if (item.sheet.height !== undefined) {
					if (!lintIsObject(item.sheet.height)) {
						this.invalid(`${itemPath}.sheet.height`, "height 必须是对象");
						ok = false;
					} else {
						const mode = item.sheet.height.mode ?? "content";
						if (mode !== "content" && mode !== "fixed") {
							this.invalid(`${itemPath}.sheet.height.mode`, "mode 只能是 content / fixed");
							ok = false;
						}
						for (const key of ["initial", "max"] as const) {
							const value = item.sheet.height[key];
							if (
								value !== undefined &&
								(typeof value !== "number" || !Number.isFinite(value) || value < 0.1 || value > 1)
							) {
								this.invalid(`${itemPath}.sheet.height.${key}`, "比例需在 0.1–1 之间");
								ok = false;
							}
						}
					}
				}
			}
			if (when !== null && slot !== "editor.selection.menu") {
				this.invalid(`${itemPath}.when`, "when 只对 editor.selection.menu 生效");
				ok = false;
			}
			if (slot) {
				const used = slotCount.get(slot) ?? 0;
				const limit = slot === "backup.data" ? 1 : 2;
				if (DATA_ONLY_SLOTS.has(slot)) {
					if (page) {
						this.invalid(`${itemPath}.page`, "backup.data 只接受数据选项");
						ok = false;
					}
					if (handler) {
						this.invalid(`${itemPath}.handler`, "backup.data 只接受数据选项");
						ok = false;
					}
					if (confirm !== undefined) {
						this.invalid(`${itemPath}.confirm`, "backup.data 不支持确认框");
						ok = false;
					}
				} else {
					const kinds = [page, handler].filter(Boolean);
					if (kinds.length !== 1) {
						this.invalid(itemPath, "page 与 handler 必须且只能出现一个");
						ok = false;
					}
					if (confirm === true && !handler) {
						this.invalid(`${itemPath}.confirm`, "confirm 只适用于动作入口");
						ok = false;
					}
					if (ACTION_ONLY_SLOTS.has(slot) && page) {
						this.invalid(`${itemPath}.page`, "该槽位只接受 handler 动作");
						ok = false;
					}
					if (slot.startsWith("settings.") && handler) {
						this.invalid(`${itemPath}.slot`, "设置页槽位只接受页面入口");
						ok = false;
					}
				}
				if (used >= limit) {
					this.invalid(`${itemPath}.slot`, `同一插件在 ${slot} 最多声明 ${limit} 个入口`);
					ok = false;
				}
				slotCount.set(slot, used + 1);
			}
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.uiEntries.${id}`, "同一类型内 id 重复");
				ok = false;
			}
			if (ok && id && title?.ok && slot) {
				seen.add(id);
				result.push({
					id,
					slot,
					title: title.value,
					...(page ? { page } : {}),
					...(handler ? { handler } : {}),
					...(confirm === true ? { confirm: true } : {}),
					...(icon !== "book" ? { icon } : {}),
					...(picker.length > 0 ? { picker: { items: picker } } : {}),
					...(presentation === "sheet" ? { presentation: "sheet" } : {}),
					...(item.sheet !== undefined ? { sheet: item.sheet } : {}),
					...(when ? { when } : {}),
				});
			}
		});
		return ok ? result : null;
	}

	readDashboards(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.dashboards", "必须是数组");
			return null;
		}
		if (value.length > MAX_DASHBOARDS) {
			this.invalid("contributes.dashboards", `最多 ${MAX_DASHBOARDS} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.dashboards[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			const handler =
				typeof item.handler === "string" && HANDLER_NAME.test(item.handler.trim())
					? item.handler.trim()
					: null;
			let refreshOn: string[] | null = null;
			if (item.refreshOn !== undefined) {
				if (!Array.isArray(item.refreshOn)) {
					this.invalid(`${itemPath}.refreshOn`, "必须是数组");
					ok = false;
				} else if (item.refreshOn.length > DASHBOARD_REFRESH_REASONS.size) {
					this.invalid(`${itemPath}.refreshOn`, "刷新时机不能重复且最多 5 项");
					ok = false;
				} else {
					refreshOn = [];
					const seenReasons = new Set<string>();
					for (let i = 0; i < item.refreshOn.length; i += 1) {
						const raw = item.refreshOn[i];
						const reason = typeof raw === "string" ? raw.trim().toLowerCase() : "";
						if (!DASHBOARD_REFRESH_REASONS.has(reason) || seenReasons.has(reason)) {
							this.invalid(`${itemPath}.refreshOn[${i}]`, "只能是 session / llm / done / manual / button 且不可重复");
							ok = false;
							continue;
						}
						seenReasons.add(reason);
						refreshOn.push(reason);
					}
					if (refreshOn.length === 0) refreshOn = null;
				}
			}
			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			if (!handler) {
				this.invalid(`${itemPath}.handler`);
				ok = false;
			}
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.dashboards.${id}`, "同一类型内 id 重复");
				ok = false;
			}
			if (ok && id && handler) {
				seen.add(id);
				result.push({
					id,
					handler,
					...(refreshOn ? { refreshOn } : {}),
				});
			}
		});
		return ok ? result : null;
	}

	readModes(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.modes", "必须是数组");
			return null;
		}
		if (value.length > MAX_MODES) {
			this.invalid("contributes.modes", `最多 ${MAX_MODES} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.modes[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			this.rejectUnknownKeys(item, MODE_KEYS, itemPath);
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			const name =
				item.name === undefined ? null : this.readLocalized(item.name, `${itemPath}.name`, MAX_NAME);
			if (item.name === undefined) this.missing(`${itemPath}.name`);
			if (!name || !name.ok) {
				if (item.name !== undefined) this.invalid(`${itemPath}.name`);
				ok = false;
			}
			const description =
				item.description === undefined
					? { ok: true as const, value: "" }
					: this.readLocalized(item.description, `${itemPath}.description`, MAX_DESCRIPTION, true);
			if (!description.ok) {
				this.invalid(`${itemPath}.description`);
				ok = false;
			}
			const iconRaw = typeof item.icon === "string" ? item.icon.trim() : item.icon === undefined ? "sliders" : null;
			if (!iconRaw || !BUILTIN_ICON.test(iconRaw)) {
				this.invalid(`${itemPath}.icon`, "内置图标名需匹配 ^[a-z][a-z0-9-]{0,31}$");
				ok = false;
			}
			const baseModeRaw =
				item.baseMode === undefined
					? "build"
					: typeof item.baseMode === "string"
						? item.baseMode.trim().toLowerCase()
						: null;
			if (!baseModeRaw || !MODE_BASE_MODES.has(baseModeRaw)) {
				this.invalid(`${itemPath}.baseMode`, "只能是 build / plan / expert（不能为 auto）");
				ok = false;
			}
			let prompt: string | undefined;
			if (item.prompt !== undefined) {
				const rawPrompt = typeof item.prompt === "string" ? item.prompt.trim() : "";
				if (!rawPrompt || !isSafeRelativePath(rawPrompt) || !/\.md$/i.test(rawPrompt)) {
					this.invalid(`${itemPath}.prompt`, "必须是包内 .md 的相对路径");
					ok = false;
				} else {
					prompt = rawPrompt;
				}
			}
			const allow = this.readModeToolList(item.toolsAllow, `${itemPath}.toolsAllow`);
			const deny = this.readModeToolList(item.toolsDeny, `${itemPath}.toolsDeny`);
			if (!allow || !deny) ok = false;
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.modes.${id}`, "同一类型内 id 重复");
				ok = false;
			}
			if (
				ok &&
				id &&
				name?.ok &&
				description.ok &&
				iconRaw &&
				baseModeRaw &&
				allow &&
				deny
			) {
				seen.add(id);
				result.push({
					id,
					name: name.value,
					...(description.value !== "" ? { description: description.value } : {}),
					...(iconRaw !== "sliders" ? { icon: iconRaw } : {}),
					...(baseModeRaw !== "build" ? { baseMode: baseModeRaw } : {}),
					...(prompt ? { prompt } : {}),
					...(allow.length ? { toolsAllow: allow } : {}),
					...(deny.length ? { toolsDeny: deny } : {}),
				});
			}
		});
		return ok ? result : null;
	}

	readModeToolList(value: unknown, pathValue: string): string[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid(pathValue, "必须是数组");
			return null;
		}
		if (value.length > MAX_MODE_TOOLS) {
			this.invalid(pathValue, `最多 ${MAX_MODE_TOOLS} 项`);
			return null;
		}
		const result = new Set<string>();
		let ok = true;
		value.forEach((raw, index) => {
			const text = typeof raw === "string" ? raw.trim() : "";
			if (!text || !HANDLER_NAME.test(text)) {
				this.invalid(`${pathValue}[${index}]`, "工具名需匹配 ^[A-Za-z][A-Za-z0-9_.-]{0,63}$");
				ok = false;
				return;
			}
			result.add(text);
		});
		return ok ? [...result] : null;
	}

	readPicker(value: unknown, pathValue: string): Record<string, string>[] {
		if (value === undefined) return [];
		if (!lintIsObject(value) || !Array.isArray(value.items)) {
			this.invalid(pathValue, "picker 需要 items 数组");
			return [];
		}
		if (value.items.length > MAX_PICKER_OPTIONS) {
			this.invalid(`${pathValue}.items`, `最多 ${MAX_PICKER_OPTIONS} 项`);
			return [];
		}
		const result: Record<string, string>[] = [];
		const seen = new Set<string>();
		value.items.forEach((item, index) => {
			const itemPath = `${pathValue}.items[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				return;
			}
			const id = typeof item.id === "string" ? item.id.trim() : "";
			const label = typeof item.label === "string" ? item.label.trim() : "";
			const description = typeof item.description === "string" ? item.description.trim() : "";
			if (
				!id ||
				id.length > 100 ||
				!label ||
				label.length > 200 ||
				description.length > 500 ||
				seen.has(id)
			) {
				this.invalid(itemPath, "id ≤ 100、label ≤ 200、description ≤ 500，且 id 唯一");
				return;
			}
			seen.add(id);
			result.push({ id, label, ...(description ? { description } : {}) });
		});
		return result;
	}

	readWhen(value: unknown, pathValue: string): Record<string, string[]> | null {
		if (value === undefined) return null;
		if (!lintIsObject(value)) {
			this.invalid(pathValue);
			return null;
		}
		this.rejectUnknownKeys(value, UI_ENTRY_WHEN_KEYS, pathValue);
		const extensions = this.readStringArray(value.extensions, `${pathValue}.extensions`, FILE_EXTENSION);
		const filenames = this.readStringArray(value.filenames, `${pathValue}.filenames`, FILE_NAME);
		if (extensions.length === 0 && filenames.length === 0) {
			this.invalid(pathValue, "when 至少要写 extensions 或 filenames 之一");
			return null;
		}
		return {
			...(extensions.length ? { extensions } : {}),
			...(filenames.length ? { filenames } : {}),
		};
	}

	readStringArray(value: unknown, pathValue: string, pattern: RegExp): string[] {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid(pathValue, "必须是数组");
			return [];
		}
		if (value.length > 16) {
			this.invalid(pathValue, "最多 16 项");
			return [];
		}
		const result: string[] = [];
		for (const item of value) {
			if (typeof item !== "string" || !pattern.test(item)) {
				this.invalid(pathValue, `每项需匹配 ${pattern}`);
				continue;
			}
			result.push(item);
		}
		return result;
	}

	readWorkspaceTools(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.workspaceTools", "必须是数组");
			return null;
		}
		if (value.length > MAX_IDS_PER_TYPE) {
			this.invalid("contributes.workspaceTools", `最多 ${MAX_IDS_PER_TYPE} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.workspaceTools[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			this.rejectUnknownKeys(item, WORKSPACE_TOOL_KEYS, itemPath);
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			const title = item.title === undefined ? null : this.readLocalized(item.title, `${itemPath}.title`, MAX_NAME);
			const description =
				item.description === undefined
					? { ok: true as const, value: "" }
					: this.readLocalized(item.description, `${itemPath}.description`, MAX_DESCRIPTION);
			const icon = typeof item.icon === "string" ? item.icon.trim() : "play";
			const category = typeof item.category === "string" ? item.category.trim() : "通用";
			const pageFile =
				typeof item.pageFile === "string" &&
				isSafeRelativePath(item.pageFile) &&
				/\.(html|htm)$/i.test(item.pageFile)
					? item.pageFile
					: null;
			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			if (!title || !title.ok) {
				this.invalid(`${itemPath}.title`);
				ok = false;
			}
			if (!description.ok) {
				this.invalid(`${itemPath}.description`);
				ok = false;
			}
			if (!icon || icon.length > 32) {
				this.invalid(`${itemPath}.icon`, "图标 1–32 字符");
				ok = false;
			}
			if (!category || category.length > 32) {
				this.invalid(`${itemPath}.category`, "分类 1–32 字符");
				ok = false;
			}
			if (!pageFile) {
				this.invalid(`${itemPath}.pageFile`, "必须是包内 .html / .htm 的相对路径");
				ok = false;
			}
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.workspaceTools.${id}`, "同一类型内 id 重复");
				ok = false;
			}
			if (id && title?.ok && description.ok && pageFile) {
				seen.add(id);
				result.push({
					id,
					title: title.value,
					description: description.value,
					...(icon !== "play" ? { icon } : {}),
					...(category !== "通用" ? { category } : {}),
					pageFile,
				});
			}
		});
		return ok ? result : null;
	}

	readSessionSources(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.sessionSources", "必须是数组");
			return null;
		}
		if (value.length > MAX_IDS_PER_TYPE) {
			this.invalid("contributes.sessionSources", `最多 ${MAX_IDS_PER_TYPE} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.sessionSources[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			this.rejectUnknownKeys(item, SESSION_SOURCE_KEYS, itemPath);
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			const title = item.title === undefined ? null : this.readLocalized(item.title, `${itemPath}.title`, MAX_NAME);
			const handlers = lintIsObject(item.handlers) ? item.handlers : null;
			if (!handlers) {
				this.invalid(`${itemPath}.handlers`);
				ok = false;
			} else {
				this.rejectUnknownKeys(handlers, SESSION_SOURCE_HANDLER_KEYS, `${itemPath}.handlers`);
			}
			const normalizedHandlers: Record<string, string> = {};
			for (const key of [
				"listSessions",
				"readSession",
				"sendMessage",
				"interruptSession",
				"createSession",
				"refresh",
			]) {
				const raw = handlers?.[key];
				if (raw === undefined) continue;
				if (typeof raw !== "string" || !HANDLER_NAME.test(raw)) {
					this.invalid(`${itemPath}.handlers.${key}`);
					ok = false;
					continue;
				}
				normalizedHandlers[key] = raw;
			}
			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			if (!title || !title.ok) {
				this.invalid(`${itemPath}.title`);
				ok = false;
			}
			if (!normalizedHandlers.listSessions) {
				this.invalid(`${itemPath}.handlers.listSessions`, "会话源必须提供 listSessions");
				ok = false;
			}
			if (!normalizedHandlers.readSession) {
				this.invalid(`${itemPath}.handlers.readSession`, "会话源必须提供 readSession");
				ok = false;
			}
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.sessionSources.${id}`, "同一类型内 id 重复");
				ok = false;
			}
			if (id && title?.ok && normalizedHandlers.listSessions && normalizedHandlers.readSession) {
				seen.add(id);
				result.push({ id, title: title.value, handlers: normalizedHandlers });
			}
		});
		return ok ? result : null;
	}

	/** 与解析器 `readExternalSessions` 一致：新版 contributes.sessions（上限 32、readMessages 必填）。 */
	readSessions(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.sessions", "必须是数组");
			return null;
		}
		if (value.length > MAX_SESSIONS) {
			this.invalid("contributes.sessions", `最多 ${MAX_SESSIONS} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.sessions[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			this.rejectUnknownKeys(item, SESSIONS_KEYS, itemPath);
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			const title = item.title === undefined ? null : this.readLocalized(item.title, `${itemPath}.title`, MAX_NAME);
			const description =
				item.description === undefined
					? { ok: true as const, value: "" }
					: this.readLocalized(item.description, `${itemPath}.description`, MAX_DESCRIPTION);
			let handlers: Record<string, string> = {};
			if (item.handlers === undefined || !lintIsObject(item.handlers)) {
				this.invalid(`${itemPath}.handlers`);
				ok = false;
			} else {
				this.rejectUnknownKeys(item.handlers, SESSIONS_HANDLER_KEYS, `${itemPath}.handlers`);
				for (const key of SESSIONS_HANDLER_KEYS) {
					const raw = item.handlers[key as keyof typeof item.handlers];
					if (raw === undefined) continue;
					if (typeof raw !== "string" || !HANDLER_NAME.test(raw)) {
						this.invalid(`${itemPath}.handlers.${key}`);
						ok = false;
						continue;
					}
					handlers[key] = raw;
				}
			}
			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			if (!title || !title.ok) {
				this.invalid(`${itemPath}.title`);
				ok = false;
			}
			if (!description.ok) {
				this.invalid(`${itemPath}.description`);
				ok = false;
			}
			if (!handlers.readMessages) {
				this.invalid(`${itemPath}.handlers.readMessages`, "新版会话源必须提供 readMessages");
				ok = false;
			}
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.sessions.${id}`, "同一类型内 id 重复");
				ok = false;
			}
			if (id && title?.ok && description.ok && handlers.readMessages) {
				seen.add(id);
				result.push({
					id,
					title: title.value,
					...(description.value ? { description: description.value } : {}),
					handlers,
				});
			}
		});
		return ok ? result : null;
	}

	/** 与解析器 `readExecutionBackends` 一致：id、title（兼容 name）、description?、capabilities?、必填 handlers。 */
	readExecutionBackends(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.executionBackends", "必须是数组");
			return null;
		}
		if (value.length > MAX_EXECUTION_BACKENDS) {
			this.invalid("contributes.executionBackends", `最多 ${MAX_EXECUTION_BACKENDS} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.executionBackends[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			let itemOk = true;
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			if (item.id === undefined) this.missing(`${itemPath}.id`);
			else if (!id) this.invalid(`${itemPath}.id`);
			if (!id) itemOk = false;

			const titleRaw = item.title === undefined ? item.name : item.title;
			let title: LocalizedResult | null = null;
			if (titleRaw === undefined) {
				this.missing(`${itemPath}.title`);
				itemOk = false;
			} else {
				title = this.readLocalized(titleRaw, `${itemPath}.title`, MAX_NAME);
				if (!title.ok) itemOk = false;
			}

			let description: LocalizedResult | null = null;
			if (item.description !== undefined) {
				description = this.readLocalized(item.description, `${itemPath}.description`, MAX_DESCRIPTION);
				if (!description.ok) itemOk = false;
			}

			const capabilities = this.readExecutionBackendCapabilities(item.capabilities, `${itemPath}.capabilities`);
			if (!capabilities) itemOk = false;

			const handlers = this.readExecutionBackendHandlers(item.handlers, `${itemPath}.handlers`, capabilities);
			if (!handlers) itemOk = false;

			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.executionBackends.${id}`, "同一类型内 id 重复");
				itemOk = false;
			}
			if (!itemOk || !id || !title?.ok || !capabilities || !handlers) {
				ok = false;
				return;
			}
			seen.add(id);
			result.push({
				id,
				title: title.value,
				...(description?.ok ? { description: description.value } : {}),
				capabilities,
				handlers,
			});
		});
		return ok ? result : null;
	}

	readExecutionBackendCapabilities(value: unknown, pathValue: string): Record<string, unknown> | null {
		const defaults = {
			filesystem: true,
			command: true,
			terminal: false,
			fileWatch: false,
			portForward: false,
			isRemoteEnvironment: true,
			workspaceDiscovery: "scan",
			projectConfigLocation: "appPrivateDir",
		};
		if (value === undefined) return defaults;
		if (!lintIsObject(value)) {
			this.invalid(pathValue);
			return null;
		}
		let ok = true;
		const readBool = (key: string, fallback: boolean): boolean => {
			const raw = value[key];
			if (raw === undefined) return fallback;
			if (typeof raw !== "boolean") {
				this.invalid(`${pathValue}.${key}`);
				ok = false;
				return fallback;
			}
			return raw;
		};
		const filesystem = readBool("filesystem", true);
		const command = readBool("command", true);
		const terminal = readBool("terminal", false);
		const fileWatch = readBool("fileWatch", false);
		const portForward = readBool("portForward", false);
		const isRemoteEnvironment = readBool("isRemoteEnvironment", true);
		let workspaceDiscovery = "scan";
		if (value.workspaceDiscovery !== undefined) {
			if (
				typeof value.workspaceDiscovery === "string" &&
				["scan", "register", "hybrid"].includes(value.workspaceDiscovery)
			) {
				workspaceDiscovery = value.workspaceDiscovery;
			} else {
				this.invalid(`${pathValue}.workspaceDiscovery`);
				ok = false;
			}
		}
		let projectConfigLocation = "appPrivateDir";
		if (value.projectConfigLocation !== undefined) {
			if (
				typeof value.projectConfigLocation === "string" &&
				["workspaceDir", "appPrivateDir"].includes(value.projectConfigLocation)
			) {
				projectConfigLocation = value.projectConfigLocation;
			} else {
				this.invalid(`${pathValue}.projectConfigLocation`);
				ok = false;
			}
		}
		if (ok && isRemoteEnvironment && projectConfigLocation === "workspaceDir") {
			this.invalid(
				`${pathValue}.projectConfigLocation`,
				"projectConfigLocation 为 workspaceDir 时 isRemoteEnvironment 必须为 false",
			);
			ok = false;
		}
		if (!ok) return null;
		return {
			filesystem,
			command,
			terminal,
			fileWatch,
			portForward,
			isRemoteEnvironment,
			workspaceDiscovery,
			projectConfigLocation,
		};
	}

	readExecutionBackendHandlers(
		value: unknown,
		pathValue: string,
		capabilities: Record<string, unknown> | null,
	): Record<string, string> | null {
		if (value === undefined) {
			this.missing(pathValue);
			return null;
		}
		if (!lintIsObject(value)) {
			this.invalid(pathValue);
			return null;
		}
		let ok = true;
		const normalized: Record<string, string> = {};
		const readHandler = (key: string, required: boolean): string | null => {
			const raw = value[key];
			if (raw === undefined) {
				if (required) {
					this.missing(`${pathValue}.${key}`);
					ok = false;
				}
				return null;
			}
			if (typeof raw !== "string" || !HANDLER_NAME.test(raw.trim())) {
				this.invalid(`${pathValue}.${key}`);
				ok = false;
				return null;
			}
			normalized[key] = raw.trim();
			return normalized[key];
		};
		const filesystem = capabilities?.filesystem === true;
		const command = capabilities?.command === true;
		const terminal = capabilities?.terminal === true;
		const fs = readHandler("fs", filesystem);
		const exec = readHandler("exec", command);
		readHandler("execStream", false);
		readHandler("execHealth", false);
		const terminalHandler = readHandler("terminal", terminal);
		readHandler("workspaceList", false);
		readHandler("workspaceCreate", false);
		readHandler("workspaceDelete", false);
		readHandler("workspaceSelect", false);
		// 能力开关已开启但对应 handler 缺失时，解析器按 FIELD_MISSING 拒绝。
		if (filesystem && !fs) ok = false;
		if (command && !exec) ok = false;
		if (terminal && !terminalHandler) ok = false;
		return ok && capabilities ? normalized : null;
	}

	/** 与解析器 `readWorkflows` 一致：id、title、description?、capabilities?、必填 handlers。 */
	readWorkflows(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.workflows", "必须是数组");
			return null;
		}
		if (value.length > MAX_WORKFLOWS) {
			this.invalid("contributes.workflows", `最多 ${MAX_WORKFLOWS} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.workflows[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			let itemOk = true;
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			if (item.id === undefined) this.missing(`${itemPath}.id`);
			else if (!id) this.invalid(`${itemPath}.id`);
			if (!id) itemOk = false;

			let title: LocalizedResult | null = null;
			if (item.title === undefined) {
				this.missing(`${itemPath}.title`);
				itemOk = false;
			} else {
				title = this.readLocalized(item.title, `${itemPath}.title`, MAX_NAME);
				if (!title.ok) itemOk = false;
			}

			let description: LocalizedResult | null = null;
			if (item.description !== undefined) {
				description = this.readLocalized(item.description, `${itemPath}.description`, MAX_DESCRIPTION);
				if (!description.ok) itemOk = false;
			}

			const capabilities = this.readWorkflowCapabilities(item.capabilities, `${itemPath}.capabilities`);
			if (!capabilities) itemOk = false;

			const handlers = this.readWorkflowHandlers(item.handlers, `${itemPath}.handlers`);
			if (!handlers) itemOk = false;

			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.workflows.${id}`, "同一类型内 id 重复");
				itemOk = false;
			}
			if (!itemOk || !id || !title?.ok || !capabilities || !handlers) {
				ok = false;
				return;
			}
			seen.add(id);
			result.push({
				id,
				title: title.value,
				...(description?.ok ? { description: description.value } : {}),
				capabilities,
				handlers,
			});
		});
		return ok ? result : null;
	}

	readWorkflowCapabilities(value: unknown, pathValue: string): Record<string, unknown> | null {
		const defaults = {
			streaming: true,
			tools: true,
			compaction: false,
			titleGeneration: false,
			attachments: false,
		};
		if (value === undefined) return defaults;
		if (!lintIsObject(value)) {
			this.invalid(pathValue);
			return null;
		}
		let ok = true;
		const readBool = (key: string, fallback: boolean): boolean => {
			const raw = value[key];
			if (raw === undefined) return fallback;
			if (typeof raw !== "boolean") {
				this.invalid(`${pathValue}.${key}`);
				ok = false;
				return fallback;
			}
			return raw;
		};
		const streaming = readBool("streaming", true);
		const tools = readBool("tools", true);
		const compaction = readBool("compaction", false);
		const titleGeneration = readBool("titleGeneration", false);
		const attachments = readBool("attachments", false);
		if (!ok) return null;
		return { streaming, tools, compaction, titleGeneration, attachments };
	}

	readWorkflowHandlers(value: unknown, pathValue: string): Record<string, string> | null {
		if (value === undefined) {
			this.missing(pathValue);
			return null;
		}
		if (!lintIsObject(value)) {
			this.invalid(pathValue);
			return null;
		}
		let ok = true;
		const normalized: Record<string, string> = {};
		const readHandler = (key: string, required: boolean): string | null => {
			const raw = value[key];
			if (raw === undefined) {
				if (required) {
					this.missing(`${pathValue}.${key}`);
					ok = false;
				}
				return null;
			}
			if (typeof raw !== "string" || !HANDLER_NAME.test(raw.trim())) {
				this.invalid(`${pathValue}.${key}`);
				ok = false;
				return null;
			}
			normalized[key] = raw.trim();
			return normalized[key];
		};
		const startTurn = readHandler("startTurn", true);
		const cancelTurn = readHandler("cancelTurn", true);
		readHandler("compact", false);
		readHandler("generateTitle", false);
		return ok && startTurn && cancelTurn ? normalized : null;
	}

	readPurposeObject(value: unknown, pathValue: string): Record<string, string> | null {
		if (value === undefined) return null;
		if (!lintIsObject(value)) {
			this.invalid(pathValue);
			return null;
		}
		this.rejectUnknownKeys(value, new Set(["purpose"]), pathValue);
		const purpose = typeof value.purpose === "string" ? value.purpose.trim() : "";
		if (!purpose || purpose.length > 200) {
			this.invalid(`${pathValue}.purpose`, "用途说明 1–200 字符");
			return null;
		}
		return { purpose };
	}

	readOverlay(value: unknown): Record<string, unknown> | null {
		if (value === undefined) return null;
		if (!lintIsObject(value)) {
			this.invalid("contributes.overlay");
			return null;
		}
		this.rejectUnknownKeys(value, OVERLAY_KEYS, "contributes.overlay");
		const purpose = typeof value.purpose === "string" ? value.purpose.trim() : "";
		if (!purpose || purpose.length > 200) {
			this.invalid("contributes.overlay.purpose", "用途说明 1–200 字符");
		}
		if (!Array.isArray(value.surfaces) || value.surfaces.length < 1 || value.surfaces.length > MAX_OVERLAY_SURFACES) {
			this.invalid("contributes.overlay.surfaces", `需 1–${MAX_OVERLAY_SURFACES} 个浮层`);
			return null;
		}
		const surfaces: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.surfaces.forEach((surface, index) => {
			const itemPath = `contributes.overlay.surfaces[${index}]`;
			if (!lintIsObject(surface)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			this.rejectUnknownKeys(surface, OVERLAY_SURFACE_KEYS, itemPath);
			const id = typeof surface.id === "string" && LOCAL_ID.test(surface.id) ? surface.id : null;
			const page =
				typeof surface.page === "string" &&
				isSafeRelativePath(surface.page) &&
				/\.(html|htm)$/i.test(surface.page)
					? surface.page
					: null;
			const width = surface.width === undefined ? 240 : Number(surface.width);
			const height = surface.height === undefined ? 320 : Number(surface.height);
			const draggable = surface.draggable === undefined ? true : surface.draggable;
			const snap = surface.snap === undefined ? "none" : surface.snap;
			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			if (!page) {
				this.invalid(`${itemPath}.page`, "必须是包内 .html / .htm 的相对路径");
				ok = false;
			}
			if (!Number.isInteger(width) || width < 48 || width > 720) {
				this.invalid(`${itemPath}.width`, "宽度 48–720 dp");
				ok = false;
			}
			if (!Number.isInteger(height) || height < 48 || height > 1200) {
				this.invalid(`${itemPath}.height`, "高度 48–1200 dp");
				ok = false;
			}
			if (typeof draggable !== "boolean") {
				this.invalid(`${itemPath}.draggable`);
				ok = false;
			}
			if (!["none", "x", "y", "both"].includes(String(snap))) {
				this.invalid(`${itemPath}.snap`, "snap 只能是 none / x / y / both");
				ok = false;
			}
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.overlay.surfaces.${id}`, "浮层 id 重复");
				ok = false;
			}
			if (id && page) {
				seen.add(id);
				surfaces.push({
					id,
					page,
					...(width !== 240 ? { width } : {}),
					...(height !== 320 ? { height } : {}),
					...(draggable !== true ? { draggable } : {}),
					...(snap !== "none" ? { snap } : {}),
				});
			}
		});
		return ok ? { purpose, surfaces } : null;
	}

	readProviders(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.providers", "必须是数组");
			return null;
		}
		if (value.length > MAX_PROVIDERS) {
			this.invalid("contributes.providers", `最多 ${MAX_PROVIDERS} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.providers[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			this.rejectUnknownKeys(item, PROVIDER_KEYS, itemPath);
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			const name = item.name === undefined ? null : this.readLocalized(item.name, `${itemPath}.name`, MAX_NAME);
			const description =
				item.description === undefined
					? null
					: this.readLocalized(item.description, `${itemPath}.description`, MAX_DESCRIPTION);
			const format = item.format;
			const baseUrl = this.readHttpUrl(item.baseUrl, `${itemPath}.baseUrl`);
			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			if (!name || !name.ok) {
				this.invalid(`${itemPath}.name`);
				ok = false;
			}
			if (!description || !description.ok) {
				this.invalid(`${itemPath}.description`);
				ok = false;
			}
			if (format !== "openai") {
				this.invalid(`${itemPath}.format`, "清单提供商只接受 format: \"openai\"");
				ok = false;
			}
			if (!baseUrl) ok = false;
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.providers.${id}`, "同一类型内 id 重复");
				ok = false;
			}
			if (id && name?.ok && description?.ok && baseUrl && format === "openai") {
				seen.add(id);
				result.push({ id, name: name.value, description: description.value, format: "openai", baseUrl });
			}
		});
		return ok ? result : null;
	}

	readHttpUrl(value: unknown, pathValue: string): string | null {
		if (typeof value !== "string") {
			this.invalid(pathValue);
			return null;
		}
		const text = value.trim();
		if (!text || text.length > 2048) {
			this.invalid(pathValue, "地址 1–2048 字符");
			return null;
		}
		try {
			const url = new URL(text);
			if (
				(url.protocol !== "http:" && url.protocol !== "https:") ||
				!url.hostname ||
				url.username ||
				url.password
			) {
				this.invalid(pathValue, "必须是 http(s) 绝对地址，且不能带账号信息");
				return null;
			}
		} catch {
			this.invalid(pathValue, "不是合法 URL");
			return null;
		}
		return text;
	}

	readLanguages(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.languages", "必须是数组");
			return null;
		}
		if (value.length > MAX_LANGUAGES) {
			this.invalid("contributes.languages", `最多 ${MAX_LANGUAGES} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		const scopes = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.languages[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			this.rejectUnknownKeys(item, LANGUAGE_KEYS, itemPath);
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			const name = item.name === undefined ? null : this.readLocalized(item.name, `${itemPath}.name`, MAX_NAME);
			const scopeName = typeof item.scopeName === "string" && SCOPE_NAME.test(item.scopeName) ? item.scopeName : null;
			const grammar =
				typeof item.grammar === "string" &&
				isSafeRelativePath(item.grammar) &&
				item.grammar.toLowerCase().endsWith(".json")
					? item.grammar
					: null;
			const extensions = this.readStringArray(item.extensions, `${itemPath}.extensions`, FILE_EXTENSION);
			const filenames = this.readStringArray(item.filenames, `${itemPath}.filenames`, FILE_NAME);
			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			if (!name || !name.ok) {
				this.invalid(`${itemPath}.name`);
				ok = false;
			}
			if (!scopeName || !/^(source|text)\./.test(scopeName)) {
				this.invalid(`${itemPath}.scopeName`, "TextMate scope 需以 source. 或 text. 开头");
				ok = false;
			}
			if (!grammar) {
				this.invalid(`${itemPath}.grammar`, "必须是包内 .json 语法文件");
				ok = false;
			}
			if (extensions.length === 0 && filenames.length === 0) {
				this.invalid(itemPath, "extensions 与 filenames 至少提供一个");
				ok = false;
			}
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.languages.${id}`, "同一类型内 id 重复");
				ok = false;
			}
			if (scopeName && scopes.has(scopeName)) {
				this.err("DUPLICATE_ID", `${itemPath}.scopeName`, "同一插件内 scope 不能重复");
				ok = false;
			}
			if (id && name?.ok && scopeName && grammar) {
				seen.add(id);
				scopes.add(scopeName);
				result.push({
					id,
					name: name.value,
					scopeName,
					grammar,
					...(extensions.length ? { extensions } : {}),
					...(filenames.length ? { filenames } : {}),
				});
			}
		});
		return ok ? result : null;
	}

	readCompletions(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.completions", "必须是数组");
			return null;
		}
		if (value.length > MAX_COMPLETIONS) {
			this.invalid("contributes.completions", `最多 ${MAX_COMPLETIONS} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.completions[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			this.rejectUnknownKeys(item, COMPLETION_KEYS, itemPath);
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			const file =
				typeof item.file === "string" && isSafeRelativePath(item.file) && item.file.toLowerCase().endsWith(".json")
					? item.file
					: null;
			const extensions = this.readStringArray(item.extensions, `${itemPath}.extensions`, FILE_EXTENSION);
			const filenames = this.readStringArray(item.filenames, `${itemPath}.filenames`, FILE_NAME);
			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			if (!file) {
				this.invalid(`${itemPath}.file`, "必须是包内 .json 词表");
				ok = false;
			}
			if (extensions.length === 0 && filenames.length === 0) {
				this.invalid(itemPath, "extensions 与 filenames 至少提供一个");
				ok = false;
			}
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.completions.${id}`, "同一类型内 id 重复");
				ok = false;
			}
			if (id && file) {
				seen.add(id);
				result.push({
					id,
					file,
					...(extensions.length ? { extensions } : {}),
					...(filenames.length ? { filenames } : {}),
				});
			}
		});
		return ok ? result : null;
	}

	readLanguageServers(value: unknown): Record<string, unknown>[] | null {
		if (value === undefined) return [];
		if (!Array.isArray(value)) {
			this.invalid("contributes.languageServers", "必须是数组");
			return null;
		}
		if (value.length > MAX_LANGUAGE_SERVERS) {
			this.invalid("contributes.languageServers", `最多 ${MAX_LANGUAGE_SERVERS} 项`);
			return null;
		}
		const result: Record<string, unknown>[] = [];
		const seen = new Set<string>();
		let ok = true;
		value.forEach((item, index) => {
			const itemPath = `contributes.languageServers[${index}]`;
			if (!lintIsObject(item)) {
				this.invalid(itemPath);
				ok = false;
				return;
			}
			this.rejectUnknownKeys(item, LANGUAGE_SERVER_KEYS, itemPath);
			const id = typeof item.id === "string" && LOCAL_ID.test(item.id) ? item.id : null;
			const name = item.name === undefined ? null : this.readLocalized(item.name, `${itemPath}.name`, MAX_NAME);
			const languageId =
				typeof item.languageId === "string" && LSP_PROGRAM.test(item.languageId) ? item.languageId : null;
			const extensions = this.readStringArray(item.extensions, `${itemPath}.extensions`, FILE_EXTENSION);
			const filenames = this.readStringArray(item.filenames, `${itemPath}.filenames`, FILE_NAME);
			const command = this.readLspCommand(item.command, `${itemPath}.command`);
			const install =
				item.install === undefined ? null : this.readInstallCommand(item.install, `${itemPath}.install`);
			if (!id) {
				this.invalid(`${itemPath}.id`);
				ok = false;
			}
			if (!name || !name.ok) {
				this.invalid(`${itemPath}.name`);
				ok = false;
			}
			if (!languageId) {
				this.invalid(`${itemPath}.languageId`, "LSP languageId，如 go / typescriptreact");
				ok = false;
			}
			if (extensions.length === 0 && filenames.length === 0) {
				this.invalid(itemPath, "extensions 与 filenames 至少提供一个");
				ok = false;
			}
			if (!command) ok = false;
			if (item.install !== undefined && !install) ok = false;
			for (const key of ["initializationOptions", "settings"] as const) {
				if (item[key] !== undefined && !this.isSmallJson(item[key], `${itemPath}.${key}`)) ok = false;
			}
			if (id && seen.has(id)) {
				this.err("DUPLICATE_ID", `contributes.languageServers.${id}`, "同一类型内 id 重复");
				ok = false;
			}
			if (id && name?.ok && languageId && command) {
				seen.add(id);
				result.push({
					id,
					name: name.value,
					languageId,
					...(extensions.length ? { extensions } : {}),
					...(filenames.length ? { filenames } : {}),
					command,
					...(install ? { install } : {}),
					...(item.initializationOptions !== undefined
						? { initializationOptions: item.initializationOptions }
						: {}),
					...(item.settings !== undefined ? { settings: item.settings } : {}),
				});
			}
		});
		return ok ? result : null;
	}

	readLspCommand(value: unknown, pathValue: string): string[] | null {
		if (!Array.isArray(value) || value.length === 0 || value.length > 16) {
			this.invalid(pathValue, "command 需 1–16 段");
			return null;
		}
		const parts: string[] = [];
		for (const [index, part] of value.entries()) {
			if (typeof part !== "string" || !part || part.length > 200 || hasControlChars(part)) {
				this.invalid(`${pathValue}[${index}]`, "每段 1–200 字符且不含控制字符");
				continue;
			}
			if (index === 0 && !LSP_PROGRAM.test(part)) {
				this.invalid(`${pathValue}[0]`, "首项必须是容器 PATH 中的简单命令名，不能是路径");
				continue;
			}
			if (index > 0 && /[/\\]|\.\./.test(part)) {
				this.invalid(`${pathValue}[${index}]`, "参数不能包含 / \\ 或 ..");
				continue;
			}
			parts.push(part);
		}
		return parts.length === value.length ? parts : null;
	}

	readInstallCommand(value: unknown, pathValue: string): string[] | null {
		if (!Array.isArray(value) || value.length === 0 || value.length > 16) {
			this.invalid(pathValue, "install 需 1–16 段");
			return null;
		}
		const parts: string[] = [];
		for (const [index, part] of value.entries()) {
			if (typeof part !== "string" || !part || part.length > 200 || hasControlChars(part) || part.includes("..")) {
				this.invalid(`${pathValue}[${index}]`, "每段 1–200 字符，不含控制字符与 ..");
				continue;
			}
			if (index === 0 && !PACKAGE_MANAGERS.has(part)) {
				this.invalid(`${pathValue}[0]`, `首项必须是受支持的包管理器：${[...PACKAGE_MANAGERS].join(" / ")}`);
				continue;
			}
			parts.push(part);
		}
		return parts.length === value.length ? parts : null;
	}

	isSmallJson(value: unknown, pathValue: string): boolean {
		if (!lintIsObject(value)) {
			this.invalid(pathValue, "必须是 JSON 对象");
			return false;
		}
		const size = utf8Length(JSON.stringify(value));
		if (size > 32 * 1024) {
			this.invalid(pathValue, "序列化后不能超过 32 KiB");
			return false;
		}
		return true;
	}

	readHtmlPath(value: unknown, pathValue: string): string | null {
		if (value === undefined) return null;
		if (typeof value !== "string" || !isSafeRelativePath(value) || !/\.(html|htm)$/i.test(value)) {
			this.invalid(pathValue, "必须是包内 .html / .htm 的相对路径");
			return null;
		}
		return value;
	}

	readStyleTokens(value: unknown, pathValue: string): Record<string, unknown> | null {
		if (value === undefined) return null;
		if (!lintIsObject(value)) {
			this.invalid(pathValue);
			return null;
		}
		let ok = true;
		const result: Record<string, unknown> = {};
		for (const [key, raw] of Object.entries(value)) {
			const fieldPath = `${pathValue}.${key}`;
			const range = STYLE_TOKEN_RANGES[key];
			if (range) {
				const number = typeof raw === "number" ? raw : Number.NaN;
				if (!Number.isInteger(number) || number < range[0] || number > range[1]) {
					this.invalid(fieldPath, `${key} 需为 ${range[0]}–${range[1]} 的整数`);
					ok = false;
				} else {
					result[key] = number;
				}
				continue;
			}
			if (STYLE_TOKEN_COLORS.has(key)) {
				const text = typeof raw === "string" ? raw.trim() : "";
				if (!text || (!SEMANTIC_COLORS.has(text) && !HEX_COLOR.test(text))) {
					this.invalid(fieldPath, "颜色需为语义令牌名或 #RRGGBB / #AARRGGBB");
					ok = false;
				} else {
					result[key] = text;
				}
				continue;
			}
			if (key === "userBubbleStyle" || key === "assistantBubbleStyle") {
				if (typeof raw !== "string" || !STYLE_TOKEN_BUBBLE_STYLES.has(raw)) {
					this.invalid(
						fieldPath,
						`气泡样式需为 ${[...STYLE_TOKEN_BUBBLE_STYLES].join(" / ")} 之一`,
					);
					ok = false;
				} else {
					result[key] = raw;
				}
				continue;
			}
			this.unsupported(fieldPath, "未知样式令牌");
			ok = false;
		}
		return ok ? result : null;
	}
}

function formatSemVer(version: SemVer): string {
	const base = `${version.major}.${version.minor}.${version.patch}`;
	return version.prerelease.length ? `${base}-${version.prerelease.join(".")}` : base;
}

/** 校验单个清单对象，不读文件。 */
export function lintManifest(raw: unknown, options: LintOptions = {}): {
	errors: Issue[];
	warnings: Issue[];
	notes: Issue[];
	manifest: NormalizedManifest | null;
} {
	const hostApi = parseSemVer(options.hostApi ?? PLUGIN_API_VERSION) ?? parseSemVer(PLUGIN_API_VERSION)!;
	const validator = new Validator(hostApi);
	const manifest = validator.read(raw);
	if (manifest) addCompatibilityNotes(validator, manifest);
	return {
		errors: validator.errors,
		warnings: validator.warnings,
		notes: validator.notes,
		manifest,
	};
}

function addCompatibilityNotes(validator: Validator, manifest: NormalizedManifest): void {
	const contributes = (manifest.contributes ?? {}) as Record<string, unknown>;
	const api = String((manifest.engines as Record<string, unknown> | undefined)?.pluginApi ?? "");
	const needs11 =
		(Array.isArray(contributes.executionBackends) && contributes.executionBackends.length > 0) ||
		(Array.isArray(contributes.workflows) && contributes.workflows.length > 0) ||
		(Array.isArray(contributes.dashboards) && contributes.dashboards.length > 0) ||
		(Array.isArray(contributes.modes) && contributes.modes.length > 0) ||
		(Array.isArray(contributes.sessions) && contributes.sessions.length > 0) ||
		(Array.isArray(contributes.themes) && contributes.themes.length > 0) ||
		(Array.isArray(contributes.languages) && contributes.languages.length > 0) ||
		(Array.isArray(contributes.completions) && contributes.completions.length > 0) ||
		(Array.isArray(contributes.languageServers) && contributes.languageServers.length > 0) ||
		(Array.isArray(contributes.uiEntries) &&
			(contributes.uiEntries as Record<string, unknown>[]).some((entry) => entry.when !== undefined));
	if (needs11 && /^\^1\.0\.0$|^~1\.0\.0$|^1\.0\.0$/.test(api.trim())) {
		validator.warn(
			"API_RANGE_TOO_LOW",
			"engines.pluginApi",
			"使用了 1.1.0 才有的能力，建议把 pluginApi 提到 ^1.1.0",
			"旧版宿主会把 executionBackends / workflows / dashboards / modes / sessions / themes / languages / completions / languageServers / when 当作未知字段拒绝安装",
		);
	}
	const hasProvider = Array.isArray(contributes.providers) && contributes.providers.length > 0;
	if (hasProvider) {
		validator.note(
			"PROVIDERS_MANIFEST",
			"contributes.providers",
			"清单 providers 仍被接受，但 format 只允许 openai；anthropic / gemini 等请用运行时 host.providers.register",
		);
	}
}

/* ------------------------------------------------------------------ *
 * 文件与包审计
 * ------------------------------------------------------------------ */

type FileRef = { path: string; limit: number; kind: string; jsonCheck?: "schema" | "mcp" | "completion" | "theme" };

function collectFileRefs(manifest: NormalizedManifest): FileRef[] {
	const refs: FileRef[] = [];
	const contributes = (manifest.contributes ?? {}) as Record<string, any>;
	if (typeof manifest.icon === "string" && /\.(png|webp)$/i.test(manifest.icon)) {
		refs.push({ path: manifest.icon, limit: FILE_LIMITS.icon, kind: "icon" });
	}
	const runtime = manifest.runtime as Record<string, any> | undefined;
	if (runtime) {
		refs.push({ path: String(runtime.entry), limit: FILE_LIMITS.runtime, kind: "runtime" });
		if (runtime.dependencies?.file) {
			refs.push({ path: String(runtime.dependencies.file), limit: FILE_LIMITS.content, kind: "dependencies" });
		}
	}
	for (const item of contributes.skills ?? []) {
		refs.push({ path: String(item.file), limit: FILE_LIMITS.content, kind: "skill" });
	}
	for (const item of contributes.agents ?? []) {
		refs.push({ path: String(item.file), limit: FILE_LIMITS.content, kind: "agent" });
	}
	for (const item of contributes.mcp ?? []) {
		refs.push({ path: String(item.file), limit: FILE_LIMITS.mcp, kind: "mcp", jsonCheck: "mcp" });
	}
	for (const item of contributes.tools ?? []) {
		refs.push({ path: String(item.inputSchema), limit: FILE_LIMITS.schema, kind: "schema", jsonCheck: "schema" });
	}
	for (const item of contributes.completions ?? []) {
		refs.push({ path: String(item.file), limit: FILE_LIMITS.completion, kind: "completion", jsonCheck: "completion" });
	}
	for (const item of contributes.languages ?? []) {
		refs.push({ path: String(item.grammar), limit: FILE_LIMITS.grammar, kind: "grammar" });
	}
	for (const item of contributes.modes ?? []) {
		if (item.prompt) refs.push({ path: String(item.prompt), limit: FILE_LIMITS.content, kind: "modePrompt" });
	}
	for (const item of contributes.workspaceTools ?? []) {
		refs.push({ path: String(item.pageFile), limit: FILE_LIMITS.workspaceToolPage, kind: "page" });
	}
	for (const item of contributes.themes ?? []) {
		refs.push({ path: String(item.file), limit: FILE_LIMITS.theme, kind: "theme", jsonCheck: "theme" });
	}
	for (const item of contributes.uiEntries ?? []) {
		if (item.page) refs.push({ path: String(item.page), limit: FILE_LIMITS.page, kind: "page" });
	}
	for (const surface of contributes.overlay?.surfaces ?? []) {
		refs.push({ path: String(surface.page), limit: FILE_LIMITS.page, kind: "page" });
	}
	const configPage = contributes.configPage ?? manifest.configPage;
	if (typeof configPage === "string") {
		refs.push({ path: configPage, limit: FILE_LIMITS.page, kind: "page" });
	}
	return refs;
}

function checkJsonContent(filePath: string, ref: FileRef, dir: string, errors: Issue[], warnings: Issue[]): void {
	let text: string;
	try {
		text = readFileSync(filePath, "utf8");
	} catch (error) {
		errors.push({ code: "FILE_MISSING", path: ref.path, message: `读取失败：${String(error)}` });
		return;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		errors.push({ code: "CONTENT_INVALID", path: ref.path, message: `不是合法 JSON：${String(error)}` });
		return;
	}
	if (ref.jsonCheck === "schema") {
		if (!lintIsObject(parsed) || parsed.type !== "object") {
			errors.push({
				code: "CONTENT_INVALID",
				path: ref.path,
				message: "工具 inputSchema 的根必须是 {\"type\": \"object\"} 的 JSON Schema",
			});
		}
	}
	if (ref.jsonCheck === "mcp") {
		const servers = lintIsObject(parsed) ? parsed.mcpServers : undefined;
		if (!lintIsObject(servers) || Object.keys(servers).length === 0) {
			errors.push({ code: "CONTENT_INVALID", path: ref.path, message: "MCP 配置缺少非空 mcpServers 对象" });
		}
	}
	if (ref.jsonCheck === "completion") {
		const words = lintIsObject(parsed) ? parsed.words : undefined;
		if (!Array.isArray(words) || words.length === 0) {
			errors.push({ code: "CONTENT_INVALID", path: ref.path, message: "补全词表缺少非空 words 数组" });
			return;
		}
		if (words.length > 2000) {
			warnings.push({ code: "WORD_LIMIT", path: ref.path, message: "单份词表最多 2000 项，超出会被截断" });
		}
		const seen = new Set<string>();
		for (const word of words) {
			if (typeof word !== "string" || !word || word.length > 64 || /\s/.test(word)) {
				errors.push({
					code: "CONTENT_INVALID",
					path: ref.path,
					message: "words 每项需为不含空白、长度 ≤ 64 的字符串",
				});
				break;
			}
			if (seen.has(word)) warnings.push({ code: "WORD_DUPLICATE", path: ref.path, message: `重复词条：${word}` });
			seen.add(word);
		}
	}
	if (ref.jsonCheck === "theme") checkThemeSpec(parsed, ref, dir, errors);
}

const THEME_COLOR = /^#[0-9a-fA-F]{6}$/;
const THEME_ICON_KEY = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;
const FEATHER_ICON_NAMES = new Set([
	"activity", "airplay", "alert-circle", "alert-octagon", "alert-triangle", "align-center", "align-justify",
	"align-left", "align-right", "anchor", "aperture", "archive", "arrow-down", "arrow-down-circle",
	"arrow-down-left", "arrow-down-right", "arrow-left", "arrow-left-circle", "arrow-right",
	"arrow-right-circle", "arrow-up", "arrow-up-circle", "arrow-up-left", "arrow-up-right", "at-sign", "award",
	"bar-chart", "bar-chart-2", "battery", "battery-charging", "bell", "bell-off", "bluetooth", "bold", "book",
	"book-open", "bookmark", "box", "briefcase", "calendar", "camera", "camera-off", "cast", "check",
	"check-circle", "check-square", "chevron-down", "chevron-left", "chevron-right", "chevron-up",
	"chevrons-down", "chevrons-left", "chevrons-right", "chevrons-up", "chrome", "circle", "clipboard",
	"clock", "cloud", "cloud-drizzle", "cloud-lightning", "cloud-off", "cloud-rain", "cloud-snow", "code",
	"codepen", "codesandbox", "coffee", "columns", "command", "compass", "copy", "corner-down-left",
	"corner-down-right", "corner-left-down", "corner-left-up", "corner-right-down", "corner-right-up",
	"corner-up-left", "corner-up-right", "cpu", "credit-card", "crop", "crosshair", "database", "delete",
	"disc", "divide", "divide-circle", "divide-square", "dollar-sign", "download", "download-cloud",
	"dribbble", "droplet", "edit", "edit-2", "edit-3", "external-link", "eye", "eye-off", "facebook",
	"fast-forward", "feather", "figma", "file", "file-minus", "file-plus", "file-text", "film", "filter",
	"flag", "folder", "folder-minus", "folder-plus", "framer", "frown", "gift", "git-branch", "git-commit",
	"git-merge", "git-pull-request", "github", "gitlab", "globe", "grid", "hard-drive", "hash", "headphones",
	"heart", "help-circle", "hexagon", "home", "image", "inbox", "info", "instagram", "italic", "key",
	"layers", "layout", "life-buoy", "link", "link-2", "linkedin", "list", "loader", "lock", "log-in",
	"log-out", "mail", "map", "map-pin", "maximize", "maximize-2", "meh", "menu", "message-circle",
	"message-square", "mic", "mic-off", "minimize", "minimize-2", "minus", "minus-circle", "minus-square",
	"monitor", "moon", "more-horizontal", "more-vertical", "mouse-pointer", "move", "music", "navigation",
	"navigation-2", "octagon", "package", "paperclip", "pause", "pause-circle", "pen-tool", "percent", "phone",
	"phone-call", "phone-forwarded", "phone-incoming", "phone-missed", "phone-off", "phone-outgoing",
	"pie-chart", "play", "play-circle", "plus", "plus-circle", "plus-square", "pocket", "power", "printer",
	"radio", "refresh-ccw", "refresh-cw", "repeat", "rewind", "rotate-ccw", "rotate-cw", "rss", "save",
	"scissors", "search", "send", "server", "settings", "share", "share-2", "shield", "shield-off",
	"shopping-bag", "shopping-cart", "shuffle", "sidebar", "skip-back", "skip-forward", "slack", "slash",
	"sliders", "smartphone", "smile", "speaker", "square", "star", "stop-circle", "sun", "sunrise", "sunset",
	"tablet", "tag", "target", "terminal", "thermometer", "thumbs-down", "thumbs-up", "toggle-left",
	"toggle-right", "tool", "trash", "trash-2", "trello", "trending-down", "trending-up", "triangle", "truck",
	"tv", "twitch", "twitter", "type", "umbrella", "underline", "unlock", "upload", "upload-cloud", "user",
	"user-check", "user-minus", "user-plus", "user-x", "users", "video", "video-off", "voicemail", "volume",
	"volume-1", "volume-2", "volume-x", "watch", "wifi", "wifi-off", "wind", "x", "x-circle", "x-octagon",
	"x-square", "youtube", "zap", "zap-off", "zoom-in", "zoom-out",
]);

const LUCIDE_SUPPLEMENT_ICON_NAMES = new Set([
	"atom", "badge-check", "clipboard-paste", "construction", "lightbulb",
	"megaphone", "octagon-alert", "pin", "pin-off", "sparkles",
]);

const THEME_GLYPH_KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function normalizeFeatherGlyphName(raw: string): string {
	let out = "";
	for (const ch of raw.trim()) {
		if (ch === "_" || ch === " " || ch === "-") out += "-";
		else if (ch >= "A" && ch <= "Z") out += "-" + ch.toLowerCase();
		else if (ch >= "0" && ch <= "9") out += "-" + ch;
		else out += ch;
	}
	return out.replace(/-+/g, "-").replace(/^-+|-+$/g, "");
}
const THEME_EDITOR_COLORS = [
	"background", "foreground", "comment", "string", "keyword", "number",
	"function", "type", "variable", "constant", "operator",
];

function themeColorLuminance(hex: string): number {
	const channels = [1, 3, 5].map((start) => {
		const value = parseInt(hex.slice(start, start + 2), 16) / 255;
		return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
	});
	return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function checkThemeAsset(dir: string, relative: string, extensions: string[], limit: number): string | null {
	if (
		typeof relative !== "string" || relative.length < 1 || relative.length > 200 ||
		relative.includes("\\") || /[\u0000-\u001f\u007f]/.test(relative)
	) return "资产路径不安全";
	const parts = relative.split("/");
	if (parts.length > 8 || parts.some((part) => part === "" || part === "." || part === "..")) return "资产路径不安全";
	const target = path.resolve(dir, relative);
	const root = path.resolve(dir);
	if (target !== root && !target.startsWith(root + path.sep)) return "资产路径逃出插件目录";
	if (!extensions.includes(path.extname(target).slice(1).toLowerCase())) return `资产扩展名必须是 ${extensions.join(" / ")}`;
	try {
		const stats = statSync(target);
		if (!stats.isFile() || stats.size < 1 || stats.size > limit) return "资产不存在、为空或超过大小上限";
	} catch {
		return "资产文件不存在";
	}
	return null;
}

function checkThemeSpec(parsed: unknown, ref: FileRef, dir: string, errors: Issue[]): void {
	const fail = (message: string) => errors.push({ code: "CONTENT_INVALID", path: ref.path, message: `主题包：${message}` });
	if (!lintIsObject(parsed)) {
		fail("必须是 JSON 对象");
		return;
	}
	const allowed = new Set(["schemaVersion", "name", "app", "icons", "glyphs", "iconColors", "terminal", "editor", "background"]);
	for (const key of Object.keys(parsed)) if (!allowed.has(key)) fail(`不支持的字段 ${key}`);
	if (parsed.schemaVersion !== 1) fail("schemaVersion 必须为 1");
	if (typeof parsed.name !== "string" || !parsed.name.trim() || parsed.name.length > 80 || /[\u0000-\u001f\u007f]/.test(parsed.name)) {
		fail("name 必须是 1–80 字符且无控制字符");
	}
	const checkColors = (obj: unknown, keys: string[] | null, label: string) => {
		if (!lintIsObject(obj)) {
			fail(`${label} 必须是对象`);
			return false;
		}
		if (keys) {
			for (const key of keys) {
				if (typeof obj[key] !== "string" || !THEME_COLOR.test(obj[key] as string)) fail(`${label}.${key} 必须是 #RRGGBB`);
				else if (key === "background") {
					const lum = themeColorLuminance(obj[key] as string);
					if (label.includes("light") && lum < 0.5) fail(`${label}.background 亮度必须 ≥ 0.5`);
					if (label.includes("dark") && lum >= 0.5) fail(`${label}.background 亮度必须 < 0.5`);
				}
			}
		} else {
			for (const [key, value] of Object.entries(obj)) {
				if (typeof value !== "string" || !THEME_COLOR.test(value)) fail(`${label}.${key} 必须是 #RRGGBB`);
			}
		}
		return true;
	};
	let supplies = false;
	if (parsed.app !== undefined) {
		supplies = true;
		if (!lintIsObject(parsed.app)) fail("app 必须是对象");
		else {
			const seeds = ["primary", "secondary", "tertiary", "background", "surface", "surfaceVariant", "onSurface", "onSurfaceVariant", "outline", "outlineVariant"];
			for (const mode of ["light", "dark"]) {
				if (!lintIsObject(parsed.app[mode])) fail(`app.${mode} 必须是对象`);
				else checkColors(parsed.app[mode], seeds, `app.${mode}`);
			}
		}
	}
	if (parsed.icons !== undefined) {
		if (!lintIsObject(parsed.icons)) fail("icons 必须是对象");
		else {
			const entries = Object.entries(parsed.icons);
			if (entries.length > 0) supplies = true;
			if (entries.length > 256) fail("icons 最多 256 项");
			for (const [key, icon] of entries) {
				if (key.length > 80 || !THEME_ICON_KEY.test(key)) fail(`icons.${key} 键名不合法`);
				if (!lintIsObject(icon)) {
					fail(`icons.${key} 必须是对象`);
					continue;
				}
				for (const field of ["file", "lightColor", "darkColor"]) {
					if (icon[field] !== undefined && typeof icon[field] !== "string") fail(`icons.${key}.${field} 必须是字符串`);
				}
				if (icon.file === undefined && icon.lightColor === undefined && icon.darkColor === undefined) fail(`icons.${key} 至少要 file / lightColor / darkColor 之一`);
				for (const field of ["lightColor", "darkColor"]) {
					if (icon[field] !== undefined && !THEME_COLOR.test(icon[field] as string)) fail(`icons.${key}.${field} 必须是 #RRGGBB`);
				}
				if (typeof icon.file === "string") {
					const problem = checkThemeAsset(dir, icon.file, ["png", "webp"], FILE_LIMITS.themeIcon);
					if (problem) fail(`icons.${key}.file ${problem}`);
				}
			}
		}
	}
	if (parsed.glyphs !== undefined) {
		if (!lintIsObject(parsed.glyphs)) fail("glyphs 必须是对象");
		else {
			const entries = Object.entries(parsed.glyphs);
			if (entries.length > 0) supplies = true;
			if (entries.length > 256) fail("glyphs 最多 256 项");
			const seenGlyphs = new Set<string>();
			for (const [rawKey, icon] of entries) {
				const key = rawKey === "*" ? "*" : normalizeFeatherGlyphName(rawKey);
				if (key.length > 80 || (key !== "*" && !THEME_GLYPH_KEY.test(key))) fail(`glyphs.${rawKey} 键名不合法`);
				else if (key !== "*" && !FEATHER_ICON_NAMES.has(key) && !LUCIDE_SUPPLEMENT_ICON_NAMES.has(key)) fail(`glyphs.${rawKey} 不是内置图形名`);
				if (seenGlyphs.has(key)) fail(`glyphs.${rawKey} 归一化后与其它键重复`);
				seenGlyphs.add(key);
				if (!lintIsObject(icon)) {
					fail(`glyphs.${rawKey} 必须是对象`);
					continue;
				}
				for (const field of ["file", "lightColor", "darkColor"]) {
					if (icon[field] !== undefined && typeof icon[field] !== "string") fail(`glyphs.${rawKey}.${field} 必须是字符串`);
				}
				if (icon.file === undefined && icon.lightColor === undefined && icon.darkColor === undefined) fail(`glyphs.${rawKey} 至少要 file / lightColor / darkColor 之一`);
				for (const field of ["lightColor", "darkColor"]) {
					if (icon[field] !== undefined && !THEME_COLOR.test(icon[field] as string)) fail(`glyphs.${rawKey}.${field} 必须是 #RRGGBB`);
				}
				if (typeof icon.file === "string") {
					const problem = checkThemeAsset(dir, icon.file, ["png", "webp"], FILE_LIMITS.themeIcon);
					if (problem) fail(`glyphs.${rawKey}.file ${problem}`);
				}
			}
		}
	}
	if (parsed.iconColors !== undefined) {
		if (!lintIsObject(parsed.iconColors)) fail("iconColors 必须是对象");
		else {
			const modes = ["light", "dark"].filter((mode) => parsed.iconColors[mode] !== undefined);
			if (modes.length === 0) fail("iconColors 至少要有 light 或 dark");
			else supplies = true;
			let hasRoleColor = false;
			for (const mode of modes) {
				const group = parsed.iconColors[mode];
				if (!lintIsObject(group)) fail(`iconColors.${mode} 必须是对象`);
				else {
					for (const [key, value] of Object.entries(group)) {
						if (!["normal", "muted", "selected"].includes(key)) fail(`iconColors.${mode}.${key} 不支持`);
						else if (typeof value !== "string" || !THEME_COLOR.test(value)) fail(`iconColors.${mode}.${key} 必须是 #RRGGBB`);
						else hasRoleColor = true;
					}
				}
			}
			if (modes.length > 0 && !hasRoleColor) fail("iconColors 至少要填写一个角色色");
		}
	}
	if (parsed.terminal !== undefined) {
		supplies = true;
		if (!lintIsObject(parsed.terminal)) fail("terminal 必须是对象");
		else {
			for (const key of ["background", "foreground", "cursor"]) {
				if (typeof parsed.terminal[key] !== "string" || !THEME_COLOR.test(parsed.terminal[key] as string)) fail(`terminal.${key} 必须是 #RRGGBB`);
			}
			const ansi = parsed.terminal.ansi;
			if (!Array.isArray(ansi) || ansi.length !== 16) fail("terminal.ansi 必须恰好 16 个颜色");
			else ansi.forEach((color, index) => {
				if (typeof color !== "string" || !THEME_COLOR.test(color)) fail(`terminal.ansi[${index}] 必须是 #RRGGBB`);
			});
		}
	}
	if (parsed.editor !== undefined) {
		supplies = true;
		if (!lintIsObject(parsed.editor)) fail("editor 必须是对象");
		else {
			const modes = ["light", "dark"].filter((mode) => parsed.editor[mode] !== undefined);
			if (modes.length === 0) fail("editor 至少要有 light 或 dark");
			for (const mode of modes) {
				const palette = parsed.editor[mode];
				if (!lintIsObject(palette)) {
					fail(`editor.${mode} 必须是对象`);
					continue;
				}
				for (const key of [...THEME_EDITOR_COLORS, "selection"]) {
					if (key === "selection" && palette[key] === undefined) continue;
					if (typeof palette[key] !== "string" || !THEME_COLOR.test(palette[key] as string)) fail(`editor.${mode}.${key} 必须是 #RRGGBB`);
				}
				if (typeof palette.background === "string" && THEME_COLOR.test(palette.background)) {
					const lum = themeColorLuminance(palette.background);
					if (mode === "light" && lum < 0.5) fail("editor.light.background 亮度必须 ≥ 0.5");
					if (mode === "dark" && lum >= 0.5) fail("editor.dark.background 亮度必须 < 0.5");
				}
			}
		}
	}
	if (parsed.background !== undefined) {
		supplies = true;
		if (!lintIsObject(parsed.background)) fail("background 必须是对象");
		else {
			if (typeof parsed.background.file !== "string") fail("background.file 必须是字符串");
			else {
				const problem = checkThemeAsset(dir, parsed.background.file, ["png", "webp", "jpg", "jpeg"], FILE_LIMITS.themeBackground);
				if (problem) fail(`background.file ${problem}`);
			}
			if (parsed.background.opacity !== undefined) {
				const opacity = parsed.background.opacity;
				if (typeof opacity !== "number" || !Number.isFinite(opacity) || opacity < 0 || opacity > 0.2) fail("background.opacity 必须在 0–0.2");
			}
		}
	}
	if (!supplies) fail("至少要提供 app / icons / glyphs / iconColors / terminal / editor / background 之一");
}

function walkPackage(dir: string): { files: { path: string; bytes: number }[]; skipped: string[] } {
	const files: { path: string; bytes: number }[] = [];
	const skipped: string[] = [];
	const visit = (current: string, relative: string): void => {
		const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (SKIPPED_DIRS.has(entry.name)) {
					skipped.push(childRelative);
					continue;
				}
				visit(path.join(current, entry.name), childRelative);
				continue;
			}
			if (!entry.isFile()) continue;
			const stats = statSync(path.join(current, entry.name));
			files.push({ path: childRelative, bytes: stats.size });
		}
	};
	visit(dir, "");
	return { files, skipped };
}

function auditPackage(dir: string, errors: Issue[], warnings: Issue[], notes: Issue[]): LintResult["stats"] {
	const { files, skipped } = walkPackage(dir);
	for (const item of skipped) {
		notes.push({
			code: "PACKAGE_SKIP",
			path: item,
			message: "打包/侧载会跳过该目录；请确认它不是运行时需要的依赖",
		});
	}
	const seen = new Map<string, string>();
	let total = 0;
	let largest: { path: string; bytes: number } | null = null;
	for (const file of files) {
		total += file.bytes;
		if (!largest || file.bytes > largest.bytes) largest = { path: file.path, bytes: file.bytes };
		if (!isSafeRelativePath(file.path)) {
			errors.push({ code: "ARCHIVE_UNSAFE_PATH", path: file.path, message: "包内路径不安全" });
		}
		const key = file.path.toLowerCase();
		if (seen.has(key)) {
			errors.push({
				code: "ARCHIVE_DUPLICATE_ENTRY",
				path: file.path,
				message: `与 ${seen.get(key)} 仅大小写不同，安装器会拒绝重复条目`,
			});
		}
		seen.set(key, file.path);
		if (file.bytes > PACKAGE_LIMITS.entryBytes) {
			errors.push({
				code: "ARCHIVE_ENTRY_TOO_LARGE",
				path: file.path,
				message: `单文件超过 32 MiB（${formatBytes(file.bytes)}）`,
			});
		}
		if (/\.(zip|apk|aab)$/i.test(file.path)) {
			warnings.push({
				code: "PACKAGE_NESTED_ARCHIVE",
				path: file.path,
				message: "包里又打了压缩包，通常说明打包目录选错",
			});
		}
		if (/(^|\/)\.env(\.|$)|\.pem$|\.p12$|\.keystore$/i.test(file.path)) {
			warnings.push({ code: "PACKAGE_SECRET_FILE", path: file.path, message: "疑似凭据文件，发布前确认不要打进包" });
		}
	}
	if (files.length > PACKAGE_LIMITS.entries) {
		errors.push({
			code: "ARCHIVE_TOO_MANY_ENTRIES",
			path: "",
			message: `文件数 ${files.length} 超过 2000 上限`,
		});
	}
	if (total > PACKAGE_LIMITS.totalBytes) {
		errors.push({
			code: "ARCHIVE_TOO_LARGE",
			path: "",
			message: `解压后总大小 ${formatBytes(total)} 超过 128 MiB`,
		});
	} else if (total > 16 * 1024 * 1024) {
		warnings.push({
			code: "STORE_PACKAGE_HINT",
			path: "",
			message: `未压缩总量 ${formatBytes(total)}，商店下载的 zip 上限为 16 MiB（压缩后），发布前请复核`,
		});
	}
	if (files.length === 0) {
		errors.push({ code: "ARCHIVE_UNREADABLE", path: "", message: "目录里没有文件" });
	}
	return { files: files.length, bytes: total, largest };
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
}

/* ------------------------------------------------------------------ *
 * 入口
 * ------------------------------------------------------------------ */

export type LintPathOptions = LintOptions & { assetUrl?: string };

/** 校验一个插件目录或 plugin.json 文件。 */
export function lintPlugin(target: string, options: LintPathOptions = {}): LintResult {
	const errors: Issue[] = [];
	const warnings: Issue[] = [];
	const notes: Issue[] = [];
	const absolute = path.resolve(target);
	const isDir = existsSync(absolute) && statSync(absolute).isDirectory();
	const manifestPath = isDir ? path.join(absolute, "plugin.json") : absolute;
	const dir = isDir ? absolute : path.dirname(absolute);

	if (!existsSync(manifestPath)) {
		return {
			ok: false,
			errors: [{ code: "MANIFEST_MISSING", path: "plugin.json", message: "找不到 plugin.json" }],
			warnings,
			notes,
		};
	}
	const stats = statSync(manifestPath);
	if (!stats.isFile()) {
		return {
			ok: false,
			errors: [{ code: "MANIFEST_MISSING", path: "plugin.json", message: "plugin.json 不是文件" }],
			warnings,
			notes,
		};
	}
	if (stats.size > FILE_LIMITS.manifest) {
		errors.push({
			code: "MANIFEST_TOO_LARGE",
			path: "plugin.json",
			message: `清单 ${formatBytes(stats.size)}，上限 256 KiB`,
		});
	}
	let text: string;
	try {
		text = readFileSync(manifestPath, "utf8");
	} catch (error) {
		return {
			ok: false,
			errors: [{ code: "MANIFEST_MISSING", path: "plugin.json", message: `读取失败：${String(error)}` }],
			warnings,
			notes,
		};
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (error) {
		return {
			ok: false,
			errors: [
				{
					code: "MANIFEST_NOT_JSON",
					path: "plugin.json",
					message: `不是合法 JSON：${String(error)}`,
				},
			],
			warnings,
			notes,
		};
	}

	const result = lintManifest(raw, options);
	errors.push(...result.errors);
	warnings.push(...result.warnings);
	notes.push(...result.notes);

	let manifestSha256: string | undefined;
	let importLink: string | undefined;
	if (result.manifest) {
		manifestSha256 = createHash("sha256").update(JSON.stringify(result.manifest)).digest("hex");
		if (options.assetUrl) {
			const url = options.assetUrl.trim();
			if (!/^https?:\/\//i.test(url)) {
				errors.push({
					code: "FIELD_INVALID",
					path: "--asset-url",
					message: "导入链接的 url 参数必须是 http(s) 直链",
				});
			} else {
				importLink = `aiverse://plugin?url=${encodeURIComponent(url)}`;
			}
		}
		if (!options.manifestOnly && isDir) {
			const refs = collectFileRefs(result.manifest);
			for (const ref of refs) {
				const filePath = path.join(dir, ref.path);
				const inside = path.resolve(filePath).startsWith(path.resolve(dir) + path.sep);
				if (!inside) {
					errors.push({
						code: "FILE_MISSING",
						path: ref.path,
						message: "引用的文件逃出了插件目录",
					});
					continue;
				}
				if (!existsSync(filePath) || !statSync(filePath).isFile()) {
					errors.push({
						code: "FILE_MISSING",
						path: ref.path,
						message: `清单引用的${ref.kind}文件不存在`,
						hint: "先构建，再确认大小写与清单路径一致",
					});
					continue;
				}
				const size = statSync(filePath).size;
				if (size > ref.limit) {
					errors.push({
						code: "CONTENT_INVALID",
						path: ref.path,
						message: `${ref.kind}文件 ${formatBytes(size)}，超过 ${formatBytes(ref.limit)} 上限`,
					});
					continue;
				}
				if (ref.kind === "modePrompt") {
					try {
						if (readFileSync(filePath, "utf8").trim() === "") {
							errors.push({
								code: "CONTENT_INVALID",
								path: ref.path,
								message: "模式提示词文件不能为空",
							});
						}
					} catch (error) {
						errors.push({
							code: "FILE_MISSING",
							path: ref.path,
							message: `读取失败：${String(error)}`,
						});
					}
				}
				if (ref.jsonCheck) checkJsonContent(filePath, ref, dir, errors, warnings);
			}
			const statsInfo = auditPackage(dir, errors, warnings, notes);
			return {
				ok: errors.length === 0,
				manifest: result.manifest,
				errors,
				warnings,
				notes,
				...(manifestSha256 ? { manifestSha256 } : {}),
				...(importLink ? { importLink } : {}),
				stats: statsInfo,
			};
		}
	}

	return {
		ok: errors.length === 0 && Boolean(result.manifest),
		...(result.manifest ? { manifest: result.manifest } : {}),
		errors,
		warnings,
		notes,
		...(manifestSha256 ? { manifestSha256 } : {}),
		...(importLink ? { importLink } : {}),
	};
}


/* ------------------------------------------------------------------ *
 * 常量与类型
 * ------------------------------------------------------------------ */

export type ReleaseIssue = { code: string; message: string; hint?: string };

export const INDEX_REPO = { owner: "yhdmgf", repo: "aiverseRules", branch: "main" };

/** 对齐 aiverserules/schema/index.schema.json 与 scripts/validate_index.py。 */
export const INDEX_LIMITS = {
	indexBytes: 2 * 1024 * 1024,
	archiveBytes: 16 * 1024 * 1024,
	manifestBytes: 1024 * 1024,
	entries: 5000,
	name: 120,
	description: 2000,
	tags: 4,
	id: 96,
	author: 48,
	repository: 512,
	version: 64,
	license: 128,
	/** entries 对象最多 16 个语言键。 */
	localizedKeys: 16,
};

/** 商店索引允许的标签（比旧文档多了 editor）。 */
export const INDEX_TAGS = [
	"provider",
	"tool",
	"skill",
	"agent",
	"mcp",
	"ui",
	"integration",
	"editor",
	"other",
];

/** 索引 schema 只收小写 ASCII 的 id / author（清单本身允许 Unicode）。 */
export const INDEX_ID_RE = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;
export const INDEX_AUTHOR_RE = /^[a-z][a-z0-9-]*$/;
/** 官方保留作者名：商店不接受以它开头的插件 id（官方插件由 yhdmgf/aiverse-plugins 维护）。 */
export const RESERVED_AUTHORS = ["aiverse"];
export const REPOSITORY_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/;
export const LANGUAGE_TAG_RE = /^([Dd][Ee][Ff][Aa][Uu][Ll][Tt]|[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*)$/;
export const SEMVER_RE =
	/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

export const INDEX_ENTRY_KEYS = [
	"id",
	"name",
	"description",
	"author",
	"repository",
	"package_url",
	"logo",
	"homepage",
	"license",
	"tags",
	"version",
	"min_plugin_api_version",
];

export type IndexEntry = {
	id: string;
	name: unknown;
	description: unknown;
	author: string;
	repository: string;
	package_url?: string;
	logo?: string;
	homepage?: string;
	license?: string;
	tags?: string[];
	version?: string;
	min_plugin_api_version?: string;
};

/* ------------------------------------------------------------------ *
 * 凭据：~/.aiverse/git-credentials（Base64 后整体反转的混淆格式，旧版明文兼容）
 * 对应宿主凭据存储位置
 * ------------------------------------------------------------------ */

export type GitCredential = { host: string; username: string; token: string };

function reverseString(text: string): string {
	return Array.from(text).reverse().join("");
}

/** 解码 git-credentials 文件：base64(整体反转)；往返校验不通过按旧版明文处理。 */
export function decodeCredentialsFile(text: string): string {
	const raw = text.trim();
	if (!raw) return "";
	try {
		const decoded = Buffer.from(reverseString(raw), "base64").toString("utf8");
		const reencoded = reverseString(Buffer.from(decoded, "utf8").toString("base64"));
		if (reencoded === raw) return decoded;
	} catch {
		// 落到明文
	}
	return raw;
}

/** 解析每行 `https://user:token@host`；格式异常的行跳过。 */
export function parseGitCredentials(text: string): GitCredential[] {
	const content = decodeCredentialsFile(text);
	const list: GitCredential[] = [];
	for (const line of content.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const at = trimmed.lastIndexOf("@");
		if (at < 0) continue;
		const host = trimmed.slice(at + 1).trim().toLowerCase();
		const cred = trimmed.slice(0, at);
		const rest = cred.includes("://") ? cred.slice(cred.indexOf("://") + 3) : cred;
		const sep = rest.indexOf(":");
		if (sep < 0) continue;
		let username: string;
		let token: string;
		try {
			username = decodeURIComponent(rest.slice(0, sep));
			token = decodeURIComponent(rest.slice(sep + 1));
		} catch {
			continue;
		}
		if (!host || !username) continue;
		list.push({ host, username, token });
	}
	return list;
}

export function findGitHubCredential(credentials: GitCredential[], host = "github.com"): GitCredential | null {
	return credentials.find((item) => item.host === host.toLowerCase()) ?? null;
}

/** 读容器内的 git-credentials，取 github.com 令牌；文件不存在返回 null。 */
export function readTokenFromCredentials(file = path.join(os.homedir(), ".aiverse", "git-credentials")): string | null {
	if (!existsSync(file)) return null;
	try {
		const cred = findGitHubCredential(parseGitCredentials(readFileSync(file, "utf8")));
		return cred?.token ?? null;
	} catch {
		return null;
	}
}

/* ------------------------------------------------------------------ *
 * 清单 → 索引条目
 * ------------------------------------------------------------------ */

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateLocalized(value: unknown, field: string, maxLength: number, errors: ReleaseIssue[]): boolean {
	if (typeof value === "string") {
		if (value.length < 1 || value.length > maxLength) {
			errors.push({ code: "INDEX_TEXT_INVALID", message: `${field} 长度需在 1–${maxLength} 之间` });
			return false;
		}
		return true;
	}
	if (isObject(value)) {
		const keys = Object.keys(value);
		if (keys.length < 1 || keys.length > INDEX_LIMITS.localizedKeys) {
			errors.push({ code: "INDEX_TEXT_INVALID", message: `${field} 本地化对象需 1–${INDEX_LIMITS.localizedKeys} 个键` });
			return false;
		}
		let ok = true;
		for (const key of keys) {
			const text = value[key];
			if (!LANGUAGE_TAG_RE.test(key)) {
				errors.push({ code: "INDEX_TEXT_INVALID", message: `${field} 的语言标签不合法：${key}` });
				ok = false;
			}
			if (typeof text !== "string" || text.length < 1 || text.length > maxLength) {
				errors.push({ code: "INDEX_TEXT_INVALID", message: `${field}.${key} 需是 1–${maxLength} 字符的字符串` });
				ok = false;
			}
		}
		return ok;
	}
	errors.push({ code: "INDEX_TEXT_INVALID", message: `${field} 必须是字符串或语言映射` });
	return false;
}

/** 从清单的 engines.pluginApi 范围推出「最低可用插件 API 版本」。 */
export function deriveMinPluginApi(range: unknown): string | null {
	const comparators = parseRange(range);
	if (!comparators) return null;
	let lower: { major: number; minor: number; patch: number; prerelease: string[] } | null = null;
	for (const { op, version } of comparators) {
		let candidate = version;
		if (op === ">") candidate = { ...version, patch: version.patch + 1 };
		else if (![">=", "^", "~", "="].includes(op)) continue;
		if (lower === null || compareSemVer(candidate, lower) > 0) lower = candidate;
	}
	if (!lower) lower = { major: 0, minor: 0, patch: 0, prerelease: [] };
	if (!rangeMatches(range, lower)) return null;
	const text = `${lower.major}.${lower.minor}.${lower.patch}`;
	return SEMVER_RE.test(text) ? text : null;
}

export type BuildEntryOptions = {
	repository: string;
	tags?: string[];
	logo?: string;
	homepage?: string;
	minPluginApiVersion?: string;
	/** 官方插件（author = aiverse）专用：放行保留作者名。 */
	allowReservedAuthor?: boolean;
};

export function buildIndexEntry(
	manifestRaw: unknown,
	options: BuildEntryOptions
): { entry?: IndexEntry; errors: ReleaseIssue[]; warnings: ReleaseIssue[] } {
	const errors: ReleaseIssue[] = [];
	const warnings: ReleaseIssue[] = [];
	if (!isObject(manifestRaw)) {
		return { errors: [{ code: "MANIFEST_INVALID", message: "plugin.json 顶层必须是对象" }], warnings };
	}
	const manifest = manifestRaw;
	const id = manifest.id;
	const publisher = manifest.publisher;
	if (typeof id !== "string" || !INDEX_ID_RE.test(id) || id.length > INDEX_LIMITS.id) {
		errors.push({
			code: "INDEX_ID_INVALID",
			message: `商店索引的 id 必须是小写 ASCII 的「发布者.插件名」（^[a-z][a-z0-9-]*\\.[a-z][a-z0-9-]*$，≤ ${INDEX_LIMITS.id}）；当前为 ${JSON.stringify(id)}`,
			hint: "清单解析器允许大写/Unicode，但商店索引 schema 只收小写 ASCII；请先把 plugin.json 的 id 改成小写",
		});
	}
	if (typeof publisher !== "string" || !INDEX_AUTHOR_RE.test(publisher) || publisher.length > INDEX_LIMITS.author) {
		errors.push({
			code: "INDEX_AUTHOR_INVALID",
			message: `publisher 必须匹配 ^[a-z][a-z0-9-]*$ 且 ≤ ${INDEX_LIMITS.author} 字符，当前为 ${JSON.stringify(publisher)}`,
		});
	}
	if (typeof id === "string" && typeof publisher === "string" && id.split(".")[0] !== publisher) {
		errors.push({ code: "INDEX_AUTHOR_MISMATCH", message: `publisher（${publisher}）必须等于 id 的第一段（${id.split(".")[0]}）` });
	}
	if (typeof publisher === "string" && RESERVED_AUTHORS.includes(publisher.toLowerCase()) && !options.allowReservedAuthor) {
		errors.push({
			code: "INDEX_AUTHOR_RESERVED",
			message: `publisher / id 第一段不能是官方保留作者名「${publisher}」`,
			hint: "aiverse 是官方插件专用作者名；请把 plugin.json 的 publisher 与 id 第一段改成你自己的 GitHub 账号名（小写 ASCII）",
		});
	}
	if (typeof options.repository !== "string" || !REPOSITORY_RE.test(options.repository) || options.repository.length > INDEX_LIMITS.repository) {
		errors.push({
			code: "INDEX_REPOSITORY_INVALID",
			message: `repository 必须是 https://github.com/<owner>/<repo> 形式且 ≤ ${INDEX_LIMITS.repository} 字符，当前为 ${JSON.stringify(options.repository)}`,
		});
	}
	const version = manifest.version;
	if (typeof version !== "string" || !SEMVER_RE.test(version) || version.length > INDEX_LIMITS.version) {
		errors.push({ code: "INDEX_VERSION_INVALID", message: `version 不是合法 SemVer：${JSON.stringify(version)}` });
	}
	// 商店校验器要求：zip 根 plugin.json 的 repository 必须与索引条目的 repository 一致
	if (typeof manifest.repository === "string") {
		const normalizeRepo = (u: string) => u.trim().replace(/\/+$/, "").toLowerCase();
		if (typeof options.repository === "string" && REPOSITORY_RE.test(options.repository) && normalizeRepo(manifest.repository) !== normalizeRepo(options.repository)) {
			errors.push({
				code: "INDEX_REPOSITORY_MISMATCH",
				message: `plugin.json 的 repository（${manifest.repository}）与源码仓库 / 索引 repository（${options.repository}）不一致`,
				hint: `把 plugin.json 的 repository 改成 ${options.repository}，递增 version 后重新提交`,
			});
		}
	}
	validateLocalized(manifest.name, "name", INDEX_LIMITS.name, errors);
	validateLocalized(manifest.description, "description", INDEX_LIMITS.description, errors);

	const entry: IndexEntry = {
		id: String(id ?? ""),
		name: manifest.name as unknown,
		description: manifest.description as unknown,
		author: String(publisher ?? ""),
		repository: options.repository,
	};
	if (version !== undefined) entry.version = String(version);

	if (typeof manifest.license === "string" && manifest.license.length > 0) {
		if (manifest.license.length <= INDEX_LIMITS.license) entry.license = manifest.license;
		else warnings.push({ code: "INDEX_LICENSE_SKIPPED", message: `license 超过 ${INDEX_LIMITS.license} 字符，未写入索引条目` });
	}

	if (options.tags && options.tags.length > 0) {
		const tags: string[] = [];
		for (const tag of options.tags) {
			const normalized = String(tag).trim().toLowerCase();
			if (!INDEX_TAGS.includes(normalized)) {
				errors.push({ code: "INDEX_TAG_INVALID", message: `标签不合法：${tag}（可选：${INDEX_TAGS.join(" / ")}）` });
				continue;
			}
			if (!tags.includes(normalized)) tags.push(normalized);
		}
		if (tags.length > INDEX_LIMITS.tags) {
			errors.push({ code: "INDEX_TAG_LIMIT", message: `标签最多 ${INDEX_LIMITS.tags} 个且不能重复` });
		} else if (tags.length > 0) {
			entry.tags = tags;
		}
	}

	if (options.logo) {
		if (!/^https:\/\//.test(options.logo)) errors.push({ code: "INDEX_LOGO_INVALID", message: "logo 必须是 https URL" });
		else entry.logo = options.logo;
	}
	if (options.homepage) {
		if (!/^https:\/\//.test(options.homepage)) errors.push({ code: "INDEX_HOMEPAGE_INVALID", message: "homepage 必须是 https URL" });
		else entry.homepage = options.homepage;
	}

	let minApi: string | null = null;
	if (options.minPluginApiVersion) {
		minApi = SEMVER_RE.test(options.minPluginApiVersion) ? options.minPluginApiVersion : null;
		if (!minApi) errors.push({ code: "INDEX_MIN_API_INVALID", message: `--min-api 不是合法 SemVer：${options.minPluginApiVersion}` });
	} else {
		const engines = isObject(manifest.engines) ? manifest.engines : {};
		minApi = deriveMinPluginApi(engines.pluginApi);
		if (!minApi) warnings.push({ code: "INDEX_MIN_API_UNKNOWN", message: "无法从 engines.pluginApi 推出最低版本，未写 min_plugin_api_version" });
	}
	if (minApi) entry.min_plugin_api_version = minApi;

	const check = validateIndexEntry(entry);
	errors.push(...check.errors);
	return errors.length > 0 ? { errors, warnings } : { entry, errors, warnings };
}

/** 按 index.schema.json 检查一条索引条目（additionalProperties=false）。 */
export function validateIndexEntry(entry: unknown): { ok: boolean; errors: ReleaseIssue[] } {
	const errors: ReleaseIssue[] = [];
	if (!isObject(entry)) return { ok: false, errors: [{ code: "INDEX_ENTRY_INVALID", message: "条目必须是对象" }] };
	for (const key of Object.keys(entry)) {
		if (!INDEX_ENTRY_KEYS.includes(key)) errors.push({ code: "INDEX_ENTRY_INVALID", message: `未知字段：${key}` });
	}
	for (const key of ["id", "name", "description", "author", "repository"]) {
		if (!(key in entry)) errors.push({ code: "INDEX_ENTRY_INVALID", message: `缺少必填字段：${key}` });
	}
	if (typeof entry.id === "string") {
		if (!INDEX_ID_RE.test(entry.id) || entry.id.length > INDEX_LIMITS.id) errors.push({ code: "INDEX_ID_INVALID", message: `id 不合法：${entry.id}` });
	} else if ("id" in entry) errors.push({ code: "INDEX_ID_INVALID", message: "id 必须是字符串" });
	if (typeof entry.author === "string") {
		if (!INDEX_AUTHOR_RE.test(entry.author) || entry.author.length > INDEX_LIMITS.author) errors.push({ code: "INDEX_AUTHOR_INVALID", message: `author 不合法：${entry.author}` });
	} else if ("author" in entry) errors.push({ code: "INDEX_AUTHOR_INVALID", message: "author 必须是字符串" });
	if (typeof entry.repository === "string") {
		if (!REPOSITORY_RE.test(entry.repository) || entry.repository.length > INDEX_LIMITS.repository) errors.push({ code: "INDEX_REPOSITORY_INVALID", message: `repository 不合法：${entry.repository}` });
	} else if ("repository" in entry) errors.push({ code: "INDEX_REPOSITORY_INVALID", message: "repository 必须是字符串" });
	if ("name" in entry) validateLocalized(entry.name, "name", INDEX_LIMITS.name, errors);
	if ("description" in entry) validateLocalized(entry.description, "description", INDEX_LIMITS.description, errors);
	for (const key of ["logo", "homepage", "package_url"]) {
		if (key in entry) {
			const value = entry[key];
			if (typeof value !== "string" || !/^https:\/\//.test(value) || value.length > 1024) errors.push({ code: "INDEX_URL_INVALID", message: `${key} 必须是 https URL 且 ≤ 1024 字符` });
		}
	}
	if ("license" in entry) {
		if (typeof entry.license !== "string" || entry.license.length < 1 || entry.license.length > INDEX_LIMITS.license) errors.push({ code: "INDEX_LICENSE_INVALID", message: "license 需为 1–128 字符字符串" });
	}
	if ("tags" in entry) {
		const tags = entry.tags;
		if (!Array.isArray(tags) || tags.length < 1 || tags.length > INDEX_LIMITS.tags || new Set(tags).size !== tags.length || tags.some((t) => !INDEX_TAGS.includes(t as string))) {
			errors.push({ code: "INDEX_TAG_INVALID", message: `tags 需为 1–${INDEX_LIMITS.tags} 个不重复的合法取值：${INDEX_TAGS.join(" / ")}` });
		}
	}
	if ("version" in entry) {
		if (typeof entry.version !== "string" || !SEMVER_RE.test(entry.version) || entry.version.length > INDEX_LIMITS.version) errors.push({ code: "INDEX_VERSION_INVALID", message: "version 不是合法 SemVer" });
	}
	if ("min_plugin_api_version" in entry) {
		if (typeof entry.min_plugin_api_version !== "string" || !SEMVER_RE.test(entry.min_plugin_api_version) || entry.min_plugin_api_version.length > INDEX_LIMITS.version) errors.push({ code: "INDEX_MIN_API_INVALID", message: "min_plugin_api_version 不是合法 SemVer" });
	}
	return { ok: errors.length === 0, errors };
}

/** 与 validate_index.py 的 same_plugin 一致：字典相等，且 name/description 的键顺序也要一致。 */
export function samePlugin(a: unknown, b: unknown): boolean {
	if (!deepEqualUnordered(a, b)) return false;
	if (isObject(a) && isObject(b)) {
		for (const field of ["name", "description"]) {
			const left = a[field];
			const right = b[field];
			if (isObject(left) && isObject(right)) {
				const lk = Object.keys(left);
				const rk = Object.keys(right);
				if (lk.length !== rk.length || lk.some((k, i) => k !== rk[i])) return false;
			}
		}
	}
	return true;
}

function deepEqualUnordered(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqualUnordered(v, b[i]));
	if (isObject(a) && isObject(b)) {
		const ak = Object.keys(a);
		const bk = Object.keys(b);
		if (ak.length !== bk.length) return false;
		return ak.every((k) => k in b && deepEqualUnordered(a[k], b[k]));
	}
	return false;
}

/** 统计 base → next 之间新增 / 更新 / 删除的插件条数（对应 changed_plugins）。 */
export function countPluginChanges(base: Record<string, unknown>, next: Record<string, unknown>): number {
	const basePlugins = new Map<string, unknown>();
	for (const item of Array.isArray(base.plugins) ? base.plugins : []) {
		if (isObject(item) && typeof item.id === "string") basePlugins.set(item.id, item);
	}
	const nextPlugins = new Map<string, unknown>();
	for (const item of Array.isArray(next.plugins) ? next.plugins : []) {
		if (isObject(item) && typeof item.id === "string") nextPlugins.set(item.id, item);
	}
	let total = 0;
	for (const [id, value] of basePlugins) {
		if (!nextPlugins.has(id)) total += 1;
		else if (!samePlugin(value, nextPlugins.get(id))) total += 1;
	}
	for (const id of nextPlugins.keys()) {
		if (!basePlugins.has(id)) total += 1;
	}
	return total;
}

export type PlanResult = {
	action: "add" | "update" | "unchanged";
	index?: { schema_version: number; plugins: IndexEntry[] };
	errors: ReleaseIssue[];
};

/**
 * 在现有 index.json 上规划单条变更：新增必须追加到 plugins 末尾；更新原位替换。
 * 与 validate_index.py 一致：一个 PR 只能新增 / 更新 / 删除一个插件。
 */
export function planIndexUpdate(baseIndex: unknown, entry: IndexEntry): PlanResult {
	const errors: ReleaseIssue[] = [];
	if (!isObject(baseIndex)) return { action: "unchanged", errors: [{ code: "INDEX_INVALID", message: "index.json 顶层必须是对象" }] };
	if (baseIndex.schema_version !== 1) errors.push({ code: "INDEX_INVALID", message: `schema_version 必须为 1，当前为 ${JSON.stringify(baseIndex.schema_version)}` });
	if (!Array.isArray(baseIndex.plugins)) {
		return { action: "unchanged", errors: [...errors, { code: "INDEX_INVALID", message: "plugins 必须是数组" }] };
	}
	const entryCheck = validateIndexEntry(entry);
	if (!entryCheck.ok) return { action: "unchanged", errors: [...errors, ...entryCheck.errors] };
	if (errors.length > 0) return { action: "unchanged", errors };

	const plugins = baseIndex.plugins as IndexEntry[];
	const existingIds = new Set<string>();
	for (const item of plugins) {
		if (isObject(item) && typeof item.id === "string") existingIds.add(item.id);
	}
	const at = plugins.findIndex((item) => isObject(item) && item.id === entry.id);
	const nextPlugins: IndexEntry[] = plugins.map((item) => item);
	let action: "add" | "update" | "unchanged";
	if (at >= 0) {
		if (samePlugin(plugins[at], entry)) {
			return { action: "unchanged", index: { schema_version: 1, plugins: nextPlugins }, errors: [] };
		}
		nextPlugins[at] = entry;
		action = "update";
	} else {
		if (existingIds.size >= INDEX_LIMITS.entries) {
			return { action: "unchanged", errors: [{ code: "INDEX_INVALID", message: `索引条目已达上限 ${INDEX_LIMITS.entries}` }] };
		}
		nextPlugins.push(entry);
		action = "add";
	}
	const next = { schema_version: 1, plugins: nextPlugins };
	const changes = countPluginChanges(baseIndex as Record<string, unknown>, next as unknown as Record<string, unknown>);
	if (changes !== 1) {
		return { action: "unchanged", errors: [{ code: "INDEX_MULTI_CHANGE", message: `一个 PR 最多只能新增、更新或删除一个插件，本次涉及 ${changes} 个` }] };
	}
	return { action, index: next, errors: [] };
}

/* ------------------------------------------------------------------ *
 * 文本工具
 * ------------------------------------------------------------------ */

export function releaseTag(pluginId: string, version: string): string {
	return `${pluginId}/${version}`;
}

export function prBranch(pluginId: string, version: string): string {
	return `plugin/${pluginId}-${version}`;
}

export function defaultRepoName(author: string): string {
	return `${author}-plugins`;
}

export function isValidRepoName(name: string): boolean {
	return /^[A-Za-z0-9_.-]{1,100}$/.test(name) && name !== "." && name !== "..";
}

export type RepoLike = {
	name?: string;
	full_name?: string;
	owner?: { login?: string };
	fork?: boolean;
	archived?: boolean;
	private?: boolean;
	default_branch?: string;
};

/** 在账号自己的仓库里找名字含 plugins 的候选（排除 fork / 归档）。 */
export function findPluginRepos(repos: RepoLike[], login: string): RepoLike[] {
	const self = login.toLowerCase();
	return repos
		.filter((repo) => {
			const owner = (repo.owner?.login ?? (repo.full_name ?? "").split("/")[0] ?? "").toLowerCase();
			const name = repo.name ?? (repo.full_name ?? "").split("/")[1] ?? "";
			return owner === self && !repo.fork && !repo.archived && /plugins/i.test(name);
		})
		.sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")));
}

/** 从 check-run annotations 中挑出与本次插件相关的报错；其余归为「原有 / 无关」。 */
export function classifyCheckAnnotations(
	annotations: Array<{ message?: string; path?: string; annotation_level?: string }>,
	pluginId: string
): { relevant: string[]; unrelated: string[] } {
	const relevant: string[] = [];
	const unrelated: string[] = [];
	for (const annotation of annotations) {
		const message = String(annotation.message ?? "").trim();
		if (!message) continue;
		// 只看 failure：warning / notice（例如「索引未覆盖包内语言」）不阻断校验
		if (annotation.annotation_level !== "failure") continue;
		if (message.includes(pluginId) || message.includes("试合并") || /conflict|冲突/i.test(message)) relevant.push(message);
		else unrelated.push(message);
	}
	return { relevant, unrelated };
}

export function buildPrTitle(entry: IndexEntry, action: "add" | "update"): string {
	return action === "add"
		? `feat(plugin): 新增 ${entry.id} ${entry.version ?? ""}`.trim()
		: `chore(plugin): 更新 ${entry.id} 到 ${entry.version ?? "新版本"}`;
}

export function buildPrBody(entry: IndexEntry, action: "add" | "update", tag: string): string {
	const lines = [
		"## 变更",
		"",
		`- ${action === "add" ? "新增" : "更新"}插件 \`${entry.id}\` \`${entry.version ?? ""}\``,
		`- 源码仓库：${entry.repository}`,
		`- Release 资产：\`${entry.id}_${entry.version}.zip\`（tag \`${tag}\`）`,
		"",
		"## 说明",
		"",
		"- 本 PR 只涉及上述一个插件：只改 \`index.json\`，新增条目追加在 \`plugins\` 末尾",
		"- 索引条目由 \`plugin_release.ts\` 按包内 \`plugin.json\` 生成：id / version / author(publisher) / repository / name / description 与包保持一致",
		"",
	];
	return lines.join("\n");
}

/* ------------------------------------------------------------------ *
 * 源码文件收集与模板
 * ------------------------------------------------------------------ */

export const SOURCE_SKIP_DIRS = new Set([
	".git",
	"node_modules",
	".venv",
	"__pycache__",
	".idea",
	".artifacts",
	".cache",
	".DS_Store",
]);

export type SourceFile = { path: string; content: Buffer };

/** 收集要推到源码仓库的插件文件（相对插件目录，正斜杠）。 */
export function scanPluginFiles(pluginDir: string): SourceFile[] {
	const files: SourceFile[] = [];
	const walk = (absolute: string, rel: string) => {
		for (const name of readdirSync(absolute).sort()) {
			if (SOURCE_SKIP_DIRS.has(name)) continue;
			const full = path.join(absolute, name);
			const stat = statSync(full);
			if (stat.isDirectory()) walk(full, rel ? `${rel}/${name}` : name);
			else if (stat.isFile()) files.push({ path: rel ? `${rel}/${name}` : name, content: readFileSync(full) });
		}
	};
	walk(pluginDir, "");
	return files;
}

export function gitBlobSha(content: Buffer): string {
	return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

export const RELEASE_WORKFLOW_TEMPLATE = `name: Release plugin

# 发一次版本：改插件目录里 plugin.json 的 version → 打 tag 推上来，
# tag 形如 aiverse.example/1.0.1（插件目录名或插件 id / 版本），第三段必须和 plugin.json 一致。
# 手动触发只打包 + 上传 artifact，不发 Release（发版只认 tag）。

on:
  push:
    tags:
      - '*/*'
  workflow_dispatch:
    inputs:
      plugin:
        description: '插件目录名或插件 id（如 aiverse.example）'
        required: true
        type: string

permissions:
  contents: write

jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-python@v5
        with:
          python-version: '3.11'

      - name: Resolve plugin
        id: plugin
        env:
          INPUT_PLUGIN: \${{ inputs.plugin }}
        run: |
          set -euo pipefail
          if [[ "$GITHUB_REF" == refs/tags/* ]]; then
            ref="$GITHUB_REF_NAME"
            requested="\${ref%/*}"
            tag_version="\${ref##*/}"
          else
            requested="$INPUT_PLUGIN"
            tag_version=""
          fi

          if [[ -f "$requested/plugin.json" ]]; then
            dir="$requested"
          else
            dir=""
            for candidate in */plugin.json; do
              candidate_dir="$(dirname "$candidate")"
              candidate_id=$(python3 -c "import json;print(json.load(open('$candidate'))['id'])")
              if [[ "$candidate_id" == "$requested" ]]; then dir="$candidate_dir"; break; fi
            done
          fi
          [[ -n "$dir" && -f "$dir/plugin.json" ]]

          plugin_id=$(python3 -c "import json;print(json.load(open('$dir/plugin.json'))['id'])")
          version=$(python3 -c "import json;print(json.load(open('$dir/plugin.json'))['version'])")
          if [[ -n "$tag_version" && "$tag_version" != "$version" ]]; then
            echo "tag 版本 ($tag_version) 与 plugin.json ($version) 不一致"; exit 1
          fi
          { echo "dir=$dir"; echo "id=$plugin_id"; echo "version=$version"; } >> "$GITHUB_OUTPUT"

      - name: Package plugin
        run: python3 scripts/package_plugin.py "\${{ steps.plugin.outputs.dir }}"

      - uses: actions/upload-artifact@v4
        with:
          name: \${{ steps.plugin.outputs.id }}_\${{ steps.plugin.outputs.version }}
          path: .artifacts/\${{ steps.plugin.outputs.id }}_\${{ steps.plugin.outputs.version }}.zip
          if-no-files-found: error

      - name: Create GitHub Release
        if: startsWith(github.ref, 'refs/tags/')
        uses: softprops/action-gh-release@v2
        with:
          tag_name: \${{ github.ref_name }}
          name: \${{ steps.plugin.outputs.id }} \${{ steps.plugin.outputs.version }}
          body: |
            \${{ steps.plugin.outputs.id }} \${{ steps.plugin.outputs.version }}
          files: .artifacts/\${{ steps.plugin.outputs.id }}_\${{ steps.plugin.outputs.version }}.zip
        env:
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
`;

export const PACKAGE_SCRIPT_TEMPLATE = `#!/usr/bin/env python3
"""把某个插件目录打成商店认的 zip。

用法：
    python3 scripts/package_plugin.py                    # 打包仓库根下全部插件
    python3 scripts/package_plugin.py aiverse.gateway    # 按目录名或插件 id 打一个

产物：.artifacts/<id>_<version>.zip，zip 根目录直接是 plugin.json，
资产文件名与上游商店规范一致（{id}_{version}.zip）。
"""

from __future__ import annotations

import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / ".artifacts"
SKIP_DIRS = {"node_modules", ".git", ".github", "__pycache__", ".artifacts", ".cache"}
SKIP_FILES = {".DS_Store", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "README.md"}


def collect_files(plugin_dir: Path) -> list[Path]:
    files: list[Path] = []
    for path in sorted(plugin_dir.rglob("*")):
        if any(part in SKIP_DIRS for part in path.relative_to(plugin_dir).parts):
            continue
        if path.is_symlink():
            raise SystemExit(f"不支持符号链接: {path}")
        if path.is_file() and path.name not in SKIP_FILES:
            files.append(path)
    return files


def zip_plugin(plugin_dir: Path) -> Path:
    manifest = json.loads((plugin_dir / "plugin.json").read_text(encoding="utf-8"))
    target = OUTPUT / f"{manifest['id']}_{manifest['version']}.zip"
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        target.unlink()

    files = collect_files(plugin_dir)
    if not files:
        raise SystemExit(f"{plugin_dir.name}: 没有可打包的文件")
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for candidate in files:
            archive.write(candidate, candidate.relative_to(plugin_dir).as_posix())
    print(f"打包 {plugin_dir.name} -> {target.relative_to(ROOT)}（{len(files)} 个文件）")
    return target


def main(argv: list[str]) -> int:
    wanted = set(argv)
    plugins = []
    for plugin_dir in sorted(p for p in ROOT.iterdir() if p.is_dir() and not p.name.startswith(".")):
        manifest_file = plugin_dir / "plugin.json"
        if not manifest_file.is_file():
            continue
        manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
        if wanted and plugin_dir.name not in wanted and manifest.get("id") not in wanted:
            continue
        plugins.append(plugin_dir)
    if not plugins:
        raise SystemExit("没有找到可打包的插件")
    for plugin_dir in plugins:
        zip_plugin(plugin_dir)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
`;

export const GITIGNORE_TEMPLATE = `.artifacts/\n__pycache__/\n*.pyc\n`;

/** 仓库脚手架文件（发版两件套：工作流 + 打包脚本）。只补缺，不覆盖仓库里已有的同名文件。 */
export function repoScaffoldFiles(): SourceFile[] {
	return [
		{ path: ".github/workflows/release-plugin.yml", content: Buffer.from(RELEASE_WORKFLOW_TEMPLATE, "utf8") },
		{ path: "scripts/package_plugin.py", content: Buffer.from(PACKAGE_SCRIPT_TEMPLATE, "utf8") },
		{ path: ".gitignore", content: Buffer.from(GITIGNORE_TEMPLATE, "utf8") },
	];
}

/* ------------------------------------------------------------------ *
 * GitHub REST 客户端
 * ------------------------------------------------------------------ */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class GitHubError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.name = "GitHubError";
		this.status = status;
	}
}

export type GitHubClientOptions = { token?: string; fetchImpl?: FetchLike; apiBase?: string };

export class GitHubClient {
	token: string;
	fetchImpl: FetchLike;
	apiBase: string;

	constructor(options: GitHubClientOptions = {}) {
		this.token = options.token ?? "";
		this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
		this.apiBase = options.apiBase ?? "https://api.github.com";
	}

	async request(
		method: string,
		apiPath: string,
		body?: unknown,
		opts: { accept?: string; rawBody?: { contentType: string; data: Buffer }; absolute?: boolean } = {}
	): Promise<any> {
		const url = opts.absolute || /^https?:\/\//.test(apiPath) ? apiPath : `${this.apiBase}${apiPath}`;
		const headers: Record<string, string> = {
			Accept: opts.accept ?? "application/vnd.github+json",
			"User-Agent": "aiverse-plugin-skill",
			"X-GitHub-Api-Version": "2022-11-28",
		};
		if (this.token) headers.Authorization = `Bearer ${this.token}`;
		let payload: BodyInit | undefined;
		if (opts.rawBody) {
			headers["Content-Type"] = opts.rawBody.contentType;
			payload = new Uint8Array(opts.rawBody.data);
		} else if (body !== undefined) {
			headers["Content-Type"] = "application/json";
			payload = JSON.stringify(body);
		}
		const response = await this.fetchImpl(url, { method, headers, body: payload });
		const text = await response.text();
		let parsed: any = null;
		if (text) {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = text;
			}
		}
		if (!response.ok) {
			const detail = parsed && typeof parsed === "object" ? parsed.message ?? JSON.stringify(parsed) : String(parsed ?? text);
			throw new GitHubError(response.status, `GitHub API ${response.status} ${method} ${apiPath}: ${detail}`);
		}
		return parsed;
	}
}

/* ------------------------------------------------------------------ *
 * 发布流程
 * ------------------------------------------------------------------ */

export type PublishStep = { name: string; status: "ok" | "skipped" | "failed" | "planned"; detail?: string };

export type PublishReport = {
	ok: boolean;
	dryRun: boolean;
	pluginId?: string;
	version?: string;
	repoUrl?: string;
	prUrl?: string;
	prNumber?: number;
	releaseTag?: string;
	assetName?: string;
	steps: PublishStep[];
	errors: ReleaseIssue[];
	warnings: ReleaseIssue[];
};

export type PublishOptions = {
	dir: string;
	token?: string;
	credentialsPath?: string;
	repo?: string;
	newRepo?: string | true;
	yes?: boolean;
	dryRun?: boolean;
	skipSource?: boolean;
	skipRelease?: boolean;
	skipPr?: boolean;
	skipWatch?: boolean;
	releaseTimeoutSec?: number;
	ciTimeoutSec?: number;
	releaseIntervalMs?: number;
	ciIntervalMs?: number;
	prRepo?: string;
	tags?: string[];
	logo?: string;
	homepage?: string;
	minApi?: string;
	official?: boolean;
	log?: (line: string) => void;
	prompt?: (question: string) => Promise<string>;
	fetchImpl?: FetchLike;
	sleep?: (ms: number) => Promise<void>;
};

type RepoRef = { owner: string; repo: string };

function parseRepoRef(text: string): RepoRef | null {
	const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(text.trim());
	return match ? { owner: match[1], repo: match[2] } : null;
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 解析令牌：--token → env → ~/.aiverse/git-credentials → 交互粘贴。 */
export async function resolveToken(options: PublishOptions): Promise<{ token?: string; source?: string; error?: ReleaseIssue }> {
	if (options.token && options.token.trim()) return { token: options.token.trim(), source: "--token" };
	const envToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
	if (envToken && envToken.trim()) return { token: envToken.trim(), source: "GITHUB_TOKEN" };
	const fromFile = readTokenFromCredentials(options.credentialsPath);
	if (fromFile) return { token: fromFile, source: "~/.aiverse/git-credentials" };
	if (options.prompt) {
		const pasted = (await options.prompt("未在 ~/.aiverse/git-credentials 找到 github.com 凭据。请粘贴 GitHub 令牌（需要 repo + workflow 权限；回车跳过）：")).trim();
		if (pasted) return { token: pasted, source: "手动粘贴" };
	}
	return {
		error: {
			code: "TOKEN_MISSING",
			message: "没有可用的 GitHub 令牌",
			hint: "在 App「密钥与凭证」里添加 github.com 的令牌（保存后落在 ~/.aiverse/git-credentials），或运行时传 --token / 设 GITHUB_TOKEN 环境变量",
		},
	};
}

export async function runPublish(options: PublishOptions): Promise<PublishReport> {
	const log = options.log ?? ((line: string) => console.log(line));
	const sleep = options.sleep ?? defaultSleep;
	const steps: PublishStep[] = [];
	const errors: ReleaseIssue[] = [];
	const warnings: ReleaseIssue[] = [];
	const report: PublishReport = { ok: false, dryRun: Boolean(options.dryRun), steps, errors, warnings };
	const fail = (issue: ReleaseIssue): PublishReport => {
		errors.push(issue);
		report.ok = false;
		return report;
	};

	// 1. 本地门禁
	const lint = lintPlugin(options.dir);
	if (!lint.ok || !lint.manifest) {
		report.steps.push({ name: "lint", status: "failed", detail: `${lint.errors.length} 个错误` });
		for (const issue of lint.errors) errors.push({ code: issue.code, message: `${issue.path}: ${issue.message}`, hint: issue.hint });
		return report;
	}
	warnings.push(...lint.warnings.map((w) => ({ code: w.code, message: `${w.path}: ${w.message}`, hint: w.hint })));
	const manifestRaw = JSON.parse(readFileSync(path.join(options.dir, "plugin.json"), "utf8"));
	const id = String(manifestRaw.id ?? "");
	const version = String(manifestRaw.version ?? "");
	const publisher = String(manifestRaw.publisher ?? "");
	report.pluginId = id;
	report.version = version;
	report.steps.push({ name: "lint", status: "ok", detail: `${id}@${version}` });

	// 2. 令牌与仓库（dry-run / --check 时跳过网络）
	const client = new GitHubClient({ token: options.token, fetchImpl: options.fetchImpl });
	let login = "";
	let repoFull = "";
	let branch = "main";
	let repoDescription = "";

	if (options.dryRun) {
		const placeholderOwner = "your-github-name";
		// 本地预检不联网：有 --repo 用 --repo；否则用清单自己的 repository（它就是要发布的源码仓库）；都没有才用占位地址
		let repository = options.repo
			? `https://github.com/${options.repo}`
			: `https://github.com/${placeholderOwner}/${typeof options.newRepo === "string" ? options.newRepo : defaultRepoName(publisher)}`;
		if (!options.repo && typeof manifestRaw.repository === "string" && REPOSITORY_RE.test(manifestRaw.repository)) {
			repository = manifestRaw.repository;
		}
		const preview = buildIndexEntry(manifestRaw, { repository, tags: options.tags, logo: options.logo, homepage: options.homepage, minPluginApiVersion: options.minApi, allowReservedAuthor: options.official });
		if (preview.errors.length > 0) {
			steps.push({ name: "plan", status: "failed" });
			return fail(preview.errors[0]);
		}
		report.assetName = `${id}_${version}.zip`;
		report.releaseTag = releaseTag(id, version);
		log(`[dry-run] 索引条目：${JSON.stringify(preview.entry)}`);
		log(`[dry-run] 源码：推送到 ${repository} 的 ${id}/ 目录，并补齐 ${repoScaffoldFiles().map((f) => f.path).join("、")}`);
		log(`[dry-run] 发版：打 tag ${releaseTag(id, version)}，工作流产出 ${id}_${version}.zip`);
		log(`[dry-run] PR：向 ${INDEX_REPO.owner}/${INDEX_REPO.repo} 提交只改 index.json 的单插件 PR（分支 ${prBranch(id, version)}）`);
		steps.push({ name: "plan", status: "planned" });
		report.ok = true;
		return report;
	}

	const tokenResult = await resolveToken({ ...options, prompt: options.prompt });
	if (!tokenResult.token) return fail(tokenResult.error!);
	client.token = tokenResult.token;
	if (tokenResult.source !== "--token" && tokenResult.source !== "GITHUB_TOKEN") log(`使用凭据来源：${tokenResult.source}`);

	let user: any;
	try {
		user = await client.request("GET", "/user");
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const hint = /401/.test(message) ? "令牌无效或已过期；到 App「密钥与凭证」更新 github.com 令牌，或重新传 --token" : undefined;
		return fail({ code: "GITHUB_AUTH", message, hint });
	}
	login = String(user?.login ?? "");
	if (!login) return fail({ code: "GITHUB_AUTH", message: "无法读取 GitHub 用户信息" });
	log(`GitHub 账号：${login}`);

	// 3. 选源码仓库
	try {
		if (options.repo) {
			const ref = parseRepoRef(options.repo);
			if (!ref) return fail({ code: "REPO_INVALID", message: `--repo 需为 owner/repo：${options.repo}` });
			const info = await getRepoInfo(client, ref.owner, ref.repo);
			if (!info) return fail({ code: "REPO_NOT_FOUND", message: `仓库不存在或无权访问：${options.repo}` });
			repoFull = `${ref.owner}/${ref.repo}`;
			branch = String(info.default_branch ?? "main");
			repoDescription = String(info.description ?? "");
		} else {
			const repos: RepoLike[] = await listOwnRepos(client);
			const candidates = findPluginRepos(repos, login);
			let chosenName = "";
			let chosenExisting = false;
			const defaultName = typeof options.newRepo === "string" && options.newRepo ? options.newRepo : defaultRepoName(publisher);
			if (options.newRepo) {
				chosenName = defaultName;
				if (!isValidRepoName(chosenName)) return fail({ code: "REPO_NAME_INVALID", message: `仓库名不合法：${chosenName}` });
				if (repos.some((r) => (r.name ?? "").toLowerCase() === chosenName.toLowerCase())) {
					return fail({ code: "REPO_EXISTS", message: `已有同名仓库 ${login}/${chosenName}，若要复用它请改用 --repo ${login}/${chosenName}` });
				}
			} else if (candidates.length > 0) {
				let pickIndex: number;
				if (options.yes) {
					const preferred = candidates.findIndex((r) => String(r.name).toLowerCase() === defaultName.toLowerCase());
					pickIndex = preferred >= 0 ? preferred : 0;
				} else if (options.prompt) {
					const lines = candidates.map((r, i) => `  ${i + 1}) ${login}/${r.name}`).join("\n");
					const answer = (await options.prompt(
						`发现名字含 plugins 的仓库：\n${lines}\n  ${candidates.length + 1}) 新建仓库 ${login}/${defaultName}\n请选择（回车 = 1）：`
					)).trim();
					const parsed = Number(answer || "1");
					pickIndex = Number.isInteger(parsed) && parsed >= 1 && parsed <= candidates.length ? parsed - 1 : -1;
					if (pickIndex === -1) {
						chosenName = defaultName;
						if (!isValidRepoName(chosenName)) return fail({ code: "REPO_NAME_INVALID", message: `仓库名不合法：${chosenName}` });
					}
				} else {
					pickIndex = 0;
				}
				if (pickIndex >= 0) {
					chosenName = String(candidates[pickIndex].name);
					chosenExisting = true;
				}
			} else {
				chosenName = defaultName;
				if (!isValidRepoName(chosenName)) return fail({ code: "REPO_NAME_INVALID", message: `仓库名不合法：${chosenName}` });
			}
			if (chosenExisting) {
				repoFull = `${login}/${chosenName}`;
				const info = await getRepoInfo(client, login, chosenName);
				branch = String(info?.default_branch ?? "main");
				repoDescription = String(info?.description ?? "");
				steps.push({ name: "repo", status: "ok", detail: `复用 ${repoFull}` });
			} else {
				const created = await client.request("POST", "/user/repos", {
					name: chosenName,
					description: `AiVerse 插件源码与 Release 发布仓库（${defaultRepoName(publisher)}）`,
					private: false,
					auto_init: false,
					has_issues: true,
				});
				repoFull = String(created?.full_name ?? `${login}/${chosenName}`);
				branch = String(created?.default_branch ?? "main");
				repoDescription = String(created?.description ?? "");
				steps.push({ name: "repo", status: "ok", detail: `新建 ${repoFull}` });
			}
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const hint = /403|404/.test(message) ? "创建仓库需要令牌带 repo（classic）或 Administration: write（fine-grained）权限" : undefined;
		return fail({ code: "REPO_SETUP_FAILED", message, hint });
	}
	const [owner, repo] = repoFull.split("/");
	report.repoUrl = `https://github.com/${owner}/${repo}`;
	log(`源码仓库：${report.repoUrl}（分支 ${branch}）`);

	// 4. 生成索引条目
	const repositoryUrl = `https://github.com/${owner}/${repo}`;
	const built = buildIndexEntry(manifestRaw, {
		repository: repositoryUrl,
		tags: options.tags,
		logo: options.logo,
		homepage: options.homepage,
		minPluginApiVersion: options.minApi,
		allowReservedAuthor: options.official,
	});
	warnings.push(...built.warnings);
	if (built.errors.length > 0 || !built.entry) {
		steps.push({ name: "index-entry", status: "failed" });
		return fail(built.errors[0] ?? { code: "INDEX_ENTRY_INVALID", message: "无法生成索引条目" });
	}
	const entry = built.entry;
	report.assetName = `${id}_${version}.zip`;
	report.releaseTag = releaseTag(id, version);
	steps.push({ name: "index-entry", status: "ok", detail: JSON.stringify(entry) });

	// 5. 推送源码
	let headSha: string | null = null;
	try {
		headSha = await getBranchHeadSha(client, owner, repo, branch);
		const remoteTree = headSha ? await getTreeRecursive(client, owner, repo, headSha) : new Map<string, string>();
		const pluginFiles = options.skipSource ? [] : scanPluginFiles(options.dir).map((f) => ({ path: `${id}/${f.path}`, content: f.content }));
		const scaffold = repoScaffoldFiles().filter((f) => !remoteTree.has(f.path));
		const all = [...scaffold, ...pluginFiles];
		const changed = all.filter((file) => remoteTree.get(file.path) !== gitBlobSha(file.content));
		const localPaths = new Set(pluginFiles.map((f) => f.path));
		// --skip-source 时没有本地文件清单，不能据此判定远端文件已删除
		const stale = options.skipSource ? [] : [...remoteTree.keys()].filter((p) => p.startsWith(`${id}/`) && !localPaths.has(p));
		if (changed.length === 0 && stale.length === 0) {
			steps.push({ name: "source", status: "ok", detail: "源码与仓库一致，无需提交" });
		} else {
			const commit = await commitFiles(client, owner, repo, branch, headSha, changed, `chore(plugin): ${id} ${version}`, stale);
			headSha = commit.sha;
			steps.push({ name: "source", status: "ok", detail: `已提交 ${changed.length} 个文件、删除 ${stale.length} 个旧文件（${scaffold.length} 个脚手架 + ${pluginFiles.length} 个插件文件）→ ${commit.sha.slice(0, 7)}` });
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const hint = /workflow|WORKFLOW/i.test(message)
			? "推送 .github/workflows 需要令牌带 workflow 权限（classic PAT 勾 workflow，fine-grained 勾 Workflows: write）"
			: undefined;
		steps.push({ name: "source", status: "failed" });
		return fail({ code: "SOURCE_PUSH_FAILED", message, hint });
	}

	// 6. 打 tag → 工作流发 Release
	if (options.skipRelease) {
		steps.push({ name: "release", status: "skipped" });
	} else {
		if (!headSha) {
			steps.push({ name: "release", status: "failed" });
			return fail({ code: "SOURCE_EMPTY", message: "仓库没有提交，无法打 tag" });
		}
		const tag = releaseTag(id, version);
		const assetName = `${id}_${version}.zip`;
		try {
			const existing = await getReleaseByTag(client, owner, repo, tag);
			if (existing && existing.assets?.some((a: any) => a.name === assetName && a.state !== "starter")) {
				steps.push({ name: "release", status: "ok", detail: `已存在 Release 资产 ${assetName}` });
			} else {
				await ensureTagRef(client, owner, repo, tag, headSha);
				log(`已推 tag ${tag}，等待工作流产出 ${assetName}…`);
				const asset = await waitForReleaseAsset(client, owner, repo, tag, assetName, {
					timeoutMs: (options.releaseTimeoutSec ?? 240) * 1000,
					intervalMs: options.releaseIntervalMs ?? 5000,
					sleep,
					log,
				});
				if (!asset) {
					steps.push({ name: "release", status: "failed" });
					return fail({
						code: "RELEASE_TIMEOUT",
						message: `等待 Release 资产 ${assetName} 超时`,
						hint: `到 https://github.com/${owner}/${repo}/actions 查看 Release plugin 工作流：tag 版本必须等于 plugin.json 的 version，且仓库已包含 .github/workflows/release-plugin.yml`,
					});
				}
				steps.push({ name: "release", status: "ok", detail: `Release 资产 ${assetName}（${asset.size} 字节）` });
			}
		} catch (error) {
			steps.push({ name: "release", status: "failed" });
			return fail({ code: "RELEASE_FAILED", message: error instanceof Error ? error.message : String(error) });
		}
	}

	// 7. 向索引仓库提 PR
	if (options.skipPr) {
		steps.push({ name: "pr", status: "skipped" });
		report.ok = errors.length === 0;
		return report;
	}
	const prRef = parseRepoRef(options.prRepo ?? `${INDEX_REPO.owner}/${INDEX_REPO.repo}`);
	if (!prRef) return fail({ code: "PR_REPO_INVALID", message: `--pr-repo 需为 owner/repo：${options.prRepo}` });
	const upstreamFull = `${prRef.owner}/${prRef.repo}`;
	let prResult: { number: number; htmlUrl: string; headSha: string; action: "add" | "update" } | { unchanged: true } | null = null;
	try {
		const upstreamIndexFile = await client.request("GET", `/repos/${upstreamFull}/contents/index.json?ref=${INDEX_REPO.branch}`);
		const upstreamIndex = JSON.parse(Buffer.from(String(upstreamIndexFile.content ?? ""), "base64").toString("utf8"));
		// 先比对上游 main：如果上游已包含完全一致的条目，不必再提 PR
		const upstreamPlan = planIndexUpdate(upstreamIndex, entry);
		if (upstreamPlan.errors.length > 0) return fail({ code: "INDEX_PLAN_FAILED", message: upstreamPlan.errors[0].message, hint: upstreamPlan.errors[0].hint });
		if (upstreamPlan.action === "unchanged") {
			prResult = { unchanged: true };
			steps.push({ name: "pr", status: "ok", detail: "上游 main 的 index.json 已包含完全一致的条目，无需 PR" });
		} else {
			if (!options.skipSource && !options.skipRelease) {
				// 确保 Release 资产可见后再提 PR：索引校验会下载并比对它
				const asset = await findReleaseAsset(client, owner, repo, `${id}_${version}.zip`);
				if (!asset) {
					return fail({ code: "ASSET_MISSING", message: `在 ${owner}/${repo} 的 Release 里找不到资产 ${id}_${version}.zip，暂不提 PR` });
				}
			}
			const fork = await ensureFork(client, prRef.owner, prRef.repo, login, { sleep, log });
			await syncFork(client, login, prRef.repo, INDEX_REPO.branch, log);
			const forkMain = await client.request("GET", `/repos/${login}/${prRef.repo}/contents/index.json?ref=${INDEX_REPO.branch}`);
			const forkIndex = JSON.parse(Buffer.from(String(forkMain.content ?? ""), "base64").toString("utf8"));
			const plan = planIndexUpdate(forkIndex, entry);
			if (plan.errors.length > 0 || !plan.index) return fail({ code: "INDEX_PLAN_FAILED", message: plan.errors[0]?.message ?? "无法规划索引更新", hint: plan.errors[0]?.hint });
			if (plan.action === "unchanged") {
				prResult = { unchanged: true };
				steps.push({ name: "pr", status: "ok", detail: "Fork 的 index.json 已包含完全一致的条目，无需 PR" });
			} else {
				const branchName = prBranch(id, version);
				const mainRef = await client.request("GET", `/repos/${login}/${prRef.repo}/git/ref/heads/${INDEX_REPO.branch}`);
				const mainSha = String(mainRef.object.sha);
				// 重置（或创建）PR 分支到 fork main
				let branchExists = true;
				try {
					await client.request("GET", `/repos/${login}/${prRef.repo}/git/ref/heads/${branchName}`);
				} catch (error) {
					if (error instanceof GitHubError && error.status === 404) branchExists = false;
					else throw error;
				}
				if (branchExists) {
					await client.request("PATCH", `/repos/${login}/${prRef.repo}/git/refs/heads/${branchName}`, { sha: mainSha, force: true });
				} else {
					await client.request("POST", `/repos/${login}/${prRef.repo}/git/refs`, { ref: `refs/heads/${branchName}`, sha: mainSha });
				}
				const newContent = Buffer.from(JSON.stringify(plan.index, null, 2) + "\n", "utf8").toString("base64");
				const commitMessage = `${plan.action === "add" ? "feat" : "chore"}(plugin): ${plan.action === "add" ? "新增" : "更新"} ${id} ${version}`;
				const put = await client.request("PUT", `/repos/${login}/${prRef.repo}/contents/index.json`, {
					message: commitMessage,
					content: newContent,
					sha: forkMain.sha,
					branch: branchName,
				});
				const headSha = String(put?.commit?.sha ?? "");
				// 找同 head 的已开 PR
				const existingPrs = await client.request("GET", `/repos/${upstreamFull}/pulls?state=open&head=${encodeURIComponent(`${login}:${branchName}`)}`);
				const title = buildPrTitle(entry, plan.action);
				const body = buildPrBody(entry, plan.action, releaseTag(id, version));
				let pr: any;
				if (Array.isArray(existingPrs) && existingPrs.length > 0) {
					pr = await client.request("PATCH", `/repos/${upstreamFull}/pulls/${existingPrs[0].number}`, { title, body });
				} else {
					pr = await client.request("POST", `/repos/${upstreamFull}/pulls`, { title, head: `${login}:${branchName}`, base: INDEX_REPO.branch, body });
				}
				prResult = { number: Number(pr.number), htmlUrl: String(pr.html_url), headSha, action: plan.action };
				report.prUrl = prResult.htmlUrl;
				report.prNumber = prResult.number;
				steps.push({ name: "pr", status: "ok", detail: `#${prResult.number} ${prResult.htmlUrl}（${plan.action === "add" ? "新增" : "更新"}，分支 ${branchName}）` });
			}
		}
	} catch (error) {
		steps.push({ name: "pr", status: "failed" });
		return fail({ code: "PR_FAILED", message: error instanceof Error ? error.message : String(error), hint: /fork|merge-upstream/i.test(String(error)) ? "Fork 或同步失败时可在 GitHub 上手动删除旧 fork 后重跑" : undefined });
	}

	// 8. 跟踪 PR CI
	if (prResult && !("unchanged" in prResult)) {
		if (options.skipWatch) {
			steps.push({ name: "ci", status: "skipped" });
		} else {
			const ci = await watchPrChecks(client, upstreamFull, prResult.headSha, {
				pluginId: id,
				timeoutMs: (options.ciTimeoutSec ?? 300) * 1000,
				intervalMs: options.ciIntervalMs ?? 10000,
				sleep,
				log,
			});
			if (ci.state === "success") {
				steps.push({ name: "ci", status: "ok", detail: ci.detail });
			} else if (ci.state === "unrelated-failure") {
				warnings.push({ code: "CI_UNRELATED_FAILURE", message: `PR 校验有失败，但均与本次插件无关：${ci.unrelated.join("；")}` });
				steps.push({ name: "ci", status: "ok", detail: "仅原有 / 无关报错，已忽略" });
			} else if (ci.state === "relevant-failure") {
				steps.push({ name: "ci", status: "failed", detail: ci.relevant.join("；") });
				return fail({
					code: "CI_FAILED",
					message: `PR 校验未通过：${ci.relevant.join("；") || ci.detail}`,
					hint: `修正后重跑本命令会复用同一个分支 ${prBranch(id, version)} 与 PR #${prResult.number} 更新内容`,
				});
			} else {
				steps.push({ name: "ci", status: "failed", detail: ci.detail });
				return fail({ code: "CI_TIMEOUT", message: ci.detail || "等待 PR 校验超时", hint: `到 ${prResult.htmlUrl}/checks 查看状态，稍后重跑本命令继续等待` });
			}
		}
	}

	report.ok = errors.length === 0;
	return report;
}

/* ------------------------------------------------------------------ *
 * 低层 GitHub 操作（导出便于测试 / 复用）
 * ------------------------------------------------------------------ */

export async function getRepoInfo(client: GitHubClient, owner: string, repo: string): Promise<any | null> {
	try {
		return await client.request("GET", `/repos/${owner}/${repo}`);
	} catch (error) {
		if (error instanceof GitHubError && error.status === 404) return null;
		throw error;
	}
}

export async function listOwnRepos(client: GitHubClient): Promise<RepoLike[]> {
	const all: RepoLike[] = [];
	for (let page = 1; page <= 3; page += 1) {
		const pageItems = await client.request("GET", `/user/repos?per_page=100&page=${page}&affiliation=owner&sort=full_name`);
		if (!Array.isArray(pageItems) || pageItems.length === 0) break;
		all.push(...pageItems);
		if (pageItems.length < 100) break;
	}
	return all;
}

export async function getBranchHeadSha(client: GitHubClient, owner: string, repo: string, branch: string): Promise<string | null> {
	try {
		const ref = await client.request("GET", `/repos/${owner}/${repo}/git/ref/heads/${branch}`);
		return String(ref?.object?.sha ?? "") || null;
	} catch (error) {
		if (error instanceof GitHubError && (error.status === 404 || error.status === 409)) return null;
		throw error;
	}
}

export async function getTreeRecursive(client: GitHubClient, owner: string, repo: string, sha: string): Promise<Map<string, string>> {
	const tree = new Map<string, string>();
	try {
		const result = await client.request("GET", `/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`);
		for (const item of Array.isArray(result?.tree) ? result.tree : []) {
			if (item.type === "blob" && typeof item.path === "string") tree.set(item.path, String(item.sha));
		}
	} catch {
		// 空仓库或无权限读取 tree 时按空树处理（后面走建树 + 创建 ref）
	}
	return tree;
}

/** 用 Git Data API 一次提交多个文件；空仓库时创建初始提交与分支。返回提交 sha。 */
export async function commitFiles(
	client: GitHubClient,
	owner: string,
	repo: string,
	branch: string,
	headSha: string | null,
	files: SourceFile[],
	message: string,
	deletions: string[] = []
): Promise<{ sha: string }> {
	const entries: any[] = [];
	for (const file of files) {
		const blob = await client.request("POST", `/repos/${owner}/${repo}/git/blobs`, {
			content: file.content.toString("base64"),
			encoding: "base64",
		});
		entries.push({ path: file.path, mode: "100644", type: "blob", sha: blob.sha });
	}
	// 远端 <id>/ 下有、本地已删除的文件：Git Data API 里传 sha: null 即删除
	for (const stalePath of deletions) entries.push({ path: stalePath, mode: "100644", type: "blob", sha: null });
	let baseTree: string | undefined;
	if (headSha) {
		try {
			const commit = await client.request("GET", `/repos/${owner}/${repo}/git/commits/${headSha}`);
			baseTree = commit?.tree?.sha;
		} catch {
			baseTree = undefined;
		}
	}
	const tree = await client.request("POST", `/repos/${owner}/${repo}/git/trees`, {
		...(baseTree ? { base_tree: baseTree } : {}),
		tree: entries,
	});
	const commit = await client.request("POST", `/repos/${owner}/${repo}/git/commits`, {
		message,
		tree: tree.sha,
		parents: headSha ? [headSha] : [],
	});
	if (headSha) {
		await client.request("PATCH", `/repos/${owner}/${repo}/git/refs/heads/${branch}`, { sha: commit.sha, force: false });
	} else {
		await client.request("POST", `/repos/${owner}/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha });
	}
	return { sha: String(commit.sha) };
}

export async function ensureTagRef(client: GitHubClient, owner: string, repo: string, tag: string, sha: string): Promise<void> {
	try {
		await client.request("GET", `/repos/${owner}/${repo}/git/ref/tags/${tag}`);
	} catch (error) {
		if (!(error instanceof GitHubError) || error.status !== 404) {
			if (!(error instanceof GitHubError) || error.status !== 422) throw error;
		}
		try {
			await client.request("POST", `/repos/${owner}/${repo}/git/refs`, { ref: `refs/tags/${tag}`, sha });
		} catch (error2) {
			if (!(error2 instanceof GitHubError) || error2.status !== 422) throw error2;
		}
	}
}

export async function getReleaseByTag(client: GitHubClient, owner: string, repo: string, tag: string): Promise<any | null> {
	try {
		return await client.request("GET", `/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`);
	} catch (error) {
		if (error instanceof GitHubError && error.status === 404) return null;
		throw error;
	}
}

export async function findReleaseAsset(client: GitHubClient, owner: string, repo: string, assetName: string): Promise<any | null> {
	for (let page = 1; page <= 3; page += 1) {
		const releases = await client.request("GET", `/repos/${owner}/${repo}/releases?per_page=100&page=${page}`);
		if (!Array.isArray(releases) || releases.length === 0) break;
		for (const release of releases) {
			if (release.draft) continue;
			for (const asset of Array.isArray(release.assets) ? release.assets : []) {
				if (asset.name === assetName) return asset;
			}
		}
		if (releases.length < 100) break;
	}
	return null;
}

export async function waitForReleaseAsset(
	client: GitHubClient,
	owner: string,
	repo: string,
	tag: string,
	assetName: string,
	opts: { timeoutMs: number; intervalMs: number; sleep: (ms: number) => Promise<void>; log: (line: string) => void }
): Promise<any | null> {
	const deadline = Date.now() + opts.timeoutMs;
	let waited = 0;
	while (true) {
		const release = await getReleaseByTag(client, owner, repo, tag);
		if (release && !release.draft) {
			const asset = (Array.isArray(release.assets) ? release.assets : []).find((a: any) => a.name === assetName);
			if (asset) return asset;
		}
		if (Date.now() >= deadline) return null;
		await opts.sleep(opts.intervalMs);
		waited += opts.intervalMs;
		if (waited % 30000 === 0) opts.log(`仍在等待 Release 资产（已等 ${Math.round(waited / 1000)} 秒）…`);
	}
}

/** 确保当前账号有索引仓库的 fork；没有就创建并等它可用。 */
export async function ensureFork(
	client: GitHubClient,
	upstreamOwner: string,
	upstreamRepo: string,
	login: string,
	opts: { sleep: (ms: number) => Promise<void>; log: (line: string) => void }
): Promise<{ owner: string; repo: string }> {
	const existing = await getRepoInfo(client, login, upstreamRepo);
	if (existing) return { owner: login, repo: upstreamRepo };
	opts.log(`创建 fork：${login}/${upstreamRepo}…`);
	await client.request("POST", `/repos/${upstreamOwner}/${upstreamRepo}/forks`, { default_branch_only: true });
	for (let attempt = 0; attempt < 30; attempt += 1) {
		await opts.sleep(2000);
		const fork = await getRepoInfo(client, login, upstreamRepo);
		if (fork) return { owner: login, repo: upstreamRepo };
	}
	throw new Error(`fork ${login}/${upstreamRepo} 尚未就绪，请稍后重跑`);
}

export async function syncFork(
	client: GitHubClient,
	login: string,
	repo: string,
	branch: string,
	log: (line: string) => void
): Promise<void> {
	try {
		await client.request("POST", `/repos/${login}/${repo}/merge-upstream`, { branch });
		log(`已把 ${login}/${repo} fork 的 ${branch} 同步到上游最新`);
	} catch (error) {
		// 409 = 分支已同步；其余（如 fork 落后且有保护）只告警，后续按 fork 当前 main 继续
		const message = error instanceof Error ? error.message : String(error);
		if (!/409|already up to date|没有可合并/i.test(message)) log(`同步 fork 时跳过：${message}`);
	}
}

export type CheckRunLike = {
	id?: number;
	name?: string;
	status?: string;
	conclusion?: string | null;
	html_url?: string;
	details_url?: string;
	output?: { title?: string; summary?: string };
};

/**
 * 轮询 PR 头提交的 check-runs：全部完成才算结束；失败时取 annotations 区分「本插件相关」与「原有 / 无关」。
 */
export async function watchPrChecks(
	client: GitHubClient,
	upstreamFull: string,
	headSha: string,
	opts: { pluginId: string; timeoutMs: number; intervalMs: number; sleep: (ms: number) => Promise<void>; log: (line: string) => void }
): Promise<{ state: "success" | "relevant-failure" | "unrelated-failure" | "timeout"; detail: string; relevant: string[]; unrelated: string[] }> {
	const deadline = Date.now() + opts.timeoutMs;
	while (true) {
		let runs: CheckRunLike[] = [];
		try {
			const result = await client.request("GET", `/repos/${upstreamFull}/commits/${headSha}/check-runs?per_page=100`, undefined, {
				accept: "application/vnd.github+json",
			});
			runs = Array.isArray(result?.check_runs) ? result.check_runs : [];
		} catch (error) {
			if (error instanceof GitHubError && error.status === 404) runs = [];
			else throw error;
		}
		if (runs.length > 0 && runs.every((run) => run.status === "completed")) {
			const failed = runs.filter((run) => run.conclusion && !["success", "neutral", "skipped"].includes(run.conclusion));
			if (failed.length === 0) {
				return { state: "success", detail: `check-runs 全部通过（${runs.map((r) => r.name).join("、")}）`, relevant: [], unrelated: [] };
			}
			const relevant: string[] = [];
			const unrelated: string[] = [];
			for (const run of failed) {
				let annotations: any[] = [];
				if (typeof run.id === "number") {
					try {
						const result = await client.request("GET", `/repos/${upstreamFull}/check-runs/${run.id}/annotations?per_page=100`, undefined, {
							accept: "application/vnd.github+json",
						});
						if (Array.isArray(result)) annotations = result;
					} catch {
						annotations = [];
					}
				}
				const classified = classifyCheckAnnotations(annotations, opts.pluginId);
				relevant.push(...classified.relevant);
				unrelated.push(...classified.unrelated);
				if (classified.relevant.length === 0 && classified.unrelated.length === 0) {
					// 没有 annotations：用 output.title/summary 判断，仍无法判定则把整条视为与本次 PR 相关（至少不能当作无关忽略）
					const output = `${run.output?.title ?? ""} ${run.output?.summary ?? ""}`;
					if (output.includes(opts.pluginId)) relevant.push(`${run.name ?? "check"}：${output.trim().slice(0, 300)}`);
					else unrelated.push(`${run.name ?? "check"} 失败（无 annotations，${run.html_url ?? run.details_url ?? ""}）`);
				}
			}
			if (relevant.length > 0) return { state: "relevant-failure", detail: `${relevant.length} 条与本插件相关的报错`, relevant, unrelated };
			return { state: "unrelated-failure", detail: `${unrelated.length} 条无关报错`, relevant, unrelated };
		}
		if (Date.now() >= deadline) {
			return {
				state: "timeout",
				detail: runs.length === 0 ? "PR 上还没有出现 check-runs" : `仍有 check-run 未完成：${runs.filter((r) => r.status !== "completed").map((r) => r.name).join("、")}`,
				relevant: [],
				unrelated: [],
			};
		}
		await opts.sleep(opts.intervalMs);
	}
}

/* ------------------------------------------------------------------ *
 * CLI
 * ------------------------------------------------------------------ */

function option(argv: string[], name: string): string | undefined {
	const index = argv.indexOf(name);
	if (index < 0) return undefined;
	return argv[index + 1];
}

function printUsage(): void {
	console.log(`用法: node plugin_release.ts <插件目录> [选项]

选项:
  --check                 只做本地发布门禁，打印索引条目草稿（不联网）
  --official              官方插件：放行保留作者名 aiverse（第三方不要加）
  --repo <owner/repo>     指定源码仓库
  --new-repo [name]       新建源码仓库（默认 <publisher>-plugins）
  --yes                   非交互：有候选仓库就选它，没有就新建
  --token <t>             GitHub 令牌（默认读 GITHUB_TOKEN 或 ~/.aiverse/git-credentials）
  --credentials <file>    覆盖 git-credentials 路径
  --tags a,b              商店标签（最多 4 个；${INDEX_TAGS.join(" / ")}）
  --logo <url> / --homepage <url> / --min-api <ver>
  --skip-source / --skip-release / --skip-pr / --skip-watch
  --pr-repo <owner/repo>  覆盖索引仓库（默认 ${INDEX_REPO.owner}/${INDEX_REPO.repo}）
  --timeout <秒>          等 Release 的超时（默认 240）
  --ci-timeout <秒>       等 PR 校验的超时（默认 300）
  --interval <秒>         Release 轮询间隔（默认 5）
  --ci-interval <秒>      校验轮询间隔（默认 10）
  --dry-run               只打印步骤，不发修改请求
  --json                  输出 JSON 报告`);
}

async function promptLine(question: string): Promise<string> {
	const readline = await import("node:readline/promises");
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	try {
		return await rl.question(question);
	} finally {
		rl.close();
	}
}

function printReport(report: PublishReport, asJson: boolean): void {
	if (asJson) {
		console.log(JSON.stringify(report, null, 2));
		return;
	}
	console.log("");
	for (const step of report.steps) {
		const mark = step.status === "ok" ? "✓" : step.status === "planned" ? "·" : step.status === "skipped" ? "-" : "✗";
		console.log(`${mark} ${step.name}${step.detail ? `：${step.detail}` : ""}`);
	}
	if (report.warnings.length > 0) {
		console.log(`警告 ${report.warnings.length} 条：`);
		for (const w of report.warnings) console.log(`  - [${w.code}] ${w.message}`);
	}
	if (report.errors.length > 0) {
		console.log(`失败：`);
		for (const e of report.errors) console.log(`  - [${e.code}] ${e.message}${e.hint ? `\n    提示：${e.hint}` : ""}`);
	}
	if (report.ok) {
		console.log(`\n发布流程完成：${report.repoUrl ?? ""}${report.prUrl ? ` → ${report.prUrl}` : ""}`);
	}
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
	if (argv.includes("--help") || argv.includes("-h") || argv.length === 0) {
		printUsage();
		return argv.length === 0 ? 2 : 0;
	}
	const valueOptions = new Set([
		"--repo", "--new-repo", "--token", "--credentials", "--tags", "--logo", "--homepage", "--min-api",
		"--pr-repo", "--timeout", "--ci-timeout", "--interval", "--ci-interval",
	]);
	const boolOptions = new Set(["--check", "--yes", "--dry-run", "--official", "--skip-source", "--skip-release", "--skip-pr", "--skip-watch", "--json"]);
	let target: string | undefined;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (valueOptions.has(arg)) {
			i += 1;
			continue;
		}
		if (boolOptions.has(arg)) continue;
		if (arg.startsWith("-")) {
			console.error(`未知选项：${arg}`);
			return 2;
		}
		if (!target) target = arg;
	}
	if (!target) {
		console.error("缺少插件目录");
		return 2;
	}
	const dryRun = argv.includes("--dry-run") || argv.includes("--check");
	const newRepoFlag = argv.includes("--new-repo");
	const newRepoValue = option(argv, "--new-repo");
	const tagsRaw = option(argv, "--tags");
	const options: PublishOptions = {
		dir: target,
		token: option(argv, "--token"),
		credentialsPath: option(argv, "--credentials"),
		repo: option(argv, "--repo"),
		newRepo: newRepoFlag ? (newRepoValue && !newRepoValue.startsWith("-") ? newRepoValue : true) : undefined,
		yes: argv.includes("--yes"),
		dryRun,
		official: argv.includes("--official"),
		skipSource: argv.includes("--skip-source"),
		skipRelease: argv.includes("--skip-release"),
		skipPr: argv.includes("--skip-pr"),
		skipWatch: argv.includes("--skip-watch"),
		prRepo: option(argv, "--pr-repo"),
		tags: tagsRaw ? tagsRaw.split(",").map((t) => t.trim()).filter(Boolean) : undefined,
		logo: option(argv, "--logo"),
		homepage: option(argv, "--homepage"),
		minApi: option(argv, "--min-api"),
		releaseTimeoutSec: option(argv, "--timeout") ? Number(option(argv, "--timeout")) : undefined,
		ciTimeoutSec: option(argv, "--ci-timeout") ? Number(option(argv, "--ci-timeout")) : undefined,
		releaseIntervalMs: option(argv, "--interval") ? Number(option(argv, "--interval")) * 1000 : undefined,
		ciIntervalMs: option(argv, "--ci-interval") ? Number(option(argv, "--ci-interval")) * 1000 : undefined,
		prompt: process.stdin.isTTY ? promptLine : undefined,
		log: argv.includes("--json") ? (line: string) => console.error(line) : undefined,
	};
	if (!dryRun && process.stdin.isTTY) options.prompt = promptLine;
	const report = await runPublish(options);
	printReport(report, argv.includes("--json"));
	return report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().then((code) => process.exit(code)).catch((error) => {
		console.error(error);
		process.exit(2);
	});
}
