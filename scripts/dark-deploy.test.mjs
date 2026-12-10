import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	configWorkerName,
	darkDeploy,
	deployInOrder,
	evaluate,
	parseActiveVersionId,
	parsePaths,
	parseSecrets,
	parseUploaded,
	parseWorkers,
	smokePaths,
	summary,
	THRESHOLDS,
	versionsDeployArgs,
	waitForOverride,
	watch,
} from "./dark-deploy.mjs";

const NEW = "11111111-1111-4111-8111-111111111111";
const OLD = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const UPLOAD = `Uploaded site (3.1 sec)\nWorker Version ID: ${NEW}\n`;
const listed = (id) => JSON.stringify([{ created_on: "2026-12-01", versions: [{ version_id: id, percentage: 100 }] }]);

/** A fake world: wrangler answers from a script, every command is recorded. */
function world(overrides = {}) {
	const calls = [];
	let live = overrides.live ?? OLD;
	let unknown = overrides.unknownFor ?? 0;
	const logs = [];
	const deps = {
		wrangler: async (args) => {
			calls.push(args.join(" "));
			const fail = overrides.fail?.find((f) => args.join(" ").includes(f));
			if (fail) return { code: 1, output: "boom" };
			if (args[0] === "triggers") return overrides.triggers ?? { code: 0, output: "Deployed site triggers" };
			if (args[0] === "versions" && args[1] === "upload") return { code: 0, output: UPLOAD };
			if (args[0] === "deployments") return { code: 0, output: live ? listed(live) : "[]" };
			if (args[0] === "versions" && args[1] === "deploy") {
				if (args.some((a) => a.startsWith(NEW)) && unknown-- > 0) {
					return { code: 1, output: "The requested Worker version could not be found [code: 100146]" };
				}
				const full = args.find((a) => a.endsWith("@100"));
				if (full) live = full.split("@")[0];
				return { code: 0, output: "ok" };
			}
			return { code: 0, output: "" };
		},
		workerName: () => "site",
		waitForOverride: async () => overrides.ready ?? { ok: true },
		smoke: async () => ({ ok: overrides.smoke ?? true }),
		superseded: async () => overrides.superseded ?? false,
		watch: async () => {
			calls.push("watch");
			if (overrides.liveDuringWatch) live = overrides.liveDuringWatch;
			return overrides.watch ?? { verdict: "ok", reason: "5xx 0.0% over 50 requests" };
		},
		sleep: async (ms) => calls.push(`sleep ${ms}`),
		log: (line) => logs.push(line),
	};
	return { deps, calls, logs, live: () => live };
}

const deploys = (calls) => calls.filter((c) => c.startsWith("versions deploy")).map((c) => c.split(" --yes")[0]);

test("happy path: stage at 0%, smoke, promote, watch", async () => {
	const w = world();
	const result = await darkDeploy(w.deps);
	assert.equal(result.action, "promoted");
	assert.equal(result.ok, true);
	assert.deepEqual(deploys(w.calls), [`versions deploy ${NEW}@0 ${OLD}@100`, `versions deploy ${NEW}@100`]);
	assert.equal(w.live(), NEW);
});

test("a failed upload changes no traffic", async () => {
	const w = world({ fail: ["versions upload"] });
	const result = await darkDeploy(w.deps);
	assert.equal(result.action, "upload-failed");
	assert.deepEqual(deploys(w.calls), []);
});

test("a failed smoke restores the previous version alone and does not promote", async () => {
	const w = world({ smoke: false });
	const result = await darkDeploy(w.deps);
	assert.equal(result.action, "smoke-failed");
	assert.equal(result.ok, false);
	assert.deepEqual(deploys(w.calls).at(-1), `versions deploy ${OLD}@100`);
	assert.equal(w.live(), OLD);
});

test("an override that never reaches the candidate restores the previous version", async () => {
	const w = world({ ready: { ok: false, reason: "timeout" } });
	const result = await darkDeploy(w.deps);
	assert.equal(result.action, "override-timeout");
	assert.equal(w.live(), OLD);
});

