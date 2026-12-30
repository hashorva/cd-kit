import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { COLLISION, CONFLICT, collisionComment, conflictComment, gitOf, keepCurrent, LABEL, order, select, wanted } from "./keep-prs-current.mjs";

const SCRIPT = fileURLToPath(new URL("./keep-prs-current.mjs", import.meta.url));
/** Without the git settings of the machine that runs the tests. */
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_COUNT: "0", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
/** Who writes the comments of a run, and somebody else. */
const BOT = { login: "kit[bot]" };
const PERSON = { login: "someone" };
const temporary = [];
after(() => temporary.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A real repository `o/r` that a server would hold, and a GitHub that answers from it. */
async function world() {
	const top = mkdtempSync(join(tmpdir(), "keep-test-"));
	temporary.push(top);
	const bare = join(top, "o/r.git");
	const work = join(top, "work");
	const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { env: ENV, encoding: "utf8" }).trim();
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
	git(bare, "config", "uploadpack.allowFilter", "true");
	git(bare, "config", "uploadpack.allowAnySHA1InWant", "true");
	execFileSync("git", ["init", "-q", "-b", "main", work]);
	git(work, "remote", "add", "origin", bare);
	const commit = (branch, files) => {
		git(work, "checkout", "-q", "-B", branch);
		for (const [name, text] of Object.entries(files)) {
			mkdirSync(dirname(join(work, name)), { recursive: true });
			writeFileSync(join(work, name), text);
		}
		git(work, "add", "-A");
		git(work, "commit", "-qm", `change ${Object.keys(files)}`);
		git(work, "push", "-q", "-f", "origin", branch);
	};
	const pulls = [];
	const comments = new Map();
	const calls = [];
	const answers = {}; // "METHOD path" -> [status, ...]
	let ids = 100;
	const at = (n) => pulls.find((p) => p.number === n);
	const sha = (n) => git(bare, "rev-parse", `refs/pull/${n}/head`);
	const clean = (n) => spawnSync("git", ["-C", bare, "merge-tree", "--write-tree", at(n).base.ref, sha(n)]).status === 0;
	const open = (number, head, { draft = false, base = "main", labels = [], repo = "o/r", user = "someone" } = {}) => {
		git(bare, "update-ref", `refs/pull/${number}/head`, `refs/heads/${head}`);
		pulls.push({ number, state: "open", draft, user: { login: user }, labels: labels.map((name) => ({ name })), head: { ref: head, sha: sha(number), repo: repo && { full_name: repo, default_branch: "main" } }, base: { ref: base, repo: { full_name: "o/r", default_branch: "main" } } });
		comments.set(number, []);
	};
	const server = createServer(async (request, response) => {
		let text = "";
		for await (const part of request) text += part;
		const body = text ? JSON.parse(text) : undefined;
		const path = request.url.replace(/^\/repos\/o\/r/, "").replace(/\?.*/, "");
		const key = `${request.method} ${path}`;
		if (request.method !== "GET") calls.push(body ? `${key} ${JSON.stringify(body)}` : key);
		const say = (status, value) => response.writeHead(status, { "content-type": "application/json" }).end(value === undefined ? "" : JSON.stringify(value));
		const forced = answers[key]?.shift();
		if (forced) return say(forced, { message: "forced" });
		const n = Number(path.match(/^\/(?:pulls|issues)\/(\d+)/)?.[1]);
		if (key === "GET /user") return answers.user ? say(200, answers.user) : say(403, { message: "Resource not accessible by integration" });
		if (key === "GET /pulls") return say(200, pulls.filter((p) => p.state === "open"));
		if (key === `GET /pulls/${n}`) return say(200, { ...at(n), ...answers.now?.[n], mergeable: answers.mergeable?.length ? answers.mergeable.shift() : clean(n) });
		if (key === `GET /issues/${n}/comments`) return say(200, comments.get(n));
		if (key === `POST /issues/${n}/comments`) {
			comments.get(n).push({ id: ++ids, body: body.body, user: answers.user ?? BOT });
			return say(201, {});
		}
		if (key === `POST /issues/${n}/labels`) {
			at(n).labels.push(...body.labels.map((name) => ({ name })));
			return say(200, []);
		}
		if (key === `DELETE /issues/${n}/labels/${LABEL}`) {
			at(n).labels = at(n).labels.filter((l) => l.name !== LABEL);
			return say(200, []);
		}
		if (key === "POST /labels") return say(201, {});
		if (key === `PUT /pulls/${n}/update-branch`) {
			const [base, head] = [git(bare, "rev-parse", at(n).base.ref), sha(n)];
			if (body.expected_head_sha !== head || !clean(n) || git(bare, "merge-base", base, head) === base) return say(422, {});
			const tree = git(bare, "merge-tree", "--write-tree", base, head);
			const merge = git(bare, "commit-tree", tree, "-p", head, "-p", base, "-m", "Merge");
			git(bare, "update-ref", `refs/heads/${at(n).head.ref}`, merge);
			git(bare, "update-ref", `refs/pull/${n}/head`, merge);
			at(n).head.sha = merge;
			return say(202, {});
		}
		const comment = Number(path.match(/^\/issues\/comments\/(\d+)$/)?.[1]);
		for (const list of comments.values()) {
			const i = list.findIndex((c) => c.id === comment);
			if (i < 0) continue;
			if (request.method === "DELETE") {
				list.splice(i, 1);
				return response.writeHead(204).end();
			}
			list[i].body = body.body;
			return say(200, {});
		}
		return say(404, {});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	after(() => server.close());
	const run = (env = {}) =>
		new Promise((resolve) => {
			calls.length = 0;
			let out = "";
			const child = spawn(process.execPath, [SCRIPT, "run"], {
				env: { ...ENV, GH_TOKEN: "x", GITHUB_REPOSITORY: "o/r", GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_SERVER_URL: `file://${top}`, RUNNER_TEMP: top, PREFIXES: "*", GITHUB_EVENT_NAME: "push", PRODUCTION_BRANCH: "main", APP_SLUG: "kit", ...env },
			});
			child.stdout.on("data", (d) => (out += d));
			child.stderr.on("data", (d) => (out += d));
			child.on("close", (code) => resolve({ code, out, calls: [...calls] }));
		});
	const said = (n) => comments.get(n).map((c) => c.body);
	const labels = (n) => at(n).labels.map((l) => l.name);
	const lines = (...changed) => `${Array.from({ length: 30 }, (_, i) => changed.find(([at]) => at === i)?.[1] ?? `line ${i}`).join("\n")}\n`;
	commit("main", { "a.txt": lines(), "b.txt": lines(), "c.txt": lines() });
	const from = (branch, files, start = "main") => {
		git(work, "checkout", "-q", start);
		commit(branch, files);
	};
	return { at, answers, bare, commit, comments, from, git, labels, lines, open, pulls, run, said, sha, work };
}

test("a branch name is wanted by its start, and * is every branch", () => {
	assert.ok(wanted("claude/x", " cursor/ , claude/ ,"));
	assert.ok(!wanted("feat/x", "cursor/,claude/"));
	assert.ok(wanted("feat/x", "*"));
	assert.ok(!wanted("feat/x", ""));
	assert.ok(!wanted("feat/x", " , "));
});

test("forks, Dependabot, cd-kit's own update branch, the production branch and stacked ones are left alone", () => {
	const pull = (number, ref, more = {}) => ({ number, draft: false, labels: [], user: { login: "someone" }, head: { ref, sha: "s", repo: { full_name: "o/r", default_branch: "main" } }, base: { ref: "main", repo: { full_name: "o/r", default_branch: "main" } }, ...more });
	const pulls = [
		pull(1, "feat/a"),
		pull(2, "feat/b", { head: { ref: "feat/b", sha: "s", repo: { full_name: "other/r" } } }),
		pull(3, "feat/c", { head: { ref: "feat/c", sha: "s", repo: null } }),
		pull(4, "dependabot/npm/x", { user: { login: "dependabot[bot]" } }),
		pull(5, "cd-kit/update"),
		pull(6, "main", { base: { ref: "production", repo: { full_name: "o/r", default_branch: "main" } } }),
		pull(7, "production"),
		pull(8, "feat/on-top-of-a", { base: { ref: "feat/a", repo: { full_name: "o/r", default_branch: "main" } } }),
	];
	assert.deepEqual(select(pulls, "*", "production").map((p) => p.number), [1]);
	assert.deepEqual(select(pulls, "*").map((p) => p.number), [1, 7]);
});

test("the smaller one goes first, and between equals the older one", () => {
	const [small, big, late] = [{ number: 9, files: 2 }, { number: 3, files: 8 }, { number: 12, files: 2 }];
	assert.deepEqual(order(big, small), [small, big]);
	assert.deepEqual(order(late, small), [small, late]);
	assert.match(collisionComment("main", big, [{ first: small, files: ["x"] }]), /Merge #9 before this pull request: it is smaller \(2 against 8 files\)/);
	assert.match(collisionComment("main", late, [{ first: small, files: ["x"] }]), /it was opened first/);
});

test("the comments call nobody and give the fixed instruction", () => {
	const texts = [conflictComment("main", ["a.txt"]), collisionComment("main", { number: 2, files: 3 }, [{ first: { number: 1, files: 1 }, files: ["a.txt"] }])];
	for (const text of texts) {
		assert.doesNotMatch(text, /@/);
		assert.ok(text.includes("Merge origin/main into this branch (no rebase, no force-push), keep both sides' changes, run the tests, change nothing else."));
	}
	assert.ok(texts[0].endsWith(CONFLICT) && texts[1].endsWith(COLLISION));
	const many = collisionComment("main", { number: 99, files: 9 }, Array.from({ length: 30 }, (_, i) => ({ first: { number: i, files: 1 }, files: Array.from({ length: 40 }, (_, n) => `${"d/".repeat(120)}${n}`) })));
	assert.equal(many.match(/^Merge #/gm).length, 5);
	assert.ok(many.includes("It conflicts with 25 more.") && many.length < 60_000);
});

test("a file name cannot break out of the comment, and a long list is cut", () => {
	const text = conflictComment("main", ["a`\n@team.txt", ...Array.from({ length: 20 }, (_, i) => `f${i}`)]);
	assert.ok(text.includes("- `a??@team.txt`"));
	assert.ok(text.includes("- and 6 more"));
	assert.equal(text.split("\n").filter((line) => line.startsWith("- ")).length, 16);
});

test("behind and clean: one merge commit on top, never a rewrite", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "mine"]) });
	w.open(1, "feat/one");
	const before = w.sha(1);
	w.from("main", { "a.txt": w.lines([25, "theirs"]) });
	const { code, out, calls } = await w.run();
	assert.equal(code, 0, out);
	assert.deepEqual(calls, [`PUT /pulls/1/update-branch {"expected_head_sha":"${before}"}`]);
	assert.deepEqual(w.git(w.bare, "rev-list", "--parents", "-n1", w.sha(1)).split(" ").slice(1), [before, w.git(w.bare, "rev-parse", "main")]);
	assert.match(out, /summary: updated=1 conflict=0 current=0 waiting=0 collision=0 failed=0/);
	const again = await w.run();
	assert.deepEqual(again.calls, [], "nothing to do the second time");
	assert.match(again.out, /current=1/);
});

