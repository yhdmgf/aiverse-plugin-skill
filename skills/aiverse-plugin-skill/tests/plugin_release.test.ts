import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
	buildIndexEntry,
	buildPrBody,
	buildPrTitle,
	classifyCheckAnnotations,
	countPluginChanges,
	defaultRepoName,
	decodeCredentialsFile,
	deriveMinPluginApi,
	findGitHubCredential,
	findPluginRepos,
	gitBlobSha,
	parseGitCredentials,
	planIndexUpdate,
	prBranch,
	PACKAGE_SCRIPT_TEMPLATE,
	RELEASE_WORKFLOW_TEMPLATE,
	releaseTag,
	repoScaffoldFiles,
	resolveToken,
	runPublish,
	samePlugin,
	scanPluginFiles,
	validateIndexEntry,
} from "../scripts/plugin_release.ts";

const FIXTURE_DIR = path.join(import.meta.dirname, "fixtures", "hello");
function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		manifestVersion: 1,
		id: "alice.echo",
		name: { default: "Echo", "zh-CN": "回声" },
		version: "1.0.0",
		publisher: "alice",
		repository: "https://github.com/alice/alice-plugins",
		description: { default: "Echo tool", "zh-CN": "回声工具" },
		license: "MIT",
		engines: { pluginApi: "^1.1.0" },
		...overrides,
	};
}

const REPO = "https://github.com/alice/alice-plugins";

/* ------------------------------------------------------------------ *
 * 凭据
 * ------------------------------------------------------------------ */

test("凭据：base64+反转 的混淆格式可解码回明文并解析出 token", () => {
	const plain = "https://alice:ghp_token123@github.com\n";
	const encoded = Array.from(Buffer.from(plain, "utf8").toString("base64")).reverse().join("");
	assert.equal(decodeCredentialsFile(encoded), plain);
	const creds = parseGitCredentials(encoded);
	assert.equal(creds.length, 1);
	assert.deepEqual(creds[0], { host: "github.com", username: "alice", token: "ghp_token123" });
});

test("凭据：旧版明文格式回退解析", () => {
	const creds = parseGitCredentials("https://bob:ghp_plain@github.com\n");
	assert.equal(creds[0]?.token, "ghp_plain");
});

test("凭据：只挑 github.com 条目，其它主机忽略", () => {
	const creds = parseGitCredentials("https://a:a@gitlab.com\nhttps://b:b@github.com\n");
	assert.equal(findGitHubCredential(creds)?.token, "b");
	assert.equal(findGitHubCredential(creds, "missing.example"), null);
});

test("凭据：没有文件、没有令牌、没有交互时返回 TOKEN_MISSING", async () => {
	const result = await resolveToken({ dir: FIXTURE_DIR, credentialsPath: path.join(os.tmpdir(), "no-such-credentials-file") });
	assert.equal(result.token, undefined);
	assert.equal(result.error?.code, "TOKEN_MISSING");
});

/* ------------------------------------------------------------------ *
 * 索引条目
 * ------------------------------------------------------------------ */

test("条目：由清单生成合法索引条目，min_plugin_api_version 取范围下界", () => {
	const built = buildIndexEntry(manifest(), { repository: REPO, tags: ["tool", "UI"] });
	assert.deepEqual(built.errors, []);
	assert.ok(built.entry);
	assert.equal(built.entry!.id, "alice.echo");
	assert.equal(built.entry!.author, "alice");
	assert.equal(built.entry!.repository, REPO);
	assert.equal(built.entry!.version, "1.0.0");
	assert.equal(built.entry!.license, "MIT");
	assert.deepEqual(built.entry!.tags, ["tool", "ui"]);
	assert.equal(built.entry!.min_plugin_api_version, "1.1.0");
});

test("条目：拒绝官方保留作者名 aiverse（无论大小写）", () => {
	const built = buildIndexEntry(manifest({ id: "aiverse.echo", publisher: "aiverse" }), { repository: "https://github.com/aiverse/aiverse-plugins" });
	assert.ok(built.errors.some((e) => e.code === "INDEX_AUTHOR_RESERVED"));
	const upper = buildIndexEntry(manifest({ id: "AiVerse.echo", publisher: "AiVerse" }), { repository: REPO });
	assert.ok(upper.errors.some((e) => e.code === "INDEX_AUTHOR_INVALID" || e.code === "INDEX_AUTHOR_RESERVED"));
});

