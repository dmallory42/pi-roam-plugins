// The page: when a notification is clicked, one window of the Mac app shows that chat.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { navigate, pageHold, useAction, useHeld, useMe } from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";
import { Clicks } from "./contract.ts";

const READ = ["latest"] as const;
/** The Mac app's web view, not a browser tab or a phone. */
const inMacApp = () =>
	(window as { webkit?: { messageHandlers?: { piHost?: unknown } } }).webkit?.messageHandlers?.piHost !== undefined &&
	["127.0.0.1", "localhost"].includes(location.hostname);

export default defineFacet((_host, self) => {
	pageHold(self, OpenClicked);
});

function OpenClicked() {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner && inMacApp();
	const hold = useHeld(Clicks, owner ? {} : undefined, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const click = held?.data.latest ?? null;
	const { overlap } = useAction(held);
	useEffect(() => {
		if (held === undefined || click === null) return;
		// A window on screen goes first; a hidden one only if there is no other.
		const timer = setTimeout(
			() =>
				void overlap((ctx) => held.plain.take({ id: click.id }, ctx)).then((taken) => {
					if (taken.kind === "done" && taken.value) navigate(`/at/w/${click.workspace}?app=pi.coding.app`);
				}),
			document.visibilityState === "visible" ? 0 : 1_000,
		);
		return () => clearTimeout(timer);
	}, [held, click, overlap]);
	return null;
}
