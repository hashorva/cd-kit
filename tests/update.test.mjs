import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const workflow = readFileSync(join(root, ".github/workflows/update.yml"), "utf8");
/** The block after `key: |` in the step with this name. */
function block(step, key) {
  const from = workflow.indexOf(`- name: ${step}\n`);
  assert.ok(from > 0, step);
  const lines = workflow.slice(from).split(`${key}: |\n`)[1].split("\n");
  const indent = lines[0].match(/^ */)[0].length;
  const end = lines.findIndex((l) => l.trim() && l.match(/^ */)[0].length < indent);
  return lines.slice(0, end < 0 ? undefined : end).map((l) => l.slice(indent)).join("\n");
}
/** The one-line `key: value` of the step with this name. */
const line = (step, key) => workflow.slice(workflow.indexOf(`- name: ${step}\n`)).match(new RegExp(`^        ${key}: (.*)$`, "m"))[1];
const script = (step) => new (async () => {}).constructor("github", "context", "core", block(step, "script"));
const openPullRequest = script("Open or update the pull request");
const turnOnAutoMerge = script("Turn on auto-merge");
const closeOutdated = script("Close an outdated pull request");

const GATE = { type: "required_status_checks", parameters: { required_status_checks: [{ context: "gate" }] } };
const methods = (...allowed_merge_methods) => ({ type: "pull_request", parameters: { allowed_merge_methods } });

/** Runs the pull request step, and the auto-merge step when it is on, against a fake GitHub. */
async function run({ autoMerge = "true", rules = [GATE], settings = {}, open = null, refuse = 0 } = {}) {
  const calls = [];
  const said = { notice: [], warning: [] };
  const pr = { number: 7, node_id: "PR_7", auto_merge: null, base: { ref: "main" } };
  const github = {
    rest: {
      repos: { get: async () => ({ data: { default_branch: "main", allow_squash_merge: true, allow_merge_commit: true, allow_rebase_merge: true, ...settings } }) },
      pulls: {
        list: async ({ head }) => (assert.equal(head, "acme:cd-kit/update"), { data: open ? [{ ...pr, ...open }] : [] }),
        get: async ({ pull_number }) => (assert.equal(pull_number, 7), { data: { ...pr, ...open } }),
        create: async (args) => (calls.push(["create", args]), { data: pr }),
        update: async (args) => void calls.push(["update", args]),
      },
    },
    paginate: async (route, { branch }) => (assert.match(route, /rules\/branches/), assert.equal(branch, "main"), rules),
    graphql: async (query, variables) => {
      // As @octokit/graphql does: it refuses the first three names and sends none of the others as variables.
      for (const name of ["method", "query", "url", "baseUrl", "headers", "mediaType", "operationName", "request"]) {
        if (name in variables) throw new Error(`[@octokit/graphql] "${name}" cannot be used as variable name`);
      }
      const declared = [...query.split("{")[0].matchAll(/\$(\w+):/g)].map(([, name]) => name);
      assert.deepEqual(Object.keys(variables).sort(), declared.sort());
      for (const name of declared) assert.match(query.slice(query.indexOf("{")), new RegExp(`: \\$${name}\\b`));
      calls.push(["auto-merge", variables]);
      assert.match(query, /enablePullRequestAutoMerge\(/);
      assert.match(query, /expectedHeadOid: \$head/);
      if (refuse-- > 0) throw new Error("Auto merge is not allowed for this repository");
    },
  };
  const outputs = {};
  const core = { notice: (m) => said.notice.push(m), warning: (m) => said.warning.push(m), setOutput: (name, value) => (outputs[name] = value) };
  const context = { repo: { owner: "acme", repo: "site" }, payload: {} };
  Object.assign(process.env, { VERSION: "v0, commit 1234567", HEAD: "abc123", AUTO_MERGE: autoMerge, RETRY_MS: "0" });
  await openPullRequest(github, context, core);
  if (autoMerge === "true") {
    process.env.NUMBER = String(outputs.number);
    await turnOnAutoMerge(github, context, core);
  }
  return { calls, said, did: calls.map(([name]) => name), merge: calls.find(([name]) => name === "auto-merge")?.[1] };
}

test("each step runs when it should", () => {
  assert.equal(line("Close an outdated pull request", "if"), "steps.commit.outputs.changed == 'false'");
  assert.equal(line("Open or update the pull request", "if"), "steps.commit.outputs.changed == 'true'");
  assert.equal(line("Turn on auto-merge", "if"), "steps.commit.outputs.changed == 'true' && vars.CD_UPDATE_AUTO_MERGE == 'true'");
});

test("files that are current close the pull request that is still open, and only the update's", async () => {
  for (const [open, expected] of [[[{ number: 7 }], ["closed 7", "comment 7"]], [[], []]]) {
    const did = [];
    const github = { rest: {
      pulls: {
        list: async ({ head, state }) => (assert.equal(head, "acme:cd-kit/update"), assert.equal(state, "open"), { data: open }),
        update: async ({ pull_number, state }) => void did.push(`${state} ${pull_number}`),
      },
      issues: { createComment: async ({ issue_number, body }) => (assert.match(body, /outdated/), void did.push(`comment ${issue_number}`)) },
    } };
    await closeOutdated(github, { repo: { owner: "acme", repo: "site" } }, { notice: () => {} });
    assert.deepEqual(did, expected);
  }
});

for (const autoMerge of ["", "false", "TRUE", "yes"]) {
  test(`CD_UPDATE_AUTO_MERGE=${autoMerge || "(unset)"}: a person merges, as before`, async () => {
    const { did, calls, said } = await run({ autoMerge });
    assert.deepEqual(did, ["create"]);
    assert.equal(calls[0][1].base, "main");
    assert.match(calls[0][1].body, /re-rendered from cd-kit v0, commit 1234567\./);
    assert.match(calls[0][1].body, /Review the diff and the checks, then merge/);
    assert.deepEqual(said.warning, []);
  });
}

test("true: turns on auto-merge for exactly the commit it pushed", async () => {
  const { did, calls, merge, said } = await run();
  assert.deepEqual(did, ["create", "auto-merge"]);
  assert.match(calls[0][1].body, /merges itself once `gate` passes/);
  assert.deepEqual(merge, { id: "PR_7", mergeMethod: "SQUASH", head: "abc123" });
  assert.match(said.notice.at(-1), /#7 merges itself \(squash\) once gate passes/);
});

test("an open pull request is updated, and gets auto-merge if it has none", async () => {
  assert.deepEqual((await run({ open: {} })).did, ["update", "auto-merge"]);
  assert.deepEqual((await run({ open: { auto_merge: { merge_method: "squash" } } })).did, ["update"]);
  assert.deepEqual((await run({ open: {}, autoMerge: "" })).did, ["update"]);
});

for (const [what, rules] of [
  ["no ruleset", []],
  ["another required check", [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "lint" }] } }]],
  ["only a pull request rule", [methods("squash")]],
]) {
  test(`never without a required gate: ${what}`, async () => {
    const { did, said } = await run({ rules });
    assert.deepEqual(did, ["create"]);
    assert.match(said.warning[0], /no ruleset requires gate on main/);
  });
}

