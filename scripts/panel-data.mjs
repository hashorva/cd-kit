// What the features page knows about each feature besides the state of its flag: its issue on GitHub (labels,
// milestone, epic, what it waits for, the pull requests that mention it) and what happened to the flag. All of
// it is there to be read, so nothing here stops a run: what could not be read is named on the page.
//
// The page itself uses `events` and `shares` for a flag that changed since the run, so this file uses nothing
// of Node.

import { message, retry } from "./retry.mjs";

const AT_ONCE = 5;
/** Features without a flag that are read. Each costs two or three questions, and a run may ask 1,000 an hour. */
const PLANNED = 60;

const asIssue = (issue) => ({ number: issue.number, title: issue.title, done: issue.state === "closed", url: issue.html_url });

/** What happened to a flag, from its state after each change. */
export function events({ states, whole }) {
	const list = [];
	let before = null;
	for (const now of states) {
		// A change in the Cloudflare dashboard leaves the name of whoever last used the page on the flag.
		const by = now.meta.by !== undefined && JSON.stringify(now.meta) !== JSON.stringify(before?.meta) ? now.meta.by : "";
		const add = (kind, more) => list.push({ at: now.at, kind, ...(by && { by }), ...more });
		if (!before && whole) add("created");
		if (before && now.disabled !== before.disabled) add(now.disabled ? "disabled" : "enabled");
		const had = before ? before.users : whole ? 0 : now.users;
		const { verdict } = now.meta;
		const said = ["ok", "broken"].includes(verdict) && (before ? now.meta.verdict_at !== before.meta.verdict_at : whole);
		if (said) add(verdict, verdict === "broken" && { ...(had > 0 && now.users === 0 && { taken: true }), ...(now.meta.note && { note: now.meta.note }) });
		if (said && verdict === "broken") {
			before = now; // that says that users lost it
			continue;
		}
		if (now.users === null && had !== null) add("rules");
		else if (now.users !== null && now.users !== had) add(now.users > (had ?? 0) ? "release" : "reduce", { users: now.users });
		before = now;
	}
	return list;
}

/** Who had it since when: { at, users, broken }, one entry for each change of these. */
export function shares({ states }) {
	const list = [];
	for (const { at, users, disabled, meta } of states) {
		const next = { at, users: disabled ? 0 : users, broken: disabled || meta.verdict === "broken" };
		if (next.users !== list.at(-1)?.users || next.broken !== list.at(-1)?.broken) list.push(next);
	}
	return list;
}

/** The pull requests and issues that mention an issue, from its timeline. */
export function mentions(timeline, { repository, name, flagsOf }) {
	const seen = new Map();
	for (const { event, source } of timeline) {
		const issue = source?.issue;
		if (event !== "cross-referenced" || !issue || !issue.html_url.startsWith(`https://github.com/${repository}/`)) continue;
		const pr = issue.pull_request;
		seen.set(issue.number, {
			...asIssue(issue),
			...(pr && { pr: true, state: pr.merged_at ? "merged" : issue.state === "closed" ? "closed" : issue.draft ? "draft" : "open", at: pr.merged_at ?? undefined, flagged: flagsOf(issue.body).includes(name) || undefined }),
		});
	}
	const all = [...seen.values()].sort((a, b) => b.number - a.number);
	return { prs: all.filter((i) => i.pr).map(({ pr, done, ...rest }) => rest), issues: all.filter((i) => !i.pr) };
}

export async function context(features, { gh, engine, repository, flagsOf }) {
	const missing = [];
	/** One reason for each part is enough. */
	const attempt = async (part, read, otherwise) => {
		try {
			return await read();
		} catch (error) {
			if (!missing.some((m) => m.part === part)) missing.push({ part, why: message(error) });
			return otherwise;
		}
	};
	const get = (path) => retry(() => gh.request("GET", path));
	const list = (path, pages = 3) => retry(() => gh.list(path, pages));

	const epics = new Map();
	const epicOf = (url) => {
		if (!url) return null;
		const path = url.replace(/^.*?(?=\/repos\/)/, "");
		if (!epics.has(path)) {
			epics.set(path, get(path).then((issue) => ({ ...asIssue(issue), closed: issue.sub_issues_summary?.completed ?? 0, all: issue.sub_issues_summary?.total ?? 0 })));
		}
		return epics.get(path);
	};

	const fromGitHub = async ({ name, issue: number }, given) => {
		const path = `/repos/${repository}/issues/${number}`;
		const issue = given ?? await get(path);
		const waits = issue.issue_dependencies_summary ?? {};
		const [epic, steps, blockedBy, blocks, timeline] = await Promise.all([
			epicOf(issue.parent_issue_url),
			issue.sub_issues_summary?.total > 0 ? list(`${path}/sub_issues`) : [],
			waits.total_blocked_by > 0 ? list(`${path}/dependencies/blocked_by`) : [],
			waits.total_blocking > 0 ? list(`${path}/dependencies/blocking`) : [],
			list(`${path}/timeline`, 5),
		]);
		const { milestone } = issue;
		const { prs, issues } = mentions(timeline, { repository, name, flagsOf });
		return {
			title: issue.title,
			closed: issue.state === "closed",
			labels: issue.labels.map((l) => ({ name: l.name, color: l.color })),
			people: issue.assignees.map((person) => person.login),
			milestone: milestone && { title: milestone.title, url: milestone.html_url, due: milestone.due_on?.slice(0, 10), closed: milestone.closed_issues, all: milestone.open_issues + milestone.closed_issues },
			epic,
			steps: steps.map(asIssue),
			blockedBy: blockedBy.map(asIssue),
			blocks: blocks.map(asIssue),
			prs,
			mentions: issues,
		};
	};

	// What is planned: the open issues of GitHub's own type "Feature" that have no flag yet.
	const typed = await attempt("Planned features", () => list(`/repos/${repository}/issues?state=open&type=Feature`).catch((error) => {
		if (error.status === 422) return []; // only organizations have types
		throw error;
	}), []);
	const planned = typed.filter((issue) => !issue.pull_request && !features.some((f) => f.issue === issue.number));
	if (planned.length > PLANNED) missing.push({ part: `${planned.length - PLANNED} of ${planned.length} planned features`, why: `it reads the newest ${PLANNED}` });
	const plans = [];
	for (let i = 0; i < Math.min(PLANNED, planned.length); i += AT_ONCE) {
		plans.push(...await Promise.all(planned.slice(i, Math.min(PLANNED, i + AT_ONCE)).map(async (issue) => {
			const plan = { name: `#${issue.number}`, planned: true, what: "", issue: issue.number, title: issue.title };
			return { ...plan, ...await attempt("Issues and pull requests", () => fromGitHub(plan, issue), {}) };
		})));
	}

	const full = [];
	for (let i = 0; i < features.length; i += AT_ONCE) {
		full.push(...await Promise.all(features.slice(i, i + AT_ONCE).map(async (feature) => {
			const [github, history] = await Promise.all([
				attempt("Issues and pull requests", () => fromGitHub(feature), {}),
				attempt("History of the flags", () => engine.history(feature.name), { states: [] }),
			]);
			return { ...feature, ...github, events: events(history), shares: shares(history) };
		})));
	}
	return { repository, at: Date.now(), features: [...full, ...plans], missing };
}
