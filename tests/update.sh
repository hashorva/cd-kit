#!/usr/bin/env bash
# Tests for update.yml: its pull request step against a fake GitHub (when the update merges
# itself, how, and when it must not), and its commit step in a scratch repository.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
node --test tests/update.test.mjs
