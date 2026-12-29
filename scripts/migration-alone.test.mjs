import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkMigrationsAlone, main, parseNameStatus, pattern } from "./migration-alone.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "migration-alone.mjs");
const MIGRATIONS = /^supabase\/migrations\//;
const entry = (status, path) => ({ status, path });

test("pattern: empty is off, a bad expression names its setting", () => {
  assert.equal(pattern("X", ""), null);
  assert.equal(pattern("X", "  "), null);
  assert.equal(pattern("X", undefined), null);
  assert.ok(pattern("X", "^db/").test("db/1.sql"));
  assert.throws(() => pattern("CD_MIGRATIONS_PATHS", "^db/("), /CD_MIGRATIONS_PATHS is not a valid regular expression/);
});

test("parseNameStatus reads git's NUL-separated output, odd spaces and all", () => {
  assert.deepEqual(parseNameStatus("A\0supabase/migrations/1_a.sql\0M\0src/a b.ts\0D\0old\0"), [
    entry("A", "supabase/migrations/1_a.sql"),
    entry("M", "src/a b.ts"),
    entry("D", "old"),
  ]);
  assert.deepEqual(parseNameStatus(""), []);
  assert.throws(() => parseNameStatus("A\0x\0M\0"), /odd number/);
});

test("no migration in the pull request: nothing to check, whatever else changed", () => {
  const result = checkMigrationsAlone({
    entries: [entry("M", "src/app.ts"), entry("A", "worker/new.ts")],
    migrations: MIGRATIONS,
  });
  assert.deepEqual(result, { added: [], problems: [] });
});

test("migrations alone, with Markdown and allowed paths, pass", () => {
  const result = checkMigrationsAlone({
    entries: [
      entry("A", "supabase/migrations/20261218000000_add.sql"),
      entry("A", "supabase/migrations/20261218000001_more.sql"),
      entry("M", "docs/releasing/migrations.md"),
      entry("M", "AGENTS.md"),
      entry("A", "supabase/tests/add.test.sql"),
    ],
    migrations: MIGRATIONS,
    allow: /^supabase\/tests\//,
  });
  assert.deepEqual(result.added, [
    "supabase/migrations/20261218000000_add.sql",
    "supabase/migrations/20261218000001_more.sql",
  ]);
  assert.deepEqual(result.problems, []);
});

test("a migration with the code that needs it fails, once per code file", () => {
  // A shape seen in a real pull request: a migration, its widget, and their tests in one pull request.
  const { problems } = checkMigrationsAlone({
    entries: [
      entry("A", "supabase/migrations/20261215_widget.sql"),
      entry("M", "src/components/chat/MessageRenderer.tsx"),
      entry("A", "src/components/chat/ChatRiskGauge.test.tsx"),
      entry("M", "docs/widgets.md"),
    ],
    migrations: MIGRATIONS,
  });
  assert.deepEqual(
    problems.map((p) => p.path),
    ["src/components/chat/MessageRenderer.tsx", "src/components/chat/ChatRiskGauge.test.tsx"],
  );
  assert.match(problems[0].message, /pull request of its own/);
  assert.match(problems[0].message, /Simultaneous Change/);
});

test("without ALLOW, database tests do not ride along", () => {
  const { problems } = checkMigrationsAlone({
    entries: [entry("A", "supabase/migrations/1_a.sql"), entry("A", "supabase/tests/a.test.sql")],
    migrations: MIGRATIONS,
  });
  assert.deepEqual(
    problems.map((p) => p.path),
    ["supabase/tests/a.test.sql"],
  );
});

test("a migration already on the base branch never changes, moves or goes, even alone", () => {
  const { added, problems } = checkMigrationsAlone({
    entries: [
      entry("M", "supabase/migrations/1_old.sql"),
      entry("D", "supabase/migrations/2_old.sql"),
      entry("T", "supabase/migrations/3_old.sql"),
      entry("M", "src/app.ts"),
    ],
    migrations: MIGRATIONS,
  });
  assert.deepEqual(added, []);
  assert.deepEqual(
    problems.map((p) => p.path),
    ["supabase/migrations/1_old.sql", "supabase/migrations/2_old.sql", "supabase/migrations/3_old.sql"],
  );
  assert.match(problems[0].message, /^changes a migration/);
  assert.match(problems[1].message, /^deletes or moves a migration/);
  assert.match(problems[0].message, /fix forward/);
});

test("the pattern decides what a migration is: D1's default folder", () => {
  const { added, problems } = checkMigrationsAlone({
    entries: [entry("A", "migrations/0007_add.sql"), entry("M", "src/index.ts")],
    migrations: /^migrations\/.*\.sql$/,
  });
  assert.deepEqual(added, ["migrations/0007_add.sql"]);
  assert.deepEqual(
    problems.map((p) => p.path),
    ["src/index.ts"],
  );
});

// End to end: a real repository, a pull request branch and GitHub's merge commit.
function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), "migration-alone-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
    });
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  git("init", "-q", "-b", "main");
  write("supabase/migrations/1_first.sql", "create table a (id int);\n");
  write("src/app.ts", "export const a = 1;\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return { dir, git, write };
}

