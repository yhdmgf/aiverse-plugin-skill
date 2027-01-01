import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	lintManifest,
	lintPlugin,
	parseRange,
	parseSemVer,
	rangeMatches,
} from "../scripts/plugin_release.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const helloDir = path.join(here, "fixtures", "hello");
const tempDirs: string[] = [];

after(() => {
	for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
	const dir = mkdtempSync(path.join(os.tmpdir(), "aiverse-plugin-"));
	tempDirs.push(dir);
	return dir;
}

function baseManifest(): Record<string, any> {
	return {
		manifestVersion: 1,
		id: "demo.hello",
		name: { default: "Hello", "zh-CN": "你好" },
		version: "1.0.0",
		publisher: "demo",
		repository: "https://github.com/demo/aiverse-plugin-hello",
		description: { default: "A minimal fixture.", "zh-CN": "最小测试样本。" },
		license: "MIT",
		engines: { pluginApi: "^1.1.0" },
		runtime: { type: "javascript", entry: "dist/main.js" },
		contributes: {
			tools: [
				{
					id: "echo",
					title: { default: "Echo" },
					inputSchema: "schemas/echo.json",
					handler: "tools.echo",
				},
			],
		},
	};
}

function writePlugin(manifest: unknown, files: Record<string, string> = {}): string {
	const dir = tempDir();
	writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(manifest, null, "\t"));
	for (const [relative, content] of Object.entries(files)) {
		const target = path.join(dir, relative);
		mkdirSync(path.dirname(target), { recursive: true });
		writeFileSync(target, content);
	}
	return dir;
}

const RUNTIME_JS = `const readline = require("node:readline");
const handlers = { "tools.echo": async (args) => ({ message: "hi " + (args.name || "world") }) };
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  const handler = handlers[msg.params?.handler];
  if (!handler) return process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: "HANDLER_NOT_FOUND", message: msg.params?.handler } }) + "\\n");
  Promise.resolve(handler(msg.params.args || {})).then((result) => {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
  });
});
`;

const SCHEMA = JSON.stringify({ type: "object", properties: {} });

/* ------------------------------------------------------------------ *
 * SemVer / range
 * ------------------------------------------------------------------ */

test("semver 与范围解析对齐宿主", () => {
	assert.ok(parseSemVer("1.1.0-beta.1"));
	assert.equal(parseSemVer("1.0"), null);
	assert.equal(parseSemVer("01.0.0"), null);
	assert.ok(rangeMatches("^1.1.0", parseSemVer("1.9.0")!));
	assert.equal(rangeMatches("^1.0.0", parseSemVer("1.1.0")!), true);
	assert.equal(rangeMatches("~1.0.0", parseSemVer("1.1.0")!), false);
	assert.equal(rangeMatches(">=1.0.0 <2.0.0", parseSemVer("1.1.0")!), true);
	assert.equal(parseRange("1.x"), null);
	assert.equal(parseRange(">=1.0.0 || <2.0.0"), null);
	assert.equal(parseRange("1.0.0 - 2.0.0"), null);
});

/* ------------------------------------------------------------------ *
 * 清单
 * ------------------------------------------------------------------ */

test("完整插件目录通过校验", () => {
	const result = lintPlugin(helloDir, { assetUrl: "https://example.com/demo.hello_1.0.0.zip" });
	assert.equal(result.ok, true, JSON.stringify(result.errors));
	assert.equal(result.errors.length, 0);
	assert.ok(result.manifest);
	assert.equal(result.manifest?.id, "demo.hello");
	assert.match(result.importLink ?? "", /^aiverse:\/\/plugin\?url=https%3A%2F%2Fexample\.com%2F/);
	assert.ok(result.stats && result.stats.files >= 6);
});

test("id 与 publisher 必须匹配", () => {
	const manifest = baseManifest();
	manifest.publisher = "someone";
	const result = lintManifest(manifest);
	assert.equal(result.manifest, null);
	assert.ok(result.errors.some((issue) => issue.path === "publisher"));

	const devId = baseManifest();
	devId.id = "dev-demo.hello";
	devId.publisher = "dev-demo";
	const devResult = lintManifest(devId);
	assert.equal(devResult.manifest, null);
	assert.ok(devResult.errors.some((issue) => issue.path === "id" && /dev-/.test(issue.message)));
});

