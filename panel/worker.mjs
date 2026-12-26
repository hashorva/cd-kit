// The features page (experimental): a small Worker behind Cloudflare Access, deployed by flags.yml. It shows the
// features behind a flag with their context from GitHub, and its buttons change the flags in Cloudflare Flagship:
// on for the person's own browser, on for a share of users, off again. It keeps nothing itself, and the site never
// asks it anything: without this page the site runs on, and the same can be done in the Cloudflare dashboard.
//
// `data` is what scripts/panel.mjs wrote, and `assets` its style and script. FLAGS_TOKEN, FLAGS_APP and
// CLOUDFLARE_ACCOUNT_ID are for scripts/flagship.mjs. The token can change the flags of this one app, so whoever
// Access lets in can release.

import { COOKIE, testerId } from "../app/features.ts";
import { ACTIONS, Refused, SHARES } from "../scripts/flag-rules.mjs";
import { flagship } from "../scripts/flagship.mjs";
import { message as reason } from "../scripts/retry.mjs";
import { live } from "./live.mjs";
import { arriving, called, locked, readView } from "./model.mjs";
import { proof } from "./proof.mjs";
import { document, message, one, proven, sure, TABS, view } from "./views.mjs";

/** Days until a browser that turned something on is public again by itself. Each new switch starts them again. */
const DAYS = 30;
/** A person is waiting: the page says that Flagship is silent before they leave. */
const PATIENCE = { timeoutMs: 4000, attempts: 2, delayMs: 250 };
const MEMO = {};

/** Back to a view of this page, and to nowhere else. `seen` keeps it from showing what was true before `now`. */
export function backTo(text, origin, now) {
	const url = URL.canParse(text ?? "/", origin) ? new URL(text ?? "/", origin) : null;
	if (url?.origin !== origin) return "/";
	if (now) url.searchParams.set("seen", now);
	return url.pathname + url.search;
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

export async function handle(request, env, ctx, saved, assets, { now = Date.now(), engine = flagship(env, PATIENCE), memo = MEMO, get, change } = {}) {
	const say = (status, title, text, back) => answer(document(title, message(title, text, back), assets), status);
	// Closed until Cloudflare Access stands in front of it.
	if (!ctx.access) return say(403, "This page is not open yet", "It works only behind Cloudflare Access. In the Cloudflare dashboard, open Zero Trust, Access controls, Applications, create a self-hosted application for this address, and choose who may sign in.");

	const url = new URL(request.url);
	if (!["GET", "HEAD", "POST"].includes(request.method)) return answer(null, 405, { allow: "GET, HEAD, POST" });
	// Another site can send a form here with the person's sign-in.
	if (request.method === "POST" && request.headers.get("origin") !== url.origin) return say(403, "Refused", "That came from another site.", "/");
	if (url.pathname === "/page.js") return answer(assets.script, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "private, max-age=31536000, immutable" });

	const id = testerId(request);
	const cookie = (value, seconds) => ({ "set-cookie": `${COOKIE}=${value}; Domain=${saved.domain}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax` });

	if (request.method === "POST") {
		const form = await request.formData();
		const text = (name) => String(form.get(name) ?? "");
		const back = backTo(text("back"), url.origin);
		// At once, and without a change of any flag: the site no longer knows this browser.
		if (text("do") === "public") return answer(null, 303, { location: back, ...cookie("", 0) });

		const feature = saved.features.find((f) => f.name === text("feature") && !f.planned);
		const action = Object.hasOwn(ACTIONS, text("do")) && text("do");
		const users = Number(text("users"));
		if (!feature || !action || (action === "release" && !SHARES.includes(users))) return say(400, "Nothing was changed", "This page does not know that feature or that action.", back);
		if (action === "on" && feature.away) return say(400, "Nothing was changed", locked(feature), back);
		const mine = action === "on" || action === "off";
		const by = mine ? "" : (await ctx.access.getIdentity().catch(() => null))?.email;
		if (!mine && !by) return say(403, "Nothing was changed", "Cloudflare Access did not say who you are, and a decision needs a name.", back);
		if (action === "release" && !text("sure")) {
			const data = await live(saved, engine, memo, { now, fresh: true });
			const at = data.features.find((f) => f.name === feature.name);
			if (!(users <= at.users)) return answer(document(`Release ${feature.name}?`, sure(at, { users, back, domain: data.domain }), assets), 200);
		}
		const tester = id || crypto.randomUUID();
		try {
			const { built } = (await live(saved, engine, memo, { now })).features.find((f) => f.name === feature.name);
			await engine.change(feature.name, ACTIONS[action]({ id: tester, by, at: new Date(now).toISOString(), note: text("note"), users, changed: built }), feature, change);
		} catch (error) {
			if (error instanceof Refused) return say(409, "Nothing was changed", error.message, back);
			return say(502, "It may not have changed", `${feature.name}: ${reason(error)}. Look at the page again, and if you are in a hurry, switch the flag off in the Cloudflare dashboard.`, back);
		} finally {
			memo.page = null;
		}
		return answer(null, 303, { location: backTo(back, url.origin, Date.now()), ...(action === "on" && cookie(tester, DAYS * 86_400)) });
	}

	// The button "Update" asks past the few seconds that an answer is kept, and so does a hard reload.
	const fresh = (request.headers.get("cache-control") ?? "").includes("no-cache") || Number(url.searchParams.get("seen")) > (memo.page?.read ?? 0);
	const data = await live(saved, engine, memo, { now, fresh });
	const page = {
		data, now,
		chosen: new Set(data.features.filter((f) => id && f.testers?.includes(id) && !locked(f)).map((f) => f.name)),
		path: url.pathname,
		here: url.pathname + url.search,
		view: readView(url.searchParams),
	};
	// Every browser that looks gets its ID now, on no flag yet: two first clicks at once would make two.
	const known = id ? {} : cookie(crypto.randomUUID(), DAYS * 86_400);
	if (Object.hasOwn(TABS, url.pathname)) return answer(document(`${TABS[url.pathname]} of ${data.domain}`, view(page), assets, page), 200, known);
	const at = (rest) => (f) => url.pathname === `/f/${encodeURIComponent(f.name)}${rest}`;
	// Apart from the page, so that a slow site does not keep it waiting.
	const asked = data.features.find(at("/proof"));
	if (asked && !asked.planned) {
		const on = page.chosen.has(asked.name);
		const early = arriving(asked, now) > 0;
		const answers = asked.shows && !asked.away ? await proof(asked, { cookie: on && !early && `${COOKIE}=${id}`, domain: data.domain, get }) : null;
		if (answers && on && early) answers.tester = { why: "the last change is still on its way" };
		return answer(document(`${asked.name}, ${data.domain}`, message(asked.name, proven(asked, answers), "/"), assets), 200);
	}
	const feature = data.features.find(at(""));
	if (feature) return answer(document(`${called(feature)}, ${data.domain}`, one(feature, { ...page, view: readView(new URLSearchParams()) }), assets, page), 200, known);
	return say(404, "Not found", "There is no such feature or page here. Its flag may have been removed.", "/");
}
