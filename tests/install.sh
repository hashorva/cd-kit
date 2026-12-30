#!/usr/bin/env bash
# Tests for install.sh. Runs offline against the local templates/.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
installer="$root/install.sh"
fails=0

new_repo() {
  local d
  d=$(mktemp -d)
  echo '{"name":"t"}' > "$d/package.json"
  echo "$d"
}

pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; fails=$((fails + 1)); }

# check <name> <command...>: pass when the command succeeds.
check() {
  local name=$1; shift
  if "$@"; then pass "$name"; else fail "$name"; fi
}

# not <command...>: pass when the command fails.
not() { ! "$@"; }

expect_ok() {
  local name=$1; shift
  if "$@" >/dev/null 2>&1; then pass "$name"; else fail "$name"; fi
}

expect_err() {
  local name=$1; shift
  if "$@" >/dev/null 2>&1; then fail "$name"; else pass "$name"; fi
}

# Scratch dirs are not git repos, so gh cannot detect visibility there.
repo=$(new_repo)
expect_ok "installs with defaults" bash "$installer" --ref v0 --target "$repo"
wf="$repo/.github/workflows/cd.yml"
# shellcheck disable=SC2016 # a literal GitHub expression, not a shell one
RUNS_ON_INPUT='runs-on: ${{ github.event.repository.visibility != '"'"'public'"'"' && vars.CD_RUNS_ON || '"'"'"ubuntu-latest"'"'"' }}'
if grep -q 'hashorva/cd-kit/.github/workflows/ci.yml@v0' "$wf" \
  && grep -qF "$RUNS_ON_INPUT" "$wf" \
  && ! grep -q '__[A-Z_]*__' "$wf"; then
  pass "renders ref and the runs-on variable, no placeholders left"
else
  fail "renders ref and the runs-on variable, no placeholders left"
fi
base=$(new_repo)
bash "$installer" --ref v0 --target "$base" >/dev/null 2>&1
base_wf="$base/.github/workflows/cd.yml"
check "working directory comes from CD_WORKING_DIRECTORY" \
  grep -qF "working-directory: \${{ vars.CD_WORKING_DIRECTORY || '.' }}" "$wf"

check "renders a gate job on the same runs-on" \
  grep -qE '^  gate:$' "$wf"
check "gate runs on the same runs-on variable" \
  grep -qF "runs-on: \${{ fromJSON(github.event.repository.visibility != 'public' && vars.CD_RUNS_ON" "$wf"
