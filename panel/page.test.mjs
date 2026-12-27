// What the features page works out and shows. Run: node --test panel/page.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { live } from "./live.mjs";
import { actions, address, agreed, arriving, audience, beside, called, facets, groups, late, layout, leaking, links, locked, looked, matches, numbers, readView, removal, scale, shares, spans, stageOf, steps, timeline, usage } from "./model.mjs";
import { proof } from "./proof.mjs";
import { document, html, one, proven, sure, view } from "./views.mjs";

const NOW = Date.parse("2026-12-24T10:00:00Z");
const URL_OF = (n) => `https://github.com/o/r/issues/${n}`;
const issue = (number, change) => ({ number, title: `Issue ${number}`, done: false, url: URL_OF(number), ...change });
const label = (name, color = "1f63b5") => ({ name, color });
const WAVE = { title: "Wave 1", url: "https://github.com/o/r/milestone/1", due: "2027-01-31", closed: 1, all: 4 };
const EPIC = { ...issue(50, { title: "A better shop" }), closed: 2, all: 8 };
const feature = (name, number, change) => ({
	name, issue: number, what: `What ${name} does`, title: `Title of ${name}`, try: `https://example.com/${name}`,
	users: 0, disabled: false, testers: [], stage: "test",
	labels: [], people: [], milestone: null, epic: null, steps: [], blockedBy: [], blocks: [], prs: [], mentions: [], events: [], shares: [], usage: [], ...change,
});
const CHECKOUT = feature("checkout", 12, {
	stage: "releasing", users: 10, labels: [label("shop")], milestone: WAVE, epic: EPIC, people: ["zam"],
	steps: [issue(21, { done: true }), issue(22)], blockedBy: [issue(13)], blocks: [issue(90)], mentions: [issue(70)],
	prs: [{ number: 31, title: "One step", url: "https://github.com/o/r/pull/31", state: "merged", at: "2026-12-01T08:00:00Z" }, { number: 32, title: "Next step", url: "https://github.com/o/r/pull/32", state: "draft" }],
	events: [{ at: "2026-12-01T09:00:00Z", kind: "created" }, { at: "2026-12-05T09:00:00Z", kind: "ok" }, { at: "2026-12-10T09:00:00Z", kind: "release", users: 10 }],
	shares: [{ at: "2026-12-01T09:00:00Z", users: 0, broken: false }, { at: "2026-12-10T09:00:00Z", users: 10, broken: false }],
	usage: [{ date: "2026-12-23", on: 10, off: 90, failed: 0 }, { date: "2026-12-24", on: 5, off: 45, failed: 2 }],
});
const HERO = feature("hero", 13, { labels: [label("shop"), label("design")], milestone: WAVE, blocks: [issue(12)], events: [{ at: "2026-12-14T09:00:00Z", kind: "created" }] });
const LEGAL = feature("legal", 14, {
	stage: "remove", users: 100, prs: [CHECKOUT.prs[0]],
	events: [{ at: "2026-11-01T09:00:00Z", kind: "created" }, { at: "2026-11-03T09:00:00Z", kind: "ok" }, { at: "2026-11-07T09:00:00Z", kind: "release", users: 100 }],
	shares: [{ at: "2026-11-01T09:00:00Z", users: 0, broken: false }, { at: "2026-11-07T09:00:00Z", users: 100, broken: false }],
});
const ALL = [CHECKOUT, HERO, LEGAL];
const VIEW = readView(new URLSearchParams());
const names = (list) => list.map((f) => f.name);
const filtered = (change, chosen = new Set()) => names(ALL.filter((f) => matches(f, { ...VIEW, ...change }, chosen)));

// --- live -------------------------------------------------------------------------------

const flag = (key, change) => ({ key, users: 0, disabled: false, testers: [], meta: {}, changed: "2026-12-20T09:00:00Z", ...change });
/** Flagship, as the page asks it. A list, a history or numbers that are an Error are refused. */
function engine({ list = [flag("checkout"), flag("hero")], history = { states: [], whole: true }, usage = {} } = {}) {
	const asked = [];
	const give = (what, value) => async (name) => {
		asked.push(name ? `${what} ${name}` : what);
		if (value instanceof Error) throw value;
		return value;
	};
	return { asked, list: give("list", list), history: give("history", history), usage: give("usage", usage) };
}
const SAVED = { repository: "o/r", domain: "example.com", at: NOW - 3_600_000, missing: [], features: ["checkout", "hero"].map((name) => ({ name, issue: 1, what: "", try: "https://example.com/", changed: "2026-12-20T09:00:00Z", events: [{ at: "2026-12-20T09:00:00Z", kind: "created" }], shares: [] })) };

