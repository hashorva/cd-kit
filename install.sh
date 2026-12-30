#!/usr/bin/env bash
# cd-kit installer: writes caller workflows into a repository, pinned to a
# cd-kit release tag.
#
#   curl -fsSL https://raw.githubusercontent.com/hashorva/cd-kit/v0/install.sh \
#     | bash -s -- --ref v0
#
# Run with --help for options. Works on bash 3.2 (macOS) and later.
set -euo pipefail

CD_KIT_REPO="hashorva/cd-kit"
SELF_HOSTED_RUNS_ON='["self-hosted"]'
GITHUB_RUNS_ON='"ubuntu-latest"'
# --runner auto: one line per registered runner, "<status><TAB><custom labels, sorted, comma-joined>".
RUNNERS_JQ='.runners[] | [.status, ([.labels[] | select(.type == "custom") | .name] | sort | join(","))] | @tsv'
TEMPLATES="cd.yml cd-kit-update.yml"

ref=""
target="."
runner="github"
runs_on=""
visibility=""
branch="main"
working_directory="."
build_output=""
smoke_url=""
build_output_given=0
force=0
dry_run=0
catch_up=0
scorecard=0
notify=0
keep_prs=0
ai_review=0
fixer=0
flags=0
app_client_id=""
update=0
app_key_file=""

usage() {
  cat <<EOF
Usage: install.sh --ref <tag> [options]

Writes .github/workflows/cd.yml into the target repository. The workflow
calls cd-kit's reusable workflows pinned to <tag>. Its gate job is the one
required-check name for branch rulesets. The file is the same in every
repository: runner labels, the working directory and the build output are
repository variables (CD_RUNS_ON, CD_WORKING_DIRECTORY, CD_BUILD_OUTPUT), which
the installer sets with gh.

Options:
  --ref <tag>              cd-kit release tag to pin (required), e.g. v0 or v0.1.0
  --target <dir>           Repository to install into (default: .)
  --runner github|self-hosted|auto
                           GitHub-hosted (default); any self-hosted runner
                           (runs-on ["self-hosted"]); or auto: detect the
                           repository's registered self-hosted runners with gh
                           and use their labels, else GitHub-hosted
  --runs-on <json>         Explicit runs-on JSON, overrides --runner
                           e.g. '"ubuntu-24.04"' or '["self-hosted","linux"]'
  --visibility public|private
                           Repository visibility. Detected with gh when omitted.
                           Self-hosted runners are refused for public repos.
  --branch <name>          Branch that deploys to production (default: main)
  --working-directory <d>  Directory holding package.json (default: .)
  --build-output <paths>   Paths the deploy reads from the build, relative to the
                           working directory, separated by spaces; the deploy then
                           ships CI's build instead of building again. Set as the
                           repository variable CD_BUILD_OUTPUT. "-" sets none.
                           Default: detected from package.json (@astrojs/cloudflare:
                           "dist .wrangler/deploy", plus ".emdash" with emdash),
                           else none (the deploy builds). With emdash, also sets
                           D1_DATABASE_ID from the wrangler config.
  --smoke-url <url>        Production origin, e.g. https://example.com. Turns on the
                           dark deploy (upload with no traffic, smoke through a
                           version override, promote, watch, roll back) in place
                           of wrangler deploy. Sets CD_SMOKE_URL (README, Dark deploy).
  --app-client-id <id>     Client ID of the organization's GitHub App (organization
                           Administration: Read-only), so deploys use the included
                           GitHub-hosted minutes first. Sets the repository variable
                           CD_APP_CLIENT_ID. Needs --app-key-file.
  --app-key-file <path>    The App's private key (.pem); stored as the repository
                           secret CD_APP_PRIVATE_KEY, never printed
                           Set as the repository variable CD_WORKING_DIRECTORY.
  --catch-up               Also write cd-catch-up.yml, an hourly job that starts
                           listed workflows for a branch tip no run picked up
                           (e.g. a merge made with GITHUB_TOKEN). Edit the
                           workflows input in that file, or copy
                           templates/cd-catch-up-event.yml for event-driven
                           catch-up. Off by default.
  --notify                 Also write cd-notify.yml: opens one ci-red issue per failure
                           streak of the listed workflows and closes it on recovery.
                           Off by default.
  --keep-prs-current       Experimental. Also write cd-keep-prs-current.yml: after each push to
                           the production branch, and when a pull request becomes ready, merges
                           the default branch into what git can merge alone, and labels the
                           others needs-merge. No AI.
                           Needs the repository's GitHub App (--app-client-id). Off by default.
  --ai-review              Experimental. Set the repository variable CD_REVIEW=true: an AI
                           reviews each pull request after CI, inside cd.yml, and gate
                           requires a pass. A blocking review sends the pull request back
                           to draft; a pass marks it ready. Needs the repository secret
                           ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN. Off by default.
  --fixer                  Experimental. Also write cd-fixer.yml and set the repository
                           variable CD_FIXER=true: when CI fails on a Dependabot pull
                           request, an AI fixes the code and pushes, at most three times,
                           then hands over to a person. It never merges. Needs the App
                           (--app-client-id) and the login of the AI: for Claude the secret
                           CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY, for any other
                           CD_FIXER_COMMAND (README, Another AI). Off by default.
  --flags                  Experimental. Also write cd-flags.yml and set the repository
                           variable CD_FLAGS=true: users don't see new code, a person tries
                           it in production and releases it on the features page, without
                           a deploy. Also writes the code that reads a flag
                           (cd-kit/features.ts) and a guide for AI agents
                           (.agents/skills/cd-kit-flags), and cd-notify.yml, which
                           opens an issue when strangers can see a hidden feature.
                           Needs a Cloudflare Flagship app (CD_FLAGS_APP), a token for
                           it, and the required check "flags / check" (README,
                           flags.yml). Off by default.
  --scorecard              Experimental. Also write cd-scorecard.yml: every Monday it
                           rewrites one pinned issue with the numbers of the last weeks
                           (deploys, lead time, failures, CI time, what needed a person)
                           and keeps each week as JSON in a comment. Needs no token.
                           Off by default.
  --force                  Overwrite existing cd-kit files
  --update                 Re-render the installed cd-kit files from this release:
                           reads the pinned ref, the production branch and the
                           optional files from them, implies --force, and sets no
                           variables. Used by the cd-kit update workflow. With an
                           option such as --scorecard, it also adds its files.
  --dry-run                Print the files and variables instead of writing them
  -h, --help               Show this help
