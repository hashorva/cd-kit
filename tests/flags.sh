#!/usr/bin/env bash
# Tests for the feature flags: the rules of a change (flag-rules.mjs, flagship.mjs) and the checks of
# flags.mjs against a fake GitHub and a fake Flagship, the features page and its buttons (panel-data.mjs,
# panel.mjs, panel/, app/features.ts), the leak check (leaks.mjs) against sites with real mistakes, and the
# shape of flags.yml and templates/cd-flags.yml: what starts them, that they write nothing on GitHub, and
# that a pull request never comes near the token.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
work=$(mktemp -d)
fails=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }
check() { local n=$1; shift; if "$@"; then pass "$n"; else fail "$n"; fi; }

node --test scripts/flags.test.mjs >"$work/unit.log" 2>&1 &
unit=$!
node --test scripts/panel.test.mjs scripts/panel-data.test.mjs panel/page.test.mjs >"$work/panel.log" 2>&1 &
panel=$!
node --test scripts/leaks.test.mjs >"$work/leaks.log" 2>&1 &
leaks=$!

python3 -I - .github/workflows/flags.yml templates/cd-flags.yml "$work/settings.sh" scripts/flags.mjs scripts/flagship.mjs scripts/panel.mjs "$work/page.sh" templates/cd-notify.yml "$work/visit.sh" <<'PY' || fails=$((fails + 1))
import json, re, sys, yaml

fails = 0
def check(name, ok):
    global fails
    print(("ok   - " if ok else "FAIL - ") + name)
    fails += 0 if ok else 1

text = open(sys.argv[1]).read()
wf = yaml.safe_load(text)
caller_text = open(sys.argv[2]).read()
caller = yaml.safe_load(caller_text)
scripts = open(sys.argv[4]).read() + open(sys.argv[5]).read()
jobs = wf["jobs"]
call = caller["jobs"]["flags"]
inputs = wf.get("on", wf.get(True))["workflow_call"]
on = caller.get("on", caller.get(True))
read, run = jobs["check"], jobs["run"]

check("no pull_request_target", "pull_request_target" not in text + caller_text)
check("it looks at a pull request, after cd, at a change of an issue or a milestone, daily and by hand",
      set(on) == {"pull_request", "workflow_run", "issues", "milestone", "schedule", "workflow_dispatch"} and on["workflow_run"]["workflows"] == ["cd"]
      and "edited" in on["pull_request"]["types"])
cond = " ".join(call["if"].split())
check("it is off by default", cond.startswith("vars.CD_FLAGS == 'true' && "))
check("an issue starts it only when it is a feature, or was one until now, and for all that the features page shows of it",
      "(github.event_name != 'issues' || github.event.issue.type.name == 'Feature' || github.event.type.name == 'Feature')" in cond
      and set(on["issues"]["types"]) == {"opened", "deleted", "transferred", "typed", "untyped", "edited", "closed", "reopened", "labeled", "unlabeled", "milestoned", "demilestoned", "assigned", "unassigned"})
check("a red run opens an issue", '    workflows: ["cd", "cd-flags"]' in open(sys.argv[8]).read().splitlines() and caller["name"] == "cd-flags")
check("only a green cd of a merge starts it", "workflow_run.conclusion == 'success'" in cond and "workflow_run.event == 'push'" in cond)
check("the caller is pinned to the release", call["uses"] == "hashorva/cd-kit/.github/workflows/flags.yml@__CD_KIT_REF__")
check("every input and secret it passes exists", set(call["with"]) <= set(inputs["inputs"]) and set(call["secrets"]) <= set(inputs["secrets"]))
unused = {k for kind in ("inputs", "secrets") for k, v in inputs[kind].items() if v["description"].startswith("No longer used.")}
check("what older callers still pass is accepted, and reaches nothing", unused == {"testers", "CD_FLAGS_READ_TOKEN"} and not any(k in json.dumps(jobs) + json.dumps(call) for k in ("inputs.testers", "CD_FLAGS_READ_TOKEN", "CD_FLAGS_TESTERS")))
check("every input has a default and no secret is required",
      all("default" in i for i in inputs["inputs"].values()) and not any(s["required"] for s in inputs["secrets"].values()))
