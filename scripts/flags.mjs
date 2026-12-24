#!/usr/bin/env node
// Feature flags, run by flags.yml (experimental). One feature has one flag and one issue. A pull request
// ships code that is off for users and on for testers; a person tries it in production and answers on the
// issue; a release is a change of the flag, not a deploy.
//
// flags.json, at the root of the repository, lists the flags that exist in the code:
//   { "new-checkout": { "what": "The checkout in one step", "issue": 12, "try": "https://example.com/checkout",
//                       "shows": "Pay in one step" } }
// `shows` is a piece of the answer that only the new version has. `files` names static files of the feature that
// only the Worker may hand out, for example ["/en/checkout-v2/"].
//
// On the issue, one command at the start of a comment:
//   /flag ok              it works in production: it may be released
//   /flag broken <what>   off for users, still on for testers; the fix is another pull request
//   /flag release 10      on for 10% of users (or `all`), only after ok
//   /flag off             off for users
// An agent may switch a feature off. Only a person with write access may say ok, or release. The percentage
// can be changed in the Flagship dashboard too; the next run notes it on the issue.
//
//   check  on a pull request: the flags and their issues are in order, and the description names the
//          flag. It holds no secret.
//   run    everything else. It looks at every flag and does what is still to do: creates it, answers new
//          commands, announces what was deployed, reminds, and asks the site as a stranger whether a feature that
//          is off for users is really hidden (leaks.mjs). GitHub drops a waiting run when a newer one
//          arrives, so no run may count on its own event, and doing it twice changes nothing.
//
// Env (both): GH_TOKEN, GITHUB_REPOSITORY, BRANCH, REPO_DIR.
//   check:  PR
//   run:    TESTERS, ISSUE (looked at first), LOOK (ask the site as a stranger, and again
//           after this many ms where it shows a hidden feature; empty: do not ask), PANEL (address of the features page), FEATURES (where to
//           write what the page knows from GitHub), and flagship.mjs's

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { github, message, retry } from "./ai-review.mjs";
import { days, REMOVE_AFTER, settle, shown, stageOf } from "./flag-rules.mjs";
import { flagship } from "./flagship.mjs";
import { expected, look, stranger } from "./leaks.mjs";
import { address } from "./panel.mjs";
import { context } from "./panel-data.mjs";
import { DEPLOY_STEPS, didStep } from "./trial.mjs";

export { REMOVE_AFTER, settle, stageOf };

export const FILE = "flags.json";
/** The code that install.sh --flags writes. Only this file may ask Flagship. */
const CODE = "cd-kit/features.ts";
/** A call of the binding, or of an OpenFeature client. A stand-in in a test defines these and calls nothing. */
const ASKS = "\\.get(Boolean|String|Number|Object)(Value|Details)[[:space:]]*[<(]";
/** The comments that count as cd-kit's own. Anyone can write the marker; only this login posts it. */
const SELF = "github-actions[bot]";
/** Days off before a reminder: code nobody uses is inventory (ch. 3, "Hiding Work in Progress"). */
export const WAITING_AFTER = 30;
const RECENT_DAYS = 14;
const DASHBOARD = "https://dash.cloudflare.com/?to=/:account/flagship";

export const STAGES = {
	test: ["flag: to test", "fbca04", "In production for testers only, waiting for /flag ok or /flag broken"],
	broken: ["flag: broken", "d73a4a", "Off for users until a fix is deployed and tested"],
	ok: ["flag: ready to release", "0e8a16", "Tested in production, waiting for /flag release"],
	releasing: ["flag: releasing", "1d76db", "On for a part of the users"],
	live: ["flag: live", "5319e7", "On for everyone"],
	remove: ["flag: to remove", "c5def5", "On for everyone for two weeks: remove it from the code"],
};


// --- what people write ----------------------------------------------------------------

