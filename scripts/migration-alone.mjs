#!/usr/bin/env node
// A database migration ships in a pull request of its own (experimental).
//
//   MIGRATIONS='^supabase/migrations/' [ALLOW='^supabase/tests/'] node migration-alone.mjs
//
// Run by ci.yml on a pull request, in the checkout of GitHub's merge commit: its first parent is
// the base branch, so `git diff HEAD^1 HEAD` is exactly what the pull request changes there. Two
// rules, each a failure of this check:
//
// - A pull request that adds a migration changes nothing else but migrations, Markdown and the
//   paths in ALLOW (its database tests, say). The database and the code are deployed in separate
//   steps, and the code that is live keeps running while the new schema lands, so a migration
//   and the code that needs it in one change is the failure the book calls Simultaneous Change
//   (Servile, Continuous Deployment, ch. 10). Shipped alone, the code in this pull request is
//   the code that is live, so every test CI runs on it checks the live code against the new
//   schema.
// - A migration already on the base branch never changes, moves or disappears. The base branch
//   deploys on every merge, so it has been applied; a database never applies a changed file
//   again. Fix forward with a new migration.
//
// Paths are relative to the repository root. Both patterns are JavaScript regular expressions.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Markdown never runs, so it may always ship with a migration. */
export const ALWAYS_ALLOWED = /\.md$/;

/**
 * @param {string} name the setting, for the error message
 * @param {string} source
 * @returns {RegExp | null} null when the setting is empty
 */
export function pattern(name, source) {
  const text = (source ?? "").trim();
  if (text === "") return null;
  try {
    return new RegExp(text);
  } catch (error) {
    throw new Error(`${name} is not a valid regular expression (${text}): ${error.message}`);
  }
}

/**
 * Parses `git diff --no-renames --name-status -z`: status, NUL, path, NUL, and so on. With
 * --no-renames a move is a deletion and an addition, so every entry has one path.
 * @param {string} text
 * @returns {{ status: string, path: string }[]}
 */
export function parseNameStatus(text) {
  const fields = text.split("\0");
  if (fields.at(-1) === "") fields.pop();
  if (fields.length % 2 !== 0) throw new Error("git diff printed an odd number of fields");
  const entries = [];
  for (let i = 0; i < fields.length; i += 2) {
    entries.push({ status: fields[i].charAt(0), path: fields[i + 1] });
  }
  return entries;
}

/**
 * @param {{ entries: { status: string, path: string }[], migrations: RegExp, allow?: RegExp | null }} input
 * @returns {{ added: string[], problems: { path: string, message: string }[] }}
 */
export function checkMigrationsAlone({ entries, migrations, allow = null }) {
  const added = [];
  const problems = [];
  for (const { status, path } of entries) {
    if (!migrations.test(path)) continue;
    if (status === "A") {
      added.push(path);
    } else {
      const what = status === "D" ? "deletes or moves" : "changes";
      problems.push({
        path,
        message: `${what} a migration that is already on the base branch, which deploys on every merge, so the database has applied it and will not apply it again. Leave it as it is and fix forward with a new migration.`,
      });
    }
  }
  if (added.length > 0) {
    for (const { path } of entries) {
      if (migrations.test(path) || ALWAYS_ALLOWED.test(path) || allow?.test(path)) continue;
      problems.push({
        path,
        message:
          "is not a migration, but this pull request adds one. A migration ships in a pull request of its own, merged before the code that needs it, and must work with the code that is live (Servile, Continuous Deployment, ch. 10, Simultaneous Change). Move this change to a pull request of its own.",
      });
    }
  }
  return { added, problems };
}

/** GitHub's annotations end at a newline and treat % specially in the message. */
function escapeData(text) {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function escapeProperty(text) {
  return escapeData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
}

/**
 * @param {{ env?: Record<string, string | undefined>, git?: (args: string[]) => string, log?: (line: string) => void }} [io]
 * @returns {number} the exit code
 */
export function main({ env = process.env, git = runGit, log = console.log } = {}) {
  const summary = (lines) => {
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
  };
  let migrations;
  let allow;
  try {
    migrations = pattern("CD_MIGRATIONS_PATHS (migrations-paths)", env.MIGRATIONS);
    allow = pattern("CD_MIGRATIONS_ALLOW (migrations-allow)", env.ALLOW);
  } catch (error) {
    log(`::error::${escapeData(error.message)}`);
    return 1;
  }
  if (!migrations) {
    log("::error::MIGRATIONS is empty: nothing says which files are migrations");
    return 1;
  }

  // GitHub runs pull request workflows on a merge commit; without its two parents the
  // pull request's own changes cannot be told apart, so the check fails rather than guess.
  try {
    git(["rev-parse", "--verify", "--quiet", "HEAD^2"]);
  } catch {
    log(
      "::error::HEAD is not GitHub's merge commit of this pull request, so its changes cannot be listed. Check out the default ref with fetch-depth: 2.",
    );
    return 1;
  }
  const entries = parseNameStatus(git(["diff", "--no-renames", "--name-status", "-z", "HEAD^1", "HEAD"]));
  const base = env.BASE_REF || "the base branch";
  const { added, problems } = checkMigrationsAlone({ entries, migrations, allow });

  if (problems.length === 0) {
    if (added.length === 0) {
      log(`No new migrations in this pull request (${entries.length} files changed): nothing to check.`);
    } else {
      log(`${added.length} new migration(s), and nothing else that runs:`);
      for (const path of added) log(`  ${path}`);
      log(
        `The code in this pull request is the code on ${base}, so every test in this run checks the live code against the new schema.`,
      );
      summary([
        "### Migration alone: passed",
        "",
        `${added.length} new migration(s) and no code. Every test in this run checks the code on ${base}, the code that is live, against the new schema.`,
      ]);
    }
    return 0;
  }

  for (const { path, message } of problems) {
    log(`::error file=${escapeProperty(path)},title=Migration alone::${escapeData(`${path} ${message}`)}`);
  }
  summary([
    "### Migration alone: failed",
    "",
    "| File | Problem |",
    "| --- | --- |",
    ...problems.map(({ path, message }) => `| \`${path.replaceAll("|", "\\|")}\` | ${message} |`),
  ]);
  return 1;
}

function runGit(args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