test("条目：--official 放行官方作者 aiverse", () => {
	const built = buildIndexEntry(manifest({ id: "aiverse.echo", publisher: "aiverse" }), {
		repository: REPO,
		allowReservedAuthor: true,
	});
	assert.equal(built.errors.length, 0, JSON.stringify(built.errors));
	assert.equal(built.entry?.author, "aiverse");
});

test("条目：id 必须小写 ASCII，publisher 必须等于 id 第一段", () => {
	const upper = buildIndexEntry(manifest({ id: "Alice.Echo" }), { repository: REPO });
	assert.ok(upper.errors.some((e) => e.code === "INDEX_ID_INVALID"));
	const mismatch = buildIndexEntry(manifest({ publisher: "bob" }), { repository: REPO });
	assert.ok(mismatch.errors.some((e) => e.code === "INDEX_AUTHOR_MISMATCH"));
});

test("条目：标签只能取 9 个合法值且不重复、最多 4 个", () => {
	const bad = buildIndexEntry(manifest(), { repository: REPO, tags: ["tool", "not-a-tag"] });
	assert.ok(bad.errors.some((e) => e.code === "INDEX_TAG_INVALID"));
	const tooMany = buildIndexEntry(manifest(), { repository: REPO, tags: ["tool", "ui", "skill", "agent", "mcp"] });
	assert.ok(tooMany.errors.some((e) => e.code === "INDEX_TAG_LIMIT"));
	const dup = buildIndexEntry(manifest(), { repository: REPO, tags: ["tool", "tool", "ui"] });
	assert.deepEqual(dup.entry?.tags, ["tool", "ui"]);
});

test("条目：name ≤ 120、description ≤ 2000，超长报错", () => {
	const longName = buildIndexEntry(manifest({ name: "x".repeat(121) }), { repository: REPO });
	assert.ok(longName.errors.some((e) => e.code === "INDEX_TEXT_INVALID"));
	const longDesc = buildIndexEntry(manifest({ description: { default: "x".repeat(2001) } }), { repository: REPO });
	assert.ok(longDesc.errors.some((e) => e.code === "INDEX_TEXT_INVALID"));
});

test("条目：plugin.json 的 repository 必须与源码仓库 / 索引一致", () => {
	const built = buildIndexEntry(manifest({ repository: "https://github.com/alice/echo" }), { repository: REPO });
	assert.ok(built.errors.some((e) => e.code === "INDEX_REPOSITORY_MISMATCH"));
	const trailing = buildIndexEntry(manifest({ repository: REPO + "/" }), { repository: REPO });
	assert.equal(trailing.errors.length, 0);
});

test("条目：repository 必须是 https://github.com/<owner>/<repo>", () => {
	for (const bad of ["http://github.com/a/b", "https://gitlab.com/a/b", "https://github.com/a", "https://github.com/a/b/issues"]) {
		const built = buildIndexEntry(manifest(), { repository: bad });
		assert.ok(built.errors.some((e) => e.code === "INDEX_REPOSITORY_INVALID"), bad);
	}
});

test("deriveMinPluginApi：^ / ~ / 比较区间 / > 的处理", () => {
	assert.equal(deriveMinPluginApi("^1.1.0"), "1.1.0");
	assert.equal(deriveMinPluginApi("~1.2.3"), "1.2.3");
	assert.equal(deriveMinPluginApi(">=1.0.0 <2.0.0"), "1.0.0");
	assert.equal(deriveMinPluginApi(">1.1.0"), "1.1.1");
	assert.equal(deriveMinPluginApi("<2.0.0"), "0.0.0");
	assert.equal(deriveMinPluginApi("not-a-range"), null);
	assert.equal(deriveMinPluginApi("1.x"), null);
});

test("validateIndexEntry：additionalProperties=false，字段类型逐项校验", () => {
	const good = { id: "alice.echo", name: "Echo", description: "Echo", author: "alice", repository: REPO };
	assert.equal(validateIndexEntry(good).ok, true);
	assert.equal(validateIndexEntry({ ...good, extra: 1 }).ok, false);
	assert.equal(validateIndexEntry({ id: "alice.echo" }).ok, false);
	assert.equal(validateIndexEntry({ ...good, tags: [] }).ok, false);
	assert.equal(validateIndexEntry({ ...good, tags: ["nope"] }).ok, false);
	assert.equal(validateIndexEntry({ ...good, version: "v1.0.0" }).ok, false);
	assert.equal(validateIndexEntry({ ...good, logo: "http://x.test/a.png" }).ok, false);
	assert.equal(validateIndexEntry({ ...good, tags: ["tool", "editor"] }).ok, true);
});

