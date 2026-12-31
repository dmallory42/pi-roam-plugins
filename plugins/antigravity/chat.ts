// One conversation with Antigravity: its `agy` process, the turn under way, and what the turn says and does, in order.

import { Acp, AcpError, explain, type Json, list, type Pipe, record, text } from "./acp.ts";
import { type Bridge, type Call, SERVER } from "./bridge.ts";
import type { StepKind } from "./contract.ts";
import { changes, instructions, type PiSide } from "./pi-side.ts";

/** How long a stopped turn may take to end before its process is closed. */
const STOP_MS = 4_000;

export type Ask = {
	readonly title: string;
	readonly detail: string;
	readonly options: readonly { readonly id: string; readonly name: string; readonly allows: boolean }[];
	answer(option: string | undefined): void;
};

/** One thing Antigravity does: a command, an edit, a read. */
export class Step {
	readonly key: string;
	title = "Antigravity step";
	kind: StepKind = "other";
	output = "";
	state: "running" | "done" | "failed" = "running";
	ask: Ask | undefined;
	/** Stops the whole turn it belongs to. */
	readonly stop: () => Promise<void>;
	readonly #watchers = new Set<() => void>();

	constructor(key: string, stop: () => Promise<void>) {
		this.key = key;
		this.stop = stop;
	}

	changed(): void {
		for (const watcher of [...this.#watchers]) watcher();
	}

	/** Resolves once it ended or asks something. */
	async settled(signal?: AbortSignal): Promise<void> {
		while (this.state === "running" && this.ask === undefined) {
			signal?.throwIfAborted();
			await new Promise<void>((resolve) => {
				const go = () => {
					this.#watchers.delete(go);
					signal?.removeEventListener("abort", go);
					resolve();
				};
				this.#watchers.add(go);
				signal?.addEventListener("abort", go, { once: true });
			});
		}
	}
}

/** What ends an answer: a step of Antigravity's own, or a call of one of Pi's tools. */
export type Act = { readonly kind: "step"; readonly step: Step } | { readonly kind: "call"; readonly call: Call };

export type TurnEvent =
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "thinking"; readonly text: string }
	| Act
	| { readonly kind: "end"; readonly error?: string; readonly stopped?: boolean };

export type Choice = { readonly model: string; readonly level: string | undefined; readonly ask: boolean };

const KINDS: Record<string, StepKind> = {
	read: "read",
	edit: "edit",
	delete: "edit",
	move: "edit",
	execute: "run",
	search: "search",
	fetch: "search",
};

/** Lines taken out and put in, as a short diff: what the two texts share at both ends is left out. */
export function diff(before: string, after: string): string {
	const a = before.split("\n");
	const b = after.split("\n");
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let end = 0;
	while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++;
	return [
		...a.slice(Math.max(0, start - 2), start).map((line) => ` ${line}`),
		...a.slice(start, a.length - end).map((line) => `-${line}`),
		...b.slice(start, b.length - end).map((line) => `+${line}`),
		...a.slice(a.length - end, a.length - end + 2).map((line) => ` ${line}`),
	].join("\n");
}

const relative = (path: string, folder: string) => {
	const at = path.indexOf(`${folder}/`);
	return at < 0 ? path : path.slice(at + folder.length + 1);
};

/** What `agy` says of a tool call, in words for a step. Fields it leaves out stay as they were. */
export function describe(step: Step, update: Json, folder: string): void {
	const input = record(update.rawInput);
	step.kind = KINDS[text(update.kind)] ?? step.kind;
	const path = text(list(update.locations)[0]?.path);
	const command = text(input.CommandLine);
	if (command !== "") step.title = command;
	else if (path !== "") step.title = relative(path, folder);
	else if (text(update.title) !== "") step.title = text(update.title);
	const said = list(update.content).map((one) =>
		one.type === "diff" ? diff(text(one.oldText), text(one.newText)) : text(record(one.content).text),
	);
	if (said.length > 0) {
		step.output = said
			.join("\n")
			.replace(/^Command exited with code \d+\.\s*(?:Command output:\n)?/, "")
			.replaceAll("\r\n", "\n")
			.trimEnd();
	}
	const code = record(update.rawOutput).exit_code;
	if (update.status === "failed" || (update.status === "completed" && typeof code === "number" && code !== 0))
		step.state = "failed";
	else if (update.status === "completed") step.state = "done";
}

const NO_PI: PiSide = { sections: new Map(), tools: [] };
/** Where `agy` writes down what Pi's tools take, for the model to read before it calls one. */
const NOTES = `/antigravity-cli/mcp/${SERVER}/`;

const NO_USAGE = { input: 0, output: 0, cached: 0, used: 0 };

export class Chat {
	readonly folder: string;
	/** Antigravity's own id of this conversation; `""` before its first turn. */
	session: string;
	/** The id of the last answer Pi has from it. */
	last = "";
	/** What the user wrote while a turn ran: sent when it ends. */
	waiting: Json[] = [];
	/** Refuses every action (a background request, which only wants words). */
	wordsOnly = false;
	/** Works freely: whatever `agy` asks is allowed at once, without a person. */
	#free = false;
	usage = { ...NO_USAGE };
	/** Asked for by hand while it worked: done before the next message. */
	compactNext = false;

