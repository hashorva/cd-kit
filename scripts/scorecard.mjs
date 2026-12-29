#!/usr/bin/env node
// The weekly scorecard: how far a repository is with continuous deployment, in numbers.
//
// Once a week scorecard.yml runs this. It reads what GitHub knows about the last complete weeks
// (Monday to Sunday, UTC) and keeps one issue:
//
//   - the body: a table of the last four weeks, and what to look at from the newest one;
//   - one comment per week, with the week's numbers as JSON. GitHub deletes workflow runs after
//     90 days by default, so these comments are the history. A script reads them without parsing
//     Markdown: every comment by github-actions[bot] that starts with the marker below.
//
// A week is measured once and then kept. It is measured again, for as long as it is one of the
// last four, only while something about it was still open: a merged change that was not live yet,
// a red production branch, or a part GitHub did not answer. A part that could not be read is null
// (shown as "unknown"), never 0.
//
// Uses GITHUB_TOKEN only: actions, contents and pull requests to read, issues to write.
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readMarker as readFixerMarker } from "./ai-fixer.mjs";
import { github, HALT_LABEL } from "./ai-review.mjs";
import { message, retry } from "./retry.mjs";
import { DEPLOY_STEPS } from "./trial.mjs";

/** Raise it when a number changes its meaning: the last four weeks are then measured again. */
export const SCHEMA = 1;
export const WEEKS = 4;
export const LABEL = "cd-scorecard";
export const TITLE = "Delivery scorecard";
const BODY_MARKER = "<!-- cd-kit:scorecard -->";
const BOT = "github-actions[bot]";
/** The step of deploy-cloudflare.yml that runs when a version was taken back from users (tests/scorecard.sh checks the name). */
export const ROLLBACK_STEP = "Users had the failed version";
const OWN_SCRIPT = "Deploy with the deploy:ci script";
const DAY = 86_400_000;
/** GITHUB_TOKEN may make 1,000 requests an hour in a repository, shared by all its workflows. */
const ENOUGH_REQUESTS = 500;

// --- weeks and numbers ----------------------------------------------------------------

const time = (value) => new Date(value).getTime();
const minutes = (ms) => Math.round(ms / 6000) / 10;

/** The ISO week a Monday starts, such as 2026-W52. */
export function weekName(monday) {
	const thursday = new Date(time(monday) + 3 * DAY);
	const first = Date.UTC(thursday.getUTCFullYear(), 0, 1);
	const number = Math.floor((thursday.getTime() - first) / DAY / 7) + 1;
	return `${thursday.getUTCFullYear()}-W${String(number).padStart(2, "0")}`;
}

/** The last complete weeks, the newest first. `to` is the next Monday, so it does not belong to the week. */
export function lastWeeks(now, count = WEEKS) {
	const today = new Date(now);
	const midnight = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
	const monday = midnight - ((today.getUTCDay() + 6) % 7) * DAY;
	return Array.from({ length: count }, (_, i) => {
		const from = monday - (i + 1) * 7 * DAY;
		return { week: weekName(from), from, to: from + 7 * DAY };
	});
}

export function median(values) {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const half = sorted.length >> 1;
	return Math.round((sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2) * 10) / 10;
}

const spread = (values) => ({ median: median(values), n: values.length });

// --- what one run of cd.yml says --------------------------------------------------------

const failedJob = (job) => job.conclusion === "failure" || job.conclusion === "timed_out";
const passedStep = (job, names) => (job.steps ?? []).find((s) => names.includes(s.name) && s.conclusion === "success");
const isDeployJob = (job) => / \/ deploy$/.test(job.name);
/** From the first start to the last end, or null when none of them passed. */
function span(jobs) {
	const done = jobs.filter((j) => j.conclusion === "success" && j.started_at && j.completed_at);
	return done.length === 0 ? null : minutes(Math.max(...done.map((j) => time(j.completed_at))) - Math.min(...done.map((j) => time(j.started_at))));
}

