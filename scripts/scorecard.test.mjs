import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { duration, historyComment, issueBody, lastWeeks, main, measure, median, plain, readRun, readSnapshot, ROLLBACK_STEP, SCHEMA, toMeasure, trend, weekName } from "./scorecard.mjs";

const at = (text) => new Date(`2026-12-${text}Z`).toISOString(); // at("22T10:00")
const ms = (text) => new Date(at(text)).getTime();
const NOW = ms("28T05:00"); // a Monday
const [WEEK] = lastWeeks(NOW);
const BOT = { login: "github-actions[bot]", type: "Bot" };

// --- builders ---
const step = (name, conclusion = "success", completed_at = null) => ({ name, conclusion, completed_at });
const job = (name, start, end, { conclusion = "success", steps = [], queued = start } = {}) => ({ name, conclusion, created_at: at(queued), started_at: at(start), completed_at: at(end), steps });
let ids = 100;
const run = (created, over = {}) => ({ id: ids++, event: "push", head_branch: "main", head_sha: `sha${ids}`, head_commit: { timestamp: at(created) }, created_at: at(created), updated_at: at(created), status: "completed", conclusion: "success", run_attempt: 1, ...over });
const deployed = (start, end) => job("deploy / deploy", start, end, { steps: [step("Dark deploy", "success", at(end)), step(ROLLBACK_STEP, "skipped")] });
const brokeAt = (start, end, ...steps) => job("deploy / deploy", start, end, { conclusion: "failure", steps });
const pull = (number, opened, merged, over = {}) => ({ number, title: `Change ${number}`, user: { login: "someone", type: "User" }, created_at: at(opened), merged_at: at(merged), merge_commit_sha: `merge${number}`, commits: 1, gated: true, ...over });
const week = (over = {}) => measure({ repository: "o/r", week: WEEK, now: NOW, runs: [], pulls: [], fixed: [], halted: [], ...over });

// --- weeks ---
test("the last weeks are complete ISO weeks, from Monday to Sunday, the newest first", () => {
	assert.deepEqual(lastWeeks(NOW).map((w) => w.week), ["2026-W52", "2026-W51", "2026-W50", "2026-W49"]);
	assert.equal(WEEK.from, ms("21T00:00"));
	assert.equal(WEEK.to, ms("28T00:00"));
	assert.equal(lastWeeks(ms("27T23:59"))[0].week, "2026-W51", "a Sunday does not end its own week");
	assert.equal(lastWeeks(ms("28T00:00"))[0].week, "2026-W52");
	assert.equal(weekName("2027-01-04T00:00:00Z"), "2027-W01");
	assert.equal(weekName("2026-12-28T00:00:00Z"), "2026-W53", "a week belongs to the year of its Thursday");
	assert.equal(weekName("2024-12-30T00:00:00Z"), "2025-W01");
});

test("the median, and times a person can read", () => {
	assert.equal(median([]), null);
	assert.equal(median([5, 1, 100]), 5);
	assert.equal(median([1, 2]), 1.5);
	assert.equal(duration(2.8), "2.8 min");
	assert.equal(duration(57.4), "57 min");
	assert.equal(duration(150), "2.5 h");
	assert.equal(duration(4320), "3 days");
});

// --- runs ---
test("a run says when its version went live, also when somebody started it by hand", () => {
	for (const event of ["push", "workflow_dispatch"]) {
		const read = readRun(run("22T10:00", { event }), [deployed("22T10:02", "22T10:05")]);
		assert.equal(read.live, ms("22T10:05"));
		assert.equal(read.pull, false);
		assert.equal(read.deployFailed, false);
	}
});

test("a run that stood aside or deployed nothing is no deploy", () => {
	const aside = job("deploy / deploy", "22T10:02", "22T10:05", { steps: [step("Dark deploy", "skipped")] });
	assert.equal(readRun(run("22T10:00"), [aside, job("deploy", "22T10:00", "22T10:00", { conclusion: "skipped" })]).live, null);
});