test("未知顶层字段与未知贡献类型被拒绝", () => {
	const manifest = baseManifest();
	manifest.theme = "dark";
	manifest.contributes = { theme: [] };
	const result = lintManifest(manifest);
	const codes = result.errors.map((issue) => issue.code);
	assert.ok(codes.includes("UNSUPPORTED_FIELD"));
	assert.ok(codes.includes("UNSUPPORTED_CONTRIBUTION"));
});

test("tools 必须配套 runtime", () => {
	const manifest = baseManifest();
	delete manifest.runtime;
	const result = lintManifest(manifest);
	assert.ok(result.errors.some((issue) => issue.path === "runtime"));
});

test("hook 模式必须与事件匹配", () => {
	const manifest = baseManifest();
	manifest.contributes.hooks = [
		{ id: "before", event: "agent.tool.before", handler: "hooks.before", mode: "observe" },
	];
	const result = lintManifest(manifest);
	const issue = result.errors.find((item) => item.path === "contributes.hooks[0].mode");
	assert.ok(issue);
	assert.match(issue?.message ?? "", /transform/);
});

test("未知 hook 事件被拒绝", () => {
	const manifest = baseManifest();
	manifest.contributes.hooks = [{ id: "x", event: "agent.unknown", handler: "hooks.x" }];
	const result = lintManifest(manifest);
	assert.ok(result.errors.some((issue) => issue.path === "contributes.hooks[0].event"));
});

test("uiEntries 槽位规则：settings 只收页面、同一槽位最多两个", () => {
	const manifest = baseManifest();
	manifest.contributes.uiEntries = [
		{ id: "a", slot: "settings.general", title: { default: "A" }, handler: "actions.a" },
		{ id: "b", slot: "settings.general", title: { default: "B" }, page: "pages/a.html" },
		{ id: "c", slot: "settings.general", title: { default: "C" }, page: "pages/b.html" },
	];
	const result = lintManifest(manifest);
	assert.ok(result.errors.some((issue) => issue.path === "contributes.uiEntries[0].slot"));
	assert.ok(result.errors.some((issue) => /最多声明 2 个/.test(issue.message)));
});

test("backup.data 必须配合备份授权与导出 hook", () => {
	const manifest = baseManifest();
	manifest.contributes.uiEntries = [
		{ id: "data", slot: "backup.data", title: { default: "Data" } },
	];
	const result = lintManifest(manifest);
	assert.ok(result.errors.some((issue) => issue.path === "contributes.backup"));
	assert.ok(result.errors.some((issue) => issue.path === "contributes.hooks"));
});

test("样式令牌范围与颜色格式", () => {
	const manifest = baseManifest();
	manifest.styleTokens = { cardRadius: 49, topBarOpacity: 5, iconColor: "#12345" };
	const result = lintManifest(manifest);
	assert.equal(result.errors.filter((issue) => issue.code === "FIELD_INVALID").length, 3);
	const okManifest = baseManifest();
	okManifest.styleTokens = { cardRadius: 24, topBarOpacity: 90, iconColor: "primary" };
	assert.equal(lintManifest(okManifest).errors.length, 0);
});

test("样式令牌：气泡样式只接受 9 个固定 id", () => {
	const ok = baseManifest();
	ok.styleTokens = { userBubbleStyle: "comic", assistantBubbleStyle: "no_bubble" };
	const okResult = lintManifest(ok);
	assert.equal(okResult.errors.length, 0, JSON.stringify(okResult.errors));
	assert.equal((okResult.manifest!.styleTokens as any).userBubbleStyle, "comic");
	assert.equal((okResult.manifest!.styleTokens as any).assistantBubbleStyle, "no_bubble");

	const bad = baseManifest();
	bad.styleTokens = { userBubbleStyle: "bogus", assistantBubbleStyle: 1 as any };
	const badResult = lintManifest(bad);
	assert.equal(badResult.errors.filter((issue) => issue.code === "FIELD_INVALID").length, 2);
	assert.ok(badResult.errors.some((issue) => issue.path === "styleTokens.userBubbleStyle"));
	assert.ok(badResult.errors.some((issue) => issue.path === "styleTokens.assistantBubbleStyle"));
});

test("图标只接受 png / webp 与内置名", () => {
	const manifest = baseManifest();
	manifest.icon = "assets/icon.svg";
	const result = lintManifest(manifest);
	assert.ok(result.errors.some((issue) => issue.path === "icon"));
	const builtin = baseManifest();
	builtin.icon = "sparkles";
	assert.equal(lintManifest(builtin).errors.length, 0);
});

