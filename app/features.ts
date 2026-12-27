// biome-ignore-all lint: installed by cd-kit
// biome-ignore-all format: installed by cd-kit
// biome-ignore-all assist: installed by cd-kit
/* eslint-disable */
// Installed by cd-kit and kept current by its update pull requests. Don't edit it: import from it.
//
// Feature flags in the application (cd-kit, flags.yml, experimental). Every Worker that reads a flag uses this
// file, so that a page and its API agree. How to add, test and remove a flag: .agents/skills/cd-kit-flags.
//
// Who has a feature is known in Cloudflare Flagship only. "Turn on for me" on the features page gives the browser
// a random ID in a cookie for the whole domain, and puts that ID on the flag. This file hands the ID to Flagship
// and decides nothing. An ID is as hard to guess as a password, and one that is on no flag gives nothing.

/** The cookie that says which tester this browser is. */
export const COOKIE = "__Secure-cd_tester";
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** What is used of the flag service: Cloudflare's Flagship binding has it, and so has every OpenFeature client. */
export interface Flags {
	getBooleanValue(name: string, fallback: boolean, context: Record<string, string>): Promise<boolean>;
}

/** The ID of this browser, or "" when it never turned a feature on. */
export function testerId(request: Request): string {
	for (const part of (request.headers.get("cookie") ?? "").split(";")) {
		const [name, value = ""] = part.trim().split("=");
		if (name === COOKIE && ID.test(value)) return value;
	}
	return "";
}

/** Whether this visitor gets the feature. `visitorId` must be the same on every visit: a percentage follows it. */
export type IsOn = (name: string, visitorId: string) => Promise<boolean>;

/**
 * How long a visitor may wait for Flagship, in ms. Normally it answers in a few. Its documentation promises an
 * answer when an evaluation fails, and no time limit, and a page must not hang because its flags do.
 */
const PATIENCE = 1000;

/** Each of these wins over the two headers below, in Cloudflare's cache or in another one in front of the Worker. */
const STRONGER = ["cloudflare-cdn-cache-control", "surrogate-control"];

function neverCache(response: Response): Response {
	const copy = new Response(response.body, response);
	for (const name of STRONGER) copy.headers.delete(name);
	// For caches on the way, also when something later rewrites Cache-Control. cd-kit looks for this one.
	copy.headers.set("cdn-cache-control", "no-store");
	copy.headers.set("cache-control", "private, no-store");
	return copy;
}

/**
 * The only way to ask for a flag. Put it around the Worker's whole `fetch`, once.
 *
 * An answer that depends on a flag is never cached, whoever it is for: a cache would give a tester's page to
 * users, or answer without asking the flag at all. So an answer for which `isOn` was called leaves here with
 * `no-store`, and every other one keeps the cache headers it has.
 *
 * Without an answer from Flagship, or without one in time, everybody gets the old behaviour. After one that took
 * too long this request asks no more, so that a page with five flags does not wait five times.
 *
 * Whoever asks for the first time when the answer has already left, from a part of the page that is still being
 * streamed, also gets the old behaviour: the page may be in a cache by then.
 */
export async function withFeatures(request: Request, { flags }: { flags: Flags }, answer: (isOn: IsOn) => Response | Promise<Response>): Promise<Response> {
	let asked = false;
	let gone = false;
	let late = false;
	const isOn: IsOn = async (name, visitorId) => {
		if (gone && !asked) {
			console.error(`cd-kit: "${name}" was asked for after the answer had left, so it is off. Ask before the page starts.`);
			return false;
		}
		asked = true;
		if (late) return false;
		let clock: ReturnType<typeof setTimeout> | undefined;
		const patience = new Promise<boolean>((resolve) => {
			clock = setTimeout(() => {
				if (!late) console.error(`cd-kit: Flagship did not answer for "${name}" within ${PATIENCE} ms, so the features of this page are off.`);
				late = true;
				resolve(false);
			}, PATIENCE);
		});
		try {
			return await Promise.race([flags.getBooleanValue(name, false, { tester: testerId(request), targetingKey: visitorId }), patience]);
		} catch {
			return false;
		} finally {
			clearTimeout(clock);
		}
	};
	const response = await answer(isOn);
	gone = true;
	return asked ? neverCache(response) : response;
}
