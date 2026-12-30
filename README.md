# cd-kit

Reusable, auto-installing continuous deployment for JavaScript and TypeScript projects that deploy to Cloudflare Workers.

It packages versioned GitHub Actions reusable workflows and an installer that adds them to any repository. CI detects npm, pnpm, Yarn or Bun and runs the project's own lint, typecheck, test and build scripts. Callers pin a release tag.

This repository is public. Public repositories stay on GitHub-hosted runners. Private repositories set their own self-hosted runner labels in the repository variable `CD_RUNS_ON`.

## If it hurts, do it more often

Deploying hurts when it is rare and big. Done for every small change, it becomes routine. cd-kit is a way to get every change to production as fast and as safely as possible. It comes from daily practice and from Valentina Servile's book *Continuous Deployment* (O'Reilly, 2024), which builds on Jez Humble and David Farley's *Continuous Delivery* (2010) and Martin Fowler's "Frequency Reduces Difficulty", where the idea comes from.

- **One small change per pull request, ideally one commit.** A small change is quick to review, quick to test and cheap to roll back.
- **Every merge to the production branch deploys to production**, with no manual step, so that branch is always deployable.
- **Deploying is not releasing.** Unfinished work ships hidden behind a feature flag and is switched on separately ([`flags.yml`](#flagsyml-experimental)).
- **The pipeline is the only way to production, and it is fast.** CI runs on every push, and `gate` is the one required check. With the feature flags on there is a second, `flags / check`.
- **Roll back by deploying an older tag.** Database changes expand first and contract later, so a rollback never breaks the data.

## From issue to everyone: where cd-kit stands

The book describes the whole chain, from slicing an issue to learning from what reached production. cd-kit covers part of it today. The chart shows each stage, the chapters it rests on, what cd-kit does now and what is missing. [`docs/gap-map.md`](docs/gap-map.md) gives the details and the book's sections for every stage.

The book assumes people write and review the code. In the repositories that use cd-kit, AI agents write most of it, so the chart also shows where AI works in the chain. Those pieces (🤖) are our additions, not the book's: solid when built, dashed when planned. A new piece starts as an opt-in experiment and becomes a default only after a repository has proved it.

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "ui-sans-serif, system-ui, sans-serif", "lineColor": "#62748e", "primaryTextColor": "#0f172b", "edgeLabelBackground": "#f1f5f9", "clusterBkg": "#f8fafc", "clusterBorder": "#cad5e2", "titleColor": "#314158"}}}%%
flowchart TD
  subgraph book ["The chain: what the book asks, what cd-kit does today"]
    direction TB
    s1("🟡 1 · Issue and slicing · ch. 6–8<br/>small vertical slices, a story template,<br/>a deployment plan before the first commit<br/><b>today:</b> a guide: one Feature issue, its milestone,<br/>one sub-issue per pull request (experimental)<br/><b>missing:</b> template and plan")
    s2("🟡 2 · Coding · ch. 3, 4, 7, 8<br/>flag in the first commit, expand and contract,<br/>tests in the same change<br/><b>today:</b> each pull request names its flag (experimental);<br/>the other rules are prose in each repository")
    s3("🟡 3 · Pull request and CI · ch. 1, 3, 4, 9, 10<br/><b>today:</b> ci.yml and gate on every push;<br/>migration alone runs the live code<br/>on the new schema (experimental);<br/>a feature’s tests run with its flag on, and off (experimental)<br/><b>missing:</b> flake check")
    s4("🟡 4 · Review · ch. 4, 5<br/>reviewed before the merge, never after<br/><b>today:</b> review loop inside gate (experimental);<br/>critical pull requests also need a person")
    s5("🟡 5 · Merge · ch. 1, 2, 5<br/>no manual step after the main branch<br/><b>today:</b> auto-merge after a passing review<br/>for non-critical pull requests (experimental);<br/>open ones stay current with git alone,<br/>and collisions are named before the merge (experimental)<br/><b>missing:</b> merge window, someone on watch")
    s6("🟡 6 · Deploy · ch. 1, 4, 8, 10<br/>every merge deploys; a migration deploys alone<br/><b>today:</b> dark deploy, automatic rollback,<br/>migrations before traffic with CD_MIGRATE=true<br/><b>missing:</b> a record linking deploy, issue and review")
    s7("🟡 7 · Test in production · ch. 11<br/><b>today:</b> smoke paths in the dark deploy, 5xx watch;<br/>after each deploy and daily, a check that hidden is hidden;<br/>a person turns the new feature on for their own browser,<br/>then says “It works” or “It is broken” on one page<br/>(experimental)<br/><b>missing:</b> scheduled smoke")
    s8("🟡 8 · Release to everyone · ch. 3, 12<br/>a flag change, not a deploy: ramp from a few percent<br/>to everyone in hours; flagged code is inventory<br/><b>today:</b> a button on the features page sets the share,<br/>only after a test in production; the page shows<br/>who has what, asked live (experimental)<br/><b>missing:</b> steps by the clock, a stop on errors")
    s9("🟡 9 · Cleanup · ch. 8, 9<br/>remove a flag a week or two after 100%<br/><b>today:</b> a reminder after 14 days, with the issue<br/>prepared (experimental)<br/><b>missing:</b> the removal itself")
    s10("🟡 10 · Learn · ch. 2, 4<br/>DORA metrics, flow ratio, readiness inventory<br/><b>today:</b> a weekly scorecard in one issue,<br/>with every week kept as data (experimental)<br/><b>missing:</b> incidents do not become checks")
    s1 --> s2 --> s3 --> s4 --> s5 --> s6 --> s7 --> s8 --> s9 --> s10
  end

  subgraph ai ["🤖 AI in the chain: our additions, not in the book"]
    direction TB
    a1("🤖 built: agents plan on GitHub, from a guide<br/>that cd-kit installs and keeps current<br/>planned: a deployment plan that the review checks against")
    a2("🤖 in use: coding agents write the code<br/>planned: each written rule becomes a CI check")
    a3("🤖 built: AI fixer repairs red Dependabot pull requests:<br/>lint, typecheck, test and build judge each edit before the push,<br/>at most 3 tries · a person merges")
    a4("🤖 built: AI review loop, required by gate<br/>blocks: back to draft with findings, the agent fixes and pushes<br/>passes: marked ready · 5 blocks in a row: a person decides")
    a5("🤖 built: a passing review turns on auto-merge<br/>(critical pull requests: a person merges)")
    a6("🤖 planned: on-call agent watches after a merge at night<br/>and opens the smallest revert first")
    a8("🤖 planned: release agent proposes the next ramp step<br/>from the metrics; a person approves it")
    a9("🤖 planned: cleanup agent opens the flag-removal pull request")
    a10("🤖 planned: retrospective agent reads the scorecard<br/>and proposes the one check to add")
    a1 ~~~ a2 ~~~ a3 ~~~ a4 ~~~ a5 ~~~ a6 ~~~ a8 ~~~ a9 ~~~ a10
  end

  s10 -. "the next issue" .-> s1
  s1 -.- a1
  s2 -.- a2
  s3 -.- a3
  s4 -.- a4
  s5 -.- a5
  s6 -.- a6
  s8 -.- a8
  s9 -.- a9
  s10 -.- a10

  subgraph legend ["Legend"]
    direction LR
    k1("🟡 partly covered")
    k2("🔴 missing")
    k3("🤖 built: our addition")
    k4("🤖 planned: our addition")
  end

  classDef partly fill:#fef3c6,stroke:#e17100,color:#7b3306
  classDef missing fill:#ffe4e6,stroke:#ec003f,color:#8b0836
  classDef aibuilt fill:#ede9fe,stroke:#7c3aed,color:#3b0764
  classDef aiplanned fill:#f5f3ff,stroke:#a78bfa,color:#4c1d95,stroke-dasharray:5 4
  class s1,s2,s3,s4,s5,s6,s7,s8,s9,s10,k1 partly
  class k2 missing
  class a1,a2,a3,a4,a5,k3 aibuilt
  class a6,a8,a9,a10,k4 aiplanned
```

**What you get when you adopt cd-kit** (30 December 2026). *Ready* is part of the default install and runs on every pull request and merge. *Experimental* works and is off until you turn it on; each one's section says what it still has to prove before it becomes a default.

| Stage | Ready | Experimental, and how to turn it on | Missing |
|---|---|---|---|
| 1 · Issue and slicing | | a guide that AI agents plan by (`--flags`) | story template, deployment plan |
| 2 · Coding | | each pull request names its flag (`--flags`) | checks for the rules that are only prose |
| 3 · Pull request and CI | `ci.yml` and `gate` | a migration ships alone (`CD_MIGRATIONS_PATHS`)<br/>an AI repairs red Dependabot pull requests (`--fixer`); it was tried on six and repaired none yet, because each needed a change it may not make (lockfile, `overrides` or deploy configuration)<br/>the tests of a feature run with its flag on, and must fail with it off (a `test:flag` script) | flake check |
| 4 · Review | | an AI reviews every pull request before its merge (`--ai-review`); on real pull requests since 18 December | |
| 5 · Merge | | a passing review merges what is not critical (`CD_REVIEW_AUTO_MERGE`)<br/>open pull requests stay current with the main branch, and conflicts are flagged, without AI (`--keep-prs-current`) | merge window |
| 6 · Deploy | every merge, uploaded hidden, tried, then promoted, with automatic rollback | | a record that links deploy, issue and review |
| 7 · Test in production | smoke paths and an error watch | turn a feature on for your own browser, on one page (`--flags`); first done on a live site on 29 December, while a signed-out visitor still got "Not found" | smoke tests on a schedule |
| 8 · Release to everyone | | a button on the same page (`--flags`); no real feature has been released with it yet | steps by the clock, a stop on errors |
| 9 · Cleanup | | a reminder after 14 days, with the issue prepared (`--flags`) | the removal itself |
| 10 · Learn | | a weekly scorecard in one pinned issue (`--scorecard`); measured on real repositories, not yet kept for a month | incidents that become checks |

In short: from the pull request to production, cd-kit is ready to use. From deployed to released, it works and is still proving itself: it counts once a real feature has gone all the way through. The order of the next pieces is at the end of the gap map.

## The standard

cd-kit is a standard, not a menu. Every repository that uses it is built, checked and deployed the same way, and stays **portable**: it can move from a personal account to an organization, back again, or to another organization with a plain GitHub transfer, and keep working with no change to its files or settings. A repository follows the standard when all of this holds:

1. **Workflows come from cd-kit.** The repository holds only the caller files from `templates/`, pinned to `@v0` (one repository may be the [trial repository](#trial-repository), pinned to `@v0-next`). Repositories differ only in inputs and repository variables, never in copied workflow logic. A need the kit does not cover is added to cd-kit, not to one repository. Improvements flow both ways: a better workflow found in one repository goes up into cd-kit as a pull request, is tested there and released, and the release opens an update pull request in every repository that uses cd-kit (see Updates).
2. **Everything it needs moves with it.** A transfer keeps a repository's files, repository variables, environments with their secrets, and rulesets. Use nothing else:
   - Deploy secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `CD_DEPLOY_SECRETS` for the repository's own deploy scripts, and `CD_MIGRATE_SECRETS` for its `migrate:ci` script alone, such as its database URL, and `CD_FLAGS_TOKEN` for the feature flags and their page) on the `production` environment (and `preview`, if the repository has one), never as repository secrets. Only the production branch and `v*.*.*` tags can use the `production` environment. The account ID is no credential, so it may be a repository variable instead.
   - Settings in repository variables: `CD_RUNS_ON`, `CD_WORKING_DIRECTORY`, `CD_NODE_VERSION_FILE`, `CD_TEST_SCRIPTS`, `CD_BUILD_OUTPUT`, `CD_SMOKE_URL`, `CD_DEPLOY_ENABLED`, `CD_MIGRATE` (a `migrate:ci` script writes to the database only with `true`), `CD_MIGRATE_COMMAND`, `CD_MIGRATIONS_PATHS` and `CD_MIGRATIONS_ALLOW`, `CD_APP_CLIENT_ID`, `CD_REVIEW` with the `CD_REVIEW_*` settings of the AI review, `CD_FIXER` with the `CD_FIXER_*` settings of the AI fixer, and `CD_FLAGS`, `CD_FLAGS_APP`, `CD_FLAGS_PANEL` and `CD_FLAGS_TESTERS` of the feature flags; the App key in the repository secret `CD_APP_PRIVATE_KEY`, the key of the AI review and of the fixer in `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`, and the keys of another fixer AI in `CD_FIXER_SECRETS`.
   - Branch rules as repository rulesets: the production branch requires the `gate` check. With the AI review on, `gate` also requires it, so the ruleset stays the same. With the feature flags on, the branch requires `flags / check` too.
   - No organization-level secrets or variables, no personal access tokens and no runners registered on the repository. None of them move with a transfer.
3. **Runners by label only.** Private repositories run on the owner's self-hosted labels, served by an ephemeral pool that registers one runner per job. Any owner can connect the same pool, so no runner is tied to one repository. Public repositories run on GitHub-hosted runners. Deploys use the owner's included hosted minutes first and then the self-hosted labels: `cd.yml` asks `pick-runner.yml`, in parallel with CI.
4. **Cloudflare by token.** Deploys go through `deploy-cloudflare.yml` with a Cloudflare account API token, one per repository and environment, named `<repository>-<environment>`. No Cloudflare Git connection: it is installed per GitHub owner and breaks on a transfer.

A repository that still carries its own workflows, repository secrets or registered runners does not follow the standard yet. Move it piece by piece; each piece above is independent. [`doctor.mjs`](#check-a-repository) tells you which pieces are left.

Known gaps in cd-kit, to be replaced:

- The production branch is written into the caller files at install time, because a workflow trigger cannot read a variable. The standard branch is `main`; a repository that deploys from another branch gets a different file.
- `pick-runner.yml` needs a personal access token on a personal account; an organization uses its GitHub App.
- `install.sh --runner auto` looks for runners registered on the repository.
- `doctor.mjs` runs when someone starts it. Nothing checks the settings of a repository on a schedule yet.
- Caller files copied by hand (`dependabot-auto-merge.yml`, `cd-catch-up-event.yml`) carry hand-filled values and are not updated automatically.
- A release is tried on one repository, with that repository's own settings and optional files. What it does not use is not tried: with a trial repository that is not an EmDash site, a fault in the EmDash migrations still reaches the others first. The AI review is not tried either, because it skips update pull requests. A release that changes no caller file starts no pull request, so its pull-request jobs are not tried.
- `ai-review.yml` and `ai-fixer.yml` accept `CLAUDE_CODE_OAUTH_TOKEN`, which is tied to one person's Claude account. An `ANTHROPIC_API_KEY` from the organization's own Anthropic account removes that tie; switch once its cost is known.

## How it works

The installer writes one caller workflow, `cd.yml`, into the consuming repository. It calls cd-kit's reusable workflows at the pinned tag: `ci.yml` on every run; on a pull request with `CD_REVIEW=true`, the AI review loop once CI passes (see [`ai-review.yml`](#ai-reviewyml-experimental)); an always-running `gate` job that reports CI's result, and the review's, under one stable name; then `deploy-cloudflare.yml` for a push to the production branch or a `vX.Y.Z` tag. An older tag is a rollback. On the production branch, files that already passed every check in a pull request, exactly as they are, are only built (see [`already-checked.yml`](#already-checkedyml)). In a private repository with `CD_RUNS_ON`, a `pick` job runs in parallel with CI and chooses where the deploy runs: GitHub-hosted while the owner's included minutes last, then `CD_RUNS_ON` (see `pick-runner.yml` below; without a credential it answers `CD_RUNS_ON`). A deploy can be held with the repository variable `CD_DEPLOY_ENABLED=false` (unset deploys). With `CD_MIGRATIONS_PATHS` (experimental), a pull request that adds a database migration may change nothing else, so the migration deploys on its own (see [Migration alone](#migration-alone)). Before any new code gets traffic, a `migrate:ci` script in `package.json` applies the repository's database migrations, once the repository turns that on with `CD_MIGRATE=true` (see [`migrate:ci`](#migrate-ci)). After a successful deploy, `post-deploy.yml` runs the optional command in `CD_MIGRATE_COMMAND`.

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "ui-sans-serif, system-ui, sans-serif", "lineColor": "#62748e", "primaryTextColor": "#0f172b", "edgeLabelBackground": "#f1f5f9", "clusterBkg": "#f8fafc", "clusterBorder": "#cad5e2", "titleColor": "#314158"}}}%%
flowchart TD
  pr_event(["pull_request"]) --> ci
  push_main(["push to main"]) --> checked
  push_tag(["push of a vX.Y.Z tag"]) --> ci
  dispatch_event(["workflow_dispatch"]) --> checked
  checked{"already-checked.yml:<br/>did the merged pull request pass<br/>with exactly these files?"}
  checked -- "no (or unsure)" --> ci
  checked -- "yes: install and build only" --> ci

  subgraph ci ["ci.yml"]
    direction TB
    detect("Detect package manager from lockfile<br/>npm · pnpm · yarn · bun") --> install("Install with frozen lockfile")
    install --> phases("lint → typecheck → test → build<br/>each runs only if its script exists<br/>(already checked: only build)")
    install --> suites("CD_TEST_SCRIPTS: one parallel job per script<br/>(browser, database; not if already checked)")
    phases -.-> artifact("build artifact: the CD_BUILD_OUTPUT paths, packed<br/>(not on pull requests)")
    alone("CD_MIGRATIONS_PATHS (pull requests, experimental):<br/>a new migration ships alone,<br/>and no applied migration changes")
    flagtests("the description says “Flag: new-checkout”<br/>(pull requests, experimental): the feature’s tests<br/>pass with that flag on, and fail with it off")
  end

  suites --> askreview
  alone --> askreview
  flagtests --> askreview
  phases --> askreview{"pull request to main<br/>and CD_REVIEW=true?"}
  askreview -- "yes, once CI passed" --> airev("🤖 ai-review.yml: the AI review loop<br/>blocks: back to draft, the author fixes and pushes<br/>passes: marked ready")
  askreview -- no --> gate{"gate (always runs):<br/>did CI succeed, and the AI review<br/>where it runs?"}
  airev --> gate
  gate -- no --> blocked(["gate fails:<br/>merge and deploy blocked"])
  gate -- yes --> which{"which event?"}
  which -- "pull request" --> done(["record which files passed,<br/>for already-checked.yml"])
  which -- "push or manual run on main,<br/>or a vX.Y.Z tag" --> hold{"CD_DEPLOY_ENABLED<br/>== false?"}
  hold -- yes --> held(["deploy held"])
  hold -- "no (or unset)" --> where{"pick (in parallel with CI):<br/>private, CD_RUNS_ON set and<br/>included minutes left?"}
  where -- yes --> hostedrun(["deploy on GitHub-hosted"]) --> dinstall
  where -- "no (or public, or no credential)" --> labelrun(["deploy on CD_RUNS_ON<br/>(GitHub-hosted if public)"]) --> dinstall

  subgraph deploy ["deploy-cloudflare.yml"]
    direction TB
    dinstall("environment: production, one deploy queue<br/>(secrets come from the environment)") --> tip{"run on main and<br/>no longer its tip?"}
    tip -- yes --> aside(["stands aside, deploys nothing"])
    tip -- "no (or a tag)" --> setup("Detect package manager and install")
    setup --> reuse{"CD_BUILD_OUTPUT set?"}
    reuse -- yes --> download("Unpack CI's build<br/>(no second build)")
    reuse -- no --> rebuild("Build")
    download --> mighook{"migrate:ci script<br/>and CD_MIGRATE agree?"}
    rebuild --> mighook
    mighook -- "script but not set,<br/>or true but no script" --> migstop("stop before any change:<br/>the old code stays live")
    mighook -- yes --> emdash{"EmDash site with D1_DATABASE_ID and<br/>EMDASH_TARGET_FINGERPRINT?"}
    emdash -- yes --> emmigrate("D1 restore point, then<br/>emdash migrate")
    emdash -- no --> migon
    emmigrate --> migon{"CD_MIGRATE=true?"}
    migon -- yes --> migrun("npm run migrate:ci<br/>with the variables and<br/>CD_DEPLOY_SECRETS and<br/>CD_MIGRATE_SECRETS<br/>(fails: the old code stays live)")
    migon -- "no (false, or no script)" --> hook
    migrun --> hook{"deploy:ci script<br/>in package.json?"}
    hook -- no --> dark{"CD_SMOKE_URL set?"}
    dark -- no --> wrangler("wrangler deploy")
    dark -- yes --> darkrun("dark deploy: upload at 0%,<br/>smoke through a version override,<br/>promote, watch, roll back<br/>or apply the triggers<br/>(several Workers: one after the other)")
    hook -- yes --> script("npm run deploy:ci<br/>with the variables and<br/>CD_DEPLOY_SECRETS")
    wrangler --> emcheck("emdash migrate --check<br/>(EmDash sites)")
    darkrun --> emcheck
    script --> emcheck
  end

  artifact -.-> download
  wrangler --> workers("Cloudflare Workers")
  darkrun --> workers
  script --> workers
  emcheck --> migrate{"CD_MIGRATE_COMMAND set?"}
  migrate -- yes --> post("post-deploy.yml: run the command<br/>same environment, its own queue")
  migrate -- no --> end_(["done"])

  classDef event fill:#f1f5f9,stroke:#62748e,color:#1d293d
  classDef ci fill:#dff2fe,stroke:#0084d1,color:#024a70
  classDef deploy fill:#d0fae5,stroke:#009966,color:#004f3b
  classDef decision fill:#fef3c6,stroke:#e17100,color:#7b3306
  classDef target fill:#ffedd4,stroke:#f54900,color:#7e2a0c
  classDef refused fill:#ffe4e6,stroke:#ec003f,color:#8b0836
  class pr_event,push_main,push_tag,dispatch_event,done,held,aside,end_,hostedrun,labelrun event
  class detect,install,phases,suites,artifact,airev,alone,flagtests ci
  class dinstall,setup,download,rebuild,wrangler,script,post,emmigrate,emcheck,darkrun,migrun deploy
  class checked,askreview,gate,which,hold,where,tip,reuse,hook,migrate,emdash,dark,mighook,migon decision
  class workers target
  class blocked,migstop refused
```