/** Runs the script as ci.yml does, in the checkout of the merge commit. */
function run(dir, env) {
  const summaryFile = join(dir, ".summary");
  writeFileSync(summaryFile, "");
  try {
    const out = execFileSync(process.execPath, [SCRIPT], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: summaryFile, BASE_REF: "main", ...env },
    });
    return { code: 0, out, summary: readFileSync(summaryFile, "utf8") };
  } catch (error) {
    return { code: error.status, out: error.stdout, summary: readFileSync(summaryFile, "utf8") };
  }
}

/** The pull request's branch, then main moving on, then GitHub's merge commit of the two. */
function pullRequest(t, change) {
  const r = repo(t);
  r.git("checkout", "-q", "-b", "pr");
  change(r);
  r.git("add", "-A");
  r.git("commit", "-q", "-m", "pr");
  r.git("checkout", "-q", "main");
  r.write("src/other.ts", "export const other = 1;\n");
  r.git("add", "-A");
  r.git("commit", "-q", "-m", "main moves on");
  r.git("checkout", "-q", "--detach", "main");
  r.git("merge", "-q", "--no-ff", "-m", "merge", "pr");
  return r;
}

test("end to end: a migration alone passes, and main moving on is not counted", (t) => {
  const { dir } = pullRequest(t, ({ write }) => {
    write("supabase/migrations/2_second.sql", "alter table a add column b int;\n");
    write("supabase/tests/second.test.sql", "select 1;\n");
  });
  const result = run(dir, { MIGRATIONS: "^supabase/migrations/", ALLOW: "^supabase/tests/" });
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /1 new migration\(s\)/);
  assert.match(result.summary, /Migration alone: passed/);
});

test("end to end: a migration with code fails with an annotation on the code file", (t) => {
  const { dir } = pullRequest(t, ({ write }) => {
    write("supabase/migrations/2_second.sql", "alter table a add column b int;\n");
    write("src/app.ts", "export const a = 2;\n");
  });
  const result = run(dir, { MIGRATIONS: "^supabase/migrations/" });
  assert.equal(result.code, 1);
  assert.match(result.out, /::error file=src\/app\.ts,title=Migration alone::src\/app\.ts is not a migration/);
  assert.match(result.summary, /Migration alone: failed/);
  assert.match(result.summary, /`src\/app\.ts`/);
});

test("end to end: editing or moving an applied migration fails", (t) => {
  const edited = pullRequest(t, ({ write }) => write("supabase/migrations/1_first.sql", "create table a (id bigint);\n"));
  const result = run(edited.dir, { MIGRATIONS: "^supabase/migrations/" });
  assert.equal(result.code, 1);
  assert.match(result.out, /supabase\/migrations\/1_first\.sql changes a migration/);

  const moved = pullRequest(t, ({ git }) => git("mv", "supabase/migrations/1_first.sql", "supabase/migrations/9_first.sql"));
  const out = run(moved.dir, { MIGRATIONS: "^supabase/migrations/" });
  assert.equal(out.code, 1);
  assert.match(out.out, /1_first\.sql deletes or moves a migration/);
});

test("end to end: code only, no migration, passes and says so", (t) => {
  const { dir } = pullRequest(t, ({ write }) => write("src/app.ts", "export const a = 3;\n"));
  const result = run(dir, { MIGRATIONS: "^supabase/migrations/" });
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /No new migrations/);
  assert.equal(result.summary, "");
});

test("end to end: fails closed without a merge commit or with a bad setting", (t) => {
  const { dir, git, write } = repo(t);
  write("supabase/migrations/2_second.sql", "select 1;\n");
  git("add", "-A");
  git("commit", "-q", "-m", "not a merge");
  const notMerge = run(dir, { MIGRATIONS: "^supabase/migrations/" });
  assert.equal(notMerge.code, 1);
  assert.match(notMerge.out, /not GitHub's merge commit/);

  assert.equal(run(dir, { MIGRATIONS: "" }).code, 1);
  const bad = run(dir, { MIGRATIONS: "^supabase/migrations/", ALLOW: "^supabase/(tests" });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /CD_MIGRATIONS_ALLOW \(migrations-allow\) is not a valid regular expression/);
});

test("main() reports through the injected git and log", () => {
  const lines = [];
  const code = main({
    env: { MIGRATIONS: "^m/" },
    git: (args) => (args[0] === "rev-parse" ? "sha\n" : "A\0m/1.sql\0M\0src/x.ts\0"),
    log: (line) => lines.push(line),
  });
  assert.equal(code, 1);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^::error file=src\/x\.ts,title=Migration alone::/);
});

test("annotations survive file names with commas, colons and newlines", () => {
  const lines = [];
  main({
    env: { MIGRATIONS: "^m/" },
    git: (args) => (args[0] === "rev-parse" ? "sha\n" : "A\0m/1.sql\0A\0a,b:c\n%.ts\0"),
    log: (line) => lines.push(line),
  });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^::error file=a%2Cb%3Ac%0A%25\.ts,title=Migration alone::a,b:c%0A%25\.ts is not/);
});
