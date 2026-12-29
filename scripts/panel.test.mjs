// The features page: who may use it, what its buttons do, the cookie that app/features.ts reads, and what
// panel.mjs prepares for the deploy. What it shows is in panel/page.test.mjs. Run: node --test scripts/panel.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { COOKIE, testerId, withFeatures } from "../app/features.ts";
import { proof } from "../panel/proof.mjs";
import { backTo, handle } from "../panel/worker.mjs";
import { untouched } from "./flag-rules.mjs";
import { address, build, content, visit as visitPage, workerName } from "./panel.mjs";

const NOW = Date.parse("2026-12-24T10:00:00Z");
const ME = "0f8e2a1c-1111-4222-8333-944455556666";
const OTHER = "9d7c6b5a-1111-4222-8333-944455556666";
const feature = (name, change) => ({ name, what: `What ${name} does`, issue: 12, try: `https://example.com/${name}`, ...change });
const data = (features = [feature("checkout"), feature("hero")]) => content(address("features.example.com"), { repository: "o/r", at: NOW, missing: [], features });
const flag = (key, change) => ({ ...untouched(key), changed: "2026-12-20T09:00:00Z", ...change });
/** Flagship with these flags, and what the page changed in it. A click works on what is there, once. */
const engine = (...flags) => {
	const now = new Map(flags.map((f) => [f.key, f]));
	const changes = [];
	return {
		changes, now,
		list: async () => [...now.values()],
		history: async () => ({ states: [], whole: true }),
		usage: async () => ({}),
		change: async (key, { edit }, given) => {
			const state = now.get(key) ?? untouched(key);
			now.set(key, { ...state, ...edit(state), changed: new Date(NOW).toISOString() });
			changes.push([key, given.issue]);
		},
	};
};
const OK = { verdict: "ok", verdict_at: "2026-12-20T09:00:00Z" };
const ASSETS = { style: "body{}", script: "// the script", version: "v1" };
const ask = (cookie) => new Request("https://example.com/", { headers: cookie ? { cookie } : {} });
const asTester = (id) => `a=b; ${COOKIE}=${id}; c=d`;

// --- the cookie -------------------------------------------------------------------------

test("the cookie names a browser, and anything else in it is nobody", () => {
	assert.equal(testerId(ask(asTester(ME))), ME);
	assert.equal(testerId(ask(`${COOKIE}=broken; ${COOKIE}=${ME}`)), ME, "a second cookie of that name does not hide it");
	for (const cookie of ["", COOKIE, `${COOKIE}=`, `${COOKIE}=x`, `${COOKIE}=${ME}x`, `${COOKIE}=${ME.toUpperCase()}`, `x${COOKIE}=${ME}`]) assert.equal(testerId(ask(cookie)), "", cookie);
});

/** A page of an application. It wants to be in every cache, and says which flags it asked. */
const CACHED = { "cache-control": "public, max-age=60", "cdn-cache-control": "max-age=60", "cloudflare-cdn-cache-control": "max-age=60", "surrogate-control": "max-age=60", etag: "x" };
const app = async (names, { flags, cookie = "", status = 201, late } = {}) => {
	const asked = [];
	flags ??= { getBooleanValue: async (name, fallback, context) => (asked.push([name, fallback, context]), name === "checkout" && context.tester === ME) };
	const response = await withFeatures(ask(cookie), { flags: flags === "none" ? undefined : flags }, async (isOn) => {
		const on = [];
		for (const name of names) if (await isOn(name, "v1")) on.push(name);
		late?.(isOn);
		return new Response(on.join(), { status, headers: CACHED });
	});
	const headers = Object.fromEntries(response.headers);
	return { asked, headers, status: response.status, text: await response.text(), cache: Object.keys(headers).filter((name) => /cache|surrogate/.test(name)).map((name) => headers[name]) };
};

/** Cache-Control and CDN-Cache-Control. The second stays when something later rewrites the first. */
const NEVER = ["private, no-store", "no-store"];

test("the application tells Flagship who asks, and no answer means off", async () => {
	const cookie = asTester(ME);
	const { asked, text } = await app(["checkout", "hero"], { cookie });
	assert.deepEqual(asked, [["checkout", false, { tester: ME, targetingKey: "v1" }], ["hero", false, { tester: ME, targetingKey: "v1" }]]);
	assert.deepEqual((await app(["checkout"])).asked, [["checkout", false, { tester: "", targetingKey: "v1" }]]);
	assert.equal(text, "checkout");
	for (const flags of [{ getBooleanValue: async () => { throw new Error("down"); } }, "none"]) {
		const { text: nothing, cache } = await app(["checkout"], { cookie, flags });
		assert.deepEqual([nothing, cache], ["", NEVER], "a page that could not ask is as little for a cache");
	}
});