test("a deploy that passed on the second try did fail first", () => {
	const read = readRun(run("22T10:00", { run_attempt: 2 }), [brokeAt("22T10:02", "22T10:05", step("Dark deploy", "failure"), step(ROLLBACK_STEP, "skipped")), deployed("22T10:20", "22T10:25")]);
	assert.equal(read.deployFailed, true);
	assert.equal(read.rolledBack, false);
	assert.equal(read.rollbackUnknown, false);
	assert.equal(read.live, ms("22T10:25"));
	assert.equal(read.failedAt, ms("22T10:05"));
});

test("a rollback is told apart from a version that never got users, or is unknown", () => {
	const read = (...steps) => readRun(run("22T10:00", { conclusion: "failure" }), [brokeAt("22T10:02", "22T10:05", ...steps)]);
	assert.deepEqual([read(step("Dark deploy", "failure"), step(ROLLBACK_STEP))].map((r) => [r.rolledBack, r.rollbackUnknown]), [[true, false]]);
	assert.equal(read(step("Dark deploy", "failure")).rollbackUnknown, true, "a cd-kit without the step");
	assert.equal(read(step("Deploy with the deploy:ci script", "failure"), step(ROLLBACK_STEP, "skipped")).rollbackUnknown, true, "the repository's own script");
	assert.equal(read(step("Migrate with the migrate:ci script", "failure")).rollbackUnknown, false, "it broke before the deploy");
});

test("CI times: checks, review and the wait for a runner apart, and only of a first try that passed", () => {
	const jobs = [
		job("ci / ci", "22T10:01", "22T10:03", { queued: "22T10:00" }),
		job("ci / tests (1)", "22T10:01", "22T10:05"),
		job("review / review", "22T10:05", "22T10:07"),
		job("gate", "22T10:07", "22T10:08"),
	];
	const made = { event: "pull_request" };
	assert.deepEqual(readRun(run("22T10:00", made), jobs).times, { checks: 4, review: 2, wait: 0, gate: 8 });
	assert.equal(readRun(run("22T10:00", made), jobs.slice(0, 1)).times.wait, 1);
	assert.equal(readRun(run("22T10:00", { ...made, run_attempt: 2 }), jobs).times, null);
	assert.equal(readRun(run("22T10:00", { ...made, conclusion: "failure" }), jobs).times, null);
});

test("what failed is named by job and step: once per run, a matrix as one, and gate only repeats the others", () => {
	const broke = (name, failed) => job(name, "22T10:00", "22T10:01", { conclusion: "failure", steps: [step("Set up"), step(failed, "failure")] });
	assert.deepEqual(readRun(run("22T10:00"), [broke("ci / tests (1, 4)", "Run"), broke("ci / tests (2, 4)", "Run"), broke("gate", "Require CI success"), job("ci / ci", "22T10:00", "22T10:01", { conclusion: "timed_out" })]).failures, ["ci / tests › Run", "ci / ci"]);
});

test("a name from a workflow file cannot leave its code span, its table or its JSON block", () => {
	assert.equal(plain("a`b\n```\n| <img> @someone"), "a b img @someone");
	assert.equal(plain("x".repeat(500)).length, 100);
	assert.deepEqual(readRun(run("22T10:00"), [job("a`b", "22T10:00", "22T10:01", { conclusion: "failure", steps: [step("c|d\n```", "failure")] })]).failures, ["a b › c d"]);
});

// --- a week ---
const read = (created, jobs, over) => readRun(run(created, over), jobs);

test("lead time runs to the first deploy that contains the merge, and bots are apart", () => {
	const runs = [
		read("22T09:00", [deployed("22T09:01", "22T09:04")]), // before the merge
		read("22T10:10", [deployed("22T10:11", "22T10:15")], { head_sha: "merge1", event: "workflow_dispatch" }),
		read("22T12:00", [deployed("22T12:01", "22T12:05")]), // contains 2, which has no run of its own
	];
	const pulls = [pull(1, "22T10:00", "22T10:10"), pull(2, "22T11:05", "22T11:55", { user: { login: "dependabot[bot]", type: "Bot" } })];
	const snapshot = week({ runs, pulls });
	assert.deepEqual(snapshot.opened_to_live_minutes, { people: { median: 15, n: 1 }, bots: { median: 60, n: 1 } });
	assert.deepEqual(snapshot.merged_to_live_minutes, { median: 7.5, n: 2 });
	assert.deepEqual(snapshot.merged_pull_requests, { people: 1, bots: 1, not_live_yet: 0 });
	assert.equal(snapshot.deploys, 3);
	assert.equal(snapshot.deploys_per_commit, 1.5);
	assert.equal(snapshot.final, true);
});

