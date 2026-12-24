// Can a stranger see a feature that is off for users? Asks the production site, signed out, as anybody could.
//
// The files of a hidden page are often in the deploy, and only the Worker stands in front of them. A router that
// does not know "/en//checkout/" hands it on, and the layer behind it cleans the path and serves the page. So this
// asks for the address of the feature under the spellings that browsers let through, and in the lists that a site
// gives to search engines. `shows`, in flags.json, is a piece of the answer that only the new version has: where
// it comes back, the feature is open. A page that strangers don't get at all may not stand in those lists either,
// because they give away its address. What a script draws in the browser is not in any answer, so for that this
// says nothing: the features page tells it apart, because it also asks as a tester (panel/proof.mjs).

import { message } from "./retry.mjs";

const AT_ONCE = 6;
const TIMEOUT = 10_000;
/** Lists of pages, for search engines and agents. */
const LISTS = ["/sitemap.xml", "/sitemap-index.xml", "/sitemap-0.xml", "/llms.txt", "/llms-full.txt", "/rss.xml"];

const plain = (text) => text.replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/g, (_, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " " })[name] ?? "'").replace(/\s+/g, " ");
/** Whether an answer has the piece, in its source or in the text that a person reads. */
export const has = (body, piece) => {
	const wanted = plain(piece).trim();
	return plain(body).includes(wanted) || plain(body.replace(/<[^>]*>/g, "")).includes(wanted);
};

/** Whether a list names an address: that one, and not a longer one that starts the same. */
export function names(body, address) {
	const { origin, pathname } = new URL(address);
	const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(?:${literal(origin)}|["'(\\s>])${literal(pathname.replace(/\/+$/, ""))}/?(?=["')\\s<#?]|$)`).test(body);
}

/** The spellings of a path that a server may take for the same page. */
export function spellings(path, languages = []) {
	const parts = path.split("/").filter(Boolean);
	const last = parts.pop();
	const heads = ["", ...languages.map((l) => `/${l}`)].filter((head) => head === "" || head !== `/${parts[0] ?? last}`);
	const found = heads.flatMap((head) => {
		const dir = [head, ...parts].join("/");
		if (!last) return [`${dir}/`, `${dir}//`, `${dir}/index.html`, `${dir}//index.html`, `${dir}/index`];
		const encoded = `%${last.charCodeAt(0).toString(16)}${last.slice(1)}`;
		return [
			...[last, encoded].flatMap((name) => [`${dir}/${name}`, `${dir}/${name}/`, `${dir}//${name}`, `${dir}//${name}/`, `${dir}///${name}/`, `/${dir}/${name}/`]),
			`${dir}/${last}//`, `${dir}/${last}/index.html`, `${dir}//${last}/index.html`, `${dir}/${last}.html`, `${dir}//${last}.html`, `${dir}/${last}/index`,
			`${dir}%2F${last}/`, `${dir}/%2F${last}/`, `${dir}/${last.toUpperCase()}/`,
		];
	});
	return [...new Set(found.filter((p) => p.startsWith("/")))];
}

/** An answer that says nothing about the page: a firewall, too many questions, an error. */
export const refused = (status) => status === 403 || status === 429 || status >= 500;

/** The languages a page names, for sites that keep them in the path. */
const languagesOf = (html) => [...new Set([...html.matchAll(/<html[^>]*\slang="([a-z-]+)"|\shreflang="([a-z-]+)"/gi)].map((m) => (m[1] ?? m[2]).toLowerCase()).filter((l) => l !== "x-default"))].slice(0, 6);

/** What a stranger should get of a feature, or "" when it depends on who asks. */
export const expected = ({ users, disabled }) => (users === 0 || disabled ? "hidden" : users === 100 ? "shown" : "");

/**
 * What a stranger gets of one feature: `{ expect, asked, open, shown, stored, why }`.
 *   open    the addresses that show it, or a list that names its page, though it is off for users. Each was
 *           asked twice, `again` ms apart: a flag that was just switched off is still on for a moment
 *   shown   whether its own address shows it, now that everyone has it. If not, `shows` proves nothing either
 *   stored  its page may be kept by a browser or a cache, though it depends on the flag
 *   why     why it could not be looked at. Then the rest says nothing
 */
export async function look(feature, { expect, visit, again = 0 }) {
	const { origin, pathname } = new URL(feature.try);
	let first;
	try {
		first = await visit(feature.try);
	} catch (error) {
		return { expect, asked: 0, open: [], why: `${feature.try}: ${message(error)}` };
	}
	if (refused(first.status)) return { expect, asked: 1, open: [], why: `${feature.try} answers ${first.status}` };
	const stored = /no-store/.test(first.cdn) && !/no-store/.test(first.cache);
	const result = { expect, asked: 1, open: [], ...(stored && { stored }) };
	if (!expect) return result;
	if (!feature.shows) return { ...result, why: 'flags.json has no "shows" for it' };
	if (expect === "shown") return { ...result, shown: has(first.body, feature.shows) };

	const own = [pathname, ...(feature.files ?? [])];
	const languages = languagesOf(first.body);
	const addresses = [...new Set([...own.flatMap((path) => [path, ...spellings(path, languages)]), ...LISTS].map((path) => origin + path))].filter((a) => a !== feature.try);
	const lists = new Set(LISTS.map((path) => origin + path));
	const absent = first.status === 404 || first.status === 410;
	const shown = (address, body) => has(body, feature.shows) || (absent && lists.has(address) && names(body, feature.try));
	const failed = [];
	const answers = [{ address: feature.try, body: first.body }];
	for (let i = 0; i < addresses.length; i += AT_ONCE) {
		answers.push(...await Promise.all(addresses.slice(i, i + AT_ONCE).map((address) => visit(address).then(
			({ body, status }) => (refused(status) ? (failed.push(address), { address, body: "" }) : { address, body }),
			() => (failed.push(address), { address, body: "" }),
		))));
	}
	let open = answers.filter(({ address, body }) => shown(address, body)).map(({ address }) => address);
	if (open.length > 0) {
		await new Promise((resolve) => setTimeout(resolve, again));
		const still = await Promise.all(open.map((address) => visit(address).then(({ body }) => shown(address, body), () => true)));
		open = open.filter((_, i) => still[i]);
	}
	const asked = answers.length - failed.length;
	// A site that stops answering half way has not been looked at.
	return { ...result, asked, open, ...(open.length === 0 && failed.length > answers.length / 4 && { why: `${failed.length} of ${answers.length} addresses did not answer` }) };
}

/** A visit as anybody makes it: no cookie, redirects followed. */
export async function stranger(address) {
	const response = await fetch(address, { headers: { "user-agent": "cd-kit", accept: "text/html,*/*" }, signal: AbortSignal.timeout(TIMEOUT) });
	const header = (name) => response.headers.get(name) ?? "";
	return { status: response.status, body: await response.text(), cache: header("cache-control"), cdn: header("cdn-cache-control") };
}