test("a flag service that hangs means off after a second, once for the whole page", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const said = t.mock.method(console, "error", () => {});
	const tick = async (ms) => { for (let i = 0; i < 10; i++) await null; t.mock.timers.tick(ms); };
	const asked = [];
	const page = app(["fast", "checkout", "hero"], { flags: { getBooleanValue: (name) => (asked.push(name), name === "fast" ? Promise.resolve(true) : new Promise(() => {})) } });
	let done = false;
	page.then(() => (done = true));
	await tick(999);
	await tick(0);
	assert.equal(done, false, "it still waits");
	await tick(1);
	const { text, cache } = await page;
	assert.deepEqual([text, asked, cache], ["fast", ["fast", "checkout"], NEVER], "what came in time counts, and nothing else is asked");
	assert.match(said.mock.calls[0].arguments[0], /did not answer for "checkout" within 1000 ms/);
	await tick(5000);
	assert.equal(said.mock.callCount(), 1, "no clock is left running");
	const both = withFeatures(ask(""), { flags: { getBooleanValue: () => new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 3000)) } }, async (isOn) => new Response((await Promise.all([isOn("a", "v"), isOn("b", "v")])).join()));
	await tick(1000);
	assert.equal(await (await both).text(), "false,false");
	assert.equal(said.mock.callCount(), 2, "two at once are said once");
	await tick(5000); // an answer that comes too late and fails must not end the process
});

test("a page that depends on a flag is never cached, whoever it is for", async () => {
	const everyone = { getBooleanValue: async () => true };
	const nobody = { getBooleanValue: async () => false };
	const cookie = asTester(ME);
	for (const [who, options] of [["a tester", { cookie }], ["a user without it", {}], ["a user of the 10%", { flags: everyone }], ["a user, before its release", { flags: nobody }]]) {
		const { cache, headers, status } = await app(["checkout"], options);
		assert.deepEqual([cache, headers.etag, status], [NEVER, "x", 201], who);
	}
	assert.deepEqual((await app(["checkout"], { status: 200 })).status, 200);
});

test("a page that asks for no flag keeps its cache, also for a tester", async () => {
	const { headers, asked } = await app([], { cookie: asTester(ME) });
	assert.deepEqual([asked, headers["cache-control"], headers["cdn-cache-control"]], [[], "public, max-age=60", "max-age=60"]);
});

test("whoever asks first when the page has already left gets the old version", async (t) => {
	const said = t.mock.method(console, "error", () => {});
	let isOnLater;
	const everyone = { getBooleanValue: async () => true };
	const { headers } = await app([], { flags: everyone, late: (isOn) => (isOnLater = isOn) });
	assert.equal(await isOnLater("checkout", "v1"), false, "the page may be in a cache by now");
	assert.equal(headers["cache-control"], "public, max-age=60");
	assert.match(said.mock.calls[0].arguments[0], /"checkout" was asked for after the answer had left/);
	await app(["hero"], { flags: everyone, late: (isOn) => (isOnLater = isOn) });
	assert.equal(await isOnLater("checkout", "v1"), true, "a page that asked in time is in no cache");
	assert.equal(said.mock.callCount(), 1);
});

test("an error of the application stays its own", async () => {
	await assert.rejects(withFeatures(ask(""), { flags: undefined }, () => { throw new Error("mine"); }), /mine/);
});

// --- the page ---------------------------------------------------------------------------

const ACCESS = { getIdentity: async () => ({ email: "zoe@example.com" }) };
const visit = async ({ form, id, cookie = id && asTester(id), origin = "https://features.example.com", access = ACCESS, path = "/", method, features, headers, memo = {}, ask = engine(), get, now = NOW } = {}) => {
	const response = await handle(new Request(`https://features.example.com${path}`, {
		method: method ?? (form ? "POST" : "GET"),
		headers: { ...headers, ...(cookie && { cookie }), ...(form && origin && { origin }) },
		body: form && new URLSearchParams(form),
	}), {}, { access }, data(features), ASSETS, { now, engine: ask, memo, get });
	const set = response.headers.get("set-cookie");
	return { response, status: response.status, set, id: set?.match(/^[^=]+=([^;]*)/)[1], text: await response.text() };
};
const click = (what, more) => ({ feature: "checkout", do: what, ...more });