	/** The calls of Pi's tools the chat runs now, by the id Pi knows them by. */
	readonly calls = new Map<string, Call>();

	readonly #open: () => Promise<Pipe>;
	readonly #bridge: Bridge | undefined;
	/** What the running process was told of Pi. */
	#told: PiSide = NO_PI;
	/** Tool calls that show in another way, or not at all. */
	#hidden = new Set<string>();
	#acp: Acp | undefined;
	#set: { model?: string; level?: string | undefined; mode?: string } = {};
	#steps = new Map<string, Step>();
	#events: TurnEvent[] = [];
	#wake: (() => void) | undefined;
	#turn: Promise<void> | undefined;

	constructor(open: () => Promise<Pipe>, folder: string, session = "", bridge?: Bridge) {
		this.#open = open;
		this.#bridge = bridge;
		bridge?.onCall((call) => {
			if (!this.working) return false;
			this.#push({ kind: "call", call });
			return true;
		});
		this.folder = folder;
		this.session = session;
	}

	get working(): boolean {
		return this.#turn !== undefined;
	}

	/** Whether a turn, running or already over, has something Pi hasn't read yet: at least its end. */
	get unread(): boolean {
		return this.working || this.#events.length > 0;
	}

	/** Starts `agy`, or goes on with the one running. Answers whether it remembers the conversation so far. */
	async start(pi?: PiSide): Promise<boolean> {
		if (pi !== undefined) this.#bridge?.offer(pi.tools);
		if (this.#acp?.open && this.session !== "") return true;
		this.#set = {};
		const acp = new Acp(await this.#open(), {
			update: (update) => this.#update(update),
			permission: (params) => this.#permission(params),
		});
		this.#acp = acp;
		await acp.hello();
		const place = {
			cwd: this.folder,
			mcpServers: this.#bridge !== undefined && pi?.tools.length ? [await this.#bridge.server()] : [],
			_meta: { antigravity: { systemPrompt: { append: instructions(pi ?? NO_PI) } } },
		};
		this.#told = pi ?? NO_PI;
		if (this.session !== "") {
			try {
				await acp.request("session/resume", { sessionId: this.session, ...place });
				return true;
			} catch (error) {
				if (!(error instanceof AcpError)) throw error; // It ended: no use asking it for a new one.
			}
		}
		this.session = text((await acp.request("session/new", place)).sessionId);
		if (this.session === "") throw new Error("Antigravity didn't start a conversation.");
		return false;
	}

	/** What Pi tells differently since the running process was told, once. */
	news(pi: PiSide): Json[] {
		const said = changes(this.#told, pi);
		this.#told = pi;
		return said === "" ? [] : [{ type: "text", text: said }];
	}

	async choose({ model, level, ask }: Choice): Promise<void> {
		// Always its default mode, where it asks before each edit and command: a person answers, or `#permission` allows it
		// at once. Never its auto mode, which tries each command in a sandbox and asks a model before running it outside:
		// 4 to 10 seconds for a commit or push, only for everything it flags to be allowed here anyway.
		this.#free = !ask;
		const want = { model, level, mode: "default" };
		const ids = { model: "model", level: "thought_level", mode: "mode" } as const;
		for (const key of ["model", "level", "mode"] as const) {
			const value = want[key];
			if (value === undefined || this.#set[key] === value) continue;
			await this.#acp!.request("session/set_config_option", {
				sessionId: this.session,
				configId: ids[key],
				value,
			});
			// Another model starts at its own level.
			if (key === "model") this.#set = { mode: this.#set.mode };
			this.#set[key] = value;
		}
	}

