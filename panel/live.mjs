// What Flagship says at this moment. The page keeps no copy of who has a feature: a copy that says "on" while
// users get "off" is worse than none. scripts/flags.mjs saves with the deploy only what cannot be wrong later:
// the context from GitHub, with its time, and what happened to each flag up to its last change then.

import { stageOf } from "../scripts/flag-rules.mjs";
import { events, shares } from "../scripts/panel-data.mjs";
import { message } from "../scripts/retry.mjs";

const DAY = 86_400_000;
/** One answer serves the views of these seconds, because a filter asks for a new view at every pause in typing. */
const FRESH = 10_000;
/** The numbers of a day change slowly. */
const USE_FRESH = 300_000;
/** Cloudflare keeps 32 days. */
const USE_DAYS = 30;
/** A Worker may send 50 requests for one view on the free plan. More changed flags than this is not a normal day. */
const HISTORIES = 40;

const date = (at) => new Date(at).toISOString().slice(0, 10);

async function use(engine, memo, { now, fresh, from }) {
	if (!fresh && memo.use && now - memo.use.at < USE_FRESH) return memo.use;
	memo.use = await engine.usage(from).then((flags) => ({ at: now, flags }), (error) => ({ at: now, why: message(error) }));
	return memo.use;
}

/**
 * The saved `data` with the state of each flag as it is now. `down` says why there is none: then every state is
 * unknown, and nothing older is shown in its place. `memo` lives as long as the Worker does.
 */
export async function live(data, engine, memo, { now, fresh = false }) {
	const age = now - (memo.page?.read ?? 0);
	if (!fresh && memo.page && age >= 0 && age < FRESH) return memo.page;
	const today = date(now);
	const from = date(now - (USE_DAYS - 1) * DAY);
	const [found, used] = await Promise.all([
		engine.list().then((flags) => ({ flags: new Map(flags.map((flag) => [flag.key, flag])) }), (error) => ({ down: message(error) })),
		use(engine, memo, { now, fresh, from }),
	]);
	const missing = [...data.missing];
	const say = (part, why) => missing.some((m) => m.part === part) || missing.push({ part, why });
	if (used.why) say("How often each version was shown", used.why);

	let histories = 0;
	const features = await Promise.all(data.features.map(async (saved) => {
		if (saved.planned) return saved;
		const feature = { ...saved, ...(used.flags && { usage: used.flags[saved.name] ?? [] }) };
		const flag = found.flags?.get(saved.name);
		if (!flag) return { ...feature, failed: found.down ? "Flagship did not answer, so nobody knows here who has it." : "Flagship has no flag of this name yet. The next deploy makes it." };
		const { users, disabled, marked, meta } = flag;
		Object.assign(feature, { users, disabled, marked, since: meta.since, stage: stageOf(flag, today) });
		if (flag.changed === saved.changed) return feature;
		try {
			if (++histories > HISTORIES) throw new Error("too many flags changed since the last deploy");
			const history = await engine.history(saved.name);
			return { ...feature, events: events(history), shares: shares(history) };
		} catch (error) {
			say("The newest history of the flags", message(error));
			return feature;
		}
	}));
	const page = { ...data, features, missing, today, from, read: now, down: found.down ?? "" };
	memo.page = page.down ? null : page; // the next view asks again, and does not go back to an older answer
	return page;
}
