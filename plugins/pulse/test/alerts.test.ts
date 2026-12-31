import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Alert, Watch, type Watched, wordsOf } from "../alert-rules.ts";
import { Alerter } from "../alerter.ts";

const T0 = 1_800_000_000_000;
const MIN = 60_000;
const ALL = { app: true, memory: true, disk: true };
const at = (minutes: number, cpu = 5, more: Partial<Watched> = {}): Watched => ({
	time: T0 + minutes * MIN,
	pressure: 0,
	diskFree: 50,
	apps: [{ app: "Build", cpu, mem: 500 }],
	sessions: [],
	...more,
});
/** Feeds a reading every 30 seconds from `from` to `to` minutes. */
function run(w: Watch, from: number, to: number, reading: (m: number) => Watched, rules = ALL, muted: string[] = []) {
	const began: [string, number][] = [];
	const ended: [string, number][] = [];
	for (let m = from; m < to; m += 0.5) {
		const r = w.feed(reading(m), rules, muted);
		began.push(...r.began.map((a): [string, number] => [a.app || a.kind, m]));
		ended.push(...r.ended.map((a): [string, number] => [a.app || a.kind, (a.to - T0) / MIN]));
	}
	return { began, ended };
}

test("an app is told once after 10 minutes, ends when it calms down, then stays quiet for an hour", () => {
	const w = new Watch();
	const busy = (m: number) => at(m, m < 25 || (m >= 40 && m < 60) || m >= 100 ? 150 : 5);
	const { began, ended } = run(w, 0, 130, busy);
	assert.deepEqual(began, [
		["Build", 10],
		["Build", 110],
	]);
	assert.deepEqual(ended, [["Build", 24.5]]);
});
test("9 busy minutes are nothing; a short dip or hovering near a core is one episode", () => {
	assert.deepEqual(run(new Watch(), 0, 30, (m) => at(m, m < 9 ? 300 : 5)).began, []);
	const dips = run(new Watch(), 0, 30, (m) => at(m, m === 5 ? 10 : m % 2 ? 80 : 130));
	assert.deepEqual([dips.began.length, dips.ended.length], [1, 0]);
});
test("a stuck single-threaded program just under a full core counts", () => {
	assert.deepEqual(run(new Watch(), 0, 15, (m) => at(m, m % 2 ? 97.2 : 99.5)).began, [["Build", 10]]);
});
test("macOS background work is told after an hour, other apps after 10 minutes", () => {
	const system = (m: number): Watched =>
		at(m, 0, { apps: [{ app: "mediaanalysisd", cpu: 130, mem: 1, system: true }] });
	assert.deepEqual(run(new Watch(), 0, 59, system).began, []);
	assert.deepEqual(run(new Watch(), 0, 70, system).began, [["mediaanalysisd", 60]]);
});
test("sleep ends an episode instead of counting towards it", () => {
	const w = new Watch();
	run(w, 0, 8, (m) => at(m, 200));
	assert.deepEqual(run(w, 480, 489, (m) => at(m, 200)).began, []);
});
test("muted apps and rules switched off say nothing, and muting ends one going on", () => {
	assert.deepEqual(run(new Watch(), 0, 20, (m) => at(m, 200), ALL, ["Build"]).began, []);
	assert.deepEqual(run(new Watch(), 0, 20, (m) => at(m, 200), { ...ALL, app: false }).began, []);
	const w = new Watch();
	run(w, 0, 12, (m) => at(m, 200));
	assert.equal(w.feed(at(12, 200), ALL, ["Build"]).ended.length, 1);
});
test("memory and storage, naming the largest app and the session that started it", () => {
	const top = [{ app: "Build", cpu: 200, mem: 400, count: 1 }];
	const sessions = [{ session: "s1", cpu: 200, mem: 400, count: 1, top, parts: [] }];
	const w = new Watch();
	let first: Alert | undefined;
	for (let m = 0; m < 5; m += 0.5) first ??= w.feed(at(m, 5, { pressure: 1, sessions }), ALL, []).began[0];
	assert.deepEqual([first?.kind, first?.app, first?.session], ["memory", "Build", "s1"]);
	assert.deepEqual(run(new Watch(), 0, 200, (m) => at(m, 5, { diskFree: 10.4 - (m % 2) })).began, [["disk", 1.5]]);
});
test("kept across a restart: an open alert goes on without a second notification", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pulse-"));
	const told: string[] = [];
	const tell = async (title: string) => told.push(title) > 0;
	try {
		const a = new Alerter(dir, tell);
		await a.start(T0);
		let followed = 0;
		a.follow(() => followed++);
		for (let m = 0; m < 12; m += 0.5) a.feed(at(m, 250));
		const id = a.now.alerts[0]?.id ?? "";
		await a.mark([id], "seen");
		assert.equal(followed, 2);
		const b = new Alerter(dir, tell);
		await b.start(T0 + 12.5 * MIN);
		for (let m = 13; m < 30; m += 0.5) b.feed(at(m, m < 20 ? 250 : 5));
		await b.mute("Build", true);
		assert.deepEqual(told, ["Build is using 2.5 CPU cores"]);
		const [kept] = b.now.alerts;
		assert.deepEqual([b.now.alerts.length, kept?.to, kept?.seen, kept?.dismissed], [1, T0 + 19.5 * MIN, true, true]);
		assert.equal(kept && wordsOf(kept, 0).detail, "Lasted 20 minutes.");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
