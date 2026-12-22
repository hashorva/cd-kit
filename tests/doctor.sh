#!/usr/bin/env bash
# Tests for doctor.mjs: every finding, every fix and what it leaves alone, against a fake
# GitHub that keeps state; that it knows the files install.sh writes and the variables the
# workflows read; and a run from standard input, as the README shows it.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
node --test tests/doctor.test.mjs
