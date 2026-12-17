#!/usr/bin/env bash
# The caller files install.sh writes must already be formatted the way Biome formats YAML:
# repositories that run Biome over .github/ would fail CI on every cd-kit update otherwise, and
# they cannot fix it, because the installed files are never edited. Renders each template as
# install.sh does (trailing newlines trimmed, one added back) and runs Biome's formatter on it
# with the settings those repositories use (spaces, two wide).
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
biome_version=2.6.10
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/.github/workflows"
printf '%s\n' '{"formatter":{"indentStyle":"space","indentWidth":2}}' > "$work/biome.json"
for template in "$root"/templates/*.yml; do
  out=$(cat "$template")
  out=${out//__CD_KIT_REF__/v0}
  out=${out//__BRANCH__/main}
  printf '%s\n' "$out" > "$work/.github/workflows/$(basename "$template")"
done

cd "$work"
npx --yes "@biomejs/biome@$biome_version" format .github/workflows
echo "ok   - every template is formatted as Biome $biome_version formats YAML"
