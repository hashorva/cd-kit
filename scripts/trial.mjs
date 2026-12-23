#!/usr/bin/env node
// Try a release on one repository before the vX tag moves to it.
//
// The trial repository pins cd-kit at @vX-next. release.yml moves that tag to the
// new release, then runs this, in two parts:
//
//   1. The caller files as they are. Starts the repository's cd.yml on its default
//      branch, which deploys the code that is already live, now with the new cd-kit.
//      Every other repository is in this state once vX moves.
//   2. The caller files of the new release. Starts its cd-kit-update.yml. If that
//      changes files, its pull request merges itself (CD_UPDATE_AUTO_MERGE=true), and
//      the deploy after the merge is the one that counts.
//
// A deploy passes only if its run used exactly this release and really deployed. A run
// can be green without either: pinned to another tag, held by CD_DEPLOY_ENABLED=false,
// or standing aside for a newer commit.
//
// With --restore, after a failed trial and once vX-next is back: starts the update
// workflow again, which puts the earlier caller files back.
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
/** The steps of update.yml that say what it did (tests/release.sh checks the names). */
export const UPDATE_STEPS = { render: "Commit the change", open: "Open or update the pull request", merge: "Turn on auto-merge" };
const UPDATE_BRANCH = "cd-kit/update";

/** The cd-kit commits a run called that are not this release, as "file@ref (commit)". */
export function otherVersions(run, sha) {
  return (run.referenced_workflows ?? [])
    .filter((w) => w.path.startsWith(KIT) && w.sha !== sha)
    .map((w) => `${w.path.slice(KIT.length)} (${w.sha.slice(0, 7)})`);
}

export const didStep = (jobs, name) => jobs.some((j) => (j.steps ?? []).some((s) => s.name === name && s.conclusion === "success"));

/** Why a finished run did not pass with this release, or null when it did. */
function ended(run, jobs, sha, channel) {
  const called = (run.referenced_workflows ?? []).filter((w) => w.path.startsWith(KIT));
  if (called.length === 0) return `the run called no cd-kit workflow (it ended as ${run.conclusion})`;
  const other = otherVersions(run, sha);
  if (other.length > 0) return `the run did not use this release. Pin the trial repository to @${channel}. It called ${other[0]}`;
  if (run.conclusion !== "success") {
    const failed = jobs.filter((j) => !["success", "skipped"].includes(j.conclusion)).map((j) => `${j.name}: ${j.conclusion}`);
    return `the run ended as ${run.conclusion}${failed.length > 0 ? ` (${failed.join(", ")})` : ""}`;
  }
  return null;
}

/** Why a finished cd.yml run does not prove the release, or null when it does. */
export function verdict(run, jobs, sha, channel) {
  const problem = ended(run, jobs, sha, channel);
  if (problem) return problem;
  if (!DEPLOY_STEPS.some((name) => didStep(jobs, name))) return "the run deployed nothing (CD_DEPLOY_ENABLED=false, or a newer commit landed). Run the failed jobs again once it can deploy";
  return null;
}

/** What a finished update run did: `opened` a pull request or not, and the `problem` that keeps the new files from being tried. */
export function updateResult(run, jobs, sha, channel) {
  const opened = didStep(jobs, UPDATE_STEPS.open);
  const problem = ended(run, jobs, sha, channel);
  if (problem) return { opened, problem };
  if (!didStep(jobs, UPDATE_STEPS.render)) return { opened, problem: "the update workflow has no GitHub App there, so it cannot say whether the caller files changed. Set CD_APP_CLIENT_ID and CD_APP_PRIVATE_KEY" };
  if (opened && !didStep(jobs, UPDATE_STEPS.merge)) return { opened, problem: "the caller files changed, but their pull request waits for a person, so they were not tried. Set CD_UPDATE_AUTO_MERGE=true on the trial repository" };
  return { opened, problem: null };
}

/** The push that merged the update pull request, whichever merge method and title the repository uses. */
export const isUpdateMerge = (run) => /\bupdate cd-kit files\b|\/cd-kit\/update\b/.test(run.head_commit?.message ?? "");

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

/** Signs in to the trial repository. Masks its name before anything is logged. */
async function signIn(env, log) {
  const { TRIAL_REPOSITORY: repository } = env;
  const [owner, name, rest] = repository.split("/");
  if (!owner || !name || rest !== undefined) throw new Error("TRIAL_REPOSITORY must look like owner/name");
  for (const secret of [repository, owner, name]) log(`::add-mask::${secret}`);
  if (!env.APP_CLIENT_ID || !env.APP_PRIVATE_KEY) throw new Error("A trial needs the notify App (DOWNSTREAM_APP_CLIENT_ID and DOWNSTREAM_APP_PRIVATE_KEY)");

  const base = env.GITHUB_API_URL || "https://api.github.com";
  // An installation token lives an hour, and a trial can take longer.
  const lifetime = Number(env.TOKEN_SECONDS ?? 2700) * 1000;
  let request = null;
  let renewAt = 0;
  const api = async (method, path, body) => {
    if (Date.now() >= renewAt) {
      const app = client(base, `Bearer ${appJwt(env.APP_CLIENT_ID, env.APP_PRIVATE_KEY)}`);
      const installation = await app("GET", `/repos/${repository}/installation`).catch((e) => {
        throw e.status === 404 ? new Error("The notify App is not installed on the trial repository") : e;
      });
      const { token } = await app("POST", `/app/installations/${installation.id}/access_tokens`, { repositories: [name], permissions: { actions: "write" } });
      request = client(base, `Bearer ${token}`);
      renewAt = Date.now() + lifetime;
    }
    return request(method, `/repos/${repository}${path}`, body);
  };
  const { default_branch: branch } = await api("GET", "");
  const start = async (workflow) => {
    const { workflow_run_id: id } = await api("POST", `/actions/workflows/${workflow}/dispatches`, { ref: branch, return_run_details: true }).catch((e) => {
      throw e.status === 404 ? new Error(`The trial repository has no ${workflow}`) : e;
    });
    if (!Number.isInteger(id)) throw new Error("GitHub did not say which run it started");
    return id;
  };
  return { api, branch, start };
}