test("runtime 入口后缀与命令约束", () => {
	const manifest = baseManifest();
	manifest.runtime = { type: "javascript", entry: "src/main.ts" };
	let result = lintManifest(manifest);
	assert.ok(result.errors.some((issue) => issue.path === "runtime.entry"));

	const absolute = baseManifest();
	absolute.runtime = { type: "javascript", entry: "dist/main.js", command: ["/usr/bin/node", "dist/main.js"] };
	result = lintManifest(absolute);
	assert.ok(result.errors.some((issue) => issue.path === "runtime.command[0]"));
});

test("同一类型内 id 重复被拒绝", () => {
	const manifest = baseManifest();
	manifest.contributes.tools.push({
		id: "echo",
		title: { default: "Echo 2" },
		inputSchema: "schemas/echo2.json",
		handler: "tools.echo2",
	});
	const result = lintManifest(manifest);
	assert.ok(result.errors.some((issue) => issue.code === "DUPLICATE_ID"));
});

test("清单 providers 只接受 openai 格式", () => {
	const manifest = baseManifest();
	manifest.contributes.providers = [
		{
			id: "proxy",
			name: { default: "Proxy" },
			description: { default: "Proxy" },
			format: "anthropic",
			baseUrl: "http://127.0.0.1:8080/v1",
		},
	];
	const result = lintManifest(manifest);
	assert.ok(result.errors.some((issue) => issue.path === "contributes.providers[0].format"));
});

test("会话源必须提供 listSessions 与 readSession", () => {
	const manifest = baseManifest();
	manifest.contributes.sessionSources = [
		{ id: "remote", title: { default: "Remote" }, handlers: { refresh: "sessions.refresh" } },
	];
	const result = lintManifest(manifest);
	assert.ok(result.errors.some((issue) => issue.path.endsWith("handlers.listSessions")));
	assert.ok(result.errors.some((issue) => issue.path.endsWith("handlers.readSession")));
});

test("executionBackends：合法声明通过，缺省能力与 title/name 兼容", () => {
	const manifest = baseManifest();
	manifest.contributes.executionBackends = [
		{
			id: "remote",
			name: "远程执行后端",
			description: "通过插件进程转发文件与命令",
			handlers: { fs: "backend.fs", exec: "backend.exec", workspaceList: "backend.list" },
		},
		{
			id: "terminal-only",
			title: { default: "Terminal", "zh-CN": "终端" },
			capabilities: { filesystem: false, command: false, terminal: true, workspaceDiscovery: "hybrid", isRemoteEnvironment: false, projectConfigLocation: "workspaceDir" },
			handlers: { terminal: "backend.terminal" },
		},
	];
	const result = lintManifest(manifest);
	assert.equal(result.manifest !== null, true, JSON.stringify(result.errors));
	assert.equal(result.errors.length, 0);
	const backends = (result.manifest!.contributes as any).executionBackends;
	assert.equal(backends[0].capabilities.filesystem, true);
	assert.equal(backends[0].capabilities.terminal, false);
	assert.equal(backends[0].capabilities.workspaceDiscovery, "scan");
	assert.equal(backends[0].capabilities.projectConfigLocation, "appPrivateDir");
	assert.equal(backends[1].capabilities.filesystem, false);
	assert.equal(backends[1].capabilities.workspaceDiscovery, "hybrid");
});

