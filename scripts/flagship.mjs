// Cloudflare Flagship, the flag service. This file is the only one that knows it: another service needs another
// file with the same `list`, `change`, `history` and `usage`. The features page runs it in a Worker, so it uses
// nothing of Node. API: https://developers.cloudflare.com/api/resources/flagship
//
// A flag has these rules, in this order, and is off for whoever matches none:
//   1. on for the testers who turned it on: the context's `tester` is in the list
//   2. on for a percentage of users, bucketed by the context's `targetingKey`
//
// Reading after a write shows the write at once. What the sites answer follows within a minute, and until then
// they give the old and the new answer in turn: Cloudflare documents 30 seconds, and we have measured 53.
//
// Env: CLOUDFLARE_ACCOUNT_ID, FLAGS_APP, FLAGS_TOKEN, CLOUDFLARE_API_URL (tests).

import { untouched } from "./flag-rules.mjs";
import { retry } from "./retry.mjs";

/** The rules for these testers and this share of users (0 to 100). */
export function rulesFor({ testers, users }) {
	return [
		...(testers.length > 0 ? [{ priority: 1, conditions: [{ attribute: "tester", operator: "in", value: testers, case_sensitive: true }], serve_variation: "on" }] : []),
		...(users > 0 ? [{ priority: 2, conditions: [], serve_variation: "on", rollout: { percentage: users, attribute: "targetingKey" } }] : []),
	];
}

/**
 * Who has the flag, read from its definition. `users` is null when its rules are not the ones written here:
 * somebody changed them in the dashboard, and guessing could show a feature to people.
 */
export function readFlag(flag) {
	const state = { key: flag.key, disabled: flag.enabled === false, testers: [], users: 0, meta: flag.metadata ?? {}, changed: flag.updated_at, raw: flag };
	const rules = [...(flag.rules ?? [])].sort((a, b) => a.priority - b.priority);
	const plain = flag.variations?.on === true && flag.variations?.off === false;
	// Cloudflare's advice for a finished rollout: no rules, and `on` as the default. Its switch does nothing then.
	if (plain && flag.default_variation === "on" && rules.length === 0) return { ...state, disabled: false, users: 100 };
	const whole = (rule) => (rule.rollout?.percentage ?? 100) === 100;
	const [condition, ...more] = rules[0]?.conditions ?? [];
	if (condition?.attribute === "tester" && condition.operator === "in" && more.length === 0 && rules[0].serve_variation === "on" && whole(rules[0])) {
		state.testers = rules.shift().conditions[0].value;
	}
	const [open, ...others] = rules;
	if (open) state.users = open.rollout ? open.rollout.percentage : 100;
	if (!plain || flag.default_variation !== "off" || others.length > 0 || (open && (open.conditions?.length > 0 || open.serve_variation !== "on"))) state.users = null;
	return state;
}

