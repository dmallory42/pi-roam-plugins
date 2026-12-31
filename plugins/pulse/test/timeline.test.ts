import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Recorder } from "../recorder.ts";
import { bucket, eventsIn, MINUTE, type Reading, rowOf } from "../timeline.ts";
import { bySession, type Proc } from "../usage.ts";

const T0 = Math.floor(1_800_000_000_000 / MINUTE) * MINUTE;
const reading = (time: number, cpu = 10, app = 20): Reading => ({
	time,
	cpu,
	mem: 50,
	pressure: 0,
	rx: null,
	tx: 100,
	read: 0,
	write: 0,
	battery: 80,
	apps: [{ app: "Build", cpu: app, mem: 100, count: 1 }],
	sessions: [],
});
const minute = (i: number, cpu = 10, app = 20) => rowOf(T0 + i * MINUTE, [reading(T0 + i * MINUTE, cpu, app)]);

test("a session is charged for its worker and everything below it, nothing else", () => {
	const p = (pid: number, ppid: number, cpu: number): Proc => ({
		pid,
		ppid,
		cpu,
		mem: 1,
		name: `p${pid}`,
		app: `p${pid}`,
	});
	const [a, b] = bySession(
		[p(1, 0, 50), p(10, 1, 5), p(11, 10, 40), p(12, 11, 20), p(20, 1, 1)],
		[
			{ session: "b", pid: 20 },
			{ session: "a", pid: 10 },
			{ session: "gone", pid: 99 },
		],
	);
	assert.deepEqual([a?.session, a?.cpu, a?.count, b?.session, b?.cpu], ["a", 65, 3, "b", 1]);
});
test("a session's parts: Pi, a command by its programs, a terminal by its name", () => {
	const p = (pid: number, ppid: number, name: string, mem = 1): Proc => ({
		pid,
		ppid,
		cpu: 1,
		mem,
		name,
		app: name,
	});
	const processes = [
		p(10, 1, "Pi session"),
		p(11, 10, "bash"),
		p(12, 11, "ffmpeg"),
		p(13, 10, "bash", 0),
		p(30, 2, "zsh"),
		p(31, 30, "node", 9),
		p(40, 2, "zsh"),
	];
	const [a, b] = bySession(
		processes,
		[{ session: "a", pid: 10 }],
		[
			{ session: "a", pid: 30, name: "dev" },
			{ session: "b", pid: 40, name: "Terminal 1" },
			{ session: "b", pid: 99, name: "gone" },
		],
	);
	assert.deepEqual(
		a?.parts.map((x) => [x.kind, x.name, x.programs, x.mem]),
		[
			["pi", "", [], 1],
			["command", "", ["ffmpeg"], 2],
			["terminal", "dev", ["node"], 10],
		],
	);
	assert.deepEqual([a?.count, b?.parts.length, b?.parts[0]?.programs], [5, 1, []]);
});
test("events: a busy CPU with its cause told once, an app holding a core, and gaps", () => {
	const told = (rows: ReturnType<typeof minute>[]) =>
		eventsIn(rows)
			.map((e) => [e.kind, e.app, (e.to - e.from) / MINUTE])
			.sort();
	const held = [...Array(12)].map((_, i) => minute(i, 10, 120));
	assert.deepEqual(told([...held, minute(30)]), [
		["app", "Build", 12],
		["gap", "", 18],
	]);
	assert.deepEqual(told(held.map((_, i) => minute(i, i < 3 ? 80 : 10, 120))), [["cpu", "Build", 3]]);
});
test("buckets average CPU and keep its peak", () => {
	const [row] = bucket([minute(0, 10), minute(1, 90)], 10 * 365 * 86_400_000);
	assert.deepEqual([row?.cpu, row?.peak, row?.rx], [50, 90, null]);
});
test("records a row a minute, prunes old days, survives a restart, and clears", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pulse-"));
	try {
		const r = new Recorder(dir);
		await r.start();
		await r.add(reading(T0 - 9 * 86_400_000));
		await r.add(reading(T0, 10));
		await r.add(reading(T0 + 30_000, 30));
		await r.add(reading(T0 + MINUTE, 50));
		await r.flush();
		const again = new Recorder(dir);
		await again.start();
		const line = await again.timeline(T0 - 10 * 86_400_000, T0 + 5 * MINUTE, 1e9);
		assert.deepEqual(
			line.rows.map((x) => [x.t - T0, x.cpu]),
			[
				[0, 20],
				[MINUTE, 50],
			],
		);
		assert.equal(line.since, T0);
		await again.setOn(false);
		await again.add(reading(T0 + 2 * MINUTE));
		await again.flush();
		assert.equal((await again.rows(T0, T0 + 5 * MINUTE)).length, 2);
		const off = new Recorder(dir);
		await off.start();
		assert.equal(off.on, false);
		await off.clear();
		assert.equal((await off.rows(T0, T0 + 5 * MINUTE)).length, 0);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
