// Adds a PR icon to chats in the sidebar.
//
// Pi has no extension point for this, so the icons are added to the sidebar's DOM using its
// `data-coding-rail` and `data-coding-row` attributes. A Pi update that renames them would hide the icons.

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Pull } from "./contract.ts";
import { nameOf, PullIcon } from "./looks.tsx";
import styles from "./pull-request.module.css";
import { usePulls } from "./use-pulls.ts";

type Spot = { readonly key: number; readonly session: string; readonly element: HTMLElement };

export function RailIcons() {
	const chats = usePulls()?.data.chats;
	const mark = useRef<HTMLSpanElement>(null);
	const [spots, setSpots] = useState<readonly Spot[]>([]);
	useLayoutEffect(() => {
		const rail = mark.current?.closest<HTMLElement>("[data-coding-rail]");
		return rail == null ? undefined : watchRows(rail, setSpots);
	}, []);
	return (
		<>
			<span className={styles.watcher} ref={mark} />
			{spots.map(({ key, session, element }) => {
				const chat = chats?.find((one) => one.own && one.session === session);
				return chat === undefined ? null : createPortal(<RailIcon pull={chat.pull} />, element, key);
			})}
		</>
	);
}

function RailIcon({ pull }: { readonly pull: Pull }) {
	const name = nameOf(pull);
	return (
		<span
			aria-label={name}
			className={styles.rail}
			data-pull-rail={pull.number}
			data-status={pull.status}
			role="img"
			title={`${name}\n${pull.title}`}
		>
			<PullIcon status={pull.status} />
		</span>
	);
}

/** Adds an element for the icon to each sidebar row, and calls `changed` when the rows change. */
function watchRows(rail: HTMLElement, changed: (spots: readonly Spot[]) => void): () => void {
	let spots: Spot[] = [];
	let made = 0;
	const scan = () => {
		const rows = new Map<Element, string>();
		for (const row of rail.querySelectorAll("[data-coding-row]")) {
			const end = row.nextElementSibling;
			const session = row.getAttribute("data-coding-row");
			if (end !== null && session) rows.set(end, session);
		}
		const kept = spots.filter(({ element, session }) => {
			const stays = element.parentElement !== null && rows.get(element.parentElement) === session;
			if (stays) rows.delete(element.parentElement);
			else element.remove();
			return stays;
		});
		if (kept.length === spots.length && rows.size === 0) return;
		for (const [end, session] of rows) {
			const element = document.createElement("span");
			element.style.display = "contents";
			end.prepend(element);
			made += 1;
			kept.push({ key: made, session, element });
		}
		spots = kept;
		changed(spots);
	};
	let frame = 0;
	const changes = new MutationObserver(() => {
		cancelAnimationFrame(frame);
		frame = requestAnimationFrame(scan);
	});
	changes.observe(rail, { childList: true, subtree: true });
	scan();
	return () => {
		changes.disconnect();
		cancelAnimationFrame(frame);
		for (const { element } of spots) element.remove();
	};
}
