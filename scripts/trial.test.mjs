import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { appJwt, DEPLOY_STEPS, trial, verdict } from "./trial.mjs";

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

// --- end to end, against a fake GitHub ---------------------------------------------------

/** `runs` holds one answer per read of the run; a number is an error status. The last one repeats. */
async function fakeGitHub({ runs, jobs = DEPLOYED, installed = true }) {
  const calls = [];
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      const auth = req.headers.authorization;
      calls.push({ call: `${req.method} ${req.url}`, auth, body: text ? JSON.parse(text) : null });
      const answer = (status, body) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      const route = `${req.method} ${req.url}`;
      if (route === "GET /repos/acme/site/installation") return installed ? answer(200, { id: 5 }) : answer(404, {});
      if (route === "POST /app/installations/5/access_tokens") return answer(201, { token: "repo-token" });
      if (auth !== "Bearer repo-token") return answer(401, {});
      if (route === "GET /repos/acme/site") return answer(200, { default_branch: "main" });
      if (route === "POST /repos/acme/site/actions/workflows/cd.yml/dispatches") return answer(200, { workflow_run_id: 77 });
      if (route === "GET /repos/acme/site/actions/runs/77") {
        const next = runs.length > 1 ? runs.shift() : runs[0];
        return typeof next === "number" ? answer(next, {}) : answer(200, next);
      }
      if (route.startsWith("GET /repos/acme/site/actions/runs/77/jobs")) return answer(200, { jobs });
      return answer(404, {});
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { calls, api: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function run(state, overrides = {}) {
  const github = await fakeGitHub(state);
  const lines = [];
  const env = {
    TRIAL_REPOSITORY: "acme/site", SHA, CHANNEL: "v0-next", APP_CLIENT_ID: "Iv1", APP_PRIVATE_KEY: privateKey,
    GITHUB_API_URL: github.api, POLL_SECONDS: "0", POLL_TRIES: "8", ...overrides,
  };
  try {
    return { passed: await trial(env, (line) => lines.push(line)), lines, calls: github.calls };
  } finally {
    github.close();
  }
}
const PENDING = { status: "queued", conclusion: null, referenced_workflows: [] };

test("starts cd.yml on the default branch, waits, and passes", async () => {
  const { passed, calls } = await run({ runs: [PENDING, { ...PENDING, status: "in_progress", referenced_workflows: called(SHA) }, GREEN] });
  assert.equal(passed, true);
  const start = calls.find((c) => c.call.endsWith("/dispatches"));
  assert.deepEqual(start.body, { ref: "main", return_run_details: true });
  const token = calls.find((c) => c.call.endsWith("/access_tokens"));
  assert.deepEqual(token.body, { repositories: ["site"], permissions: { actions: "write" } }, "the token reaches only the trial repository");
});

test("masks the repository's names before anything else, and prints them nowhere", async () => {
  const { lines } = await run({ runs: [{ ...GREEN, conclusion: "failure" }] });
  assert.deepEqual(lines.slice(0, 3), ["::add-mask::acme/site", "::add-mask::acme", "::add-mask::site"]);
  assert.ok(lines.slice(3).every((line) => !/acme|\bsite\b/.test(line)), lines.join("\n"));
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
  await assert.rejects(run({ runs: [502] }), /answered 502/);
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
});
