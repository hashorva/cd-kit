// The features page: who may use it, the cookie it makes and app/features.ts reads, and what panel.mjs
// prepares for the deploy. What it shows is in panel/page.test.mjs. Run: node --test scripts/panel.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chosenFeatures, COOKIE, withFeatures } from "../app/features.ts";
import { audience, locked } from "../panel/model.mjs";
import { proof } from "../panel/proof.mjs";
import { backTo, handle, sign } from "../panel/worker.mjs";
import { address, build, content, visit as visitPage, workerName } from "./panel.mjs";

const NOW = Date.parse("2026-12-24T10:00:00Z");
const newKey = async () => crypto.subtle.exportKey("jwk", (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])).privateKey);
const KEY = await newKey();
const feature = (name, change) => ({ name, what: `What ${name} does`, issue: 12, try: `https://example.com/${name}`, users: 0, disabled: false, marked: true, stage: "test", ...change });
const data = (features = [feature("checkout"), feature("hero")]) => content(address("features.example.com"), { repository: "o/r", at: NOW, missing: [], features });
/** Flagship with these features' flags. `failed` means that it has none. */
const engine = (features) => ({
	list: async () => features.filter((f) => !f.failed).map((f) => ({ key: f.name, users: f.users, disabled: f.disabled, marked: f.marked, testers: [], meta: { verdict: "test", since: "2026-12-20" } })),
	history: async () => ({ states: [], whole: true }),
	usage: async () => ({}),
});
const ASSETS = { style: "body{}", script: "// the script", version: "v1" };
const ask = (cookie) => new Request("https://example.com/", { headers: cookie ? { cookie } : {} });
const chosen = async (cookie, key = KEY.x, now = NOW) => [...(await chosenFeatures(ask(cookie), key, now))];

// --- the cookie -------------------------------------------------------------------------

test("what the page signs, the application reads", async () => {
	const value = await sign(["checkout", "new_hero-2"], KEY, NOW);
	assert.match(value, /^[A-Za-z0-9._-]+$/, "nothing a cookie cannot hold");
	assert.deepEqual(await chosen(`a=b; ${COOKIE}=${value}; c=d`), ["checkout", "new_hero-2"]);
	assert.deepEqual(await chosen(`${COOKIE}=broken; ${COOKIE}=${value}`), ["checkout", "new_hero-2"], "a second cookie of that name does not hide it");
});

test("nobody else can make one, and it ends", async () => {
	const value = await sign(["checkout"], KEY, NOW);
	const other = await sign(["checkout"], await newKey(), NOW);
	const signature = value.split(".").at(-1);
	for (const wrong of ["", "x", "..", value.replace("checkout", "credits"), value.replace(/^\d+/, "99999999999"), value.replace(".checkout", ".checkout.credits"), `${value.slice(0, -4)}AAAA`, `99999999999.checkout.${signature}`, "99999999999.checkout.", other]) {
		assert.deepEqual(await chosen(`${COOKIE}=${wrong}`), [], wrong);
	}
	assert.deepEqual(await chosen(`${COOKIE}=${value}`, "not a key"), []);
	assert.deepEqual(await chosen(`${COOKIE}=${value}`, KEY.x, NOW + 6.9 * 86_400_000), ["checkout"]);
	assert.deepEqual(await chosen(`${COOKIE}=${value}`, KEY.x, NOW + 7 * 86_400_000), []);
	assert.deepEqual(await chosen(""), []);
});

