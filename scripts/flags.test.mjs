// Tests for flags.mjs and flagship.mjs: the rules, and whole stories against a fake GitHub and a fake
// Flagship that evaluates the rules it is given. What a story asks is who sees the feature.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { live } from "../panel/live.mjs";
import { flagship, readFlag, rulesFor } from "./flagship.mjs";
import { announce, answer, closes, follow, parseCommand, parseRegistry, problems, readFlagLine, readMarks, reminder, settle, stageOf, STAGES } from "./flags.mjs";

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

test("commands: only at the start of a comment, and nothing guessed", () => {
	assert.deepEqual(parseCommand("/flag ok"), { verb: "ok" });
	assert.deepEqual(parseCommand("  /flag broken the total is wrong\nsee the picture"), { verb: "broken" });
	assert.deepEqual(parseCommand("/FLAG Release 10%"), { verb: "release", users: 10 });
	for (const all of ["all", "everyone", "100", "100%"]) assert.deepEqual(parseCommand(`/flag release ${all}`), { verb: "release", users: 100 });
	for (const bad of ["", "release", "release 0", "release 101", "release 5.5", "release -5", "release ten", "on", "okay"]) assert.deepEqual(parseCommand(`/flag ${bad}`), { verb: "unknown" }, bad);
	assert.equal(parseCommand("I would say /flag ok"), null);
	assert.equal(parseCommand("/flagship ok"), null);
	assert.equal(parseCommand(undefined), null);
});

// --- the rules ------------------------------------------------------------------------

const state = (change = {}) => ({ key: "checkout", disabled: false, marked: true, testers: [], users: 0, meta: { verdict: "test", since: TODAY }, ...change });
const say = (body, s, more) => answer(parseCommand(body), s, { name: "checkout", today: TODAY, ...more });
const ok = { verdict: "ok", since: TODAY };

test("nobody releases what nobody tested", () => {
	assert.equal(say("/flag release 10", state()).write, undefined);
	assert.match(say("/flag release 10", state()).text, /Nobody has said yet/);
	const broken = say("/flag release all", state({ meta: { verdict: "broken" } }));
	assert.equal(broken.write, undefined);
	assert.match(broken.text, /marked broken/);
	assert.equal(say("/flag release 10", state({ meta: ok })).write.users, 10);
});

test("widening needs a test of what is live now; narrowing never does", () => {
	const half = state({ users: 50 });
	assert.equal(say("/flag release 60", half).write, undefined);
	assert.equal(say("/flag release 20", half).write.users, 20);
});

test("switching off always works, whatever happened to the flag", () => {
	for (const s of [state(), state({ users: 100, meta: { ...ok, live_since: TODAY } }), state({ users: null }), state({ disabled: true })]) {
		for (const agent of [true, false]) {
			assert.equal(say("/flag off", s, { agent }).write.users, 0);
			const { write } = say("/flag broken it crashes", s, { agent });
			assert.equal(write.users, 0);
			assert.equal(write.meta.verdict, "broken");
		}
	}
	assert.match(say("/flag off", state({ disabled: true })).text, /off for everybody.*Switch it on there when testers/);
	assert.match(say("/flag off", state()).text, /testers still/);
});

test("an agent may not say ok, or release", () => {
	for (const command of ["/flag ok", "/flag release 10", "/flag release all"]) {
		const { write, text } = say(command, state({ meta: ok }), { agent: true });
		assert.equal(write, undefined);
		assert.match(text, /Only a person/);
	}
});

test("a flag changed by hand in the dashboard is not opened", () => {
	for (const s of [state({ users: null, meta: ok }), state({ disabled: true, meta: ok })]) {
		for (const command of ["/flag ok", "/flag release 10"]) {
			assert.equal(say(command, s).write, undefined);
			assert.match(say(command, s).text, /dashboard/);
		}
	}
});

test("the date it went live is kept while everyone has it, however that came about", () => {
	const since = (meta, users, disabled = false) => settle(meta, { users, disabled }, TODAY).live_since;
	assert.equal(since({}, 100), TODAY);
	assert.equal(since({ live_since: "2026-03-01" }, 100), "2026-03-01");
	assert.equal(since({ live_since: "2026-03-01" }, 50), "");
	assert.equal(since({ live_since: "2026-03-01" }, 100, true), "");
	assert.equal(since({ live_since: "" }, 100), TODAY);
});

test("a change made in the dashboard is noticed once, and an untested release is said to be one", () => {
	const told = (s) => follow(s, { name: "checkout", today: TODAY });
	const seen = (change, shown, verdict = "ok") => told(state({ ...change, meta: { verdict, shown, since: "2026-03-01" } }));
	assert.equal(seen({ users: 25 }, "25"), null);
	assert.equal(seen({ users: null }, "0"), null);
	assert.match(seen({ users: 25 }, "0").text, /on for 25% of users\*\*\.$/);
	assert.match(seen({ users: 25 }, "0", "test").text, /Nobody has said yet that what is live works/);
	assert.match(seen({ users: 100 }, "25", "broken").text, /on for everyone.*It is marked broken/);
	assert.doesNotMatch(seen({ users: 25 }, "50", "test").text, /Nobody has said/);
	assert.match(seen({ users: 0 }, "50").text, /off for users.*testers still have it/);
	assert.match(seen({ users: 100, disabled: true }, "100").text, /off for everybody.*testers too/);
	assert.equal(seen({ users: 100, disabled: true }, "disabled"), null);
	assert.equal(seen({ users: 25 }, "0").write.users, 25, "it changes nothing about who has it");
});

