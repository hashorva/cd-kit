#!/usr/bin/env bash
# Tests for notify-failure.yml. Extracts the workflow's script and runs it
# against a fake `gh` that serves issues from a file and logs every call.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
wf="$root/.github/workflows/notify-failure.yml"
work=$(mktemp -d)
fails=0

pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }
check() { local n=$1; shift; if "$@"; then pass "$n"; else fail "$n"; fi; }
not() { ! "$@"; }

python3 -I - "$wf" "$work/script.sh" <<'PY'
import sys, yaml
d = yaml.safe_load(open(sys.argv[1]))
open(sys.argv[2], "w").write(d["jobs"]["notify"]["steps"][0]["run"])
PY

mkdir "$work/bin"
cat > "$work/bin/gh" <<'FAKE'
#!/usr/bin/env bash
# gh api [-X M] <path> ... : log the call; serve $ISSUES for GET .../issues.
echo "$*" >> "$CALLS"
args=("$@"); method=GET; path=""
for ((i = 1; i < ${#args[@]}; i++)); do
  case "${args[i]}" in
    -X) method=${args[i+1]} ;;
    repos/*) path=${args[i]} ;;
  esac
done
if [ "$method" = GET ]; then cat "$ISSUES"
elif [ "$method" = POST ] && [ "$path" = "repos/o/r/issues" ]; then echo 42
elif [ "$method" = POST ] && [ "$path" = "repos/o/r/labels" ]; then [ -z "${LABEL_EXISTS:-}" ] || exit 1
fi
FAKE
chmod +x "$work/bin/gh"

# run <conclusion> [branch] [only-branch]: runs the script, leaves calls in $CALLS.
run() {
  : > "$CALLS"
  PATH="$work/bin:$PATH" GH_TOKEN=x REPO=o/r WORKFLOW=cd CONCLUSION=$1 \
    RUN_URL=https://example/run/1 BRANCH=${2:-main} ONLY_BRANCH=${3:-} LABEL=ci-red \
    bash "$work/script.sh" >/dev/null 2>&1
}
export CALLS="$work/calls" ISSUES="$work/issues.json"
marker="<!-- cd-kit:notify-failure workflow=$(printf '%s' cd | base64 | tr -d '\n=') -->"

echo '[]' > "$ISSUES"
run failure
check "failure with no open issue creates one" grep -q 'POST repos/o/r/issues -f title=CI red: cd' "$CALLS"
check "creates the ci-red label first" grep -q 'POST repos/o/r/labels -f name=ci-red' "$CALLS"
check "new issue carries the label" grep -qF 'labels[]=ci-red' "$CALLS"
check "new issue embeds the streak marker" grep -qF "$marker" "$CALLS"

LABEL_EXISTS=1 run failure
check "existing label does not fail the run" grep -q 'POST repos/o/r/issues' "$CALLS"

echo "[{\"number\":7,\"body\":\"x $marker\"}]" > "$ISSUES"
run failure
check "repeat failure comments on the open issue" grep -q 'POST repos/o/r/issues/7/comments' "$CALLS"
check "repeat failure opens no second issue" not grep -q 'POST repos/o/r/issues -f' "$CALLS"

run timed_out
check "timed_out counts as a failure" grep -q 'issues/7/comments' "$CALLS"

run success
check "success comments on the open issue" grep -q 'POST repos/o/r/issues/7/comments' "$CALLS"
check "success closes the open issue" grep -q 'PATCH repos/o/r/issues/7 -f state=closed' "$CALLS"

echo "[{\"number\":8,\"body\":\"other streak\"},{\"number\":9,\"pull_request\":{},\"body\":\"$marker\"}]" > "$ISSUES"
run failure
check "another workflow's issue and pull requests are not matched" grep -q 'POST repos/o/r/issues -f' "$CALLS"

echo '[]' > "$ISSUES"
run success
check "success with no open issue writes nothing" not grep -qE 'POST|PATCH' "$CALLS"

for c in cancelled skipped neutral; do
  run "$c"
  check "$c changes nothing" not grep -qE 'POST|PATCH|api' "$CALLS"
done

run failure feature main
check "other branch is ignored when only-branch is set" not grep -qE 'POST|PATCH|api' "$CALLS"
run failure main main
check "matching branch is tracked" grep -q 'POST repos/o/r/issues -f' "$CALLS"

[ "$fails" -eq 0 ] || { echo "$fails test(s) failed"; exit 1; }
echo "all tests passed"
