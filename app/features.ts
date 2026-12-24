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
 * The features this browser turned on for itself. Ask once for each request. Anything that is not a valid,
 * current choice is no choice. `publicKey` is the one the features page shows; it is not a secret.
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

/**
 * Whether this visitor gets the feature. `visitorId` must be the same on every visit, because a release to 10%
 * of users follows it. Without an answer from Flagship everybody gets the old behaviour.
 */
export async function isOn(flags: Flags, name: string, { chosen, visitorId }: { chosen: ReadonlySet<string>; visitorId: string }): Promise<boolean> {
	try {
		return await flags.getBooleanValue(name, false, { tester: chosen.has(name), targetingKey: visitorId });
	} catch {
		return false;
	}
}

/** The answer to somebody who chose features is theirs alone: no cache may give it to users. */
export function keepPrivate(response: Response, chosen: ReadonlySet<string>): Response {
	if (chosen.size === 0) return response;
	const copy = new Response(response.body, response);
	copy.headers.set("cache-control", "private, no-store");
	return copy;
}