/** flags.json, and what is wrong with it. */
export function parseRegistry(text) {
	let data;
	try {
		data = JSON.parse(text);
	} catch (error) {
		return { flags: {}, errors: [`${FILE} is not valid JSON: ${error.message}`] };
	}
	if (typeof data !== "object" || data === null || Array.isArray(data)) return { flags: {}, errors: [`${FILE} must be an object with one entry for each flag`] };
	const flags = {};
	const errors = [];
	const owner = new Map();
	for (const [name, flag] of Object.entries(data)) {
		const wrong = [];
		if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) wrong.push("its name may have letters, digits, - and _ only, at most 64");
		if (typeof flag?.what !== "string" || !flag.what.trim()) wrong.push('"what" must say in a sentence what a user sees when it is on');
		if (!Number.isInteger(flag?.issue) || flag.issue <= 0) wrong.push('"issue" must be the number of its issue');
		else if (owner.has(flag.issue)) wrong.push(`it shares issue #${flag.issue} with ${owner.get(flag.issue)}; each flag needs its own, because /flag commands are written there`);
		else owner.set(flag.issue, name);
		if (typeof flag?.try !== "string" || !URL.canParse(flag.try) || !/^https?:/.test(flag.try)) wrong.push('"try" must be the production address where a tester sees it');
		if (flag?.shows !== undefined && (typeof flag.shows !== "string" || flag.shows.trim().length < 4)) wrong.push('"shows" must be a piece of the page, at least 4 characters, that only the new version has');
		if (flag?.files !== undefined && !(Array.isArray(flag.files) && flag.files.every((f) => typeof f === "string" && /^\/[^/]/.test(f)))) wrong.push('"files" must be a list of paths, for example ["/en/checkout-v2/"]');
		if (wrong.length > 0) errors.push(...wrong.map((w) => `flag ${name}: ${w}`));
		else flags[name] = { what: flag.what.trim(), issue: flag.issue, try: flag.try, ...(flag.shows && { shows: flag.shows.trim() }), ...(flag.files?.length && { files: flag.files }) };
	}
	return { flags, errors };
}

/** The `Flag:` line of a pull request: the flags it works on, or `none` with a reason. */
export function readFlagLine(body) {
	const text = String(body ?? "").replace(/<!--[\s\S]*?(-->|$)/g, "");
	const value = /^[ \t>*-]*flags?[* \t]*:[* \t]*(.*)$/im.exec(text)?.[1].replaceAll("`", "").trim();
	if (!value) return { names: [], none: false, reason: "" };
	const none = /^none(?=[\s,.:;(]|$)[\s,.:;()–—-]*(.*)$/i.exec(value);
	if (none) return { names: [], none: true, reason: none[1].replace(/\)$/, "").trim() };
	return { names: value.split(/[\s,]+/).filter(Boolean), none: false, reason: "" };
}

/** The issues a pull request closes when it merges, as GitHub reads its description. */
export const closes = (body) => [...String(body ?? "").replace(/<!--[\s\S]*?(-->|$)/g, "").matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)/gi)].map((m) => Number(m[1]));

/** A command, or null for an ordinary comment. */
export function parseCommand(body) {
	const line = /^\/flag\b[ \t]*(.*)/i.exec(String(body ?? "").trimStart());
	if (!line) return null;
	const [verb = "", argument = ""] = line[1].trim().toLowerCase().split(/\s+/);
	if (["ok", "broken", "off"].includes(verb)) return { verb };
	if (verb === "release") {
		if (["all", "everyone", "100", "100%"].includes(argument)) return { verb, users: 100 };
		const users = /^(\d{1,2})%?$/.exec(argument)?.[1];
		if (Number(users) > 0) return { verb, users: Number(users) };
	}
	return { verb: "unknown" };
}

// --- the rules ------------------------------------------------------------------------

export function whoHasIt(state) {
	if (state.disabled) return "nobody: it is switched off in the Flagship dashboard";
	if (state.users === null) return "unknown: its rules were changed in the Flagship dashboard";
	if (state.users === 100) return "everyone";
	const testers = state.marked || state.testers.length > 0 ? "testers" : "";
	return [testers, state.users > 0 && `${state.users}% of users`].filter(Boolean).join(" and ") || "nobody";
}

const HELP = "`/flag ok`, `/flag broken <what is wrong>`, `/flag release 10` (a percentage, or `all`) or `/flag off`";
const RELEASE = "Release it with `/flag release 10` for 10% of users, or `/flag release all`.";

/**
 * What a command does: `write` holds the new `users` and `meta`, when something changes.
 * Switching off always works. Everything that shows a feature to more people needs a person, a test in
 * production, and a flag whose rules cd-kit knows.
 */