/** Names come from workflow files, which a pull request can change: they are shown as code and nothing else. */
export const plain = (name) => String(name).replace(/[`\r\n<>|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);

/** `jobs` holds every attempt: a deploy that failed and passed on the second try did fail. */
export function readRun(run, jobs) {
	const deployJobs = jobs.filter(isDeployJob);
	const live = jobs.map((job) => passedStep(job, DEPLOY_STEPS)?.completed_at).filter(Boolean);
	const failedDeploys = deployJobs.filter(failedJob);
	const failures = jobs.filter((job) => failedJob(job) && job.name !== "gate").map((job) => {
		const step = (job.steps ?? []).find((s) => s.conclusion === "failure")?.name;
		return plain(`${job.name.replace(/ \([^)]*\)$/, "")}${step ? ` › ${step}` : ""}`);
	});
	const ends = jobs.map((j) => j.completed_at).filter(Boolean).map(time);
	const failedEnds = jobs.filter(failedJob).map((j) => j.completed_at).filter(Boolean).map(time);
	const ci = jobs.filter((job) => job.name === "ci" || job.name.startsWith("ci / "));
	const gate = jobs.filter((job) => job.name === "gate" && job.conclusion === "success");
	return {
		id: run.id,
		sha: run.head_sha,
		created: time(run.created_at),
		// The time of the commit it ran on, to know which merges a deploy contains.
		commit: time(run.head_commit?.timestamp ?? run.created_at),
		pull: run.event === "pull_request",
		ended: ends.length ? Math.max(...ends) : time(run.updated_at),
		passed: run.conclusion === "success",
		failed: failedEnds.length > 0 || failedJob(run),
		failedAt: failedEnds.length ? Math.min(...failedEnds) : time(run.updated_at),
		live: live.length ? Math.min(...live.map(time)) : null,
		deployFailed: failedDeploys.length > 0,
		rolledBack: failedDeploys.some((job) => passedStep(job, [ROLLBACK_STEP])),
		// The repository's own deploy script, or a cd-kit without the step: nothing says whether users had it.
		rollbackUnknown: failedDeploys.some((job) => {
			const steps = job.steps ?? [];
			const broke = (name) => steps.some((s) => s.name === name && s.conclusion === "failure");
			return broke(OWN_SCRIPT) || (broke("Dark deploy") && !steps.some((s) => s.name === ROLLBACK_STEP));
		}),
		failures: [...new Set(failures)],
		gateAt: gate.length ? Math.min(...gate.map((j) => time(j.completed_at))) : null,
		// Only a first attempt that passed: a second one has the hours in between in it.
		times: run.run_attempt === 1 && run.conclusion === "success" && span(ci) !== null
			? {
					checks: span(ci),
					review: span(jobs.filter((job) => job.name.startsWith("review / "))),
					wait: minutes(Math.max(0, Math.min(...ci.filter((j) => j.started_at && j.conclusion === "success").map((j) => time(j.started_at) - time(j.created_at))))),
					gate: gate.length ? minutes(Math.max(...gate.map((j) => time(j.completed_at))) - time(run.created_at)) : null,
				}
			: null,
	};
}

// --- one week ---------------------------------------------------------------------------

const isBot = (user) => user?.type === "Bot" || /\[bot\]$/.test(user?.login ?? "");
/** Production deploys that contain a merge: the branch only moves forward, so a later commit has it. */
const contains = (deploy, pull) => deploy.sha === pull.merge_commit_sha || deploy.commit > time(pull.merged_at);

/**
 * The snapshot of one week. A part that could not be read arrives as null and leaves as null.
 * @param {{
 *   repository: string, week: { week: string, from: number, to: number }, now: number,
 *   runs: ReturnType<typeof readRun>[],     every run of the week, and of production until now
 *   pulls: object[] | null,                 merged pull requests of the week, each with `commits`
 *                                           (without merge commits; null when unknown) and `gated`
 *   fixed: number[] | null, halted: number[] | null, flags?: { name: string, since: string | null }[] | null,
 * }} data
 */
export function measure({ repository, week, now, runs, pulls, fixed, halted, flags }) {
	const inWeek = (at) => at >= week.from && at < week.to;
	const own = runs.filter((run) => inWeek(run.created));
	const production = runs.filter((run) => !run.pull).sort((a, b) => a.created - b.created);
	const deploys = production.filter((run) => run.live !== null).sort((a, b) => a.live - b.live);
	const red = own.filter((run) => !run.pull && run.failed);

	// One streak of failures is one incident, from its first failure to the next run that passed.
	const recoveries = [];
	let stillRed = false;
	let since = null;
	for (const run of production) {
		if (run.failed && since === null) since = { at: run.failedAt, counts: inWeek(run.created) };
		if (run.passed && since !== null) {
			if (since.counts) recoveries.push(minutes(Math.max(0, run.ended - since.at)));
			since = null;
		}
	}
	if (since?.counts) stillRed = true;

	let waiting = 0;
	const lead = { people: [], bots: [] };
	const toLive = [];
	for (const pull of pulls ?? []) {
		const deploy = deploys.find((d) => contains(d, pull));
		if (!deploy) {
			waiting++;
			continue;
		}
		lead[isBot(pull.user) ? "bots" : "people"].push(minutes(deploy.live - time(pull.created_at)));
		toLive.push(minutes(Math.max(0, deploy.live - time(pull.merged_at))));
	}

	const live = deploys.filter((run) => inWeek(run.live));
	const failedDeploys = own.filter((run) => run.deployFailed);
	const rolledBack = failedDeploys.some((run) => run.rollbackUnknown) ? null : failedDeploys.filter((run) => run.rolledBack).map((run) => run.id);
	const reverted = pulls && pulls.filter((pull) => /^revert\b/i.test(pull.title)).map((pull) => pull.number);
	const commits = pulls?.every((pull) => pull.commits !== null) ? pulls.map((pull) => pull.commits) : null;
	const allCommits = commits?.reduce((sum, n) => sum + n, 0);
	const times = own.filter((run) => run.pull && run.times).map((run) => run.times);
	const of = (key) => spread(times.map((t) => t[key]).filter((v) => v !== null));

	const failing = new Map();
	for (const run of own) for (const name of run.failures) failing.set(name, (failing.get(name) ?? 0) + 1);

	return {
		schema: SCHEMA,
		repository,
		week: week.week,
		from: new Date(week.from).toISOString().slice(0, 10),
		to: new Date(week.to - DAY).toISOString().slice(0, 10),
		measured_at: new Date(now).toISOString(),
		// Nothing about it can change any more. Until then the next run measures it again.
		final: pulls !== null && commits !== null && fixed !== null && halted !== null && waiting === 0 && !stillRed,
		deploys: live.length,
		merged_pull_requests: pulls && { people: pulls.filter((p) => !isBot(p.user)).length, bots: pulls.filter((p) => isBot(p.user)).length, not_live_yet: waiting },
		opened_to_live_minutes: pulls && { people: spread(lead.people), bots: spread(lead.bots) },
		merged_to_live_minutes: pulls && spread(toLive),
		commits_per_pull_request: commits && spread(commits),
		deploys_per_commit: commits && (allCommits ? Math.round((live.length / allCommits) * 100) / 100 : undefined),
		ci_minutes: { checks: of("checks"), ai_review: of("review"), runner_wait: of("wait"), push_to_gate: of("gate") },
		failed_deploys: failedDeploys.map((run) => run.id),
		rollbacks: rolledBack,
		reverted_pull_requests: reverted,
		change_failure_rate: rolledBack && reverted && (live.length ? Math.round(((rolledBack.length + reverted.length) / live.length) * 100) / 100 : undefined),
		recovery_minutes: { ...spread(recoveries), still_red: stillRed },
		failed_production_runs: red.map((run) => run.id),
		merged_without_gate: pulls?.every((pull) => pull.gated !== null) ? pulls.filter((pull) => !pull.gated).map((pull) => pull.number) : null,
		ai_fixer_pull_requests: fixed,
		needs_human_pull_requests: halted,
		top_failures: [...failing].map(([name, count]) => ({ name, runs: count })).sort((a, b) => b.runs - a.runs || a.name.localeCompare(b.name)).slice(0, 5),
		...(flags === undefined ? {} : { flags }),
	};
}

// --- the history: one comment per week ----------------------------------------------------

const marker = (week) => `<!-- cd-kit:scorecard week=${week} -->`;
const count = (value, one, many = `${one}s`) => `${value} ${value === 1 ? one : many}`;

export function historyComment(snapshot, url) {
	const lead = snapshot.opened_to_live_minutes?.people;
	const says = [
		count(snapshot.deploys, "deploy"),
		lead?.n ? `${duration(lead.median)} from opened to live` : null,
		snapshot.failed_deploys.length ? count(snapshot.failed_deploys.length, "failed deploy") : null,
	].filter(Boolean);
	return [
		marker(snapshot.week),
		`**${snapshot.week}** (${snapshot.from} to ${snapshot.to}): ${says.join(", ")}`,
		"",
		...toLookAt(snapshot, url),
		"",
		"<details><summary>The week as JSON</summary>",
		"",
		"```json",
		JSON.stringify(snapshot, null, 2),
		"```",
		"",
		"</details>",
	].join("\n");
}

