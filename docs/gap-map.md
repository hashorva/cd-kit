# Gap map: cd-kit against *Continuous Deployment*

This page checks cd-kit, stage by stage, against Valentina Servile's *Continuous Deployment* (O'Reilly, 2024). For each stage it gives what the book prescribes, what cd-kit does today, the gap, and the next piece to build. References name the book's chapter and section, so they hold in any edition. What the book says is paraphrased here; read the book for the argument.

The book assumes people write and review the code. In repositories that use cd-kit, AI agents write most of it. Where the book has nothing to say about that, the next piece is marked **our addition**.

Status: ✅ covered · 🟡 partly, or built and not proven yet · 🔴 missing · ⚠️ cd-kit contradicts the book. What is ready to use, and what is experimental, is in the [README](../README.md#from-issue-to-everyone-where-cd-kit-stands).

| # | Stage | Status | One-line gap |
|---|---|---|---|
| 1 | Issue and slicing | 🟡 | Agents have a guide for planning, experimentally; no story template, and no deployment plan before coding |
| 2 | Coding | 🟡 | The rules are prose in each repository; agents drift from prose |
| 3 | Pull request and CI | 🟡 | The live-code check on a new schema is only as strong as each repository's database test; a feature's tests with its flag on and off are experimental; no flake check |
| 4 | Review | 🟡 | Experimental review loop (`ai-review.yml` inside `cd.yml`, required by `gate`); it has run on real pull requests since 2026-12-18 |
| 5 | Merge | 🟡 | Auto-merge after a passing review is experimental, and so is keeping open pull requests current; no merge window, nobody on watch at night |
| 6 | Deploy | 🟡 | Code is covered. Migrations deploy alone only where the experimental migration-alone check is on, and run only with `CD_MIGRATE=true` |
| 7 | Test in production | 🟡 | A person tests behind a flag, and cd-kit checks that hidden features stay hidden, both experimentally; nothing asks the site on a schedule whether it works |
| 8 | Release | 🟡 | A person releases with a button on the features page, experimentally; nothing widens or stops it by itself |
| 9 | Cleanup | 🟡 | A reminder is experimental; a person or an agent still writes the removal |
| 10 | Learn | 🟡 | The weekly scorecard is experimental, and incidents do not become checks |

## How a piece becomes a default

cd-kit is a library that several repositories call through the moving `@v0` tag. Each release, with its caller files, is deployed on one trial repository first (README, [Trial repository](../README.md#trial-repository)), then reaches all the others at once. The book advises releasing libraries in sensible batches, because every version is an upgrade its consumers must absorb (ch. 5, "Libraries and Frameworks"). It also describes a team that kept its old pipeline running alongside the new one until the new one had proved stable (case study: Maze, "Overcoming Organizational Challenges"). So every new piece follows three steps:

1. **Experimental.** The piece is off unless a repository opts in, through a `CD_*` variable, a `package.json` script or a workflow input. The README marks it *Experimental*, and the changelog line says so.
2. **Proven.** The pull request that adds the piece states its proof up front: which repository runs it, for how long, and what counts as success (real catches, no false blocks).
3. **Default.** A separate change turns it on for everyone. If that changes what an existing caller deploys, or blocks something that used to pass, it is a major release and needs the maintainer's OK (AGENTS.md).

## 1. Issue and slicing 🟡

**The book**
- Slice work vertically: each story delivers something a user can see, across every layer it needs, in hours or days rather than weeks (ch. 6, "Horizontal Versus Vertical Slicing", "INVEST", "Small Slices").
- Each story is written so it is production-ready before the first commit (ch. 7, "A (More) Complete User Story Template"). Its fields:
  - summary
  - acceptance criteria as Given/When/Then
  - deployability: toggle, expand and contract, or other
  - testability, including how to test it by hand in production
  - observability
  - security
  - performance

  Every field is either filled in or explicitly marked not relevant.
- Plan the sequence of deployments before writing code: current state, target state, then the small steps between them (ch. 8, introduction; ch. 9, "Deployment 13").

**cd-kit today (experimental):** the guide for AI agents that `install.sh --flags` writes starts here: search first, one issue of GitHub's type Feature for each feature, its milestone, one sub-issue for each pull request, and "blocked by" for the order. The features page shows such an issue as planned before any code exists. Nothing checks that an agent did this, and the fields above are still each repository's own.

**Next piece (experimental):** an installer option that adds an issue form with these seven fields plus a "deployment plan" field. **Our addition:** the coding agent posts the plan as its first comment before opening a pull request, and the reviewer (stage 4) checks each pull request against that plan.

## 2. Coding 🟡

**The book**
- Add the toggle in the very first commit, off by default (ch. 8, "Implementing with a Feature Toggle").
- Evaluate it once, in the outermost layer where behaviour diverges (ch. 7, "Hiding with Feature Toggles").
- Without a toggle, change the provider before its consumer, because changes go live in the order they are written (ch. 3, "Adding New Features: When Order Matters").
- Refactor live code with expand and contract (ch. 3, "Hiding Work in Progress"; ch. 9).
- Tests ship in the same change as the code, test-first is the default, and every bug fix starts with a failing test (ch. 4, "Test Automation").

**cd-kit today:** each repository keeps its own agent instructions. Experimental: the pull request check of `flags.yml` asks every description which flag it works on, or why it needs none, and that the flag is in `flags.json` and read by the code. `install.sh --flags` also writes a guide for AI agents, from planning a feature on GitHub to removing its flag (`.agents/skills/cd-kit-flags`), and updates keep it current. **Our addition:** what cd-kit expects of an agent arrives with cd-kit, not by hand.

**Gap.** Agents reliably follow checks and drift from rules that are only written down. **Our addition:** turn each rule into a CI check (stage 3) rather than more prose, and record each rule that has no check yet.

## 3. Pull request and CI 🟡

**The book**
- Integrate into the main branch at least daily; branches live less than a day (ch. 4, "Frequent Integration").
- Keep the main branch green (ch. 1, "Continuous Integration").
- Automate all regression testing (ch. 4, "Test Automation").
- Test both states of every toggle (ch. 3, "Feature toggles"; ch. 7).
- Run static analysis early, but never as a step that stays red and gets ignored (ch. 4, "Automated Code Analysis"; case studies: OTTO, ClimatePartner).
- Every new version of a component must work with the current production version of every other component, the database included (ch. 3, "Refactoring: When Timing Matters"; ch. 9, "How Do We Get There?"; ch. 10, "Failure Mode: Simultaneous Change").

**cd-kit today:** `ci.yml` runs lint, build and the repository's test scripts, with `gate` as the required check. `already-checked.yml` skips checks the pull request already passed. `keep-prs-current.yml` keeps open pull requests up to date (experimental, stage 5).

**Gaps**
- A pull request's migrations are checked against the code that is serving, version N, only through the repository's own database test (see below), and only where migration alone is on.
- A new test can pass once in CI and then fail every few runs on `main`.
- The flag-ON paths are tested only in a repository that has a `test:flag` script (experimental, below).
- A bot's pull request that breaks CI has no author to fix it. It stays red, and the update waits for a person.

**Next pieces (experimental)**
- **Schema compatibility check (comes with migration alone).** The plan was a separate job that fetches the commit being replaced and runs its code against the pull request's migrated throwaway database. Once a pull request that adds a migration may change nothing else, its code *is* the code being replaced: GitHub's merge commit holds the base branch's code plus the migration. So every test in that pull request's CI already runs version N against the new schema, and a second job would repeat it. What decides the check's strength is the repository's database test: it has to start the application on the migrated database and exercise the paths that read and write it, not only a health check.
- **AI fixer (built, experimental). Our addition:** [`ai-fixer.yml`](../README.md#ai-fixeryml-experimental) gives a red Dependabot pull request an author. The repository's own `lint`, `typecheck`, `test` and `build` judge each edit of the AI and tell it what is still wrong, before anything is pushed; then CI and the AI review judge it, and after three tries a person takes over. When formatting alone is the fix, no AI starts. A fixed script, not the AI, decides what may be pushed, and a person merges. Which AI is a setting; Claude is the first. It is proven once a repository has merged real fixes unchanged, none of them hid a problem, and the cost of each is known.
- **A feature with its flag on, and off (built, experimental).** The book asks for both states, and says that this duplicates some tests (ch. 3, "Feature toggles"). [CI runs only the feature that the pull request names](../README.md#flag-tests). **Our addition:** the same tests must fail with the flag off. Agents write most tests, and one that is always green looks like proof. This way a test has to show that it notices the feature, and a feature that is not behind its flag is found before the merge.
- **Repeat new tests.** A workflow input runs new or changed test files several times in parallel.

## 4. Review 🟡

**The book**
- In a branch flow, the change is reviewed and approved, then merged, and merging means production (ch. 4, "Frequent Code Reviews").
- Separation of duties is met by approval before the commit (pairing) or before the merge, never after (ch. 5, "Regulated Industries").
- Only a person can judge whether code meets the requirements and the team's design agreements (ch. 4, "Frequent Code Reviews").
- Pull requests stay tiny and get reviewed quickly, and pairing is a continuous review (same section).
- Owner review can be tiered by risk, enforced only on sensitive paths (case study: TravelPerk).
- One exception: a team merges some changes unreviewed, but only behind a toggle that is off, and reviews them before the toggle goes on. Users never see unreviewed code (case study: AutoScout24, "Code review process").

**cd-kit today:** the experimental review loop, [`ai-review.yml`](../README.md#ai-reviewyml-experimental), which `cd.yml` runs after CI when `CD_REVIEW=true` (`install.sh --ai-review`). Before it, cd-kit had no review.

**Gap.** An advisory review does not stop a merge. It can finish minutes after the merge, and a review that crashes looks the same as one that passed. A review that only blocks is not enough either: its first version ran after a pull request was marked ready, and nothing handed its findings back to the agent that wrote the code.

**Piece (built, experimental):** the review loop. It is proven once a repository has run it for two weeks with every pull request reviewed before its merge, real findings, rounds that end in a pass without a person stepping in, and no false block that a person had to work around.

**Our addition**
- Two loops before a merge: CI, then an AI review, as the second set of eyes. `gate` requires both and fails closed: a missing, crashed or unfinished review counts as red.
- The review is a loop with the author. A block sends the pull request back to draft with its findings; the agent fixes them and pushes; the next round starts from the previous review. Only a pass marks the pull request ready. After five blocking rounds in a row, a person decides (`needs-human`).
- Critical pull requests also need a person. They are the ones on risky paths, over a size limit, or labelled risky.

The book's point that only a person can judge requirement fit stays true, which is why critical pull requests keep a human. Decisions already taken:
- the gate is required in our repositories;
- cd-kit update and Dependabot pull requests are skipped;
- an OAuth token or an API key is accepted;
- a critical pull request cannot auto-merge.

## 5. Merge 🟡

**The book**
- Once a change is on the main branch it goes to production with no manual step, and any other approver must be automated too (ch. 1, "Implementation").
- A human review fast enough for hourly deploys would be better done as automation (ch. 2, "Lead time for changes").
- Someone watches production after each change, and nobody changes production code alone outside core hours (ch. 5, "Cognitive Load").
- One case study turns toggles on only during business hours (case study: OTTO).
- Changes that overlap show at merge time, when the context is stale; branches that live less than a day keep that small (ch. 4, "Frequent Integration"). One team uses a merge queue, which tests a pull request together with what was merged since its last CI run (case study: Maze).

**cd-kit today:** `dependabot-auto-merge.yml`. Callers use GitHub auto-merge.

**Gap.** Agent pull requests wait for a person to click merge, and agents merge at any hour.

**Next pieces**
- **Auto-merge (built, experimental).** With `CD_REVIEW_AUTO_MERGE=true`, a passing review turns auto-merge on for a non-critical pull request, with the repository's App, so the merge deploys. This is part of the review loop.
- **Open pull requests stay current (built, experimental). Our addition:** after each merge, and when a pull request becomes ready, [`keep-prs-current.yml`](../README.md#keep-prs-currentyml-experimental) merges the main branch into the ready ones that git can merge alone, and flags only real conflicts. Before a merge it names two ready pull requests that conflict with each other, and which to merge first. It is git and no AI, because an agent should be paid only for a conflict that needs one. A merge queue does more, but GitHub offers it for private repositories only on Enterprise Cloud.
- **Our addition:** an on-call agent (stage 6) does the watching at night. An optional merge window (experimental) holds auto-merge outside core hours for repositories that want it.

## 6. Deploy 🟡

**The book**
- Every merge to the main branch ends in a production deploy, with no manual step (ch. 1, "Deploying Continuously", "Implementation").
- Commit to production takes under an hour, ideally 30 minutes (ch. 1, "Implementation"; ch. 5, "Cognitive Load").
- Deploys have zero downtime, with version N running alongside N−1 (ch. 4, "Zero-Downtime Deployments").
- Rolling back is one step (case studies: Maze, REA, ClimatePartner).
- Nobody edits the production database by hand; schema changes ship as migrations through the pipeline (ch. 8, "Implementing with a Feature Toggle").
- Infrastructure is code, and one-off manual changes are an antipattern (ch. 1, "DevOps").
- Each production change can be traced back to its request, author, reviewer, tests and tool versions (ch. 5, "Regulated Industries").
- **A database migration always deploys on its own.** Shipping a migration and the code that relies on it together is the failure mode the book calls *Simultaneous Change*. The same goes for an expand step deployed together with the code that switches to it (ch. 10, "Failure Mode: Simultaneous Change", "Failure Mode: Simple Expand and Contract").
- Safe renames take several separate deployments: double-write or double-read, with migrations only in steps 1, 3 and 5 (ch. 10, "Implementing with Double-Write").

**cd-kit today**
- Dark deploy: upload at 0%, smoke test, promote, and roll back automatically on failure.
- A post-deploy watch, and a notice when a run fails.
- `migrate:ci`, since v0.9.0, and only with `CD_MIGRATE=true` since v0.11.0.

**Gaps**
- **v0.9.0 contradicted chapter 10, unless migration alone is on.** `migrate:ci` runs inside the same deploy as the code, so a pull request that carries both a migration and the code that uses it is a Simultaneous Change. The experimental migration-alone check (`CD_MIGRATIONS_PATHS`) fails such a pull request.
- **When a deploy stands aside for a newer commit**, a migration commit and the code commit after it deploy together. With migration alone this is safe: the migration was checked against the code that was live, the code commit was checked against the new schema, and `migrate:ci` applies the migration before the new code gets traffic, so a rollback returns to code that works with it. The hole that remains is a check run on an older base: required checks are not strict, so a pull request can merge on a run from before the base branch moved. `keep-prs-current.yml` narrows it.
- No record connects a deploy to its issue, pull request, review and test run.

**Next pieces (experimental)**
- **Migration alone (built, experimental).** A CI check fails a pull request that adds a migration and also changes application code, and one that changes a migration already on the base branch.
- **Split the deploy (not needed while migration alone holds).** The idea was to apply new migrations, smoke-test the live version against the new schema, and only then upload new code. With migration alone, the pull request's CI has already run the live code against that schema, and the deploy already migrates before new code gets traffic.
- **Deploy summary.** The summary links the issue, the pull request, the review and the test run.

## 7. Test in production 🟡

**The book**
- Exploratory testing of flagged features in production is routine (ch. 11, "Why You Should Test in Production").
- Turning a feature on for manual testing must target one person or one request, and a product owner must be able to do it without a terminal (ch. 11, "Feature Toggle Activation Strategies").
- Test data needs a deliberate strategy that keeps it out of real reads and downstream systems (ch. 11, "Challenges").
- Smoke tests check production after each deploy and often run on a schedule as synthetic monitoring (case studies: OTTO, AutoScout24, TravelPerk).
- Alerts are a must-have, and should be few and meaningful (ch. 4, "Observability and Monitoring").

**cd-kit today:** smoke paths during the dark deploy (`CD_SMOKE_PATHS`), and a 5xx-rate watch after promotion. Experimental: `flags.yml` deploys a new feature hidden. After each deploy and once a day it asks the site as a stranger, under many spellings of the address, whether a hidden feature shows; if it does, the run fails and an issue opens. The features page, behind Cloudflare Access, shows who has each feature, asked from Flagship at that moment, with its pull requests, milestone, timeline and what it waits for. A person turns it on there for their own browser, tries it on the production site, and says there whether it works, without a terminal or an account of the site.

**Gaps**
- The smoke tests only reach code with flags off. That stays so on purpose: a person decides which hidden features to turn on and test. Features that must be tested together are linked as "blocked by" on GitHub, and the map of the features page shows it.
- Between deploys, only the pages of hidden features are checked, once a day, and only whether they stay hidden.
- A feature that a script draws in the browser, or that only an API returns, is not seen by that check.
- The watch sees only the share of 5xx responses.
- Nothing keeps the data of a test out of reports.
- The features page forgets a feature once its flag is removed, so nothing shows how releases went over a year.

**Next pieces (experimental)**
- Keep the history of removed flags, for the weekly numbers of stage 10.
- A scheduled smoke workflow.

## 8. Release 🟡

**The book**
- A deployment is not a release. A release is a flag change and needs no deploy (ch. 3, "A Deployment Is Not a Release"; ch. 12, "Using Feature Flags for Releases").
- A canary by percentage starts at a single-digit share and ramps up over a few hours, with the dashboards checked at each step (ch. 12, "Canary Releases").
- Code deployed behind a flag that is off is inventory, and inventory is waste (ch. 2, "Lean and Software Development"; ch. 6, "With Continuous Deployment").
- One flag state is shared by every service (ch. 12, "Coordinating Feature Flag Releases in Distributed Systems").
- Flag changes follow the four-eyes principle (case study: N26).

**cd-kit today (experimental):** `flags.yml`. The flags live in Cloudflare Flagship, one state that every Worker and the features page read directly, with no copy in between. A button on the page gives a feature to a fixed 10% of users, to everyone, or to nobody, without a deploy, and Cloudflare's dashboard can do the same. The page refuses a release until a person has said that the live version works, asks once more, and keeps who decided. **Our addition:** the same page shows the plan from GitHub next to the flags, and an agent has no way to release.

**Gaps**
- A person chooses each step and watches the dashboards.
- One person can test and release alone.

**Last piece (experimental):** steps by the clock with holds between them, and a stop on the post-deploy signals. It comes last, because a step proves something only with enough visitors to compare. **Our addition:** a release agent proposes the next step from the metrics, and a person approves it.

## 9. Cleanup 🟡

**The book**
- Remove a release toggle a week or two after it reaches everyone (ch. 8, "Deployment 5: Toggle cleanup").
- Toggles are not long-term configuration (same section).
- Finish every contract phase (ch. 9, "Outer Contract Phase").
- Forgotten flags and unfinished expand phases pile up as risk (ch. 3, "Hiding Work in Progress").

**cd-kit today (experimental):** the features page asks for the removal once a flag has been on for everyone for 14 days, prepares the issue for it, and counts what is finished but hidden. The pull request check of `flags.yml` fails when a flag's issue is closed while the flag is in the code, or when no code reads the flag.

**Next piece (our addition):** a cleanup agent opens the removal pull request.

## 10. Learn 🟡

**The book**
- The DORA metrics (ch. 2, "DORA Metrics"):
  - deployment frequency, counting code deploys only;
  - lead time, from the first push to production;
  - change failure rate;
  - time to recover.
- The ratio of deployments to commits works as an objective (ch. 2, "Continuous flow ratio").
- A readiness inventory asks, for each practice, whether it is in place, used, and never bypassed (ch. 4, "When Are We Ready?").
- An escaped bug improves the test suite instead of adding slow gates (case study: OTTO).
- Adoption is tracked per system (case study: REA).

**cd-kit today:** `doctor.mjs` lists which parts of the standard a repository has in place, when someone runs it. Experimental: `scorecard.yml` measures every week and keeps one issue per repository, with each week as data in a comment. It covers the four DORA metrics, the flow ratio, the time CI takes, pull requests merged without a green `gate` (the AI review is part of it), the age of flags, and what needed a person.

**Next piece:** each number that stays bad for four weeks gets an issue, by hand first. An agent can take that over once the numbers have proven right.

**Our additions**
- A retrospective agent reads the scorecard and proposes the one check to add.
- An incident closes only with a check that would have caught it, or a written reason why no check can.

## Order

1. **Review loop, failing closed, plus auto-merge for non-critical pull requests (built, experimental).** This ends merges ahead of review, and hands findings back to the author.
2. **Migration alone, which brings the schema compatibility check with it (built, experimental).** This resolves v0.9.0's conflict with chapter 10. Each repository then makes its database test exercise the application's database paths.
3. **Scorecard (built, experimental).** Every later step then shows up as a number that moves.
4. **Feature flags (built, experimental): test in production, release and removal from one page.** Built ahead of the scorecard: without it, deployed features do not reach users.
5. **Tests with a flag on and off (built, experimental), open pull requests kept current without AI (built, experimental), scheduled smoke.**
6. **Story template and deployment plan.**
7. **Release steps by the clock, with a stop on errors.** Only where there are enough visitors to judge a step.
