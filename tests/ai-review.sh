#!/usr/bin/env bash
# Tests for the AI review gate: scripts/ai-review.mjs (scope, verdict, prompt, comment, end
# to end against a fake GitHub), then the shape of ai-review.yml and its caller template that
# keeps the gate safe.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
node --test scripts/ai-review.test.mjs

python3 -I - .github/workflows/ai-review.yml templates/cd-ai-review.yml <<'PY'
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

check("no pull_request_target anywhere", "pull_request_target" not in open(sys.argv[1]).read() + caller_text)
check("caller runs on pull requests to the production branch", on["pull_request"]["branches"] == ["__BRANCH__"])
check("caller wakes on auto-merge changes and labels",
      {"auto_merge_enabled", "auto_merge_disabled", "labeled", "ready_for_review"} <= set(on["pull_request"]["types"]))
check("only a push cancels a running review", caller["concurrency"]["cancel-in-progress"] == "${{ github.event.action == 'synchronize' }}")
check("caller grants no token by default", caller["permissions"] == {})
gate = caller["jobs"]["review-gate"]
check("review-gate always runs after the review", gate["needs"] == "review" and gate["if"] == "always()")
check("review-gate fails unless the review succeeded", 'REVIEW_RESULT" != success' in gate["steps"][0]["run"])
check("caller passes both credentials", set(caller["jobs"]["review"]["secrets"]) == {"ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"})

check("verdict always runs and needs scope and review", jobs["verdict"]["if"] == "always()" and jobs["verdict"]["needs"] == ["scope", "review"])
check("a failed review is left to the verdict", jobs["review"].get("continue-on-error") is True)
check("review runs only when scope says so", jobs["review"]["if"] == "needs.scope.outputs.review == 'true'")
check("verdict reads every scope output", jobs["scope"]["outputs"]["all"] == "${{ toJSON(steps.scope.outputs) }}")
check("workflow grants no token by default", wf["permissions"] == {})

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
      and set(schema["required"]) == {"verdict", "summary", "findings"})
check("the API key wins over the OAuth token",
      action["with"]["claude_code_oauth_token"] == "${{ secrets.ANTHROPIC_API_KEY == '' && secrets.CLAUDE_CODE_OAUTH_TOKEN || '' }}")
check("only the bot that started the run is allowed",
      action["with"]["allowed_bots"] == "${{ endsWith(github.actor, '[bot]') && github.actor || '' }}")
check("the verdict reads the structured result", jobs["review"]["outputs"]["result"] == "${{ steps.claude.outputs.structured_output }}")

sys.exit(1 if fails else 0)
PY
echo "all ai-review tests passed"
