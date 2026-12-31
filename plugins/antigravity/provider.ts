// A turn of Antigravity as Pi's answers. Pi keeps one answer per model request, so an answer ends where Antigravity
// starts to do something: the step becomes a call of the step tool (worker.ts), which only waits for it and shows it,
// and Pi's next request goes on with the same turn. Antigravity keeps its own loop and tools throughout.

import {
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	createAssistantMessageEventStream,
	type JsonObject,
	type Message,
	type Model,
	uuidv7,
} from "@earendil-works/pi-roam/v1/worker";
import { explain, type Json } from "./acp.ts";
import { type Act, type Chat, type Choice, type Step, toolResult } from "./chat.ts";
import { STEP_TOOL, type StepArgs } from "./contract.ts";
import { piSide } from "./pi-side.ts";

/** Steps told together show as one group. */
const TOGETHER_MS = 80;
/** The most of an earlier conversation told again, in characters. */
const RETOLD_MAX = 200_000;

export type Turn = {
	readonly chat: Chat;
	readonly choice: Choice;
	readonly messages: readonly Message[];
	/** The most tokens Antigravity should remember before it is asked to compact. */
	readonly limit?: number;
	readonly signal: AbortSignal | undefined;
	/** Keeps a step for the step tool to find. */
	keep(step: Step): void;
	/** Called when Pi is to run a tool of its own for Antigravity. */
	calls?(): void;
	/** Called once the answer ended. */
	finished(): Promise<void>;
};

const PREFIX = "agy";
/** Starts the id of every tool call an answer of Antigravity makes. */
const CALL = "agy_";
const answerId = (chat: Chat) => `${PREFIX}:${chat.session}:${uuidv7()}`;

/** The Antigravity conversation the last of its answers in `messages` came from. */
export function sessionIn(messages: readonly Message[]): { session: string; last: string } | undefined {
	const id = messages.findLast((one) => one.role === "assistant" && one.responseId?.startsWith(`${PREFIX}:`));
	const last = id?.role === "assistant" ? id.responseId! : "";
	return last === "" ? undefined : { session: last.split(":")[1]!, last };
}

function words(message: Message): string {
	if (message.role === "system") return "";
	const said =
		typeof message.content === "string"
			? message.content
			: message.content.flatMap((one) => (one.type === "text" ? [one.text] : [])).join("\n");
	// Pi says who wrote; without it, the user did. Other agents and plugins stay named.
	return said.replace(/^<sender\b(?=[^>]*\bkind="person")[^>]*?(?:\/>|>[\s\S]*?<\/sender>)\s*/, "").trim();
}

function said(messages: readonly Message[]): Json[] {
	return messages.flatMap((message): Json[] => {
		const text = message.role === "user" ? words(message) : "";
		return text === "" ? [] : [{ type: "text", text }];
	});
}

/** What was said in `messages`, as text without the steps; of a long one the end. */
export function recap(messages: readonly Message[]): string {
	const all = messages
		.flatMap((message) => {
			const text = message.role === "user" || message.role === "assistant" ? words(message) : "";
			return text === "" ? [] : [`${message.role === "user" ? "User" : "Assistant"}: ${text}`];
		})
		.join("\n\n");
	return all.length > RETOLD_MAX ? `[Earlier messages left out]\n${all.slice(-RETOLD_MAX)}` : all;
}

/** What a new Antigravity conversation is told first: the conversation so far as text, then what the user said last. */
export function retold(messages: readonly Message[]): Json[] {
	const until = messages.findLastIndex(({ role }) => role === "assistant" || role === "toolResult") + 1;
	const before = recap(messages.slice(0, until));
	const now = said(messages.slice(until));
	if (now.length === 0) now.push({ type: "text", text: "Continue from where you left off." });
	if (before === "") return now;
	return [{ type: "text", text: `<conversation_so_far>\n${before}\n</conversation_so_far>` }, ...now];
}

/** Hands Pi's news to Antigravity: a new prompt, or nothing while its turn goes on. */
export async function hand({ chat, choice, messages, limit, signal }: Turn): Promise<void> {
	const at =
		chat.last === "" ? -1 : messages.findLastIndex((one) => one.role === "assistant" && one.responseId === chat.last);
	const news = messages.slice(at + 1);
	const pi = piSide(messages);
	if (chat.unread) {
		const answers = at < 0 ? [] : news.filter((one) => one.role === "toolResult");
		const own = answers.filter(({ toolCallId }) => chat.calls.has(toolCallId));
		if (own.length > 0 || answers.some(({ toolName }) => toolName === STEP_TOOL)) {
			for (const { toolCallId, content, isError } of own) {
				chat.calls.get(toolCallId)!.answer({ content: content.map((one) => ({ ...one })), isError });
				chat.calls.delete(toolCallId);
			}
			// Written while it worked: sent once the turn ends.
			chat.waiting.push(...said(news));
			return;
		}
		await chat.stop();
	}
	signal?.throwIfAborted();
	// Its last answer is gone (edited or branched away): what it remembers is no longer this conversation.
	if (chat.session !== "" && at < 0) {
		chat.close();
		chat.session = "";
	}
	const remembers = await chat.start(pi);
	signal?.throwIfAborted();
	await chat.choose(choice);
	signal?.throwIfAborted();
	if (remembers && at >= 0) await chat.compact(limit ?? Number.POSITIVE_INFINITY);
	signal?.throwIfAborted();
	const otherAnswered = news.some(({ role }) => role === "assistant" || role === "toolResult");
	const blocks = remembers && at >= 0 && !otherAnswered ? said(news) : retold(remembers ? news : messages);
	// Pi restarted while a tool of its own ran for Antigravity: nobody waits for the result any more.
	const late = news.flatMap((one) =>
		remembers && at >= 0 && one.role === "toolResult" && one.toolName !== STEP_TOOL && one.toolCallId.startsWith(CALL)
			? toolResult(
					one.toolName,
					one.content.map((part) => ({ ...part })),
				)
			: [],
	);
	const what = blocks.length > 0 ? blocks : [{ type: "text", text: "Continue from where you left off." }];
	chat.prompt([...chat.news(pi), ...late, ...what]);
}