test("a deploy of an older commit, such as a tag, does not make a later merge live", () => {
	const old = read("23T10:00", [deployed("23T10:01", "23T10:05")], { head_commit: { timestamp: at("20T10:00") } });
	assert.equal(week({ runs: [old], pulls: [pull(1, "22T10:00", "22T10:10")] }).merged_pull_requests.not_live_yet, 1);
});

test("a merge that is not live yet keeps the week open; a deploy after its end closes it", () => {
	const pulls = [pull(1, "27T23:00", "27T23:58")];
	assert.equal(week({ pulls }).final, false);
	const closed = week({ pulls, runs: [read("28T00:01", [deployed("28T00:02", "28T00:06")])] });
	assert.equal(closed.final, true);
	assert.equal(closed.merged_to_live_minutes.median, 8);
	assert.equal(closed.deploys, 0, "that deploy belongs to the next week");
});

test("a streak of failures is one incident, and recovery ends with the next run that passed", () => {
	const red = (created, end) => read(created, [job("ci / ci", created, end, { conclusion: "failure" })], { conclusion: "failure" });
	const runs = [red("22T10:00", "22T10:05"), red("22T10:30", "22T10:35"), read("22T11:00", [deployed("22T11:01", "22T11:05")])];
	const snapshot = week({ runs });
	assert.deepEqual(snapshot.recovery_minutes, { median: 60, n: 1, still_red: false });
	assert.equal(snapshot.failed_production_runs.length, 2);
	assert.deepEqual(snapshot.top_failures, [{ name: "ci / ci", runs: 2 }]);
	const still = week({ runs: runs.slice(0, 2) });
	assert.equal(still.recovery_minutes.still_red, true);
	assert.equal(still.final, false);
});

test("a red pull request is no incident", () => {
	const snapshot = week({ runs: [read("22T10:00", [job("ci / ci", "22T10:00", "22T10:05", { conclusion: "failure" })], { event: "pull_request", conclusion: "failure" })] });
	assert.deepEqual([snapshot.failed_production_runs, snapshot.recovery_minutes.n, snapshot.top_failures.length], [[], 0, 1]);
});

test("the change failure rate counts rollbacks and reverts, not a version nobody got", () => {
	const good = (created) => read(created, [deployed(created, created)]);
	const failed = (rollback) => read("23T10:00", [brokeAt("23T10:00", "23T10:05", step("Dark deploy", "failure"), step(ROLLBACK_STEP, rollback))], { conclusion: "failure" });
	const runs = [good("22T10:00"), good("22T11:00"), good("22T12:00"), good("24T10:00")];
	assert.equal(week({ runs: [...runs, failed("skipped")] }).change_failure_rate, 0);
	assert.equal(week({ runs: [...runs, failed("success")] }).change_failure_rate, 0.25);
	assert.equal(week({ runs: [...runs, failed("success")] }).rollbacks.length, 1);
	const own = read("23T10:00", [brokeAt("23T10:00", "23T10:05", step("Deploy with the deploy:ci script", "failure"))], { conclusion: "failure" });
	assert.deepEqual([week({ runs: [...runs, own] }).rollbacks, week({ runs: [...runs, own] }).change_failure_rate], [null, null], "nobody knows");
	assert.equal(week({ runs: [...runs, own] }).failed_deploys.length, 1);
	assert.deepEqual(week({ runs, pulls: [pull(9, "22T09:00", "22T09:30", { title: 'Revert "Change 8"' })] }).reverted_pull_requests, [9]);
	assert.equal(week({ runs, pulls: [pull(9, "22T09:00", "22T09:30", { title: 'Revert "Change 8"' })] }).change_failure_rate, 0.25);
});