test("who has a feature is what Flagship says now, and only a flag that changed is asked for its history", async () => {
	const changed = "2026-12-24T09:59:59Z";
	const now = engine({
		list: [flag("checkout", { users: 100, meta: { verdict: "ok", verdict_at: changed, live_since: changed, by: "zoe@example.com" }, changed }), flag("hero"), flag("elsewhere")],
		history: { whole: true, states: [{ at: "2026-12-20T09:00:00Z", users: 0, disabled: false, meta: {} }, { at: changed, users: 100, disabled: false, meta: { live_since: changed, by: "zoe@example.com" } }] },
		usage: { hero: [{ date: "2026-12-24", on: 1, off: 2, failed: 0 }] },
	});
	const page = await live(SAVED, now, {}, { now: NOW });
	assert.deepEqual(now.asked.toSorted(), ["history checkout", "list", "usage 2026-11-25"]);
	const [checkout, hero] = page.features;
	assert.deepEqual([page.features.length, page.read, page.at, page.down, page.today], [2, NOW, SAVED.at, "", "2026-12-24"]);
	assert.deepEqual([checkout.users, checkout.stage, checkout.events.map((e) => [e.kind, e.by]), checkout.usage], [100, "live", [["created", undefined], ["release", "zoe@example.com"]], []]);
	assert.deepEqual([hero.users, hero.stage, hero.events.map((e) => e.kind), hero.usage[0].on], [0, "test", ["created"], 1]);
	assert.equal(SAVED.features[0].users, undefined, "what was saved stays as it was");
});

test("when Flagship is silent the page says so, shows no older state, and asks again the next time", async () => {
	const memo = {};
	const down = await live(SAVED, engine({ list: new Error("HTTP 503") }), memo, { now: NOW });
	assert.equal(down.down, "HTTP 503");
	for (const f of down.features) assert.deepEqual([f.failed, f.users, stageOf(f)], ["Flagship did not answer, so nobody knows here who has it.", undefined, "other"]);
	assert.deepEqual(down.features[0].events, SAVED.features[0].events, "what happened stays true");
	const back = engine();
	assert.equal((await live(SAVED, back, memo, { now: NOW + 1 })).down, "");
	assert.ok(back.asked.includes("list"));
	const silent = engine({ list: new Error("HTTP 503") });
	assert.equal((await live(SAVED, silent, memo, { now: NOW + 2, fresh: true })).down, "HTTP 503");
	assert.equal((await live(SAVED, silent, memo, { now: NOW + 3 })).down, "HTTP 503", "and does not go back to the answer before");
	const { features: [, hero], left } = await live(SAVED, engine({ list: [flag("checkout"), flag("gone", { meta: { issue: "9" } }), flag("not-ours")] }), {}, { now: NOW });
	assert.deepEqual([hero.failed, hero.users, hero.stage, hero.events], [undefined, 0, "test", SAVED.features[1].events], "nobody has touched its flag, so it is off");
	assert.deepEqual(left, [{ name: "gone", issue: "9" }], "a flag whose feature has left the code");
});

test("filters share one answer for some seconds; Update asks again", async () => {
	const memo = {};
	const now = engine();
	const at = async (seconds, fresh) => (await live(SAVED, now, memo, { now: NOW + seconds * 1000, fresh })).read - NOW;
	assert.deepEqual([await at(0), await at(9), await at(9, true), await at(18), await at(19)], [0, 0, 9000, 9000, 19_000]);
	assert.deepEqual(now.asked.map((a) => a.split(" ")[0]), ["list", "usage", "list", "usage", "list"], "the numbers of a day are kept longer");
	await at(400);
	assert.equal(now.asked.filter((a) => a.startsWith("usage")).length, 3);
	assert.equal(await at(-60), -60_000, "a clock that went back keeps nothing");
});

test("numbers or a history that cannot be read are named, and the rest is there", async () => {
	const list = [flag("checkout", { changed: "later" }), flag("hero", { changed: "later" })];
	await live(SAVED, engine({ usage: new Error("not allowed") }), {}, { now: NOW });
	const { features, missing, down } = await live({ ...SAVED, missing: [{ part: "Issues", why: "x" }] }, engine({ list, history: new Error("HTTP 429"), usage: new Error("not allowed") }), {}, { now: NOW });
	assert.deepEqual(missing, [{ part: "Issues", why: "x" }, { part: "How often each version was shown", why: "not allowed" }, { part: "The newest history of the flags", why: "HTTP 429" }]);
	assert.deepEqual([down, features[0].stage, features[0].usage, features[0].events.length], ["", "test", undefined, 1]);
	assert.deepEqual(SAVED.missing, [], "the saved data serves the next view too");
	const many = Array.from({ length: 45 }, (_, i) => `f${i}`);
	const busy = engine({ list: many.map((name) => flag(name, { changed: "later" })) });
	const page = await live({ ...SAVED, features: many.map((name) => ({ name, events: [] })) }, busy, {}, { now: NOW });
	assert.equal(busy.asked.length, 42, "a Worker may not ask without end");
	assert.deepEqual(page.missing.map((m) => m.part), ["The newest history of the flags"]);
	assert.ok(page.features.every((f) => f.stage === "test"));
});

// --- filters ----------------------------------------------------------------------------

