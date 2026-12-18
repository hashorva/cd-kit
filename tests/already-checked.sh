#!/usr/bin/env bash
# Behaviour tests for already-checked.yml and the record the gate of templates/cd.yml
# leaves for it: both scripts run as they are in the workflows, against a fake gh.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fails=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }

python3 -I - "$root" "$work" <<'PY'
import sys, yaml
root, work = sys.argv[1:]
load = lambda p: yaml.safe_load(open(f"{root}/{p}"))["jobs"]
record = [s for s in load("templates/cd.yml")["gate"]["steps"] if not s["name"].startswith("Require ")]
assert [s["name"] for s in record] == ["Name the files CI checked", "Record them"]
assert all(s["continue-on-error"] is True for s in record), "a missing record must not fail the gate"
assert record[0]["if"] == "github.event_name == 'pull_request'"
assert load(".github/workflows/self-test.yml")["e2e-record"]["steps"][1:] == record, "self-test.yml records as cd.yml does"
open(f"{work}/record.sh", "w").write(record[0]["run"])
open(f"{work}/look.sh", "w").write(load(".github/workflows/already-checked.yml")["look"]["steps"][0]["run"])

jobs = load("templates/cd.yml")
assert jobs["checked"]["if"] == "github.event_name != 'pull_request' && github.ref == 'refs/heads/__BRANCH__'"
assert jobs["ci"]["with"]["build-only"] == "${{ needs.checked.outputs.checked == 'true' }}"
assert jobs["ci"]["if"] == "${{ !cancelled() }}", "CI runs when `checked` is skipped or fails"
ci = load(".github/workflows/ci.yml")
gated = {s["name"] for s in ci["ci"]["steps"] if "!inputs.build-only" in str(s.get("if"))}
assert gated == {"Lint", "Typecheck", "Test"}, gated
assert "!inputs.build-only" in ci["tests"]["if"]
PY
pass "cd.yml, ci.yml and self-test.yml are wired together"

mkdir "$work/bin"
cat > "$work/bin/gh" <<'GH'
#!/usr/bin/env bash
# gh api <path> [--jq <filter>], answered from files in $FAKE. DOWN names one that fails.
[[ "$1" == api ]] || { echo "unexpected: gh $*" >&2; exit 2; }
case $2 in
  repos/o/r/git/commits/*) file=commit ;;
  "repos/o/r/commits/$MAIN/pulls") file=pulls ;;
  "repos/o/r/actions/workflows/cd.yml/runs?event=pull_request&head_sha=$HEAD_SHA&"*) file=runs ;;
  "repos/o/r/actions/artifacts?name="*) file=records; name=${2#*name=}; name=${name%%&*} ;;
  *) echo "unexpected path $2" >&2; exit 2 ;;
esac
[[ "${DOWN:-}" != "$file" ]] || exit 1
if [[ $file == records && ! -e "$FAKE/$name" ]]; then echo '{"artifacts":[]}'
elif [[ $file == records ]]; then cat "$FAKE/$name"
elif [[ "${3:-}" == --jq ]]; then jq -r "$4" "$FAKE/$file"
else cat "$FAKE/$file"; fi
GH
chmod +x "$work/bin/gh"

tree=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
export MAIN=cccccccccccccccccccccccccccccccccccccccc HEAD_SHA=dddddddddddddddddddddddddddddddddddddddd
vars='{ "CD_TEST_SCRIPTS": "[\"test:db\"]" }'
merged='"2026-12-10T00:00:00Z"'

# Pull request run 7 checked $tree and $vars, as the gate records it; its merge made $MAIN.
setup() {
  FAKE=$(mktemp -d "$work/fake.XXXXXX")
  export FAKE
  echo "{\"tree\":{\"sha\":\"$tree\"}}" > "$FAKE/commit"
  : > "$work/out"
  env PATH="$work/bin:$PATH" GITHUB_OUTPUT="$work/out" RUNNER_TEMP="$work" REPO=o/r SHA=merge CD_VARS="$vars" bash "$work/record.sh"
  name=$(sed -n 's/^name=//p' "$work/out")
  record 7 false
  pull "$MAIN" main 1 "$merged"
  runs '{"id":7,"conclusion":"success"}'
}
record() { echo "{\"artifacts\":[{\"expired\":$2,\"workflow_run\":{\"id\":$1}}]}" > "$FAKE/$name"; }
# pull <merge commit> <base branch> <head repository id> <merged_at>
pull() { echo "[{\"merged_at\":$4,\"merge_commit_sha\":\"$1\",\"base\":{\"ref\":\"$2\"},\"head\":{\"sha\":\"$HEAD_SHA\",\"repo\":{\"id\":$3}}}]" > "$FAKE/pulls"; }
runs() { echo "{\"workflow_runs\":[$1]}" > "$FAKE/runs"; }

# expect <answer> <what> [VAR=value...]
expect() {
  local want=$1 what=$2 got; shift 2
  : > "$work/out"
  env PATH="$work/bin:$PATH" GITHUB_OUTPUT="$work/out" GITHUB_SERVER_URL=https://github.com REPO=o/r REPO_ID=1 SHA="$MAIN" BRANCH=main \
    WORKFLOW_REF=o/r/.github/workflows/cd.yml@refs/heads/main ATTEMPT=1 CD_VARS="$vars" "$@" \
    bash -e "$work/look.sh" > "$work/log" 2>&1 || { fail "$what (exit $?)"; cat "$work/log"; return; }
  got=$(cat "$work/out")
  if [[ "$got" == "checked=$want" ]]; then pass "$what: $want"; else fail "$what: wanted $want, got '$got'"; cat "$work/log"; fi
}

setup; expect true "the merged pull request passed with the same files"
setup; runs '{"id":6,"conclusion":"success"},{"id":7,"conclusion":"success"}'; expect true "two runs of its last commit, both passed"
setup; echo '{"tree":{"sha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}}' > "$FAKE/commit"; expect false "other files"
setup; expect false "a repository variable changed since" CD_VARS='{ "CD_TEST_SCRIPTS": "[]" }'
setup; expect false "Re-run all jobs" ATTEMPT=2
setup; record 8 false; expect false "a record from another pull request"
setup; record 7 true; expect false "an expired record"
setup; echo '[]' > "$FAKE/pulls"; expect false "a push without a pull request"
setup; pull "$MAIN" main 2 "$merged"; expect false "a pull request from a fork"
setup; pull "$MAIN" other 1 "$merged"; expect false "a pull request into another branch"
setup; pull "$HEAD_SHA" main 1 "$merged"; expect false "a pull request merged as another commit"
setup; pull "$MAIN" main 1 null; expect false "a pull request that is not merged"
setup; runs '{"id":7,"conclusion":"failure"}'; expect false "its run failed"
setup; runs '{"id":7,"conclusion":null}'; expect false "its run is still going"
setup; runs '{"id":6,"conclusion":"failure"},{"id":7,"conclusion":"success"}'; expect false "another run of its last commit failed"
setup; runs ''; expect false "no run of its last commit"
for file in commit pulls runs records; do setup; expect false "GitHub does not answer ($file)" DOWN="$file"; done

[ "$fails" -eq 0 ] || { echo "$fails test(s) failed"; exit 1; }
echo "all already-checked tests passed"
