#!/usr/bin/env node
// Keeps open pull requests current with the default branch, with git alone: no AI runs here, and no comment
// calls one.
//
//   run   looks at every open pull request into the default branch:
//         - behind, and git can merge it: GitHub makes a merge commit on its branch (no rebase, no force-push).
//           On an event of a pull request (GITHUB_EVENT_NAME) only for the one that became ready (READY).
//         - behind, and git cannot: the label needs-merge, and one comment with the files and what to do
//         - not in conflict any more: the label and the comment go
//
// It also warns before a collision: two pull requests that are ready, each fine with the base branch, and not
// with each other. The one to merge second gets a comment, which goes once the collision is over. Files in common
// say little (most pairs that share a file merge well), so both are really merged, in memory (git merge-tree).
//
// Left alone: pull requests into any other branch, from forks, by Dependabot (it updates its own), from
// cd-kit/update (rewritten by its workflow), and from the production branch: an update would be a push to it.
// A draft is never updated, because somebody still works on it: a push in between would make their next one fail.
// It is told about a conflict, though.
//
// With a git before 2.38 (no merge-tree --write-tree) GitHub alone updates the ready ones, as in earlier releases:
// a conflict is flagged without its files, and there is no warning before a collision.
//
// Env: GH_TOKEN (a GitHub App's or a personal token: what GITHUB_TOKEN pushes starts no CI), GITHUB_REPOSITORY,
//      PREFIXES (comma-separated starts of branch names; * is every branch), PRODUCTION_BRANCH, GITHUB_EVENT_NAME,
//      READY (the number of the pull request that became ready), APP_SLUG (whose comments are its own; without it
//      GitHub is asked whose token this is), GITHUB_API_URL, GITHUB_SERVER_URL.
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { github } from "./ai-review.mjs";
import { message, retry } from "./retry.mjs";

export const LABEL = "needs-merge";
export const CONFLICT = "<!-- keep-prs-current-needs-merge -->";
export const COLLISION = "<!-- keep-prs-current-collision -->";
const REWRITTEN = "cd-kit/update";
const MAX_FILES = 15;
/** How many pull requests one comment names. Together with MAX_FILES it stays far below GitHub's limit. */
const MAX_NAMED = 5;

// --- which pull requests ------------------------------------------------------------------

/** Whether the branch name starts with one of the prefixes. `*` is every branch. */
export const wanted = (ref, prefixes) =>
	prefixes
		.split(",")
		.map((p) => p.trim())
		.filter(Boolean)
		.some((p) => p === "*" || ref.startsWith(p));

export function select(pulls, prefixes, production = "") {
	return pulls
		.filter((p) => p.head.repo && p.head.repo.full_name === p.base.repo.full_name)
		.filter((p) => p.base.ref === p.base.repo.default_branch && ![production, REWRITTEN].includes(p.head.ref))
		.filter((p) => p.user?.login !== "dependabot[bot]" && wanted(p.head.ref, prefixes))
		.map((p) => ({ number: p.number, base: p.base.ref, head: p.head.ref, sha: p.head.sha, draft: p.draft === true, labelled: p.labels.some((l) => l.name === LABEL) }));
}

// --- what people read ----------------------------------------------------------------------

/** A path is somebody else's text: in code marks, without the characters that end them. */
const listed = (files) => {
	const lines = files.slice(0, MAX_FILES).map((f) => `- \`${f.replace(/[`\r\n]/g, "?")}\``);
	return [...lines, ...(files.length > MAX_FILES ? [`- and ${files.length - MAX_FILES} more`] : [])].join("\n");
};

const instruction = (base) =>
	`Merge origin/${base} into this branch (no rebase, no force-push), keep both sides' changes, run the tests, change nothing else.`;

/** Ends a sentence about a conflict. Git names no file when, for example, one side split a folder in two. */
const where = (files) => (files.length > 0 ? ` in:\n\n${listed(files)}` : ". No file is listed for it: `git merge` says what it is about.");

export const conflictComment = (base, files) => [`This pull request conflicts with \`${base}\`${where(files)}`, "", instruction(base), CONFLICT].join("\n");

export const collisionComment = (base, second, collisions) =>
	[
		...collisions.slice(0, MAX_NAMED).map(({ first, files }) => {
			const why = first.files < second.files ? `it is smaller (${first.files} against ${second.files} files)` : "it was opened first";
			return `Merge #${first.number} before this pull request: ${why}, and the two conflict with each other${where(files)}\n`;
		}),
		...(collisions.length > MAX_NAMED ? [`It conflicts with ${collisions.length - MAX_NAMED} more.\n`] : []),
		`After that: ${instruction(base)}`,
		COLLISION,
	].join("\n");

