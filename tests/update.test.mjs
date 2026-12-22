import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const workflow = readFileSync(fileURLToPath(new URL("../.github/workflows/update.yml", import.meta.url)), "utf8");
/** The block after `key: |` in the step with this name. */
function block(step, key) {
  const from = workflow.indexOf(`- name: ${step}\n`);
  assert.ok(from > 0, step);
  const lines = workflow.slice(from).split(`${key}: |\n`)[1].split("\n");
  const indent = lines[0].match(/^ */)[0].length;
  const end = lines.findIndex((l) => l.trim() && l.match(/^ */)[0].length < indent);
  return lines.slice(0, end < 0 ? undefined : end).map((l) => l.slice(indent)).join("\n");
}
const openPullRequest = new (async () => {}).constructor("github", "context", "core", block("Open or update the pull request", "script"));

const GATE = { type: "required_status_checks", parameters: { required_status_checks: [{ context: "gate" }] } };
const methods = (...allowed_merge_methods) => ({ type: "pull_request", parameters: { allowed_merge_methods } });

/** Runs the pull request step against a fake GitHub. */
async function run({ autoMerge = "true", rules = [GATE], settings = {}, open = null, refuse = 0 } = {}) {
  const calls = [];
  const said = { notice: [], warning: [] };
  const pr = { number: 7, node_id: "PR_7", auto_merge: null, base: { ref: "main" } };
  const github = {
    rest: {
      repos: { get: async () => ({ data: { default_branch: "main", allow_squash_merge: true, allow_merge_commit: true, allow_rebase_merge: true, ...settings } }) },
      pulls: {
        list: async ({ head }) => (assert.equal(head, "acme:cd-kit/update"), { data: open ? [{ ...pr, ...open }] : [] }),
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
  const core = { notice: (m) => said.notice.push(m), warning: (m) => said.warning.push(m) };
  Object.assign(process.env, { REF: "v0", HEAD: "abc123", AUTO_MERGE: autoMerge, RETRY_MS: "0" });
  await openPullRequest(github, { repo: { owner: "acme", repo: "site" }, payload: {} }, core);
  return { calls, said, did: calls.map(([name]) => name), merge: calls.find(([name]) => name === "auto-merge")?.[1] };
}

for (const autoMerge of ["", "false", "TRUE", "yes"]) {
  test(`CD_UPDATE_AUTO_MERGE=${autoMerge || "(unset)"}: a person merges, as before`, async () => {
    const { did, calls, said } = await run({ autoMerge });
    assert.deepEqual(did, ["create"]);
    assert.equal(calls[0][1].base, "main");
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

test("the commit step pushes the change and passes on its commit", () => {
  const dir = mkdtempSync(join(tmpdir(), "update-"));
  const git = (...args) => execFileSync("git", args, { cwd: join(dir, "work"), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  mkdirSync(join(dir, "work/.github/workflows"), { recursive: true });
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin/curl"), '#!/bin/sh\necho \'{"id": 1}\'\n');
  chmodSync(join(dir, "bin/curl"), 0o755);
  execFileSync("git", ["init", "-q", "--bare", join(dir, "origin")]);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", join(dir, "origin"));
  writeFileSync(join(dir, "work/.github/workflows/cd.yml"), "old\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "x");
  const step = () => {
    const output = join(dir, "output");
    writeFileSync(output, "");
    const result = spawnSync("bash", ["-c", block("Commit the change", "run")], { cwd: join(dir, "work"), encoding: "utf8", env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, REF: "v0", APP_SLUG: "app", GITHUB_OUTPUT: output } });
    assert.equal(result.status, 0, result.stderr);
    return Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((l) => l.split("=")));
  };
  assert.deepEqual(step(), { changed: "false" });
  writeFileSync(join(dir, "work/.github/workflows/cd.yml"), "new\n");
  const output = step();
  assert.ok(existsSync(join(dir, "origin")));
  assert.deepEqual(output, { head: git("ls-remote", "origin", "refs/heads/cd-kit/update").split("\t")[0], changed: "true" });
});
