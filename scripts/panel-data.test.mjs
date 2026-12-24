// The context of the features page: what is made of an issue, its timeline and a flag's changelog. Whole runs
// are in flags.test.mjs. Run: node --test scripts/panel-data.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { context, events, mentions, shares } from "./panel-data.mjs";

const REPO = "o/r";
const issue = (number, change) => ({ number, title: `Issue ${number}`, state: "open", html_url: `https://github.com/${REPO}/issues/${number}`, labels: [], assignees: [], milestone: null, ...change });
const at = (day) => `2026-12-${String(day).padStart(2, "0")}T09:00:00Z`;
/** `verdict` is "ok 3": said on the third. */
const state = (day, users, verdict = "", change) => ({ at: at(day), users, disabled: false, meta: verdict ? { verdict: verdict.split(" ")[0], verdict_at: at(verdict.split(" ")[1]) } : {}, ...change });
const told = (states, whole = true) => events({ states, whole }).map((e) => [e.kind, e.users, e.taken].filter((v) => v !== undefined).join(" "));

test("what happened to a flag, from its states", () => {
	assert.deepEqual(told([state(1, 0), state(2, 0), state(3, 0, "ok 3"), state(4, 10, "ok 3"), state(5, 50, "ok 3"), state(6, 100, "ok 3")]), ["created", "ok", "release 10", "release 50", "release 100"]);
	assert.deepEqual(told([state(1, 0), state(2, 10, "ok 2"), state(3, 0, "broken 3"), state(5, 0, "ok 5"), state(6, 0, "ok 6")]), ["created", "ok", "release 10", "broken true", "ok", "ok"], "each version is tried again");
	assert.deepEqual(told([state(1, 0), state(2, 0, "broken 2")]), ["created", "broken"], "users had nothing to lose");
	assert.deepEqual(told([state(1, 50, "ok 1"), state(2, 10, "ok 1"), state(3, 0, "ok 1")], false), ["reduce 10", "reduce 0"], "a changelog that was cut does not start with a creation");
	assert.deepEqual(told([state(1, 0), state(2, 0, "", { disabled: true }), state(3, 0)]), ["created", "disabled", "enabled"]);
	assert.deepEqual(told([state(1, 0), state(2, null), state(3, 25)]), ["created", "rules", "release 25"], "changed by hand in the dashboard");
	assert.deepEqual(told([]), []);
	assert.deepEqual(events({ states: [state(1, 0)], whole: true }), [{ at: at(1), kind: "created" }]);
	const by = (day, users, name, change) => state(day, users, "", { meta: { by: name, ...change } });
	assert.deepEqual(events({ states: [state(1, 0), by(2, 10, "zoe", { decided_at: at(2) }), by(3, 25, "zoe", { decided_at: at(2) }), by(4, 50, "zoe", { decided_at: at(4) })], whole: true }).map((e) => [e.kind, e.by]), [["created", undefined], ["release", "zoe"], ["release", undefined], ["release", "zoe"]], "the third was made in the dashboard");
});

test("who had it since when: one entry for each change", () => {
	const states = [state(1, 0), state(2, 0, "ok 2"), state(3, 10, "ok 2"), state(4, 10, "ok 2"), state(5, 0, "broken 5"), state(6, 0, "ok 6"), state(7, 100, "ok 6", { disabled: true })];
	assert.deepEqual(shares({ states }).map((s) => [s.at.slice(8, 10), s.users, s.broken]), [["01", 0, false], ["03", 10, false], ["05", 0, true], ["06", 0, false], ["07", 0, true]]);
});

test("mentions: pull requests with their state, issues beside them, and nothing of another repository", () => {
	const said = (number, change) => ({ event: "cross-referenced", source: { issue: issue(number, change) } });
	const timeline = [
		said(1, { pull_request: { merged_at: at(1) }, state: "closed", body: "Flag: checkout" }), said(2, { pull_request: { merged_at: null }, draft: true, body: "Flag: other" }),
		said(3, { pull_request: { merged_at: null }, body: null }), said(4, { pull_request: {}, state: "closed", body: "" }), said(5), said(6, { state: "closed" }),
		said(5), said(7, { html_url: "https://github.com/o/r2/issues/7" }), said(8, { html_url: "https://github.com/other/r/pull/8", pull_request: {} }), { event: "labeled" }, { event: "cross-referenced", source: {} },
	];
	const { prs, issues } = mentions(timeline, { repository: REPO, name: "checkout", flagsOf: (body) => (body ? [body.slice(6)] : []) });
	assert.deepEqual(prs.map((p) => [p.number, p.state, p.at, p.flagged]), [[4, "closed", undefined, undefined], [3, "open", undefined, undefined], [2, "draft", undefined, undefined], [1, "merged", at(1), true]]);
	assert.deepEqual(issues.map((i) => [i.number, i.done]), [[6, true], [5, false]]);
});

