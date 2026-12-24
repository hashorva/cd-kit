#!/usr/bin/env node
// Prepares the features page (panel/worker.mjs) for wrangler, in flags.yml (experimental). The page gets what
// flags.mjs read from GitHub, and a token that can only read the flags: who has a feature is asked when somebody
// opens the page.
//
// Its private key is made here once, when the Worker has none, and goes to Cloudflare as a secret with the
// deploy. It is kept nowhere else: delete the Worker, and the next run makes a new one.
//
//   build  (or nothing) prepares it
//   visit  asks whether it is up, and closed to strangers. Needs PANEL and GITHUB_REPOSITORY only
//
// Env: PANEL (its address), FEATURES (the file flags.mjs wrote), OUT (a directory), GITHUB_REPOSITORY,
//      CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, FLAGS_APP, FLAGS_READ_TOKEN, CLOUDFLARE_API_URL (tests).

import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { message, retry } from "./ai-review.mjs";

const PAGE = join(dirname(fileURLToPath(import.meta.url)), "..", "panel");

/** `features.example.com`, however it was written, and the domain whose browsers it can tell something. */
export function address(panel) {
	const host = String(panel).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
	const domain = host.split(".").slice(1).join(".");
	if (!/^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/.test(host)) throw new Error(`CD_FLAGS_PANEL is "${panel}". It must be an address under the site's domain, for example features.example.com`);
	if (/(^|\.)(workers|pages)\.dev$/.test(domain)) throw new Error(`CD_FLAGS_PANEL is "${panel}". A browser shares nothing between two ${domain} addresses, so the site needs a domain of its own`);
	return { host, domain };
}

export const workerName = (repository) => `${repository.split("/")[1].toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50)}-features`;

/** What the page shows. A browser only takes its cookie to addresses of the domain. */
export function content({ host, domain }, data) {
	const away = (address) => {
		const { hostname } = new URL(address);
		return hostname !== domain && !hostname.endsWith(`.${domain}`);
	};
	return { ...data, host, domain, features: data.features.map((f) => (f.planned ? f : { ...f, away: away(f.try) })) };
}

