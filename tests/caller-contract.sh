#!/usr/bin/env bash
# Tests scripts/caller-contract.py: the caller files of every release still work
# with this version, and each way to break them is found.
set -uo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
fails=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# --- every release of the newest major version -------------------------------
# v0.2.0's hand-copied dependabot-auto-merge.yml grants too little since v0.2.1.
newest=$(git -C "$root" tag --list 'v*.*.*' --sort=-v:refname | head -1)
releases=()
while read -r tag; do
  [ "$tag" = v0.2.0 ] || releases+=("$tag")
done < <(git -C "$root" tag --list "${newest%%.*}.*" --sort=-v:refname)
if [ "${#releases[@]}" -eq 0 ]; then
  fail "no release tags in this clone (git fetch --tags)"
elif out=$(python3 -I "$root/scripts/caller-contract.py" --kit . . "${releases[@]}" 2>&1); then
  pass "the caller files of ${#releases[@]} releases work with this version"
else
  grep -v '^ok ' <<<"$out"
  fail "a caller file that a release installed no longer works. Keep the input, secret, output or permission; a break on purpose is a major release (AGENTS.md)"
fi

# --- each kind of break, on a copy ------------------------------------------
copy="$tmp/kit"
mkdir -p "$copy"
cp -R "$root/scripts" "$root/templates" "$root/.github" "$copy/"
wf="$copy/.github/workflows"
contract() { python3 -I "$copy/scripts/caller-contract.py" --kit . . 2>&1; }

# breaks <name> <expected text> <file> <python that edits `s`>
breaks() {
  local file="$wf/$3" out
  [ -f "$file" ] || file="$copy/templates/$3"
  cp "$file" "$tmp/saved"
  python3 -I - "$file" "$4" <<'PY'
import pathlib, sys
path = pathlib.Path(sys.argv[1])
before = path.read_text()
scope = {"s": before}
exec(sys.argv[2], scope)
assert scope["s"] != before, "the edit changed nothing"
path.write_text(scope["s"])
PY
  if out=$(contract); then
    fail "$1: not found"
  elif grep -qF -- "$2" <<<"$out"; then
    pass "$1"
  else
    fail "$1: $out"
  fi
  cp "$tmp/saved" "$file"
}

if contract >/dev/null; then pass "an unchanged copy passes"; else fail "an unchanged copy passes: $(contract)"; fi
breaks "finds a renamed input" "passes the input test-scripts, which ci.yml does not have" ci.yml \
  's = s.replace("      test-scripts:\n", "      test-suites:\n", 1)'
breaks "finds a new required input" "does not pass the input region, which ci.yml requires" ci.yml \
  's = s.replace("    inputs:\n", "    inputs:\n      region:\n        type: string\n        required: true\n", 1)'
breaks "finds a renamed secret" "passes the secret CD_DEPLOY_SECRETS, which deploy-cloudflare.yml does not have" deploy-cloudflare.yml \
  's = s.replace("      CD_DEPLOY_SECRETS:\n", "      DEPLOY_SECRETS:\n", 1)'
breaks "finds a renamed output" "its output deployed is read, but deploy-cloudflare.yml does not have it" deploy-cloudflare.yml \
  'import re; s = re.sub(r"(?m)^      deployed:$", "      shipped:", s, count=1)'
breaks "finds a job that asks for more permissions" "asks for contents: write, but the caller grants read" ci.yml \
  's = s.replace("permissions:\n  contents: read\n", "permissions:\n  contents: write\n", 1)'
breaks "finds a caller of a workflow that is gone" "calls .github/workflows/ci2.yml, which does not exist" cd.yml \
  's = s.replace("workflows/ci.yml@", "workflows/ci2.yml@", 1)'

[ "$fails" -eq 0 ] || { echo "$fails test(s) failed"; exit 1; }
