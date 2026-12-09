// cd-kit end-to-end self-test: run by ci.yml and deploy-cloudflare.yml as the
// sample project's scripts. Each stage checks that cd-kit handed over what a real
// project needs, the way GitHub actually runs the reusable workflows. The values
// are fake and public (cd-kit-self-test environment and repository variables).
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const stage = process.argv[2];
const failures = [];
const check = (ok, what) => {
	console.log(`${ok ? "ok  " : "FAIL"} ${stage}: ${what}`);
	if (!ok) failures.push(what);
};
const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// Every stage: repository variables reach the scripts (ci.yml and the deploy build).
check(process.env.CD_SELF_TEST_VAR === "from-repository", "repository variable CD_SELF_TEST_VAR is an environment variable");

if (stage === "deploy") {
	// Environment secrets, named by the caller as templates/cd.yml names them.
	check(process.env.CLOUDFLARE_API_TOKEN === "self-test-not-a-real-token", "CLOUDFLARE_API_TOKEN from the environment");
	check(process.env.SELF_TEST_SECRET === "line one\nline two", "CD_DEPLOY_SECRETS keys become variables (multi-line kept)");
	check(process.env.SELF_TEST_ENV_VAR === "from-environment", "environment variables reach the script");
	check(!("github_token" in process.env) && !("GITHUB_TOKEN" in process.env), "GITHUB_TOKEN is not exported under its own name");
	check(Boolean(process.env.DEPLOY_REF) && process.env.DEPLOY_SHA === git("rev-parse", "HEAD"), "DEPLOY_REF and DEPLOY_SHA describe the checkout");

	// A read-only GitHub token and git access to the repository, for scripts that
	// check whether the branch moved on (a private repository needs both).
	const token = process.env.GH_TOKEN ?? "";
	let limit = 0;
	if (token) {
		const res = await fetch(`${process.env.GITHUB_API_URL}/rate_limit`, { headers: { authorization: `Bearer ${token}` } });
		limit = res.ok ? (await res.json()).resources.core.limit : 0;
	}
	check(limit > 60, "GH_TOKEN authenticates against the GitHub API");
	let header = "";
	try {
		header = git("config", "--get-regexp", "^http\\..*\\.extraheader$");
	} catch {}
	check(header.includes("AUTHORIZATION"), "git has the token for the repository");
	let fetched = false;
	try {
		git("fetch", "--quiet", "origin", "main");
		fetched = git("rev-parse", "FETCH_HEAD").length === 40;
	} catch (error) {
		console.log(String(error.stderr ?? error.message));
	}
	check(fetched, "git fetch origin main works");
}

if (process.env.GITHUB_STEP_SUMMARY) {
	appendFileSync(process.env.GITHUB_STEP_SUMMARY, `self-test ${stage}: ${failures.length === 0 ? "all checks passed" : `FAILED: ${failures.join("; ")}`}\n`);
}
if (failures.length > 0) process.exit(1);