export function answer(command, state, { name, today, agent = false }) {
	const { users, meta } = state;
	const off = (change) => ({ users: 0, meta: { ...meta, ...change, since: today } });
	const isOff = state.disabled
		? `\`${name}\` is **off for everybody**, because it is switched off in the Flagship dashboard. Switch it on there when testers should have it back: users stay at 0%.`
		: `\`${name}\` is **off for users**; testers still have it.`;
	if (command.verb === "unknown") return { text: `I don't know that command. Use ${HELP}.` };
	if (command.verb === "broken") {
		return {
			write: off({ verdict: "broken" }),
			text: `${isOff} Fix it in a pull request with the line \`Flag: ${name}\`. When the fix is deployed, I ask for a new test here.`,
		};
	}
	if (command.verb === "off") return { write: off({}), text: `${isOff}${meta.verdict === "ok" ? ` ${RELEASE}` : ""}` };
	if (agent) return { text: `Only a person can do that. An agent may only use \`/flag broken\` and \`/flag off\`.` };
	if (state.disabled) return { text: `\`${name}\` is switched off in the Flagship dashboard. Switch it on there first; users don't get it by that alone.` };
	if (users === null) return { text: `The rules of \`${name}\` were changed in the Flagship dashboard, so I don't know who has it. \`/flag off\` puts them back, off for users.` };
	if (command.verb === "ok") {
		return {
			write: { users, meta: { ...meta, verdict: "ok", since: today } },
			text: users > 0 ? `Noted: \`${name}\` works in production. It is on for ${users === 100 ? "everyone" : `${users}% of users. Widen it with \`/flag release\``}.` : `Noted: \`${name}\` works in production. Users don't have it yet. ${RELEASE}`,
		};
	}
	if (command.users > users && meta.verdict !== "ok") {
		return { text: meta.verdict === "broken" ? `\`${name}\` is marked broken. It can be released when a fix is deployed and someone has written \`/flag ok\`.` : `Nobody has said yet that \`${name}\` works in production. Test it, then write \`/flag ok\`.` };
	}
	const everyone = command.users === 100;
	return {
		write: { users: command.users, meta: { ...meta, since: today } },
		text: everyone
			? `\`${name}\` is **on for everyone**. If something is wrong: \`/flag broken\`. In ${REMOVE_AFTER} days I ask to remove the flag from the code.`
			: `\`${name}\` is **on for ${command.users}% of users**, always the same ones. Watch it, then widen it, or \`/flag broken\`.`,
	};
}

/** What to say when pull requests of a flag are deployed, and what changes: each needs a test. */
export function announce(prs, state, { name, flag, today, panel }) {
	const links = prs.map((n) => `#${n}`).join(", ");
	const are = `${links} ${prs.length > 1 ? "are" : "is"} live`;
	const turnOn = panel ? `Turn it on for yourself on [its features page](https://${panel}/f/${encodeURIComponent(name)}), then open ${flag.try}` : `As a tester, open ${flag.try}`;
	const ask = "2. It works: comment `/flag ok`. It doesn't: `/flag broken` and what is wrong.";
	const again = { users: state.users, meta: { ...state.meta, verdict: "test", since: today } };
	if (state.disabled) {
		return { write: again, text: `${are}, but \`${name}\` is switched off in the [Flagship dashboard](${DASHBOARD}), for testers too. To test it:\n\n1. Set its percentage there to 0 and switch it on. ${turnOn}\n${ask}` };
	}
	if (state.users === 100) return { text: `${are}. \`${name}\` is on for everyone, so users have it already.` };
	if (state.users === null) return { text: `${are}. ${answer({ verb: "ok" }, state, { name, today }).text}` };
	const seen = state.users > 0 ? `The ${state.users}% of users who have the flag see it too` : "Users don't see it";
	return {
		write: again,
		text: `**Ready to test in production: \`${name}\`** (${flag.what})\n\n${are}. ${seen}. [The flag in Cloudflare](${DASHBOARD})\n\n1. ${turnOn}\n${ask}`,
	};
}