/** The snapshot in a comment, or null. Anyone may write a comment in a public repository, so only the bot's count. */
export function readSnapshot(comment) {
	if (comment.user?.login !== BOT) return null;
	const text = String(comment.body ?? "").replace(/\r\n/g, "\n");
	const week = text.match(/^<!-- cd-kit:scorecard week=(\d{4}-W\d{2}) -->\n/)?.[1];
	const json = text.match(/\n```json\n([\s\S]*?)\n```\n/)?.[1];
	if (!week || !json) return null;
	try {
		const snapshot = JSON.parse(json);
		return snapshot?.week === week ? snapshot : null;
	} catch {
		return null;
	}
}

/** Which of the last weeks to measure now: those without a snapshot, and those still open. */
export const toMeasure = (weeks, known, started) =>
	weeks.filter((w) => w.to > started && !(known.get(w.week)?.final === true && known.get(w.week).schema === SCHEMA));

// --- the issue ------------------------------------------------------------------------------

export function duration(value) {
	if (value < 90) return `${value < 10 ? value : Math.round(value)} min`;
	return value < 48 * 60 ? `${Math.round(value / 6) / 10} h` : `${Math.round(value / 144) / 10} days`;
}

const NONE = "–";
const UNKNOWN = "unknown";
const shown = (value, format) => (value === null ? UNKNOWN : value === undefined ? NONE : format(value));
const spreadOf = (pick, format = duration) => ({
	text: (s) => shown(pick(s), (v) => (v.n ? format(v.median) : NONE)),
	// Fewer than three say nothing about a trend.
	value: (s) => (pick(s)?.n >= 3 ? pick(s).median : null),
	least: 0.5,
});
const length = (pick) => ({ text: (s) => shown(pick(s), (v) => String(v.length)), value: (s) => pick(s)?.length ?? null });
const percent = (value) => `${Math.round(value * 100)}%`;

