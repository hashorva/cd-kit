#!/usr/bin/env bash
# Policy tests extract the inline Policy gate script from the reusable workflow.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
wf="$root/.github/workflows/dependabot-auto-merge.yml"
tpl="$root/templates/dependabot-auto-merge.yml"
work=$(mktemp -d)
fails=0

pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }
check() { local n=$1; shift; if "$@"; then pass "$n"; else fail "$n"; fi; }
not() { ! "$@"; }

python3 -I - "$wf" "$work/policy.sh" <<'PY'
import sys, yaml
doc = yaml.safe_load(open(sys.argv[1]))
run = doc["jobs"]["auto-merge"]["steps"][0]["run"]
open(sys.argv[2], "w").write(run)
PY

# run_policy env… → sets $OUT to path of GITHUB_OUTPUT file, prints policy stdout
run_policy() {
  OUT="$work/out-$$"
  : >"$OUT"
  AUTHOR=${AUTHOR-} BASE=${BASE-} GROUP=${GROUP-} UPDATE_TYPE=${UPDATE_TYPE-} \
    BASE_BRANCH=${BASE_BRANCH-main} MAJOR_OK_GROUPS=${MAJOR_OK_GROUPS-} \
    GITHUB_OUTPUT="$OUT" GITHUB_STEP_SUMMARY="" \
    bash "$work/policy.sh"
}

merge_of() { grep -E '^merge=' "$1" | tail -1 | cut -d= -f2; }

BOT='dependabot[bot]'

AUTHOR=$BOT BASE=main GROUP=react UPDATE_TYPE=version-update:semver-minor run_policy >/dev/null
check "patch/minor auto-merge" test "$(merge_of "$OUT")" = true

AUTHOR=$BOT BASE=main GROUP=cloudflare UPDATE_TYPE=version-update:semver-major \
  MAJOR_OK_GROUPS=test,lint run_policy >/dev/null
check "runtime major refused" test "$(merge_of "$OUT")" = false

AUTHOR=$BOT BASE=main GROUP=lint UPDATE_TYPE=version-update:semver-major \
  MAJOR_OK_GROUPS=test,lint run_policy >/dev/null
check "dev-tooling major allowed" test "$(merge_of "$OUT")" = true

AUTHOR=$BOT BASE=release GROUP=react UPDATE_TYPE=version-update:semver-patch run_policy >/dev/null
check "wrong base refused" test "$(merge_of "$OUT")" = false

AUTHOR=hashorva BASE=main GROUP=react UPDATE_TYPE=version-update:semver-patch run_policy >/dev/null
check "non-Dependabot refused" test "$(merge_of "$OUT")" = false

AUTHOR=$BOT BASE=main GROUP=react UPDATE_TYPE=version-update:semver-prerelease run_policy >/dev/null
check "unknown update type refused" test "$(merge_of "$OUT")" = false

check "reusable workflow is workflow_call" grep -q '^on:$' "$wf" && grep -A1 '^on:$' "$wf" | grep -q workflow_call
check "job-level Dependabot if" grep -q 'inputs.author == .dependabot\[bot\].' "$wf"
check "per-PR concurrency uses pr-number input" grep -qF 'inputs.pr-number }}' "$wf"
check "policy inline (no checkout)" not grep -q 'actions/checkout@' "$wf"
check "no setup-node" not grep -q 'setup-node@' "$wf"
check "merge method MERGE via graphql" grep -q 'mergeMethod: "MERGE"' "$wf"
check "tolerates already enabled auto-merge" grep -q 'already.*auto merge' "$wf"
check "recovers unstable status when required checks pass" grep -q 'unstable status' "$wf"
check "direct merge fallback uses merge method" grep -q 'merge_method: "merge"' "$wf"
check "direct merge pins checked head sha" grep -q 'sha: headSha' "$wf"
check "direct merge handles head branch modified" grep -q 'head branch was modified' "$wf"

