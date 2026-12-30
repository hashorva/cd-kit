# Changelog

## Unreleased

## v0.24.0 (2026-12-31)

- Added (experimental): `keep-prs-current.yml` says when two pull requests that are ready to merge conflict with each other, before either is merged, and which one to merge first. The installed `cd-keep-prs-current.yml` therefore also runs when a pull request becomes ready, ten to twenty seconds each time, and updates that one if it fell behind while it was a draft. A commit starts it only while the pull request has the label `needs-merge`, to take the label away.
- Changed: the installed `cd-keep-prs-current.yml` looks at every branch (`branch-prefixes: "*"`), not only at `cursor/`, `claude/` and `codex/`. It leaves alone what an update could harm: pull requests by Dependabot, from `cd-kit/update`, and from the production branch (new input `production-branch`). The input keeps its default for callers of their own.
- Changed: the comment on a conflict lists the files and gives one fixed instruction, and goes away with the label. A draft that conflicts is told too; before, drafts were skipped. Drafts are still never updated. This needs git 2.38 or newer on the runner; with an older one `keep-prs-current.yml` works as before.
- Changed: `keep-prs-current.yml` looks only at pull requests into the default branch. One that is stacked on another pull request is left alone.
- Fixed: the comment on a conflict no longer mentions an AI agent. The mention started a paid run on every conflict.
- Fixed: `keep-prs-current.yml` no longer labels a pull request `needs-merge` only because GitHub refused the update, for example when the pull request changed in the meantime.

## v0.23.0 (2026-12-29)

- Added (experimental): CI tests the feature that a pull request names in its `Flag:` line with its flag on. The same tests must fail with the flag off, so a test that is always green does not count, and a feature that is not behind its flag is found before the merge. It runs where `package.json` has a `test:flag` script, for that one flag only (README, `ci.yml`). `doctor.mjs` mentions a repository with feature flags and without the script, and the agents' guide says how to write one.
- Fixed: the README's list of what `doctor.mjs --fix` does was missing the ruleset for `flags / check`.

## v0.22.0 (2026-12-29)

- Added (experimental): with the feature flags on, `doctor.mjs` asks that the production branch requires `flags / check`, and `--fix` creates the ruleset. Until now a pull request could merge while that check was red. It also says when the check is required although the flags are off, because then nothing can merge.
- Added (experimental): the agents' guide has the exact commands for GitHub's own sub-issues and "blocked by" links.
- Fixed: the README and the installer say how to add an option to a repository that already has cd-kit: `--update` with that option, such as `--update --scorecard`. The option alone stops at the existing `cd.yml`.

## v0.21.0 (2026-12-29)

- Added (experimental): a weekly scorecard, `scorecard.yml`, installed with `install.sh --scorecard`. Every Monday it rewrites one pinned issue with the last four weeks: the four DORA metrics, deploys per commit, the time CI, the AI review and the wait for a runner take, pull requests merged without a green `gate`, what the AI fixer repaired and what a person got instead, the steps that failed most often, and the age of flags. Each week is also kept as JSON in a comment, because GitHub deletes workflow runs after 90 days. It needs no token.
- Added: `deploy-cloudflare.yml` has a step that runs only when a dark deploy took a version back from users. Until now, that looked the same on GitHub as a version that never got any.

## v0.20.3 (2026-12-29)

- Fixed (experimental): the first deploy of the features page says what is missing when `CLOUDFLARE_API_TOKEN` may not create a Worker, and the setup steps name it: the role Admin for Workers, for that one run. They also say to give each page a Cloudflare Access application of its own.
- Fixed (experimental): the visit to the features page after its deploy waits up to five minutes instead of two. A new address was not ready by then, and the run failed although the page worked.
- Fixed: a connection that fails is reported with its reason, such as a name that does not resolve or a certificate that has expired. The visit to the features page, and the other scripts, only said "fetch failed".
- Fixed: the setup of a trial repository says to keep Dependabot away from cd-kit's pins. It took `v0-next` for an old version, pinned a fixed one, and the next trial could not have passed.

## v0.20.2 (2026-12-27)

- Fixed (experimental): `withFeatures` waits at most one second for Flagship. Without an answer by then everybody gets the old behaviour, and the request asks no more. Before, an error of Flagship meant "off", but a page hung as long as Flagship did.

## v0.20.1 (2026-12-27)

