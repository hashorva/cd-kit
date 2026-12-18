#!/usr/bin/env bash
# Tests for the AI review loop: scripts/ai-review.mjs (scope, rounds, verdict, moves, prompt,
# comment, end to end against a fake GitHub), then the shape of ai-review.yml and of the review
# job and gate in templates/cd.yml that keep the loop safe.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
node --test scripts/ai-review.test.mjs

python3 -I - .github/workflows/ai-review.yml templates/cd.yml <<'PY'
import json, re, shlex, sys, yaml

fails = 0
def check(name, ok):
    global fails
    print(("ok   - " if ok else "FAIL - ") + name)
    fails += 0 if ok else 1

wf = yaml.safe_load(open(sys.argv[1]))
caller_text = open(sys.argv[2]).read()
caller = yaml.safe_load(caller_text)
jobs = wf["jobs"]
steps = jobs["review"]["steps"]
names = [s.get("name", s.get("uses", "")) for s in steps]
on = caller.get("on", caller.get(True))
call = caller["jobs"]["review"]
gate = caller["jobs"]["gate"]

check("no pull_request_target anywhere", "pull_request_target" not in open(sys.argv[1]).read() + caller_text)
check("cd.yml runs on pull requests, with no event types that would cancel a review mid-loop",
      on["pull_request"] is None or "types" not in (on["pull_request"] or {}))
check("a push cancels the run of the commit it replaces",
      caller["concurrency"]["cancel-in-progress"] == "${{ github.event_name == 'pull_request' }}")
check("the review runs after CI passes, on pull requests to the production branch, with CD_REVIEW",
      call["needs"] == "ci"
      and call["if"] == "${{ !cancelled() && github.event_name == 'pull_request' && github.base_ref == '__BRANCH__' && vars.CD_REVIEW == 'true' && needs.ci.result == 'success' }}")
