// Makes the features page quicker: a filter, a switch or a link changes the page in place. Without this script
// each of them loads the page again, and everything still works.

const parts = (root) => new Map([...root.querySelectorAll("[data-part]")].map((node) => [node.dataset.part, node]));
let latest = 0;

/** Puts the new parts in place of the old ones. While somebody filters, the fields stay as they are. */
function put(text, filtering) {
	const next = new DOMParser().parseFromString(text, "text/html");
	const [now, then] = [parts(document), parts(next)];
	// Without all of its parts it is another page, such as the sign-in.
	if (!then.has("main") || !then.has("mine")) return false;
	const focus = document.activeElement?.id;
	for (const [name, node] of now) {
		if (filtering ? name === "main" : node.parentElement.closest("[data-part]")) continue;
		const fresh = then.get(name);
		if (fresh) node.replaceWith(document.adoptNode(fresh));
	}
	document.title = next.title;
	if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
	return true;
}

/** The part of a page that comes later: what the site itself answers. Without it, the page is still whole. */
async function load() {
	const node = document.querySelector("[data-load]");
	if (!node) return;
	const answer = await fetch(node.dataset.load).then((response) => response.text()).catch(() => "");
	const fresh = parts(new DOMParser().parseFromString(answer, "text/html")).get("proof");
	if (fresh) node.replaceWith(document.adoptNode(fresh));
	else node.textContent = "The site could not be asked. Update asks again.";
}
load();

/** What came back instead of the page: a question before a release, or why nothing was changed. */
function putMessage(text) {
	const said = new DOMParser().parseFromString(text, "text/html").querySelector(".message");
	if (!said) return false;
	document.querySelector("main").replaceChildren(document.adoptNode(said));
	document.querySelector("main button, main a")?.focus();
	scrollTo(0, 0);
	return true;
}

async function go(url, { body, keep, filtering, fresh, quiet } = {}) {
	const turn = ++latest;
	try {
		// "no-store" also tells the page to ask Flagship again, and not to reuse the answer of a moment ago.
		const response = await fetch(url, { ...(body && { method: "POST", body }), ...(fresh && { cache: "no-store" }) });
		const text = await response.text();
		if (turn !== latest) return;
		if (!put(text, filtering)) {
			if (body && putMessage(text)) return;
			throw new Error("not this page");
		}
		tellTime();
		arrive();
		if (!filtering) load();
		if (!body) history[keep ? "replaceState" : "pushState"](null, "", url);
		if (!body && !keep) scrollTo(0, 0);
	} catch {
		if (quiet) return; // the time on the page says how old it is
		if (body) location.reload();
		else location.assign(url);
	}
}

const viewOf = (form) => {
	const query = new URLSearchParams([...new FormData(form)].filter(([, value]) => value));
	return `${form.getAttribute("action")}${query.size > 0 ? `?${query}` : ""}`;
};

document.addEventListener("submit", (event) => {
	const form = event.target;
	if (form.matches("[data-filter]")) go(viewOf(form), { keep: true, filtering: true });
	else if (form.matches("[data-swap]")) {
		const body = new URLSearchParams(new FormData(form, event.submitter));
		for (const button of form.querySelectorAll("button")) button.setAttribute("aria-busy", "true");
		go(form.getAttribute("action"), { body });
	} else return;
	event.preventDefault();
});

let typing;
document.addEventListener("input", (event) => {
	const form = event.target.closest("[data-filter]");
	if (!form) return;
	clearTimeout(typing);
	typing = setTimeout(() => go(viewOf(form), { keep: true, filtering: true }), event.target.type === "search" ? 150 : 0);
});

document.addEventListener("click", (event) => {
	const link = event.target.closest("a[data-swap]");
	if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
	event.preventDefault();
	if ("fresh" in link.dataset) update(link);
	else go(link.getAttribute("href"));
});

// --- how old it is ----------------------------------------------------------------------------

/** "3 min ago", and the full time by the person's own clock. */
function tellTime() {
	for (const node of document.querySelectorAll("time[data-ago]")) {
		const at = new Date(node.dateTime);
		const minutes = Math.floor((Date.now() - at) / 60_000);
		const clock = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
		node.title = at.toLocaleString();
		node.textContent = minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ago, at ${clock}` : at.toLocaleDateString([], { day: "numeric", month: "short" });
	}
}
tellTime();
setInterval(tellTime, 20_000);

/** A change is on its way for a minute. When that is over, the page says so by itself. */
let arrival;
function arrive() {
	clearTimeout(arrival);
	const left = [...document.querySelectorAll("[data-arrives]")].map((node) => Number(node.dataset.arrives));
	if (left.length > 0) arrival = setTimeout(() => update(document.getElementById("update"), true), Math.max(...left) + 500);
}
arrive();

function update(button, quiet) {
	button?.setAttribute("aria-busy", "true");
	return go(location.pathname + location.search, { keep: true, fresh: true, quiet });
}

// Somebody comes back to this tab, for example from the site: the page is current again by itself.
const OLD = 30_000;
document.addEventListener("visibilitychange", () => {
	const read = document.querySelector(".updated time");
	if (document.hidden || !read || Date.now() - new Date(read.dateTime) < OLD) return;
	if (document.activeElement?.matches("input, select")) return; // they are choosing something
	update(null, true);
});

addEventListener("popstate", () => go(location.pathname + location.search, { keep: true }));

document.addEventListener("keydown", (event) => {
	if (event.key !== "/" || event.target.closest("input, select, textarea")) return;
	const search = document.getElementById("q");
	if (search) event.preventDefault();
	search?.focus();
});

// --- the chart: what each day holds, by pointer and by arrow keys ---------------------------

let tip;
function tell(column) {
	document.querySelector(".columns .at")?.classList.remove("at");
	tip?.remove();
	tip = null;
	if (!column) return;
	column.classList.add("at");
	tip = document.createElement("div");
	tip.className = "tip";
	tip.textContent = column.dataset.tip;
	document.body.append(tip);
	const [at, own] = [column.getBoundingClientRect(), tip.getBoundingClientRect()];
	tip.style.left = `${Math.min(Math.max(8, at.x + at.width / 2 - own.width / 2), innerWidth - own.width - 8)}px`;
	tip.style.top = `${Math.max(8, at.y - own.height - 8)}px`;
}
document.addEventListener("pointerover", (event) => tell(event.target.closest?.("[data-tip]")));
document.addEventListener("focusout", () => tell(null));
addEventListener("scroll", () => tell(null), { passive: true });
document.addEventListener("keydown", (event) => {
	const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
	const chart = event.target.closest("[data-chart]");
	if (!step || !chart) return;
	event.preventDefault();
	const columns = [...chart.querySelectorAll("[data-tip]")];
	const now = columns.findIndex((column) => column.classList.contains("at"));
	tell(columns[now < 0 ? columns.length - 1 : Math.min(columns.length - 1, Math.max(0, now + step))]);
});
