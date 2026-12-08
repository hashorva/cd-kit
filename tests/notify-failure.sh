#!/usr/bin/env bash
# Tests for notify-failure.yml. Extracts the inline Node script and runs
# behavioural checks against a fake GitHub API.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
wf="$root/.github/workflows/notify-failure.yml"
work=$(mktemp -d)
fails=0

pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }

python3 -I - "$wf" "$work/script.mjs" <<'PY'
import re, sys
text = open(sys.argv[1]).read()
m = re.search(
    r"node --input-type=module <<'NODE'\n(.*)\n[ \t]*NODE[ \t]*(?:\n|$)",
    text,
    re.DOTALL,
)
if not m:
    sys.exit("could not extract inline Node script")
open(sys.argv[2], "w").write(m.group(1))
PY

cat > "$work/run-tests.mjs" <<'TESTS'
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TITLE_PREFIX,
  branchIssueTitle,
  branchMarker,
  branchIssueShouldClose,
  causeIssueTitle,
  causeMarker,
  closeStaleBranchIssues,
  failureIssueBody,
  firstFailedJobStep,
  isSameRepoRun,
  issuesToCloseOnSuccess,
  matchIssueOnFailure,
  run,
  UNKNOWN_JOB,
  NO_FAILING_STEP,
} from "./script.mjs";

const LABEL = "ci-red";
const REPO = "o/r";
const RUN = "700";

test("first failed job and step names form the cause fingerprint", () => {
  const jobs = [
    { name: "ok", conclusion: "success", steps: [] },
    {
      name: "static",
      conclusion: "failure",
      steps: [
        { name: "Lint", conclusion: "success" },
        { name: "Typecheck", conclusion: "failure" },
      ],
    },
  ];
  assert.deepEqual(firstFailedJobStep(jobs), {
    jobName: "static",
    stepName: "Typecheck",
  });
});

test("fork runs are rejected at the boundary", () => {
  assert.equal(isSameRepoRun("o/r", "o/r"), true);
  assert.equal(isSameRepoRun("fork/r", "o/r"), false);
});

test("default-branch dedupe matches workflow job and step", () => {
  const title = causeIssueTitle("Typecheck", "e2e", "Playwright");
  const issues = [
    { title: "Other", body: "x", labels: [{ name: LABEL }], number: 1 },
    { title, body: causeMarker("Typecheck", "e2e", "Playwright"), labels: [{ name: LABEL }], number: 2 },
  ];
  assert.equal(
    matchIssueOnFailure(issues, LABEL, "Typecheck", "main", "main", "e2e", "Playwright")?.number,
    2,
  );
  assert.equal(
    matchIssueOnFailure(issues, LABEL, "Typecheck", "main", "main", "gate", "Gate"),
    undefined,
  );
});

test("non-default branch dedupes by workflow and branch only", () => {
  const branch = "dependabot/bun/x";
  const issues = [
    {
      number: 3,
      title: branchIssueTitle("cd", branch),
      body: branchMarker("cd", branch),
      labels: [{ name: LABEL }],
    },
  ];
  assert.equal(
    matchIssueOnFailure(issues, LABEL, "cd", branch, "main", "test-src", "Lint")?.number,
    3,
  );
  assert.equal(
    matchIssueOnFailure(issues, LABEL, "cd", branch, "main", "static", "Typecheck")?.number,
    3,
  );
  assert.equal(
    matchIssueOnFailure(issues, LABEL, "cd", "other/branch", "main", "static", "Lint"),
    undefined,
  );
});

test("issuesToCloseOnSuccess scopes by branch", () => {
  const bodyMain = failureIssueBody({
    runUrl: "https://example.test/1",
    branch: "main",
    headSha: "a".repeat(40),
    event: "push",
    createdAt: "2026-01-01T00:00:00Z",
    workflowName: "cd",
    jobName: "static",
    stepName: "Lint",
    repo: REPO,
    branchKeyed: false,
  });
  const branch = "feature/x";
  const bodyFeature = failureIssueBody({
    runUrl: "https://example.test/2",
    branch,
    headSha: "b".repeat(40),
    event: "pull_request",
    createdAt: "2026-01-01T00:00:00Z",
    workflowName: "cd",
    jobName: "static",
    stepName: "Lint",
    repo: REPO,
    branchKeyed: true,
  });
  const issues = [
    {
      number: 10,
      title: causeIssueTitle("cd", "static", "Lint"),
      body: bodyMain,
      labels: [{ name: LABEL }],
    },
    {
      number: 11,
      title: branchIssueTitle("cd", branch),
      body: bodyFeature,
      labels: [{ name: LABEL }],
    },
  ];
  assert.deepEqual(
    issuesToCloseOnSuccess(issues, LABEL, "cd", "main", "main").map((i) => i.number),
    [10],
  );
  assert.deepEqual(
    issuesToCloseOnSuccess(issues, LABEL, "cd", branch, "main").map((i) => i.number),
    [11],
  );
});

