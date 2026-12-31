import assert from "node:assert/strict";
import { it } from "node:test";
import type { Api, AssistantMessage, Message, Model } from "@earendil-works/pi-roam/v1/worker";
import type { Json, Pipe } from "../acp.ts";
import { Bridge, Call } from "../bridge.ts";
import { Chat, diff, type Step } from "../chat.ts";
import { STEP_TOOL } from "../contract.ts";
import { modelOf } from "../models.ts";
import { retold, streamTurn } from "../provider.ts";

type Said = { method: string; params: Json };

/** A stand-in for `agy acp`: answers the handshake, and lets a test script its turns. */
class FakeAgy {
	readonly said: Said[] = [];
	starts = 0;
	knows = new Set<string>();
	#handler: (chunk: string) => void = () => {};
	#prompt: number | undefined;
	#asks = 0;
	readonly answers = new Map<string, (outcome: Json) => void>();
	end: (words: string) => void = () => {};

	open = async (): Promise<Pipe> => {
		this.starts++;
		return {
			write: (line) => queueMicrotask(() => this.#take(JSON.parse(line))),
			onOutput: (handler) => {
				this.#handler = handler;
			},
			ended: new Promise((resolve) => {
				this.end = resolve;
			}),
			close: () => this.end(""),
		};
	};
	#send(message: Json) {
		// Cut in the middle: lines don't come whole.
		const line = `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`;
		this.#handler(line.slice(0, 9));
		this.#handler(line.slice(9));
	}
	#take({ id, method, params, result }: { id: number; method?: string; params: Json; result?: { outcome: Json } }) {
		if (method === undefined) return this.answers.get(String(id))?.(result!.outcome);
		this.said.push({ method, params });
		if (method === "session/prompt") {
			this.#prompt = id;
			return;
		}
		if (method === "session/cancel") return this.finish("cancelled");
		if (method === "session/resume" && !this.knows.has(String(params.sessionId)))
			return this.#send({ id, error: { code: -32603, message: "Failed to read session" } });
		if (method === "session/new") {
			const sessionId = `s${this.knows.size + 1}`;
			this.knows.add(sessionId);
			return this.#send({ id, result: { sessionId } });
		}
		this.#send({ id, result: {} });
	}
	update(update: Json) {
		this.#send({ method: "session/update", params: { update } });
	}
	say(text: string) {
		this.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
	}
	ask(toolCall: Json): Promise<Json> {
		const id = `ask${++this.#asks}`;
		return new Promise((resolve) => {
			this.answers.set(id, resolve);
			const options = [
				{ optionId: "allow", name: "Allow", kind: "allow_once" },
				{ optionId: "deny", name: "Deny", kind: "reject_once" },
			];
			this.#send({ id, method: "session/request_permission", params: { toolCall, options } });
		});
	}
	finish(stopReason = "end_turn") {
		const id = this.#prompt;
		this.#prompt = undefined;
		if (id !== undefined) this.#send({ id, result: { stopReason } });
	}
	prompts() {
		return this.said
			.filter(({ method }) => method === "session/prompt")
			.map(({ params }) => (params.prompt as { text: string }[]).map(({ text }) => text).join("|"));
	}
}

const model = { id: "gemini-test", api: "x", provider: "antigravity" } as unknown as Model<Api>;
let clock = 0;
const user = (content: string): Message => ({ role: "user", content, timestamp: ++clock });
const settle = () => new Promise((resolve) => setTimeout(resolve, 15));

