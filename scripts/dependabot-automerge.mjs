#!/usr/bin/env node
// Policy for Dependabot auto-merge (also exercised by table-driven tests).
// - only Dependabot PRs into base-branch (default main);
// - patch and minor updates auto-merge in any group;
// - majors auto-merge only when the group is listed in major-ok-groups;
// - runtime / unknown majors and unknown update types wait for a human.
// Required checks and Dependabot cooldown still gate the actual merge.
//
// CI env: AUTHOR, BASE, GROUP, UPDATE_TYPE, BASE_BRANCH, MAJOR_OK_GROUPS
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DEPENDABOT = "dependabot[bot]";

const NON_MAJOR = new Set([
  "version-update:semver-patch",
  "version-update:semver-minor",
]);
const MAJOR = "version-update:semver-major";

/**
 * @param {{
 *   author?: string;
 *   base?: string;
 *   group?: string;
 *   updateType?: string;
 *   baseBranch?: string;
 *   majorOkGroups?: Iterable<string>;
 * }} pr
 * @returns {{ merge: boolean, reason: string }}
 */
export function decide({
  author,
  base,
  group,
  updateType,
  baseBranch = "main",
  majorOkGroups = new Set(),
}) {
  const majors = new Set(majorOkGroups);

  if (author !== DEPENDABOT) {
    return {
      merge: false,
      reason: `author is "${author ?? ""}", not ${DEPENDABOT}`,
    };
  }
  if (base !== baseBranch) {
    return {
      merge: false,
      reason: `targets "${base ?? ""}", not ${baseBranch}: needs a human`,
    };
  }
  if (NON_MAJOR.has(updateType)) {
    return {
      merge: true,
      reason: `${updateType.replace("version-update:semver-", "")} update${group ? ` in group "${group}"` : ""}`,
    };
  }
  if (updateType === MAJOR && group && majors.has(group)) {
    return {
      merge: true,
      reason: `major update in dev-tooling group "${group}"`,
    };
  }
  if (updateType === MAJOR) {
    return {
      merge: false,
      reason: `major update${group ? ` in group "${group}"` : ""} needs a human review`,
    };
  }
  return {
    merge: false,
    reason: `unknown update type "${updateType ?? ""}"`,
  };
}

/** @param {string | undefined} csv */
export function majorGroupsFromCsv(csv) {
  if (!csv?.trim()) return new Set();
  return new Set(
    csv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const baseBranch = process.env.BASE_BRANCH || "main";
  const majorOkGroups = majorGroupsFromCsv(process.env.MAJOR_OK_GROUPS);
  const { merge, reason } = decide({
    author: process.env.AUTHOR,
    base: process.env.BASE,
    group: process.env.GROUP,
    updateType: process.env.UPDATE_TYPE,
    baseBranch,
    majorOkGroups,
  });
  console.log(`${merge ? "auto-merge" : "refuse"}: ${reason}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `merge=${merge}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Dependabot auto-merge\n\n${merge ? "✅ auto-merge" : "⛔ refuse"}: ${reason}\n`,
    );
  }
}