test("a filter finds a feature by its words, and by everything it is linked to", () => {
	assert.deepEqual(filtered({}), ["checkout", "hero", "legal"]);
	for (const [q, found] of [["HERO", ["hero"]], ["does check", ["checkout"]], ["#13", ["hero"]], ["design", ["hero"]], ["wave 1", ["checkout", "hero"]], ["better shop", ["checkout"]], ["#31", ["checkout", "legal"]], ["next step", ["checkout"]], ["nothing", []]]) {
		assert.deepEqual(filtered({ q }), found, q);
	}
	assert.deepEqual(filtered({ stage: "releasing" }), ["checkout"]);
	assert.deepEqual(filtered({ label: "shop" }), ["checkout", "hero"]);
	assert.deepEqual(filtered({ label: "sho" }), [], "a label is a whole label");
	assert.deepEqual(filtered({ milestone: "Wave 1", label: "design" }), ["hero"]);
	assert.deepEqual(filtered({ epic: "50" }), ["checkout"]);
	assert.deepEqual(filtered({ mine: "yes" }, new Set(["legal"])), ["legal"]);
	assert.equal(matches(feature("bare", 1, { failed: true, title: undefined, labels: undefined, prs: undefined, milestone: undefined, epic: undefined }), { ...VIEW, q: "bare" }, new Set()), true, "without context");
});

test("a view is in its address", () => {
	const at = address("/", { ...VIEW, q: "a & b", label: "lane:1 pages" }, { stage: "test" });
	assert.deepEqual(readView(new URL(at, "https://x.example").searchParams), { ...VIEW, q: "a & b", label: "lane:1 pages", stage: "test" });
	assert.equal(address("/map", { ...VIEW, q: "a" }, { q: "" }), "/map");
	assert.equal(readView(new URLSearchParams({ q: "x".repeat(999) })).q.length, 200);
});

test("groups: by stage in the order of the work, by milestone and by epic with the rest last", () => {
	assert.deepEqual(groups(ALL, "").map((g) => [g.stage, names(g.features)]), [["test", ["hero"]], ["releasing", ["checkout"]], ["remove", ["legal"]]]);
	assert.deepEqual(groups(ALL, "milestone").map((g) => [g.title, names(g.features)]), [["Wave 1", ["checkout", "hero"]], ["No milestone", ["legal"]]]);
	assert.deepEqual(groups(ALL, "epic").map((g) => [g.title, g.progress, names(g.features)]), [["A better shop", { closed: 2, all: 8 }, ["checkout"]], ["No epic", null, ["hero", "legal"]]]);
	assert.deepEqual(facets(ALL).label.map((l) => [l.value, l.count]), [["design", 1], ["shop", 2]]);
	assert.deepEqual(facets(ALL).epic, [{ value: "50", text: "A better shop", count: 1 }]);
	for (const stage of [undefined, "", "constructor"]) assert.equal(stageOf(feature("x", 1, { stage })), "other");
	assert.equal(stageOf(feature("x", 1, { failed: true })), "other");
});

// --- numbers ------------------------------------------------------------------------------

test("the numbers at the top, and none where there is nothing to count", () => {
	const { waiting, hidden, toEveryone } = numbers(ALL, NOW);
	assert.deepEqual([waiting.count, waiting.oldest.feature.name, waiting.oldest.days], [1, "hero", 10]);
	assert.deepEqual(hidden, { count: 1, days: 10 });
	assert.deepEqual(toEveryone, { days: 6, of: 1 });
	assert.deepEqual(numbers([], NOW), { waiting: { count: 0, oldest: undefined }, hidden: { count: 0, days: null }, toEveryone: { days: null, of: 0 } });
	const merged = (day) => ({ state: "merged", flagged: true, at: `2026-12-${day}T08:00:00Z` });
	const fixed = feature("fixed", 9, { built: merged(22).at, prs: [merged(22), merged("05")] });
	assert.deepEqual([numbers([fixed], NOW).waiting.oldest.days, numbers([fixed], NOW).hidden.days], [2, 19], "nobody touched its flag: from its pull requests, and to be tried again since the last");
	const before = feature("before", 8, { prs: [{ state: "merged", at: "2026-11-24T08:00:00Z" }, { state: "draft" }], events: [{ at: "2026-12-23T08:00:00Z", kind: "tester" }] });
	assert.deepEqual([numbers([before], NOW).waiting.oldest.days, numbers([before], NOW).hidden.days], [30, 30], "a feature from before cd-kit: its pull request does not name the flag");
	const four = [2, 4, 10, 40].map((days, i) => feature(`f${i}`, i, { events: [{ at: new Date(NOW - days * 86_400_000).toISOString(), kind: "created" }] }));
	assert.equal(numbers(four, NOW).hidden.days, 7, "between the two in the middle");
});