/* ------------------------------------------------------------------ *
 * index.json 规划
 * ------------------------------------------------------------------ */

const baseIndex = {
	schema_version: 1,
	plugins: [
		{ id: "alice.one", name: "One", description: "One", author: "alice", repository: REPO, version: "1.0.0" },
		{ id: "bob.two", name: "Two", description: "Two", author: "bob", repository: "https://github.com/bob/bob-plugins", version: "1.0.0" },
	],
};

test("planIndexUpdate：新插件必须追加到 plugins 末尾", () => {
	const entry = { id: "alice.two", name: "New", description: "New", author: "alice", repository: REPO, version: "1.0.0" };
	const plan = planIndexUpdate(baseIndex, entry);
	assert.equal(plan.errors.length, 0);
	assert.equal(plan.action, "add");
	assert.equal(plan.index!.plugins.at(-1)!.id, "alice.two");
	assert.equal(plan.index!.plugins.length, 3);
});

test("planIndexUpdate：已存在的插件原位替换，不改变顺序", () => {
	const entry = { ...baseIndex.plugins[0], version: "1.0.1" };
	const plan = planIndexUpdate(baseIndex, entry);
	assert.equal(plan.action, "update");
	assert.equal(plan.index!.plugins[0].version, "1.0.1");
	assert.equal(plan.index!.plugins[1].id, "bob.two");
	assert.equal(plan.index!.plugins.length, 2);
});

test("planIndexUpdate：条目完全一致时 unchanged，不开 PR", () => {
	const plan = planIndexUpdate(baseIndex, baseIndex.plugins[0] as any);
	assert.equal(plan.action, "unchanged");
	assert.equal(plan.errors.length, 0);
});

test("planIndexUpdate：拒绝非 schema_version=1 的索引", () => {
	const plan = planIndexUpdate({ schema_version: 2, plugins: [] }, { id: "alice.two", name: "N", description: "N", author: "alice", repository: REPO });
	assert.ok(plan.errors.some((e) => e.code === "INDEX_INVALID"));
});

test("samePlugin：name/description 的本地化键顺序不同即视为变更", () => {
	const a = { ...baseIndex.plugins[0], name: { default: "A", "zh-CN": "甲" } };
	const b = { ...a, name: { "zh-CN": "甲", default: "A" } };
	assert.equal(samePlugin(a, b), false);
	assert.equal(samePlugin(a, { ...a }), true);
});

test("countPluginChanges：多改一个插件就超过 1（对应 CI 的单插件限制）", () => {
	const next = { schema_version: 1, plugins: [baseIndex.plugins[0], { ...baseIndex.plugins[1], version: "2.0.0" }] };
	assert.equal(countPluginChanges(baseIndex, next), 1);
	const multi = { schema_version: 1, plugins: [{ ...baseIndex.plugins[0], version: "1.0.1" }, { ...baseIndex.plugins[1], version: "2.0.0" }] };
	assert.equal(countPluginChanges(baseIndex, multi), 2);
});

/* ------------------------------------------------------------------ *
 * 仓库选择 / PR / CI
 * ------------------------------------------------------------------ */

test("findPluginRepos：只挑自己的、非 fork、未归档且名字含 plugins 的仓库", () => {
	const repos = [
		{ name: "alice-plugins", owner: { login: "alice" } },
		{ name: "my-plugins-site", owner: { login: "alice" } },
		{ name: "alice-plugins-fork", owner: { login: "alice" }, fork: true },
		{ name: "old-plugins", owner: { login: "alice" }, archived: true },
		{ name: "bob-plugins", owner: { login: "bob" } },
		{ name: "dotfiles", owner: { login: "alice" } },
	];
	const picked = findPluginRepos(repos, "alice").map((r) => r.name);
	assert.deepEqual(picked, ["alice-plugins", "my-plugins-site"]);
});

