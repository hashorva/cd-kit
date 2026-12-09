#!/usr/bin/env bash
# Prints the CHANGELOG.md section of a release, for its GitHub release notes.
# Fails when the version has no "## vX.Y.Z (date)" heading or no entries, or when
# "## Unreleased" still holds entries: move them under the version first.
#
#   scripts/release-notes.sh v1.2.3 [CHANGELOG.md]
set -euo pipefail
tag=${1:?usage: release-notes.sh vX.Y.Z [CHANGELOG.md]}
file=${2:-CHANGELOG.md}

section() {
  awk -v head="$1" '
    index($0, head) == 1 { inside = 1; next }
    inside && /^## / { exit }
    inside { print }
  ' "$file"
}

pending=$(section "## Unreleased" | grep -c '^- ' || true)
if [ "$pending" -gt 0 ]; then
  echo "release-notes: $file has $pending entries under \"## Unreleased\"; move them under \"## $tag (date)\" first" >&2
  exit 1
fi
notes=$(section "## $tag (")
if ! grep -q '^- ' <<<"$notes"; then
  echo "release-notes: $file has no \"## $tag (date)\" section with entries" >&2
  exit 1
fi
printf '%s\n' "$notes" | sed -e '/./,$!d'
