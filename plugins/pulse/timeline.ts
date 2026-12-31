// The recorded history: one row a minute, and what a stretch of it shows. Pure, shared by the server and the page.
import type { AppUse, SessionUse } from "./usage.ts";

/** What a row is made of: one reading. */
export type Reading = {
	time: number;
	cpu: number;
	mem: number;
	pressure: number;
	rx: number | null;
	tx: number | null;
	read: number | null;
	write: number | null;
	battery: number | null;
	apps: AppUse[];
	sessions: SessionUse[];
};
type Use = [name: string, cpu: number, mem: number];
/** A minute (or a wider bucket): averages, with the highest CPU reading and the worst memory pressure. */
export type Row = {
	t: number;
	cpu: number;
	peak: number;
	mem: number;
	pressure: number;
	rx: number | null;
	tx: number | null;
	read: number | null;
	write: number | null;
	battery: number | null;
	apps: Use[];
	sessions: Use[];
};
export type Event = {
	kind: "cpu" | "memory" | "app" | "gap";
	from: number;
	to: number;
	app: string;
	value: number;
};
export type Timeline = {
	from: number;
	to: number;
	step: number;
	since: number | null;
	recording: boolean;
	rows: Row[];
	events: Event[];
};
export const MINUTE = 60_000;
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
const meanOf = (values: (number | null)[]) => {
	const known = values.filter((v) => v !== null);
	return known.length ? round(mean(known), 0) : null;
};
/** Averages named uses over `count` readings: one missing from a reading counts as nothing there. */
function mergeUses(lists: Use[][], keep: number): Use[] {
	const sums = new Map<string, Use>();
	for (const list of lists)
		for (const [name, cpu, mem] of list) {
			const sum = sums.get(name) ?? [name, 0, 0];
			sum[1] += cpu;
			sum[2] += mem;
			sums.set(name, sum);
		}
	const all = [...sums.values()].map(([n, c, m]): Use => [n, round(c / lists.length), round(m / lists.length, 0)]);
	const busy = [...all].sort((a, b) => b[1] - a[1]).slice(0, keep);
	const large = [...all].sort((a, b) => b[2] - a[2]).slice(0, keep);
	return [...new Set([...busy, ...large])].sort((a, b) => b[1] - a[1]);
}

/** One minute's readings as its row. */
export function rowOf(t: number, readings: readonly Reading[]): Row {
	return {
		t,
		cpu: round(mean(readings.map((r) => r.cpu))),
		peak: round(Math.max(...readings.map((r) => r.cpu))),
		mem: round(mean(readings.map((r) => r.mem))),
		pressure: Math.max(...readings.map((r) => r.pressure)),
		rx: meanOf(readings.map((r) => r.rx)),
		tx: meanOf(readings.map((r) => r.tx)),
		read: meanOf(readings.map((r) => r.read)),
		write: meanOf(readings.map((r) => r.write)),
		battery: readings.at(-1)?.battery ?? null,
		apps: mergeUses(
			readings.map((r) => r.apps.map((a): Use => [a.app, a.cpu, a.mem])),
			14,
		),
		sessions: mergeUses(
			readings.map((r) => r.sessions.map((s): Use => [s.session, s.cpu, s.mem])),
			12,
		),
	};
}

/** Rows joined into buckets of `step`. */
export function bucket(rows: readonly Row[], step: number): Row[] {
	const groups = new Map<number, Row[]>();
	for (const row of rows) {
		const t = Math.floor(row.t / step) * step;
		const group = groups.get(t);
		if (group) group.push(row);
		else groups.set(t, [row]);
	}
	return [...groups].map(([t, group]) =>
		group.length === 1
			? { ...(group[0] as Row), t }
			: {
					t,
					cpu: round(mean(group.map((r) => r.cpu))),
					peak: Math.max(...group.map((r) => r.peak)),
					mem: round(mean(group.map((r) => r.mem))),
					pressure: Math.max(...group.map((r) => r.pressure)),
					rx: meanOf(group.map((r) => r.rx)),
					tx: meanOf(group.map((r) => r.tx)),
					read: meanOf(group.map((r) => r.read)),
					write: meanOf(group.map((r) => r.write)),
					battery: group.at(-1)?.battery ?? null,
					apps: mergeUses(
						group.map((r) => r.apps),
						14,
					),
					sessions: mergeUses(
						group.map((r) => r.sessions),
						12,
					),
				},
	);
}

/** Runs of at least `least` minutes in which `value` answers something, broken by a miss or a gap. */
function runs(rows: readonly Row[], least: number, value: (row: Row) => number | undefined) {
	const found: { from: number; to: number; value: number; rows: Row[] }[] = [];
	let run: Row[] = [];
	const end = () => {
		const first = run[0],
			last = run.at(-1);
		if (first && last && run.length >= least)
			found.push({
				from: first.t,
				to: last.t + MINUTE,
				value: Math.max(...run.map((r) => value(r) ?? 0)),
				rows: run,
			});
		run = [];
	};
	for (const row of rows) {
		const previous = run.at(-1);
		if (previous && row.t - previous.t > 2 * MINUTE) end();
		if (value(row) === undefined) end();
		else run.push(row);
	}
	end();
	return found;
}
const leader = (rows: Row[], by: 1 | 2) =>
	mergeUses(
		rows.map((r) => r.apps),
		8,
	).sort((a, b) => b[by] - a[by])[0]?.[0] ?? "";

/** What stands out in minute rows: a busy CPU, memory pressure, one app holding a core, minutes not recorded. */
export function eventsIn(rows: readonly Row[]): Event[] {
	const events: Event[] = [];
	for (const r of runs(rows, 2, (row) => (row.cpu >= 60 ? row.cpu : undefined)))
		events.push({ kind: "cpu", from: r.from, to: r.to, app: leader(r.rows, 1), value: r.value });
	for (const r of runs(rows, 1, (row) => (row.pressure > 0 ? row.pressure : undefined)))
		events.push({ kind: "memory", from: r.from, to: r.to, app: leader(r.rows, 2), value: r.value });
	const names = new Set(rows.flatMap((r) => r.apps.filter((a) => a[1] >= 90).map((a) => a[0])));
	// Already told as the busy CPU's cause.
	for (const app of names)
		for (const r of runs(rows, 10, (row) => {
			const cpu = row.apps.find((a) => a[0] === app)?.[1] ?? 0;
			return cpu >= 90 ? cpu : undefined;
		}))
			if (!events.some((e) => e.kind === "cpu" && e.app === app && e.from < r.to && r.from < e.to))
				events.push({ kind: "app", from: r.from, to: r.to, app, value: r.value });
	rows.forEach((row, i) => {
		const previous = rows[i - 1];
		if (previous && row.t - previous.t >= 5 * MINUTE)
			events.push({ kind: "gap", from: previous.t + MINUTE, to: row.t, app: "", value: 0 });
	});
	return events.sort((a, b) => b.from - a.from);
}