test("a failed stage restores the previous version", async () => {
	const w = world({ fail: [`${NEW}@0`] });
	const result = await darkDeploy(w.deps);
	assert.equal(result.action, "stage-failed");
	assert.equal(w.live(), OLD);
});

test("a version Cloudflare does not know yet is tried again, for half a minute at most", async () => {
	for (const live of [OLD, ""]) {
		const late = world({ live, unknownFor: 2 });
		assert.equal((await darkDeploy(late.deps)).action, "promoted");
		assert.equal(late.live(), NEW);
		assert.equal(late.calls.filter((c) => c === "sleep 5000").length, 2);
	}
	const never = world({ unknownFor: 99 });
	assert.equal((await darkDeploy(never.deps)).action, "stage-failed");
	assert.equal(never.live(), OLD);
	assert.equal(never.calls.filter((c) => c === "sleep 5000").length, 5);
	const other = world({ fail: [`${NEW}@0`] });
	await darkDeploy(other.deps);
	assert.ok(!other.calls.includes("sleep 5000"), "any other error fails at once");
});

test("a superseded run does not promote and succeeds", async () => {
	const w = world({ superseded: true });
	const result = await darkDeploy(w.deps);
	assert.equal(result.action, "superseded");
	assert.equal(result.ok, true);
	assert.equal(w.live(), OLD);
});

test("a breach rolls back to the previous version and fails", async () => {
	const w = world({ watch: { verdict: "breach", reason: "5xx 40%" } });
	const result = await darkDeploy(w.deps);
	assert.equal(result.action, "rolled-back");
	assert.equal(result.ok, false);
	assert.equal(w.live(), OLD);
});

test("a breach does not roll back over a newer version", async () => {
	const w = world({ watch: { verdict: "breach", reason: "5xx 40%" }, liveDuringWatch: OTHER });
	const result = await darkDeploy(w.deps);
	assert.equal(result.action, "breach-superseded");
	assert.equal(w.live(), OTHER);
});

test("an inconclusive watch fails without rolling back", async () => {
	const w = world({ watch: { verdict: "inconclusive", reason: "no reads" } });
	const result = await darkDeploy(w.deps);
	assert.equal(result.action, "watch-inconclusive");
	assert.equal(result.ok, false);
	assert.equal(w.live(), NEW);
});

test("a skipped watch (quiet site, or no zone) counts as promoted", async () => {
	const w = world({ watch: { verdict: "skipped", reason: "too quiet" } });
	assert.equal((await darkDeploy(w.deps)).action, "promoted");
});

test("restore reads the version at 100% fresh, never the one read before staging", async () => {
	const w = world({ smoke: false });
	const original = w.deps.smoke;
	w.deps.smoke = async (input) => {
		await w.deps.wrangler(versionsDeployArgs([`${OTHER}@100`], "someone else"));
		return original(input);
	};
	await darkDeploy(w.deps);
	assert.equal(w.live(), OTHER);
});

test("a failed restore says so loudly", async () => {
	const w = world({ smoke: false, fail: [`${OLD}@100 --yes`] });
	const result = await darkDeploy(w.deps);
	assert.equal(result.action, "restore-failed");
	assert.match(result.reason, /FAILED/);
});

test("first deploy: nothing to protect, so the candidate goes to 100% before the smoke", async () => {
	const w = world({ live: "" });
	const result = await darkDeploy(w.deps);
	assert.equal(result.action, "promoted");
	assert.deepEqual(deploys(w.calls), [`versions deploy ${NEW}@100`]);
});

const applied = (calls) => calls.filter((c) => c === "triggers deploy").length;

test("triggers are applied once, after the watch", async () => {
	const w = world();
	const result = await darkDeploy(w.deps);
	assert.equal(result.triggers, "applied");
	assert.equal(applied(w.calls), 1);
	assert.deepEqual(w.calls.slice(-2), ["watch", "triggers deploy"]);
});

