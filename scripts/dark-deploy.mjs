#!/usr/bin/env node
// Dark deploy of a Cloudflare Worker, run by deploy-cloudflare.yml when the repository
// variable CD_SMOKE_URL is set. Merged from the copies proven in purrfectbuild and finduck.
//
//   1. `wrangler versions upload`: the candidate gets no traffic.
//   2. `wrangler versions deploy <candidate>@0 <current>@100`: the candidate joins the active
//      deployment, which version overrides need; users stay on the current version.
//   3. Wait until a request with `Cloudflare-Workers-Version-Overrides` is served by the
//      candidate (its `X-Worker-Version` header names it).
//   4. Smoke: every CD_SMOKE_PATHS path, in parallel, through the override; then the
//      repository's `smoke:deploy` script, if package.json has one.
//   5. Unless the branch moved on (a newer run is queued and deploys a tree containing this
//      one): `wrangler versions deploy <candidate>@100`.
//   6. Watch the zone's 5xx share for the host (CLOUDFLARE_ZONE_ID); past the thresholds,
//      put the previous version back at 100%.
//   7. Unless rolled back: `wrangler triggers deploy`. Versions do not carry triggers (routes,
//      custom domains, workers.dev, crons, queue consumers), so the config's are applied here.
// Any failure before step 5 puts the version that is at 100% back alone, so no split stays.
//
// The Worker must name its version in an `X-Worker-Version` response header, read from a
// `version_metadata` binding (README, "Dark deploy").
//
// Several Workers in one repository: CD_SMOKE_URL lists `<wrangler config>=<url>` for each, and
// the whole flow runs for one after the other. A Worker that fails stops the ones after it.
//
// Env: CD_SMOKE_URL, CD_SMOKE_PATHS (default "/"), CLOUDFLARE_API_TOKEN,
// CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_ZONE_ID (optional), DEPLOY_REF, DEPLOY_SHA,
// CD_WRANGLER_ENV (optional), PM (package manager for `smoke:deploy`), CD_DEPLOY_SECRETS
// (optional JSON object; its keys reach `smoke:deploy` only).

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const VERSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const OVERRIDE_HEADER = "Cloudflare-Workers-Version-Overrides";
export const VERSION_HEADER = "X-Worker-Version";
export const OVERRIDE_READY = { timeoutMs: 60_000, intervalMs: 2_000 };
export const SMOKE = { attempts: 3, delayMs: 5_000, timeoutMs: 15_000 };

/** The watch's thresholds (README, "Dark deploy"). */
export const THRESHOLDS = {
	windowMinutes: 5,
	quietMinutes: 2,
	pollSeconds: 30,
	minRequests: 30,
	maxErrorRate: 0.05,
	regressionFactor: 2,
	baselineMinutes: 60,
};

// --- settings -------------------------------------------------------------------------

/**
 * The Workers to deploy, in order. CD_SMOKE_URL is one origin, checked on CD_SMOKE_PATHS, or
 * a `<wrangler config>=<url>` per Worker, each checked on its own url's path.
 * @param {string | undefined} smokeUrl @param {string | undefined} smokePaths
 * @returns {{ config: string, origin: string, paths: string[] }[]}
 */
export function parseWorkers(smokeUrl, smokePaths) {
	const entries = String(smokeUrl ?? "").split(/\s+/).filter(Boolean);
	if (entries.length === 1 && /^https?:\/\//.test(entries[0])) {
		return [{ config: "", origin: new URL(entries[0]).origin, paths: parsePaths(smokePaths) }];
	}
	if (entries.length === 0) throw new Error("CD_SMOKE_URL is empty.");
	return entries.map((entry) => {
		const [, config, url] = entry.match(/^(?!https?:)([^=]+)=(https?:\/\/.+)$/) ?? [];
		if (!config) throw new Error(`CD_SMOKE_URL: '${entry}' must be <wrangler config>=<url>, e.g. worker/wrangler.jsonc=https://api.example.com/health`);
		const { origin, pathname, search } = new URL(url);
		return { config, origin, paths: [`${pathname}${search}`] };
	});
}

