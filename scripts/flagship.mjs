// Cloudflare Flagship, the flag service behind flags.mjs. This file is the only one that knows it: another
// service needs another file with the same `read`, `list` and `write`.
// API: https://developers.cloudflare.com/api/resources/flagship
//
// A flag cd-kit writes has two rules, in this order, and is off for whoever matches neither:
//   1. on for the testers: the context's `userId` is in the list
//   2. on for users: everyone, or a percentage of them, bucketed by the context's `targetingKey`
//
// Env: CLOUDFLARE_ACCOUNT_ID, FLAGS_APP, FLAGS_TOKEN, CLOUDFLARE_API_URL (tests).

import { retry } from "./ai-review.mjs";

export const TESTER_ATTRIBUTE = "userId";

/** The rules for these testers and this share of users (0 to 100). */
export function rulesFor({ testers, users }) {
	const rules = [];
	if (testers.length > 0) {
		rules.push({ conditions: [{ attribute: TESTER_ATTRIBUTE, operator: "in", value: testers }], serve_variation: "on" });
	}
	if (users > 0) {
		rules.push({ conditions: [], serve_variation: "on", ...(users < 100 && { rollout: { percentage: users, attribute: "targetingKey" } }) });
	}
	return rules.map((rule, i) => ({ priority: i + 1, ...rule }));
}

/**
 * Who has the flag, read from its definition. `users` is null when its rules are not the ones cd-kit
 * writes: somebody changed them in the dashboard, and guessing could show a feature to people.
 */
export function readFlag(flag) {
	const state = { key: flag.key, disabled: flag.enabled === false, testers: [], users: 0, meta: flag.metadata ?? {}, raw: flag };
	const known = flag.default_variation === "off" && flag.variations?.on === true && flag.variations?.off === false;
	const rules = [...(flag.rules ?? [])].sort((a, b) => a.priority - b.priority);
	const [first] = rules;
	const condition = first?.conditions?.[0];
	if (first?.conditions?.length === 1 && condition.attribute === TESTER_ATTRIBUTE && condition.operator === "in" && first.serve_variation === "on" && !first.rollout) {
		state.testers = condition.value;
		rules.shift();
	}
	const [open, ...others] = rules;
	if (open) state.users = open.rollout ? open.rollout.percentage : 100;
	if (!known || others.length > 0 || (open && (open.conditions?.length > 0 || open.serve_variation !== "on"))) state.users = null;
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
		const hint = [401, 403].includes(response.status) ? " (the token needs Flagship Read and Flagship Write)" : "";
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
	};
}