test("triggers are left alone when the candidate does not stay live", async () => {
	const breach = { verdict: "breach", reason: "5xx 40%" };
	for (const overrides of [
		{ fail: ["versions upload"] },
		{ fail: [`${NEW}@0`] },
		{ fail: [`${NEW}@100`] },
		{ ready: { ok: false, reason: "timeout" } },
		{ smoke: false },
		{ superseded: true },
		{ watch: breach },
		{ watch: breach, liveDuringWatch: OTHER },
	]) {
		const w = world(overrides);
		await darkDeploy(w.deps);
		assert.equal(applied(w.calls), 0, JSON.stringify(overrides));
	}
});

test("an inconclusive watch leaves the candidate live, so its triggers are applied; the run stays red", async () => {
	const w = world({ watch: { verdict: "inconclusive", reason: "no reads" } });
	const result = await darkDeploy(w.deps);
	assert.equal(applied(w.calls), 1);
	assert.equal(result.ok, false);
	assert.equal(result.action, "watch-inconclusive");
});

test("first deploy: triggers come before the smoke, which may need the hostname", async () => {
	const w = world({ live: "" });
	const smoke = w.deps.smoke;
	w.deps.smoke = async (input) => {
		w.calls.push("smoke");
		return smoke(input);
	};
	assert.equal((await darkDeploy(w.deps)).triggers, "applied");
	assert.deepEqual(w.calls.slice(-2), ["triggers deploy", "smoke"]);
});

// Error lines as wrangler 4.172.1 prints them.
test("a token without the permission warns and keeps the deploy green", async () => {
	for (const output of [
		"A request to the Cloudflare API (/accounts/acc/queues) failed.\n  Authentication error [code: 10000]",
		'Trigger configuration for "site" was only partially updated:\n    Custom domains:\n        - Authentication error [code: 10000]',
		"Could not find zone for `example.com`. Make sure the domain is set up to be proxied by Cloudflare.",
	]) {
		const w = world({ triggers: { code: 1, output } });
		const result = await darkDeploy(w.deps);
		assert.equal(result.ok, true);
		assert.equal(result.action, "promoted");
		assert.equal(w.live(), NEW);
		assert.ok(w.logs.some((l) => l.startsWith("::warning::") && l.includes("Queues Edit")));
		assert.match(summary(result), /Workers Routes Edit/);
	}
});

test("any other trigger failure is red, and the new version stays live", async () => {
	for (const live of [OLD, ""]) {
		const w = world({ live, triggers: { code: 1, output: 'Queue "q" does not exist.' } });
		const result = await darkDeploy(w.deps);
		assert.equal(result.ok, false);
		assert.equal(result.action, "triggers-failed");
		assert.match(result.reason, /is live/);
		assert.equal(w.live(), NEW);
	}
});

test("parsing wrangler output", () => {
	assert.deepEqual(parseUploaded(UPLOAD), { versionId: NEW, name: "site" });
	assert.deepEqual(parseUploaded("nothing"), { versionId: "", name: "" });
	assert.equal(parseActiveVersionId(`warning text\n${listed(OLD)}`), OLD);
	const split = JSON.stringify([{ created_on: "x", versions: [{ version_id: NEW, percentage: 0 }, { version_id: OLD, percentage: 100 }] }]);
	assert.equal(parseActiveVersionId(split), OLD);
	assert.equal(parseActiveVersionId("not json"), "");
	assert.throws(() => versionsDeployArgs(["nope@100"], "m"), /non-version/);
});