/** @param {string | undefined} json  CD_DEPLOY_SECRETS @returns {Record<string, string>} */
export function parseSecrets(json) {
	if (!json) return {};
	let secrets;
	try {
		secrets = JSON.parse(json);
	} catch {
		// Not the parser's message: it quotes the value.
	}
	if (!secrets || typeof secrets !== "object" || Array.isArray(secrets)) {
		throw new Error('CD_DEPLOY_SECRETS must be a JSON object, e.g. {"SMOKE_PASSWORD": "..."}');
	}
	return Object.fromEntries(
		Object.entries(secrets)
			.filter(([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
			.map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]),
	);
}

// --- wrangler -------------------------------------------------------------------------

/** @param {string} text */
export function parseUploaded(text) {
	const id = [...String(text).matchAll(/Worker Version ID:\s*([0-9a-fA-F-]{36})/g)].at(-1)?.[1];
	const name = [...String(text).matchAll(/Uploaded (\S+) \(/g)].at(-1)?.[1];
	return { versionId: id && VERSION_ID.test(id) ? id : "", name: name ?? "" };
}

/** The one version at 100% in the newest deployment, from `wrangler deployments list --json`. */
export function parseActiveVersionId(text) {
	const start = String(text).indexOf("[");
	if (start === -1) return "";
	let deployments;
	try {
		deployments = JSON.parse(String(text).slice(start));
	} catch {
		return "";
	}
	if (!Array.isArray(deployments) || deployments.length === 0) return "";
	const latest = [...deployments]
		.sort((a, b) => String(a.created_on).localeCompare(String(b.created_on)))
		.at(-1);
	const full = (latest?.versions ?? []).filter((v) => v.percentage === 100);
	return full.length === 1 ? String(full[0].version_id) : "";
}

/** @param {string[]} specs  e.g. ["<id>@100"] */
export function versionsDeployArgs(specs, message) {
	for (const spec of specs) {
		const [id] = spec.split("@");
		if (!VERSION_ID.test(id)) throw new Error(`Refusing a non-version id '${id}'.`);
	}
	return ["versions", "deploy", ...specs, "--yes", "--message", message];
}

/**
 * How a token without the permission shows in wrangler's output: the API's authentication
 * errors, or a route's zone the token cannot see.
 */
export const TRIGGERS_DENIED = /\[code: (?:10000|9109)\]|Could not find zone/;

export const TRIGGERS_HELP =
	"Triggers were not all applied: CLOUDFLARE_API_TOKEN lacks a permission. Add Queues Edit if the wrangler config has queues, and Workers Routes Edit on the zone if it has routes or custom domains (README, Dark deploy).";

// --- smoke ----------------------------------------------------------------------------

/** @param {string} workerName @param {string} versionId */
export function formatOverride(workerName, versionId) {
	if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(workerName)) {
		throw new Error(`Refusing Worker name '${workerName}' in a version override.`);
	}
	if (!VERSION_ID.test(versionId)) throw new Error(`Refusing a non-version id '${versionId}'.`);
	return `${workerName}="${versionId}"`;
}

/** @param {string} paths  space separated, each starting with "/" */
export function parsePaths(paths) {
	const list = String(paths || "/").split(/\s+/).filter(Boolean);
	for (const p of list) {
		if (!p.startsWith("/") || p.startsWith("//")) throw new Error(`CD_SMOKE_PATHS: '${p}' must start with one "/"`);
	}
	return list;
}

/**
 * One GET through the override: 2xx or 3xx, served by the candidate.
 * @param {{ origin: string, path: string, override: string, versionId: string, fetchImpl: typeof fetch }} input
 */
export async function checkPath({ origin, path, override, versionId, fetchImpl }) {
	const response = await fetchImpl(new URL(path, origin), {
		headers: { [OVERRIDE_HEADER]: override },
		redirect: "manual",
		signal: AbortSignal.timeout(SMOKE.timeoutMs),
	});
	const served = response.headers.get(VERSION_HEADER) ?? "";
	await response.body?.cancel();
	// Another version answered: the override has not reached this Cloudflare server yet.
	if (served && served !== versionId) return { ok: false, stale: true, detail: `${VERSION_HEADER} ${served}, not the candidate` };
	if (response.status >= 400) return { ok: false, detail: `status ${response.status}` };
	if (served !== versionId) return { ok: false, detail: `${VERSION_HEADER} (missing), not the candidate` };
	return { ok: true, detail: `status ${response.status}` };
}

/**
 * Every path in parallel; a failing path is retried alone. Cloudflare's servers learn of a new
 * deployment one by one, so an answer from another version does not count as a try: it is
 * asked again until the override's deadline.
 * @param {{ origin: string, paths: string[], override: string, versionId: string }} input
 * @param {{ fetchImpl: typeof fetch, sleep: (ms: number) => Promise<void>, now: () => number }} deps
 */
export async function smokePaths({ origin, paths, override, versionId }, deps) {
	const deadline = deps.now() + OVERRIDE_READY.timeoutMs;
	return Promise.all(
		paths.map(async (path) => {
			let result;
			for (let attempt = 1; ; ) {
				try {
					result = await checkPath({ origin, path, override, versionId, fetchImpl: deps.fetchImpl });
				} catch (error) {
					result = { ok: false, detail: message(error) };
				}
				if (result.ok) break;
				if (result.stale) {
					if (deps.now() >= deadline) break;
					await deps.sleep(OVERRIDE_READY.intervalMs);
				} else {
					if (attempt++ >= SMOKE.attempts) break;
					await deps.sleep(SMOKE.delayMs);
				}
			}
			return { path, ok: result.ok, detail: result.detail };
		}),
	);
}

/**
 * Cloudflare routes overrides only to versions in the active deployment; allow propagation.
 * @param {{ origin: string, path: string, override: string, versionId: string }} input
 * @param {{ fetchImpl: typeof fetch, sleep: (ms: number) => Promise<void>, now: () => number }} deps
 */
export async function waitForOverride({ origin, path, override, versionId }, deps) {
	const deadline = deps.now() + OVERRIDE_READY.timeoutMs;
	let last = "";
	while (deps.now() < deadline) {
		try {
			const checked = await checkPath({ origin, path, override, versionId, fetchImpl: deps.fetchImpl });
			if (checked.ok) return { ok: true };
			last = checked.detail;
		} catch (error) {
			last = message(error);
		}
		await deps.sleep(OVERRIDE_READY.intervalMs);
	}
	return { ok: false, reason: `the override never reached ${versionId} in ${OVERRIDE_READY.timeoutMs / 1000}s (${last})` };
}

// --- watch ----------------------------------------------------------------------------

/** GraphQL for one range: all responses for the host, and the 5xx ones. Values are JSON-quoted. */
export function buildStatsQuery({ zoneId, host, since, until }) {
	if (!/^[0-9a-f]{32}$/.test(zoneId)) throw new Error("CLOUDFLARE_ZONE_ID must be 32 hex characters.");
	if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host)) throw new Error(`Refusing host '${host}'.`);
	const filter = (extra) =>
		`{datetime_geq:${JSON.stringify(since)},datetime_leq:${JSON.stringify(until)},clientRequestHTTPHost:${JSON.stringify(host)}${extra}}`;
	return (
		`query{viewer{zones(filter:{zoneTag:${JSON.stringify(zoneId)}}){` +
		`all:httpRequestsAdaptiveGroups(limit:1,filter:${filter("")}){count}` +
		`errors:httpRequestsAdaptiveGroups(limit:1,filter:${filter(",edgeResponseStatus_geq:500")}){count}}}}`
	);
}