test("a part that could not be read is null and never 0, and keeps the week open", () => {
	const snapshot = week({ pulls: null, fixed: null, halted: null });
	for (const key of ["merged_pull_requests", "opened_to_live_minutes", "merged_to_live_minutes", "commits_per_pull_request", "merged_without_gate", "reverted_pull_requests", "change_failure_rate", "ai_fixer_pull_requests", "needs_human_pull_requests"]) assert.equal(snapshot[key], null, key);
	assert.equal(snapshot.final, false);
	const partly = week({ runs: [read("22T12:00", [deployed("22T12:01", "22T12:05")])], pulls: [pull(1, "22T10:00", "22T10:10", { commits: null })] });
	assert.deepEqual([partly.commits_per_pull_request, partly.deploys_per_commit, partly.final], [null, null, false]);
	const text = issueBody([snapshot], { url: "u", now: NOW });
	assert.match(text, /\| Merged without a green gate \| unknown \|/);
	assert.match(text, /\| Handed to a person \(`needs-human`\) \| unknown \|/);
});

test("a pull request merged without a green gate is named", () => {
	assert.deepEqual(week({ pulls: [pull(1, "22T10:00", "22T10:10"), pull(2, "22T10:00", "22T10:10", { gated: false })] }).merged_without_gate, [2]);
});