check "deploys on vX.Y.Z tags too" grep -qF 'tags: ["v[0-9]+.[0-9]+.[0-9]+"]' "$wf"
check "deploy can be held with CD_DEPLOY_ENABLED" grep -qF "vars.CD_DEPLOY_ENABLED != 'false'" "$wf"
check "secrets are named, never inherited; deploy jobs get only the deploy secrets" python3 -I - "$wf" <<'PY'
import sys, yaml
jobs = yaml.safe_load(open(sys.argv[1]))["jobs"]
assert all(job.get("secrets") != "inherit" for job in jobs.values())
with_secrets = {name for name, job in jobs.items() if "secrets" in job}
assert with_secrets == {"pick", "review", "deploy", "release", "migrate"}, with_secrets
assert set(jobs["pick"]["secrets"]) == {"APP_PRIVATE_KEY", "BILLING_READ_TOKEN"}
assert set(jobs["review"]["secrets"]) == {"ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "APP_PRIVATE_KEY"}
deploy = {"CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CD_DEPLOY_SECRETS", "CD_MIGRATE_SECRETS"}
assert set(jobs["deploy"]["secrets"]) == deploy and set(jobs["release"]["secrets"]) == deploy
assert set(jobs["migrate"]["secrets"]) == {"CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"}
PY
check "picker skips pull requests, public repos and repos without CD_RUNS_ON" python3 -I - "$wf" <<'PY'
import sys, yaml
cond = yaml.safe_load(open(sys.argv[1]))["jobs"]["pick"]["if"]
for part in ("github.event_name != 'pull_request'", "visibility != 'public'", "vars.CD_RUNS_ON != ''"):
    assert part in cond, part
PY
check "deploy and release run where the picker says, CD_RUNS_ON otherwise" python3 -I - "$wf" <<'PY'
import sys, yaml
jobs = yaml.safe_load(open(sys.argv[1]))["jobs"]
for name in ("deploy", "release"):
    job = jobs[name]
    assert job["needs"] == ["gate", "pick"], name
    assert "needs.gate.result == 'success'" in job["if"], name
    assert job["with"]["runs-on"].startswith("${{ needs.pick.outputs.runs-on || ("), name
assert jobs["pick"]["needs"] == "checked"  # never ci: the answer is ready before the checks finish
PY
check "the deploy ships CI's build: CD_BUILD_OUTPUT feeds ci (not pull requests), deploy and release" python3 -I - "$wf" <<'PY'
import sys, yaml
jobs = yaml.safe_load(open(sys.argv[1]))["jobs"]
assert jobs["ci"]["with"]["build-artifact-path"] == "${{ github.event_name != 'pull_request' && vars.CD_BUILD_OUTPUT || '' }}"
for name in ("deploy", "release"):
    assert jobs[name]["with"]["build-artifact-path"] == "${{ vars.CD_BUILD_OUTPUT }}", name
PY
check "CD_TEST_SCRIPTS feeds ci only; CD_NODE_VERSION_FILE feeds every job that installs" python3 -I - "$wf" <<'PY'
import sys, yaml
jobs = yaml.safe_load(open(sys.argv[1]))["jobs"]
assert [n for n, j in jobs.items() if "test-scripts" in j.get("with", {})] == ["ci"]
assert jobs["ci"]["with"]["test-scripts"] == "${{ vars.CD_TEST_SCRIPTS }}"
for name in ("ci", "deploy", "release", "migrate"):
    assert jobs[name]["with"]["node-version-file"] == "${{ vars.CD_NODE_VERSION_FILE }}", name
PY
check "EmDash migrations: restore point and migrate before the deploy, check after" python3 -I - "$root/.github/workflows/deploy-cloudflare.yml" <<'PY'
import sys, yaml
steps = [s.get("name") for s in yaml.safe_load(open(sys.argv[1]))["jobs"]["deploy"]["steps"]]
migrate = steps.index("EmDash restore point and migrations")
check = steps.index("EmDash migrations check")
for deploy in ("Deploy with the deploy:ci script", "Deploy with wrangler"):
    assert migrate < steps.index(deploy) < check, deploy
assert steps.index("Unpack CI's build") < migrate
PY
check "dark deploy: on with CD_SMOKE_URL, instead of wrangler deploy, with cd-kit's own script at the called ref" python3 -I - "$root/.github/workflows/deploy-cloudflare.yml" <<'PY'
import sys, yaml
steps = {s.get("name"): s for s in yaml.safe_load(open(sys.argv[1]))["jobs"]["deploy"]["steps"]}
co, dark, plain = steps["Check out cd-kit's dark deploy script"], steps["Dark deploy"], steps["Deploy with wrangler"]
assert "vars.CD_SMOKE_URL != ''" in co["if"] and "vars.CD_SMOKE_URL != ''" in dark["if"]
assert "vars.CD_SMOKE_URL == ''" in plain["if"]
for s in (co, dark, plain):
    assert "steps.hook.outputs.script != 'true'" in s["if"]
assert co["with"]["repository"] == "${{ job.workflow_repository }}"
assert co["with"]["ref"] == "${{ job.workflow_sha }}"
assert co["with"]["persist-credentials"] is False
assert ".cd-kit/scripts/dark-deploy.mjs" in dark["run"]
assert dark["env"]["CD_DEPLOY_SECRETS"] == "${{ secrets.CD_DEPLOY_SECRETS }}"
names = list(steps)
assert names.index("EmDash restore point and migrations") < names.index("Dark deploy") < names.index("EmDash migrations check")
PY
check "the self-test deploys CI's build, like the template" python3 -I - "$root/.github/workflows/self-test.yml" <<'PY'
import sys, yaml
jobs = yaml.safe_load(open(sys.argv[1]))["jobs"]
paths = jobs["e2e-ci"]["with"]["build-artifact-path"]
assert paths and jobs["e2e-deploy"]["with"]["build-artifact-path"] == paths
PY
check "no catch-up file by default" test ! -e "$repo/.github/workflows/cd-catch-up.yml"
check "no scorecard by default" test ! -e "$repo/.github/workflows/cd-scorecard.yml"
check "no keep-prs-current file by default" test ! -e "$repo/.github/workflows/cd-keep-prs-current.yml"
check "no ai-review file by default" test ! -e "$repo/.github/workflows/cd-ai-review.yml"
check "no fixer file by default" test ! -e "$repo/.github/workflows/cd-fixer.yml"
check "no flags file by default" test ! -e "$repo/.github/workflows/cd-flags.yml"
check "writes cd-kit-update.yml by default" test -f "$repo/.github/workflows/cd-kit-update.yml"
upd="$repo/.github/workflows/cd-kit-update.yml"
check "update can be started by cd-kit's notify App (workflow_dispatch)" grep -qE '^  workflow_dispatch:' "$upd"
check "update calls the reusable update workflow at the ref" grep -qF 'hashorva/cd-kit/.github/workflows/update.yml@v0' "$upd"
check "update passes only the App key as a secret" python3 -I - "$upd" <<'PY'
import sys, yaml
job = yaml.safe_load(open(sys.argv[1]))["jobs"]["update"]
assert set(job["secrets"]) == {"APP_PRIVATE_KEY"}, job["secrets"]
PY

expect_err "refuses to overwrite without --force" bash "$installer" --ref v0 --target "$repo"
expect_ok "overwrites with --force" bash "$installer" --ref v0.1.0 --target "$repo" --force
check "--force writes new ref" grep -q '@v0.1.0' "$wf"

expect_err "requires --ref" bash "$installer" --target "$(new_repo)"
expect_err "rejects branch as ref" bash "$installer" --ref main --target "$(new_repo)"
expect_err "rejects unknown option" bash "$installer" --ref v0 --bogus
expect_err "rejects non-JSON runs-on" bash "$installer" --ref v0 --runs-on ubuntu-latest --target "$(new_repo)"

expect_err "rejects unknown --runner" bash "$installer" --ref v0 --runner bogus --target "$(new_repo)"
expect_err "refuses self-hosted on public repo" \
  bash "$installer" --ref v0 --runner self-hosted --visibility public --target "$(new_repo)"
expect_err "refuses self-hosted when visibility unknown" \
  bash "$installer" --ref v0 --runner self-hosted --target "$(new_repo)"
expect_err "refuses self-hosted --runs-on labels on public repo" \
  bash "$installer" --ref v0 --runs-on '["self-hosted","linux"]' --visibility public --target "$(new_repo)"

repo=$(new_repo)
expect_ok "allows self-hosted on private repo" \
  bash "$installer" --ref v0 --runner self-hosted --visibility private --target "$repo"
out=$(bash "$installer" --ref v0 --runner self-hosted --visibility private --target "$repo" --force 2>&1)
check "asks to set CD_RUNS_ON when it cannot" grep -qF "gh variable set CD_RUNS_ON --body '[\"self-hosted\"]'" <<<"$out"

repo=$(new_repo)
expect_ok "allows custom self-hosted labels on private repo" \
  bash "$installer" --ref v0 --runs-on '["self-hosted","linux"]' --visibility private --target "$repo"
check "caller file is identical whatever the labels" \
  cmp -s "$repo/.github/workflows/cd.yml" "$base_wf"

repo=$(new_repo)
expect_ok "--keep-prs-current writes cd-keep-prs-current.yml" bash "$installer" --ref v0 --target "$repo" --force --keep-prs-current
kp="$repo/.github/workflows/cd-keep-prs-current.yml"
check "keep-prs-current runs on push to the production branch" grep -q 'branches: \[main\]' "$kp"
check "keep-prs-current signs in with the repository App only" grep -qF "APP_PRIVATE_KEY: \${{ secrets.CD_APP_PRIVATE_KEY }}" "$kp"
check "keep-prs-current has no placeholders left" not grep -q '__[A-Z_]*__' "$kp"
check "--update keeps keep-prs-current" bash "$installer" --update --target "$repo"
check "keep-prs-current still there after --update" test -f "$kp"
rm "$kp"
check "--update --keep-prs-current adds it to a repository that has cd-kit" bash "$installer" --update --target "$repo" --keep-prs-current
check "keep-prs-current looks at every branch" grep -qF 'branch-prefixes: "*"' "$kp"

# In a repository of its own, so that the checks below see the default files only.
fixer_repo="$repo-fixer"
mkdir -p "$fixer_repo"
expect_ok "--fixer writes cd-fixer.yml" bash "$installer" --ref v0 --target "$fixer_repo" --fixer
fx="$fixer_repo/.github/workflows/cd-fixer.yml"
check "the fixer has no placeholders left" not grep -q '__[A-Z_]*__' "$fx"
check "the fixer calls ai-fixer.yml pinned to the ref" grep -qF 'uses: hashorva/cd-kit/.github/workflows/ai-fixer.yml@v0' "$fx"
out=$(bash "$installer" --ref v0 --target "$fixer_repo" --force --fixer --dry-run 2>&1)
check "--fixer sets CD_FIXER=true" grep -qxF '# repository variable CD_FIXER=true' <<<"$out"
out=$(bash "$installer" --update --target "$fixer_repo" --dry-run 2>&1)
check "--update keeps the fixer" grep -qF 'cd-fixer.yml ---' <<<"$out"
check "--update does not switch it on again" not grep -q 'CD_FIXER=true' <<<"$out"

flags_repo="$repo-flags"
mkdir -p "$flags_repo"
expect_ok "--flags writes cd-flags.yml" bash "$installer" --ref v0 --target "$flags_repo" --flags --branch prod
fl="$flags_repo/.github/workflows/cd-flags.yml"
check "the flags have no placeholders left" not grep -q '__[A-Z_]*__' "$fl"
check "the flags call flags.yml pinned to the ref" grep -qF 'uses: hashorva/cd-kit/.github/workflows/flags.yml@v0' "$fl"
check "the flags follow the production branch" grep -qF 'production-branch: prod' "$fl"
out=$(bash "$installer" --ref v0 --target "$flags_repo" --force --flags --dry-run 2>&1)
check "--flags sets CD_FLAGS=true" grep -qxF '# repository variable CD_FLAGS=true' <<<"$out"
out=$(bash "$installer" --update --target "$flags_repo" --dry-run 2>&1)
check "--update keeps the flags" grep -qF 'cd-flags.yml ---' <<<"$out"
check "--update does not switch the flags on again" not grep -q 'CD_FLAGS=true' <<<"$out"
check "with the flags comes who tells when their run fails" grep -qxF '    workflows: ["cd", "cd-flags"]' "$flags_repo/.github/workflows/cd-notify.yml"
skill=".agents/skills/cd-kit-flags/SKILL.md"
check "the flags bring their code, byte for byte" cmp "$root/app/features.ts" "$flags_repo/cd-kit/features.ts"
check "and the guide for agents, byte for byte" cmp "$root/app/cd-kit-flags/SKILL.md" "$flags_repo/$skill"
check "no Claude Code, no .claude folder" test ! -e "$flags_repo/.claude"
expect_err "code that is there is not overwritten without --force" bash "$installer" --ref v0 --target "$flags_repo" --flags
echo changed >"$flags_repo/cd-kit/features.ts"; rm -r "$flags_repo/.agents"; echo rules >"$flags_repo/CLAUDE.md"
expect_ok "--update brings both back" bash "$installer" --update --target "$flags_repo"
check "the code is current again" cmp "$root/app/features.ts" "$flags_repo/cd-kit/features.ts"
check "Claude Code finds the guide through a link" test "$(readlink "$flags_repo/.claude/skills/cd-kit-flags")/SKILL.md" = "../../$skill" -a -f "$flags_repo/.claude/skills/cd-kit-flags/SKILL.md"
expect_ok "and a second update leaves the link" bash "$installer" --update --target "$flags_repo"
rm -r "$flags_repo/.claude"; mkdir "$flags_repo/.claude"; ln -s ../.agents/skills "$flags_repo/.claude/skills"
expect_ok "a .claude/skills that is itself a link" bash "$installer" --update --target "$flags_repo"
check "gets no link inside" test ! -L "$flags_repo/.agents/skills/cd-kit-flags/cd-kit-flags" -a ! -L "$flags_repo/.agents/skills/cd-kit-flags"
rm "$flags_repo/.claude/skills"; mkdir "$flags_repo/own"; ln -s ../own "$flags_repo/.claude/skills"
expect_ok "a .claude/skills that links to another folder" bash "$installer" --update --target "$flags_repo"
check "is left alone" test -z "$(ls -A "$flags_repo/own")"
plain="$repo-plain"; mkdir -p "$plain"; echo rules >"$plain/CLAUDE.md"
expect_ok "an install without flags" bash "$installer" --ref v0 --target "$plain"
check "writes only workflows" test "$(cd "$plain" && find . -type f -o -type l | grep -v '^./.github/workflows/' | sort)" = "./CLAUDE.md"
repo=$(new_repo)
out=$(bash "$installer" --ref v0 --target "$repo" --ai-review --dry-run 2>&1)
check "--ai-review sets CD_REVIEW=true" grep -qxF '# repository variable CD_REVIEW=true' <<<"$out"
check "--ai-review writes no extra workflow" not grep -q 'cd-ai-review.yml' <<<"$out"
out=$(bash "$installer" --ref v0 --target "$(new_repo)" --dry-run 2>&1)
check "without --ai-review, CD_REVIEW is not set" not grep -qE '^# repository variable CD_REVIEW=' <<<"$out"
expect_ok "--ai-review installs" bash "$installer" --ref v0 --target "$repo" --ai-review
wf="$repo/.github/workflows/cd.yml"
check "cd.yml calls ai-review.yml pinned to the ref" grep -qF 'uses: hashorva/cd-kit/.github/workflows/ai-review.yml@v0' "$wf"
check "the review runs only on pull requests to the production branch, with CD_REVIEW" \
  grep -qF "if: \${{ !cancelled() && github.event_name == 'pull_request' && github.base_ref == 'main' && vars.CD_REVIEW == 'true' && needs.ci.result == 'success' }}" "$wf"
check "gate waits for CI and the review" grep -qxF '    needs: [ci, review]' "$wf"
check "cd.yml never uses pull_request_target" not grep -q pull_request_target "$wf"
repo=$(new_repo)
expect_ok "--catch-up writes cd-catch-up.yml" bash "$installer" --ref v0 --target "$repo" --catch-up
cu="$repo/.github/workflows/cd-catch-up.yml"
check "catch-up renders branch" grep -q 'branch: main' "$cu"
check "catch-up runs-on comes from the variable" grep -qF "$RUNS_ON_INPUT" "$cu"
check "catch-up has no placeholders left" not grep -q '__[A-Z_]*__' "$cu"
expect_err "refuses self-hosted catch-up on public repo" \
  bash "$installer" --ref v0 --runner self-hosted --visibility public --catch-up --target "$(new_repo)"

repo=$(new_repo)
bash "$installer" --ref v0-next --target "$repo" --branch release >/dev/null 2>&1
check "an option alone stops, and names --update" \
  grep -qF -- '--update' <<<"$(bash "$installer" --ref v0 --target "$repo" --scorecard 2>&1)"
expect_ok "--update adds an option to a repository that has cd-kit" bash "$installer" --update --target "$repo" --scorecard
check "the added option keeps the pin and the branch" \
  test "$(grep -c -E 'scorecard.yml@v0-next$|production-branch: release$' "$repo/.github/workflows/cd-scorecard.yml")" -eq 2

repo=$(new_repo)
expect_ok "--scorecard writes cd-scorecard.yml" bash "$installer" --ref v0 --target "$repo" --scorecard --branch release
sc="$repo/.github/workflows/cd-scorecard.yml"
check "the scorecard calls scorecard.yml pinned to the ref" \
  grep -qF 'uses: hashorva/cd-kit/.github/workflows/scorecard.yml@v0' "$sc"
check "the scorecard renders the branch" grep -qF 'production-branch: release' "$sc"
check "the scorecard's runs-on comes from the variable" grep -qF "$RUNS_ON_INPUT" "$sc"
check "the scorecard has no placeholders left" not grep -q '__[A-Z_]*__' "$sc"
printf '# stale\n' >> "$sc"
expect_ok "--update keeps the scorecard" bash "$installer" --update --target "$repo"
check "--update brings the scorecard up to date" not grep -qF '# stale' "$sc"

repo=$(new_repo)
expect_ok "--notify writes cd-notify.yml" bash "$installer" --ref v0 --target "$repo" --notify
nf="$repo/.github/workflows/cd-notify.yml"
check "notify calls notify-failure pinned to the ref" \
  grep -q 'hashorva/cd-kit/.github/workflows/notify-failure.yml@v0' "$nf"
check "notify triggers on workflow_run completed" grep -qF 'types: [completed]' "$nf"
check "notify filters fork runs and failure/success conclusions" grep -q "head_repository.full_name == github.repository" "$nf"
check "notify passes run id to notify-failure" grep -qE 'run-id:.*workflow_run\.id' "$nf"
check "notify grants actions read and issues write" grep -qE '^      actions: read$' "$nf"
check "notify grants actions read and issues write" grep -qE '^      issues: write$' "$nf"
check "notify has no placeholders left" not grep -q '__[A-Z_]*__' "$nf"
check "notify renders branch and the runs-on variable" grep -qF "$RUNS_ON_INPUT" "$nf"
check "notify renders branch" grep -q "only-branch: main" "$nf"
check "notify never uses pull_request_target" not grep -q pull_request_target "$nf"
check "notify also writes cd.yml" test -f "$repo/.github/workflows/cd.yml"
check "notify is off by default" test ! -e "$(new_repo)/.github/workflows/cd-notify.yml"
expect_err "refuses self-hosted notify on public repo" \
  bash "$installer" --ref v0 --runner self-hosted --visibility public --notify --target "$(new_repo)"

for t in "$root"/templates/*.yml; do
  check "$(basename "$t") has no runs-on or working-directory placeholder" \
    not grep -qE '__RUNS_ON__|__WORKING_DIRECTORY__' "$t"
done

# cd-kit's own CI stays on GitHub-hosted runners.
check "own CI has no self-hosted labels" not grep -l self-hosted \
  "$root/.github/workflows/self-test.yml" "$root/.github/workflows/release.yml" \
  "$root/.github/workflows/flowchart-check.yml"

repo=$(new_repo)
out=$(bash "$installer" --ref v0 --target "$repo" --dry-run --branch release --working-directory app)
if [ ! -e "$repo/.github/workflows/cd.yml" ] \
  && grep -q "branches: \[release\]" <<<"$out" \
  && grep -q "repository variable CD_WORKING_DIRECTORY=app" <<<"$out"; then
  pass "--dry-run prints and writes nothing"
else
  fail "--dry-run prints and writes nothing"
fi

out=$(bash "$installer" --ref v0 --target "$(new_repo)" --runs-on '["a&b"]' --visibility private --dry-run)
check "& survives in the variable" grep -qF 'CD_RUNS_ON=["a&b"]' <<<"$out"

keyfile=$(mktemp)
echo "not-a-real-key-for-tests" > "$keyfile"
astro=$(new_repo); echo '{"name":"t","dependencies":{"astro":"7.4.14","@astrojs/cloudflare":"14.4.10"}}' > "$astro/package.json"
out=$(bash "$installer" --ref v0 --target "$astro" --dry-run 2>&1)
check "Astro on Cloudflare: the deploy ships CI's build, hidden folder included" grep -qxF '# repository variable CD_BUILD_OUTPUT=dist .wrangler/deploy' <<<"$out"
out=$(bash "$installer" --ref v0 --target "$(new_repo)" --dry-run 2>&1)
check "an undetected project sets no CD_BUILD_OUTPUT (the deploy builds)" not grep -q "repository variable CD_BUILD_OUTPUT" <<<"$out"
out=$(bash "$installer" --ref v0 --target "$astro" --build-output - --dry-run 2>&1)
check "--build-output - sets none, even when detected" not grep -q 'repository variable CD_BUILD_OUTPUT' <<<"$out"
out=$(bash "$installer" --ref v0 --target "$(new_repo)" --build-output 'build out/.meta' --dry-run 2>&1)
check "--build-output sets the given paths" grep -qxF '# repository variable CD_BUILD_OUTPUT=build out/.meta' <<<"$out"
expect_err "--build-output refuses paths outside the working directory" bash "$installer" --ref v0 --target "$(new_repo)" --build-output '../dist' --dry-run
expect_err "--build-output refuses absolute paths" bash "$installer" --ref v0 --target "$(new_repo)" --build-output '/dist' --dry-run
emdash=$(new_repo); echo '{"name":"t","dependencies":{"astro":"7.4.14","@astrojs/cloudflare":"14.4.10","emdash":"1.7.0"}}' > "$emdash/package.json"
printf '{\n\t"d1_databases": [{ "binding": "DB", "database_name": "site", "database_id": "851e290e-f64f-48f0-8f1f-577b9be0d7f4" }]\n}\n' > "$emdash/wrangler.jsonc"
out=$(bash "$installer" --ref v0 --target "$emdash" --dry-run 2>&1)
check "EmDash: the migration manifest travels with CI's build" grep -qxF '# repository variable CD_BUILD_OUTPUT=dist .wrangler/deploy .emdash' <<<"$out"
check "EmDash: D1_DATABASE_ID from the wrangler config's database_id" grep -qxF '# repository variable D1_DATABASE_ID=851e290e-f64f-48f0-8f1f-577b9be0d7f4' <<<"$out"
printf '{ "d1_databases": [{ "binding": "DB", "database_name": "site" }] }\n' > "$emdash/wrangler.jsonc"
out=$(bash "$installer" --ref v0 --target "$emdash" --dry-run 2>&1)
check "EmDash: D1_DATABASE_ID falls back to the database name" grep -qxF '# repository variable D1_DATABASE_ID=site' <<<"$out"
rm "$emdash/wrangler.jsonc"; printf '[[d1_databases]]\nbinding = "DB"\ndatabase_name = "site"\ndatabase_id = "abc-123"\n' > "$emdash/wrangler.toml"
out=$(bash "$installer" --ref v0 --target "$emdash" --dry-run 2>&1)
check "EmDash: D1_DATABASE_ID from wrangler.toml" grep -qxF '# repository variable D1_DATABASE_ID=abc-123' <<<"$out"
out=$(bash "$installer" --ref v0 --target "$emdash" --build-output 'dist .emdash' --dry-run 2>&1)
check "EmDash: .emdash is not added twice" grep -qxF '# repository variable CD_BUILD_OUTPUT=dist .emdash' <<<"$out"
out=$(bash "$installer" --ref v0 --target "$(new_repo)" --smoke-url https://example.com/ --dry-run 2>&1)
check "--smoke-url sets CD_SMOKE_URL, trailing slash dropped" grep -qxF '# repository variable CD_SMOKE_URL=https://example.com' <<<"$out"
expect_err "--smoke-url refuses http" bash "$installer" --ref v0 --target "$(new_repo)" --smoke-url http://example.com --dry-run
expect_err "--smoke-url refuses a path" bash "$installer" --ref v0 --target "$(new_repo)" --smoke-url https://example.com/blog --dry-run
out=$(bash "$installer" --ref v0 --target "$astro" --dry-run 2>&1)
check "not EmDash: no D1_DATABASE_ID" not grep -q 'D1_DATABASE_ID' <<<"$out"
out=$(bash "$installer" --ref v0 --target "$(new_repo)" --app-client-id Iv1.test --app-key-file "$keyfile" --dry-run)
check "dry-run names the App variable" grep -qF 'repository variable CD_APP_CLIENT_ID=Iv1.test' <<<"$out"
check "dry-run names the App secret" grep -qF 'repository secret CD_APP_PRIVATE_KEY from' <<<"$out"
check "dry-run never prints the key" not grep -qF not-a-real-key <<<"$out"
expect_err "--app-client-id needs --app-key-file" bash "$installer" --ref v0 --target "$(new_repo)" --app-client-id Iv1.test
expect_err "--app-key-file must be readable" \
  bash "$installer" --ref v0 --target "$(new_repo)" --app-client-id Iv1.test --app-key-file /nonexistent.pem

# --runner auto, against a stand-in gh. The stand-in applies the installer's
# real --jq filter to a fixture with jq, so the filter itself is tested too.
if command -v jq >/dev/null 2>&1; then
  fakebin=$(mktemp -d)
  cat > "$fakebin/gh" <<'GH'
#!/usr/bin/env bash
case "$1" in
  repo)
    case "$*" in
      *nameWithOwner*) [ -n "${FAKE_GH_REPO:-}" ] || exit 1; echo "$FAKE_GH_REPO" ;;
      *visibility*) [ -n "${FAKE_GH_VISIBILITY:-}" ] || exit 1; echo "$FAKE_GH_VISIBILITY" ;;
      *) exit 1 ;;
    esac ;;
  variable)
    [ -n "${FAKE_GH_LOG:-}" ] || exit 1
    echo "$*" >> "$FAKE_GH_LOG" ;;
  secret)
    [ -n "${FAKE_GH_LOG:-}" ] || exit 1
    echo "$* stdin=$(cat)" >> "$FAKE_GH_LOG" ;;
  api)
    [ "${FAKE_GH_API_FAIL:-0}" != 1 ] || exit 1
    [ "$2" = "repos/$FAKE_GH_REPO/actions/runners" ] || exit 1
    filter=""
    while [ $# -gt 0 ]; do
      if [ "$1" = --jq ]; then filter=$2; fi
      shift
    done
    jq -r "$filter" "$FAKE_GH_RUNNERS" ;;
  *) exit 1 ;;
esac
GH
  chmod +x "$fakebin/gh"

  # fixture <file> <status:label,label>...: a runners API response.
  fixture() {
    local f=$1 spec st lbls sep="" i=0 l
    local -a arr
    shift
    {
      printf '{"total_count":%d,"runners":[' $#
      for spec in "$@"; do
        st=${spec%%:*}; lbls=${spec#*:}
        printf '%s{"id":%d,"name":"r%d","status":"%s","labels":[{"name":"self-hosted","type":"read-only"},{"name":"Linux","type":"read-only"}' \
          "$sep" "$i" "$i" "$st"
        if [ -n "$lbls" ]; then
          IFS=',' read -r -a arr <<<"$lbls"
          for l in "${arr[@]}"; do printf ',{"name":"%s","type":"custom"}' "$l"; done
        fi
        printf ']}'
        sep=","; i=$((i + 1))
      done
      printf ']}'
    } > "$f"
  }

  # auto <visibility> <fixture-file> <installer args...>
  auto() {
    local vis=$1 fx=$2
    shift 2
    : > "$ghlog"
    PATH="$fakebin:$PATH" FAKE_GH_REPO=acme/app FAKE_GH_VISIBILITY="$vis" FAKE_GH_RUNNERS="$fx" \
      FAKE_GH_LOG="$ghlog" bash "$installer" --ref v0 --runner auto "$@"
  }

  fx=$(mktemp)
  ghlog=$(mktemp)
  fixture "$fx" "online:foo-ci" "offline:foo-ci"
  repo=$(new_repo)
  expect_ok "auto installs on one label set" auto PRIVATE "$fx" --target "$repo"
  check "auto sets CD_RUNS_ON to the detected labels" \
    grep -qF 'variable set CD_RUNS_ON --body ["self-hosted","foo-ci"] -R acme/app' "$ghlog"

  fixture "$fx" "online:gpu,foo-ci" "online:foo-ci,gpu"
  repo=$(new_repo)
  expect_ok "auto installs several shared labels" auto PRIVATE "$fx" --target "$repo"
  check "auto sets shared labels sorted" \
    grep -qF 'CD_RUNS_ON --body ["self-hosted","foo-ci","gpu"]' "$ghlog"

  fixture "$fx" "online:" "online:"
  repo=$(new_repo)
  expect_ok "auto installs runners with no custom labels" auto PRIVATE "$fx" --target "$repo"
  check "auto sets plain self-hosted" grep -qF 'CD_RUNS_ON --body ["self-hosted"] -R' "$ghlog"

  fixture "$fx" "offline:foo-ci"
  repo=$(new_repo)
  out=$(auto PRIVATE "$fx" --target "$repo" 2>&1) || true
  if grep -qF 'CD_RUNS_ON --body ["self-hosted","foo-ci"]' "$ghlog" \
    && grep -q "none is online" <<<"$out"; then
    pass "auto warns when no runner is online"
  else
    fail "auto warns when no runner is online"
  fi

  fixture "$fx" "online:foo-ci" "online:bar-ci"
  expect_err "auto refuses several label sets" auto PRIVATE "$fx" --target "$(new_repo)"

  fixture "$fx" "online:a*b"
  expect_err "auto refuses an unsupported label" auto PRIVATE "$fx" --target "$(new_repo)"

  fixture "$fx"
  repo=$(new_repo)
  expect_ok "auto falls back with no runners" auto PRIVATE "$fx" --target "$repo"
  check "auto with no runners sets no variable" not grep -q CD_RUNS_ON "$ghlog"

  fixture "$fx" "online:foo-ci"
  repo=$(new_repo)
  expect_ok "auto on a public repo installs" \
    env FAKE_GH_API_FAIL=1 PATH="$fakebin:$PATH" FAKE_GH_REPO=acme/app FAKE_GH_VISIBILITY=PUBLIC \
    bash "$installer" --ref v0 --runner auto --target "$repo"
  check "auto on a public repo installs the same file, without listing runners" \
    cmp -s "$repo/.github/workflows/cd.yml" "$base_wf"

  expect_err "auto refuses when the runner list fails" \
    env FAKE_GH_API_FAIL=1 PATH="$fakebin:$PATH" FAKE_GH_REPO=acme/app FAKE_GH_VISIBILITY=PRIVATE \
    FAKE_GH_RUNNERS="$fx" bash "$installer" --ref v0 --runner auto --target "$(new_repo)"
  expect_err "auto refuses when visibility is unknown" auto "" "$fx" --target "$(new_repo)"

  : > "$ghlog"
  PATH="$fakebin:$PATH" FAKE_GH_REPO=acme/app FAKE_GH_LOG="$ghlog" \
    bash "$installer" --ref v0 --target "$(new_repo)" --app-client-id Iv1.test --app-key-file "$keyfile" >/dev/null 2>&1
  check "sets the App variable" grep -qF 'variable set CD_APP_CLIENT_ID --body Iv1.test -R acme/app' "$ghlog"
  check "sets the App key as a repository secret from the file" \
    grep -qF 'secret set CD_APP_PRIVATE_KEY -R acme/app stdin=not-a-real-key-for-tests' "$ghlog"
else
  echo "skip - --runner auto tests (jq not installed)"
fi

repo=$(new_repo)
expect_ok "--runs-on overrides --runner auto" \
  bash "$installer" --ref v0 --runner auto --runs-on '"ubuntu-24.04"' --target "$repo"
out=$(bash "$installer" --ref v0 --runner auto --runs-on '"ubuntu-24.04"' --target "$(new_repo)" --dry-run)
check "--runs-on wins over auto" grep -qF 'CD_RUNS_ON="ubuntu-24.04"' <<<"$out"

# --update: keeps the installed settings, adds missing files, sets no variables.
repo=$(new_repo)
bash "$installer" --ref v0.1.0 --target "$repo" --branch release --notify >/dev/null 2>&1
rm "$repo/.github/workflows/cd-kit-update.yml"
printf '# stale\n' >> "$repo/.github/workflows/cd.yml"
python3 -I - "$repo/.github/workflows/cd-notify.yml" <<'PY'
import sys
text = open(sys.argv[1]).read()
open(sys.argv[1], "w").write(text.replace('workflows: ["cd", "cd-flags"]', 'workflows:\n      ["cd", "R&D nightly"]'))
PY
out=$(bash "$installer" --update --target "$repo" --working-directory app 2>&1)
check "--update keeps the pinned ref" grep -qF 'cd-kit/.github/workflows/ci.yml@v0.1.0' "$repo/.github/workflows/cd.yml"
check "--update keeps the production branch" grep -qF 'branches: [release]' "$repo/.github/workflows/cd.yml"
check "--update keeps the optional files" grep -qF 'notify-failure.yml@v0.1.0' "$repo/.github/workflows/cd-notify.yml"
check "--update keeps the list of watched workflows" python3 -I - "$repo/.github/workflows/cd-notify.yml" <<'PY'
import sys, yaml
on = yaml.safe_load(open(sys.argv[1]))[True]["workflow_run"]
assert on == {"workflows": ["cd", "R&D nightly"], "types": ["completed"]}, on
PY
sed -i '/^    workflows:/{N;s/.*/    workflows: ["cd"]/}' "$repo/.github/workflows/cd-notify.yml"
bash "$installer" --update --target "$repo" >/dev/null 2>&1
check "--update brings the default list of before v0.19 up to date" grep -qxF '    workflows: ["cd", "cd-flags"]' "$repo/.github/workflows/cd-notify.yml"
check "--update overwrites changed files" not grep -qF '# stale' "$repo/.github/workflows/cd.yml"
check "--update adds files that are new in cd-kit" test -f "$repo/.github/workflows/cd-kit-update.yml"
check "--update sets no variables" not grep -q 'repository variable' <<<"$out"
check "--update adds no catch-up file that was not there" test ! -e "$repo/.github/workflows/cd-catch-up.yml"
# The trial repository pins @v0-next: --update --ref moves the pin, later updates keep it.
check "--update --ref moves the pin to v0-next" bash "$installer" --update --ref v0-next --target "$repo"
check "a later --update keeps v0-next" bash "$installer" --update --target "$repo"
check "every cd-kit call is at v0-next" python3 -I - "$repo/.github/workflows" <<'PY'
import pathlib, re, sys
refs = set(re.findall(r"uses: hashorva/cd-kit/\S+@(\S+)", "".join(p.read_text() for p in pathlib.Path(sys.argv[1]).glob("*.yml"))))
assert refs == {"v0-next"}, refs
PY
expect_err "--update needs an installed cd.yml" bash "$installer" --update --target "$(new_repo)"
repo=$(new_repo)
mkdir -p "$repo/.github/workflows"
printf '# Installed by cd-kit (https://github.com/hashorva/cd-kit) at v0.\njobs:\n  ci:\n    with:\n      runs-on: \x27["self-hosted","x"]\x27\n' > "$repo/.github/workflows/cd.yml"
expect_err "--update refuses a cd.yml with runner labels written in" bash "$installer" --update --target "$repo"

