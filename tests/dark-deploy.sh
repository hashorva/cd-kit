#!/usr/bin/env bash
# Behaviour tests for scripts/dark-deploy.mjs: every outcome of the flow (fake wrangler,
# fetch and analytics), the parallel smoke, the override wait and the watch.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
node --test scripts/dark-deploy.test.mjs
echo "all dark-deploy tests passed"
