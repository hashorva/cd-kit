#!/usr/bin/env bash
# Tests for keep-prs-current.yml. Extracts the workflow's script and runs it
# against a fake `gh` that serves PRs from a file and logs every call.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
wf="$root/.github/workflows/keep-prs-current.yml"
work=$(mktemp -d)
fails=0

pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }
check() { local n=$1; shift; if "$@"; then pass "$n"; else fail "$n"; fi; }
not() { ! "$@"; }

python3 -I - "$wf" "$work/script.sh" <<'PY'
import sys, yaml
d = yaml.safe_load(open(sys.argv[1]))
open(sys.argv[2], "w").write(next(s["run"] for s in d["jobs"]["update"]["steps"] if "run" in s))
PY

mkdir "$work/bin"
cat > "$work/bin/gh" <<'FAKE'
#!/usr/bin/env bash
# gh api [-X M] <path> ... : log the call and serve fixtures.
#   GET  repos/o/r/pulls          -> $PULLS
#   GET  .../compare/...          -> behind_by from $BEHIND
#   GET  .../issues/N             -> labels from $LABELS_JSON
#   PUT  .../update-branch        -> fails with HTTP 422 if $CONFLICT, 500 if $BROKEN
#   GET  .../labels/needs-merge   -> fails (404) unless $LABEL_EXISTS
echo "$*" >> "$CALLS"
args=("$@"); method=GET; path=""; jqf=""
for ((i = 1; i < ${#args[@]}; i++)); do
  case "${args[i]}" in
    -X) method=${args[i+1]} ;;
    --jq) jqf=${args[i+1]} ;;
    repos/*) path=${args[i]} ;;
  esac
done
case "$method $path" in
  "GET repos/o/r/pulls") if [[ "$*" == *"page=1"* ]]; then cat "$PULLS"; else echo '[]'; fi ;;
  "GET repos/o/r/compare/"*) echo "${BEHIND:-1}" ;;
  "GET repos/o/r/issues/"*) echo "{\"labels\":${LABELS_JSON:-[]}}" | jq "$jqf" ;;
  "PUT "*"/update-branch")
    if [ -n "${CONFLICT:-}" ]; then echo "gh: merge conflict (HTTP 422)" >&2; exit 1; fi
    if [ -n "${BROKEN:-}" ]; then echo "gh: boom (HTTP 500)" >&2; exit 1; fi ;;
  "GET repos/o/r/labels/needs-merge") [ -n "${LABEL_EXISTS:-}" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; } ;;
esac
FAKE
chmod +x "$work/bin/gh"

export CALLS="$work/calls" PULLS="$work/pulls.json"
# run [prefixes]: runs the script; leaves calls in $CALLS, status in $RC.
run() {
  : > "$CALLS"
  RC=0
  PATH="$work/bin:$PATH" GH_TOKEN=${TOKEN-x} REPO=o/r PREFIXES=${1-cursor/,claude/,codex/} \
    bash "$work/script.sh" >"$work/out" 2>&1 || RC=$?
}
pr() { # number ref [draft] [head-repo]
  jq -n --argjson n "$1" --arg ref "$2" --argjson d "${3:-false}" --arg hr "${4:-o/r}" \
    '{number:$n,draft:$d,head:{ref:$ref,sha:"sha\($n)",repo:{full_name:$hr}},base:{ref:"main",repo:{full_name:"o/r"}}}'
}
put() { jq -s '.' > "$PULLS"; }

{ pr 1 cursor/a; pr 2 claude/b; pr 3 codex/c; pr 4 feature/d; pr 5 cursor/e true; pr 6 cursor/f false other/fork; } | put
run
check "agent PRs are updated" grep -q 'PUT repos/o/r/pulls/1/update-branch -f expected_head_sha=sha1' "$CALLS"
check "claude/ and codex/ are updated" grep -q 'pulls/3/update-branch' "$CALLS"
check "non-agent branch is skipped" not grep -q 'pulls/4/' "$CALLS"
check "draft PR is skipped" not grep -q 'pulls/5/' "$CALLS"
check "fork PR is skipped" not grep -q 'pulls/6/' "$CALLS"
check "run succeeds" test "$RC" -eq 0

run 'claude/'
check "prefix input narrows the set" not grep -q 'pulls/1/update-branch' "$CALLS"
check "prefix input still matches" grep -q 'pulls/2/update-branch' "$CALLS"
run ' cursor/ , codex/ ,'
check "prefixes are trimmed and empties ignored" grep -q 'pulls/3/update-branch' "$CALLS"

pr 1 cursor/a | put
BEHIND=0 run
check "up to date PR is not updated" not grep -q 'update-branch' "$CALLS"
BEHIND=0 LABELS_JSON='[{"name":"needs-merge"}]' run
check "up to date PR loses stale label" grep -q 'DELETE repos/o/r/issues/1/labels/needs-merge' "$CALLS"
LABELS_JSON='[{"name":"needs-merge"}]' run
check "successful update removes label" grep -q 'DELETE repos/o/r/issues/1/labels/needs-merge' "$CALLS"

CONFLICT=1 run
check "conflict creates the label" grep -q 'POST repos/o/r/labels -f name=needs-merge' "$CALLS"
check "conflict adds the label" grep -q 'POST repos/o/r/issues/1/labels' "$CALLS"
check "conflict comments once with marker" grep -qF 'keep-prs-current-needs-merge' "$CALLS"
bt='`'
check "conflict comment text is intact" grep -qF "conflicts with ${bt}main${bt} after an automatic" "$CALLS"
check "conflict is not a failure" test "$RC" -eq 0
CONFLICT=1 LABEL_EXISTS=1 run
check "existing label is not recreated" not grep -q 'POST repos/o/r/labels -f' "$CALLS"
CONFLICT=1 LABELS_JSON='[{"name":"needs-merge"}]' run
check "already-labelled conflict does not comment again" not grep -q 'comments' "$CALLS"

BROKEN=1 run
check "other API errors fail the run" test "$RC" -ne 0

TOKEN='' run
check "empty token skips without failing" test "$RC" -eq 0
check "empty token makes no API calls" test ! -s "$CALLS"

# Workflow contract: App first, optional PAT, defaulted inputs, no pull_request_target.
if python3 -I - "$wf" <<'PY'
import sys, yaml
d = yaml.safe_load(open(sys.argv[1]))
c = d[True]["workflow_call"]
assert c["secrets"]["token"]["required"] is False
assert c["secrets"]["APP_PRIVATE_KEY"]["required"] is False
assert c["inputs"]["branch-prefixes"]["default"] == "cursor/,claude/,codex/"
assert c["inputs"]["runs-on"]["default"] == '"ubuntu-latest"'
steps = d["jobs"]["update"]["steps"]
assert steps[0]["if"] == "inputs.app-client-id != ''"
assert steps[1]["env"]["GH_TOKEN"] == "${{ steps.app.outputs.token || secrets.token }}"
assert "pull_request_target" not in open(sys.argv[1]).read()
PY
then pass "workflow contract"; else fail "workflow contract"; fi

[ "$fails" -eq 0 ] || { echo "$fails failed"; exit 1; }
echo "all passed"
