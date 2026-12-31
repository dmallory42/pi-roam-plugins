// The session's side: keeps one Antigravity conversation per Pi conversation, starts `agy` where the chat works, and
// gives Pi the step tool that shows what Antigravity does and asks a person when the chat asks first.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	BACKGROUND_CONTEXT,
	checkValue,
	contribute,
	defineFacet,
	obj,
	type Provider,
	type RequestId,
	str,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId } from "@earendil-works/pi-roam/v1/harness";
import {
	CompactionTask,
	GenerationTask,
	hook,
	type Message,
	RequestSettled,
	raiseAsAgents,
} from "@earendil-works/pi-roam/v1/worker";
import { MachineProcesses, type MachineProcessStarter } from "@earendil-works/pi-roam/v1/worker/environments";
import {
	againWhen,
	defineTool,
	type HarnessLocation,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { agyCommand, explain, type Pipe } from "./acp.ts";
import { Bridge } from "./bridge.ts";
import { Chat, type Step } from "./chat.ts";
import { Antigravity, type Asking, asksFirst, Permission, STEP_TOOL, StepArgs } from "./contract.ts";
import { antigravityPlugin } from "./plugin.ts";
import { recap, sessionIn, streamTurn } from "./provider.ts";

/** Marks Pi's conversation on its way to the provider, which is told only the messages. */
const MARK = "\u0001mal.antigravity:";
/** An `agy` process with nothing to do ends after this; the next message resumes its conversation. */
const IDLE_MS = 10 * 60_000;
const OUTPUT_MAX = 40_000;
/** How far back a conversation's last answer from Antigravity is looked for, in entries. */
const NEWEST = 200;

type Held = { readonly asking: Asking; readonly device: string; readonly session: string };
type Kept = {
	readonly chat: Chat;
	readonly bridge: Bridge;
	idle?: ReturnType<typeof setTimeout>;
	/** Answers being read from it now. */
	reading: number;
	/** Set while it compacts, asked by hand; a message sent meanwhile waits. Never rejects. */
	compacting?: Promise<void>;
};

export default defineFacet((host, self) => {
	let harness: () => OpenHarness | undefined = () => undefined;
	let starter: () => MachineProcessStarter | undefined = () => undefined;
	let held: () => Held | undefined = () => undefined;
	const chats = new Map<string, Kept>();
	const steps = new Map<string, Step>();

	const drop = (key: string) => {
		const kept = chats.get(key);
		clearTimeout(kept?.idle);
		kept?.chat.close();
		void kept?.bridge.close();
		chats.delete(key);
		if (kept !== undefined && kept.chat.session !== "")
			for (const step of steps.keys()) if (step.startsWith(`${kept.chat.session}:`)) steps.delete(step);
	};
	/** (Again) counts down to the end of a resting conversation's process. */
	const rest = (key: string, kept: Kept) => {
		clearTimeout(kept.idle);
		kept.idle = setTimeout(() => (kept.chat.working ? rest(key, kept) : drop(key)), IDLE_MS);
		kept.idle.unref?.();
	};

	/** Where a conversation works: refused unless that is this Mac. */
	const placeOf = async (open: OpenHarness, conversation: ConversationKey | undefined, device: string) => {
		const location =
			conversation === undefined
				? Object.values(open.locations.value)[0]
				: await open.location(conversation, BACKGROUND_CONTEXT);
		if (location === undefined)
			throw new Error("Antigravity needs a folder to work in. Choose one below the message box.");
		if (location.machine !== device)
			throw new Error("Antigravity works on this Mac only. Choose This device below the message box.");
		return location;
	};
	/** The conversation's chat in `location`: the one kept, or one that goes on where its last answer in `messages` was. */
	const chatOf = async (key: string, location: HarnessLocation, messages: readonly Message[]): Promise<Kept> => {
		let kept = chats.get(key);
		if (kept !== undefined && kept.chat.folder !== location.folder) {
			await kept.chat.stop();
			drop(key);
			kept = undefined;
		}
		if (kept === undefined) {
			const before = sessionIn(messages);
			const bridge = new Bridge();
			const chat = new Chat(() => openAt(location), location.folder, before?.session, bridge);
			chat.last = before?.last ?? "";
			kept = { chat, bridge, reading: 0 };
			chats.set(key, kept);
		}
		rest(key, kept);
		return kept;
	};
	/** Has Antigravity compact `conversation` now, asked by hand; while it works, before the next message. */
	const compactNow = async (
		conversation: ConversationKey,
		model: string,
		note: string | undefined,
		newest: () => Promise<readonly Message[]>,
		signal: AbortSignal | undefined,
	): Promise<void> => {
		const now = held();
		const open = harness();
		if (now === undefined || open === undefined) throw new Error("This chat is still starting. Try again.");
		const location = await placeOf(open, conversation, now.device);
		const kept = await chatOf(conversation, location, await newest());
		const { chat } = kept;
		while (kept.compacting !== undefined) await kept.compacting;
		signal?.throwIfAborted();
		if (kept.reading > 0 || chat.unread) {
			chat.compactNext = true;
			return;
		}
		// Cancelled: `agy` ends, and the next message resumes the conversation as it was.
		const stop = () => chat.close();
		signal?.addEventListener("abort", stop, { once: true });
		const compacting = chat.compactNow(model, note);
		const settled = compacting.catch(() => {});
		kept.compacting = settled;
		try {
			await compacting;
		} catch (error) {
			signal?.throwIfAborted();
			throw new Error(explain(error));
		} finally {
			signal?.removeEventListener("abort", stop);
			if (kept.compacting === settled) kept.compacting = undefined;
		}
	};

	contribute(host, antigravityPlugin.id("chats"), (part) => {
		const open = part.registry(SessionHarness);
		const processes = part.registry(MachineProcesses);
		const settings = part.registry(SessionSettings);
		part.onLive(async (ctx) => {
			harness = () => open.value;
			starter = () => processes.value;
			try {
				await untilAborted(ctx);
			} finally {
				for (const key of [...chats.keys()]) drop(key);
			}
		});
		thingHarness(part, Antigravity, (things, { here }) => {
			const providers = new Set<string>(things.map(({ thing }) => thing));
			const ref = things.at(-1)?.ref;
			held = () =>
				ref === undefined
					? undefined
					: { asking: ref.asking.value, device: ref.device.value, session: here.info.value.workspace };
			if (ref === undefined) return {};
			const used = (known: SessionSettings | null | undefined): boolean =>
				known?.known === true &&
				[known.model, ...[...known.conversations.values()].map(({ model }) => model)].some(
					(model) => model != null && providers.has(model.provider),
				);
			return {
				again: againWhen([settings], used),
				tools: used(settings.value) ? [stepTool(steps)] : [],
				hooks: [
					hook(GenerationTask, {
						beforeRequest: async ({ messages }, api, context) => {
							const { model } = await api.agent(context);
							if (model === undefined || !providers.has(model.provider)) return undefined;
							const mark: Message = { role: "user", content: `${MARK}${api.conversationId}`, timestamp: 0 };
							return { messages: [...messages, mark] };
						},
					}),
					// Antigravity remembers the conversation itself and says how long that is. Pi by itself would shorten its own
					// copy, find the same length told again, and compact after every step. By hand both are shortened: Antigravity
					// writes its own summary, and Pi's copy keeps what was said, without the steps.
					hook(CompactionTask, {
						beforeCompact: async ({ reason, messages, instructions }, api, context) => {
							const { model } = await api.agent(context);
							if (model === undefined || !providers.has(model.provider)) return undefined;
							if (reason !== "manual") return { kind: "decline" };
							const key = String(api.conversationId) as ConversationKey;
							const newest = async () => {
								const { items } = await api.entries({ order: "descending" }, NEWEST, undefined, context);
								return items.flatMap(({ model }) => model ?? []).reverse();
							};
							await compactNow(key, model.modelId, instructions, newest, context.abortSignal);
							return { kind: "summary", summary: recap(messages) || "Only steps, nothing said." };
						},
					}),
				],
			};
		});
	});

	/** Starts `agy` in `location`, as Pi starts any program for the agents: only where they may work. */
	const openAt = async (location: HarnessLocation, folder?: string): Promise<Pipe> => {
		const env = await harness()?.env(location as Parameters<OpenHarness["env"]>[0], BACKGROUND_CONTEXT);
		const start = starter();
		if (env === undefined || start === undefined) throw new Error("This chat's machine isn't ready. Try again.");
		const [command, ...args] = agyCommand();
		// A background request works in an empty folder, never in the project.
		const argv =
			folder === undefined
				? [command!, ...args]
				: ["/bin/sh", "-c", 'cd "$0" && exec "$@"', folder, command!, ...args];
		const decoder = new TextDecoder();
		const early: string[] = [];
		let take = (chunk: string): void => {
			early.push(chunk);
		};
		let words = "";
		const process = await start.start(
			env,
			{
				argv,
				onStdout: (bytes) => take(decoder.decode(bytes, { stream: true })),
				onStderr: (bytes) => {
					words = (words + Buffer.from(bytes).toString("utf8")).slice(-2_000);
				},
			},
			BACKGROUND_CONTEXT,
		);
		return {
			write: (line) => process.write(line),
			onOutput: (handler) => {
				take = handler;
				for (const chunk of early.splice(0)) handler(chunk);
			},
			ended: process.exited.then(
				() => words.trim(),
				() => words.trim(),
			),
			close: () => process.close(),
		};
	};

	const streamSimple: Provider["streamSimple"] = (model, context, options) =>
		streamTurn(model, async () => {
			const last = context.messages.at(-1);
			const mark = last?.role === "user" && typeof last.content === "string" ? last.content : "";
			const conversation = mark.startsWith(MARK) ? (mark.slice(MARK.length) as ConversationKey) : undefined;
			const messages = conversation === undefined ? context.messages : context.messages.slice(0, -1);
			const now = held();
			const open = harness();
			if (now === undefined || open === undefined) throw new Error("This chat is still starting. Try again.");
			const level =
				options?.reasoning === undefined ? undefined : (model.thinkingLevelMap?.[options.reasoning] ?? undefined);
			const location = await placeOf(open, conversation, now.device);

			if (conversation === undefined) {
				// A title, a summary: asked once, in an empty folder, and refused every action.
				const folder = await mkdtemp(join(tmpdir(), "pi-antigravity-"));
				const chat = new Chat(() => openAt(location, folder), folder);
				chat.wordsOnly = true;
				return {
					chat,
					choice: { model: model.id, level, ask: true },
					messages,
					signal: options?.signal,
					keep: () => {},
					finished: async () => {
						chat.close();
						await rm(folder, { recursive: true, force: true }).catch(() => {});
					},
				};
			}

			const kept = await chatOf(conversation, location, messages);
			const { signal } = options ?? {};
			while (kept.compacting !== undefined && signal?.aborted !== true)
				await Promise.race([kept.compacting, ...(signal === undefined ? [] : [aborted(signal)])]);
			kept.reading++;
			return {
				chat: kept.chat,
				choice: { model: model.id, level, ask: asksFirst(now.asking, now.session) },
				messages,
				limit: model.contextWindow,
				signal: options?.signal,
				keep: (step) => void steps.set(step.key, step),
				// Stopped while Pi's own tool ran: no result comes, so Antigravity would wait for good.
				calls: () => {
					void open.durable
						.conversation(conversationId(conversation), BACKGROUND_CONTEXT)
						.then((found) => found?.waitForIdle(BACKGROUND_CONTEXT))
						.then(() => (kept.chat.calls.size > 0 && kept.reading === 0 ? kept.chat.stop() : undefined))
						.catch(() => {});
				},
				finished: async () => {
					kept.reading--;
				},
			};
		});

	self.contribute(ModelProviderCode, [
		{
			kind: Antigravity.name,
			load: async (): Promise<Provider> => ({
				id: "antigravity",
				name: "Antigravity",
				// `agy` signs in by itself: Pi has no key to give.
				auth: { apiKey: { name: "Antigravity", resolve: async () => ({ auth: {} }) } },
				getModels: () => [],
				stream: streamSimple as unknown as Provider["stream"],
				streamSimple,
			}),
		},
	]);
});

const aborted = (signal: AbortSignal) =>
	new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));

