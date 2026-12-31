// The agents' answers, from readings and rows. Times are local, with their offset.
import { invalid, type Static } from "@earendil-works/pi-roam/v1";
import type { HistoryAnswer, Now, ProcessAnswer, ProcessArgs } from "./own.ts";
import type { Stats } from "./stats.ts";
import type { Event, Row, Timeline } from "./timeline.ts";
import { byApp, type SessionUse } from "./usage.ts";

const PRESSURE = ["Normal", "Warning", "Critical"];
const one = (n: number) => Math.round(n * 10) / 10;
const oneOrNull = (n: number | null) => (n === null ? null : one(n));
export function local(time: number): string {
	const offset = -new Date(time).getTimezoneOffset();
	const two = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, "0");
	const wall = new Date(time + offset * 60_000).toISOString().slice(0, 19);
	return `${wall}${offset < 0 ? "-" : "+"}${two(offset / 60)}:${two(offset % 60)}`;
}
export function timeOf(text: string | undefined, otherwise: number): number {
	if (text === undefined) return otherwise;
	const time = Date.parse(text);
	if (!Number.isFinite(time)) throw invalid("args", `pulse: ${text} is no time; give one like ${local(otherwise)}`);
	return time;
}
export function nowAnswer(d: Stats, sessions: SessionUse[], mine: string): Static<typeof Now> {
	const text = (s: string | undefined) => s ?? "";
	return {
		time: local(d.time),
		machine: `${text(d.chip)}, ${d.cores.length} cores, macOS ${d.version}`,
		cpuPercent: one(d.cpu),
		loadAverage: d.load.map(one),
		gpuPercent: oneOrNull(d.gpu),
		memory: {
			usedGiB: one(d.memory.reduce((a, b) => a + b, 0)),
			totalGiB: one(d.ram),
			pressure: d.pressure,
			swapGiB: oneOrNull(d.swap),
		},
		disk: {
			freeGB: one(d.free),
			sizeGB: one(d.size),
			readBytesPerSecond: oneOrNull(d.diskRead),
			writeBytesPerSecond: oneOrNull(d.diskWrite),
		},
		network: { downBytesPerSecond: oneOrNull(d.rx), upBytesPerSecond: oneOrNull(d.tx) },
		battery: { charge: d.battery, source: text(d.source), status: text(d.charging), remaining: d.remaining },
		apps: byApp(d.processes)
			.slice(0, 12)
			.map((a) => ({ app: a.app, cpu: one(a.cpu), memoryMiB: Math.round(a.mem) })),
		sessions: sessions.map((s) => ({
			session: s.session,
			thisSession: s.session === mine,
			cpu: one(s.cpu),
			memoryMiB: Math.round(s.mem),
		})),
		listeningPorts: d.ports.slice(0, 60).map((p) => ({ port: p.port, pid: p.pid, process: p.name })),
	};
}
function said(e: Event): string {
	if (e.kind === "cpu") return `CPU busy (up to ${Math.round(e.value)}% of the Mac), mostly ${e.app}`;
	if (e.kind === "memory") return `Memory pressure ${PRESSURE[e.value] ?? "raised"}, largest app ${e.app}`;
	if (e.kind === "app") return `${e.app} held about ${one(e.value / 100)} cores`;
	return "Nothing recorded (asleep, Pi not running, or recording off)";
}
/** Averages over the rows; an app or session missing from a row counts as nothing there. */
function totals(rows: Row[], of: "apps" | "sessions"): [string, number, number][] {
	const sums = new Map<string, [string, number, number]>();
	for (const row of rows)
		for (const [name, cpu, mem] of row[of]) {
			const sum = sums.get(name) ?? [name, 0, 0];
			sum[1] += cpu / rows.length;
			sum[2] += mem / rows.length;
			sums.set(name, sum);
		}
	return [...sums.values()].sort((a, b) => b[1] - a[1]);
}
export function historyAnswer(line: Timeline, now: number, mine: string): Static<typeof HistoryAnswer> {
	return {
		now: local(now),
		from: local(line.from),
		to: local(line.to),
		recording: line.recording,
		recordedSince: line.since === null ? null : local(line.since),
		minutesPerPoint: line.step / 60_000,
		points: line.rows.map((r) => ({
			time: local(r.t),
			cpuPercent: r.cpu,
			peakCpuPercent: r.peak,
			memoryPercent: r.mem,
			pressure: PRESSURE[r.pressure] ?? "Unavailable",
			topApp: r.apps[0]?.[0] ?? "",
		})),
		events: line.events.slice(0, 40).map((e) => ({ what: said(e), from: local(e.from), to: local(e.to) })),
		apps: totals(line.rows, "apps")
			.slice(0, 12)
			.map(([app, cpu, mem]) => ({ app, cpu: one(cpu), memoryMiB: Math.round(mem) })),
		sessions: totals(line.rows, "sessions").map(([session, cpu, mem]) => ({
			session,
			thisSession: session === mine,
			cpu: one(cpu),
			memoryMiB: Math.round(mem),
		})),
	};
}
export function processAnswer(
	d: Stats,
	workers: { session: string; pid: number }[],
	{ search, session, sort, limit }: Static<typeof ProcessArgs>,
): Static<typeof ProcessAnswer> {
	const term = search?.toLowerCase();
	// A session's worker and terminals, then everything below them.
	const below = new Set(workers.filter((w) => w.session === session).map((w) => w.pid));
	if (session !== undefined)
		for (let size = -1; size !== below.size; ) {
			size = below.size;
			for (const p of d.processes) if (below.has(p.ppid)) below.add(p.pid);
		}
	const found = d.processes
		.filter((p) => session === undefined || below.has(p.pid))
		.filter((p) => !term || p.name.toLowerCase().includes(term) || p.app.toLowerCase().includes(term))
		.sort((a, b) => (sort === "memory" ? b.mem - a.mem : b.cpu - a.cpu));
	return {
		matched: found.length,
		processes: found.slice(0, limit ?? 25).map((p) => ({
			pid: p.pid,
			parent: p.ppid,
			name: p.name,
			app: p.app,
			cpu: one(p.cpu),
			memoryMiB: Math.round(p.mem),
			ports: d.ports.filter((x) => x.pid === p.pid).map((x) => x.port),
		})),
	};
}
