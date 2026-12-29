import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { client, examine, KIT_VARIABLES, parse, pinned, render } from "../doctor.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const kitFile = (path) => readFileSync(join(root, path), "utf8");
const template = (name) => kitFile(`templates/${name}`);
const FLAG_FILES = { "cd-kit/features.ts": "app/features.ts", ".agents/skills/cd-kit-flags/SKILL.md": "app/cd-kit-flags/SKILL.md" };
/** What install.sh --flags writes. */
const withFlags = (s) => {
  s.files["cd-flags.yml"] = installed("cd-flags.yml");
  for (const [path, source] of Object.entries(FLAG_FILES)) s.others[path] = kitFile(source);
};
const installed = (name, { ref = "v0", branch = "main" } = {}) => render(name, template(name), ref, branch, "");
const HOUR = 3_600_000;
const requireCheck = (s, context = "flags / check", rule = { context, integration_id: 15368 }) => s.rulesets.push({ source: "Repository", rules: [{ type: "required_status_checks", parameters: { required_status_checks: [rule] } }] });
/** Feature flags that are installed, on and set up. */
const flagsOn = (s) => {
  withFlags(s);
  s.files["cd-notify.yml"] = installed("cd-notify.yml");
  Object.assign(s.variables, { CD_FLAGS: "true", CD_FLAGS_APP: "a" });
  s.flagRuns = [{ event: "schedule", status: "completed", conclusion: "success" }];
  s.pkg.scripts["test:flag"] = "x";
};