/** A bridge whose calls the test makes itself. */
class FakeBridge extends Bridge {
	made: Call[] = [];
	#take: (call: Call) => boolean = () => false;
	override onCall(take: (call: Call) => boolean) {
		this.#take = take;
	}
	override async server() {
		return { name: "pi" };
	}
	override untold() {
		return this.made.filter((call) => call.result !== undefined && !call.told);
	}
	override drop() {
		for (const call of this.made.splice(0)) call.answer({ content: [], isError: true });
	}
	call(args: Json) {
		const call = new Call(`p${this.made.length}`, "codemode", args);
		this.made.push(call);
		assert.equal(this.#take(call), true);
		return call;
	}
}

function setup(session = "", bridge?: Bridge) {
	const agy = new FakeAgy();
	const chat = new Chat(agy.open, "/work", session, bridge);
	const steps: Step[] = [];
	const ask = (messages: Message[], options: { ask?: boolean; signal?: AbortSignal } = {}) =>
		streamTurn(model, async () => ({
			chat,
			choice: { model: "gemini-test", level: "low", ask: options.ask ?? false },
			messages,
			signal: options.signal,
			keep: (step) => void steps.push(step),
			finished: async () => {},
		})).result() as Promise<AssistantMessage>;
	return { agy, chat, steps, ask };
}
const textOf = ({ content }: AssistantMessage) =>
	content.flatMap((one) => (one.type === "text" ? [one.text] : [])).join("");
const result = (answer: AssistantMessage): Message => {
	const call = answer.content.find((one) => one.type === "toolCall")!;
	return {
		role: "toolResult",
		toolCallId: call.type === "toolCall" ? call.id : "",
		toolName: STEP_TOOL,
		content: [],
		isError: false,
		timestamp: ++clock,
	};
};

it("answers, then sends only what is new", async () => {
	const { agy, ask } = setup();
	const said = [user('<sender kind="person" name="Mal"/>hello')];
	const first = ask(said);
	await settle();
	agy.say("Hi ");
	agy.say("Mal");
	agy.finish();
	const answer = await first;
	assert.equal(textOf(answer), "Hi Mal");
	assert.equal(answer.stopReason, "stop");
	const second = ask([...said, answer, user("again")]);
	await settle();
	agy.finish();
	await second;
	assert.deepEqual(agy.prompts(), ["hello", "again"]);
	assert.equal(agy.starts, 1);
	const modes = agy.said.filter(({ params }) => params.configId === "mode").map(({ params }) => params.value);
	assert.deepEqual(modes, ["default"], "set once; never auto, whose safety check is slow");
});

it("shows a step, then goes on with the same turn", async () => {
	const { agy, steps, ask } = setup();
	const said = [user("list files")];
	const first = ask(said);
	await settle();
	const call = { toolCallId: "c1", kind: "execute", rawInput: { CommandLine: "ls" } };
	agy.update({ sessionUpdate: "tool_call", ...call, status: "in_progress" });
	const answer = await first;
	assert.equal(answer.stopReason, "toolUse");
	assert.equal(steps[0]?.title, "ls");
	agy.update({
		sessionUpdate: "tool_call_update",
		...call,
		status: "completed",
		rawOutput: { exit_code: 1 },
		content: [
			{ type: "content", content: { type: "text", text: "Command exited with code 1.\n\nCommand output:\nno\r\n" } },
		],
	});
	await steps[0]!.settled();
	assert.equal(steps[0]!.state, "failed");
	assert.equal(steps[0]!.output, "no");
	const second = ask([...said, answer, result(answer), user("and count them")]);
	agy.say("Failed.");
	agy.finish();
	await settle();
	assert.deepEqual(agy.prompts(), ["list files", "and count them"], "written meanwhile: sent when the turn ends");
	agy.say("Three.");
	agy.finish();
	assert.equal(textOf(await second), "Failed.\n\nThree.");
});

it("asks a person when the chat asks first, and passes the answer on", async () => {
	const { agy, steps, ask } = setup();
	const first = ask([user("delete it")], { ask: true });
	await settle();
	const outcome = agy.ask({ toolCallId: "c1", kind: "execute", rawInput: { CommandLine: "rm a" } });
	await first;
	const modes = agy.said.filter(({ params }) => params.configId === "mode").map(({ params }) => params.value);
	assert.deepEqual(modes, ["default"]);
	assert.equal(steps[0]?.ask?.title, "rm a");
	steps[0]!.ask!.answer("deny");
	assert.deepEqual(await outcome, { outcome: "selected", optionId: "deny" });
});

it("allows what is still asked in a chat that works freely, once each, until it asks first", async () => {
	const { agy, steps, ask } = setup();
	const said = [user("push it")];
	const first = ask(said);
	await settle();
	const call = { toolCallId: "c1", kind: "execute", rawInput: { CommandLine: "git push" } };
	assert.deepEqual(await agy.ask(call), { outcome: "selected", optionId: "allow" });
	const answer = await first;
	assert.equal(steps[0]?.title, "git push", "still shown as a step");
	assert.equal(steps[0]?.ask, undefined);
	agy.finish();
	await settle();
	await ask([...said, answer, result(answer)]);
	const second = ask([...said, answer, result(answer), user("again")], { ask: true });
	await settle();
	const outcome = agy.ask({ ...call, toolCallId: "c2" });
	await second;
	assert.equal(steps[1]?.ask?.title, "git push");
	steps[1]!.ask!.answer("deny");
	assert.deepEqual(await outcome, { outcome: "selected", optionId: "deny" });
});

it("reads the end of a turn that was over before Pi asked again, and never starts another", async () => {
	const { agy, steps, ask } = setup();
	const said = [user("delete it")];
	const first = ask(said, { ask: true });
	await settle();
	void agy.ask({ toolCallId: "c1", kind: "execute", rawInput: { CommandLine: "rm a" } });
	const answer = await first;
	steps[0]!.ask!.answer("deny");
	agy.finish();
	await settle();
	const refused = [...said, answer, result(answer)];
	const second = await ask(refused, { ask: true });
	assert.equal(second.stopReason, "stop");
	assert.deepEqual(agy.prompts(), ["delete it"]);
	const third = ask([...refused, second, user("something else")], { ask: true });
	await settle();
	agy.say("Done.");
	agy.finish();
	assert.equal(textOf(await third), "Done.");
	assert.deepEqual(agy.prompts(), ["delete it", "something else"]);
});

it("refuses every action of a request that only wants words", async () => {
	const { agy, chat, ask } = setup();
	chat.wordsOnly = true;
	const first = ask([user("a title please")]);
	await settle();
	assert.deepEqual(await agy.ask({ toolCallId: "c1", kind: "execute" }), { outcome: "cancelled" });
	agy.say("Title");
	agy.finish();
	assert.equal(textOf(await first), "Title");
});

it("stops when Pi does, and tells agy", async () => {
	const { agy, chat, ask } = setup();
	const stop = new AbortController();
	const first = ask([user("long work")], { signal: stop.signal });
	await settle();
	stop.abort();
	assert.equal((await first).stopReason, "aborted");
	assert.ok(agy.said.some(({ method }) => method === "session/cancel"));
	assert.equal(chat.working, false);
});

it("has Antigravity compact between turns once it is over the limit, once, and shows none of it", async () => {
	const { agy, chat } = setup();
	const ask = (messages: Message[]) =>
		streamTurn(model, async () => ({
			chat,
			choice: { model: "gemini-test", level: "low", ask: false },
			messages,
			limit: 400,
			signal: undefined,
			keep: () => {},
			finished: async () => {},
		})).result() as Promise<AssistantMessage>;
	const said: Message[] = [user("one")];
	const turn = async (used: number) => {
		const going = ask(said);
		await settle();
		if (agy.prompts().at(-1) === "/compact") {
			agy.say("Compacted.");
			agy.finish();
			await settle();
		}
		agy.say("ok");
		agy.update({ sessionUpdate: "usage_update", used });
		agy.finish();
		const answer = await going;
		said.push(answer, user("next"));
		return textOf(answer);
	};
	assert.deepEqual([await turn(300), await turn(500), await turn(50), await turn(60)], ["ok", "ok", "ok", "ok"]);
	assert.deepEqual(agy.prompts(), ["one", "next", "/compact", "next", "next"]);
	chat.compactNext = true;
	await turn(60);
	assert.deepEqual(agy.prompts().slice(-2), ["/compact", "next"], "asked for by hand");
});

it("compacts by hand in a conversation it resumes, and starts over when agy has forgotten", async () => {
	const { agy, chat } = setup("s1");
	agy.knows.add("s1");
	const compacting = chat.compactNow("gemini-test", "names");
	await settle();
	agy.finish();
	await compacting;
	assert.match(agy.prompts()[0]!, /^\/compact .*names/);
	assert.equal(chat.session, "s1");

	const other = setup("gone");
	await other.chat.compactNow("gemini-test");
	assert.deepEqual([other.agy.prompts(), other.chat.session], [[], ""]);
});

it("starts over, telling the conversation again, when an earlier message was edited", async () => {
	const { agy, ask } = setup();
	const first = ask([user("one")]);
	await settle();
	agy.say("1");
	agy.finish();
	await first;
	const second = ask([user("two instead")]);
	await settle();
	agy.finish();
	await second;
	assert.deepEqual(agy.prompts(), ["one", "two instead"]);
	assert.equal(agy.knows.size, 2, "a new Antigravity conversation");
});

it("resumes after a restart, and tells it all again when agy has forgotten", async () => {
	const { agy, ask } = setup();
	const said = [user("one")];
	const first = ask(said);
	await settle();
	agy.say("1");
	agy.finish();
	const answer = await first;
	const later = [...said, answer, user("two")];
	for (const forgotten of [false, true]) {
		if (forgotten) agy.knows.clear();
		const session = answer.responseId!.split(":")[1]!;
		const chat = new Chat(agy.open, "/work", session);
		chat.last = answer.responseId!;
		const next = streamTurn(model, async () => ({
			chat,
			choice: { model: "gemini-test", level: undefined, ask: false },
			messages: later,
			signal: undefined,
			keep: () => {},
			finished: async () => {},
		})).result();
		await settle();
		agy.finish();
		await next;
	}
	assert.equal(agy.prompts()[1], "two");
	assert.match(agy.prompts()[2]!, /User: one\n\nAssistant: 1[\s\S]*\|two$/);
});

it("says why when agy ends in the middle", async () => {
	const { agy, ask } = setup();
	const first = ask([user("hello")]);
	await settle();
	agy.end("boom");
	const answer = await first;
	assert.equal(answer.stopReason, "error");
	assert.match(answer.errorMessage ?? "", /boom/);
});

it("tells another assistant's turns as text", () => {
	const other = { role: "assistant", content: [{ type: "text", text: "from Claude" }], timestamp: 1 } as never;
	const blocks = retold([user("q"), other, user("now you")]) as { text: string }[];
	assert.match(blocks[0]!.text, /User: q\n\nAssistant: from Claude/);
	assert.equal(blocks[1]!.text, "now you");
});

it("shows an edit as a short diff", () => {
	assert.equal(diff("a\nb\nc\nd\ne\nf", "a\nb\nc\nX\ne\nf"), " b\n c\n-d\n+X\n e\n f");
	assert.equal(diff("", "new"), "-\n+new");
});

it("sets a 400k context window for Google models only", () => {
	const neon = modelOf({ id: "gemini-4-neon", name: "Gemini Neon", contextWindow: 1_048_576, levels: ["low"] });
	const orch = modelOf({
		id: "gemini-pro-orchestrator",
		name: "Orchestrator (Carbon)",
		contextWindow: 1_048_576,
		levels: [],
	});
	const claude = modelOf({
		id: "claude-opus-5-5",
		name: "Claude Opus 5.5",
		contextWindow: 1_000_000,
		levels: ["low"],
	});
	assert.equal(neon.contextWindow, 400_000);
	assert.equal(orch.contextWindow, 400_000);
	assert.equal(claude.contextWindow, 1_000_000);
});

const pi = (sections: Record<string, string>, tools: string[] = []): Message => ({
	role: "system",
	content: "",
	sections,
	toolsAdded: tools.map((name) => ({ name, description: `Pi's ${name}`, parameters: {} as never })),
	timestamp: ++clock,
});
const use = {
	toolCallId: "m1",
	kind: "execute",
	title: "MCP Tool codemode",
	rawInput: { ServerName: "pi", ToolName: "codemode", Arguments: { code: "return 1" } },
};
const answered = (answer: AssistantMessage, text: string, isError = false): Message => {
	const call = answer.content.find((one) => one.type === "toolCall")!;
	assert.ok(call.type === "toolCall");
	const content = [{ type: "text" as const, text }];
	return { role: "toolResult", toolCallId: call.id, toolName: call.name, content, isError, timestamp: ++clock };
};

it("tells agy what Pi tells every model, and later only what changed", async () => {
	const { agy, ask } = setup("", new FakeBridge());
	const said = [pi({ where: "<where>Here</where>", skills: "Skills" }, ["codemode", "read", "bash"]), user("hello")];
	const first = ask(said);
	await settle();
	agy.finish();
	const answer = await first;
	const { mcpServers, _meta } = agy.said.find(({ method }) => method === "session/new")!.params as {
		mcpServers: Json[];
		_meta: { antigravity: { systemPrompt: { append: string } } };
	};
	assert.deepEqual(mcpServers, [{ name: "pi" }]);
	assert.match(_meta.antigravity.systemPrompt.append, /inside Pi Roam[\s\S]*<where>Here<\/where>[\s\S]*Skills/);

	const second = ask([...said, answer, pi({ where: "<where>There</where>" }), user("again")]);
	await settle();
	agy.finish();
	const prompt = agy.prompts()[1]!;
	assert.match(prompt, /<where>There<\/where>[\s\S]*\|again$/);
	assert.doesNotMatch(prompt, /Skills/);
	await second;
});

it("runs Pi's tool as Pi's own step, and hands the result to the same turn", async () => {
	const bridge = new FakeBridge();
	const { agy, steps, chat, ask } = setup("", bridge);
	const said = [pi({}, ["codemode"]), user("make a board")];
	const first = ask(said);
	await settle();
	const note = "/Users/me/.gemini/antigravity-cli/mcp/pi/codemode.json";
	agy.update({ sessionUpdate: "tool_call", toolCallId: "r1", kind: "read", rawInput: { Path: note } });
	agy.update({ sessionUpdate: "tool_call", ...use, status: "in_progress" });
	assert.deepEqual(await agy.ask(use), { outcome: "selected", optionId: "allow" });
	const call = bridge.call({ code: "return 1" });
	const answer = await first;
	assert.equal(answer.stopReason, "toolUse");
	assert.deepEqual(
		answer.content.map((one) => one.type === "toolCall" && [one.name, one.arguments]),
		[["codemode", { code: "return 1" }]],
		"once, and not the reading before it",
	);
	assert.equal(steps.length, 0);

	const second = ask([...said, answer, answered(answer, "board made")]);
	await call.settled;
	assert.deepEqual(call.result, { content: [{ type: "text", text: "board made" }], isError: false });
	call.told = true;
	agy.say("Done");
	agy.finish();
	assert.equal(textOf(await second), "Done");
	assert.equal(agy.prompts().length, 1, "the same turn");
	assert.equal(chat.calls.size, 0);
});

it("tells a result nobody waited for once the turn ended", async () => {
	const bridge = new FakeBridge();
	const { agy, ask } = setup("", bridge);
	const said = [pi({}, ["codemode"]), user("look it up")];
	const first = ask(said);
	await settle();
	bridge.call({ code: "slow" });
	const answer = await first;
	agy.finish();
	const second = ask([...said, answer, answered(answer, "found")]);
	await settle();
	assert.match(agy.prompts()[1]!, /result of Pi's codemode tool:\|found/);
	agy.say("It is found");
	agy.finish();
	assert.match(textOf(await second), /It is found/);
});

it("asks before Pi's tools too in a chat that asks first", async () => {
	const { agy, steps, ask } = setup("", new FakeBridge());
	const first = ask([pi({}, ["codemode"]), user("make a board")], { ask: true });
	await settle();
	agy.update({ sessionUpdate: "tool_call", ...use, status: "in_progress" });
	const asked = agy.ask(use);
	const answer = await first;
	assert.equal(answer.stopReason, "toolUse");
	assert.equal(steps[0]!.ask!.detail, "return 1");
	steps[0]!.ask!.answer("allow");
	assert.deepEqual(await asked, { outcome: "selected", optionId: "allow" });
	assert.equal(steps[0]!.state, "done", "over before the tool runs: Pi runs it only after this step");
});

it("stopped while Pi's tool ran, starts the next message as a new turn", async () => {
	const bridge = new FakeBridge();
	const { agy, chat, ask } = setup("", bridge);
	const said = [pi({}, ["codemode"]), user("make a board")];
	const first = ask(said);
	await settle();
	const call = bridge.call({ code: "return 1" });
	const answer = await first;
	await chat.stop();
	assert.equal(call.result!.isError, true, "agy isn't left waiting");
	const second = ask([...said, answer, answered(answer, "Tool codemode was aborted", true), user("never mind")]);
	await settle();
	assert.match(agy.prompts()[1]!, /was aborted\|never mind$/);
	agy.finish();
	await second;
});

it("names who wrote unless it was a person", () => {
	const told = (text: string) => (retold([user(text)])[0] as { text: string }).text;
	assert.equal(told('<sender kind="person" name="Mal"/>hi'), "hi");
	assert.equal(told('<sender kind="subagent" name="a"/>done'), '<sender kind="subagent" name="a"/>done');
});