EOF
}

die() { echo "cd-kit: $*" >&2; exit 1; }
info() { echo "cd-kit: $*" >&2; }

need_arg() { [ $# -ge 2 ] && [ -n "$2" ] || die "$1 needs a value"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --ref) need_arg "$@"; ref="$2"; shift 2 ;;
    --target) need_arg "$@"; target="$2"; shift 2 ;;
    --runner) need_arg "$@"; runner="$2"; shift 2 ;;
    --runs-on) need_arg "$@"; runs_on="$2"; shift 2 ;;
    --visibility) need_arg "$@"; visibility="$2"; shift 2 ;;
    --branch) need_arg "$@"; branch="$2"; shift 2 ;;
    --working-directory) need_arg "$@"; working_directory="$2"; shift 2 ;;
    --build-output) need_arg "$@"; build_output="$2"; build_output_given=1; shift 2 ;;
    --smoke-url) need_arg "$@"; smoke_url="$2"; shift 2 ;;
    --app-client-id) need_arg "$@"; app_client_id="$2"; shift 2 ;;
    --app-key-file) need_arg "$@"; app_key_file="$2"; shift 2 ;;
    --catch-up) catch_up=1; shift ;;
    --scorecard) scorecard=1; shift ;;
    --notify) notify=1; shift ;;
    --keep-prs-current) keep_prs=1; shift ;;
    --ai-review) ai_review=1; shift ;;
    --fixer) fixer=1; shift ;;
    --flags) flags=1; notify=1; shift ;; # somebody must hear of a feature that got out
    --force) force=1; shift ;;
    --dry-run) dry_run=1; shift ;;
    --update) update=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
done

# --- validate inputs -------------------------------------------------------