	/**
	 * Has Antigravity shorten what it remembers, between turns, once that is over `limit` tokens. Pi can't: it shortens
	 * only its own copy. What it says meanwhile is no turn's, so none of it shows.
	 */
	async compact(limit: number): Promise<void> {
		if (this.#acp === undefined || (this.usage.used <= limit && !this.compactNext)) return;
		this.compactNext = false;
		try {
			await this.#shorten();
		} catch (error) {
			if (!(error instanceof AcpError)) throw error; // It ended. A refusal only leaves the conversation long.
		}
	}

	/** Compacts right away, asked by hand between turns, keeping what `note` says; `model` writes the summary. */
	async compactNow(model: string, note?: string): Promise<void> {
		// Nothing remembered yet, or no more: the next message tells it the conversation as Pi has it, shortened.
		if (this.session === "") return;
		// Started only for this, it knows nothing of Pi: it ends again, and the next message starts it with that.
		const only = !this.#acp?.open;
		if (!(await this.start())) {
			this.close();
			this.session = "";
			return;
		}
		// Asking first: a note read as a task gets nothing done, since outside a turn every action is refused.
		await this.choose({ model, level: undefined, ask: true });
		await this.#shorten(note);
		if (only) this.close();
	}

	async #shorten(note?: string): Promise<void> {
		const text = note
			? `/compact Keep this in the summary: ${note}\nTake no other action now. Reply only OK.`
			: "/compact";
		await this.#acp!.request("session/prompt", { sessionId: this.session, prompt: [{ type: "text", text }] });
		// The new size is told with the next answer.
		this.usage = { ...NO_USAGE };
	}

	prompt(blocks: readonly Json[]): void {
		if (this.#turn !== undefined || this.#acp === undefined) throw new Error("Antigravity is busy.");
		this.#dropCalls();
		const asked = this.#acp.request("session/prompt", { sessionId: this.session, prompt: blocks });
		this.#turn = asked
			.then(
				({ stopReason }): TurnEvent => ({ kind: "end", stopped: stopReason === "cancelled" }),
				(error: unknown): TurnEvent => ({ kind: "end", error: explain(error) }),
			)
			.then((end) => {
				for (const step of this.#steps.values()) {
					step.ask?.answer(undefined);
					if (step.state === "running") step.state = end.kind === "end" && end.error ? "failed" : "done";
					step.changed();
				}
				this.#steps.clear();
				this.#hidden.clear();
				this.#turn = undefined;
				this.#push(end);
			});
	}

	async next(signal?: AbortSignal): Promise<TurnEvent> {
		while (this.#events.length === 0) {
			signal?.throwIfAborted();
			await new Promise<void>((resolve) => {
				this.#wake = resolve;
				signal?.addEventListener("abort", () => resolve(), { once: true });
			});
		}
		signal?.throwIfAborted();
		return this.#events.shift()!;
	}

	/** Steps begun together come together. */
	async nextActs(within: number): Promise<Act[]> {
		await new Promise((resolve) => setTimeout(resolve, within));
		const acts: Act[] = [];
		for (;;) {
			const event = this.#events[0];
			if (event?.kind !== "step" && event?.kind !== "call") return acts;
			this.#events.shift();
			acts.push(event);
		}
	}

	/** The results of Pi's tools the turn ended without. */
	untold(): Json[] {
		return (this.#bridge?.untold() ?? []).flatMap(({ name, result }) => toolResult(name, result?.content ?? []));
	}

	/** Ends the calls of Pi's tools: the turn that made them is over. */
	#dropCalls(): void {
		this.calls.clear();
		this.#bridge?.drop();
	}

	/** Stops the turn; a process that won't is closed. */
	async stop(): Promise<void> {
		this.waiting = [];
		this.#dropCalls();
		const turn = this.#turn;
		if (turn !== undefined) {
			for (const step of this.#steps.values()) step.ask?.answer(undefined);
			this.#acp?.notify("session/cancel", { sessionId: this.session });
			const late = setTimeout(() => this.close(), STOP_MS);
			await turn;
			clearTimeout(late);
		}
		this.#events = [];
	}

	close(): void {
		this.#dropCalls();
		this.#acp?.close();
		this.#acp = undefined;
	}

	#push(event: TurnEvent): void {
		this.#events.push(event);
		this.#wake?.();
	}

	#update(update: Json): void {
		switch (update.sessionUpdate) {
			case "agent_message_chunk":
			case "agent_thought_chunk": {
				const said = text(record(update.content).text);
				const kind = update.sessionUpdate === "agent_message_chunk" ? "text" : "thinking";
				// Only a turn's own: a resumed conversation may be told again.
				if (said !== "" && this.working) this.#push({ kind, text: said });
				return;
			}
			case "tool_call":
			case "tool_call_update":
				if (this.working && !this.#hides(update)) this.#step(update);
				return;
			case "usage_update": {
				const turn = record(record(record(update._meta).antigravity).turnUsage);
				this.usage = {
					input: Number(turn.inputTokens ?? 0),
					output: Number(turn.outputTokens ?? 0),
					cached: Number(turn.cachedReadTokens ?? 0),
					used: Number(update.used ?? 0),
				};
				return;
			}
		}
	}

	/** Whether `update` is of a call of Pi's tools, which show as Pi's own steps, or of reading what they take. */
	#hides(update: Json): boolean {
		const id = text(update.toolCallId);
		const { ServerName, Path } = record(update.rawInput);
		if (ServerName === SERVER || (update.kind === "read" && text(Path).includes(NOTES))) this.#hidden.add(id);
		return this.#hidden.has(id);
	}