test("an issue is asked only for what it has, and an epic once", async () => {
	const calls = [];
	const answers = {
		"/issues/12": issue(12, { title: "Checkout", labels: [{ name: "shop", color: "fff000" }], assignees: [{ login: "zam" }], parent_issue_url: "https://api.github.com/repos/o/r/issues/50", sub_issues_summary: { total: 2 }, issue_dependencies_summary: { total_blocked_by: 1, total_blocking: 1 },
			milestone: { title: "Wave 1", html_url: "https://github.com/o/r/milestone/1", due_on: "2027-01-31T08:00:00Z", closed_issues: 3, open_issues: 1 } }),
		"/issues/13": issue(13, { state: "closed", parent_issue_url: "https://ghe.example/api/v3/repos/o/r/issues/50", sub_issues_summary: { total: 0 }, issue_dependencies_summary: { total_blocked_by: 0, total_blocking: 0 } }),
		"/issues?state=open&type=Feature": [issue(12), issue(31, { title: "Gift cards", labels: [], assignees: [], milestone: null, body: "Flag: a", sub_issues_summary: { total: 1 } }), issue(32, { pull_request: {} })],
		"/issues/31/sub_issues": [issue(33)], "/issues/31/timeline": [],
		"/issues/50": issue(50, { title: "The epic", sub_issues_summary: { total: 8, completed: 2 } }),
		"/issues/12/sub_issues": [issue(21, { state: "closed" })], "/issues/12/dependencies/blocked_by": [issue(13)], "/issues/12/dependencies/blocking": [issue(14)], "/issues/12/timeline": [], "/issues/13/timeline": [],
	};
	const read = async (path) => (calls.push(path.replace("/repos/o/r", "")), answers[path.replace("/repos/o/r", "")] ?? assert.fail(path));
	const gh = { request: (method, path) => (assert.equal(method, "GET"), read(path)), list: read };
	const engine = { history: async () => ({ states: [], whole: true }) };
	const page = await context([{ name: "a", issue: 12 }, { name: "b", issue: 13 }], { gh, engine, repository: REPO, flagsOf: () => [] });
	assert.deepEqual(page.missing, []);
	const [a, b, ...planned] = page.features;
	assert.deepEqual(planned.map((p) => [p.name, p.title, p.planned, p.issue, p.steps.length, p.closed]), [["#31", "Gift cards", true, 31, 1, false]], "not what has a flag, and no pull request");
	assert.ok(!calls.includes("/issues/31"), "what the list said is not asked again");
	assert.deepEqual([a.title, a.labels.map((l) => l.name), a.people, a.closed], ["Checkout", ["shop"], ["zam"], false]);
	assert.deepEqual(a.milestone, { title: "Wave 1", url: "https://github.com/o/r/milestone/1", due: "2027-01-31", closed: 3, all: 4 });
	assert.deepEqual([a.epic.title, a.epic.closed, a.epic.all, b.epic.number, b.closed], ["The epic", 2, 8, 50, true]);
	assert.deepEqual([a.steps[0].done, a.blockedBy[0].number, a.blocks[0].number, b.steps, b.blockedBy, b.milestone], [true, 13, 14, [], [], null]);
	assert.equal(calls.filter((c) => c === "/issues/50").length, 1);
	assert.equal(calls.filter((c) => c.startsWith("/issues/13/")).length, 1, "only its timeline");
});

test("planned features: none where GitHub has no types, a reason where they cannot be read, and never too many", async () => {
	const planned = async (answer) => {
		const list = async (path) => (path.includes("type=Feature") ? answer() : []);
		const { features, missing } = await context([], { gh: { list, request: () => assert.fail("nothing to ask") }, engine: {}, repository: REPO, flagsOf: () => [] });
		return { count: features.length, missing: missing.map((m) => `${m.part}: ${m.why}`) };
	};
	const refuse = (status) => () => { throw Object.assign(new Error(`HTTP ${status}`), { status }); };
	assert.deepEqual(await planned(refuse(422)), { count: 0, missing: [] });
	assert.deepEqual(await planned(refuse(403)), { count: 0, missing: ["Planned features: HTTP 403"] });
	const many = Array.from({ length: 70 }, (_, i) => issue(100 + i, { labels: [], assignees: [], milestone: null }));
	assert.deepEqual(await planned(() => many), { count: 60, missing: ["10 of 70 planned features: it reads the newest 60"] });
});