RANK = {"read": 1, "write": 2}
need = {}
for job in jobs.values():
    for scope, level in job["permissions"].items():
        need[scope] = max(need.get(scope, "read"), level, key=RANK.get)
check("the caller grants what the jobs ask for, and no more", call["permissions"] == need)
check("no token by default, and nothing is written on GitHub", wf["permissions"] == {} and "write" not in need.values())
check("the job on a pull request reads only, and has no secret and no environment",
      set(read["permissions"].values()) == {"read"} and "secrets." not in json.dumps(read) and "environment" not in read)
check("exactly one of the two jobs runs", read["if"] == "github.event_name == 'pull_request'" and run["if"] == "github.event_name != 'pull_request'")
check("the token comes from the environment, and no deployment is recorded", run["environment"] == {"name": "${{ inputs.environment }}", "deployment": False})
check("one run at a time, never cut off", run["concurrency"] == {"group": "cd-flags-${{ github.repository }}", "cancel-in-progress": False})
steps = [s for j in jobs.values() for s in j["steps"]]
kits = [s for s in steps if s.get("with", {}).get("path") == ".cd-kit"]
check("cd-kit's scripts are the ones of this version", len(kits) == 2 and all(s["with"]["ref"] == "${{ job.workflow_sha }}" for s in kits))
check("they are all there: every folder that a script reads from", all(set(s["with"]["sparse-checkout"].split()) == {"scripts", "panel", "app"} for s in kits))
check("no checkout keeps its token", all(s["with"]["persist-credentials"] is False for s in steps if "checkout@" in s.get("uses", "")))
branch = [s for s in run["steps"] if s.get("with", {}).get("path") == "repo"][0]["with"]
check("flags.json comes from the production branch, and nothing else does", branch["ref"] == "${{ inputs.production-branch }}" and branch["sparse-checkout"] == "/flags.json")
check("nothing of the repository runs", all(re.fullmatch(r"node \.cd-kit/scripts/(flags\.mjs (check|run)|panel\.mjs (build|visit))|npm install --prefix \"\$TOOLS\" --ignore-scripts --no-audit --no-fund wrangler@\d+\.\d+\.\d+", line.strip())
      for s in steps for line in s.get("run", "").splitlines() if re.match(r"\s*(node|npm|bun|npx|bash|sh)\b", line)))
check("what people write never reaches a shell", not any("${{" in s.get("run", "") for s in steps))
env = [s for s in run["steps"] if "FLAGS_TOKEN" in s.get("env", {})]
check("two steps hold the token: the one that reads the flags, and the page's deploy", [s["name"] for s in env] == ["Are hidden features hidden, and what does the page show?", "Deploy the features page"])
check("the first has all the script reads", True
      and set(re.findall(r"env\.([A-Z_]+)", scripts)) - {"GITHUB_REPOSITORY", "GITHUB_API_URL", "GITHUB_STEP_SUMMARY", "CLOUDFLARE_API_URL", "TODAY", "PR"} <= set(env[0]["env"]))
page = run["steps"][-3:-1]
last = run["steps"][-1]
check("last it visits the features page, signed out and without a secret, also when nothing was deployed",
      last["run"].splitlines()[-1] == "node .cd-kit/scripts/panel.mjs visit" and last["env"] == {k: page[1]["env"][k] for k in ("PANEL", "FEATURES")} and last["if"] == "${{ !cancelled() && inputs.panel != '' }}")
check("it asks the site whether hidden features are hidden, and twice before it says no", int(env[0]["env"]["LOOK"]) >= 10_000)
check("the features page is off by default, and does not wait for flags that failed", all(s["if"] == "${{ !cancelled() && inputs.panel != '' }}" for s in page))
check("wrangler is installed without a secret, and only its deploy has the token",
      "secrets." not in json.dumps(page[0]) and [s["name"] for s in run["steps"] if "CLOUDFLARE_API_TOKEN" in s.get("env", {})] == [page[1]["name"]])
