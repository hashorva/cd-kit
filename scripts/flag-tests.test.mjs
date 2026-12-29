import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { judge, which } from "./flag-tests.mjs";
import { parseRegistry, readFlagLine } from "./flags.mjs";

const script = fileURLToPath(new URL("flag-tests.mjs", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "flag-tests-"));
after(() => rmSync(work, { recursive: true, force: true }));

const flag = (issue) => ({ what: "Something new", issue, try: "https://example.com/", shows: "something new" });
const registry = parseRegistry(JSON.stringify({ menu: flag(1), theme: flag(2) }));
const scripts = { "test:flag": "node flag.mjs" };
const named = (body, more = {}) => which({ line: readFlagLine(body), registry, scripts, ...more });

// --- which ----------------------------------------------------------------------------

test("the flags of the Flag: line are tested, each once", () => {
	assert.deepEqual(named("Flag: menu\n\nPart of #1").flags, ["menu"]);
	assert.deepEqual(named("**Flag:** `menu`, theme, menu").flags, ["menu", "theme"]);
});

test("a pull request without a flag tests nothing", () => {
	for (const body of ["Flag: none, a fix", "We talk about a flag here", "<!-- Flag: menu -->", "", null]) assert.deepEqual(named(body).flags, [], String(body));
});

test("a flag that this pull request removes has one version left, so it is not tested", () => {
	const { flags, say } = named("Flag: gone");
	assert.deepEqual(flags, []);
	assert.match(say, /gone: not in flags\.json any more/);
	assert.deepEqual(named("Flag: gone, menu").flags, ["menu"]);
});

test("without the script nothing runs, and the pull request says so", () => {
	for (const none of [{}, undefined]) {
		const { flags, say } = named("Flag: menu", { scripts: none });
		assert.deepEqual(flags, []);
		assert.match(say, /^::notice title=Feature flags::No test ran with menu turned on: package\.json has no script "test:flag"/);
	}
});

test("a flags.json that cannot be read fails, and does not look like nothing to test", () => {
	assert.throws(() => named("Flag: menu", { registry: parseRegistry("{") }), /not valid JSON/);
	assert.throws(() => named("Flag: menu", { registry: parseRegistry('{"menu":{}}') }), /flag menu/);
	assert.deepEqual(named("Flag: none, a fix", { registry: parseRegistry("{") }).flags, []);
});

// --- judge ----------------------------------------------------------------------------

const runs = (on, off) => {
	const seen = [];
	const problem = judge("menu", (state) => {
		seen.push(state);
		return state === "on" ? on : off;
	});
	return { problem, seen };
};
const exit = (status) => ({ status, signal: null });

test("tests that pass with the flag on and fail with it off are fine", () => {
	assert.deepEqual(runs(exit(0), exit(1)), { problem: "", seen: ["on", "off"] });
	assert.equal(runs(exit(0), exit(3)).problem, "");
});

test("a feature that is broken with its flag on is a problem, and the flag off is not tried", () => {
	const { problem, seen } = runs(exit(1), exit(1));
	assert.match(problem, /do not pass with its flag on \(exit code 1\)/);
	assert.deepEqual(seen, ["on"]);
	assert.match(runs({ status: null, signal: "SIGKILL" }, exit(1)).problem, /stopped by SIGKILL/);
	assert.match(runs({ status: null, error: new Error("spawn bun ENOENT") }, exit(1)).problem, /spawn bun ENOENT/);
});

test("tests that also pass with the flag off are a problem", () => {
	assert.match(runs(exit(0), exit(0)).problem, /also pass with its flag off/);
});

test("a run with the flag off that never started, or was stopped, proves nothing", () => {
	for (const off of [exit(126), exit(127), { status: null, signal: "SIGTERM" }, { status: null, error: new Error("spawn npm ENOENT") }]) {
		assert.match(runs(exit(0), off).problem, /could not run with the flag of menu off/);
	}
});

// --- as GitHub runs it -------------------------------------------------------------------

