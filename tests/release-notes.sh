#!/usr/bin/env bash
# Tests scripts/release-notes.sh.
set -uo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
notes="$root/scripts/release-notes.sh"
fails=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

printf '# Changelog\n\n## Unreleased\n\n## v1.1.0 (2026-01-02)\n\n- Added: b.\n- Fixed: c.\n\n## v1.0.0 (2026-01-01)\n\n- Added: a.\n' > "$tmp/ok.md"
out=$(bash "$notes" v1.1.0 "$tmp/ok.md" 2>&1)
if [ "$out" = $'- Added: b.\n- Fixed: c.' ]; then pass "prints only that version's entries"; else fail "prints only that version's entries: $out"; fi
if bash "$notes" v1.2.0 "$tmp/ok.md" >/dev/null 2>&1; then fail "refuses a version without a heading"; else pass "refuses a version without a heading"; fi

printf '# Changelog\n\n## Unreleased\n\n- Added: d.\n\n## v1.1.0 (2026-01-02)\n\n- Added: b.\n' > "$tmp/pending.md"
if bash "$notes" v1.1.0 "$tmp/pending.md" >/dev/null 2>&1; then fail "refuses while Unreleased has entries"; else pass "refuses while Unreleased has entries"; fi

printf '# Changelog\n\n## Unreleased\n\n## v1.1.0 (2026-01-02)\n\n## v1.0.0 (2026-01-01)\n\n- Added: a.\n' > "$tmp/empty.md"
if bash "$notes" v1.1.0 "$tmp/empty.md" >/dev/null 2>&1; then fail "refuses an empty section"; else pass "refuses an empty section"; fi

bad=$(grep '^## ' "$root/CHANGELOG.md" | grep -vE '^## (Unreleased|v[0-9]+\.[0-9]+\.[0-9]+( \([0-9]{4}-[0-9]{2}-[0-9]{2}\))?)$' || true)
if [ -z "$bad" ]; then pass "CHANGELOG headings are Unreleased or vX.Y.Z (date)"; else fail "CHANGELOG headings: $bad"; fi

[ "$fails" -eq 0 ] || { echo "$fails test(s) failed"; exit 1; }