test("a conflict for which git names no file is one too, against the base and between two", async () => {
	const w = await world();
	const numbered = (from) => `${Array.from({ length: 20 }, (_, i) => from + i).join("\n")}\n`;
	w.from("main", Object.fromEntries([1, 2, 3, 4].map((n) => [`old/f${n}`, numbered(n * 100)])));
	const start = w.git(w.bare, "rev-parse", "main");
	const split = (branch) => {
		w.git(w.work, "checkout", "-q", "-B", branch, start);
		mkdirSync(join(w.work, "one"));
		mkdirSync(join(w.work, "two"));
		w.git(w.work, "mv", "old/f1", "old/f2", "one/");
		w.git(w.work, "mv", "old/f3", "old/f4", "two/");
		w.commit(branch, {});
	};
	w.from("feat/adds", { "old/new": "new\n" }, start);
	split("feat/splits");
	w.open(1, "feat/adds");
	w.open(2, "feat/splits");
	// Between two: each is fine with main.
	const between = await w.run();
	assert.equal(between.code, 0, between.out);
	assert.match(between.out, /#2 and #1 conflict with each other, and no file is named: #1 goes first/);
	assert.deepEqual(w.said(2), [collisionComment("main", { number: 2, files: 8 }, [{ first: { number: 1, files: 1 }, files: [] }])]);
	assert.match(w.said(2)[0], /the two conflict with each other\. No file is listed for it: `git merge` says/);
	// Against the base, which has the split now.
	w.git(w.bare, "update-ref", "refs/heads/main", "refs/heads/feat/splits");
	w.at(2).state = "closed";
	const { code, out, calls } = await w.run();
	assert.equal(code, 0, out);
	assert.match(out, /#1 \(feat\/adds\): conflicts with main, and no file is named/);
	assert.ok(!calls.some((c) => c.includes("update-branch")), "never taken for a clean merge");
	assert.deepEqual([w.said(1), w.labels(1)], [[conflictComment("main", [])], [LABEL]]);
	assert.match(w.said(1)[0], /^This pull request conflicts with `main`\. No file is listed for it: `git merge` says what it is about\.\n\nMerge origin\/main/);
});

test("a real conflict: the label, one comment with the files, and nothing the second time", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "mine"]), "b.txt": w.lines([4, "mine"]), "c.txt": w.lines([1, "mine"]) });
	w.open(1, "feat/one", { draft: true });
	w.from("main", { "a.txt": w.lines([2, "theirs"]), "b.txt": w.lines([4, "theirs"]), "c.txt": w.lines([25, "theirs"]) });
	const { code, calls } = await w.run();
	assert.equal(code, 0);
	assert.deepEqual(w.said(1), [conflictComment("main", ["a.txt", "b.txt"])]);
	assert.deepEqual(w.labels(1), [LABEL]);
	assert.ok(!calls.some((c) => c.includes("update-branch")));
	assert.ok(calls.findIndex((c) => c.includes("/comments")) < calls.findIndex((c) => c.startsWith("POST /issues/1/labels")), "the comment comes first");
	assert.deepEqual((await w.run()).calls, []);
	// Somebody takes the label away and the conflict is still there: the label comes back, and nothing is said again.
	w.at(1).labels = [];
	assert.deepEqual((await w.run()).calls.map((c) => c.split(" ").slice(0, 2).join(" ")), ["POST /labels", "POST /issues/1/labels"]);
	assert.equal(w.said(1).length, 1);
	// The owner merges, and the next look takes the label and the comment away.
	w.from("feat/one", { "a.txt": w.lines([2, "both"]) }, "main");
	w.git(w.bare, "update-ref", "refs/pull/1/head", "feat/one");
	assert.equal((await w.run({ GITHUB_EVENT_NAME: "pull_request" })).calls.length, 2);
	assert.deepEqual([w.said(1), w.labels(1)], [[], []]);
});

