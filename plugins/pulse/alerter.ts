// The alerts as kept and told: settings and the latest alerts in a file beside the recordings, whoever follows them,
// and the macOS notification.
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Alert, type AlertKind, Watch, type Watched, wordsOf } from "./alert-rules.ts";

export type AlertsNow = {
	on: boolean;
	/** Whether an alert is also shown as a macOS notification. */
	notify: boolean;
	rules: Record<AlertKind, boolean>;
	muted: string[];
	/** The latest first. */
	alerts: Alert[];
};
const KEPT = 30;
export const FIRST: AlertsNow = {
	on: true,
	notify: true,
	rules: { app: true, memory: true, disk: true },
	muted: [],
	alerts: [],
};

/** Shows a macOS notification; `false` when macOS refused to run it (it doesn't say whether it was shown). */
export function notifyMac(title: string, detail: string): Promise<boolean> {
	// The texts are arguments, never part of the script: an app's name can't run as one.
	const script = ["on run argv", "display notification (item 2 of argv) with title (item 1 of argv)", "end run"];
	return new Promise((done) =>
		execFile(
			"/usr/bin/osascript",
			[...script.flatMap((line) => ["-e", line]), "--", title, detail],
			{ timeout: 10_000 },
			(error) => done(!error),
		),
	);
}

export class Alerter {
	readonly #dir: string;
	readonly #tell: (title: string, detail: string) => Promise<boolean>;
	readonly #followers = new Set<(now: AlertsNow) => void>();
	#now: AlertsNow = FIRST;
	#watch = new Watch();
	#saving: Promise<void> = Promise.resolve();
	constructor(dir: string, tell = notifyMac) {
		this.#dir = dir;
		this.#tell = tell;
	}
	get now() {
		return this.#now;
	}
	async start(time = Date.now()) {
		await mkdir(this.#dir, { recursive: true, mode: 0o700 });
		try {
			const kept: Partial<AlertsNow> = JSON.parse(await readFile(join(this.#dir, "alerts.json"), "utf8"));
			this.#now = { ...FIRST, ...kept, rules: { ...FIRST.rules, ...kept.rules } };
		} catch {
			this.#now = FIRST;
		}
		this.#watch = new Watch(this.#now.alerts, time);
	}
	follow(follower: (now: AlertsNow) => void): () => void {
		this.#followers.add(follower);
		return () => this.#followers.delete(follower);
	}
	feed(reading: Watched) {
		const { on, rules, muted, notify, alerts } = this.#now;
		const off = { app: false, memory: false, disk: false };
		const { began, ended } = this.#watch.feed(reading, on ? rules : off, muted);
		if (began.length + ended.length === 0) return;
		const closed = new Map(ended.map((a) => [a.id, a.to]));
		// What was seen or dismissed meanwhile stays so.
		const kept = alerts.map((a) => (closed.has(a.id) ? { ...a, to: closed.get(a.id) ?? 0 } : a));
		void this.set({ alerts: [...began, ...kept].slice(0, KEPT) });
		if (notify)
			for (const alert of began) {
				const { title, detail } = wordsOf(alert, reading.time);
				void this.#tell(title, detail);
			}
	}
	/** Changes what is kept, tells the followers, and resolves once it is saved. */
	set(change: Partial<AlertsNow>): Promise<void> {
		this.#now = { ...this.#now, ...change };
		for (const follower of this.#followers) follower(this.#now);
		const text = JSON.stringify(this.#now);
		const file = join(this.#dir, "alerts.json");
		const saved = this.#saving.then(async () => {
			await writeFile(`${file}.tmp`, text, { mode: 0o600 });
			await rename(`${file}.tmp`, file);
		});
		this.#saving = saved.catch((error) => console.error("pulse: alerts not saved:", error));
		return saved;
	}
	mark(ids: readonly string[], as: "seen" | "dismissed") {
		const alerts = this.#now.alerts.map((a) =>
			ids.includes(a.id) ? { ...a, seen: true, dismissed: a.dismissed || as === "dismissed" } : a,
		);
		return this.set({ alerts });
	}
	mute(app: string, on: boolean) {
		const others = this.#now.muted.filter((name) => name !== app);
		return this.set({
			muted: on ? [...others, app] : others,
			alerts: this.#now.alerts.map((a) =>
				on && a.kind === "app" && a.app === app ? { ...a, seen: true, dismissed: true } : a,
			),
		});
	}
	test() {
		return this.#tell("Pulse", "Test notification");
	}
}
