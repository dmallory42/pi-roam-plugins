// The dashboard's own live readings, kept while it is open, and its settings. The recorded history is the server's.
import type { Stats } from "./stats.ts";
export const windows = { "1m": 60, "5m": 300, "1h": 3600 };
export type Range = keyof typeof windows;
export const used = (d: Stats) => d.memory.reduce((sum, v) => sum + v, 0);
export function point(d: Stats) {
	return {
		time: d.time,
		cpu: d.cpu,
		mem: (100 * used(d)) / d.ram,
		pressure: d.pressure === "Critical" ? 2 : d.pressure === "Warning" ? 1 : 0,
		disk: 100 * (1 - d.free / d.size),
		read: d.diskRead,
		write: d.diskWrite,
		rx: d.rx,
		tx: d.tx,
		battery: d.battery ? parseFloat(d.battery) : null,
	};
}
export type Point = ReturnType<typeof point>;
/** The last hour: every reading of the last 5 minutes, one a minute before. */
export function append(samples: Point[], p: Point) {
	return [...samples.filter((s) => s.time > p.time - 3_600_000 && s.time < p.time), p].filter(
		(s, i, all) =>
			s.time >= p.time - 300_000 || Math.floor(s.time / 60_000) !== Math.floor((all[i + 1]?.time ?? 0) / 60_000),
	);
}
export type Prefs = { interval: number; range: Range };
const KEY = "mal.pulse.v2.";
export function settings(): Prefs {
	try {
		// 0.2 could keep readings in the browser; the server's recorder replaced that.
		localStorage.removeItem(`${KEY}history`);
		const p = JSON.parse(localStorage.getItem(`${KEY}prefs`) ?? "null");
		return {
			interval: [2, 5, 10].includes(p?.interval) ? p.interval : 2,
			range: Object.hasOwn(windows, p?.range) ? p.range : "5m",
		};
	} catch {
		return { interval: 2, range: "5m" };
	}
}
export function save(prefs: Prefs) {
	try {
		localStorage.setItem(`${KEY}prefs`, JSON.stringify(prefs));
	} catch {
		// Private browsing: the settings last until the page closes.
	}
}
