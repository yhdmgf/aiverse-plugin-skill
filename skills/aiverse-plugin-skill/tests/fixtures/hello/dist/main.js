"use strict";

const readline = require("node:readline");

const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");

const handlers = {
	"tools.echo": async (args) => ({ message: `Hello, ${args.name || "world"}!` }),
};

readline.createInterface({ input: process.stdin }).on("line", (line) => {
	let message;
	try {
		message = JSON.parse(line);
	} catch {
		return;
	}
	if (!message || typeof message.method !== "string" || message.id == null) return;
	const handler = handlers[message.params?.handler];
	if (!handler) {
		send({
			jsonrpc: "2.0",
			id: message.id,
			error: { code: "HANDLER_NOT_FOUND", message: message.params?.handler },
		});
		return;
	}
	Promise.resolve()
		.then(() => handler(message.params.args || {}))
		.then(
			(result) => send({ jsonrpc: "2.0", id: message.id, result: result ?? null }),
			(error) =>
				send({
					jsonrpc: "2.0",
					id: message.id,
					error: { code: error.code || "PLUGIN_ERROR", message: String(error.message || error) },
				}),
		);
});