- Fixed (experimental): the pull request check of the flags no longer reports the file that `wrangler types` writes. It runs nothing, and shows the calls of Flagship only as examples.
- Fixed (experimental): the features page counts the days of a feature from before cd-kit from its first merged pull request. It said 0 days.
- Fixed (experimental): the guide to the features page, and the page itself while it is closed, say how to let in a list of email addresses, and to do it before the page exists.
- Fixed: the AI review may take 80 steps instead of 30. A very large pull request needed 34, and its review ended without a result.

## v0.20.0 (2026-12-24)

- Changed (experimental): the features page now has the buttons. A person turns a feature on for their own browser, says "It works" or "It is broken", releases it to 5, 10, 25 or 50% of users or to everyone, and turns it off again, all in one place. Each button is one change of the flag through Cloudflare's API, and the page says when it has reached every visitor. A release waits for "It works" on the version that is live, asks once more, and keeps who decided.
- Changed (experimental): the `/flag` comments, the `flag:` labels and the reminders on issues are gone, and no workflow changes a flag any more. `cd-flags.yml` asks for read permissions only and no longer starts on a comment.
- Changed (experimental): one token instead of two. The features page works with `CD_FLAGS_TOKEN`, which needs Flagship App Read and Edit for the one app, and Account Analytics Read for its numbers. The secret `CD_FLAGS_READ_TOKEN` and the input `testers` are accepted and no longer used.
- Changed (experimental): `withFeatures` of `cd-kit/features.ts` needs no public key. "Turn on for me" is a random ID in a cookie, which the flag itself lists, so the application decides nothing about testers. It takes the Flagship binding or any OpenFeature client.
- Changed (experimental): a flag is created by the first click on the features page, not by a deploy. Until then the application gets "off".

## v0.19.0 (2026-12-24)

- Added (experimental): the features page (`CD_FLAGS_PANEL`, input `panel`). A small Worker behind Cloudflare Access lists the features behind a flag, and a person turns one on for their own browser and tries it on the production site. Who has a feature is asked from Flagship each time the page is opened, with a token that can only read (`CD_FLAGS_READ_TOKEN`); the page says when, has a button to ask again, and shows no older state when Flagship doesn't answer. Each feature also shows its labels, milestone, epic, pull requests, history, what it waits for, and how often its new version was shown (the last needs Account Analytics Read on the page's token). There are filters, a timeline and a map.
- Added (experimental): `install.sh --flags` also writes `cd-kit/features.ts`, the code with which every Worker reads a flag and the choice made on the features page, and `.agents/skills/cd-kit-flags/SKILL.md`, a short guide for AI agents, with a link in `.claude/skills` where the repository uses Claude Code. Update pull requests keep both current, so they no longer change only `.github/workflows`.
- Added (experimental): a page that depends on a flag is never cached, for testers and users alike. `withFeatures` of `cd-kit/features.ts` is the only way to ask for a flag and sets the headers, and the check of a pull request fails for code that asks Flagship itself.
- Added (experimental): cd-kit checks that a hidden feature is hidden. After each deploy and once a day it visits the site signed out, asks for each feature under about 45 spellings of its address, its files, the sitemap and the feeds, and looks for the piece of the page that `flags.json` names (`shows`, now required). If a stranger gets it, the run fails, and the feature's issue and the features page name the addresses. On the features page, a feature is also asked for as a stranger and as a tester, side by side.
- Added (experimental): the features page shows what is planned. An open issue of GitHub's type Feature is on it before it has a flag, with its milestone, sub-issues and pull requests.
- Added (experimental): each run visits the features page, once there is one, and fails when it is down or open to everybody. The page says when its data from GitHub is older than a day and a half.
- Added (experimental): a change of a feature's issue (type, labels, milestone, people, title, state) or of a milestone starts `cd-flags.yml`, so that the features page shows it.
- Changed: `cd-notify.yml` also opens an issue when `cd-flags` fails, and `install.sh --flags` writes it. An installed list of workflows that is not the default stays as it is.
- Added: `doctor.mjs` says when the flag code or the guide is missing or differs, and when the features page has no token to read with.
- Changed (experimental): the application tells Flagship who is testing with `tester: true`, from the features page or from a mark on the account. The list in `CD_FLAGS_TESTERS` still works and is optional.
- Added (experimental): the feature flags follow the Flagship dashboard. A percentage changed there is noted on the issue and counts for the reminder to remove the flag. Every flag has its percentage from the start, at 0, so that a person can move it.
- Changed (experimental): a deploy never rewrites the rules of a flag that exists.
- Fixed (experimental): a flag that was switched off in the dashboard was reported as live.
- Added: `doctor.mjs` says when the last run of the feature flags failed.