test("use: every day of the period, summed over features", () => {
	const days = usage([CHECKOUT, feature("x", 1, { usage: [{ date: "2026-12-24", on: 1, off: 2, failed: 3 }, { date: "2026-01-01", on: 99, off: 0, failed: 0 }] })], { from: "2026-12-21", today: "2026-12-24" });
	assert.deepEqual(days.map((d) => [d.date.slice(-2), d.on, d.off, d.failed]), [["21", 0, 0, 0], ["22", 0, 0, 0], ["23", 10, 90, 0], ["24", 6, 47, 5]]);
	for (const max of [0, 1, 2, 3, 7, 19, 20, 21, 99, 101, 1900, 2001, 123_456]) {
		const [none, half, full] = scale(max);
		assert.ok(none === 0 && full === half * 2 && full >= max && Number.isInteger(half) && full <= Math.max(2, max * 2.5), `${max}: ${full}`);
	}
});

// --- time ---------------------------------------------------------------------------------

test("the timeline: newest first, and a pull request for two features once", () => {
	const all = timeline(ALL);
	assert.deepEqual(all.map((e) => e.at), all.map((e) => e.at).sort().reverse());
	const merged = all.filter((e) => e.kind === "merged");
	assert.deepEqual(merged.map((e) => [e.pr.number, names(e.features)]), [[31, ["checkout", "legal"]]], "an open one has not happened");
});

test("the steps of a feature say what is done, what is next and what is broken", () => {
	const states = (change) => steps({ ...CHECKOUT, ...change }).map((s) => s.state).join(" ");
	assert.equal(states({ stage: "test" }), "done now ahead ahead ahead");
	assert.equal(states({ stage: "broken" }), "done broken ahead ahead ahead");
	assert.equal(states({ stage: "ok" }), "done done now ahead ahead");
	assert.equal(states({}), "done done done now ahead");
	for (const stage of ["live", "remove"]) assert.equal(states({ stage }), "done done done done now", stage);
	assert.equal(states({ failed: true }), "ahead ahead ahead ahead ahead");
	assert.deepEqual(steps(CHECKOUT).map((s) => s.at?.slice(5, 10)), ["12-01", "12-05", "12-10", undefined, undefined]);
	assert.deepEqual(steps(LEGAL).map((s) => s.at?.slice(5, 10)), ["11-01", "11-03", undefined, "11-07", undefined], "straight to everyone");
});

test("who had it when: parts of one period, without gaps", () => {
	const { lanes, marks } = spans(ALL, NOW);
	assert.deepEqual(lanes.map((l) => [l.feature.name, l.spans.map((s) => s.kind)]), [["checkout", ["hidden", "some"]], ["legal", ["hidden", "all"]]]);
	for (const { spans: [a, b] } of lanes) {
		assert.ok(Math.abs(a.left + a.width - b.left) < 1e-9);
		assert.ok(Math.abs(b.left + b.width - 100) < 1e-9, "it lasts until now");
	}
	assert.equal(lanes[1].spans[0].left, 0);
	assert.ok(marks.length >= 3 && marks.every((m) => new Date(m.at).getUTCDay() === 1 && m.left >= 0 && m.left < 100));
	const old = feature("old", 9, { shares: [{ at: "2025-01-01T00:00:00Z", users: 0, broken: false }, { at: "2025-02-01T00:00:00Z", users: 100, broken: false }] });
	assert.deepEqual(spans([old], NOW).lanes[0].spans.map((s) => [s.kind, s.left, s.width]), [["all", 0, 100]], "what is older than the period is left out");
	assert.deepEqual(spans([HERO], NOW).lanes, []);
	const kinds = [[null, false], [50, true]].map(([users, broken]) => spans([feature("x", 1, { shares: [{ at: "2026-12-20T00:00:00Z", users, broken }] })], NOW).lanes[0].spans[0].kind);
	assert.deepEqual(kinds, ["unknown", "broken"]);
});

// --- relations ----------------------------------------------------------------------------

test("what waits for what: features and other issues, each link once", () => {
	const { nodes, edges } = links(ALL, "o/r");
	assert.deepEqual(nodes.map((n) => [n.issue.number, n.feature?.name]).sort(([a], [b]) => a - b), [[12, "checkout"], [13, "hero"], [90, undefined]]);
	assert.deepEqual(edges, [{ from: URL_OF(13), to: URL_OF(12) }, { from: URL_OF(12), to: URL_OF(90) }]);
	assert.deepEqual(links([CHECKOUT], "o/r", ALL).nodes.map((n) => n.feature?.name), ["hero", "checkout", undefined], "a filtered feature keeps its name");
	assert.deepEqual(links([LEGAL], "o/r"), { nodes: [], edges: [] });
});

