#!/usr/bin/env node
// The feature a pull request works on, tested with its flag on and off (experimental). Run by ci.yml.
//
// All other tests run with every flag off, as users have it until a release. So without this a feature can be
// broken, and nobody knows before a person turns it on in production.
//
//   which  the flags that the pull request names in its "Flag:" line and whose feature this repository can test:
//          it has the script test:flag in package.json. Writes them to the output `flags`, as JSON.
//   run    runs test:flag twice for one flag. The script gets the flag's name in CD_TEST_FLAG, and "on" or "off" in
//          CD_TEST_FLAG_STATE. It turns on that flag alone, for example in Cloudflare's local flag store, and runs
//          the tests of that feature alone. They must pass with the flag on and fail with it off. Tests that also
//          pass with it off don't test the feature, or the flag was never on.
//
// Env: which: GITHUB_EVENT_PATH, GITHUB_OUTPUT, REPO_DIR (has flags.json), APP_DIR (has package.json)
//      run:   FLAG, PM (the package manager), in the folder of package.json
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const SCRIPT = "test:flag";

// --- which ----------------------------------------------------------------------------

/** The flags to test, and what to say about the others. `line` and `registry` are what flags.mjs reads. */
export function which({ line, registry, scripts }) {
	const names = [...new Set(line.names)];
	if (names.length === 0) return { flags: [], say: "This pull request names no flag, so there is no feature to test." };
	// A flag that cannot be read must not look like one that needs no test.
	if (registry.errors.length > 0) throw new Error(registry.errors.join("; "));
	const flags = names.filter((name) => Object.hasOwn(registry.flags, name));
	// Removed in this pull request, so there is one version left. A name that never was is for `flags / check`.
	if (flags.length === 0) return { flags, say: `${names.join(", ")}: not in flags.json any more, so there is no flag to turn on.` };
	if (!scripts?.[SCRIPT]) return { flags: [], say: `::notice title=Feature flags::No test ran with ${flags.join(", ")} turned on: package.json has no script "${SCRIPT}".` };
	return { flags, say: `To test with its flag on, and off: ${flags.join(", ")}` };
}

async function runWhich(env) {
	const { FILE, parseRegistry, readFlagLine } = await import("./flags.mjs");
	const { pull_request: pr } = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
	const file = join(env.REPO_DIR, FILE);
	const { flags, say } = which({
		line: readFlagLine(pr.body),
		registry: existsSync(file) ? parseRegistry(readFileSync(file, "utf8")) : { flags: {}, errors: [] },
		scripts: JSON.parse(readFileSync(join(env.APP_DIR, "package.json"), "utf8")).scripts,
	});
	console.log(say);
	appendFileSync(env.GITHUB_OUTPUT, `flags=${JSON.stringify(flags)}\n`);
}

// --- run ------------------------------------------------------------------------------

/** How a run ended. A shell gives 126 and 127 for a command that it cannot start: no test failed there. */
const ended = ({ status, signal, error }) => error?.message ?? (signal ? `stopped by ${signal}` : `exit code ${status}`);
const testsFailed = ({ status }) => Number.isInteger(status) && ![0, 126, 127].includes(status);

/** Why this feature may not merge, or "" when its tests are fine. `run` gets "on" or "off". */
export function judge(name, run) {
	const on = run("on");
	if (on.status !== 0) return `The tests of ${name} do not pass with its flag on (${ended(on)}). A tester would find this in production: repair the feature, or its tests`;
	const off = run("off");
	if (off.status === 0) return `The tests of ${name} also pass with its flag off. So users would see the feature at once, or its tests ask for nothing that only the new version has, or ${SCRIPT} does not turn the flag on`;
	if (!testsFailed(off)) return `${SCRIPT} could not run with the flag of ${name} off (${ended(off)}), so it is not known whether its tests notice the flag`;
	return "";
}

function runTests(env) {
	const { FLAG: name, PM: pm } = env;
	const problem = judge(name, (state) => {
		const off = state === "off";
		const child = { ...env, CD_TEST_FLAG: name, CD_TEST_FLAG_STATE: state };
		// The failures with the flag off are what we want. They must not show as errors on the pull request.
		const token = randomUUID();
		if (off) delete child.GITHUB_STEP_SUMMARY;
		console.log(`::group::${name} is ${state}: its tests must ${off ? "FAIL" : "pass"}`);
		if (off) console.log(`::stop-commands::${token}`);
		const result = spawnSync(pm, ["run", SCRIPT], { stdio: "inherit", env: child });
		if (off) console.log(`\n::${token}::`);
		console.log(`\n::endgroup::\n${name} is ${state}: ${ended(result)}`);
		return result;
	});
	if (problem) {
		console.log(`::error title=Feature flags::${problem}`);
		process.exitCode = 1;
	} else console.log(`The tests of ${name} pass with its flag on and fail with it off.`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const command = { which: runWhich, run: runTests }[process.argv[2]];
	if (!command) throw new Error("usage: flag-tests.mjs which|run");
	try {
		await command(process.env);
	} catch (error) {
		console.log(`::error title=Feature flags::${error.message}`);
		process.exitCode = 1;
	}
}