## v0.18.0 (2026-12-23)

- Added (experimental): feature flags. `cd-flags.yml` (`install.sh --flags`, `CD_FLAGS=true`) keeps a new feature on for testers and off for users in Cloudflare Flagship, asks for a test on the feature's issue after each deploy, and releases it with a comment, without a deploy: `/flag ok`, `/flag broken`, `/flag release 10`, `/flag release all`, `/flag off`. Nothing is released before a person has tested it in production. A check on each pull request asks for its `Flag:` line. Reusable workflow: `flags.yml`.
- Added: `doctor.mjs` checks the settings of the feature flags.

## v0.17.0 (2026-12-23)

- Changed (experimental): the AI fixer has the repository's own tools. `lint`, `typecheck`, `test` and `build` run on the pull request and on each edit, in jobs that hold no secret; what fails goes back to the AI with its whole output, for at most three rounds, and only an edit that passes them all is pushed. Before, it saw only CI's log, and every attempt cost a full CI run. When the `format` script alone makes them pass, no AI starts.
- Changed (experimental): an edit that breaks cd-kit's rules for a fix goes back to the AI too, instead of ending the try. One round with Claude stops at $2 (it was $5 for a try).
- Fixed (experimental): an automatic and a manual start of the AI fixer on the same pull request wait for each other (`cd-fixer.yml`).

## v0.16.0 (2026-12-23)