test("stages", () => {
	const at = (users, meta) => stageOf(state({ users, meta }), TODAY);
	assert.equal(at(0, {}), "test");
	assert.equal(at(0, { verdict: "broken" }), "broken");
	assert.equal(at(0, ok), "ok");
	assert.equal(at(10, ok), "releasing");
	assert.equal(at(10, { verdict: "test" }), "test");
	assert.equal(at(100, { ...ok, live_since: "2026-03-07" }), "live");
	assert.equal(at(100, { ...ok, live_since: "2026-03-06" }), "remove");
	assert.equal(at(null, ok), null);
	assert.equal(stageOf(state({ users: 100, disabled: true, meta: { ...ok, live_since: "2026-01-01" } }), TODAY), "broken");
});

test("a new pull request asks for a new test, unless everyone has the feature already", () => {
	const told = (s) => announce([7, 8], s, { name: "checkout", flag: FLAG, today: TODAY });
	const first = told(state({ meta: ok }));
	assert.equal(first.write.meta.verdict, "test");
	assert.equal(first.write.users, 0);
	assert.match(first.text, /#7, #8 are live\. Users don't see it[\s\S]*https:\/\/shop\.example\/checkout[\s\S]*\/flag ok/);
	const part = told(state({ users: 10, meta: ok }));
	assert.equal(part.write.users, 10);
	assert.match(part.text, /The 10% of users who have the flag see it too/);
	assert.equal(told(state({ users: 100, meta: ok })).write, undefined);
	const dark = told(state({ users: 100, disabled: true, meta: ok }));
	assert.match(dark.text, /switched off in the \[Flagship dashboard\][\s\S]*Set its percentage there to 0 and switch it on\. As a tester, open/);
	assert.equal(dark.write.meta.verdict, "test");
	assert.equal(told(state({ users: null })).write, undefined);
});

test("reminders: remove after two weeks, use or remove after a month, once each", () => {
	const due = (s) => reminder(s, { name: "checkout", today: TODAY });
	assert.equal(due(state({ users: 100, meta: { live_since: "2026-03-07" } })), null);
	assert.equal(due(state({ users: 100, meta: { live_since: "2026-03-06" } })).key, "remove-2026-03-06");
	assert.equal(due(state({ meta: { since: "2026-02-19" } })), null);
	assert.deepEqual([due(state({ meta: { since: "2026-02-18" } })).key, due(state({ meta: { since: "2026-01-01" } })).key], ["waiting-2026-02-18-1", "waiting-2026-01-01-2"]);
	assert.equal(due(state({ users: 10, meta: { since: "2026-01-01" } })), null);
	assert.match(due(state({ users: 100, disabled: true, meta: { since: "2026-01-01", live_since: "2025-12-01" } })).key, /^waiting/);
});

test("only cd-kit's own comments count as marks", () => {
	const by = (login, body) => ({ user: { login }, body });
	const marks = readMarks([by("github-actions[bot]", "<!-- cd-kit:flag comment=5 -->\nx"), by("github-actions[bot]", "<!-- cd-kit:flag pr=7,8 -->"), by("mallory", "<!-- cd-kit:flag comment=99 --> <!-- cd-kit:flag pr=9 -->")]);
	assert.equal(marks.answered, 5);
	assert.deepEqual([...marks.prs], [7, 8]);
	assert.equal(readMarks([]).answered, 0);
});

test("a flag's rules read back as they were written, and foreign ones as unknown", () => {
	const stored = (rules, more) => ({ key: "a", enabled: true, default_variation: "off", variations: { on: true, off: false }, rules, ...more });
	for (const testers of [[], ["zoe"], ["zoe", "max"]]) {
		for (const users of [0, 1, 50, 100]) {
			const back = readFlag(stored(rulesFor({ testers, users })));
			assert.deepEqual([back.marked, back.testers, back.users], [true, testers, users]);
		}
	}
	const [mark, mine, open] = rulesFor({ testers: ["zoe"], users: 10 });
	const country = { priority: 3, conditions: [{ attribute: "country", operator: "equals", value: "IT" }], serve_variation: "on" };
	assert.equal(readFlag(stored([mark, mine, open, { ...country, priority: 4 }])).users, null);
	assert.equal(readFlag(stored([mark, mine, country])).users, null);
	assert.equal(readFlag(stored([{ ...open, serve_variation: "off" }])).users, null);
	assert.equal(readFlag(stored([mark, open], { default_variation: "on" })).users, null);
	assert.equal(readFlag(stored([{ ...mark, rollout: { percentage: 50 } }, open])).users, null);
	assert.equal(readFlag(stored([{ ...mark, conditions: [{ attribute: "tester", operator: "equals", value: false }] }, open])).marked, false);
	assert.equal(readFlag(stored([mark, { ...open, rollout: undefined }])).users, 100, "a rollout removed in the dashboard");
	const finished = readFlag(stored([], { default_variation: "on", enabled: false }));
	assert.deepEqual([finished.users, finished.disabled], [100, false], "on by default: everyone, whatever the switch says");
	assert.equal(readFlag(stored([], { variations: { on: false, off: true } })).users, null);
	assert.equal(readFlag(stored([open, mine, mark])).users, 10, "the order is the priority, not the position");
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
		if (operator === "equals") return value === context[attribute];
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

/** A repository with one flag, its issue, a deployed main and a Flagship app. */
async function world({ registry = REGISTRY, testers = "" } = {}) {
	const w = { flags: {}, comments: [], labels: ["feature"], repoLabels: new Set(), prs: [], onMain: new Set(), calls: [], broken: null, today: TODAY, deploySteps: ["Dark deploy"], nextId: 100, testers, changes: [], issue: {}, timeline: [], usage: null, planned: [] };
	const keep = (event, flag) => {
		const kept = { ...flag, updated_at: `${w.today}T09:00:${String(w.changes.length).padStart(2, "0")}Z` };
		w.flags[flag.key] = kept;
		w.changes.unshift({ flag_key: flag.key, event, after: structuredClone(kept) });
		return { result: kept };
	};
	const dir = mkdtempSync(join(tmpdir(), "flags-"));
	w.registry = (text) => writeFileSync(join(dir, "flags.json"), text);
	w.registry(registry);
	const routes = [
		["GET", /^\/cf\/flags\/([^/]+)$/, ([key]) => (w.flags[key] ? { result: w.flags[key] } : 404)],
		["GET", /^\/cf\/flags$/, () => ({ result: Object.values(w.flags), result_info: { count: 1, cursor: null } })],
		["POST", /^\/cf\/flags$/, (_, body) => keep("create", body)],
		["PUT", /^\/cf\/flags\/([^/]+)$/, (_, body) => keep("update", body)],
		["PATCH", /^\/cf\/flags\/([^/]+)$/, ([key], { metadata }) => keep("update", { ...w.flags[key], metadata })],
		["GET", /^\/cf\/flags\/([^/]+)\/changelog$/, ([key]) => ({ result: w.changes.filter((c) => c.flag_key === key) })],
		["POST", /^\/cf\/graphql$/, (_, { variables }) => ((w.asked = variables), w.usage ? { data: { viewer: { accounts: [{ flagshipFlagEvaluationsAdaptiveGroups: w.usage }] } }, errors: null } : { data: null, errors: [{ message: "not authorized for that account" }] })],
		["GET", /^\/repos\/o\/r\/issues$/, () => w.planned],
		["GET", /^\/repos\/o\/r\/issues\/(\d+)$/, ([issue]) => ({ number: Number(issue), title: "The checkout", state: "open", html_url: `https://github.com/o/r/issues/${issue}`, labels: w.labels.map((name) => ({ name, color: "aabbcc" })), assignees: [], milestone: null, ...w.issue })],
		["GET", /^\/repos\/o\/r\/issues\/\d+\/timeline$/, () => w.timeline],
		["GET", /^\/repos\/o\/r\/issues\/(\d+)\/comments$/, ([issue]) => w.comments.filter((c) => c.issue === Number(issue))],
		["POST", /^\/repos\/o\/r\/issues\/(\d+)\/comments$/, ([issue], { body }) => (w.comments.push({ id: w.nextId++, issue: Number(issue), user: { login: "github-actions[bot]", type: "Bot" }, body }), {})],
		["GET", /^\/repos\/o\/r\/collaborators\/([^/]+)\/permission$/, ([login]) => ({ permission: login === "zam" ? "admin" : "read" })],
		["GET", /^\/repos\/o\/r\/issues\/12\/labels$/, () => w.labels.map((name) => ({ name }))],
		["POST", /^\/repos\/o\/r\/labels$/, (_, { name }) => (w.repoLabels.has(name) ? 422 : (w.repoLabels.add(name), {}))],
		["POST", /^\/repos\/o\/r\/issues\/12\/labels$/, (_, { labels }) => (w.labels.push(...labels), [])],
		["DELETE", /^\/repos\/o\/r\/issues\/12\/labels\/(.+)$/, ([name]) => ((w.labels = w.labels.filter((l) => l !== decodeURIComponent(name))), [])],
		["GET", /^\/repos\/o\/r\/pulls$/, () => w.prs],
		["GET", /^\/repos\/o\/r\/actions\/workflows\/cd\.yml\/runs$/, () => ({ workflow_runs: [{ id: 2, head_sha: "stale" }, { id: 1, head_sha: "live" }] })],
		["GET", /^\/repos\/o\/r\/actions\/runs\/(\d)\/jobs$/, ([id]) => ({ jobs: [{ steps: w.deploySteps.map((name) => ({ name, conclusion: id === "1" ? "success" : "skipped" })) }] })],
		["GET", /^\/repos\/o\/r\/compare\/(\w+)\.\.\.(\w+)$/, ([from, to]) => ({ status: to === "live" && w.onMain.has(from) ? "ahead" : "behind" })],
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
			const data = handle(match.slice(1), text ? JSON.parse(text) : undefined);
			return typeof data === "number" ? reply(data, { errors: [] }) : reply(200, data);
		}
		return reply(500, { message: `no route for ${req.method} ${path}` });
	}).listen(0, "127.0.0.1");
	servers.push(server);
	await new Promise((resolve) => server.once("listening", resolve));
	const url = `http://127.0.0.1:${server.address().port}`;
	w.run = (command = "run", env = {}) => new Promise((resolve) => {
		const child = spawn(process.execPath, [SCRIPT, command], { env: {
			PATH: process.env.PATH, GITHUB_API_URL: url, GITHUB_REPOSITORY: "o/r", GH_TOKEN: "t", BRANCH: "main", REPO_DIR: dir, TODAY: w.today,
			CLOUDFLARE_API_URL: `${url}/cf`, CLOUDFLARE_ACCOUNT_ID: "acc", FLAGS_APP: "app", FLAGS_TOKEN: "f", TESTERS: w.testers, ISSUE: "", ...env,
		} });
		let out = "";
		child.stdout.on("data", (d) => (out += d));
		child.stderr.on("data", (d) => (out += d));
		child.on("close", (code) => resolve({ code, out }));
	});
	w.engine = () => flagship({ CLOUDFLARE_API_URL: `${url}/cf`, CLOUDFLARE_ACCOUNT_ID: "acc", FLAGS_APP: "app", FLAGS_TOKEN: "read" }, { attempts: 2, delayMs: 1, timeoutMs: 2000 });
	/** Somebody moves the percentage in the dashboard. */
	w.dashboard = (key, percentage) => {
		const flag = structuredClone(w.flags[key]);
		flag.rules.at(-1).rollout.percentage = percentage;
		keep("update", flag);
	};
	/** Runs until the end and fails the test if the run did. */
	w.turn = async () => {
		const { code, out } = await w.run();
		assert.equal(code, 0, out);
	};
	w.write = (login, body, more = {}) => w.comments.push({ id: w.nextId++, issue: 12, user: { login, type: "User" }, body, performed_via_github_app: null, ...more });
	w.merge = (number, body = "Flag: checkout") => {
		w.prs.push({ number, body, merged_at: `${w.today}T08:00:00Z`, merge_commit_sha: `c${number}` });
		w.onMain.add(`c${number}`);
	};
	/** Who sees it: the tester, and how many of 100 users. */
	w.sees = (key = "checkout") => ({
		tester: evaluate(w.flags[key], { tester: true, userId: "u1", targetingKey: "zoe", bucket: 99.5 }),
		listed: evaluate(w.flags[key], { tester: false, userId: "zoe", targetingKey: "zoe", bucket: 99.5 }),
		users: Array.from({ length: 100 }, (_, i) => evaluate(w.flags[key], { targetingKey: `v${i}`, bucket: i })).filter(Boolean).length,
	});
	w.said = () => w.comments.filter((c) => c.user.type === "Bot").map((c) => c.body);
	w.stage = () => w.labels.filter((l) => l.startsWith("flag: ")).join();
	return w;
}
const HIDDEN = { tester: true, listed: false, users: 0 };

test("from the first merge to everyone: deploy, test, 10%, all, remove", async () => {
	const w = await world();
	w.merge(7);
	await w.turn();
	assert.deepEqual(w.sees(), HIDDEN, "merged and deployed: testers only");
	assert.match(w.said().at(-1), /Ready to test in production: `checkout`[\s\S]*#7 is live/);
	assert.equal(w.stage(), STAGES.test[0]);

	w.write("zam", "/flag release all");
	await w.turn();
	assert.deepEqual(w.sees(), HIDDEN, "no release without a test");

	w.write("zam", "/flag ok");
	await w.turn();
	assert.deepEqual(w.sees(), HIDDEN);
	assert.equal(w.stage(), STAGES.ok[0]);

	w.write("zam", "/flag release 10");
	await w.turn();
	assert.deepEqual(w.sees(), { tester: true, listed: false, users: 10 });
	assert.equal(w.stage(), STAGES.releasing[0]);

	w.write("zam", "/flag release all");
	await w.turn();
	assert.deepEqual(w.sees(), { tester: true, listed: true, users: 100 });
	assert.equal(w.stage(), STAGES.live[0]);

	const before = w.said().length;
	w.today = "2026-04-03";
	await w.turn();
	await w.turn();
	assert.equal(w.stage(), STAGES.remove[0]);
	assert.equal(w.said().length, before + 1, "one reminder, not one a day");
	assert.match(w.said().at(-1), /Remove it: a pull request/);
	assert.ok(w.labels.includes("feature"), "other labels stay");

	w.registry("{}");
	await w.turn();
	await w.turn();
	assert.equal(w.said().length, before + 2);
	assert.match(w.said().at(-1), /is out of flags\.json/);
	assert.equal(w.sees().users, 100, "an older version may still read it");
});

test("broken in production: hidden at once, fixed by another pull request, tested again", async () => {
	const w = await world();
	w.merge(7);
	w.write("zam", "/flag ok");
	await w.turn();
	w.write("zam", "/flag ok");
	w.write("zam", "/flag release 50");
	await w.turn();
	assert.equal(w.sees().users, 50);

	w.write("zam", "/flag broken the total is wrong");
	await w.turn();
	assert.deepEqual(w.sees(), HIDDEN);
	assert.equal(w.stage(), STAGES.broken[0]);
	w.write("zam", "/flag release 50");
	await w.turn();
	assert.deepEqual(w.sees(), HIDDEN, "broken stays hidden");

	w.merge(9);
	await w.turn();
	assert.match(w.said().at(-1), /#9 is live/);
	assert.equal(w.stage(), STAGES.test[0]);
	w.write("zam", "/flag release 50");
	await w.turn();
	assert.deepEqual(w.sees(), HIDDEN, "the fix needs its own test");
	w.write("zam", "/flag ok");
	w.write("zam", "/flag release 50");
	await w.turn();
	assert.equal(w.sees().users, 50);
});

test("commands that arrive together run in order, once, even when GitHub dropped their runs", async () => {
	const w = await world();
	w.write("zam", "/flag ok");
	w.write("zam", "/flag release all");
	w.write("zam", "/flag off");
	await w.turn();
	assert.deepEqual(w.sees(), HIDDEN);
	const said = w.said().length;
	const writes = () => w.calls.filter((c) => /^(PUT|POST|PATCH) \/cf/.test(c)).length;
	const written = writes();
	await w.turn();
	assert.equal(w.said().length, said);
	assert.equal(writes(), written, "a run with nothing to do writes nothing");
});

test("only people with write access decide; an agent may only switch off", async () => {
	const w = await world();
	w.write("mallory", "/flag ok");
	w.write("zam", "/flag ok", { performed_via_github_app: { slug: "claude" } });
	w.write("zam", "/flag release all", { performed_via_github_app: { slug: "claude" } });
	w.write("robot", "/flag ok", { user: { login: "robot[bot]", type: "Bot" } });
	await w.turn();
	assert.deepEqual(w.sees(), HIDDEN);
	assert.equal(w.flags.checkout.metadata.verdict, "test");
	w.write("zam", "/flag ok");
	w.write("zam", "/flag release all");
	await w.turn();
	assert.equal(w.sees().users, 100);
	w.write("zam", "/flag broken 5xx on checkout", { performed_via_github_app: { slug: "claude" } });
	await w.turn();
	assert.deepEqual(w.sees(), HIDDEN);
});

test("a merge that is not deployed yet is not announced", async () => {
	const w = await world();
	w.merge(7);
	w.onMain.clear();
	await w.turn();
	assert.deepEqual(w.said(), []);
	w.onMain.add("c7");
	w.deploySteps = ["Something else"];
	await w.turn();
	assert.deepEqual(w.said(), [], "a run that deployed nothing does not count");
	w.deploySteps = ["Deploy with the deploy:ci script"];
	await w.turn();
	assert.match(w.said().at(-1), /#7 is live/);
});

test("a deploy never changes who has a flag", async () => {
	const w = await world();
	w.write("zam", "/flag ok");
	w.write("zam", "/flag release 10");
	await w.turn();
	const { metadata, updated_at: _, ...before } = structuredClone(w.flags.checkout);
	const from = w.calls.length;
	w.merge(7);
	await w.turn();
	const { metadata: after, updated_at: __, ...now } = w.flags.checkout;
	assert.deepEqual(now, before);
	assert.equal(metadata.verdict, "ok");
	assert.equal(after.verdict, "test");
	assert.equal(w.calls.slice(from).some((c) => c.startsWith("PUT")), false);
});

test("released, disabled and finished in the dashboard: cd-kit follows, and asks for the removal in time", async () => {
	const w = await world();
	await w.turn();
	const open = () => w.flags.checkout.rules.at(-1);
	open().rollout.percentage = 100;
	await w.turn();
	await w.turn();
	assert.equal(w.stage(), STAGES.live[0]);
	assert.equal(w.said().length, 1);
	assert.match(w.said()[0], /Changed in the Flagship dashboard: `checkout` is \*\*on for everyone[\s\S]*Nobody has said yet/);
	w.flags.checkout.enabled = false;
	w.today = "2026-04-10";
	await w.turn();
	assert.equal(w.stage(), STAGES.broken[0], "off for everybody is not live, however long ago it was released");
	assert.match(w.said().at(-1), /off for everybody/);
	w.flags.checkout.enabled = true;
	await w.turn();
	w.today = "2026-04-24";
	await w.turn();
	assert.equal(w.stage(), STAGES.remove[0]);
	assert.match(w.said().at(-1), /since 2026-04-10\. Remove it/);
});

test("a flag from before the tester mark gets it, and users notice nothing", async () => {
	const w = await world();
	await w.turn();
	w.flags.checkout.rules = [{ priority: 1, conditions: [], serve_variation: "on", rollout: { percentage: 10, attribute: "targetingKey" } }];
	w.flags.checkout.metadata.shown = "10";
	await w.turn();
	assert.deepEqual(w.sees(), { tester: true, listed: false, users: 10 });
	assert.deepEqual(w.said(), []);
});

test("the optional list of user IDs follows the variable, and changes nothing for users", async () => {
	const w = await world({ testers: "zoe" });
	w.write("zam", "/flag ok");
	w.write("zam", "/flag release 10");
	await w.turn();
	assert.deepEqual(w.sees(), { tester: true, listed: true, users: 10 });
	w.testers = " max,\nada ";
	await w.turn();
	assert.deepEqual(w.sees(), { tester: true, listed: false, users: 10 });
	assert.deepEqual(readFlag(w.flags.checkout).testers, ["max", "ada"]);
	w.testers = "";
	await w.turn();
	assert.equal(w.sees().users, 10);
});

test("a flag changed in the dashboard is left alone, and can still be switched off", async () => {
	const w = await world();
	await w.turn();
	w.flags.checkout.rules.push({ priority: 9, conditions: [{ attribute: "country", operator: "in", value: ["IT"] }], serve_variation: "on" });
	const byHand = structuredClone(w.flags.checkout.rules);
	w.testers = "max";
	w.write("zam", "/flag release 10");
	await w.turn();
	assert.deepEqual(w.flags.checkout.rules, byHand);
	w.write("zam", "/flag off");
	await w.turn();
	assert.deepEqual(readFlag(w.flags.checkout).users, 0);
	assert.equal(evaluate(w.flags.checkout, { targetingKey: "v", bucket: 0, country: "IT" }), false);
	w.flags.checkout.enabled = false;
	w.write("zam", "/flag off");
	await w.turn();
	assert.equal(w.flags.checkout.enabled, false, "its switch stays as it was put");
});

test("the run saves what GitHub knows of each feature, and the page asks Flagship for the rest", async () => {
	const w = await world({ registry: JSON.stringify({ ...JSON.parse(REGISTRY), broken: { what: "Another feature", issue: 13, try: "https://example.com/b" } }) });
	const file = join(mkdtempSync(join(tmpdir(), "features-")), "features.json");
	const run = async () => ({ ...(await w.run("run", { PANEL: "https://features.example.com/", FEATURES: file })), ...JSON.parse(readFileSync(file, "utf8")) });
	w.merge(7);
	w.timeline = [{ event: "cross-referenced", source: { issue: { number: 7, title: "One step", state: "closed", html_url: "https://github.com/o/r/pull/7", body: "Flag: checkout", pull_request: { merged_at: `${TODAY}T08:00:00Z` } } } }];
	w.broken = (method, path) => path.endsWith("/flags/broken");
	const first = await run();
	assert.equal(first.code, 1, "the flag that failed is an error");
	assert.match(first.out, /flag broken: /);
	assert.deepEqual([first.repository, first.missing], ["o/r", []]);
	const { what, issue, try: at, shows } = JSON.parse(REGISTRY).checkout;
	const [other, checkout] = first.features;
	assert.deepEqual([other.name, other.title, other.changed], ["broken", "The checkout", undefined], "its context is there although its state is not");
	const { labels, prs, events, shares, ...rest } = checkout;
	assert.deepEqual({ ...rest, people: 0, steps: 0, blockedBy: 0, blocks: 0, mentions: 0 }, { name: "checkout", what, issue, try: at, shows, changed: w.flags.checkout.updated_at, title: "The checkout", closed: false, milestone: null, epic: null, people: 0, steps: 0, blockedBy: 0, blocks: 0, mentions: 0 }, "and nothing about who has it");
	assert.deepEqual(labels, [{ name: "feature", color: "aabbcc" }], "the stage is not shown twice");
	assert.deepEqual(prs, [{ number: 7, title: "One step", url: "https://github.com/o/r/pull/7", state: "merged", at: `${TODAY}T08:00:00Z`, flagged: true }]);
	assert.deepEqual([events.map((e) => e.kind), shares], [["created"], [{ at: `${TODAY}T09:00:00Z`, users: 0, broken: false }]]);
	assert.match(w.said()[0], new RegExp(`1\\. Turn it on for yourself on \\[its features page\\]\\(https://features\\.example\\.com/f/checkout\\), then open ${at.replaceAll(".", "\\.")}`));
	assert.equal(w.calls.filter((c) => c.endsWith("/graphql")).length, 0, "the numbers are the page's to ask");

	w.usage = [
		{ count: 4, dimensions: { date: TODAY, flagKey: "checkout", variant: "on" } },
		{ count: 90, dimensions: { date: "2026-03-19", flagKey: "checkout", variant: "off" } },
		{ count: 96, dimensions: { date: TODAY, flagKey: "checkout", variant: "off" } },
		{ count: 1, dimensions: { date: TODAY, flagKey: "checkout", variant: "" } },
		{ count: 5, dimensions: { date: TODAY, flagKey: "gone", variant: "off" } },
	];
	const open = async (saved) => {
		w.calls = [];
		return live(saved, w.engine(), {}, { now: Date.parse(`${TODAY}T12:00:00Z`) });
	};
	const page = await open(first);
	assert.deepEqual([page.today, page.from, page.missing, page.down], [TODAY, "2026-02-19", [], ""]);
	assert.deepEqual([w.asked.account, w.asked.app, w.asked.from], ["acc", "app", "2026-02-19T00:00:00Z"]);
	assert.deepEqual(page.features[1].usage, [{ date: "2026-03-19", on: 0, off: 90, failed: 0 }, { date: TODAY, on: 4, off: 96, failed: 1 }]);
	assert.match(page.features[0].failed, /no flag of this name yet/);
	const { users, disabled, marked, since, stage } = page.features[1];
	assert.deepEqual({ users, disabled, marked, since, stage }, { users: 0, disabled: false, marked: true, since: TODAY, stage: "test" });
	assert.deepEqual(w.calls.sort(), ["GET /cf/accounts/acc/flagship/apps/app/flags", "POST /cf/graphql"], "no history is read again that the run has");

	// The dashboard is changed, and no run happens.
	w.write("zam", "/flag ok");
	const second = await run();
	w.dashboard("checkout", 25);
	const changed = (await open(second)).features[1];
	assert.deepEqual([changed.users, changed.stage], [25, "releasing"]);
	assert.deepEqual(changed.events.map((e) => [e.kind, e.users]), [["created", undefined], ["ok", undefined], ["release", 25]]);
	assert.deepEqual(changed.shares.map((s) => s.users), [0, 25]);

	w.write("zam", "/flag broken it crashes");
	const last = (await open(await run())).features[1];
	assert.equal(last.stage, "broken");
	assert.deepEqual(last.events.map((e) => [e.kind, e.users, e.taken]), [["created", undefined, undefined], ["ok", undefined, undefined], ["release", 25, undefined], ["broken", undefined, true]]);
	assert.deepEqual(last.shares.map((s) => [s.users, s.broken]), [[0, false], [25, false], [0, true]]);
});

test("context that cannot be read is named on the page, and stops no run", async () => {
	const w = await world();
	const file = join(mkdtempSync(join(tmpdir(), "features-")), "features.json");
	w.broken = (method, path) => /timeline|changelog/.test(path);
	const { code, out } = await w.run("run", { PANEL: "features.example.com", FEATURES: file });
	assert.equal(code, 0, out);
	const saved = JSON.parse(readFileSync(file, "utf8"));
	assert.deepEqual(saved.missing.map((m) => m.part).sort(), ["History of the flags", "Issues and pull requests"]);
	assert.match(out, /::warning title=Features page::History of the flags: /);
	assert.deepEqual([saved.features[0].events, saved.features[0].prs], [[], undefined]);
	const { missing, features: [checkout] } = await live(saved, w.engine(), {}, { now: Date.parse(`${TODAY}T12:00:00Z`) });
	assert.match(missing.find((m) => m.part.startsWith("How often")).why, /not authorized.*needs Account Analytics Read/);
	assert.deepEqual([checkout.stage, checkout.usage], ["test", undefined]);
	assert.equal(w.calls.filter((c) => c.endsWith("/graphql")).length, 1, "a refusal is not asked again");
});

test("without a features page, none of its context is read", async () => {
	const w = await world();
	await w.turn();
	assert.deepEqual(w.calls.filter((c) => /timeline|changelog|graphql/.test(c)), []);
});

test("a hidden feature that strangers get: red, said once on its issue, and said again when it is closed", async () => {
	let hole = "";
	const shop = createServer((req, res) => res.writeHead(200).end(req.url === hole ? "<h1>Pay in one step</h1>" : "<h1>Checkout</h1>")).listen(0, "127.0.0.1");
	servers.push(shop);
	await new Promise((resolve) => shop.once("listening", resolve));
	const base = `http://127.0.0.1:${shop.address().port}`;
	const w = await world({ registry: JSON.stringify({ checkout: { ...FLAG, try: `${base}/en/checkout/` } }) });
	const file = join(mkdtempSync(join(tmpdir(), "features-")), "features.json");
	const run = async () => ({ ...(await w.run("run", { LOOK: "1", PANEL: "features.example.com", FEATURES: file })), seen: JSON.parse(readFileSync(file, "utf8")).features[0].seen });

	const first = await run();
	assert.deepEqual([first.code, first.seen.open, first.seen.expect, w.said()], [0, [], "hidden", []], first.out);
	hole = "/en//checkout/";
	const leak = await run();
	assert.equal(leak.code, 1);
	assert.match(leak.out, /::error title=Feature flags::flag checkout: it is off for users, but everyone gets it at http:\/\/127\.0\.0\.1:\d+\/en\/\/checkout\//);
	assert.deepEqual(leak.seen.open, [`${base}/en//checkout/`], "the page shows it too");
	assert.match(w.said().at(-1), /\*\*Everyone can see `checkout`, though it is off for users\.\*\*[\s\S]*en\/\/checkout/);
	assert.equal((await run()).code, 1, "it stays red");
	assert.equal(w.said().length, 1, "and is said once");

	w.write("zam", "/flag ok");
	w.write("zam", "/flag release all");
	const released = await run();
	assert.deepEqual([released.code, released.seen.expect, released.seen.shown], [0, "shown", false]);
	assert.match(released.out, /::warning title=Feature flags::flag checkout: everyone has it, but \S+ does not show "Pay in one step"/);
	w.write("zam", "/flag off");
	hole = "";
	await run();
	assert.match(w.said().at(-1), /`checkout` is hidden again\. I asked for it signed out at \d+ addresses/);
	const { length } = w.said();
	await run();
	assert.equal(w.said().length, length);
});

test("while a site cannot be looked at, a leak stays said", async () => {
	let now = "<h1>Pay in one step</h1>";
	const shop = createServer((_, res) => (now ? res.writeHead(200).end(now) : res.writeHead(503).end())).listen(0, "127.0.0.1");
	servers.push(shop);
	await new Promise((resolve) => shop.once("listening", resolve));
	const w = await world({ registry: JSON.stringify({ checkout: { ...FLAG, try: `http://127.0.0.1:${shop.address().port}/checkout` } }) });
	assert.equal((await w.run("run", { LOOK: "1" })).code, 1);
	now = "";
	assert.equal((await w.run("run", { LOOK: "1" })).code, 0);
	assert.equal(w.said().length, 1, "it does not say that the feature is hidden again");
});

test("a page that something behind withFeatures lets a browser keep makes the run red", async () => {
	const shop = createServer((_, res) => res.writeHead(200, { "cdn-cache-control": "no-store", "cache-control": "public, max-age=14400" }).end("<h1>Checkout</h1>")).listen(0, "127.0.0.1");
	servers.push(shop);
	await new Promise((resolve) => shop.once("listening", resolve));
	const w = await world({ registry: JSON.stringify({ checkout: { ...FLAG, try: `http://127.0.0.1:${shop.address().port}/checkout` } }) });
	const { code, out } = await w.run("run", { LOOK: "1" });
	assert.equal(code, 1);
	assert.match(out, /something changes the Cache-Control of http:\/\/127\.0\.0\.1:\d+\/checkout after withFeatures/);
});

test("a site that does not answer is a warning, and nothing is said to be hidden", async () => {
	const w = await world({ registry: JSON.stringify({ checkout: { ...FLAG, try: "http://127.0.0.1:1/checkout" } }) });
	const { code, out } = await w.run("run", { LOOK: "1" });
	assert.equal(code, 0);
	assert.match(out, /::warning title=Feature flags::flag checkout: could not see whether strangers get it: /);
	assert.deepEqual(w.said(), []);
});

test("a wrong address of the features page stops no command", async () => {
	const w = await world();
	await w.turn();
	w.write("zam", "/flag off");
	const { code, out } = await w.run("run", { PANEL: "shop.workers.dev" });
	assert.equal(code, 1);
	assert.match(out, /CD_FLAGS_PANEL is "shop\.workers\.dev"/);
	assert.equal(w.said().length, 1, "the command is answered");
});

test("a change that failed is said on the issue, the run is red, and the other flags are looked at", async () => {
	const w = await world({ registry: JSON.stringify({ checkout: FLAG, search: { ...FLAG, issue: 13 } }) });
	w.labels = [STAGES.test[0]];
	await w.run();
	w.flags.checkout.rules.at(-1).rollout.percentage = 50;
	w.write("zam", "/flag off");
	w.broken = (method, path) => method === "PUT" && path.endsWith("/checkout");
	const { code, out } = await w.run();
	assert.equal(code, 1);
	assert.match(out, /flag checkout: Flagship PUT \/checkout: HTTP 403, denied \(the token needs Flagship App Read and Flagship App Write\)/);
	assert.match(w.said().at(-1), /may not have changed[\s\S]*dashboard/);
	assert.ok(w.calls.lastIndexOf("GET /cf/accounts/acc/flagship/apps/app/flags/search") > w.calls.lastIndexOf("PUT /cf/accounts/acc/flagship/apps/app/flags/checkout"));
});

test("an answer that says off is read back first", async () => {
	const w = await world();
	w.write("zam", "/flag ok");
	w.write("zam", "/flag release all");
	await w.turn();
	const stuck = w.flags.checkout;
	Object.defineProperty(w.flags, "checkout", { get: () => stuck, set: () => {} });
	w.write("zam", "/flag off");
	const { code, out } = await w.run();
	assert.equal(code, 1);
	assert.match(out, /did not keep the change/);
	assert.match(w.said().at(-1), /may not have changed/);
});

test("a broken flags.json changes no flag", async () => {
	const w = await world();
	await w.turn();
	const before = structuredClone(w.flags);
	w.registry("{ oops");
	const { code } = await w.run();
	assert.equal(code, 1);
	assert.deepEqual(w.flags, before);
	assert.equal(w.said().some((s) => s.includes("is out of")), false);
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
	assert.deepEqual(await run(), inOrder, "the installed code asks Flagship, and a test may stand in for it");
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
