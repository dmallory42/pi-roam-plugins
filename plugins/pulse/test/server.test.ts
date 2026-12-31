import assert from "node:assert/strict";
import { test } from "node:test";
import { readStats, type Stats } from "../stats.ts";

test("owner snapshot source coalesces concurrent samples", async () => {
	const [a, b] = await Promise.all([readStats(), readStats()]);
	assert.equal(a, b);
	const d: Stats = JSON.parse(a);
	assert.ok(
		d.cores.length &&
			d.cpu >= 0 &&
			d.cpu <= 100 &&
			d.processes.length &&
			d.free < d.size &&
			d.memory.every(Number.isFinite),
	);
	assert.ok(Math.abs(d.user + d.system - d.cpu) < 1e-6);
	assert.ok(!d.groups.length || d.groups.length === d.cores.length);
	assert.ok(d.load.length === 3 && d.load.every(Number.isFinite));
	assert.match(d.pressure, /^(Normal|Warning|Critical|Unavailable)$/);
	assert.equal(typeof d.thermal, "string");
	for (const n of [d.cached, d.swap, d.gpu, d.diskRead, d.diskWrite])
		assert.ok(n === null || (Number.isFinite(n) && n >= 0));
	assert.ok(d.gpu === null || d.gpu <= 100);
	assert.ok(d.volumes.some((v) => v.name && v.size === d.size && v.free === d.free));
	const self = d.processes.find((p) => p.pid === process.pid);
	assert.ok(self);
	assert.equal(self.ppid, process.ppid);
	assert.ok(self.threads === null || (Number.isInteger(self.threads) && self.threads > 0));
	assert.ok(self.app);
	const system = (name: string) => d.processes.find((p) => p.name === name)?.system;
	assert.deepEqual([self.system, system("WindowServer"), system("launchd")], [false, true, true]);
	assert.ok(!self.name.includes("/") && !self.name.includes("server.test.ts"));
});
