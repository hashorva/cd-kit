# AGENTS.md

Rules for agents working in this repository.

- **The standard.** A change keeps every rule in README's "The standard". A change that cannot is listed there under known gaps, in the same PR.
- **Flowcharts.** A change to workflow behaviour (`.github/workflows/`, `templates/`) must update the mermaid flowcharts in `README.md` in the same PR. The `flowchart-check` CI job fails otherwise; the `no-flowchart-change` PR label is only for changes that do not alter behaviour.
- **Public kit.** This repository is public (PolyForm Shield 1.0.0), and so are its logs. Do not change the license or visibility, and never write in it which repository is the trial repository. Never name a repository, product or company that uses cd-kit, in files, commits, pull requests, comments or release notes. Write how far the approach has come and what proved it, not who uses it; examples use `example.com`.
- **Hosted CI only.** cd-kit's own workflows (`self-test.yml`, `release.yml`, `rollback.yml`, `flowchart-check.yml`) run on `ubuntu-latest`. Never add self-hosted labels to them.
- **No `pull_request_target`.**
- **Releases.** After the changelog PR is merged, an agent may release: run the `release` workflow from `main` with the version (`gh workflow run release.yml -f version=vX.Y.Z`). It refuses a commit whose self-test did not pass on `main`, tags `main`, tries the version on the trial repository, then moves `v0` and publishes the GitHub release from the changelog section. If the trial fails, follow README "Trial repository"; never move `v0` around it. To undo a release, follow README "Undoing a release"; run the `rollback` workflow only when the maintainer asks, since it changes what every repository runs. Never create, move or delete a tag by hand.
- **Which number moves.** Start from the highest `vX.Y.Z` tag. The largest change in the changelog's Unreleased section decides, one step per release:
  - **major** (`X+1.0.0`, and a new `vX+1` tag): a caller pinned to `@vX` breaks, such as a workflow input, variable, secret or installed file renamed or removed, or a default that changes what an existing caller deploys. Only with the maintainer's OK, written in the PR (see Compatibility).
  - **minor** (`X.Y+1.0`): anything added or changed that keeps every existing caller working, such as a new input, step, variable or installer option.
  - **patch** (`X.Y.Z+1`): fixes only, plus documentation.
  The changelog section is `## vX.Y.Z (YYYY-MM-DD)`, with lines starting `Added:`, `Changed:` or `Fixed:`.
- **Doctor.** `doctor.mjs` is the standard as code. A rule added to README's "The standard", or a new `CD_*` variable, is added there in the same PR, with a test.
- **Pins.** Actions are pinned to a full commit SHA with a version comment, at a release at least 7 days old. Keep a pin only if a comment explains why.
- **Compatibility.** Callers pin `@v0`: new workflow inputs are additive with safe defaults; never rename or remove one. `tests/caller-contract.sh` checks this against the caller files of every release: inputs, secrets, outputs and permissions.