/** A repository that meets the standard. Each test breaks one thing. */
function healthy() {
  return {
    meta: { full_name: "acme/site", default_branch: "main", visibility: "private", allow_auto_merge: true, owner: { type: "Organization" } },
    files: { "cd.yml": installed("cd.yml"), "cd-kit-update.yml": installed("cd-kit-update.yml") },
    others: {}, // files outside .github/workflows
    kitLacks: [], // files that this version of cd-kit does not have
    pkg: { scripts: { build: "x" } },
    variables: { CD_RUNS_ON: '["self-hosted","pool"]', CD_APP_CLIENT_ID: "Iv1", CD_SMOKE_URL: "https://site.example" },
    secrets: ["CD_APP_PRIVATE_KEY"],
    environments: { production: { rules: [], custom: true, policies: [{ name: "main", type: "branch" }, { name: "v*.*.*", type: "tag" }], secrets: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"] } },
    rulesets: [{
      source: "Repository",
      rules: [{ type: "deletion" }, { type: "non_fast_forward" }, { type: "required_status_checks", parameters: { required_status_checks: [{ context: "gate", integration_id: 15368 }] } }],
    }],
    runners: [], orgSecrets: [], orgVariables: [], off: {}, updates: [],
    runs: [{ event: "push", status: "completed", conclusion: "success", created_at: new Date().toISOString(), html_url: "https://run/1" }],
    apps: ["github-actions"],
    refuse: () => null, // (method, path) => status
  };
}

/** A fake GitHub that serves the state above, and changes it when asked to. */
async function fakeGitHub(state) {
  const writes = [];
  const R = "/repos/acme/site";
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      const body = text ? JSON.parse(text) : null;
      const url = new URL(req.url, "http://x");
      const path = decodeURIComponent(url.pathname);
      const answer = (status, data) => res.writeHead(status).end(typeof data === "string" ? data : JSON.stringify(data));
      const page = (key, rows) => {
        const from = (Number(url.searchParams.get("page") ?? 1) - 1) * 30;
        const part = rows.slice(from, from + Math.min(Number(url.searchParams.get("per_page") ?? 30), 30));
        return answer(200, key ? { total_count: rows.length, [key]: part } : part);
      };
      if (req.headers.authorization !== "Bearer token") return answer(401, {});
      const refused = state.refuse(req.method, path);
      if (refused) return answer(refused, { message: "refused" });
      const production = state.environments.production;
      const named = (names) => names.map((name) => ({ name }));
      const kit = path.match(/^\/repos\/hashorva\/cd-kit\/contents\/(.+)$/)?.[1];
      if (kit) return state.kitLacks.includes(kit) ? answer(404, {}) : answer(200, kitFile(kit));
      if (req.method !== "GET") {
        writes.push(`${req.method} ${path.replace(R, "")}`);
        if (path === `${R}/rulesets`) return state.rulesets.push({ source: "Repository", rules: body.rules }), answer(201, {});
        if (path === R) return Object.assign(state.meta, body), answer(200, {});
        if (path === `${R}/actions/variables`) return (state.variables[body.name] = body.value), answer(201, {});
        if (path === `${R}/environments/production`) {
          state.environments.production = { rules: [], secrets: [], policies: [], ...production, custom: true };
          return answer(200, {});
        }
        if (path === `${R}/environments/production/deployment-branch-policies`) return production.policies.push(body), answer(200, {});
        if (path === `${R}/actions/workflows/cd-kit-update.yml/dispatches`) return answer(200, {});
        return answer(404, {});
      }
      if (path === R) return answer(200, state.meta);
      if (path === `${R}/contents/.github/workflows`) return Object.keys(state.files).length ? answer(200, Object.keys(state.files).map((name) => ({ name }))) : answer(404, {});
      const file = path.match(/\/contents\/\.github\/workflows\/(.+)$/);
      if (file) return answer(200, state.files[file[1]]);
      if (path === `${R}/contents/${state.variables.CD_WORKING_DIRECTORY ? `${state.variables.CD_WORKING_DIRECTORY}/` : ""}package.json`) return state.pkg ? answer(200, JSON.stringify(state.pkg)) : answer(404, {});
      const other = Object.keys(FLAG_FILES).find((name) => path === `${R}/contents/${name}`);
      if (other) return state.others[other] ? answer(200, state.others[other]) : answer(404, {});
      if (path === `${R}/actions/variables`) return page("variables", Object.entries(state.variables).map(([name, value]) => ({ name, value })));
      if (path === `${R}/actions/secrets`) return page("secrets", named(state.secrets));
      if (path === `${R}/environments`) {
        return page("environments", Object.entries(state.environments).map(([name, e]) => ({ name, protection_rules: e.rules.map((type) => ({ type })), deployment_branch_policy: e.custom ? { protected_branches: false, custom_branch_policies: true } : null })));
      }
      if (path === `${R}/environments/production/secrets`) return production ? page("secrets", named(production.secrets)) : answer(404, {});
      if (path === `${R}/environments/production/deployment-branch-policies`) return production?.custom ? page("branch_policies", production.policies) : answer(404, {});
      if (path === `${R}/rules/branches/${state.branch ?? "main"}`) return page(null, state.rulesets.flatMap((r) => r.rules.map((rule) => ({ ...rule, ruleset_source_type: r.source }))));
      if (path === `${R}/actions/runners`) return page("runners", named(state.runners));
      if (path === `${R}/actions/organization-secrets`) return page("secrets", named(state.orgSecrets));
      if (path === `${R}/actions/organization-variables`) return page("variables", named(state.orgVariables));
      if (path === `${R}/actions/workflows`) return page("workflows", Object.keys(state.files).map((n) => ({ path: `.github/workflows/${n}`, state: state.off[n] ?? "active" })));
      if (path === `${R}/actions/workflows/cd.yml/runs`) return answer(200, { workflow_runs: state.runs });
      if (path === `${R}/actions/workflows/cd-flags.yml/runs`) return answer(200, { workflow_runs: state.flagRuns ?? [] });
      if (path === `${R}/commits/${state.branch ?? "main"}/check-runs`) return answer(200, { check_runs: state.apps.map((slug) => ({ app: { slug } })) });
      if (path === `${R}/pulls`) return answer(200, state.updates);
      return answer(404, {});
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { writes, base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function doctor(change = () => {}, options = {}) {
  const state = healthy();
  change(state);
  const github = await fakeGitHub(state);
  const out = [];
  try {
    const passed = await examine(client("token", github.base, async () => {}), "acme/site", options, (line) => out.push(line));
    return { passed, text: out.join("\n"), writes: github.writes, state };
  } finally {
    github.close();
  }
}

test("a repository that meets the standard passes, and nothing is written", async () => {
  const { passed, text, writes } = await doctor();
  assert.equal(passed, true, text);
  assert.match(text, /acme\/site: meets the standard/);
  assert.doesNotMatch(text, /[✗!?] /);
  assert.deepEqual(writes, []);
});

test("a version of cd-kit without the flag code asks for none", async () => {
  const { text } = await doctor((s) => { withFlags(s); s.others = {}; s.kitLacks = Object.values(FLAG_FILES); });
  assert.match(text, /meets the standard/);
  assert.doesNotMatch(text, /features\.ts|SKILL\.md/);
});

test("--fix on a repository that meets the standard changes nothing", async () => {
  const { passed, writes } = await doctor(undefined, { fix: true, runsOn: '["self-hosted","other"]' });
  assert.equal(passed, true);
  assert.deepEqual(writes, []);
});

/** [what, how it is broken, the finding] for everything that breaks the standard. */
const PROBLEMS = [
  ["not installed", (s) => (s.files = {}), /✗ cd-kit is not installed/],
  ["a cd.yml of its own", (s) => (s.files["cd.yml"] = "on: push\n"), /✗ cd\.yml was not installed by cd-kit/],
  ["an outdated file", (s) => (s.files["cd.yml"] += "# edited\n"), /✗ cd\.yml differs from cd-kit v0/],
  ["no update workflow", (s) => delete s.files["cd-kit-update.yml"], /✗ cd-kit-update\.yml differs from cd-kit v0/],
  ["files at two versions", (s) => (s.files["cd-kit-update.yml"] = installed("cd-kit-update.yml", { ref: "v0-next" })), /✗ cd-kit-update\.yml differs from cd-kit v0/],
  ["a deploy outside cd-kit", (s) => (s.files["ship.yml"] = "jobs:\n  x:\n    steps:\n      - run: npx wrangler deploy\n"), /✗ ship\.yml deploys outside cd-kit/],
  ["cd turned off", (s) => (s.off["cd.yml"] = "disabled_manually"), /✗ cd\.yml is turned off \(disabled_manually\)/],
  ["gate not required", (s) => (s.rulesets = []), /✗ main does not require gate/],
  ["gate only in an organization ruleset", (s) => (s.rulesets[0].source = "Organization"), /✗ gate is required by an organization ruleset/],
  ["required deployments", (s) => s.rulesets[0].rules.push({ type: "required_deployments" }), /✗ the ruleset requires deployments to succeed/],
  ["no production environment", (s) => (s.environments = {}), /✗ there is no production environment/],
  ["production open to every branch", (s) => (s.environments.production.custom = false), /✗ a workflow on any branch can read the production secrets/],
  ["production open through *", (s) => s.environments.production.policies.push({ name: "*", type: "branch" }), /✗ a workflow on any branch can read the production secrets/],
  ["production closed to main", (s) => s.environments.production.policies.shift(), /✗ the production environment refuses main/],
  ["no Cloudflare token", (s) => s.environments.production.secrets.shift(), /✗ the production environment has no CLOUDFLARE_API_TOKEN\n +gh secret set CLOUDFLARE_API_TOKEN --env production -R acme\/site/],
  ["a deploy secret on the repository", (s) => s.secrets.push("CD_DEPLOY_SECRETS"), /✗ CD_DEPLOY_SECRETS is a repository secret/],
  ["an organization secret of cd-kit", (s) => s.orgSecrets.push("CLOUDFLARE_API_TOKEN"), /✗ it uses CLOUDFLARE_API_TOKEN from the organization/],
  ["a deploy secret on the organization, even with one on the environment", (s) => s.orgSecrets.push("CD_DEPLOY_SECRETS"), /✗ it uses CD_DEPLOY_SECRETS from the organization/],
  ["the App on the organization only for one half", (s) => { s.orgSecrets.push("CD_APP_PRIVATE_KEY"); s.orgVariables.push("CD_SMOKE_PATHS"); }, /✗ it uses CD_SMOKE_PATHS from the organization/],
  ["an account ID nowhere", (s) => s.environments.production.secrets.pop(), /✗ the production environment has no CLOUDFLARE_ACCOUNT_ID\n/],
  ["an organization variable a workflow reads", (s) => { s.orgVariables.push("REGION"); s.files["own.yml"] = "x: ${{ vars.REGION }}\n"; }, /✗ it uses REGION from the organization/],
  ["no App", (s) => { delete s.variables.CD_APP_CLIENT_ID; s.secrets = []; }, /✗ no GitHub App/],
  ["half an App", (s) => (s.secrets = []), /✗ the GitHub App is half set: the secret CD_APP_PRIVATE_KEY is missing/],
  ["no runner labels", (s) => delete s.variables.CD_RUNS_ON, /✗ CD_RUNS_ON is not set/],
  ["hosted labels on a private repository", (s) => (s.variables.CD_RUNS_ON = '"ubuntu-24.04"'), /✗ CD_RUNS_ON is "ubuntu-24\.04"/],
  ["labels that are not JSON", (s) => (s.variables.CD_RUNS_ON = "[self-hosted]"), /✗ CD_RUNS_ON is not JSON/],
  ["self-hosted runners on a public repository", (s) => (s.meta.visibility = "public"), /✗ a public repository must not use self-hosted runners/],
  ["a runner on the repository", (s) => s.runners.push("mac"), /✗ 1 runner\(s\) are registered on the repository: mac/],
  ["Cloudflare's Git connection", (s) => s.apps.push("cloudflare-workers-and-pages"), /✗ Cloudflare's Git connection/],
  ["migrate:ci without the switch", (s) => (s.pkg.scripts["migrate:ci"] = "x"), /✗ package\.json has a migrate:ci script but CD_MIGRATE is not set/],
  ["the switch without migrate:ci", (s) => (s.variables.CD_MIGRATE = "true"), /✗ CD_MIGRATE is true but package\.json has no migrate:ci/],
  ["a switch that is neither", (s) => (s.variables.CD_MIGRATE = "yes"), /✗ CD_MIGRATE is "yes"/],
  ["a review without a key", (s) => (s.variables.CD_REVIEW = "true"), /✗ CD_REVIEW is on without a key/],
  ["a fixer without its workflow", (s) => { s.variables.CD_FIXER = "true"; s.secrets.push("CLAUDE_CODE_OAUTH_TOKEN"); }, /✗ CD_FIXER is on but cd-fixer\.yml is not installed/],
  ["a fixer without an AI", (s) => { s.variables.CD_FIXER = "true"; s.files["cd-fixer.yml"] = installed("cd-fixer.yml"); }, /✗ CD_FIXER is on without an AI/],
  ["flags without their workflow", (s) => Object.assign(s.variables, { CD_FLAGS: "true", CD_FLAGS_APP: "a" }), /✗ CD_FLAGS is on but cd-flags\.yml is not installed/],
  ["flags without an app", (s) => { s.variables.CD_FLAGS = "true"; withFlags(s); requireCheck(s); }, /✗ CD_FLAGS is on without CD_FLAGS_APP/],
  ["flags without their code and guide", (s) => { withFlags(s); s.others = {}; }, /✗ cd-kit\/features\.ts and \.agents\/skills\/cd-kit-flags\/SKILL\.md differ from cd-kit v0/],
  ["flag code that was edited", (s) => { withFlags(s); s.others["cd-kit/features.ts"] += "// mine\n"; }, /✗ cd-kit\/features\.ts differs from cd-kit v0/],
  ["a features page without its token", (s) => { withFlags(s); requireCheck(s); Object.assign(s.variables, { CD_FLAGS: "true", CD_FLAGS_APP: "a", CD_FLAGS_PANEL: "features.example.com" }); }, /✗ CD_FLAGS_PANEL is set without CD_FLAGS_TOKEN/],
  ["flags that do not reach Flagship", (s) => {
    Object.assign(s.variables, { CD_FLAGS: "true", CD_FLAGS_APP: "a" });
    withFlags(s);
    requireCheck(s);
    const run = (event, conclusion) => ({ event, status: "completed", conclusion, html_url: "https://run/3" });
    s.flagRuns = [run("pull_request", "success"), run("issues", "skipped"), run("schedule", "failure"), run("schedule", "success")];
  }, /✗ the last run of cd-flags ended as failure/],
  ["flags whose check nobody has to pass", flagsOn, /✗ main does not require flags \/ check: a pull request can merge although it names no flag/],
  ["a flags check that only the organization requires", (s) => { flagsOn(s); requireCheck(s); s.rulesets[1].source = "Organization"; }, /✗ flags \/ check is required by an organization ruleset/],
  ["a required flags check with the flags off", (s) => { withFlags(s); requireCheck(s); }, /✗ main requires flags \/ check, which never runs while the feature flags are off: no pull request can merge/],
  ["the flags' token outside the environment", (s) => s.secrets.push("CD_FLAGS_TOKEN"), /✗ .*CD_FLAGS_TOKEN/],
  ["auto-merge not allowed", (s) => { s.meta.allow_auto_merge = false; s.variables.CD_REVIEW_AUTO_MERGE = "true"; }, /✗ CD_REVIEW_AUTO_MERGE needs auto-merge/],
  ["auto-merge not allowed for updates", (s) => { s.meta.allow_auto_merge = false; s.variables.CD_UPDATE_AUTO_MERGE = "true"; }, /✗ CD_UPDATE_AUTO_MERGE needs auto-merge/],
  ["a trial repository whose updates wait for a person", (s) => { for (const n of Object.keys(s.files)) s.files[n] = installed(n, { ref: "v0-next" }); }, /✗ it is pinned at v0-next, the trial repository's tag, but its update pull requests wait/],
  ["a red last run", (s) => (s.runs[0].conclusion = "failure"), /✗ the last run on main ended as failure/],
  ["a run nobody takes", (s) => s.runs.unshift({ event: "push", status: "queued", created_at: new Date(Date.now() - 2 * HOUR).toISOString(), html_url: "https://run/2" }), /✗ a run has waited over an hour/],
];
/** These leave other things missing too; every other case must give one finding only. */
const CASCADES = new Set(["not installed", "a cd.yml of its own", "no production environment"]);
for (const [what, change, finding] of PROBLEMS) {
  test(`finds: ${what}`, async () => {
    const { passed, text, writes } = await doctor(change);
    assert.match(text, finding);
    assert.equal(passed, false);
    if (!CASCADES.has(what)) assert.equal(text.match(/✗ /g).length, 1, text);
    assert.deepEqual(writes, [], "without --fix it only reads");
  });
}

const ADVICE = [
  ["a fixed version", (s) => { for (const n of Object.keys(s.files)) s.files[n] = installed(n, { ref: "v0.12.0" }); }, /! cd-kit is pinned at v0\.12\.0/],
  ["labels written into a workflow", (s) => (s.files["own.yml"] = "jobs:\n  x:\n    runs-on: [self-hosted, pool]\n"), /! runner labels are written into own\.yml/],
  ["pull_request_target", (s) => (s.files["own.yml"] = "on:\n  pull_request_target:\nx: ${{ github.event.pull_request.head.sha }}\n"), /! own\.yml uses the pull request's commit on pull_request_target/],
  ["its own AI review", (s) => (s.files["own.yml"] = "- uses: anthropics/claude-code-action@x\n"), /! own\.yml is an AI review of its own/],
  ["a branch that can be force-pushed", (s) => s.rulesets[0].rules.splice(1, 1), /! main can be force-pushed/],
  ["a flags check from anyone", (s) => { flagsOn(s); requireCheck(s, "", { context: "flags / check" }); }, /! any app or token can report flags \/ check/],
  ["gate from anyone", (s) => delete s.rulesets[0].rules[2].parameters.required_status_checks[0].integration_id, /! any app or token can report gate/],
  ["no tag rule", (s) => s.environments.production.policies.pop(), /! the production environment refuses tags/],
  ["another branch on production", (s) => s.environments.production.policies.push({ name: "beta", type: "branch" }), /! the production secrets are also open to beta/],
  ["the App on the organization too", (s) => { s.orgSecrets.push("CD_APP_PRIVATE_KEY"); s.orgVariables.push("CD_APP_CLIENT_ID"); }, /! the organization also has CD_APP_PRIVATE_KEY, CD_APP_CLIENT_ID; this repository uses its own\n +Nothing to do here/],
  ["a misspelt variable", (s) => (s.variables.CD_RUN_ON = "x"), /! cd-kit does not know the variable CD_RUN_ON/],
  ["no dark deploy", (s) => delete s.variables.CD_SMOKE_URL, /! no dark deploy/],
  ["held deploys", (s) => (s.variables.CD_DEPLOY_ENABLED = "false"), /! deploys are held/],
  ["EmDash without its settings", (s) => (s.pkg.dependencies = { emdash: "1" }), /! it depends on EmDash without D1_DATABASE_ID and EMDASH_TARGET_FINGERPRINT/],
  ["a fixer that is switched off", (s) => (s.files["cd-fixer.yml"] = installed("cd-fixer.yml")), /! cd-fixer\.yml is installed but CD_FIXER is not true/],
  ["flags that are switched off", withFlags, /! cd-flags\.yml is installed but CD_FLAGS is not true/],
  ["features that no test turns on", (s) => { flagsOn(s); requireCheck(s); delete s.pkg.scripts["test:flag"]; }, /! package\.json has no test:flag script, so no test runs with a feature turned on/],
  ["flags whose red run nobody hears of", (s) => { withFlags(s); requireCheck(s); s.files["cd-notify.yml"] = installed("cd-notify.yml").replace(', "cd-flags"', ""); Object.assign(s.variables, { CD_FLAGS: "true", CD_FLAGS_APP: "a" }); s.flagRuns = [{ event: "schedule", status: "completed", conclusion: "success" }]; }, /! nobody is told when a run of cd-flags fails/],
  ["no run yet", (s) => (s.runs = []), /! cd has not finished a run on main yet/],
];
for (const [what, change, finding] of ADVICE) {
  test(`advises, and still passes: ${what}`, async () => {
    const { passed, text } = await doctor(change);
    assert.match(text, finding);
    assert.equal(passed, true, text);
  });
}

test("what it cannot read is reported, never counted as fine", async () => {
  const settings = /\/(variables|secrets|environments|runners|organization-\w+)$/;
  const { passed, text } = await doctor((s) => (s.refuse = (_, path) => (settings.test(path) ? 403 : null)));
  assert.equal(passed, false);
  assert.match(text, /no problem found, but not everything was checked/);
  assert.match(text, /\? not checked: needs an administrator's login\n/);
  for (const what of ["the production environment", "the production secrets", "the repository secrets", "the GitHub App", "the runner labels", "runners registered on the repository", "organization secrets and variables"]) {
    assert.match(text, new RegExp(`      ${what}\\n`));
  }
  assert.doesNotMatch(text, /✗/);
});

test("the branch comes from cd.yml, and a list longer than a page is read to its end", async () => {
  const { passed, text } = await doctor((s) => {
    s.branch = "release";
    for (const n of Object.keys(s.files)) s.files[n] = installed(n, { branch: "release" });
    s.environments.production.policies[0].name = "release";
    s.variables = { ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`OTHER_${i}`, "x"])), ...s.variables };
  }, { all: true });
  assert.equal(passed, true, text);
  assert.match(text, /✓ release requires gate/);
  assert.match(text, /✓ jobs run on self-hosted, pool/);
});

test("the account ID may be a repository variable, as the deploy accepts", async () => {
  const { passed, text } = await doctor((s) => {
    s.environments.production.secrets = ["CLOUDFLARE_API_TOKEN"];
    s.variables.CLOUDFLARE_ACCOUNT_ID = "0123";
  });
  assert.equal(passed, true, text);
  assert.match(text, /meets the standard/);
  assert.doesNotMatch(text, /CLOUDFLARE_ACCOUNT_ID|0123/);
});

test("the token may not be a variable", async () => {
  const { text } = await doctor((s) => {
    s.environments.production.secrets = ["CLOUDFLARE_ACCOUNT_ID"];
    s.variables.CLOUDFLARE_API_TOKEN = "x";
  });
  assert.match(text, /✗ the production environment has no CLOUDFLARE_API_TOKEN/);
});

test("pull_request_target that never uses the pull request's commit is fine", async () => {
  const { text } = await doctor((s) => (s.files["own.yml"] = "on:\n  pull_request_target:\nif: github.event.pull_request.head.repo.full_name == github.repository\n"));
  assert.doesNotMatch(text, /pull_request_target/);
});

test("flags whose red run opens an issue need no advice", async () => {
  const { text } = await doctor((s) => { withFlags(s); s.files["cd-notify.yml"] = installed("cd-notify.yml"); Object.assign(s.variables, { CD_FLAGS: "true", CD_FLAGS_APP: "a" }); });
  assert.doesNotMatch(text, /nobody is told/);
});

test("the workflows cd-notify.yml watches are the repository's own", async () => {
  const { passed, text } = await doctor((s) => (s.files["cd-notify.yml"] = installed("cd-notify.yml").replace('    workflows: ["cd", "cd-flags"]', () => '    workflows:\n      - cd\n      - "nightly $& run"')));
  assert.equal(passed, true, text);
});

// --- --fix -------------------------------------------------------------------

const FIXES = [
  ["the required flags check", flagsOn, {}, ["POST /rulesets"]],
  ["the ruleset", (s) => (s.rulesets = []), {}, ["POST /rulesets"]],
  ["an open environment", (s) => Object.assign(s.environments.production, { custom: false, policies: [] }), {}, ["PUT /environments/production", "POST /environments/production/deployment-branch-policies", "POST /environments/production/deployment-branch-policies"]],
  ["a missing branch rule only", (s) => s.environments.production.policies.shift(), {}, ["POST /environments/production/deployment-branch-policies"]],
  ["the runner labels", (s) => delete s.variables.CD_RUNS_ON, { runsOn: '["self-hosted","pool"]' }, ["POST /actions/variables"]],
  ["auto-merge", (s) => { s.meta.allow_auto_merge = false; s.files["dependabot-auto-merge.yml"] = "x: 1\n"; }, {}, ["PATCH "]],
];
for (const [what, change, options, expected] of FIXES) {
  test(`--fix repairs ${what}, then checks again`, async () => {
    const { passed, text, writes } = await doctor(change, { fix: true, ...options });
    assert.deepEqual(writes, expected);
    assert.equal(passed, true, text);
    assert.match(text, /fixing\n  ✓ /);
    assert.match(text, /meets the standard/);
  });
}

test("the ruleset it creates accepts gate only from GitHub Actions, with nobody exempt", async () => {
  const { state } = await doctor((s) => (s.rulesets = []), { fix: true });
  const checks = state.rulesets[0].rules.find((r) => r.type === "required_status_checks");
  assert.deepEqual(checks.parameters.required_status_checks, [{ context: "gate", integration_id: 15368 }]);
  assert.deepEqual(state.rulesets[0].rules.map((r) => r.type), ["deletion", "non_fast_forward", "required_status_checks"]);
});

test("the ruleset for the flags check is one of its own, and leaves the one for gate alone", async () => {
  const { state } = await doctor(flagsOn, { fix: true });
  assert.equal(state.rulesets.length, 2);
  assert.deepEqual(state.rulesets[1].rules.map((r) => [r.type, r.parameters.required_status_checks]), [["required_status_checks", [{ context: "flags / check", integration_id: 15368 }]]]);
});

test("feature flags that are on and required meet the standard", async () => {
  const { passed, text, writes } = await doctor((s) => { flagsOn(s); requireCheck(s); }, { fix: true });
  assert.equal(passed, true, text);
  assert.doesNotMatch(text, /test:flag/);
  assert.doesNotMatch((await doctor(() => {})).text, /test:flag/, "nothing to say where the flags are off");
  assert.match(text, /meets the standard/);
  assert.deepEqual(writes, []);
});

test("a required flags check is a problem too when its workflow is missing, and --fix requires no check that cannot run", async () => {
  const on = (s) => Object.assign(s.variables, { CD_FLAGS: "true", CD_FLAGS_APP: "a" });
  assert.match((await doctor((s) => { on(s); requireCheck(s); })).text, /✗ main requires flags \/ check, which never runs/);
  assert.deepEqual((await doctor(on, { fix: true })).writes, []);
  assert.deepEqual((await doctor(withFlags, { fix: true })).writes, []);
});

test("the check it requires is the one the workflows report", () => {
  assert.match(template("cd-flags.yml"), /^  flags:\n[\s\S]*uses: hashorva\/cd-kit\/\.github\/workflows\/flags\.yml@/m);
  assert.match(kitFile(".github/workflows/flags.yml"), /^  check:\n    if: github\.event_name == 'pull_request'\n    runs-on:/m);
});

test("--fix starts the update workflow for old files, or points to the open pull request", async () => {
  const old = (s) => (s.files["cd.yml"] += "# old\n");
  assert.deepEqual((await doctor(old, { fix: true })).writes, ["POST /actions/workflows/cd-kit-update.yml/dispatches"]);
  const open = await doctor((s) => { old(s); s.updates = [{ html_url: "https://pr/9" }]; }, { fix: true });
  assert.deepEqual(open.writes, []);
  assert.match(open.text, /Merge the open update pull request: https:\/\/pr\/9/);
});

test("--fix leaves alone what it could damage", async () => {
  const cases = [
    (s) => Object.assign(s.environments.production, { custom: false, rules: ["required_reviewers"] }), // the change might drop the reviewers
    (s) => s.environments.production.policies.push({ name: "*", type: "branch" }), // would delete a rule
    (s) => (s.variables.CD_RUNS_ON = '"ubuntu-24.04"'), // would overwrite a setting
    (s) => s.secrets.push("CLOUDFLARE_API_TOKEN"), // would delete a secret
    (s) => { s.files = {}; s.rulesets = []; }, // requiring gate without cd.yml would block every merge
  ];
  for (const change of cases) assert.deepEqual((await doctor(change, { fix: true, runsOn: '["self-hosted","pool"]' })).writes, [], change.toString());
});

test("a fix GitHub refuses is reported, and the problem stays", async () => {
  const { passed, text } = await doctor((s) => { s.rulesets = []; s.refuse = (method) => (method === "POST" ? 403 : null); }, { fix: true });
  assert.equal(passed, false);
  assert.match(text, /✗ could not fix "main does not require gate.*GitHub answered 403: refused/);
  assert.match(text, /acme\/site: 1 problem/);
});

test("a server error is retried, then said", async () => {
  let errors = 2;
  const once = await doctor((s) => (s.refuse = (_, path) => (path.endsWith("/runners") && errors-- > 0 ? 502 : null)));
  assert.equal(once.passed, true, once.text);
  const down = await doctor((s) => (s.refuse = (_, path) => (path.endsWith("/runners") ? 502 : null)));
  assert.match(down.text, /\? not checked: GitHub answered 502\n +runners registered/);
});

// --- against the rest of cd-kit ----------------------------------------------

test("render writes what install.sh writes", () => {
  const target = mkdtempSync(join(tmpdir(), "doctor-"));
  writeFileSync(join(target, "package.json"), "{}");
  const install = (...args) => execFileSync("bash", [join(root, "install.sh"), "--target", target, "--visibility", "private", ...args], { stdio: "pipe" });
  install("--ref", "v0-next", "--branch", "release", "--notify", "--catch-up", "--keep-prs-current");
  const notify = join(target, ".github/workflows/cd-notify.yml");
  writeFileSync(notify, readFileSync(notify, "utf8").replace('    workflows: ["cd", "cd-flags"]', '    workflows:\n      - cd\n      - "a & b"'));
  install("--update");
  for (const name of ["cd.yml", "cd-kit-update.yml", "cd-notify.yml", "cd-catch-up.yml", "cd-keep-prs-current.yml"]) {
    const text = readFileSync(join(target, ".github/workflows", name), "utf8");
    assert.equal(pinned(text), "v0-next", name);
    assert.equal(render(name, template(name), "v0-next", "release", text).trimEnd(), text.trimEnd(), name);
  }
});

test("it knows every CD_ variable that cd-kit reads", () => {
  const text = execFileSync("grep", ["-rhoE", "(vars\\.|env\\.|process\\.env\\.)CD_[A-Z0-9_]+", "templates", ".github/workflows", "scripts/dark-deploy.mjs"], { cwd: root, encoding: "utf8" });
  // A secret, and a value that a workflow input sets, are not repository variables.
  const read = new Set(text.match(/CD_[A-Z0-9_]+/g).filter((n) => !["CD_SELF_TEST_VAR", "CD_DEPLOY_SECRETS", "CD_MIGRATE_SECRETS", "CD_WRANGLER_ENV"].includes(n)));
  assert.deepEqual([...read].filter((n) => !KIT_VARIABLES.includes(n)), []);
  const readme = readFileSync(join(root, "README.md"), "utf8");
  assert.deepEqual(KIT_VARIABLES.filter((n) => !readme.includes(n)), [], "each is in the README");
});

const bun = spawnSync("bun", ["--version"]).status === 0;
for (const [runtime, command] of [["Node", [process.execPath, "--input-type=module", "-"]], ["Bun", ["bun", "run", "-"]]]) test(`runs from standard input on ${runtime}, as the README shows it`, {
  // CI installs Bun, so there a missing Bun is a failure.
  skip: runtime === "Bun" && !bun && !process.env.CI ? "bun is not installed" : false,
}, async () => {
  const github = await fakeGitHub(healthy());
  const env = { ...process.env, GH_TOKEN: "token", GITHUB_API_URL: github.base, NO_PROXY: "127.0.0.1" };
  const input = readFileSync(join(root, "doctor.mjs"));
  const run = (...args) => new Promise((resolve) => {
    const child = spawn(command[0], [...command.slice(1), ...args], { env });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
    child.stdin.end(input);
  });
  try {
    const good = await run("acme/site");
    assert.equal(good.code, 0, good.out);
    assert.match(good.out, /meets the standard/);
    const missing = await run("acme/gone", "acme/site");
    assert.equal(missing.code, 1);
    assert.match(missing.out, /acme\/gone: not found[\s\S]*acme\/site: meets the standard/);
    const wrong = await run("--fixx");
    assert.equal(wrong.code, 2);
    assert.match(wrong.out, /unknown argument: --fixx/);
    assert.equal((await run("--help")).code, 0);
  } finally {
    github.close();
  }
});

test("arguments", () => {
  assert.deepEqual(parse(["a/b", "c/d.e", "--fix"]), { repos: ["a/b", "c/d.e"], fix: true, all: false, runsOn: null, help: false });
  assert.equal(parse(["--runs-on", '["self-hosted","x"]']).runsOn, '["self-hosted","x"]');
  for (const bad of [["--runs-on", "pool"], ["--runs-on", '["linux"]'], ["--runs-on"], ["nope"]]) assert.throws(() => parse(bad));
  assert.equal(spawnSync(process.execPath, [join(root, "doctor.mjs"), "x"], { encoding: "utf8" }).status, 2);
});