/** `better` says which way is good; without it the row has no arrow. */
const ROWS = [
	["**Flow**"],
	["Deploys", { text: (s) => String(s.deploys), value: () => null }],
	["Merged: people and agents / bots", { text: (s) => shown(s.merged_pull_requests, (v) => `${v.people} / ${v.bots}${v.not_live_yet ? ` (${v.not_live_yet} not live yet)` : ""}`), value: () => null }],
	["Opened to live, people and agents", spreadOf((s) => s.opened_to_live_minutes && s.opened_to_live_minutes.people), "less"],
	["Opened to live, bots", spreadOf((s) => s.opened_to_live_minutes && s.opened_to_live_minutes.bots), "less"],
	["Merged to live", spreadOf((s) => s.merged_to_live_minutes), "less"],
	["Commits per pull request", spreadOf((s) => s.commits_per_pull_request, String), "less"],
	["Deploys per commit", { text: (s) => shown(s.deploys_per_commit, String), value: (s) => (s.deploys_per_commit == null ? null : Math.min(1, s.deploys_per_commit)) }, "more"],
	["**CI on pull requests**"],
	["Checks", spreadOf((s) => s.ci_minutes.checks), "less"],
	["AI review", spreadOf((s) => s.ci_minutes.ai_review), "less"],
	["Wait for a runner", spreadOf((s) => s.ci_minutes.runner_wait), "less"],
	["Push to green gate", spreadOf((s) => s.ci_minutes.push_to_gate), "less"],
	["**Stability**"],
	["Failed deploys", length((s) => s.failed_deploys), "less"],
	["Rolled back, users had it", length((s) => s.rollbacks), "less"],
	["Change failure rate", { text: (s) => shown(s.change_failure_rate, percent), value: (s) => s.change_failure_rate ?? null }, "less"],
	["Time to recover", { text: (s) => (s.recovery_minutes.still_red ? "still red" : s.recovery_minutes.n ? duration(s.recovery_minutes.median) : NONE), value: () => null }],
	["**Friction**"],
	["Merged without a green gate", length((s) => s.merged_without_gate), "less"],
	["Fixed by the AI fixer", length((s) => s.ai_fixer_pull_requests)],
	["Handed to a person (`needs-human`)", length((s) => s.needs_human_pull_requests), "less"],
];

