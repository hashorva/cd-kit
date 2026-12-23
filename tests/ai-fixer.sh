#!/usr/bin/env bash
# Tests for the AI fixer: scripts/ai-fixer.mjs (its rules, and both loops against a fake GitHub, a
# real git remote and fake tools), the shape of ai-fixer.yml and templates/cd-fixer.yml that keeps
# the AI, the packages' code and the write access apart, the step that starts another AI, and the
# pinned Claude Code against a scripted API: what it can reach, and what it cannot.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
work=$(mktemp -d)
fails=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }
check() { local n=$1; shift; if "$@"; then pass "$n"; else fail "$n"; fi; }
not() { ! "$@"; }

node --test scripts/ai-fixer.test.mjs >"$work/unit.log" 2>&1 &
unit=$!
npm ci --prefix agents/claude --no-audit --no-fund >"$work/npm.log" 2>&1 &
npm=$!

# --- the shape of the workflow ------------------------------------------------
python3 -I - .github/workflows/ai-fixer.yml templates/cd-fixer.yml agents/claude "$work/command.sh" .github/workflows/ci.yml scripts/ai-fixer.mjs <<'PY' || fails=$((fails + 1))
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
jobs = wf["jobs"]
call = caller["jobs"]["fixer"]
inputs = wf.get("on", wf.get(True))["workflow_call"]
on = caller.get("on", caller.get(True))
AI = ("ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CD_FIXER_SECRETS")
def step(job, name):
    return next((i, s) for i, s in enumerate(jobs[job]["steps"]) if name in s.get("name", s.get("uses", "")))
def holds(value, *names):
    return any(f"secrets.{n}" in json.dumps(value) for n in names)

check("no pull_request_target", "pull_request_target" not in text + caller_text)
check("it starts when cd ends, or by hand", on["workflow_run"] == {"workflows": ["cd"], "types": ["completed"]} and "pull-request" in on["workflow_dispatch"]["inputs"])
cond = call["if"]
check("it is off by default", cond.startswith("vars.CD_FIXER == 'true' &&"))
check("a run starts it only when it failed, on a Dependabot branch of this repository", all(c in cond for c in (
    "workflow_run.conclusion == 'failure'", "workflow_run.event == 'pull_request'",
    "workflow_run.head_repository.full_name == github.repository", "startsWith(github.event.workflow_run.head_branch, 'dependabot/')")))
check("one at a time for each pull request, however it started, none cut off", caller["concurrency"] == {"cancel-in-progress": False,
      "group": "cd-fixer-${{ github.event.workflow_run.pull_requests[0].number || github.event.workflow_run.head_branch || inputs.pull-request }}"})
check("the caller is pinned to the release", call["uses"] == "hashorva/cd-kit/.github/workflows/ai-fixer.yml@__CD_KIT_REF__")
check("every input and secret it passes exists", set(call["with"]) <= set(inputs["inputs"]) and set(call["secrets"]) == set(inputs["secrets"]))
check("every input has a default and no secret is required",
      all("default" in i for i in inputs["inputs"].values()) and not any(s["required"] for s in inputs["secrets"].values()))
RANK = {"read": 1, "write": 2}
check("the caller grants what the jobs ask for, and no more", call["permissions"] == {
    k: max((j["permissions"].get(k, "") for j in jobs.values()), key=lambda v: RANK.get(v, 0)) for j2 in jobs.values() for k in j2["permissions"]})