python3 -I - "$wf" "$work/enable.mjs" <<'PY'
import re, sys, yaml
doc = yaml.safe_load(open(sys.argv[1]))
script = doc["jobs"]["auto-merge"]["steps"][1]["with"]["script"]
script = re.sub(
    r"const pullRequestId = \$\{\{.*?\}\};",
    'const pullRequestId = "PR_id";',
    script,
    count=1,
)
script = re.sub(
    r"const prNumber = Number\(\$\{\{.*?\}\}\);",
    "const prNumber = 42;",
    script,
    count=1,
)
script = re.sub(
    r"const owner = context\.repo\.owner;",
    'const owner = "o";',
    script,
    count=1,
)
script = re.sub(
    r"const repo = context\.repo\.repo;",
    'const repo = "r";',
    script,
    count=1,
)
open(sys.argv[2], "w").write(script)
PY

cat > "$work/run-enable-tests.mjs" <<'TESTS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const extracted = readFileSync(join(dir, "enable.mjs"), "utf8");
let api;
globalThis.__cdKitExtractDependabotAutoMerge = (exports) => {
  api = exports;
};
// eslint-disable-next-line no-new-func
new Function(extracted)();
if (!api) {
  throw new Error("exports not registered");
}

const {
  isUnstableStatus,
  requiredCheckNodes,
  requiredCheckPasses,
  mergePullRequestDirectly,
  enableDependabotAutoMerge,
} = api;

const PR = { owner: "o", repo: "r", number: 42 };
const HEAD_SHA = "abc123deadbeef4567890123456789012345678";
const labels = (...names) => ({ listLabelsOnIssue: async () => ({ data: names.map((name) => ({ name })) }) });

test("unstable GraphQL error is recognised from mocked message", () => {
  const err = new Error("GraphqlResponseError: Pull request is in unstable status");
  assert.equal(
    isUnstableStatus([err.message]),
    true,
  );
});

test("required rollup helpers ignore optional failures", () => {
  const rollup = {
    contexts: {
      nodes: [
        {
          __typename: "CheckRun",
          isRequired: true,
          status: "COMPLETED",
          conclusion: "SUCCESS",
        },
        {
          __typename: "CheckRun",
          isRequired: false,
          status: "COMPLETED",
          conclusion: "FAILURE",
        },
      ],
    },
  };
  assert.equal(requiredCheckNodes(rollup).length, 1);
  assert.equal(requiredCheckPasses(requiredCheckNodes(rollup)[0]), true);
});