test("the map: left to right, no two boxes on one place, and a circle does not hang", () => {
	const chain = (pairs) => {
		const urls = [...new Set(pairs.flat())];
		return layout({ nodes: urls.map((url) => ({ url, issue: { done: url === "a" } })), edges: pairs.map(([from, to]) => ({ from, to })) });
	};
	const plan = chain([["a", "b"], ["a", "c"], ["b", "d"], ["c", "d"], ["a", "d"], ["e", "d"]]);
	const at = Object.fromEntries(plan.nodes.map((n) => [n.url, n]));
	assert.ok(at.a.x < at.b.x && at.b.x === at.c.x && at.b.x < at.d.x && at.e.x === at.a.x);
	for (const n of plan.nodes) {
		for (const m of plan.nodes) assert.ok(n === m || n.x !== m.x || Math.abs(n.y - m.y) >= plan.height, `${n.url} covers ${m.url}`);
		assert.ok(n.x + plan.width <= plan.full.width && n.y + plan.height <= plan.full.height);
	}
	assert.deepEqual(plan.edges.map((e) => e.done), [true, true, false, false, true, false]);
	const round = chain([["a", "b"], ["b", "c"], ["c", "a"]]);
	assert.equal(new Set(round.nodes.map((n) => `${n.x} ${n.y}`)).size, 3);
	assert.deepEqual(layout({ nodes: [], edges: [] }).full, { width: 0, height: 0 });
});

test("what a feature shares with others, without itself", () => {
	assert.deepEqual(beside(CHECKOUT, ALL).map((g) => [g.why, names(g.features)]), [["Wave 1", ["hero"]], ["shop", ["hero"]]]);
	assert.deepEqual(beside(LEGAL, ALL), []);
});

test("what can be decided fits the stage, and never releases what was not tested", () => {
	const at = (stage, change) => actions(feature("x", 1, { stage, ...change }));
	assert.deepEqual(at("test"), ["ok", "broken"]);
	assert.deepEqual(at("test", { users: 10 }), ["ok", "broken", "hide"], "a new version, while some users have the feature");
	assert.deepEqual(at("broken"), ["ok"]);
	assert.deepEqual(at("ok"), ["release", "broken"]);
	assert.deepEqual(at("releasing", { users: 10 }), ["release", "broken", "hide"]);
	for (const stage of ["live", "remove"]) assert.deepEqual(at(stage, { users: 100 }), ["broken", "hide"]);
	assert.deepEqual(at(undefined, { users: null }), ["hide"], "changed by hand: off puts it back");
	for (const change of [{ failed: "x" }, { disabled: true }, { planned: true }]) assert.deepEqual(at("test", change), []);
	assert.deepEqual([0, 5, 25, 50, 33].map((users) => shares({ users }).next), [5, 10, 50, 100, 50]);
	assert.deepEqual(shares({ users: 25 }).all, [5, 10, 50, 100]);
	assert.deepEqual([{ users: 100 }, { users: 100, disabled: true }, { users: null }, { users: 0 }, { users: 10 }].map(audience), ["everyone", "nobody", "unknown", "no users yet", "10% of users"]);
});

test("a change is on its way for a minute", () => {
	const after = (seconds) => arriving({ changed: new Date(NOW - seconds * 1000).toISOString() }, NOW);
	assert.deepEqual([after(0), after(59), after(60), after(9999), after(-5), arriving({}, NOW)], [60_000, 1000, 0, 0, 60_000, 0]);
});

// --- the page -----------------------------------------------------------------------------

const page = (change = {}) => {
	const { features = ALL, missing = [], left = [], down = "", read = NOW, saved = NOW - 3_600_000, ...rest } = change;
	return { data: { repository: "o/r", domain: "example.com", today: "2026-12-24", from: "2026-11-25", at: saved, read, down, missing, left, features }, now: NOW, chosen: new Set(), path: "/", here: "/", view: VIEW, ...rest };
};
const text = (change) => String(document("t", view(page(change)), { style: "", script: "", version: "v" }, page(change)));
const detail = (f, change) => String(one(f, page(change)));
const rows = (markup) => [...markup.matchAll(/<h3><a data-swap href="\/f\/([^"]+)"/g)].map(([, name]) => name);

test("the list shows what matches, with its context and a way to each part of it", () => {
	const all = text();
	assert.deepEqual(rows(all), ["hero", "checkout", "legal"]);
	for (const part of ["Wave 1", "design", "2 PRs, 1 open", "waits for #13", 'href="https://github.com/o/r/issues/12"', "10% of users", "All <b>3</b>"]) assert.ok(all.includes(part), part);
	const shop = text({ view: { ...VIEW, label: "shop", stage: "test" } });
	assert.deepEqual(rows(shop), ["hero"]);
	assert.match(shop, /All <b>2<\/b>/, "the counts follow the other filters");
	assert.match(shop, /name="stage" value="test" checked/);
	assert.match(shop, /<option value="shop" selected>/);
	assert.match(text({ view: { ...VIEW, q: "nothing" } }), /No feature matches[\s\S]*Clear the filters/);
	assert.match(text({ features: [] }), /No feature yet[\s\S]*has the type <b>Feature<\/b>/);
	assert.doesNotMatch(text({ features: [LEGAL] }), /name="milestone"|name="label"/, "no filter without a choice");
});

