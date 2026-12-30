// Keeps track of which PR belongs to each chat, and when to refresh it.
//
// A chat is linked to a PR when it finishes a turn on that branch. Opening a chat is not enough, because
// another chat may have switched the branch in a shared folder.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ChatPull, Pull } from "./contract.ts";
import type { Ask } from "./gh.ts";
import { isOver } from "./pull.ts";

export type Kept = {
	readonly session: SessionId;
	readonly folder: string;
	readonly own: boolean;
	readonly pull: Pull;
	/** When the chat last finished a turn on this PR. */
	readonly workedAt: number;
};

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** How long to wait before refreshing. PRs with running checks refresh more often. */
const FRESH = { screen: MINUTE, screenRunning: 20 * SECOND, sidebar: 5 * MINUTE, sidebarRunning: MINUTE };
/** How long to wait after a failed request. */
const RETRY = 5 * MINUTE;
/** The number of PRs to refresh for the sidebar, and the number to store. */
const FOLLOWED = 20;
const KEPT = 300;

export class Tracker {
	readonly #ask: Ask;
	readonly #changed: (chats: readonly Kept[]) => void;
	readonly #now: () => number;
	readonly #chats = new Map<SessionId, Kept>();
	/** The time and result of the last request for each chat. */
	readonly #asked = new Map<SessionId, { readonly at: number; readonly answered: boolean }>();
	/** Runs each chat's requests one at a time. */
	readonly #busy = new Map<SessionId, Promise<void>>();

	constructor(ask: Ask, changed: (chats: readonly Kept[]) => void, now: () => number = Date.now) {
		this.#ask = ask;
		this.#changed = changed;
		this.#now = now;
	}

	/** Restores saved chats after a restart. */
	restore(chats: readonly Kept[]): void {
		for (const chat of chats) if (!this.#chats.has(chat.session)) this.#chats.set(chat.session, chat);
		this.#tell();
	}

	/** Called when a chat finishes a turn. */
	worked(session: SessionId, folder: string): Promise<void> {
		return this.#queue(session, async () => {
			const known = this.#chats.get(session);
			const answer = await this.#ask(folder);
			if (answer.kind === "found" && (!isOver(answer.pull) || answer.pull.url === known?.pull.url)) {
				this.#asked.set(session, { at: this.#now(), answered: true });
				this.#set({ session, folder, own: true, pull: answer.pull, workedAt: this.#now() });
			} else if (known?.own === true) await this.#again(known);
			else this.#nothing(session, answer.kind !== "unknown");
		});
	}

	/** Called while a chat is open. */
	look(session: SessionId, folder: string): Promise<void> {
		return this.#queue(session, async () => {
			const known = this.#chats.get(session);
			if (!this.#due(session, known?.pull, "screen")) return;
			if (known?.own === true) {
				if (!isOver(known.pull)) await this.#again(known);
				return;
			}
			const answer = await this.#ask(folder);
			if (answer.kind === "found" && !isOver(answer.pull)) {
				this.#asked.set(session, { at: this.#now(), answered: true });
				this.#set({ session, folder, own: false, pull: answer.pull, workedAt: 0 });
			} else this.#nothing(session, answer.kind !== "unknown");
		});
	}

	/** Refreshes the open PRs shown in the sidebar. */
	async follow(): Promise<void> {
		const open = [...this.#chats.values()]
			.filter(({ own, pull }) => own && !isOver(pull))
			.sort((a, b) => b.workedAt - a.workedAt)
			.slice(0, FOLLOWED);
		// Run these one at a time to limit the number of `gh` processes.
		for (const { session } of open)
			await this.#queue(session, async () => {
				const known = this.#chats.get(session);
				if (known !== undefined && this.#due(session, known.pull, "sidebar")) await this.#again(known);
			});
	}

	#due(session: SessionId, pull: Pull | undefined, where: "screen" | "sidebar"): boolean {
		const asked = this.#asked.get(session);
		if (asked === undefined) return true;
		const fresh = FRESH[pull !== undefined && pull.running > 0 ? (`${where}Running` as const) : where];
		return this.#now() - asked.at >= (asked.answered ? fresh : RETRY);
	}

	async #again(known: Kept): Promise<void> {
		const answer = await this.#ask(known.folder, known.pull.url);
		this.#asked.set(known.session, { at: this.#now(), answered: answer.kind !== "unknown" });
		if (answer.kind === "found") this.#set({ ...known, pull: answer.pull });
	}

	#nothing(session: SessionId, answered: boolean): void {
		this.#asked.set(session, { at: this.#now(), answered });
		if (answered && this.#chats.get(session)?.own === false && this.#chats.delete(session)) this.#tell();
	}

	#set(chat: Kept): void {
		const before = this.#chats.get(chat.session);
		this.#chats.set(chat.session, chat);
		if (this.#chats.size > KEPT) {
			const oldest = [...this.#chats.values()].reduce((a, b) => (b.workedAt < a.workedAt ? b : a));
			this.#chats.delete(oldest.session);
		}
		if (JSON.stringify(before) !== JSON.stringify(chat)) this.#tell();
	}

	#tell(): void {
		this.#changed([...this.#chats.values()]);
	}

	#queue(session: SessionId, work: () => Promise<void>): Promise<void> {
		const next = (this.#busy.get(session) ?? Promise.resolve()).then(work);
		const settled = next.catch(() => {});
		this.#busy.set(session, settled);
		void settled.then(() => this.#busy.get(session) === settled && this.#busy.delete(session));
		return next;
	}
}

export const shown = ({ session, own, pull }: Kept): ChatPull => ({ session, own, pull });
