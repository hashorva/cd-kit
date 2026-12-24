// The features page (experimental): a small Worker behind Cloudflare Access, deployed by flags.yml. It shows
// the features behind a flag with their context, and lets a person turn one on for their own browser, on the
// real site. It cannot release anything: it holds no token, and who has a flag is changed on the flag's issue.
//
// `data` is what scripts/panel.mjs wrote, and `assets` its style and script. env.SIGNING_KEY is the private key
// (JWK) of the cookie that app/features.ts reads.

import { chosenFeatures, COOKIE } from "../app/features.ts";
import { locked, readView } from "./model.mjs";
import { document, message, one, TABS, view } from "./views.mjs";

/** Days a choice lasts, so that nobody forgets they see something users don't. */
const DAYS = 7;
/** What a browser keeps of one cookie is 4096 bytes, name and attributes included. */
const MAX_COOKIE = 3800;

/** The cookie for these features. */
export async function sign(names, key, now) {
	const text = [Math.floor(now / 1000) + DAYS * 86_400, ...names].join(".");
	const privateKey = await crypto.subtle.importKey("jwk", key, "Ed25519", false, ["sign"]);
	const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, new TextEncoder().encode(text)));
	return `${text}.${btoa(String.fromCharCode(...signature)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;
}

/** Back to a view of this page, and to nowhere else. */
export function backTo(text, origin) {
	const url = URL.canParse(text ?? "/", origin) ? new URL(text ?? "/", origin) : null;
	return url?.origin === origin ? url.pathname + url.search : "/";
}

function answer(body, status, headers = {}) {
	return new Response(body === null ? null : String(body), {
		status,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "private, no-store",
			"content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
			"referrer-policy": "same-origin",
			"x-content-type-options": "nosniff",
			"x-robots-tag": "noindex",
			...headers,
		},
	});
}

export async function handle(request, env, ctx, data, assets, now = Date.now()) {
	const say = (status, title, text, back) => answer(document(title, message(title, text, back), assets), status);
	// Closed until Cloudflare Access stands in front of it.
	if (!ctx.access) return say(403, "This page is not open yet", "It works only behind Cloudflare Access. In the Cloudflare dashboard, open Workers & Pages, this Worker, then Access, and choose who may sign in.");

	const url = new URL(request.url);
	const key = JSON.parse(env.SIGNING_KEY);
	const chosen = await chosenFeatures(request, key.x, now);
	const allowed = new Set(data.features.filter((f) => !locked(f)).map((f) => f.name));

	if (request.method === "POST") {
		// Another site can send a form here with the person's sign-in.
		if (request.headers.get("origin") !== url.origin) return say(403, "Refused", "That came from another site.", true);
		const form = await request.formData();
		const next = new Set(form.get("public") ? [] : [...chosen].filter((name) => allowed.has(name)));
		const feature = form.get("feature");
		if (allowed.has(feature)) next[form.get("on") ? "add" : "delete"](feature);
		const cookie = next.size > 0 ? await sign([...next].sort(), key, now) : "";
		if (cookie.length > MAX_COOKIE) return say(400, "Too many at once", "Turn some features off first.", true);
		return answer(null, 303, {
			location: backTo(form.get("back"), url.origin),
			"set-cookie": `${COOKIE}=${cookie}; Domain=${data.domain}; Path=/; Max-Age=${cookie ? DAYS * 86_400 : 0}; Secure; HttpOnly; SameSite=Lax`,
		});
	}
	if (!["GET", "HEAD"].includes(request.method)) return answer(null, 405, { allow: "GET, HEAD, POST" });
	if (url.pathname === "/page.js") return answer(assets.script, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "private, max-age=31536000, immutable" });

	const ends = (request.headers.get("cookie") ?? "").matchAll(new RegExp(`${COOKIE}=(\\d{1,11})\\.`, "g"));
	const page = {
		data, now, publicKey: key.x,
		chosen: new Set([...chosen].filter((name) => allowed.has(name))),
		until: Math.max(0, ...[...ends].map(([, seconds]) => seconds * 1000)),
		path: url.pathname,
		here: url.pathname + url.search,
		view: readView(url.searchParams),
	};
	if (Object.hasOwn(TABS, url.pathname)) return answer(document(`${TABS[url.pathname]} of ${data.domain}`, view(page), assets, page), 200);
	const feature = data.features.find((f) => url.pathname === `/f/${encodeURIComponent(f.name)}`);
	if (feature) return answer(document(`${feature.name}, ${data.domain}`, one(feature, { ...page, view: readView(new URLSearchParams()) }), assets, page), 200);
	return say(404, "Not found", "There is no such feature or page here. Its flag may have been removed.", true);
}