test("executionBackends：能力开启时必须提供对应 handler，枚举与 id 重复要报错", () => {
	const missing = baseManifest();
	missing.contributes.executionBackends = [{ id: "remote", title: "Remote", handlers: {} }];
	const missingResult = lintManifest(missing);
	assert.ok(missingResult.errors.some((issue) => issue.path.endsWith("handlers.fs")));
	assert.ok(missingResult.errors.some((issue) => issue.path.endsWith("handlers.exec")));

	const invalid = baseManifest();
	invalid.contributes.executionBackends = [
		{
			id: "remote",
			title: "Remote",
			capabilities: { workspaceDiscovery: "watch", projectConfigLocation: "tmp" },
			handlers: { fs: "backend.fs", exec: "backend.exec" },
		},
	];
	const invalidResult = lintManifest(invalid);
	assert.ok(invalidResult.errors.some((issue) => issue.path.endsWith("workspaceDiscovery")));
	assert.ok(invalidResult.errors.some((issue) => issue.path.endsWith("projectConfigLocation")));

	const remoteWorkspace = baseManifest();
	remoteWorkspace.contributes.executionBackends = [
		{
			id: "remote",
			title: "Remote",
			capabilities: { projectConfigLocation: "workspaceDir" },
			handlers: { fs: "backend.fs", exec: "backend.exec" },
		},
	];
	const remoteWorkspaceResult = lintManifest(remoteWorkspace);
	assert.ok(
		remoteWorkspaceResult.errors.some((issue) =>
			issue.path.endsWith("executionBackends[0].capabilities.projectConfigLocation"),
		),
	);

	const duplicate = baseManifest();
	duplicate.contributes.executionBackends = [
		{ id: "remote", title: "One", capabilities: { filesystem: false, command: false }, handlers: {} },
		{ id: "remote", title: "Two", capabilities: { filesystem: false, command: false }, handlers: {} },
	];
	assert.ok(lintManifest(duplicate).errors.some((issue) => issue.code === "DUPLICATE_ID"));

	const tooMany = baseManifest();
	tooMany.contributes.executionBackends = Array.from({ length: 33 }, (_, index) => ({
		id: `backend${index}`,
		title: "Backend",
		capabilities: { filesystem: false, command: false },
		handlers: {},
	}));
	assert.ok(lintManifest(tooMany).errors.some((issue) => issue.code === "FIELD_INVALID"));
});

test("workflows：必填 startTurn / cancelTurn，capabilities 默认值与枚举", () => {
	const manifest = baseManifest();
	manifest.contributes.workflows = [
		{
			id: "chat",
			title: "插件工作流",
			capabilities: { compaction: true, attachments: true },
			handlers: { startTurn: "workflow.start", cancelTurn: "workflow.cancel", compact: "workflow.compact" },
		},
	];
	const result = lintManifest(manifest);
	assert.equal(result.errors.length, 0, JSON.stringify(result.errors));
	const workflow = (result.manifest!.contributes as any).workflows[0];
	assert.equal(workflow.capabilities.streaming, true);
	assert.equal(workflow.capabilities.tools, true);
	assert.equal(workflow.capabilities.titleGeneration, false);
	assert.equal(workflow.capabilities.attachments, true);
	assert.equal(workflow.handlers.generateTitle, undefined);

	const bad = baseManifest();
	bad.contributes.workflows = [
		{ id: "chat", title: "Bad", handlers: {} },
		{ id: "bad-id", title: "", handlers: { startTurn: "工作流", cancelTurn: "workflow.cancel" } },
	];
	const badResult = lintManifest(bad);
	assert.ok(badResult.errors.some((issue) => issue.path.endsWith("handlers.startTurn")));
	assert.ok(badResult.errors.some((issue) => issue.path.endsWith("handlers.cancelTurn")));
	assert.ok(badResult.errors.some((issue) => issue.path.endsWith("title")));
});

test("executionBackends / workflows 声明时必须配套 runtime，且旧 API 范围给出提示", () => {
	const noRuntime = baseManifest();
	delete noRuntime.runtime;
	noRuntime.contributes = {
		executionBackends: [
			{ id: "remote", title: "Remote", capabilities: { filesystem: false, command: false }, handlers: {} },
		],
	};
	const backendResult = lintManifest(noRuntime);
	assert.ok(backendResult.errors.some((issue) => issue.code === "FIELD_MISSING" && issue.path === "runtime"));

	const workflowNoRuntime = baseManifest();
	delete workflowNoRuntime.runtime;
	workflowNoRuntime.contributes = {
		workflows: [{ id: "chat", title: "Chat", handlers: { startTurn: "workflow.start", cancelTurn: "workflow.cancel" } }],
	};
	assert.ok(lintManifest(workflowNoRuntime).errors.some((issue) => issue.code === "FIELD_MISSING" && issue.path === "runtime"));

	const oldApi = baseManifest();
	oldApi.engines = { pluginApi: "^1.0.0" };
	oldApi.contributes = {
		workflows: [{ id: "chat", title: "Chat", handlers: { startTurn: "workflow.start", cancelTurn: "workflow.cancel" } }],
	};
	const oldResult = lintManifest(oldApi);
	assert.equal(oldResult.errors.length, 0, JSON.stringify(oldResult.errors));
	assert.ok(oldResult.warnings.some((issue) => issue.code === "API_RANGE_TOO_LOW"));
});

