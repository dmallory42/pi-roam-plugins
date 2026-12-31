// How a clicked notification reaches the page: the server says which chat to show, one page of the Mac app takes it.

import { bool, method, nul, obj, Server, type Static, str, union, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { nudgePlugin } from "./plugin.ts";

export const Click = obj({ id: str(), workspace: WorkspaceId });
export type Click = Static<typeof Click>;

export const Clicks = nudgePlugin.remote("clicks", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { latest: union([Click, nul()]) },
	methods: {
		/** Whether the caller is the first to take the click: only that page moves. */
		take: method(obj({ id: str() }), bool()),
	},
});