check "deploy runs a migrate:ci script before any new code gets traffic, without the GitHub token" python3 -I - "$root/.github/workflows/deploy-cloudflare.yml" <<'PY'
import sys, yaml
steps = yaml.safe_load(open(sys.argv[1]))["jobs"]["deploy"]["steps"]
names = [s.get("name") for s in steps]
by = {s.get("name"): s for s in steps}
mig = by["Migrate with the migrate:ci script"]
i = names.index("Migrate with the migrate:ci script")
assert names.index("Unpack CI's build") < names.index("Build") < i
assert names.index("EmDash restore point and migrations") < i
for deploy in ("Deploy with the deploy:ci script", "Check out cd-kit's dark deploy script", "Dark deploy", "Deploy with wrangler"):
    assert i < names.index(deploy), deploy
assert "steps.tip.outputs.stale == 'false'" in mig["if"]
assert "steps.hook.outputs.migrate == 'true'" in mig["if"]
assert mig["env"]["CD_DEPLOY_SECRETS"] == "${{ secrets.CD_DEPLOY_SECRETS }}"
assert mig["env"]["CD_MIGRATE_SECRETS"] == "${{ secrets.CD_MIGRATE_SECRETS }}"
assert [s.get("name") for s in steps if "CD_MIGRATE_SECRETS" in str(s)] == ["Migrate with the migrate:ci script"]
assert mig["env"]["CD_CLOUDFLARE_API_TOKEN"] == "${{ secrets.CLOUDFLARE_API_TOKEN }}"
assert mig["env"]["DEPLOY_REF_TYPE"] == "${{ github.ref_type }}"
assert "GH_TOKEN" not in mig["env"] and "github.token" not in str(mig)
assert "::add-mask::" in mig["run"]
assert mig["run"].rstrip().endswith('"$PM" run migrate:ci')
PY