	#step(update: Json): Step {
		const id = text(update.toolCallId);
		const known = this.#steps.get(id);
		const step = known ?? new Step(`${this.session}:${id}`, () => this.stop());
		describe(step, update, this.folder);
		if (known === undefined) {
			this.#steps.set(id, step);
			this.#push({ kind: "step", step });
		}
		step.changed();
		return step;
	}

	#permission(params: Json): Promise<string | undefined> {
		if (this.wordsOnly || !this.working) return Promise.resolve(undefined);
		const call = record(params.toolCall);
		const hidden = this.#hides(call);
		const input = record(call.rawInput);
		const step = hidden ? undefined : this.#step({ ...call, status: "pending" });
		if (this.#free || (hidden && (input.ServerName !== SERVER || input.ToolName === "wait"))) {
			// Once, never "always": a chat switched to asking first later must be asked again.
			const once = list(params.options).find(({ kind }) => kind === "allow_once");
			if (once !== undefined) return Promise.resolve(text(once.optionId));
		}
		const options = list(params.options).map((one) => ({
			id: text(one.optionId),
			name: text(one.name) || text(one.optionId),
			allows: !text(one.kind).startsWith("reject"),
		}));
		if (step === undefined) return this.#askForPi(text(call.toolCallId), input, options);
		return new Promise((resolve) => {
			step.ask = {
				title:
					step.kind === "edit" ? `Edit ${step.title}` : step.kind === "read" ? `Read ${step.title}` : step.title,
				detail: step.output,
				options,
				answer: (option) => {
					step.ask = undefined;
					step.output = "";
					step.changed();
					resolve(option);
				},
			};
			step.changed();
		});
	}
	/** Asks before Antigravity calls a tool of Pi's. The step is only the question: the call then shows by itself. */
	#askForPi(id: string, input: Json, options: Ask["options"]): Promise<string | undefined> {
		const args = record(input.Arguments);
		const step = new Step(`${this.session}:${id}`, () => this.stop());
		step.title = `Use Pi's ${text(input.ToolName)} tool`;
		step.kind = "run";
		return new Promise((resolve) => {
			step.ask = {
				title: step.title,
				detail: text(args.code) || JSON.stringify(args, null, 2),
				options,
				answer: (option) => {
					const allowed = options.some((one) => one.id === option && one.allows);
					step.ask = undefined;
					step.state = allowed ? "done" : "failed";
					step.output = allowed ? "Allowed." : "Not allowed.";
					step.changed();
					resolve(option);
				},
			};
			this.#steps.set(id, step);
			this.#push({ kind: "step", step });
		});
	}
}

/** A result of one of Pi's tools as part of a message, for a turn that didn't get it as the answer to its call. */
export function toolResult(name: string, content: readonly Json[]): Json[] {
	return [{ type: "text", text: `The result of Pi's ${name} tool:` }, ...content];
}