/** What to say when somebody changed who has the flag in the dashboard, or null. */
export function follow(state, { name, today }) {
	const { verdict, shown: before } = state.meta;
	if (state.users === null || before === shown(state)) return null;
	const wider = !state.disabled && state.users > (Number(before) || 0);
	const untested = wider && verdict !== "ok" ? ` ${verdict === "broken" ? "It is marked broken" : "Nobody has said yet that what is live works"}: test it, then write \`/flag ok\` or \`/flag broken\`.` : "";
	const now = state.disabled
		? "**off for everybody**, testers too. To test a fix, set its percentage there to 0 and switch it on again"
		: state.users === 100 ? `**on for everyone**. In ${REMOVE_AFTER} days I ask to remove the flag from the code`
		: state.users > 0 ? `**on for ${state.users}% of users**` : "**off for users**; testers still have it";
	return { write: { users: state.users, meta: { ...state.meta, since: today } }, text: `Changed in the Flagship dashboard: \`${name}\` is ${now}.${untested}` };
}

/** A reminder that is due, with the key that keeps it from being written twice. */
export function reminder(state, { name, today }) {
	const { live_since: live, since } = state.meta;
	if (state.users === 100 && !state.disabled && live && days(live, today) >= REMOVE_AFTER) {
		return { key: `remove-${live}`, text: `\`${name}\` has been on for everyone since ${live}. Remove it: a pull request that deletes the old path, the check of the flag and its entry in ${FILE}.` };
	}
	const waited = since ? days(since, today) : 0;
	if ((state.users === 0 || state.disabled) && waited >= WAITING_AFTER) {
		const next = { ok: "It was tested: `/flag release`, or remove the code.", broken: "It is marked broken: fix it, or remove the code." }[state.meta.verdict] ?? "Nobody has tested it: `/flag ok`, `/flag broken`, or remove the code.";
		return { key: `waiting-${since}-${Math.floor(waited / WAITING_AFTER)}`, text: `\`${name}\` has been off for users for ${waited} days. ${next}` };
	}
	return null;
}

/**
 * What to say when a stranger sees a feature that is off for users, or no longer does. `last` is the key of what
 * was said before, so the same is not said twice.
 */
export function openness(name, { expect, asked, open, why }, last) {
	if (why || expect !== "hidden") return null; // nobody knows, or it is meant to be seen
	const key = open.length > 0 ? `open-${createHash("sha256").update([...open].sort().join("\n")).digest("hex").slice(0, 12)}` : "open-none";
	if (key === (last ?? "open-none")) return null;
	if (open.length === 0) return { key, text: `\`${name}\` is hidden again. I asked for it signed out at ${asked} addresses, and none shows it.` };
	const some = open.slice(0, 5).map((address) => `- <${address}>`).join("\n");
	return {
		key,
		text: `**Everyone can see \`${name}\`, though it is off for users.** Signed out, I got it at:\n\n${some}${open.length > 5 ? `\n- and ${open.length - 5} more` : ""}\n\nThe flag is not asked there: a spelling of the address that the router hands on, a list of pages, or a check of the flag that is missing. Close it in a pull request with the line \`Flag: ${name}\`. I look again after each deploy, and once a day.\n\nIf users should see this text, then the old version has it too: choose another piece for \`shows\` in ${FILE}.`,
	};
}

const mark = (what) => `<!-- cd-kit:flag ${what} -->`;
/** What cd-kit already did on an issue: the last command it answered, and the notes it wrote. */
export function readMarks(comments) {
	const marks = comments.filter((c) => c.user?.login === SELF).flatMap((c) => [...String(c.body).matchAll(/<!-- cd-kit:flag (\S+) -->/g)].map((m) => m[1]));
	const numbers = (prefix) => marks.filter((m) => m.startsWith(prefix)).flatMap((m) => m.slice(prefix.length).split(",").map(Number));
	return { answered: Math.max(0, ...numbers("comment=")), prs: new Set(numbers("pr=")), notes: new Set(marks), open: marks.findLast((m) => m.startsWith("open-")) };
}

// --- check ----------------------------------------------------------------------------

