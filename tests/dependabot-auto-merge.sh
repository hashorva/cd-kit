#!/usr/bin/env bash
# Policy tests and workflow sanity for dependabot-auto-merge.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
wf="$root/.github/workflows/dependabot-auto-merge.yml"
tpl="$root/templates/dependabot-auto-merge.yml"
fails=0

pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }
check() { local n=$1; shift; if "$@"; then pass "$n"; else fail "$n"; fi; }
not() { ! "$@"; }

node --test "$root/scripts/dependabot-automerge.test.mjs"

check "reusable workflow is workflow_call" grep -q '^on:$' "$wf" && grep -A1 '^on:$' "$wf" | grep -q workflow_call
check "job-level Dependabot if" grep -q 'inputs.author == .dependabot\[bot\].' "$wf"
check "per-PR concurrency uses pr-number input" grep -q 'dependabot-auto-merge-\${{ github.repository }}-\${{ inputs.pr-number }}' "$wf"
check "persist-credentials false on policy checkout" grep -q 'persist-credentials: false' "$wf"
check "sparse-checkout policy script only" grep -q 'sparse-checkout: scripts/dependabot-automerge.mjs' "$wf"
check "merge method MERGE via graphql" grep -q 'mergeMethod: "MERGE"' "$wf"
check "tolerates already enabled auto-merge" grep -q 'already.*auto merge' "$wf"
check "template triggers on pull_request" grep -q '^on: pull_request' "$tpl"
check "template does not use pull_request_target" not grep -q pull_request_target "$wf" "$tpl"
check "template job if Dependabot" grep -q "dependabot\[bot\]" "$tpl"
check "docs mention cd-catch-up" grep -q 'cd-catch-up' "$wf"

[[ "$fails" -eq 0 ]] || exit 1
echo "all dependabot-auto-merge checks passed"