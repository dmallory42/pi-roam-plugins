// The API between the page and the chat's worker. It needs the same permission as changing the chat's model.

import { method, obj, Session, SessionId } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { clearPlugin } from "./plugin.ts";

export const Clear = clearPlugin.remote("clear", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: {
		/** Replaces `conversation`, which must be the chat's main one, with an empty one. Returns the new one. */
		clear: method(obj({ conversation: ConversationKey }), obj({ conversation: ConversationKey })),
	},
	ticks: { configure: { gives: ["clear"] } },
});