/** Which of two goes first: the one that changes fewer files, then the older one. */
export const order = (a, b) => (a.files - b.files || a.number - b.number) <= 0 ? [a, b] : [b, a];

// --- git -----------------------------------------------------------------------------------

/**
 * The branches of these pull requests, in a repository without files. History comes whole and the contents only
 * when a merge needs them, which takes seconds. The token goes through the environment, never on a command line.
 */
export function gitOf({ url, token, dir }) {
	const me = { NAME: "cd-kit", EMAIL: "cd-kit@localhost" };
	const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
	for (const who of ["AUTHOR", "COMMITTER"]) for (const [what, text] of Object.entries(me)) env[`GIT_${who}_${what}`] = text;
	if (token) {
		const n = Number(env.GIT_CONFIG_COUNT) || 0;
		env.GIT_CONFIG_COUNT = String(n + 1);
		env[`GIT_CONFIG_KEY_${n}`] = `http.${new URL(url).origin}/.extraheader`;
		env[`GIT_CONFIG_VALUE_${n}`] = `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
	}
	const run = (args) => spawnSync("git", ["-C", dir, ...args], { env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	const must = (args) => {
		const { status, stdout, stderr, error } = run(args);
		if (error || status !== 0) throw new Error(`git ${args[0]}: ${error ? message(error) : stderr.trim().split("\n").at(-1) || `exit code ${status}`}`);
		return stdout;
	};
	/** Merges two commits in memory: whether they conflict, the files that git names for it, and the tree. */
	const merge = (a, b) => {
		const { status, stdout, stderr, error } = run(["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", "--allow-unrelated-histories", a, b]);
		const [tree, ...files] = stdout?.split("\0") ?? [];
		// 1 with a tree is a conflict, also when no file is named. Anything else says that git could not try: a file
		// it could not fetch, or a commit it does not have (1 too, without a tree). That is an error: not "merges
		// cleanly", and no reason for the label either.
		if (error || status > 1 || status === null || !tree) throw new Error(`git merge-tree: ${error ? message(error) : stderr.trim().split("\n").at(-1) || `exit code ${status}`}`);
		return { tree: tree.trim(), conflict: status === 1, files: status === 1 ? [...new Set(files.filter(Boolean))] : [] };
	};
	return {
		/** Whether this git can merge without a working copy (2.38 or newer). */
		able() {
			const [, major, minor] = (run(["version"]).stdout ?? "").match(/(\d+)\.(\d+)/) ?? [];
			return Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 38);
		},
		fetch(prs) {
			must(["init", "-q", "--bare"]);
			must(["remote", "add", "origin", url]);
			must(["config", "remote.origin.promisor", "true"]);
			must(["config", "remote.origin.partialclonefilter", "blob:none"]);
			const bases = [...new Set(prs.map((p) => p.base))].map((b) => `+refs/heads/${b}:refs/base/${b}`);
			must(["fetch", "-q", "--no-tags", "--filter=blob:none", "origin", ...bases, ...prs.map((p) => `+refs/pull/${p.number}/head:refs/pr/${p.number}`)]);
		},
		/**
		 * One pull request on top of its base branch as it is now: whether it is behind, whether and where it
		 * conflicts, and otherwise the commit that merging it would make.
		 */
		look({ base, number }) {
			const [main, pr] = [`refs/base/${base}`, `refs/pr/${number}`];
			const head = must(["rev-parse", "--verify", `${pr}^{commit}`]).trim();
			if (must(["rev-list", "--count", `${pr}..${main}`]).trim() === "0") return { head, behind: false, conflict: false, files: [], merged: head };
			const { tree, conflict, files } = merge(main, pr);
			return { head, behind: true, conflict, files, merged: conflict ? "" : must(["commit-tree", tree, "-p", main, "-p", pr, "-m", `Merge #${number}`]).trim() };
		},
		/** How many files a pull request changes, on top of its base branch as it is now. */
		changed: ({ base, merged }) => must(["diff", "--name-only", "-z", "--no-renames", `refs/base/${base}`, merged]).split("\0").filter(Boolean).length,
		/** Whether two commits conflict, and in which files. */
		conflicts: (a, b) => merge(a, b),
	};
}

// --- the run -------------------------------------------------------------------------------