check("the page reads what the flags step wrote, and that step writes it only for a page", page[1]["env"]["FEATURES"] == "${{ runner.temp }}/features.json" and page[1]["env"]["PANEL"] == "${{ inputs.panel }}"
      and env[0]["env"]["FEATURES"] == "${{ inputs.panel != '' && format('{0}/features.json', runner.temp) || '' }}")
check("the page never gets the deploy's token to keep", page[1]["env"]["FLAGS_TOKEN"] == "${{ secrets.CD_FLAGS_TOKEN }}")
check("its deploy has all the script reads", set(re.findall(r"env\.([A-Z_]+)", open(sys.argv[6]).read())) - {"GITHUB_REPOSITORY", "CLOUDFLARE_API_URL"} <= set(page[1]["env"]))
open(sys.argv[3], "w").write(env[0]["run"])
open(sys.argv[7], "w").write(page[1]["run"])
open(sys.argv[9], "w").write(last["run"])
sys.exit(1 if fails else 0)
PY

# --- the step that looks for the settings ---------------------------------------
settings() { # name, environment...; runs the step in a directory of its own
  local dir="$work/$1"; shift
  mkdir -p "$dir/repo" "$dir/bin"
  printf '#!/bin/sh\necho "started $*"\n' >"$dir/bin/node"
  chmod +x "$dir/bin/node"
  [ "${REGISTRY:-}" != yes ] || echo '{}' >"$dir/repo/flags.json"
  (cd "$dir" && env -i PATH="$dir/bin:$PATH" BRANCH=main "$@" bash -e "$work/settings.sh")
}
out=$(settings nothing 2>&1) && check "without flags.json and settings there is nothing to do" grep -q 'nothing to do' <<<"$out"
if out=$(REGISTRY=yes settings half FLAGS_APP=a 2>&1); then fail "missing settings fail the run"; else
  check "missing settings are named" grep -qF 'Not set: the secret CLOUDFLARE_API_TOKEN or CD_FLAGS_TOKEN, CLOUDFLARE_ACCOUNT_ID' <<<"$out"
fi
out=$(REGISTRY=yes settings full FLAGS_APP=a FLAGS_TOKEN=t CLOUDFLARE_ACCOUNT_ID=c 2>&1) || true
check "with all of them it starts" test "$out" = "started .cd-kit/scripts/flags.mjs run"
out=$(settings gone FLAGS_APP=a FLAGS_TOKEN=t CLOUDFLARE_ACCOUNT_ID=c 2>&1) || true
check "without a flags.json it still starts, for the features that are only planned" test "$out" = "started .cd-kit/scripts/flags.mjs run"

