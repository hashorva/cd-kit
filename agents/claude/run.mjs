#!/usr/bin/env node
// The AI fixer's default agent: Claude Code. It keeps the contract any other agent keeps (README,
// "Another AI"): it starts in the pull request's checkout, edits files there, writes its last
// message to CD_FIXER_SUMMARY_FILE, and exits 0.
//
// --restricted is what makes it safe to give it release notes and logs that strangers wrote: no
// commands, no web, no settings or hooks from the checkout, and file tools that refuse every path
// outside it, so the login in this process stays out of reach. tests/ai-fixer.sh checks it against
// the pinned version.
//
// Env: CD_FIXER_PROMPT_FILE, CD_FIXER_SUMMARY_FILE, CD_FIXER_COST_FILE, CD_FIXER_MODEL, and
// ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TOOLS = "Read,Grep,Glob,Edit,Write";
/** Dollars at API prices for one round, and a try has at most three; a stop for a run that goes in circles. */
const MAX_COST = "2";

const { ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN, ...rest } = process.env;
const env = {
	...rest,
	CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
	// With both set, the API key wins; an empty one would still count as a login.
	...(ANTHROPIC_API_KEY ? { ANTHROPIC_API_KEY } : { CLAUDE_CODE_OAUTH_TOKEN }),
};

const claude = fileURLToPath(new URL("node_modules/.bin/claude", import.meta.url));
const args = ["-p", "--restricted", "--strict-mcp-config", "--tools", TOOLS, "--allowedTools", TOOLS, "--permission-mode", "dontAsk"];
args.push("--model", env.CD_FIXER_MODEL || "opus", "--max-budget-usd", MAX_COST, "--no-session-persistence", "--output-format", "json");
const run = spawnSync(claude, args, {
	env,
	input: readFileSync(env.CD_FIXER_PROMPT_FILE, "utf8"),
	encoding: "utf8",
	stdio: ["pipe", "pipe", "inherit"],
	maxBuffer: 64 * 1024 * 1024,
});

let result = null;
try {
	result = JSON.parse(run.stdout);
} catch {}
if (run.error || run.status !== 0 || !result || result.is_error || result.subtype !== "success") {
	const why = run.error?.message ?? result?.result ?? result?.subtype ?? `exit status ${run.status}`;
	console.log(`::error title=ai-fixer::Claude did not finish: ${String(why).replace(/\s+/g, " ").slice(0, 500)}`);
	process.exit(1);
}
writeFileSync(env.CD_FIXER_SUMMARY_FILE, String(result.result ?? ""));
if (env.CD_FIXER_COST_FILE) writeFileSync(env.CD_FIXER_COST_FILE, String(result.total_cost_usd ?? ""));
console.log(`Claude finished in ${result.num_turns} turns, $${Number(result.total_cost_usd ?? 0).toFixed(2)} at API prices.`);