/** Problems of a pull request. `issues` maps an issue number to its state, `used` says whether code names a flag. */
export function problems({ pr, registry, before, issues, used, direct = [] }) {
	const { flags, errors } = registry;
	const found = [...errors];
	for (const [name, { issue, shows }] of Object.entries(flags)) {
		const state = issues.get(issue);
		if (!shows) found.push(`flag ${name}: ${FILE} needs "shows", a piece of the page that only the new version has. With it cd-kit asks the production site whether strangers can see the feature`);
		if (state !== "open") found.push(`flag ${name}: its issue #${issue} ${state ? "is closed. Reopen it: it stays open until the flag is out of the code" : "does not exist"}`);
		if (!used(name)) found.push(`flag ${name}: no code reads it. Read it where the new behaviour starts, or remove it from ${FILE}`);
		if (closes(pr.body).includes(issue)) found.push(`merging this would close #${issue}, the issue of flag ${name}. Write "Part of #${issue}": the test and the release happen there`);
	}
	for (const file of direct) found.push(`${file} asks Flagship itself. Use withFeatures of ${CODE}: it keeps an answer that depends on a flag out of every cache, so that users never get a tester's page`);
	if (pr.user?.type === "Bot") return found;
	const { names, none, reason } = readFlagLine(pr.body);
	if (none && !reason) found.push('say why after "Flag: none", for example "Flag: none, a fix users should get at once"');
	if (!none && names.length === 0) found.push(`the description needs a line "Flag: <name>" with a flag of ${FILE}, or "Flag: none, <why users may see this at once>"`);
	for (const name of names) if (!Object.hasOwn(flags, name) && !Object.hasOwn(before, name)) found.push(`"Flag: ${name}": ${FILE} has no such flag`);
	return found;
}

const readRegistry = (dir) => (existsSync(join(dir, FILE)) ? parseRegistry(readFileSync(join(dir, FILE), "utf8")) : { flags: {}, errors: [] });

async function runCheck(env) {
	if (!existsSync(join(env.REPO_DIR, FILE))) return console.log(`No ${FILE}: nothing to check.`);
	const gh = github(env);
	const repo = `/repos/${env.GITHUB_REPOSITORY}`;
	const pr = await retry(() => gh.request("GET", `${repo}/pulls/${env.PR}`));
	const registry = readRegistry(env.REPO_DIR);
	const missing = (error) => {
		if (error.status === 404) return null;
		throw error;
	};
	const base = await retry(() => gh.request("GET", `${repo}/contents/${FILE}?ref=${pr.base.sha}`, { accept: "application/vnd.github.raw+json" })).catch(missing);
	const issues = new Map();
	for (const { issue } of Object.values(registry.flags)) {
		const found = await retry(() => gh.request("GET", `${repo}/issues/${issue}`)).catch(missing);
		if (found && !found.pull_request) issues.set(issue, found.state);
	}
	const grep = (...args) => {
		const { status, stdout, stderr } = spawnSync("git", ["grep", ...args, "--", ".", `:!${FILE}`, ":!*.md", `:!${CODE}`], { cwd: env.REPO_DIR, encoding: "utf8" });
		if (status !== 0 && status !== 1) throw new Error(`git grep: ${stderr?.trim()}`);
		return stdout.split("\0").filter(Boolean);
	};
	const used = (name) => grep("-l", "-z", "-F", "-e", name).length > 0;
	const direct = grep("-l", "-z", "-E", "-e", ASKS);
	const found = problems({ pr, registry, before: base ? parseRegistry(base).flags : {}, issues, used, direct });
	for (const problem of found) console.log(`::error title=Feature flags::${problem}`);
	if (found.length > 0) process.exitCode = 1;
	else console.log("Feature flags are in order.");
}

// --- run ------------------------------------------------------------------------------

/** The commit production runs: the newest run of `cd` on the branch that really deployed. */
async function deployedSha(gh, repo, branch) {
	const { workflow_runs: runs } = await retry(() => gh.request("GET", `${repo}/actions/workflows/cd.yml/runs?branch=${encodeURIComponent(branch)}&event=push&status=success&per_page=10`));
	for (const run of runs) {
		const { jobs } = await retry(() => gh.request("GET", `${repo}/actions/runs/${run.id}/jobs?per_page=100`));
		if (DEPLOY_STEPS.some((name) => didStep(jobs, name))) return run.head_sha;
	}
	return null;
}

