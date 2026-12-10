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
record = [s for s in load("templates/cd.yml")["gate"]["steps"] if s["name"] != "Require CI success"]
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
# gh api <path> --jq <filter>, answered from files in $FAKE.
[[ "$1" == api && "$3" == --jq ]] || { echo "unexpected: gh $*" >&2; exit 2; }
case $2 in
  repos/o/r/git/commits/*) file=commit ;;
  "repos/o/r/actions/artifacts?name="*) name=${2#*name=}; file=artifacts-${name%%&*}; [[ -e "$FAKE/down" ]] && exit 1
    [[ -e "$FAKE/$file" ]] || echo '{"artifacts":[]}' > "$FAKE/$file" ;;
  repos/o/r/actions/runs/*) file=run-${2##*/} ;;
  *) echo "unexpected path $2" >&2; exit 2 ;;
esac
[[ -e "$FAKE/$file" ]] || exit 1
jq -r "$4" "$FAKE/$file"
GH
chmod +x "$work/bin/gh"

tree=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
vars='{ "CD_TEST_SCRIPTS": "[\"test:db\"]" }'

# A pull request run 7 that checked $tree and $vars, as the gate records it.
setup() {
  export FAKE="$work/fake"
  rm -rf "$FAKE"; mkdir "$FAKE"
  echo "{\"tree\":{\"sha\":\"$tree\"}}" > "$FAKE/commit"
  : > "$work/out"
  env PATH="$work/bin:$PATH" GITHUB_OUTPUT="$work/out" RUNNER_TEMP="$work" REPO=o/r SHA=merge CD_VARS="$vars" bash "$work/record.sh"
  name=$(sed -n 's/^name=//p' "$work/out")
  artifact 1 false
  run pull_request success .github/workflows/cd.yml
}
artifact() { echo "{\"artifacts\":[{\"expired\":$2,\"workflow_run\":{\"id\":7,\"head_repository_id\":$1}}]}" > "$FAKE/artifacts-$name"; }
run() { echo "{\"event\":\"$1\",\"conclusion\":$([[ $2 == null ]] && echo null || echo "\"$2\""),\"path\":\"$3\"}" > "$FAKE/run-7"; }

# expect <answer> <what> [VAR=value...]
expect() {
  local want=$1 what=$2 got; shift 2
  : > "$work/out"
  env PATH="$work/bin:$PATH" GITHUB_OUTPUT="$work/out" GITHUB_SERVER_URL=https://github.com REPO=o/r REPO_ID=1 SHA=main \
    WORKFLOW_REF=o/r/.github/workflows/cd.yml@refs/heads/main ATTEMPT=1 CD_VARS="$vars" "$@" \
    bash "$work/look.sh" > "$work/log" 2>&1 || { fail "$what (exit $?)"; cat "$work/log"; return; }
  got=$(cat "$work/out")
  if [[ "$got" == "checked=$want" ]]; then pass "$what: $want"; else fail "$what: wanted $want, got '$got'"; cat "$work/log"; fi
}

setup; expect true "the same files passed in a pull request"
setup; run pull_request success .github/workflows/cd.yml@refs/pull/3/merge; expect true "a run path that carries its ref"
setup; echo '{"tree":{"sha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}}' > "$FAKE/commit"; expect false "other files"
setup; expect false "a repository variable changed since" CD_VARS='{ "CD_TEST_SCRIPTS": "[]" }'
setup; expect false "Re-run all jobs" ATTEMPT=2
setup; artifact 2 false; expect false "a pull request from a fork"
setup; artifact 1 true; expect false "an expired record"
setup; run pull_request failure .github/workflows/cd.yml; expect false "a run that failed"
setup; run pull_request null .github/workflows/cd.yml; expect false "a run still going"
setup; run push success .github/workflows/cd.yml; expect false "a run no pull request started"
setup; run pull_request success .github/workflows/other.yml; expect false "a run of another workflow file"
setup; rm "$FAKE/run-7"; expect false "a run GitHub does not show"
setup; touch "$FAKE/down"; expect false "GitHub's API fails"
setup; rm "$FAKE/commit"; expect false "the commit cannot be read"

[ "$fails" -eq 0 ] || { echo "$fails test(s) failed"; exit 1; }
echo "all already-checked tests passed"