test("工具 inputSchema 必须是 object 根", () => {
	const manifest = baseManifest();
	const dir = writePlugin(manifest, {
		"dist/main.js": RUNTIME_JS,
		"schemas/echo.json": JSON.stringify({ type: "string" }),
	});
	const result = lintPlugin(dir);
	assert.equal(result.ok, false);
	assert.ok(result.errors.some((issue) => /type.*object|object/.test(issue.message)));
});

test("包内大小写重名与 node_modules 提示", () => {
	const manifest = baseManifest();
	const dir = writePlugin(manifest, {
		"dist/main.js": RUNTIME_JS,
		"schemas/echo.json": SCHEMA,
		"pages/A.js": "1",
		"pages/a.js": "2",
		"node_modules/pkg/index.js": "1",
	});
	const result = lintPlugin(dir);
	assert.ok(result.errors.some((issue) => issue.code === "ARCHIVE_DUPLICATE_ENTRY"));
	assert.ok(result.notes.some((issue) => issue.path === "node_modules"));
});

test("fixture 目录里的文件都被正确统计", () => {
	const files = readdirSync(helloDir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
	assert.ok(files.length >= 6);
	assert.match(readFileSync(path.join(helloDir, "dist", "main.js"), "utf8"), /tools\.echo/);
});

/* ------------------------------------------------------------------ *
 * 30e456a 新增：sessions / themes / 新 Hook 事件
 * ------------------------------------------------------------------ */

test("sessions：合法声明、必填 readMessages、未知字段与数量上限", () => {
	const ok = baseManifest();
	ok.contributes.sessions = [
		{
			id: "remote",
			title: { default: "Remote", "zh-CN": "远程" },
			description: "可选说明",
			handlers: { refresh: "sessions.refresh", readMessages: "sessions.read", watchMessages: "sessions.watch" },
		},
	];
	const okResult = lintManifest(ok);
	assert.equal(okResult.errors.length, 0, JSON.stringify(okResult.errors));
	assert.equal((okResult.manifest!.contributes as any).sessions[0].handlers.readMessages, "sessions.read");

	const missing = baseManifest();
	missing.contributes.sessions = [{ id: "remote", title: "Remote", handlers: { refresh: "sessions.refresh" } }];
	const missingResult = lintManifest(missing);
	assert.ok(missingResult.errors.some((issue) => issue.path === "contributes.sessions[0].handlers.readMessages"));

	const extra = baseManifest();
	extra.contributes.sessions = [{ id: "remote", title: "Remote", bogus: 1, handlers: { readMessages: "sessions.read" } }];
	assert.ok(lintManifest(extra).errors.some((issue) => issue.code === "UNSUPPORTED_FIELD" && issue.path.endsWith(".bogus")));

	const duplicate = baseManifest();
	duplicate.contributes.sessions = [
		{ id: "remote", title: "One", handlers: { readMessages: "sessions.read" } },
		{ id: "remote", title: "Two", handlers: { readMessages: "sessions.read" } },
	];
	assert.ok(lintManifest(duplicate).errors.some((issue) => issue.code === "DUPLICATE_ID"));

	const noRuntime = baseManifest();
	delete noRuntime.runtime;
	noRuntime.contributes = { sessions: [{ id: "remote", title: "Remote", handlers: { readMessages: "sessions.read" } }] };
	assert.ok(lintManifest(noRuntime).errors.some((issue) => issue.code === "FIELD_MISSING" && issue.path === "runtime"));

	const tooMany = baseManifest();
	tooMany.contributes.sessions = Array.from({ length: 33 }, (_, index) => ({
		id: `s${index}`,
		title: "Remote",
		handlers: { readMessages: "sessions.read" },
	}));
	assert.ok(lintManifest(tooMany).errors.some((issue) => issue.code === "FIELD_INVALID" && issue.path === "contributes.sessions"));
});

test("themes：不需要 runtime，纯主题插件可安装且校验 JSON 规格与资产", () => {
	const manifest = baseManifest();
	delete manifest.runtime;
	manifest.contributes = { themes: [{ id: "midnight", file: "themes/midnight.json" }] };
	const themeSpec = {
		schemaVersion: 1,
		name: "Midnight",
		app: {
			light: {
				primary: "#6750A4", secondary: "#625B71", tertiary: "#7D5260", background: "#FFFBFE", surface: "#FFFBFE",
				surfaceVariant: "#E7E0EC", onSurface: "#1C1B1F", onSurfaceVariant: "#49454F", outline: "#79747E", outlineVariant: "#CAC4D0",
			},
			dark: {
				primary: "#D0BCFF", secondary: "#CCC2DC", tertiary: "#EFB8C8", background: "#1C1B1F", surface: "#1C1B1F",
				surfaceVariant: "#49454F", onSurface: "#E6E1E5", onSurfaceVariant: "#CAC4D0", outline: "#938F99", outlineVariant: "#49454F",
			},
		},
		background: { file: "assets/bg.png", opacity: 0.15 },
	};
	const dir = writePlugin(manifest, {
		"themes/midnight.json": JSON.stringify(themeSpec),
		"assets/bg.png": "fake-png-bytes",
	});
	const result = lintPlugin(dir);
	assert.equal(result.ok, true, JSON.stringify(result.errors));
	assert.equal(result.errors.length, 0);

	const bad = baseManifest();
	delete bad.runtime;
	bad.contributes = { themes: [{ id: "midnight", file: "themes/midnight.json" }] };
	const badDir = writePlugin(bad, {
		"themes/midnight.json": JSON.stringify({
			schemaVersion: 1,
			name: "Bad",
			app: { ...themeSpec.app, light: { ...themeSpec.app.light, background: "#000000" } },
			background: { file: "assets/missing.png", opacity: 0.5 },
		}),
	});
	const badResult = lintPlugin(badDir);
	assert.ok(badResult.errors.some((issue) => issue.code === "CONTENT_INVALID" && /亮度/.test(issue.message)));
	assert.ok(badResult.errors.some((issue) => issue.code === "CONTENT_INVALID" && /资产文件不存在/.test(issue.message)));
	assert.ok(badResult.errors.some((issue) => issue.code === "CONTENT_INVALID" && /opacity/.test(issue.message)));
});

test("themes：iconColors 允许单侧为空对象，只要另一侧至少有一个角色色", () => {
	const manifest = baseManifest();
	delete manifest.runtime;
	manifest.contributes = { themes: [{ id: "midnight", file: "themes/midnight.json" }] };
	const validDir = writePlugin(manifest, {
		"themes/midnight.json": JSON.stringify({
			schemaVersion: 1,
			name: "Colors",
			iconColors: { light: {}, dark: { normal: "#112233" } },
		}),
	});
	const valid = lintPlugin(validDir);
	assert.equal(valid.ok, true, JSON.stringify(valid.errors));

	const emptyDir = writePlugin(manifest, {
		"themes/midnight.json": JSON.stringify({
			schemaVersion: 1,
			name: "Colors",
			iconColors: { light: {} },
		}),
	});
	assert.ok(lintPlugin(emptyDir).errors.some((issue) => issue.code === "CONTENT_INVALID"));
});

test("themes：glyphs 接受归一化内置图形名（Feather + Lucide 补充）与 * 兜底，拒绝未知或重复键", () => {
	const manifest = baseManifest();
	delete manifest.runtime;
	manifest.contributes = { themes: [{ id: "midnight", file: "themes/midnight.json" }] };
	const validDir = writePlugin(manifest, {
		"themes/midnight.json": JSON.stringify({
			schemaVersion: 1,
			name: "Glyphs",
			glyphs: {
				Trash2: { file: "assets/trash.png" },
				OctagonAlert: { darkColor: "#445566" },
				PinOff: { lightColor: "#778899" },
				WandSparkles: { lightColor: "#AABBCC" },
				"*": { lightColor: "#112233" },
			},
		}),
		"assets/trash.png": "fake-png-bytes",
	});
	const valid = lintPlugin(validDir);
	assert.equal(valid.ok, true, JSON.stringify(valid.errors));

	for (const glyphs of [
		{ "not-an-icon": { lightColor: "#112233" } },
		{ Trash2: { lightColor: "#112233" }, "trash-2": { lightColor: "#334455" } },
		{ "bad/key": { lightColor: "#112233" } },
		{ search: {} },
	]) {
		const dir = writePlugin(manifest, {
			"themes/midnight.json": JSON.stringify({ schemaVersion: 1, name: "Glyphs", glyphs }),
		});
		const result = lintPlugin(dir);
		assert.ok(result.errors.some((issue) => issue.code === "CONTENT_INVALID"), JSON.stringify(glyphs));
	}
});

test("themes：1–8 项且必须是纯主题清单", () => {
	const pure = baseManifest();
	delete pure.runtime;
	pure.contributes = { themes: [{ id: "midnight", file: "themes/midnight.json" }] };
	assert.equal(lintManifest(pure).errors.length, 0);

	const tooMany = baseManifest();
	delete tooMany.runtime;
	tooMany.contributes = {
		themes: Array.from({ length: 9 }, (_, i) => ({ id: `t${i}`, file: `themes/t${i}.json` })),
	};
	assert.ok(lintManifest(tooMany).errors.some((e) => e.code === "FIELD_INVALID" && e.path === "contributes.themes"));

	const withRuntime = baseManifest();
	withRuntime.contributes = { themes: [{ id: "midnight", file: "themes/midnight.json" }] };
	assert.ok(lintManifest(withRuntime).errors.some((e) => e.code === "FIELD_INVALID" && e.path === "runtime"));

	const mixed = baseManifest();
	delete mixed.runtime;
	mixed.contributes = { themes: [{ id: "midnight", file: "themes/midnight.json" }], styleTokens: { primary: "#112233" } };
	assert.ok(lintManifest(mixed).errors.some((e) => e.code === "UNSUPPORTED_CONTRIBUTION" && e.path === "contributes.styleTokens"));
});

test("hooks：新事件被接受，chat.message.display 必须是 transform", () => {
	const manifest = baseManifest();
	manifest.contributes.hooks = [
		{ id: "fg", event: "app.foreground.changed", handler: "hooks.fg" },
		{ id: "ws", event: "workspace.changed", handler: "hooks.ws" },
		{ id: "display", event: "chat.message.display", handler: "hooks.display", mode: "transform" },
		{ id: "approval", event: "chat.approval.changed", handler: "hooks.approval" },
		{ id: "deleted", event: "chat.session.deleted", handler: "hooks.deleted" },
		{ id: "rewound", event: "chat.session.rewound", handler: "hooks.rewound" },
		{ id: "effort", event: "chat.reasoning_effort.changed", handler: "hooks.effort" },
		{ id: "edited", event: "chat.message.edited", handler: "hooks.edited" },
		{ id: "deletedMsg", event: "chat.messages.deleted", handler: "hooks.deletedMsg" },
		{ id: "queue", event: "chat.queue.changed", handler: "hooks.queue" },
		{ id: "added", event: "provider.model.added", handler: "hooks.added" },
		{ id: "removed", event: "provider.model.removed", handler: "hooks.removed" },
	];
	const result = lintManifest(manifest);
	assert.equal(result.errors.length, 0, JSON.stringify(result.errors));

	const wrongMode = baseManifest();
	wrongMode.contributes.hooks = [{ id: "display", event: "chat.message.display", handler: "hooks.display" }];
	const issue = lintManifest(wrongMode).errors.find((item) => item.path === "contributes.hooks[0].mode");
	assert.ok(issue);
	assert.match(issue?.message ?? "", /transform/);
});

test("dashboards：校验数量、字段与刷新时机，并强制 runtime", () => {
	const ok = baseManifest();
	ok.contributes.dashboards = [
		{ id: "quota", handler: "dashboard.render", refreshOn: ["session", "LLM", "done", "manual", "button"] },
	];
	const result = lintManifest(ok);
	assert.equal(result.errors.length, 0, JSON.stringify(result.errors));
	const item = (result.manifest!.contributes as any).dashboards[0];
	assert.deepEqual(item.refreshOn, ["session", "llm", "done", "manual", "button"]);
	assert.equal("title" in item, false);

	const withTitle = baseManifest();
	withTitle.contributes.dashboards = [{ id: "quota", title: "Quota", handler: "dashboard.render" }];
	const legacy = lintManifest(withTitle);
	assert.equal(legacy.errors.length, 0, JSON.stringify(legacy.errors));
	assert.equal("title" in (legacy.manifest!.contributes as any).dashboards[0], false);

	const noRuntime = baseManifest();
	delete noRuntime.runtime;
	noRuntime.contributes = { dashboards: [{ id: "quota", handler: "dashboard.render" }] };
	assert.ok(lintManifest(noRuntime).errors.some((e) => e.code === "FIELD_MISSING" && e.path === "runtime"));

	const duplicate = baseManifest();
	duplicate.contributes.dashboards = [
		{ id: "quota", handler: "dashboard.a" },
		{ id: "quota", handler: "dashboard.b" },
	];
	assert.ok(lintManifest(duplicate).errors.some((e) => e.code === "DUPLICATE_ID"));

	const badReason = baseManifest();
	badReason.contributes.dashboards = [
		{ id: "quota", handler: "dashboard.render", refreshOn: ["session", "bogus"] },
	];
	assert.ok(lintManifest(badReason).errors.some((e) => e.code === "FIELD_INVALID" && e.path.includes("refreshOn")));

	const tooMany = baseManifest();
	tooMany.contributes.dashboards = Array.from({ length: 3 }, (_, i) => ({
		id: `d${i}`, handler: "dashboard.render",
	}));
	assert.ok(lintManifest(tooMany).errors.some((e) => e.code === "FIELD_INVALID" && e.path === "contributes.dashboards"));
});

test("modes：可无 runtime 声明，校验字段、默认值、唯一性与提示词文件", () => {
	const ok = baseManifest();
	delete ok.runtime;
	ok.contributes = {
		modes: [
			{
				id: "review",
				name: { default: "Code Review", "zh-CN": "代码审查" },
				description: "Read-only review.",
				icon: "shield",
				baseMode: "plan",
				prompt: "content/review.md",
				toolsAllow: ["readFile", "search"],
				toolsDeny: ["writeFile"],
			},
		],
	};
	const okResult = lintManifest(ok);
	assert.equal(okResult.errors.length, 0, JSON.stringify(okResult.errors));
	const mode = (okResult.manifest!.contributes as any).modes[0];
	assert.equal(mode.id, "review");
	assert.equal(mode.baseMode, "plan");
	assert.equal(mode.prompt, "content/review.md");
	assert.deepEqual(mode.toolsAllow, ["readFile", "search"]);

	const dir = writePlugin(ok, { "content/review.md": "Review carefully." });
	const pkg = lintPlugin(dir);
	assert.equal(pkg.ok, true, JSON.stringify(pkg.errors));

	const blankDir = writePlugin(ok, { "content/review.md": "  \n" });
	const blank = lintPlugin(blankDir);
	assert.ok(blank.errors.some((issue) => issue.code === "CONTENT_INVALID" && issue.path === "content/review.md"));

	const auto = baseManifest();
	delete auto.runtime;
	auto.contributes = { modes: [{ id: "autoish", name: "Autoish", baseMode: "auto" }] };
	assert.ok(lintManifest(auto).errors.some((issue) => issue.path === "contributes.modes[0].baseMode"));

	const badField = baseManifest();
	delete badField.runtime;
	badField.contributes = { modes: [{ id: "review", name: "Review", bogus: true }] };
	assert.ok(lintManifest(badField).errors.some((issue) => issue.code === "UNSUPPORTED_FIELD"));

	const duplicate = baseManifest();
	delete duplicate.runtime;
	duplicate.contributes = {
		modes: [
			{ id: "review", name: "One" },
			{ id: "review", name: "Two" },
		],
	};
	assert.ok(lintManifest(duplicate).errors.some((issue) => issue.code === "DUPLICATE_ID"));

	const tooMany = baseManifest();
	delete tooMany.runtime;
	tooMany.contributes = {
		modes: Array.from({ length: 17 }, (_, index) => ({ id: `m${index}`, name: `Mode ${index}` })),
	};
	assert.ok(lintManifest(tooMany).errors.some((issue) => issue.code === "FIELD_INVALID" && issue.path === "contributes.modes"));

	const mixed = baseManifest();
	delete mixed.runtime;
	mixed.contributes = {
		themes: [{ id: "midnight", file: "themes/midnight.json" }],
		modes: [{ id: "review", name: "Review" }],
	};
	assert.ok(lintManifest(mixed).errors.some((issue) => issue.code === "UNSUPPORTED_CONTRIBUTION" && issue.path === "contributes.modes"));
});

test("uiEntries：chat.input.toolbar 只接受 handler，且计入 14 个槽位", () => {
	const ok = baseManifest();
	ok.contributes.uiEntries = [{ id: "note", slot: "chat.input.toolbar", title: "Note", handler: "actions.note" }];
	assert.equal(lintManifest(ok).errors.length, 0);

	const pageOnly = baseManifest();
	pageOnly.contributes.uiEntries = [{ id: "note", slot: "chat.input.toolbar", title: "Note", page: "pages/note.html" }];
	assert.ok(lintManifest(pageOnly).errors.some((e) => e.code === "FIELD_INVALID" && e.path === "contributes.uiEntries[0].page"));
});
