// Adds the usage meters to the title bar.

import { IconButton } from "@earendil-works/elanor-react";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { Popover, pageHold, RefreshIcon, useAction, useHeld, useMe, usePopup } from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { useCallback, useEffect, useState } from "react";
import { Usage } from "./contract.ts";
import { usagePlugin } from "./plugin.ts";
import styles from "./usage.module.css";
import { Limits, Meters, meterText } from "./view.tsx";

const READ = ["agents"] as const;
const EVERY_MS = 5 * 60_000;
const OPEN_MS = 60_000;

export default defineFacet((_host, self) => {
	pageHold(self, UsageItem);
});

function UsageItem() {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const hold = useHeld(Usage, owner ? {} : undefined, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	const popup = usePopup();
	const [reading, setReading] = useState(false);
	const [now, setNow] = useState(() => Date.now());

	const read = useCallback(
		async (maxAge: number) => {
			if (held === undefined) return;
			setReading(true);
			await overlap((ctx) => held.plain.read({ maxAge }, ctx));
			setReading(false);
			setNow(Date.now());
		},
		[held, overlap],
	);
	const every = popup.open ? OPEN_MS : EVERY_MS;
	useEffect(() => {
		const seen = () => {
			// Allow for timers that fire slightly early.
			if (document.visibilityState === "visible") void read(every - 5_000);
		};
		seen();
		const timer = setInterval(seen, every);
		document.addEventListener("visibilitychange", seen);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", seen);
		};
	}, [read, every]);

	if (held === undefined) return null;
	const { agents } = held.data;
	const label = meterText(agents, now);
	return (
		<TitleBarItem id={usagePlugin.id("meters")}>
			<Popover.Root {...popup}>
				<Popover.Trigger aria-label={label} className={styles.button} data-usage-button="" title={label}>
					<Meters agents={agents} now={now} />
				</Popover.Trigger>
				<Popover.Portal>
					<Popover.Positioner align="end" side="bottom" sideOffset={6}>
						<Popover.Popup className={styles.popup} data-usage-popup="">
							<div className={styles.head}>
								<Popover.Title>Usage</Popover.Title>
								<IconButton
									aria-label="Refresh"
									disabled={reading}
									focusableWhenDisabled
									hierarchy="tertiary"
									onClick={() => void read(0)}
									title="Refresh"
								>
									<RefreshIcon />
								</IconButton>
							</div>
							<Limits agents={agents} now={now} />
						</Popover.Popup>
					</Popover.Positioner>
				</Popover.Portal>
			</Popover.Root>
		</TitleBarItem>
	);
}
