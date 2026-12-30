#!/usr/bin/env node
// Keeps open pull requests current with their base branch, with git alone: no AI runs here, and no comment
// calls one.
//
//   run   after a push to the base branch: every open pull request
//         - merges cleanly and is behind: GitHub makes a merge commit on its branch (no rebase, no force-push)
//         - conflicts: the label needs-merge, and one comment with the files and what to do
//         - current again: the label goes
//   run   on an event of one pull request (PULL_REQUEST): the same for that one, but nothing is pushed
//
// Both also warn before a collision: two pull requests that are ready to merge and that git cannot merge with
// each other. The one to merge second gets a comment, which goes once the collision is over. Files in common say
// little (most pairs that share a file merge well), so the two are really merged, in memory (git merge-tree).
//
// Left alone: pull requests from forks, by Dependabot (it updates its own) and from cd-kit/update (rewritten by
// its workflow). A draft is never updated, because somebody still works on it: a push in between would make their
// next one fail. It is told about a conflict, though.
//
// Env: GH_TOKEN (a GitHub App's or a personal token: what GITHUB_TOKEN pushes starts no CI), GITHUB_REPOSITORY,
//      PREFIXES (comma-separated starts of branch names; * is every branch), PULL_REQUEST (a number, or empty),
//      GITHUB_API_URL, GITHUB_SERVER_URL.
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
/** Ready pull requests that are merged with each other, the newest first: 30 make 435 pairs. */
const MAX_READY = 30;

// --- which pull requests ------------------------------------------------------------------

/** Whether the branch name starts with one of the prefixes. `*` is every branch. */
export const wanted = (ref, prefixes) =>
	prefixes
		.split(",")
		.map((p) => p.trim())
		.filter(Boolean)
		.some((p) => p === "*" || ref.startsWith(p));

