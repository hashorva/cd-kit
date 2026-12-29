#!/usr/bin/env bash
# Tests for the weekly scorecard: scripts/scorecard.mjs, and the names of jobs and steps it
# reads. GitHub shows only names, so a renamed step would quietly count as zero.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
fails=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }
check() {
  local name=$1; shift
  if "$@"; then pass "$name"; else fail "$name"; fi
}

deploy=.github/workflows/deploy-cloudflare.yml
constant() { sed -n "s/^\(export \)\{0,1\}const $1 = \"\(.*\)\";\$/\2/p" scripts/scorecard.mjs; }

rollback=$(constant ROLLBACK_STEP)
check "deploy-cloudflare.yml has the step that marks a rollback" grep -qxF "      - name: $rollback" "$deploy"
check "deploy-cloudflare.yml has the step of the repository's own script" grep -qxF "      - name: $(constant OWN_SCRIPT)" "$deploy"
check "the step comes right after the dark deploy" \
  test "$(grep -E '^      - name: ' "$deploy" | grep -A1 'name: Dark deploy$' | tail -1)" = "      - name: $rollback"
condition=$(grep -A1 -xF "      - name: $rollback" "$deploy" | tail -1)
for action in rolled-back rollback-failed; do
  check "dark-deploy.mjs still says $action" grep -qF "action: \"$action\"" scripts/dark-deploy.mjs
  check "the step runs for $action" grep -qF "steps.dark.outputs.action == '$action'" <<<"$condition"
done
check "the deploy job is called deploy, in the reusable workflow" grep -qxE '  deploy:' "$deploy"
for job in ci review gate deploy release; do
  check "cd.yml has the job $job" grep -qxF "  $job:" templates/cd.yml
done
# What the caller grants has to be what the reusable workflow asks for, or GitHub refuses the run.
asked() { awk '/^    permissions:$/{on=1; next} on && /^      [a-z-]+: /{print $1 $2; next} {on=0}' "$1" | sort; }
check "the caller grants what scorecard.yml asks for" \
  test "$(asked .github/workflows/scorecard.yml)" = "$(asked templates/cd-scorecard.yml)"

echo "running scorecard.mjs unit tests"
node --test scripts/scorecard.test.mjs

[ "$fails" -eq 0 ] || { echo "$fails test(s) failed"; exit 1; }
echo "all scorecard tests passed"