function github(routes) {
  const writes = [];
  const fetch = async (url, init = {}) => {
    const path = url.replace(`https://api.github.com/repos/${REPO}/`, "");
    if (init.method) {
      writes.push({ method: init.method, path, body: JSON.parse(init.body) });
      if (path === "labels" && init.method === "POST") {
        return { ok: false, status: 422, json: async () => ({}) };
      }
      return { ok: true, json: async () => ({ number: 99 }) };
    }
    if (path.startsWith("branches/")) {
      const answer = routes[path];
      if (answer === 404) return { ok: false, status: 404, json: async () => ({}) };
      assert.notEqual(answer, undefined, `unexpected: ${path}`);
      return { ok: true, status: 200, json: async () => answer };
    }
    if (path.startsWith("pulls?")) {
      const answer = routes[path];
      assert.notEqual(answer, undefined, `unexpected: ${path}`);
      return { ok: true, json: async () => answer };
    }
    const answer = routes[path];
    assert.notEqual(answer, undefined, `unexpected request: ${path}`);
    return { ok: true, json: async () => answer };
  };
  return { fetch, writes };
}

test("failure opens a ci-red issue assigned when assignee is set", async () => {
  const gh = github({
    "issues?state=open&labels=ci-red&per_page=100": [],
    [`actions/runs/${RUN}`]: {
      html_url: "https://example.test/run/700",
      head_sha: "b".repeat(40),
      run_started_at: "2026-12-04T12:00:00Z",
    },
    [`actions/runs/${RUN}/jobs?per_page=100`]: {
      jobs: [
        {
          name: "gate",
          conclusion: "failure",
          steps: [{ name: "Required checks", conclusion: "failure" }],
        },
      ],
    },
  });
  const out = await run({
    repo: REPO,
    token: "t",
    workflowName: "cd",
    runId: RUN,
    runUrl: "",
    conclusion: "failure",
    branch: "main",
    event: "push",
    headRepositoryFullName: REPO,
    defaultBranch: "main",
    onlyBranch: "",
    assignee: "hashorva",
    label: LABEL,
    fetch: gh.fetch,
    log: () => {},
  });
  assert.equal(out, "opened");
  const create = gh.writes.find((w) => w.path === "issues" && w.method === "POST");
  assert.deepEqual(create.body.labels, [LABEL]);
  assert.deepEqual(create.body.assignees, ["hashorva"]);
  assert.match(create.body.title, new RegExp(`^${TITLE_PREFIX}cd / gate /`));
});

test("duplicate failure on main comments instead of opening another issue", async () => {
  const title = causeIssueTitle("cd", "gate", "Tick");
  const gh = github({
    "issues?state=open&labels=ci-red&per_page=100": [
      { number: 5, title, body: causeMarker("cd", "gate", "Tick"), labels: [{ name: LABEL }] },
    ],
    [`actions/runs/${RUN}`]: {
      html_url: "https://example.test/run/700",
      head_sha: "c".repeat(40),
      run_started_at: "2026-12-04T12:00:00Z",
    },
    [`actions/runs/${RUN}/jobs?per_page=100`]: {
      jobs: [{ name: "gate", conclusion: "failure", steps: [{ name: "Tick", conclusion: "failure" }] }],
    },
  });
  const out = await run({
    repo: REPO,
    token: "t",
    workflowName: "cd",
    runId: RUN,
    runUrl: "",
    conclusion: "failure",
    branch: "main",
    event: "push",
    headRepositoryFullName: REPO,
    defaultBranch: "main",
    onlyBranch: "",
    assignee: "",
    label: LABEL,
    fetch: gh.fetch,
    log: () => {},
  });
  assert.equal(out, "updated");
  assert.equal(gh.writes.filter((w) => w.path === "issues" && w.method === "POST").length, 0);
  assert.ok(gh.writes.some((w) => w.path === "issues/5/comments"));
});

