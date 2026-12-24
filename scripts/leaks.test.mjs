// Tests for leaks.mjs, against sites whose routers have the mistakes that real ones have.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { expected, has, look, names, spellings, stranger } from "./leaks.mjs";

const servers = [];
after(() => servers.forEach((s) => s.close()));
const PUBLIC = '<html lang="en"><link rel="alternate" hreflang="it" href="/it/"><h1>Checkout in three steps</h1></html>';
const SECRET = "<html><h1>Pay in <b>one</b> step &amp; go</h1></html>";
const SHOWS = "Pay in one step & go";

/** A site. `answer(path)` returns a text, a number, [text, headers], or nothing for the public page. */
async function site(answer) {
	const asked = [];
	const server = createServer((req, res) => {
		asked.push(req.url);
		assert.equal(req.headers.cookie, undefined, "a stranger has no cookie");
		const now = answer(req.url, asked) ?? PUBLIC;
		const [body, headers] = Array.isArray(now) ? now : [now, {}];
		if (typeof body === "number") return res.writeHead(body, headers).end("");
		res.writeHead(200, { "content-type": "text/html", ...headers }).end(body);
	}).listen(0, "127.0.0.1");
	servers.push(server);
	await new Promise((resolve) => server.once("listening", resolve));
	const base = `http://127.0.0.1:${server.address().port}`;
	return {
		asked,
		look: async (change = {}, expect = "hidden") => {
			const found = await look({ try: `${base}/en/checkout/`, shows: SHOWS, ...change }, { expect, visit: stranger });
			return { ...found, open: found.open.map((address) => address.replace(base, "")) };
		},
	};
}

test("a piece of the page is found in its source and in its text, and nowhere else", () => {
	for (const body of [SECRET, "Pay in one\n\tstep &#38; go".replace("&#38;", "&"), `<meta content="${SHOWS.replace("&", "&amp;")}">`, "Pay in one&nbsp;step & go"]) assert.ok(has(body, SHOWS), body);
	for (const body of [PUBLIC, "", "Pay in one", "Pay in two step & go"]) assert.ok(!has(body, SHOWS), body);
	assert.ok(has("it&#39;s here", "it's here"));
});

test("the spellings of an address: extra slashes, encoded letters, files, languages", () => {
	const all = spellings("/en/checkout/", ["en", "it"]);
	for (const path of ["/en//checkout/", "/en///checkout/", "//en/checkout/", "/en/checkout", "/en/%63heckout/", "/en/checkout/index.html", "/en/checkout.html", "/en%2Fcheckout/", "/en/CHECKOUT/", "/it/en/checkout/"]) assert.ok(all.includes(path), path);
	assert.ok(!all.some((path) => path.startsWith("/en/en/")));
	assert.equal(new Set(all).size, all.length);
	assert.ok(all.every((path) => path.startsWith("/") && URL.canParse(path, "https://example.com")));
	assert.ok(spellings("/", ["it"]).includes("/it//index.html"));
	assert.ok(spellings("/checkout", ["en"]).includes("/en//checkout/"), "the language that the address leaves out");
});

test("what a stranger should get", () => {
	assert.deepEqual([{ users: 0 }, { users: 10 }, { users: 100 }, { users: 100, disabled: true }, { users: null }].map(expected), ["hidden", "", "shown", "hidden", ""]);
});

test("a feature that is hidden everywhere", async () => {
	const { look: ask, asked } = await site(() => undefined);
	const found = await ask();
	assert.deepEqual([found.open, found.why, found.expect], [[], undefined, "hidden"]);
	assert.equal(found.asked, asked.length);
	assert.ok(found.asked > 40, String(found.asked));
	for (const path of ["/sitemap.xml", "/llms.txt", "/en//checkout/"]) assert.ok(asked.includes(path), path);
});

test("each way that a hidden feature gets out", async () => {
	const holes = {
		"an extra slash that the router hands on": [(path) => /\/\/checkout/.test(path) && SECRET, "/en//checkout/"],
		"an encoded letter": [(path) => path.includes("%63") && SECRET, "/en/%63heckout"],
		"the file behind the page": [(path) => path.endsWith("/index.html") && SECRET, "/en/checkout/index.html"],
		"a list for search engines": [(path) => path === "/sitemap.xml" && `<title>${SHOWS.replace("&", "&amp;")}</title>`, "/sitemap.xml"],
		"another language": [(path) => path === "/it/en/checkout/" && SECRET, "/it/en/checkout/"],
		"its own address, where nobody asks the flag": [(path) => path === "/en/checkout/" && SECRET, "/en/checkout/"],
		"a redirect to the file": [(path) => (path === "/en/checkout.html" ? [302, { location: "/hidden/" }] : path === "/hidden/" && SECRET), "/en/checkout.html"],
	};
	await Promise.all(Object.entries(holes).map(async ([name, [answer, path]]) => {
		const { open, why } = await (await site((p) => answer(p) || undefined)).look();
		assert.ok(open.includes(path), `${name}: ${open}`);
		assert.equal(why, undefined, name);
	}));
});