async function runAll(env) {
	const gh = github(env);
	const engine = flagship(env);
	const repo = `/repos/${env.GITHUB_REPOSITORY}`;
	const today = env.TODAY || new Date().toISOString().slice(0, 10);
	const testers = [...new Set((env.TESTERS ?? "").split(/[\s,]+/).filter(Boolean))];
	const { flags, errors } = readRegistry(env.REPO_DIR);
	const failures = [...errors];
	let panel = "";
	try {
		if (env.PANEL) panel = address(env.PANEL).host;
	} catch (error) {
		failures.push(error.message); // the flags come first: /flag off must work without the page
	}
	const post = (issue, body) => retry(() => gh.request("POST", `${repo}/issues/${issue}/comments`, { body: { body } }));

	const people = new Map();
	const mayDecide = async (login) => {
		if (!people.has(login)) {
			const { permission } = await retry(() => gh.request("GET", `${repo}/collaborators/${encodeURIComponent(login)}/permission`));
			people.set(login, ["admin", "write"].includes(permission));
		}
		return people.get(login);
	};

	let merged;
	/** Pull requests with this flag's name that production runs. Asked for once, and only when needed. */
	const deployed = async (name) => {
		merged ??= (async () => {
			const recent = (await retry(() => gh.request("GET", `${repo}/pulls?state=closed&base=${encodeURIComponent(env.BRANCH)}&sort=updated&direction=desc&per_page=100`)))
				.filter((pr) => pr.merged_at && days(pr.merged_at, `${today}T23:59:59Z`) <= RECENT_DAYS && readFlagLine(pr.body).names.length > 0);
			const sha = recent.length > 0 ? await deployedSha(gh, repo, env.BRANCH) : null;
			const live = [];
			for (const pr of sha ? recent : []) {
				const { status } = await retry(() => gh.request("GET", `${repo}/compare/${pr.merge_commit_sha}...${sha}?per_page=1`));
				if (["ahead", "identical"].includes(status)) live.push(pr);
			}
			return live.sort((a, b) => a.number - b.number);
		})();
		return (await merged).filter((pr) => readFlagLine(pr.body).names.includes(name)).map((pr) => pr.number);
	};

	const setLabel = async (issue, stage) => {
		const [label, color, description] = STAGES[stage];
		const now = (await retry(() => gh.request("GET", `${repo}/issues/${issue}/labels?per_page=100`))).map((l) => l.name);
		const ours = Object.values(STAGES).map(([l]) => l);
		if (!now.includes(label)) {
			await retry(() => gh.request("POST", `${repo}/labels`, { body: { name: label, color, description } })).catch((error) => {
				if (error.status !== 422) throw error; // it exists
			});
			await retry(() => gh.request("POST", `${repo}/issues/${issue}/labels`, { body: { labels: [label] } }));
		}
		for (const old of now.filter((l) => ours.includes(l) && l !== label)) {
			await retry(() => gh.request("DELETE", `${repo}/issues/${issue}/labels/${encodeURIComponent(old)}`)).catch((error) => {
				if (error.status !== 404) throw error;
			});
		}
	};

	const one = async (name, flag) => {
		let state = await engine.read(name);
		/** Rewrites the rules only when who has the flag changes. */
		const write = ({ users, meta }, to = state.testers) => {
			const next = settle({ ...meta, kit: true, issue: flag.issue }, { users, disabled: state?.disabled }, today);
			const same = state?.marked && users === state.users && to.join() === state.testers.join();
			return same ? engine.remember(name, next) : engine.write(name, { what: flag.what, testers: to, users, meta: next }, state);
		};
		state ??= await write({ users: 0, meta: { verdict: "test", since: today } }, testers);
		const comments = await retry(() => gh.list(`${repo}/issues/${flag.issue}/comments`));
		const done = readMarks(comments);

		// Commands first: one of them may be the switch that takes a broken feature away.
		for (const comment of comments.filter((c) => c.id > done.answered && c.user?.type === "User")) {
			const command = parseCommand(comment.body);
			if (!command || !(await mayDecide(comment.user.login))) continue;
			const { write: change, text } = answer(command, state, { name, today, agent: Boolean(comment.performed_via_github_app) });
			try {
				if (change) state = await write(change);
			} catch (error) {
				await post(flag.issue, `${mark(`comment=${comment.id}`)}\n**\`${name}\` may not have changed**: ${message(error)}. Look at it in the Flagship dashboard, where its switch turns it off for everybody, or write the command again.`);
				throw error;
			}
			await post(flag.issue, `${mark(`comment=${comment.id}`)}\n${text}`);
		}

		const byHand = follow(state, { name, today });
		if (byHand) {
			state = await write(byHand.write);
			await post(flag.issue, byHand.text);
		}
		if (state.users !== null && (!state.marked || state.testers.join() !== testers.join())) state = await write(state, testers);

		const prs = (await deployed(name)).filter((n) => !done.prs.has(n));
		if (prs.length > 0) {
			const { write: change, text } = announce(prs, state, { name, flag, today, panel });
			if (change) state = await write(change);
			await post(flag.issue, `${mark(`pr=${prs.join(",")}`)}\n${text}`);
		}

		const due = reminder(state, { name, today });
		if (due && !done.notes.has(due.key)) await post(flag.issue, `${mark(due.key)}\n${due.text}`);

		const stage = stageOf(state, today);
		if (stage) await setLabel(flag.issue, stage);
		return { stage, who: whoHasIt(state), changed: state.changed, expect: expected(state), open: done.open };
	};

	const rows = [];
	const features = [];
	const toLook = [];
	const first = Number(env.ISSUE);
	for (const [name, flag] of Object.entries(flags).sort(([, a], [, b]) => (b.issue === first) - (a.issue === first))) {
		try {
			const now = await one(name, flag);
			rows.push(`| \`${name}\` | #${flag.issue} | ${now.who} | ${now.stage ? STAGES[now.stage][0].slice(6) : "changed by hand"} |`);
			features.push({ name, ...flag, changed: now.changed });
			if (env.LOOK) toLook.push({ feature: features.at(-1), flag, ...now });
		} catch (error) {
			features.push({ name, ...flag });
			failures.push(`flag ${name}: ${message(error)}`);
		}
	}

	// Last, when every flag is as it should be: does the site agree?
	for (const { feature, flag, expect, open } of toLook) {
		const { name } = feature;
		try {
			const seen = await look(flag, { expect, visit: stranger, again: Number(env.LOOK) });
			feature.seen = { at: Date.now(), ...seen };
			const said = openness(name, seen, open);
			if (said) await post(flag.issue, `${mark(said.key)}\n${said.text}`);
			if (seen.why) console.log(`::warning title=Feature flags::flag ${name}: could not see whether strangers get it: ${seen.why}`);
			if (seen.shown === false) console.log(`::warning title=Feature flags::flag ${name}: everyone has it, but ${flag.try} does not show "${flag.shows}"`);
			if (seen.open.length > 0) failures.push(`flag ${name}: it is off for users, but everyone gets it at ${seen.open[0]}${seen.open.length > 1 ? ` and ${seen.open.length - 1} more` : ""}`);
			if (seen.stored) failures.push(`flag ${name}: something changes the Cache-Control of ${flag.try} after withFeatures, so a browser may keep a page that depends on the flag`);
		} catch (error) {
			failures.push(`flag ${name}: ${message(error)}`);
		}
	}

	// A flag that left flags.json. An older version may still read it after a rollback, so a person deletes it.
	if (errors.length === 0) {
		for (const { key, meta } of (await engine.list()).filter((f) => f.meta.kit && !Object.hasOwn(flags, f.key))) {
			const note = `removed-${key}`;
			if (readMarks(await retry(() => gh.list(`${repo}/issues/${meta.issue}/comments`))).notes.has(note)) continue;
			await post(meta.issue, `${mark(note)}\n\`${key}\` is out of ${FILE}. When you are sure no older version comes back, delete it in the Flagship dashboard and close this issue: a rollback to a version that reads it needs it.`);
		}
	}

	if (panel && env.FEATURES) {
		const page = await context(features.sort((a, b) => a.name.localeCompare(b.name)), { gh, engine, repository: env.GITHUB_REPOSITORY, flagsOf: (body) => readFlagLine(body).names });
		for (const { part, why } of page.missing) console.log(`::warning title=Features page::${part}: ${why}`);
		writeFileSync(env.FEATURES, JSON.stringify(page));
	}
	if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `### Feature flags\n\n${rows.length > 0 ? `| Flag | Issue | Who has it | Stage |\n| --- | --- | --- | --- |\n${rows.join("\n")}\n` : `${FILE} lists none.\n`}`);
	for (const failure of failures) console.log(`::error title=Feature flags::${failure}`);
	if (failures.length > 0) process.exitCode = 1;
}

const COMMANDS = { check: runCheck, run: runAll };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const command = COMMANDS[process.argv[2]];
	if (!command) {
		console.log(`usage: flags.mjs ${Object.keys(COMMANDS).join("|")}`);
		process.exitCode = 2;
	} else {
		command(process.env).catch((error) => {
			console.log(`::error title=Feature flags::${message(error)}`);
			process.exitCode = 1;
		});
	}
}
