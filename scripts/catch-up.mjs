#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

/** @param {string | undefined} workflow @param {string | undefined} workflows */
export function parseWorkflows(workflow, workflows) {
  const fromList = (workflows ?? "")
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (fromList.length > 0) return fromList;
  const single = (workflow ?? "").trim();
  if (single) return [single];
  throw new Error("workflow or workflows is required");
}

// Reconcile the current branch head only. A dispatched full deploy includes all
// earlier merges; replaying historical commits would deploy stale snapshots.
export async function catchUp({ api, repository, branch, workflow, workflows }) {
  if (!repository || !branch) {
    throw new Error("repository and branch are required");
  }
  const names = parseWorkflows(workflow, workflows);
  const base = `/repos/${repository}`;
  const ref = encodeURIComponent(branch);
  const { sha } = await api("GET", `${base}/commits/${ref}`);
  if (!/^[a-f0-9]{40}$/.test(sha ?? "")) {
    throw new Error("Branch head response has no valid commit SHA");
  }
  const dispatches = [];
  for (const wf of names) {
    const runsPath = `${base}/actions/workflows/${encodeURIComponent(wf)}/runs`;
    const query = new URLSearchParams({
      branch,
      head_sha: sha,
      per_page: "1",
    });
    const result = await api("GET", `${runsPath}?${query}`);
    const count =
      typeof result.total_count === "number"
        ? result.total_count
        : Array.isArray(result.workflow_runs)
          ? result.workflow_runs.length
          : NaN;
    if (!Number.isFinite(count)) {
      throw new Error("Workflow runs response has no total_count");
    }
    // Any event counts, including failed runs: recovery of missing events only,
    // never an automatic retry of a red suite.
    if (count > 0) continue;
    await api(
      "POST",
      `${base}/actions/workflows/${encodeURIComponent(wf)}/dispatches`,
      { ref: branch },
    );
    dispatches.push(wf);
  }
  return {
    dispatched: dispatches.length > 0,
    sha,
    workflows: dispatches,
  };
}

// Poll PR state, not the completed run's conclusion: it may be a stale run.
// Once merged, reconcile the latest main head, including subsequent merges.
export async function reconcile({
  eventName,
  event,
  api,
  repository,
  branch,
  workflow,
  workflows,
  sleep = setTimeout,
  attempts = 16,
}) {
  const options = { api, repository, branch, workflow, workflows };
  if (eventName === "workflow_dispatch") return catchUp(options);
  const run = event?.workflow_run;
  if (
    eventName !== "workflow_run" ||
    run?.event !== "pull_request" ||
    run.actor?.login !== "dependabot[bot]"
  ) {
    return { dispatched: false, reason: "unrelated event" };
  }
  const base = `/repos/${repository}`;
  const pulls = run.pull_requests?.length
    ? run.pull_requests
    : await api("GET", `${base}/commits/${run.head_sha}/pulls`);
  if (!Array.isArray(pulls)) throw new Error("Invalid associated PR response");
  const pull = pulls.find((pr) => pr.base?.ref === branch);
  if (!pull) return { dispatched: false, reason: "no associated target PR" };
  for (let attempt = 0; attempt < attempts; attempt++) {
    const pr = await api("GET", `${base}/pulls/${pull.number}`);
    if (pr.base?.ref !== branch || pr.base?.repo?.full_name !== repository) {
      return {
        dispatched: false,
        reason: "PR targets another branch or repository",
      };
    }
    if (pr.merged) {
      const comparison = await api(
        "GET",
        `${base}/compare/${pr.merge_commit_sha}...${encodeURIComponent(branch)}`,
      );
      if (["ahead", "identical"].includes(comparison.status)) {
        return catchUp(options);
      }
    } else {
      if (pr.state === "closed" || !pr.auto_merge) {
        return { dispatched: false, reason: "PR will not auto-merge" };
      }
      const query = new URLSearchParams({
        head_sha: pr.head.sha,
        event: "pull_request",
        per_page: "100",
      });
      const runs = await api("GET", `${base}/actions/runs?${query}`);
      if (!Array.isArray(runs.workflow_runs)) {
        throw new Error("Invalid PR runs response");
      }
      if (
        runs.workflow_runs.some((r) =>
          [
            "failure",
            "cancelled",
            "timed_out",
            "action_required",
            "startup_failure",
          ].includes(r.conclusion),
        )
      ) {
        return { dispatched: false, reason: "PR checks failed" };
      }
    }
    if (attempt + 1 < attempts) await sleep(20_000);
  }
  return { dispatched: false, reason: "merge wait expired" };
}

export async function githubApi(method, path, body) {
  if (!process.env.GH_TOKEN) throw new Error("GH_TOKEN is required");
  const response = await fetch(
    `${process.env.GITHUB_API_URL || "https://api.github.com"}${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${process.env.GH_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
  if (!response.ok) {
    throw new Error(`GitHub API ${method} failed (${response.status})`);
  }
  return response.status === 204 ? undefined : response.json();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dispatchOnly = process.env.CATCH_UP_DISPATCH_ONLY === "1";
  const result = dispatchOnly
    ? await catchUp({
        api: githubApi,
        repository: process.env.GITHUB_REPOSITORY,
        branch: process.env.CATCH_UP_BRANCH || "main",
        workflow: process.env.CATCH_UP_WORKFLOW || "cd.yml",
        workflows: process.env.CATCH_UP_WORKFLOWS,
      })
    : await reconcile({
        eventName: process.env.GITHUB_EVENT_NAME,
        event: JSON.parse(
          readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"),
        ),
        api: githubApi,
        repository: process.env.GITHUB_REPOSITORY,
        branch: process.env.CATCH_UP_BRANCH || "main",
        workflow: process.env.CATCH_UP_WORKFLOW || "cd.yml",
        workflows: process.env.CATCH_UP_WORKFLOWS,
      });
  if (result.reason) {
    console.log(result.reason);
  } else if (result.dispatched) {
    const names = result.workflows?.join(", ") || result.workflow || "workflows";
    console.log(`Dispatched ${names} for ${result.sha}`);
  } else {
    console.log(`Runs already exist for ${result.sha}`);
  }
}