test("a label that exists already is not a failure", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "mine"]) });
	w.open(1, "feat/one");
	w.from("main", { "a.txt": w.lines([2, "theirs"]) });
	w.answers["POST /labels"] = [422];
	assert.equal((await w.run()).code, 0);
	assert.deepEqual(w.labels(1), [LABEL]);
});

test("an event of a pull request updates only the one that became ready, and a draft is never touched", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "mine"]) });
	w.from("feat/two", { "b.txt": w.lines([2, "mine"]) });
	w.from("feat/three", { "b.txt": w.lines([25, "mine"]) });
	w.open(1, "feat/one", { draft: true });
	w.open(2, "feat/two");
	w.open(3, "feat/three");
	w.from("main", { "c.txt": w.lines([2, "theirs"]) });
	const event = { GITHUB_EVENT_NAME: "pull_request" };
	// A commit on one that has the label: the workflow names nobody as ready.
	const commit = await w.run({ ...event, READY: "" });
	assert.deepEqual(commit.calls, []);
	assert.match(commit.out, /#1 \(feat\/one\): behind main, and merges cleanly\. A draft is not updated/);
	assert.match(commit.out, /#2 \(feat\/two\): behind main, and merges cleanly\. Updated after the next push to main/);
	// It went back to draft before the run started.
	assert.deepEqual((await w.run({ ...event, READY: "1" })).calls, []);
	const before = w.sha(2);
	const { code, out, calls } = await w.run({ ...event, READY: "2" });
	assert.equal(code, 0, out);
	assert.deepEqual(calls, [`PUT /pulls/2/update-branch {"expected_head_sha":"${before}"}`]);
	assert.match(out, /updated=1 conflict=0 current=0 waiting=2 /);
	assert.deepEqual((await w.run()).calls.map((c) => c.split(" ")[1]), ["/pulls/3/update-branch"], "a push updates the others");
});