test("unstable enable falls back to direct merge when required checks are green", async () => {
  const logs = [];
  const core = {
    info: (m) => logs.push(["info", m]),
    warning: (m) => logs.push(["warning", m]),
    error: (m) => logs.push(["error", m]),
  };
  const graphqlCalls = [];
  const mergeCalls = [];
  const github = {
    graphql: async (query, vars) => {
      graphqlCalls.push({ query, vars });
      if (/enablePullRequestAutoMerge/.test(query)) {
        const error = new Error("Pull request is in unstable status");
        error.errors = [{ message: "Pull request is in unstable status" }];
        throw error;
      }
      return {
        repository: {
          pullRequest: {
            commits: {
              nodes: [
                {
                  commit: {
                    oid: HEAD_SHA,
                    statusCheckRollup: {
                      contexts: {
                        nodes: [
                          {
                            __typename: "CheckRun",
                            isRequired: true,
                            status: "COMPLETED",
                            conclusion: "SUCCESS",
                          },
                          {
                            __typename: "CheckRun",
                            isRequired: false,
                            status: "COMPLETED",
                            conclusion: "FAILURE",
                          },
                        ],
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      };
    },
    rest: {
      pulls: {
        merge: async (opts) => {
          mergeCalls.push(opts);
        },
      },
    },
  };

  github.rest.issues = labels("dependencies");
  const outcome = await enableDependabotAutoMerge(github, core, {
    pullRequestId: "PR_1",
    prNumber: PR.number,
    owner: PR.owner,
    repo: PR.repo,
  });
  assert.equal(outcome, "merged-directly");
  assert.equal(graphqlCalls.length, 2);
  assert.equal(mergeCalls.length, 1);
  assert.equal(mergeCalls[0].pull_number, PR.number);
  assert.equal(mergeCalls[0].sha, HEAD_SHA);
  assert.ok(logs.some(([, m]) => /merging directly/i.test(m)));
});

test("direct merge fails clearly when head moves (HTTP 409)", async () => {
  const logs = [];
  const core = {
    info: (m) => logs.push(["info", m]),
    warning: (m) => logs.push(["warning", m]),
    error: (m) => logs.push(["error", m]),
  };
  const error = new Error("Head branch was modified. Review and try again.");
  error.status = 409;
  const github = {
    rest: {
      pulls: {
        merge: async () => {
          throw error;
        },
      },
    },
  };
  await assert.rejects(
    () => mergePullRequestDirectly(github, core, PR, HEAD_SHA),
    /head moved after required checks were verified/,
  );
  assert.ok(logs.some(([, m]) => /head moved/i.test(m)));
});

test("a pull request with an AI's fix is left to a person", async () => {
  const github = {
    graphql: async () => assert.fail("must not enable auto-merge"),
    rest: { issues: labels("dependencies", "ai-fix"), pulls: { merge: async () => assert.fail("must not merge") } },
  };
  const notices = [];
  const core = { info() {}, notice: (m) => notices.push(m) };
  const options = { pullRequestId: "PR_1", prNumber: PR.number, owner: PR.owner, repo: PR.repo };
  assert.equal(await enableDependabotAutoMerge(github, core, options), "ai-fix");
  assert.match(notices[0], /a person merges it/);
});

test("unstable enable still fails when a required check is red", async () => {
  const github = {
    graphql: async (query) => {
      if (/enablePullRequestAutoMerge/.test(query)) {
        throw new Error("Pull request is in unstable status");
      }
      return {
        repository: {
          pullRequest: {
            commits: {
              nodes: [
                {
                  commit: {
                    statusCheckRollup: {
                      contexts: {
                        nodes: [
                          {
                            __typename: "CheckRun",
                            isRequired: true,
                            status: "COMPLETED",
                            conclusion: "FAILURE",
                          },
                        ],
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      };
    },
    rest: { issues: labels(), pulls: { merge: async () => assert.fail("must not merge") } },
  };
  await assert.rejects(
    () =>
      enableDependabotAutoMerge(github, { info() {}, warning() {}, error() {} }, {
        pullRequestId: "PR_1",
        prNumber: PR.number,
        owner: PR.owner,
        repo: PR.repo,
      }),
  );
});
TESTS

if ! node --test "$work/run-enable-tests.mjs"; then
  fail "enable auto-merge behavioural tests"
else
  pass "enable auto-merge behavioural tests"
fi
check "template triggers on pull_request" grep -q '^on: pull_request' "$tpl"
check "template metadata reads CD_RUNS_ON, hosted for public repos" grep -qF "runs-on: \${{ fromJSON(github.event.repository.visibility != 'public' && vars.CD_RUNS_ON || '\"ubuntu-latest\"') }}" "$tpl"
check "template metadata job pull-requests read" python3 -I - "$tpl" <<'PY'
import sys, yaml
doc = yaml.safe_load(open(sys.argv[1]))
perms = doc["jobs"]["metadata"]["permissions"]
assert perms.get("pull-requests") == "read", perms
PY
check "reusable auto-merge job contents and pull-requests write" python3 -I - "$wf" <<'PY'
import sys, yaml
doc = yaml.safe_load(open(sys.argv[1]))
perms = doc["jobs"]["auto-merge"]["permissions"]
assert perms.get("contents") == "write", perms
assert perms.get("pull-requests") == "write", perms
PY
check "template auto-merge job contents and pull-requests write" python3 -I - "$tpl" <<'PY'
import sys, yaml
doc = yaml.safe_load(open(sys.argv[1]))
perms = doc["jobs"]["auto-merge"]["permissions"]
assert perms.get("contents") == "write", perms
assert perms.get("pull-requests") == "write", perms
PY
check "template does not use pull_request_target" not grep -q pull_request_target "$wf" "$tpl"
check "template job if Dependabot" grep -q "dependabot\[bot\]" "$tpl"
check "docs mention cd-catch-up" grep -q 'cd-catch-up' "$wf"

[[ "$fails" -eq 0 ]] || exit 1
echo "all dependabot-auto-merge checks passed"