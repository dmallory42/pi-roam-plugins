// One `agy acp` process, spoken to in Google's supported way: the Agent Client Protocol, JSON-RPC lines over stdin and
// stdout. Nothing here reads, passes or stores a credential, and nothing here opens a network connection.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(record) : []);

/** The whole command line. Google's telemetry is off for every process Pi starts. */
export function agyCommand(): string[] {
	const installed = join(homedir(), ".local/bin/agy");
	return [existsSync(installed) ? installed : "agy", "acp", "--disable-telemetry"];
}

/** A running program's pipes. */
export type Pipe = {
	write(line: string): void;
	onOutput(handler: (chunk: string) => void): void;
	/** Settles once the program is gone; its last words on stderr. */
	readonly ended: Promise<string>;
	close(): void;
};

export class AcpError extends Error {
	readonly code: number;
	constructor(code: number, message: string) {
		super(message);
		this.code = code;
	}
}

const SIGNED_OUT = -32000;

/** Why it failed, saying what to do where that is known. */
export function explain(error: unknown): string {
	if (error instanceof AcpError && error.code === SIGNED_OUT)
		return "Antigravity isn't signed in. Run agy in a terminal, sign in, then send your message again.";
	const words = error instanceof Error ? error.message : String(error);
	return /ENOENT|not found|no such file/i.test(words) && /agy/.test(words)
		? "The agy command isn't installed on this Mac. See antigravity.google/docs/getting-started."
		: words;
}

export type AcpHandlers = {
	update(update: Json): void;
	/** Answers the chosen option's id; `undefined` cancels the action. */
	permission(params: Json): Promise<string | undefined>;
};

export class Acp {
	readonly #pipe: Pipe;
	readonly #handlers: AcpHandlers;
	readonly #waiting = new Map<number, { resolve(value: Json): void; reject(error: Error): void }>();
	#next = 0;
	#rest = "";
	#ended: string | undefined;

	constructor(pipe: Pipe, handlers: AcpHandlers) {
		this.#pipe = pipe;
		this.#handlers = handlers;
		pipe.onOutput((chunk) => this.#read(chunk));
		pipe.ended.then((words) => this.#end(`Antigravity stopped${words === "" ? "." : `: ${words.slice(-300)}`}`));
	}

	get open(): boolean {
		return this.#ended === undefined;
	}

	/** The handshake: files and commands stay Antigravity's own. Pi's other tools come with the conversation. */
	hello(): Promise<Json> {
		return this.request("initialize", {
			protocolVersion: 1,
			clientInfo: { name: "pi-roam", title: "Pi Roam", version: "0.1.0" },
			clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
		});
	}

	request(method: string, params: Json): Promise<Json> {
		if (this.#ended !== undefined) return Promise.reject(new Error(this.#ended));
		const id = ++this.#next;
		return new Promise((resolve, reject) => {
			this.#waiting.set(id, { resolve, reject });
			this.#send({ id, method, params });
		});
	}

	notify(method: string, params: Json): void {
		if (this.open) this.#send({ method, params });
	}

	close(): void {
		this.#end("Antigravity was closed.");
		this.#pipe.close();
	}

	#send(message: Json): void {
		this.#pipe.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
	}

	#read(chunk: string): void {
		const lines = (this.#rest + chunk).split("\n");
		this.#rest = lines.pop() ?? "";
		for (const line of lines) {
			let message: Json;
			try {
				message = record(JSON.parse(line));
			} catch {
				continue; // Not a message.
			}
			this.#take(message);
		}
	}

	#take({ id, method, params, result, error }: Json): void {
		if (method === "session/update") {
			this.#handlers.update(record(record(params).update));
			return;
		}
		if (method === "session/request_permission") {
			const answer = (option: string | undefined) => {
				const outcome = option === undefined ? { outcome: "cancelled" } : { outcome: "selected", optionId: option };
				if (this.open) this.#send({ id, result: { outcome } });
			};
			this.#handlers.permission(record(params)).then(answer, () => answer(undefined));
			return;
		}
		if (typeof method === "string") {
			if (id !== undefined) this.#send({ id, error: { code: -32601, message: `Not supported: ${method}` } });
			return;
		}
		const waiting = this.#waiting.get(Number(id));
		this.#waiting.delete(Number(id));
		if (error === undefined) waiting?.resolve(record(result));
		else {
			const { code, message } = record(error);
			waiting?.reject(new AcpError(Number(code), text(message) || "Antigravity refused the request."));
		}
	}

	#end(why: string): void {
		if (this.#ended !== undefined) return;
		this.#ended = why;
		for (const { reject } of this.#waiting.values()) reject(new Error(why));
		this.#waiting.clear();
	}
}
