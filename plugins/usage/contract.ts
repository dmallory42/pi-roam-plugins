// The API between the page and the server. Only the Pi's owner can use it.

import { arr, bool, int, method, num, obj, oneOf, opt, Server, type Static, str } from "@earendil-works/pi-roam/v1";
import { usagePlugin } from "./plugin.ts";

/** In display order. */
export const AGENTS = ["claude", "codex", "google"] as const;
export const AgentId = oneOf(...AGENTS);
export type AgentId = Static<typeof AgentId>;

export const Limit = obj({
	id: str(),
	/** For example "5-hour" or "Weekly, Gemini". */
	name: str(),
	/** Percentage left, from 0 to 100. */
	left: num({ min: 0, max: 100 }),
	/** When the limit resets, in milliseconds since 1970. Not set if the CLI doesn't say. */
	resetsAt: opt(int({ min: 0 })),
	/** Whether the title bar meter uses this limit. Limits for a single model aren't included. */
	main: bool(),
});
export type Limit = Static<typeof Limit>;

/** Why the limits couldn't be read. */
export const Problem = oneOf("missing", "signed-out", "failed");
export type Problem = Static<typeof Problem>;

export const AgentUsage = obj({
	agent: AgentId,
	plan: opt(str()),
	/** If the last read failed, these are from the last successful one. */
	limits: arr(Limit),
	/** When `limits` was last updated. */
	readAt: opt(int({ min: 0 })),
	problem: opt(Problem),
});
export type AgentUsage = Static<typeof AgentUsage>;

export const Usage = usagePlugin.remote("usage", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { agents: arr(AgentUsage) },
	methods: {
		/** Updates any limits last read more than `maxAge` milliseconds ago. */
		read: method(obj({ maxAge: int({ min: 0 }) })),
	},
});