export function parseStats(body) {
	if (body?.errors?.length) throw new Error(`GraphQL: ${body.errors.map((e) => e?.message).join("; ")}`);
	const zone = body?.data?.viewer?.zones?.[0];
	if (!zone) throw new Error("GraphQL answered with no zone (check CLOUDFLARE_ZONE_ID).");
	return { requests: zone.all?.[0]?.count ?? 0, errors: zone.errors?.[0]?.count ?? 0 };
}

export function evaluate(window, baseline, t = THRESHOLDS) {
	if (window.requests < t.minRequests) {
		return { verdict: "insufficient", reason: `${window.requests} requests so far (need ${t.minRequests} to judge)` };
	}
	const rate = window.errors / window.requests;
	const baseRate = baseline && baseline.requests > 0 ? baseline.errors / baseline.requests : 0;
	if (rate > t.maxErrorRate && rate > baseRate * t.regressionFactor) {
		return {
			verdict: "breach",
			reason: `5xx ${pct(rate)} over ${window.requests} requests (limit ${pct(t.maxErrorRate)}, and ${t.regressionFactor}x the ${pct(baseRate)} before)`,
		};
	}
	return { verdict: "ok", reason: `5xx ${pct(rate)} over ${window.requests} requests` };
}

/**
 * Reads the edge's numbers after promotion. Stops at the first judgement; skips at once when
 * the hour before had too little traffic to reach minRequests in the window.
 * @param {{ promotedAt: Date }} input
 * @param {{ fetchStats: (range: { since: string, until: string }) => Promise<{ requests: number, errors: number }>, sleep: (ms: number) => Promise<void>, now: () => Date, log: (line: string) => void }} deps
 */
