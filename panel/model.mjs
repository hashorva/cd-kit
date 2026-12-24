// What the features page works out from its data, without any markup. A feature is what scripts/panel-data.mjs
// saved about it, with the state that live.mjs read. `failed` says why there is none.

const DAY = 86_400_000;

/** In the order a feature goes through them. */
export const STAGES = {
	test: { name: "To test", hint: "Live, but hidden. Try it on the real site." },
	broken: { name: "Broken", hint: "Hidden from users until a fix is live and tested." },
	ok: { name: "Ready to release", hint: "It works in production. Users don't have it yet." },
	releasing: { name: "Releasing", hint: "Some users have it." },
	live: { name: "Live", hint: "Everyone has it." },
	remove: { name: "To clean up", hint: "Everyone has had it for two weeks. The flag can leave the code." },
	other: { name: "Needs a look", hint: "Its state could not be read, or was changed by hand." },
};

export const stageOf = (feature) => (!feature.failed && Object.hasOwn(STAGES, feature.stage) ? feature.stage : "other");

/** Why a feature cannot be turned on for one browser, or "". */
export function locked(feature) {
	if (feature.failed) return feature.failed;
	if (feature.away) return "Its address is on another domain, where this page cannot turn it on.";
	if (feature.disabled) return "It is switched off for everybody in the Flagship dashboard.";
	if (feature.users === 100) return "Everyone has it.";
	if (!feature.marked) return "Its rules were changed in the Flagship dashboard.";
	return "";
}

/** Who has it without doing anything. */
export function audience({ users, disabled }) {
	if (disabled) return "nobody";
	if (typeof users !== "number") return "unknown";
	if (users === 100) return "everyone";
	return users > 0 ? `${users}% of users` : "no users yet";
}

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
		first((e) => e.kind === "created") ?? first((e) => e.kind === "merged"),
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
	const waiting = features.filter((f) => stageOf(f) === "test").map((f) => ({ feature: f, days: f.since ? daysBetween(f.since, now) : 0 })).sort((a, b) => b.days - a.days);
	const live = (f) => steps(f)[0].at ?? null;
	const hidden = features.filter((f) => ["test", "broken", "ok"].includes(stageOf(f)));
	const ages = hidden.map(live).filter(Boolean).map((at) => daysBetween(at, now));
	const released = features.map((f) => [live(f), (f.events ?? []).find((e) => e.kind === "release" && e.users === 100)?.at]).filter(([from, to]) => from && to).map(([from, to]) => daysBetween(from, to));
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

export function commands(feature) {
	const known = {
		ok: ["/flag ok", "It works on the real site"],
		broken: ["/flag broken ", "Something is wrong: add what. Users lose it, you keep it"],
		some: ["/flag release 10", "Give it to 10% of users, always the same ones"],
		more: ["/flag release 50", "Give it to more users"],
		all: ["/flag release all", "Give it to everyone"],
		off: ["/flag off", "Take it back from users"],
	};
	const fits = { test: ["ok", "broken"], broken: ["ok"], ok: ["some", "all", "broken"], releasing: ["more", "all", "broken", "off"], live: ["broken", "off"], remove: ["broken", "off"], other: ["off"] }[stageOf(feature)];
	return fits.filter((name) => !(name === "more" && feature.users >= 50)).map((name) => ({ text: known[name][0], why: known[name][1] }));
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
