#!/usr/bin/env bash
# Tests what guards a release: the self-test's gate job, scripts/require-tested.sh
# (with a fake gh) and scripts/rollback.sh (in a clone with its own remote).
set -uo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
fails=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }
# expect <name> <exit code> <text in the output> <command...>
expect() {
  local name=$1 code=$2 text=$3 out rc
  shift 3
  out=$("$@" 2>&1)
  rc=$?
  if [ "$rc" -eq "$code" ] && grep -qF -- "$text" <<<"$out"; then pass "$name"; else fail "$name (exit $rc): $out"; fi
}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# --- workflow structure ------------------------------------------------------
if out=$(python3 -I - "$root/.github/workflows" <<'PY' 2>&1
import pathlib, sys, yaml
at = pathlib.Path(sys.argv[1])
load = lambda n: yaml.safe_load((at / n).read_text())
jobs = load("self-test.yml")["jobs"]
gate = jobs["gate"]
assert set(gate["needs"]) == set(jobs) - {"gate"}, "gate needs every other job of self-test.yml"
assert gate["if"] == "always()", "gate runs even when a job failed"
release = load("release.yml")
steps = [s.get("name") for s in release["jobs"]["release"]["steps"]]
tested = steps.index("Require a passing self-test on main")
assert tested < steps.index("Create tag") < steps.index("Move major tag"), "tested before anything is tagged"
assert release["permissions"]["actions"] == "read", "release may read the self-test's runs"
rollback = load("rollback.yml")
assert rollback["concurrency"] == release["concurrency"], "rollback and release never run together"
import json
rules = json.loads((at.parent / "rulesets/main.json").read_text())["rules"]
required = {c["context"] for r in rules if r["type"] == "required_status_checks" for c in r["parameters"]["required_status_checks"]}
assert required == {"gate", *load("flowchart-check.yml")["jobs"]}, "main requires gate and the flowchart check, by their job names"
tags = json.loads((at.parent / "rulesets/releases.json").read_text())
assert tags["conditions"]["ref_name"]["include"] == ["refs/tags/v*.*.*"], "the moving vX tag stays movable"
assert "github.token" not in (at / "rollback.yml").read_text(), "rollback only needs git"
PY
); then pass "gate needs every job, main requires it, and a release is tested before it is tagged"; else fail "workflow structure: $out"; fi

# --- the gate's script -------------------------------------------------------
python3 -I - "$root/.github/workflows/self-test.yml" > "$tmp/gate.sh" <<'PY'
import sys, yaml
print(yaml.safe_load(open(sys.argv[1]))["jobs"]["gate"]["steps"][0]["run"])
PY
expect "gate passes when every job passed" 0 "" \
  env NEEDS='{"lint":{"result":"success"},"e2e-ci":{"result":"success"}}' bash -e "$tmp/gate.sh"
expect "gate fails when a job failed" 1 "e2e-ci: failure" \
  env NEEDS='{"lint":{"result":"success"},"e2e-ci":{"result":"failure"}}' bash -e "$tmp/gate.sh"
expect "gate fails when a job was skipped" 1 "e2e-deploy: skipped" \
  env NEEDS='{"lint":{"result":"success"},"e2e-deploy":{"result":"skipped"}}' bash -e "$tmp/gate.sh"
if env NEEDS='{' bash -e "$tmp/gate.sh" >/dev/null 2>&1; then
  fail "gate fails when it cannot read the results"
else
  pass "gate fails when it cannot read the results"
fi

# --- require-tested.sh -------------------------------------------------------
mkdir -p "$tmp/bin"
cat > "$tmp/bin/gh" <<'SH'
#!/usr/bin/env bash
# One line of $ANSWERS per call; the last one repeats.
printf '%s\n' "$*" >> "$CALLS"
n=$(wc -l < "$CALLS")
total=$(wc -l < "$ANSWERS")
sed -n "$((n < total ? n : total))p" "$ANSWERS"
SH
chmod +x "$tmp/bin/gh"
tested() { # tested <answers, one per line>
  printf '%b' "$1" > "$tmp/answers"
  : > "$tmp/calls"
  env PATH="$tmp/bin:$PATH" ANSWERS="$tmp/answers" CALLS="$tmp/calls" REPO=o/r \
    POLL_SECONDS=0 POLL_TRIES=6 POLL_APPEAR=3 bash "$root/scripts/require-tested.sh" 0123456789abcdef
}
expect "releases a commit whose self-test passed" 0 "self-test passed on 0123456" tested 'completed success URL\n'
if grep -qF 'self-test.yml/runs?head_sha=0123456789abcdef&branch=main&event=push' "$tmp/calls"; then
  pass "asks for the run on main, not the pull request's"
else
  fail "asks for the run on main: $(cat "$tmp/calls")"
fi
expect "waits for a self-test that is still running" 0 "self-test passed" \
  tested '\nqueued - URL\nin_progress - URL\ncompleted success URL\n'
expect "refuses a failed self-test" 1 "ended as failure" tested 'completed failure URL\n'
expect "refuses a cancelled self-test" 1 "ended as cancelled" tested 'completed cancelled URL\n'
expect "refuses a commit main never tested" 1 "No self-test ran on main" tested '\n'
expect "refuses when the self-test does not finish in time" 1 "has not finished" tested 'in_progress - URL\n'

# --- rollback.sh -------------------------------------------------------------
git clone -q --bare "$root" "$tmp/remote.git" 2>/dev/null
git -C "$tmp/remote.git" fetch -q "$root" '+refs/tags/*:refs/tags/*'
git clone -q "$tmp/remote.git" "$tmp/kit"
cp "$root"/scripts/* "$tmp/kit/scripts/"
back() { bash "$tmp/kit/scripts/rollback.sh" "$@"; }
at() { git -C "$tmp/remote.git" rev-parse "refs/tags/$1^{commit}"; }
point() { # point <version>: v0 starts at this release, here and on the remote
  git -C "$tmp/kit" tag -f v0 "$1^{commit}" >/dev/null
  git -C "$tmp/kit" push -q -f origin refs/tags/v0
}
# As if v0.9.0 were the newest release.
for tag in $(git -C "$tmp/kit" tag --list 'v*.*.*'); do
  [ "$(printf '%s\n' "$tag" v0.9.0 | sort -V | tail -1)" = v0.9.0 ] || git -C "$tmp/kit" tag -d "$tag" >/dev/null
done
point v0.9.0
expect "goes back to a release every caller works with" 0 "v0 moved from" back v0.8.1
if [ "$(at v0)" = "$(at v0.8.1)" ]; then pass "the remote's v0 is v0.8.1"; else fail "the remote's v0 is v0.8.1"; fi
expect "goes forward again" 0 "to v0.9.0" back v0.9.0
expect "refuses the release v0 is already at" 1 "already points at v0.9.0" back v0.9.0
expect "refuses a version that newer callers break" 1 "v0 cannot go back to v0.7.3" back v0.7.3
if [ "$(at v0)" = "$(at v0.9.0)" ]; then pass "a refused rollback moves nothing"; else fail "a refused rollback moves nothing"; fi
expect "refuses a version that was never released" 1 "There is no release v0.99.0" back v0.99.0
expect "refuses a branch" 1 "must look like" back main
expect "refuses the moving tag itself" 1 "must look like" back v0

[ "$fails" -eq 0 ] || { echo "$fails test(s) failed"; exit 1; }