export function select(pulls, prefixes) {
	return pulls
		.filter((p) => p.head.repo && p.head.repo.full_name === p.base.repo.full_name)
		.filter((p) => p.user?.login !== "dependabot[bot]" && p.head.ref !== REWRITTEN && wanted(p.head.ref, prefixes))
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

export const conflictComment = (base, files) =>
	[`This pull request conflicts with \`${base}\`${files.length > 0 ? " in:" : "."}`, ...(files.length > 0 ? ["", listed(files)] : []), "", instruction(base), CONFLICT].join("\n");

export const collisionComment = (base, second, collisions) =>
	[
		...collisions.map(({ first, files }) => {
			const why = first.files < second.files ? `it is smaller (${first.files} against ${second.files} files)` : "it was opened first";
			return `Merge #${first.number} before this pull request: ${why}, and the two conflict with each other in:\n\n${listed(files)}\n`;
		}),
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
	const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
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
	return {
		fetch(prs) {
			must(["init", "-q", "--bare"]);
			must(["remote", "add", "origin", url]);
			must(["config", "remote.origin.promisor", "true"]);
			must(["config", "remote.origin.partialclonefilter", "blob:none"]);
			const bases = [...new Set(prs.map((p) => p.base))].map((b) => `+refs/heads/${b}:refs/base/${b}`);
			must(["fetch", "-q", "--no-tags", "--filter=blob:none", "origin", ...bases, ...prs.map((p) => `+refs/pull/${p.number}/head:refs/pr/${p.number}`)]);
		},
		sha: (ref) => must(["rev-parse", "--verify", `${ref}^{commit}`]).trim(),
		behind: (base, pr) => Number(must(["rev-list", "--count", `${pr}..${base}`]).trim()),
		changed: (base, pr) => must(["diff", "--name-only", "-z", "--no-renames", `${base}...${pr}`]).split("\0").filter(Boolean).length,
		/** The files in which two commits conflict; none when they merge cleanly. */
		conflicts(a, b) {
			const { status, stdout, stderr, error } = run(["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", a, b]);
			if (status === 0) return [];
			// 1 with a tree is a conflict. Anything else says that git could not try: too old (before 2.38), a file it
			// could not fetch, or a commit it does not have (1 too, without a tree). That is never "merges cleanly".
			if (error || status !== 1 || !stdout) throw new Error(`git merge-tree (needs git 2.38 or newer): ${error ? message(error) : stderr.trim().split("\n").at(-1) || `exit code ${status}`}`);
			return [...new Set(stdout.split("\0").slice(1).filter(Boolean))];
		},
	};
}

// --- the run -------------------------------------------------------------------------------

export async function keepCurrent({ gh, git, repo, prefixes, only = 0, log = console.log, retrying = retry }) {
	const done = { updated: 0, conflict: 0, current: 0, waiting: 0, collision: 0, failed: 0 };
	const call = (method, path, body) => retrying(() => gh.request(method, `/repos/${repo}${path}`, { body }));
	const failed = (pr, error) => {
		done.failed++;
		log(`::error title=Keep PRs current::#${pr.number} (${pr.head}): ${message(error)}`);
	};
	const unless = (status) => (error) => {
		if (error?.status !== status) throw error;
	};

	const prs = select(await retrying(() => gh.list(`/repos/${repo}/pulls?state=open`)), prefixes);
	if (prs.length === 0 || (only && !prs.some((p) => p.number === only))) {
		log("No open pull request to look at.");
		return done;
	}
	git.fetch(prs);

	const unlabel = async (pr) => {
		if (pr.labelled) await call("DELETE", `/issues/${pr.number}/labels/${LABEL}`).catch(unless(404));
	};
	const flag = async (pr, files) => {
		done.conflict++;
		log(`#${pr.number} (${pr.head}): conflicts with ${pr.base}${files.length > 0 ? ` in ${files.length} file(s)` : ""}.`);
		if (pr.labelled) return;
		// The comment first: a run that a newer push stops in between then says it twice, not never.
		await call("POST", `/issues/${pr.number}/comments`, { body: conflictComment(pr.base, files) });
		await call("POST", "/labels", { name: LABEL, color: "B60205", description: "Conflicts with its base branch: needs a merge commit" }).catch(unless(422));
		await call("POST", `/issues/${pr.number}/labels`, { labels: [LABEL] });
	};
	const update = async (pr) => {
		try {
			// GitHub makes the merge commit. `expected_head_sha`: only on top of what was looked at here.
			await call("PUT", `/pulls/${pr.number}/update-branch`, { expected_head_sha: git.sha(`refs/pr/${pr.number}`) });
		} catch (error) {
			if (error?.status !== 422) throw error;
			const now = await call("GET", `/pulls/${pr.number}`);
			if (now.state === "open" && now.head.sha === git.sha(`refs/pr/${pr.number}`)) return flag({ ...pr, labelled: false }, []);
			done.waiting++;
			return log(`#${pr.number} (${pr.head}): changed in the meantime, so the next run looks at it.`);
		}
		done.updated++;
		log(`#${pr.number} (${pr.head}): updated with a merge commit.`);
	};

	for (const pr of prs.filter((p) => !only || p.number === only)) {
		const [base, head] = [`refs/base/${pr.base}`, `refs/pr/${pr.number}`];
		try {
			const behind = git.behind(base, head);
			const files = behind === 0 ? [] : git.conflicts(base, head);
			if (files.length > 0) {
				await flag(pr, files);
				continue;
			}
			await unlabel(pr);
			if (behind === 0) {
				done.current++;
				log(`#${pr.number} (${pr.head}): up to date.`);
			} else if (pr.draft || only) {
				done.waiting++;
				log(`#${pr.number} (${pr.head}): merges cleanly. ${pr.draft ? "A draft is not updated." : `Updated after the next push to ${pr.base}.`}`);
			} else await update(pr);
		} catch (error) {
			failed(pr, error);
		}
	}

	// Two that are ready and conflict with each other. All pairs each time, so that a warning that is over goes.
	const ready = prs.filter((p) => !p.draft).sort((a, b) => b.number - a.number);
	if (ready.length > MAX_READY) log(`::notice title=Keep PRs current::${ready.length} pull requests are ready. Only the newest ${MAX_READY} are compared with each other.`);
	const warnings = new Map(prs.map((p) => [p.number, []]));
	const unsure = new Set();
	for (const [i, a] of ready.slice(0, MAX_READY).entries()) {
		for (const b of ready.slice(i + 1, MAX_READY).filter((p) => p.base === a.base)) {
			try {
				const files = git.conflicts(`refs/pr/${a.number}`, `refs/pr/${b.number}`);
				if (files.length === 0) continue;
				for (const p of [a, b]) p.files ??= git.changed(`refs/base/${p.base}`, `refs/pr/${p.number}`);
				const [first, second] = order(a, b);
				warnings.get(second.number).push({ first, files });
				done.collision++;
				log(`#${second.number} and #${first.number} conflict with each other in ${files.length} file(s): #${first.number} goes first.`);
			} catch (error) {
				unsure.add(a.number).add(b.number);
				failed(b, error);
			}
		}
	}
	for (const pr of prs) {
		if (unsure.has(pr.number)) continue;
		try {
			const [first, ...more] = (await retrying(() => gh.list(`/repos/${repo}/issues/${pr.number}/comments`))).filter((c) => c.body?.trimEnd().endsWith(COLLISION));
			const found = warnings.get(pr.number);
			const body = found.length > 0 ? collisionComment(pr.base, pr, found) : "";
			if (body && !first) await call("POST", `/issues/${pr.number}/comments`, { body });
			else if (body && first.body.trimEnd() !== body) await call("PATCH", `/issues/comments/${first.id}`, { body });
			for (const old of body ? more : [first, ...more].filter(Boolean)) {
				await retrying(() => gh.request("DELETE", `/repos/${repo}/issues/comments/${old.id}`, { accept: "application/vnd.github.raw+json" })).catch(unless(404));
			}
		} catch (error) {
			failed(pr, error);
		}
	}
	return done;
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
		const done = await keepCurrent({ gh: github(env), git, repo, prefixes: env.PREFIXES ?? "", only: Number(env.PULL_REQUEST) || 0 });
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