for (const [what, options, expected] of [
  ["only merge commits, by settings", { settings: { allow_squash_merge: false, allow_rebase_merge: false } }, "MERGE"],
  ["only merge commits, by rule", { rules: [GATE, methods("merge")] }, "MERGE"],
  ["linear history", { rules: [GATE, { type: "required_linear_history" }], settings: { allow_squash_merge: false } }, "REBASE"],
  ["two rules", { rules: [GATE, methods("merge", "rebase"), methods("squash", "rebase")] }, "REBASE"],
]) {
  test(`picks a merge method the repository allows: ${what}`, async () => assert.equal((await run(options)).merge.mergeMethod, expected));
}

test("no merge method left: says so, and leaves the pull request", async () => {
  const { did, said } = await run({ rules: [GATE, methods("merge")], settings: { allow_merge_commit: false } });
  assert.deepEqual(did, ["create"]);
  assert.match(said.warning[0], /leave no merge method/);
});

test("a refusal is retried, then is a warning, not a failure", async () => {
  assert.deepEqual((await run({ refuse: 2 })).said.warning, []);
  const refused = await run({ refuse: 9 });
  assert.equal(refused.did.filter((d) => d === "auto-merge").length, 3);
  assert.match(refused.said.warning[0], /#7 does not merge itself: Auto merge is not allowed for this repository\. Merge it by hand/);
});

test("renders this version's own files, keeps the pin, and pushes them", () => {
  const dir = mkdtempSync(join(tmpdir(), "update-"));
  const work = join(dir, "work");
  const cd = join(work, ".github/workflows/cd.yml");
  const at = (cwd) => (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const git = at(work);
  const kit = at(join(work, ".cd-kit"));
  mkdirSync(join(work, ".github/workflows"), { recursive: true });
  mkdirSync(join(dir, "bin"));
  // The only thing it may fetch is the App's user ID: the files come from the checkout.
  writeFileSync(join(dir, "bin/curl"), '#!/bin/sh\ncase "$*" in *api.github.com/users*) echo \'{"id": 1}\' ;; *) echo "fetched $*" >&2; exit 1 ;; esac\n');
  chmodSync(join(dir, "bin/curl"), 0o755);
  execFileSync("git", ["init", "-q", "--bare", join(dir, "origin")]);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", join(dir, "origin"));
  // As checked out by the step before.
  for (const name of ["install.sh", "templates", "app"]) cpSync(join(root, name), join(work, ".cd-kit", name), { recursive: true });
  kit("init", "-q");
  kit("add", ".");
  kit("commit", "-qm", "this version");
  const sh = (command, output = "/dev/null") => {
    const result = spawnSync("bash", ["-c", command], { cwd: work, encoding: "utf8", env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, APP_SLUG: "app", GITHUB_OUTPUT: output } });
    assert.equal(result.status, 0, result.stderr);
  };
  const step = () => {
    const output = join(dir, "output");
    writeFileSync(output, "");
    sh(line("Render the cd-kit files", "run"));
    sh(block("Commit the change", "run"), output);
    return Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((l) => l.split("=")));
  };
  // Installed at the trial repository's pin, then current.
  writeFileSync(cd, "# Installed by cd-kit (https://github.com/hashorva/cd-kit) at v0-next.\non:\n  push:\n    branches: [main]\n");
  sh(line("Render the cd-kit files", "run"));
  git("add", ".github");
  git("commit", "-qm", "x");
  assert.deepEqual(step(), { changed: "false" });
  // Current files with one line more: an earlier version's.
  writeFileSync(cd, `${readFileSync(cd, "utf8")}# earlier\n`);
  git("commit", "-qam", "earlier");
  const output = step();
  assert.deepEqual(output, { head: git("ls-remote", "origin", "refs/heads/cd-kit/update").split("\t")[0], version: `v0-next, commit ${kit("rev-parse", "--short", "HEAD")}`, changed: "true" });
  assert.equal(git("log", "-1", "--format=%s"), "ci: update cd-kit files (v0-next)");
  assert.deepEqual(git("show", "--name-only", "--format=").split("\n"), [".github/workflows/cd.yml"], "nothing else is committed");
  assert.match(readFileSync(cd, "utf8"), /workflows\/ci\.yml@v0-next/);

  // With the flags: their code and their guide, and nothing that is not cd-kit's.
  const put = (path, text) => writeFileSync(join(work, path), text);
  const changed = () => git("show", "--name-only", "--format=").split("\n");
  /** One more run, on a main that has the last update and `files`. */
  const again = (...files) => {
    git("add", ...files);
    git("commit", "-qm", "more");
    git("switch", "-qC", "main");
    git("branch", "-qD", "cd-kit/update");
    return step().changed;
  };
  put(".github/workflows/cd-flags.yml", "# Installed by cd-kit (https://github.com/hashorva/cd-kit) at v0-next.\n");
  put("CLAUDE.md", "rules\n");
  put("notes.txt", "not cd-kit's\n");
  assert.equal(again(".github", "CLAUDE.md"), "true");
  assert.deepEqual(changed(), [".agents/skills/cd-kit-flags/SKILL.md", ".claude/skills/cd-kit-flags", ".github/workflows/cd-flags.yml", "cd-kit/features.ts"]);
  // A repository that ignores two of these places still gets the rest.
  git("rm", "-rq", "--cached", ".agents", ".claude");
  put(".gitignore", ".agents\n.claude\n");
  put("cd-kit/features.ts", "old\n");
  assert.equal(again(".gitignore", "cd-kit"), "true");
  assert.deepEqual(changed(), ["cd-kit/features.ts"]);
  put("rules.txt", "x\n");
  assert.equal((git("add", "rules.txt"), git("commit", "-qm", "x"), step().changed), "false");
});
