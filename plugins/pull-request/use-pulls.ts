import { useHeld, useMe } from "@earendil-works/pi-roam/v1/web";
import { Pulls } from "./contract.ts";

const READ = ["chats"] as const;

/** Returns the PRs for all chats. Undefined while loading, or if the user isn't the owner. */
export function usePulls() {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const hold = useHeld(Pulls, owner ? {} : undefined, READ);
	return hold.kind === "ready" ? hold.held : undefined;
}
