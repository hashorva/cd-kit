#!/usr/bin/env bash
# Behaviour tests for scripts/catch-up.mjs (dispatch dedupe and multi-workflow).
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

check "catch-up.yml installs Node before catch-up.mjs" \
  awk '/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce/{found=1} /catch-up\.mjs/{if (found) ok=1} END{exit !ok}' \
    .github/workflows/catch-up.yml
check "cd-catch-up-event.yml installs Node before catch-up.mjs" \
  awk '/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce/{found=1} /catch-up\.mjs/{if (found) ok=1} END{exit !ok}' \
    templates/cd-catch-up-event.yml

echo "running catch-up.mjs unit tests"
node --test scripts/catch-up.test.mjs

[ "$fails" -eq 0 ] || { echo "$fails test(s) failed"; exit 1; }
echo "all catch-up tests passed"