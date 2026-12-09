import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	configWorkerName,
	darkDeploy,
	evaluate,
	parseActiveVersionId,
	parsePaths,
	parseUploaded,
	smokePaths,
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
	const deps = {
		wrangler: async (args) => {
			calls.push(args.join(" "));
			const fail = overrides.fail?.find((f) => args.join(" ").includes(f));
			if (fail) return { code: 1, output: "boom" };
			if (args[0] === "versions" && args[1] === "upload") return { code: 0, output: UPLOAD };
			if (args[0] === "deployments") return { code: 0, output: live ? listed(live) : "[]" };
			if (args[0] === "versions" && args[1] === "deploy") {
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
			if (overrides.liveDuringWatch) live = overrides.liveDuringWatch;
			return overrides.watch ?? { verdict: "ok", reason: "5xx 0.0% over 50 requests" };
		},
		log: () => {},
	};
	return { deps, calls, live: () => live };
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
		const flaky = path === "/flaky" && seen[path] < 2;
		const version = path === "/old" ? OLD : NEW;
		return new Response("x", { status: flaky ? 503 : 200, headers: { "X-Worker-Version": version } });
	};
	const results = await smokePaths(
		{ origin: "https://example.com", paths: ["/", "/flaky", "/old"], override: `site="${NEW}"`, versionId: NEW },
		{ fetchImpl, sleep: async () => {} },
	);
	assert.equal(maxInFlight, 3);
	assert.deepEqual(results.map((r) => [r.path, r.ok]), [["/", true], ["/flaky", true], ["/old", false]]);
	assert.equal(seen["/"], 1);
	assert.equal(seen["/old"], 3);
	assert.match(results[2].detail, /not the candidate/);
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
	const toml = mkdtempSync(join(tmpdir(), "cdkit-"));
	writeFileSync(join(toml, "wrangler.toml"), 'name = "toml-name"\nmain = "x.ts"\n');
	assert.equal(configWorkerName(toml), "toml-name");
});
