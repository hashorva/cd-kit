// The features page, as HTML. Every value in a template is escaped unless it is a template itself.

import { actions, address, agreed, arriving, audience, beside, called, daysBetween, facets, groups, issueUrl, late, layout, leaking, links, locked, looked, matches, numbers, removal, scale, shares, spans, stageOf, STAGES, steps, timeline, usage } from "./model.mjs";

class Html extends String {}
const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const show = (value) => {
	if (value instanceof Html) return value;
	if (Array.isArray(value)) return value.map(show).join("");
	return value === null || value === undefined || value === false ? "" : escape(value);
};
export const html = (strings, ...values) => new Html(strings.reduce((text, part, i) => text + show(values[i - 1]) + part));

const day = (at, options = { day: "numeric", month: "short" }) => new Date(at).toLocaleDateString("en-GB", { timeZone: "UTC", ...options });
const long = { day: "numeric", month: "long" };
const count = (n) => n.toLocaleString("en-GB");
const compact = (n) => n.toLocaleString("en-GB", { notation: "compact", maximumFractionDigits: 1 });
const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
const web = (url) => (/^https?:\/\//.test(url) ? url : "#");
const detail = (feature) => `/f/${encodeURIComponent(feature.name)}`;
const DASHBOARD = "https://dash.cloudflare.com/?to=/:account/flagship";

const icon = (name) => html`<svg class="icon" aria-hidden="true" viewBox="0 0 16 16"><use href="#i-${name}"/></svg>`;
const ICONS = new Html(`<svg width="0" height="0" aria-hidden="true" class="sprite"><defs>
<symbol id="i-test" viewBox="0 0 16 16"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2"/></symbol>
<symbol id="i-broken" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.25"/><path d="m5.75 5.75 4.5 4.5m0-4.5-4.5 4.5"/></symbol>
<symbol id="i-ok" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.25"/><path d="m5.25 8.25 2 2 3.5-4"/></symbol>
<symbol id="i-releasing" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.25"/><path d="M8 8V1.75A6.25 6.25 0 0 1 14.25 8Z" fill="currentColor"/></symbol>
<symbol id="i-live" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.25" fill="currentColor"/></symbol>
<symbol id="i-remove" viewBox="0 0 16 16"><path d="M2.5 4.5h11M6 4.5v-2h4v2m-6 0 .75 9h6.5l.75-9"/></symbol>
<symbol id="i-other" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.25"/><path d="M8 4.75v4m0 2.25v.25"/></symbol>
<symbol id="i-pr" viewBox="0 0 16 16"><circle cx="4" cy="3.5" r="1.75"/><circle cx="4" cy="12.5" r="1.75"/><circle cx="12" cy="12.5" r="1.75"/><path d="M4 5.25v5.5m8 0V6.5a2 2 0 0 0-2-2H7.5m0 0L9 3M7.5 4.5 9 6"/></symbol>
<symbol id="i-merged" viewBox="0 0 16 16"><circle cx="4" cy="3.5" r="1.75"/><circle cx="4" cy="12.5" r="1.75"/><circle cx="12" cy="8.5" r="1.75"/><path d="M4 5.25v5.5m0-5.5c0 2.25 2 3.25 6.25 3.25"/></symbol>
<symbol id="i-out" viewBox="0 0 16 16"><path d="M6 3.5H3.5v9h9V10M9 2.75h4.25V7M13 3 7.5 8.5"/></symbol>
<symbol id="i-search" viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3.25 3.25"/></symbol>
<symbol id="i-update" viewBox="0 0 16 16"><path d="M13.25 8a5.25 5.25 0 1 1-1.5-3.7M12.5 1.75v3h-3"/></symbol>
<symbol id="i-planned" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.25" stroke-dasharray="2.4 2.5"/></symbol>
<symbol id="i-building" viewBox="0 0 16 16"><path d="m5.25 4.5-3.5 3.5 3.5 3.5m5.5-7 3.5 3.5-3.5 3.5M9 3 7 13"/></symbol>
<symbol id="i-wait" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.25"/><path d="M8 4.5V8l2.25 1.5"/></symbol>
</defs></svg>`);

const stageBadge = (stage) => html`<span class="stage ${stage}">${icon(stage)}${STAGES[stage].name}</span>`;

// GitHub's own colours, on a dot, so that the words stay readable in both themes.
const dot = (color) => html`<i class="dot" style="background:#${/^[0-9a-f]{6}$/i.test(color) ? color : "888888"}"></i>`;

/** A form that does one of ACTIONS with a feature. The answer brings the person back to where they were. */
const act = (feature, what, here, inside, more) => html`<form method="post" action="/" data-swap ${more}><input type="hidden" name="back" value="${here}"><input type="hidden" name="feature" value="${feature.name}"><input type="hidden" name="do" value="${what}">${inside}</form>`;

/** Turns a feature on for this browser, and off again. */
function toggle(feature, { chosen, here }) {
	const no = locked(feature);
	if (no) return html`<span class="fixed" role="img" aria-label="${no}" title="${no}">${icon(feature.users === 100 && !feature.disabled ? "ok" : "other")}</span>`;
	const on = chosen.has(feature.name);
	return act(feature, on ? "off" : "on", here, html`<button id="on-${feature.name}" class="switch" role="switch" aria-checked="${String(on)}" aria-label="${feature.name}: on for me" title="${on ? "On" : "Off"} for me, in this browser"><i></i></button>`);
}

/** Said until the last change has reached every server. The script asks again when that time is over. */
const onItsWay = (feature, now) => arriving(feature, now) > 0 && html`<span class="way" data-arrives="${arriving(feature, now)}">${icon("wait")}On its way: up to a minute</span>`;

function track(feature) {
	const all = steps(feature);
	const now = all.find((s) => s.state === "now" || s.state === "broken");
	return html`<span class="track" role="img" aria-label="${all.filter((s) => s.state === "done").length} of 5 steps done${now ? `, next: ${now.name}` : ""}">${all.map((s) => html`<i class="${s.state}"></i>`)}</span>`;
}

const chips = (feature, view) => html`${(feature.labels ?? []).map((l) => html`<a class="chip" data-swap href="${address("/", { ...view, stage: "" }, { label: l.name })}">${dot(l.color)}${l.name}</a>`)}${feature.milestone && html`<a class="chip" data-swap href="${address("/", { ...view, stage: "" }, { milestone: feature.milestone.title })}">${feature.milestone.title}</a>`}`;

function row(feature, page) {
	const { data, view } = page;
	const waits = (feature.blockedBy ?? []).filter((i) => !i.done);
	const open = (feature.prs ?? []).filter((p) => ["open", "draft"].includes(p.state)).length;
	return html`<li class="row">
${toggle(feature, page)}
<div class="what">
<h3><a data-swap href="${detail(feature)}">${called(feature)}</a></h3>
${feature.what && html`<p>${feature.what}</p>`}
<p class="context">${chips(feature, view)}${feature.prs?.length > 0 && html`<span>${icon("pr")}${plural(feature.prs.length, "PR")}${open > 0 && `, ${open} open`}</span>`}<a href="${issueUrl(data.repository, feature.issue)}">#${feature.issue}</a>${waits.length > 0 && html`<span class="waits">${icon("wait")}waits for ${waits.map((i) => `#${i.number}`).join(", ")}</span>`}</p>
</div>
<div class="state">${(view.by || view.stage) && !(view.stage && !view.by) && stageBadge(stageOf(feature))}${track(feature)}${onItsWay(feature, page.now) || html`<span class="soft">${audience(feature)}</span>`}</div>
${feature.planned
		? html`<a class="button" href="${issueUrl(data.repository, feature.issue)}" aria-label="Open issue #${feature.issue}">Issue${icon("out")}</a>`
		: html`<a class="button" href="${web(feature.try)}" aria-label="Open ${feature.name} on the site">Open${icon("out")}</a>`}
</li>`;
}

const meter = ({ closed, all }) => all > 0 && html`<span class="meter" title="${closed} of ${all} issues closed"><i style="width:${Math.round((closed / all) * 100)}%"></i></span><span class="soft">${closed} of ${all} done</span>`;

function results(page) {
	const { data, view, chosen } = page;
	const found = data.features.filter((f) => matches(f, view, chosen));
	if (data.features.length === 0) return html`<div class="empty"><h2>No feature yet</h2><p>What is planned appears here as soon as an issue on GitHub has the type <b>Feature</b>. What has code appears after a pull request adds it to <code>flags.json</code> and is merged.</p></div>`;
	if (found.length === 0) return html`<div class="empty"><h2>No feature matches</h2><p><a data-swap href="/">Clear the filters</a> to see all ${data.features.length}.</p></div>`;
	return groups(found, view.by).map((group) => html`<section class="group">
${group.title && html`<header><h2>${group.stage ? stageBadge(group.stage) : group.url ? html`<a href="${web(group.url)}">${group.title}</a>` : group.title}</h2><span class="soft">${group.hint ?? plural(group.features.length, "feature")}</span>${group.progress && meter(group.progress)}${group.due && html`<span class="soft">due ${day(group.due, long)}</span>`}</header>`}
<ul class="rows">${group.features.map((f) => row(f, page))}</ul>
</section>`);
}

// --- numbers ------------------------------------------------------------------------------

function tiles({ data, now }) {
	if (data.down) return ""; // a zero here would be wrong
	const { waiting, hidden, toEveryone } = numbers(data.features, now);
	const days = usage(data.features, data);
	const asked = data.features.some((f) => f.usage);
	const week = days.slice(-7).reduce((sum, d) => sum + d.on, 0);
	const top = Math.max(1, ...days.map((d) => d.on));
	const tile = (name, value, unit, note, more) => html`<div class="tile"><p class="name">${name}</p><p class="value">${value}${unit && html` <small>${unit}</small>`}</p>${more}<p class="soft">${note}</p></div>`;
	return html`<section class="tiles" aria-label="Numbers">
${tile("Waiting for a test", waiting.count, "", waiting.oldest ? html`longest: <a data-swap href="${detail(waiting.oldest.feature)}">${waiting.oldest.feature.name}</a>, ${plural(waiting.oldest.days, "day")}` : "nothing to try")}
${tile("In production, no users", hidden.count, "", hidden.days === null ? "finished code earns nothing until it is released" : `half of them for ${plural(Math.round(hidden.days), "day")} or longer`)}
${tile("From merge to everyone", toEveryone.days === null ? "–" : count(Math.round(toEveryone.days)), toEveryone.days !== null && (Math.round(toEveryone.days) === 1 ? "day" : "days"), toEveryone.of > 0 ? `median of ${plural(toEveryone.of, "feature")}` : "no feature here has reached everyone")}
${asked
		? tile("New versions shown", compact(week), "", "times in the last 7 days", html`<svg class="spark" viewBox="0 0 120 28" preserveAspectRatio="none" aria-hidden="true"><polyline points="${days.map((d, i) => `${((i / (days.length - 1)) * 120).toFixed(1)},${(26 - (d.on / top) * 24).toFixed(1)}`).join(" ")}"/></svg>`)
		: tile("New versions shown", "–", "", "could not be read: see the end of the page")}
</section>`;
}

function chart(feature, data) {
	if (!feature.usage) return html`<p class="soft">Could not be read: the end of the page says why.</p>`;
	const days = usage([feature], data);
	const total = (part) => days.reduce((sum, d) => sum + d[part], 0);
	if (total("on") + total("off") + total("failed") === 0) return html`<p class="soft">Nobody has reached this feature in the last ${days.length} days, or the code does not ask for the flag yet.</p>`;
	const lines = scale(Math.max(...days.map((d) => d.on + d.off)));
	const top = lines.at(-1);
	const tip = (d) => `${day(d.date, { weekday: "short", ...long })}\n${count(d.on)} new version\n${count(d.off)} old version${d.failed > 0 ? `\n${count(d.failed)} failed, so old version` : ""}`;
	return html`<div class="legend"><span><i class="on"></i>New version</span><span><i class="off"></i>Old version</span></div>
<div class="chart" data-chart tabindex="0" role="img" aria-label="New version shown ${count(total("on"))} times and old version ${count(total("off"))} times in ${days.length} days. The table below has each day.">
<div class="grid">${lines.map((n) => html`<span style="bottom:${(n / top) * 100}%"><b>${n >= 10_000 ? compact(n) : count(n)}</b></span>`)}</div>
<div class="columns">${days.map((d) => html`<span data-tip="${tip(d)}">${d.off > 0 && html`<i class="off" style="height:${((d.off / top) * 100).toFixed(2)}%"></i>`}${d.on > 0 && html`<i class="on" style="height:${((d.on / top) * 100).toFixed(2)}%"></i>`}</span>`)}</div>
</div>
<div class="axis"><span>${day(days[0].date)}</span><span>${day(days[days.length >> 1].date)}</span><span>${day(days.at(-1).date)}</span></div>
${total("failed") > 0 && html`<p class="alert">${icon("broken")}${count(total("failed"))} questions failed, and those visitors got the old version. A wrong flag name in the code is the usual cause.</p>`}
<details><summary>Table</summary><table><thead><tr><th>Day</th><th>New version</th><th>Old version</th><th>Failed</th></tr></thead><tbody>${days.filter((d) => d.on + d.off + d.failed > 0).reverse().map((d) => html`<tr><td>${day(d.date)}</td><td>${count(d.on)}</td><td>${count(d.off)}</td><td>${count(d.failed)}</td></tr>`)}</tbody></table></details>
<p class="soft">Each time a page or an API asked for the flag, not each person. Your own tests count as new version.</p>`;
}

// --- filters --------------------------------------------------------------------------------

function filters(path, page) {
	const { data, view, chosen } = page;
	const all = facets(data.features);
	const others = data.features.filter((f) => matches(f, { ...view, stage: "" }, chosen));
	const stages = Object.keys(STAGES).filter((key) => view.stage === key || others.some((f) => stageOf(f) === key));
	const pick = (name, label, options, any) => options.length > 0 && html`<label class="pick"><span class="soft">${label}</span><select name="${name}">${any && html`<option value="">${any}</option>`}${options.map((o) => html`<option value="${o.value}" ${o.value === view[name] ? new Html("selected") : ""}>${o.text}${o.count && ` (${o.count})`}</option>`)}</select></label>`;
	const active = ["q", "stage", "label", "milestone", "epic", "mine"].some((name) => view[name]);
	return html`<form class="filters" method="get" action="${path}" data-filter role="search">
<div class="line">
<label class="search">${icon("search")}<input id="q" type="search" name="q" value="${view.q}" placeholder="Search a feature, issue or PR" aria-label="Search" autocomplete="off"></label>
${pick("label", "Label", all.label, "Any")}${pick("milestone", "Milestone", all.milestone, "Any")}${pick("epic", "Epic", all.epic, "Any")}
${path === "/" && pick("by", "Group by", [{ value: "", text: "Stage" }, { value: "epic", text: "Epic" }, { value: "milestone", text: "Milestone" }, { value: "name", text: "Nothing" }])}
</div>
<div class="line stages" data-part="stages">
<label class="pill"><input id="stage-all" type="radio" name="stage" value="" ${view.stage ? "" : new Html("checked")}><span>All <b>${others.length}</b></span></label>
${stages.map((key) => html`<label class="pill"><input id="stage-${key}" type="radio" name="stage" value="${key}" ${view.stage === key ? new Html("checked") : ""}><span class="stage ${key}">${icon(key)}${STAGES[key].name} <b>${others.filter((f) => stageOf(f) === key).length}</b></span></label>`)}
<label class="pill"><input id="mine" type="checkbox" name="mine" value="yes" ${view.mine ? new Html("checked") : ""}><span>On for me <b>${chosen.size}</b></span></label>
${active && html`<a class="clear" data-swap href="${path}">Clear</a>`}
<noscript><button>Filter</button></noscript>
</div>
</form>`;
}

// --- time -----------------------------------------------------------------------------------

function happened({ kind, users, taken, note, pr }) {
	if (kind === "merged") return [`merged`, html`<a href="${web(pr.url)}">#${pr.number} ${pr.title}</a> was merged`];
	return {
		created: ["test", "got its flag, hidden from users"],
		ok: ["ok", "was tested: it works in production"],
		broken: ["broken", `was reported broken${taken ? " and taken back from users" : ""}${note ? `: ${note}` : ""}`],
		release: [users === 100 ? "live" : "releasing", users === 100 ? "was released to everyone" : `was released to ${users}% of users`],
		reduce: ["releasing", users === 0 ? "was taken back from users" : `was taken back to ${users}% of users`],
		disabled: ["broken", "was switched off for everybody in the Cloudflare dashboard"],
		enabled: ["other", "was switched on again in the Cloudflare dashboard"],
		rules: ["other", "got other rules in the Cloudflare dashboard"],
	}[kind];
}

function history(list, { named }) {
	const days = Map.groupBy(list, (event) => event.at.slice(0, 10));
	return html`<ol class="history">${[...days].map(([date, all]) => html`<li><h3>${day(date, { ...long, year: "numeric" })}</h3><ul>${all.map((event) => {
		const [sign, text] = happened(event);
		return html`<li class="${sign}">${icon(sign)}<p>${named && html`${event.features.map((f, i) => html`${i > 0 && ", "}<a class="name" data-swap href="${detail(f)}">${called(f)}</a>`)}${event.kind === "merged" ? ": " : " "}`}${named || event.kind === "merged" ? text : `${text[0].toUpperCase()}${text.slice(1)}`}${event.by && html` <span class="soft">by ${event.by}</span>`}</p><time datetime="${event.at}">${new Date(event.at).toISOString().slice(11, 16)}</time></li>`;
	})}</ul></li>`)}</ol>`;
}

const SPANS = { hidden: "Hidden", some: "Some users", all: "Everyone", broken: "Broken" };

/** One lane for each feature: how long it was hidden, and since when users have it. */
function lanes(features, now) {
	const { lanes: all, marks } = spans(features, now);
	if (all.length === 0) return "";
	const what = ({ kind, users }) => (kind === "some" ? `${users}% of users` : SPANS[kind] ?? "Unknown");
	const tip = (s) => `${what(s)}\n${day(s.from, long)} to ${s.to === now ? "today" : day(s.to, long)}, ${plural(s.days, "day")}`;
	return html`<section class="card lanes"><header><h2>Who had it, and since when</h2><div class="legend">${Object.entries(SPANS).filter(([kind]) => all.some((l) => l.spans.some((s) => s.kind === kind))).map(([kind, name]) => html`<span><i class="${kind}"></i>${name}</span>`)}</div></header>
<div class="plot"><div class="marks">${marks.map((m) => html`<span style="left:${m.left.toFixed(2)}%"><b>${day(m.at)}</b></span>`)}</div>
${all.map(({ feature, spans: list }) => html`<div class="lane"><a data-swap href="${detail(feature)}">${feature.name}</a><div role="img" aria-label="${list.map((s) => tip(s).replace("\n", ", ")).join("; ")}">${list.map((s) => html`<i class="${s.kind}" data-tip="${tip(s)}" style="left:${s.left.toFixed(2)}%;width:${s.width.toFixed(2)}%"></i>`)}</div></div>`)}</div></section>`;
}

const SHOWN = 200;

function time(page) {
	const { data, view, chosen } = page;
	const found = data.features.filter((f) => matches(f, view, chosen));
	const list = timeline(found);
	if (list.length === 0) return html`<div class="empty"><h2>Nothing has happened yet</h2><p>Merges, tests and releases of these features will show here.</p></div>`;
	return html`${lanes(found, page.now)}${history(list.slice(0, SHOWN), { named: true })}${list.length > SHOWN && html`<p class="soft">The last ${SHOWN} of ${count(list.length)}. Filter to see older ones.</p>`}`;
}

// --- relations --------------------------------------------------------------------------------

function graph(features, { data }, self) {
	const plan = layout(links(features, data.repository, data.features));
	const curve = ({ from, to, done }) => {
		const bend = Math.max(24, (to.x - from.x) / 2);
		return html`<path class="${done ? "done" : ""}" d="M${from.x} ${from.y}C${from.x + bend} ${from.y} ${to.x - bend} ${to.y} ${to.x - 5} ${to.y}"/><path class="${done ? "done" : ""}" d="m${to.x - 6} ${to.y - 4} 5 4-5 4"/>`;
	};
	return html`<div class="scroll" tabindex="0" role="group" aria-label="What waits for what, from left to right"><div class="graph" style="width:${plan.full.width}px;height:${plan.full.height}px">
<svg width="${plan.full.width}" height="${plan.full.height}" aria-hidden="true">${plan.edges.map(curve)}</svg>
${plan.nodes.map(({ x, y, issue, feature }) => html`<a class="node ${feature ? "" : "issue"} ${feature && feature.name === self ? "self" : ""}" style="left:${x}px;top:${y}px;width:${plan.width}px;height:${plan.height}px" ${feature ? html`data-swap href="${detail(feature)}"` : html`href="${web(issue.url)}"`}><b>${feature ? called(feature) : issue.title}</b><span>${feature ? stageBadge(stageOf(feature)) : html`<span class="soft">Issue #${issue.number}, ${issue.done ? "done" : "open"}</span>`}</span></a>`)}
</div></div>`;
}

const mini = (feature) => html`<li><a data-swap href="${detail(feature)}">${called(feature)}</a>${stageBadge(stageOf(feature))}</li>`;

function map(page) {
	const { data, view, chosen } = page;
	const found = data.features.filter((f) => matches(f, view, chosen));
	const linked = links(found, data.repository).edges.length > 0;
	const together = groups(found, found.some((f) => f.epic) ? "epic" : "milestone").filter((g) => g.url);
	return html`<section class="group"><header><h2>What waits for what</h2><span class="soft">from left to right</span></header>
${linked ? graph(found, page) : html`<div class="empty"><h2>No feature waits for another</h2><p>To draw an order here, open an issue on GitHub, choose <b>Relationships</b>, then <b>Mark as blocked by</b>. The issues of features and any other issue can be linked.</p></div>`}</section>
${together.length > 0 && html`<section class="group"><header><h2>What belongs together</h2><span class="soft">by epic or milestone</span></header><div class="cards">${together.map((g) => html`<article class="card"><h3><a href="${web(g.url)}">${g.title}</a></h3><p class="progress">${g.progress && meter(g.progress)}</p><ul class="minis">${g.features.map(mini)}</ul></article>`)}</div></section>`}`;
}

// --- one feature ---------------------------------------------------------------------------------

const PR_STATE = { merged: "Merged", open: "Open", draft: "Draft", closed: "Closed" };

const SIGNS = { ok: "done", broken: "bad", other: "" };
const said = (lines, now) => html`<ul class="checks">${lines.map(({ sign, text, open, at }) => html`<li class="${SIGNS[sign]}">${icon(sign)}<p>${text}${open && html` ${open.slice(0, 5).map((a, i) => html`${i > 0 && ", "}<a href="${web(a)}">${a}</a>`)}${open.length > 5 && ` and ${open.length - 5} more`}`}${at && html` <span class="soft">${clock(at, now)}</span>`}</p></li>`)}</ul>`;

/** What the site answers now. It comes after the page, in its own request. */
export function proven(feature, answers) {
	const why = !feature.shows ? "flags.json has no \"shows\" for it: a piece of the page that only the new version has." : "Its address is on another domain, where this page cannot turn it on.";
	return html`<div data-part="proof">${answers ? said(agreed(feature, answers)) : said([{ sign: "other", text: `Nobody knows whether strangers see it. ${why}` }])}</div>`;
}

function hidden(feature, { data, now }) {
	return html`<section class="card"><h2>${feature.users === 0 || feature.disabled ? "Is it really hidden?" : "Does the site show it?"}</h2>
<div data-part="proof" data-load="${detail(feature)}/proof"><p class="soft">Asking ${data.domain}… <noscript><a href="${detail(feature)}/proof">Ask it</a></noscript></p></div>
${said(looked(feature), now)}</section>`;
}

/** A feature that exists only on GitHub so far. */
function plan(feature, page, issue) {
	return html`<section class="card"><h2>What comes next</h2><ul class="checks">
<li class="${feature.milestone ? "done" : ""}">${icon(feature.milestone ? "ok" : "wait")}<p>A milestone says which goal it belongs to</p></li>
<li class="${feature.steps?.length > 0 ? "done" : ""}">${icon(feature.steps?.length > 0 ? "ok" : "wait")}<p>Sub-issues split it into steps of one pull request each</p></li>
<li>${icon("wait")}<p>Its first pull request adds it to <code>flags.json</code>, with <code>"issue": ${feature.issue}</code>. After the merge it can be turned on here</p></li>
</ul><a class="button" href="${issue}">Open the issue${icon("out")}</a></section>`;
}

/** What a person decides about a feature, each a button. */
function decide(feature, { data, chosen, now, here }) {
	/** Nobody can say whether it works before they have seen it. */
	const first = ["test", "broken"].includes(stageOf(feature)) && !locked(feature) && !chosen.has(feature.name);
	const { all, next } = shares(feature);
	const button = (what, name, text, strong) => act(feature, what, here, html`<button ${strong ? new Html('class="strong"') : ""}>${name}</button><p class="soft">${text}</p>`);
	const buttons = {
		on: () => button("on", "Turn on for me", "Only this browser gets it. Then open the site and try it.", true),
		ok: () => button("ok", "It works", "I tried it on the real site. Now it can be released.", !first),
		broken: () => act(feature, "broken", here, html`<label for="note" class="unseen">What is wrong</label><input id="note" type="text" name="note" maxlength="500" placeholder="What is wrong?" autocomplete="off"><button>It is broken</button><p class="soft">${feature.users > 0 ? "Users lose it" : "Users stay without it"}. Whoever turned it on keeps it, to test the fix.</p>`),
		release: () => act(feature, "release", here, html`<span class="line"><label class="pick"><select name="users" aria-label="Release to">${all.map((n) => html`<option value="${n}" ${n === next ? new Html("selected") : ""}>to ${n === 100 ? "everyone" : `${n}% of users`}</option>`)}</select></label><button class="strong">Release</button></span><p class="soft">${feature.users > 0 ? `${feature.users}% have it now. ` : ""}A share is always the same visitors, and they keep it when it grows.</p>`),
		hide: () => button("hide", "Turn off for users", "Whoever turned it on for themselves keeps it."),
	};
	const list = [...(first ? ["on"] : []), ...actions(feature)];
	if (list.length === 0) return html`<section class="card"><h2>What to do next</h2><p class="soft">${feature.disabled ? "It is switched off for everybody in the Cloudflare dashboard. Switch it on there to go on: users stay without it." : locked(feature)}</p><a class="button" href="${DASHBOARD}">Open Cloudflare${icon("out")}</a></section>`;
	return html`<section class="card decide"><h2>What to do next</h2>${arriving(feature, now) > 0 && html`<p class="soft">The last change is on its way. For up to a minute a visitor may get the old and the new version in turn.</p>`}
${stageOf(feature) === "remove" && html`<p class="soft">Everyone has had it for two weeks, so the old version and the flag can leave the code.</p><a class="button strong" href="${removal(feature, data.repository)}">Create the issue for it${icon("out")}</a>`}
${list.map((name) => buttons[name]())}</section>`;
}

/** The question before more users get a feature. */
export function sure(feature, { users, back, domain }) {
	const who = users === 100 ? "everyone" : `${users}% of users`;
	return html`<article class="message"><h1>Release ${feature.name} to ${who}?</h1><p>${users === 100 ? `Every visitor of ${domain} gets it` : `${users}% of the visitors of ${domain} get it, always the same ones`}, within a minute. You can turn it off again here.</p>${act(feature, "release", back, html`<input type="hidden" name="users" value="${users}"><input type="hidden" name="sure" value="yes"><button class="strong">Yes, release to ${who}</button> <a class="button" href="${back}">Not now</a>`)}</article>`;
}

export function one(feature, page) {
	const { data, now, chosen } = page;
	const issue = issueUrl(data.repository, feature.issue);
	const past = timeline([feature]);
	const no = locked(feature);
	const together = beside(feature, data.features);
	const linked = (feature.blockedBy ?? []).length + (feature.blocks ?? []).length > 0;
	const list = (title, items) => items?.length > 0 && html`<dt>${title}</dt><dd>${items}</dd>`;
	return html`<article class="one">
<p class="crumb"><a data-swap href="/">All features</a></p>
<header class="head"><div><h1>${called(feature)}</h1>${feature.what && html`<p class="lead">${feature.what}</p>`}</div>
<div class="do">${feature.planned ? html`<a class="button strong" href="${issue}">Open the issue${icon("out")}</a>` : no ? html`<span class="soft">${no}</span>` : html`<span class="mine">${toggle(feature, page)}<label for="on-${feature.name}">${chosen.has(feature.name) ? "On for me" : "Off for me"}</label></span>${onItsWay(feature, now)}`}${!feature.planned && html`<a class="button strong" href="${web(feature.try)}">Open on the site${icon("out")}</a>`}</div></header>
<section class="card"><div class="status">${stageBadge(stageOf(feature))}<span>${STAGES[stageOf(feature)].hint}</span><span class="soft">Who has it: ${audience(feature)}</span></div>${feature.verdict === "broken" && html`<p class="alert">${icon("broken")}<span>${feature.note || "It was reported broken."}${feature.by && ` (${feature.by})`}</span></p>`}${feature.stage === "test" && feature.built && feature.changed && html`<p class="soft">Its code last changed on ${day(feature.built, long)}. What was said before that was about an older version.</p>`}
<ol class="steps">${steps(feature).map((s) => html`<li class="${s.state}"><i></i><b>${s.name}${s.name === "Some users" && stageOf(feature) === "releasing" ? `: ${feature.users}%` : ""}</b><span class="soft">${s.at ? day(s.at, long) : s.state === "now" ? "next" : s.state === "broken" ? "broken, needs a fix" : ""}</span></li>`)}</ol></section>
<div class="two"><div>
${!feature.planned && html`${hidden(feature, page)}<section class="card"><h2>How often it was shown</h2>${chart(feature, data)}</section>`}
<section class="card"><h2>Relations</h2>${linked ? graph([feature], page, feature.name) : html`<p class="soft">This feature waits for nothing, and nothing waits for it.</p>`}
${together.map((group) => html`<div class="with"><h3>Also in ${group.why}</h3><ul class="minis">${group.features.map(mini)}</ul></div>`)}</section>
<section class="card"><h2>What happened</h2>${past.length > 0 ? history(past, { named: false }) : html`<p class="soft">Nothing yet.</p>`}</section>
</div><aside>
${feature.planned ? plan(feature, page, issue) : decide(feature, page)}
<section class="card"><h2>Context</h2><dl>
${list("Issue", [html`<a href="${issue}">#${feature.issue} ${feature.title ?? ""}</a>${feature.closed && html` <span class="soft">closed</span>`}`])}
${list("Labels", feature.labels?.length > 0 && [html`<span class="context">${feature.labels.map((l) => html`<a class="chip" data-swap href="${address("/", {}, { label: l.name })}">${dot(l.color)}${l.name}</a>`)}</span>`])}
${list("Milestone", feature.milestone && [html`<a href="${web(feature.milestone.url)}">${feature.milestone.title}</a>${feature.milestone.due && html` <span class="soft">due ${day(feature.milestone.due, long)}</span>`}<span class="progress">${meter(feature.milestone)}</span>`])}
${list("Epic", feature.epic && [html`<a href="${web(feature.epic.url)}">${feature.epic.title}</a><span class="progress">${meter(feature.epic)}</span>`])}
${list("Who", feature.people?.map((name, i) => html`${i > 0 && ", "}<a href="https://github.com/${name}">${name}</a>`))}
${list("Steps", feature.steps?.length > 0 && [html`<ul class="checks">${feature.steps.map((s) => html`<li class="${s.done ? "done" : ""}">${icon(s.done ? "ok" : "wait")}<a href="${web(s.url)}">${s.title}</a></li>`)}</ul>`])}
</dl></section>
${feature.prs?.length > 0 && html`<section class="card"><h2>Pull requests</h2><ul class="prs">${feature.prs.map((p) => html`<li>${icon(p.state === "merged" ? "merged" : "pr")}<p><a href="${web(p.url)}">${p.title}</a><span class="soft">#${p.number}, ${PR_STATE[p.state].toLowerCase()}${p.at ? ` ${day(p.at)}` : ""}</span></p></li>`)}</ul></section>`}
${feature.mentions?.length > 0 && html`<section class="card"><h2>Mentioned in</h2><ul class="prs">${feature.mentions.map((i) => html`<li>${icon(i.done ? "ok" : "wait")}<p><a href="${web(i.url)}">${i.title}</a><span class="soft">#${i.number}, ${i.done ? "closed" : "open"}</span></p></li>`)}</ul></section>`}
</aside></div>
</article>`;
}

// --- the page ---------------------------------------------------------------------------------------

export function message(title, body, back) {
	return html`<article class="message"><h1>${title}</h1><p>${body}</p>${back && html`<p><a class="button" href="${back}">Back</a></p>`}</article>`;
}

function mine({ data, chosen, here, now }) {
	const names = data.features.filter((f) => chosen.has(f.name));
	const open = html`<form method="post" action="/" data-swap><input type="hidden" name="back" value="${here}"><input type="hidden" name="do" value="public"><button>Show me the public version</button></form>`;
	if (names.length === 0) return html`<div class="mine-bar" data-part="mine" role="status"><p>${data.down ? html`Nobody knows now what this browser sees of ${data.domain}.` : html`You see <b>the public version</b> of ${data.domain}.`}</p></div>`;
	return html`<div class="mine-bar changed" data-part="mine" role="status"><p><b>On in this browser only:</b> ${names.map((f, i) => html`${i > 0 && ", "}<a data-swap href="${detail(f)}">${f.name}</a>${arriving(f, now) > 0 && " (on its way)"}`)}.</p>${open}</div>`;
}

/** A time for people. The script turns it into "3 min ago", and into the clock of the person who looks. */
const clock = (at, now) => html`<time datetime="${new Date(at).toISOString()}" data-ago>${day(at) !== day(now) && `${day(at)}, `}${new Date(at).toISOString().slice(11, 16)} UTC</time>`;

const updated = ({ data, now, here }) => html`<p class="updated" data-part="updated"><span class="soft">${data.down ? "Tried" : "Updated"} ${clock(data.read, now)}</span><a id="update" class="button" data-swap data-fresh href="${here}">${icon("update")}Update</a></p>`;

const runs = (data) => `https://github.com/${data.repository}/actions/workflows/cd-flags.yml`;

const silent = ({ data, now }) => html`<div data-part="silent">${leaking(data.features).map((f) => html`<p class="alert" role="alert">${icon("broken")}<span><b>Everyone can see <a data-swap href="${detail(f)}">${f.name}</a></b>, though it is off for users.</span></p>`)}${late(data, now) && html`<p class="alert" role="alert">${icon("broken")}<span><b>What comes from GitHub is old</b>: plans, labels, milestones and pull requests are from ${day(data.at, long)}. <a href="${runs(data)}">The run that reads them</a> should come at least once a day. Who has a feature is still asked now.</span></p>`}${(data.left ?? []).map((f) => html`<p class="note">${icon("remove")}<span><b>${f.name}</b> has left the code. When no older version can come back, <a href="${DASHBOARD}">delete its flag in Cloudflare</a> and close <a href="${issueUrl(data.repository, f.issue)}">#${f.issue}</a>.</span></p>`)}${data.down && html`<p class="alert" role="alert">${icon("broken")}<span><b>Flagship did not answer</b>, so this page does not know who has which feature. It shows nothing older instead. The site keeps working: a flag that cannot be read is off. ${data.down}</span></p>`}</div>`;

export const TABS = { "/": "Features", "/timeline": "Timeline", "/map": "Map" };

/** The whole document. `assets` has the style and the script, written by scripts/panel.mjs. */
export function document(title, body, assets, page) {
	const { data } = page ?? {};
	return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${new Html(assets.style)}</style>
${data && html`<script src="/page.js?${assets.version}" defer></script>`}
</head>
<body>${data && ICONS}${data && html`<div class="top"><a class="brand" data-swap href="/">${data.domain} <span>features</span></a><nav data-part="tabs" aria-label="Views">${Object.entries(TABS).map(([path, name]) => html`<a data-swap href="${address(path, page.view, { by: "" })}" ${path === page.path ? new Html('aria-current="page"') : ""}>${name}</a>`)}</nav>${updated(page)}</div>${mine(page)}${silent(page)}`}
<main ${data && new Html('data-part="main"')}>${body}</main>
${data && html`<footer><p>Who has a feature, its history and its numbers come from Cloudflare Flagship, each time this page is opened or updated, and the buttons change it there. Issues, labels, milestones, links and pull requests come from GitHub, last read ${clock(data.at, page.now)}: after a deploy, after a change on the issue of a feature or of a milestone, and once a day. To read them now, choose Run workflow <a href="${runs(data)}">on GitHub</a>.</p>
${data.missing.length > 0 && html`<ul>${data.missing.map((m) => html`<li><b>${m.part}</b> could not be read: ${m.why}</li>`)}</ul>`}
<p>If this page does not work, the site does: the same can be done <a href="${DASHBOARD}">in Cloudflare</a>.</p></footer>`}
</body>
</html>`;
}

export function view(page) {
	if (page.path === "/") return html`<h1 class="unseen">Features</h1>${tiles(page)}${filters("/", page)}<div data-part="results">${results(page)}</div>`;
	return html`<h1 class="unseen">${TABS[page.path]}</h1>${filters(page.path, page)}<div data-part="results">${page.path === "/map" ? map(page) : time(page)}</div>`;
}