test("a list names an address, and not a longer one that starts the same", () => {
	const page = "https://example.com/en/checkout/";
	for (const body of ["<loc>https://example.com/en/checkout/</loc>", "<loc>https://example.com/en/checkout</loc>", "[Checkout](/en/checkout/)", "- https://example.com/en/checkout", '<a href="/en/checkout?x=1">']) assert.ok(names(body, page), body);
	for (const body of ["<loc>https://example.com/en/checkout-guide/</loc>", "<loc>https://example.com/en/checkout/help/</loc>", "<loc>https://exampleXcom/en/checkout/</loc>", "https://other.com/en/checkout/", "", "/it/en/checkout/"]) assert.ok(!names(body, page), body);
});

test("a page that strangers don't get may not stand in the sitemap", async () => {
	const list = (status) => (path) => (path === "/en/checkout/" ? status : path === "/sitemap-0.xml" ? "<loc>/en/checkout/</loc>" : path === "/other/" ? "/en/checkout/" : undefined);
	assert.deepEqual((await (await site(list(404))).look()).open, ["/sitemap-0.xml"]);
	assert.deepEqual((await (await site(list(410))).look()).open, ["/sitemap-0.xml"]);
	assert.deepEqual((await (await site(list(undefined))).look()).open, [], "the old version of the page belongs there");
	assert.deepEqual((await (await site((path) => (path === "/en/checkout/" ? 404 : path === "/en/checkout" ? "not found: /en/checkout/ " : undefined))).look()).open, [], "a page that says what is missing is no list");
});

test("files that only the Worker may hand out are asked for when flags.json names them", async () => {
	const { look: ask } = await site((path) => (path === "/en/checkout-v2/" ? SECRET : undefined));
	assert.deepEqual((await ask()).open, []);
	assert.deepEqual((await ask({ files: ["/en/checkout-v2/"] })).open, ["/en/checkout-v2/"]);
});

test("a flag that was switched off a moment ago is no leak", async () => {
	const { look: ask } = await site((path, asked) => (path === "/en/checkout/" && asked.filter((p) => p === path).length === 1 ? SECRET : undefined));
	assert.deepEqual((await ask()).open, []);
});

test("an open address that no longer answers is not closed", async () => {
	const { look: ask } = await site((path, asked) => (path !== "/en//checkout/" ? undefined : asked.filter((p) => p === path).length === 1 ? SECRET : 503));
	assert.deepEqual((await ask()).open, []);
	const visits = {};
	const found = await look({ try: "https://example.com/checkout", shows: SHOWS }, { expect: "hidden", visit: async (address) => {
		visits[address] = (visits[address] ?? 0) + 1;
		if (visits[address] === 2) throw new Error("reset");
		return { status: 200, body: address.endsWith("//checkout") ? SECRET : PUBLIC, cache: "", cdn: "" };
	} });
	assert.ok(found.open.includes("https://example.com//checkout"));
});

test("without an answer nothing is said to be hidden", async () => {
	for (const [status, why] of [[503, /answers 503/], [403, /answers 403/], [429, /answers 429/]]) assert.match((await (await site(() => status)).look()).why, why);
	const half = await (await site((path) => (path === "/en/checkout/" ? undefined : 503))).look();
	assert.match(half.why, /\d+ of \d+ addresses did not answer/);
	assert.match((await look({ try: "http://127.0.0.1:1/", shows: SHOWS }, { expect: "hidden", visit: stranger })).why, /127\.0\.0\.1:1/);
	assert.match((await (await site(() => undefined)).look({ shows: undefined })).why, /no "shows"/);
	const both = await (await site((path) => (path === "/en/checkout/" ? SECRET : 503))).look();
	assert.deepEqual([both.open, both.why], [["/en/checkout/"], undefined], "one open address is enough to know");
});

test("a released feature is looked for once, and one for some of the users is not", async () => {
	const { look: ask, asked } = await site((path) => (path === "/en/checkout/" ? SECRET : undefined));
	assert.equal((await ask({}, "shown")).shown, true);
	assert.equal((await ask({ shows: "Something else" }, "shown")).shown, false);
	assert.equal((await ask({}, "")).shown, undefined);
	assert.equal(asked.length, 3);
});

test("a page that a browser may keep, although withFeatures forbade it", async () => {
	const stored = async (cache, cdn = "no-store") => (await (await site(() => [PUBLIC, { "cache-control": cache, "cdn-cache-control": cdn }])).look({}, "")).stored;
	assert.equal(await stored("max-age=14400"), true);
	assert.equal(await stored("private, no-store"), undefined);
	assert.equal(await stored("max-age=60", "max-age=60"), undefined, "a page that asks for no flag");
});
