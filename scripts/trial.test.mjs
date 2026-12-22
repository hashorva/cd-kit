import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appJwt, DEPLOY_STEPS, isUpdateMerge, restore, trial, UPDATE_STEPS, updateResult, verdict } from "./trial.mjs";

const SHA = "a".repeat(40);
const OLD = "b".repeat(40);
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const called = (sha, ref = "v0-next") => [
  { path: `hashorva/cd-kit/.github/workflows/ci.yml@${ref}`, sha },
  { path: `hashorva/cd-kit/.github/workflows/deploy-cloudflare.yml@${ref}`, sha },
];
const step = (name, conclusion = "success") => ({ name, conclusion });
const job = (name, conclusion, steps = []) => ({ name, conclusion, steps });
const GREEN = { status: "completed", conclusion: "success", referenced_workflows: called(SHA) };
const DEPLOYED = [job("ci / ci", "success"), job("migrate", "skipped"), job("deploy / deploy", "success", [step("Dark deploy")])];

test("a green run that used this release and deployed passes, by any of the three ways to deploy", () => {
  assert.equal(verdict(GREEN, DEPLOYED, SHA, "v0-next"), null);
  for (const name of DEPLOY_STEPS) {
    assert.equal(verdict(GREEN, [job("deploy / deploy", "success", [step(name)])], SHA, "v0-next"), null);
  }
});

test("a green run on another version proves nothing", () => {
  const run = { ...GREEN, referenced_workflows: called(OLD, "v0") };
  assert.match(verdict(run, DEPLOYED, SHA, "v0-next"), /did not use this release.*@v0-next.*ci\.yml@v0 \(bbbbbbb\)/);
});

test("one file still pinned elsewhere is enough to fail", () => {
  const run = { ...GREEN, referenced_workflows: [called(SHA)[0], called(OLD, "v0")[1]] };
  assert.match(verdict(run, DEPLOYED, SHA, "v0-next"), /deploy-cloudflare\.yml@v0/);
});

test("other owners' reusable workflows do not count", () => {
  const run = { ...GREEN, referenced_workflows: [...called(SHA), { path: "someone/else/.github/workflows/x.yml@v1", sha: OLD }] };
  assert.equal(verdict(run, DEPLOYED, SHA, "v0-next"), null);
});

test("a run that called no cd-kit workflow fails", () => {
  assert.match(verdict({ conclusion: "startup_failure" }, [], SHA, "v0-next"), /called no cd-kit workflow.*startup_failure/);
});

test("a failed run names the jobs that failed", () => {
  const run = { ...GREEN, conclusion: "failure" };
  assert.match(verdict(run, [job("ci / ci", "success"), job("deploy / deploy", "failure")], SHA, "v0-next"), /ended as failure \(deploy \/ deploy: failure\)/);
});

test("a green run that deployed nothing fails: deploys held, or stood aside", () => {
  const aside = [job("deploy / deploy", "success", DEPLOY_STEPS.map((name) => step(name, "skipped")))];
  assert.match(verdict(GREEN, aside, SHA, "v0-next"), /deployed nothing/);
  assert.match(verdict(GREEN, [job("deploy", "skipped")], SHA, "v0-next"), /deployed nothing/);
});

test("the App's token is signed with its key and lives under ten minutes", () => {
  const [header, payload, signature] = appJwt("Iv1", privateKey, 1000).split(".");
  assert.ok(createVerify("RSA-SHA256").update(`${header}.${payload}`).verify(publicKey, signature, "base64url"));
  const claims = JSON.parse(Buffer.from(payload, "base64url"));
  assert.equal(claims.iss, "Iv1");
  assert.ok(claims.exp - claims.iat <= 600);
});

// --- the update run ----------------------------------------------------------------------

const updateCalled = (sha) => [{ path: "hashorva/cd-kit/.github/workflows/update.yml@v0-next", sha }];
const UPDATED = { status: "completed", conclusion: "success", created_at: "2026-01-02T03:04:05Z", referenced_workflows: updateCalled(SHA) };
const { render, open, merge } = UPDATE_STEPS;
/** The jobs of an update run in which these steps ran and the others were skipped. */
const did = (...names) => [job("update / update", "success", Object.values(UPDATE_STEPS).map((name) => step(name, names.includes(name) ? "success" : "skipped")))];

test("an update run: nothing changed, or a pull request that merges itself", () => {
  assert.deepEqual(updateResult(UPDATED, did(render), SHA, "v0-next"), { opened: false, problem: null });
  assert.deepEqual(updateResult(UPDATED, did(render, open, merge), SHA, "v0-next"), { opened: true, problem: null });
});

