#!/usr/bin/env node
// cd-kit doctor: checks repositories against "The standard" in the README, and says
// how to fix what does not meet it.
//
//   curl -fsSL https://raw.githubusercontent.com/hashorva/cd-kit/v0/doctor.mjs \
//     | node --input-type=module - <owner>/<repo> [<owner>/<repo> ...]
//
// With Bun instead of Node, end it with: bun run - <owner>/<repo>
//
// It only reads, unless --fix is given. --fix makes the changes marked [--fix]: they add
// a rule or turn something on. It never deletes, never overwrites a setting that is
// there, and never touches a secret. Run it with an administrator's gh login; what the
// login cannot read is reported as not checked, never as fine.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const KIT = "hashorva/cd-kit";
const ACTIONS_APP = 15368; // GitHub Actions, so that only a workflow can report a required check
const FLAG_CHECK = "flags / check"; // the job `flags` of cd-flags.yml, which calls the job `check` of flags.yml
const DEPLOY_SECRETS = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];
const ENVIRONMENT_SECRETS = [...DEPLOY_SECRETS, "CD_DEPLOY_SECRETS", "CD_FLAGS_TOKEN", "CD_MIGRATE_SECRETS"];
const REVIEW_KEYS = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];
const KIT_SECRETS = [...ENVIRONMENT_SECRETS, "CD_APP_PRIVATE_KEY", "CD_FIXER_SECRETS", ...REVIEW_KEYS];
/** Every CD_* variable cd-kit reads (tests/doctor.test.mjs compares this with the workflows). */
export const KIT_VARIABLES = [
  "CD_APP_CLIENT_ID", "CD_BUILD_OUTPUT", "CD_DEPLOY_ENABLED", "CD_FIXER", "CD_FIXER_COMMAND",
  "CD_FIXER_MAX_TRIES", "CD_FIXER_MODEL", "CD_FLAGS", "CD_FLAGS_APP", "CD_FLAGS_PANEL", "CD_MIGRATE", "CD_MIGRATE_COMMAND",
  "CD_MIGRATIONS_ALLOW", "CD_MIGRATIONS_PATHS", "CD_NODE_VERSION_FILE", "CD_REVIEW", "CD_REVIEW_AUTO_MERGE",
  "CD_REVIEW_CRITICAL_MODEL", "CD_REVIEW_MAX_LINES", "CD_REVIEW_MAX_ROUNDS", "CD_REVIEW_MERGE_METHOD",
  "CD_REVIEW_MODEL", "CD_REVIEW_RISKY_PATHS", "CD_REVIEW_SKIP_AUTHORS", "CD_RUNS_ON", "CD_SMOKE_PATHS",
  "CD_SMOKE_URL", "CD_TEST_SCRIPTS", "CD_UPDATE_AUTO_MERGE", "CD_WORKING_DIRECTORY",
];
/** Files install.sh writes, and files copied by hand from templates/. */
const INSTALLED = ["cd.yml", "cd-kit-update.yml", "cd-catch-up.yml", "cd-notify.yml", "cd-keep-prs-current.yml", "cd-fixer.yml", "cd-flags.yml", "cd-scorecard.yml"];
const COPIED = ["dependabot-auto-merge.yml", "cd-catch-up-event.yml"];
/** What install.sh writes beside cd-flags.yml, and the file of cd-kit it comes from. */
const FLAG_FILES = { "cd-kit/features.ts": "app/features.ts", ".agents/skills/cd-kit-flags/SKILL.md": "app/cd-kit-flags/SKILL.md" };

// --- GitHub ------------------------------------------------------------------

