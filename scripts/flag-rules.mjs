// Where a feature stands, from the state of its flag. flags.mjs decides with it, and the features page shows it.

/** Days at 100% before the flag should leave the code (Continuous Deployment, ch. 8, "Toggle cleanup"). */
export const REMOVE_AFTER = 14;

export const days = (from, to) => Math.floor((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** Who has the flag, as cd-kit remembers it, to notice a change made in the dashboard. */
export const shown = (state) => (state.disabled ? "disabled" : String(state.users));

/** What to remember with a change: who has the flag now, and since when everyone does. */
export const settle = (meta, state, today) => ({ ...meta, shown: shown(state), live_since: shown(state) === "100" ? meta.live_since || today : "" });

export function stageOf(state, today) {
	if (state.users === null) return null;
	if (state.disabled) return "broken";
	const { verdict, live_since: since } = state.meta;
	if (state.users === 100) return since && days(since, today) >= REMOVE_AFTER ? "remove" : "live";
	if (verdict === "broken") return "broken";
	if (verdict !== "ok") return "test";
	return state.users > 0 ? "releasing" : "ok";
}
