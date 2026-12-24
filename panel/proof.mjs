// Does the site show a feature to who has it, and hide it from everybody else? Asked when somebody opens the
// feature here. The run of flags.yml asks as a stranger too, at many more addresses, but only this page can ask
// as the tester who looks at it. Without that answer "hidden" may only mean that `shows` is wrong.

import { has, refused } from "../scripts/leaks.mjs";
import { message } from "../scripts/retry.mjs";

const HOPS = 5;

/** `{ stranger, tester }`, each `{ shown }` or `{ why }`. `cookie` is of the tester who has it on, or empty; a browser that is redirected keeps it only on `domain`. */
export async function proof(feature, { cookie, domain, get = fetch, timeoutMs = 5000 }) {
	const visit = async (headers) => {
		const signal = AbortSignal.timeout(timeoutMs);
		let address = feature.try;
		for (let hop = 0; hop < HOPS; hop++) {
			const response = await get(address, { headers: { "user-agent": "cd-kit", accept: "text/html,*/*", ...headers }, redirect: "manual", signal });
			const to = response.headers.get("location");
			if (response.status < 300 || response.status >= 400 || !to) {
				return refused(response.status) ? { why: `the site answers ${response.status}` } : { shown: has(await response.text(), feature.shows) };
			}
			const next = new URL(to, address);
			if (next.hostname !== domain && !next.hostname.endsWith(`.${domain}`)) return { why: `it leads to ${next.hostname}` };
			address = next.href;
		}
		return { why: "it redirects in a circle" };
	};
	const attempt = (headers) => visit(headers).catch((error) => ({ why: message(error) }));
	const [stranger, tester] = await Promise.all([attempt({}), cookie ? attempt({ cookie }) : null]);
	return { stranger, tester };
}
