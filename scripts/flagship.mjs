// Cloudflare Flagship, the flag service behind flags.mjs. This file is the only one that knows it: another
// service needs another file with the same `read`, `list`, `write` and `remember`.
// API: https://developers.cloudflare.com/api/resources/flagship
//
// A flag cd-kit writes has these rules, in this order, and is off for whoever matches none:
//   1. on for testers: the context says `tester: true`, from a mark on the person's account
//   2. on for the user IDs of an optional list: the context's `userId`
//   3. on for a percentage of users, bucketed by the context's `targetingKey`. The rule is there at 0% too,
//      so that a person can move the number in the dashboard.
//
// Env: CLOUDFLARE_ACCOUNT_ID, FLAGS_APP, FLAGS_TOKEN, CLOUDFLARE_API_URL (tests).

import { retry } from "./ai-review.mjs";

const on = (conditions, more) => ({ conditions, serve_variation: "on", ...more });
const only = (attribute, operator, value) => [{ attribute, operator, value }];

/** The rules for this list of user IDs and this share of users (0 to 100). */
export function rulesFor({ testers, users }) {
	return [
		on(only("tester", "equals", true)),
		...(testers.length > 0 ? [on(only("userId", "in", testers))] : []),
		on([], { rollout: { percentage: users, attribute: "targetingKey" } }),
	].map((rule, i) => ({ priority: i + 1, ...rule }));
}

/**
 * Who has the flag, read from its definition. `marked` says whether accounts with the tester mark have it,
 * `testers` lists the IDs that do. `users` is null when its rules are not the ones cd-kit writes: somebody
 * changed them in the dashboard, and guessing could show a feature to people.
 */
export function readFlag(flag) {
	const state = { key: flag.key, disabled: flag.enabled === false, marked: false, testers: [], users: 0, meta: flag.metadata ?? {}, raw: flag };
	const rules = [...(flag.rules ?? [])].sort((a, b) => a.priority - b.priority);
	const known = flag.variations?.on === true && flag.variations?.off === false;
	// Cloudflare's advice for a finished rollout: no rules, and `on` as the default. Its switch does nothing then.
	if (known && flag.default_variation === "on" && rules.length === 0) return { ...state, disabled: false, users: 100 };
	const take = (attribute, operator) => {
		const { conditions, serve_variation: serve, rollout } = rules[0] ?? {};
		const [condition] = conditions ?? [];
		if (conditions?.length !== 1 || condition.attribute !== attribute || condition.operator !== operator || serve !== "on" || (rollout?.percentage ?? 100) < 100) return null;
		return rules.shift().conditions[0].value;
	};
	state.marked = take("tester", "equals") === true;
	state.testers = take("userId", "in") ?? [];
	const [open, ...others] = rules;
	if (open) state.users = open.rollout ? open.rollout.percentage : 100;
	if (!known || flag.default_variation !== "off" || others.length > 0 || (open && (open.conditions?.length > 0 || open.serve_variation !== "on"))) state.users = null;
	return state;
}

export function flagship(env) {
	const base = `${env.CLOUDFLARE_API_URL || "https://api.cloudflare.com/client/v4"}/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/flagship/apps/${env.FLAGS_APP}/flags`;
	const request = (method, path, body) => retry(async () => {
		const response = await fetch(`${base}${path}`, {
			method,
			headers: { authorization: `Bearer ${env.FLAGS_TOKEN}`, "content-type": "application/json" },
			body: body && JSON.stringify(body),
		});
		if (response.ok) return response.json();
		const { errors } = await response.json().catch(() => ({}));
		const hint = [401, 403].includes(response.status) ? " (the token needs Flagship App Read and Flagship App Write)" : "";
		throw Object.assign(new Error(`Flagship ${method} ${path || "/"}: HTTP ${response.status}${errors?.[0]?.message ? `, ${errors[0].message}` : ""}${hint}`), { status: response.status });
	});
	const read = async (key) => {
		try {
			return readFlag((await request("GET", `/${key}`)).result);
		} catch (error) {
			if (error.status === 404) return null;
			throw error;
		}
	};
	return {
		read,
		list: async () => {
			const all = [];
			let cursor = "";
			do {
				const page = await request("GET", `?limit=100${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
				all.push(...page.result.map(readFlag));
				cursor = page.result_info?.cursor ?? "";
			} while (cursor);
			return all;
		},
		/**
		 * Makes the flag say exactly this and reads it back: an answer that says "off" must be true.
		 * A flag switched off in the dashboard stays switched off.
		 */
		write: async (key, { what, testers, users, meta }, previous) => {
			const flag = {
				key,
				description: what.slice(0, 512),
				enabled: !previous?.disabled,
				variations: { on: true, off: false },
				default_variation: "off",
				rules: rulesFor({ testers, users }),
				metadata: meta,
				...(previous?.raw.public && { public: true }),
			};
			if (previous) await request("PUT", `/${key}`, flag);
			else await request("POST", "", flag);
			const now = await read(key);
			if (now?.users !== users || now.testers.join() !== testers.join()) throw new Error(`Flagship did not keep the change to ${key}`);
			return now;
		},
		/** Changes what cd-kit remembers about the flag, and nothing about who has it. */
		remember: async (key, meta) => {
			await request("PATCH", `/${key}`, { metadata: meta });
			const now = await read(key);
			if (Object.entries(meta).some(([name, value]) => now?.meta[name] !== value)) throw new Error(`Flagship did not keep the change to ${key}`);
			return now;
		},
	};
}
