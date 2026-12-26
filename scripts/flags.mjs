#!/usr/bin/env node
// Feature flags, run by flags.yml (experimental). One feature has one flag and one issue. A pull request ships code
// that is off for users; a person turns it on for themselves on the features page, tries it in production and
// releases it there. A release is a change of the flag in Cloudflare Flagship, not a deploy. Nothing here changes a
// flag: the features page does, when a person clicks.
//
// flags.json, at the root of the repository, says what the code asks for, and never who has it:
//   { "new-checkout": { "what": "The checkout in one step", "issue": 12, "try": "https://example.com/checkout",
//                       "shows": "Pay in one step" } }
// `shows` is a piece of the answer that only the new version has. `files` names static files of the feature that
// only the Worker may hand out, for example ["/en/checkout-v2/"].
//
//   check  on a pull request: the flags and their issues are in order, and the description names the
//          flag. It holds no secret.
//   run    after a deploy, when an issue changes and once a day: asks the site as a stranger whether a feature
//          that is off for users is really hidden (leaks.mjs), and writes what the features page shows from GitHub.
//
// Env (both): GH_TOKEN, GITHUB_REPOSITORY, REPO_DIR.
//   check:  PR
//   run:    LOOK (ask the site as a stranger, and again after this many ms where it shows a hidden feature; empty:
//           do not ask), FEATURES (where to write what the page shows; empty: nowhere), and flagship.mjs's

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { github, message, retry } from "./ai-review.mjs";
import { flagship } from "./flagship.mjs";
import { expected, look, stranger } from "./leaks.mjs";
import { context } from "./panel-data.mjs";

export const FILE = "flags.json";
/** The code that install.sh --flags writes. Only this file may ask Flagship. */
const CODE = "cd-kit/features.ts";
/** A call of the binding, or of an OpenFeature client. A stand-in in a test defines these and calls nothing. */
const ASKS = "\\.get(Boolean|String|Number|Object)(Value|Details)[[:space:]]*[<(]";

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
		else if (owner.has(flag.issue)) wrong.push(`it shares issue #${flag.issue} with ${owner.get(flag.issue)}; each feature has one flag and one issue`);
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
		if (closes(pr.body).includes(issue)) found.push(`merging this would close #${issue}, the issue of flag ${name}. Write "Part of #${issue}": the feature is not finished with this merge`);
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
	// A *.d.ts runs nothing. The one that `wrangler types` writes shows the calls as examples.
	const grep = (...args) => {
		const { status, stdout, stderr } = spawnSync("git", ["grep", ...args, "--", ".", `:!${FILE}`, ":!*.md", ":!*.d.ts", `:!${CODE}`], { cwd: env.REPO_DIR, encoding: "utf8" });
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

const who = ({ users, disabled }) => (disabled ? "nobody, not even testers" : users === null ? "unknown: its rules were changed in the Cloudflare dashboard" : users === 100 ? "everyone" : users > 0 ? `${users}% of users` : "no users");

async function runAll(env) {
	const { flags, errors } = readRegistry(env.REPO_DIR);
	const failures = [...errors];
	const warn = (title, text) => console.log(`::warning title=${title}::${text}`);
	const engine = flagship(env);
	const states = await engine.list().then((all) => new Map(all.map((state) => [state.key, state])), (error) => {
		failures.push(message(error));
		return null;
	});

	const rows = [];
	const features = [];
	for (const [name, flag] of Object.entries(flags)) {
		// Nobody has touched a flag that does not exist: whoever asks for it gets "off".
		const state = states && (states.get(name) ?? { users: 0, disabled: false });
		const feature = { name, ...flag, changed: state?.changed };
		features.push(feature);
		let hidden = "";
		if (state && env.LOOK) {
			const seen = await look(flag, { expect: expected(state), visit: stranger, again: Number(env.LOOK) }).catch((error) => ({ open: [], why: message(error) }));
			feature.seen = { at: Date.now(), ...seen };
			if (seen.why) warn("Feature flags", `flag ${name}: could not see whether strangers get it: ${seen.why}`);
			if (seen.shown === false) warn("Feature flags", `flag ${name}: everyone has it, but ${flag.try} does not show "${flag.shows}"`);
			if (seen.open.length > 0) failures.push(`flag ${name}: it is off for users, but everyone gets it at ${seen.open.slice(0, 5).join(", ")}${seen.open.length > 5 ? ` and ${seen.open.length - 5} more` : ""}. The flag is not asked there: a spelling of the address that the router hands on, a list of pages, or a check that is missing. If today's page has "${flag.shows}" too, choose another piece for "shows" in ${FILE}`);
			if (seen.stored) failures.push(`flag ${name}: something changes the Cache-Control of ${flag.try} after withFeatures, so a browser may keep a page that depends on the flag`);
			hidden = seen.expect !== "hidden" ? "" : seen.why ? "could not be seen" : seen.open.length > 0 ? "**no**" : "yes";
		}
		rows.push(`| \`${name}\` | #${flag.issue} | ${state ? who(state) : "unknown"} | ${hidden} |`);
	}

	// A flags.json with a mistake would make features look as if they had left the code. The page stays as it is.
	if (env.FEATURES && errors.length === 0) {
		const page = await context(features.sort((a, b) => a.name.localeCompare(b.name)), { gh: github(env), engine, repository: env.GITHUB_REPOSITORY, flagsOf: (body) => readFlagLine(body).names });
		for (const { part, why } of page.missing) warn("Features page", `${part}: ${why}`);
		writeFileSync(env.FEATURES, JSON.stringify(page));
	}
	if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `### Feature flags\n\n${rows.length > 0 ? `| Flag | Issue | Who has it | Hidden from strangers |\n| --- | --- | --- | --- |\n${rows.join("\n")}\n` : `${FILE} lists none.\n`}`);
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
