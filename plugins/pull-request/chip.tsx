// The PR status under the message box, and its popover.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import { Popover, useAction, usePopup } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useRef } from "react";
import type { Pull } from "./contract.ts";
import { nameOf, PullIcon, STATUS } from "./looks.tsx";
import styles from "./pull-request.module.css";
import { usePulls } from "./use-pulls.ts";

/** How often to ask for a refresh. The server decides whether to contact GitHub. */
const LOOK_MS = 20_000;
const FAILING_SHOWN = 8;

export function PullChip({ where }: ComposerButtonProps) {
	return where.session === undefined ? null : <OfChat session={where.session} />;
}

function OfChat({ session }: { readonly session: SessionId }) {
	const held = usePulls();
	const { overlap } = useAction(held);
	useEffect(() => {
		if (held === undefined) return;
		const look = () => {
			if (document.visibilityState === "visible") void overlap((ctx) => held.plain.look({ session }, ctx));
		};
		look();
		const timer = setInterval(look, LOOK_MS);
		document.addEventListener("visibilitychange", look);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", look);
		};
	}, [held, overlap, session]);
	const pull = held?.data.chats.find((chat) => chat.session === session)?.pull;
	return pull === undefined ? null : <Chip pull={pull} />;
}

export function Chip({ pull }: { readonly pull: Pull }) {
	const popup = usePopup();
	const card = useRef<HTMLDivElement>(null);
	return (
		<Popover.Root {...popup}>
			<Popover.Trigger
				aria-label={nameOf(pull)}
				className={styles.chip}
				data-pull-chip={pull.number}
				data-status={pull.status}
				title={pull.title}
			>
				<PullIcon status={pull.status} />
				<span className={styles.number}>#{pull.number}</span>
				<span className={styles.status}>{STATUS[pull.status]}</span>
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align="start" side="top" sideOffset={6}>
					<Popover.Popup className={styles.popup} data-pull-popup="" initialFocus={card} ref={card}>
						<Details pull={pull} />
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

function Details({ pull }: { readonly pull: Pull }) {
	const { failing, running, passed } = pull;
	const counts = [
		failing.length > 0 ? `${failing.length} failing` : "",
		running > 0 ? `${running} running` : "",
		passed > 0 ? `${passed} passed` : "",
	].filter(Boolean);
	return (
		<>
			<p className={styles.where}>
				{pull.repo} #{pull.number}
			</p>
			<Popover.Title className={styles.title}>{pull.title}</Popover.Title>
			<p className={styles.state} data-status={pull.status}>
				<PullIcon status={pull.status} />
				{STATUS[pull.status]}
			</p>
			<p className={styles.where}>{counts.length === 0 ? "No checks" : `Checks: ${counts.join(", ")}`}</p>
			{failing.length === 0 ? null : (
				<ul className={styles.failing}>
					{failing.slice(0, FAILING_SHOWN).map(({ name, url }, at) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: checks can have the same name and URL.
						<li key={at}>
							{url === "" ? (
								name
							) : (
								<a href={url} rel="noopener noreferrer" target="_blank">
									{name}
								</a>
							)}
						</li>
					))}
					{failing.length > FAILING_SHOWN ? <li>and {failing.length - FAILING_SHOWN} more</li> : null}
				</ul>
			)}
			<a className={styles.open} href={pull.url} rel="noopener noreferrer" target="_blank">
				Open on GitHub
			</a>
		</>
	);
}