check("the review calls ai-review.yml at the pinned ref", call["uses"] == "hashorva/cd-kit/.github/workflows/ai-review.yml@__CD_KIT_REF__")
check("the review passes both credentials and the App key",
      set(call["secrets"]) == {"ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "APP_PRIVATE_KEY"}
      and call["secrets"]["APP_PRIVATE_KEY"] == "${{ secrets.CD_APP_PRIVATE_KEY }}")
check("the review's settings come from repository variables",
      call["with"]["auto-merge"] == "${{ vars.CD_REVIEW_AUTO_MERGE }}"
      and call["with"]["max-rounds"] == "${{ vars.CD_REVIEW_MAX_ROUNDS }}"
      and call["with"]["app-client-id"] == "${{ vars.CD_APP_CLIENT_ID }}")
check("every input cd.yml passes exists in ai-review.yml", set(call["with"]) <= set(wf.get("on", wf.get(True))["workflow_call"]["inputs"]))
check("every secret cd.yml passes exists in ai-review.yml", set(call["secrets"]) <= set(wf.get("on", wf.get(True))["workflow_call"]["secrets"]))
check("the review job grants only what the verdict needs",
      call["permissions"] == {"contents": "read", "issues": "write", "pull-requests": "write"})
check("gate always runs after CI and the review", gate["needs"] == ["ci", "review"] and gate["if"] == "always()")
require = next(s for s in gate["steps"] if s["name"] == "Require a passing AI review")
check("gate requires the review exactly where the review runs",
      "${{ !cancelled() && " + require["if"] + " && needs.ci.result == 'success' }}" == call["if"])
# `checked` is skipped on pull requests, and a job condition without a status function gets an
# implicit success(), which is false when any job up the chain was skipped: the review would never run.
check("every cd.yml job that needs another names its status function",
      all(any(f in str(j.get("if", "")) for f in ("always()", "!cancelled()", "failure()", "success()"))
          for j in caller["jobs"].values() if j.get("needs")))
check("gate fails unless the review succeeded", 'REVIEW_RESULT" != success' in require["run"]
      and require["env"]["REVIEW_RESULT"] == "${{ needs.review.result }}" and "continue-on-error" not in require)
import subprocess
def gate_step(result):
    p = subprocess.run(["bash", "-e", "-c", require["run"]], env={"REVIEW_RESULT": result, "PATH": "/usr/bin:/bin"},
                       capture_output=True, text=True)
    return p.returncode, p.stdout
check("gate passes only when the review succeeded",
      gate_step("success")[0] == 0 and all(gate_step(r)[0] == 1 for r in ["failure", "cancelled", "skipped", ""]))
check("a review that did not run says a push starts one, not that findings exist",
      "Push a commit" in gate_step("skipped")[1] and "review comment" not in gate_step("skipped")[1]
      and "review comment" in gate_step("failure")[1])
check("gate checks CI first", gate["steps"][0]["name"] == "Require CI success")

verdict = jobs["verdict"]
check("verdict runs unless the run was cancelled, after scope and review",
      verdict["if"] == "${{ !cancelled() }}" and verdict["needs"] == ["scope", "review"])
check("a failed review is left to the verdict", jobs["review"].get("continue-on-error") is True)
check("review runs only when scope says so", jobs["review"]["if"] == "needs.scope.outputs.review == 'true'")
check("verdict reads every scope output", jobs["scope"]["outputs"]["all"] == "${{ toJSON(steps.scope.outputs) }}")
check("workflow grants no token by default", wf["permissions"] == {})
app = next(s for s in verdict["steps"] if s.get("id") == "app")
check("the App token is optional: a failure leaves it empty", app.get("continue-on-error") is True and app["if"] == "inputs.app-client-id != ''")
run = next(s for s in verdict["steps"] if "ai-review.mjs verdict" in s.get("run", ""))
check("the verdict comments with GITHUB_TOKEN and moves with the App token",
      run["env"]["GH_TOKEN"] == "${{ github.token }}" and run["env"]["APP_TOKEN"] == "${{ steps.app.outputs.token }}")
check("the round and the previous review reach the prompt",
      jobs["scope"]["outputs"]["round"] == "${{ steps.scope.outputs.round }}"
      and next(s for s in steps if s.get("id") == "context")["env"]["ROUND"] == "${{ needs.scope.outputs.round }}")

checkouts = [s for j in jobs.values() for s in j["steps"] if s.get("uses", "").startswith("actions/checkout@")]
check("every checkout drops its credentials", all(s["with"].get("persist-credentials") is False for s in checkouts))
pr_checkout = next(i for i, s in enumerate(steps) if s.get("name") == "Check out the pull request")
context = next(i for i, s in enumerate(steps) if s.get("id") == "context")
claude = next(i for i, s in enumerate(steps) if s.get("id") == "claude")
check("the prompt is built before the pull request's code is checked out", context < pr_checkout < claude)
check("the pull request is checked out at its head commit", steps[pr_checkout]["with"]["ref"] == "${{ github.event.pull_request.head.sha }}")
check("the repository's prompt is read through the API at the base commit",
      steps[context]["env"]["BASE_SHA"] == "${{ github.event.pull_request.base.sha }}")

action = steps[claude]
check("claude-code-action is pinned to a commit with its version",
      re.search(r"uses: anthropics/claude-code-action@[0-9a-f]{40} # v\d", open(sys.argv[1]).read()) is not None)
args = shlex.split(action["with"]["claude_args"])
def arg(flag):
    return args[args.index(flag) + 1] if flag in args else None
check("tools are a strict list", arg("--permission-mode") == "default")
check("the reviewer can only read and comment inline",
      arg("--allowedTools") == "Read,Grep,Glob,mcp__github_inline_comment__create_inline_comment")
check("no project settings from the pull request", arg("--setting-sources") == "user" and "--strict-mcp-config" in args)
schema = json.loads(arg("--json-schema"))
check("the result schema matches what the verdict accepts",
      schema["properties"]["verdict"]["enum"] == ["pass", "block"]
      and schema["properties"]["findings"]["items"]["properties"]["severity"]["enum"] == ["blocking", "note"]
      and set(schema["required"]) == {"verdict", "summary", "findings"}
      and schema["properties"]["resolved"]["items"]["type"] == "string")
check("the API key wins over the OAuth token",
      action["with"]["claude_code_oauth_token"] == "${{ secrets.ANTHROPIC_API_KEY == '' && secrets.CLAUDE_CODE_OAUTH_TOKEN || '' }}")
check("only the bot that started the run is allowed",
      action["with"]["allowed_bots"] == "${{ endsWith(github.actor, '[bot]') && github.actor || '' }}")
check("the verdict reads the structured result", jobs["review"]["outputs"]["result"] == "${{ steps.claude.outputs.structured_output }}")

sys.exit(1 if fails else 0)
PY
echo "all ai-review tests passed"