check "migrate:ci gets the keys of both secrets, CD_MIGRATE_SECRETS last, and neither JSON" python3 -I - "$root/.github/workflows/deploy-cloudflare.yml" <<'PY'
import json, os, pathlib, subprocess, sys, tempfile, yaml
steps = yaml.safe_load(open(sys.argv[1]))["jobs"]["deploy"]["steps"]
run = next(s["run"] for s in steps if s.get("name") == "Migrate with the migrate:ci script")
tmp = pathlib.Path(tempfile.mkdtemp())
pm = tmp / "pm"
pm.write_text("#!/usr/bin/env bash\nenv -0 > \"$OUT\"\n")
pm.chmod(0o755)
def migrate(deploy, own):
    out = tmp / "env"
    out.unlink(missing_ok=True)
    env = {"PATH": os.environ["PATH"], "PM": str(pm), "OUT": str(out), "CD_CLOUDFLARE_API_TOKEN": "", "CD_CLOUDFLARE_ACCOUNT_ID": "", "CD_DEPLOY_SECRETS": deploy, "CD_MIGRATE_SECRETS": own}
    done = subprocess.run(["bash", "-c", run], env=env, capture_output=True, text=True)
    got = dict(x.split("=", 1) for x in out.read_text().split("\0") if x) if out.exists() else None
    return done, got
