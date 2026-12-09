#!/usr/bin/env bash
# Policy tests extract the inline Policy gate script from the reusable workflow.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
wf="$root/.github/workflows/dependabot-auto-merge.yml"
tpl="$root/templates/dependabot-auto-merge.yml"
work=$(mktemp -d)
fails=0

pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }
check() { local n=$1; shift; if "$@"; then pass "$n"; else fail "$n"; fi; }
not() { ! "$@"; }

python3 -I - "$wf" "$work/policy.sh" <<'PY'
import sys, yaml
doc = yaml.safe_load(open(sys.argv[1]))
run = doc["jobs"]["auto-merge"]["steps"][0]["run"]
open(sys.argv[2], "w").write(run)
PY

# run_policy env… → sets $OUT to path of GITHUB_OUTPUT file, prints policy stdout
run_policy() {
  OUT="$work/out-$$"
  : >"$OUT"
  AUTHOR=${AUTHOR-} BASE=${BASE-} GROUP=${GROUP-} UPDATE_TYPE=${UPDATE_TYPE-} \
    BASE_BRANCH=${BASE_BRANCH-main} MAJOR_OK_GROUPS=${MAJOR_OK_GROUPS-} \
    GITHUB_OUTPUT="$OUT" GITHUB_STEP_SUMMARY="" \
    bash "$work/policy.sh"
}

merge_of() { grep -E '^merge=' "$1" | tail -1 | cut -d= -f2; }

BOT='dependabot[bot]'

AUTHOR=$BOT BASE=main GROUP=react UPDATE_TYPE=version-update:semver-minor run_policy >/dev/null
check "patch/minor auto-merge" test "$(merge_of "$OUT")" = true

AUTHOR=$BOT BASE=main GROUP=cloudflare UPDATE_TYPE=version-update:semver-major \
  MAJOR_OK_GROUPS=test,lint run_policy >/dev/null
check "runtime major refused" test "$(merge_of "$OUT")" = false

AUTHOR=$BOT BASE=main GROUP=lint UPDATE_TYPE=version-update:semver-major \
  MAJOR_OK_GROUPS=test,lint run_policy >/dev/null
check "dev-tooling major allowed" test "$(merge_of "$OUT")" = true

AUTHOR=$BOT BASE=release GROUP=react UPDATE_TYPE=version-update:semver-patch run_policy >/dev/null
check "wrong base refused" test "$(merge_of "$OUT")" = false

AUTHOR=hashorva BASE=main GROUP=react UPDATE_TYPE=version-update:semver-patch run_policy >/dev/null
check "non-Dependabot refused" test "$(merge_of "$OUT")" = false

AUTHOR=$BOT BASE=main GROUP=react UPDATE_TYPE=version-update:semver-prerelease run_policy >/dev/null
check "unknown update type refused" test "$(merge_of "$OUT")" = false

check "reusable workflow is workflow_call" grep -q '^on:$' "$wf" && grep -A1 '^on:$' "$wf" | grep -q workflow_call
check "job-level Dependabot if" grep -q 'inputs.author == .dependabot\[bot\].' "$wf"
check "per-PR concurrency uses pr-number input" grep -qF 'inputs.pr-number }}' "$wf"
check "policy inline (no checkout)" not grep -q 'actions/checkout@' "$wf"
check "no setup-node" not grep -q 'setup-node@' "$wf"
check "merge method MERGE via graphql" grep -q 'mergeMethod: "MERGE"' "$wf"
check "tolerates already enabled auto-merge" grep -q 'already.*auto merge' "$wf"
check "template triggers on pull_request" grep -q '^on: pull_request' "$tpl"
check "template metadata uses __RUNS_ON__" grep -q 'runs-on: __RUNS_ON__' "$tpl"
check "template metadata job pull-requests read" python3 -I - "$tpl" <<'PY'
import sys, yaml
doc = yaml.safe_load(open(sys.argv[1]))
perms = doc["jobs"]["metadata"]["permissions"]
assert perms.get("pull-requests") == "read", perms
PY
check "reusable auto-merge job contents and pull-requests write" python3 -I - "$wf" <<'PY'
import sys, yaml
doc = yaml.safe_load(open(sys.argv[1]))
perms = doc["jobs"]["auto-merge"]["permissions"]
assert perms.get("contents") == "write", perms
assert perms.get("pull-requests") == "write", perms
PY
check "template auto-merge job contents and pull-requests write" python3 -I - "$tpl" <<'PY'
import sys, yaml
doc = yaml.safe_load(open(sys.argv[1]))
perms = doc["jobs"]["auto-merge"]["permissions"]
assert perms.get("contents") == "write", perms
assert perms.get("pull-requests") == "write", perms
PY
check "template does not use pull_request_target" not grep -q pull_request_target "$wf" "$tpl"
check "template job if Dependabot" grep -q "dependabot\[bot\]" "$tpl"
check "docs mention cd-catch-up" grep -q 'cd-catch-up' "$wf"

[[ "$fails" -eq 0 ]] || exit 1
echo "all dependabot-auto-merge checks passed"