# --update: take the settings from the installed files, so the update changes
# nothing but the cd-kit code in them.
if [ "$update" -eq 1 ]; then
  installed="$target/.github/workflows/cd.yml"
  [ -f "$installed" ] || die "--update: no cd.yml in $target/.github/workflows; install first"
  if ! grep -q 'vars.CD_RUNS_ON' "$installed" && grep -q 'self-hosted' "$installed"; then
    die "--update: this cd.yml has its runner labels written in. Set the repository variable CD_RUNS_ON to those labels first (gh variable set CD_RUNS_ON --body '<labels as JSON>'), then update"
  fi
  [ -n "$ref" ] || ref=$(sed -n 's/^# Installed by cd-kit (.*) at \(.*\)\.$/\1/p' "$installed" | head -1)
  installed_branch=$(sed -n 's/^    branches: \[\(.*\)\]$/\1/p' "$installed" | head -1)
  [ -z "$installed_branch" ] || branch=$installed_branch
  [ ! -f "$target/.github/workflows/cd-catch-up.yml" ] || catch_up=1
  if [ -f "$target/.github/workflows/cd-notify.yml" ]; then
    notify=1
    # The one part of the file a repository edits: which workflows it watches.
    notify_list=$(sed -n '/^    workflows:/,/^    types:/{/^    types:/!p;}' "$target/.github/workflows/cd-notify.yml")
    # The default until v0.18, which nobody edited.
    [ "$notify_list" != '    workflows: ["cd"]' ] || notify_list=""
  fi
  [ ! -f "$target/.github/workflows/cd-keep-prs-current.yml" ] || keep_prs=1
  [ ! -f "$target/.github/workflows/cd-fixer.yml" ] || fixer=1
  [ ! -f "$target/.github/workflows/cd-flags.yml" ] || flags=1
  [ ! -f "$target/.github/workflows/cd-scorecard.yml" ] || scorecard=1
  force=1
fi

[ -n "$ref" ] || { usage >&2; die "--ref is required (pin a release tag, e.g. v0)"; }
if [ -n "$app_client_id" ] || [ -n "$app_key_file" ]; then
  [ -n "$app_client_id" ] && [ -n "$app_key_file" ] || die "--app-client-id and --app-key-file go together"
  [ -r "$app_key_file" ] || die "cannot read the App key file $app_key_file"
fi
case "$ref" in
  main|master|HEAD) die "--ref must be a release tag, not a branch ($ref)" ;;
esac
case "$ref" in
  *[!A-Za-z0-9._-]*) die "invalid --ref: $ref" ;;
esac
case "$branch" in
  *[!A-Za-z0-9._/-]*) die "invalid --branch: $branch" ;;
esac
case "$working_directory" in
  *[!A-Za-z0-9._/-]*) die "invalid --working-directory: $working_directory" ;;
esac

if [ -z "$runs_on" ]; then
  case "$runner" in
    github) runs_on="$GITHUB_RUNS_ON" ;;
    self-hosted) runs_on="$SELF_HOSTED_RUNS_ON" ;;
    auto) ;; # resolved below, once the visibility is known
    *) die "--runner must be github, self-hosted or auto (got $runner)" ;;
  esac
fi

validate_runs_on() {
  case "$runs_on" in
    *"'"*) die "--runs-on must not contain single quotes" ;;
    \"*\"|\[*\]) ;;
    *) die "--runs-on must be JSON: a quoted label or an array, e.g. '\"ubuntu-latest\"'" ;;
  esac
}
[ -z "$runs_on" ] || validate_runs_on

[ -d "$target" ] || die "target directory not found: $target"
[ -f "$target/$working_directory/package.json" ] \
  || info "warning: no package.json in $target/$working_directory"

# What the deploy reads from the build, so it ships CI's build (CD_BUILD_OUTPUT).
# Only setups verified end to end are detected; anything else keeps the build in
# the deploy, which always works.
if [ "$update" -eq 0 ] && [ "$build_output_given" -eq 0 ] && grep -q '"@astrojs/cloudflare"' "$target/$working_directory/package.json" 2>/dev/null; then
  # .wrangler/deploy/config.json points wrangler at dist/server/wrangler.json;
  # without it wrangler bundles the source entry instead of what CI built.
  build_output="dist .wrangler/deploy"
  info "detected Astro with @astrojs/cloudflare: the deploy ships CI's build ($build_output)"
fi
[ "$build_output" != "-" ] || build_output=""
case $smoke_url in
  "" | https://*) ;;
  *) die "--smoke-url must be an https:// origin, e.g. https://example.com" ;;