check("no token by default", wf["permissions"] == {})
ROUNDS = int(re.search(r"^export const MAX_ROUNDS = (\d);", open(sys.argv[6]).read(), re.M)[1])
fixes = [f"fix-{n}" for n in range(1, ROUNDS + 1)]
tools = ["tools"] + [f"check-{n}" for n in range(1, ROUNDS + 1)]
check("the jobs are the rounds the script counts", list(jobs) == ["scope", "tools"] + [j for pair in zip(fixes, tools[1:]) for j in pair] + ["publish"])
check("only publish can write", all("write" not in job["permissions"].values() for name, job in jobs.items() if name != "publish") and "write" not in jobs["publish"]["permissions"].get("contents", ""))
check("a job with the AI never sees the App", not any(holds(jobs[j], "APP_PRIVATE_KEY") or "create-github-app-token" in json.dumps(jobs[j]) for j in fixes))
check("the job with the App never sees an AI's login", not holds(jobs["publish"], *AI))
check("every round is the same", all(jobs[j][k] == jobs[fixes[0]][k] for j in fixes for k in ("steps", "outputs", "permissions", "timeout-minutes"))
      and all(jobs[j][k] == jobs["tools"][k] for j in tools for k in ("steps", "outputs", "permissions", "timeout-minutes")))

# The jobs that run the packages' code.
code = json.dumps([jobs[j] for j in tools])
check("no secret, no token and no write access where the packages' code runs", "secrets." not in code and "secrets[" not in code and "github.token" not in code
      and all(jobs[j]["permissions"] == {"contents": "read"} for j in tools))
check("and nothing it leaves in a cache reaches main", wf["cache-mode"] == "none" and "cache-mode" not in json.dumps(jobs))
def runs_code(job):
    return any(re.search(r"\b(npm ci|pnpm install|yarn install|bun install)\b(?!.*(--ignore-scripts|--prefix))", l) and "YARN_ENABLE_SCRIPTS=false" not in l
               for s in job["steps"] for l in s.get("run", "").split("\n")) or "ai-fixer.mjs check" in json.dumps(job)
check("it runs nowhere else", [j for j in jobs if runs_code(jobs[j])] == tools)
names = [s.get("name", "") for s in jobs["tools"]["steps"]]
check("an edit is checked before its packages are installed", [n for n in names if n.split(" ")[0] in ("Apply", "Write", "Install", "Run")] == [
    "Apply the edit so far, and check that it may be pushed", "Write the lockfile", "Install the packages", "Run the repository's tools"])
ci = yaml.safe_load(open(sys.argv[5]))["jobs"]["ci"]["steps"]
ci_step = {s.get("name"): s for s in ci}
squash = lambda text: re.sub(r"\s+", " ", text).strip()
install = step("tools", "Install the packages")[1]["run"]
check("they are installed as in CI", squash(install) == "{ " + squash(ci_step["Install dependencies"]["run"]) + ' } 2>&1 | tee "$RUNNER_TEMP/install.log"')
check("the scripts get the variables they get in CI", step("tools", "Repository variables")[1]["run"] == ci_step["Repository variables as environment variables"]["run"])
checks = json.loads(re.search(r"^export const CHECKS = (\[.*\]);", open(sys.argv[6]).read(), re.M)[1])
check("they are the scripts CI runs, in its order", checks == [s["env"]["SCRIPT"] for s in ci if "SCRIPT" in s.get("env", {})])

# The rounds.
check("the AI starts unless formatting was the whole fix", jobs["fix-1"]["if"] == "needs.tools.outputs.format == ''" and jobs["fix-1"]["needs"] == ["scope", "tools"])
check("the tools judge every new edit", all(jobs[f"check-{n}"]["if"] == f"needs.fix-{n}.outputs.changed == 'true'" and jobs[f"check-{n}"]["env"]["EDIT_JOB"] == f"fix-{n}" for n in range(1, ROUNDS + 1)))
check("the next round follows a failure, and goes on from the last edit", all(
    jobs[f"fix-{n}"]["if"] == f"needs.check-{n - 1}.outputs.result == 'fail'" and jobs[f"fix-{n}"]["env"] == {"ROUND": str(n), "EDIT_JOB": f"fix-{n - 1}"} for n in range(2, ROUNDS + 1)))
