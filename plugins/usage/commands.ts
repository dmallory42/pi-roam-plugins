// Reads usage limits from the claude, codex and agy CLIs, using the sign-in each one already has.
// None of these commands send a prompt to a model, so they use no quota.
//
// The Claude and Codex requests are based on Edgardo Yoliani's Usage plugin (MIT, see LICENSE).

import { type ChildProcess, spawn } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import type { AgentId, Problem } from "./contract.ts";
import { claudeLimits, codexLimits, googleLimits, type Limits } from "./limits.ts";

export class UsageError extends Error {
	readonly problem: Problem;
	constructor(problem: Problem, words: string) {
		super(words);
		this.problem = problem;
	}
}

type Message = { readonly [key: string]: unknown };
type Talk = {
	readonly command: string;
	readonly args: readonly string[];
	/** Messages to send when the command starts, one line of JSON each. */
	readonly first?: readonly Message[];
	/** Handles a line of output. Returns the next messages to send, or the limits when they arrive. */
	readonly hear: (
		message: Message,
	) => { readonly send: readonly Message[] } | { readonly done: Limits | undefined } | undefined;
};

const TIMEOUT_MS = 30_000;
/** Apps opened from the Dock do not have these folders on their PATH. */
const PLACES = [join(homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
const SIGNED_OUT = /sign in|log ?in|logged out|unauthenticated|unauthorized|authentication required/i;

const claudeAsks = (request_id: string, request: object): Message => ({ type: "control_request", request_id, request });

const TALKS: Readonly<Record<AgentId, Talk>> = {
	claude: {
		command: "claude",
		// Skip the user's settings, hooks and MCP servers, and don't save a session.
		args: [
			"-p",
			"--input-format=stream-json",
			"--output-format=stream-json",
			"--verbose",
			"--no-session-persistence",
			"--strict-mcp-config",
			"--setting-sources=",
		],
		first: [claudeAsks("hello", { subtype: "initialize" })],
		hear: ({ type, response }) => {
			if (type !== "control_response") return undefined;
			const said = response as { request_id?: string; subtype?: string; error?: string; response?: unknown };
			if (said.subtype !== "success") throw new UsageError("failed", said.error ?? "claude refused");
			if (said.request_id === "hello")
				// Skips a slow scan of past conversations.
				return { send: [claudeAsks("usage", { subtype: "get_usage", skip_behaviors: true })] };
			return { done: claudeLimits(said.response) };
		},
	},
	codex: {
		command: "codex",
		args: ["app-server"],
		first: [
			{
				id: 1,
				method: "initialize",
				params: { clientInfo: { name: "pi_roam_usage", title: "Usage", version: "0.1.0" } },
			},
		],
		hear: ({ id, error, result }) => {
			if (error != null) throw problemOf(String((error as { message?: unknown }).message ?? "codex refused"));
			if (id === 1) return { send: [{ method: "initialized" }, { id: 2, method: "account/rateLimits/read" }] };
			return id === 2 ? { done: codexLimits(result) } : undefined;
		},
	},
	google: {
		command: "agy",
		args: ["usage", "--json"],
		hear: (message) => ("status" in message ? { done: googleLimits(message) } : undefined),
	},
};

const problemOf = (words: string) => new UsageError(SIGNED_OUT.test(words) ? "signed-out" : "failed", words);

/** Reads the limits for one service. Rejects with a `UsageError`. */
export function readPlan(agent: AgentId, timeoutMs = TIMEOUT_MS): Promise<Limits> {
	const { command, args, first, hear } = TALKS[agent];
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, {
			// Run outside any project so its config isn't loaded.
			cwd: tmpdir(),
			env: { ...process.env, PATH: [process.env.PATH ?? "", ...PLACES].join(delimiter), NO_COLOR: "1" },
			stdio: ["pipe", "pipe", "pipe"],
			// Start a new process group so any child processes can be stopped too.
			detached: true,
		});
		let errors = "";
		let settled = false;
		const settle = (finish: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			end(child);
			finish();
		};
		const fail = (error: UsageError) => settle(() => reject(error));
		const timer = setTimeout(() => fail(new UsageError("failed", `${command} took too long`)), timeoutMs);
		child.on("error", (error: NodeJS.ErrnoException) =>
			fail(new UsageError(error.code === "ENOENT" ? "missing" : "failed", error.message)),
		);
		child.on("close", () => fail(problemOf(errors.trim().split("\n").at(-1) || `${command} returned no output`)));
		child.stderr.setEncoding("utf8").on("data", (text: string) => {
			errors = (errors + text).slice(-4_000);
		});
		child.stdin.on("error", () => {}); // The close handler reports the error.
		const send = (messages: readonly Message[]) => {
			for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
		};
		createInterface({ input: child.stdout }).on("line", (line) => {
			if (settled) return;
			try {
				const message: unknown = JSON.parse(line);
				if (typeof message !== "object" || message === null) return;
				const next = hear(message as Message);
				if (next === undefined) return;
				if ("send" in next) return send(next.send);
				const { done } = next;
				if (done === undefined) fail(new UsageError("failed", `${command} returned no limits`));
				else settle(() => resolve(done));
			} catch (error) {
				if (error instanceof SyntaxError) return; // Not every line is JSON.
				fail(error instanceof UsageError ? error : new UsageError("failed", String(error)));
			}
		});
		if (first === undefined) child.stdin.end();
		else send(first);
	});
}

function end(child: ChildProcess): void {
	if (child.pid === undefined || child.exitCode !== null) return;
	try {
		process.kill(-child.pid, "SIGTERM");
	} catch {
		// The process has already exited.
	}
}