test("smoke paths: parsed, checked in parallel, retried alone", async () => {
	assert.deepEqual(parsePaths(""), ["/"]);
	assert.deepEqual(parsePaths("/ /it/  /health"), ["/", "/it/", "/health"]);
	assert.throws(() => parsePaths("it/"), /must start/);
	assert.throws(() => parsePaths("//evil.example"), /must start/);
	const seen = {};
	let inFlight = 0;
	let maxInFlight = 0;
	const fetchImpl = async (url, init) => {
		const path = new URL(url).pathname;
		seen[path] = (seen[path] ?? 0) + 1;
		assert.equal(init.headers["Cloudflare-Workers-Version-Overrides"], `site="${NEW}"`);
		inFlight++;
		maxInFlight = Math.max(maxInFlight, inFlight);
		await new Promise((r) => setTimeout(r, 5));
		inFlight--;
		const failing = path === "/broken" || (path === "/flaky" && seen[path] < 2);
		const version = path === "/old" || (path === "/late" && seen[path] < 8) ? OLD : NEW;
		return new Response("x", { status: failing ? 503 : 200, headers: { "X-Worker-Version": version } });
	};
	const results = await smokePaths(
		{ origin: "https://example.com", paths: ["/", "/flaky", "/broken"], override: `site="${NEW}"`, versionId: NEW },
		{ fetchImpl, sleep: async () => {}, now: () => 0 },
	);
	assert.equal(maxInFlight, 3);
	assert.deepEqual(results.map((r) => [r.path, r.ok]), [["/", true], ["/flaky", true], ["/broken", false]]);
	assert.equal(seen["/"], 1);
	assert.equal(seen["/broken"], 3);
	// Servers still on the old version are asked again until the deadline, not three times.
	const at = async (path) => {
		let t = 0;
		const [result] = await smokePaths(
			{ origin: "https://example.com", paths: [path], override: `site="${NEW}"`, versionId: NEW },
			{ fetchImpl, sleep: async (ms) => { t += ms; }, now: () => t },
		);
		return { ...result, t };
	};
	assert.deepEqual(await at("/late"), { path: "/late", ok: true, detail: "status 200", t: 14_000 });
	const old = await at("/old");
	assert.deepEqual([old.ok, old.t], [false, 60_000]);
	assert.match(old.detail, /not the candidate/);
});

test("waiting for the override: until the candidate answers, or the deadline", async () => {
	let n = 0;
	let t = 0;
	const fetchImpl = async () => new Response("", { headers: { "X-Worker-Version": ++n >= 3 ? NEW : OLD } });
	const ok = await waitForOverride(
		{ origin: "https://example.com", path: "/", override: `site="${NEW}"`, versionId: NEW },
		{ fetchImpl, sleep: async () => {}, now: () => t },
	);
	assert.deepEqual(ok, { ok: true });
	const never = await waitForOverride(
		{ origin: "https://example.com", path: "/", override: `site="${NEW}"`, versionId: NEW },
		{ fetchImpl: async () => new Response(""), sleep: async (ms) => { t += ms; }, now: () => t },
	);
	assert.equal(never.ok, false);
	assert.match(never.reason, /missing/);
});

test("watch: judges the 5xx share against limits and the hour before", () => {
	assert.equal(evaluate({ requests: 10, errors: 10 }, null).verdict, "insufficient");
	assert.equal(evaluate({ requests: 100, errors: 10 }, { requests: 1000, errors: 0 }).verdict, "breach");
	assert.equal(evaluate({ requests: 100, errors: 10 }, { requests: 1000, errors: 80 }).verdict, "ok");
	assert.equal(evaluate({ requests: 100, errors: 4 }, null).verdict, "ok");
});

function clock() {
	let t = Date.parse("2026-12-10T10:00:00Z");
	return { now: () => new Date(t), sleep: async (ms) => { t += ms; } };
}

test("watch: a site too quiet in the hour before is skipped at once", async () => {
	const c = clock();
	const reads = [];
	const result = await watch(
		{ promotedAt: c.now() },
		{ ...c, log: () => {}, fetchStats: async (r) => { reads.push(r); return { requests: 40, errors: 0 }; } },
	);
	assert.equal(result.verdict, "skipped");
	assert.match(result.reason, /40 requests in the 60 min before/);
	assert.equal(reads.length, 1);
});

test("watch: a busy site stops at the first judgement, and a breach is reported", async () => {
	const c = clock();
	const stats = (at, window) => async (r) => (r.until === at.toISOString() ? { requests: 6000, errors: 6 } : window);
	const promotedAt = c.now();
	const ok = await watch({ promotedAt }, { ...c, log: () => {}, fetchStats: stats(promotedAt, { requests: 200, errors: 1 }) });
	assert.equal(ok.verdict, "ok");
	assert.equal(c.now().getTime() - promotedAt.getTime(), THRESHOLDS.pollSeconds * 1000);
	const later = c.now();
	const bad = await watch({ promotedAt: later }, { ...c, log: () => {}, fetchStats: stats(later, { requests: 200, errors: 50 }) });
	assert.equal(bad.verdict, "breach");
});