/** Answers are { ok, status, data }: a refusal is an answer, so that a check can say so. */
export function client(token, base = "https://api.github.com", wait = sleep) {
  async function call(method, path, { body, raw } = {}) {
    for (let attempt = 1; ; attempt++) {
      let res;
      try {
        res = await fetch(`${base}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
          },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (error) {
        if (method !== "GET" || attempt === 3) throw new Error(`cannot reach GitHub (${error.cause?.code ?? error.message})`);
      }
      if (!res || (method === "GET" && res.status >= 500 && attempt < 3)) {
        await wait(attempt * 1000);
        continue;
      }
      const text = await res.text();
      if (raw && res.ok) return { ok: true, status: res.status, data: text };
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        // An empty or HTML answer: the status says enough.
      }
      return { ok: res.ok, status: res.status, data };
    }
  }
  /** Every page of a list. 30 a page, because GitHub caps variables there. */
  async function list(path, key) {
    const rows = [];
    for (let page = 1; ; page++) {
      const answer = await call("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=30&page=${page}`);
      if (!answer.ok) return answer;
      const next = key ? answer.data[key] : answer.data;
      rows.push(...next);
      if (next.length < 30) return { ok: true, status: 200, data: rows };
    }
  }
  return { call, get: (path, options) => call("GET", path, options), list };
}

/** The template as install.sh renders it into this repository. */
export function render(name, template, ref, branch, installed) {
  let text = template.replaceAll("__CD_KIT_REF__", ref).replaceAll("__BRANCH__", branch);
  // The one part of a file that a repository edits: the workflows cd-notify.yml watches.
  const watched = name === "cd-notify.yml" && installed.match(/^ {4}workflows:[\s\S]*?(?=\n {4}types:)/m);
  if (watched) text = text.replace(/^ {4}workflows: \[.*\]$/m, () => watched[0]);
  return text;
}

export const pinned = (text) => text?.match(/^# Installed by cd-kit \(.*\) at (.*)\.$/m)?.[1] ?? null;

/** Everything the checks look at, read in parallel. */
export async function read(api, name) {
  const meta = await api.get(`/repos/${name}`);
  if (!meta.ok) throw new Error(meta.status === 404 ? "not found, or this login cannot see it" : `GitHub answered ${meta.status}`);
  const repo = meta.data.full_name;
  const R = `/repos/${repo}`;
  const [owner] = repo.split("/");

  const folder = await api.get(`${R}/contents/.github/workflows`);
  if (!folder.ok && folder.status !== 404) throw new Error(`cannot read its workflow files (GitHub answered ${folder.status})`);
  const names = (folder.ok ? folder.data : []).filter((f) => /\.ya?ml$/.test(f.name)).map((f) => f.name);
  const texts = await Promise.all(names.map((n) => api.get(`${R}/contents/.github/workflows/${n}`, { raw: true })));
  const unreadable = texts.findIndex((t) => !t.ok);
  if (unreadable >= 0) throw new Error(`cannot read ${names[unreadable]} (GitHub answered ${texts[unreadable].status})`);
  const files = Object.fromEntries(names.map((n, i) => [n, texts[i].data]));

  const branch = files["cd.yml"]?.match(/^ {4}branches: \[(.*)\]$/m)?.[1] ?? meta.data.default_branch;
  const ref = pinned(files["cd.yml"]) ?? "v0";
  const org = meta.data.owner?.type === "Organization";
  const variables = await api.list(`${R}/actions/variables`, "variables");
  const folderOfApp = (variables.ok && variables.data.find((v) => v.name === "CD_WORKING_DIRECTORY")?.value) || ".";
  const at = encodeURIComponent(branch);

  const [secrets, environments, environmentSecrets, policies, rules, runners, orgSecrets, orgVariables, workflows, runs, flagRuns, checks, updates, pkg, templates, flagFiles] =
    await Promise.all([
      api.list(`${R}/actions/secrets`, "secrets"),
      api.list(`${R}/environments`, "environments"),
      api.list(`${R}/environments/production/secrets`, "secrets"),
      api.list(`${R}/environments/production/deployment-branch-policies`, "branch_policies"),
      api.list(`${R}/rules/branches/${at}`),
      api.list(`${R}/actions/runners`, "runners"),
      org ? api.list(`${R}/actions/organization-secrets`, "secrets") : { ok: true, data: [] },
      org ? api.list(`${R}/actions/organization-variables`, "variables") : { ok: true, data: [] },
      api.list(`${R}/actions/workflows`, "workflows"),
      files["cd.yml"] ? api.get(`${R}/actions/workflows/cd.yml/runs?branch=${at}&per_page=30`) : { ok: true, data: { workflow_runs: [] } },
      files["cd-flags.yml"] ? api.get(`${R}/actions/workflows/cd-flags.yml/runs?branch=${at}&per_page=30`) : { ok: true, data: { workflow_runs: [] } },
      api.get(`${R}/commits/${at}/check-runs?per_page=100`),
      api.get(`${R}/pulls?state=open&head=${owner}:cd-kit/update`),
      api.get(`${R}/contents/${folderOfApp === "." ? "" : `${folderOfApp}/`}package.json`, { raw: true }),
      Promise.all(INSTALLED.filter((n) => files[n] || n === "cd-kit-update.yml").map(async (n) => [n, await api.get(`/repos/${KIT}/contents/templates/${n}?ref=${ref}`, { raw: true })])),
      Promise.all(Object.entries(files["cd-flags.yml"] ? FLAG_FILES : {}).map(async ([path, source]) => {
        const [mine, kit] = await Promise.all([api.get(`${R}/contents/${path}`, { raw: true }), api.get(`/repos/${KIT}/contents/${source}?ref=${ref}`, { raw: true })]);
        return { path, mine, kit };
      })),
    ]);
  return {
    repo, owner, org, branch, ref, files, variables, secrets, environments, environmentSecrets, policies, rules, runners,
    orgSecrets, orgVariables, workflows, runs, flagRuns, checks, updates, pkg, templates: Object.fromEntries(templates), flagFiles,
    visibility: meta.data.visibility, autoMerge: meta.data.allow_auto_merge,
  };
}

// --- checks ------------------------------------------------------------------

async function must(answer) {
  const { ok, status, data } = await answer;
  if (!ok) throw new Error(`GitHub answered ${status}${data?.message ? `: ${data.message}` : ""}`);
}

/**
 * The findings for one repository. level: "ok", "problem" (does not meet the standard),
 * "advice" (meets it, but look at this) or "unknown" (this login cannot read it).
 */
export function diagnose(s, { runsOn = null, now = Date.now() } = {}) {
  const found = [];
  const R = `/repos/${s.repo}`;
  const add = (level, title, how = [], fix = null) => found.push({ level, title, how: [how].flat(), fix });
  const ok = (title) => add("ok", title);
  const problem = (title, how, fix) => add("problem", title, how, fix);
  const advice = (title, how, fix) => add("advice", title, how, fix);
  /** Runs the check on what was read, or says that it could not be read. */
  const using = (what, answers, check) => {
    const refused = [answers].flat().find((a) => !a.ok);
    if (!refused) return check(...[answers].flat().map((a) => a.data));
    const why = [403, 404].includes(refused.status) ? "needs an administrator's login" : `GitHub answered ${refused.status}`;
    add("unknown", what, why);
  };
  const has = (rows, name) => rows.some((r) => r.name === name);
  const value = (name) => (s.variables.ok ? s.variables.data.find((v) => v.name === name)?.value : undefined);
  const setVariable = (name, body) => `gh variable set ${name} -R ${s.repo} --body '${body}'`;
  const pkg = s.pkg.ok ? JSON.parse(s.pkg.data) : null;
  const isPublic = s.visibility === "public";
  const sources = Object.entries(s.files);

  // 1. Workflows come from cd-kit.
  const cd = s.files["cd.yml"];
  const ref = pinned(cd);
  if (!ref) {
    problem(cd ? "cd.yml was not installed by cd-kit" : "cd-kit is not installed (no cd.yml)", [
      "In the repository, on a branch:",
      `curl -fsSL https://raw.githubusercontent.com/${KIT}/v0/install.sh | bash -s -- --ref v0${cd ? " --force" : ""}`,
    ]);
  } else {
    if (/^v\d+(-next)?$/.test(ref)) ok(`cd-kit is pinned at ${ref}`);
    else advice(`cd-kit is pinned at ${ref}, so it gets no updates`, `install.sh --update --ref ${ref.split(".")[0]} goes back to the moving tag`);
    const stale = [];
    const unknown = [];
    for (const [name, template] of Object.entries(s.templates)) {
      const text = s.files[name];
      if (!template.ok) unknown.push(name);
      else if (!text || pinned(text) !== ref || render(name, template.data, ref, s.branch, text).trimEnd() !== text.trimEnd()) stale.push(name);
    }
    for (const { path, mine, kit } of s.flagFiles) {
      if (kit.status === 404) continue; // a version of cd-kit from before this file
      if (!kit.ok || (!mine.ok && mine.status !== 404)) unknown.push(path);
      else if (mine.data?.trimEnd?.() !== kit.data.trimEnd()) stale.push(path);
    }
    if (unknown.length > 0) add("unknown", `whether ${unknown.join(", ")} match cd-kit ${ref}`, "cannot read cd-kit's templates");
    if (stale.length > 0) {
      const open = s.updates.ok && s.updates.data[0];
      const canUpdate = s.files["cd-kit-update.yml"] && value("CD_APP_CLIENT_ID");
      problem(`${stale.join(" and ")} ${stale.length > 1 ? "differ" : "differs"} from cd-kit ${ref}`,
        open ? `Merge the open update pull request: ${open.html_url}`
          : canUpdate ? "The cd-kit update workflow opens a pull request with the current files"
            : `In the repository, on a branch: curl -fsSL https://raw.githubusercontent.com/${KIT}/${ref}/install.sh | bash -s -- --update`,
        !open && canUpdate ? {
          label: "started the cd-kit update workflow; merge the pull request it opens",
          run: (api) => must(api.call("POST", `${R}/actions/workflows/cd-kit-update.yml/dispatches`, { body: { ref: s.branch } })),
        } : null);
    } else if (unknown.length === 0) ok(`its cd-kit files match ${ref}`);
  }
  const own = sources.filter(([name, text]) => !pinned(text) && !COPIED.includes(name) && !text.includes(`${KIT}/.github/`));
  const deploying = own.filter(([, text]) => /wrangler(@\S+)?\s+(deploy|publish|versions\s+(upload|deploy)|pages\s+deploy)|cloudflare\/wrangler-action/.test(text)).map(([n]) => n);
  if (deploying.length > 0) problem(`${deploying.join(", ")} deploys outside cd-kit`, "Deploys go through cd.yml only. Remove that step, or bring what it needs into cd-kit");
  const reviewing = own.filter(([, text]) => text.includes("claude-code-action")).map(([n]) => n);
  if (reviewing.length > 0) advice(`${reviewing.join(", ")} is an AI review of its own`, "cd-kit has one, inside cd.yml: CD_REVIEW=true (README, ai-review.yml)");
  const labelled = own.filter(([, text]) => /runs-on:.*self-hosted|^\s+-\s+self-hosted\s*$/m.test(text)).map(([n]) => n);
  if (labelled.length > 0) advice(`runner labels are written into ${labelled.join(", ")}`, "Use runs-on: ${{ fromJSON(vars.CD_RUNS_ON) }}, so that one variable changes them all");
  const risky = sources.filter(([, text]) => /^\s*pull_request_target\s*:/m.test(text) && /pull_request\.head\.(sha|ref)|refs\/pull\/|github\.head_ref/.test(text)).map(([n]) => n);
  if (risky.length > 0) advice(`${risky.join(", ")} uses the pull request's commit on pull_request_target`, "If it checks that commit out, anyone's pull request runs with the repository's secrets. Use pull_request");
  if (s.workflows.ok) {
    const off = s.workflows.data.filter((w) => w.state !== "active" && ref && INSTALLED.includes(w.path.split("/").pop()) && s.files[w.path.split("/").pop()]);
    for (const w of off) problem(`${w.path.split("/").pop()} is turned off (${w.state})`, `gh workflow enable ${w.path.split("/").pop()} -R ${s.repo}`);
  }

  // 2. Everything it needs moves with it.
  const requiring = (rules, check) => rules.filter((r) => r.type === "required_status_checks" && r.parameters.required_status_checks.some((c) => c.context === check));
  const createRuleset = (check, more = []) => (api) => must(api.call("POST", `${R}/rulesets`, {
    body: {
      name: `${s.branch}: require ${check}`, target: "branch", enforcement: "active", bypass_actors: [],
      conditions: { ref_name: { include: [`refs/heads/${s.branch}`], exclude: [] } },
      rules: [...more, { type: "required_status_checks", parameters: { strict_required_status_checks_policy: false, do_not_enforce_on_create: false, required_status_checks: [{ context: check, integration_id: ACTIONS_APP }] } }],
    },
  }));
  /** Says whether a ruleset of the repository requires `check`, and what to do if none does. */
  const requires = (rules, check, { why, how, fix }) => {
    const all = requiring(rules, check);
    const inRepository = all.filter((r) => r.ruleset_source_type !== "Organization");
    if (all.length === 0) problem(`${s.branch} does not require ${check}: ${why}`, how, fix);
    else if (inRepository.length === 0) problem(`${check} is required by an organization ruleset, which does not move with a transfer`, how, fix);
    else {
      ok(`${s.branch} requires ${check}`);
      const anyone = inRepository.every((r) => r.parameters.required_status_checks.some((c) => c.context === check && !c.integration_id));
      if (anyone) advice(`any app or token can report ${check}`, `In the ruleset, set the source of the check ${check} to GitHub Actions`);
    }
    return inRepository.length > 0;
  };
  using(`whether ${s.branch} requires gate`, s.rules, (rules) => {
    // Requiring a check that no workflow reports would block every merge.
    const required = requires(rules, "gate", {
      why: "a pull request can merge, and deploy, with CI red",
      how: ref ? "A repository ruleset that requires the check gate" : "Install cd-kit first, then a repository ruleset that requires gate",
      fix: ref ? {
        label: `created a ruleset: ${s.branch} requires gate, and cannot be deleted or force-pushed`,
        run: createRuleset("gate", [{ type: "deletion" }, { type: "non_fast_forward" }]),
      } : null,
    });
    if (required) {
      const missing = [["deletion", "deleted"], ["non_fast_forward", "force-pushed"]].filter(([type]) => !rules.some((r) => r.type === type)).map(([, word]) => word);
      if (missing.length > 0) advice(`${s.branch} can be ${missing.join(" and ")}`, "In the ruleset, block deletions and force pushes");
    }
    if (rules.some((r) => r.type === "required_deployments")) problem("the ruleset requires deployments to succeed, which blocks the merge that starts the deploy", 'Turn off "Require deployments to succeed" in the ruleset');
  });
  using("the production environment", s.environments, (environments) => {
    const production = environments.find((e) => e.name === "production");
    const wanted = [{ name: s.branch, type: "branch" }, { name: "v*.*.*", type: "tag" }];
    const guard = (missing, limit) => ({
      label: `limited the production environment to ${s.branch} and v*.*.* tags`,
      run: async (api) => {
        if (limit) await must(api.call("PUT", `${R}/environments/production`, { body: { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } } }));
        for (const policy of missing) await must(api.call("POST", `${R}/environments/production/deployment-branch-policies`, { body: policy }));
      },
    });
    if (!production) return problem("there is no production environment", `Limited to ${s.branch} and v*.*.* tags, with the deploy secrets on it`, guard(wanted, true));
    if (!production.deployment_branch_policy?.custom_branch_policies) {
      // GitHub does not document whether changing the environment keeps these.
      const others = (production.protection_rules ?? []).some((r) => r.type === "required_reviewers" || r.type === "wait_timer");
      return problem("a workflow on any branch can read the production secrets", others
        ? `It has reviewers or a wait timer, so change it by hand: Settings, Environments, production: only ${s.branch} and v*.*.* tags`
        : `Limit the production environment to ${s.branch} and v*.*.* tags`, others ? null : guard(wanted, true));
    }
    using("which branches can use the production environment", s.policies, (policies) => {
      const isTag = (p) => p.type === "tag";
      const missing = wanted.filter((w) => !policies.some((p) => isTag(p) === (w.type === "tag") && (p.name === w.name || w.type === "tag")));
      const open = policies.filter((p) => !isTag(p) && p.name !== s.branch).map((p) => p.name);
      const wide = open.filter((name) => /^[*/]+$/.test(name));
      if (missing.some((m) => m.type === "branch")) problem(`the production environment refuses ${s.branch}, so deploys fail`, `Allow ${s.branch} on it`, guard(missing, false));
      else if (missing.length > 0) advice("the production environment refuses tags, so a v*.*.* tag cannot deploy", "Allow v*.*.* tags on it", guard(missing, false));
      if (wide.length > 0) problem("a workflow on any branch can read the production secrets", `Remove the branch rule ${wide.join(", ")} from the production environment`);
      else if (open.length > 0) advice(`the production secrets are also open to ${open.join(", ")}`, "Remove those branch rules from the production environment if nothing deploys from them");
      if (missing.length === 0 && open.length === 0) ok(`only ${s.branch} and tags can use the production environment`);
    });
  });
  using("the production secrets", s.environments, (environments) => {
    if (!has(environments, "production")) return problem(`the production environment has no ${DEPLOY_SECRETS.join(" and ")}`, DEPLOY_SECRETS.map((n) => `gh secret set ${n} --env production -R ${s.repo}`));
    using("the production secrets", [s.environmentSecrets, s.variables], (secrets) => {
      // The account ID is no credential: the deploy also takes it from a repository variable.
      const missing = DEPLOY_SECRETS.filter((n) => !has(secrets, n) && !(n === "CLOUDFLARE_ACCOUNT_ID" && value(n)));
      if (missing.length > 0) problem(`the production environment has no ${missing.join(" and ")}`, missing.map((n) => `gh secret set ${n} --env production -R ${s.repo}`));
      else ok("the production deploy has its Cloudflare token and account ID");
    });
  });
  using("the repository secrets", s.secrets, (secrets) => {
    const misplaced = ENVIRONMENT_SECRETS.filter((n) => has(secrets, n));
    if (misplaced.length > 0) {
      problem(`${misplaced.join(", ")} ${misplaced.length > 1 ? "are repository secrets" : "is a repository secret"}, which every pull request's workflow can read`, [
        "Once each is on the production environment:", ...misplaced.map((n) => `gh secret delete ${n} -R ${s.repo}`),
      ]);
    } else ok("no deploy secret is a repository secret");
  });
  using("organization secrets and variables", [s.orgSecrets, s.orgVariables, s.secrets, s.variables], (secrets, variables, ownSecrets, ownVariables) => {
    const text = sources.map(([, t]) => t).join("\n");
    // The repository's own value wins over the organization's. That does not help for a deploy
    // secret: the environment's wins in the deploy, but pull requests' workflows read the other.
    const used = [
      ...secrets.filter((x) => KIT_SECRETS.includes(x.name) || new RegExp(`secrets\\.${x.name}\\b`).test(text))
        .map((x) => ({ name: x.name, own: has(ownSecrets, x.name) && !ENVIRONMENT_SECRETS.includes(x.name) })),
      ...variables.filter((x) => KIT_VARIABLES.includes(x.name) || new RegExp(`vars\\.${x.name}\\b`).test(text))
        .map((x) => ({ name: x.name, own: has(ownVariables, x.name) })),
    ];
    const names = (own) => used.filter((x) => x.own === own).map((x) => x.name);
    if (names(false).length > 0) problem(`it uses ${names(false).join(", ")} from the organization, which does not move with a transfer`, "Set each on the repository (deploy secrets on the production environment)");
    if (names(true).length > 0) advice(`the organization also has ${names(true).join(", ")}; this repository uses its own`, "Nothing to do here. Before you delete the organization's, check that no other repository relies on it");
    if (used.length === 0 && s.org) ok("nothing it uses is set on the organization");
  });
  using("the GitHub App", [s.variables, s.secrets], (variables, secrets) => {
    const id = has(variables, "CD_APP_CLIENT_ID");
    const key = has(secrets, "CD_APP_PRIVATE_KEY");
    if (id && key) return ok("the GitHub App is set");
    problem(id || key ? `the GitHub App is half set: ${id ? "the secret CD_APP_PRIVATE_KEY" : "the variable CD_APP_CLIENT_ID"} is missing`
      : "no GitHub App: cd-kit updates open no pull request, and deploys never use the included hosted minutes", [
      ...(id ? [] : [`gh variable set CD_APP_CLIENT_ID -R ${s.repo} --body '<client id>'`]),
      ...(key ? [] : [`gh secret set CD_APP_PRIVATE_KEY -R ${s.repo} < <key file>.pem`]),
    ]);
  });
  using("the repository variables", s.variables, (variables) => {
    const text = sources.map(([, t]) => t).join("\n");
    const unknown = variables.map((v) => v.name).filter((n) => /^CD_/.test(n) && !KIT_VARIABLES.includes(n) && !text.includes(`vars.${n}`));
    if (unknown.length > 0) advice(`cd-kit does not know the variable ${unknown.join(", ")}`, "A typing mistake? The README lists them. Ignore this if a script of yours reads it");
  });

  // 3. Runners by label only.
  using("the runner labels", s.variables, () => {
    const raw = value("CD_RUNS_ON");
    let labels = null;
    try {
      labels = raw === undefined ? null : [JSON.parse(raw)].flat();
    } catch {
      return problem(`CD_RUNS_ON is not JSON (${raw}), so no workflow can start`, setVariable("CD_RUNS_ON", '["self-hosted","<label>"]'));
    }
    const selfHosted = labels?.includes("self-hosted") ?? false;
    if (isPublic) {
      if (selfHosted) problem("a public repository must not use self-hosted runners: anyone's pull request would run on them", `gh variable delete CD_RUNS_ON -R ${s.repo}`);
      else ok("it is public and uses GitHub-hosted runners");
    } else if (selfHosted) ok(`jobs run on ${labels.join(", ")}`);
    else {
      const set = runsOn && raw === undefined ? {
        label: `set CD_RUNS_ON to ${runsOn}`,
        run: (api) => must(api.call("POST", `${R}/actions/variables`, { body: { name: "CD_RUNS_ON", value: runsOn } })),
      } : null;
      problem(raw === undefined ? "CD_RUNS_ON is not set, so every job uses GitHub-hosted minutes" : `CD_RUNS_ON is ${raw}, not your self-hosted runners`,
        [setVariable("CD_RUNS_ON", runsOn ?? '["self-hosted","<label>"]'), ...(runsOn || raw !== undefined ? [] : ["(or --fix with --runs-on '<labels as JSON>')"])], set);
    }
  });
  using("runners registered on the repository", s.runners, (runners) => {
    if (runners.length > 0) problem(`${runners.length} runner(s) are registered on the repository: ${runners.map((r) => r.name).slice(0, 3).join(", ")}`, "Register them on the owner instead, so that they do not stay behind on a transfer");
    else ok("no runner is registered on the repository");
  });

  // 4. Cloudflare by token.
  using("a Cloudflare Git connection", s.checks, (checks) => {
    if (checks.check_runs.some((c) => c.app?.slug?.startsWith("cloudflare"))) problem("Cloudflare's Git connection also builds this repository, so it deploys twice", "Disconnect it: Cloudflare dashboard, the Worker, Settings, Builds");
    else ok("Cloudflare has no Git connection to it");
  });

  // Settings that contradict each other, and what the runs say.
  if (pkg && s.variables.ok) {
    const script = Boolean(pkg.scripts?.["migrate:ci"]);
    const migrate = value("CD_MIGRATE");
    if (migrate !== undefined && !["true", "false"].includes(migrate)) problem(`CD_MIGRATE is "${migrate}", so every deploy stops`, "It must be true or false");
    else if (script && migrate === undefined) problem("package.json has a migrate:ci script but CD_MIGRATE is not set, so every deploy stops", [setVariable("CD_MIGRATE", "true"), "(or false, to deploy without migrating)"]);
    else if (!script && migrate === "true") problem("CD_MIGRATE is true but package.json has no migrate:ci script, so every deploy stops", `gh variable delete CD_MIGRATE -R ${s.repo}`);
    if ({ ...pkg.dependencies, ...pkg.devDependencies }.emdash) {
      const missing = ["D1_DATABASE_ID", "EMDASH_TARGET_FINGERPRINT"].filter((n) => !value(n));
      if (missing.length > 0) advice(`it depends on EmDash without ${missing.join(" and ")}, so EmDash migrates on the first request, not in the deploy`, "README, EmDash sites");
    }
    if (value("CD_FLAGS") === "true" && !pkg.scripts?.["test:flag"]) advice("package.json has no test:flag script, so no test runs with a feature turned on: whoever turns it on first in production finds what is broken", "Write one (README, ci.yml: A feature, with its flag on)");
    if (!value("CD_SMOKE_URL") && !pkg.scripts?.["deploy:ci"]) advice("no dark deploy: a broken version gets traffic before anything tests it", setVariable("CD_SMOKE_URL", "https://<production host>"));
  } else if (!s.pkg.ok) add("unknown", "the settings that depend on package.json", "cannot read package.json in CD_WORKING_DIRECTORY");
  if (value("CD_DEPLOY_ENABLED") === "false") advice("deploys are held (CD_DEPLOY_ENABLED is false)", `gh variable delete CD_DEPLOY_ENABLED -R ${s.repo}`);
  if (value("CD_REVIEW") === "true") {
    using("the AI review's key", s.secrets, (secrets) => {
      if (REVIEW_KEYS.some((n) => has(secrets, n))) ok("the AI review has a key");
      else problem("CD_REVIEW is on without a key, so no pull request can pass gate", `gh secret set ANTHROPIC_API_KEY -R ${s.repo}`);
    });
  }
  if (value("CD_FIXER") === "true") {
    if (!s.files["cd-fixer.yml"]) problem("CD_FIXER is on but cd-fixer.yml is not installed, so nothing fixes a red pull request", "Install with --fixer (README, ai-fixer.yml)");
    using("the AI fixer's key", s.secrets, (secrets) => {
      if (value("CD_FIXER_COMMAND")) ok("the AI fixer runs a command of its own");
      else if (REVIEW_KEYS.some((n) => has(secrets, n))) ok("the AI fixer has a key");
      else problem("CD_FIXER is on without an AI, so the fixer does nothing", [`gh secret set CLAUDE_CODE_OAUTH_TOKEN -R ${s.repo}`, "(or ANTHROPIC_API_KEY, or CD_FIXER_COMMAND for another AI)"]);
    });
  } else if (s.files["cd-fixer.yml"]) {
    using("whether the AI fixer is on", s.variables, () => advice("cd-fixer.yml is installed but CD_FIXER is not true, so it does nothing", setVariable("CD_FIXER", "true")));
  }
  if (value("CD_FLAGS") === "true" && s.files["cd-flags.yml"]) {
    using(`whether ${s.branch} requires ${FLAG_CHECK}`, s.rules, (rules) => requires(rules, FLAG_CHECK, {
      why: "a pull request can merge although it names no flag, or its flag is wrong",
      how: [`A repository ruleset that requires the check ${FLAG_CHECK}`, "A pull request that was open before the flags were on has no result yet: edit its description once, or push to it"],
      fix: { label: `created a ruleset: ${s.branch} requires ${FLAG_CHECK}. Edit the description of a pull request that has no result yet`, run: createRuleset(FLAG_CHECK) },
    }));
  } else if (s.variables.ok && s.rules.ok && requiring(s.rules.data, FLAG_CHECK).length > 0) {
    problem(`${s.branch} requires ${FLAG_CHECK}, which never runs while the feature flags are off: no pull request can merge`, `Take ${FLAG_CHECK} out of the ruleset, or turn the flags on (README, flags.yml)`);
  }
  if (value("CD_FLAGS") === "true") {
    if (!s.files["cd-flags.yml"]) problem("CD_FLAGS is on but cd-flags.yml is not installed, so nothing checks that hidden features are hidden, and there is no features page", "Install with --flags (README, flags.yml)");
    if (!value("CD_FLAGS_APP")) problem("CD_FLAGS is on without CD_FLAGS_APP, so every run of cd-flags fails", setVariable("CD_FLAGS_APP", "<id of the Flagship app>"));
    if (value("CD_FLAGS_PANEL")) {
      using("the features page's token", s.environmentSecrets, (secrets) => {
        if (has(secrets, "CD_FLAGS_TOKEN")) ok("the features page has a token of its own");
        else problem("CD_FLAGS_PANEL is set without CD_FLAGS_TOKEN, so the features page is not deployed", [`gh secret set CD_FLAGS_TOKEN --env production -R ${s.repo}`, "A token for this Flagship app alone, with Flagship App Read and Edit, and Account Analytics Read for the page's numbers"]);
      });
    }
    if (s.files["cd-flags.yml"] && !s.files["cd-notify.yml"]?.match(/^ {4}workflows:[\s\S]*?(?=\n {4}types:)/m)?.[0].includes("cd-flags")) advice("nobody is told when a run of cd-flags fails, for example because strangers can see a hidden feature", "Install with --notify, and list cd-flags in cd-notify.yml (README, notify-failure.yml)");
    using("the last run of the feature flags", s.flagRuns, ({ workflow_runs: all }) => {
      const last = all.find((r) => r.event !== "pull_request" && r.status === "completed" && !["skipped", "cancelled"].includes(r.conclusion));
      if (last?.conclusion === "success") ok("the feature flags reach Flagship");
      else if (last) problem(`the last run of cd-flags ended as ${last.conclusion}`, [last.html_url, "Its log says why: a hidden feature that strangers can see, a missing setting, or a token that may not read the Flagship app"]);
    });
  } else if (s.files["cd-flags.yml"]) {
    using("whether the feature flags are on", s.variables, () => advice("cd-flags.yml is installed but CD_FLAGS is not true, so it does nothing", setVariable("CD_FLAGS", "true")));
  }
  const merges = s.files["dependabot-auto-merge.yml"] ? "dependabot-auto-merge.yml" : ["CD_REVIEW_AUTO_MERGE", "CD_UPDATE_AUTO_MERGE"].find((n) => value(n) === "true");
  if (merges && s.autoMerge === undefined) add("unknown", "whether the repository allows auto-merge", "needs an administrator's login");
  else if (merges && !s.autoMerge) {
    problem(`${merges} needs auto-merge, which the repository does not allow`, "Settings, General, Allow auto-merge", {
      label: "allowed auto-merge",
      run: (api) => must(api.call("PATCH", R, { body: { allow_auto_merge: true } })),
    });
  }
  if (/-next$/.test(ref ?? "")) {
    using("whether a trial can finish here", s.variables, () => {
      if (value("CD_UPDATE_AUTO_MERGE") !== "true") problem(`it is pinned at ${ref}, the trial repository's tag, but its update pull requests wait for a person, so a release that changes the caller files fails its trial`, `gh variable set CD_UPDATE_AUTO_MERGE -R ${s.repo} --body true`);
    });
  }
  if (ref) {
    using(`the last runs on ${s.branch}`, s.runs, ({ workflow_runs: all }) => {
      const runs = all.filter((r) => r.event !== "pull_request");
      const waiting = runs.find((r) => r.status === "queued" && now - Date.parse(r.created_at) > 3_600_000);
      if (waiting) problem("a run has waited over an hour for a runner", [`Is a runner with the labels of CD_RUNS_ON online, and may this repository use it? ${waiting.html_url}`]);
      const last = runs.find((r) => r.status === "completed" && r.conclusion !== "cancelled");
      if (!last) advice(`cd has not finished a run on ${s.branch} yet`, "The first merge proves the setup");
      else if (last.conclusion === "success") ok(`the last run on ${s.branch} succeeded (${last.created_at.slice(0, 10)})`);
      else problem(`the last run on ${s.branch} ended as ${last.conclusion}`, last.html_url);
    });
  }
  return found;
}

// --- command line ------------------------------------------------------------

const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function report(repo, findings, all = false) {
  const of = (level) => findings.filter((f) => f.level === level);
  const [problems, advice, unknown, fine] = ["problem", "advice", "unknown", "ok"].map(of);
  const verdict = problems.length > 0 ? count(problems.length, "problem") : unknown.length > 0 ? "no problem found, but not everything was checked" : "meets the standard";
  const lines = ["", `${repo}: ${verdict}`];
  for (const [mark, rows] of [["✗", problems], ["!", advice]]) {
    for (const f of rows) {
      lines.push(`  ${mark} ${f.title}${f.fix ? " [--fix]" : ""}`, ...f.how.map((h) => `      ${h}`));
    }
  }
  for (const why of new Set(unknown.map((f) => f.how[0]))) {
    lines.push(`  ? not checked: ${why}`, ...unknown.filter((f) => f.how[0] === why).map((f) => `      ${f.title}`));
  }
  if (all) lines.push(...fine.map((f) => `  ✓ ${f.title}`));
  else if (fine.length > 0) lines.push(`  ✓ ${count(fine.length, "check")} passed`);
  return lines.join("\n");
}

/** Checks one repository; with fix, applies the fixes and checks again. */
export async function examine(api, repo, { fix = false, runsOn = null, all = false } = {}, log = console.log) {
  let findings = diagnose(await read(api, repo), { runsOn });
  const fixes = findings.filter((f) => f.fix);
  if (fix && fixes.length > 0) {
    log(`\n${repo}: fixing`);
    for (const { title, fix: change } of fixes) {
      try {
        await change.run(api);
        log(`  ✓ ${change.label}`);
      } catch (error) {
        log(`  ✗ could not fix "${title}": ${error.message}`);
      }
    }
    findings = diagnose(await read(api, repo), { runsOn });
  }
  log(report(repo, findings, all));
  return findings.every((f) => f.level === "ok" || f.level === "advice");
}

const USAGE = `Usage: doctor.mjs [<owner>/<repo> ...] [options]

Checks repositories against cd-kit's standard. Without a name, checks the repository
of the current folder. Needs gh, logged in as an administrator of each repository.

  ✗ does not meet the standard     ! meets it, but look at this     ? not checked

Options:
  --fix             Make the changes marked [--fix]. They only add a rule or turn
                    something on; nothing is deleted and no secret is touched
  --runs-on <json>  Runner labels for --fix, e.g. '["self-hosted","linux"]'
  --all             Also list the checks that passed
  -h, --help        Show this help

Exits with 0 when every repository meets the standard and everything was checked.`;

export function parse(args) {
  const options = { repos: [], fix: false, all: false, runsOn: null, help: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--fix") options.fix = true;
    else if (arg === "--all") options.all = true;
    else if (arg === "-h" || arg === "--help") options.help = true;
    else if (arg === "--runs-on") {
      options.runsOn = args[++i];
      let labels;
      try {
        labels = JSON.parse(options.runsOn);
      } catch {
        labels = null;
      }
      if (!Array.isArray(labels) || !labels.includes("self-hosted") || !labels.every((l) => /^[\w.-]+$/.test(l))) {
        throw new Error(`--runs-on needs self-hosted labels as JSON, e.g. '["self-hosted","linux"]'`);
      }
    } else if (/^[\w.-]+\/[\w.-]+$/.test(arg)) options.repos.push(arg);
    else throw new Error(`unknown argument: ${arg} (a repository is <owner>/<repo>)`);
  }
  return options;
}

function gh(...args) {
  try {
    return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

async function main() {
  const options = parse(process.argv.slice(2));
  if (options.help) return console.log(USAGE);
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || gh("auth", "token");
  if (!token) throw new Error("needs gh, logged in: gh auth login");
  if (options.repos.length === 0) options.repos = [gh("repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner")].filter(Boolean);
  if (options.repos.length === 0) throw new Error("this folder has no GitHub repository; name one: <owner>/<repo>");
  const api = client(token, process.env.GITHUB_API_URL);
  for (const repo of options.repos) {
    try {
      if (!(await examine(api, repo, options))) process.exitCode = 1;
    } catch (error) {
      console.log(`\n${repo}: ${error.message}`);
      process.exitCode = 1;
    }
  }
}

// Run as a file, or from standard input (curl | node -, or bun run -); not when a test imports it.
if (process.argv[1] === "-" || (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))) {
  await main().catch((error) => {
    console.error(`cd-kit doctor: ${error.message}`);
    process.exitCode = 2;
  });
}