/** A page of an application. It wants to be in every cache, and says which flags it asked. */
const CACHED = { "cache-control": "public, max-age=60", "cdn-cache-control": "max-age=60", "cloudflare-cdn-cache-control": "max-age=60", "surrogate-control": "max-age=60", etag: "x" };
const app = async (names, { flags, cookie = "", status = 201, late } = {}) => {
	const asked = [];
	flags ??= { getBooleanValue: async (name, fallback, context) => (asked.push([name, fallback, context]), context.tester) };
	const response = await withFeatures(ask(cookie), { flags: flags === "none" ? undefined : flags, publicKey: KEY.x }, async (isOn) => {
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

test("the application asks Flagship as a tester only for what was chosen, and no answer means off", async () => {
	const cookie = `${COOKIE}=${await sign(["checkout"], KEY, Date.now())}`;
	const { asked, text } = await app(["checkout", "hero"], { cookie });
	assert.deepEqual(asked, [["checkout", false, { tester: true, targetingKey: "v1" }], ["hero", false, { tester: false, targetingKey: "v1" }]]);
	assert.equal(text, "checkout");
	for (const flags of [{ getBooleanValue: async () => { throw new Error("down"); } }, "none"]) {
		const { text: nothing, cache } = await app(["checkout"], { cookie, flags });
		assert.deepEqual([nothing, cache], ["", NEVER], "a page that could not ask is as little for a cache");
	}
});

test("a page that depends on a flag is never cached, whoever it is for", async () => {
	const everyone = { getBooleanValue: async () => true };
	const nobody = { getBooleanValue: async () => false };
	const cookie = `${COOKIE}=${await sign(["checkout"], KEY, Date.now())}`;
	for (const [who, options] of [["a tester", { cookie }], ["a user without it", {}], ["a user of the 10%", { flags: everyone }], ["a user, before its release", { flags: nobody }]]) {
		const { cache, headers, status } = await app(["checkout"], options);
		assert.deepEqual([cache, headers.etag, status], [NEVER, "x", 201], who);
	}
	assert.deepEqual((await app(["checkout"], { status: 200 })).status, 200);
});

test("a page that asks for no flag keeps its cache, also for a tester", async () => {
	const { headers, asked } = await app([], { cookie: `${COOKIE}=${await sign(["checkout"], KEY, Date.now())}` });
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
	await assert.rejects(withFeatures(ask(""), { flags: undefined, publicKey: KEY.x }, () => { throw new Error("mine"); }), /mine/);
});

// --- the page ---------------------------------------------------------------------------

const visit = async ({ form, cookie, origin = "https://features.example.com", access = {}, path = "/", method, features, headers, memo = {}, ask = engine(data(features).features), get } = {}) => {
	const response = await handle(new Request(`https://features.example.com${path}`, {
		method: method ?? (form ? "POST" : "GET"),
		headers: { ...headers, ...(cookie && { cookie }), ...(form && origin && { origin }) },
		body: form && new URLSearchParams(form),
	}), { SIGNING_KEY: JSON.stringify(KEY) }, { access }, data(features), ASSETS, { now: NOW, engine: ask, memo, get });
	const set = response.headers.get("set-cookie");
	return { response, set, cookie: set?.split(";")[0], text: await response.text() };
};
const on = (name) => ({ feature: name, on: "yes" });

test("without Cloudflare Access it shows nothing and does nothing", async () => {
	for (const form of [undefined, on("checkout")]) {
		const { response, set, text } = await visit({ access: null, form });
		assert.equal(response.status, 403);
		assert.equal(set, null);
		assert.doesNotMatch(text, /checkout|example\.com/);
		assert.match(text, /only behind Cloudflare Access/);
	}
});

test("a feature is turned on for one browser, beside another, and off again", async () => {
	assert.equal((await visit()).text.match(/role="switch" aria-checked="false"/g).length, 2);
	assert.match((await visit()).text, /You see <b>the public version<\/b> of example\.com/);
	const first = await visit({ form: on("checkout") });
	assert.equal(first.response.status, 303);
	assert.match(first.set, /; Domain=example\.com; Path=\/; Max-Age=604800; Secure; HttpOnly; SameSite=Lax$/);
	assert.deepEqual(await chosen(first.cookie), ["checkout"]);
	const second = await visit({ form: on("hero"), cookie: first.cookie });
	assert.deepEqual(await chosen(second.cookie), ["checkout", "hero"]);
	const { text } = await visit({ cookie: second.cookie });
	assert.match(text, /On in this browser only:<\/b> <a [^>]*>checkout<\/a>, <a [^>]*>hero<\/a>/);
	assert.match(text, /Until 31 December/);
	assert.equal(text.match(/role="switch" aria-checked="true"/g).length, 2);
	const third = await visit({ form: { feature: "checkout", on: "" }, cookie: second.cookie });
	assert.deepEqual(await chosen(third.cookie), ["hero"]);
	const last = await visit({ form: { feature: "hero", on: "" }, cookie: third.cookie });
	assert.match(last.set, new RegExp(`^${COOKIE}=; .*Max-Age=0`));
});

test("a switch leads back to the same view, and never to another site", async () => {
	const { response } = await visit({ form: { ...on("checkout"), back: "/?stage=test&q=a%20b" } });
	assert.equal(response.headers.get("location"), "/?stage=test&q=a%20b");
	for (const back of ["https://evil.example/", "//evil.example/x", "/\\evil.example", "javascript:alert(1)", "http://features.example.com/", "http://[", null]) {
		assert.equal(backTo(back, "https://features.example.com"), "/", String(back));
	}
	assert.equal((await visit({ form: on("checkout") })).response.headers.get("location"), "/");
});

test("one button brings the public version back", async () => {
	const { cookie } = await visit({ form: on("checkout") });
	const { set } = await visit({ form: { public: "yes" }, cookie });
	assert.match(set, new RegExp(`^${COOKIE}=; .*Max-Age=0`));
});

test("only a feature that can be on for one browser is offered, and only that is accepted", async () => {
	const features = [
		feature("everyone", { users: 100, stage: "live" }),
		feature("disabled", { disabled: true }),
		feature("byhand", { users: null, marked: false }),
		feature("unread", { failed: "Flagship has no flag of this name yet." }),
		feature("elsewhere", { try: "https://example.org/x" }),
		feature("part", { users: 10 }),
	];
	assert.deepEqual(data(features).features.map((f) => locked(f) === ""), [false, false, false, false, false, true]);
	const { text } = await visit({ features });
	assert.deepEqual(data(features).features.map(audience), ["everyone", "nobody", "unknown", "no users yet", "no users yet", "10% of users"]);
	assert.equal(text.match(/role="switch"/g).length, 1);
	assert.equal(text.match(/ on the site">Open/g).length, features.length);
	for (const { name } of features.slice(0, 5)) assert.match((await visit({ features, form: on(name) })).set, /=; /, name);
	assert.match((await visit({ features, form: on("invented") })).set, /=; /);
});

test("another site cannot send the form, and nothing a person writes becomes markup", async () => {
	for (const origin of ["https://evil.example", "https://example.com", "null", ""]) {
		const { response, set } = await visit({ form: on("checkout"), origin });
		assert.deepEqual([response.status, set], [403, null], origin);
	}
	const { text, response } = await visit({ features: [feature("x", { what: `<script>alert(1)</script>"'&`, try: 'https://example.com/"><b>' })] });
	assert.doesNotMatch(text, /<script>|"><b>/);
	assert.match(text, /&#60;script&#62;alert\(1\)/);
	assert.match(response.headers.get("content-security-policy"), /^default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'/);
	assert.equal(response.headers.get("cache-control"), "private, no-store");
});

test("other addresses and methods, and a cookie that would not fit", async () => {
	for (const path of ["/x", "/f/", "/f/gone", "/f/checkout/x", "/toString"]) {
		const { response, text } = await visit({ path });
		assert.equal(response.status, 404, path);
		assert.match(text, /<a href="\/">All features<\/a>/);
	}
	const script = await visit({ path: "/page.js?v1" });
	assert.deepEqual([script.text, script.response.headers.get("content-type")], [ASSETS.script, "text/javascript; charset=utf-8"]);
	assert.equal((await visit({ path: "/page.js", access: null })).response.status, 403);
	assert.equal((await visit({ method: "DELETE" })).response.status, 405);
	const many = Array.from({ length: 70 }, (_, i) => feature(`${"n".repeat(60)}${i}`));
	const cookie = `${COOKIE}=${await sign(many.slice(1).map((f) => f.name), KEY, NOW)}`;
	const { response, set } = await visit({ features: many, form: on(many[0].name), cookie });
	assert.deepEqual([response.status, set], [400, null]);
});

test("closed or refused, it asks Flagship nothing; Update and a hard reload ask again", async () => {
	const asked = [];
	const ask = { ...engine([feature("checkout")]), list: async () => (asked.push("list"), []) };
	for (const refused of [{ access: null }, { method: "DELETE" }, { path: "/page.js" }, { form: on("checkout"), origin: "https://evil.example" }]) await visit({ ...refused, ask });
	assert.deepEqual(asked, []);
	const memo = {};
	await visit({ ask, memo });
	await visit({ ask, memo, path: "/?q=c" });
	assert.equal(asked.length, 1);
	await visit({ ask, memo, headers: { "cache-control": "no-cache" } });
	assert.equal(asked.length, 2);
});

test("a choice ends when everyone has the feature, or its flag is gone", async () => {
	const { cookie } = await visit({ form: on("checkout") });
	for (const change of [{ users: 100 }, { failed: "gone" }]) {
		const features = [feature("checkout", change), feature("hero")];
		assert.match((await visit({ cookie, features })).text, /You see <b>the public version<\/b>/);
		assert.deepEqual(await chosen((await visit({ cookie, features, form: on("hero") })).cookie), ["hero"]);
	}
});

test("while Flagship is silent nothing new can be turned on, and what was chosen is not taken away", async () => {
	const ask = { ...engine([]), list: async () => { throw new Error("HTTP 503"); } };
	const { cookie } = await visit({ form: on("checkout") });
	const { text } = await visit({ cookie, ask });
	assert.match(text, /Flagship did not answer/);
	assert.match(text, /On in this browser only:<\/b> <a [^>]*>checkout<\/a>/);
	assert.deepEqual(await chosen((await visit({ cookie, ask, form: on("hero") })).cookie), ["checkout"]);
	assert.match((await visit({ cookie, ask, form: { feature: "checkout", on: "" } })).set, new RegExp(`^${COOKIE}=; `));
	assert.match((await visit({ cookie, ask, form: { public: "yes" } })).set, new RegExp(`^${COOKIE}=; `));
});

test("the site is asked with this feature on, apart from the page, and only when there is something to look for", async () => {
	const seen = [];
	const get = async (url, { headers }) => {
		const on = headers.cookie ? await chosenFeatures(new Request(url, { headers }), KEY.x, NOW) : new Set();
		seen.push([url, [...on]]);
		return new Response(on.has("checkout") ? "Pay in one step" : "Pay in three steps");
	};
	const features = [feature("checkout", { shows: "Pay in one step" }), feature("hero"), feature("far", { shows: "Far away", try: "https://example.org/x" }), { name: "#40", planned: true, issue: 40, title: "Gift cards", what: "" }];
	const page = await visit({ features, path: "/f/checkout", get });
	assert.match(page.text, /data-part="proof" data-load="\/f\/checkout\/proof"/);
	assert.deepEqual(seen, [], "the page does not wait for the site");
	const { text, response, set } = await visit({ features, path: "/f/checkout/proof", get });
	assert.deepEqual([response.status, set, response.headers.get("cache-control")], [200, null, "private, no-store"]);
	assert.match(text, /data-part="proof">[\s\S]*Signed out, the site does not show it[\s\S]*Turned on, the site shows it/);
	assert.deepEqual(seen.sort(([, a], [, b]) => a.length - b.length), [["https://example.com/checkout", []], ["https://example.com/checkout", ["checkout"]]]);
	seen.length = 0;
	assert.match((await visit({ features, path: "/f/hero/proof", get })).text, /flags\.json has no/);
	assert.match((await visit({ features, path: "/f/far/proof", get })).text, /on another domain/);
	assert.equal((await visit({ features, path: "/f/%2340/proof", get })).response.status, 404);
	assert.equal((await visit({ features, path: "/f/checkout/proof", get, access: null })).response.status, 403);
	assert.deepEqual(seen, []);
	const planned = await visit({ features, path: "/f/%2340" });
	assert.match(planned.text, /<title>Gift cards, example\.com<\/title>/);
	assert.match((await visit({ features, form: on("#40") })).set, /=; /, "a plan cannot be turned on");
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

test("the private key never reaches the page", async () => {
	const { text } = await visit();
	assert.ok(text.includes(KEY.x));
	assert.ok(!text.includes(KEY.d));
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
	assert.match(closed.log, /::warning title=Features page::Nobody can open .*shop-features, then Access/);
	assert.match((await ask(page(403, "Forbidden"))).said, /refuses strangers/);
	assert.match((await ask(page(401))).said, /asks who you are/);
	const open = await ask(page(200, "hello"));
	assert.match(open.said, /^ERROR .* is open to everybody/);
	assert.equal(open.asked.length, 1, "that is no reason to wait");
	assert.match((await ask(page(302, "", { location: "https://example.com/?a=b" }))).said, /^ERROR .* does not work: it answers 302, to https:\/\/example\.com\/$/);
	const down = await ask(page(530));
	assert.match(down.said, /^ERROR .* does not work: it answers 530$/);
	assert.equal(down.asked.length, 3);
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
		await build({ PANEL: "features.example.com", FEATURES: join(dir, "features.json"), OUT: join(dir, "out"), GITHUB_REPOSITORY: "o/shop", CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "tok", FLAGS_APP: "app", FLAGS_READ_TOKEN: "only-reads", CLOUDFLARE_API_URL: `http://127.0.0.1:${server.address().port}` }, { find });
	} catch (thrown) {
		error = thrown.message;
	}
	log.mock.restore();
	server.close();
	return { error, log: lines.join("\n"), asked, dir, read: (file) => JSON.parse(readFileSync(join(dir, "out", file), "utf8")) };
}

test("the first deploy makes the key, and shows only its public half", async () => {
	const { error, log, asked, read, dir } = await prepare();
	assert.equal(error, "");
	assert.deepEqual(asked, ["GET /accounts/acc/workers/scripts/shop-features/secrets Bearer tok", "GET /accounts/acc/workers/domains?hostname=features.example.com Bearer tok"]);
	const key = JSON.parse(read("secrets.json").SIGNING_KEY);
	assert.equal(read("secrets.json").FLAGS_TOKEN, "only-reads");
	assert.doesNotMatch(["wrangler.json", "data.json", "assets.json"].map((file) => JSON.stringify(read(file))).join(), /only-reads|"tok"/, "a secret is only among the secrets");
	assert.deepEqual(read("wrangler.json").vars, { FLAGS_APP: "app", CLOUDFLARE_ACCOUNT_ID: "acc" });
	assert.ok(log.includes(key.x) && !log.includes(key.d));
	assert.equal(statSync(join(dir, "out", "secrets.json")).mode & 0o077, 0);
	assert.match(log, /::warning title=Features page::far: https:\/\/example\.org\/ is not on example\.com/);
	const config = read("wrangler.json");
	assert.deepEqual(config.compatibility_flags, ["global_fetch_strictly_public"], "it visits the site from outside");
	assert.deepEqual([config.name, config.workers_dev, config.preview_urls, config.routes], ["shop-features", false, false, [{ pattern: "features.example.com", custom_domain: true }]]);
	assert.deepEqual(await chosen(`${COOKIE}=${await sign(["checkout"], key, NOW)}`, key.x), ["checkout"]);
	assert.ok(readFileSync(join(dir, "out", "index.mjs"), "utf8").includes(fileURLToPath(new URL("../panel/worker.mjs", import.meta.url))));
	assert.deepEqual([read("data.json").repository, read("data.json").domain, read("data.json").features.map((f) => f.away)], ["o/shop", "example.com", [false, true]]);
	const assets = read("assets.json");
	assert.equal(assets.script, readFileSync(new URL("../panel/page.js", import.meta.url), "utf8"));
	assert.match(assets.style, /\.row/);
	assert.match(assets.version, /^[0-9a-f]{12}$/);
});

const OURS = { hostname: "features.example.com", service: "shop-features" };

test("a later deploy keeps the key and the address", async () => {
	const { error, read, log } = await prepare({ worker: ["SIGNING_KEY"], domains: [OURS], find: async () => assert.fail("nothing to look up") });
	assert.equal(error, "");
	assert.deepEqual(read("secrets.json"), { FLAGS_TOKEN: "only-reads" }, "a new token arrives with the next run");
	assert.doesNotMatch(log, /New key/);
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