- Added (experimental): the AI fixer, [`ai-fixer.yml`](README.md#ai-fixeryml-experimental) with the caller `cd-fixer.yml` (`install.sh --fixer`, repository variable `CD_FIXER=true`). When CI fails on a Dependabot pull request, an AI reads the log, corrects the code and pushes, at most three times; then the label `needs-human` hands it to a person. The AI has no write access, a fixed script refuses patches that touch workflows, deploy settings or migrations or that silence a check, and a person merges. Claude is the default; `CD_FIXER_COMMAND` and `CD_FIXER_SECRETS` put any other AI in its place. Off unless you install it.
- Added: `dependabot-auto-merge.yml` leaves pull requests labelled `ai-fix` to a person, and the AI review counts them as critical.
- Added: `doctor.mjs` reports an AI fixer without its workflow file or without an AI, and one that is installed but switched off.

## v0.15.0 (2026-12-22)

- Added: the environment secret `CD_MIGRATE_SECRETS`, a JSON object whose keys only the `migrate:ci` script gets, such as a database URL. The deploy script and the smoke test no longer have to share it, and adding a key does not mean entering the values of `CD_DEPLOY_SECRETS` again. `cd.yml` passes it on, so a repository gets it with its next cd-kit update. `CD_DEPLOY_SECRETS` works as before.

## v0.14.0 (2026-12-22)

- Added: the trial also covers a release's caller files. After the deploy of the live code, the release starts the trial repository's `cd-kit-update.yml`. If a caller file changed, its update pull request has to merge itself and deploy before `vX` moves. After a failed trial the release starts the update again, to put the earlier files back. The trial repository now needs `CD_UPDATE_AUTO_MERGE=true`. README, "Trial repository".
- Added: `doctor.mjs` reports a repository pinned at `vX-next` whose update pull requests wait for a person.
- Changed: when the cd-kit files are current, the update workflow closes an update pull request that is still open. Merging it would install another version's files.
- Fixed: the update workflow renders the files of its own version. It read `install.sh` and the templates at the `v0` tag, through a cache that can be five minutes old, so it could install the previous release's files right after a release. The input `ref` of `update.yml` still picks another version.

## v0.13.1 (2026-12-22)

- Fixed: with `CD_UPDATE_AUTO_MERGE=true` a cd-kit update pull request really merges itself. In v0.13.0 GitHub's client library refused the call because of a variable name, so the run only warned and a person had to merge.

## v0.13.0 (2026-12-22)

- Added: `doctor.mjs` checks repositories against the standard: the cd-kit files, the ruleset, the `production` environment, where each secret is, the runner labels, the App, and settings that contradict each other and would stop a deploy. It prints how to fix each finding. With `--fix` it makes the changes that only add or turn on something. What the login cannot read is reported as not checked. Runs on Node or Bun. README, "Check a repository".
- Added: with the repository variable `CD_UPDATE_AUTO_MERGE=true`, a cd-kit update pull request merges itself once `gate` passes. Off by default (experimental). It needs a ruleset that requires `gate`, and auto-merge allowed in the repository's settings; otherwise the run warns and a person merges, as before. README, "Updates".
- Fixed: a `CD_MIGRATE_COMMAND` after the deploy also gets `CLOUDFLARE_ACCOUNT_ID` from a repository variable, as the deploy itself already did.
- Changed: the standard names a rule that the install steps already had: only the production branch and `v*.*.*` tags can use the `production` environment.

## v0.12.0 (2026-12-22)

- Added: each release is tried on one repository before the others get it. The `release` workflow moves a new `v0-next` tag, deploys the trial repository, which pins `@v0-next`, and moves `v0` only when that run used exactly this release and really deployed. A failed trial leaves `v0` where it was. Set the trial repository in cd-kit's secret `TRIAL_REPOSITORY`; without it, a release works as before, with a warning.
- Added: a caller contract check. The self-test runs the caller files of every earlier release of the major version against the new workflows, and fails on an input, secret, output or permission they rely on that is gone. GitHub would refuse to start such a caller, in every repository at once, when `v0` moves.
- Added: a `rollback` workflow that moves `v0` (and `v0-next`) back to an earlier release. It refuses a version that the caller files of a newer release do not work with. The README's "Undoing a release" covers that case and the case of a single repository.
- Changed: the `release` workflow refuses a commit whose self-test did not pass on `main`, and waits for one that is still running.
- Added: cd-kit follows its own standard. Its self-test ends in one `gate` job, and `.github/rulesets/` holds the rules for its `main` and its release tags.

## v0.11.0 (2026-12-21)

- Changed: the deploy runs a `migrate:ci` script only when the repository variable `CD_MIGRATE` is `true`, so writing to a database is a switch each repository turns on, not something a script's name decides. A script without the variable, or `CD_MIGRATE=true` without a script, stops the deploy before anything changes; `false` deploys without migrating, with a warning. New `deploy-cloudflare.yml` input `migrate`, empty by default, which reads the variable. No repository using cd-kit had a `migrate:ci` script, so none changes; one that adds the script sets `CD_MIGRATE=true` with it.
- Added: an experimental migration-alone check. With the repository variable `CD_MIGRATIONS_PATHS` (a regular expression of the migration files), `ci.yml` fails a pull request that adds a migration and changes anything else but Markdown and the files in `CD_MIGRATIONS_ALLOW`, and one that changes, moves or deletes a migration already on the base branch. A migration then deploys on its own (*Continuous Deployment*, ch. 10), and the pull request's tests run the live code against the new schema. New `ci.yml` inputs `migrations-paths` and `migrations-allow`, empty by default: nothing changes for a repository without the variable.
- Added: the README charts the chain from issue to everyone against the book: for each of the gap map's ten stages, what the book asks, what cd-kit does today and what is missing, and where AI works in the chain, built or planned.
- Fixed: the README's Dependabot chart did not render, because a node was named `call`, a word mermaid reserves.

## v0.10.0 (2026-12-18)

- Added: `docs/gap-map.md` checks cd-kit against Valentina Servile's *Continuous Deployment*, stage by stage from the issue to learning, and lists the next piece for each gap. New pieces start as opt-in experiments and become defaults only once a repository has proved them.
- Added: an experimental AI review loop. With the repository variable `CD_REVIEW=true` (`install.sh --ai-review`), `cd.yml` reviews each pull request to the production branch once CI passes, with the new reusable `ai-review.yml`, and `gate` requires the review: the ruleset stays the same. A blocking review sends the pull request back to draft with its findings in a comment; the author fixes them and pushes, and the next round reads the previous review first. A passing review marks the pull request ready. After `CD_REVIEW_MAX_ROUNDS` (5) blocking reviews in a row the pull request is labelled `needs-human` and reviews stop. With the repository's App and `CD_REVIEW_AUTO_MERGE=true`, a pass turns auto-merge on for a pull request that is not critical; a critical one (risky paths, a large diff or the `risky` label) has auto-merge turned off and a person merges it. The same change on a new commit keeps its verdict. Dependabot and cd-kit's update pull requests are not reviewed while every commit is theirs. The repository's own reviewer rules are read from the base commit, and the reviewer can only read and comment. Nothing changes for a repository without `CD_REVIEW=true`.

## v0.9.0 (2026-12-16)

- Added: a `migrate:ci` script in `package.json` runs the repository's database migrations inside the deploy, before any new code gets traffic, with the deploy's variables and `CD_DEPLOY_SECRETS` (no GitHub token) and `DEPLOY_REF_TYPE`. A failure stops the deploy with the old code live. Nothing changes for a repository without the script, and the caller files stay as they are.

## v0.8.1 (2026-12-10)

- Fixed: `already-checked.yml` trusts only the pull request whose merge made the commit, and only if every run of its last commit succeeded. In v0.8.0 someone who can push a branch could change `cd.yml` there and record other files as checked, so `main` skipped its checks for them; `gate` still had to pass before the merge. `cd.yml` now grants the job `pull-requests: read`; a `cd.yml` from v0.8.0 keeps working and runs every check until it is updated.

## v0.8.0 (2026-12-10)

- Added: `main` no longer repeats checks a pull request already passed. When a successful pull request run of the same repository checked exactly the same files with the same repository variables, `cd.yml` only installs and builds on the production branch, then deploys as before. Anything else runs every check, and so does "Re-run all jobs". New: `already-checked.yml`, and the `ci.yml` input `build-only`. The update pull request brings it; an older `cd.yml` keeps running every check.
- Changed: the runner picker starts after that question instead of at once, so CI gets its runner sooner.

## v0.7.3 (2026-12-10)

- Fixed: the dark deploy's smoke asks again, for up to a minute, while a Cloudflare server still answers with the old version. It gave up after three tries in ten seconds and failed a good deploy, with the old version still live.

## v0.7.2 (2026-12-10)

- Fixed: the dark deploy tries again, for up to half a minute, when Cloudflare does not know the version it just uploaded (`code: 100146`). The deploy failed at "could not put the candidate at 0%", with the old version still live.

## v0.7.1 (2026-12-10)

- Fixed: `install.sh --update` (and so the automatic update) keeps the `workflows` list of `cd-notify.yml`. It was reset to `cd`, so failures of a repository's other workflows stopped opening issues.

## v0.7.0 (2026-12-10)

- Added: the dark deploy handles several Workers in one repository. `CD_SMOKE_URL` can list one `<wrangler config>=<url>` per Worker; they deploy in that order, and a failure stops the ones after it. One plain origin works as before.
- Added: `smoke:deploy` gets the keys of `CD_DEPLOY_SECRETS` as environment variables (a test account's password, for example). Wrangler does not.
- Added: `ci.yml` input `test-scripts` (repository variable `CD_TEST_SCRIPTS`): slow suites such as browser and database tests, each in its own job in parallel with lint, typecheck, test and build. `gate` waits for them.
- Added: repository variable `CD_NODE_VERSION_FILE` (for example `.nvmrc`), passed to every job that installs. Unset keeps Node 24.

## v0.6.0 (2026-12-10)

- Fixed: the dark deploy never applied trigger changes (routes, custom domains, `workers.dev`, crons, queue consumers), because Worker versions do not carry them. It now runs `wrangler triggers deploy` once the new version stays live; a superseded or rolled-back run, or one that fails before the promotion, leaves triggers alone. A token without the permission (Queues Edit for queues, Workers Routes Edit for routes and custom domains) gets a warning and the deploy stays green; any other trigger error fails the run.
- Changed: the README and the installer's next steps tell every repository, not only public ones, to limit the `production` environment to the production branch and `v*.*.*` tags. Without that rule a workflow on any branch can read the deploy token.

## v0.5.7 (2026-12-10)

- Added: dark deploy, the standard deploy for a Worker with a public URL. With the repository variable `CD_SMOKE_URL` set (installer: `--smoke-url`), the deploy uploads the new version with no traffic, smokes it through the real hostname with a version override (every `CD_SMOKE_PATHS` path in parallel, then an optional `smoke:deploy` script), promotes it unless the branch moved on, and watches the 5xx share (`CLOUDFLARE_ZONE_ID`), rolling back past the thresholds. A site too quiet to judge skips the watch at once. Merged from copies proven in two repositories, which can drop theirs. The Worker sends `X-Worker-Version` from a `version_metadata` binding.

## v0.5.6 (2026-12-09)

- Added: EmDash sites get EmDash's deployment-managed migrations in the deploy, as EmDash documents them: a D1 Time Travel restore point (printed), `emdash migrate` before the new code gets traffic, `emdash migrate --check` after. On when `emdash` is a dependency and the repository variables `D1_DATABASE_ID` and `EMDASH_TARGET_FINGERPRINT` are set; otherwise the deploy warns and nothing changes. The installer detects EmDash: it adds `.emdash` (the build's migration manifest) to `CD_BUILD_OUTPUT` and sets `D1_DATABASE_ID` from the wrangler config.

## v0.5.5 (2026-12-09)

- Added: the installer sets `CD_BUILD_OUTPUT` itself. `@astrojs/cloudflare` in `package.json` gives `dist .wrangler/deploy`, so a new Astro-on-Cloudflare repository ships CI's build from its first deploy. Other projects set none (the deploy builds), or pass `--build-output <paths>`.

## v0.5.4 (2026-12-09)

- Added: the deploy ships what CI built and checked, without building again, when the repository variable `CD_BUILD_OUTPUT` lists the paths the deploy reads (for Astro on Cloudflare `dist .wrangler/deploy`). `build-artifact-path` now takes several paths, hidden folders included, packed with `tar` (upload-artifact dropped dot-folders and stripped the common parent). Unset keeps the build in the deploy.

## v0.5.3 (2026-12-09)

- Fixed: a `deploy:ci` script could not reach its own private repository: the checkout keeps no credentials. During that step only, it now gets `GH_TOKEN` (read-only) and git uses it for the repository, so `git fetch origin main` works; install and build still never see a token.
- Added: end-to-end self-test. `self-test.yml` runs `ci.yml` and `deploy-cloudflare.yml` on GitHub, called as `templates/cd.yml` calls them, against `tests/fixtures/app` on the `cd-kit-self-test` environment, and fails unless every input (variables, named secrets, `CD_DEPLOY_SECRETS`, `GH_TOKEN`, git access) arrives.

## v0.5.2 (2026-12-09)

- Fixed: `cd.yml` passed no secrets to `deploy-cloudflare.yml` and `post-deploy.yml`, and a reusable workflow called without a `secrets:` block gets none, not even its environment's. The `deploy`, `release` and `migrate` jobs now name `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (and `CD_DEPLOY_SECRETS` for deploys); GitHub fills them from the `production` environment. Re-install (`cd-kit update` does it) to get the fix.

## v0.5.1 (2026-12-09)

- Fixed: the `deploy:ci` script got no environment secrets (inside a reusable workflow GitHub resolves an environment secret only when the workflow names it). It now gets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and the keys of the environment secret `CD_DEPLOY_SECRETS`, a JSON object for the script's other secrets; each value is masked.

## v0.5.0 (2026-12-09)

- Added: repository and organization variables (never secrets) are environment variables for lint, typecheck, test and build in `ci.yml` and for the build in `deploy-cloudflare.yml`, so values a build bakes in (e.g. `PUBLIC_*`) need no extra wiring. Names GitHub reserves are skipped.
- Added: `deploy-cloudflare.yml` runs the repository's `deploy:ci` script instead of wrangler when `package.json` has one, with the environment's secrets and the repository variables as environment variables (plus `DEPLOY_REF`, `DEPLOY_SHA`). A repository with its own deploy steps keeps them in its scripts and uses the standard workflow.
- Added: `keep-prs-current.yml` signs in with a GitHub App (`app-client-id`, secret `APP_PRIVATE_KEY`) and takes `runs-on`; the `token` PAT becomes optional. `install.sh --keep-prs-current` writes the standard caller `cd-keep-prs-current.yml`, which `--update` keeps current.

## v0.4.1 (2026-12-09)

- Changed: the release notifies downstream repositories by starting their `cd-kit-update.yml` (`workflow_dispatch`) instead of sending a `cd-kit-release` event, so the notify App needs only Actions: Read and write, not Contents write. `cd-kit-update.yml` no longer listens for `repository_dispatch`.

## v0.4.0 (2026-12-09)

- Added: automatic updates downstream. `install.sh` also writes `cd-kit-update.yml`, which re-renders the cd-kit files (`install.sh --update`: same ref, branch and optional files, no variables) and opens one pull request, using the repository's GitHub App (`CD_APP_CLIENT_ID`, `CD_APP_PRIVATE_KEY`; Contents, Pull requests and Workflows write). It runs on a `cd-kit-release` event, which the `release` workflow sends to every repository its notification App can reach (`DOWNSTREAM_APP_CLIENT_ID`, `DOWNSTREAM_APP_PRIVATE_KEY`; names masked in the public log), and daily as a fallback. Install once with `--force` to get the file.
- Added: `cd.yml` deploys on the owner's included GitHub-hosted minutes first, then on `CD_RUNS_ON`: a `pick` job (`pick-runner.yml`) runs in parallel with CI in private repositories with `CD_RUNS_ON`, and `deploy` and `release` run where it says. Credentials: variable `CD_APP_CLIENT_ID` and secret `CD_APP_PRIVATE_KEY` (an organization's GitHub App), or secret `BILLING_READ_TOKEN` (personal account); without either the deploy stays on `CD_RUNS_ON`. `install.sh --app-client-id ... --app-key-file ...` sets both, never printing the key. Re-run with `--force` to update an installed `cd.yml`.
- Changed: caller templates are the same in every repository. Runner labels come from the repository variable `CD_RUNS_ON` and the working directory from `CD_WORKING_DIRECTORY`; public repositories always run on GitHub-hosted runners. `install.sh` sets those variables with `gh` instead of writing them into the files (`--runs-on`, `--runner`, `--working-directory` keep working), and prints the `gh variable set` command when it cannot. Files installed before keep working; re-run with `--force` to switch.

