#!/usr/bin/env bash
# Tests for the check that runs a feature's tests with its flag on and off: scripts/flag-tests.mjs, then the
# shape of its two jobs in ci.yml.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
node --test scripts/flag-tests.test.mjs

python3 -I - .github/workflows/ci.yml templates/cd.yml <<'PY'
import re, sys, yaml

fails = 0
def check(name, ok):
    global fails
    print(("ok   - " if ok else "FAIL - ") + name)
    fails += 0 if ok else 1

ci = yaml.safe_load(open(sys.argv[1]))
caller = yaml.safe_load(open(sys.argv[2]))
which, flag = ci["jobs"]["which-flag"], ci["jobs"]["flag"]
condition = " ".join(which["if"].split())
steps = {s.get("id") or s.get("name") or s["uses"].split("@")[0]: s for s in which["steps"]}
kit = next(s for s in which["steps"] if s.get("with", {}).get("path") == ".cd-kit")

check("only a pull request is asked, never a bot's, and not when its files already passed",
      all(part in condition for part in ("github.event_name == 'pull_request' &&", "&& !inputs.build-only &&",
                                         "github.event.pull_request.user.type != 'Bot' &&")))
check("only a description with the word flag needs the job (GitHub ignores the case)",
      condition.endswith("&& contains(github.event.pull_request.body, 'flag') }}"))
check("no other condition can skip a pull request that names a flag", condition.count("&&") == 3 and "||" not in condition)
check("cd-kit's script comes from the exact commit of this workflow",
      kit["with"]["repository"] == "${{ job.workflow_repository }}" and kit["with"]["ref"] == "${{ job.workflow_sha }}")
check("the flags go from the first job to the second",
      which["outputs"] == {"flags": "${{ steps.which.outputs.flags }}"} and flag["needs"] == "which-flag"
      and flag["strategy"]["matrix"] == {"flag": "${{ fromJSON(needs.which-flag.outputs.flags) }}"})
check("without a flag there is no second job", flag["if"] == "${{ needs.which-flag.outputs.flags != '[]' }}")
check("one flag that fails does not stop the test of another", flag["strategy"]["fail-fast"] is False)
check("the script finds package.json in the working directory",
      steps["which"]["env"] == {"REPO_DIR": ".", "APP_DIR": "${{ inputs.working-directory }}"})

# The feature's tests get what the other test scripts get.
shared = [s for s in ci["jobs"]["tests"]["steps"][:-1]]
check("the second job installs and sets up as the jobs of test-scripts do", flag["steps"][:len(shared)] == shared)
check("cd-kit's scripts are loaded after the installation", flag["steps"][len(shared)] == kit)
run = flag["steps"][-1]
check("the step takes cd-kit's folder out of the repository before it tests",
      re.search(r"^mv .*/\.cd-kit\" .*\nnode \"\$RUNNER_TEMP/cd-kit/scripts/flag-tests\.mjs\" run$", run["run"].strip()) is not None)
check("the flag's name reaches the step through env only",
      run["env"]["FLAG"] == "${{ matrix.flag }}" and "${{" not in run["run"] + steps["which"]["run"])
for name, job in (("which-flag", which), ("flag", flag)):
    check(f"{name}: runs where the rest of CI runs, with a time limit and no permissions of its own",
          job["runs-on"] == "${{ fromJSON(inputs.runs-on) }}" and isinstance(job["timeout-minutes"], int) and "permissions" not in job)
    check(f"{name}: a failure counts", "continue-on-error" not in str(job))
check("no secret reaches CI", "secrets" not in caller["jobs"]["ci"] and "secrets." not in open(sys.argv[1]).read())
check("gate waits for CI", "ci" in caller["jobs"]["gate"]["needs"])
sys.exit(1 if fails else 0)
PY