export async function watch({ promotedAt }, deps, t = THRESHOLDS) {
	let baseline = null;
	try {
		baseline = await deps.fetchStats({
			since: new Date(promotedAt.getTime() - t.baselineMinutes * 60_000).toISOString(),
			until: promotedAt.toISOString(),
		});
	} catch (error) {
		deps.log(`watch: baseline unreadable (${message(error)}); absolute limits only`);
	}
	if (baseline) {
		const expected = (baseline.requests * t.windowMinutes) / t.baselineMinutes;
		if (expected < t.minRequests) {
			return {
				verdict: "skipped",
				reason: `too quiet to judge: ${baseline.requests} requests in the ${t.baselineMinutes} min before (need ${t.minRequests} in ${t.windowMinutes} min)`,
			};
		}
	}
	const polls = Math.ceil((t.windowMinutes * 60) / t.pollSeconds);
	let last = null;
	let lastWindow = { requests: 0, errors: 0 };
	let lastError = "";
	const elapsed = () => (deps.now().getTime() - promotedAt.getTime()) / 60_000;
	const quiet = () => ({
		verdict: "skipped",
		reason: `too quiet to judge: ${lastWindow.requests} requests in ${elapsed().toFixed(1)} min (need ${t.minRequests})`,
	});
	for (let i = 1; i <= polls; i++) {
		await deps.sleep(t.pollSeconds * 1000);
		try {
			lastWindow = await deps.fetchStats({ since: promotedAt.toISOString(), until: deps.now().toISOString() });
			last = evaluate(lastWindow, baseline, t);
			deps.log(`watch ${i}/${polls}: ${last.verdict}, ${last.reason}`);
			if (last.verdict !== "insufficient") return last;
			if (elapsed() >= t.quietMinutes) return quiet();
		} catch (error) {
			lastError = message(error);
			deps.log(`watch ${i}/${polls}: read failed, ${lastError}`);
		}
	}
	if (!last) return { verdict: "inconclusive", reason: `no analytics read succeeded (last error: ${lastError || "none"})` };
	return last.verdict === "insufficient" ? quiet() : last;
}

