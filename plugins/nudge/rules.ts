// What is worth a notification, and when one no longer is. Nothing here touches Pi or macOS.

/** One notification; `id` tells it apart, and a later one with the same id takes its place. */
export type Nudge = {
	readonly id: string;
	readonly title: string;
	readonly body: string;
	/** The chat (or place) a click opens. */
	readonly workspace: string;
	/** The answer was on screen: tell only if nobody is at the Mac with Pi in front. */
	readonly seen?: boolean;
};

const BODY_MAX = 220;
export function short(text: string): string {
	const line = text.replace(/\s+/g, " ").trim();
	return line.length > BODY_MAX ? `${line.slice(0, BODY_MAX - 1).trimEnd()}…` : line;
}

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
/** A question mark that ends a sentence, not one inside an address or code. */
const ASKS = /\?["'”’)*_]*(?:\s|$)/;

/** The question an answer ends on, or `undefined`. A list of choices after the question belongs to it. */
export function questionIn(answer: string): string | undefined {
	const paragraphs = answer
		.replace(/```[\s\S]*?(?:```|$)/g, "")
		.replace(/`[^`\n]*`/g, (code) => code.replaceAll("?", ""))
		.split(/\n\s*\n/)
		.map((one) => one.trim())
		.filter((one) => one !== "");
	while (paragraphs.length > 0) {
		const last = paragraphs.pop()!;
		if (ASKS.test(last)) return short(last.replace(/[*_`#]/g, ""));
		if (!last.split("\n").every((line) => LIST_ITEM.test(line) || /^\s{2,}/.test(line))) return undefined;
	}
	return undefined;
}

/** A chat as the list of sessions tells it. */
export type Chat = {
	readonly id: string;
	readonly name: string;
	readonly attention: string;
	readonly touchedAt: number;
	readonly answeredAt: number;
	/** The newest answer the person has seen; 0 for none. */
	readonly readAt: number;
};

export type ChatChanges = {
	/** Finished with a new answer: worth reading for a question. */
	readonly answered: Chat[];
	readonly failed: Chat[];
	/** At work again: what was told of it before is over. */
	readonly working: Chat[];
};

/** Follows the chats: only what happens after `since` counts, so a restart repeats nothing. */
export class ChatWatch {
	readonly #since: number;
	readonly #known = new Map<string, { failed: boolean; answeredAt: number }>();

	constructor(since: number) {
		this.#since = since;
	}

	feed(chats: readonly Chat[]): ChatChanges {
		const changes: ChatChanges = { answered: [], failed: [], working: [] };
		for (const chat of chats) {
			const before = this.#known.get(chat.id) ?? { failed: chat.touchedAt <= this.#since, answeredAt: this.#since };
			const failed = chat.attention === "failed";
			const working = chat.attention === "working";
			if (working) changes.working.push(chat);
			if (failed && !before.failed) changes.failed.push(chat);
			const answered = !working && !failed && chat.answeredAt > before.answeredAt;
			if (answered) changes.answered.push(chat);
			this.#known.set(chat.id, { failed, answeredAt: answered ? chat.answeredAt : before.answeredAt });
		}
		return changes;
	}
}
