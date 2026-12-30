import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { COLLISION, CONFLICT, collisionComment, conflictComment, gitOf, LABEL, order, select, wanted } from "./keep-prs-current.mjs";

const SCRIPT = fileURLToPath(new URL("./keep-prs-current.mjs", import.meta.url));
/** Without the git settings of the machine that runs the tests. */
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_COUNT: "0", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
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
		for (const [name, text] of Object.entries(files)) writeFileSync(join(work, name), text);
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
	const open = (number, head, { draft = false, base = "main", labels = [], repo = "o/r", user = "someone" } = {}) => {
		git(bare, "update-ref", `refs/pull/${number}/head`, `refs/heads/${head}`);
		pulls.push({ number, state: "open", draft, user: { login: user }, labels: labels.map((name) => ({ name })), head: { ref: head, sha: sha(number), repo: repo && { full_name: repo } }, base: { ref: base, repo: { full_name: "o/r" } } });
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
		if (key === "GET /pulls") return say(200, pulls.filter((p) => p.state === "open"));
		if (key === `GET /pulls/${n}`) return say(200, at(n));
		if (key === `GET /issues/${n}/comments`) return say(200, comments.get(n));
		if (key === `POST /issues/${n}/comments`) {
			comments.get(n).push({ id: ++ids, body: body.body });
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
			if (body.expected_head_sha !== sha(n)) return say(422, {});
			const [base, head] = [git(bare, "rev-parse", at(n).base.ref), sha(n)];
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
				env: { ...ENV, GH_TOKEN: "x", GITHUB_REPOSITORY: "o/r", GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_SERVER_URL: `file://${top}`, RUNNER_TEMP: top, PREFIXES: "*", PULL_REQUEST: "", ...env },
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
	return { at, answers, bare, commit, comments, from, git, labels, lines, open, pulls, run, said, sha };
}

test("a branch name is wanted by its start, and * is every branch", () => {
	assert.ok(wanted("claude/x", " cursor/ , claude/ ,"));
	assert.ok(!wanted("feat/x", "cursor/,claude/"));
	assert.ok(wanted("feat/x", "*"));
	assert.ok(!wanted("feat/x", ""));
	assert.ok(!wanted("feat/x", " , "));
});

test("forks, Dependabot and cd-kit's own update branch are left alone", () => {
	const pull = (number, ref, more = {}) => ({ number, draft: false, labels: [], user: { login: "someone" }, head: { ref, sha: "s", repo: { full_name: "o/r" } }, base: { ref: "main", repo: { full_name: "o/r" } }, ...more });
	const pulls = [
		pull(1, "feat/a"),
		pull(2, "feat/b", { head: { ref: "feat/b", sha: "s", repo: { full_name: "other/r" } } }),
		pull(3, "feat/c", { head: { ref: "feat/c", sha: "s", repo: null } }),
		pull(4, "dependabot/npm/x", { user: { login: "dependabot[bot]" } }),
		pull(5, "cd-kit/update"),
	];
	assert.deepEqual(select(pulls, "*").map((p) => p.number), [1]);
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
	// The owner merges, and the next look takes the label away.
	w.from("feat/one", { "a.txt": w.lines([2, "both"]) }, "main");
	w.git(w.bare, "update-ref", "refs/pull/1/head", "feat/one");
	assert.deepEqual((await w.run({ PULL_REQUEST: "1" })).calls, [`DELETE /issues/1/labels/${LABEL}`]);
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

test("a draft that merges cleanly is not touched, and an event of a pull request pushes nothing", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "mine"]) });
	w.from("feat/two", { "b.txt": w.lines([2, "mine"]) });
	w.open(1, "feat/one", { draft: true });
	w.open(2, "feat/two");
	w.from("main", { "c.txt": w.lines([2, "theirs"]) });
	const { out, calls } = await w.run({ PULL_REQUEST: "2" });
	assert.deepEqual(calls, []);
	assert.match(out, /#2 \(feat\/two\): merges cleanly\. Updated after the next push to main/);
	assert.doesNotMatch(out, /#1 /);
	assert.deepEqual((await w.run()).calls.map((c) => c.split(" ")[1]), ["/pulls/2/update-branch"]);
});

test("two ready pull requests that conflict with each other: the bigger one is told, before any merge", async () => {
	const w = await world();
	w.from("feat/small", { "a.txt": w.lines([2, "small"]) });
	w.from("feat/big", { "a.txt": w.lines([2, "big"]), "b.txt": w.lines([3, "big"]), "c.txt": w.lines([3, "big"]) });
	w.from("feat/near", { "a.txt": w.lines([25, "near"]) }); // the same file, and no conflict
	w.open(5, "feat/small");
	w.open(4, "feat/big");
	w.open(6, "feat/near");
	const { calls } = await w.run({ PULL_REQUEST: "5" });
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
	w.comments.get(2).push({ id: 1, body: "Something else" }, { id: 2, body: `old\n${COLLISION}` }, { id: 3, body: `older\n${COLLISION}\n` });
	const { calls } = await w.run();
	assert.deepEqual(calls.map((c) => c.split(" ").slice(0, 2).join(" ")), ["PATCH /issues/comments/2", "DELETE /issues/comments/3"]);
	assert.equal(w.said(2).length, 2);
});

test("a draft is no collision, and neither are two different base branches", async () => {
	const w = await world();
	w.from("next", { "z.txt": "z" });
	w.from("feat/one", { "a.txt": w.lines([2, "one"]) });
	w.from("feat/two", { "a.txt": w.lines([2, "two"]) });
	w.from("feat/three", { "a.txt": w.lines([2, "three"]) });
	w.open(1, "feat/one");
	w.open(2, "feat/two", { draft: true });
	w.open(3, "feat/three", { base: "next" });
	const { out } = await w.run();
	assert.match(out, /collision=0 failed=0/);
	assert.deepEqual([1, 2, 3].flatMap(w.said), []);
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

test("GitHub refuses what git can merge: it counts as a conflict, without files", async () => {
	const w = await world();
	w.from("feat/one", { "a.txt": w.lines([2, "mine"]) });
	w.open(1, "feat/one");
	w.from("main", { "a.txt": w.lines([25, "theirs"]) });
	w.answers["PUT /pulls/1/update-branch"] = [422];
	await w.run();
	assert.deepEqual(w.said(1), [conflictComment("main", [])]);
	assert.deepEqual(w.labels(1), [LABEL]);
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
	assert.throws(() => git.conflicts("main", "no-such-commit"), /needs git 2\.38/);
	// A git that is too old knows no --write-tree, and says so with another exit code.
	w.from("feat/one", { "a.txt": w.lines([2, "mine"]) });
	w.open(1, "feat/one");
	w.from("main", { "a.txt": w.lines([2, "theirs"]) });
	const bin = mkdtempSync(join(tmpdir(), "keep-old-git-"));
	temporary.push(bin);
	const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
	writeFileSync(join(bin, "git"), `#!/bin/sh\ncase "$*" in *merge-tree*) echo "usage: git merge-tree <base> <branch1> <branch2>" >&2; exit 129;; esac\nexec ${real} "$@"\n`);
	chmodSync(join(bin, "git"), 0o755);
	const { code, out, calls } = await w.run({ PATH: `${bin}:${process.env.PATH}` });
	assert.equal(code, 1);
	assert.match(out, /#1 \(feat\/one\): git merge-tree \(needs git 2\.38 or newer\): usage/);
	assert.deepEqual(calls, []);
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