/** @param {{ token: string, zoneId: string, host: string, fetchImpl?: typeof fetch }} input */
export function cloudflareStats({ token, zoneId, host, fetchImpl = fetch }) {
	return async ({ since, until }) => {
		const response = await fetchImpl("https://api.cloudflare.com/client/v4/graphql", {
			method: "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			body: JSON.stringify({ query: buildStatsQuery({ zoneId, host, since, until }) }),
		});
		if (!response.ok) throw new Error(`GraphQL HTTP ${response.status}`);
		return parseStats(await response.json());
	};
}

// --- the flow -------------------------------------------------------------------------

/**
 * @typedef {{ code: number, output: string }} Result
 * @typedef {{
 *   wrangler: (args: string[]) => Promise<Result>,
 *   workerName: (uploadOutput: string) => string,
 *   waitForOverride: (input: { override: string, versionId: string }) => Promise<{ ok: boolean, reason?: string }>,
 *   smoke: (input: { override: string, versionId: string }) => Promise<{ ok: boolean, lines: string[] }>,
 *   superseded: () => Promise<boolean>,
 *   watch: () => Promise<{ verdict: string, reason: string }>,
 *   sleep: (ms: number) => Promise<unknown>,
 *   log: (line: string) => void,
 * }} Deps
 */

/** @param {Deps} deps */
async function active(deps) {
	const listed = await deps.wrangler(["deployments", "list", "--json"]);
	return listed.code === 0 ? parseActiveVersionId(listed.output) : "";
}

/**
 * Puts the version at 100% right now (read fresh: never the value read before staging) back
 * at 100% alone, dropping the candidate.
 * @param {Deps} deps @param {string} staged @param {string} candidate @param {string} why
 */
async function restore(deps, staged, candidate, why) {
	if (!staged) return { ok: true, target: "" };
	const fresh = await active(deps);
	const target = fresh && fresh !== candidate ? fresh : staged;
	const done = await deps.wrangler(versionsDeployArgs([`${target}@100`], `cd-kit dark deploy: restore previous at 100% (${why})`));
	return { ok: done.code === 0, target };
}

/**
 * Applies the config's triggers to the version that is live. A missing token permission only
 * warns: the code is live, and existing triggers keep working.
 * @param {Deps} deps @returns {Promise<"applied" | "denied" | "failed">}
 */
async function applyTriggers(deps) {
	const applied = await deps.wrangler(["triggers", "deploy"]);
	if (applied.code === 0) return "applied";
	if (!TRIGGERS_DENIED.test(applied.output)) return "failed";
	deps.log(`::warning::${TRIGGERS_HELP}`);
	return "denied";
}

/** @param {{ ok: boolean, action: string, versionId: string, previousVersionId?: string, reason: string }} result */
function withTriggers(result, triggers) {
	if (triggers !== "failed") return { ...result, triggers };
	return { ...result, triggers, ok: false, action: "triggers-failed", reason: `${result.reason}; the new version is live, but \`wrangler triggers deploy\` failed (see the log)` };
}

/**
 * `wrangler versions deploy` of the version just uploaded. For a few seconds after the upload
 * Cloudflare can answer that the version does not exist (code 100146), so that one error is retried.
 * @param {Deps} deps @param {string[]} args
 */
async function deployUploaded(deps, args) {
	for (let attempt = 1; ; attempt++) {
		const result = await deps.wrangler(args);
		if (result.code === 0 || attempt === 6 || !result.output.includes("[code: 100146]")) return result;
		deps.log("Cloudflare does not know the new version yet; trying again in 5 s.");
		await deps.sleep(5000);
	}
}