test("without Cloudflare Access it shows nothing and does nothing", async () => {
	for (const form of [undefined, click("on"), click("release", { users: 100, sure: "yes" })]) {
		const flags = engine(flag("checkout", { meta: OK }));
		const { response, set, text } = await visit({ access: null, form, ask: flags });
		assert.deepEqual(flags.changes, []);
		assert.equal(response.status, 403);
		assert.equal(set, null);
		assert.doesNotMatch(text, /checkout|example\.com/);
		assert.match(text, /only behind Cloudflare Access/);
	}
});

test("a feature is turned on for one browser, beside another, and off again", async () => {
	const flags = engine(flag("hero", { testers: [OTHER] }));
	const first = await visit({ ask: flags });
	assert.equal(first.text.match(/role="switch" aria-checked="false"/g).length, 2);
	assert.match(first.text, /You see <b>the public version<\/b> of example\.com/);
	assert.match(first.set, /^__Secure-cd_tester=[0-9a-f-]{36}; Domain=example\.com; Path=\/; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax$/);
	const { id } = first;
	const on = await visit({ ask: flags, id, form: click("on") });
	assert.deepEqual([on.status, on.id, flags.now.get("checkout").testers, flags.changes], [303, id, [id], [["checkout", 12]]], "and the first click makes the flag");
	await visit({ ask: flags, id, form: { feature: "hero", do: "on" } });
	assert.deepEqual(flags.now.get("hero").testers, [OTHER, id]);
	const { text, set } = await visit({ ask: flags, id });
	assert.equal(set, null, "it has its ID already");
	assert.match(text, /On in this browser only:<\/b> <a [^>]*>checkout<\/a> \(on its way\), <a [^>]*>hero<\/a> \(on its way\)/);
	assert.equal(text.match(/role="switch" aria-checked="true"/g).length, 2);
	assert.doesNotMatch(text, new RegExp(`${id}|${OTHER}`), "an ID is as good as a password");
	assert.doesNotMatch((await visit({ ask: flags, id, now: NOW + 61_000 })).text, /on its way|data-arrives/);
	const off = await visit({ ask: flags, id, form: { feature: "hero", do: "off" } });
	assert.deepEqual([off.set, flags.now.get("hero").testers, flags.now.get("checkout").testers], [null, [OTHER], [id]]);
	const nobody = await visit({ ask: flags, form: click("on"), cookie: `${COOKIE}=chosen-by-hand` });
	assert.match(nobody.id, /^[0-9a-f-]{36}$/, "an ID is never one that somebody chose");
	assert.ok(flags.now.get("checkout").testers.includes(nobody.id));
});

test("one button brings the public version back, at once and without touching a flag", async () => {
	const flags = engine(flag("checkout", { testers: [ME] }));
	const { set, status } = await visit({ ask: flags, id: ME, form: { do: "public" } });
	assert.deepEqual([status, flags.changes], [303, []]);
	assert.match(set, new RegExp(`^${COOKIE}=; Domain=example\\.com; .*Max-Age=0`));
	const down = { ...flags, list: async () => { throw new Error("HTTP 503"); } };
	assert.match((await visit({ ask: down, id: ME, form: { do: "public" } })).set, /Max-Age=0/, "also when Flagship is silent");
});

test("released only after it was tried, and only after a yes; off without a question", async () => {
	const flags = engine();
	const decide = (what, more) => visit({ ask: flags, id: ME, form: click(what, more) });
	const early = await decide("release", { users: 10, sure: "yes" });
	assert.equal(early.status, 409);
	assert.match(early.text, /Nothing was changed[\s\S]*press “It works”/);
	assert.equal((await decide("ok")).status, 303);
	assert.deepEqual([flags.now.get("checkout").meta.by, flags.now.get("checkout").meta.verdict], ["zoe@example.com", "ok"]);
	const question = await decide("release", { users: 10, back: "/f/checkout" });
	assert.equal(question.status, 200);
	assert.match(question.text, /<h1>Release checkout to 10% of users\?<\/h1>[\s\S]*name="users" value="10"[\s\S]*name="sure" value="yes"[\s\S]*href="\/f\/checkout">Not now/);
	assert.equal(flags.now.get("checkout").users, 0, "a question changes nothing");
	assert.equal((await decide("release", { users: 10, sure: "yes" })).status, 303);
	assert.match((await decide("release", { users: 100 })).text, /Release checkout to everyone\?[\s\S]*Every visitor of example\.com/);
	await decide("release", { users: 100, sure: "yes" });
	assert.equal(flags.now.get("checkout").users, 100);
	assert.equal((await decide("release", { users: 50 })).status, 303, "fewer users: no question");
	assert.equal(flags.now.get("checkout").users, 50);
	assert.equal((await decide("broken", { note: "it crashes" })).status, 303);
	assert.deepEqual([flags.now.get("checkout").users, flags.now.get("checkout").meta.note], [0, "it crashes"]);
	await decide("ok");
	await decide("release", { users: 5, sure: "yes" });
	assert.equal((await decide("hide")).status, 303);
	assert.equal(flags.now.get("checkout").users, 0);
});

