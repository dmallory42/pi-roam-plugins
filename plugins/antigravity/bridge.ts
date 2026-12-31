// Pi's own tools for `agy`, in the way `agy` supports: an MCP server it is told of when a conversation starts. `agy` can
// only start a program or call an address, so it starts one that passes lines to a socket here, in a folder only this
// user may open. Nothing listens on the network. A tool never runs here: each call becomes a call of Pi's tool in the
// chat (provider.ts), and waits for its result.

import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Json, record, text } from "./acp.ts";

/** The server's name, as `agy` shows it to the model. */
export const SERVER = "pi";
const WAIT = "wait";
/** `agy` gives up on a call after 3 minutes; one that takes longer is answered before, to be waited for again. */
const PATIENCE_MS = 170_000;

export type PiTool = { readonly name: string; readonly description: string; readonly parameters: unknown };
export type CallResult = { readonly content: readonly Json[]; readonly isError: boolean };

/** One call of a Pi tool, until its result is told. */
export class Call {
	readonly id: string;
	readonly name: string;
	readonly args: Json;
	result: CallResult | undefined;
	/** Whether `agy` has the result. */
	told = false;
	#settle!: () => void;
	readonly settled = new Promise<void>((resolve) => {
		this.#settle = resolve;
	});

	constructor(id: string, name: string, args: Json) {
		this.id = id;
		this.name = name;
		this.args = args;
	}

	answer(result: CallResult): void {
		if (this.result !== undefined) return;
		this.result = result;
		this.#settle();
	}
}

const words = (said: string, isError = false): CallResult => ({ content: [{ type: "text", text: said }], isError });

export class Bridge {
	readonly #patience: number;
	readonly #calls = new Map<string, Call>();
	readonly #sockets = new Set<Socket>();
	#tools: readonly PiTool[] = [];
	#take: (call: Call) => boolean = () => false;
	#opened: Promise<{ folder: string; server: Server }> | undefined;
	#next = 0;

	constructor(patience = PATIENCE_MS) {
		this.#patience = patience;
	}

	/** Who runs the calls: answers whether it takes one now. */
	onCall(take: (call: Call) => boolean): void {
		this.#take = take;
	}

	offer(tools: readonly PiTool[]): void {
		const changed = JSON.stringify(tools) !== JSON.stringify(this.#tools);
		this.#tools = tools;
		if (changed) for (const socket of this.#sockets) send(socket, { method: "notifications/tools/list_changed" });
	}

	/** What `agy` starts to reach this. */
	async server(): Promise<Json> {
		this.#opened ??= (async () => {
			const folder = await mkdtemp(join(tmpdir(), "pi-agy-"));
			const server = createServer((socket) => this.#serve(socket));
			await new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.listen(join(folder, "s"), resolve);
			});
			server.unref();
			return { folder, server };
		})();
		const { folder } = await this.#opened;
		const pass = "const s=require('net').connect(process.argv[1]);process.stdin.pipe(s).pipe(process.stdout)";
		return { name: SERVER, command: process.execPath, args: ["-e", pass, join(folder, "s")], env: [] };
	}

	/** Ends every call under way: its turn is over. */
	drop(): void {
		for (const call of this.#calls.values()) call.answer(words("Stopped.", true));
		this.#calls.clear();
	}

	/** The results `agy` stopped waiting for. */
	untold(): Call[] {
		return [...this.#calls.values()].filter((call) => call.result !== undefined && !call.told);
	}

	async close(): Promise<void> {
		this.drop();
		const opened = this.#opened;
		this.#opened = undefined;
		for (const socket of this.#sockets) socket.destroy();
		const found = await opened?.catch(() => undefined);
		found?.server.close();
		if (found !== undefined) await rm(found.folder, { recursive: true, force: true }).catch(() => {});
	}

	#serve(socket: Socket): void {
		this.#sockets.add(socket);
		const waiting = new Map<unknown, AbortController>();
		let rest = "";
		socket.setEncoding("utf8");
		socket.on("error", () => {});
		socket.on("close", () => {
			this.#sockets.delete(socket);
			for (const one of waiting.values()) one.abort();
		});
		socket.on("data", (chunk: string) => {
			const lines = (rest + chunk).split("\n");
			rest = lines.pop() ?? "";
			for (const line of lines) {
				let message: Json;
				try {
					message = record(JSON.parse(line));
				} catch {
					continue; // Not a message.
				}
				const { id, method } = message;
				const params = record(message.params);
				if (method === "notifications/cancelled") waiting.get(params.requestId)?.abort();
				if (id === undefined) continue;
				switch (method) {
					case "initialize":
						send(socket, {
							id,
							result: {
								protocolVersion: params.protocolVersion,
								capabilities: { tools: { listChanged: true } },
								serverInfo: { name: SERVER, title: "Pi Roam", version: "1" },
							},
						});
						break;
					case "ping":
						send(socket, { id, result: {} });
						break;
					case "tools/list":
						send(socket, { id, result: { tools: [...this.#tools.map(listed), WAIT_TOOL] } });
						break;
					case "tools/call": {
						const left = new AbortController();
						waiting.set(id, left);
						void this.#called(text(params.name), record(params.arguments), left.signal).then((result) => {
							waiting.delete(id);
							if (result !== undefined) send(socket, { id, result });
						});
						break;
					}
					default:
						send(socket, { id, error: { code: -32601, message: `Not supported: ${String(method)}` } });
				}
			}
		});
	}

	/** The result of a call, or how to wait for it; `undefined` once `agy` left. */
	async #called(name: string, args: Json, left: AbortSignal): Promise<CallResult | undefined> {
		let call: Call | undefined;
		if (name === WAIT) {
			call = this.#calls.get(text(args.call));
			if (call === undefined) return words("No call with this id is running.", true);
		} else {
			call = new Call(`p${++this.#next}`, name, args);
			this.#calls.set(call.id, call);
			if (!this.#take(call)) {
				this.#calls.delete(call.id);
				return words("Pi's tools can't be used now.", true);
			}
		}
		let late: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			call.settled,
			new Promise<void>((resolve) => {
				late = setTimeout(resolve, this.#patience);
				left.addEventListener("abort", () => resolve(), { once: true });
			}),
		]);
		clearTimeout(late);
		if (left.aborted) return undefined;
		if (call.result === undefined)
			return words(`Still running. Call the ${WAIT} tool of this server with {"call":"${call.id}"} for the result.`);
		call.told = true;
		this.#calls.delete(call.id);
		return call.result;
	}
}

const listed = ({ name, description, parameters }: PiTool) => ({ name, description, inputSchema: parameters });

const WAIT_TOOL = {
	name: WAIT,
	description: "Waits for a call of this server that was still running, and gives its result.",
	inputSchema: { type: "object", properties: { call: { type: "string" } }, required: ["call"] },
};

function send(socket: Socket, message: Json): void {
	if (socket.writable) socket.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}