/** @param {Deps} deps */
export async function darkDeploy(deps) {
	const uploaded = await deps.wrangler(["versions", "upload", "--message", "cd-kit dark deploy: candidate, no traffic"]);
	const { versionId } = parseUploaded(uploaded.output);
	if (uploaded.code !== 0 || !versionId) {
		return { ok: false, action: "upload-failed", versionId, reason: "upload failed or printed no version id; no traffic changed" };
	}
	const name = deps.workerName(uploaded.output);
	const override = formatOverride(name, versionId);
	const current = await active(deps);

	const fail = async (action, reason) => {
		const restored = await restore(deps, current, versionId, action);
		if (!restored.ok) {
			return { ok: false, action: "restore-failed", versionId, previousVersionId: restored.target, reason: `${reason}; restoring ${restored.target} at 100% FAILED, fix by hand now` };
		}
		return { ok: false, action, versionId, previousVersionId: restored.target, reason };
	};

	let firstTriggers;
	if (current) {
		const staged = await deployUploaded(deps, versionsDeployArgs([`${versionId}@0`, `${current}@100`], "cd-kit dark deploy: candidate at 0% for smoke"));
		if (staged.code !== 0) return fail("stage-failed", "could not put the candidate at 0%");
	} else {
		deps.log(`No version at 100% to protect (first deploy, or a split): ${versionId} goes to 100% before the smoke.`);
		const first = await deployUploaded(deps, versionsDeployArgs([`${versionId}@100`], "cd-kit dark deploy: first version"));
		if (first.code !== 0) return { ok: false, action: "promote-failed", versionId, reason: "could not deploy the first version" };
		// Before the smoke: on a first deploy the hostname may only exist once its trigger does.
		firstTriggers = await applyTriggers(deps);
	}

	const ready = await deps.waitForOverride({ override, versionId });
	if (!ready.ok) return fail("override-timeout", ready.reason ?? "override never reached the candidate");

	const smoke = await deps.smoke({ override, versionId });
	if (!smoke.ok) return fail("smoke-failed", "smoke failed; the candidate was not promoted");

	if (!current) return withTriggers({ ok: true, action: "promoted", versionId, reason: "first version, smoke passed" }, firstTriggers);

	if (await deps.superseded()) {
		const restored = await restore(deps, current, versionId, "superseded");
		return restored.ok
			? { ok: true, action: "superseded", versionId, reason: "the branch moved on; the newer run deploys a tree containing this one" }
			: { ok: false, action: "restore-failed", versionId, previousVersionId: restored.target, reason: "superseded, and restoring the previous version FAILED; fix by hand now" };
	}

	const promoted = await deps.wrangler(versionsDeployArgs([`${versionId}@100`], "cd-kit dark deploy: smoke passed"));
	if (promoted.code !== 0) return fail("promote-failed", "promoting the candidate to 100% failed");

	const watched = await deps.watch();
	if (watched.verdict !== "breach") {
		const ok = watched.verdict !== "inconclusive";
		const result = { ok, action: ok ? "promoted" : "watch-inconclusive", versionId, previousVersionId: current, reason: watched.reason };
		return withTriggers(result, await applyTriggers(deps));
	}
	const now = await active(deps);
	if (now && now !== versionId) {
		return { ok: true, action: "breach-superseded", versionId, previousVersionId: current, reason: `${watched.reason}; ${now} is live now, not rolling back` };
	}
	const back = await deps.wrangler(versionsDeployArgs([`${current}@100`], `cd-kit dark deploy: rollback, ${watched.reason}`.slice(0, 100)));
	return back.code === 0
		? { ok: false, action: "rolled-back", versionId, previousVersionId: current, reason: watched.reason }
		: { ok: false, action: "rollback-failed", versionId, previousVersionId: current, reason: `${watched.reason}; the rollback FAILED, roll back by hand now` };
}

/**
 * One Worker after the other. Stops at a failure, and when the branch moved on: the newer run
 * deploys them all.
 * @template W @param {W[]} workers
 * @param {(worker: W) => Promise<{ ok: boolean, action: string }>} deploy
 * @returns {Promise<{ ok: boolean, skipped: W[] }>}
 */
