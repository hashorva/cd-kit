// What a person can do with a feature on the features page, and where the feature stands after it. Each action is
// one change of one flag in Cloudflare Flagship, which is the only place that knows who has a feature.
//
// What people decided is written into the flag itself, as metadata: `verdict` (ok or broken) with `verdict_at` and
// `note`, `decided_at` (who gets it was last decided here), `live_since`, and `by`, because Flagship calls everybody
// who comes with a token "unknown".

/** Days at 100% before the flag should leave the code (Continuous Deployment, ch. 8, "Toggle cleanup"). */
export const REMOVE_AFTER = 14;
/** The shares of users to choose from: https://developers.cloudflare.com/flagship/best-practices/ */
export const SHARES = [5, 10, 25, 50, 100];
/** A browser that turned the feature on counts as one. The oldest leave. */
const TESTERS = 200;

export const days = (from, to) => Math.floor((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** The flag that nobody has touched yet. Code that asks for it gets "off", as for this one. */
export const untouched = (key) => ({ key, disabled: false, testers: [], users: 0, meta: {} });

/** What a person said about the version that is live. `changed` is when the feature's code last changed: before that, it was another version. */
export function verdictOf({ meta }, changed) {
	const known = ["ok", "broken"].includes(meta.verdict);
	return known && !(changed && Date.parse(changed) > Date.parse(meta.verdict_at)) ? meta.verdict : "";
}

export function stageOf(state, today, changed) {
	if (state.users === null) return null;
	if (state.disabled) return "broken";
	if (state.users === 100) return days(state.meta.live_since || state.changed || today, today) >= REMOVE_AFTER ? "remove" : "live";
	const verdict = verdictOf(state, changed);
	if (verdict === "broken") return "broken";
	if (verdict !== "ok") return "test";
	return state.users > 0 ? "releasing" : "ok";
}

/** Why an action was not done, in words for the person who clicked. */
export class Refused extends Error {}

const known = (state) => {
	if (state.users === null) throw new Refused("Its rules were changed in the Cloudflare dashboard, so nobody knows here who has it. “Turn off” puts them back.");
	if (state.disabled) throw new Refused("It is switched off in the Cloudflare dashboard, for everybody. Switch it on there first: users stay without it.");
	return state;
};

/**
 * The actions. `edit` says what the flag should be, from what it is; it throws `Refused`. `holds` says whether a
 * later look still shows it: Flagship replaces all rules at once, so another click at the same moment can undo this
 * one, and then it is done again on top. A release is not when somebody else decided in the meantime: a click that
 * takes a feature away from users always wins over one that gives it.
 */
export const ACTIONS = {
	on: ({ id }) => ({
		edit: (state) => ({ testers: [...known(state).testers.filter((t) => t !== id), id].slice(-TESTERS) }),
		holds: (state) => state.testers.includes(id),
	}),
	off: ({ id }) => ({
		edit: (state) => ({ testers: known(state).testers.filter((t) => t !== id) }),
		holds: (state) => !state.testers.includes(id),
	}),
	ok: ({ by, at }) => ({
		edit: (state) => ({ meta: { ...known(state).meta, verdict: "ok", verdict_at: at, note: "", by } }),
		holds: (state) => state.meta.verdict_at === at || Date.parse(state.meta.verdict_at) > Date.parse(at),
	}),
	broken: ({ by, at, note = "" }) => ({
		edit: (state) => ({ users: 0, meta: { ...state.meta, verdict: "broken", verdict_at: at, note: note.trim().slice(0, 500), decided_at: at, live_since: "", by } }),
		holds: (state) => state.users === 0 && (state.meta.verdict_at === at || Date.parse(state.meta.verdict_at) > Date.parse(at)),
	}),
	release: ({ by, at, users, changed }) => {
		let first;
		return {
			edit: (state) => {
				known(state);
				first ??= state;
				if (state.users !== first.users || state.meta.decided_at !== first.meta.decided_at) throw new Refused("Somebody else changed it at the same moment, so it was not released. Look at it again.");
				if (users > state.users && verdictOf(state, changed) !== "ok") throw new Refused("Nobody has said yet that the version in production works. Try it, then press “It works”.");
				return { users, meta: { ...state.meta, decided_at: at, live_since: users === 100 ? at : "", by } };
			},
			holds: (state) => state.users === users,
		};
	},
	hide: ({ by, at }) => ({
		edit: (state) => ({ users: 0, meta: { ...state.meta, decided_at: at, live_since: "", by } }),
		holds: (state) => state.users === 0,
	}),
};
