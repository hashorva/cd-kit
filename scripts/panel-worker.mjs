// The features page (experimental): a small Worker behind Cloudflare Access, deployed by flags.yml. It lists
// the features behind a flag and lets a person turn one on for their own browser, on the real site. It cannot
// release anything: it holds no token, and who has a flag is changed on the flag's issue.
//
// `data` is written by panel.mjs: { host, domain, repository, at, features }. env.SIGNING_KEY is the private
// key (JWK) of the cookie that app/features.ts reads.

import { chosenFeatures, COOKIE } from "../app/features.ts";

/** Days a choice lasts, so that nobody forgets they see something users don't. */
const DAYS = 7;
/** What a browser keeps of one cookie is 4096 bytes, name and attributes included. */
const MAX_COOKIE = 3800;

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const date = (ms, options) => new Date(ms).toLocaleString("en-GB", { timeZone: "UTC", ...options });

/** The cookie for these features. */
export async function sign(names, key, now) {
	const text = [Math.floor(now / 1000) + DAYS * 86_400, ...names].join(".");
	const privateKey = await crypto.subtle.importKey("jwk", key, "Ed25519", false, ["sign"]);
	const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, new TextEncoder().encode(text)));
	return `${text}.${btoa(String.fromCharCode(...signature)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;
}

/** Why a feature cannot be turned on for one browser, or "". */
export function locked(feature) {
	if (feature.failed) return "Its state could not be read from Flagship.";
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
	return users > 0 ? `${users}% of users` : "nobody yet";
}

const STYLE = `
:root { color-scheme: light dark; --page: #f6f7f8; --card: #fff; --text: #16191d; --soft: #5a636e; --line: #dde1e6; --on: #0b6e4f; --on-text: #fff; }
@media (prefers-color-scheme: dark) { :root { --page: #111316; --card: #1a1d21; --text: #eceef1; --soft: #a0a9b4; --line: #30353c; --on: #4cc79a; --on-text: #08130e; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--page); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 46rem; margin: 0 auto; padding: 2.5rem 1.25rem 4rem; }
h1 { font-size: 1.5rem; line-height: 1.25; margin: 0 0 .25rem; }
h2 { font-size: 1.0625rem; margin: 0; overflow-wrap: anywhere; }
p { margin: 0; }
a { color: inherit; text-underline-offset: .2em; }
.soft { color: var(--soft); font-size: .875rem; }
.now { display: flex; flex-wrap: wrap; gap: .75rem 1rem; align-items: center; justify-content: space-between; margin: 1.5rem 0; padding: 1rem 1.25rem; border: 1px solid var(--line); border-radius: .75rem; background: var(--card); }
.now.changed { border-color: var(--on); }
ul { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line); border-radius: .75rem; background: var(--card); }
li { display: grid; grid-template-columns: 1fr auto; gap: .75rem 1.25rem; align-items: center; padding: 1.125rem 1.25rem; }
li + li { border-top: 1px solid var(--line); }
li p { margin-top: .125rem; }
.do { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; justify-content: flex-end; }
button, .open { display: inline-flex; align-items: center; font: inherit; font-size: .9375rem; min-height: 2.5rem; padding: .375rem .875rem; border: 1px solid var(--line); border-radius: .5rem; background: transparent; color: var(--text); text-decoration: none; cursor: pointer; white-space: nowrap; }
button:hover, .open:hover { border-color: var(--soft); }
button[aria-pressed="true"] { background: var(--on); border-color: var(--on); color: var(--on-text); }
:focus-visible { outline: 2px solid var(--on); outline-offset: 2px; }
code { font: .875em/1.5 ui-monospace, monospace; }
details code { overflow-wrap: anywhere; }
p code { white-space: nowrap; }
details p code { white-space: normal; }
details { margin-top: 1.5rem; }
summary { cursor: pointer; }
@media (max-width: 34rem) { li { grid-template-columns: 1fr; } .do { justify-content: flex-start; } }
`;

const document = (title, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>${STYLE}</style>
</head>
<body><main>${body}</main></body>
</html>`;

export function page(data, { chosen, until, publicKey }) {
	const { domain, repository, at, features } = data;
	const item = (feature) => {
		const { name, what, issue, stage } = feature;
		const no = locked(feature);
		const mine = !no && chosen.has(name);
		const pressed = `<form method="post"><input type="hidden" name="feature" value="${escape(name)}"><input type="hidden" name="on" value="${mine ? "" : "yes"}"><button aria-pressed="${mine}" aria-label="${escape(`${name}: on for me`)}">${mine ? "On for me" : "Turn on for me"}</button></form>`;
		return `<li><div>
<h2>${escape(name)}</h2>
<p>${escape(what)}</p>
<p class="soft">${stage ? `${escape(stage[0].toUpperCase() + stage.slice(1))}. ` : ""}Who has it: ${escape(audience(feature))}. <a href="https://github.com/${escape(repository)}/issues/${Number(issue)}">Issue #${Number(issue)}</a></p>
${no && feature.users !== 100 ? `<p class="soft">${escape(no)}</p>` : ""}
</div><div class="do">${no ? "" : pressed}<a class="open" href="${escape(feature.try)}">Open</a></div></li>`;
	};
	const mine = features.filter((f) => !locked(f) && chosen.has(f.name)).map((f) => `<strong>${escape(f.name)}</strong>`);
	const now = mine.length > 0
		? `<div class="now changed"><div><p>On in this browser only: ${mine.join(", ")}.</p><p class="soft">Until ${date(until, { day: "numeric", month: "long" })}. Users don't see it.</p></div><form method="post"><button name="public" value="yes">Show me the public version</button></form></div>`
		: `<div class="now"><p>You see what the public sees on ${escape(domain)}.</p></div>`;
	return document(`Features of ${domain}`, `
<h1>Features of ${escape(domain)}</h1>
<p>Turn a feature on for yourself, open the real site and try it. Then write <code>/flag ok</code> or <code>/flag broken</code> on its issue.</p>
${now}
${features.length > 0 ? `<ul>${features.map(item).join("\n")}</ul>` : "<p>No feature is behind a flag.</p>"}
<details class="soft"><summary>About this page</summary>
<p>State of ${date(at, { dateStyle: "medium", timeStyle: "short" })} UTC. It is renewed after every deploy, every /flag command and once a day, so a change made in the Cloudflare dashboard can take a day to show here.</p>
<p>Public key for the application: <code>${escape(publicKey)}</code></p>
</details>`);
}

function answer(body, status, headers = {}) {
	return new Response(body, {
		status,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "private, no-store",
			"content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
			"referrer-policy": "same-origin",
			"x-content-type-options": "nosniff",
			"x-robots-tag": "noindex",
			...headers,
		},
	});
}

export async function handle(request, env, ctx, data, now = Date.now()) {
	// Closed until Cloudflare Access stands in front of it.
	if (!ctx.access) {
		return answer(document("Not open yet", `<h1>This page is not open yet</h1><p>It works only behind Cloudflare Access. In the Cloudflare dashboard, open <strong>Workers &amp; Pages</strong>, this Worker, <strong>Access</strong>, and choose who may sign in.</p>`), 403);
	}
	const url = new URL(request.url);
	if (url.pathname !== "/") return answer(document("Not found", `<h1>Not found</h1><p><a href="/">All features</a></p>`), 404);

	const key = JSON.parse(env.SIGNING_KEY);
	const chosen = await chosenFeatures(request, key.x, now);
	const allowed = new Set(data.features.filter((f) => !locked(f)).map((f) => f.name));

	if (request.method === "POST") {
		// Another site can send a form here with the person's sign-in.
		if (request.headers.get("origin") !== url.origin) return answer(document("Refused", "<h1>Refused</h1><p>That came from another site.</p>"), 403);
		const form = await request.formData();
		const next = new Set(form.get("public") ? [] : [...chosen].filter((name) => allowed.has(name)));
		const feature = form.get("feature");
		if (allowed.has(feature)) next[form.get("on") ? "add" : "delete"](feature);
		const cookie = next.size > 0 ? await sign([...next].sort(), key, now) : "";
		if (cookie.length > MAX_COOKIE) return answer(document("Too many", `<h1>Too many at once</h1><p>Turn some features off first. <a href="/">Back</a></p>`), 400);
		return answer(null, 303, {
			location: "/",
			"set-cookie": `${COOKIE}=${cookie}; Domain=${data.domain}; Path=/; Max-Age=${cookie ? DAYS * 86_400 : 0}; Secure; HttpOnly; SameSite=Lax`,
		});
	}
	if (!["GET", "HEAD"].includes(request.method)) return answer(null, 405, { allow: "GET, HEAD, POST" });

	const value = (request.headers.get("cookie") ?? "").split(`${COOKIE}=`)[1] ?? "";
	return answer(page(data, { chosen, until: Number.parseInt(value, 10) * 1000, publicKey: key.x }), 200);
}