test("two ready pull requests that conflict with each other: the bigger one is told, before any merge", async () => {
	const w = await world();
	w.from("feat/small", { "a.txt": w.lines([2, "small"]) });
	w.from("feat/big", { "a.txt": w.lines([2, "big"]), "b.txt": w.lines([3, "big"]), "c.txt": w.lines([3, "big"]) });
	w.from("feat/near", { "a.txt": w.lines([25, "near"]) }); // the same file, and no conflict
	w.open(5, "feat/small");
	w.open(4, "feat/big");
	w.open(6, "feat/near");
	const { calls } = await w.run({ GITHUB_EVENT_NAME: "pull_request" });
	assert.equal(calls.length, 1);
	assert.deepEqual(w.said(5), []);
	assert.deepEqual(w.said(6), []);
	assert.deepEqual(w.said(4), [collisionComment("main", { number: 4, files: 3 }, [{ first: { number: 5, files: 1 }, files: ["a.txt"] }])]);
	assert.deepEqual((await w.run()).calls, [], "said once");
	// The small one leaves: the warning goes with it.
	w.at(5).state = "closed";
	const { code, calls: later } = await w.run();
	assert.equal(code, 0);
	assert.equal(later.length, 1);
	assert.deepEqual(w.said(4), []);
});

test("a warning is rewritten when it changes, and one is enough", async () => {
	const w = await world();
	w.from("feat/small", { "a.txt": w.lines([2, "small"]) });
	w.from("feat/big", { "a.txt": w.lines([2, "big"]), "b.txt": w.lines([3, "big"]) });
	w.open(1, "feat/small");
	w.open(2, "feat/big");
	w.comments.get(2).push({ id: 1, body: "Something else", user: BOT }, { id: 2, body: `old\n${COLLISION}`, user: BOT }, { id: 3, body: `older\n${COLLISION}\n`, user: BOT });
	const { calls } = await w.run();
	assert.deepEqual(calls.map((c) => c.split(" ").slice(0, 2).join(" ")), ["PATCH /issues/comments/2", "DELETE /issues/comments/3"]);
	assert.equal(w.said(2).length, 2);
});

