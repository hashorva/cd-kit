import assert from "node:assert/strict";
import { test } from "node:test";
import { catchUp, parseWorkflows } from "./catch-up.mjs";

const sha = "a".repeat(40);
const baseOptions = {
  repository: "owner/repo",
  branch: "main",
  workflow: "cd.yml",
};

function fixture(runCounts = {}) {
  const calls = [];
  return {
    calls,
    api: async (method, path, body) => {
      calls.push({ method, path, body });
      if (path.includes("/commits/")) return { sha };
      if (method === "POST") return;
      const match = path.match(/workflows\/([^/]+)\/runs/);
      const wf = match ? decodeURIComponent(match[1]) : "";
      const url = new URL(path, "https://api.github.com");
      assert.equal(url.searchParams.get("head_sha"), sha);
      assert.equal(url.searchParams.get("branch"), "main");
      assert.equal(url.searchParams.get("event"), null);
      return { total_count: runCounts[wf] ?? 0, workflow_runs: [] };
    },
  };
}

test("parseWorkflows prefers workflows list over single workflow", () => {
  assert.deepEqual(parseWorkflows("cd.yml", "a.yml\nb.yml"), ["a.yml", "b.yml"]);
  assert.deepEqual(parseWorkflows("cd.yml", ""), ["cd.yml"]);
});

test("tip already has a run dispatches nothing", async () => {
  const f = fixture({ "cd.yml": 1 });
  const result = await catchUp({ ...baseOptions, api: f.api });
  assert.equal(result.dispatched, false);
  assert.equal(f.calls.some((c) => c.method === "POST"), false);
});

test("no run dispatches once per workflow", async () => {
  const f = fixture();
  assert.deepEqual(await catchUp({ ...baseOptions, api: f.api }), {
    dispatched: true,
    sha,
    workflows: ["cd.yml"],
  });
  assert.deepEqual(
    f.calls.filter((c) => c.method === "POST"),
    [
      {
        method: "POST",
        path: "/repos/owner/repo/actions/workflows/cd.yml/dispatches",
        body: { ref: "main" },
      },
    ],
  );
});

test("three workflows with no runs yields three dispatches", async () => {
  const f = fixture();
  const list = "cd.yml\ndeploy.yml\nkeep-prs-current.yml";
  const result = await catchUp({
    ...baseOptions,
    workflows: list,
    api: f.api,
  });
  assert.equal(result.dispatched, true);
  assert.deepEqual(result.workflows, [
    "cd.yml",
    "deploy.yml",
    "keep-prs-current.yml",
  ]);
  assert.equal(f.calls.filter((c) => c.method === "POST").length, 3);
});

test("failed run on tip suppresses dispatch for that workflow", async () => {
  const f = fixture({ "cd.yml": 1 });
  assert.equal(
    (await catchUp({ ...baseOptions, api: f.api })).dispatched,
    false,
  );
});