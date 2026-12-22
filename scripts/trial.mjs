#!/usr/bin/env node
// Try a release on one repository before the vX tag moves to it.
//
// The trial repository pins cd-kit at @vX-next. release.yml moves that tag to the
// new release, then runs this: it starts the repository's cd.yml on its default
// branch, which deploys the code that is already live, now with the new cd-kit, and
// waits for it. It passes only if that run used exactly this release and really
// deployed. A run can be green without either: pinned to another tag, held by
// CD_DEPLOY_ENABLED=false, or standing aside for a newer commit.
//
// cd-kit is public and the trial repository may be private, so its name is masked in
// the log. Uses the notify App (Actions: read and write): it starts and reads runs,
// and cannot change code.
import { createSign } from "node:crypto";
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const KIT = "hashorva/cd-kit/";
/** The steps of deploy-cloudflare.yml that ship a version (tests/release.sh checks the names). */
export const DEPLOY_STEPS = ["Dark deploy", "Deploy with wrangler", "Deploy with the deploy:ci script"];

/** The cd-kit commits a run called that are not this release, as "file@ref (commit)". */
export function otherVersions(run, sha) {
  return (run.referenced_workflows ?? [])
    .filter((w) => w.path.startsWith(KIT) && w.sha !== sha)
    .map((w) => `${w.path.slice(KIT.length)} (${w.sha.slice(0, 7)})`);
}

/** Why a finished run does not prove the release, or null when it does. */
export function verdict(run, jobs, sha, channel) {
  const called = (run.referenced_workflows ?? []).filter((w) => w.path.startsWith(KIT));
  if (called.length === 0) return `the run called no cd-kit workflow (it ended as ${run.conclusion})`;
  const other = otherVersions(run, sha);
  if (other.length > 0) return `the run did not use this release. Pin the trial repository to @${channel}. It called ${other[0]}`;
  if (run.conclusion !== "success") {
    const failed = jobs.filter((j) => !["success", "skipped"].includes(j.conclusion)).map((j) => `${j.name}: ${j.conclusion}`);
    return `the run ended as ${run.conclusion}${failed.length > 0 ? ` (${failed.join(", ")})` : ""}`;
  }
  const deployed = jobs.some((j) => (j.steps ?? []).some((s) => DEPLOY_STEPS.includes(s.name) && s.conclusion === "success"));
  if (!deployed) return "the run deployed nothing (CD_DEPLOY_ENABLED=false, or a newer commit landed). Run the failed jobs again once it can deploy";
  return null;
}

export function appJwt(clientId, privateKey, now = Math.floor(Date.now() / 1000)) {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: now - 60, exp: now + 540, iss: clientId })}`;
  return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(privateKey, "base64url")}`;
}

function client(base, authorization) {
  return async (method, path, body) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: authorization, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw Object.assign(new Error(`${method} answered ${res.status}`), { status: res.status });
    return res.json();
  };
}

export async function trial(env, log = console.log) {
  const { TRIAL_REPOSITORY: repository, SHA: sha, CHANNEL: channel } = env;
  if (!repository) {
    log("::warning::No trial repository (secret TRIAL_REPOSITORY), so this release reaches every repository without a trial. README, Trial repository.");
    return true;
  }
  const [owner, name, rest] = repository.split("/");
  if (!owner || !name || rest !== undefined) throw new Error("TRIAL_REPOSITORY must look like owner/name");
  for (const secret of [repository, owner, name]) log(`::add-mask::${secret}`);
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error("SHA must be the release's full commit");
  if (!env.APP_CLIENT_ID || !env.APP_PRIVATE_KEY) throw new Error("A trial needs the notify App (DOWNSTREAM_APP_CLIENT_ID and DOWNSTREAM_APP_PRIVATE_KEY)");

  const base = env.GITHUB_API_URL || "https://api.github.com";
  const app = client(base, `Bearer ${appJwt(env.APP_CLIENT_ID, env.APP_PRIVATE_KEY)}`);
  const installation = await app("GET", `/repos/${repository}/installation`).catch((e) => {
    throw e.status === 404 ? new Error("The notify App is not installed on the trial repository") : e;
  });
  const { token } = await app("POST", `/app/installations/${installation.id}/access_tokens`, { repositories: [name], permissions: { actions: "write" } });
  const api = client(base, `Bearer ${token}`);

  const { default_branch: branch } = await api("GET", `/repos/${repository}`);
  const started = await api("POST", `/repos/${repository}/actions/workflows/cd.yml/dispatches`, { ref: branch, return_run_details: true });
  const id = started.workflow_run_id;
  if (!Number.isInteger(id)) throw new Error("GitHub did not say which run it started");
  log(`Trial run ${id} started`);

  const every = Number(env.POLL_SECONDS ?? 15) * 1000;
  const tries = Number(env.POLL_TRIES ?? 160); // 40 minutes
  let run = null;
  let misses = 0;
  for (let i = 0; i < tries; i++) {
    try {
      run = await api("GET", `/repos/${repository}/actions/runs/${id}`);
      misses = 0;
    } catch (error) {
      // GitHub answers a read with an error now and then; five in a row is an outage.
      if (++misses >= 5) throw error;
    }
    if (run?.status === "completed" || (run && otherVersions(run, sha).length > 0)) break;
    await sleep(every);
  }
  if (run?.status !== "completed" && otherVersions(run ?? {}, sha).length === 0) {
    log(`::error::Trial run ${id} did not finish in time`);
    return false;
  }
  const { jobs } = await api("GET", `/repos/${repository}/actions/runs/${id}/jobs?per_page=100`);
  const problem = verdict(run, jobs, sha, channel);
  if (problem) {
    log(`::error::Trial run ${id} failed: ${problem}`);
    return false;
  }
  log(`::notice::Trial run ${id} deployed with this release`);
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const passed = await trial(process.env);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, passed ? "The trial passed.\n" : "The trial failed: the vX tag does not move. README, When the trial fails.\n");
    }
    process.exitCode = passed ? 0 : 1;
  } catch (error) {
    console.log(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
