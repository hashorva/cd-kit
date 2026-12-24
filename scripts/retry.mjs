// Used by the scripts and, without Node, by the features page.

export const message = (error) => (error instanceof Error ? error.message : String(error));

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
