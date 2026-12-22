// A scripted stand-in for Anthropic's API: it answers with the next tool call of SCRIPT (JSON,
// [[tool, input], ...]), then with a last message, and writes to OUT what it was offered and told.
// tests/ai-fixer.sh runs the pinned Claude Code against it, to see what --restricted refuses.
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";

const script = JSON.parse(process.env.SCRIPT);
const seen = { tools: [], auth: [], results: {} };
let turn = 0;
const server = createServer((req, res) => {
	let raw = "";
	req.on("data", (chunk) => {
		raw += chunk;
	});
	req.on("end", () => {
		if (process.env.FAIL) return res.writeHead(401, { "content-type": "application/json" }).end('{"type":"error","error":{"type":"authentication_error","message":"no such login"}}');
		if (!req.url.startsWith("/v1/messages") || req.url.includes("count_tokens")) return res.writeHead(200, { "content-type": "application/json" }).end('{"input_tokens":1}');
		const body = JSON.parse(raw);
		seen.auth.push(req.headers["x-api-key"] ?? req.headers.authorization ?? "none");
		let step = null;
		if (body.tools?.length) {
			seen.tools = body.tools.map((t) => t.name).sort();
			const blocks = body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
			for (const b of blocks) if (b.type === "tool_result") seen.results[b.tool_use_id] = { refused: Boolean(b.is_error), text: JSON.stringify(b.content).slice(0, 400) };
			step = script[turn++] ?? null;
		}
		writeFileSync(process.env.OUT, JSON.stringify(seen));
		const block = step ? { type: "tool_use", id: `call${turn - 1}`, name: step[0], input: {} } : { type: "text", text: "" };
		const delta = step ? { type: "input_json_delta", partial_json: JSON.stringify(step[1]) } : { type: "text_delta", text: "Fixed: old() is fresh() now." };
		res.writeHead(200, { "content-type": "text/event-stream" });
		const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
		event("message_start", { message: { id: `m${turn}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1 } } });
		event("content_block_start", { index: 0, content_block: block });
		event("content_block_delta", { index: 0, delta });
		event("content_block_stop", { index: 0 });
		event("message_delta", { delta: { stop_reason: step ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } });
		event("message_stop", {});
		res.end();
	});
});
server.listen(0, "127.0.0.1", () => writeFileSync(`${process.env.OUT}.port`, String(server.address().port)));