esac
smoke_url=${smoke_url%/}
case $smoke_url in */*/*/* | *[!A-Za-z0-9.:/-]*) die "--smoke-url must be an origin without a path: $smoke_url" ;; esac

# EmDash: deployment-managed migrations, as EmDash's docs codify them
# (docs.emdashcms.com/deployment/core-migrations). The build writes the
# migration manifest to .emdash, so it travels with CI's build; the D1 database
# comes from the wrangler config. The target fingerprint is reviewed by a person
# (emdash migrate --status), so it is printed as the one step left.
d1_database=""
emdash_site=0
if [ "$update" -eq 0 ] && grep -q '"emdash"' "$target/$working_directory/package.json" 2>/dev/null; then
  emdash_site=1
  case " $build_output " in
    "  " | *" .emdash "*) ;;
    *) build_output="$build_output .emdash"; info "detected EmDash: the migration manifest travels with CI's build (.emdash)" ;;
  esac
  for f in wrangler.jsonc wrangler.json wrangler.toml; do
    wf="$target/$working_directory/$f"
    [ -f "$wf" ] || continue
    ids=$(grep -oE 'database_id"?[[:space:]]*[:=][[:space:]]*"[^"]+"' "$wf" | sed -E 's/.*"([^"]+)"$/\1/' || true)
    names=$(grep -oE 'database_name"?[[:space:]]*[:=][[:space:]]*"[^"]+"' "$wf" | sed -E 's/.*"([^"]+)"$/\1/' || true)
    if [ -n "$ids" ] && [ "$(printf '%s\n' "$ids" | wc -l | tr -d ' ')" -eq 1 ]; then d1_database=$ids
    elif [ -n "$names" ] && [ "$(printf '%s\n' "$names" | wc -l | tr -d ' ')" -eq 1 ]; then d1_database=$names
    fi
    break
  done
  if [ -n "$d1_database" ]; then
    info "detected EmDash's D1 database: $d1_database (repository variable D1_DATABASE_ID)"
  else
    info "warning: EmDash site, but no single D1 database in the wrangler config; set the repository variable D1_DATABASE_ID yourself"
  fi
