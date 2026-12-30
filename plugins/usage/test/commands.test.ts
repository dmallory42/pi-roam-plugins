// Tests the CLI requests using fake versions of the commands.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, it, mock } from "node:test";
import { standIns } from "../../../scripts/stand-ins.ts";
import { readPlan, UsageError } from "../commands.ts";
import { AGENTS, type AgentUsage } from "../contract.ts";
import { Readings } from "../readings.ts";

const dir = await mkdtemp(join(tmpdir(), "usage-test-"));
const path = process.env.PATH;
await standIns(dir);
process.env.PATH = `${dir}:${path}`;
after(() => rm(dir, { recursive: true, force: true }));
afterEach(() => {
	delete process.env.STAND_IN;
});

it("reads limits from each CLI", async () => {
	const least = await Promise.all(AGENTS.map(async (agent) => (await readPlan(agent)).limits[0]?.left));
	assert.deepEqual(least, [62, 88, 21]);
});

it("reports a signed-out CLI and times out if one hangs", async () => {
	const problem = (is: string) => (error: unknown) => error instanceof UsageError && error.problem === is;
	process.env.STAND_IN = "signed-out";
	await assert.rejects(readPlan("codex"), problem("signed-out"));
	await assert.rejects(readPlan("google"), problem("signed-out"));
	process.env.STAND_IN = "hang";
	await assert.rejects(readPlan("claude", 300), problem("failed"));
});

it("shares requests and keeps the last limits if one fails", async () => {
	mock.method(console, "warn", () => {});
	let now = 0;
	let reads = 0;
	let fails: UsageError | undefined;
	let agents: AgentUsage[] = [];
	const readings = new Readings(
		async () => {
			reads += 1;
			if (fails !== undefined) throw fails;
			return { limits: [{ id: "5h", name: "5-hour", left: 50, main: true }] };
		},
		(all) => {
			agents = all;
		},
		() => now,
	);
	await Promise.all([readings.read(1_000), readings.read(1_000)]);
	await readings.read(1_000);
	assert.equal(reads, 3, "one per service");
	now = 1_000;
	fails = new UsageError("failed", "offline");
	await readings.read(1_000);
	assert.deepEqual(agents[0], {
		agent: "claude",
		limits: [{ id: "5h", name: "5-hour", left: 50, main: true }],
		readAt: 0,
		problem: "failed",
	});
	now = 2_000;
	fails = new UsageError("signed-out", "sign in");
	await readings.read(1_000);
	assert.deepEqual(agents[0], { agent: "claude", limits: [], problem: "signed-out" });
});