/** `may` says which of the ready ones this run may update; `me` is the login that writes its comments. */
export async function keepCurrent({ gh, git, repo, prefixes, may = () => true, me = async () => "", production = "", log = console.log, retrying = retry, waitMs = 1000 }) {
	const done = { updated: 0, conflict: 0, current: 0, waiting: 0, collision: 0, failed: 0 };
	const call = (method, path, body) => retrying(() => gh.request(method, `/repos/${repo}${path}`, { body }));
	const say = (pr, text) => log(`#${pr.number} (${pr.head}): ${text}`);
	const failed = (pr, error) => {
		done.failed++;
		log(`::error title=Keep PRs current::#${pr.number} (${pr.head}): ${message(error)}`);
	};
	const unless = (status) => (error) => {
		if (error?.status !== status) throw error;
	};

	const prs = select(await retrying(() => gh.list(`/repos/${repo}/pulls?state=open`)), prefixes, production);
	if (prs.length === 0) {
		log("No open pull request to look at.");
		return done;
	}
	const able = git.able();
	if (able) git.fetch(prs);
	else log("::notice title=Keep PRs current::This runner's git is older than 2.38. GitHub alone updates the pull requests: no files in the comment on a conflict, and no warning before two of them collide.");

	const author = (await me()).toLowerCase();
	/**
	 * Makes the one comment with this marker say `body`, or go. Reads first, so that nothing is said twice.
	 * Only its own: somebody who quotes one has the marker too.
	 */
	const settle = async (pr, marker, body) => {
		pr.comments ??= await retrying(() => gh.list(`/repos/${repo}/issues/${pr.number}/comments`));
		const [first, ...more] = pr.comments.filter((c) => c.body?.trimEnd().endsWith(marker) && (!author || c.user?.login?.toLowerCase() === author));
		if (body && !first) await call("POST", `/issues/${pr.number}/comments`, { body });
		else if (body && first.body.trimEnd() !== body) await call("PATCH", `/issues/comments/${first.id}`, { body });
		for (const old of body ? more : [first, ...more].filter(Boolean)) {
			// Anything but the default `accept`, because the answer has no body to parse.
			await retrying(() => gh.request("DELETE", `/repos/${repo}/issues/comments/${old.id}`, { accept: "application/vnd.github.raw+json" })).catch(unless(404));
		}
	};
	/** Whether somebody pushed or closed it since it was looked at. What was found then says nothing any more. */
	const moved = async (pr) => {
		const now = await call("GET", `/pulls/${pr.number}`);
		if (now.state === "open" && now.head.sha === pr.sha) return false;
		done.waiting++;
		say(pr, "changed in the meantime. The next run looks at it.");
		return true;
	};
	const flag = async (pr, files) => {
		if (await moved(pr)) return;
		done.conflict++;
		say(pr, `conflicts with ${pr.base}${files.length > 0 ? ` in ${files.length} file(s)` : ", and no file is named"}.`);
		// The comment first: whoever sees the label finds it.
		await settle(pr, CONFLICT, conflictComment(pr.base, files));
		if (pr.labelled) return;
		await call("POST", "/labels", { name: LABEL, color: "B60205", description: "Conflicts with its base branch: needs a merge commit" }).catch(unless(422));
		await call("POST", `/issues/${pr.number}/labels`, { labels: [LABEL] });
	};
	const unflag = async (pr) => {
		await settle(pr, CONFLICT, "");
		if (pr.labelled) await call("DELETE", `/issues/${pr.number}/labels/${LABEL}`).catch(unless(404));
	};
	/** GitHub makes the merge commit. `expected_head_sha`: only on top of what was looked at here. */
	const update = async (pr) => {
		try {
			await call("PUT", `/pulls/${pr.number}/update-branch`, { expected_head_sha: pr.sha });
			done.updated++;
			say(pr, "updated with a merge commit.");
			return "updated";
		} catch (error) {
			// 422 for a conflict, for a branch that moved or is current, and for one that it may not push to.
			if (error?.status !== 422) throw error;
		}
		return (await moved(pr)) ? "moved" : "refused";
	};
	/** Without git, only GitHub knows whether the two conflict, and it works that out in the background. */
	const updateBlind = async (pr) => {
		const outcome = await update(pr);
		if (outcome === "moved") return;
		let mergeable = outcome === "updated" ? true : null;
		for (let i = 0; mergeable === null && i < 3; i++) {
			if (i > 0) await new Promise((resolve) => setTimeout(resolve, waitMs * i));
			({ mergeable = null } = await call("GET", `/pulls/${pr.number}`));
		}
		if (mergeable === false) return flag(pr, []);
		if (mergeable) await unflag(pr);
		if (outcome === "updated") return;
		done[mergeable ? "current" : "waiting"]++;
		say(pr, mergeable ? "up to date, or GitHub may not push to it." : "GitHub has not worked out yet whether it conflicts. The next run looks again.");
	};

	for (const pr of prs) {
		try {
			if (!able) {
				if (!pr.draft && may(pr)) await updateBlind(pr);
				continue;
			}
			const { head, behind, conflict, files, merged } = git.look(pr);
			Object.assign(pr, { sha: head, looked: true, merged });
			if (conflict) {
				await flag(pr, files);
				continue;
			}
			await unflag(pr);
			if (!behind) {
				done.current++;
				say(pr, "up to date.");
			} else if (pr.draft || !may(pr)) {
				done.waiting++;
				say(pr, `behind ${pr.base}, and merges cleanly. ${pr.draft ? "A draft is not updated." : `Updated after the next push to ${pr.base}.`}`);
			} else if ((await update(pr)) === "refused") {
				done.waiting++;
				log(`::warning title=Keep PRs current::#${pr.number} (${pr.head}): git can merge ${pr.base} into it, but GitHub refused to (HTTP 422). A rule on that branch can be the reason. The next run tries again.`);
			}
		} catch (error) {
			failed(pr, error);
		}
	}
	if (!able) return done;

	// Two that are ready, each fine with the base branch, and not with each other: what is compared is the change
	// of each on top of the base branch as it is now. One that conflicts with it has the label, and says more.
	const ready = prs.filter((p) => !p.draft && p.merged).sort((a, b) => b.number - a.number);
	const warnings = new Map(prs.map((p) => [p, []]));
	for (const [i, a] of ready.entries()) {
		for (const b of ready.slice(i + 1)) {
			try {
				const { conflict, files } = git.conflicts(a.merged, b.merged);
				if (!conflict) continue;
				for (const p of [a, b]) p.files ??= git.changed(p);
				const [first, second] = order(a, b);
				warnings.get(second).push({ first, files });
				done.collision++;
				log(`#${second.number} and #${first.number} conflict with each other${files.length > 0 ? ` in ${files.length} file(s)` : ", and no file is named"}: #${first.number} goes first.`);
			} catch (error) {
				a.looked = b.looked = false;
				failed(b, error);
			}
		}
	}
	for (const [pr, found] of warnings) {
		// Not all could be compared this time: what an earlier run said may still be true.
		if (found.length === 0 && prs.some((p) => !p.looked)) continue;
		await settle(pr, COLLISION, found.length > 0 ? collisionComment(pr.base, pr, found) : "").catch((error) => failed(pr, error));
	}
	return done;
}