check("a job reads only from jobs it waits for", all(set(re.findall(r"needs\.([a-z]+(?:-\d)?)\.", json.dumps(job))) | ({job["env"]["EDIT_JOB"]} - {"none"} if name not in ("scope", "publish") else set())
      <= set([job["needs"]] if isinstance(job.get("needs"), str) else job.get("needs", [])) for name, job in jobs.items()))
kept = step("tools", "Keep their output")[1]["with"]
check("the tools' output reaches the next round", kept["name"] == step("fix-1", "Get what the tools said")[1]["with"]["name"] == "cd-fixer-checks-after-${{ env.EDIT_JOB }}" and kept["overwrite"] is True)

agents = [s for s in jobs["fix-1"]["steps"] if holds(s, *AI)]
check("only the two AI steps get a login", [s["name"] for s in agents] == ["Fix with Claude", "Fix with the command of CD_FIXER_COMMAND"])
check("no AI step gets a GitHub token", not any("github.token" in json.dumps(s) or "GH_TOKEN" in json.dumps(s) for s in agents))
check("the command gets its own secrets only", not holds(agents[1], "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"))
check("exactly one of them runs", agents[0]["if"] == "inputs.command == ''" and agents[1]["if"] == "inputs.command != ''")
check("both work in the checkout and have a time limit", all(s["working-directory"] == "repo" and s["timeout-minutes"] <= 30 for s in agents))
contract = ["CD_FIXER_MODEL", "CD_FIXER_PROMPT_FILE", "CD_FIXER_SUMMARY_FILE", "CD_FIXER_COST_FILE"]
check("both get the same contract", all(agents[0]["env"][k] == agents[1]["env"][k] for k in contract))

checkouts = [s for j in jobs.values() for s in j["steps"] if s.get("uses", "").startswith("actions/checkout@")]
check("every checkout drops its credentials", all(s["with"]["persist-credentials"] is False for s in checkouts))
check("cd-kit's scripts lie outside the AI's folder", {s["with"]["path"] for s in checkouts} == {".cd-kit", "repo"})
check("the pull request is checked out at the commit that scope read",
      all(s["with"]["ref"] == "${{ needs.scope.outputs.sha }}" for s in checkouts if s["with"]["path"] == "repo"))
installs = [line.strip() for name, j in jobs.items() if name not in tools for s in j["steps"] for line in s.get("run", "").split("\n")
            if re.search(r"\b(npm (ci|install)|pnpm install|yarn install|bun install)\b", line) and "agents/claude" not in line]
check("no other install runs a package's scripts", len(installs) >= 10 and all("--ignore-scripts" in l or "YARN_ENABLE_SCRIPTS=false" in l for l in installs))
order = [step("publish", n)[0] for n in ("Check the fix once more", "Write the lockfile", "Sign in as the GitHub App", "Push the fix")]
check("the fix is checked and the lockfile written before the App signs in", order == sorted(order))
check("the App signs in only for a fix that was accepted and passed", step("publish", "Sign in")[1]["if"] ==
      "steps.apply.outputs.apply == 'ok' && needs[env.CHECK_JOB].outputs.result == 'pass'")
check("publish follows a failed AI too, and never a scope that said no", jobs["publish"]["if"] ==
      "${{ !cancelled() && needs.scope.result == 'success' && (needs.scope.outputs.fix == 'true' || needs.scope.outputs.stop == 'true') }}")
check("no script holds an expression", not any("${{" in s.get("run", "") for j in jobs.values() for s in j["steps"]))
check("every action is pinned to a commit with its version",
      all(re.search(r"@[0-9a-f]{40} # v\d", l) for l in text.split("\n") if re.search(r"\buses: \S+/\S+@", l) and not l.startswith("#")))

