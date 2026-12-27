// What the features page works out from its data, without any markup. A feature is what scripts/panel-data.mjs
// saved about it, with the state that live.mjs read. `failed` says why there is none.

import { SHARES } from "../scripts/flag-rules.mjs";
import { expected } from "../scripts/leaks.mjs";

const DAY = 86_400_000;

/** First what waits for a person, then what is on its way, then what is done. */
export const STAGES = {
	test: { name: "To test", hint: "Live, but hidden. Try it on the real site." },
	broken: { name: "Broken", hint: "Hidden from users until a fix is live and tested." },
	ok: { name: "Ready to release", hint: "It works in production. Users don't have it yet." },
	releasing: { name: "Releasing", hint: "Some users have it." },
	building: { name: "Being built", hint: "It has pull requests, and no flag yet." },
	planned: { name: "Planned", hint: "An open issue of type Feature. Nobody has started it." },
	live: { name: "Live", hint: "Everyone has it." },
	remove: { name: "To clean up", hint: "Everyone has had it for two weeks. The flag can leave the code." },
	other: { name: "Needs a look", hint: "Its state could not be read, or was changed by hand." },
};

export function stageOf(feature) {
	if (feature.planned) return feature.prs?.some((p) => p.state !== "closed") || feature.steps?.some((s) => s.done) ? "building" : "planned";
	return !feature.failed && Object.hasOwn(STAGES, feature.stage) ? feature.stage : "other";
}

/** What people call it: a feature without a flag has only the title of its issue. */
export const called = (feature) => (feature.planned ? feature.title : feature.name);

/** Why a feature cannot be turned on for one browser, or "". */
export function locked(feature) {
	if (feature.planned) return "It has no flag yet, so there is nothing to turn on.";
	if (feature.failed) return feature.failed;
	if (feature.away) return "Its address is on another domain, where this page cannot turn it on.";
	if (feature.disabled) return "It is switched off for everybody in the Cloudflare dashboard.";
	if (feature.users === 100) return "Everyone has it.";
	if (feature.users === null) return "Its rules were changed in the Cloudflare dashboard.";
	return "";
}

/**
 * Since when its code is in production: its first pull request, or the first change of its flag. A feature from
 * before cd-kit has no pull request that names its flag. Then every merged one of its issue counts.
 */
export function inProduction({ prs = [], events = [] }) {
	const merged = prs.filter((pr) => pr.at);
	const flagged = merged.filter((pr) => pr.flagged);
	return [...(flagged.length > 0 ? flagged : merged), ...events].map(({ at }) => at).sort()[0] ?? null;
}

/** Who has it without doing anything. */
export function audience({ users, disabled, planned }) {
	if (planned) return "not in production";
	if (disabled) return "nobody";
	if (typeof users !== "number") return "unknown";
	if (users === 100) return "everyone";
	return users > 0 ? `${users}% of users` : "no users yet";
}

/** Flagship needs up to a minute to tell every server, and until then a visitor may get the old and the new answer in turn. */
export const ARRIVES = 60_000;
/** How long the last change of a flag is still on its way, in ms. */
export const arriving = ({ changed }, now) => (changed ? Math.max(0, Math.min(ARRIVES, Date.parse(changed) + ARRIVES - now)) : 0);

// --- does the site agree? ---------------------------------------------------------------

/** What the last run found when it asked the site as a stranger, as lines with a sign. `at` is when. */
export function looked(feature) {
	const { seen } = feature;
	const expect = expected(feature);
	if (!expect) return [];
	if (!seen || seen.expect !== expect) return [{ sign: "other", text: "The next run asks the site at many spellings of its address" }];
	if (seen.why) return [{ sign: "other", text: `The last run could not see whether strangers get it: ${seen.why}`, at: seen.at }];
	if (expect === "shown") return []; // the page asks that itself
	if (seen.open.length > 0) return [{ sign: "broken", text: "Everyone gets it, signed out, at", open: seen.open, at: seen.at }];
	return [{ sign: "ok", text: `Signed out, none of ${seen.asked} addresses shows it: its own in other spellings, the sitemap and other lists`, at: seen.at }];
}