Merges made with `GITHUB_TOKEN` (such as Dependabot auto-merge) start no workflow on `main`. The opt-in catch-up closes that gap, and the runner picker (built into `cd.yml`) chooses hosted or self-hosted runners for a private repository's deploy:

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "ui-sans-serif, system-ui, sans-serif", "lineColor": "#62748e", "primaryTextColor": "#0f172b", "edgeLabelBackground": "#f1f5f9", "clusterBkg": "#f8fafc", "clusterBorder": "#cad5e2", "titleColor": "#314158"}}}%%
flowchart LR
  subgraph event ["cd-catch-up-event.yml (copy template), event-driven"]
    direction TB
    wr(["Dependabot PR CI completes"]) --> dedupe{"main tip missing a run<br/>for each listed workflow?"}
    dedupe -- no --> idle2(["nothing to do"])
    dedupe -- yes --> multi("workflow_dispatch each<br/>listed workflow on main")
  end
  multi --> runs(["CI, deploy, keep-prs-current, …"])

  subgraph catchup ["cd-catch-up.yml (--catch-up), hourly fallback"]
    direction TB
    cron(["schedule / manual"]) --> tipq{"main tip missing a run<br/>for each listed workflow?"}
    tipq -- no --> idle(["nothing to do"])
    tipq -- yes --> dispatch("workflow_dispatch each<br/>with GITHUB_TOKEN")
  end
  dispatch --> runs

  subgraph pick ["pick-runner.yml (in cd.yml, runs on self-hosted)"]
    direction TB
    pub{"repository public<br/>or unknown?"} -- yes --> hosted1(["hosted runner"])
    pub -- no --> token{"GitHub App or BILLING_READ_TOKEN<br/>and usage readable?"}
    token -- no --> selfh1(["self-hosted runner"])
    token -- yes --> left{"included minutes left<br/>> threshold?"}
    left -- yes --> hosted2(["hosted runner"])
    left -- no --> selfh2(["self-hosted runner"])
  end

  classDef ci fill:#dff2fe,stroke:#0084d1,color:#024a70
  classDef deploy fill:#d0fae5,stroke:#009966,color:#004f3b
  classDef decision fill:#fef3c6,stroke:#e17100,color:#7b3306
  classDef event fill:#f1f5f9,stroke:#62748e,color:#1d293d
  class wr,cron event
  class tipq,dedupe,pub,token,left decision
  class dispatch,multi deploy
  class idle,idle2,runs,hosted1,hosted2,selfh1,selfh2 event
```

The opt-in failure notifier (`install.sh --notify`) keeps one GitHub issue per failure streak instead of one email per run:

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "ui-sans-serif, system-ui, sans-serif", "lineColor": "#62748e", "primaryTextColor": "#0f172b", "edgeLabelBackground": "#f1f5f9", "clusterBkg": "#f8fafc", "clusterBorder": "#cad5e2", "titleColor": "#314158"}}}%%
flowchart LR
  done(["a listed workflow completes<br/>(workflow_run, completed)"]) --> notify

  subgraph notify ["cd-notify.yml, then notify-failure.yml<br/>(actions: read, issues: write)"]
    direction TB
    fork{"same-repo run?"} -- no --> skip(["ignored"])
    fork -- yes --> branch{"on the tracked branch?"} -- no --> skip
    branch -- yes --> concl{"conclusion?"}
    concl -- "cancelled, skipped, neutral" --> skip
    concl -- "failure, timed_out, startup_failure" --> stale["close branch issues<br/>whose PR merged/closed<br/>or branch is gone"]
    stale --> jobs["read failed job/step<br/>(Jobs API)"]
    jobs --> dedupe{"matching open ci-red issue?"}
    dedupe -- "default branch: same cause" --> again("comment; assign if set")
    dedupe -- "other branch: same workflow+branch" --> again2("comment with new cause;<br/>update body")
    dedupe -- no --> create("create label if missing;<br/>open one issue")
    concl -- success --> stale2["close stale branch issues"]
    stale2 --> open2{"open ci-red issue<br/>for this workflow+branch?"}
    open2 -- yes --> close("comment and close")
    open2 -- no --> idle(["nothing to do"])
  end

  classDef deploy fill:#d0fae5,stroke:#009966,color:#004f3b
  classDef decision fill:#fef3c6,stroke:#e17100,color:#7b3306
  classDef event fill:#f1f5f9,stroke:#62748e,color:#1d293d
  classDef refused fill:#ffe4e6,stroke:#ec003f,color:#8b0836
  class fork,branch,concl,dedupe,open2 decision
  class stale,stale2,jobs,create,again,again2,close deploy
  class done,skip,idle event
```

The opt-in [scorecard](#scorecardyml-experimental) (`install.sh --scorecard`) measures each week once and keeps it:

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "ui-sans-serif, system-ui, sans-serif", "lineColor": "#62748e", "primaryTextColor": "#0f172b", "edgeLabelBackground": "#f1f5f9", "clusterBkg": "#f8fafc", "clusterBorder": "#cad5e2", "titleColor": "#314158"}}}%%
flowchart LR
  monday(["every Monday<br/>or by hand"]) --> known

  subgraph card ["cd-scorecard.yml, then scorecard.yml<br/>(GITHUB_TOKEN: read runs and pull requests, write issues)"]
    direction TB
    known{"which of the last four<br/>complete weeks are missing<br/>or were still open?"}
    known -- none --> body
    known -- "a week" --> read("read its runs, merged pull requests,<br/>labels and flags from GitHub")
    read --> runs{"runs readable?"}
    runs -- no --> stop(["the run fails,<br/>nothing is written"])
    runs -- yes --> rest{"everything else readable,<br/>all merges live, main green?"}
    rest -- yes --> final("comment with the week as JSON,<br/>final")
    rest -- no --> open("the same comment, still open:<br/>unknown parts say so, never 0")
    final --> body("rewrite the issue:<br/>four weeks side by side,<br/>links to what failed or needed a person")
    open --> body
  end

  open -. "measured again next Monday" .-> known
  body --> issue(["one pinned issue,<br/>Delivery scorecard"])

  classDef deploy fill:#d0fae5,stroke:#009966,color:#004f3b
  classDef decision fill:#fef3c6,stroke:#e17100,color:#7b3306
  classDef event fill:#f1f5f9,stroke:#62748e,color:#1d293d
  classDef refused fill:#ffe4e6,stroke:#ec003f,color:#8b0836
  class known,runs,rest decision
  class read,final,open,body deploy
  class monday,issue event
  class stop refused
```

Opt-in Dependabot auto-merge (`dependabot-auto-merge.yml`, with caller template `templates/dependabot-auto-merge.yml`) enables merge-commit auto-merge for Dependabot pull requests when policy allows; required checks still gate the merge:

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "ui-sans-serif, system-ui, sans-serif", "lineColor": "#62748e", "primaryTextColor": "#0f172b", "edgeLabelBackground": "#f1f5f9", "clusterBkg": "#f8fafc", "clusterBorder": "#cad5e2", "titleColor": "#314158"}}}%%
flowchart LR
  pr(["pull_request event"]) --> depbot{"author is<br/>dependabot[bot]?"}
  depbot -- no --> skip(["job skipped<br/>(no runner work)"])
  depbot -- yes --> meta

  subgraph caller ["templates/dependabot-auto-merge.yml"]
    direction TB
    meta("dependabot/fetch-metadata<br/>on pull_request") --> callwf("workflow_call reusable<br/>with metadata + PR ids")
  end

  subgraph kit ["dependabot-auto-merge.yml (GITHUB_TOKEN)"]
    direction TB
    policy("inline policy gate<br/>(bash in workflow, no checkout)") --> allow{"merge?"}
    allow -- no --> refuse(["refuse, exit 0"])
    allow -- yes --> aifix{"labelled ai-fix?"}
    aifix -- yes --> byperson(["left alone:<br/>a person merges"])
    aifix -- no --> enable("enablePullRequestAutoMerge<br/>or direct merge at checked<br/>head sha when unstable")
  end

  callwf --> policy
  enable --> checks(["required checks<br/>+ Dependabot cooldown"])
  checks --> merged(["merged into base"])
  merged -. "no push workflow<br/>from GITHUB_TOKEN" .-> gap(["cd-catch-up-event.yml<br/>or cd-catch-up.yml"])

  classDef ci fill:#dff2fe,stroke:#0084d1,color:#024a70
  classDef deploy fill:#d0fae5,stroke:#009966,color:#004f3b
  classDef decision fill:#fef3c6,stroke:#e17100,color:#7b3306
  classDef event fill:#f1f5f9,stroke:#62748e,color:#1d293d
  classDef refused fill:#ffe4e6,stroke:#ec003f,color:#8b0836
  class depbot,allow,aifix decision
  class meta,callwf,policy,enable deploy
  class pr,skip,refuse,byperson,checks,merged,gap event
```

Merges made with `GITHUB_TOKEN` do not start your `push` workflows on the base branch. Copy `templates/cd-catch-up-event.yml` for event-driven catch-up after Dependabot PR CI, or use `install.sh --catch-up` for hourly `templates/cd-catch-up.yml`.

The opt-in [`keep-prs-current.yml`](#keep-prs-currentyml-experimental) (`install.sh --keep-prs-current`) merges the default branch into open pull requests with git alone, and says so before two of them collide:

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "ui-sans-serif, system-ui, sans-serif", "lineColor": "#62748e", "primaryTextColor": "#0f172b", "edgeLabelBackground": "#f1f5f9", "clusterBkg": "#f8fafc", "clusterBorder": "#cad5e2", "titleColor": "#314158"}}}%%
flowchart LR
  push(["push to the default branch,<br/>or workflow_dispatch"]) --> tok{"GitHub App or<br/>token set?"}
  readypr(["a pull request becomes ready,<br/>or gets a commit while it<br/>has the label needs-merge"]) --> tok
  tok -- no --> skipall(["notice, nothing done"])
  tok -- yes --> list

  subgraph keep ["keep-prs-current.yml: git only, no AI"]
    direction TB
    list("list the open pull requests<br/>and fetch their history") --> pick{"into the default branch, from<br/>this repository, not by Dependabot,<br/>a work branch in branch-prefixes?"}
    pick -- no --> ignore(["left alone"])
    pick -- yes --> behind{"behind?"}
    behind -- no --> clear("take the label and<br/>its comment away")
    behind -- yes --> try{"merges cleanly?<br/>(git merge-tree, in memory)"}
    try -- yes --> may{"not a draft, and after a push<br/>or the one that became ready?"}
    may -- no --> later(["not updated now"])
    may -- yes --> upd("merge commit on its branch,<br/>with the App: CI runs again")
    try -- no --> flag("label needs-merge, and one comment:<br/>the files, and what to do")
    list --> pairs{"do two ready ones, fine with the<br/>default branch, conflict with<br/>each other?"}
    pairs -- yes --> warn("comment on the bigger one:<br/>merge the smaller one first")
    pairs -- no --> gone("remove a warning that is over")
  end

  classDef deploy fill:#d0fae5,stroke:#009966,color:#004f3b
  classDef decision fill:#fef3c6,stroke:#e17100,color:#7b3306
  classDef event fill:#f1f5f9,stroke:#62748e,color:#1d293d
  classDef refused fill:#ffe4e6,stroke:#ec003f,color:#8b0836
  class tok,pick,behind,try,may,pairs decision
  class list,upd,clear,gone deploy
  class push,readypr,skipall,ignore,later event
  class flag,warn refused
