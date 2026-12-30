// The API between the page and the server. Only the Pi's owner can use it, because `gh` uses their account.

import { arr, bool, int, method, obj, oneOf, Server, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { pullRequestPlugin } from "./plugin.ts";

/** See `statusOf` for the order of priority. */
export const Status = oneOf(
	"merged",
	"closed",
	"failing",
	"conflicts",
	"changes",
	"running",
	"draft",
	"review",
	"approved",
	"open",
);
export type Status = Static<typeof Status>;

export const Check = obj({ name: str(), url: str() });
export type Check = Static<typeof Check>;

export const Pull = obj({
	url: str(),
	repo: str(),
	number: int({ min: 1 }),
	title: str(),
	status: Status,
	failing: arr(Check),
	running: int({ min: 0 }),
	passed: int({ min: 0 }),
});
export type Pull = Static<typeof Pull>;

/** `own` is false when the chat hasn't finished a turn on this branch yet. */
export const ChatPull = obj({ session: SessionId, own: bool(), pull: Pull });
export type ChatPull = Static<typeof ChatPull>;

export const Pulls = pullRequestPlugin.remote("pulls", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { chats: arr(ChatPull) },
	methods: {
		/** Refreshes a chat's PR if the current data is out of date. */
		look: method(obj({ session: SessionId })),
	},
});
