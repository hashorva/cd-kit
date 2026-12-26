// Tests for flags.mjs, flagship.mjs and flag-rules.mjs: the rules, and whole stories against a fake GitHub and a
// fake Flagship that evaluates the rules it is given. What a story asks is who sees the feature.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { live } from "../panel/live.mjs";
import { ACTIONS, Refused, SHARES, stageOf, untouched, verdictOf } from "./flag-rules.mjs";
import { flagship, readFlag, rulesFor } from "./flagship.mjs";
import { closes, parseRegistry, problems, readFlagLine } from "./flags.mjs";

const SCRIPT = fileURLToPath(new URL("./flags.mjs", import.meta.url));
const TODAY = "2026-03-20";
const FLAG = { what: "The checkout in one step", issue: 12, try: "https://shop.example/checkout", shows: "Pay in one step" };
const REGISTRY = JSON.stringify({ checkout: FLAG });

// --- what people write ----------------------------------------------------------------

test("flags.json: a good one, and every mistake by name", () => {
	assert.deepEqual(parseRegistry(REGISTRY), { flags: { checkout: FLAG }, errors: [] });
	assert.match(parseRegistry("{").errors[0], /not valid JSON/);
	assert.match(parseRegistry("[]").errors[0], /must be an object/);
	const wrong = (flag, name = "a") => parseRegistry(JSON.stringify({ [name]: flag })).errors.join("\n");
	assert.match(wrong(FLAG, "a b"), /its name/);
	assert.match(wrong({ ...FLAG, what: " " }), /"what"/);
	assert.match(wrong({ ...FLAG, issue: "12" }), /"issue"/);
	assert.match(wrong({ ...FLAG, try: "/checkout" }), /"try"/);
	assert.match(wrong({ ...FLAG, try: "javascript:alert(1)" }), /"try"/);
	for (const shows of ["abc", "  a  ", 7, ["Pay"]]) assert.match(wrong({ ...FLAG, shows }), /"shows"/);
	for (const files of ["/a/", ["a/"], ["//evil.example/"], [7]]) assert.match(wrong({ ...FLAG, files }), /"files"/);
	const { flags } = parseRegistry(JSON.stringify({ a: { ...FLAG, shows: " Pay in one step ", files: ["/en/v2/"], more: 1 } }));
	assert.deepEqual(flags.a, { ...FLAG, files: ["/en/v2/"] });
	assert.deepEqual(parseRegistry(JSON.stringify({ a: { ...FLAG, shows: undefined } })).errors, [], "a flag from before is still read");
	assert.match(wrong(null), /"what"[\s\S]*"issue"[\s\S]*"try"/);
	assert.match(parseRegistry(JSON.stringify({ a: FLAG, b: FLAG })).errors[0], /flag b: it shares issue #12 with a/);
});

test("the Flag line: names, none with a reason, and not the template's comment", () => {
	const names = (body) => readFlagLine(body).names;
	assert.deepEqual(names("Closes #1\n\nFlag: checkout"), ["checkout"]);
	assert.deepEqual(names("- **Flag:** `checkout`, `search`\r\nmore"), ["checkout", "search"]);
	assert.deepEqual(names("Flag: none-such"), ["none-such"]);
	assert.deepEqual(readFlagLine("flag: none, a typo in the footer"), { names: [], none: true, reason: "a typo in the footer" });
	assert.deepEqual(readFlagLine("Flag: none (docs only)"), { names: [], none: true, reason: "docs only" });
	assert.equal(readFlagLine("Flag: none").reason, "");
	assert.deepEqual(names("<!-- Flag: <name> -->\nnothing"), []);
	assert.deepEqual(names("Flag:\nnext line"), []);
	assert.deepEqual(names("I set the feature flag: checkout here"), []);
	assert.deepEqual(names(null), []);
});

test("the issues a description closes", () => {
	assert.deepEqual(closes("Closes #12, fixes #3. Resolved: #4 and Part of #5 <!-- closes #6 -->"), [12, 3, 4]);
});

// --- the rules ------------------------------------------------------------------------

const AT = `${TODAY}T09:00:00Z`;
const state = (change = {}) => ({ ...untouched("checkout"), ...change });
const OK = { verdict: "ok", verdict_at: AT };
const edit = (action, from, more = {}) => ACTIONS[action]({ id: "me", by: "zoe@example.com", at: AT, ...more }).edit(state(from));

test("more users get only what somebody tried in the version that is live", () => {
	for (const users of SHARES) {
		assert.throws(() => edit("release", {}, { users }), Refused);
		assert.throws(() => edit("release", { meta: { ...OK, verdict: "broken" } }, { users }), Refused);
		assert.throws(() => edit("release", { meta: OK }, { users, changed: `${TODAY}T09:00:01Z` }), /Nobody has said yet that the version in production works/, "a pull request was merged since");
		assert.deepEqual(edit("release", { meta: OK }, { users, changed: AT }), { users, meta: { ...OK, by: "zoe@example.com", decided_at: AT, live_since: users === 100 ? AT : "" } });
	}
	assert.equal(edit("release", { users: 50, meta: {} }, { users: 10 }).users, 10, "fewer users need no test");
	assert.throws(() => edit("release", { users: 10, meta: {} }, { users: 25 }), Refused);
});

test("a release does not go over what somebody else decided at the same moment", () => {
	const again = (second) => {
		const action = ACTIONS.release({ by: "zoe", at: AT, users: 100 });
		action.edit(state({ meta: OK, users: 10 }));
		return () => action.edit(state({ meta: OK, users: 10, ...second }));
	};
	assert.throws(again({ users: 0 }), /Somebody else changed it/);
	assert.throws(again({ meta: { ...OK, decided_at: `${TODAY}T09:00:05Z` } }), /Somebody else changed it/, "taken away and back at the same share");
	assert.equal(again({ testers: ["max"] })().users, 100, "a tester who comes in between changes nothing about it");
});

test("switching off always works, whatever happened to the flag", () => {
	for (const from of [{ users: 100, meta: OK }, { users: 25 }, { users: null }, { users: null, disabled: true }, {}]) {
		for (const action of ["hide", "broken"]) {
			const { users, meta } = edit(action, { ...from, testers: ["max"] }, { note: " it crashes " });
			assert.deepEqual([users, meta.live_since, meta.by], [0, "", "zoe@example.com"], `${action} ${JSON.stringify(from)}`);
			if (action === "broken") assert.deepEqual([meta.verdict, meta.note], ["broken", "it crashes"]);
		}
	}
	assert.equal(edit("hide", { testers: ["max"] }).testers, undefined, "who tests it keeps it");
	assert.equal(edit("broken", {}, { note: "x".repeat(900) }).meta.note.length, 500);
});

test("a flag that was changed by hand, or switched off in the dashboard, is not opened here", () => {
	for (const action of ["on", "off", "ok", "release"]) {
		assert.throws(() => edit(action, { users: null, meta: OK }, { users: 10 }), /changed in the Cloudflare dashboard/);
		assert.throws(() => edit(action, { disabled: true, meta: OK }, { users: 10 }), /switched off in the Cloudflare dashboard/);
	}
});

test("on for me and off again, beside others, and never for more browsers than fit", () => {
	assert.deepEqual(edit("on", { testers: ["max"] }), { testers: ["max", "me"] });
	assert.deepEqual(edit("on", { testers: ["me", "max"] }), { testers: ["max", "me"] }, "once, and the newest");
	assert.deepEqual(edit("off", { testers: ["me", "max"] }), { testers: ["max"] });
	const many = edit("on", { testers: Array.from({ length: 200 }, (_, i) => `t${i}`) }).testers;
	assert.deepEqual([many.length, many[0], many.at(-1)], [200, "t1", "me"]);
});

test("each action knows whether it is still so", () => {
	const later = `${TODAY}T10:00:00Z`;
	const held = (action, now, more) => ACTIONS[action]({ id: "me", by: "zoe", at: AT, ...more }).holds(state(now));
	assert.deepEqual([held("on", { testers: ["me"] }), held("on", {}), held("off", {}), held("off", { testers: ["me"] })], [true, false, true, false]);
	assert.deepEqual([held("release", { users: 10 }, { users: 10 }), held("release", { users: 0 }, { users: 10 }), held("hide", {}), held("hide", { users: 10 })], [true, false, true, false]);
	assert.deepEqual([held("ok", { meta: OK }), held("ok", {}), held("ok", { meta: { verdict: "broken", verdict_at: later } })], [true, false, true], "a newer verdict stands");
	assert.deepEqual([held("broken", { meta: { verdict_at: AT } }), held("broken", { users: 5, meta: { verdict_at: AT } }), held("broken", { meta: OK })], [true, false, true]);
});

test("stages, and a verdict that ends with the next version", () => {
	const at = (change, more = {}) => stageOf(state(change), more.today ?? TODAY, more.changed);
	assert.equal(at({}), "test");
	assert.equal(at({ meta: OK }), "ok");
	assert.equal(at({ meta: OK }, { changed: `${TODAY}T09:30:00Z` }), "test");
	assert.equal(at({ meta: { ...OK, verdict: "broken" } }), "broken");
	assert.equal(at({ meta: { ...OK, verdict: "broken" } }, { changed: `${TODAY}T09:30:00Z` }), "test", "the fix is there to be tried");
	assert.equal(at({ users: 10, meta: OK }), "releasing");
	assert.equal(at({ users: 10, meta: OK }, { changed: `${TODAY}T09:30:00Z` }), "test");
	assert.equal(at({ users: 100, meta: { live_since: "2026-03-07T09:00:00Z" } }), "live");
	assert.equal(at({ users: 100, meta: { live_since: "2026-03-06T00:00:00Z" } }), "remove");
	assert.equal(at({ users: 100, changed: "2026-03-01T00:00:00Z" }), "remove", "released in the dashboard");
	assert.equal(at({ users: null }), null);
	assert.equal(at({ disabled: true, users: 100 }), "broken");
	assert.equal(verdictOf({ meta: { verdict: "test" } }), "", "an older cd-kit wrote this one");
});

test("a flag's rules read back as they were written, and foreign ones as unknown", () => {
	const stored = (rules, more) => ({ key: "a", enabled: true, default_variation: "off", variations: { on: true, off: false }, rules, ...more });
	for (const testers of [[], ["zoe"], ["zoe", "max"]]) {
		for (const users of [0, 1, 50, 100]) {
			const back = readFlag(stored(rulesFor({ testers, users })));
			assert.deepEqual([back.testers, back.users], [testers, users]);
		}
	}
	const [mine, open] = rulesFor({ testers: ["zoe"], users: 10 });
	const country = { priority: 3, conditions: [{ attribute: "country", operator: "equals", value: "IT" }], serve_variation: "on" };
	const unknown = (rules, more) => assert.equal(readFlag(stored(rules, more)).users, null);
	unknown([mine, open, country]);
	unknown([mine, { ...country, priority: 2 }]);
	unknown([{ ...open, serve_variation: "off" }]);
	unknown([mine, open], { default_variation: "on" });
	unknown([{ ...mine, rollout: { percentage: 50 } }, open]);
	unknown([{ ...mine, conditions: [{ attribute: "tester", operator: "equals", value: true }] }, open]);
	unknown([{ ...mine, conditions: [...mine.conditions, ...country.conditions] }, open]);
	unknown([], { variations: { on: false, off: true } });
	assert.equal(readFlag(stored([mine, { ...open, rollout: undefined }])).users, 100, "a rollout removed in the dashboard");
	const finished = readFlag(stored([], { default_variation: "on", enabled: false }));
	assert.deepEqual([finished.users, finished.disabled], [100, false], "on by default: everyone, whatever the switch says");
	assert.equal(readFlag(stored([open, mine])).users, 10, "the order is the priority, not the position");
	assert.equal(readFlag(stored([], { enabled: false })).disabled, true);
});

test("the check of a pull request", () => {
	const found = (body, { flags = { checkout: FLAG }, before = {}, issue = "open", used = true, direct, type = "User" } = {}) =>
		problems({ pr: { body, user: { type } }, registry: { flags, errors: [] }, before, issues: new Map(issue ? [[12, issue]] : []), used: () => used, direct }).join("\n");
	assert.equal(found("Part of #12\nFlag: checkout"), "");
	assert.equal(found("Flag: none, a fix for a crash"), "");
	assert.match(found("no line"), /needs a line "Flag: <name>"/);
	assert.match(found("Flag: none"), /say why/);
	assert.match(found("Flag: serach"), /no such flag/);
	assert.match(found("Closes #12\nFlag: checkout"), /would close #12.*Part of #12/);
	assert.match(found("Flag: checkout", { issue: "closed" }), /#12 is closed/);
	assert.match(found("Flag: checkout", { issue: null }), /#12 does not exist/);
	assert.match(found("Flag: checkout", { used: false }), /no code reads it/);
	assert.match(found("Flag: checkout", { flags: { checkout: { ...FLAG, shows: undefined } } }), /flag checkout: flags\.json needs "shows"/);
	assert.equal(found("Closes #12\nFlag: checkout", { flags: {}, before: { checkout: FLAG } }), "", "the pull request that removes the flag");
	assert.match(found("Flag: checkout", { direct: ["src/index.ts"] }), /^src\/index\.ts asks Flagship itself\. Use withFeatures of cd-kit\/features\.ts/);
	assert.match(found("Bump x", { type: "Bot", direct: ["a.ts"] }), /asks Flagship itself/, "a bot changes code too");
	assert.equal(found("Bump x from 1 to 2", { type: "Bot" }), "", "bots write no Flag line");
	assert.match(found("Bump x", { type: "Bot", issue: "closed" }), /is closed/);
});

// --- stories --------------------------------------------------------------------------

const servers = [];
after(() => servers.forEach((s) => s.close()));

/** Flagship's evaluation: https://developers.cloudflare.com/flagship/targeting/ */
function evaluate(flag, context) {
	if (!flag) return false;
	const matches = ({ attribute, operator, value }) => {
		if (!(attribute in context)) return false;
		assert.equal(operator, "in");
		return value.includes(context[attribute]);
	};
	if (flag.enabled) {
		for (const rule of flag.rules.toSorted((a, b) => a.priority - b.priority)) {
			if (!rule.conditions.every(matches)) continue;
			if (rule.rollout && context.bucket >= rule.rollout.percentage) continue;
			return flag.variations[rule.serve_variation];
		}
	}
	return flag.variations[flag.default_variation];
}

/** A repository with one feature, its issue, and an empty Flagship app. */
async function world({ registry = REGISTRY } = {}) {
	const w = { flags: {}, calls: [], broken: null, changes: [], issue: {}, timeline: [], usage: null, planned: [], clock: Date.parse(AT), before: null };
	/** The time of the next change. */
	const tick = () => new Date((w.clock += 1000)).toISOString();
	const keep = (event, flag) => {
		// Flagship writes `case_sensitive` into every condition that has none.
		const rules = flag.rules.map((rule) => ({ ...rule, conditions: rule.conditions.map((c) => ({ case_sensitive: true, ...c })) }));
		w.flags[flag.key] = { ...flag, rules, updated_at: tick(), updated_by: "unknown" };
		w.changes.unshift({ flag_key: flag.key, event, after: structuredClone(w.flags[flag.key]) });
		return { result: w.flags[flag.key] };
	};
	const dir = mkdtempSync(join(tmpdir(), "flags-"));
	w.registry = (text) => writeFileSync(join(dir, "flags.json"), text);
	w.registry(registry);
	const routes = [
		["GET", /^\/cf\/flags\/([^/]+)$/, ([key]) => (w.flags[key] ? { result: w.flags[key] } : 404)],
		["GET", /^\/cf\/flags$/, () => ({ result: Object.values(w.flags), result_info: { count: 1, cursor: null } })],
		["POST", /^\/cf\/flags$/, (_, body) => (w.flags[body.key] ? 409 : keep("create", body))],
		["PUT", /^\/cf\/flags\/([^/]+)$/, (_, body) => keep("update", body)],
		["GET", /^\/cf\/flags\/([^/]+)\/changelog$/, ([key]) => (w.flags[key] ? { result: w.changes.filter((c) => c.flag_key === key) } : 404)],
		["POST", /^\/cf\/graphql$/, (_, { variables }) => ((w.asked = variables), w.usage ? { data: { viewer: { accounts: [{ flagshipFlagEvaluationsAdaptiveGroups: w.usage }] } }, errors: null } : { data: null, errors: [{ message: "not authorized for that account" }] })],
		["GET", /^\/repos\/o\/r\/issues$/, () => w.planned],
		["GET", /^\/repos\/o\/r\/issues\/(\d+)$/, ([issue]) => ({ number: Number(issue), title: "The checkout", state: "open", html_url: `https://github.com/o/r/issues/${issue}`, labels: [{ name: "shop", color: "aabbcc" }], assignees: [], milestone: null, ...w.issue })],
		["GET", /^\/repos\/o\/r\/issues\/\d+\/timeline$/, () => w.timeline],
	];
	const server = createServer(async (req, res) => {
		let text = "";
		for await (const chunk of req) text += chunk;
		const { pathname } = new URL(req.url, "http://x");
		w.calls.push(`${req.method} ${pathname}`);
		const reply = (status, data) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
		if (w.broken?.(req.method, pathname)) return reply(403, { errors: [{ message: "denied" }] });
		const path = pathname.replace("/cf/accounts/acc/flagship/apps/app", "/cf");
		for (const [method, pattern, handle] of routes) {
			const match = req.method === method && pattern.exec(path);
			if (!match) continue;
			await w.before?.(method);
			const data = handle(match.slice(1), text ? JSON.parse(text) : undefined);
			return typeof data === "number" ? reply(data, { errors: [] }) : reply(200, data);
		}
		return reply(500, { message: `no route for ${req.method} ${path}` });
	}).listen(0, "127.0.0.1");
	servers.push(server);
	await new Promise((resolve) => server.once("listening", resolve));
	const url = `http://127.0.0.1:${server.address().port}`;
	w.run = (env = {}) => new Promise((resolve) => {
		const child = spawn(process.execPath, [SCRIPT, "run"], { env: {
			PATH: process.env.PATH, GITHUB_API_URL: url, GITHUB_REPOSITORY: "o/r", GH_TOKEN: "t", REPO_DIR: dir,
			CLOUDFLARE_API_URL: `${url}/cf`, CLOUDFLARE_ACCOUNT_ID: "acc", FLAGS_APP: "app", FLAGS_TOKEN: "f", ...env,
		} });
		let out = "";
		child.stdout.on("data", (d) => (out += d));
		child.stderr.on("data", (d) => (out += d));
		child.on("close", (code) => resolve({ code, out }));
	});
	w.engine = flagship({ CLOUDFLARE_API_URL: `${url}/cf`, CLOUDFLARE_ACCOUNT_ID: "acc", FLAGS_APP: "app", FLAGS_TOKEN: "read" }, { attempts: 2, delayMs: 1, timeoutMs: 2000 });
	/** What the page does when `by` clicks. */
	w.click = (action, more = {}) => w.engine.change("checkout", ACTIONS[action]({ id: "zoe", by: "zoe@example.com", at: new Date(w.clock).toISOString(), ...more }), FLAG, { settleMs: more.settleMs ?? 1 });
	/** Somebody changes it in the dashboard. */
	w.dashboard = (change) => keep("update", { ...structuredClone(w.flags.checkout), ...change });
	/** Who sees it: which testers, and how many of 100 users. */
	w.sees = () => ({
		testers: ["zoe", "max"].filter((tester) => evaluate(w.flags.checkout, { tester, targetingKey: tester, bucket: 99.5 })),
		users: Array.from({ length: 100 }, (_, i) => evaluate(w.flags.checkout, { tester: "", targetingKey: `v${i}`, bucket: i })).filter(Boolean).length,
	});
	return w;
}

test("from nothing to everyone: on for me, it works, 10%, everyone, off", async () => {
	const w = await world();
	assert.deepEqual(w.sees(), { testers: [], users: 0 }, "a flag that does not exist is off");
	await assert.rejects(w.click("release", { users: 10 }), Refused);
	assert.deepEqual(w.flags, {}, "a refusal makes nothing");

	await w.click("on");
	assert.deepEqual(w.sees(), { testers: ["zoe"], users: 0 });
	const { key, description, enabled, variations, default_variation, metadata } = w.flags.checkout;
	assert.deepEqual({ key, description, enabled, variations, default_variation, metadata }, { key: "checkout", description: FLAG.what, enabled: true, variations: { on: true, off: false }, default_variation: "off", metadata: { issue: "12" } });
	await w.click("ok");
	await w.click("release", { users: 10 });
	assert.deepEqual(w.sees(), { testers: ["zoe"], users: 10 });
	await w.click("on", { id: "max" });
	await w.click("release", { users: 100 });
	assert.deepEqual(w.sees(), { testers: ["zoe", "max"], users: 100 });
	assert.equal(w.flags.checkout.metadata.by, "zoe@example.com");
	await w.click("broken", { note: "it crashes" });
	assert.deepEqual(w.sees(), { testers: ["zoe", "max"], users: 0 }, "who tests it can try the fix");
	await assert.rejects(w.click("release", { users: 10 }), Refused);
	await w.click("off");
	assert.deepEqual(w.sees(), { testers: ["max"], users: 0 });

	const { states, whole } = await w.engine.history("checkout");
	assert.deepEqual([states.map((s) => s.users), whole], [[0, 0, 10, 10, 100, 0, 0], true]);
	assert.deepEqual(await w.engine.history("other"), { states: [], whole: true });
});

test("clicks at the same moment: each one is kept, and off wins over a release", async () => {
	const w = await world();
	await w.click("ok");
	const people = ["zoe", "max", "ann", "bob"];
	// Everybody reads before anybody writes, so that the first writes undo each other.
	let reading = 0;
	let go;
	const all = new Promise((resolve) => (go = resolve));
	w.before = (method) => {
		if (method !== "GET" || reading >= people.length) return null;
		if (++reading === people.length) go();
		return all;
	};
	await Promise.all(people.map((id, i) => w.click("on", { id, settleMs: 40 + 15 * i })));
	assert.deepEqual(w.flags.checkout.rules[0].conditions[0].value.toSorted(), people.toSorted());
});

test("a release at the same moment as an off: off wins, whichever comes first", async () => {
	for (const from of [0, 10]) {
		for (const [name, off] of [["hide", "hide"], ["broken", "broken"], ["the dashboard", null]]) {
			for (const releaseMs of [20, 60]) {
				const w = await world();
				await w.click("ok");
				if (from) await w.click("release", { users: from });
				const at = new Date(w.clock + 60_000).toISOString();
				const release = w.click("release", { users: 100, settleMs: releaseMs }).catch((error) => assert.ok(error instanceof Refused, error));
				await new Promise((resolve) => setTimeout(resolve, releaseMs === 20 ? 0 : 15));
				if (off) await Promise.all([release, w.click(off, { at, settleMs: 100 })]);
				else {
					while (w.flags.checkout.rules.at(-1)?.rollout?.percentage !== 100) await new Promise((resolve) => setTimeout(resolve, 1));
					w.dashboard({ rules: [] });
					await release;
				}
				assert.equal(w.sees().users, 0, `${name}, from ${from}%, ${releaseMs} ms`);
			}
		}
	}
});

test("a tester's click at the same moment does not stop a release", async () => {
	const w = await world();
	await w.click("ok");
	const before = structuredClone(w.flags.checkout);
	const release = w.click("release", { users: 50, settleMs: 40 });
	while (w.changes.length < 2) await new Promise((resolve) => setTimeout(resolve, 1));
	w.dashboard({ rules: rulesFor({ testers: ["max"], users: 0 }), metadata: before.metadata }); // max read it before the release
	await release;
	assert.deepEqual(w.sees(), { testers: ["max"], users: 50 });
});

test("two first clicks make one flag with both testers", async () => {
	const w = await world();
	await Promise.all([w.click("on", { settleMs: 30 }), w.click("on", { id: "max", settleMs: 50 })]);
	assert.deepEqual(w.sees().testers, ["zoe", "max"]);
	assert.equal(w.changes.filter((c) => c.event === "create").length, 1);
});

test("a change that does not stay is an error, not a success", async () => {
	const w = await world();
	await w.click("ok");
	await w.click("release", { users: 100 });
	const stuck = w.flags.checkout;
	Object.defineProperty(w.flags, "checkout", { get: () => stuck, set: () => {} });
	await assert.rejects(w.click("hide"), /other changes came in between each time/);
	w.broken = (method) => method === "PUT";
	await assert.rejects(w.click("hide"), /Flagship PUT \/checkout: HTTP 403, denied \(the token needs Flagship App Read and Write\)/);
});

test("switched off in the dashboard: nothing here opens it, and off keeps the switch", async () => {
	const w = await world();
	await w.click("ok");
	await w.click("release", { users: 100 });
	w.dashboard({ enabled: false });
	await assert.rejects(w.click("on"), Refused);
	await w.click("hide");
	assert.deepEqual([w.flags.checkout.enabled, w.sees().users], [false, 0]);
	w.dashboard({ enabled: true, rules: [{ priority: 1, conditions: [{ attribute: "country", operator: "in", value: ["IT"] }], serve_variation: "on" }] });
	await assert.rejects(w.click("release", { users: 10 }), /rules were changed/);
	await w.click("hide");
	assert.deepEqual(w.flags.checkout.rules, [], "off puts the rules back");
});

const saved = () => join(mkdtempSync(join(tmpdir(), "features-")), "features.json");

test("the run changes no flag, and saves what GitHub knows; the page asks Flagship for the rest", async () => {
	const w = await world({ registry: JSON.stringify({ ...JSON.parse(REGISTRY), search: { what: "Another feature", issue: 13, try: "https://example.com/b" } }) });
	await w.click("on");
	const file = saved();
	const run = async () => {
		const { code, out } = await w.run({ FEATURES: file });
		assert.equal(code, 0, out);
		return JSON.parse(readFileSync(file, "utf8"));
	};
	w.timeline = [{ event: "cross-referenced", source: { issue: { number: 7, title: "One step", state: "closed", html_url: "https://github.com/o/r/pull/7", body: "Flag: checkout", pull_request: { merged_at: `${TODAY}T08:00:00Z` } } } }];
	w.calls = [];
	const first = await run();
	assert.deepEqual(w.calls.filter((c) => !c.startsWith("GET ")), [], "it only reads");
	assert.deepEqual([first.repository, first.missing], ["o/r", []]);
	const [checkout, other] = first.features;
	assert.deepEqual([other.name, other.title, other.changed, other.events], ["search", "The checkout", undefined, []], "nobody has touched its flag");
	const { labels, prs, events, shares, people, steps, blockedBy, blocks, mentions, ...rest } = checkout;
	assert.deepEqual(rest, { name: "checkout", ...FLAG, changed: w.flags.checkout.updated_at, title: "The checkout", closed: false, milestone: null, epic: null }, "and nothing about who has it");
	assert.deepEqual([labels, people, steps, blockedBy, blocks, mentions], [[{ name: "shop", color: "aabbcc" }], [], [], [], [], []]);
	assert.deepEqual(prs, [{ number: 7, title: "One step", url: "https://github.com/o/r/pull/7", state: "merged", at: `${TODAY}T08:00:00Z`, flagged: true }]);
	assert.deepEqual([events.map((e) => e.kind), shares.map((s) => s.users)], [["created"], [0]]);

	w.usage = [
		{ count: 4, dimensions: { date: TODAY, flagKey: "checkout", variant: "on" } },
		{ count: 90, dimensions: { date: "2026-03-19", flagKey: "checkout", variant: "off" } },
		{ count: 96, dimensions: { date: TODAY, flagKey: "checkout", variant: "off" } },
		{ count: 1, dimensions: { date: TODAY, flagKey: "checkout", variant: "" } },
		{ count: 5, dimensions: { date: TODAY, flagKey: "gone", variant: "off" } },
	];
	const open = (data) => ((w.calls = []), live(data, w.engine, {}, { now: Date.parse(`${TODAY}T12:00:00Z`) }));
	const page = await open(first);
	assert.deepEqual([page.today, page.from, page.missing, page.down], [TODAY, "2026-02-19", [], ""]);
	assert.deepEqual([w.asked.account, w.asked.app, w.asked.from], ["acc", "app", "2026-02-19T00:00:00Z"]);
	assert.deepEqual(page.features[0].usage, [{ date: "2026-03-19", on: 0, off: 90, failed: 0 }, { date: TODAY, on: 4, off: 96, failed: 1 }]);
	for (const [feature, testers] of [[page.features[0], ["zoe"]], [page.features[1], []]]) {
		assert.deepEqual([feature.users, feature.disabled, feature.testers, feature.stage, feature.failed], [0, false, testers, "test", undefined], feature.name);
	}
	assert.deepEqual(w.calls.sort(), ["GET /cf/accounts/acc/flagship/apps/app/flags", "POST /cf/graphql"], "no history is read again that the run has");

	// People click, somebody changes it in the dashboard, and no run happens.
	await w.click("ok");
	await w.click("release", { users: 10 });
	w.dashboard({ rules: rulesFor({ testers: [], users: 25 }) });
	await w.click("broken", { note: "it crashes" });
	const last = (await open(first)).features[0];
	assert.deepEqual([last.stage, last.users, last.note, last.by], ["broken", 0, "it crashes", "zoe@example.com"]);
	assert.deepEqual(last.events.map((e) => [e.kind, e.users ?? e.note, e.by]), [["created", undefined, undefined], ["ok", undefined, "zoe@example.com"], ["release", 10, "zoe@example.com"], ["release", 25, undefined], ["broken", "it crashes", "zoe@example.com"]]);
	assert.deepEqual(last.shares.map((s) => [s.users, s.broken]), [[0, false], [10, false], [25, false], [0, true]]);
	assert.deepEqual((await open(await run())).features[0].events, last.events, "the next run saves the same");

	// The fix is merged, and after its run the feature waits for somebody to try it.
	w.timeline.push({ event: "cross-referenced", source: { issue: { number: 8, title: "Fix", state: "closed", html_url: "https://github.com/o/r/pull/8", body: "Flag: checkout", pull_request: { merged_at: `${TODAY}T11:00:00Z` } } } });
	assert.equal((await open(await run())).features[0].stage, "test");
});

test("context that cannot be read is named on the page, and stops no run", async () => {
	const w = await world();
	await w.click("on");
	const file = saved();
	w.broken = (_, path) => /timeline|changelog/.test(path);
	const { code, out } = await w.run({ FEATURES: file });
	assert.equal(code, 0, out);
	const data = JSON.parse(readFileSync(file, "utf8"));
	assert.deepEqual(data.missing.map((m) => m.part).sort(), ["History of the flags", "Issues and pull requests"]);
	assert.match(out, /::warning title=Features page::History of the flags: /);
	assert.deepEqual([data.features[0].events, data.features[0].prs], [[], undefined]);
	const { missing, features: [checkout] } = await live(data, w.engine, {}, { now: Date.parse(`${TODAY}T12:00:00Z`) });
	assert.match(missing.find((m) => m.part.startsWith("How often")).why, /not authorized.*needs Account Analytics Read/);
	assert.deepEqual([checkout.stage, checkout.usage], ["test", undefined]);
	assert.equal(w.calls.filter((c) => c.endsWith("/graphql")).length, 1, "a refusal is not asked again");
});

test("Flagship silent: the run is red, and the page still gets GitHub's side", async () => {
	const w = await world();
	const file = saved();
	w.broken = (_, path) => path.startsWith("/cf/");
	const { code, out } = await w.run({ FEATURES: file, LOOK: "1" });
	assert.equal(code, 1);
	assert.match(out, /::error title=Feature flags::Flagship GET \?limit=100: HTTP 403, denied/);
	assert.equal(JSON.parse(readFileSync(file, "utf8")).features[0].title, "The checkout");
});

test("without a features page, none of its context is read", async () => {
	const w = await world();
	assert.equal((await w.run()).code, 0);
	assert.deepEqual(w.calls, ["GET /cf/accounts/acc/flagship/apps/app/flags"]);
});

const shop = async (answer) => {
	const server = createServer(answer).listen(0, "127.0.0.1");
	servers.push(server);
	await new Promise((resolve) => server.once("listening", resolve));
	return `http://127.0.0.1:${server.address().port}`;
};

test("a hidden feature that strangers get makes the run red, until it is closed or everyone may have it", async () => {
	let hole = "";
	const base = await shop((req, res) => res.writeHead(200).end(req.url === hole ? "<h1>Pay in one step</h1>" : "<h1>Checkout</h1>"));
	const w = await world({ registry: JSON.stringify({ checkout: { ...FLAG, try: `${base}/en/checkout/` } }) });
	const file = saved();
	const run = async () => ({ ...(await w.run({ LOOK: "1", FEATURES: file })), seen: JSON.parse(readFileSync(file, "utf8")).features[0].seen });

	const first = await run();
	assert.deepEqual([first.code, first.seen.open, first.seen.expect], [0, [], "hidden"], first.out);
	hole = "/en//checkout/";
	const leak = await run();
	assert.equal(leak.code, 1);
	assert.match(leak.out, /::error title=Feature flags::flag checkout: it is off for users, but everyone gets it at http:\/\/127\.0\.0\.1:\d+\/en\/\/checkout\//);
	assert.deepEqual(leak.seen.open, [`${base}/en//checkout/`], "the page shows it too");
	await w.click("ok");
	await w.click("release", { users: 100 });
	const released = await run();
	assert.deepEqual([released.code, released.seen.expect, released.seen.shown], [0, "shown", false]);
	assert.match(released.out, /::warning title=Feature flags::flag checkout: everyone has it, but \S+ does not show "Pay in one step"/);
	await w.click("hide");
	hole = "";
	assert.deepEqual([(await run()).code, w.flags.checkout.rules], [0, []]);
});

test("a page that something behind withFeatures lets a browser keep makes the run red", async () => {
	const base = await shop((_, res) => res.writeHead(200, { "cdn-cache-control": "no-store", "cache-control": "public, max-age=14400" }).end("<h1>Checkout</h1>"));
	const w = await world({ registry: JSON.stringify({ checkout: { ...FLAG, try: `${base}/checkout` } }) });
	const { code, out } = await w.run({ LOOK: "1" });
	assert.equal(code, 1);
	assert.match(out, /something changes the Cache-Control of http:\/\/127\.0\.0\.1:\d+\/checkout after withFeatures/);
});

test("a site that does not answer is a warning, and nothing is said to be hidden", async () => {
	const w = await world({ registry: JSON.stringify({ checkout: { ...FLAG, try: "http://127.0.0.1:1/checkout" } }) });
	const summary = join(mkdtempSync(join(tmpdir(), "flags-")), "summary.md");
	const { code, out } = await w.run({ LOOK: "1", GITHUB_STEP_SUMMARY: summary });
	assert.equal(code, 0);
	assert.match(out, /::warning title=Feature flags::flag checkout: could not see whether strangers get it: /);
	assert.match(readFileSync(summary, "utf8"), /\| `checkout` \| #12 \| no users \| could not be seen \|/);
});

test("a flags.json with a mistake makes the run red, and the page stays as it was", async () => {
	const w = await world();
	w.registry("{ oops");
	const file = saved();
	const { code, out } = await w.run({ FEATURES: file });
	assert.equal(code, 1);
	assert.match(out, /not valid JSON/);
	assert.equal(existsSync(file), false, "no features would look like features that have left the code");
});

/** The check on a directory, with no GitHub to ask. */
const checkAlone = (dir) => new Promise((resolve) => {
	const child = spawn(process.execPath, [SCRIPT, "check"], { env: { PATH: process.env.PATH, REPO_DIR: dir } });
	let out = "";
	child.stdout.on("data", (d) => (out += d));
	child.on("close", (code) => resolve({ code, out }));
});

test("the check, on a real checkout", async () => {
	const repo = mkdtempSync(join(tmpdir(), "flags-repo-"));
	const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
	git("init", "-q");
	assert.deepEqual(await checkAlone(repo), { code: 0, out: "No flags.json: nothing to check.\n" });
	writeFileSync(join(repo, "flags.json"), REGISTRY);
	writeFileSync(join(repo, "README.md"), "checkout");
	git("add", ".");
	let pr = { body: "Part of #12\nFlag: checkout", user: { type: "User" }, base: { sha: "b" } };
	let issue = { state: "open" };
	const server = createServer((req, res) => {
		const data = req.url === "/repos/o/r/pulls/7" ? pr : req.url === "/repos/o/r/issues/12" ? issue : null;
		res.writeHead(data ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(data));
	}).listen(0, "127.0.0.1");
	servers.push(server);
	await new Promise((resolve) => server.once("listening", resolve));
	const run = () => new Promise((resolve) => {
		const child = spawn(process.execPath, [SCRIPT, "check"], { env: { PATH: process.env.PATH, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: "o/r", GH_TOKEN: "t", PR: "7", REPO_DIR: repo } });
		let out = "";
		child.stdout.on("data", (d) => (out += d));
		child.on("close", (code) => resolve({ code, out }));
	});
	assert.match((await run()).out, /no code reads it/, "the README and flags.json are not code");
	const inOrder = { code: 0, out: "Feature flags are in order.\n" };
	mkdirSync(join(repo, "cd-kit"));
	writeFileSync(join(repo, "cd-kit/features.ts"), "return await flags.getBooleanValue(name, false, {});");
	writeFileSync(join(repo, "app.ts"), 'if (await isOn("checkout", visitor)) {}');
	writeFileSync(join(repo, "app.test.ts"), "const flags = { getBooleanValue: mock.fn(async () => true) }; flags.getBooleanValue.mock.callCount();");
	git("add", ".");
	writeFileSync(join(repo, "worker-configuration.d.ts"), " * const enabled = await env.FLAGS.getBooleanValue('my-feature', false);");
	git("add", ".");
	assert.deepEqual(await run(), inOrder, "the installed code asks Flagship, a test may stand in for it, and the types of wrangler show how");
	for (const call of ['env.FLAGS.getBooleanValue("checkout", false, who)', "client.getObjectDetails<Checkout>(name, {})", "env.FLAGS\n\t.getStringValue ('checkout', '')"]) {
		writeFileSync(join(repo, "app.ts"), `/* checkout */ await ${call};`);
		const { code, out } = await run();
		assert.equal(code, 1, call);
		assert.match(out, /::error title=Feature flags::app\.ts asks Flagship itself/);
	}
	writeFileSync(join(repo, "app.ts"), 'if (await isOn("checkout", visitor)) {}');
	assert.deepEqual(await run(), inOrder);
	issue = { state: "open", pull_request: {} };
	assert.match((await run()).out, /#12 does not exist/, "a pull request is not an issue");
	issue = { state: "open" };
	pr = { ...pr, body: "Closes #12" };
	const { code, out } = await run();
	assert.equal(code, 1);
	assert.match(out, /::error title=Feature flags::merging this would close #12/);
	assert.match(out, /needs a line/);
});