```

Installing, choosing a runner and releasing tie the two repositories together. Callers pin `@vX`, which the `release` workflow moves to each new `vX.Y.Z` once the self-test passed on `main` and one repository deployed with it and with its caller files, and the `rollback` workflow moves back:

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "ui-sans-serif, system-ui, sans-serif", "lineColor": "#62748e", "primaryTextColor": "#0f172b", "edgeLabelBackground": "#f1f5f9", "clusterBkg": "#f8fafc", "clusterBorder": "#cad5e2", "titleColor": "#314158"}}}%%
flowchart LR
  subgraph kit ["hashorva/cd-kit"]
    direction TB
    cut("push a vX.Y.Z tag,<br/>or run release from main") --> tested{"self-test passed<br/>on main for this commit?"}
    tested -- no --> untested(["refused"])
    tested -- yes --> release("tag vX.Y.Z and<br/>move the vX-next tag")
    release --> trial{"trial repository (@vX-next):<br/>deployed its live code<br/>with this release?"}
    trial -- yes --> newfiles{"same repository, caller files:<br/>unchanged, or did their update<br/>pull request merge itself<br/>and deploy?"}
    trial -- no --> kept(["vX does not move, vX-next and<br/>the caller files go back:<br/>release a patch"])
    newfiles -- no --> kept
    newfiles -- yes --> passed("move the vX tag and publish<br/>the GitHub release vX.Y.Z")
    trial -- "no trial repository<br/>is set: a warning" --> passed
    back("run rollback from main<br/>with an earlier vX.Y.Z") --> fits{"do the caller files of every<br/>newer release work with it?"}
    fits -- no --> forward(["refused: undo the change on main,<br/>keep the inputs, release a patch"])
    fits -- yes --> major("move the vX tag back")
  end

  subgraph consumer ["consuming repository"]
    direction TB
    run("install.sh --ref vX") --> runner{"--runner"}
    runner -- github --> hosted("no variable:<br/>GitHub-hosted runners")
    runner -- "self-hosted, or --runs-on labels" --> visibility{"repository private?"}
    runner -- auto --> detect{"private, with<br/>registered self-hosted runners?"}
    detect -- "yes, one label set" --> selfhosted
    detect -- "public, or none registered" --> hosted
    detect -- "several label sets,<br/>or visibility unknown" --> refused
    visibility -- yes --> selfhosted("repository variable CD_RUNS_ON:<br/>your self-hosted labels")
    visibility -- "no / unknown" --> refused(["refused"])
    hosted --> cd(".github/workflows/cd.yml, the same file in every repository<br/>uses: hashorva/cd-kit/…@vX")
    selfhosted --> cd
    cd -. "--catch-up" .-> cu("cd-catch-up.yml<br/>or cd-catch-up-event.yml")
    cd -. "--notify" .-> nt("cd-notify.yml")
    cd -. "--keep-prs-current" .-> kp("cd-keep-prs-current.yml:<br/>open pull requests stay current, without AI")
    cd -. "--scorecard" .-> sc("cd-scorecard.yml:<br/>the numbers of each week in one issue")
    cd -. "--ai-review" .-> ar("repository variable CD_REVIEW=true:<br/>the AI review loop inside cd.yml")
    cd -. "--fixer" .-> fx("cd-fixer.yml and CD_FIXER=true:<br/>an AI fixes red Dependabot pull requests")
    cd -. "--flags" .-> fl("cd-flags.yml and CD_FLAGS=true:<br/>features tested in production and released on one page")
  end

  passed -. "install.sh and templates fetched at vX" .-> run
  cd -- "ci.yml, deploy-cloudflare.yml and post-deploy.yml resolved at vX" --> passed

  classDef release fill:#ede9fe,stroke:#7f22fe,color:#4d179a
  classDef install fill:#dff2fe,stroke:#0084d1,color:#024a70
  classDef decision fill:#fef3c6,stroke:#e17100,color:#7b3306
  classDef refused fill:#ffe4e6,stroke:#ec003f,color:#8b0836
  class cut,back,release,passed,major release
  class run,hosted,selfhosted,cd,cu,nt,ar,fx,fl,kp,sc install
  class runner,visibility,detect,tested,trial,newfiles,fits decision
  class refused,untested,kept,forward refused
```

## Updates

`install.sh` also writes `cd-kit-update.yml`. When cd-kit publishes a release, its `release` workflow starts this file in every repository where cd-kit's notify App is installed; it then re-renders the cd-kit files with `install.sh --update` and opens one pull request (or updates the open one). The repository's own CI checks the new files in that pull request before anyone merges it. A daily run catches a release whose event did not arrive, so repositories that cd-kit cannot notify (on accounts without that App) are updated within a day.

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "ui-sans-serif, system-ui, sans-serif", "lineColor": "#62748e", "primaryTextColor": "#0f172b", "edgeLabelBackground": "#f1f5f9", "clusterBkg": "#f8fafc", "clusterBorder": "#cad5e2", "titleColor": "#314158"}}}%%
flowchart LR
  found(["better workflow found<br/>in one repository"]) --> up("pull request to cd-kit:<br/>tests and a scratch install")
  up --> rel("release vX.Y.Z: tried on one<br/>repository, then moves vX")
  rel --> notify{"cd-kit notify App<br/>installed on the account?"}
  notify -- yes --> event("starts cd-kit-update.yml<br/>in each repository<br/>that has it")
  notify -- no --> daily("daily run")
  event --> upd
  daily --> upd

  subgraph update ["update.yml (in each repository)"]
    direction TB
    upd{"repository App set?<br/>(CD_APP_CLIENT_ID)"} -- no --> report(["notice: needs the App"])
    upd -- yes --> render("install.sh --update, at the version<br/>this workflow runs at: the workflows, and with<br/>--flags the flag code and the agents’ guide")
    render --> diff{"files changed?"}
    diff -- no --> same(["up to date: closes an update<br/>pull request that is still open"])
    diff -- yes --> pr("one pull request<br/>cd-kit/update")
  end

  pr --> ci("the repository's own CI<br/>checks the new files")
  ci --> self{"CD_UPDATE_AUTO_MERGE<br/>is true, and the branch<br/>requires gate?"}
  self -- yes --> itself(["merges itself once<br/>gate passes, and deploys"])
  self -- no --> merged(["a person merges it"])

  classDef event fill:#f1f5f9,stroke:#62748e,color:#1d293d
  classDef ci fill:#dff2fe,stroke:#0084d1,color:#024a70
  classDef decision fill:#fef3c6,stroke:#e17100,color:#7b3306
  class found,report,same,merged,itself event
  class up,rel,event,daily,render,pr,ci ci
  class notify,upd,diff,self decision
```

- **In each repository:** the repository variable `CD_APP_CLIENT_ID` and secret `CD_APP_PRIVATE_KEY`, a GitHub App with Contents, Pull requests and Workflows write (`GITHUB_TOKEN` cannot change workflow files). The same App can serve `pick-runner.yml` if it also has organization Administration: Read-only. `install.sh --app-client-id ... --app-key-file ...` sets both.
- **What it changes:** only the files `install.sh` writes, keeping the pinned ref, the production branch and the optional files: the `cd*.yml` workflows, and next to `cd-flags.yml` also `cd-kit/features.ts` and the guide in `.agents/skills/cd-kit-flags`. It sets no variables. It refuses a `cd.yml` from before repository variables whose runner labels are written in, since re-rendering it would move jobs to GitHub-hosted runners: set `CD_RUNS_ON` and run `install.sh --force` once. When the installed files are already current, it closes an update pull request that is still open, because merging it would install another version's files.
- **Merging itself (experimental, off by default, works from v0.13.1):** with the repository variable `CD_UPDATE_AUTO_MERGE=true`, the update workflow turns on auto-merge for its own pull request, which then merges once `gate` passes and deploys like any other merge. It does so only if a ruleset requires `gate`, only for the commit it pushed, and with a merge method that the repository allows. The repository must allow auto-merge (Settings, General). When something is missing, the run warns and the pull request waits for a person. The trial repository needs it, and tries each release's caller files before any other repository gets them (see [Trial repository](#trial-repository)). To hold one update back, set the variable to `false` and turn auto-merge off on the pull request.
- **Notifying:** the `release` workflow's `notify-downstream` job uses cd-kit's notify App (cd-kit repository variable `DOWNSTREAM_APP_CLIENT_ID`, secret `DOWNSTREAM_APP_PRIVATE_KEY`), which has only Actions: Read and write: it can start workflows, not change code. It reaches every account it is installed on, so any account that uses cd-kit can install it to get updates at release time. It masks owner and repository names in its public log. Unset, it is skipped and repositories update at their daily run.

## Install

From the root of the consuming repository:

```sh
curl -fsSL https://raw.githubusercontent.com/hashorva/cd-kit/v0/install.sh | bash -s -- --ref v0
```

This writes `.github/workflows/cd.yml`, which runs CI on every pull request and push, and deploys to Cloudflare Workers on pushes to `main` and on `vX.Y.Z` tags. The file is the same in every repository. What differs lives in repository variables, which the installer sets with `gh` (or tells you how to set):

- `CD_RUNS_ON`: runner labels as JSON, such as `["self-hosted","linux"]`. Unset means GitHub-hosted runners. Public repositories always use GitHub-hosted runners, whatever the variable says, on every event that carries the repository (scheduled runs do not, so never set it on a public repository).
- `CD_WORKING_DIRECTORY`: the directory holding `package.json`. Unset means the repository root.
- `CD_NODE_VERSION_FILE`: the file that names the Node version, such as `.nvmrc`, relative to `CD_WORKING_DIRECTORY`. Unset means Node 24.
- `CD_TEST_SCRIPTS`: slow test suites as a JSON array of `package.json` scripts, such as `["test:e2e","test:db"]`. See [`ci.yml`](#ciyml).
- `CD_BUILD_OUTPUT`: every path the deploy reads from the build, relative to `CD_WORKING_DIRECTORY`, separated by spaces. Set, the deploy ships exactly what CI built and checked, and does not build again. Unset, the deploy builds again. The installer detects it (see `--build-output`). List hidden folders too: Astro with `@astrojs/cloudflare` needs `dist .wrangler/deploy`, because `.wrangler/deploy/config.json` points wrangler at the built `dist/server/wrangler.json`; without it wrangler would bundle the source entry instead. An EmDash site adds `.emdash`: the build writes the migration manifest there, and the deploy migrates with it. A Worker that wrangler bundles from source at deploy time has nothing to list. Leave it unset if the build reads variables of the `production` Environment (CI cannot see them), or puts native binaries in the output (CI and the deploy may run on different machines).
- `D1_DATABASE_ID` and `EMDASH_TARGET_FINGERPRINT`: EmDash sites only, see [EmDash sites](#emdash-sites).
- `CD_SMOKE_URL`, `CD_SMOKE_PATHS`, `CLOUDFLARE_ZONE_ID`: the dark deploy, see [Dark deploy](#dark-deploy).

Then:

- Limit the `production` GitHub Environment to the `main` branch and `v*.*.*` tags, on private repositories too. Without that rule, a workflow on any branch of the repository, also in a pull request, can name the environment and read its secrets:

  ```sh
  R=<owner>/<repo>
  gh api -X PUT repos/$R/environments/production --input - <<< '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
  gh api -X POST repos/$R/environments/production/deployment-branch-policies -f name=main -f type=branch
  gh api -X POST repos/$R/environments/production/deployment-branch-policies -f name='v*.*.*' -f type=tag
  ```

  The first command creates the environment if it is missing. If yours already has required reviewers or a wait timer, set the rule in Settings → Environments instead: GitHub does not document whether this call keeps them. On a private repository, environments need GitHub Pro, Team or Enterprise.
- Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as secrets on that environment only, so pull-request jobs never see them. Callers that still keep them as repository secrets can pass them with `secrets:` as before.
- Require the status check `gate` in the branch ruleset. A skipped reusable-workflow job reports as `ci`, not `ci / ci`, so requiring `ci` can block every pull request; `gate` always runs and fails unless CI succeeded. With the feature flags on, require `flags / check` as well (see [`flags.yml`](#flagsyml-experimental)).
- Do not set "Require deployments to succeed" on the branch ruleset: it blocks the merge that triggers the deploy.
- Create release tags in the GitHub Releases UI. A tag pushed with `GITHUB_TOKEN` does not start the deploy. Pushing an older tag is a rollback.
- Set `keep_vars: true` in the wrangler config (`keep_vars = true` in TOML) so a deploy does not wipe variables set in the dashboard.

| Option | Default | |
| --- | --- | --- |
| `--ref <tag>` | required | cd-kit tag to pin: `v0` follows the latest v0 release, `v0.1.0` is fixed |
| `--runner github\|self-hosted\|auto` | `github` | `self-hosted` uses `["self-hosted"]`; `auto` detects the repository's runners (see below) |
| `--runs-on <json>` | | explicit runner labels, overrides `--runner`; set as `CD_RUNS_ON` |
| `--visibility public\|private` | detected with `gh` | self-hosted runners are refused for public repos |
| `--branch <name>` | `main` | branch that deploys to production |
| `--working-directory <dir>` | `.` | directory holding `package.json`; set as `CD_WORKING_DIRECTORY` |
| `--smoke-url <url>` | | production origin; turns on the dark deploy (`CD_SMOKE_URL`) |
| `--build-output <paths>` | detected | what the deploy reads from the build; set as `CD_BUILD_OUTPUT`. Detected: `@astrojs/cloudflare` in `package.json` gives `dist .wrangler/deploy`, plus `.emdash` with `emdash`; anything else sets none (the deploy builds). `-` sets none. With `emdash`, the installer also sets `D1_DATABASE_ID` from the wrangler config |
| `--app-client-id <id>` | | the organization's GitHub App (organization Administration: Read-only), so deploys use hosted minutes first; set as `CD_APP_CLIENT_ID`. Needs `--app-key-file` |
| `--app-key-file <path>` | | the App's private key, stored as the repository secret `CD_APP_PRIVATE_KEY` (never printed) |
| `--catch-up` | off | also write hourly `cd-catch-up.yml` (see below); event-driven `cd-catch-up-event.yml` is copied from `templates/` |
| `--notify` | off | also write `cd-notify.yml` (see below) |
| `--keep-prs-current` | off | experimental: also write `cd-keep-prs-current.yml`, which merges the default branch into open pull requests without AI and flags the ones that conflict (see [`keep-prs-current.yml`](#keep-prs-currentyml-experimental)) |
| `--ai-review` | off | experimental: set `CD_REVIEW=true`, so pull requests go through the AI review loop after CI and `gate` requires a pass (see [`ai-review.yml`](#ai-reviewyml-experimental)) |
| `--fixer` | off | experimental: also write `cd-fixer.yml` and set `CD_FIXER=true`, so an AI repairs red Dependabot pull requests (see [`ai-fixer.yml`](#ai-fixeryml-experimental)) |
| `--flags` | off | experimental: also write `cd-flags.yml`, the code that reads a flag (`cd-kit/features.ts`) and a guide for AI agents (`.agents/skills/cd-kit-flags`), and set `CD_FLAGS=true`, so features are tested in production behind a flag and released on one page (see [`flags.yml`](#flagsyml-experimental)) |
| `--scorecard` | off | experimental: also write `cd-scorecard.yml`, which keeps one issue with the numbers of each week (see [`scorecard.yml`](#scorecardyml-experimental)) |
| `--force` | | overwrite an existing `cd.yml` (use to upgrade) |
| `--update` | | re-render the installed files with their own ref, branch and options; implies `--force`, sets no variables (used by `cd-kit-update.yml`). With an option such as `--scorecard`, it also adds that option's files to a repository that already has cd-kit |
| `--dry-run` | | print instead of writing |

Private repo on your own self-hosted runners, targeting their labels:

```sh
curl -fsSL https://raw.githubusercontent.com/hashorva/cd-kit/v0/install.sh | bash -s -- --ref v0 --runs-on '["self-hosted","linux"]'
```

Or let the installer find them:

```sh
curl -fsSL https://raw.githubusercontent.com/hashorva/cd-kit/v0/install.sh | bash -s -- --ref v0 --runner auto
```

`--runner auto` asks `gh` for the self-hosted runners registered on the repository, which needs admin access to it. When they all carry the same custom labels, it sets `CD_RUNS_ON` to `["self-hosted", <those labels>]` and says how many are online. A public repository, or one with no registered runners, gets GitHub-hosted runners. Runners with different label sets stop the install and are listed, so you can pick one with `--runs-on`. It does not see organization-level runners, or ephemeral pools whose runners register only when a job starts; pass `--runs-on` for those.

## Check a repository

`doctor.mjs` checks repositories against [the standard](#the-standard) and says how to fix what does not meet it. It needs Node or Bun, and `gh` logged in as an administrator of each repository. Give it one or more names, or none for the repository of the current folder:

```sh
curl -fsSL https://raw.githubusercontent.com/hashorva/cd-kit/v0/doctor.mjs | node --input-type=module - <owner>/<repo> <owner>/<repo>
```

With Bun instead of Node (`command not found: node`):

```sh
curl -fsSL https://raw.githubusercontent.com/hashorva/cd-kit/v0/doctor.mjs | bun run - <owner>/<repo> <owner>/<repo>
```

- `✗` does not meet the standard, `!` meets it but deserves a look, `?` could not be read with this login. It exits with 0 only when there is no `✗` and no `?`. `--all` also lists what passed.
- It only reads, unless you add `--fix`. That makes the changes marked `[--fix]` and checks again:
  - creates a ruleset that requires `gate`, if cd-kit is installed and none does;
  - creates a ruleset that requires `flags / check`, if the feature flags are on and none does;
  - creates the `production` environment, or limits it to the production branch and `v*.*.*` tags;
  - sets `CD_RUNS_ON` to the labels you give with `--runs-on '["self-hosted","<label>"]'`, if it is not set;
  - allows auto-merge, if a workflow or variable of the repository needs it;
  - starts the `cd-kit update` workflow, if the cd-kit files are out of date.
- `--fix` never deletes anything, never overwrites a setting that is there and never touches a secret. For those it prints the command.

It reads GitHub's settings and the last runs, so it cannot see everything: not what the Cloudflare token or the App may do, not whether a runner is online, and not whether a secret is a personal access token.

**A new repository:** run `install.sh`, merge its pull request, run the doctor with `--fix`, then set the secrets it asks for.

## Reusable workflows

### `ci.yml`

Detects the package manager from the lockfile (npm, pnpm, yarn, bun), installs with a frozen lockfile, then runs `lint`, `typecheck`, `test` and `build`. Each phase runs the package.json script of that name when it exists and is skipped otherwise.

| Input | Default | |
| --- | --- | --- |
| `runs-on` | `'"ubuntu-latest"'` | JSON label or array |
| `working-directory` | `.` | |
| `node-version` / `node-version-file` | `24` / | the file wins when set |
| `lint-command`, `typecheck-command`, `test-command`, `build-command` | | override a phase; `-` skips it |
| `test-scripts` | | JSON array of `package.json` scripts, each run in its own job in parallel with the phases; a listed script that is missing fails CI |
| `build-only` | `false` | skip lint, typecheck, test and `test-scripts`: for files that already passed them |
| `build-artifact-path` | | paths the deploy needs from the build (spaces or newlines, hidden folders included), packed with `tar` into the `build` artifact; a missing path fails CI |
| `migrations-paths` | | experimental: a regular expression of the migration files, as paths from the repository root; turns on [Migration alone](#migration-alone) |
| `migrations-allow` | | experimental: a regular expression of the other files a pull request that adds a migration may change, such as its database tests |

Browser and database tests go in `test-scripts` (`cd.yml` passes the repository variable `CD_TEST_SCRIPTS`), so they do not slow the phases down; `gate` waits for them too. The job installs the dependencies and runs the script. The script brings what else it needs, such as a browser or a throwaway database in Docker, so it also runs on a laptop.

**A feature, with its flag on (experimental).** <a id="flag-tests"></a>All other tests run with every [feature flag](#flagsyml-experimental) off, because that is what users have until a release. Without more, a feature that is broken is found by the person who turns it on in production. The book asks to test both states of every toggle (ch. 3, "Feature toggles"; ch. 7). To do that without running every suite twice, CI tests only the feature that the pull request works on:

1. The description names it, in the line that [`flags / check`](#flagsyml-experimental) asks for anyway: `Flag: new-checkout`.
2. For each flag there, a job of its own runs the `test:flag` script of `package.json` twice, beside the other jobs. The script gets the flag's name in `CD_TEST_FLAG`, and `on` or `off` in `CD_TEST_FLAG_STATE`. It turns that flag on, no other, and runs the tests of that feature, no others.
3. **With the flag on they must pass, and with it off they must fail.** Tests that pass both ways fail the job: then the feature is not behind its flag and users would see it at once, or the tests ask for nothing that only the new version has, or the flag was never on.

`gate` waits for it, so a feature that is broken when it is on does not merge. One that is not finished does: its tests cover what it can do so far.

The script is the repository's own, as `migrate:ci` is. Without one nothing runs, and a pull request that names a flag gets a notice. For a Worker, Cloudflare has a [local flag store](https://developers.cloudflare.com/flagship/reference/cli-commands/#local-flag-store), which needs no login. It starts empty, so every flag is off, and one command turns one on for the local server of the tests:

```sh
npx wrangler flagship flags create <app id> "$CD_TEST_FLAG" --default-variation on --local --persist-to <the server's state folder>
```

**Always give both `--local` and `--persist-to`.** Without them the command changes the real flag in Cloudflare. With `--persist-to` alone Wrangler refuses, so a script that has it can't do that by mistake.

- Nothing runs for `Flag: none`, after a few seconds that it takes to read the line, for a bot, or for a flag that the pull request removes.
- The description is read when CI starts. Whoever changes only the `Flag:` line sees the result of the new one after the next push.
- One flag is on at a time. Two features that disturb each other are not found.
- A run with the flag off counts as failed for any reason but a script that can't start. So look once at what it says.

It is proven once a repository has merged three features through it, with at least one real fault found, and no false one that a person had to work around.

**Migration alone (experimental).** <a id="migration-alone"></a>A database and the code that uses it are deployed in separate steps, and the code that is live keeps serving while a migration lands. So a migration and the code that needs it in one change open a window in which the two do not fit: the failure *Continuous Deployment* calls Simultaneous Change, with its rule that a migration always deploys on its own (Servile, ch. 10). Set the repository variable `CD_MIGRATIONS_PATHS` to a regular expression of the migration files, such as `^supabase/migrations/` (`cd.yml` passes it as `migrations-paths`). Then, on every pull request, a job of `ci.yml` compares GitHub's merge commit with the base branch, and fails when:

- the pull request adds a migration and changes any other file, except Markdown and the files `CD_MIGRATIONS_ALLOW` matches, such as `^supabase/tests/`. The code that needs the migration goes in the next pull request, merged after it.
- it changes, moves or deletes a migration that is already on the base branch. The base branch deploys on every merge, so the database has applied that file and will not apply it again: fix forward with a new migration.

Each offending file gets an annotation that says why. The rule does more than keep changes apart. A pull request that adds only a migration carries the code that is live, so every test in its CI checks the live code against the new schema. A database test in `CD_TEST_SCRIPTS` that starts the application on the migrated throwaway database becomes the check that the migration works with the code still serving, version N. It is only as strong as the paths that test runs.

### `already-checked.yml`

Merging a pull request that is up to date puts files on `main` that CI has just checked. The installed `cd.yml` does not check them again: on the production branch it asks this workflow first, and on a yes `ci.yml` only installs and builds (`build-only`). The deploy still ships a build made on `main`, and its smoke, watch and rollback are unchanged.

After CI passes on a pull request, `gate` uploads an artifact named after two things: the files CI checked out (the git tree of the merge result, not of the branch) and the repository variables. The answer is yes only if:

- an artifact exists for exactly the files and variables of this run (kept for 30 days);
- it comes from the pull request whose merge made this commit, opened in this repository (not a fork) against this branch;
- every pull request run of the same workflow file on that pull request's last commit succeeded.

A branch can change its own `cd.yml` and record anything, so a record from any other pull request counts for nothing.

In every other case, an API error included, all checks run. A merge into a `main` that has moved on gives other files, so it is checked in full. Tags always run every check. To run them all again on `main`, use **Re-run all jobs**.

Checks should depend on the files and repository variables only. One that reads something else, such as today's date, runs on the pull request and is not repeated after the merge.

| Input | Default | |
| --- | --- | --- |
| `runs-on` | `'"ubuntu-latest"'` | JSON label or array |

Output `checked` is `"true"` or `"false"`. The calling job grants `actions: read`, `contents: read` and `pull-requests: read`; without one of them the answer is `"false"`.

### `deploy-cloudflare.yml`

Installs, builds (or downloads the `build` artifact from `ci.yml`) and runs wrangler, or the repository's own `deploy:ci` script when `package.json` has one. One deploy per GitHub environment at a time, queued and never cancelled. With `production-branch` set, a run that is no longer the tip of that branch stands aside before installing, so overlapping deploys cannot clobber each other.

| Input | Default | |
| --- | --- | --- |
| `runs-on`, `working-directory`, `node-version`, `node-version-file` | as above | |
| `environment` | `production` | GitHub environment |
| `wrangler-environment` | | wrangler `--env` |
| `wrangler-command` | `deploy` | e.g. `versions upload` for a preview |
| `wrangler-version` | | defaults to the project's wrangler |
| `build-command` | | as in `ci.yml` |
| `build-artifact-path` | | the same paths: unpack CI's `build` artifact into the working directory and skip the build |
| `production-branch` | | branch whose tip deploys; empty never stands aside (use it for tags) |
| `migrate` | | `true` or `false`: whether a `migrate:ci` script runs; empty reads the variable `CD_MIGRATE` |

Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CD_DEPLOY_SECRETS`, `CD_MIGRATE_SECRETS`. Keep them on the GitHub Environment and have the caller name them (`CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}`, as `cd.yml` does): inside the job GitHub then fills them from the environment. A caller with no `secrets:` block passes none, environment secrets included. Outputs: `deployment-url` (wrangler only), `deployed`.