test("a comment of somebody else that ends with the marker is never touched", async () => {
	const conflict = async () => {
		const w = await world();
		w.from("feat/one", { "a.txt": w.lines([2, "mine"]) });
		w.open(1, "feat/one");
		w.from("main", { "a.txt": w.lines([2, "theirs"]) });
		w.comments.get(1).push({ id: 1, body: `> This pull request conflicts\n${CONFLICT}`, user: PERSON });
		return w;
	};
	const solve = (w) => {
		w.git(w.bare, "update-ref", "refs/heads/feat/one", "refs/heads/main");
		w.git(w.bare, "update-ref", "refs/pull/1/head", "refs/heads/main");
	};
	const writes = (calls) => calls.filter((c) => c.includes("comments")).map((c) => c.split(" ").slice(0, 2).join(" "));
	const app = await conflict();
	assert.deepEqual(writes((await app.run()).calls), ["POST /issues/1/comments"]);
	assert.deepEqual(writes((await app.run()).calls), []);
	solve(app);
	assert.deepEqual(writes((await app.run()).calls), ["DELETE /issues/comments/101"]);
	assert.deepEqual(app.comments.get(1).map((c) => c.id), [1]);
	// A person's token, whose login GitHub tells.
	const pat = await conflict();
	pat.answers.user = { login: "Owner" };
	await pat.run({ APP_SLUG: "" });
	assert.deepEqual(writes((await pat.run({ APP_SLUG: "" })).calls), []);
	assert.deepEqual(pat.comments.get(1).map((c) => c.user.login), ["someone", "Owner"]);
	// Another token, which may not ask whose it is: the marker alone, and never the same comment twice.
	const unknown = await conflict();
	assert.deepEqual(writes((await unknown.run({ APP_SLUG: "" })).calls), ["PATCH /issues/comments/1"]);
	assert.deepEqual(writes((await unknown.run({ APP_SLUG: "" })).calls), []);
});