done, got = migrate(json.dumps({"A": "1", "SAME": "deploy"}), json.dumps({"URL": "one\ntwo", "SAME": "migrate"}))
assert done.returncode == 0, done.stderr
assert (got["A"], got["URL"], got["SAME"]) == ("1", "one\ntwo", "migrate"), got
assert "CD_DEPLOY_SECRETS" not in got and "CD_MIGRATE_SECRETS" not in got
assert "::add-mask::two" in done.stdout and "Secrets from CD_MIGRATE_SECRETS: SAME URL" in done.stdout
for deploy, own in ((json.dumps({"A": "1"}), ""), ("", json.dumps({"A": "1"}))):
    done, got = migrate(deploy, own)
    assert done.returncode == 0 and got["A"] == "1", (done.stderr, got)
done, got = migrate("", "hunter2")
assert done.returncode != 0 and got is None and "::error::CD_MIGRATE_SECRETS must be a JSON object" in done.stdout
assert "hunter2" not in done.stdout + done.stderr, done.stderr
PY

check "migrate:ci runs only with CD_MIGRATE=true; script and switch must agree" python3 -I - "$root/.github/workflows/deploy-cloudflare.yml" "$root/.github/workflows/self-test.yml" <<'PY'
import json, os, shutil, subprocess, sys, tempfile, yaml
wf = yaml.safe_load(open(sys.argv[1]))
inputs = wf[True]["workflow_call"]["inputs"]
assert inputs["migrate"]["default"] == "" and inputs["migrate"]["type"] == "string"
steps = {s.get("name"): s for s in wf["jobs"]["deploy"]["steps"]}
names = list(steps)
hook = steps["Find deploy:ci and migrate:ci scripts"]
# The switch is checked before anything is migrated, EmDash's migrations included.
assert names.index("Find deploy:ci and migrate:ci scripts") < names.index("EmDash restore point and migrations")
assert hook["env"]["CD_MIGRATE"] == "${{ inputs.migrate || vars.CD_MIGRATE }}"
assert yaml.safe_load(open(sys.argv[2]))["jobs"]["e2e-deploy"]["with"]["migrate"] == "${{ 'true' }}"
node = os.path.dirname(shutil.which("node"))

