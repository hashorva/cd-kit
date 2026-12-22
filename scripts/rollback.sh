#!/usr/bin/env bash
# Point the vX tag, and vX-next, at an earlier (or later) release of the same major
# version.
#
#   scripts/rollback.sh <vX.Y.Z>
#
# Repositories call cd-kit through @vX, so this changes what all of them run next.
# It refuses when the caller files a newer release installed would not work with
# <vX.Y.Z>: GitHub would then refuse to start their workflows at all, which is
# worse than most bugs. Run by rollback.yml, never by hand (AGENTS.md).
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
version=${1:-}
die() { echo "::error::$*" >&2; exit 1; }

[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Version must look like v1.2.3, got '$version'"
target=$(git rev-parse -q --verify "refs/tags/$version^{commit}") || die "There is no release $version"
major=${version%%.*}
now=$(git rev-parse -q --verify "refs/tags/$major^{commit}") || die "There is no tag $major"
[[ "$now" != "$target" ]] || die "$major already points at $version"

# Every newer release may have written the caller files some repository uses.
newer=()
while read -r tag; do
  [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || continue
  [[ "$tag" != "$version" ]] || break
  newer+=("$tag")
done < <(git tag --list "$major.*" --sort=-v:refname)

if ((${#newer[@]})); then
  python3 -I scripts/caller-contract.py --kit "$version" "${newer[@]}" ||
    die "$major cannot go back to $version: a repository that merged a newer update pull request could not start its workflows (listed above). Undo the change on main instead, keep the inputs, and release a patch (README, Undoing a release)."
fi

# The trial repository's tag moves with it, or that repository would keep the
# release everyone else just left.
moved=("$major")
git tag -f "$major" "$target" >/dev/null
if git rev-parse -q --verify "refs/tags/$major-next" >/dev/null; then
  git tag -f "$major-next" "$target" >/dev/null
  moved+=("$major-next")
fi
git push -q -f --atomic origin "${moved[@]/#/refs/tags/}"
echo "::notice::$major moved from ${now:0:7} to $version (${target:0:7}). Repositories run it from their next workflow run."