/** What the site answers now, to a stranger and with the feature on, next to what it should. */
export function agreed(feature, { stranger, tester }) {
	const expect = expected(feature);
	const line = (who, { shown, why }, wanted, wrong) => {
		if (why) return { sign: "other", text: `${who}: could not be seen, because ${why}` };
		const what = shown ? "the site shows it" : "the site does not show it";
		return wanted === undefined || shown === wanted ? { sign: "ok", text: `${who}, ${what}` } : { sign: "broken", text: `${who}, ${what}. ${wrong}` };
	};
	return [
		line("Signed out", stranger, { hidden: false, shown: true }[expect], expect === "hidden" ? "It is off for users, so its flag is not asked there." : "Everyone should have it."),
		...(feature.disabled ? [] : !tester ? [{ sign: "other", text: "Turned on: turn it on for yourself, and this page looks whether the site shows it then" }] : [line("Turned on for you", tester, true, `Either the feature does not work, or "shows" in flags.json is wrong, or a script draws it in the browser, where this page cannot look. Until then, nothing here proves that it is hidden.`)]),
	];
}

/** The features that a stranger got though they are off. */
export const leaking = (features) => features.filter((f) => looked(f).some((line) => line.sign === "broken"));

/** A run comes at least once a day. After this, something stopped them. */
const LATE = 36 * 3_600_000;
export const late = (data, now) => now - data.at > LATE;

// --- filters ----------------------------------------------------------------------------

const FILTERS = ["q", "stage", "label", "milestone", "epic", "mine", "by"];

export function readView(params) {
	return Object.fromEntries(FILTERS.map((name) => [name, (params.get(name) ?? "").trim().slice(0, 200)]));
}

/** The address of a view. `change` replaces some of it. */
export function address(path, view, change = {}) {
	const query = new URLSearchParams(Object.entries({ ...view, ...change }).filter(([, value]) => value));
	return query.size > 0 ? `${path}?${query}` : path;
}

export function matches(feature, view, chosen) {
	const { name, what, title = "", issue, labels = [], milestone, epic, prs = [] } = feature;
	const text = [name, what, title, `#${issue}`, milestone?.title, epic?.title, ...labels.map((l) => l.name), ...prs.map((p) => `#${p.number} ${p.title}`)].join("\n").toLowerCase();
	return view.q.toLowerCase().split(/\s+/).every((word) => text.includes(word))
		&& (!view.stage || stageOf(feature) === view.stage)
		&& (!view.label || labels.some((l) => l.name === view.label))
		&& (!view.milestone || milestone?.title === view.milestone)
		&& (!view.epic || String(epic?.number) === view.epic)
		&& (!view.mine || chosen.has(name));
}

/** What there is to choose from, with how often. */
export function facets(features) {
	const count = (read) => {
		const found = new Map();
		for (const [value, text] of features.flatMap(read)) found.set(value, { value, text, count: (found.get(value)?.count ?? 0) + 1 });
		return [...found.values()].sort((a, b) => a.text.localeCompare(b.text, "en", { numeric: true }));
	};
	return {
		label: count((f) => (f.labels ?? []).map((l) => [l.name, l.name])),
		milestone: count((f) => (f.milestone ? [[f.milestone.title, f.milestone.title]] : [])),
		epic: count((f) => (f.epic ? [[String(f.epic.number), f.epic.title]] : [])),
	};
}

export function groups(features, by) {
	if (by === "epic" || by === "milestone") {
		const found = new Map();
		for (const feature of features) {
			const of = feature[by];
			const key = of ? String(of.number ?? of.title) : "";
			if (!found.has(key)) found.set(key, { title: of?.title ?? `No ${by}`, url: of?.url, progress: of && { closed: of.closed, all: of.all }, due: of?.due, features: [] });
			found.get(key).features.push(feature);
		}
		return [...found].sort(([a], [b]) => (a === "") - (b === "") || a.localeCompare(b, "en", { numeric: true })).map(([, group]) => group);
	}
	if (by === "name") return [{ title: "", features }];
	return Object.entries(STAGES).map(([key, { name, hint }]) => ({ stage: key, title: name, hint, features: features.filter((f) => stageOf(f) === key) })).filter((g) => g.features.length > 0);
}

// --- time -------------------------------------------------------------------------------