def run(scripts, switch):
    with tempfile.TemporaryDirectory() as d:
        json.dump({"scripts": scripts}, open(os.path.join(d, "package.json"), "w"))
        out = os.path.join(d, "out")
        open(out, "w").close()
        env = {"PATH": node + ":/usr/bin:/bin", "GITHUB_OUTPUT": out, "CD_MIGRATE": switch, "DEPLOY_ENVIRONMENT": "production"}
        p = subprocess.run(["bash", "-c", hook["run"]], cwd=d, env=env, capture_output=True, text=True)
        got = dict(l.split("=", 1) for l in open(out).read().split())
        return p.returncode, got, p.stdout

mig = {"migrate:ci": "true"}
for scripts, switch, code, migrate, says in [
    ({}, "", 0, "false", None),
    ({}, "false", 0, "false", None),
    ({}, "true", 1, None, "::error::CD_MIGRATE is true, but package.json has no migrate:ci script"),
    (mig, "true", 0, "true", "::notice::CD_MIGRATE is true: the migrate:ci script migrates the production database"),
    (mig, "false", 0, "false", "::warning::CD_MIGRATE is false"),
    (mig, "", 1, None, "::error::package.json has a migrate:ci script, but CD_MIGRATE is not set"),
    (mig, "True", 1, None, "::error::CD_MIGRATE must be true or false"),
    ({}, "yes", 1, None, "::error::CD_MIGRATE must be true or false"),
]:
    case = (sorted(scripts), switch)
    rc, got, stdout = run(scripts, switch)
    assert rc == code, (case, rc, stdout)
    assert got.get("migrate") == migrate, (case, got)
    assert got.get("script") == "false", (case, got)
    if says:
        assert says in stdout, (case, stdout)
    else:
        assert "::" not in stdout, (case, stdout)
