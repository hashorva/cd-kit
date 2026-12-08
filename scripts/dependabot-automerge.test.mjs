import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decide, majorGroupsFromCsv } from "./dependabot-automerge.mjs";

const script = new URL("./dependabot-automerge.mjs", import.meta.url).pathname;
const BOT = "dependabot[bot]";
const PATCH = "version-update:semver-patch";
const MINOR = "version-update:semver-minor";
const MAJOR = "version-update:semver-major";
const pr = (overrides) => ({
  author: BOT,
  base: "main",
  group: "react",
  updateType: PATCH,
  baseBranch: "main",
  majorOkGroups: new Set(["test", "lint"]),
  ...overrides,
});

test("patch and minor updates into main auto-merge, in any group or none", () => {
  for (const group of ["react", "cloudflare", "astro", "lint", undefined]) {
    for (const updateType of [PATCH, MINOR]) {
      assert.equal(
        decide(pr({ group, updateType })).merge,
        true,
        `${group} ${updateType}`,
      );
    }
  }
});

test("a runtime major waits for a human", () => {
  for (const group of ["cloudflare", "react", "astro", undefined]) {
    const d = decide(pr({ group, updateType: MAJOR }));
    assert.equal(d.merge, false, String(group));
    assert.match(d.reason, /needs a human review/);
  }
});

test("a dev-tooling major auto-merges when the group is allowed", () => {
  for (const group of ["test", "lint"]) {
    assert.equal(decide(pr({ group, updateType: MAJOR })).merge, true, group);
  }
  assert.equal(
    decide(pr({ group: "lint-types", updateType: MAJOR })).merge,
    false,
  );
});

test("custom base branch and major-ok-groups via decide()", () => {
  const d = decide({
    author: BOT,
    base: "develop",
    group: "lint",
    updateType: MAJOR,
    baseBranch: "develop",
    majorOkGroups: new Set(["lint"]),
  });
  assert.equal(d.merge, true);
});

test("a PR that does not target the configured base is refused, even a patch", () => {
  for (const base of ["release", "", undefined]) {
    const d = decide(pr({ base }));
    assert.equal(d.merge, false, String(base));
    assert.match(d.reason, /not main/);
  }
});

test("a non-Dependabot PR is refused, whatever it claims", () => {
  for (const author of ["hashorva", "dependabot", undefined]) {
    const d = decide(pr({ author }));
    assert.equal(d.merge, false);
    assert.match(d.reason, /not dependabot\[bot\]/);
  }
});

test("an unknown or missing update type is refused", () => {
  for (const updateType of [
    "",
    undefined,
    "version-update:semver-prerelease",
  ]) {
    assert.equal(decide(pr({ updateType })).merge, false, String(updateType));
  }
});

test("majorGroupsFromCsv trims and skips empties", () => {
  assert.deepEqual(
    [...majorGroupsFromCsv(" test ,,lint, ")].sort(),
    ["lint", "test"],
  );
  assert.equal(majorGroupsFromCsv("").size, 0);
});

test("CLI writes merge=… from the environment", () => {
  const dir = mkdtempSync(join(tmpdir(), "automerge-"));
  const out = join(dir, "out");
  const run = (env) => {
    writeFileSync(out, "");
    const r = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: out,
        GITHUB_STEP_SUMMARY: "",
        MAJOR_OK_GROUPS: "test,lint",
        BASE_BRANCH: "main",
        ...env,
      },
    });
    assert.equal(r.status, 0, r.stderr);
    return readFileSync(out, "utf8");
  };
  const base = { AUTHOR: BOT, BASE: "main", GROUP: "react" };
  assert.equal(run({ ...base, UPDATE_TYPE: MINOR }), "merge=true\n");
  assert.equal(run({ ...base, UPDATE_TYPE: MAJOR }), "merge=false\n");
  assert.equal(
    run({ ...base, GROUP: "lint", UPDATE_TYPE: MAJOR }),
    "merge=true\n",
  );
  assert.equal(
    run({ ...base, BASE: "release", UPDATE_TYPE: PATCH }),
    "merge=false\n",
  );
  assert.equal(run({ AUTHOR: BOT, BASE: "main" }), "merge=false\n");
});