test("watch: no read ever succeeds means inconclusive", async () => {
	const c = clock();
	const result = await watch({ promotedAt: c.now() }, { ...c, log: () => {}, fetchStats: async () => { throw new Error("401"); } });
	assert.equal(result.verdict, "inconclusive");
	assert.match(result.reason, /401/);
});

test("Worker name from the config, following Astro's redirect", () => {
	const dir = mkdtempSync(join(tmpdir(), "cdkit-"));
	writeFileSync(join(dir, "wrangler.jsonc"), '{\n\t// comment\n\t"name": "source-name",\n\t"main": "src/worker.ts"\n}\n');
	assert.equal(configWorkerName(dir), "source-name");
	mkdirSync(join(dir, ".wrangler/deploy"), { recursive: true });
	mkdirSync(join(dir, "dist/server"), { recursive: true });
	writeFileSync(join(dir, ".wrangler/deploy/config.json"), JSON.stringify({ configPath: "../../dist/server/wrangler.json" }));
	writeFileSync(join(dir, "dist/server/wrangler.json"), JSON.stringify({ name: "built-name" }));
	assert.equal(configWorkerName(dir), "built-name");
	assert.equal(configWorkerName(dir, "wrangler.jsonc"), "source-name");
	assert.equal(configWorkerName(dir, "dist/server/wrangler.json"), "built-name");
	const toml = mkdtempSync(join(tmpdir(), "cdkit-"));
	writeFileSync(join(toml, "wrangler.toml"), 'name = "toml-name"\nmain = "x.ts"\n');
	assert.equal(configWorkerName(toml), "toml-name");
});

test("CD_SMOKE_URL: one origin, or a config and url per Worker in order", () => {
	assert.deepEqual(parseWorkers("https://example.com/ignored", "/ /en/"), [{ config: "", origin: "https://example.com", paths: ["/", "/en/"] }]);
	assert.deepEqual(parseWorkers("worker/wrangler.jsonc=https://api.example.com/health?a=b\n dist/wrangler.json=https://example.com", "/unused"), [
		{ config: "worker/wrangler.jsonc", origin: "https://api.example.com", paths: ["/health?a=b"] },
		{ config: "dist/wrangler.json", origin: "https://example.com", paths: ["/"] },
	]);
	for (const bad of ["", undefined, "example.com", "https://a.example https://b.example", "a.jsonc=https://a.example https://b.example"]) {
		assert.throws(() => parseWorkers(bad, ""), /CD_SMOKE_URL/, String(bad));
	}
});

test("CD_DEPLOY_SECRETS: a JSON object, and an error never quotes it", () => {
	assert.deepEqual(parseSecrets(undefined), {});
	assert.deepEqual(parseSecrets('{"A":"x\\ny","N":1,"not-a-name":"z"}'), { A: "x\ny", N: "1" });
	for (const bad of ["hunter2", '["hunter2"]', '"hunter2"', "null"]) {
		assert.throws(() => parseSecrets(bad), (error) => /must be a JSON object/.test(error.message) && !error.message.includes("hunter2"));
	}
});

test("several Workers: in order, stopping at a failure or when the branch moved on", async () => {
	const run = async (results) => {
		const seen = [];
		const result = await deployInOrder(["api", "site"], async (worker) => {
			seen.push(worker);
			return results[worker];
		});
		return { seen, ...result };
	};
	const promoted = { ok: true, action: "promoted" };
	assert.deepEqual(await run({ api: promoted, site: promoted }), { seen: ["api", "site"], ok: true, skipped: [] });
	assert.deepEqual(await run({ api: { ok: false, action: "smoke-failed" } }), { seen: ["api"], ok: false, skipped: ["site"] });
	assert.deepEqual(await run({ api: { ok: true, action: "superseded" } }), { seen: ["api"], ok: true, skipped: ["site"] });
	assert.deepEqual(await run({ api: promoted, site: { ok: false, action: "rolled-back" } }), { seen: ["api", "site"], ok: false, skipped: [] });
});