rc, got, _ = run({"deploy:ci": "true", **mig}, "true")
assert rc == 0 and got == {"script": "true", "migrate": "true"}, got
PY

check "deploy runs a deploy:ci script with named secrets and CD_DEPLOY_SECRETS" python3 -I - "$root/.github/workflows/deploy-cloudflare.yml" <<'PY'
import sys, yaml
steps = yaml.safe_load(open(sys.argv[1]))["jobs"]["deploy"]["steps"]
by = {s.get("name"): s for s in steps}
hook = by["Deploy with the deploy:ci script"]
assert "steps.hook.outputs.script == 'true'" in hook["if"]
assert "steps.hook.outputs.script != 'true'" in by["Deploy with wrangler"]["if"]
assert "toJSON(secrets)" not in str(hook["env"])
assert hook["env"]["CD_CLOUDFLARE_API_TOKEN"] == "${{ secrets.CLOUDFLARE_API_TOKEN }}"
assert hook["env"]["CD_DEPLOY_SECRETS"] == "${{ secrets.CD_DEPLOY_SECRETS }}"
assert "::add-mask::" in hook["run"]
assert hook["env"]["GH_TOKEN"] == "${{ github.token }}"
assert "trap 'git config --local --unset-all" in hook["run"]
assert hook["run"].rstrip().endswith('"$PM" run deploy:ci')
PY