test("a draft is no collision, and one into another branch is left alone", async () => {
	const w = await world();
	w.from("next", { "z.txt": "z" });
	w.from("feat/one", { "a.txt": w.lines([2, "one"]) });
	w.from("feat/two", { "a.txt": w.lines([2, "two"]) });
	w.from("feat/three", { "a.txt": w.lines([2, "three"]) });
	w.open(1, "feat/one");
	w.open(2, "feat/two", { draft: true });
	w.open(3, "feat/three", { base: "next" });
	w.from("next", { "a.txt": w.lines([2, "next"]) }, "next");
	const { out, calls } = await w.run();
	assert.match(out, /collision=0 failed=0/);
	assert.doesNotMatch(out, /#3/);
	assert.deepEqual(calls, []);
});

test("somebody pushes in between: no label, and the next run looks again", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "mine"]) });
	w.open(1, "feat/one");
	w.from("main", { "a.txt": w.lines([25, "theirs"]) });
	w.answers["PUT /pulls/1/update-branch"] = [422];
	w.at(1).head.sha = "f".repeat(40);
	const { code, out } = await w.run();
	assert.equal(code, 0);
	assert.match(out, /changed in the meantime/);
	assert.deepEqual([w.said(1), w.labels(1)], [[], []]);
});

test("somebody solves the conflict or closes it while the run looks: no label and no comment", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "mine"]) });
	w.from("feat/two", { "a.txt": w.lines([2, "other"]) });
	w.open(1, "feat/one");
	w.from("feat/three", { "a.txt": w.lines([2, "third"]) });
	w.open(2, "feat/two");
	w.open(3, "feat/three");
	w.from("main", { "a.txt": w.lines([2, "theirs"]) });
	w.answers.now = { 1: { head: { sha: "f".repeat(40) } }, 3: { state: "closed" } };
	const { code, out, calls } = await w.run();
	assert.equal(code, 0, out);
	assert.match(out, /#1 \(feat\/one\): changed in the meantime/);
	assert.match(out, /conflict=1 .*waiting=2 /);
	assert.deepEqual([1, 2, 3].map(w.labels), [[], [LABEL], []]);
	assert.ok(!calls.some((c) => /\/issues\/[13]\//.test(c)));
});

test("GitHub refuses what git can merge: a warning, and never the label or a comment", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "mine"]) });
	w.open(1, "feat/one");
	w.from("main", { "a.txt": w.lines([25, "theirs"]) });
	w.answers["PUT /pulls/1/update-branch"] = [422, 422];
	for (let run = 0; run < 2; run++) {
		const { code, out } = await w.run();
		assert.equal(code, 0);
		assert.match(out, /::warning .*#1 \(feat\/one\): git can merge main into it, but GitHub refused/);
	}
	assert.deepEqual([w.said(1), w.labels(1)], [[], []]);
});

test("a failed update takes no warning away that is still true", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "one"]) });
	w.from("feat/two", { "a.txt": w.lines([2, "two"]), "b.txt": w.lines([2, "two"]) });
	w.open(1, "feat/one");
	w.open(2, "feat/two");
	await w.run();
	assert.equal(w.said(2).length, 1);
	w.from("main", { "c.txt": w.lines([2, "theirs"]) });
	w.answers["PUT /pulls/1/update-branch"] = [403];
	const { code } = await w.run();
	assert.equal(code, 1);
	assert.equal(w.said(2).length, 1);
});

test("one that conflicts with the base collides with nobody else because of it", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "one"]) });
	w.from("feat/two", { "b.txt": w.lines([2, "two"]), "c.txt": w.lines([2, "two"]) });
	w.open(1, "feat/one");
	w.open(2, "feat/two");
	w.from("main", { "a.txt": w.lines([2, "theirs"]) });
	await w.run(); // flags 1, and updates 2, which has main's line from now on
	const { out } = await w.run();
	assert.match(out, /collision=0/);
	assert.deepEqual(w.said(2), []);
	assert.deepEqual(w.labels(1), [LABEL]);
});