test("changed files that nobody tries are never a pass", () => {
  const waits = updateResult(UPDATED, did(render, open), SHA, "v0-next");
  assert.equal(waits.opened, true);
  assert.match(waits.problem, /waits for a person.*CD_UPDATE_AUTO_MERGE=true/);
  assert.match(updateResult(UPDATED, did(), SHA, "v0-next").problem, /no GitHub App/);
  assert.match(updateResult({ ...UPDATED, referenced_workflows: updateCalled(OLD) }, did(render), SHA, "v0-next").problem, /did not use this release/);
  assert.match(updateResult({ ...UPDATED, conclusion: "failure" }, [job("update / update", "failure")], SHA, "v0-next").problem, /ended as failure \(update \/ update: failure\)/);
});

test("a run that failed after it opened the pull request still says that it did", () => {
  const jobs = [job("update / update", "failure", [step(render), step(open), step(merge, "failure")])];
  assert.equal(updateResult({ ...UPDATED, conclusion: "failure" }, jobs, SHA, "v0-next").opened, true);
});

test("knows the merge of an update pull request by every merge method, and nothing else", () => {
  for (const message of ["ci: update cd-kit files (v0-next) (#5)", "ci: update cd-kit files (#56)\n\n* ci: update cd-kit files (v0)", "ci: update cd-kit files (v0-next)", "Merge pull request #553 from acme/cd-kit/update\n\nci: update cd-kit files"]) {
    assert.equal(isUpdateMerge({ head_commit: { message } }), true, message);
  }
  for (const message of ["feat: new page (#6)", "Merge pull request #7 from acme/cd-kit/updated-docs", "ci: pin cd-kit at v0-next"]) {
    assert.equal(isUpdateMerge({ head_commit: { message } }), false, message);
  }
  assert.equal(isUpdateMerge({ head_commit: null }), false);
});

// --- end to end, against a fake GitHub ---------------------------------------------------

const MERGE = { id: 99, ...GREEN, head_commit: { message: "ci: update cd-kit files (v0-next) (#5)" } };
const CHECKS = { id: 98, ...GREEN };
const RUNNING = { id: 98, status: "in_progress", conclusion: null, referenced_workflows: called(SHA) };

/**
 * Every list holds one answer per read; a number is an error status. The last one repeats.
 * runs: the live deploy. update: the update run. pushes and checks: the cd.yml runs on the
 * default branch and on the update branch since then. deploys: the run of the merge.
 */
