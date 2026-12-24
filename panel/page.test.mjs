// What the features page works out and shows. Run: node --test panel/page.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { address, beside, commands, facets, groups, layout, links, matches, numbers, readView, scale, spans, stageOf, steps, timeline, usage } from "./model.mjs";
import { document, html, one, view } from "./views.mjs";

const NOW = Date.parse("2026-12-24T10:00:00Z");
const URL_OF = (n) => `https://github.com/o/r/issues/${n}`;
const issue = (number, change) => ({ number, title: `Issue ${number}`, done: false, url: URL_OF(number), ...change });
const label = (name, color = "1f63b5") => ({ name, color });
const WAVE = { title: "Wave 1", url: "https://github.com/o/r/milestone/1", due: "2027-01-31", closed: 1, all: 4 };
const EPIC = { ...issue(50, { title: "A better shop" }), closed: 2, all: 8 };
const feature = (name, number, change) => ({
	name, issue: number, what: `What ${name} does`, title: `Title of ${name}`, try: `https://example.com/${name}`,
	users: 0, disabled: false, marked: true, since: "2026-12-20", stage: "test",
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
const HERO = feature("hero", 13, { labels: [label("shop"), label("design")], milestone: WAVE, since: "2026-12-14", blocks: [issue(12)], events: [{ at: "2026-12-14T09:00:00Z", kind: "created" }] });
const LEGAL = feature("legal", 14, {
	stage: "remove", users: 100, prs: [CHECKOUT.prs[0]],
	events: [{ at: "2026-11-01T09:00:00Z", kind: "created" }, { at: "2026-11-03T09:00:00Z", kind: "ok" }, { at: "2026-11-07T09:00:00Z", kind: "release", users: 100 }],
	shares: [{ at: "2026-11-01T09:00:00Z", users: 0, broken: false }, { at: "2026-11-07T09:00:00Z", users: 100, broken: false }],
});
const ALL = [CHECKOUT, HERO, LEGAL];
const VIEW = readView(new URLSearchParams());
const names = (list) => list.map((f) => f.name);
const filtered = (change, chosen = new Set()) => names(ALL.filter((f) => matches(f, { ...VIEW, ...change }, chosen)));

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

test("what to write next fits the stage, and never releases what was not tested", () => {
	const texts = (stage, change) => commands(feature("x", 1, { stage, ...change })).map((c) => c.text.trim());
	assert.deepEqual(texts("test"), ["/flag ok", "/flag broken"]);
	assert.deepEqual(texts("broken"), ["/flag ok"]);
	assert.deepEqual(texts("ok"), ["/flag release 10", "/flag release all", "/flag broken"]);
	assert.deepEqual(texts("releasing", { users: 10 }), ["/flag release 50", "/flag release all", "/flag broken", "/flag off"]);
	assert.deepEqual(texts("releasing", { users: 50 }), ["/flag release all", "/flag broken", "/flag off"]);
	for (const stage of ["live", "remove"]) assert.deepEqual(texts(stage), ["/flag broken", "/flag off"]);
	assert.deepEqual(texts("anything"), ["/flag off"]);
});

// --- the page -----------------------------------------------------------------------------

const page = (change = {}) => {
	const { features = ALL, missing = [], ...rest } = change;
	return { data: { repository: "o/r", domain: "example.com", today: "2026-12-24", from: "2026-11-25", at: NOW, missing, features }, now: NOW, publicKey: "KEY", chosen: new Set(), until: NOW + 7 * 86_400_000, path: "/", here: "/", view: VIEW, ...rest };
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
	assert.match(text({ features: [] }), /No feature is behind a flag yet/);
	assert.doesNotMatch(text({ features: [LEGAL] }), /name="milestone"|name="label"/, "no filter without a choice");
});

test("one feature shows everything it is linked to", () => {
	const markup = detail(CHECKOUT);
	for (const part of ["Title of checkout", "A better shop", "2 of 8 done", "1 of 4 done", "due 31 January", "https://github.com/zam", "Issue 21", "Issue 70", "#31, merged 1 Dec", "#32, draft", "Was released to 10% of users", "/flag release 50", "2 questions failed", "Some users: 10%", 'href="/f/hero"', "Issue #90, open"]) assert.ok(markup.includes(part), part);
	assert.match(markup, /aria-label="New version shown 15 times and old version 135 times in 30 days/);
	assert.match(markup, /<td>23 Dec<\/td><td>10<\/td><td>90<\/td><td>0<\/td>/);
	const bare = detail(feature("bare", 1, { failed: true, stage: undefined, users: undefined, title: undefined, labels: undefined, milestone: undefined, epic: undefined, prs: undefined, steps: undefined, people: undefined, blockedBy: undefined, blocks: undefined, mentions: undefined, events: undefined, shares: undefined, usage: undefined }));
	assert.match(bare, /could not be read from Flagship/);
	assert.match(bare, /needs the permission Account Analytics Read/);
	assert.doesNotMatch(bare, /undefined|NaN|\[object/);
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