# --- the step that deploys the features page -------------------------------------
page() { # name, environment...
  local dir="$work/page-$1"; shift
  mkdir -p "$dir/bin" "$dir/tools/node_modules/.bin"
  # shellcheck disable=SC2016 # the stand-ins expand them, not this script
  printf '#!/bin/sh\nmkdir -p "$OUT"; echo key >"$OUT/secrets.json"; [ -z "$NEW" ] || printf shop-features >"$OUT/new"; echo "started $*"\n' >"$dir/bin/node"
  # shellcheck disable=SC2016
  printf '#!/bin/sh\necho "wrangler $*"; exit "${WRANGLER_FAILS:-0}"\n' >"$dir/tools/node_modules/.bin/wrangler"
  chmod +x "$dir/bin/node" "$dir/tools/node_modules/.bin/wrangler"
  [ "${READ:-}" != yes ] || echo '[]' >"$dir/features.json"
  (cd "$dir" && env -i PATH="$dir/bin:$PATH" TOOLS=tools OUT=out FEATURES=features.json "$@" bash -e "$work/page.sh")
}
out=$(page unread CLOUDFLARE_API_TOKEN=t 2>&1) && check "flags that were not read leave the page as it is" test "$out" = "The flags were not read: the features page stays as it is."
if out=$(READ=yes page token 2>&1); then fail "the page needs the tokens"; else check "the page says which tokens are missing" grep -qF 'Not set: the secret CLOUDFLARE_API_TOKEN, which deploys it, and the secret CD_FLAGS_TOKEN' <<<"$out"; fi
if out=$(READ=yes page reads CLOUDFLARE_API_TOKEN=t 2>&1); then fail "the page needs a token for the flags"; else check "it takes no other token in its place" grep -qF 'Not set: the secret CD_FLAGS_TOKEN' <<<"$out"; fi
out=$(READ=yes page full CLOUDFLARE_API_TOKEN=t FLAGS_TOKEN=r 2>&1) || true
check "the page is prepared, then deployed with its token" test "$out" = "started .cd-kit/scripts/panel.mjs build
wrangler deploy --config out/wrangler.json --secrets-file out/secrets.json"
if READ=yes page broken CLOUDFLARE_API_TOKEN=t FLAGS_TOKEN=r WRANGLER_FAILS=1 >/dev/null 2>&1; then fail "a deploy that fails is an error"; else pass "a deploy that fails is an error"; fi
if out=$(READ=yes page first CLOUDFLARE_API_TOKEN=t FLAGS_TOKEN=r WRANGLER_FAILS=1 NEW=yes 2>&1); then fail "a first deploy that fails is an error"; else
  check "a first deploy that fails names the role that may create a Worker" grep -qF '::error title=Features page::The Worker shop-features does not exist yet' <<<"$out"
fi
if out=$(READ=yes page later CLOUDFLARE_API_TOKEN=t FLAGS_TOKEN=r WRANGLER_FAILS=1 2>&1); then fail "a later deploy that fails is an error"; else
  check "a later one does not blame that role" test "$(grep -c 'role Admin' <<<"$out")" = 0
fi
check "the token never stays on the runner" test ! -e "$work/page-full/out" -a ! -e "$work/page-broken/out" -a ! -e "$work/page-first/out"

# --- the step that visits it ------------------------------------------------------
visit() { # name; runs the step in a directory of its own
  local dir="$work/visit-$1"
  mkdir -p "$dir/repo" "$dir/bin"
  printf '#!/bin/sh\necho "started $*"\n' >"$dir/bin/node"
  chmod +x "$dir/bin/node"
  [ "${READ:-}" != yes ] || echo '[]' >"$dir/features.json"
  [ "${REGISTRY:-}" != yes ] || echo '{}' >"$dir/repo/flags.json"
  (cd "$dir" && env -i PATH="$dir/bin:$PATH" PANEL=features.example.com FEATURES=features.json bash -e "$work/visit.sh")
}
out=$(visit nothing 2>&1) && check "a repository without flags has no features page to visit" test "$out" = "No flags yet, so there is no features page to visit."
out=$(READ=yes visit planned 2>&1) || true
check "a page that was just deployed is visited, also when it only shows what is planned" test "$out" = "started .cd-kit/scripts/panel.mjs visit"
out=$(REGISTRY=yes visit unread 2>&1) || true
check "flags that could not be read do not stop the visit" test "$out" = "started .cd-kit/scripts/panel.mjs visit"

if wait "$panel"; then pass "features page: $(sed -n 's/^# pass //p' "$work/panel.log") tests"; else grep -A20 '^ *not ok' "$work/panel.log" | head -80; fail "features page tests"; fi
if wait "$leaks"; then pass "leaks.mjs: $(sed -n 's/^# pass //p' "$work/leaks.log") tests"; else grep -A20 '^ *not ok' "$work/leaks.log" | head -80; fail "leaks.mjs tests"; fi
if wait "$unit"; then pass "flags.mjs: $(sed -n 's/^# pass //p' "$work/unit.log") tests"; else grep -A20 '^ *not ok' "$work/unit.log" | head -80; fail "flags.mjs tests"; fi

[ "$fails" -eq 0 ] || { echo "$fails check(s) failed"; exit 1; }
echo "all flags tests passed"