export async function trial(env, log = console.log) {
  const { TRIAL_REPOSITORY: repository, SHA: sha, CHANNEL: channel } = env;
  if (!repository) {
    log("::warning::No trial repository (secret TRIAL_REPOSITORY), so this release reaches every repository without a trial. README, Trial repository.");
    return true;
  }
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error("SHA must be the release's full commit");
  const { api, branch, start } = await signIn(env, log);

  const every = Number(env.POLL_SECONDS ?? 15) * 1000;
  const tries = Number(env.POLL_TRIES ?? 160); // 40 minutes for each thing it waits for
  /** Reads until `done` accepts the answer; null when that takes too long. */
  const until = async (read, done = () => true) => {
    let misses = 0;
    for (let i = 0; i < tries; i++) {
      try {
        const answer = await read();
        misses = 0;
        if (done(answer)) return answer;
      } catch (error) {
        // GitHub answers a read with an error now and then; five in a row is an outage.
        if (++misses >= 5) throw error;
      }
      await sleep(every);
    }
    return null;
  };
  const failed = (what, problem) => (log(`::error::${what} failed: ${problem}`), false);
  /** Waits for a run, and gives it with its jobs. A run on another version is not worth waiting for. */
  const finish = async (id) => {
    const run = await until(() => api("GET", `/actions/runs/${id}`), (r) => r.status === "completed" || otherVersions(r, sha).length > 0);
    if (!run) return { late: "it did not finish in time" };
    const { jobs } = await until(() => api("GET", `/actions/runs/${id}/jobs?per_page=100`));
    return { run, jobs };
  };

  // 1. The caller files as they are.
  const live = await start("cd.yml");
  log(`Trial run ${live} started`);
  const first = await finish(live);
  const problem = first.late ?? verdict(first.run, first.jobs, sha, channel);
  if (problem) return failed(`Trial run ${live}`, problem);
  log(`::notice::Trial run ${live} deployed with this release`);

  // 2. The caller files of this release.
  const update = await start("cd-kit-update.yml");
  log(`Update run ${update} started`);
  const second = await finish(update);
  if (second.late) return failed(`Update run ${update}`, second.late);
  const result = updateResult(second.run, second.jobs, sha, channel);
  // Said before anything can fail: from here on the repository may hold the new files.
  if (result.opened && env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, "updated=true\n");
  if (result.problem) return failed(`Update run ${update}`, result.problem);
  if (!result.opened) {
    log("::notice::This release changes none of the trial repository's caller files");
    return true;
  }

  const since = encodeURIComponent(`>=${second.run.created_at}`);
  const runs = async (query) => (await api("GET", `/actions/workflows/cd.yml/runs?${query}&created=${since}&per_page=50`)).workflow_runs;
  let grace = Number(env.MERGE_TRIES ?? 40); // 10 minutes from passed checks to the merge
  const merged = await until(async () => {
    const push = (await runs(`branch=${encodeURIComponent(branch)}&event=push`)).find(isUpdateMerge);
    if (push) return { push };
    const [checks] = await runs(`branch=${encodeURIComponent(UPDATE_BRANCH)}&event=pull_request`); // the newest
    if (checks?.status !== "completed") return {};
    const { jobs } = await api("GET", `/actions/runs/${checks.id}/jobs?per_page=100`);
    const why = ended(checks, jobs, sha, channel);
    if (why) return { why: `its checks did not pass: ${why}` };
    return grace-- > 0 ? {} : { why: `its checks passed, but it did not merge itself. Update run ${update} says why` };
  }, (m) => m.push || m.why);
  if (!merged?.push) return failed("The update pull request", merged?.why ?? "it did not merge in time");

  log(`The update pull request merged; run ${merged.push.id} deploys it`);
  const third = await finish(merged.push.id);
  const last = third.late ?? verdict(third.run, third.jobs, sha, channel);
  if (last) return failed(`Run ${merged.push.id}, with this release's caller files,`, last);
  log(`::notice::Run ${merged.push.id} deployed with this release's caller files`);
  return true;
}

/** After a failed trial, once vX-next is back: the update workflow puts the earlier caller files back. */
export async function restore(env, log = console.log) {
  const { start } = await signIn(env, log);
  const id = await start("cd-kit-update.yml");
  log(`::warning::The trial repository got this release's caller files. Its update run ${id} puts the earlier ones back, or closes the pull request that still has them. Check that it did. README, When the trial fails.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] === "--restore") {
      await restore(process.env);
    } else {
      const passed = await trial(process.env);
      if (process.env.GITHUB_STEP_SUMMARY) {
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, passed ? "The trial passed.\n" : "The trial failed: the vX tag does not move. README, When the trial fails.\n");
      }
      process.exitCode = passed ? 0 : 1;
    }
  } catch (error) {
    console.log(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
