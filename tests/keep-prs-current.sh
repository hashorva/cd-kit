#!/usr/bin/env bash
# Tests for keep-prs-current.yml: the script against real git repositories and a
# fake GitHub, and the shape of the workflow and of its caller file.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"

node --test scripts/keep-prs-current.test.mjs

python3 -I - <<'PY'
import re, yaml

raw = open(".github/workflows/keep-prs-current.yml").read()
flow = yaml.safe_load(raw)
call = flow[True]["workflow_call"]
assert call["secrets"]["token"]["required"] is False
assert call["secrets"]["APP_PRIVATE_KEY"]["required"] is False
# Callers of an older release pass no prefixes, and grant no permission.
assert call["inputs"]["branch-prefixes"]["default"] == "cursor/,claude/,codex/"
assert call["inputs"]["runs-on"]["default"] == '"ubuntu-latest"'
assert flow["permissions"] == {} and "permissions" not in flow["jobs"]["update"]
steps = flow["jobs"]["update"]["steps"]
assert steps[0]["if"] == "inputs.app-client-id != ''"
assert steps[-1]["env"]["GH_TOKEN"] == "${{ steps.app.outputs.token || secrets.token }}", "never GITHUB_TOKEN: its pushes start no CI"
assert steps[1]["with"]["persist-credentials"] is False
assert flow["concurrency"]["group"].endswith("-${{ github.event.pull_request.number || github.ref }}"), "no pull request may cancel the run of another one, or the updates after a push"
assert steps[-1]["env"]["READY"] == "${{ github.event.action != 'synchronize' && github.event.pull_request.number || '' }}", "a new commit is no reason to push on top of it"
assert steps[-1]["env"]["APP_SLUG"] == "${{ steps.app.outputs.app-slug }}"
assert flow["concurrency"]["cancel-in-progress"] == "${{ github.event_name != 'pull_request' }}"
print("ok   - workflow contract")

text = open("templates/cd-keep-prs-current.yml").read()
caller = yaml.safe_load(text)
assert set(caller[True]) == {"push", "pull_request", "workflow_dispatch"}
assert "synchronize" in caller[True]["pull_request"]["types"] and "ready_for_review" in caller[True]["pull_request"]["types"]
job = caller["jobs"]["update"]
assert job["with"]["branch-prefixes"] == "*"
assert "CD_RUNS_ON" in job["with"]["runs-on"]
assert job["with"]["production-branch"] == "__BRANCH__"
assert steps[-1]["env"]["PRODUCTION_BRANCH"] == "${{ inputs.production-branch || github.event_name == 'push' && github.ref_name || '' }}", "older callers do not name the branch"

# The condition of the caller, evaluated as GitHub would.
def starts(event, action="", draft=False, labels=(), fork=False, user="someone"):
    code = re.sub(r"\s+", " ", job["if"]).strip()
    code = code.replace("contains(github.event.pull_request.labels.*.name, 'needs-merge')", repr("needs-merge" in labels))
    code = code.replace("github.event.pull_request.head.repo.full_name == github.repository", repr(not fork))
    code = code.replace("github.event.pull_request.user.login", repr(user)).replace("!github.event.pull_request.draft", repr(not draft))
    code = code.replace("github.event_name", repr(event)).replace("github.event.action", repr(action)).replace("||", " or ").replace("&&", " and ")
    assert "github." not in code, code
    return eval(code)

assert starts("push") and starts("workflow_dispatch")
assert starts("pull_request", "ready_for_review") and starts("pull_request", "opened")
assert not starts("pull_request", "opened", draft=True)
assert not starts("pull_request", "synchronize"), "a commit alone starts nothing"
assert starts("pull_request", "synchronize", labels=["needs-merge"]) and starts("pull_request", "synchronize", draft=True, labels=["needs-merge"])
assert not starts("pull_request", "ready_for_review", fork=True, labels=["needs-merge"])
assert not starts("pull_request", "opened", user="dependabot[bot]", labels=["needs-merge"])
print("ok   - the caller starts it after a push, when a pull request is ready, and to take the label away")

for name in (raw, text):
    assert "pull_request_target" not in name
for name in ("scripts/keep-prs-current.mjs", ".github/workflows/keep-prs-current.yml", "templates/cd-keep-prs-current.yml"):
    assert not re.search(r"@(cursor|claude|codex)\b", open(name).read(), re.I), f"{name} calls an AI"
print("ok   - nothing calls an AI")
PY