/** Everything that happened, newest first. A pull request for several features is there once. */
export function timeline(features) {
	const merged = new Map();
	for (const feature of features) {
		for (const pr of (feature.prs ?? []).filter((p) => p.at)) {
			if (!merged.has(pr.number)) merged.set(pr.number, { at: pr.at, kind: "merged", pr, features: [] });
			merged.get(pr.number).features.push(feature);
		}
	}
	return [...features.flatMap((feature) => (feature.events ?? []).map((event) => ({ ...event, features: [feature] }))), ...merged.values()]
		.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

const WEEKS = 12;

/** For each feature, who had it from when to when, as parts of one period that ends now. */
export function spans(features, now) {
	const begin = Math.min(now - 28 * DAY, Math.max(now - WEEKS * 7 * DAY, Math.min(...features.flatMap((f) => (f.shares ?? []).map((s) => Date.parse(s.at))))));
	const place = (at) => ((Math.max(begin, at) - begin) / (now - begin)) * 100;
	const lanes = features.map((feature) => ({
		feature,
		spans: (feature.shares ?? []).map(({ at, users, broken }, i, all) => {
			const [from, to] = [Date.parse(at), all[i + 1] ? Date.parse(all[i + 1].at) : now];
			const kind = broken ? "broken" : users === null ? "unknown" : users === 0 ? "hidden" : users === 100 ? "all" : "some";
			return { kind, users, from, to, left: place(from), width: place(to) - place(from), days: daysBetween(from, to) };
		}).filter((s) => s.width > 0),
	})).filter((lane) => lane.spans.length > 0);
	const weeks = Math.ceil((now - begin) / DAY / 7 / 6);
	const marks = [];
	for (let at = Math.ceil(begin / DAY) * DAY; at < now - 3 * DAY; at += DAY) {
		if (new Date(at).getUTCDay() === 1) marks.push({ at, left: place(at) });
	}
	return { lanes, marks: marks.filter((_, i) => i % weeks === 0) };
}

/** The five steps from code to clean code, each with the day it was done. */
export function steps(feature) {
	const past = timeline([feature]).reverse();
	const first = (test) => past.find(test)?.at;
	const last = (test) => past.findLast(test)?.at;
	const stage = stageOf(feature);
	const done = { test: 1, broken: 1, ok: 2, releasing: 3, live: 4, remove: 4 }[stage] ?? 0;
	const dates = [
		inProduction(feature),
		last((e) => e.kind === "ok"),
		first((e) => e.kind === "release" && e.users < 100),
		last((e) => e.kind === "release" && e.users === 100),
	];
	return ["In production", "Tested", "Some users", "Everyone", "Flag removed"].map((name, i) => ({
		name,
		at: i < done ? dates[i] : undefined,
		state: i < done ? "done" : i > done || stage === "other" ? "ahead" : stage === "broken" ? "broken" : "now",
	}));
}

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	const half = sorted.length >> 1;
	return sorted.length === 0 ? null : sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

export const daysBetween = (from, to) => Math.max(0, Math.floor((new Date(to) - new Date(from)) / DAY));

/** The numbers at the top. Each is null when nothing on the page can answer it. */
export function numbers(features, now) {
	const waiting = features.filter((f) => stageOf(f) === "test").map((f) => ({ feature: f, days: daysBetween(f.built || inProduction(f) || now, now) })).sort((a, b) => b.days - a.days);
	const hidden = features.filter((f) => ["test", "broken", "ok"].includes(stageOf(f)));
	const ages = hidden.map(inProduction).filter(Boolean).map((at) => daysBetween(at, now));
	const released = features.map((f) => [inProduction(f), (f.events ?? []).find((e) => e.kind === "release" && e.users === 100)?.at]).filter(([from, to]) => from && to).map(([from, to]) => daysBetween(from, to));
	return {
		waiting: { count: waiting.length, oldest: waiting[0] },
		hidden: { count: hidden.length, days: median(ages) },
		toEveryone: { days: median(released), of: released.length },
	};
}

/** One entry for each day of the period, also for days without a question. */
export function usage(features, { from, today }) {
	const days = new Map();
	for (let at = Date.parse(from); at <= Date.parse(today); at += DAY) {
		const date = new Date(at).toISOString().slice(0, 10);
		days.set(date, { date, on: 0, off: 0, failed: 0 });
	}
	for (const day of features.flatMap((f) => f.usage ?? [])) {
		const sum = days.get(day.date);
		if (sum) for (const part of ["on", "off", "failed"]) sum[part] += day[part];
	}
	return [...days.values()];
}

/** The lines of a chart that holds the highest value: nothing, half and full, in round numbers. */
export function scale(max) {
	const step = 10 ** Math.floor(Math.log10(Math.max(max, 1) / 2));
	const size = [1, 2, 5, 10, 20].map((n) => n * step).find((s) => s >= 1 && s * 2 >= max) ?? 1;
	return [0, size, size * 2];
}

// --- what to do next ----------------------------------------------------------------------

/** What a person can decide now, the likeliest first: names of ACTIONS. */
export function actions(feature) {
	if (feature.planned || feature.failed || feature.disabled) return [];
	const some = feature.users > 0 ? ["hide"] : [];
	return { test: ["ok", "broken", ...some], broken: ["ok"], ok: ["release", "broken"], releasing: ["release", "broken", "hide"], live: ["broken", "hide"], remove: ["broken", "hide"], other: ["hide"] }[stageOf(feature)];
}

/** The shares it can be given to now, and the one that comes next. */
export const shares = ({ users }) => ({ all: SHARES.filter((n) => n !== users), next: SHARES.find((n) => n > users) });

/** A new issue on GitHub, filled in, for the work that ends the feature. */
export function removal(feature, repository) {
	const query = new URLSearchParams({
		title: `Remove the flag ${feature.name}`,
		body: `Everyone has had ${feature.name} for two weeks (#${feature.issue}).\n\n- [ ] A pull request deletes the old version, the check of the flag and its entry in flags.json, with the line \`Flag: ${feature.name}\`\n- [ ] When no older version can come back, delete the flag in the Cloudflare dashboard\n- [ ] Close #${feature.issue}`,
	});
	return `https://github.com/${repository}/issues/new?${query}`;
}

// --- relations ----------------------------------------------------------------------------

export const issueUrl = (repository, number) => `https://github.com/${repository}/issues/${number}`;

/** Which issue waits for which, for these features and what they are linked to. `all` names the others. */
export function links(features, repository, all = features) {
	const nodes = new Map();
	const edges = new Map();
	const byUrl = new Map(all.map((f) => [issueUrl(repository, f.issue), f]));
	const node = (url, issue) => {
		if (!nodes.has(url)) nodes.set(url, { url, issue, feature: byUrl.get(url) });
		return url;
	};
	for (const feature of features) {
		const own = issueUrl(repository, feature.issue);
		const self = { number: feature.issue, title: feature.title ?? feature.name, done: feature.closed, url: own };
		const link = (from, to) => edges.set(`${from} ${to}`, { from, to });
		for (const before of feature.blockedBy ?? []) link(node(before.url, before), node(own, self));
		for (const after of feature.blocks ?? []) link(node(own, self), node(after.url, after));
	}
	return { nodes: [...nodes.values()], edges: [...edges.values()] };
}

const SIZE = { width: 220, height: 72, across: 64, down: 16 };

/** Places for the nodes: what comes first is on the left, and each stands near what it waits for. */
export function layout({ nodes, edges }) {
	const before = new Map(nodes.map((n) => [n.url, edges.filter((e) => e.to === n.url).map((e) => e.from)]));
	const depths = new Map();
	const depth = (url, path = new Set()) => {
		if (depths.has(url)) return depths.get(url);
		if (path.has(url)) return -1; // GitHub allows a circle
		const at = Math.max(-1, ...before.get(url).map((b) => depth(b, new Set(path).add(url)))) + 1;
		depths.set(url, at);
		return at;
	};
	for (const { url } of nodes) depth(url);
	const placed = new Map();
	const columns = Math.max(-1, ...depths.values()) + 1;
	let height = 0;
	for (let column = 0; column < columns; column++) {
		const wish = (n) => {
			const ys = before.get(n.url).filter((b) => placed.has(b)).map((b) => placed.get(b).y);
			return ys.length > 0 ? ys.reduce((a, b) => a + b, 0) / ys.length : 0;
		};
		let free = 0;
		for (const n of nodes.filter((n) => depths.get(n.url) === column).map((n) => [wish(n), n]).sort(([a], [b]) => a - b)) {
			const y = Math.max(free, n[0]);
			placed.set(n[1].url, { ...n[1], x: column * (SIZE.width + SIZE.across), y });
			free = y + SIZE.height + SIZE.down;
			height = Math.max(height, y + SIZE.height);
		}
	}
	const middle = SIZE.height / 2;
	return {
		...SIZE,
		nodes: [...placed.values()],
		edges: edges.map(({ from, to }) => ({ from: { x: placed.get(from).x + SIZE.width, y: placed.get(from).y + middle }, to: { x: placed.get(to).x, y: placed.get(to).y + middle }, done: placed.get(from).issue.done })),
		full: { width: Math.max(0, columns * (SIZE.width + SIZE.across) - SIZE.across), height },
	};
}

/** The features that share its epic, its milestone or a label. */
export function beside(feature, features) {
	const others = features.filter((f) => f.name !== feature.name);
	return [
		...(feature.epic ? [{ why: feature.epic.title, features: others.filter((f) => f.epic?.number === feature.epic.number) }] : []),
		...(feature.milestone ? [{ why: feature.milestone.title, features: others.filter((f) => f.milestone?.title === feature.milestone.title) }] : []),
		...(feature.labels ?? []).map((label) => ({ why: label.name, features: others.filter((f) => f.labels?.some((l) => l.name === label.name)) })),
	].filter((group) => group.features.length > 0);
}
