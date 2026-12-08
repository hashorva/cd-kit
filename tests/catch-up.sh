#!/usr/bin/env bash
# Behaviour tests for scripts/catch-up.mjs (dispatch dedupe and multi-workflow).
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
echo "running catch-up.mjs unit tests"
node --test scripts/catch-up.test.mjs