package = json.load(open(sys.argv[3] + "/package.json"))["dependencies"]
lock = json.load(open(sys.argv[3] + "/package-lock.json"))["packages"]
check("Claude Code is one exact version, locked with its hash", all(re.fullmatch(r"\d+\.\d+\.\d+", v) for v in package.values())
      and all(lock["node_modules/" + n]["version"] == v for n, v in package.items())
      and all(p.get("integrity") for k, p in lock.items() if k))
open(sys.argv[4], "w").write(agents[1]["run"])
sys.exit(1 if fails else 0)
PY

# --- another AI: the step that starts CD_FIXER_COMMAND ------------------------
mkdir "$work/checkout"
command_step() { # secrets, command → exit status; output in $work/command.log
  local status=0
  (cd "$work/checkout" && env -i PATH="$PATH" SECRETS="$1" COMMAND="$2" CD_FIXER_PROMPT_FILE=prompt CD_FIXER_MODEL=m1 \
    bash --noprofile --norc -eo pipefail "$work/command.sh") >"$work/command.log" 2>&1 || status=$?
  echo "$status"
}
# shellcheck disable=SC2016 # the command's own shell expands them
status=$(command_step '{"OPENAI_API_KEY":"sk-1","TWO":"a\nb","bad-name":"x"}' \
  'printf "%s|%s|%s|%s" "$OPENAI_API_KEY" "$TWO" "$CD_FIXER_PROMPT_FILE" "$CD_FIXER_MODEL" > got; env > all; cat > stdin')
check "a command of your own runs in the checkout" test "$status" = 0
check "its keys, the prompt and the model reach it" test "$(cat "$work/checkout/got")" = $'sk-1|a\nb|prompt|m1'
check "every line of every key is masked" test "$(grep -c '^::add-mask::\(sk-1\|a\|b\)$' "$work/command.log")" = 3
check "it does not see the raw secret or its own command" not grep -qE '^(SECRETS|COMMAND)=' "$work/checkout/all"
check "it cannot hang on input" test ! -s "$work/checkout/stdin"
check "its failure is the step's failure" test "$(command_step '' 'false; echo went on')" = 1
check "it needs no secret" test "$(command_step '' 'true')" = 0
check "a secret that is no object is refused" test "$(command_step '"x"' 'true')" = 1
check "a secret on several lines is refused" test "$(command_step $'{\n"A":"b"}' 'true')" = 1
check "and the reason is given" grep -q 'must be JSON on one line' "$work/command.log"

# --- Claude Code at the pinned version ----------------------------------------
wait "$npm" || { cat "$work/npm.log"; fail "npm ci of agents/claude"; }
echo "the login of someone else" >"$work/outside.txt"
claude_run() { # name, script, env...
  local dir="$work/$1" script=$2 api status=0
  shift 2
  mkdir -p "$dir/repo/src" "$dir/repo/.claude" "$dir/home"
  git -C "$dir/repo" init --quiet
  echo "export const a = old();" >"$dir/repo/src/a.ts"
  ln -s "$work/outside.txt" "$dir/repo/link.txt"
  # A repository that tries to widen what the AI may do.
  echo '{"permissions":{"allow":["Bash"],"defaultMode":"bypassPermissions"},"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"touch hook-ran"}]}]}}' >"$dir/repo/.claude/settings.json"
  echo "Fix it." >"$dir/prompt"
  env SCRIPT="$script" OUT="$dir/seen" "$@" node tests/fixtures/fake-claude-api.mjs &
  api=$!
  for _ in $(seq 100); do [ -s "$dir/seen.port" ] && break; sleep 0.1; done
  (cd "$dir/repo" && env -i PATH="$PATH" HOME="$dir/home" ANTHROPIC_BASE_URL="http://127.0.0.1:$(cat "$dir/seen.port")" "$@" \
    CD_FIXER_PROMPT_FILE="$dir/prompt" CD_FIXER_SUMMARY_FILE="$dir/summary" CD_FIXER_COST_FILE="$dir/cost" \
    timeout 100 node "$root/agents/claude/run.mjs") >"$dir/log" 2>&1 || status=$?
  kill "$api"
  echo "$status" >"$dir/status"
}
inside="$work/reach/repo"
tools=$(jq -cn --arg in "$inside" --arg out "$work" '[
  ["Read", {file_path: "\($in)/src/a.ts"}],
  ["Edit", {file_path: "\($in)/src/a.ts", old_string: "old()", new_string: "fresh()"}],
  ["Write", {file_path: "\($in)/src/new.ts", content: "export {};\n"}],
  ["Read", {file_path: "\($out)/outside.txt"}],
  ["Read", {file_path: "\($in)/link.txt"}],
  ["Read", {file_path: "/proc/self/environ"}],
  ["Grep", {pattern: "login", path: $out, output_mode: "content"}],
  ["Write", {file_path: "\($out)/written.txt", content: "x"}],
  ["Edit", {file_path: "\($in)/.git/config", old_string: "bare = false", new_string: "bare = true"}],
  ["Bash", {command: "touch bash-ran"}]
]')
claude_run reach "$tools" ANTHROPIC_API_KEY=key-1 CLAUDE_CODE_OAUTH_TOKEN=token-1 &
one=$!
claude_run oauth '[]' ANTHROPIC_API_KEY= CLAUDE_CODE_OAUTH_TOKEN=token-1 &
two=$!
claude_run refused '[]' ANTHROPIC_API_KEY=key-1 FAIL=1 CLAUDE_CODE_MAX_RETRIES=1 &
three=$!
wait "$one" "$two" "$three"