export async function deployInOrder(workers, deploy) {
	for (const [i, worker] of workers.entries()) {
		const { ok, action } = await deploy(worker);
		if (!ok || action === "superseded") return { ok, skipped: workers.slice(i + 1) };
	}
	return { ok: true, skipped: [] };
}

/**
 * @param {{ action: string, versionId: string, previousVersionId?: string, reason?: string, ok: boolean, triggers?: string }} result
 * @param {string} [config]  names the Worker when there are several
 */
export function summary(result, config = "") {
	const lines = [`### Dark deploy${config && ` of ${config}`}: ${result.action}`, "", `- Candidate: \`${result.versionId || "none"}\``];
	if (result.previousVersionId) lines.push(`- Previous: \`${result.previousVersionId}\``);
	if (result.reason) lines.push(`- ${result.reason}`);
	if (result.triggers === "denied") lines.push(`- ⚠️ ${TRIGGERS_HELP}`);
	if (["rolled-back", "rollback-failed", "restore-failed"].includes(result.action)) {
		lines.push("", "A rollback reverts Worker code only, not database migrations. Fix forward in a pull request.");
	}
	return `${lines.join("\n")}\n`;
}

// --- wiring ---------------------------------------------------------------------------

const message = (error) => (error instanceof Error ? error.message : `${error}`);
const pct = (n) => `${(n * 100).toFixed(1)}%`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Worker name from `config`, or from the default one, following Astro's .wrangler/deploy redirect. */
export function configWorkerName(cwd, config = "") {
	if (config.endsWith(".json")) return String(JSON.parse(readFileSync(join(cwd, config), "utf8")).name ?? "");
	const redirect = join(cwd, ".wrangler/deploy/config.json");
	if (!config && existsSync(redirect)) {
		const { configPath } = JSON.parse(readFileSync(redirect, "utf8"));
		const built = resolve(dirname(redirect), configPath);
		if (existsSync(built)) return String(JSON.parse(readFileSync(built, "utf8")).name ?? "");
	}
	for (const file of config ? [config] : ["wrangler.jsonc", "wrangler.json", "wrangler.toml"]) {
		const path = join(cwd, file);
		if (!existsSync(path)) continue;
		const match = readFileSync(path, "utf8").match(/^\s*"?name"?\s*[:=]\s*"([^"]+)"/m);
		if (match) return match[1];
	}
	return "";
}

function spawnCapture(command, args, env = process.env) {
	return new Promise((done) => {
		const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
		let output = "";
		child.stdout.on("data", (c) => {
			output += c;
			process.stdout.write(c);
		});
		child.stderr.on("data", (c) => {
			output += c;
			process.stderr.write(c);
		});
		child.on("error", (e) => done({ code: 1, output: `${output}${e.message}\n` }));
		child.on("close", (code) => done({ code: code ?? 1, output }));
	});
}

async function main() {
	const workers = parseWorkers(process.env.CD_SMOKE_URL, process.env.CD_SMOKE_PATHS);
	const secrets = parseSecrets(process.env.CD_DEPLOY_SECRETS);
	delete process.env.CD_DEPLOY_SECRETS; // wrangler never sees it
	// GitHub masks the JSON as a whole, not the values in it.
	for (const line of Object.values(secrets).flatMap((value) => value.split(/\r?\n/))) {
		if (line) console.log(`::add-mask::${line.replaceAll("%", "%25")}`);
	}
	const { ok, skipped } = await deployInOrder(workers, (worker) => deployWorker(worker, secrets));
	for (const { config } of skipped) console.log(`::notice::Dark deploy: ${config} was not deployed`);
	if (!ok) process.exitCode = 1;
}