/** ▲ better or ▼ worse than the week before: from a tenth on, and for times from half a minute on. */
export function trend(now, before, better, least = 0) {
	if (!better || now === null || before === null || now === before || Math.abs(now - before) < least) return "";
	if (before !== 0 && Math.abs(now - before) / Math.abs(before) < 0.1) return "";
	return now < before === (better === "less") ? " ▲" : " ▼";
}

const dayMonth = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** What failed or needed a person in a week, with links. */
function toLookAt(snapshot, url) {
	const run = (id) => `[run ${id}](${url}/actions/runs/${id})`;
	const pull = (number) => `#${number}`;
	const items = [
		["Failed runs on the production branch", snapshot.failed_production_runs, run],
		["Rolled back", snapshot.rollbacks, run],
		["Reverted by", snapshot.reverted_pull_requests, pull],
		["Merged without a green gate", snapshot.merged_without_gate, pull],
		["Handed to a person", snapshot.needs_human_pull_requests, pull],
	].filter(([, list]) => list?.length);
	const lines = items.map(([name, list, link]) => `- **${name}:** ${list.slice(0, 20).map(link).join(", ")}${list.length > 20 ? ` and ${list.length - 20} more` : ""}`);
	if (snapshot.top_failures.length) lines.push("- **Failed most often:**", ...snapshot.top_failures.map((f) => `  - \`${f.name}\` in ${count(f.runs, "run")}`));
	return lines;
}