test("命名规则：tag、PR 分支、默认仓库名、PR 标题与正文", () => {
	assert.equal(releaseTag("alice.echo", "1.2.3"), "alice.echo/1.2.3");
	assert.equal(prBranch("alice.echo", "1.2.3"), "plugin/alice.echo-1.2.3");
	assert.equal(defaultRepoName("alice"), "alice-plugins");
	const entry = { id: "alice.echo", name: "Echo", description: "Echo", author: "alice", repository: REPO, version: "1.2.3" };
	assert.match(buildPrTitle(entry, "add"), /新增 alice\.echo 1\.2\.3/);
	assert.match(buildPrTitle(entry, "update"), /更新 alice\.echo/);
	const body = buildPrBody(entry, "add", "alice.echo/1.2.3");
	assert.match(body, /只涉及上述一个插件/);
	assert.match(body, /alice\.echo_1\.2\.3\.zip/);
});

test("classifyCheckAnnotations：报错含插件 id 或合并冲突才算相关，其余归为无关", () => {
	const annotations = [
		{ annotation_level: "failure", message: "alice.echo: 未找到 Release 资产 alice.echo_1.0.0.zip" },
		{ annotation_level: "failure", message: "bob.two: 包内 publisher 不一致" },
		{ annotation_level: "warning", message: "alice.echo: 索引 description 未覆盖包内语言: en" },
		{ annotation_level: "failure", message: "无法获取匹配当前 PR 的试合并结果" },
	];
	const result = classifyCheckAnnotations(annotations, "alice.echo");
	assert.equal(result.relevant.length, 2);
	assert.match(result.relevant[0], /未找到 Release 资产/);
	assert.equal(result.unrelated.length, 1);
	assert.match(result.unrelated[0], /bob\.two/);
});

/* ------------------------------------------------------------------ *
 * 源码扫描与模板
 * ------------------------------------------------------------------ */