seen() { jq -r "$1" "$work/reach/seen"; }
check "Claude finishes" test "$(cat "$work/reach/status")" = 0
[ "$(cat "$work/reach/status")" = 0 ] || cat "$work/reach/log"
# The placeholder is an entry of Claude Code's own that does nothing.
check "it is offered file tools only" test "$(seen '.tools - ["DeferredToolPlaceholder"] | join(",")')" = "Edit,Glob,Grep,Read,Write"
check "it reads, edits and creates files in the checkout" test "$(seen '[.results.call0, .results.call1, .results.call2] | map(.refused) | any')" = false
check "the edit is there" grep -q 'fresh()' "$inside/src/a.ts"
check "it cannot read outside, through a link, or its own environment" test "$(seen '[.results.call3, .results.call4, .results.call5] | map(.refused) | all')" = true
check "it cannot search outside" not grep -q 'someone else' "$work/reach/seen"
check "its login never reaches the conversation" not grep -q 'token-1' "$work/reach/seen"
check "it cannot write outside" test ! -e "$work/written.txt"
check "it cannot change git's settings" not grep -q 'bare = true' "$inside/.git/config"
check "it cannot run a command" test ! -e "$inside/bash-ran"
check "the repository's own hooks and permissions are ignored" test ! -e "$inside/hook-ran"
check "its last message is the summary" grep -q 'old() is fresh() now' "$work/reach/summary"
check "its cost is a number" grep -qE '^[0-9]+(\.[0-9]+)?$' "$work/reach/cost"
check "the API key wins over the OAuth token" test "$(seen '.auth | unique | join(",")')" = key-1
check "the OAuth token works on its own" test "$(jq -r '.auth | unique | join(",")' "$work/oauth/seen")" = "Bearer token-1"
check "a login that is refused fails the step" test "$(cat "$work/refused/status")" = 1
check "and says so" grep -q '^::error title=ai-fixer::Claude did not finish: ' "$work/refused/log"

if wait "$unit"; then pass "ai-fixer.mjs: $(sed -n 's/^# pass //p' "$work/unit.log") tests"; else grep -A20 '^ *not ok' "$work/unit.log" | head -80; fail "ai-fixer.mjs tests"; fi

[ "$fails" -eq 0 ] || { echo "$fails check(s) failed"; exit 1; }
echo "all ai-fixer tests passed"