export function streamTurn(model: Model<Api>, begin: () => Promise<Turn>): AssistantMessageEventStream {
	const stream = createAssistantMessageEventStream();
	const message: AssistantMessage = {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
	const answer = new Answer(message, stream);
	void (async () => {
		let turn: Turn | undefined;
		// A stop while `agy` starts: nothing it does waits for Pi's signal.
		let abort: (() => void) | undefined;
		try {
			turn = await begin();
			const { chat, signal } = turn;
			signal?.throwIfAborted();
			abort = () => {
				if (!chat.working) chat.close();
			};
			signal?.addEventListener("abort", abort, { once: true });
			await hand(turn);
			await run(turn, answer);
		} catch (error) {
			const stopped = turn?.signal?.aborted === true;
			await turn?.chat.stop();
			answer.fail(stopped ? "aborted" : "error", stopped ? "Stopped" : explain(error));
		} finally {
			if (abort !== undefined) turn?.signal?.removeEventListener("abort", abort);
			await turn?.finished();
		}
	})();
	return stream;
}

async function run({ chat, signal, keep, calls }: Turn, answer: Answer): Promise<void> {
	const id = answerId(chat);
	answer.start(id);
	for (;;) {
		const event = await chat.next(signal);
		if (event.kind === "text" || event.kind === "thinking") {
			answer.say(event.kind, event.text);
			continue;
		}
		if (event.kind === "step" || event.kind === "call") {
			if (chat.wordsOnly) throw new Error("Antigravity tried to act on a request that only wanted words.");
			for (const act of [event, ...(await chat.nextActs(TOGETHER_MS))]) {
				const call = answer.act(act);
				if (act.kind === "step") keep(act.step);
				else chat.calls.set(call, act.call);
			}
			chat.last = id;
			if (chat.calls.size > 0) calls?.();
			answer.end("toolUse", chat);
			return;
		}
		if (event.error !== undefined) throw new Error(event.error);
		if (event.stopped) {
			answer.fail("aborted", "Stopped");
			return;
		}
		const more = [...chat.untold(), ...chat.waiting.splice(0)];
		if (more.length > 0) {
			chat.prompt(more);
			answer.say("text", "\n\n");
			continue;
		}
		chat.last = id;
		answer.end("stop", chat);
		return;
	}
}

const stepArgs = ({ key, title, kind }: Step): StepArgs => ({ step: key, title: title.slice(0, 2_000), kind });

/** One of Pi's answers, streamed. */
class Answer {
	readonly #message: AssistantMessage;
	readonly #stream: AssistantMessageEventStream;

	constructor(message: AssistantMessage, stream: AssistantMessageEventStream) {
		this.#message = message;
		this.#stream = stream;
	}

	start(id: string): void {
		this.#message.responseId = id;
		this.#stream.push({ type: "start", partial: this.#message });
	}

	say(kind: "text" | "thinking", delta: string): void {
		const partial = this.#message;
		if (partial.content.at(-1)?.type !== kind) {
			this.#endBlock();
			partial.content.push(kind === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" });
			this.#stream.push({ type: `${kind}_start`, contentIndex: partial.content.length - 1, partial });
		}
		const block = partial.content.at(-1)!;
		if (block.type === "text") block.text += delta;
		else if (block.type === "thinking") block.thinking += delta;
		this.#stream.push({ type: `${kind}_delta`, contentIndex: partial.content.length - 1, delta, partial });
	}

	/** Adds a call of the step tool, or of Pi's own tool; answers the call's id. */
	act(act: Act): string {
		this.#endBlock();
		const partial = this.#message;
		const id = `${CALL}${uuidv7()}`;
		const toolCall =
			act.kind === "step"
				? { type: "toolCall" as const, id, name: STEP_TOOL, arguments: stepArgs(act.step) }
				: { type: "toolCall" as const, id, name: act.call.name, arguments: act.call.args as JsonObject };
		const contentIndex = partial.content.push(toolCall) - 1;
		this.#stream.push({ type: "toolcall_start", contentIndex, partial });
		this.#stream.push({ type: "toolcall_end", contentIndex, toolCall, partial });
		return id;
	}

	end(reason: "stop" | "toolUse", { usage }: Chat): void {
		this.#endBlock();
		this.#message.stopReason = reason;
		Object.assign(this.#message.usage, {
			input: usage.input,
			output: usage.output,
			cacheRead: usage.cached,
			totalTokens: usage.used || usage.input + usage.output + usage.cached,
		});
		this.#stream.push({ type: "done", reason, message: this.#message });
		this.#stream.end();
	}

	fail(reason: "aborted" | "error", why: string): void {
		this.#message.stopReason = reason;
		this.#message.errorMessage = why;
		this.#stream.push({ type: "error", reason, error: this.#message });
		this.#stream.end();
	}

	#endBlock(): void {
		const partial = this.#message;
		const contentIndex = partial.content.length - 1;
		const block = partial.content[contentIndex];
		if (block?.type === "text") this.#stream.push({ type: "text_end", contentIndex, content: block.text, partial });
		else if (block?.type === "thinking")
			this.#stream.push({ type: "thinking_end", contentIndex, content: block.thinking, partial });
	}
}