## v0.3.0 (2026-12-09)

- Added: `pick-runner.yml` signs in with an organization's GitHub App (`app-client-id` input, `APP_PRIVATE_KEY` secret, organization Administration read) instead of a personal access token; `BILLING_READ_TOKEN` still works for personal accounts. The README example runs the picker in parallel with the checks and feeds only the deploy.
- Fixed: Dependabot auto-merge retries succeed when the pull request is `UNSTABLE` only because an earlier auto-merge run failed on the same commit: after `enablePullRequestAutoMerge` returns unstable status, the workflow merges directly with a merge commit when every required check is green (#30).
- Changed: Dependabot auto-merge direct-merge fallback passes the head commit `sha` read alongside required-check verification to `pulls.merge`, and fails without retry when GitHub responds HTTP 409 (`Head branch was modified`) (#30).

## v0.2.1 (2026-12-09)

- Fixed: Dependabot auto-merge `auto-merge` job grants `contents: write` and `pull-requests: write` in the reusable workflow and caller template so `enablePullRequestAutoMerge` succeeds (#27).
- Fixed: `templates/dependabot-auto-merge.yml` metadata job grants `pull-requests: read` so `dependabot/fetch-metadata` can list pull request commits.
- Fixed: `catch-up.yml` and `templates/cd-catch-up-event.yml` install Node 24 via `actions/setup-node` before running `scripts/catch-up.mjs`, so self-hosted runners without Node on `PATH` work (#23).

## v0.2.0 (2026-12-09)

- Added: `dependabot-auto-merge.yml`, a reusable workflow that enables merge-commit auto-merge for Dependabot pull requests when an inline bash policy allows (patch/minor updates and configurable semver-major groups). Uses `GITHUB_TOKEN` (`pull-requests: write`) only; template `templates/dependabot-auto-merge.yml` shares one `__RUNS_ON__` for metadata and reusable jobs. Inputs: `runs-on`, `major-ok-groups`, `base-branch`, plus pull-request metadata from the caller. Documents the `GITHUB_TOKEN` push gap and points to `templates/cd-catch-up-event.yml` / `templates/cd-catch-up.yml`.
- Added: table-driven tests for the inline policy (`tests/dependabot-auto-merge.sh` extracts the Policy gate script from the reusable workflow).
- Changed: `notify-failure.yml` opens clearer failure alerts: cause titles on the default branch, one issue per PR branch otherwise, assignee input, fork guard, branch-scoped close-on-green, stale close when a PR merges/closes or the branch is gone, and Jobs API for the failing step. Needs `actions: read`; new inputs `run-id`, `head-repository`, `event`, `default-branch`, `assignee` (all additive).
- Added: `catch-up.yml` input `workflows` (list of workflow files to dispatch; existing `workflow` input unchanged). Any existing run on the branch tip suppresses dispatch for that file, including failures.
- Added: `templates/cd-catch-up-event.yml`, event-driven catch-up after Dependabot PR CI (`workflow_run`), with the same dedupe as the hourly template.
- Added: `scripts/catch-up.mjs` and self-test coverage for multi-workflow dispatch.
- Changed: `install.sh --catch-up` hourly template documents `workflows` and the event-driven alternative.
- Docs: README catch-up flowchart and preconditions (`workflow_dispatch`, list `keep-prs-current.yml`).
- Added: `install.sh --runner auto`. It detects the repository's registered self-hosted runners with `gh` and installs their labels; public repositories and repositories with no runners get GitHub-hosted runners, and runners with different label sets stop the install. The default stays `github`.
- Added: `keep-prs-current.yml`, a reusable workflow that merges the base branch into open agent PRs (update-branch API) and labels conflicts `needs-merge`. Input `branch-prefixes` (default `cursor/,claude/,codex/`); required secret `token` (fine-grained PAT: Contents, Pull requests, Workflows, Issues read and write, Metadata read). Opt-in; no installer flag.
- Added: `notify-failure.yml`, a reusable failure notifier. It opens one `ci-red` issue per (repository, workflow) failure streak, comments on repeat failures and closes the issue when the workflow next succeeds. `issues: write` only; all inputs have defaults.
- Added: `install.sh --notify` (writes `cd-notify.yml`, a `workflow_run` caller for the `cd` workflow; edit its `workflows` list to track others). Off by default.
- Changed: `install.sh --runner` takes `github` (default) or `self-hosted`, which installs `runs-on: ["self-hosted"]`. The `mini` preset is removed; pass specific labels with `--runs-on '<json>'`. Workflows already installed are not affected.
- Changed: `pick-runner.yml` input `self-hosted-labels` defaults to `'["self-hosted"]'` (was a machine-specific label set). Callers that relied on the old default should pass their labels.
- Docs: README and input descriptions no longer reference a specific project or machine.
- Added: `gate` job in the caller template. It always runs and fails unless CI succeeded; require it in rulesets instead of `ci`.
- Added: deploys also run on `vX.Y.Z` tags (an older tag is a rollback); the new `release` job in the template uses `deploy-cloudflare.yml` with no stand-aside.
- Added: hold deploys with the repository variable `CD_DEPLOY_ENABLED=false`; unset still deploys.
- Added: `deploy-cloudflare.yml` input `production-branch` and output `deployed`. A run that is no longer the tip of the branch stands aside before installing.
- Added: `post-deploy.yml`, an optional command run after a successful deploy, in the same environment and its own queue; the template passes `vars.CD_MIGRATE_COMMAND`.
- Added: `catch-up.yml` and `install.sh --catch-up` (writes `cd-catch-up.yml`): dispatches `cd` when the branch tip has no run, for merges made with `GITHUB_TOKEN`.
- Added: `pick-runner.yml`, an opt-in picker that uses included hosted minutes first and falls back to self-hosted. Not used by the template or cd-kit's own CI. Uses `actions/github-script` v9.0.0.
- Changed: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are optional workflow secrets and are read from the job's environment; the template no longer passes them. Callers that pass repository secrets keep working.
- Changed: every template job, including `gate`, takes the installed `runs-on`.
- Changed: `self-test.yml` uses actionlint 1.7.12 (was 1.7.7).
- Docs: README flowcharts updated; `AGENTS.md` and the `flowchart-check` workflow require README changes with workflow changes.
- Changed: the default `node-version` input of `ci.yml` and `deploy-cloudflare.yml` is now `24` (was `22`). Callers can keep Node 22 by passing `node-version: "22"`. `node-version-file` still takes precedence when set.
- Changed: `actions/setup-node` v4 to v7, which runs on the Node 24 action runtime (#4).
- Changed: actions moved off the Node 20 runtime to Node 24 versions: `actions/checkout` v4 to v7.0.1, `actions/upload-artifact` v4 to v7.0.2, `actions/download-artifact` v4 to v8.0.2, `cloudflare/wrangler-action` v3 to v4.1.3 (`actions/setup-node` was already v7).
- Changed: `wrangler-action` v4 installs Wrangler v4 when `wrangler-version` is empty and the project has no Wrangler installed of its own. Projects that depend on `wrangler` are unaffected; set `wrangler-version` to pin another version.
- Changed: every `uses:` in all four workflows is pinned to a full commit SHA with a version comment (`oven-sh/setup-bun` v2.2.0 too). `self-test.yml` and `release.yml` stay on `ubuntu-latest`.
- Docs: README flowchart (mermaid) (#3); inputs table shows the new Node default.

## v0.1.0

- Initial release (#2).