**Extension point, `deploy:ci`.** A repository whose deploy needs more than one wrangler command (a content sync, a gradual rollout, a smoke test with rollback) puts those steps in a `deploy:ci` script in `package.json`. The workflow runs it instead of wrangler, after install and build, with the repository variables, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and every key of the environment secret `CD_DEPLOY_SECRETS` as environment variables (a secret wins a name clash; `GITHUB_TOKEN` is not passed), plus `DEPLOY_REF`, `DEPLOY_SHA` and `GH_TOKEN`, a read-only token for the repository that git also uses during the step (so `git fetch origin main` works in a private repository; install and build never see it). `CD_DEPLOY_SECRETS` is one JSON object holding the script's other secrets, e.g. `{"CMS_TOKEN": "..."}`: inside a reusable workflow GitHub resolves an environment secret only when the workflow names it, so a script's own secret names cannot be found otherwise. Each value is masked in the log. Repository variables reach the build step too, as in `ci.yml`. A non-zero exit fails the deploy, and `cd-notify.yml` opens the issue; write the details to `$GITHUB_STEP_SUMMARY`. The deploy logic stays in the repository's scripts, the workflow stays the standard one.

**Extension point, `migrate:ci`.** <a id="migrate-ci"></a>A repository with its own database puts its migration command in a `migrate:ci` script in `package.json`. It runs after install and build (and after EmDash's migrations) and before any new code gets traffic, whichever way the deploy goes on (`deploy:ci`, dark deploy or `wrangler deploy`). It gets what `deploy:ci` gets except the GitHub token: the repository variables, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, every key of `CD_DEPLOY_SECRETS` and of `CD_MIGRATE_SECRETS` (the same kind of JSON object; only this step gets it, and it wins a name clash), `DEPLOY_REF`, `DEPLOY_SHA`, and `DEPLOY_REF_TYPE` (`branch`, or `tag` for a tag deploy). What that means:

- It runs only when the repository variable `CD_MIGRATE` is `true` (a variable on the deploy's environment, or the `migrate` input, also works). Writing to the production database is a switch you turn on, not something a script's name decides. Script and switch must agree: a `migrate:ci` script without `CD_MIGRATE`, or `CD_MIGRATE=true` without the script, stops the deploy before anything changes. `CD_MIGRATE=false` deploys without migrating and says so in a warning.
- A migration lands before the code that needs it, so it must also work with the version that is live now: add first, remove in a later change once nothing reads the old shape (expand and contract). Ship it in a pull request of its own; [Migration alone](#migration-alone) checks that.
- It runs inside the deploy queue, so two migrations never run at once, and a run that stands aside because the branch moved on migrates nothing: the newer run applies its migrations too.
- A non-zero exit stops the deploy with the old code still live, and `cd-notify.yml` opens the issue. Each later deploy tries again, so fixing forward (a new migration, or the corrected file before it was ever applied) unblocks it.
- The workflow never undoes a migration; a rollback deploys code only. An older tag is a rollback, so the script should leave the database alone when `DEPLOY_REF_TYPE` is `tag` and the database is ahead of the commit.

For Supabase, keep the session-pooler connection string as a key of `CD_MIGRATE_SECRETS` (port 5432, password percent-encoded; GitHub-hosted runners have no IPv6, so the direct connection works only with Supabase's IPv4 add-on) and push with the CLI. It applies each pending file in its own transaction, and refuses a database that holds migrations the commit does not have, and a file older than the newest one applied. So leave tag deploys alone, or every rollback fails:

```json
"migrate:ci": "bash scripts/migrate-ci.sh"
```

```bash
#!/usr/bin/env bash
set -euo pipefail
# A tag deploys a commit the branch already migrated, or an older one (a rollback).
[ "$DEPLOY_REF_TYPE" != tag ] || { echo "Tag deploy: database left as it is."; exit 0; }
npx --yes supabase@2.121.0 db push --db-url "$SUPABASE_DB_URL"
```

`CD_MIGRATE_COMMAND` (`post-deploy.yml`, below) is the other hook: it runs after the deploy, for work the new code must be live for.

**Dark deploy.** <a id="dark-deploy"></a>With the repository variable `CD_SMOKE_URL` set (the production origin, e.g. `https://example.com`) and no `deploy:ci` script, the deploy does not run `wrangler deploy`. It runs `scripts/dark-deploy.mjs`, checked out from cd-kit at the ref the caller pinned, built on Cloudflare's [gradual deployments](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/) and [version overrides](https://developers.cloudflare.com/workers/versions-and-deployments/version-overrides/):

1. `wrangler versions upload`: the new version gets no traffic.
2. `wrangler versions deploy <new>@0 <current>@100`: the new version joins the active deployment, which overrides need. Users stay on the current one.
3. Requests carrying `Cloudflare-Workers-Version-Overrides` reach the new version through the real hostname. Every path in `CD_SMOKE_PATHS` (spaces between, default `/`) is fetched in parallel, retried alone up to three times, and must answer below 400 from the new version. Cloudflare's servers switch one by one, so a path still answered by the old version is asked again for up to a minute. Then the repository's `smoke:deploy` script runs, if `package.json` has one, with `SMOKE_URL`, `SMOKE_VERSION_OVERRIDE` (the header value) and `SMOKE_VERSION_ID`.
4. If the branch moved on meanwhile, the newer run (queued behind this one) deploys a tree that contains this one, so this run does not promote. Otherwise `wrangler versions deploy <new>@100`.
5. With `CLOUDFLARE_ZONE_ID` set, the zone's HTTP analytics for the host are read every 30 seconds for up to 5 minutes. A 5xx share above 5% and above twice the share of the hour before puts the previous version back at 100% and fails the run. The watch stops at the first judgement (30 requests or more). It is skipped at once when the hour before had too few requests to reach 30 in 5 minutes, and after 2 quiet minutes.
6. `wrangler triggers deploy`: a version does not carry [triggers](https://developers.cloudflare.com/workers/versions-and-deployments/deployment-management/#upload-a-version-without-deploying), so routes, custom domains, the `workers.dev` setting, crons and queue consumers are applied from the wrangler config here, as `wrangler deploy` would.

Triggers follow the version that stays live. A superseded or rolled-back run, or one that fails before the promotion, does not touch them, so there is nothing to undo. Only a first deploy applies them before the smoke, which may need the hostname. A missing token permission only warns (in the log and the run summary): the new code is live and the existing triggers keep working, but the change is not applied until the token is fixed and a deploy runs. Without Queues access wrangler stops before it applies anything, crons included. Any other trigger error (a queue that does not exist, a route that belongs to another Worker) fails the run, with the new version live. As with `wrangler deploy`, the config wins over the dashboard: with no routes and no `workers_dev` in it, `workers.dev` is turned on.

Any failure before the promotion puts the version that is at 100% back alone, read fresh at that moment, so no split stays and nothing newer is overwritten. The result, the smoke lines and the watch verdict go to the run summary; a failed run opens the `cd-notify` issue. A rollback reverts Worker code only, never database migrations.

**Several Workers in one repository.** `CD_SMOKE_URL` then lists one `<wrangler config>=<url>` per Worker, separated by spaces, in deploy order (a Worker that another one calls goes first):

```sh
gh variable set CD_SMOKE_URL --body 'worker/wrangler.jsonc=https://api.example.com/health dist/server/wrangler.json=https://example.com/'
```

Config paths are relative to `CD_WORKING_DIRECTORY`. Each Worker goes through all the steps above before the next one starts, and is checked on the path in its URL (`CD_SMOKE_PATHS` is not used). `smoke:deploy` runs once per Worker and tells them apart by `SMOKE_URL`. A Worker that fails stops the ones after it; the ones before it stay live, so keep each change compatible with the previous version of the other Workers. The watch counts every response on the Worker's hostname, including paths routed to another Worker.

Secrets for `smoke:deploy`, such as a test account's password, go in `CD_DEPLOY_SECRETS` (as for `deploy:ci`). Only that script gets them, not wrangler.

What the Worker needs: an `X-Worker-Version` header on its responses carrying the version id from a [`version_metadata` binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/) (`"version_metadata": { "binding": "CF_VERSION_METADATA" }`, then `env.CF_VERSION_METADATA.id`), so the smoke can tell which version answered; `wrangler` in `devDependencies`; and a token with Workers Scripts Edit (or the Workers Editor role), plus Analytics Read for the watch, Queues Edit if the config has queues, and Workers Routes Edit on the zone to change routes or custom domains. The installer sets `CD_SMOKE_URL` with `--smoke-url`.

**EmDash sites.** <a id="emdash-sites"></a>The deploy runs EmDash's [deployment-managed migrations](https://docs.emdashcms.com/deployment/core-migrations/) the way EmDash documents them: `emdash migrate` before the new code gets traffic, `emdash migrate --check` after. Core migrations only go forward, and deploying the previous code does not undo them, so a D1 [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) bookmark is printed first (in the log and the run summary), ready for `wrangler d1 time-travel restore <database> --bookmark=<bookmark>`. Restoring is a person's decision. It runs when `emdash` is a dependency and two repository variables are set:

- `D1_DATABASE_ID`: the database's UUID or name. The installer reads it from the wrangler config.
- `EMDASH_TARGET_FINGERPRINT`: build once, run `npx emdash migrate --status --account-id <account> --d1 <database>`, check the account and database it shows, and set the fingerprint it prints. EmDash refuses to migrate when the target no longer matches it.

`CLOUDFLARE_API_TOKEN` needs D1 Edit. With either variable missing, the deploy warns and EmDash keeps migrating on the first request. In EmDash, content and schema live in D1 and are edited in the admin; the seed file is for first setup and local work only. Nothing in the deploy copies content.

### `post-deploy.yml`

Optional hook: runs one generic shell command after a successful deploy, from CI, in the same environment (so the Cloudflare secrets are in its environment variables) and in its own queue. Skipped when `command` is empty. Migrate from CI, never inside a request. The template passes the repository variable `CD_MIGRATE_COMMAND`. A migration the new code needs goes in `migrate:ci` instead, which runs before the deploy (see [`migrate:ci`](#migrate-ci)).

| Input | Default | |
| --- | --- | --- |
| `command` | | shell command; empty skips the job |
| `runs-on`, `working-directory`, `node-version`, `node-version-file`, `environment` | as above | |

### `catch-up.yml`

Merges made with `GITHUB_TOKEN` (such as Dependabot auto-merge) start no `main` CI and no deploy. This job finds a branch tip with no run (any event, so a red run is never retried) for each listed workflow file and starts one with `workflow_dispatch`, which `GITHUB_TOKEN` may trigger. It needs no token of its own. The job checks out cd-kit and runs `scripts/catch-up.mjs` with Node 24 (`actions/setup-node`), including on self-hosted runners that do not have Node on `PATH`.

**Preconditions.** Each workflow file you dispatch must include a `workflow_dispatch` trigger. `keep-prs-current.yml` updates pull requests only after a `push`, so it has the same `GITHUB_TOKEN` merge blind spot: list it in `workflows` if you rely on it after Dependabot auto-merge.

**Which caller to install.** Pick one catch-up strategy (or run both only if you accept duplicate dispatches when both fire):

| Template | Trigger | When to use |
| --- | --- | --- |
| `cd-catch-up.yml` | hourly cron (+ manual) | no assumptions; ~24 short runs a day on hosted minutes |
| `cd-catch-up-event.yml` | `workflow_run` after your Dependabot PR CI (+ manual) | lands `main` CI within seconds of merge |

`install.sh --catch-up` writes the hourly `cd-catch-up.yml`. Copy `templates/cd-catch-up-event.yml` into `.github/workflows/` for event-driven catch-up (edit the `workflow_run.workflows` display name and the `workflows` list to match your repo, e.g. `cd.yml`, deploy workflow, `keep-prs-current.yml`).

Inputs: `branch` (`main`), `workflow` (`cd.yml`, used when `workflows` is empty), `workflows` (newline- or comma-separated file names), `runs-on`.

### `notify-failure.yml`

`notify-failure.yml` opens, updates and closes `ci-red` issues when a tracked workflow fails or recovers. On the default branch, dedupe is by workflow plus first failed job and step (title `CI failure: …`). On other branches, one issue per workflow and branch; new causes add comments instead of new issues. A green run on the same branch closes the match. Branch-keyed issues also close when the PR is merged or closed, or the branch is gone. Fork runs and cancelled conclusions are ignored. Opt in with `install.sh --notify`, which writes `cd-notify.yml` (fork guard and `workflow_run` caller for `cd`; edit its `workflows` list to track others). Uses `GITHUB_TOKEN` with `actions: read` and `issues: write`. Inputs: `workflow-name`, `conclusion`, `run-url`, `run-id` (empty skips Jobs API), `branch`, `head-repository`, `event`, `default-branch`, `only-branch` (template passes the production branch), `assignee` (empty skips), `label` (`ci-red`), `runs-on`.

### `dependabot-auto-merge.yml`

Enables GitHub auto-merge with a **merge commit** for Dependabot pull requests when policy allows: patch and minor updates in any dependency group; semver-major updates only for groups listed in `major-ok-groups`. A pull request labelled `ai-fix`, which holds a fix by the [AI fixer](#ai-fixeryml-experimental), is left to a person. The job runs only when `author` is `dependabot[bot]`; policy is **inline bash** in the reusable workflow (no checkout of the PR or cd-kit). Required branch checks and Dependabot's release cooldown still gate the merge. The `auto-merge` job uses `GITHUB_TOKEN` with `contents: write` and `pull-requests: write` (`enablePullRequestAutoMerge` requires both); workflow-level permissions stay `contents: read`. If `enablePullRequestAutoMerge` rejects the pull request for **unstable status** (for example a stale failed run of this same job on the commit) but every **required** check on the head commit is green, the step merges the pull request directly with a merge commit at the head `sha` read in that same check query (fails clearly, without retry, if the head moves with HTTP 409).

Merges completed via `GITHUB_TOKEN` do not trigger `push` workflows on the base branch. Copy `templates/cd-catch-up-event.yml` for event-driven catch-up after Dependabot merges, or `install.sh --catch-up` for hourly `templates/cd-catch-up.yml`.

Copy `templates/dependabot-auto-merge.yml` into your repository (it is not installed by `install.sh`). Replace `__CD_KIT_REF__`, `__BASE_BRANCH__`, and `__MAJOR_OK_GROUPS__` (comma-separated dev-tooling groups allowed to semver-major auto-merge, or leave empty for none). Both jobs run where `cd.yml` runs, from `CD_RUNS_ON`. The metadata job needs `contents: read` and `pull-requests: read` for `dependabot/fetch-metadata`. The caller's `auto-merge` job must grant `contents: write` and `pull-requests: write` so the reusable workflow can inherit them. The template runs `fetch-metadata` on `pull_request` (where it has PR context), then calls this reusable workflow.

| Input | Default | |
| --- | --- | --- |
| `runs-on` | `'"ubuntu-latest"'` | JSON label or array |
| `major-ok-groups` | empty | comma-separated group names |
| `base-branch` | `main` | |
| `author`, `base-ref`, `pull-request-id`, `pr-number` | | required from `github.event.pull_request` |
| `dependency-group`, `update-type` | empty | from `dependabot/fetch-metadata` in the caller |

### `keep-prs-current.yml` (experimental)

Most pull requests that fall behind the default branch still merge cleanly, and nobody should pay an AI for those. This workflow brings them up to date with git alone. No AI runs in it, and none of its comments calls one.

**After each push to the default branch**, for every open pull request into it:

- **It merges cleanly:** GitHub adds a merge commit to its branch, never a rebase or a force-push. The commit is made with the repository's GitHub App, because what `GITHUB_TOKEN` pushes starts no CI. The change itself stays the same, so an [AI review](#ai-reviewyml-experimental) that passed almost always still counts. It is paid for again when the default branch changed lines right next to the change, or when the change has a file that GitHub shows no patch for (binary, very large, or only renamed).
- **It conflicts:** it gets the label `needs-merge` and one comment with the files and a fixed instruction for whoever owns it: *Merge origin/main into this branch (no rebase, no force-push), keep both sides' changes, run the tests, change nothing else.* The label and the comment go away with the commit that solves it. For a few conflicts git names no file, for example when one side split a folder in two. The comment then says so.
- **It is a draft:** it is told about a conflict and never updated. Somebody still works on it, and a commit in between would make their next push fail.

**When a pull request becomes ready to merge** and has fallen behind, it is updated in the same way, and no other one is. A new commit on it is no reason for an update: its author may be about to push again.

**Then, and after each push,** it also looks for two ready pull requests that conflict with each other. The bigger one gets a comment that names the smaller one to merge first, and the files. Files in common are not enough for that, because most pairs that share a file merge well, so the two are really merged, in memory (`git merge-tree`). The comment is removed when the collision is over.

GitHub starts no workflow for a pull request while it conflicts with its base, so a conflict that is there from the start is found after the next push to the default branch.

Left alone are pull requests into any other branch than the default one (such as one stacked on another), from forks, by Dependabot (it updates its own), from `cd-kit/update`, and from the production branch, because an update would be a push to it. Any other branch counts as a work branch, also a long-lived one. Of the comments it changes and removes only its own.

`install.sh --keep-prs-current` writes the caller, `cd-keep-prs-current.yml`, which takes every branch name. It runs on `CD_RUNS_ON` in a private repository and signs in with the repository's GitHub App (`CD_APP_CLIENT_ID`, `CD_APP_PRIVATE_KEY`), which also needs Issues write here. `cd-kit-update.yml` keeps it current like the other files. To add it to a repository that already has cd-kit, run the installer with `--update --keep-prs-current`.

**What it costs:** ten to twenty seconds after a push and each time a pull request becomes ready, with up to a few dozen open ones. A commit on a pull request starts nothing, except while it has the label `needs-merge`. Every update starts that pull request's CI again. So one that is behind when it becomes ready runs CI once more before it can be merged. After a merge, the other ready pull requests cannot be merged until their checks are green again, and many open pull requests with many merges add up. Small pull requests that are merged within a day (ch. 4, "Frequent Integration") keep both this and the conflicts low.

**Not in the book:** it asks for short-lived branches, and one of its teams uses a merge queue (case study: Maze). GitHub has a [merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue) for public repositories of an organization, and for private ones only on Enterprise Cloud. Use it instead where you can. It has to run in real repositories for two weeks without one wrong label before it becomes a default.

**Left out on purpose:** `git rerere` replays earlier solutions, but a conflict that a merge commit solved does not come back, so there is nothing to replay. Lockfiles are treated like any other file.

**With an older git** (before 2.38, such as on Ubuntu 22.04) GitHub alone updates the ready pull requests, as in earlier releases. A conflict is then flagged without its files, its label goes at the next push to the default branch, and nothing warns before two collide.

| Input | Default | |
| --- | --- | --- |
| `branch-prefixes` | `cursor/,claude/,codex/` | comma-separated starts of the branch names to look at; `*` is every branch, and what the installed caller passes |
| `production-branch` | the branch whose push started the caller | the branch that deploys; a pull request from it is left alone |
| `runs-on` | `"ubuntu-latest"` | JSON runner spec, with git 2.38 or newer for everything above |
| `app-client-id` | | GitHub App with Contents, Pull requests, Workflows and Issues write; preferred |

| Secret | | |
| --- | --- | --- |
| `APP_PRIVATE_KEY` | with `app-client-id` | the App's private key |
| `token` | optional | fine-grained PAT, see below, used when no App is given. With neither, the run is skipped with a notice |

**Token (without an App).** Create a fine-grained personal access token scoped to the caller repository only, with **Contents**, **Pull requests**, **Workflows** and **Issues** read and write, plus **Metadata** read (granted automatically). `GITHUB_TOKEN` is not enough: its updates start no CI, and it cannot push a branch update that changes workflow files (that needs the Workflows permission, which `GITHUB_TOKEN` cannot hold). Store it as a repository secret and pass it as `token` in a caller of your own.

### `ai-review.yml` (experimental)

Two loops run before a pull request may merge. The first is CI: linters, type checks, tests and the build, which the author fixes and pushes until they pass. The second is a review: an AI reads the change, and when it finds a blocking problem the pull request goes back to its author as a draft, with the findings. The author fixes them and pushes; the new commit goes through CI again, then a review that starts from the previous one. Only a passing review marks the pull request ready. The book has a change reviewed before it merges, never after (ch. 4, "Frequent Code Reviews"; ch. 5, "Regulated Industries"); this is the first piece of the [gap map](docs/gap-map.md).

`cd.yml` runs it on pull requests to the production branch when the repository variable `CD_REVIEW` is `true`, once CI has passed, and `gate` requires it. One required check covers both loops, so the ruleset stays the same. Turning `CD_REVIEW` on reaches a pull request at its next push. To turn it off for a pull request that is waiting, set it to `false` and re-run the pull request's `cd` workflow: `gate` then stops requiring the review.

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "ui-sans-serif, system-ui, sans-serif", "lineColor": "#62748e", "primaryTextColor": "#0f172b", "edgeLabelBackground": "#f1f5f9", "clusterBkg": "#f8fafc", "clusterBorder": "#cad5e2", "titleColor": "#314158"}}}%%
flowchart TD
  push(["the author pushes to a draft pull request"]) --> ci{"ci.yml: lint, typecheck,<br/>test, build"}
  ci -- fails --> fixci("gate fails: the author reads the<br/>failing check, fixes it and pushes")
  fixci --> push
  ci -- passes --> scope

  subgraph wf ["ai-review.yml (cd.yml, CD_REVIEW=true)"]
    direction TB
    scope{"scope: the pull request as it is now"}
    scope -- "Dependabot or cd-kit's update App,<br/>every commit theirs" --> skipped("no review, no move")
    scope -- "documentation only" --> docs("no review needed")
    scope -- "labelled needs-human" --> halted("no review")
    scope -- "the same change already reviewed:<br/>this commit, or the base branch merged in<br/>(a full re-run reviews again)" --> prior("its earlier verdict")
    scope -- "risky path, more than 400 lines,<br/>or the risky label" --> critical("critical review (opus)")
    scope -- "anything else" --> standard("standard review (sonnet)")
    critical --> claude("Claude reads the diff, the linked issues,<br/>the previous review and what changed since:<br/>read-only, inline comments, structured verdict")
    standard --> claude
    claude --> verdict{"verdict comment, then:<br/>blocking findings?"}
    prior --> verdict
  end

  verdict -- "yes, round below the cap (5)" --> draft("back to draft; gate fails")
  draft --> fix("the author fixes every blocking<br/>finding in one push")
  fix --> push
  verdict -- "yes, at the cap" --> human(["labelled needs-human; gate fails:<br/>a person decides, and removing the<br/>label starts the rounds again"])
  halted --> human
  verdict -- no --> ready("marked ready for review<br/>(by the repository's App); gate passes")
  docs --> ready
  ready --> crit{"critical?"}
  crit -- yes --> person(["auto-merge off: a person merges"])
  crit -- no --> auto(["CD_REVIEW_AUTO_MERGE=true: auto-merge on,<br/>merged once every required check passes;<br/>otherwise a person merges"])

  classDef event fill:#f1f5f9,stroke:#62748e,color:#1d293d
  classDef decision fill:#fef3c6,stroke:#e17100,color:#7b3306
  classDef ci fill:#dff2fe,stroke:#0084d1,color:#024a70
  classDef deploy fill:#d0fae5,stroke:#009966,color:#004f3b
  classDef refused fill:#ffe4e6,stroke:#ec003f,color:#8b0836
  class push,skipped event
  class ci,scope,verdict,crit decision
  class docs,halted,prior,critical,standard,claude,fix,fixci ci
  class ready,person,auto deploy
  class draft,human refused
```

- **CI first.** The review runs only once every CI job has passed, so the reviewer never reads code that does not build, and its cost goes to changes that work.
- **Critical or standard.** A pull request is critical when it touches a risky path, changes more than 400 lines (additions plus deletions), or carries the label `risky` or `ai-fix`. cd-kit's risky paths are `.github/`, agent instructions (`AGENTS.md`, `CLAUDE.md`, `.claude/` and similar), wrangler configs, `package.json` and lockfiles, migrations and SQL. `CD_REVIEW_RISKY_PATHS` adds a regular expression of the repository's own; it cannot remove cd-kit's. A critical pull request is reviewed with the `opus` alias, the rest with `sonnet`; each alias follows the newest model of its family. If the changed files cannot be listed, the pull request counts as critical.
- **Not reviewed.** Dependabot, and cd-kit's update pull requests (opened by the repository's App on `cd-kit/update`), as long as every commit is theirs: an agent that pushes onto such a branch gets reviewed. Documentation alone (`docs/`, `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`) passes without a review unless the pull request is critical. Drafts are reviewed: that is where the loop runs.
- **The review.** Before the pull request's code is checked out, the workflow writes the prompt: cd-kit's rules ([`scripts/ai-review-prompt.md`](scripts/ai-review-prompt.md)), then the repository's own from `.github/ai-review-prompt.md` at the base commit, so a pull request cannot rewrite its reviewer's instructions. cd-kit's rules check correctness, security, data, whether the change deploys safely on its own (code that needs a migration from the same pull request is blocking, ch. 10), weakened gates, tests, and whether the change does what its issue asks. The reviewer reads the diff, the description and the issues the pull request closes. It can read the checkout and leave inline comments, nothing else, and it answers with a structured verdict: `pass` or `block`, with findings.
- **Rounds that converge.** Each review after a block is the next round. The reviewer gets the previous review and what changed since that commit. It first checks the previous blocking findings and lists the ones this commit fixes ("Fixed since the last review"); one that still stands stays blocking. It reports every blocking finding at once, so the author fixes them in one push, and it blocks on code it already read only for a real defect, not a preference. After `CD_REVIEW_MAX_ROUNDS` (5) blocking reviews in a row, the pull request is labelled `needs-human` and reviews stop: `gate` fails until a person removes the label and pushes or re-runs the workflow, which starts the rounds again.
- **The verdict and the moves.** A fixed step, not the model, writes one comment per reviewed commit. Its first line records the commit, the tier, the verdict, the round and a fingerprint of the change. Then it moves the pull request: a pass marks it ready, a block on a ready one sends it back to draft, the last round adds `needs-human`. The comment is posted first, so whoever is told about the move finds the findings already there. The comment counts only if `github-actions` alone wrote it, and a blocking finding blocks even if the verdict says `pass`. Moves are made with the repository's App when it has one (`CD_APP_CLIENT_ID`, `CD_APP_PRIVATE_KEY`): moves made with `GITHUB_TOKEN` start no other workflow. GitHub's server errors are tried again; if a pass still cannot mark the pull request ready, `gate` fails, and re-running the failed jobs repeats only the verdict. A run whose commit is no longer the head moves nothing.
- **The same change keeps its verdict.** The fingerprint covers each file's patch without line numbers. When the base branch is merged into a pull request (`keep-prs-current.yml`) and the change itself is the same, the earlier verdict counts: no second review, no flip-flop. A change that differs, or a full re-run of the workflow, is reviewed again.
- **Critical pull requests need a person.** Before a critical pull request is marked ready, auto-merge is turned off; if it cannot be, nothing moves and `gate` fails. A person merges it. Whether the request itself is right stays a person's call (ch. 4, "Frequent Code Reviews").
- **Auto-merge for the rest.** With `CD_REVIEW_AUTO_MERGE=true` and the App, a pass turns auto-merge on for a pull request that is not critical, and GitHub merges it once every required check passes. Only the App can do this: a merge enabled with `GITHUB_TOKEN` starts no deploy.

**The author's side of the loop.** The loop closes only if the author answers it. Put this in the repository's agent instructions (`AGENTS.md` or similar):

1. Open the pull request as a draft. Do not mark it ready and do not turn on auto-merge: a passing review does both.
2. After each push, wait for `gate` (`gh pr checks <number> --watch`, or a subscription to the pull request's activity).
3. If `ci` failed, read the failing job's log, fix it and push.
4. If the review blocked, read the newest comment that starts with `<!-- cd-kit:ai-review` and the inline comments. Fix every blocking finding in one push. If a finding is wrong, say why in the pull request's description; the next round reads it.
5. If the pull request carries `needs-human`, stop and ask a person.

`install.sh --ai-review` sets `CD_REVIEW=true`. Then:

1. Add the repository secret `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`). The API key wins when both are set. Without either, `gate` fails on every pull request.
2. Optionally, write `.github/ai-review-prompt.md` with the repository's own rules, such as the paths that matter and its design agreements. cd-kit's prompt sets the answer format.
3. Optionally, with the repository's App (it needs Contents, Pull requests and Issues: read and write), set `CD_REVIEW_AUTO_MERGE=true` and allow auto-merge in the repository's settings.

Optional repository variables: `CD_REVIEW_RISKY_PATHS`, `CD_REVIEW_MAX_LINES`, `CD_REVIEW_MAX_ROUNDS`, `CD_REVIEW_AUTO_MERGE`, `CD_REVIEW_MERGE_METHOD` (`merge`, `squash` or `rebase`; default: the first the repository allows), `CD_REVIEW_SKIP_AUTHORS` (comma-separated logins, skipped while every commit is theirs), `CD_REVIEW_MODEL`, `CD_REVIEW_CRITICAL_MODEL`.

| Input | Default | |
| --- | --- | --- |
| `runs-on` | `"ubuntu-latest"` | JSON runner spec |
| `risky-paths` | | regular expression of more critical paths, added to cd-kit's |
| `max-lines` | `400` | changed lines above which a pull request is critical |
| `max-rounds` | `5` | blocking reviews in a row before `needs-human` |
| `auto-merge` | `false` | `"true"`: auto-merge on when a pull request that is not critical passes (needs the App) |
| `merge-method` | | `merge`, `squash` or `rebase`; default: the first the repository allows |
| `skip-authors` | | logins not reviewed, while every commit is theirs |
| `model` | `sonnet` | model for standard reviews |
| `critical-model` | `opus` | model for critical reviews |
| `prompt-file` | `.github/ai-review-prompt.md` | the repository's rules, read from the base commit |
| `app-client-id` | | the repository's App, for the moves; empty uses `GITHUB_TOKEN`, without auto-merge |

| Secret | | |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | one of the two | used when set |
| `CLAUDE_CODE_OAUTH_TOKEN` | one of the two | used when no API key is set |
| `APP_PRIVATE_KEY` | with `app-client-id` | the App's private key |

What it does not stop:

- A pull request runs its own copy of `cd.yml`, so one that changes `.github/workflows/` can change what its own review checks. `.github/` is critical for that reason, so a person merges it.
- Agents act under a person's GitHub account, and GitHub cannot tell the two apart. An agent can still mark a pull request ready, merge a critical one by hand once its checks are green, or remove `needs-human`. The author's side of the loop rests on instructions.
- An author whose session has ended does not come back: its pull request stays a blocked draft. That is safe and visible, but stuck until someone picks it up.
- A fork's pull request gets no secrets, so with the review on, its `gate` fails.
- The reviewer is a model reading text the pull request's author wrote. It is a second set of eyes, not a proof.

**Experimental.** It becomes part of the default install only after a repository has run it for two weeks with every pull request reviewed before its merge, real findings, rounds that end in a pass without a person stepping in, and no false block that a person had to work around. That change is a major release.

### `ai-fixer.yml` (experimental)

A Dependabot pull request that breaks something stays red until someone looks at it. With the fixer on, the repository's own tools and an AI work on it first, in two loops:

1. **The tools.** `lint`, `typecheck`, `test` and `build` run on the pull request, and `format` repairs what it can. If that alone makes them pass, it is the fix, and no AI starts. Otherwise the AI gets their whole output and edits the code; the same tools judge the edit, and their output goes back to the AI, for at most three rounds. Only an edit that passes them all is pushed. This loop costs no CI run.
2. **CI.** The push starts CI again, with the longer suites and the AI review. If that is red, the first loop starts again from the new logs, for at most three tries.

After that, or as soon as the AI finds nothing it may fix, the fixer says why on the pull request, adds the label `needs-human` and stops. It never merges, and it is off by default.

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "ui-sans-serif, system-ui, sans-serif", "lineColor": "#62748e", "primaryTextColor": "#0f172b", "edgeLabelBackground": "#f1f5f9", "clusterBkg": "#f8fafc", "clusterBorder": "#cad5e2", "titleColor": "#314158"}}}%%
flowchart TD
  red(["cd fails on a Dependabot pull request,<br/>or you start cd-fixer.yml with its number"]) --> on{"CD_FIXER=true?"}
  on -- no --> off(["nothing happens"])
  on -- yes --> scope

  subgraph wf ["ai-fixer.yml (called by cd-fixer.yml)"]
    direction TB
    scope{"scope: may it try?"}
    scope -- yes --> tools{"tools, with no secret in the job:<br/>lint · typecheck · test · build,<br/>and format if lint fails"}
    tools -- "fail, or only CI is red" --> read("fix, with no write access:<br/>the tools' whole output, CI's logs, diff,<br/>earlier tries, packages installed but never run")
    read --> which{"CD_FIXER_COMMAND set?"}
    which -- no --> claude("Claude: file tools in the checkout only")
    which -- yes --> other("your command, with the keys<br/>of CD_FIXER_SECRETS")
    claude --> patch("an edit and an explanation")
    other --> patch
    patch --> judge{"check, with no secret in the job:<br/>an edit cd-kit allows?<br/>the same tools pass?"}
    judge -- "no: the output goes back,<br/>at most 3 rounds" --> read
    judge -- yes --> push("publish, with no AI in it: rules checked again,<br/>lockfile written, label ai-fix,<br/>auto-merge off, pushed by the App")
    tools -- "pass once formatted: no AI" --> push
  end

  scope -- "a person pushed, the branch moved on,<br/>it is labelled needs-human, or no App or AI is set up" --> back(["it stands back"])
  scope -- "three fixes, still red" --> human
  patch -- "it changed nothing" --> human
  judge -- "still no after round 3" --> human
  push --> ci{"CI runs on the fix"}
  ci -- "red again" --> red
  ci -- green --> person(["a person reads it and merges"])
  human(["labelled needs-human, with the reason:<br/>a person decides"])

  classDef event fill:#f1f5f9,stroke:#62748e,color:#1d293d
  classDef decision fill:#fef3c6,stroke:#e17100,color:#7b3306
  classDef ci fill:#dff2fe,stroke:#0084d1,color:#024a70
  classDef deploy fill:#d0fae5,stroke:#009966,color:#004f3b
  classDef refused fill:#ffe4e6,stroke:#ec003f,color:#8b0836
  class red,off,back event
  class on,scope,tools,which,judge,ci decision
  class read,claude,other,patch,push ci
  class person deploy
  class human refused
```

- **Which pull requests.** Dependabot's, from this repository, into the production branch, red on their newest commit. If anyone else pushed a commit to the branch, the fixer leaves it to them; merging the base branch in is fine. cd-kit's own update pull requests are never touched.
- **The tools.** The same `package.json` scripts CI runs, in the same order (`lint`, `typecheck`, `test`, `build`), with the same install and the same repository variables; the ones a repository does not have are skipped. All of them run, where CI stops at the first that fails, so every error shows at once. When `lint` fails, `format` runs, and is kept only if `lint` passes then. Each script is stopped after 15 minutes. The suites in `CD_TEST_SCRIPTS` stay with CI.
- **What the AI gets.** The whole output of those tools, the full log of each failed CI job, the diff without lockfiles, the pull request's text with its release notes, its own earlier edits, and the AI review if that is what blocked. The updated packages are installed for it to read, with their install scripts off.
- **Where the packages' code runs.** Only in the jobs with the tools. They hold no secret and cannot write to the repository, and [`cache-mode: none`](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#cache-mode) keeps them away from the caches that `main`'s runs read. It never runs next to the AI's login: a bad package version could take it. That is why the AI does not start the tools itself.
- **What a fix may change.** A fixed script checks the patch, not the AI. It refuses a patch that touches `.github/`, agent instructions, wrangler and other deploy settings, migrations and SQL, environment files, or package manager and git settings; that deletes or skips a test or adds an ignore comment; that adds a package or changes anything in `package.json` but versions; or that is larger than 20 files or 400 lines. A refusal goes back to the AI like a failed tool. If the last round is refused or still fails, nothing is pushed, and the comment shows the edit for a person to take over. cd-kit writes the lockfile itself.
- **Who may do what.** The jobs with the AI have no write access and never see the App's key. The job that pushes has no AI in it and treats the edit as untrusted: it checks the rules once more.
- **A person merges.** Before it pushes, the fixer turns auto-merge off and adds the label `ai-fix`. `dependabot-auto-merge.yml` leaves a pull request with that label alone, and the AI review counts it as critical. If Dependabot later replaces the branch, the label stays; remove it to let auto-merge work again.
- **Its memory.** Each try is one comment written by `github-actions`; its first line records the commit and the try. Comments by anyone else do not count. Removing `needs-human` starts the tries again.
- **When the fixer itself fails** (no login, no quota, a crash), its run is red in the Actions tab, and the pull request gets no comment and no label. Re-run it.

To turn it on, run `install.sh --fixer`. It writes `cd-fixer.yml` and sets `CD_FIXER=true`. Then:

1. Use the repository's App (`CD_APP_CLIENT_ID`, `CD_APP_PRIVATE_KEY`; Contents and Pull requests: read and write). A push made with `GITHUB_TOKEN` would not start CI, so the fixer does nothing without the App.
2. For Claude, add the repository secret `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY`. The API key wins when both are set. Any other AI: see below.
3. Merge `cd-fixer.yml` into the production branch; GitHub starts it only from there. To try it on a pull request that is already red: `gh workflow run cd-fixer.yml -f pull-request=<number>`.

Each comment names the cost of its try at API prices, when the AI reports one, and links to the run with all output. One round with Claude stops at $2, so a try costs at most $6. What the tools print is all the AI sees, so let them print everything: some linters cut their output (Biome needs `--max-diagnostics=none`).

#### Another AI

Claude is the default, not a requirement. Choosing which pull request, gathering the logs, running the tools, checking the edit, counting rounds and tries, pushing and commenting are cd-kit's, and the same for every AI. To use another one, set two things on the repository:

- the variable `CD_FIXER_COMMAND`: the shell command that starts it;
- the secret `CD_FIXER_SECRETS`: a JSON object **on one line** with its keys. The command gets them as environment variables, and nothing else in cd-kit does. It gets no GitHub token and not Claude's login.

```sh
gh variable set CD_FIXER_COMMAND --body 'npx --yes <agent>@<exact version> <its options> < "$CD_FIXER_PROMPT_FILE" > "$CD_FIXER_SUMMARY_FILE"'
gh secret set CD_FIXER_SECRETS   # {"<NAME OF ITS KEY>": "<key>"}
```

The command is any program that keeps this contract:

| | |
| --- | --- |
| It starts in | a checkout of the pull request, packages installed |
| `CD_FIXER_PROMPT_FILE` | the task, as text; it names the log and diff files to read. A later round is a new start: the edit so far is in the files, and the prompt says what failed |
| `CD_FIXER_MODEL` | the repository variable of that name, or empty |
| It answers by | editing files in that folder; changing nothing means "a person has to decide" |
| `CD_FIXER_SUMMARY_FILE` | where it writes its last message, which goes into the comment |
| `CD_FIXER_COST_FILE` | optional: the cost in dollars, a plain number |
| It ends with | exit status 0, within 30 minutes |

Delete `CD_FIXER_COMMAND` to go back to Claude. Three things to know:

- Only Claude has a ready-made agent (`agents/claude`), and it is the only one tested here against the real program. For any other, this repository tests the contract with a stand-in.
- Claude runs in a mode without a shell, where its file tools refuse every path outside the checkout, so text in a release note cannot make it send its login anywhere. With your own command, that protection is yours to choose: use the agent's sandbox, and pin its version.
- An agent that can run commands can leave something behind on the machine. Use it only on runners that are new for every job, as the standard asks.

Optional repository variables: `CD_FIXER_COMMAND`, `CD_FIXER_MODEL`, `CD_FIXER_MAX_TRIES`.

| Input | Default | |
| --- | --- | --- |
| `runs-on` | `"ubuntu-latest"` | JSON runner spec |
| `pull-request` | | number of the pull request; empty: the one whose CI run started the workflow |
| `base-branch` | | only pull requests into this branch; empty: any |
| `working-directory` | `.` | folder with `package.json` and the lockfile |
| `node-version-file` | | file that names the Node.js version; empty: 24 |
| `command` | | another AI instead of Claude |
| `model` | `opus` for Claude | passed on as `CD_FIXER_MODEL` |
| `max-tries` | `3` | fixes pushed in a row before `needs-human`, 1 to 10; each has at most three rounds with the tools |
| `app-client-id` | | client ID of the repository's App |

| Secret | Needed | |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | for Claude, one of the two | used when set |
| `CLAUDE_CODE_OAUTH_TOKEN` | for Claude, one of the two | used when no API key is set |
| `CD_FIXER_SECRETS` | if `command` needs keys | JSON object on one line |
| `APP_PRIVATE_KEY` | yes | the App's private key |

What it does not stop: a fix can be wrong and still pass CI, and an edited test or check setting can hide that. The comment lists changed tests and check settings first. That is why a person merges.

**Experimental.** It becomes a recommended option only after a repository has run it on real red pull requests, with fixes a person merged unchanged, none that hid a problem, and a known cost for each.

### `flags.yml` (experimental)

A merge deploys, and a flag releases. With this on, a pull request ships its new behaviour hidden, a person turns it on for their own browser and tries it on the production site, and users get it when that person says so, without a deploy. There is no second copy of the site: what was tested is what users get. It is the book's central practice (ch. 3, "Feature toggles"; ch. 8, "Implementing with a Feature Toggle"; ch. 11, "Testing in Production"; ch. 12, "Using Feature Flags for Releases").

Everything that a team does with a feature after the merge happens on **one page**, for example `features.example.com`. It brings two places together and keeps nothing of its own:

| | What it knows | Who changes it |
|---|---|---|
| **GitHub** | the plan: one issue for each feature, its milestone, sub-issues, "blocked by" and pull requests | people and AI agents, in their usual work |
| [**Cloudflare Flagship**](https://developers.cloudflare.com/flagship/) | who has a feature right now, and what people decided about it | the buttons of the features page, or the Cloudflare dashboard |

| Button on the features page | What it changes |
|---|---|
| **Turn on for me** | the feature shows on the real site, in this browser only |
| **It works** | the version that is live may be released |
| **It is broken**, with what is wrong | off for users, still there for who tests it, until a fix is live and tested |
| **Release** to 5, 10, 25 or 50% of users, or to everyone | asks first, then gives it to that share, always the same people |
| **Turn off for users** | off, without a deploy |

Each button is one change of the flag through Cloudflare's own API, and it reaches every visitor within about a minute. The site never asks the features page for anything: if the page is down, the site runs on, and the same can be done in the Cloudflare dashboard.

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontFamily": "ui-sans-serif, system-ui, sans-serif", "lineColor": "#62748e", "primaryTextColor": "#0f172b", "edgeLabelBackground": "#f1f5f9", "clusterBkg": "#f8fafc", "clusterBorder": "#cad5e2", "titleColor": "#314158"}}}%%
flowchart TD
  subgraph plan ["GitHub: the plan and the code"]
    direction TB
    issue(["an issue of type Feature,<br/>with its milestone and sub-issues"]) --> pr("a pull request: the new version behind its flag,<br/>one entry in flags.json,<br/>the line “Flag: new-checkout”")
    pr --> check{"check, on each pull request:<br/>is the flag known, read through<br/>cd-kit/features.ts, and its issue open?"}
    check -- "no: it cannot merge" --> pr
    check -- "yes, then CI, which tests the feature<br/>with its flag on and off, and review" --> deploy("merge and deploy to the real site.<br/>Nobody has the feature")
    deploy --> strangers{"after each deploy and once a day<br/>cd-kit asks the site, signed out:<br/>does anybody get it?"}
    strangers -- yes --> leak("alarm: the run fails, an issue opens,<br/>the features page says it at its top")
    fix("a fix, with the same Flag line") --> pr
    leak --> fix
  end

  subgraph page ["The features page, behind Cloudflare Access"]
    direction TB
    shows("what waits for a test, with its milestone,<br/>pull requests and history, read from both") --> on
    on("Turn on for me:<br/>in this browser only") --> try{"a person tries it<br/>on the production site"}
    try -- "It works" --> release("Release: 10%, 50% …<br/>a question first, no deploy")
    release -- "a wider share" --> release
    release -- everyone --> all("everyone has it")
    try -- "It is broken" --> broken("off for users;<br/>who tests it keeps it")
    release -- "It is broken" --> broken
    all -- "It is broken" --> broken
    all -- "after 14 days" --> remove("Create the issue for it:<br/>the old version and the flag go")
  end

  flagship[("Cloudflare Flagship:<br/>who has the feature.<br/>The only place that knows;<br/>each button is one change here")]
  site("the real site: every Worker<br/>asks on every request")

  strangers -- no --> shows
  broken --> fix
  remove -- "last pull request" --> done(["the flag is deleted,<br/>the issue is closed"])
  page ==> flagship
  flagship == "yes or no" ==> site

  classDef event fill:#f1f5f9,stroke:#62748e,color:#1d293d
  classDef decision fill:#fef3c6,stroke:#e17100,color:#7b3306
  classDef ci fill:#dff2fe,stroke:#0084d1,color:#024a70
  classDef deploy fill:#d0fae5,stroke:#009966,color:#004f3b
  classDef refused fill:#ffe4e6,stroke:#ec003f,color:#8b0836
  class issue,done event
  class check,try,strangers decision
  class pr,on,remove,shows,fix ci
  class deploy,release,all,flagship,site deploy
  class broken,leak refused
```

**0. It starts as an issue.** A feature is an issue of the type **Feature**, one of GitHub's own [issue types](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/editing-an-issue#adding-an-issue-type), whoever writes it: a person or an AI agent. It appears on the features page as **Planned** from that moment, and as **Being built** with its first pull request. Its milestone, sub-issues and "blocked by" links are the ones of GitHub, and the project board shows the same issues. Nobody fills in the page.

**1. The flag comes first.** The first pull request of a feature adds it to `flags.json`, at the root of the repository. The file says which features the code asks for and where to look at them, never who has one:

```json
{
  "new-checkout": {
    "what": "The checkout in one step instead of three",
    "issue": 12,
    "try": "https://example.com/checkout",
    "shows": "Pay in one step"
  }
}
```

`shows` is a piece of the page's HTML that only the new version has, such as a heading. It is how cd-kit can tell whether somebody got the feature (step 3). `files` may list more paths that must stay closed, for example `["/downloads/guide.pdf"]`.

The code checks it **once**, where the new behaviour starts: a route, a page, a button. What lies behind it needs no check of its own.

```ts
import { withFeatures } from "../cd-kit/features"; // written by install.sh --flags

export default {
  // Around the whole fetch, once. isOn also knows what this browser turned on for itself on the features page.
  fetch: (request, env) =>
    withFeatures(request, { flags: env.FLAGS }, async (isOn) =>
      (await isOn("new-checkout", visitorId)) ? newCheckout(request, env) : checkout(request, env),
    ),
};
```

Nobody creates the flag by hand: the first click on the features page does. Until then Flagship does not know it, and the code gets "off".

**A page that depends on a flag is never cached, whoever it is for.** A cache would give a tester's page to users, or the page of the 10% to everyone, and it would answer without asking the flag, so that "Turn off" comes late. `withFeatures` sends every answer for which `isOn` was called with `Cache-Control: private, no-store`, and removes the headers that Cloudflare's cache or another one follows first (`Cloudflare-CDN-Cache-Control`, `CDN-Cache-Control`, `Surrogate-Control`). A page that asks for no flag keeps the cache it has. Two things follow:

- **Ask before the page starts.** Once an answer has left, for example while a page is streamed, `isOn` says no and writes an error to the Worker's log, because the page may already be in a cache.
- **Nothing else asks Flagship.** The check of a pull request fails for code that calls the binding itself. What it can't see is code that puts such a page into a cache by hand (`caches.default`, KV), or changes the headers later. The book asks to look at every point between the visitor and the server where something may be cached (ch. 5, "Invalidation of Client-Side Caches").

While a flag exists, its pages cost a run of the Worker for each visit. That ends with the pull request that removes the flag.

**AI agents** find all of this in `.agents/skills/cd-kit-flags/SKILL.md`, a short guide that `install.sh --flags` writes: when a change needs a flag, how to add, fix and remove it, and that releasing is not theirs. Codex and Cursor read skills from there, and Claude Code through a link in `.claude/skills`. Update pull requests keep the guide and `cd-kit/features.ts` current, so nobody copies either by hand. Don't edit them: rules of your own belong in the repository's agent instructions.

`visitorId` is the same on every request, because a percentage follows it. Without an answer from Flagship within a second everybody gets the old behaviour, so a page never fails or hangs because of its flags. **Every Worker asks Flagship itself**, with the same app, the same cookie and the same visitor, so that they agree. Never hand an answer to another service: it goes stale, and the page and the API then disagree.

- **A flag covers a feature, not a page.** Pages are content: publish them where you edit them. A page with a draft status and a flag has two locks, and opening one shows nothing.
- **A page that Cloudflare serves as a static file** asks nobody. Route it through the Worker while its flag exists.
- **Code in the browser** has no binding. Give it an endpoint of your Worker that answers with the flags it needs. A request to an API on another address of the domain carries the choice only with `credentials: "include"`.
- **A percentage of visitors who are not signed in** needs an ID that stays the same between visits, usually a cookie. Check that your cookie policy covers it. Without one, use 0% and 100% only: Flagship would draw again on every request.

**2. Every pull request says which flag it works on**, with a line in its description: `Flag: new-checkout`, or `Flag: none, <why users may see this at once>` for a fix or a refactoring. It says `Part of #12`, not `Closes #12`: the issue stays open until the flag is out of the code. The check, `flags / check`, tells the author when one of these is missing, and the ruleset requires it (step 9 below), so that nothing merges while it is red. It is not part of `gate`, because it runs again when only the description changes, without a new CI run. It asks pull requests of bots, such as Dependabot, for no `Flag:` line.

CI also tests the feature of that line with its flag on, if the repository has a [`test:flag` script](#flag-tests).

**3. Hidden means hidden.** A flag is only as good as the code around it: a page that is closed at `/checkout` may be open at `//checkout`, or stand in the sitemap. So after each deploy, and once a day, cd-kit visits the site as a stranger, signed out, and asks for every feature that users don't have: its page under about 45 spellings (extra slashes, encoded letters, other languages, with and without `index.html`), its `files`, the sitemap, the feed and `llms.txt`. Those lists may not name a page that strangers don't get, either. If one of these shows the feature, and still does a minute later, then

- the run fails and names the addresses, and `cd-notify.yml` opens a `ci-red` issue, as it does for a failed deploy;
- the features page says so at its top.

It also fails when a page that depends on a flag comes back with other cache headers than `cd-kit/features.ts` sent, because then something behind the application changed them. On the features page, the feature's own page asks the site twice when you open it, as a stranger and with the feature turned on, so you see at once that the first does not get it and the second does.

**4. Test in production.** No terminal and no account of the site are needed:

1. Open the **features page** and sign in with your email. What waits for a test stands first.
2. **Turn on for me** gives one feature to this browser. The page says when the change has arrived.
3. **Open on the site** goes to the real site, with the real content and data. Use it as usual; the feature is there, on every page and in every Worker.
4. **Show me the public version** takes it away again. A private window always shows what users see.

Behind the button is a random ID in a cookie for the site's whole domain, which only the server can read, and the flag's first rule names the IDs that get the feature. The book describes the cookie, and asks that a product owner can do this without a terminal (ch. 11, "Feature Toggle Activation Strategies").

**Who has a feature is asked from Flagship each time the page is opened**, so the page can't say something else than what users get. It says when it asked, **Update** asks again, and it also does so by itself when you come back to the tab. If Flagship doesn't answer, the page says that nobody knows here, and shows nothing older.

**5. It works, or it doesn't.** **It works** allows the release. **It is broken** takes the feature away from users, with a note for whoever fixes it. The answer is about the version that was tried: once another pull request with the same `Flag:` line is merged, the feature waits for a test again.

**6. Release.** All at once, or in steps: 10%, look at your dashboards, 50%, everyone. With few visitors a step proves little, so go from testers to everyone. Going back is always possible, without a test and without a deploy.

**7. Clean up.** Two weeks after everyone has it, the page asks for the pull request that removes the flag, and prepares the issue. It also counts what is finished and hidden: code that nobody uses is inventory (ch. 2, "Lean and Software Development").

The page also shows what each feature belongs to. That part comes from GitHub: cd-kit reads it after a deploy, when an issue becomes a feature or stops being one, when its title, labels, milestone, people or state change, when a milestone changes, and once a day. The end of the page says when that was, and the top does once it is older than a day and a half. There is no second list to keep:

| On the page | Where it comes from | How to change it |
|---|---|---|
| Planned, being built | an open issue of type Feature that is not in the code yet, and its pull requests | on the issue |
| Stage, who has it, what people said | the flag, now | the buttons, or the Cloudflare dashboard |
| Labels, milestone, epic and its progress, steps, people | the issue: its labels and milestone, its parent issue, its sub-issues, its assignees | on the issue |
| Pull requests, issues beside it | whatever mentions the issue (`Part of #12`) | in their descriptions |
| **Timeline**: merged, tested, released, taken back, and by whom | the flag's history in Flagship, and the merges | |
| **Map**: what waits for what, what belongs together | "blocked by" and "blocking" of the issue | on the issue, under Relationships |
| How often the new and the old version were shown, for each of 30 days | Flagship's analytics | the token needs Account Analytics Read |

Filter by words, stage, label, milestone and epic, group by stage, epic or milestone. The filters are in the address, so a view can be sent to a colleague. Four numbers stand at the top: what waits for a test and since when, what is in production without users, the days from merge to everyone, and how often new versions were shown.

What keeps it honest:

- **Who may decide.** Whoever [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/) lets into the page may release, so let in only your team. Until you have chosen who, the page shows nothing to anybody. Each decision keeps the email of the person, on the page and in the flag. An AI agent has no way in unless you give it one.
- **A release waits for a test.** The page refuses it until somebody said that the live version works, and asks once more before more users get it.
- **Taking away wins.** Flagship replaces all rules of a flag at once, so two clicks at the same moment could undo each other. The page looks again after each change, and does it once more if it is gone. A release is never repeated over somebody else's decision.
- **The page says what is true.** It shows what Flagship answers after the change, and says that it is on its way for the minute it needs. If a change fails, it says so.
- **A deploy changes no flag**, and neither does a workflow. They only look.
- **Changes in the dashboard are respected.** The percentage can be moved there too, on the flag's last rule, and the page shows it. Nothing asks there whether somebody tested it. If you write rules of your own there, for a country for example, the page says that it no longer knows who has the feature, and offers only to turn it off. The flag's own switch there turns a feature off for everybody, testers too: to take it back from users only, use **Turn off for users**.
- **The page is watched.** Each run ends with a visit to it, signed out. If it is down, or open to everybody, the run fails and an issue opens.
- **It runs none of your code.** It reads `flags.json` from the production branch. The pull request check holds no secret.

To turn it on:

1. In the Cloudflare dashboard, under Compute, Flagship, create one app for the repository. Bind it in every Worker of the repository (`"flagship": [{ "binding": "FLAGS", "app_id": "<app id>" }]` in `wrangler.jsonc`).
2. [Create a token](https://developers.cloudflare.com/flagship/api-tokens/) for that app only, with Flagship App Read and Edit (some of Cloudflare's pages call it Write), and, for the numbers on the page, Account Analytics Read: `gh secret set CD_FLAGS_TOKEN --env production`.
3. Run `install.sh --flags`. It writes `cd-flags.yml`, `cd-kit/features.ts`, the guide for AI agents and `cd-notify.yml`, which opens an issue when a run fails, and sets `CD_FLAGS=true`.
4. `gh variable set CD_FLAGS_APP --body <app id>`.
5. `gh variable set CD_FLAGS_PANEL --body features.example.com`, an address under the site's domain that nothing uses yet. cd-kit refuses one that is in use.
6. Choose who may open the page, before it exists: whoever can open it can release to everyone. In the Cloudflare dashboard, under Zero Trust, Access controls, [create a policy](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/policy-management/) with the action Allow and a rule that includes the **Emails** of the team, then [a self-hosted application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) for the page's address with that policy. Give each page an application of its own, with this one address: after a sign-in Cloudflare [sends the browser through every address](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/#multi-domain-applications) of an application, and it gets stuck at one that has no page. For people who are not members of the Cloudflare account, add [One-time PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/) as a login method: they get a code by email. To add or remove somebody later, change the policy.
7. Commit a `flags.json` with `{}`. From then on the check asks for the `Flag:` line.
8. Run `gh workflow run cd-flags.yml`. It deploys the features page as the Worker `<repository>-features`, with `CLOUDFLARE_API_TOKEN`. The first run creates that Worker, and only a token with the role Admin for Workers [may create one](https://developers.cloudflare.com/workers/authorization/workers/): give it that role for this run, then set it back to Editor, which is enough for every later run. Its value stays the same. Without step 6 the page answers everybody that it is not open yet.
9. Once `cd-flags.yml` is on the production branch, require the check `flags / check` there, next to `gate`. [`doctor.mjs --fix`](#check-a-repository) creates that ruleset. A pull request that was already open has no result yet, and can't merge without one: edit its description once, or push to it.

To turn it off, first take `flags / check` out of the ruleset. While `CD_FLAGS` is not `true` the check never reports, and GitHub then lets nothing merge.

| Input | Default | Purpose |
|---|---|---|
| `runs-on` | `"ubuntu-latest"` | JSON runner spec |
| `app` | | ID of the Flagship app (`CD_FLAGS_APP`) |
| `panel` | | address of the features page, such as `features.example.com` (`CD_FLAGS_PANEL`). Empty: no page, and then flags are changed in the Cloudflare dashboard |
| `production-branch` | `main` | the branch that deploys |
| `environment` | `production` | GitHub environment with the Cloudflare token |
| `testers` | | no longer used |

| Secret | Required | Purpose |
|---|---|---|
| `CD_FLAGS_TOKEN` | for the features page | reads and changes the flags of this one app. The page keeps it as a secret of its Worker, so give it nothing more |
| `CLOUDFLARE_API_TOKEN` | for the features page | the deploy's token, which also deploys the page. It needs the role Admin for Workers once, to create the page (step 8), and Workers Routes on the domain. Without a page it can take the place of `CD_FLAGS_TOKEN` and then needs Flagship App Read |
| `CLOUDFLARE_ACCOUNT_ID` | no | falls back to the repository variable of that name |
| `CD_FLAGS_READ_TOKEN` | no | no longer used |

What it does not do yet:

- **Flagship is a public beta, and Cloudflare has not announced its price** (December 2026). The application is not tied to it: `withFeatures` takes the Flagship binding or any client of [OpenFeature](https://openfeature.dev/), the open standard for asking a flag service, so another service is one changed line there. In cd-kit, `scripts/flagship.mjs` is the only file that talks to it.
- **For up to a minute after a change** a visitor may get the old and the new version in turn, because Cloudflare's servers don't learn of it at the same moment. The page waits this out before it says that a change has arrived.
- **The features page needs a domain of the site's own.** Browsers share no cookie between two `workers.dev` addresses.
- **Update** on the features page asks Flagship, not GitHub: the page holds no GitHub token. A change of an issue shows there after the run it starts, usually within two minutes. GitHub starts no run for a new "blocked by" link, a sub-issue, a project board or a pull request that is not merged yet; they show after the next run, a day later at most, and `gh workflow run cd-flags.yml` starts one now. What people decide on the page is not written on the issue.
- An account may ask Cloudflare's API 1,200 times in five minutes. Opening the page asks at least once, and a click a handful of times. The page reuses an answer for ten seconds, so a small team stays far below that.
- **The check for strangers reads what the server sends.** It cannot see a feature that a script draws in the browser, or an answer of an API; it warns when the feature is on for everyone and `shows` still isn't found. It tries many spellings of an address, not every one, and knows only the paths of `try` and `files`.
- **Code that the browser downloads is public**, also the code of a feature that is off. Hide data and actions on the server, where the API asks for the flag itself.
- A site that answers cd-kit's visits with a bot check can't be looked at. The run then warns, and does not fail.
- A feature leaves the page, with its history, when it leaves `flags.json`. While its flag still exists in Flagship, the page reminds you of it. Numbers count how often a flag was asked for, not people, and Cloudflare estimates them from a sample when there are many.
- **Turn on for me** is about one browser: a phone needs its own click. A flag remembers the last 200 browsers. It does not reach a Worker that is called without the cookie, such as a queue or a scheduled job.
- CI tests a feature with its flag on only through the repository's own [`test:flag` script](#flag-tests). The smoke test of a deploy does not turn features on.
- A person chooses each step of a release. Nothing widens it by the clock, and nothing stops it by itself when errors rise.
- One person can test and release alone.
- A mistake in `flags.json` on the production branch, or a flag's issue that somebody closed, makes `flags / check` red on every pull request, also on one that has nothing to do with it. The run says what to repair. Then run the check again.
- A test in production uses production's data. Use a test account, and keep it out of your reports.

**Experimental.** It becomes part of the default install only after a repository has taken three features from the first pull request to the removed flag with it, with at least one **It is broken** and its fix on the way, and no user has seen a feature before its release.

### `scorecard.yml` (experimental)

Says every week, in numbers, how far a repository is with continuous deployment. Every Monday it rewrites one pinned issue, **Delivery scorecard**, with the last four complete weeks side by side. An arrow marks what got better (▲) or worse (▼).

| | What it measures |
|---|---|
| Flow | deploys; from opening a pull request to live, and from its merge to live; commits per pull request; deploys per commit, the book's continuous flow ratio (ch. 2). Bots are apart, because their pull requests wait for days |
| CI on pull requests | checks, AI review and the wait for a runner, each on its own: a slow test and a busy runner need different fixes |
| Stability | failed deploys; versions taken back from users; change failure rate; time to recover |
| Friction | pull requests merged without a green `gate`; pull requests the AI fixer repaired, against those handed to a person (`needs-human`); the steps that failed most often; flags by age |

Deploys, opened to live, the change failure rate and the time to recover are the four DORA metrics. Below the table, the issue links the failed runs, the rollbacks and the pull requests that needed a person.

**The history.** GitHub deletes workflow runs after 90 days, unless the repository sets another time. So each week also becomes one comment on the issue, with all its numbers as JSON. A finished week is never measured again. A week stays open, for as long as the table shows it, while a merge of it is not live yet, the production branch is still red, or GitHub did not answer. To read all weeks in a script:

```sh
gh api --paginate "repos/<owner>/<repo>/issues/<number>/comments" --jq '
  .[] | select(.user.login == "github-actions[bot]") | .body
  | capture("```json\n(?<week>[\\s\\S]*?)\n```").week | fromjson'
```

`schema` in each week changes when a number changes its meaning. `null` means that the number is unknown, which is not 0; a number that is left out had nothing to measure.

**To turn it on** in a repository that already has cd-kit, run this at its root and merge the new file:

```sh
curl -fsSL https://raw.githubusercontent.com/hashorva/cd-kit/v0/install.sh | bash -s -- --update --scorecard
```

In a new one, add `--scorecard` to the install command. Then `gh workflow run cd-scorecard.yml` opens the first issue. It needs no token and no variable. To turn it off, delete `cd-scorecard.yml` and close the issue.

Inputs: `production-branch` (`main`), `workflow` (`cd.yml`), `panel` (host name of the features page, for a link), `dry-run`, `runs-on`.

**Limits**

- It sees what GitHub sees. A bug that users find counts only when somebody reverts the change, and GitHub does not know who has a feature: that is on the [features page](#flagsyml-experimental).
- A rollback by the repository's own `deploy:ci` script is unknown, and so is one from before this version of cd-kit.
- It asks GitHub once for each run and two to four times for each merged pull request. `GITHUB_TOKEN` may ask 1,000 times an hour in a repository, shared by all its workflows. The first run leaves older weeks to the next one when it gets near half of that; a single week that needs more fails the run.
- GitHub pins at most three issues. If there is no place left, the run says so and the issue is not pinned.
- In a public repository, the issue is public.

**Experimental.** It becomes part of the default install after a repository has kept it for four weeks in a row, and somebody has fixed at least one thing because of it.

### `pick-runner.yml`

For **private** repos: spend the included GitHub-hosted minutes first, then fall back to self-hosted. Meant for short jobs such as deploys: checks stay on self-hosted runners. The installed `cd.yml` already calls it for deploys and releases, in parallel with CI; it is skipped for pull requests, public repositories and repositories without `CD_RUNS_ON`. A hand-written caller looks like this:

```yaml
  pick:
    uses: hashorva/cd-kit/.github/workflows/pick-runner.yml@v0
    with:
      self-hosted-labels: ${{ vars.CD_RUNS_ON }}
      app-client-id: ${{ vars.CD_APP_CLIENT_ID }}
    secrets:
      APP_PRIVATE_KEY: ${{ secrets.CD_APP_PRIVATE_KEY }}
  deploy:
    needs: [ci, pick]
    uses: hashorva/cd-kit/.github/workflows/deploy-cloudflare.yml@v0
    with:
      runs-on: ${{ needs.pick.outputs.runs-on }}
```

| Input | Default | |
| --- | --- | --- |
| `self-hosted-labels` | `'["self-hosted"]'` | runs the picker itself and is the fallback |
| `hosted-labels` | `'"ubuntu-latest"'` | used while minutes remain |
| `threshold` | `200` | hosted while more than this many included minutes remain |
| `app-client-id` | `""` | Client ID of the organization's GitHub App; empty means `BILLING_READ_TOKEN` |
| `included-minutes` | `0` | monthly included minutes; 0 infers them from the plan (free 2000, pro/team 3000, enterprise 50000) |

Credentials, one of:

- **Organization:** a GitHub App installed on the organization with organization **Administration: Read-only**, its Client ID in `app-client-id` and its private key in secret `APP_PRIVATE_KEY` (both repository-level, so they move with the repository). It never expires and is tied to no person.
- **Personal account:** secret `BILLING_READ_TOKEN`, a fine-grained personal access token with Plan: read, which you create. An App cannot read a personal account's billing.

The picker runs on `self-hosted-labels`, never on a hosted runner (hosted jobs round up to a minute, and with a $0 budget a hosted picker cannot start). It falls back to self-hosted when no credential is set, an API call fails or usage is unclear, and never outputs self-hosted labels for a public repo. Billing data lags by minutes to hours and is read per calendar month, so keep the threshold generous. Also set the Actions budget to $0 with stop-usage on (owner setting), so hosted minutes can never be billed. Keep `gate` and other required checks on a static runner that cannot disappear, such as your self-hosted labels.

## Testing

`self-test.yml` runs on every pull request and push to `main`: shellcheck, actionlint, the `tests/*.sh` suites, a scratch install, and an end-to-end run on GitHub. The end-to-end jobs call `ci.yml` and `deploy-cloudflare.yml` the way `templates/cd.yml` calls them, against `tests/fixtures/app` (two `test-scripts` included), on the `cd-kit-self-test` environment (fake values: secrets `CLOUDFLARE_API_TOKEN`, `CD_DEPLOY_SECRETS`, variable `SELF_TEST_ENV_VAR`; repository variable `CD_SELF_TEST_VAR`). The sample project's scripts fail unless each input a real project needs arrives: repository and environment variables, the named secrets, `GH_TOKEN`, git access. `build-only` is called with checks that fail if they run, `already-checked.yml` reads the record of an earlier run, and `ai-fixer.yml` is asked about a closed pull request, which it must leave alone. No test here starts a real AI. A change in how GitHub passes them fails here, not in a repository's first deploy. Pull requests from forks skip the end-to-end jobs (they get no environment secrets).

`gate` passes only when every other job of the self-test passed. A skipped job fails it, so a fork's pull request is tested by pushing its branch to this repository. `main` requires `gate` and `readme-flowcharts`, and `vX.Y.Z` tags never move, through the two rulesets in `.github/rulesets/`. Create them once, as an administrator:

```sh
gh api -X POST repos/hashorva/cd-kit/rulesets --input .github/rulesets/main.json
gh api -X POST repos/hashorva/cd-kit/rulesets --input .github/rulesets/releases.json
```

**Caller contract.** <a id="caller-contract"></a>Every repository runs the newest `vX`, but its caller files change only when it merges its update pull request, so a release has to work with the files every earlier release installed. GitHub refuses to start a workflow at all when its caller passes an input or a secret the called workflow does not have, leaves out a required one, or grants fewer permissions than a called job asks for: no CI, no `gate`, no deploy, in every repository at once. `scripts/caller-contract.py` finds these, and outputs that are read but gone. `tests/caller-contract.sh` runs it on the `templates/` of every release of the current major version, so a change that breaks an installed caller fails here.

## Releasing

First merge a pull request that moves the entries under `## Unreleased` in `CHANGELOG.md` to a `## vX.Y.Z (date)` heading. Then either push a `vX.Y.Z` tag, or run the `release` workflow from `main` (Actions → release → Run workflow) with the version; the latter tags the current `main` commit. The workflow refuses a version without its CHANGELOG section (or with entries still under Unreleased), and a commit whose self-test did not pass on `main` (it waits for one that is still running). It then works in this order:

1. Tags the commit `vX.Y.Z` and moves the `vX-next` tag to it.
2. **Trial.** Deploys the trial repository with it, then with its caller files if they changed, and waits.
3. Moves the `vX` tag, so callers on `@vX` pick it up, and publishes a GitHub release with the changelog section as its notes.
4. Notifies the repositories that run `cd-kit-update.yml` (see Updates).

### Trial repository

The self-test deploys a sample project with fake Cloudflare values. So that a release's first real deploy is not every repository's at once, one repository pins cd-kit at `@vX-next` and gets each release first (`scripts/trial.mjs`), in the two states that every other repository goes through:

1. **Its caller files as they are.** The `release` workflow starts that repository's `cd.yml` on its default branch, which deploys the code that is already live, now with the new cd-kit.
2. **The release's caller files.** It then starts that repository's `cd-kit-update.yml`. If the release changes a caller file, the update pull request has to pass `gate`, merge itself and deploy. If it changes none, the trial ends here.

A deploy counts only when its run succeeded, when every cd-kit workflow it called was this release's commit, and when a version was really deployed. A run that was held or stood aside proves nothing, so it fails the trial. So does an update pull request that waits for a person. The trial waits up to 40 minutes for each run and for the merge, so a busy runner can fail it too.

Pick a repository with a [dark deploy](#dark-deploy): a version that fails its smoke test then never gets traffic, on a trial too. Set it up once, after the first release that moved `vX-next` (before that the tag does not exist):

1. In that repository, in a pull request, move the pin. It sets no variables, and later updates keep the pin:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/hashorva/cd-kit/v0-next/install.sh | bash -s -- --update --ref v0-next
   ```

   If Dependabot updates GitHub Actions there, keep it away from cd-kit in the same pull request. It reads `v0-next` as older than any version and would pin an old one, and then a trial fails because it did not use the new release. In `.github/dependabot.yml`, under `package-ecosystem: github-actions`:

   ```yaml
   ignore:
     - dependency-name: "hashorva/cd-kit/*"
   ```
2. Install cd-kit's notify App on it, and give it the App of its own update workflow (see Updates).
3. Let its update pull requests merge themselves: allow auto-merge in its settings, and set the variable. `doctor.mjs` checks both.

   ```sh
   gh variable set CD_UPDATE_AUTO_MERGE -R <owner>/<repo> --body true
   ```
4. Once the pull request of step 1 is merged, name it in cd-kit's repository secret `TRIAL_REPOSITORY`. A secret, not a variable, because cd-kit's logs are public:

   ```sh
   gh secret set TRIAL_REPOSITORY -R hashorva/cd-kit --body <owner>/<repo>
   ```

Without the secret, a release warns and goes to every repository at once.

**When the trial fails**, `vX` stays where it is, `vX-next` goes back to it, and nothing is published. The trial run in that repository says what failed. If the cause was outside cd-kit, such as an outage, choose "Re-run failed jobs" on the release (refused once a newer version is tagged). Otherwise fix it on `main` and release the next patch: the tag of the failed version stays, without a GitHub release.

If the trial repository already got the new caller files, the release also starts its update workflow again, now at the earlier version. That puts the earlier files back through a second update pull request, or closes the first one if it never merged. Check that it did. It cannot when the new `cd-kit-update.yml` is itself what is broken: then revert the update pull request by hand.

A new major version needs the trial repository pinned to its own `@vX-next` first.

### Undoing a release

1. **Stop the harm first.** In a repository that must not deploy now, set `CD_DEPLOY_ENABLED=false`. Its CI and `gate` keep running.
2. **Roll back.** Run the `rollback` workflow from `main` (Actions → rollback → Run workflow) with the version to go back to. It moves `vX` and `vX-next`, and every repository runs that version from its next workflow run. It refuses when the caller files of a newer release would not work with that version (see [Caller contract](#caller-contract)), because every repository that merged the newer update pull request would stop at once. That is the case for most releases that add an input.
3. **Refused? Release a patch.** Undo the change on `main`, keep the inputs it added, and release `vX.Y.Z+1`.
4. **Only one repository is affected?** Pin it to the version that worked, in a pull request. Use that version's own installer, so its caller files match it (a newer `install.sh` would write newer files with an old pin). Go back with `--ref vX --force` once the fix is released.

   ```sh
   curl -fsSL https://raw.githubusercontent.com/hashorva/cd-kit/vX.Y.Z/install.sh | bash -s -- --ref vX.Y.Z --force
   ```

## Development

```sh
shellcheck install.sh tests/*.sh
actionlint
bash tests/install.sh
bash tests/notify-failure.sh
bash tests/keep-prs-current.sh
bash tests/dependabot-auto-merge.sh
bash tests/ai-review.sh
bash tests/ai-fixer.sh
bash tests/scorecard.sh
bash tests/caller-contract.sh
bash tests/release.sh
bash tests/doctor.sh
bash tests/update.sh
bash tests/templates-format.sh
```

The `self-test` workflow runs the same checks, then installs into a scratch repo and lints the generated workflow. The `flowchart-check` workflow fails a pull request that changes `.github/workflows/` or `templates/` without changing this README; the `no-flowchart-change` label skips it for changes that do not alter behaviour. cd-kit's own workflows stay on GitHub-hosted runners.

## Sources

Feature flags: [Cloudflare Flagship](https://developers.cloudflare.com/flagship/), its [Workers binding](https://developers.cloudflare.com/flagship/binding/) and [percentage rollouts](https://developers.cloudflare.com/flagship/targeting/percentage-rollouts/).

Continuous deployment: Valentina Servile, *Continuous Deployment* (O'Reilly, 2024). [`docs/gap-map.md`](docs/gap-map.md) checks cd-kit against it stage by stage, with the next piece for each gap.

GitHub Actions:

- [Reusing workflows](https://docs.github.com/en/actions/sharing-automations/reusing-workflows): `workflow_call` inputs, secrets and outputs, and calling a workflow pinned to a tag.
- [Workflow syntax](https://docs.github.com/en/actions/writing-workflows/workflow-syntax-for-github-actions): `runs-on`, `needs`, `if`, `permissions`, `defaults.run`.
- [Expressions](https://docs.github.com/en/actions/writing-workflows/choosing-what-your-workflow-does/evaluate-expressions-in-workflows-and-actions): `fromJSON`, used to pass `runs-on` as a JSON string.
- [Concurrency](https://docs.github.com/en/actions/writing-workflows/choosing-what-your-workflow-does/control-the-concurrency-of-workflows-and-jobs): one deploy per environment, pull-request runs cancelled when superseded.
- [Deployment environments](https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-deployments/managing-environments-for-deployment): the `production` environment, its protection rules and secrets.
- [Storing and sharing data from a workflow](https://docs.github.com/en/actions/writing-workflows/choosing-what-your-workflow-does/storing-and-sharing-data-from-a-workflow): the `build` artifact passed from CI to deploy.
- [About self-hosted runners](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners/about-self-hosted-runners) and [security hardening](https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions): why self-hosted runners are refused for public repositories.
- [Action versioning](https://github.com/actions/toolkit/blob/main/docs/action-versioning.md): the `vX.Y.Z` release plus moving `vX` major tag convention.

Actions used: [actions/checkout](https://github.com/actions/checkout), [actions/setup-node](https://github.com/actions/setup-node), [actions/github-script](https://github.com/actions/github-script), [oven-sh/setup-bun](https://github.com/oven-sh/setup-bun), [actions/upload-artifact](https://github.com/actions/upload-artifact), [actions/download-artifact](https://github.com/actions/download-artifact), [cloudflare/wrangler-action](https://github.com/cloudflare/wrangler-action).

Cloudflare and tooling:

- [Cloudflare Workers: GitHub Actions](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/): API token and account ID secrets.
- [Wrangler commands](https://developers.cloudflare.com/workers/wrangler/commands/): `deploy`, `versions upload`, `--env`.
- [Gradual deployments and version overrides](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/), [version metadata](https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/), [GraphQL Analytics API](https://developers.cloudflare.com/analytics/graphql-api/): the dark deploy and its watch.
- [Contexts: `job.workflow_repository`, `job.workflow_sha`](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts): a reusable workflow checking out its own scripts.
- [EmDash core migrations](https://docs.emdashcms.com/deployment/core-migrations/): `emdash migrate` before the deploy, `--check` after, the target fingerprint. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/): the restore point.
- [Corepack](https://nodejs.org/api/corepack.html): pnpm and yarn versions from `packageManager`.
- [actionlint](https://github.com/rhysd/actionlint) and [ShellCheck](https://www.shellcheck.net/): the self-test linters.
- [Mermaid flowcharts on GitHub](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-diagrams): how the diagrams above render.

License: [PolyForm Shield 1.0.0](https://polyformproject.org/licenses/shield/1.0.0/).