test("what the base has already is no collision", async () => {
	const w = await world();
	// 1 holds a commit that main got as another one (a squash merge), and 2 builds on that line.
	w.from("feat/one", { "a.txt": w.lines([2, "first"]) });
	w.commit("feat/one", { "b.txt": w.lines([9, "one"]) });
	w.from("main", { "a.txt": w.lines([2, "first"]), "c.txt": w.lines([1, "more"]) });
	w.from("feat/two", { "a.txt": w.lines([2, "second"]) });
	w.open(1, "feat/one");
	w.open(2, "feat/two");
	const { out } = await w.run({ GITHUB_EVENT_NAME: "pull_request" });
	assert.match(out, /#1 \(feat\/one\): behind main, and merges cleanly/);
	assert.match(out, /conflict=0 .* collision=0/);
});

test("the default and the production branch are never pushed to because of a pull request from them", async () => {
	const w = await world();
	w.from("production", { "a.txt": w.lines([2, "hotfix"]) });
	w.from("main", { "b.txt": w.lines([2, "next"]) });
	w.open(1, "main", { base: "production" });
	w.open(2, "production"); // the other way round, to bring the hotfix back
	const before = w.git(w.bare, "rev-parse", "main");
	assert.deepEqual((await w.run({ GITHUB_EVENT_NAME: "workflow_dispatch", PRODUCTION_BRANCH: "production" })).calls, []);
	assert.equal(w.git(w.bare, "rev-parse", "main"), before);
});

test("many ready ones: a warning is found and kept however old the two are", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "one"]) });
	w.from("feat/two", { "a.txt": w.lines([2, "two"]) });
	w.from("feat/other", { "b.txt": w.lines([2, "other"]) });
	w.open(1, "feat/one");
	w.open(2, "feat/two");
	for (let n = 10; n < 22; n++) w.open(n, "feat/other");
	assert.equal((await w.run()).calls.length, 1);
	assert.equal(w.said(2).length, 1);
	assert.deepEqual((await w.run()).calls, []);
});

test("two runs at once can say it twice, and the next one leaves one comment", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "one"]) });
	w.open(1, "feat/one");
	w.from("main", { "a.txt": w.lines([2, "theirs"]) });
	await w.run();
	w.comments.get(1).push({ id: 7, body: w.said(1)[0], user: BOT });
	assert.deepEqual((await w.run()).calls, ["DELETE /issues/comments/7"]);
	assert.equal(w.said(1).length, 1);
});

test("a branch without common history is a conflict or a clean merge like any other", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": "entirely different\n" });
	const tree = w.git(w.bare, "rev-parse", "feat/one^{tree}");
	w.git(w.bare, "update-ref", "refs/heads/orphan", w.git(w.bare, "commit-tree", tree, "-m", "orphan"));
	w.open(1, "orphan");
	const { code } = await w.run();
	assert.equal(code, 0);
	assert.deepEqual(w.said(1), [conflictComment("main", ["a.txt"])]);
});

test("one that fails does not stop the others, and the run is red", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "mine"]) });
	w.from("feat/two", { "b.txt": w.lines([2, "mine"]) });
	w.open(1, "feat/one");
	w.open(2, "feat/two");
	w.from("main", { "c.txt": w.lines([2, "theirs"]) });
	w.answers["PUT /pulls/1/update-branch"] = [403];
	const { code, out, calls } = await w.run();
	assert.equal(code, 1);
	assert.match(out, /::error title=Keep PRs current::#1 \(feat\/one\): GitHub PUT .*HTTP 403/);
	assert.ok(calls.some((c) => c.includes("/pulls/2/update-branch")));
	assert.match(out, /updated=1 .*failed=1/);
});

test("when git cannot try the merge, that is an error and never a clean merge", async () => {
	const w = await world();
	const git = gitOf({ url: `file://${w.bare}`, token: "", dir: w.bare });
	assert.throws(() => git.conflicts("main", "no-such-commit"), /git merge-tree: .*not something we can merge/);
	assert.equal(git.conflicts("main", "main").conflict, false);
});