/**
 * The login behind a token. Only a person's token can ask; the App's name comes from the sign-in step. When it stays
 * unknown the marker alone has to do: comparing with a wrong name would repeat every comment after every push.
 */
async function whoAmI(gh, env) {
	if (env.APP_SLUG) return `${env.APP_SLUG}[bot]`;
	return (await retry(() => gh.request("GET", "/user")).catch(() => null))?.login ?? "";
}

async function run(env) {
	if (!env.GH_TOKEN) {
		console.log("::notice title=Keep PRs current::Skipped: no GitHub App (app-client-id) and no token secret. A push made with GITHUB_TOKEN would start no CI on the pull request.");
		return;
	}
	const repo = env.GITHUB_REPOSITORY;
	const dir = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), "keep-prs-current-"));
	try {
		const git = gitOf({ url: `${env.GITHUB_SERVER_URL || "https://github.com"}/${repo}.git`, token: env.GH_TOKEN, dir });
		const gh = github(env);
		const may = (pr) => env.GITHUB_EVENT_NAME !== "pull_request" || pr.number === Number(env.READY);
		const done = await keepCurrent({ gh, git, repo, prefixes: env.PREFIXES ?? "", may, me: () => whoAmI(gh, env), production: env.PRODUCTION_BRANCH });
		console.log(`keep-prs-current summary: ${Object.entries(done).map(([name, n]) => `${name}=${n}`).join(" ")}`);
		if (done.failed > 0) process.exitCode = 1;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	if (process.argv[2] === "run") {
		await run(process.env).catch((error) => {
			console.log(`::error title=Keep PRs current::${message(error)}`);
			process.exitCode = 1;
		});
	} else {
		console.log("usage: keep-prs-current.mjs run");
		process.exitCode = 2;
	}
}