test("a verdict about an older version releases nothing", async () => {
	const features = [feature("checkout", { prs: [{ number: 7, state: "merged", flagged: true, at: "2026-12-21T09:00:00Z" }, { number: 9, state: "merged", at: "2026-12-23T09:00:00Z" }] })];
	const flags = engine(flag("checkout", { meta: OK }));
	const form = click("release", { users: 10, sure: "yes" });
	assert.equal((await visit({ features, ask: flags, form })).status, 409);
	assert.match((await visit({ features, ask: flags, path: "/f/checkout" })).text, /Its code last changed on 21 December/);
	await visit({ features, ask: flags, form: click("ok") });
	assert.equal((await visit({ features, ask: flags, form })).status, 303);
});

test("a decision has a name, and without one nothing is decided", async () => {
	for (const getIdentity of [async () => null, async () => ({}), async () => { throw new Error("down"); }]) {
		const flags = engine(flag("checkout", { meta: OK, users: 10 }));
		for (const form of [click("ok"), click("release", { users: 100, sure: "yes" })]) assert.equal((await visit({ access: { getIdentity }, ask: flags, form })).status, 403);
		assert.deepEqual(flags.changes, []);
		assert.equal((await visit({ access: { getIdentity }, ask: flags, form: click("on") })).status, 303, "a tester only changes what they see");
	}
});

test("an action, a feature or a share that this page does not have changes nothing", async () => {
	const features = [feature("checkout"), feature("elsewhere", { try: "https://example.org/x" }), { name: "#40", planned: true, issue: 40, title: "Gift cards", what: "" }];
	const flags = engine(flag("checkout", { meta: OK }));
	for (const form of [{ feature: "invented", do: "on" }, { feature: "#40", do: "on" }, { feature: "elsewhere", do: "on" }, { do: "on" }, { feature: "checkout" }, click("constructor"), click("write"), ...["", "7", "0", "101", "-5", "1e2x", "NaN"].map((users) => click("release", { users, sure: "yes" }))]) {
		const { status, text, set } = await visit({ features, ask: flags, form });
		assert.deepEqual([status, set], [400, null], JSON.stringify(form));
		assert.match(text, /Nothing was changed/);
	}
	assert.deepEqual(flags.changes, []);
});

test("a click that Flagship refused is not shown as done", async () => {
	const flags = { ...engine(flag("checkout", { users: 100 })), change: async () => { throw new Error("Flagship PUT /checkout: HTTP 503"); } };
	const { status, text, set } = await visit({ ask: flags, form: click("hide") });
	assert.deepEqual([status, set], [502, null]);
	assert.match(text, /It may not have changed[\s\S]*HTTP 503[\s\S]*switch the flag off in the Cloudflare dashboard/);
	const dashboard = engine(flag("checkout", { disabled: true }));
	const refused = await visit({ ask: dashboard, form: click("on") });
	assert.equal(refused.status, 409);
	assert.match(refused.text, /switched off in the Cloudflare dashboard/);
});

test("a button leads back to the same view with the change in it, and never to another site", async () => {
	const { response } = await visit({ form: click("on", { back: "/?stage=test&q=a%20b" }) });
	assert.match(response.headers.get("location"), /^\/\?stage=test&q=a\+b&seen=\d{13}$/);
	for (const back of ["https://evil.example/", "//evil.example/x", "/\\evil.example", "javascript:alert(1)", "http://features.example.com/", "http://[", null]) {
		assert.equal(backTo(back, "https://features.example.com"), "/", String(back));
	}
	// Another copy of the Worker answers, which kept what Flagship said before the click.
	const memo = {};
	const before = engine();
	await visit({ memo, ask: before });
	before.now.set("checkout", flag("checkout", { testers: [ME] }));
	assert.match((await visit({ memo, ask: before, id: ME, now: NOW + 1000 })).text, /the public version<\/b> of/, "a few seconds old");
	assert.match((await visit({ memo, ask: before, id: ME, path: `/?seen=${NOW + 500}`, now: NOW + 1000 })).text, /On in this browser only/);
	// The same copy, in another tab that nobody sent there.
	await visit({ memo, ask: before, id: ME, form: click("off"), now: NOW + 1000 });
	assert.match((await visit({ memo, ask: before, id: ME, now: NOW + 2000 })).text, /the public version<\/b> of/, "the change shows everywhere at once");
});

