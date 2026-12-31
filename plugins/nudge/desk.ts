// The notifications out now: each waits a moment before it shows (you may be answering already), and goes once it is over.

import type { Nudge } from "./rules.ts";

export type Notifier = { post(nudge: Nudge): void; remove(id: string): void };

export class Desk {
	readonly #notifier: Notifier;
	readonly #waitMs: number;
	readonly #waiting = new Map<string, NodeJS.Timeout>();
	readonly #shown = new Set<string>();

	constructor(notifier: Notifier, waitMs: number) {
		this.#notifier = notifier;
		this.#waitMs = waitMs;
	}

	/** Shows what `make` answers after the wait; `undefined`: nothing after all. */
	soon(id: string, make: () => Nudge | undefined): void {
		clearTimeout(this.#waiting.get(id));
		this.#waiting.set(
			id,
			setTimeout(() => {
				this.#waiting.delete(id);
				const nudge = make();
				if (nudge === undefined) return;
				this.#shown.add(id);
				this.#notifier.post(nudge);
			}, this.#waitMs),
		);
	}

	over(id: string): void {
		clearTimeout(this.#waiting.get(id));
		this.#waiting.delete(id);
		if (this.#shown.delete(id)) this.#notifier.remove(id);
	}

	close(): void {
		for (const timer of this.#waiting.values()) clearTimeout(timer);
		this.#waiting.clear();
	}
}