async function fakeGitHub({ runs, jobs = DEPLOYED, installed = true, update = [UPDATED], updateJobs = did(render), pushes = [[]], checks = [[]], checkJobs = [], deploys = [MERGE], deployJobs = DEPLOYED, missing = [] }) {
  const calls = [];
  const next = (list) => (list.length > 1 ? list.shift() : list[0]);
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      const auth = req.headers.authorization;
      const url = new URL(req.url, "http://x");
      const route = `${req.method} ${url.pathname}`;
      calls.push({ call: `${req.method} ${req.url}`, route, query: Object.fromEntries(url.searchParams), auth, body: text ? JSON.parse(text) : null });
      const answer = (status, body) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      const read = (list, wrap = (x) => x) => ((value) => (typeof value === "number" ? answer(value, {}) : answer(200, wrap(value))))(next(list));
      if (route === "GET /repos/acme/site/installation") return installed ? answer(200, { id: 5 }) : answer(404, {});
      if (route === "POST /app/installations/5/access_tokens") return answer(201, { token: "repo-token" });
      if (auth !== "Bearer repo-token") return answer(401, {});
      if (route === "GET /repos/acme/site") return answer(200, { default_branch: "main" });
      const started = { "cd.yml": 77, "cd-kit-update.yml": 88 };
      const dispatch = route.match(/^POST \/repos\/acme\/site\/actions\/workflows\/(.+)\/dispatches$/);
      if (dispatch) return missing.includes(dispatch[1]) ? answer(404, {}) : answer(200, { workflow_run_id: started[dispatch[1]] });
      if (route === "GET /repos/acme/site/actions/workflows/cd.yml/runs") {
        const { event, branch } = Object.fromEntries(url.searchParams);
        const wrap = (workflow_runs) => ({ workflow_runs });
        if (event === "push" && branch === "main") return read(pushes, wrap);
        if (event === "pull_request" && branch === "cd-kit/update") return read(checks, wrap);
        return answer(422, {});
      }
      const one = route.match(/^GET \/repos\/acme\/site\/actions\/runs\/(\d+)(\/jobs)?$/);
      const known = { 77: [runs, jobs], 88: [update, updateJobs], 98: [checks[0], checkJobs], 99: [deploys, deployJobs] }[one?.[1]];
      if (known) return one[2] ? answer(200, { jobs: known[1] }) : read(known[0]);
      return answer(404, {});
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { calls, api: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function run(state, overrides = {}, what = trial) {
  const github = await fakeGitHub(state);
  const lines = [];
  const output = join(mkdtempSync(join(tmpdir(), "trial-")), "output");
  writeFileSync(output, "");
  const env = {
    TRIAL_REPOSITORY: "acme/site", SHA, CHANNEL: "v0-next", APP_CLIENT_ID: "Iv1", APP_PRIVATE_KEY: privateKey, GITHUB_OUTPUT: output,
    GITHUB_API_URL: github.api, POLL_SECONDS: "0", POLL_TRIES: "8", MERGE_TRIES: "3", ...overrides,
  };
  try {
    const passed = await what(env, (line) => lines.push(line));
    const started = github.calls.filter((c) => c.call.endsWith("/dispatches")).map((c) => c.call.split("/").at(-2));
    return { passed, lines, calls: github.calls, started, output: readFileSync(output, "utf8") };
  } finally {
    github.close();
  }
}
const PENDING = { status: "queued", conclusion: null, referenced_workflows: [] };
/** The caller files changed, and their pull request merges itself. */
const CHANGED = { runs: [GREEN], updateJobs: did(render, open, merge), pushes: [[], [], [MERGE]], checks: [[], [RUNNING], [CHECKS]] };

test("starts cd.yml on the default branch, waits, then finds that no caller file changed", async () => {
  const { passed, calls, lines, started, output } = await run({ runs: [PENDING, { ...PENDING, status: "in_progress", referenced_workflows: called(SHA) }, GREEN] });
  assert.equal(passed, true);
  assert.deepEqual(started, ["cd.yml", "cd-kit-update.yml"]);
  for (const c of calls.filter((x) => x.call.endsWith("/dispatches"))) assert.deepEqual(c.body, { ref: "main", return_run_details: true });
  const token = calls.find((c) => c.call.endsWith("/access_tokens"));
  assert.deepEqual(token.body, { repositories: ["site"], permissions: { actions: "write" } }, "the token reaches only the trial repository");
  assert.match(lines.at(-1), /changes none of the trial repository's caller files/);
  assert.equal(output, "", "nothing to put back");
});

test("changed caller files: waits for the merge, and judges the deploy after it", async () => {
  const { passed, calls, lines, output } = await run(CHANGED);
  assert.equal(passed, true, lines.join("\n"));
  assert.match(lines.at(-1), /Run 99 deployed with this release's caller files/);
  assert.equal(output, "updated=true\n");
  const lists = calls.filter((c) => c.route.endsWith("/workflows/cd.yml/runs"));
  assert.ok(lists.length > 0 && lists.every((c) => c.query.created === `>=${UPDATED.created_at}`), "only runs since the update");
});

test("changed caller files that do not deploy fail the trial, and are to be put back", async () => {
  for (const [state, why] of [
    [{ deploys: [{ ...MERGE, conclusion: "failure" }], deployJobs: [job("deploy / deploy", "failure")] }, /Run 99, with this release's caller files, failed: the run ended as failure \(deploy/],
    [{ deployJobs: [job("deploy", "skipped")] }, /Run 99.*deployed nothing/],
    [{ deploys: [{ ...MERGE, referenced_workflows: called(OLD, "v0") }] }, /Run 99.*did not use this release/],
    [{ deploys: [{ ...MERGE, status: "in_progress" }] }, /Run 99.*did not finish in time/],
  ]) {
    const { passed, lines, output } = await run({ ...CHANGED, ...state });
    assert.equal(passed, false);
    assert.match(lines.at(-1), why);
    assert.equal(output, "updated=true\n");
  }
});

test("an update pull request that fails its checks, or never merges, fails the trial", async () => {
  const red = await run({ ...CHANGED, pushes: [[]], checks: [[RUNNING], [{ ...CHECKS, conclusion: "failure" }]], checkJobs: [job("ci / ci", "failure"), job("gate", "failure")] });
  assert.equal(red.passed, false);
  assert.match(red.lines.at(-1), /its checks did not pass: the run ended as failure \(ci \/ ci: failure, gate: failure\)/);
  const stuck = await run({ ...CHANGED, pushes: [[]], checks: [[CHECKS]] });
  assert.equal(stuck.passed, false);
  assert.match(stuck.lines.at(-1), /checks passed, but it did not merge itself\. Update run 88/);
  const silent = await run({ ...CHANGED, pushes: [[]], checks: [[]] });
  assert.equal(silent.passed, false);
  assert.match(silent.lines.at(-1), /did not merge in time/);
});

test("another commit that lands meanwhile is not taken for the merge", async () => {
  const other = { id: 97, ...GREEN, head_commit: { message: "feat: new page (#6)" } };
  const { passed, calls } = await run({ ...CHANGED, pushes: [[other], [MERGE, other]] });
  assert.equal(passed, true);
  assert.ok(!calls.some((c) => c.call.includes("/runs/97")));
});

test("changed caller files that wait for a person fail the trial, and are to be put back", async () => {
  const { passed, lines, output } = await run({ ...CHANGED, updateJobs: did(render, open) });
  assert.equal(passed, false);
  assert.match(lines.at(-1), /^::error::Update run 88 failed: .*waits for a person/);
  assert.equal(output, "updated=true\n");
});

test("a failed live deploy starts no update", async () => {
  const { passed, started, output } = await run({ ...CHANGED, runs: [{ ...GREEN, conclusion: "failure" }] });
  assert.equal(passed, false);
  assert.deepEqual(started, ["cd.yml"]);
  assert.equal(output, "");
});

test("masks the repository's names before anything else, and prints them nowhere", async () => {
  for (const { lines } of [await run({ runs: [{ ...GREEN, conclusion: "failure" }] }), await run(CHANGED), await run(CHANGED, {}, restore)]) {
    assert.deepEqual(lines.slice(0, 3), ["::add-mask::acme/site", "::add-mask::acme", "::add-mask::site"]);
    assert.ok(lines.slice(3).every((line) => !/acme|\bsite\b/.test(line)), lines.join("\n"));
  }
});

test("stops early when the run is on another version", async () => {
  const { passed, lines, calls } = await run({ runs: [{ ...PENDING, status: "in_progress", referenced_workflows: called(OLD, "v0") }] });
  assert.equal(passed, false);
  assert.match(lines.at(-1), /did not use this release/);
  assert.equal(calls.filter((c) => c.call.endsWith("/runs/77")).length, 1);
});

test("fails when the run fails, deploys nothing or never ends", async () => {
  assert.equal((await run({ runs: [{ ...GREEN, conclusion: "failure" }] })).passed, false);
  assert.equal((await run({ runs: [GREEN], jobs: [job("deploy", "skipped")] })).passed, false);
  const slow = await run({ runs: [PENDING] });
  assert.equal(slow.passed, false);
  assert.match(slow.lines.at(-1), /did not finish in time/);
});

test("rides out a few failed reads, not an outage", async () => {
  assert.equal((await run({ runs: [502, 502, PENDING, 503, GREEN] })).passed, true);
  assert.equal((await run({ ...CHANGED, update: [502, UPDATED], pushes: [503, [], 502, [MERGE]] })).passed, true);
  await assert.rejects(run({ runs: [502] }), /answered 502/);
  await assert.rejects(run({ ...CHANGED, pushes: [502] }), /answered 502/);
});

test("renews its token, which lives shorter than a long trial", async () => {
  const signIns = async (seconds) => (await run(CHANGED, { TOKEN_SECONDS: seconds })).calls.filter((c) => c.call.endsWith("/access_tokens")).length;
  assert.equal(await signIns("2700"), 1);
  assert.ok((await signIns("0")) > 5);
});

test("--restore starts the update workflow, and says to look", async () => {
  const { lines, started } = await run({ runs: [] }, { SHA: "", CHANNEL: "" }, restore);
  assert.deepEqual(started, ["cd-kit-update.yml"]);
  assert.match(lines.at(-1), /^::warning::.*update run 88 puts the earlier ones back/);
});

test("without a trial repository it warns and lets the release go on", async () => {
  const { passed, lines, calls } = await run({ runs: [] }, { TRIAL_REPOSITORY: "" });
  assert.equal(passed, true);
  assert.match(lines[0], /^::warning::No trial repository/);
  assert.equal(calls.length, 0);
});

test("a trial repository that cannot be reached is an error, never a pass", async () => {
  await assert.rejects(run({ runs: [], installed: false }), /not installed on the trial repository/);
  await assert.rejects(run({ runs: [] }, { APP_PRIVATE_KEY: "" }), /needs the notify App/);
  await assert.rejects(run({ runs: [] }, { TRIAL_REPOSITORY: "site" }), /must look like owner\/name/);
  await assert.rejects(run({ runs: [] }, { SHA: "v0.12.0" }), /full commit/);
  await assert.rejects(run({ runs: [GREEN], missing: ["cd-kit-update.yml"] }), /has no cd-kit-update\.yml/);
});