test("only a feature that can be on for one browser is offered", async () => {
	const features = ["everyone", "disabled", "byhand", "elsewhere", "part"].map((name) => feature(name, name === "elsewhere" ? { try: "https://example.org/x" } : {}));
	const flags = engine(flag("everyone", { users: 100 }), flag("disabled", { disabled: true }), flag("byhand", { users: null }), flag("part", { users: 10 }));
	const { text } = await visit({ features, ask: flags });
	assert.equal(text.match(/role="switch"/g).length, 1);
	assert.equal(text.match(/ on the site">Open/g).length, features.length);
	const shown = [...text.matchAll(/<span class="soft">(everyone|nobody|unknown|no users yet|\d+% of users)<\/span>/g)].map((m) => m[1]).sort();
	assert.deepEqual(shown, ["10% of users", "everyone", "no users yet", "nobody", "unknown"]);
});

test("another site cannot send the form, and nothing a person writes becomes markup", async () => {
	const flags = engine(flag("checkout", { meta: OK }));
	for (const origin of ["https://evil.example", "https://example.com", "null", ""]) {
		for (const form of [click("on"), click("release", { users: 100, sure: "yes" }), { do: "public" }]) {
			const { status, set } = await visit({ form, origin, ask: flags });
			assert.deepEqual([status, set], [403, null], origin);
		}
	}
	assert.deepEqual(flags.changes, []);
	const { text, response } = await visit({ features: [feature("x", { what: `<script>alert(1)</script>"'&`, try: 'https://example.com/"><b>' })] });
	assert.doesNotMatch(text, /<script>|"><b>/);
	assert.match(text, /&#60;script&#62;alert\(1\)/);
	assert.match(response.headers.get("content-security-policy"), /^default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'/);
	assert.equal(response.headers.get("cache-control"), "private, no-store");
});

test("other addresses and methods", async () => {
	for (const path of ["/x", "/f/", "/f/gone", "/f/checkout/x", "/toString"]) {
		const { status, text } = await visit({ path });
		assert.equal(status, 404, path);
		assert.match(text, /<a class="button" href="\/">Back<\/a>/);
	}
	const script = await visit({ path: "/page.js?v1" });
	assert.deepEqual([script.text, script.response.headers.get("content-type")], [ASSETS.script, "text/javascript; charset=utf-8"]);
	assert.equal((await visit({ path: "/page.js", access: null })).status, 403);
	assert.equal((await visit({ method: "DELETE" })).status, 405);
});

test("closed or refused, it asks Flagship nothing; Update and a hard reload ask again", async () => {
	const asked = [];
	const flags = { ...engine(), list: async () => (asked.push("list"), []) };
	for (const refused of [{ access: null }, { method: "DELETE" }, { path: "/page.js" }, { form: click("on"), origin: "https://evil.example" }, { form: click("nothing") }]) await visit({ ...refused, ask: flags });
	assert.deepEqual(asked, []);
	const memo = {};
	await visit({ ask: flags, memo });
	await visit({ ask: flags, memo, path: "/?q=c" });
	assert.equal(asked.length, 1);
	await visit({ ask: flags, memo, headers: { "cache-control": "no-cache" } });
	assert.equal(asked.length, 2);
});

test("while Flagship is silent the page says so, and offers nothing it cannot do", async () => {
	const flags = { ...engine(), list: async () => { throw new Error("HTTP 503"); } };
	const { text } = await visit({ ask: flags, id: ME });
	assert.match(text, /Flagship did not answer/);
	assert.match(text, /Nobody knows now what this browser sees of example\.com/);
	assert.doesNotMatch(text, /role="switch"/);
	assert.doesNotMatch((await visit({ ask: flags, id: ME, path: "/f/checkout" })).text, /<button[^>]*>(It works|Release|Turn off)/);
});

test("the site is asked with this feature on, apart from the page, and only when there is something to look for", async () => {
	const seen = [];
	const get = async (url, { headers }) => {
		const id = testerId(new Request(url, { headers }));
		seen.push([url, id]);
		return new Response(id === ME ? "Pay in one step" : "Pay in three steps");
	};
	const features = [feature("checkout", { shows: "Pay in one step" }), feature("hero"), feature("far", { shows: "Far away", try: "https://example.org/x" }), { name: "#40", planned: true, issue: 40, title: "Gift cards", what: "" }];
	const flags = engine(flag("checkout", { testers: [ME] }));
	const look = (path, more) => visit({ features, path, get, ask: flags, id: ME, ...more });
	assert.match((await look("/f/checkout")).text, /data-part="proof" data-load="\/f\/checkout\/proof"/);
	assert.deepEqual(seen, [], "the page does not wait for the site");
	const { text, response, set } = await look("/f/checkout/proof");
	assert.deepEqual([response.status, set, response.headers.get("cache-control")], [200, null, "private, no-store"]);
	assert.match(text, /data-part="proof">[\s\S]*Signed out, the site does not show it[\s\S]*Turned on for you, the site shows it/);
	assert.deepEqual(seen.toSorted(([, a], [, b]) => a.length - b.length), [["https://example.com/checkout", ""], ["https://example.com/checkout", ME]]);
	seen.length = 0;
	assert.match((await look("/f/checkout/proof", { id: OTHER })).text, /turn it on for yourself, and this page looks/);
	assert.match((await look("/f/checkout/proof", { ask: engine(flag("checkout", { testers: [ME], changed: new Date(NOW - 5000).toISOString() })) })).text, /Turned on for you: could not be seen, because the last change is still on its way/);
	assert.deepEqual(seen.map(([, id]) => id), ["", ""]);
	seen.length = 0;
	assert.match((await look("/f/hero/proof")).text, /flags\.json has no/);
	assert.match((await look("/f/far/proof")).text, /on another domain/);
	assert.equal((await look("/f/%2340/proof")).status, 404);
	assert.equal((await look("/f/checkout/proof", { access: null })).status, 403);
	assert.deepEqual(seen, []);
	assert.match((await look("/f/%2340")).text, /<title>Gift cards, example\.com<\/title>/);
});

test("the cookie of a tester does not leave the domain, and a circle ends", async () => {
	const cookies = [];
	const lead = (to) => (address, { headers }) => {
		cookies.push([new URL(address).hostname, Boolean(headers.cookie)]);
		return Promise.resolve(to(address) ? new Response(null, { status: 302, headers: { location: to(address) } }) : new Response("<h1>Pay in one step</h1>"));
	};
	const at = (get) => proof({ try: "https://example.com/a", shows: "Pay in one step" }, { cookie: "c=1", domain: "example.com", get });
	assert.deepEqual(await at(lead((a) => (a.endsWith("/a") ? "https://www.example.com/b" : ""))), { stranger: { shown: true }, tester: { shown: true } });
	cookies.length = 0;
	assert.deepEqual((await at(lead((a) => (a.includes("evil") ? "" : "https://evil-example.com/")))).tester, { why: "it leads to evil-example.com" });
	assert.ok(cookies.every(([host]) => host === "example.com"));
	cookies.length = 0;
	assert.match((await at(lead((a) => (cookies.length < 50 ? a : "")))).tester.why, /in a circle/);
});

// --- the deploy -------------------------------------------------------------------------

test("its address decides which browsers it can tell something", () => {
	for (const written of ["features.example.com", " https://Features.example.com/ "]) assert.deepEqual(address(written), { host: "features.example.com", domain: "example.com" });
	assert.equal(address("f.shop.example.co.uk").domain, "shop.example.co.uk");
	for (const wrong of ["example.com", "features", "features example.com", "a.b.workers.dev", "x.pages.dev", "features.example.com:80"]) assert.throws(() => address(wrong), /CD_FLAGS_PANEL/, wrong);
	const [a, b, c] = content(address("features.example.com"), { features: [feature("a", { try: "https://www.example.com/" }), feature("b", { try: "https://notexample.com/" }), feature("c")] }).features;
	assert.deepEqual([a.away, b.away, c.away], [false, true, false]);
	assert.equal(workerName("Org/My.Site"), "my-site-features");
});

test("after every run: is the page up, and closed to strangers?", async () => {
	const answers = (...list) => {
		const asked = [];
		return { asked, get: async (url, options) => {
			asked.push([url, options.redirect]);
			const now = list[Math.min(asked.length, list.length) - 1];
			if (now instanceof Error) throw now;
			return now();
		} };
	};
	const page = (status, body = "", headers = {}) => () => new Response(body, { status, headers });
	const ask = async (...list) => {
		const lines = [];
		const log = mock.method(console, "log", (line) => lines.push(line));
		const { get, asked } = answers(...list);
		const said = await visitPage({ PANEL: "features.example.com", GITHUB_REPOSITORY: "o/shop" }, { get, attempts: 3, delayMs: 1 }).catch((error) => `ERROR ${error.message}`);
		log.mock.restore();
		return { said, asked, log: lines.join("\n") };
	};
	const signIn = page(302, "", { location: "https://team.cloudflareaccess.com/cdn-cgi/access/login/features.example.com?kid=1" });
	const good = await ask(signIn);
	assert.deepEqual([good.said, good.asked, good.log], ["https://features.example.com/ is up, and asks who you are", [["https://features.example.com/", "manual"]], ""]);
	assert.match((await ask(new Error("no address yet"), page(522), signIn)).said, /is up/, "a new address needs a moment");
	const closed = await ask(page(403, "It works only behind Cloudflare Access."));
	assert.match(closed.said, /closed to everybody/);
	assert.match(closed.log, /::warning title=Features page::Nobody can open https:\/\/features\.example\.com\/ yet: .*Zero Trust, Access controls, Applications/);
	assert.match((await ask(page(403, "Forbidden"))).said, /refuses strangers/);
	assert.match((await ask(page(401))).said, /asks who you are/);
	const open = await ask(page(200, "hello"));
	assert.match(open.said, /^ERROR .* is open to everybody/);
	assert.equal(open.asked.length, 1, "that is no reason to wait");
	assert.match((await ask(page(302, "", { location: "https://example.com/?a=b" }))).said, /^ERROR .* does not work: it answers 302, to https:\/\/example\.com\/$/);
	const down = await ask(page(530));
	assert.match(down.said, /^ERROR .* does not work: it answers 530$/);
	assert.equal(down.asked.length, 3);

	const failed = async (error) => (await ask(error)).said.replace("ERROR https://features.example.com/ does not work: ", "");
	const because = (cause) => failed(new TypeError("fetch failed", { cause }));
	const coded = (code, text) => Object.assign(new Error(text), { code });
	assert.equal(await because({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND features.example.com" }), "fetch failed (getaddrinfo ENOTFOUND features.example.com)", "the code is not said twice");
	assert.equal(await because(coded("CERT_HAS_EXPIRED", "certificate has expired")), "fetch failed (CERT_HAS_EXPIRED: certificate has expired)");
	assert.equal(await because(coded("ERR_SSL_WRONG_VERSION_NUMBER", "SSL routines:\nwrong version number\n")), "fetch failed (ERR_SSL_WRONG_VERSION_NUMBER: SSL routines: wrong version number)", "an annotation is one line");
	assert.equal(await because(coded("UND_ERR_CONNECT_TIMEOUT", "Connect Timeout Error")), "fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error)");
	assert.equal(await because({ message: "other side closed" }), "fetch failed (other side closed)", "only a message");
	assert.equal(await because(new AggregateError([], "")), "fetch failed", "a cause that says nothing");
	assert.equal(await because({ code: "ECONNREFUSED" }), "fetch failed (ECONNREFUSED)", "only a code");
	assert.equal(await because(new DOMException("It took too long", "TimeoutError")), "fetch failed (It took too long)", "the number of a DOMException says nothing");
	assert.equal(await failed(new Error("no address: it is down", { cause: new Error("it is down") })), "no address: it is down", "the cause is not said twice");
	assert.equal(await failed(new TypeError("fetch failed")), "fetch failed", "no cause");
	assert.equal(await failed(new DOMException("The operation was aborted due to timeout", "TimeoutError")), "The operation was aborted due to timeout");
});

const NOWHERE = async () => { throw Object.assign(new Error("no such address"), { code: "ENOTFOUND" }); };

async function prepare({ worker, domains = [], status = 200, find = NOWHERE } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "panel-"));
	const asked = [];
	const server = createServer((request, response) => {
		asked.push(`${request.method} ${request.url} ${request.headers.authorization}`);
		const result = request.url.includes("/domains") ? domains : worker?.map((name) => ({ name, type: "secret_text" }));
		response.writeHead(result ? status : 404, { "content-type": "application/json" }).end(JSON.stringify({ result: result ?? null }));
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	writeFileSync(join(dir, "features.json"), JSON.stringify({ repository: "o/shop", missing: [], features: [feature("checkout"), feature("far", { try: "https://example.org/" })] }));
	const lines = [];
	const log = mock.method(console, "log", (line) => lines.push(line));
	let error = "";
	try {
		await build({ PANEL: "features.example.com", FEATURES: join(dir, "features.json"), OUT: join(dir, "out"), GITHUB_REPOSITORY: "o/shop", CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "tok", FLAGS_APP: "app", FLAGS_TOKEN: "changes-flags", CLOUDFLARE_API_URL: `http://127.0.0.1:${server.address().port}` }, { find });
	} catch (thrown) {
		error = thrown.message;
	}
	log.mock.restore();
	server.close();
	return { error, log: lines.join("\n"), asked, dir, read: (file) => JSON.parse(readFileSync(join(dir, "out", file), "utf8")) };
}

test("what is deployed: the page, its address, and its token only as a secret", async () => {
	const { error, log, asked, read, dir } = await prepare();
	assert.equal(error, "");
	assert.deepEqual(asked, ["GET /accounts/acc/workers/scripts/shop-features/secrets Bearer tok", "GET /accounts/acc/workers/domains?hostname=features.example.com Bearer tok"]);
	assert.deepEqual(read("secrets.json"), { FLAGS_TOKEN: "changes-flags" });
	assert.doesNotMatch(["wrangler.json", "data.json", "assets.json"].map((file) => JSON.stringify(read(file))).join(), /changes-flags|"tok"/, "a secret is only among the secrets");
	assert.deepEqual(read("wrangler.json").vars, { FLAGS_APP: "app", CLOUDFLARE_ACCOUNT_ID: "acc" });
	assert.doesNotMatch(log, /changes-flags/);
	assert.equal(statSync(join(dir, "out", "secrets.json")).mode & 0o077, 0);
	assert.match(log, /::warning title=Features page::far: https:\/\/example\.org\/ is not on example\.com/);
	const config = read("wrangler.json");
	assert.deepEqual(config.compatibility_flags, ["global_fetch_strictly_public"], "it visits the site from outside");
	assert.deepEqual([config.name, config.workers_dev, config.preview_urls, config.routes], ["shop-features", false, false, [{ pattern: "features.example.com", custom_domain: true }]]);
	assert.ok(readFileSync(join(dir, "out", "index.mjs"), "utf8").includes(fileURLToPath(new URL("../panel/worker.mjs", import.meta.url))));
	assert.deepEqual([read("data.json").repository, read("data.json").domain, read("data.json").features.map((f) => f.away)], ["o/shop", "example.com", [false, true]]);
	const assets = read("assets.json");
	assert.equal(assets.script, readFileSync(new URL("../panel/page.js", import.meta.url), "utf8"));
	assert.match(assets.style, /\.row/);
	assert.match(assets.version, /^[0-9a-f]{12}$/);
	assert.equal(readFileSync(join(dir, "out", "new"), "utf8"), "shop-features", "the workflow learns that this deploy creates the Worker");
});

const OURS = { hostname: "features.example.com", service: "shop-features" };

test("a later deploy keeps the address", async () => {
	const { error, read, dir } = await prepare({ worker: ["FLAGS_TOKEN"], domains: [OURS], find: async () => assert.fail("nothing to look up") });
	assert.equal(error, "");
	assert.deepEqual(read("secrets.json"), { FLAGS_TOKEN: "changes-flags" }, "a new token arrives with the next run");
	assert.equal(existsSync(join(dir, "out", "new")), false, "the Worker is there already");
});

test("an address or a Worker that is something else is never taken over", async () => {
	assert.match((await prepare({ domains: [{ ...OURS, service: "shop" }] })).error, /is the address of the Worker shop\. Choose another/);
	const record = async (host) => (host === OURS.hostname ? { address: "192.0.2.1" } : NOWHERE());
	assert.match((await prepare({ find: record })).error, /features\.example\.com is in use: it has a DNS record/);
	assert.equal((await prepare({ find: async () => ({ address: "192.0.2.1" }) })).error, "", "a wildcard record says nothing about this address");
	assert.match((await prepare({ find: async () => { throw Object.assign(new Error("timeout"), { code: "EAI_AGAIN" }); } })).error, /Could not check whether/);
	const other = await prepare({ worker: ["DATABASE_URL"] });
	assert.match(other.error, /has a Worker named shop-features that is not this page/);
	assert.throws(() => other.read("wrangler.json"), "nothing is prepared");
});

test("without an answer from Cloudflare nothing is prepared, and the run fails", async () => {
	const refused = await prepare({ worker: [], status: 403 });
	assert.match(refused.error, /^Cloudflare: HTTP 403 .*must be able to deploy Workers/);
	const run = spawnSync(process.execPath, [fileURLToPath(new URL("./panel.mjs", import.meta.url))], { env: { PANEL: "shop.workers.dev" }, encoding: "utf8" });
	assert.equal(run.status, 1);
	assert.match(run.stdout, /::error title=Features page::CD_FLAGS_PANEL is "shop\.workers\.dev"/);
});