/** @param {object[]} snapshots the newest first, at least one */
export function issueBody(snapshots, { url, panel = "", now }) {
	const [newest] = snapshots;
	const lines = [
		BODY_MARKER,
		"How far this repository is with continuous deployment. [cd-kit](https://github.com/hashorva/cd-kit#scorecardyml-experimental) rewrites this text every Monday, so edits get lost.",
		"",
		`| Week, medians | ${snapshots.map((s) => `${s.week.slice(5)}, from ${dayMonth(s.from)}`).join(" | ")} |`,
		`|---|${snapshots.map(() => "---|").join("")}`,
	];
	for (const [name, row, better] of ROWS) {
		if (!row) {
			lines.push(`| ${name} |${snapshots.map(() => " |").join("")}`);
			continue;
		}
		const cells = snapshots.map((s, i) => `${row.text(s)}${snapshots[i + 1] ? trend(row.value(s), row.value(snapshots[i + 1]), better, row.least) : ""}`);
		lines.push(`| ${name} | ${cells.join(" | ")} |`);
	}
	lines.push("", `▲ better and ▼ worse than the week before, from 10% on (times: from half a minute on). ${NONE} means there was nothing to measure.`);

	const look = toLookAt(newest, url);
	lines.push("", `## To look at in ${newest.week.slice(5)}`, "", ...(look.length ? look : ["Nothing failed."]));

	if (newest.flags !== undefined) {
		lines.push("", "## Flags in the code", "");
		if (newest.flags === null) lines.push(`The list is ${UNKNOWN} this week.`);
		else for (const flag of newest.flags) lines.push(`- \`${flag.name}\`: ${flag.since ? count(Math.max(0, Math.floor((now - time(flag.since)) / DAY)), "day") : UNKNOWN}`);
		lines.push("", `GitHub knows how long a flag is in \`flags.json\`, not who has the feature.${panel ? ` That is on the [features page](https://${panel}).` : ""}`);
	}

	lines.push(
		"",
		"<details><summary>What the numbers mean</summary>",
		"",
		"- **Opened to live:** from opening the pull request to the first deploy that contains it. With the deploys, the change failure rate and the time to recover, these are the four DORA metrics.",
		"- **Deploys per commit:** deploys against the commits of the merged pull requests, without merge commits. Close to 1 means that nothing piles up.",
		"- **Change failure rate:** rollbacks and reverted pull requests against deploys. A bug that nobody reverted is not in it.",
		"- **Time to recover:** from the first failed run on the production branch to the next one that passed.",
		"- **Fixed by the AI fixer:** pull requests it pushed a fix to. **Handed to a person:** pull requests that got the label `needs-human`, also when it is gone now.",
		"- **History:** each comment below holds one week as JSON.",
		"",
		"</details>",
		"",
		`Updated ${new Date(now).toISOString().slice(0, 10)}.`,
	);
	return lines.join("\n");
}

// --- GitHub -----------------------------------------------------------------------------------

/** Runs `work` on each item, five at a time, and keeps the order. */
async function each(items, work) {
	const results = new Array(items.length);
	let next = 0;
	await Promise.all(Array.from({ length: Math.min(5, items.length) }, async () => {
		while (next < items.length) {
			const i = next++;
			results[i] = await work(items[i]);
		}
	}));
	return results;
}

/** Everything the weeks need. Lists are read once, jobs only when a week asks for them. */
export function reader(env, { branch, workflow }) {
	const gh = github(env);
	const repo = `/repos/${env.GITHUB_REPOSITORY}`;
	let requests = 0;
	const get = (path) => retry(() => {
		requests++;
		return gh.request("GET", path);
	});
	/** Pages of a list, the newest first, until `done` says that the rest is older. */
	const pages = async (path, done, items = (data) => data) => {
		const all = [];
		for (let page = 1; page <= 50; page++) {
			const found = items(await get(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`));
			all.push(...found);
			if (found.length < 100 || done?.(found.at(-1))) return all;
		}
		throw new Error(`${path.split("?")[0]} has more than 5,000 entries for these weeks`);
	};
	/** GitHub returns at most 1,000 runs for one question, so it is asked for a week at a time. */
	const listRuns = async (from, to) => {
		const found = new Map();
		for (let start = from; start < to; start += 7 * DAY) {
			const range = `${new Date(start).toISOString().slice(0, 19)}Z..${new Date(Math.min(start + 7 * DAY, to)).toISOString().slice(0, 19)}Z`;
			for (let page = 1, seen = 0; ; page++) {
				const data = await get(`${repo}/actions/workflows/${workflow}/runs?created=${encodeURIComponent(range)}&per_page=100&page=${page}`);
				for (const run of data.workflow_runs) found.set(run.id, run);
				seen += data.workflow_runs.length;
				if (seen >= data.total_count || data.workflow_runs.length === 0) break;
				if (page === 10) throw new Error(`more than 1,000 runs of ${workflow} between ${range}`);
			}
		}
		return [...found.values()];
	};
	const jobsOf = new Map();
	const readRunOnce = (run) => {
		if (!jobsOf.has(run.id)) {
			jobsOf.set(run.id, pages(`${repo}/actions/runs/${run.id}/jobs?filter=all`, null, (data) => data.jobs).then((jobs) => readRun(run, jobs)));
		}
		return jobsOf.get(run.id);
	};
	return {
		gh,
		repo,
		requests: () => requests,
		started: async () => time((await get(`${repo}/actions/workflows/${workflow}`)).created_at),
		listRuns,
		readRunOnce,
		mergedPulls: (from) => pages(`${repo}/pulls?state=closed&base=${encodeURIComponent(branch)}&sort=updated&direction=desc`, (last) => time(last.updated_at) < from).then((all) => all.filter((p) => p.merged_at)),
		/** Commits of a pull request, without the ones that only merge the base into it. */
		commits: async (number) => (await pages(`${repo}/pulls/${number}/commits`)).filter((c) => c.parents.length < 2).length,
		/** Did `gate` pass on its last commit before the merge? */
		gated: async (pull, runs) => {
			const passed = async (list) => (await each(list.filter((run) => run.status === "completed" && run.conclusion !== "cancelled"), readRunOnce)).some((run) => run.gateAt !== null && run.gateAt <= time(pull.merged_at));
			if (await passed(runs.filter((run) => run.head_sha === pull.head.sha))) return true;
			const more = await get(`${repo}/actions/workflows/${workflow}/runs?head_sha=${pull.head.sha}&per_page=100`);
			return passed(more.workflow_runs);
		},
		comments: (from) => pages(`${repo}/issues/comments?sort=created&direction=desc`, (last) => time(last.created_at) < from),
		events: (from) => pages(`${repo}/issues/events`, (last) => time(last.created_at) < from),
		/** The flags in flags.json, and the day each one came in. */
		flags: async (known) => {
			const read = async (ref) => {
				try {
					const file = JSON.parse(await retry(() => {
						requests++;
						return gh.request("GET", `${repo}/contents/flags.json?ref=${encodeURIComponent(ref)}`, { accept: "application/vnd.github.raw+json" });
					}));
					// A repository may have a flags.json of its own: cd-kit's names an issue for each flag.
					return Object.keys(file).filter((name) => Number.isInteger(file[name]?.issue));
				} catch (error) {
					if (error.status === 404) return null;
					throw error;
				}
			};
			const names = await read(branch);
			if (!names?.length) return undefined;
			const since = new Map(known.filter((f) => f.since).map((f) => [f.name, f.since]));
			if (names.some((name) => !since.has(name))) {
				const history = (await pages(`${repo}/commits?sha=${encodeURIComponent(branch)}&path=flags.json`)).reverse();
				for (const commit of history.slice(-100)) {
					if (names.every((name) => since.has(name))) break;
					for (const name of (await read(commit.sha)) ?? []) if (names.includes(name) && !since.has(name)) since.set(name, commit.commit.committer.date);
				}
			}
			return names.map((name) => ({ name, since: since.get(name) ?? null })).sort((a, b) => String(a.since).localeCompare(String(b.since)));
		},
	};
}

/** What could not be read is null, and the log says why. */
async function maybe(what, read) {
	try {
		return await read();
	} catch (error) {
		console.log(`::warning::Scorecard: ${what} could not be read, so it is "${UNKNOWN}" this time (${message(error)})`);
		return null;
	}
}

const numberOf = (url) => Number(String(url).split("/").pop());
const distinct = (numbers) => [...new Set(numbers)].sort((a, b) => a - b);

async function measureWeeks(api, weeks, { repository, now, started, knownFlags }) {
	const oldest = Math.min(...weeks.map((w) => w.from));
	// Two weeks earlier: a pull request merged on a Monday was checked before.
	const runs = (await api.listRuns(oldest - 14 * DAY, now)).filter((run) => run.status === "completed");
	const production = (run) => run.event !== "pull_request";
	const pulls = await maybe("the merged pull requests", () => api.mergedPulls(oldest));
	const comments = await maybe("the comments of the AI fixer", () => api.comments(oldest));
	const events = await maybe("the labels", () => api.events(oldest));
	const flags = await maybe("flags.json", () => api.flags(knownFlags));
	const snapshots = [];
	for (const [i, week] of weeks.entries()) {
		if (i > 0 && api.requests() > ENOUGH_REQUESTS) {
			console.log(`::notice::Scorecard: ${weeks.length - i} older week(s) follow in the next run, to leave requests for the other workflows`);
			break;
		}
		const inWeek = (at) => time(at) >= week.from && time(at) < week.to;
		const read = await each(runs.filter((run) => (production(run) ? time(run.created_at) >= week.from : inWeek(run.created_at) && run.conclusion !== "cancelled")), api.readRunOnce);
		const merged = pulls && await each(pulls.filter((p) => inWeek(p.merged_at) && time(p.merged_at) >= started), async (pull) => ({
			...pull,
			commits: await maybe(`the commits of #${pull.number}`, () => api.commits(pull.number)),
			gated: await maybe(`the gate of #${pull.number}`, () => api.gated(pull, runs)),
		}));
		const fixes = comments?.filter((c) => c.user?.login === BOT && inWeek(c.created_at) && readFixerMarker(c.body)?.result === "pushed").map((c) => numberOf(c.issue_url));
		const halts = events?.filter((e) => e.event === "labeled" && e.label?.name === HALT_LABEL && e.issue?.pull_request && inWeek(e.created_at)).map((e) => e.issue.number);
		snapshots.push(measure({ repository, week, now, runs: read, pulls: merged, fixed: fixes ? distinct(fixes) : null, halted: halts ? distinct(halts) : null, ...(i === 0 && flags !== undefined ? { flags } : {}) }));
	}
	return snapshots;
}

const PIN = "mutation($id: ID!) { pinIssue(input: { issueId: $id }) { issue { number } } }";

async function findIssue(api) {
	const issues = await api.gh.list(`${api.repo}/issues?labels=${LABEL}&state=all&sort=created&direction=asc`);
	return issues.find((issue) => issue.user?.login === BOT && String(issue.body ?? "").startsWith(BODY_MARKER));
}

async function createIssue(api, body) {
	await api.gh.request("POST", `${api.repo}/labels`, { body: { name: LABEL, color: "0E8A16", description: "The weekly delivery scorecard (cd-kit)" } }).catch((error) => {
		if (error.status !== 422) throw error; // it exists
	});
	const issue = await api.gh.request("POST", `${api.repo}/issues`, { body: { title: TITLE, body, labels: [LABEL] } });
	try {
		await retry(() => api.gh.graphql(PIN, { id: issue.node_id }));
	} catch (error) {
		console.log(`::notice::Scorecard: could not pin issue #${issue.number}, so pin it by hand once (${message(error)})`);
	}
	return issue;
}

/** @param {Record<string, string | undefined>} env */
export async function main(env = process.env) {
	const branch = env.PRODUCTION_BRANCH || "main";
	const workflow = env.WORKFLOW || "cd.yml";
	const now = env.SCORECARD_NOW ? time(env.SCORECARD_NOW) : Date.now();
	const api = reader(env, { branch, workflow });
	const started = await api.started();
	const weeks = lastWeeks(now, Number(env.WEEKS) || WEEKS);
	const issue = await findIssue(api);
	const comments = issue ? await api.gh.list(`${api.repo}/issues/${issue.number}/comments`) : [];
	const known = new Map();
	const commentOf = new Map();
	for (const comment of comments) {
		const snapshot = readSnapshot(comment);
		if (!snapshot || known.has(snapshot.week)) continue;
		known.set(snapshot.week, snapshot);
		commentOf.set(snapshot.week, comment.id);
	}
	const open = toMeasure(weeks, known, started);
	const knownFlags = [...known.values()].flatMap((s) => s.flags ?? []);
	const measured = open.length ? await measureWeeks(api, open, { repository: env.GITHUB_REPOSITORY, now, started, knownFlags }) : [];
	for (const snapshot of measured) {
		// Measured again: the flags of an older week cannot be read any more, so they stay.
		const before = known.get(snapshot.week)?.flags;
		if (snapshot.flags === undefined && before !== undefined) snapshot.flags = before;
		known.set(snapshot.week, snapshot);
	}
	const shownWeeks = weeks.map((w) => known.get(w.week)).filter((s) => s?.schema === SCHEMA);
	if (shownWeeks.length === 0) {
		console.log(`::notice::Scorecard: ${workflow} has no complete week yet, so there is nothing to show until next Monday`);
		return;
	}
	const url = `${env.GITHUB_SERVER_URL || "https://github.com"}/${env.GITHUB_REPOSITORY}`;
	const body = issueBody(shownWeeks, { url, panel: env.PANEL, now });
	if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${body}\n`);
	console.log(`${measured.length} week(s) measured with ${api.requests()} requests: ${measured.map((s) => `${s.week}${s.final ? "" : " (still open)"}`).join(", ") || "none"}`);
	if (env.SCORECARD_DRY_RUN) {
		console.log(body);
		for (const snapshot of measured) console.log(JSON.stringify(snapshot));
		return;
	}
	const target = issue ?? await createIssue(api, body);
	// The oldest week first, so that the comments are in order.
	for (const snapshot of [...measured].reverse()) {
		const id = commentOf.get(snapshot.week);
		const text = { body: historyComment(snapshot, url) };
		await retry(() => (id ? api.gh.request("PATCH", `${api.repo}/issues/comments/${id}`, { body: text }) : api.gh.request("POST", `${api.repo}/issues/${target.number}/comments`, { body: text })));
	}
	if (issue) await retry(() => api.gh.request("PATCH", `${api.repo}/issues/${issue.number}`, { body: { body, state: "open" } }));
	console.log(`Scorecard: ${url}/issues/${target.number}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.log(`::error::Scorecard: ${message(error)}`);
		process.exitCode = 1;
	});
}