fi
for p in $build_output; do
  case $p in
    /* | *..* | *[!A-Za-z0-9._/-]*) die "invalid --build-output path: $p (relative to the working directory, no '..')" ;;
  esac
done

if [ -z "$visibility" ] && command -v gh >/dev/null 2>&1; then
  visibility=$( (cd "$target" && gh repo view --json visibility -q .visibility 2>/dev/null) \
    | tr '[:upper:]' '[:lower:]' || true)
fi
case "$visibility" in
  public|private|internal|"") ;;
  *) die "--visibility must be public or private (got $visibility)" ;;
esac

# --runner auto: use the labels of the repository's registered self-hosted
# runners. Public repositories always get GitHub-hosted runners.
detect_runs_on() {
  local repo rows groups count labels total online json label list
  case "$visibility" in
    public)
      info "--runner auto: public repository, using GitHub-hosted runners"
      echo "$GITHUB_RUNS_ON"; return ;;
    private|internal) ;;
    *) die "--runner auto needs the repository visibility; pass --visibility private, or install gh" ;;
  esac
  command -v gh >/dev/null 2>&1 \
    || die "--runner auto needs gh logged in with admin access to the repository"
  repo=$( (cd "$target" && gh repo view --json nameWithOwner -q .nameWithOwner) 2>/dev/null || true)
  [ -n "$repo" ] || die "--runner auto: cannot identify the GitHub repository in $target"
  rows=$(gh api "repos/$repo/actions/runners" --paginate --jq "$RUNNERS_JQ" 2>/dev/null) \
    || die "--runner auto: cannot list the self-hosted runners of $repo (needs admin access); pass --runs-on instead"
  if [ -z "$rows" ]; then
    info "--runner auto: no self-hosted runners registered for $repo, using GitHub-hosted runners"
    info "  runners that register only when a job starts (ephemeral pools) are not detected; pass --runs-on for those"
    echo "$GITHUB_RUNS_ON"; return
  fi
  groups=$(printf '%s\n' "$rows" | awk -F '\t' '
    { n[$2]++; if ($1 == "online") o[$2]++ }
    END { for (k in n) printf "%d\t%d\t%s\n", n[k], o[k] + 0, k }')
  count=$(printf '%s\n' "$groups" | wc -l | tr -d ' ')
  if [ "$count" -gt 1 ]; then
    info "--runner auto: the self-hosted runners of $repo carry different labels:"
    printf '%s\n' "$groups" | sort -t "$(printf '\t')" -k 3 | while IFS=$'\t' read -r total online labels; do
      info "  [${labels:-no custom labels}] $total runner(s), $online online"
    done
    die "choose one set with --runs-on, e.g. --runs-on '[\"self-hosted\",\"<label>\"]'"
  fi
  IFS=$'\t' read -r total online labels <<<"$groups"
  json='["self-hosted"'
  if [ -n "$labels" ]; then
    IFS=',' read -r -a list <<<"$labels"
    for label in "${list[@]}"; do
      case "$label" in
        *[!A-Za-z0-9._-]*) die "--runner auto: unsupported runner label: $label; pass --runs-on instead" ;;
      esac
      json="$json,\"$label\""
    done
  fi
  json="$json]"
  info "--runner auto: $total self-hosted runner(s) for $repo, $online online: runs-on $json"
  [ "$online" -gt 0 ] || info "  warning: none is online now; jobs will wait until one is"
  echo "$json"
}

if [ -z "$runs_on" ]; then
  runs_on=$(detect_runs_on)
  validate_runs_on
fi

# Self-hosted runners execute untrusted pull-request code on a public repo.
self_hosted=0
case "$runs_on" in *self-hosted*) self_hosted=1 ;; esac
if [ "$self_hosted" -eq 1 ]; then
  case "$visibility" in
    public) die "self-hosted runners are not allowed for public repositories; use --runner github" ;;
    "") die "cannot detect repository visibility; pass --visibility private to use self-hosted runners" ;;
  esac
fi

# --- render ----------------------------------------------------------------

script_dir=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
fi

load() { # a file of cd-kit
  if [ -n "$script_dir" ] && [ -f "$script_dir/$1" ]; then
    cat "$script_dir/$1"
  else
    command -v curl >/dev/null 2>&1 || die "curl is required to fetch templates"
    curl -fsSL "https://raw.githubusercontent.com/$CD_KIT_REPO/$ref/$1" \
      || die "could not fetch $1 at $ref (does the tag exist?)"
  fi
}

# Bash 5.2 treats & in a ${var//pat/rep} replacement as the match; turn it off.
shopt -u patsub_replacement 2>/dev/null || true

render() {
  local out
  out=$(load "$1")
  out=${out//__CD_KIT_REF__/$ref}
  out=${out//__BRANCH__/$branch}
  if [ "$1" = templates/cd-notify.yml ] && [ -n "${notify_list:-}" ]; then
    out=${out/'    workflows: ["cd", "cd-flags"]'/$notify_list}
  fi
  printf '%s\n' "$out"
}

templates="$TEMPLATES"
[ "$catch_up" -eq 1 ] && templates="$templates cd-catch-up.yml"
[ "$notify" -eq 1 ] && templates="$templates cd-notify.yml"
[ "$keep_prs" -eq 1 ] && templates="$templates cd-keep-prs-current.yml"
[ "$fixer" -eq 1 ] && templates="$templates cd-fixer.yml"
[ "$flags" -eq 1 ] && templates="$templates cd-flags.yml"
[ "$scorecard" -eq 1 ] && templates="$templates cd-scorecard.yml"

# <file of cd-kit>=<where it goes>. A new place outside .github/workflows also goes into
# "Commit the change" in update.yml.
files=""
for name in $templates; do files="$files templates/$name=.github/workflows/$name"; done
if [ "$flags" -eq 1 ]; then
  files="$files app/cd-kit-flags/SKILL.md=.agents/skills/cd-kit-flags/SKILL.md app/features.ts=cd-kit/features.ts"
fi

for file in $files; do
  dest="$target/${file#*=}"
  content=$(render "${file%%=*}")
  if [ "$dry_run" -eq 1 ]; then
    printf '# --- %s ---\n%s\n' "$dest" "$content"
    continue
  fi
  if [ -e "$dest" ] && [ "$force" -ne 1 ]; then
    die "$dest exists. To add an option to this repository, run it again with --update, which keeps its settings; --force overwrites them"
  fi
  mkdir -p "$(dirname "$dest")"
  printf '%s\n' "$content" > "$dest"
  info "wrote $dest (cd-kit@$ref)"
done

# Most coding agents read skills from .agents/skills, Claude Code from .claude/skills: a link, so that
# there is one copy. Nothing to do where .claude/skills is itself a link to the first.
link_skill() {
  local link="$target/.claude/skills/cd-kit-flags"
  [ -e "$target/.claude" ] || [ -e "$target/CLAUDE.md" ] || return 0
  if [ -e "$link" ] || [ -L "$link" ] || [ -L "$target/.claude/skills" ]; then return 0; fi
  if [ "$dry_run" -eq 1 ]; then printf '# --- %s, a link to .agents/skills/cd-kit-flags ---\n' "$link"; return 0; fi
  mkdir -p "$target/.claude/skills"
  ln -s ../../.agents/skills/cd-kit-flags "$link"
  info "linked $link"
}
[ "$flags" -eq 0 ] || link_skill

# --- repository variables --------------------------------------------------
# The caller files are identical in every repository; what differs lives in
# repository variables, which move with the repository on a transfer.

variables=""
[ "$runs_on" = "$GITHUB_RUNS_ON" ] || variables="CD_RUNS_ON=$runs_on"
if [ "$working_directory" != "." ]; then
  variables="${variables:+$variables
}CD_WORKING_DIRECTORY=$working_directory"
fi
if [ -n "$build_output" ]; then
  variables="${variables:+$variables
}CD_BUILD_OUTPUT=$build_output"
fi
if [ -n "$app_client_id" ]; then
  variables="${variables:+$variables
}CD_APP_CLIENT_ID=$app_client_id"
fi
if [ -n "$d1_database" ]; then
  variables="${variables:+$variables
}D1_DATABASE_ID=$d1_database"
fi
if [ -n "$smoke_url" ]; then
  variables="${variables:+$variables
}CD_SMOKE_URL=$smoke_url"
fi
if [ "$ai_review" -eq 1 ]; then
  variables="${variables:+$variables
}CD_REVIEW=true"
fi
if [ "$fixer" -eq 1 ]; then
  variables="${variables:+$variables
}CD_FIXER=true"
fi
if [ "$flags" -eq 1 ]; then
  variables="${variables:+$variables
}CD_FLAGS=true"
fi

repo_name() {
  command -v gh >/dev/null 2>&1 || return 0
  (cd "$target" && gh repo view --json nameWithOwner -q .nameWithOwner) 2>/dev/null || true
}

set_variables() {
  local repo="" line name value failed=0
  [ -n "$variables" ] || return 0
  if [ "$dry_run" -eq 1 ]; then
    printf '%s\n' "$variables" | while IFS= read -r line; do
      printf '# repository variable %s\n' "$line"
    done
    return 0
  fi
  repo=$(repo_name)
  while IFS= read -r line; do
    name=${line%%=*}; value=${line#*=}
    if [ -n "$repo" ] && gh variable set "$name" --body "$value" -R "$repo" >/dev/null 2>&1; then
      info "set repository variable $name=$value on $repo"
    else
      failed=1
      info "warning: could not set repository variable $name; set it yourself:"
      info "  gh variable set $name --body '$value'"
    fi
  done <<EOF2
$variables
EOF2
  [ "$failed" -eq 0 ] || info "  until then, jobs run on GitHub-hosted runners from the repository root"
}
[ "$update" -eq 1 ] || set_variables

# The App key is a repository secret (it moves with the repository). Its value
# goes from the file to gh on stdin and is never printed.
set_app_key() {
  local repo
  [ -n "$app_key_file" ] || return 0
  if [ "$dry_run" -eq 1 ]; then
    printf '# repository secret CD_APP_PRIVATE_KEY from %s\n' "$app_key_file"
    return 0
  fi
  repo=$(repo_name)
  if [ -n "$repo" ] && gh secret set CD_APP_PRIVATE_KEY -R "$repo" < "$app_key_file" >/dev/null 2>&1; then
    info "set repository secret CD_APP_PRIVATE_KEY on $repo"
  else
    info "warning: could not set the repository secret CD_APP_PRIVATE_KEY; set it yourself:"
    info "  gh secret set CD_APP_PRIVATE_KEY < '$app_key_file'"
    info "  until then, deploys run on CD_RUNS_ON"
  fi
}
set_app_key

if [ "$dry_run" -ne 1 ] && [ "$update" -ne 1 ]; then
  # What runs the doctor here: Node, or Bun if there is no Node.
  runtime='node --input-type=module'
  if ! command -v node >/dev/null 2>&1 && command -v bun >/dev/null 2>&1; then runtime='bun run'; fi
  cat >&2 <<EOF
cd-kit: next steps
  1. Limit the "production" environment to the $branch branch and v*.*.* tags,
     on private repos too: without that rule a workflow on any branch can read
     its secrets. Then add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID as
     secrets on that environment only.
  2. In the branch ruleset, require the status check "gate", and do not set
     "Require deployments to succeed".
  3. Commit the files written above and open a pull request.
  After the merge, check all of it, and more, in one go. With --fix it also does
  1 (without the secrets) and 2 for you:
    curl -fsSL https://raw.githubusercontent.com/$CD_KIT_REPO/$ref/doctor.mjs | $runtime - <owner>/<repo>
EOF
  if [ "$emdash_site" -eq 1 ]; then
    cat >&2 <<EOF
  4. EmDash migrations run in the deploy, before the new code gets traffic. Give
     CLOUDFLARE_API_TOKEN "D1 Edit", build once, review the target with
       npx emdash migrate --status --account-id <account> --d1 ${d1_database:-<database>}
     and set the fingerprint it prints:
       gh variable set EMDASH_TARGET_FINGERPRINT --body '<fingerprint>'
     Until it is set, the deploy warns and EmDash migrates on the first request.
EOF
  fi
  if [ "$ai_review" -eq 1 ]; then
    cat >&2 <<EOF
  AI review (experimental): add the repository secret ANTHROPIC_API_KEY or
     CLAUDE_CODE_OAUTH_TOKEN. The review runs inside cd.yml and "gate"
     requires it, so the ruleset needs nothing more. Agents open pull requests
     as drafts and fix what the review blocks on; a pass marks them ready.
     With the App (--app-client-id), CD_REVIEW_AUTO_MERGE=true also turns on
     auto-merge for pull requests that are not critical. Rules of your own for
     the reviewer go in .github/ai-review-prompt.md.
EOF
  fi
  if [ "$fixer" -eq 1 ]; then
    cat >&2 <<EOF
  AI fixer (experimental): it starts once cd-fixer.yml is on $branch. It needs the
     App (--app-client-id) and the repository secret CLAUDE_CODE_OAUTH_TOKEN or
     ANTHROPIC_API_KEY. For another AI, set the variable CD_FIXER_COMMAND and the
     secret CD_FIXER_SECRETS (README, Another AI). To try it on a pull request that
     is already red:
       gh workflow run cd-fixer.yml -f pull-request=<number>
EOF
  fi
  if [ "$flags" -eq 1 ]; then
    cat >&2 <<EOF
  Feature flags (experimental): they start once cd-flags.yml is on $branch. Before that:
     1. In the Cloudflare dashboard, create a Flagship app, and a token for that app only,
        with Flagship App Read and Edit. Account Analytics Read is optional: the numbers
        on the features page need it.
     2. gh variable set CD_FLAGS_APP --body <app id>
     3. gh secret set CD_FLAGS_TOKEN --env production
     4. gh variable set CD_FLAGS_PANEL --body features.<your domain>
        The first run puts the features page there. It stays closed until you choose who may
        open it, and so who may release: Workers & Pages, the Worker <repository>-features,
        Access.
     Once it is on $branch, require the check "flags / check" in its ruleset, next to gate, so
     that nothing merges while it is red: doctor.mjs --fix does it (README, Check a repository).
     Then features go in flags.json, and every Worker asks with cd-kit/features.ts. The
     guide in .agents/skills/cd-kit-flags tells an AI agent how (README, flags.yml).
     With a test:flag script in package.json, CI also tests each feature with its flag on
     (README, ci.yml).
EOF
  fi
fi