/** `patience`: how long to wait for each answer (timeoutMs) and how often to ask again, as `retry` takes it. */
export function flagship(env, { timeoutMs = 30_000, ...patience } = {}) {
	const ask = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
	const api = env.CLOUDFLARE_API_URL || "https://api.cloudflare.com/client/v4";
	const base = `${api}/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/flagship/apps/${env.FLAGS_APP}/flags`;
	const request = (method, path, body) => retry(async () => {
		const response = await ask(`${base}${path}`, {
			method,
			headers: { authorization: `Bearer ${env.FLAGS_TOKEN}`, "content-type": "application/json" },
			body: body && JSON.stringify(body),
		});
		if (response.ok) return response.json();
		const { errors } = await response.json().catch(() => ({}));
		const hint = [401, 403].includes(response.status) ? " (the token needs Flagship App Read and Write)" : "";
		throw Object.assign(new Error(`Flagship ${method} ${path || "/"}: HTTP ${response.status}${errors?.[0]?.message ? `, ${errors[0].message}` : ""}${hint}`), { status: response.status });
	}, patience);
	const absent = (otherwise) => (error) => {
		if (error.status === 404) return otherwise;
		throw error;
	};
	const read = async (key) => {
		const answer = await request("GET", `/${key}`).catch(absent(null));
		return answer && readFlag(answer.result);
	};
	return {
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
		 * Does one of ACTIONS and returns the flag after it. `given` describes the feature, for a flag that is not
		 * there yet: the first action creates it. Looks again a moment after writing, longer than another click needs
		 * from its read to its write, and does it again when that click undid it.
		 */
		change: async (key, { edit, holds }, given, { tries = 6, settleMs = 1300 } = {}) => {
			let now = await read(key);
			for (let i = 0; i < tries; i++) {
				const state = now ?? untouched(key);
				const { testers, users, meta } = { ...state, ...edit(state) };
				const flag = {
					key,
					description: given.what.slice(0, 512),
					enabled: !state.disabled,
					variations: { on: true, off: false },
					default_variation: "off",
					rules: rulesFor({ testers, users }),
					metadata: { ...meta, issue: String(given.issue) },
					...(state.raw?.public && { public: true }),
				};
				if (now) await request("PUT", `/${key}`, flag);
				else await request("POST", "", flag).catch((error) => {
					if (error.status !== 409) throw error; // somebody else's first click was quicker
				});
				await new Promise((resolve) => setTimeout(resolve, settleMs * (1 + Math.random() / 3)));
				now = await read(key);
				if (now && holds(now)) return now;
			}
			throw new Error("other changes came in between each time. Look at it in the Cloudflare dashboard");
		},
		/** Its state after each change, oldest first. Flagship keeps the last 200. */
		history: async (key) => {
			const { result } = await request("GET", `/${key}/changelog?limit=200`).catch(absent({ result: [] }));
			const states = result.filter((entry) => entry.event !== "delete").map(({ after }) => ({ at: after.updated_at, ...readFlag(after) }));
			return { states: states.reverse(), whole: result.length < 200 };
		},
		/**
		 * How often each flag was asked for on each day since `from`, by the version it gave: { key: [{ date, on, off,
		 * failed }] }, by day. Questions, not people. Needs Account Analytics Read, and Cloudflare keeps 32 days.
		 */
		usage: (from) => retry(async () => {
			const query = `query ($account: String!, $app: String!, $from: Time, $to: Time) { viewer { accounts(filter: { accountTag: $account }) {
				flagshipFlagEvaluationsAdaptiveGroups(limit: 10000, filter: { appId: $app, datetime_geq: $from, datetime_leq: $to }) { count dimensions { date flagKey variant } } } } }`;
			const response = await ask(`${api}/graphql`, {
				method: "POST",
				headers: { authorization: `Bearer ${env.FLAGS_TOKEN}`, "content-type": "application/json" },
				body: JSON.stringify({ query, variables: { account: env.CLOUDFLARE_ACCOUNT_ID, app: env.FLAGS_APP, from: `${from}T00:00:00Z`, to: new Date().toISOString() } }),
			});
			const { data, errors } = await response.json().catch(() => ({}));
			if (!data?.viewer?.accounts?.[0] || errors?.length) {
				// The status is kept so that a refusal is not asked again.
				throw Object.assign(new Error(`${errors?.[0]?.message ?? `HTTP ${response.status}`}. The token needs Account Analytics Read for it`), { status: response.ok ? 403 : response.status });
			}
			const flags = {};
			for (const { count, dimensions: { date, flagKey, variant } } of data.viewer.accounts[0].flagshipFlagEvaluationsAdaptiveGroups) {
				const day = ((flags[flagKey] ??= {})[date] ??= { date, on: 0, off: 0, failed: 0 });
				day[variant === "on" ? "on" : variant === "off" ? "off" : "failed"] += count;
			}
			return Object.fromEntries(Object.entries(flags).map(([key, days]) => [key, Object.values(days).sort((a, b) => a.date.localeCompare(b.date))]));
		}, patience),
	};
}
