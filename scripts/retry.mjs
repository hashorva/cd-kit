// Used by the scripts and, without Node, by the features page.

/** What went wrong, in one line. `fetch` only says "fetch failed", and keeps the reason in `cause`. */
export function message(error) {
	if (!(error instanceof Error)) return String(error);
	// A DOMException has a number as its code, which tells nobody anything. OpenSSL ends its messages with a new line.
	const code = typeof error.cause?.code === "string" ? error.cause.code : "";
	const text = typeof error.cause?.message === "string" ? error.cause.message.replace(/\s+/g, " ").trim() : "";
	const why = text.includes(code) ? text : [code, text].filter(Boolean).join(": ");
	return !why || error.message.includes(why) ? error.message : `${error.message} (${why})`;
}

/**
 * Tries `fn` again on a server error, a rate limit or a lost connection: GitHub answers HTTP 500
 * now and then, and a move left undone strands the pull request. Other errors are final.
 */
export async function retry(fn, { attempts = 3, delayMs = 2000 } = {}) {
	for (let attempt = 1; ; attempt++) {
		try {
			return await fn();
		} catch (error) {
			const status = Number(error?.status) || 0;
			const final = status !== 0 && status < 500 && status !== 429;
			if (final || attempt >= attempts) throw error;
			await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
		}
	}
}
