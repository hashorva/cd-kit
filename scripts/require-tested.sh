#!/usr/bin/env bash
# Refuse to release a commit whose self-test on main did not pass.
#
#   REPO=<owner>/<repo> scripts/require-tested.sh <commit>
#
# A release moves the vX tag, so every repository that calls cd-kit runs that
# commit on its next deploy. The self-test of a pull request checked the merge as
# it was then; the one on main checks the commit that is released. Waits while it
# runs, since a release often follows its merge by seconds.
set -euo pipefail

sha=${1:?usage: require-tested.sh <commit>}
: "${REPO:?}"
every=${POLL_SECONDS:-15}
tries=${POLL_TRIES:-60}          # 15 minutes
appear=${POLL_APPEAR:-8}         # 2 minutes for the run to exist at all

for ((i = 1; i <= tries; i++)); do
  run=$(gh api "repos/$REPO/actions/workflows/self-test.yml/runs?head_sha=$sha&branch=main&event=push&per_page=1" \
    --jq '.workflow_runs[0] // empty | "\(.status) \(.conclusion // "-") \(.html_url)"')
  read -r status conclusion url <<<"$run" || true
  if [[ -z "$run" ]]; then
    if ((i >= appear)); then
      echo "::error::No self-test ran on main for ${sha:0:7}. Release a commit that is the tip of a push to main." >&2
      exit 1
    fi
  elif [[ "$status" == completed ]]; then
    if [[ "$conclusion" == success ]]; then
      echo "self-test passed on ${sha:0:7}: $url"
      exit 0
    fi
    echo "::error::The self-test of ${sha:0:7} on main ended as $conclusion, so it is not released: $url" >&2
    exit 1
  fi
  sleep "$every"
done
echo "::error::The self-test of ${sha:0:7} on main has not finished. Run the release again when it has." >&2
exit 1
