// What every part of the plugin shares: the model provider, the tool that shows one of Antigravity's steps, and the
// question a person answers when a chat asks first.

import { admin, arr, bool, method, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import { ModelProvider, type ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";
import { messages } from "./messages.ts";
import { antigravityPlugin } from "./plugin.ts";

export const PROVIDER_TYPE = "antigravity" as ProviderTypeId;
export const API = "antigravity-acp";
export const STEP_TOOL = "antigravity_step";

/** Which chats ask before each edit and command. A session listed in `sessions` overrides `everywhere`. */
export const Asking = obj({
	everywhere: bool(),
	sessions: arr(obj({ session: str({ max: 100 }), ask: bool() })),
});
export type Asking = Static<typeof Asking>;

export const asksFirst = ({ everywhere, sessions }: Asking, session: string | undefined): boolean =>
	sessions.find((one) => one.session === session)?.ask ?? everywhere;

/** One thing at Global, made with the plugin. `agy` owns the sign-in: nothing here holds a credential. */
export const Antigravity = antigravityPlugin.thing("provider", {
	implements: ModelProvider,
	version: 1,
	seed: { name: "Antigravity", input: {} },
	input: obj({}),
	state: {
		asking: Asking,
		/** This device's id: the only machine `agy` is started on. */
		device: str(),
	},
	methods: {
		/** Whether `session` asks first; without a session, every chat that has no choice of its own. */
		setAsking: method(obj({ session: opt(str({ max: 100 })), ask: bool() })),
	},
	ticks: {
		// People only: an agent never loosens its own rules.
		configure: { label: messages.message("tickConfigure"), for: "people", gives: ["setAsking"], atLeast: admin },
	},
});

export const StepKind = oneOf("read", "edit", "run", "search", "other");
export type StepKind = Static<typeof StepKind>;
export const StepArgs = obj({ step: str(), title: str(), kind: StepKind });
export type StepArgs = Static<typeof StepArgs>;

/** Antigravity asks before it acts: shown in the chat and the Inbox. */
export const Permission = antigravityPlugin.request("permission", {
	version: 1,
	input: obj({
		title: str({ max: 2_000 }),
		detail: str({ max: 20_000 }),
		options: arr(obj({ id: str(), name: str(), allows: bool() })),
	}),
	answer: obj({ choice: str({ max: 256 }) }),
	answeredBy: { atLeast: admin },
	raisedBy: "agents",
	workerRaise: true,
	notice: false,
	title: messages.message("permissionTitle"),
	describe: ({ title }) => title,
});