/** Runs the real script in a scratch project: a stand-in wrangler, a local server as the edge. */
async function runScript(smokeScript) {
	const dir = mkdtempSync(join(tmpdir(), "cdkit-"));
	mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
	writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { "smoke:deploy": "node smoke.cjs" } }));
	writeFileSync(join(dir, "smoke.cjs"), `require("fs").appendFileSync("calls.log", "smoke " + process.env.SMOKE_URL + " " + process.env.SMOKE_VERSION_OVERRIDE + "\\n");\n${smokeScript}`);
	writeFileSync(
		join(dir, "node_modules/.bin/wrangler"),
		`#!/usr/bin/env node
const args = process.argv.slice(2);
require("fs").appendFileSync("calls.log", args.filter((a, i) => a !== "--message" && args[i - 1] !== "--message").join(" ") + "\\n");
if (process.env.CD_DEPLOY_SECRETS || process.env.SMOKE_PASSWORD) throw new Error("wrangler got the smoke secrets");
const api = args[args.indexOf("--config") + 1] === "api/wrangler.jsonc";
if (args[1] === "upload") console.log("Uploaded " + (api ? "api" : "site") + " (1 sec)\\nWorker Version ID: " + (api ? "${NEW}" : "${OTHER}"));
if (args[0] === "deployments") console.log('${listed(OLD)}');
`,
		{ mode: 0o755 },
	);
	const server = createServer((request, response) => {
		const version = String(request.headers["cloudflare-workers-version-overrides"] ?? "").match(/"(.+)"/)?.[1] ?? OLD;
		response.writeHead(["/health", "/"].includes(request.url) ? 200 : 404, { "X-Worker-Version": version }).end();
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	const origin = `http://127.0.0.1:${server.address().port}`;
	const child = spawn(process.execPath, [fileURLToPath(new URL("./dark-deploy.mjs", import.meta.url))], {
		cwd: dir,
		env: {
			PATH: process.env.PATH,
			HOME: dir,
			PM: "npm",
			CD_SMOKE_URL: `api/wrangler.jsonc=${origin}/health site/wrangler.json=${origin}/`,
			CD_DEPLOY_SECRETS: JSON.stringify({ SMOKE_PASSWORD: "100%\nsecret" }),
		},
	});
	let output = "";
	for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output += chunk));
	const code = await new Promise((done) => child.on("close", done));
	server.close();
	const log = join(dir, "calls.log");
	return { code, output, origin, calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
}

test("the script deploys two Workers; the secrets reach smoke:deploy, never wrangler", async () => {
	const { code, output, origin, calls } = await runScript('if (process.env.SMOKE_PASSWORD !== "100%\\nsecret" || process.env.CD_DEPLOY_SECRETS) process.exit(1);');
	assert.equal(code, 0, output);
	const flow = (config, name, id) => [
		`versions upload --config ${config}`,
		`deployments list --json --config ${config}`,
		`versions deploy ${id}@0 ${OLD}@100 --yes --config ${config}`,
		`smoke ${origin} ${name}="${id}"`,
		`versions deploy ${id}@100 --yes --config ${config}`,
		`triggers deploy --config ${config}`,
	];
	assert.deepEqual(calls, [...flow("api/wrangler.jsonc", "api", NEW), ...flow("site/wrangler.json", "site", OTHER)]);
	assert.match(output, /^::add-mask::100%25$/m);
	assert.match(output, /^::add-mask::secret$/m);
});

test("the script stops when the first Worker's smoke:deploy fails", async () => {
	const { code, output, calls } = await runScript("process.exit(1);");
	assert.equal(code, 1);
	assert.equal(calls.at(-1), `versions deploy ${OLD}@100 --yes --config api/wrangler.jsonc`);
	assert.ok(!calls.some((call) => call.includes("site/wrangler.json")), "the site is left alone");
	assert.match(output, /site\/wrangler\.json was not deployed/);
});