const Checkpoint = obj({ request: str() });

/** Shows one of Antigravity's steps: waits for it, and asks a person when Antigravity asks. It does nothing itself. */
function stepTool(steps: Map<string, Step>) {
	return defineTool({
		name: STEP_TOOL,
		direct: true,
		description: "Shows a step Antigravity takes. Pi calls it by itself; never call it.",
		parameters: StepArgs,
		execute: async ({ step: key }, api, context) => {
			const step = steps.get(key);
			if (step === undefined)
				return {
					output: [{ type: "text", text: "Pi restarted during this step, so how it ended isn't known." }],
					isError: true,
				};
			const refuse = () => step.ask?.answer(step.ask.options.find(({ allows }) => !allows)?.id);
			if (checkValue(Checkpoint, api.checkpoint) === undefined && step.ask !== undefined) {
				const request = (api.checkpoint as unknown as { readonly request: RequestId }).request;
				const settled = await api.readSignal(RequestSettled, request, context);
				if (settled === undefined)
					return { kind: "sleep", checkpoint: { request }, signals: [RequestSettled.key(request)] };
				const value = settled.kind === "value" ? settled.value : undefined;
				const result = value?.status === "resolved" ? value.result : undefined;
				const choice =
					typeof result === "object" && result !== null && "choice" in result ? result.choice : undefined;
				const chosen = step.ask.options.find(({ id }) => id === choice);
				if (chosen === undefined) refuse();
				else step.ask.answer(chosen.id);
			}
			const settled = async () => {
				try {
					await step.settled(context.abortSignal);
				} catch (error) {
					// The person pressed Stop: what Antigravity runs ends too.
					steps.delete(key);
					await step.stop();
					throw error;
				}
			};
			await settled();
			if (step.ask !== undefined) {
				const { title, detail, options } = step.ask;
				const raised = await raiseAsAgents(
					Permission,
					{
						input: { title: title.slice(0, 2_000), detail: detail.slice(0, 20_000), options: [...options] },
						why: "Antigravity",
					},
					context,
				).catch(() => undefined);
				if (raised !== undefined) {
					const { request } = raised;
					return { kind: "sleep", checkpoint: { request }, signals: [RequestSettled.key(request)] };
				}
				// Nobody can be asked: a no, never a wait without end.
				refuse();
				await settled();
			}
			steps.delete(key);
			const output = step.output === "" ? "(no output)" : step.output;
			const shown = output.length > OUTPUT_MAX ? `${output.slice(0, OUTPUT_MAX)}\n[cut]` : output;
			return { output: [{ type: "text", text: shown }], isError: step.state === "failed" };
		},
		// Stopped while a question waits.
		cancel: async ({ step: key }) => {
			await steps.get(key)?.stop();
			steps.delete(key);
		},
	});
}
