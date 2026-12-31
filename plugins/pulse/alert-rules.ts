// When something deserves an alert. Pure: readings in, alerts begun and ended out, whatever the time between readings.
import type { SessionUse } from "./usage.ts";

export type AlertKind = "app" | "memory" | "disk";
export type Alert = {
	id: string;
	kind: AlertKind;
	/** The app holding the CPU, or the largest one for memory; empty for storage. */
	app: string;
	/** The Pi session that started most of it; empty for none. */
	session: string;
	/** CPU (100 is one core), memory pressure (1 or 2), or the percentage of storage free. */
	value: number;
	from: number;
	/** 0 while it goes on. */
	to: number;
	seen: boolean;
	dismissed: boolean;
};
export type Watched = {
	time: number;
	pressure: number;
	diskFree: number;
	apps: readonly { app: string; cpu: number; mem: number; system?: boolean }[];
	sessions: readonly SessionUse[];
};
export type Rules = Readonly<Record<AlertKind, boolean>>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How long each must last before it is told, and how long the same thing stays quiet after it ended. */
export const LASTS = { app: 10 * MINUTE, memory: 2 * MINUTE, disk: MINUTE } as const;
/** macOS's own background work (indexing, photo analysis) is routine and ends by itself: told only when it drags on. */
export const SYSTEM_LASTS = HOUR;
export const QUIET = { app: HOUR, memory: HOUR, disk: 24 * HOUR } as const;
/**
 * An app counts from about a full core (a stuck single-threaded program reads 95 to 100) and until it falls below 70%
 * of one, so one hovering at the line is one episode.
 */
const STARTS = 90;
const HOLDS = 70;
/** A dip this short doesn't end an episode. */
const DIP = 75_000;
/** No reading for this long: the Mac slept or Pi stopped, and nothing is known to have gone on. */
const GAP = 3 * MINUTE;

type Run = { kind: AlertKind; app: string; from: number; last: number; sum: number; count: number; alert?: Alert };

export class Watch {
	readonly #runs = new Map<string, Run>();
	readonly #ended = new Map<string, number>();
	#time = 0;
	/** Carries on from the alerts of before a restart: those still open go on if the next readings agree. */
	constructor(known: readonly Alert[] = [], now = 0) {
		for (const alert of known) {
			const key = keyOf(alert.kind, alert.app);
			if (alert.to === 0)
				this.#runs.set(key, {
					kind: alert.kind,
					app: alert.app,
					from: alert.from,
					last: now,
					sum: alert.value,
					count: 1,
					alert,
				});
			else this.#ended.set(key, Math.max(this.#ended.get(key) ?? 0, alert.to));
		}
		this.#time = now;
	}
	/** Takes a reading in; answers the alerts that begin and end with it. */
	feed(now: Watched, rules: Rules, muted: readonly string[]): { began: Alert[]; ended: Alert[] } {
		const began: Alert[] = [];
		const ended: Alert[] = [];
		const end = (key: string, run: Run) => {
			this.#runs.delete(key);
			if (!run.alert) return;
			const alert = { ...run.alert, to: run.last };
			this.#ended.set(key, run.last);
			ended.push(alert);
		};
		if (this.#time && now.time - this.#time > GAP) for (const [key, run] of [...this.#runs]) end(key, run);
		this.#time = now.time;

		const holding = new Map<string, { kind: AlertKind; app: string; value: number; lasts?: number }>();
		if (rules.app)
			for (const { app, cpu, system } of now.apps) {
				const key = keyOf("app", app);
				if (!muted.includes(app) && cpu >= (this.#runs.has(key) ? HOLDS : STARTS))
					holding.set(key, { kind: "app", app, value: cpu, lasts: system ? SYSTEM_LASTS : LASTS.app });
			}
		if (rules.memory && now.pressure > 0) {
			const largest = [...now.apps].sort((a, b) => b.mem - a.mem)[0];
			holding.set("memory", { kind: "memory", app: largest?.app ?? "", value: now.pressure });
		}
		if (rules.disk && now.diskFree < (this.#runs.has("disk") ? 11 : 10))
			holding.set("disk", { kind: "disk", app: "", value: now.diskFree });

		for (const [key, { kind, app, value, lasts = LASTS[kind] }] of holding) {
			const run = this.#runs.get(key) ?? { kind, app, from: now.time, last: now.time, sum: 0, count: 0 };
			this.#runs.set(key, run);
			run.last = now.time;
			run.sum += value;
			run.count += 1;
			const quiet = now.time - (this.#ended.get(key) ?? Number.NEGATIVE_INFINITY) < QUIET[kind];
			if (run.alert || quiet || now.time - run.from < lasts) continue;
			run.alert = {
				id: `${key}:${run.from}`,
				kind,
				app,
				session: kind === "disk" ? "" : starterOf(app, now, kind),
				value: kind === "app" ? run.sum / run.count : value,
				from: run.from,
				to: 0,
				seen: false,
				dismissed: false,
			};
			began.push(run.alert);
		}
		for (const [key, run] of [...this.#runs]) {
			const off = !rules[run.kind] || (run.kind === "app" && muted.includes(run.app));
			if (!holding.has(key) && (off || now.time - run.last > DIP)) end(key, run);
		}
		return { began, ended };
	}
}
const keyOf = (kind: AlertKind, app: string) => (kind === "app" ? `app:${app}` : kind);

/** The session behind at least half of what `app` uses now. */
function starterOf(app: string, now: Watched, kind: "app" | "memory"): string {
	const by = kind === "app" ? "cpu" : "mem";
	const all = now.apps.find((a) => a.app === app)?.[by] ?? 0;
	for (const s of now.sessions)
		if ((s.top.find((a) => a.app === app)?.[by] ?? 0) * 2 >= Math.max(1, all)) return s.session;
	return "";
}

/** An alert in words, for the notification and the page. */
export function wordsOf(alert: Alert, now: number): { title: string; detail: string } {
	const minutes = Math.max(1, Math.round(((alert.to || now) - alert.from) / MINUTE));
	const lasted =
		minutes < 60 ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
	const over = alert.to !== 0;
	const by = alert.session ? " Started by a Pi session." : "";
	if (alert.kind === "app") {
		const cores = (alert.value / 100).toFixed(1).replace(/\.0$/, "");
		return {
			title: `${alert.app} ${over ? "used" : "is using"} ${cores} CPU core${cores === "1" ? "" : "s"}`,
			detail: `${over ? "Lasted" : "For"} ${lasted}.${by}`,
		};
	}
	if (alert.kind === "memory")
		return {
			title: over ? "Memory was running low" : alert.value > 1 ? "Memory is running out" : "Memory is running low",
			detail:
				`${alert.app ? `${alert.app} ${over ? "used" : "uses"} the most.` : ""}${over ? ` Lasted ${lasted}.` : ""}${by}`.trim(),
		};
	return {
		title: over ? "Storage was nearly full" : "Storage is nearly full",
		detail: over ? "Over 10% free again." : `${Math.floor(alert.value)}% free.`,
	};
}
