#!/usr/bin/env bash
# Tests what guards a release: the self-test's gate job, scripts/require-tested.sh
# (with a fake gh), scripts/trial.mjs, and the steps that move tags and
# scripts/rollback.sh (in a clone with its own remote).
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
assert tested < steps.index("Create tag"), "tested before anything is tagged"
assert "Move major tag" not in steps, "vX does not move before the trial"
assert release["jobs"]["release"]["permissions"]["actions"] == "read", "release may read the self-test's runs"
jobs = release["jobs"]
assert jobs["promote"]["needs"] == ["release", "trial"] and "if" not in jobs["promote"], "vX moves only after a passing trial"
assert "promote" in jobs["notify-downstream"]["needs"], "repositories update only after vX moved"
back = [s for s in jobs["trial"]["steps"] if s.get("name") == "Put the trial tag back"]
assert back and back[0]["if"] == "failure() || cancelled()", "a failed trial puts vX-next back"
deploy = {s.get("name") for s in load("deploy-cloudflare.yml")["jobs"]["deploy"]["steps"]}
import re
shipping = re.search(r"DEPLOY_STEPS = \[(.*?)\]", (at.parent.parent / "scripts/trial.mjs").read_text())[1]
for name in re.findall(r'"(.*?)"', shipping):
    assert name in deploy, f"trial.mjs looks for the step {name}, which deploy-cloudflare.yml does not have"
update = [s.get("name") for s in load("update.yml")["jobs"]["update"]["steps"]]
says = re.search(r"UPDATE_STEPS = \{(.*?)\}", (at.parent.parent / "scripts/trial.mjs").read_text())[1]
for name in re.findall(r'"(.*?)"', says):
    assert name in update, f"trial.mjs looks for the step {name}, which update.yml does not have"
assert "job.workflow_sha" in next(s for s in load("update.yml")["jobs"]["update"]["steps"] if s.get("name") == "Check out this version of cd-kit")["with"]["ref"], "an update renders its own version, also before vX moves"
steps = [s.get("name") for s in jobs["trial"]["steps"]]
files = jobs["trial"]["steps"][steps.index("Put the trial repository's files back")]
assert files["if"] == "(failure() || cancelled()) && steps.trial.outputs.updated == 'true'", "a failed trial puts the caller files back"
assert steps.index("Put the trial tag back") < steps.index("Put the trial repository's files back") == len(steps) - 1, "the tag first: the earlier version's update workflow puts the files back"
assert jobs["trial"]["steps"][steps.index("Deploy the trial repository with this release")]["id"] == "trial"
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

# --- trial.mjs ---------------------------------------------------------------
if out=$(node --test "$root/scripts/trial.test.mjs" 2>&1); then pass "trial.mjs unit tests ($(grep -E '^. tests ' <<<"$out" | grep -oE '[0-9]+'))"; else fail "trial.mjs unit tests: $out"; fi

# --- rollback.sh and the trial's tag steps -----------------------------------
# --no-local: a plain copy of .git also copies the lock file of git's own maintenance, and fails when that is
# gone a moment later.
git clone -q --no-local --bare "$root" "$tmp/remote.git" 2>/dev/null
git -C "$tmp/remote.git" fetch -q "$root" '+refs/tags/*:refs/tags/*'
git clone -q --no-local "$tmp/remote.git" "$tmp/kit"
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

next_is() { if [ "$(at v0-next)" = "$(at "$1")" ]; then pass "$2"; else fail "$2"; fi; }
step() { # step <job> <step name>: runs that step's script of release.yml in the clone
  python3 -I - "$root/.github/workflows/release.yml" "$1" "$2" > "$tmp/step.sh" <<'PY'
import sys, yaml
job = yaml.safe_load(open(sys.argv[1]))["jobs"][sys.argv[2]]
print(next(s["run"] for s in job["steps"] if s.get("name") == sys.argv[3]))
PY
  (cd "$tmp/kit" && TAG="${STEP_TAG:-v0.9.0}" GITHUB_OUTPUT="$tmp/output" bash -e "$tmp/step.sh")
}
point v0.8.1
: > "$tmp/output"
STEP_TAG=v0.8.0 expect "an old release run again is not tried" 1 "v0.9.0 is newer than v0.8.0" step trial "Move the trial tag"
expect "the trial moves only v0-next" 0 "" step trial "Move the trial tag"
next_is v0.9.0 "the remote's v0-next is the new release"
if [ "$(at v0)" = "$(at v0.8.1)" ]; then pass "v0 has not moved during the trial"; else fail "v0 has not moved during the trial"; fi
if grep -qx "sha=$(at v0.9.0)" "$tmp/output" && grep -qx channel=v0-next "$tmp/output"; then pass "the trial checks for the release's own commit"; else fail "the trial's outputs: $(cat "$tmp/output")"; fi
expect "a failed trial puts v0-next back" 0 "" step trial "Put the trial tag back"
next_is v0.8.1 "the remote's v0-next is where v0 is"
expect "promote moves v0" 0 "" step promote "Move major tag"
if [ "$(at v0)" = "$(at v0.9.0)" ]; then pass "the remote's v0 is the new release"; else fail "the remote's v0 is the new release"; fi
step trial "Move the trial tag" >/dev/null 2>&1
expect "a rollback takes the trial repository along" 0 "to v0.8.1" back v0.8.1
next_is v0.8.1 "the remote's v0-next went back with v0"

[ "$fails" -eq 0 ] || { echo "$fails test(s) failed"; exit 1; }