/** A repository whose feature is `code`, tested by a script that asks a flag store of its own. */
function repository(name, { feature = 'on("menu") ? "new menu" : "old"', tests = 'page().includes("new menu")', app = "." } = {}) {
	const dir = join(work, name);
	mkdirSync(join(dir, app), { recursive: true });
	writeFileSync(join(dir, "flags.json"), JSON.stringify({ menu: flag(1) }));
	writeFileSync(join(dir, app, "package.json"), JSON.stringify({ name: "app", scripts: { "test:flag": "node flag.mjs" } }));
	writeFileSync(join(dir, app, "flag.mjs"), `
import { existsSync } from "node:fs";
const { CD_TEST_FLAG, CD_TEST_FLAG_STATE, GITHUB_STEP_SUMMARY } = process.env;
const on = (name) => name === CD_TEST_FLAG && CD_TEST_FLAG_STATE === "on";
const page = () => ${feature};
console.log("::error::from the tests, " + CD_TEST_FLAG_STATE + ", summary " + Boolean(GITHUB_STEP_SUMMARY));
process.stdout.write("no line break at the end");
process.exit(${tests} ? 0 : 1);
`);
	return { dir, app: join(dir, app) };
}

const start = (command, { cwd, env, file = script }) =>
	spawnSync(process.execPath, [file, command], { cwd, encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: join(work, "summary"), ...env } });

test("which: reads the event, flags.json at the root and package.json in the working directory", () => {
	const { dir } = repository("which", { app: "web" });
	const event = join(work, "event.json");
	const output = join(work, "output");
	const ask = (body, app = "web") => {
		writeFileSync(event, JSON.stringify({ pull_request: { body } }));
		writeFileSync(output, "");
		const result = start("which", { cwd: dir, env: { GITHUB_EVENT_PATH: event, GITHUB_OUTPUT: output, REPO_DIR: ".", APP_DIR: app } });
		return { ...result, output: readFileSync(output, "utf8") };
	};
	assert.equal(ask("Flag: menu").output, 'flags=["menu"]\n');
	assert.equal(ask(null).output, "flags=[]\n");
	const broken = ask("Flag: menu", "nowhere");
	assert.equal(broken.status, 1);
	assert.match(broken.stdout, /::error title=Feature flags::.*package\.json/);
	rmSync(join(dir, "flags.json"));
	assert.equal(ask("Flag: menu").output, "flags=[]\n");
});

test("run: the script gets the flag and its state, and only the failures that count reach GitHub", () => {
	const { app } = repository("good");
	const { status, stdout } = start("run", { cwd: app, env: { FLAG: "menu", PM: "npm" } });
	assert.equal(status, 0, stdout);
	assert.match(stdout, /The tests of menu pass with its flag on and fail with it off\./);
	// With the flag on an annotation counts. With it off GitHub is told to take no commands until the token.
	const [on, off] = stdout.split("::group::menu is off");
	assert.match(on, /::error::from the tests, on, summary true/);
	assert.doesNotMatch(on, /stop-commands/);
	const token = /::stop-commands::(\S+)/.exec(off)[1];
	assert.ok(off.indexOf("::error::from the tests, off, summary false") > off.indexOf("::stop-commands::"));
	assert.ok(off.indexOf(`\n::${token}::\n`) > off.indexOf("::error::from the tests, off"), "commands work again, on a line of their own");
	assert.ok(off.indexOf("\n::endgroup::") > off.indexOf(`\n::${token}::`));
});

test("run: a feature that is broken when on, a test that is always green, and a flag that is never on all fail", () => {
	const cases = {
		"broken-feature": [{ feature: '"old"' }, /do not pass with its flag on \(exit code 1\)/],
		"empty-test": [{ tests: "true" }, /also pass with its flag off/],
		"visible-to-all": [{ feature: '"new menu"' }, /also pass with its flag off/],
	};
	for (const [name, [options, expected]] of Object.entries(cases)) {
		const { status, stdout } = start("run", { cwd: repository(name, options).app, env: { FLAG: "menu", PM: "npm" } });
		assert.equal(status, 1, name);
		assert.match(stdout, new RegExp(`\\n::error title=Feature flags::.*${expected.source}`), name);
	}
	const { status, stdout } = start("run", { cwd: work, env: { FLAG: "menu", PM: "no-such-manager" } });
	assert.equal(status, 1);
	assert.match(stdout, /ENOENT/);
});

test("run: also works from a folder behind a symlink, where doing nothing would look green", () => {
	const link = join(work, "link");
	symlinkSync(fileURLToPath(new URL(".", import.meta.url)), link);
	const { stdout } = start("run", { cwd: repository("linked").app, env: { FLAG: "menu", PM: "npm" }, file: join(link, "flag-tests.mjs") });
	assert.match(stdout, /pass with its flag on and fail with it off/);
	assert.equal(start("walk", { cwd: work }).status, 1);
});