check "repository variables reach the CI scripts and the deploy build" python3 -I - "$root/.github/workflows/ci.yml" "$root/.github/workflows/deploy-cloudflare.yml" <<'PY'
import sys, yaml
for path, before in ((sys.argv[1], "Lint"), (sys.argv[2], "Download build artifact")):
    jobs = yaml.safe_load(open(path))["jobs"]
    steps = next(iter(jobs.values()))["steps"]
    names = [s.get("name") for s in steps]
    i = names.index("Repository variables as environment variables")
    assert names[i + 1] == before, (path, names[i + 1])
    assert "secrets" not in str(steps[i]["env"]), path
PY

check "cd.yml names the environment secrets for deploy, release and migrate" python3 -I - "$root/templates/cd.yml" <<'PY2'
import sys, yaml
jobs = yaml.safe_load(open(sys.argv[1]))["jobs"]
for name in ("deploy", "release", "migrate"):
    s = jobs[name]["secrets"]
    assert s["CLOUDFLARE_API_TOKEN"] == "${{ secrets.CLOUDFLARE_API_TOKEN }}", name
    assert s["CLOUDFLARE_ACCOUNT_ID"] == "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}", name
for name in ("deploy", "release"):
    assert jobs[name]["secrets"]["CD_DEPLOY_SECRETS"] == "${{ secrets.CD_DEPLOY_SECRETS }}", name
    assert jobs[name]["secrets"]["CD_MIGRATE_SECRETS"] == "${{ secrets.CD_MIGRATE_SECRETS }}", name
PY2

check "the end-to-end self-test calls the deploy with the template's secrets" python3 -I - "$root/templates/cd.yml" "$root/.github/workflows/self-test.yml" <<'PY2'
import sys, yaml
template = yaml.safe_load(open(sys.argv[1]))["jobs"]["deploy"]["secrets"]
selftest = yaml.safe_load(open(sys.argv[2]))["jobs"]["e2e-deploy"]["secrets"]
assert template == selftest, (template, selftest)
PY2

[ "$fails" -eq 0 ] || { echo "$fails test(s) failed"; exit 1; }
echo "all tests passed"
