// Pi's tools as `agy` reaches them: the program it is told to start, spoken to over its pipes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, it } from "node:test";
import type { Json } from "../acp.ts";
import { Bridge, type Call } from "../bridge.ts";

let bridge: Bridge;
let child: ReturnType<typeof spawn>;
afterEach(async () => {
	child.kill();
	await bridge.close();
});

async function connect(patience?: number) {
	bridge = new Bridge(patience);
	bridge.offer([{ name: "codemode", description: "Runs a script.", parameters: { type: "object" } }]);
	const calls: Call[] = [];
	bridge.onCall((call) => {
		calls.push(call);
		return true;
	});
	const server = (await bridge.server()) as { command: string; args: string[] };
	child = spawn(server.command, server.args, { stdio: ["pipe", "pipe", "inherit"] });
	const heard: Json[] = [];
	const waiting = new Map<number, (message: Json) => void>();
	createInterface({ input: child.stdout! }).on("line", (line) => {
		const message = JSON.parse(line);
		heard.push(message);
		waiting.get(message.id)?.(message);
	});
	let next = 0;
	const ask = (method: string, params: Json = {}) =>
		new Promise<Json>((resolve) => {
			const id = ++next;
			waiting.set(id, resolve);
			child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
		});
	const called = async (name: string, args: Json) =>
		((await ask("tools/call", { name, arguments: args })).result as { content: { text: string }[] }).content[0]!.text;
	return { server, calls, heard, ask, called };
}
const until = async (check: () => boolean) => {
	for (let tries = 0; !check(); tries++) {
		assert.ok(tries < 200);
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
};
const result = (text: string) => ({ content: [{ type: "text", text }], isError: false });

it("lists Pi's tools, says when they change, and passes a call and its result on", async () => {
	const { server, calls, heard, ask, called } = await connect();
	assert.equal((await stat(dirname(server.args.at(-1)!))).mode & 0o777, 0o700, "for this user only");
	assert.ok((await ask("initialize", { protocolVersion: "2025-11-25" })).result);
	assert.ok((await ask("server/discover")).error, "a method it doesn't know is refused, not left waiting");
	const names = async () =>
		((await ask("tools/list")).result as { tools: { name: string }[] }).tools.map(({ name }) => name);
	assert.deepEqual(await names(), ["codemode", "wait"]);
	bridge.offer([]);
	await until(() => heard.some(({ method }) => method === "notifications/tools/list_changed"));
	assert.deepEqual(await names(), ["wait"]);

	const said = called("codemode", { code: "return 1" });
	await until(() => calls.length === 1);
	assert.deepEqual([calls[0]!.name, calls[0]!.args], ["codemode", { code: "return 1" }]);
	calls[0]!.answer(result("1"));
	assert.equal(await said, "1");
	assert.deepEqual(bridge.untold(), []);
});

it("answers before agy gives up, and gives the result to who waits", async () => {
	const { calls, called } = await connect(60);
	assert.match(await called("codemode", {}), /Still running.*"call":"p1"/);
	assert.match(await called("wait", { call: "p1" }), /Still running/);
	const waits = called("wait", { call: "p1" });
	calls[0]!.answer(result("late"));
	assert.equal(await waits, "late");
	assert.match(await called("wait", { call: "p1" }), /No call/);

	await called("codemode", {});
	calls[1]!.answer(result("nobody waits"));
	assert.deepEqual(
		bridge.untold().map(({ id }) => id),
		["p2"],
	);
});

it("ends what still runs when its turn is over", async () => {
	const { calls, called } = await connect();
	const said = called("codemode", {});
	await until(() => calls.length === 1);
	bridge.drop();
	assert.equal(await said, "Stopped.");
});