test("three different causes on one PR branch stay one issue", async () => {
  const branch = "dependabot/bun/cloudflare-toolchain";
  let open = [];
  const encBranch = encodeURIComponent(branch);
  const routes = {
    [`actions/runs/${RUN}`]: {
      html_url: "https://example.test/run/700",
      head_sha: "c".repeat(40),
      run_started_at: "2026-12-04T12:00:00Z",
    },
    "issues?state=open&labels=ci-red&per_page=100": open,
    [`branches/${encBranch}`]: { name: branch },
    [`pulls?state=all&head=o:${encBranch}&per_page=100`]: [{ state: "open" }],
  };
  const gh = github(routes);
  const base = {
    repo: REPO,
    token: "t",
    workflowName: "cd",
    runId: RUN,
    runUrl: "",
    conclusion: "failure",
    branch,
    event: "pull_request",
    headRepositoryFullName: REPO,
    defaultBranch: "main",
    onlyBranch: "",
    assignee: "",
    label: LABEL,
    fetch: gh.fetch,
    log: () => {},
  };
  const pushes = [
  { jobs: [{ name: "test-src", conclusion: "failure", steps: [{ name: "Test", conclusion: "failure" }] }] },
  { jobs: [{ name: "static", conclusion: "failure", steps: [{ name: "Typecheck", conclusion: "failure" }] }] },
  { jobs: [{ name: "e2e", conclusion: "failure", steps: [] }] },
  ];
  for (let i = 0; i < pushes.length; i++) {
    const { jobs } = pushes[i];
    routes[`actions/runs/${RUN}/jobs?per_page=100`] = { jobs };
    routes["issues?state=open&labels=ci-red&per_page=100"] = open;
    const out = await run({ ...base });
    if (i === 0) {
      assert.equal(out, "opened");
      open = [
        {
          number: 99,
          title: branchIssueTitle("cd", branch),
          body: branchMarker("cd", branch),
          labels: [{ name: LABEL }],
        },
      ];
    } else {
      assert.equal(out, "updated");
    }
  }
  const created = gh.writes.filter((w) => w.path === "issues" && w.method === "POST");
  assert.equal(created.length, 1);
  assert.equal(gh.writes.filter((w) => w.path === "issues/99/comments").length, 2);
});

test("success on the same branch closes the matching issue", async () => {
  const branch = "main";
  const body = failureIssueBody({
    runUrl: "https://example.test/old",
    branch,
    headSha: "d".repeat(40),
    event: "push",
    createdAt: "2026-01-01T00:00:00Z",
    workflowName: "cd",
    jobName: "static",
    stepName: "Lint",
    repo: REPO,
    branchKeyed: false,
  });
  const gh = github({
    "issues?state=open&labels=ci-red&per_page=100": [
      { number: 8, title: causeIssueTitle("cd", "static", "Lint"), body, labels: [{ name: LABEL }] },
    ],
    [`actions/runs/${RUN}`]: {
      html_url: "https://example.test/run/green",
      head_sha: "e".repeat(40),
      run_started_at: "2026-12-04T13:00:00Z",
    },
  });
  const out = await run({
    repo: REPO,
    token: "t",
    workflowName: "cd",
    runId: RUN,
    runUrl: "",
    conclusion: "success",
    branch,
    event: "push",
    headRepositoryFullName: REPO,
    defaultBranch: "main",
    onlyBranch: "main",
    assignee: "",
    label: LABEL,
    fetch: gh.fetch,
    log: () => {},
  });
  assert.equal(out, "closed");
  const close = gh.writes.find((w) => w.path === "issues/8" && w.method === "PATCH");
  assert.equal(close.body.state, "closed");
});

test("cancelled conclusions are ignored without calling the API", async () => {
  let calls = 0;
  const fetch = async () => {
    calls++;
    return { ok: true, json: async () => ({}) };
  };
  const out = await run({
    repo: REPO,
    token: "t",
    workflowName: "cd",
    runId: RUN,
    runUrl: "",
    conclusion: "cancelled",
    branch: "main",
    event: "push",
    headRepositoryFullName: REPO,
    defaultBranch: "main",
    onlyBranch: "",
    assignee: "",
    label: LABEL,
    fetch,
    log: () => {},
  });
  assert.equal(out, "ignored");
  assert.equal(calls, 0);
});