// --- history ---
test("a snapshot survives its comment, and only the bot's comment counts", () => {
	const snapshot = week({ runs: [read("22T10:00", [job("ci / ci```", "22T10:00", "22T10:05", { conclusion: "failure" })], { conclusion: "failure" })], halted: [7] });
	const body = historyComment(snapshot, "https://github.com/o/r");
	assert.deepEqual(readSnapshot({ user: BOT, body }), JSON.parse(JSON.stringify(snapshot)));
	assert.deepEqual(readSnapshot({ user: BOT, body: body.replace(/\n/g, "\r\n") }), JSON.parse(JSON.stringify(snapshot)));
	assert.equal(readSnapshot({ user: { login: "stranger" }, body }), null);
	assert.equal(readSnapshot({ user: BOT, body: "hello" }), null);
	assert.equal(readSnapshot({ user: BOT, body: body.replace('"schema": 1', '"schema": ') }), null);
	assert.match(body, /\[run \d+\]\(https:\/\/github\.com\/o\/r\/actions\/runs\/\d+\)/);
	assert.match(body, /\*\*Handed to a person:\*\* #7/);
});

test("a week is measured when it is missing, still open, or of an older schema", () => {
	const weeks = lastWeeks(NOW);
	const known = new Map([["2026-W52", { final: false, schema: SCHEMA }], ["2026-W51", { final: true, schema: SCHEMA }], ["2026-W50", { final: true, schema: SCHEMA - 1 }]]);
	assert.deepEqual(toMeasure(weeks, known, 0).map((w) => w.week), ["2026-W52", "2026-W50", "2026-W49"]);
	assert.deepEqual(toMeasure(weeks, new Map(), ms("16T00:00")).map((w) => w.week), ["2026-W52", "2026-W51"], "not before cd.yml was there");
});

// --- the issue ---
test("an arrow only for a change that says something", () => {
	assert.equal(trend(10, 20, "less"), " ▲");
	assert.equal(trend(20, 10, "less"), " ▼");
	assert.equal(trend(0.9, 0.5, "more"), " ▲");
	assert.equal(trend(1, 0, "less"), " ▼");
	assert.equal(trend(10.5, 10, "less"), "");
	assert.equal(trend(0.4, 0.3, "less", 0.5), "");
	assert.equal(trend(null, 10, "less"), "");
	assert.equal(trend(10, null, "less"), "");
	assert.equal(trend(10, 20), "");
});

test("the table has a cell for every week in every row", () => {
	const snapshots = [week({ flags: [{ name: "new-checkout", since: at("08T05:00") }, { name: "lost", since: null }] }), week(), week()];
	const text = issueBody(snapshots, { url: "u", panel: "features.example.com", now: NOW });
	const rows = text.split("\n").filter((line) => line.startsWith("|"));
	assert.ok(rows.length > 20);
	for (const row of rows) assert.equal(row.split("|").length, 6, row);
	assert.match(text, /`new-checkout`: 20 days/);
	assert.match(text, /`lost`: unknown/);
	assert.match(text, /https:\/\/features\.example\.com/);
	assert.match(text, /Nothing failed\./);
	assert.doesNotMatch(issueBody([week()], { url: "u", now: NOW }), /Flags in the code/);
	assert.doesNotMatch(text, /undefined|NaN|null/);
});

// --- against a fake GitHub ---
async function serve(state) {
	const calls = [];
	const server = createServer((req, res) => {
		let text = "";
		req.on("data", (chunk) => (text += chunk));
		req.on("end", () => {
			const url = new URL(req.url, "http://x");
			const path = url.pathname.replace("/repos/o/r", "");
			const query = Object.fromEntries(url.searchParams);
			const body = text ? JSON.parse(text) : null;
			const answer = (status, data) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
			const page = (list) => answer(200, list.slice((query.page - 1) * 100, query.page * 100));
			calls.push({ call: `${req.method} ${path}`, query, body });
			if (state.broken?.some((part) => path.startsWith(part))) return answer(403, {});
			if (req.method === "GET") {
				if (path === "/actions/workflows/cd.yml") return answer(200, { created_at: state.started });
				if (path === "/actions/workflows/cd.yml/runs") {
					const [from, to] = (query.created ?? "").split("..").map((x) => new Date(x).getTime());
					const found = state.runs.filter(({ run: r }) => (query.head_sha ? r.head_sha === query.head_sha : new Date(r.created_at) >= from && new Date(r.created_at) <= to)).map((r) => r.run);
					return answer(200, { total_count: found.length, workflow_runs: found.slice((query.page ?? 1) * 100 - 100, (query.page ?? 1) * 100) });
				}
				const jobs = path.match(/^\/actions\/runs\/(\d+)\/jobs$/);
				if (jobs) return answer(200, { jobs: query.page === "1" ? state.runs.find((r) => r.run.id === Number(jobs[1])).jobs : [] });
				if (path === "/pulls") return page(state.pulls);
				const commits = path.match(/^\/pulls\/(\d+)\/commits$/);
				if (commits) return page(state.pulls.find((p) => p.number === Number(commits[1])).list);
				if (path === "/issues/comments") return page(state.comments);
				if (path === "/issues/events") return page(state.events);
				if (path === "/contents/flags.json") return state.flags?.[query.ref] ? answer(200, state.flags[query.ref]) : answer(404, {});
				if (path === "/commits") return page(state.flagCommits ?? []);
				if (path === "/issues") return page(state.issues);
				if (path === "/issues/5/comments") return page(state.history);
			}
			if (path === "/labels") return answer(422, {});
			if (path === "/issues") {
				state.issues.push({ number: 5, node_id: "I5", user: BOT, state: "open", ...body });
				return answer(201, state.issues.at(-1));
			}
			if (path === "/issues/5/comments") {
				state.history.push({ id: state.history.length + 1, user: BOT, body: body.body });
				return answer(201, {});
			}
			const comment = path.match(/^\/issues\/comments\/(\d+)$/);
			if (comment) Object.assign(state.history.find((c) => c.id === Number(comment[1])), body);
			if (path === "/issues/5") Object.assign(state.issues.find((issue) => issue.number === 5), body);
			if (path === "/graphql") return state.pinFails ? answer(200, { errors: [{ message: "Resource not accessible" }] }) : answer(200, { data: {} });
			return answer(200, {});
		});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { calls, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

function repository(over = {}) {
	const made = (sha, created, jobs, more) => ({ run: run(created, { event: "pull_request", head_branch: "x", head_sha: sha, ...more }), jobs });
	const merged = (number, opened, at_, more = {}) => ({ ...pull(number, opened, at_), updated_at: at(at_), head: { sha: `head${number}` }, list: [{ parents: [1] }, { parents: [1, 2] }], commits: undefined, gated: undefined, ...more });
	return {
		started: at("10T10:00"),
		runs: [
			made("head1", "22T10:00", [job("ci / ci", "22T10:00", "22T10:02"), job("gate", "22T10:02", "22T10:03")]),
			// Its gate passed only after the merge.
			made("head2", "23T10:00", [job("ci / ci", "23T10:00", "23T10:02"), job("gate", "23T10:02", "23T10:30")]),
			made("head2", "23T09:00", [job("gate", "23T09:02", "23T09:03")], { conclusion: "cancelled" }),
			{ run: run("22T10:10", { head_sha: "merge1" }), jobs: [deployed("22T10:11", "22T10:15")] },
			// The catch-up started this one.
			{ run: run("23T10:12", { head_sha: "merge2", event: "workflow_dispatch" }), jobs: [deployed("23T10:13", "23T10:20")] },
			{ run: run("26T10:00", { status: "in_progress", conclusion: null }), jobs: [] },
		],
		pulls: [merged(2, "23T10:00", "23T10:10"), merged(1, "22T10:00", "22T10:09"), { ...merged(3, "22T10:00", "22T10:09"), merged_at: null }],
		comments: [
			{ user: BOT, created_at: at("24T10:00"), issue_url: "https://x/issues/8", body: `<!-- cd-kit:ai-fixer sha=${"a".repeat(40)} try=1 result=pushed commit=${"b".repeat(40)} -->\nfixed` },
			{ user: { login: "stranger" }, created_at: at("24T09:00"), issue_url: "https://x/issues/9", body: `<!-- cd-kit:ai-fixer sha=${"a".repeat(40)} try=1 result=pushed commit=${"b".repeat(40)} -->\nfixed` },
		],
		events: [
			{ event: "unlabeled", label: { name: "needs-human" }, created_at: at("25T11:00"), issue: { number: 11, pull_request: {} } },
			{ event: "unlabeled", label: { name: "needs-human" }, created_at: at("25T10:00"), issue: { number: 7, pull_request: {} } },
			{ event: "labeled", label: { name: "needs-human" }, created_at: at("24T10:00"), issue: { number: 7, pull_request: {} } },
			{ event: "labeled", label: { name: "needs-human" }, created_at: at("24T10:00"), issue: { number: 6 } },
		],
		issues: [],
		history: [],
		...over,
	};
}

async function go(state, env = {}) {
	const server = await serve(state);
	const lines = [];
	const log = console.log;
	console.log = (line) => lines.push(line);
	try {
		await main({ GH_TOKEN: "t", GITHUB_API_URL: server.url, GITHUB_GRAPHQL_URL: `${server.url}/graphql`, GITHUB_REPOSITORY: "o/r", SCORECARD_NOW: at("28T05:00"), ...env });
	} finally {
		console.log = log;
		server.close();
	}
	const writes = server.calls.filter((c) => !c.call.startsWith("GET"));
	return { calls: server.calls, writes: writes.map((c) => c.call), log: lines.join("\n") };
}

test("the first run opens the issue, pins it and writes one comment per week, the oldest first", async () => {
	const state = repository({ flags: { main: { a: { issue: 1 }, _doc: "text" }, c1: { a: { issue: 1 } } }, flagCommits: [{ sha: "c1", commit: { committer: { date: at("08T05:00") } } }] });
	const { writes } = await go(state, { PANEL: "features.example.com" });
	assert.deepEqual(writes, ["POST /labels", "POST /issues", "POST /graphql", "POST /issues/5/comments", "POST /issues/5/comments", "POST /issues/5/comments"]);
	const weeks = state.history.map(readSnapshot);
	assert.deepEqual(weeks.map((s) => s.week), ["2026-W50", "2026-W51", "2026-W52"]);
	const [, , last] = weeks;
	assert.equal(last.repository, "o/r");
	assert.equal(last.deploys, 2);
	assert.deepEqual(last.merged_pull_requests, { people: 2, bots: 0, not_live_yet: 0 });
	assert.deepEqual(last.merged_without_gate, [2]);
	assert.deepEqual(last.commits_per_pull_request, { median: 1, n: 2 });
	assert.deepEqual(last.ai_fixer_pull_requests, [8]);
	assert.deepEqual(last.needs_human_pull_requests, [7], "also when the label is gone, and no issue");
	assert.deepEqual(last.flags, [{ name: "a", since: at("08T05:00") }]);
	assert.equal(last.final, true);
	assert.match(state.issues[0].body, /^<!-- cd-kit:scorecard -->\n/);
	assert.match(state.issues[0].body, /\| Deploys \| 2 \| 0 \| 0 \|/);
});

test("the next run on the same day measures nothing again and only rewrites the text", async () => {
	const state = repository();
	await go(state);
	const { writes, calls } = await go(state);
	assert.deepEqual(writes, ["PATCH /issues/5"]);
	assert.equal(calls.filter((c) => c.call.includes("/actions/runs/")).length, 0);
	assert.equal(state.history.length, 3);
});

test("an open week is measured again in its own comment, and a closed issue opens again", async () => {
	const state = repository();
	const [late] = state.runs.splice(4, 1);
	await go(state);
	assert.equal(readSnapshot(state.history[2]).final, false);
	state.runs.push(late);
	state.issues[0].state = "closed";
	const { writes } = await go(state);
	assert.deepEqual(writes, ["PATCH /issues/comments/3", "PATCH /issues/5"]);
	assert.equal(readSnapshot(state.history[2]).final, true);
	assert.equal(state.history.length, 3);
	assert.equal(state.issues[0].state, "open");
});

test("GitHub deleting its runs does not touch a week that is written down", async () => {
	const state = repository();
	await go(state);
	const before = structuredClone(state.history);
	state.runs = [];
	state.pulls = [];
	await go(state);
	assert.deepEqual(state.history, before);
	assert.match(state.issues[0].body, /\| Deploys \| 2 \|/);
});

test("somebody else's issue or comment with the marker is left alone", async () => {
	const state = repository({ issues: [{ number: 4, user: { login: "stranger" }, body: "<!-- cd-kit:scorecard -->" }] });
	const { writes } = await go(state);
	assert.ok(writes.includes("POST /issues"));
	assert.ok(!writes.some((w) => w.includes("/issues/4")));
});

test("a part GitHub refuses is unknown and said in the log; the rest is there", async () => {
	const state = repository({ broken: ["/issues/events", "/issues/comments", "/pulls"], pinFails: true });
	const { log } = await go(state);
	const last = readSnapshot(state.history[2]);
	assert.equal(last.needs_human_pull_requests, null);
	assert.equal(last.ai_fixer_pull_requests, null);
	assert.equal(last.merged_pull_requests, null);
	assert.equal(last.deploys, 2);
	assert.equal(last.final, false);
	assert.match(log, /::warning::Scorecard: the labels could not be read/);
	assert.match(log, /could not pin issue #5, so pin it by hand once/);
});

test("without the runs there is nothing true to say: the run fails and writes nothing", async () => {
	const state = repository({ broken: ["/actions/workflows/cd.yml/runs"] });
	await assert.rejects(go(state), /HTTP 403/);
	assert.deepEqual([state.issues, state.history], [[], []]);
});

test("a repository without a complete week, or a dry run, writes nothing", async () => {
	const fresh = await go(repository({ started: at("28T01:00") }));
	assert.deepEqual(fresh.writes, []);
	assert.match(fresh.log, /no complete week yet/);
	const dry = await go(repository(), { SCORECARD_DRY_RUN: "1" });
	assert.deepEqual(dry.writes, []);
	assert.match(dry.log, /\| Deploys \| 2 \| 0 \| 0 \|/);
});

test("the command fails with the reason", async () => {
	const server = await serve(repository({ broken: ["/actions"] }));
	const child = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "scorecard.mjs")], { env: { PATH: process.env.PATH, GH_TOKEN: "t", GITHUB_API_URL: server.url, GITHUB_REPOSITORY: "o/r" } });
	let out = "";
	child.stdout.on("data", (chunk) => (out += chunk));
	const code = await new Promise((resolve) => child.on("close", resolve));
	server.close();
	assert.equal(code, 1);
	assert.match(out, /::error::Scorecard: GitHub GET .*HTTP 403/);
});

test("the issue names each week in full, as the JSON does, also across a new year", () => {
	const now = Date.parse("2027-01-12T00:00:00Z");
	const snapshots = lastWeeks(now)
		.slice(0, 2)
		.map((w) => measure({ repository: "o/r", week: w, now, runs: [], pulls: [], fixed: [], halted: [], flags: null }));
	const text = issueBody(snapshots, { url: "u", now });
	assert.match(text, /^\| Week, medians \| 2027-W01, from 4 Jan \| 2026-W53, from 28 Dec \|$/m);
	assert.match(text, /^## To look at in 2027-W01$/m);
});