test("scanPluginFiles：跳过 node_modules/.git 等目录，路径用正斜杠", () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "aiverse-plugin-scan-"));
	try {
		mkdirSync(path.join(dir, "dist"), { recursive: true });
		mkdirSync(path.join(dir, "node_modules", "x"), { recursive: true });
		mkdirSync(path.join(dir, ".git"), { recursive: true });
		writeFileSync(path.join(dir, "plugin.json"), "{}");
		writeFileSync(path.join(dir, "dist", "main.js"), "1");
		writeFileSync(path.join(dir, "node_modules", "x", "index.js"), "1");
		writeFileSync(path.join(dir, ".git", "HEAD"), "ref");
		const paths = scanPluginFiles(dir).map((f) => f.path);
		assert.deepEqual(paths, ["dist/main.js", "plugin.json"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("gitBlobSha：与 git hash-object 的 blob 摘要一致", () => {
	assert.equal(gitBlobSha(Buffer.from("hello\n", "utf8")), "ce013625030ba8dba906f756967f9e9ca394464a");
});

test("脚手架模板：包含工作流与打包脚本，工作流按 tag 发 Release 资产", () => {
	const scaffold = repoScaffoldFiles();
	assert.deepEqual(scaffold.map((f) => f.path), [
		".github/workflows/release-plugin.yml",
		"scripts/package_plugin.py",
		".gitignore",
	]);
	const workflow = Buffer.from(scaffold[0].content).toString("utf8");
	assert.match(workflow, /name: Release plugin/);
	assert.match(workflow, /tags:\s*\n\s*- '\*\/\*'/);
	assert.match(workflow, /scripts\/package_plugin\.py/);
	assert.match(workflow, /action-gh-release@v2/);
	assert.match(workflow, /secrets\.GITHUB_TOKEN/);
	assert.match(PACKAGE_SCRIPT_TEMPLATE, /\.artifacts/);
	assert.match(RELEASE_WORKFLOW_TEMPLATE, /\$\{\{ steps\.plugin\.outputs\.id \}\}/);
});

/* ------------------------------------------------------------------ *
 * 端到端（模拟 GitHub API）
 * ------------------------------------------------------------------ */

type Call = { method: string; path: string; body?: any };

function fakeGitHub() {
	const calls: Call[] = [];
	const state = {
		repoCreated: false,
		refs: new Map<string, string>(),
		commits: new Set<string>(),
		tags: new Set<string>(),
		releaseReadyAfter: 1,
		releasePolls: 0,
		forkReady: false,
		forkPolls: 0,
		prCreated: null as any,
		indexOnFork: JSON.stringify({ schema_version: 1, plugins: [] }, null, 2),
		checkRuns: null as any,
		userRepos: [{ name: "alice-plugins", full_name: "alice/alice-plugins", owner: { login: "alice" }, default_branch: "main" }],
	};
	const json = (data: unknown, status = 200) =>
		new Response(data === null ? "" : JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

	const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
		const method = (init?.method ?? "GET").toUpperCase();
		const url = new URL(input);
		const apiPath = url.pathname.replace(/^\/api\/v3/, "") + url.search;
		const body = init?.body && typeof init.body === "string" ? JSON.parse(init.body) : undefined;
		calls.push({ method, path: apiPath, body });

		// /user
		if (method === "GET" && apiPath === "/user") return json({ login: "alice", id: 1001 });
		if (method === "GET" && apiPath.startsWith("/user/repos")) return json(state.userRepos);
		if (method === "POST" && apiPath === "/user/repos") {
			state.repoCreated = true;
			return json({ full_name: "alice/alice-plugins", default_branch: "main", description: body?.description }, 201);
		}
		// 源码仓库
		if (method === "GET" && apiPath === "/repos/alice/alice-plugins") {
			return json({ full_name: "alice/alice-plugins", default_branch: "main", description: "", owner: { login: "alice", type: "User", id: 1001 } });
		}
		if (method === "GET" && apiPath === "/repos/alice/alice-plugins/git/ref/heads/main") {
			return state.refs.has("main") ? json({ object: { sha: state.refs.get("main") } }) : json({ message: "Not Found" }, 404);
		}
		if (method === "POST" && apiPath === "/repos/alice/alice-plugins/git/blobs") {
			const content = Buffer.from(body.content, "base64");
			return json({ sha: "blob-" + gitBlobSha(content) }, 201);
		}
		if (method === "POST" && apiPath === "/repos/alice/alice-plugins/git/trees") return json({ sha: "tree-sha-1" }, 201);
		if (method === "POST" && apiPath === "/repos/alice/alice-plugins/git/commits") {
			const sha = "commit-sha-1";
			state.commits.add(sha);
			return json({ sha }, 201);
		}
		if (method === "GET" && apiPath === "/repos/alice/alice-plugins/git/commits/commit-sha-1") return json({ sha: "commit-sha-1", tree: { sha: "tree-sha-0" } });
		if (method === "POST" && apiPath === "/repos/alice/alice-plugins/git/refs") {
			state.refs.set(String(body.ref).replace("refs/heads/", "").replace("refs/tags/", "tag:"), body.sha);
			return json({ ref: body.ref, object: { sha: body.sha } }, 201);
		}
		if (method === "PATCH" && apiPath.startsWith("/repos/alice/alice-plugins/git/refs/heads/")) {
			state.refs.set(decodeURIComponent(apiPath.split("/heads/")[1]), body.sha);
			return json({ object: { sha: body.sha } });
		}
		if (method === "GET" && apiPath.startsWith("/repos/alice/alice-plugins/git/ref/tags/")) {
			return state.tags.has(decodeURIComponent(apiPath.split("/tags/")[1])) ? json({ object: { sha: "commit-sha-1" } }) : json({ message: "Not Found" }, 404);
		}
		// Release：第一次查 404，之后返回带资产的 release
		if (method === "GET" && apiPath.startsWith("/repos/alice/alice-plugins/releases/tags/")) {
			const tag = decodeURIComponent(apiPath.split("/tags/")[1]);
			state.tags.add(tag);
			state.releasePolls += 1;
			if (state.releasePolls < state.releaseReadyAfter) return json({ message: "Not Found" }, 404);
			return json({ tag_name: tag, draft: false, assets: [{ name: "demo.hello_1.0.0.zip", size: 1234, state: "uploaded" }] });
		}
		if (method === "GET" && apiPath.startsWith("/repos/alice/alice-plugins/releases?")) {
			return json([{ tag_name: "alice.echo/1.0.0", draft: false, assets: [{ name: "demo.hello_1.0.0.zip", size: 1234, state: "uploaded" }] }]);
		}
		// 索引仓库（上游）
		if (method === "GET" && apiPath.startsWith("/repos/yhdmgf/aiverseRules/contents/index.json")) {
			return json({ content: Buffer.from(JSON.stringify({ schema_version: 1, plugins: [] })).toString("base64"), sha: "up-index-sha" });
		}
		// fork
		if (method === "GET" && apiPath === "/repos/alice/aiverseRules") {
			state.forkPolls += 1;
			if (!state.forkReady && state.forkPolls > 1) return json({ message: "Not Found" }, 404);
			return state.forkReady ? json({ full_name: "alice/aiverseRules" }) : json({ message: "Not Found" }, 404);
		}
		if (method === "POST" && apiPath === "/repos/yhdmgf/aiverseRules/forks") {
			state.forkReady = true;
			return json({ full_name: "alice/aiverseRules" }, 202);
		}
		if (method === "POST" && apiPath === "/repos/alice/aiverseRules/merge-upstream") return json({ message: "Up to date" }, 409);
		if (method === "GET" && apiPath.startsWith("/repos/alice/aiverseRules/contents/index.json")) {
			return json({ content: Buffer.from(state.indexOnFork).toString("base64"), sha: "fork-index-sha" });
		}
		if (method === "GET" && apiPath === "/repos/alice/aiverseRules/git/ref/heads/main") return json({ object: { sha: "fork-main-sha" } });
		if (method === "GET" && apiPath.startsWith("/repos/alice/aiverseRules/git/ref/heads/plugin/")) return json({ message: "Not Found" }, 404);
		if (method === "POST" && apiPath === "/repos/alice/aiverseRules/git/refs") return json({ ref: body.ref, object: { sha: body.sha } }, 201);
		if (method === "PUT" && apiPath === "/repos/alice/aiverseRules/contents/index.json") {
			state.indexOnFork = Buffer.from(body.content, "base64").toString("utf8");
			return json({ commit: { sha: "pr-head-sha" } }, 201);
		}
		if (method === "GET" && apiPath.startsWith("/repos/yhdmgf/aiverseRules/pulls?state=open")) return json([]);
		if (method === "POST" && apiPath === "/repos/yhdmgf/aiverseRules/pulls") {
			state.prCreated = body;
			return json({ number: 42, html_url: "https://github.com/yhdmgf/aiverseRules/pull/42" }, 201);
		}
		if (method === "GET" && apiPath.startsWith("/repos/yhdmgf/aiverseRules/commits/") && apiPath.includes("/check-runs")) {
			const run = state.checkRuns ?? { total_count: 1, check_runs: [{ id: 7, name: "validate", status: "completed", conclusion: "success" }] };
			return json(run);
		}
		if (method === "GET" && apiPath.includes("/check-runs/7/annotations")) return json([]);
		throw new Error(`unhandled fake call: ${method} ${apiPath}`);
	};
	return { fetchImpl, calls, state };
}

const quietLog = () => {};

test("runPublish：dry-run 不发任何网络请求，产出索引条目草稿", async () => {
	let called = false;
	const report = await runPublish({
		dir: FIXTURE_DIR,
		dryRun: true,
		tags: ["tool"],
		log: quietLog,
		fetchImpl: async () => {
			called = true;
			throw new Error("dry-run 不应联网");
		},
	});
	assert.equal(report.ok, true);
	assert.equal(called, false);
	assert.ok(report.steps.some((s) => s.name === "plan" && s.status === "planned"));
});

test("runPublish：完整模拟流程（选仓库 → 推源码 → 打 tag 等资产 → 提 PR → CI 通过）", async () => {
	const fake = fakeGitHub();
	const report = await runPublish({
		dir: FIXTURE_DIR,
		token: "ghp_fake",
		yes: true,
		tags: ["tool"],
		log: quietLog,
		fetchImpl: fake.fetchImpl as any,
		sleep: async () => {},
		releaseIntervalMs: 1,
		ciIntervalMs: 1,
		releaseTimeoutSec: 5,
		ciTimeoutSec: 5,
	});
	assert.equal(report.ok, true, JSON.stringify(report.errors));
	assert.equal(report.repoUrl, "https://github.com/alice/alice-plugins");
	assert.equal(report.prUrl, "https://github.com/yhdmgf/aiverseRules/pull/42");
	assert.equal(report.prNumber, 42);
	assert.equal(report.assetName, "demo.hello_1.0.0.zip"); // 夹具 id 是 demo.hello
	// 复用了候选仓库，没有新建
	assert.equal(fake.state.repoCreated, false);
	// 推了源码 + 两个模板（工作流、打包脚本）+ .gitignore
	const treeCall = fake.calls.find((c) => c.method === "POST" && c.path === "/repos/alice/alice-plugins/git/trees")!;
	const paths = treeCall.body.tree.map((t: any) => t.path);
	assert.ok(paths.includes("demo.hello/plugin.json"));
	assert.ok(paths.includes(".github/workflows/release-plugin.yml"));
	assert.ok(paths.includes("scripts/package_plugin.py"));
	// 打了 tag
	assert.ok(fake.state.tags.has("demo.hello/1.0.0"));
	// PR 只改 index.json：单插件、追加到末尾
	const pr = fake.state.prCreated;
	assert.equal(pr.base, "main");
	assert.equal(pr.head, "alice:plugin/demo.hello-1.0.0");
	const pushedIndex = JSON.parse(fake.state.indexOnFork);
	assert.equal(pushedIndex.plugins.length, 1);
	assert.equal(pushedIndex.plugins[0].id, "demo.hello");
	assert.equal(pushedIndex.plugins[0].author, "demo");
	assert.equal(pushedIndex.plugins[0].repository, "https://github.com/alice/alice-plugins");
});

test("runPublish：没有含 plugins 的候选仓库且带 --new-repo 时新建仓库", async () => {
	const fake = fakeGitHub();
	fake.state.userRepos = [];
	const report = await runPublish({
		dir: FIXTURE_DIR,
		token: "ghp_fake",
		newRepo: true,
		log: quietLog,
		fetchImpl: fake.fetchImpl as any,
		sleep: async () => {},
		releaseIntervalMs: 1,
		ciIntervalMs: 1,
		skipWatch: true,
	});
	assert.equal(report.ok, true, JSON.stringify(report.errors));
	assert.equal(fake.state.repoCreated, true);
	const createCall = fake.calls.find((c) => c.method === "POST" && c.path === "/user/repos")!;
	assert.equal(createCall.body.name, "demo-plugins");
});

test("runPublish：CI 报错均为其它插件（无关）时忽略，仍视为完成", async () => {
	const fake = fakeGitHub();
	fake.state.checkRuns = {
		total_count: 1,
		check_runs: [{ id: 7, name: "validate", status: "completed", conclusion: "failure", output: {} }],
	};
	const original = fake.fetchImpl;
	const fetchImpl = async (input: string, init?: RequestInit) => {
		const url = new URL(input);
		if (url.pathname.endsWith("/check-runs/7/annotations")) {
			return new Response(JSON.stringify([{ annotation_level: "failure", message: "bob.two: 包内 publisher 不一致" }]), { status: 200 });
		}
		return original(input, init);
	};
	const report = await runPublish({
		dir: FIXTURE_DIR,
		token: "ghp_fake",
		yes: true,
		log: quietLog,
		fetchImpl: fetchImpl as any,
		sleep: async () => {},
		releaseIntervalMs: 1,
		ciIntervalMs: 1,
	});
	assert.equal(report.ok, true, JSON.stringify(report.errors));
	assert.ok(report.warnings.some((w) => w.code === "CI_UNRELATED_FAILURE"));
});

test("runPublish：CI 报错涉及本插件时失败，并提示重跑会复用同一分支", async () => {
	const fake = fakeGitHub();
	fake.state.checkRuns = {
		total_count: 1,
		check_runs: [{ id: 7, name: "validate", status: "completed", conclusion: "failure", output: {} }],
	};
	const original = fake.fetchImpl;
	const fetchImpl = async (input: string, init?: RequestInit) => {
		const url = new URL(input);
		if (url.pathname.endsWith("/check-runs/7/annotations")) {
			return new Response(JSON.stringify([{ annotation_level: "failure", message: "demo.hello: 未找到 Release 资产 demo.hello_1.0.0.zip" }]), { status: 200 });
		}
		return original(input, init);
	};
	const report = await runPublish({
		dir: FIXTURE_DIR,
		token: "ghp_fake",
		yes: true,
		log: quietLog,
		fetchImpl: fetchImpl as any,
		sleep: async () => {},
		releaseIntervalMs: 1,
		ciIntervalMs: 1,
	});
	assert.equal(report.ok, false);
	assert.ok(report.errors.some((e) => e.code === "CI_FAILED" && e.hint?.includes("plugin/demo.hello-1.0.0")));
});

test("runPublish：本地门禁失败（夹具被改坏）时不发任何请求", async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "aiverse-bad-plugin-"));
	try {
		// manifestVersion 不是 1：宿主解析器会直接拒绝，发布门禁必须在联网前拦住
		writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(manifest({ manifestVersion: 2 })));
		const report = await runPublish({
			dir,
			token: "ghp_fake",
			yes: true,
			log: quietLog,
			fetchImpl: async () => {
				throw new Error("lint 失败不应联网");
			},
		});
		assert.equal(report.ok, false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});