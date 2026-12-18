#!/usr/bin/env bash
# Tests for the migration-alone check: scripts/migration-alone.mjs (rules, git's output, end to end
# on a real merge commit), then the shape of the migrations job in ci.yml and its wiring in
# templates/cd.yml.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
node --test scripts/migration-alone.test.mjs

python3 -I - .github/workflows/ci.yml templates/cd.yml <<'PY'
import sys, yaml

fails = 0
def check(name, ok):
    global fails
    print(("ok   - " if ok else "FAIL - ") + name)
    fails += 0 if ok else 1

ci_text = open(sys.argv[1]).read()
ci = yaml.safe_load(ci_text)
caller_text = open(sys.argv[2]).read()
caller = yaml.safe_load(caller_text)
on = ci.get("on", ci.get(True))
inputs = on["workflow_call"]["inputs"]
job = ci["jobs"].get("migrations", {})
steps = job.get("steps", [])

check("no pull_request_target", "pull_request_target" not in ci_text + caller_text)
for name in ("migrations-paths", "migrations-allow"):
    spec = inputs.get(name, {})
    check(f"input {name} is an optional string, empty by default (additive for @v0 callers)",
          spec.get("type") == "string" and spec.get("default") == "" and spec.get("required") is not True)
check("the job runs on pull requests only, and only when the repository opts in",
      job.get("if") == "${{ github.event_name == 'pull_request' && inputs.migrations-paths != '' }}")
check("the job runs where the rest of CI runs", job.get("runs-on") == "${{ fromJSON(inputs.runs-on) }}")
check("the job has a time limit", isinstance(job.get("timeout-minutes"), int))

repo = steps[0] if steps else {}
with_ = repo.get("with", {})
check("the first step checks out the pull request's merge commit (no ref) with its parent",
      repo.get("uses", "").startswith("actions/checkout@") and "ref" not in with_
      and "repository" not in with_ and with_.get("fetch-depth") == 2)
check("the checkout keeps no credentials", with_.get("persist-credentials") is False)

kit = next((s for s in steps if s.get("with", {}).get("path") == ".cd-kit"), {})
check("cd-kit's script comes from the exact commit of this workflow",
      kit.get("with", {}).get("repository") == "${{ job.workflow_repository }}"
      and kit.get("with", {}).get("ref") == "${{ job.workflow_sha }}"
      and kit.get("with", {}).get("persist-credentials") is False)

run = next((s for s in steps if "migration-alone.mjs" in s.get("run", "")), {})
env = run.get("env", {})
check("the check step reads the two inputs and the base branch",
      env.get("MIGRATIONS") == "${{ inputs.migrations-paths }}"
      and env.get("ALLOW") == "${{ inputs.migrations-allow }}"
      and env.get("BASE_REF") == "${{ github.base_ref }}")
check("inputs reach the step only through env, never interpolated into the script",
      "${{" not in run.get("run", "x"))
check("every action is pinned to a full commit SHA",
      all(len(s["uses"].split("@")[1].split()[0]) == 40 for s in steps if "uses" in s))

call = caller["jobs"]["ci"].get("with", {})
check("cd.yml passes CD_MIGRATIONS_PATHS and CD_MIGRATIONS_ALLOW to ci.yml",
      call.get("migrations-paths") == "${{ vars.CD_MIGRATIONS_PATHS }}"
      and call.get("migrations-allow") == "${{ vars.CD_MIGRATIONS_ALLOW }}")
check("gate still requires the whole ci call, so a failed check blocks the merge",
      "ci" in caller["jobs"]["gate"]["needs"])

sys.exit(1 if fails else 0)
PY
