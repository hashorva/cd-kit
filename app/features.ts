// biome-ignore-all lint: installed by cd-kit
// biome-ignore-all format: installed by cd-kit
// biome-ignore-all assist: installed by cd-kit
/* eslint-disable */
// Installed by cd-kit and kept current by its update pull requests. Don't edit it: import from it.
//
// Feature flags in the application (cd-kit, flags.yml, experimental). Every Worker that reads a flag uses this
// file, so that a page and its API agree. How to add, test and remove a flag: .agents/skills/cd-kit-flags.
//
// A person turns an unreleased feature on for their own browser on the features page. The page keeps the
// choice in a cookie for the whole domain and signs it with a key that only it has. Whoever has the public key
// can check the cookie, and nobody can make one.

/** The cookie: `<expiry, in seconds>.<name>.<name>.<signature of what comes before it>`. */
export const COOKIE = "__Secure-cd_features";

/** The part of Cloudflare's Flagship binding that is used here. */
export interface Flags {
	getBooleanValue(name: string, fallback: boolean, context: Record<string, string | number | boolean>): Promise<boolean>;
}

const NONE: ReadonlySet<string> = new Set();

function decode(text: string): Uint8Array<ArrayBuffer> {
	const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/**
 * The features this browser turned on for itself. Anything that is not a valid, current choice is no choice.
 * `publicKey` is the one the features page shows; it is not a secret. An application uses `withFeatures`.
 */
export async function chosenFeatures(request: Request, publicKey: string, now: number = Date.now()): Promise<ReadonlySet<string>> {
	for (const part of (request.headers.get("cookie") ?? "").split(";")) {
		const [name, value = ""] = part.trim().split("=");
		if (name !== COOKIE) continue;
		const end = value.lastIndexOf(".");
		const [expiry, ...names] = value.slice(0, end).split(".");
		if (!(Number(expiry) * 1000 > now)) continue;
		try {
			const key = await crypto.subtle.importKey("raw", decode(publicKey), "Ed25519", false, ["verify"]);
			if (await crypto.subtle.verify("Ed25519", key, decode(value.slice(end + 1)), new TextEncoder().encode(value.slice(0, end)))) return new Set(names);
		} catch {
			// Not a signature, or not a key.
		}
	}
	return NONE;
}

/** Whether this visitor gets the feature. `visitorId` must be the same on every visit: a percentage follows it. */
export type IsOn = (name: string, visitorId: string) => Promise<boolean>;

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
 * Without an answer from Flagship everybody gets the old behaviour. So does whoever asks for the first time when
 * the answer has already left, from a part of the page that is still being streamed: it may be in a cache by then.
 */
export async function withFeatures(request: Request, { flags, publicKey }: { flags: Flags; publicKey: string }, answer: (isOn: IsOn) => Response | Promise<Response>): Promise<Response> {
	let asked = false;
	let gone = false;
	let chosen: Promise<ReadonlySet<string>> | undefined;
	const isOn: IsOn = async (name, visitorId) => {
		if (gone && !asked) {
			console.error(`cd-kit: "${name}" was asked for after the answer had left, so it is off. Ask before the page starts.`);
			return false;
		}
		asked = true;
		chosen ??= chosenFeatures(request, publicKey);
		try {
			return await flags.getBooleanValue(name, false, { tester: (await chosen).has(name), targetingKey: visitorId });
		} catch {
			return false;
		}
	};
	const response = await answer(isOn);
	gone = true;
	return asked ? neverCache(response) : response;
}