test("an older git: GitHub alone updates the ready ones, as in earlier releases", async () => {
	const w = await world();
	const bin = mkdtempSync(join(tmpdir(), "keep-old-git-"));
	temporary.push(bin);
	writeFileSync(join(bin, "git"), '#!/bin/sh\n[ "$3" = version ] && echo "git version 2.34.1" && exit 0\necho "nothing else may run: $*" >&2\nexit 129\n');
	chmodSync(join(bin, "git"), 0o755);
	w.from("feat/clean", { "b.txt": w.lines([2, "mine"]) });
	w.from("feat/conflict", { "a.txt": w.lines([2, "mine"]) });
	w.from("feat/draft", { "b.txt": w.lines([9, "mine"]) });
	w.open(1, "feat/clean");
	w.open(2, "feat/conflict");
	w.open(3, "feat/draft", { draft: true });
	w.from("main", { "a.txt": w.lines([2, "theirs"]) });
	const old = { PATH: `${bin}:${process.env.PATH}` };
	const { code, out } = await w.run(old);
	assert.equal(code, 0, out);
	assert.match(out, /::notice .*older than 2\.38/);
	assert.match(out, /updated=1 conflict=1 /);
	assert.deepEqual([w.said(1), w.said(2), w.said(3)], [[], [conflictComment("main", [])], []]);
	assert.deepEqual([w.labels(2), w.labels(3)], [[LABEL], []]);
	// The second time the first one is up to date, and the other one was told already.
	const again = await w.run(old);
	assert.equal(again.code, 0);
	assert.deepEqual(again.calls.filter((c) => !c.startsWith("PUT ")), []);
	assert.deepEqual((await w.run({ ...old, GITHUB_EVENT_NAME: "pull_request", READY: "" })).calls, []);
	assert.deepEqual((await w.run({ ...old, GITHUB_EVENT_NAME: "pull_request", READY: "1" })).calls.map((c) => c.split(" ")[1]), ["/pulls/1/update-branch"]);
	// GitHub works out in the background whether the two conflict. It is asked again, and until it knows nothing changes.
	w.answers.mergeable = [null, null, null]; // the first answer only says that nobody pushed
	const patient = await w.run(old);
	assert.deepEqual(patient.calls.filter((c) => !c.startsWith("PUT ")), []);
	assert.match(patient.out, /#1 .*up to date/);
	w.at(1).state = "closed";
	w.answers.mergeable = [null, null, null, null];
	const unknown = await w.run(old);
	assert.match(unknown.out, /#2 .*has not worked out yet/);
	assert.deepEqual([w.said(2).length, w.labels(2)], [1, [LABEL]]);
});

test("when one could not be looked at, what an earlier run said about any of them stays", async () => {
	const pull = (number) => ({ number, draft: false, labels: [], user: { login: "someone" }, head: { ref: `feat/${number}`, sha: "s", repo: { full_name: "o/r", default_branch: "main" } }, base: { ref: "main", repo: { full_name: "o/r", default_branch: "main" } } });
	const writes = [];
	const gh = {
		list: async (path) => (path.includes("/comments") ? [{ id: 5, body: `Merge #1 before this pull request\n${COLLISION}` }] : [pull(1), pull(2)]),
		request: async (method, path) => void writes.push(`${method} ${path}`),
	};
	const look = ({ number }) => {
		if (number === 2) throw new Error("could not fetch a file");
		return { head: "s", behind: false, conflict: false, files: [], merged: "s" };
	};
	const done = await keepCurrent({ gh, git: { able: () => true, fetch() {}, look }, repo: "o/r", prefixes: "*", log() {} });
	assert.equal(done.failed, 1);
	assert.deepEqual(writes, []);
});

test("a server error is tried again", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "mine"]) });
	w.open(1, "feat/one");
	w.from("main", { "a.txt": w.lines([25, "theirs"]) });
	w.answers["PUT /pulls/1/update-branch"] = [500];
	const { code, calls } = await w.run();
	assert.equal(code, 0);
	assert.equal(calls.length, 2);
});

test("without a token nothing is asked, and the run says why", async () => {
	const w = await world();
	const { code, out, calls } = await w.run({ GH_TOKEN: "" });
	assert.equal(code, 0);
	assert.match(out, /::notice .*would start no CI/);
	assert.deepEqual(calls, []);
});