test("fork run is ignored", async () => {
  let calls = 0;
  const fetch = async () => {
    calls++;
    return { ok: true, json: async () => ({}) };
  };
  const out = await run({
    repo: REPO,
    token: "t",
    workflowName: "cd",
    runId: RUN,
    runUrl: "",
    conclusion: "failure",
    branch: "main",
    event: "push",
    headRepositoryFullName: "fork/r",
    defaultBranch: "main",
    onlyBranch: "",
    assignee: "",
    label: LABEL,
    fetch,
    log: () => {},
  });
  assert.equal(out, "fork");
  assert.equal(calls, 0);
});

test("merged or closed PR branch issues are closed", async () => {
  const branch = "cursor/fix";
  const encBranch = encodeURIComponent(branch);
  const body = `${branchMarker("cd", branch)}\n| Branch | \`${branch}\` |`;
  const gh = github({
    "issues?state=open&labels=ci-red&per_page=100": [
      { number: 21, title: branchIssueTitle("cd", branch), body, labels: [{ name: LABEL }] },
    ],
    [`actions/runs/${RUN}`]: {
      html_url: "https://example.test/run/1",
      head_sha: "f".repeat(40),
      run_started_at: "2026-12-04T12:00:00Z",
    },
    [`branches/${encBranch}`]: 404,
    [`pulls?state=all&head=o:${encBranch}&per_page=100`]: [{ state: "closed", merged: true }],
  });
  const out = await run({
    repo: REPO,
    token: "t",
    workflowName: "cd",
    runId: RUN,
    runUrl: "",
    conclusion: "success",
    branch: "main",
    event: "push",
    headRepositoryFullName: REPO,
    defaultBranch: "main",
    onlyBranch: "main",
    assignee: "",
    label: LABEL,
    fetch: gh.fetch,
    log: () => {},
  });
  assert.equal(out, "green");
  assert.ok(gh.writes.some((w) => w.path === "issues/21" && w.method === "PATCH"));
});

test("empty run id opens branch-keyed issue without Jobs API", async () => {
  const branch = "cursor/no-run-id";
  const encBranch = encodeURIComponent(branch);
  const routes = {
    "issues?state=open&labels=ci-red&per_page=100": [],
    [`branches/${encBranch}`]: { name: branch },
    [`pulls?state=all&head=o:${encBranch}&per_page=100`]: [{ state: "open" }],
  };
  let runApiCalls = 0;
  const baseGh = github(routes);
  const fetch = async (url, init) => {
    if (url.includes("/actions/runs")) runApiCalls++;
    return baseGh.fetch(url, init);
  };
  const out = await run({
    repo: REPO,
    token: "t",
    workflowName: "cd",
    runId: "",
    runUrl: "https://example.test/run/noid",
    conclusion: "failure",
    branch,
    event: "pull_request",
    headRepositoryFullName: REPO,
    defaultBranch: "main",
    onlyBranch: "",
    assignee: "",
    label: LABEL,
    fetch,
    log: () => {},
  });
  assert.equal(out, "opened");
  assert.equal(runApiCalls, 0);
  const create = baseGh.writes.find((w) => w.path === "issues" && w.method === "POST");
  assert.equal(create.body.title, branchIssueTitle("cd", branch));
  assert.ok(create.body.body.includes(UNKNOWN_JOB));
  assert.ok(create.body.body.includes(NO_FAILING_STEP));
});

test("branchIssueShouldClose when all pulls are closed", async () => {
  const branch = "feat/a";
  const enc = encodeURIComponent(branch);
  const gh = github({
    [`branches/${enc}`]: { name: branch },
    [`pulls?state=all&head=o:${enc}&per_page=100`]: [
      { state: "closed", merged: false },
    ],
  });
  assert.equal(
    await branchIssueShouldClose({
      repo: REPO,
      token: "t",
      branch,
      defaultBranch: "main",
      fetch: gh.fetch,
    }),
    true,
  );
});
TESTS

if ! node --test "$work/run-tests.mjs"; then
  fail "node behavioural tests"
else
  pass "node behavioural tests"
fi

[ "$fails" -eq 0 ] || { echo "$fails test(s) failed"; exit 1; }
echo "all tests passed"