/** What Cloudflare has at this path of the account's Workers, or null. */
const cloudflare = (env, path) => retry(async () => {
	const url = `${env.CLOUDFLARE_API_URL || "https://api.cloudflare.com/client/v4"}/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers${path}`;
	const response = await fetch(url, { headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` } });
	if (response.status === 404) return null;
	if (!response.ok) throw Object.assign(new Error(`Cloudflare: HTTP ${response.status} for ${path.split("?")[0]}${[401, 403].includes(response.status) ? " (CLOUDFLARE_API_TOKEN must be able to deploy Workers)" : ""}`), { status: response.status });
	return (await response.json()).result;
});

/**
 * In CI, wrangler takes an address over from whatever has it, without a question. One wrong word in
 * CD_FLAGS_PANEL would take the site down, so an address that is in use is refused here.
 */
export async function claim({ host, domain }, name, { attached, find = lookup }) {
	const owner = attached.find((d) => d.hostname === host)?.service;
	if (owner === name) return;
	if (owner) throw new Error(`${host} is the address of the Worker ${owner}. Choose another for CD_FLAGS_PANEL`);
	const answers = (address) => find(address).then(() => true, (error) => {
		if (["ENOTFOUND", "ENODATA"].includes(error.code)) return false;
		throw new Error(`Could not check whether ${host} is free: ${error.message}`);
	});
	// Where every address answers, because of a wildcard record, an answer says nothing.
	if ((await answers(host)) && !(await answers(`cd-kit-${crypto.randomUUID().slice(0, 8)}.${domain}`))) {
		throw new Error(`${host} is in use: it has a DNS record. Choose another for CD_FLAGS_PANEL, or delete the record if nothing needs it`);
	}
}

export async function build(env, { find } = {}) {
	const place = address(env.PANEL);
	const name = workerName(env.GITHUB_REPOSITORY);
	const data = content(place, JSON.parse(readFileSync(env.FEATURES, "utf8")));
	for (const feature of data.features.filter((f) => f.away)) console.log(`::warning title=Features page::${feature.name}: ${feature.try} is not on ${place.domain}, so nobody can turn it on there`);

	const kept = await cloudflare(env, `/scripts/${name}/secrets`);
	// The page is never deployed without its key.
	if (kept && !kept.some((secret) => secret.name === "SIGNING_KEY")) throw new Error(`The account has a Worker named ${name} that is not this page. Rename or delete it`);
	await claim(place, name, { attached: (await cloudflare(env, `/domains?hostname=${place.host}`)) ?? [], find });

	mkdirSync(env.OUT, { recursive: true });
	const write = (file, text, options) => writeFileSync(join(env.OUT, file), text, options);
	write("data.json", JSON.stringify(data));
	const [style, script] = ["style.css", "page.js"].map((file) => readFileSync(join(PAGE, file), "utf8"));
	write("assets.json", JSON.stringify({ style, script, version: createHash("sha256").update(script).digest("hex").slice(0, 12) }));
	write("index.mjs", `import { handle } from ${JSON.stringify(join(PAGE, "worker.mjs"))};
import assets from "./assets.json";
import data from "./data.json";
export default { fetch: (request, env, ctx) => handle(request, env, ctx, data, assets) };
`);
	write("wrangler.json", JSON.stringify({
		name,
		main: "index.mjs",
		compatibility_date: "2026-12-01",
		// It visits the site as a browser does. Without this, an address of the same zone goes past the Worker there.
		compatibility_flags: ["global_fetch_strictly_public"],
		// Its own address is the only way in, so nothing goes around Cloudflare Access.
		workers_dev: false,
		preview_urls: false,
		routes: [{ pattern: place.host, custom_domain: true }],
		vars: { FLAGS_APP: env.FLAGS_APP, CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID },
	}, null, 2));

	const secrets = { FLAGS_TOKEN: env.FLAGS_READ_TOKEN };
	if (!kept) {
		const { privateKey } = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
		const { kty, crv, x, d } = await crypto.subtle.exportKey("jwk", privateKey);
		secrets.SIGNING_KEY = JSON.stringify({ kty, crv, x, d });
		console.log(`::notice title=Features page::New key. The public key for the application is ${x}`);
	}
	write("secrets.json", JSON.stringify(secrets), { mode: 0o600 });
	console.log(`${name}: ${data.features.length} feature(s), at https://${place.host}`);
}

/**
 * Is the page up, and closed to strangers? Asked after every run, so at least once a day. A new address needs a
 * few minutes until it answers.
 */
export async function visit(env, { get = fetch, attempts = 8, delayMs = 15_000 } = {}) {
	const { host } = address(env.PANEL);
	const url = `https://${host}/`;
	let why = "";
	for (let i = 0; i < attempts; i++) {
		if (i > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
		try {
			const response = await get(url, { redirect: "manual", headers: { "user-agent": "cd-kit" }, signal: AbortSignal.timeout(10_000) });
			const to = response.headers.get("location") ?? "";
			if (response.status >= 300 && response.status < 400 && /\/cdn-cgi\/access\//.test(to)) return `${url} is up, and asks who you are`;
			if (response.status === 401) return `${url} is up, and asks who you are`;
			if (response.status === 403) {
				if (!/only behind Cloudflare Access/.test(await response.text())) return `${url} is up, and refuses strangers`;
				console.log(`::warning title=Features page::Nobody can open ${url} yet: Cloudflare Access is not in front of it. In the Cloudflare dashboard, open Workers & Pages, ${workerName(env.GITHUB_REPOSITORY)}, then Access, and choose who may sign in`);
				return `${url} is up, and closed to everybody`;
			}
			if (response.status === 200) throw Object.assign(new Error(`${url} is open to everybody: it answers without a sign-in. Put Cloudflare Access in front of it`), { final: true });
			why = `it answers ${response.status}${to && `, to ${to.split("?")[0]}`}`;
		} catch (error) {
			if (error.final) throw error;
			why = message(error);
		}
	}
	throw new Error(`${url} does not work: ${why}`);
}

const COMMANDS = { build, visit };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const command = COMMANDS[process.argv[2] ?? "build"];
	Promise.resolve(command(process.env)).then((said) => said && console.log(said)).catch((error) => {
		console.log(`::error title=Features page::${message(error)}`);
		process.exitCode = 1;
	});
}