test("one feature shows everything it is linked to", () => {
	const markup = detail(CHECKOUT);
	for (const part of ["Title of checkout", "A better shop", "2 of 8 done", "1 of 4 done", "due 31 January", "https://github.com/zam", "Issue 21", "Issue 70", "#31, merged 1 Dec", "#32, draft", "Was released to 10% of users", '<option value="25" selected>to 25% of users</option>', "Turn off for users", "2 questions failed", "Some users: 10%", 'href="/f/hero"', "Issue #90, open"]) assert.ok(markup.includes(part), part);
	assert.match(markup, /aria-label="New version shown 15 times and old version 135 times in 30 days/);
	assert.match(markup, /<td>23 Dec<\/td><td>10<\/td><td>90<\/td><td>0<\/td>/);
	const bare = detail(feature("bare", 1, { failed: "Flagship did not answer.", stage: undefined, users: undefined, title: undefined, labels: undefined, milestone: undefined, epic: undefined, prs: undefined, steps: undefined, people: undefined, blockedBy: undefined, blocks: undefined, mentions: undefined, events: undefined, shares: undefined, usage: undefined }));
	assert.match(bare, /Flagship did not answer/);
	assert.match(bare, /Could not be read: the end of the page says why/);
	assert.doesNotMatch(bare, /undefined|NaN|\[object/);
});

const GIFT = { name: "#40", planned: true, what: "", issue: 40, title: "Gift cards", labels: [label("shop")], people: [], milestone: WAVE, epic: null, steps: [], blockedBy: [issue(12)], blocks: [], prs: [], mentions: [], events: [], shares: [] };

test("a feature is there from the day it is an issue, and nothing can be turned on yet", () => {
	assert.deepEqual([stageOf(GIFT), stageOf({ ...GIFT, prs: [{ state: "draft" }] }), stageOf({ ...GIFT, steps: [issue(41, { done: true })] }), stageOf({ ...GIFT, prs: [{ state: "closed" }], steps: [issue(41)] })], ["planned", "building", "building", "planned"]);
	assert.match(locked(GIFT), /no flag yet/);
	assert.deepEqual([called(GIFT), actions(GIFT), steps(GIFT).map((s) => s.state)], ["Gift cards", [], ["now", "ahead", "ahead", "ahead", "ahead"]]);
	const features = [...ALL, GIFT];
	const list = text({ features });
	assert.match(list, /<a data-swap href="\/f\/%2340">Gift cards<\/a>/);
	assert.match(list, /href="https:\/\/github\.com\/o\/r\/issues\/40" aria-label="Open issue #40"/);
	assert.match(list, /not in production/);
	assert.match(text({ features, view: { ...VIEW, by: "milestone" } }), /Wave 1[\s\S]*Gift cards/);
	assert.match(text({ features, path: "/map" }), /href="\/f\/%2340"><b>Gift cards<\/b>/);
	assert.deepEqual(numbers(features, NOW), numbers(ALL, NOW), "the numbers are about what is in production");
	const markup = detail(GIFT);
	for (const part of ["Gift cards", "What comes next", "&#34;issue&#34;: 40", "Open the issue"].map((p) => p.replaceAll("&#34;", '"'))) assert.ok(markup.includes(part), part);
	assert.doesNotMatch(markup, /What to do next|How often it was shown|data-load|undefined|NaN|\[object/);
	assert.doesNotMatch([list, text({ features, path: "/timeline" })].join(), /undefined|NaN|\[object/);
});

test("each stage has its buttons, and a flag that was changed in Cloudflare leads there", () => {
	const buttons = (change) => [...detail(feature("x", 1, change)).matchAll(/name="do" value="([a-z]+)"/g)].map((m) => m[1]);
	assert.deepEqual(buttons({}), ["on", "on", "ok", "broken"], "first turn it on");
	assert.deepEqual([...detail(feature("x", 1), { chosen: new Set(["x"]) }).matchAll(/name="do" value="([a-z]+)"/g)].map((m) => m[1]).filter((name) => name !== "public"), ["off", "ok", "broken"]);
	assert.deepEqual(buttons({ stage: "broken" }), ["on", "on", "ok"]);
	assert.deepEqual(buttons({ away: true }), ["ok", "broken"], "on another domain nobody can turn it on here");
	assert.deepEqual(buttons({ stage: "ok" }), ["on", "release", "broken"]);
	assert.deepEqual(buttons({ stage: "live", users: 100 }), ["broken", "hide"]);
	const byHand = { disabled: true, stage: "broken" };
	assert.deepEqual(buttons(byHand), []);
	assert.match(detail(feature("x", 1, byHand)), /Switch it on there to go on[\s\S]*href="https:\/\/dash\.cloudflare\.com/);
	const old = detail({ ...LEGAL });
	assert.match(old, /the old version and the flag can leave the code[\s\S]*href="https:\/\/github\.com\/o\/r\/issues\/new\?title=Remove/);
	assert.match(new URL(removal(LEGAL, "o/r")).searchParams.get("body"), /\(#14\)[\s\S]*`Flag: legal`[\s\S]*Close #14/);
	const broken = detail(feature("x", 1, { stage: "broken", verdict: "broken", note: "it <crashes>", by: "zoe@example.com" }));
	assert.match(broken, /class="alert">[\s\S]*it &#60;crashes&#62; \(zoe@example\.com\)/);
	const way = detail(feature("x", 1, { changed: new Date(NOW - 20_000).toISOString() }));
	assert.match(way, /data-arrives="40000"/);
	assert.match(String(sure(CHECKOUT, { users: 100, back: "/f/checkout", domain: "example.com" })), /Release checkout to everyone\?/);
	assert.match(text({ left: [{ name: "gone", issue: "9" }] }), /<b>gone<\/b> has left the code[\s\S]*issues\/9">#9/);
});

const seen = (change) => ({ at: NOW - 3_600_000, expect: "hidden", asked: 45, open: [], ...change });

test("a leak is at the top of every page, until the site agrees again", () => {
	const open = { ...HERO, seen: seen({ open: ["https://example.com//hero"] }) };
	for (const path of ["/", "/timeline", "/map"]) assert.match(text({ path, features: [open, CHECKOUT] }), /role="alert">[\s\S]*Everyone can see <a data-swap href="\/f\/hero">hero<\/a>/);
	assert.match(detail(open), /class="bad">[\s\S]*Everyone gets it, signed out, at <a href="https:\/\/example\.com\/\/hero">/);
	assert.deepEqual(names(leaking([open, { ...open, users: 100 }, { ...HERO, seen: seen() }, HERO, GIFT])), ["hero"], "not when everyone should have it");
	assert.doesNotMatch(text({ features: ALL }), /Everyone can see/);
});

test("what the last run saw counts only for the state it was seen in", () => {
	const signs = (change) => looked({ ...HERO, ...change }).map((line) => line.sign);
	assert.deepEqual([signs({ seen: seen() }), signs({ seen: seen({ why: "answers 503" }) }), signs({}), signs({ seen: seen({ expect: "shown" }) }), signs({ users: 10, seen: seen() }), signs({ users: 100, seen: seen({ expect: "shown" }) })], [["ok"], ["other"], ["other"], ["other"], [], []]);
	assert.match(looked({ ...HERO, seen: seen() })[0].text, /none of 45 addresses/);
});

test("hidden is proven only when a tester does see it", () => {
	const signs = (change, stranger, tester) => agreed({ ...HERO, ...change }, { stranger: { shown: stranger }, tester: { shown: tester } }).map((line) => line.sign);
	assert.deepEqual(signs({}, false, true), ["ok", "ok"]);
	assert.deepEqual(signs({}, true, true), ["broken", "ok"]);
	assert.deepEqual(signs({}, false, false), ["ok", "broken"]);
	assert.deepEqual(signs({ users: 100 }, false, true), ["broken", "ok"]);
	assert.deepEqual([signs({ users: 10 }, false, true), signs({ users: 10 }, true, true)], [["ok", "ok"], ["ok", "ok"]], "a stranger may be one of the 10%");
	assert.deepEqual(signs({ users: 100, disabled: true }, false, false), ["ok"], "switched off for testers too");
	assert.match(agreed(HERO, { stranger: { why: "it is slow" }, tester: { shown: false } }).map((line) => line.text).join("\n"), /because it is slow\nTurned on for you, the site does not show it\. Either the feature does not work/);
	assert.match(String(proven({ ...HERO, shows: "x" }, null)), /on another domain/);
	assert.match(String(proven(HERO, null)), /Nobody knows whether strangers see it\. flags\.json has no/);
});

test("the site is asked as a stranger and as a tester, and the cookie stays on the domain", async () => {
	const asked = [];
	const get = (pages) => async (address, { headers, redirect }) => {
		assert.equal(redirect, "manual");
		asked.push([address, headers.cookie]);
		const page = pages[address] ?? 404;
		if (page instanceof Error) throw page;
		if (typeof page === "number") return new Response("", { status: page });
		if (page.to) return new Response(null, { status: 302, headers: { location: page.to } });
		return new Response(headers.cookie ? "Pay in one step" : "Pay in three steps");
	};
	const ask = (pages) => proof({ try: "https://example.com/a", shows: "Pay in one step" }, { cookie: "c=1", domain: "example.com", get: get(pages) });
	assert.deepEqual(await ask({ "https://example.com/a": { to: "/b" }, "https://example.com/b": "page" }), { stranger: { shown: false }, tester: { shown: true } });
	assert.deepEqual(asked.filter(([, cookie]) => cookie).map(([address]) => address), ["https://example.com/a", "https://example.com/b"]);
	asked.length = 0;
	const away = { why: "it leads to example.com.evil.example" };
	assert.deepEqual(await ask({ "https://example.com/a": { to: "https://example.com.evil.example/" } }), { stranger: away, tester: away });
	assert.ok(asked.every(([address]) => address === "https://example.com/a"));
	for (const [page, why] of [[503, /answers 503/], [{ to: "/a" }, /in a circle/], [new Error("no route"), /no route/]]) {
		const { stranger, tester } = await ask({ "https://example.com/a": page });
		assert.match(stranger.why, why);
		assert.match(tester.why, why);
	}
	assert.deepEqual((await ask({})).tester, { shown: false }, "a page that is not there does not show it");
});

test("when no run has come for a day and a half, the page says that GitHub's part is old", () => {
	assert.deepEqual([35, 37].map((hours) => late({ at: NOW - hours * 3_600_000 }, NOW)), [false, true]);
	assert.match(text({ saved: NOW - 40 * 3_600_000 }), /role="alert">[\s\S]*What comes from GitHub is old[\s\S]*from 22 December[\s\S]*actions\/workflows\/cd-flags\.yml/);
	assert.doesNotMatch(text(), /is old/);
});

test("timeline and map, also when there is nothing to draw", () => {
	assert.match(text({ path: "/timeline" }), /Who had it, and since when[\s\S]*<b>|checkout<\/a>, <a[^>]*>legal<\/a>: /);
	assert.match(text({ path: "/timeline", features: [feature("new", 1)] }), /Nothing has happened yet/);
	assert.match(text({ path: "/map" }), /class="graph"[\s\S]*What belongs together/);
	assert.match(text({ path: "/map", features: [LEGAL] }), /No feature waits for another[\s\S]*Mark as blocked by/);
	for (const path of ["/", "/timeline", "/map"]) assert.doesNotMatch(text({ path }), /undefined|NaN|Invalid Date|\[object/, path);
});

test("a number nobody measured is not shown as zero, and what is missing is said", () => {
	const silent = ALL.map(({ usage: _, ...f }) => f);
	assert.match(text({ features: silent }), /New versions shown<\/p><p class="value">–<\/p>/);
	assert.match(text({ features: [HERO] }), /From merge to everyone<\/p><p class="value">–<\/p>/);
	assert.match(text({ missing: [{ part: "History of the flags", why: "HTTP 403" }] }), /<b>History of the flags<\/b> could not be read: HTTP 403/);
});

test("the page says how old each part is, and does not count what it does not know", () => {
	const all = text({ here: "/?stage=test" });
	assert.match(all, /Updated <time datetime="2026-12-24T10:00:00\.000Z" data-ago>10:00 UTC<\/time>/);
	assert.match(all, /<a id="update" class="button" data-swap data-fresh href="\/\?stage=test">/, "and without the script it loads the same view again");
	assert.match(all, /last read <time datetime="2026-12-24T09:00:00\.000Z" data-ago>09:00 UTC<\/time>/);
	assert.match(all, /<div data-part="silent"><\/div>/);
	const silent = ALL.map((f) => ({ ...f, failed: "Flagship did not answer.", users: undefined, stage: undefined }));
	const down = text({ features: silent, down: "HTTP 503 <b>" });
	assert.match(down, /role="alert">[\s\S]*<b>Flagship did not answer<\/b>[\s\S]*HTTP 503 &#60;b&#62;/);
	assert.match(down, /Tried <time/);
	assert.doesNotMatch(down, /class="tiles"|role="switch"|% of users|undefined|NaN/);
	const old = text({ read: NOW - 2 * 86_400_000 });
	assert.match(old, /Updated <time[^>]*>22 Dec, 10:00 UTC/);
});

test("nothing that somebody wrote becomes markup or a script address", () => {
	const bad = `<img src=x onerror=alert(1)>"'`;
	const evil = feature("evil", 1, {
		what: bad, title: bad, try: "javascript:alert(1)", labels: [{ name: bad, color: 'red" onload="x' }], people: [bad], milestone: { ...WAVE, title: bad, url: "javascript:alert(1)" }, epic: { ...EPIC, title: bad },
		steps: [issue(2, { title: bad })], blockedBy: [issue(3, { title: bad, url: "javascript:alert(1)" })], mentions: [issue(4, { title: bad })], prs: [{ number: 5, title: bad, url: "javascript:alert(1)", state: "merged", at: "2026-12-01T08:00:00Z" }],
	});
	const change = { features: [evil, feature("other", 6, { labels: evil.labels })], missing: [{ part: bad, why: bad }], view: { ...VIEW, q: "", label: bad } };
	for (const markup of [text(change), text({ ...change, path: "/timeline" }), text({ ...change, path: "/map" }), text({ ...change, view: { ...VIEW, q: bad } }), detail(evil, change)]) {
		assert.doesNotMatch(markup, /background:#red/, "a colour is a colour");
		assert.doesNotMatch(markup, /<img|href="javascript|onload="|="[^"]*'[^"]*onerror/);
		assert.ok(markup.includes("&#60;img src=x onerror=alert(1)&#62;&#34;&#39;"));
	}
	assert.equal(String(html`${"<b>"}${html`<b>`}${[1, "&"]}${null}${false}${0}`), "&#60;b&#62;<b>1&#38;0");
});