/** @param {{ config: string, origin: string, paths: string[] }} worker @param {Record<string, string>} secrets */
async function deployWorker({ config, origin, paths }, secrets) {
	const env = process.env;
	const configArgs = config ? ["--config", config] : [];
	const wranglerBin = join(process.cwd(), "node_modules/.bin/wrangler");
	const envArgs = env.CD_WRANGLER_ENV ? ["--env", env.CD_WRANGLER_ENV] : [];
	const pkg = JSON.parse(readFileSync("package.json", "utf8"));
	const out = (line) => env.GITHUB_STEP_SUMMARY && appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
	const deps = {
		wrangler: (args) => spawnCapture(wranglerBin, [...args, ...configArgs, ...envArgs]),
		workerName: (uploadOutput) => {
			const name = parseUploaded(uploadOutput).name || configWorkerName(process.cwd(), config);
			if (!name) throw new Error("could not tell the Worker's name from wrangler's output or config");
			return name;
		},
		waitForOverride: ({ override, versionId }) =>
			waitForOverride({ origin, path: paths[0], override, versionId }, { fetchImpl: fetch, sleep, now: Date.now }),
		smoke: async ({ override, versionId }) => {
			const results = await smokePaths({ origin, paths, override, versionId }, { fetchImpl: fetch, sleep, now: Date.now });
			out(`### Smoke through the override: ${origin}`);
			for (const r of results) {
				console.log(`${r.ok ? "  ok  " : "  FAIL"} GET ${r.path}: ${r.detail}`);
				out(`- ${r.ok ? "✅" : "❌"} GET \`${r.path}\`: ${r.detail}`);
			}
			if (!results.every((r) => r.ok)) return { ok: false };
			if (!pkg.scripts?.["smoke:deploy"]) return { ok: true };
			console.log("::group::smoke:deploy");
			const custom = await spawnCapture(env.PM || "npm", ["run", "smoke:deploy"], {
				...env,
				...secrets,
				SMOKE_URL: origin,
				SMOKE_VERSION_OVERRIDE: override,
				SMOKE_VERSION_ID: versionId,
			});
			console.log("::endgroup::");
			out(`- ${custom.code === 0 ? "✅" : "❌"} \`smoke:deploy\``);
			return { ok: custom.code === 0 };
		},
		superseded: async () => {
			const { DEPLOY_REF: ref, DEPLOY_SHA: sha, GH_TOKEN: token, GITHUB_REPOSITORY: repo } = env;
			if (!ref || !sha || !token || !repo || env.GITHUB_REF_TYPE === "tag") return false;
			const api = env.GITHUB_API_URL || "https://api.github.com";
			const response = await fetch(`${api}/repos/${repo}/git/ref/heads/${encodeURIComponent(ref)}`, {
				headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
			}).catch(() => null);
			if (!response?.ok) return false;
			const tip = (await response.json())?.object?.sha ?? "";
			return Boolean(tip) && tip !== sha;
		},
		watch: async () => {
			const { CLOUDFLARE_ZONE_ID: zoneId, CLOUDFLARE_API_TOKEN: token } = env;
			if (!zoneId) {
				console.log("::warning::Post-deploy watch is off: set the repository variable CLOUDFLARE_ZONE_ID (README, Dark deploy).");
				return { verdict: "skipped", reason: "watch off: no CLOUDFLARE_ZONE_ID" };
			}
			const fetchStats = cloudflareStats({ token, zoneId, host: new URL(origin).hostname });
			const watched = await watch({ promotedAt: new Date() }, { fetchStats, sleep, now: () => new Date(), log: console.log });
			console.log(`watch: ${watched.verdict}, ${watched.reason}`);
			return watched;
		},
		sleep,
		log: console.log,
	};
	const result = await darkDeploy(deps);
	out(summary(result, config));
	const level = result.ok ? "notice" : "error";
	console.log(`::${level}::Dark deploy${config && ` of ${config}`} ${result.action}: ${result.reason ?? result.versionId}`);
	if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `version-id=${result.versionId}\naction=${result.action}\n`);
	return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.log(`::error::Dark deploy: ${message(error)}`);
		process.exitCode = 1;
	});
}
