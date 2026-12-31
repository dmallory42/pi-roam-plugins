// The plugin on Pi's real server, with a stand-in `agy` that always says its memory is far over the limit: Pi must not
// compact after every step.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner as machineOwner, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { Antigravity } from "../contract.ts";

const home = await mkdtemp(join(tmpdir(), "agy-test-"));
const before = process.env.HOME;
process.env.HOME = home;
after(async () => {
	process.env.HOME = before;
	await rm(home, { recursive: true, force: true });
});
await mkdir(join(home, ".local/bin"), { recursive: true });
const agy = join(home, ".local/bin/agy");
await writeFile(
	join(home, "agy.cjs"),
	`
const { appendFileSync } = require("node:fs");
const log = (line) => appendFileSync(__dirname + "/log", line + "\\n");
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const update = (u) => send({ method: "session/update", params: { update: u } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const options = [
	{ id: "model", category: "model", options: [{ value: "gemini-test", name: "Gemini Test" }] },
	{ id: "thought_level", category: "thought_level", options: [{ value: "low" }] },
];
const take = async ({ id, method, params }) => {
	if (method === "session/new") return send({ id, result: { sessionId: "s1", configOptions: options } });
	if (method === "session/set_config_option") return send({ id, result: { configOptions: options } });
	if (method !== "session/prompt") return id === undefined ? undefined : send({ id, result: {} });
	if (JSON.stringify(params.prompt).includes("<conversation>")) {
		update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "A summary." } });
		return send({ id, result: { stopReason: "end_turn" } });
	}
	const said = params.prompt.map(({ text }) => text).join("|").replace(/<sender[^]*?(\\/>|<\\/sender>)\\s*/, "");
	log(said);
	if (said.startsWith("/compact")) {
		await wait(600);
		log("compacted");
		return send({ id, result: { stopReason: "end_turn" } });
	}
	for (let n = 1; n <= 6; n++) {
		const call = { toolCallId: "c" + n, kind: "execute", rawInput: { CommandLine: "step " + n } };
		update({ sessionUpdate: "tool_call", ...call, status: "in_progress" });
		await wait(150);
		const text = "words of a long output ".repeat(1500);
		update({ sessionUpdate: "tool_call_update", ...call, status: "completed", content: [{ type: "content", content: { type: "text", text } }] });
		update({ sessionUpdate: "usage_update", used: 500000, size: 1048576 });
		await wait(150);
	}
	update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All done." } });
	send({ id, result: { stopReason: "end_turn" } });
};
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => take(JSON.parse(line)));
`,
);
// Node's own path may hold a space, which a `#!` line can't.
await writeFile(agy, `#!/bin/sh\nexec "${process.execPath}" "${join(home, "agy.cjs")}"\n`);
await chmod(agy, 0o755);

it("compacts only when asked, right away, and a message sent meanwhile waits", async () => {
	const t = await testServer({ plugins: [fileURLToPath(new URL("..", import.meta.url))] }, context);
	try {
		const owner = await machineOwner(t, context);
		const things = await t.host.get(Things, {}, context);
		const pi = await things.pi({}, context);
		const by = { kind: "person", person: owner.person } as const;
		const { thing } = await makeThing(
			things,
			Antigravity,
			{ workspace: pi, name: "Antigravity", input: {}, by },
			context,
		);
		const model = { provider: thing as never, model: ids.model("gemini-test"), thinking: "low" } as const;
		// Offered once the stand-in listed its models.
		const make = async (tries = 100): Promise<Awaited<ReturnType<typeof makeWorkspace>>> => {
			try {
				const input = { model };
				return await makeWorkspace(things, SessionWorkspace, { workspace: pi, name: "Long", input, by }, context);
			} catch (error) {
				if (tries === 0) throw error;
				await new Promise((resolve) => setTimeout(resolve, 100));
				return make(tries - 1);
			}
		};
		const made = await make();
		const session = sessionOf(made.workspace);
		await (await t.client(owner, context)).root(async (ctx) => {
			const list = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
			const { rows } = await until(list.list, (now) => now.rows.length > 0, within("the agent", ctx));
			const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, rows[0]!)! });
			const main = (await until(agent.main!, (key) => key !== null, within("its main", ctx)))!;
			const feed = await ctx.get(AgentConversation, { session, conversation: main });
			const read = withTicks(feed, "read")!;
			const send = (text: string) =>
				withTicks(feed, "send")!.submit({ parts: [text], whenBusy: "steer", requestId: uuidv7() }, ctx);
			const compact = (args = {}) => withTicks(feed, "configure")!.compact(args, ctx);
			const compactions = async () => {
				const { items } = await read.entries({ limit: 90, order: "descending" }, ctx);
				return (items as { kind: string }[]).filter(({ kind }) => kind === "pi.compaction").length;
			};
			const prompts = async () => (await readFile(join(home, "log"), "utf8")).trim().split("\n");
			const eventually = async (what: string, check: () => Promise<boolean>) => {
				for (let tries = 0; tries < 200; tries++) {
					if (await check()) return;
					await new Promise((resolve) => setTimeout(resolve, 100));
				}
				throw new Error(`never ${what}: ${await prompts()}`);
			};
			const answered = (count: number) =>
				eventually(`answered ${count}`, async () => {
					const { items } = await read.entries({ limit: 90, order: "descending" }, ctx);
					return JSON.stringify(items).split('"All done."').length > count;
				});

			await send("Go");
			await answered(1);
			assert.equal(await compactions(), 0, "not by itself, however long Antigravity's memory is");

			await compact();
			assert.deepEqual(await prompts(), ["Go", "/compact", "compacted"]);
			assert.equal(await compactions(), 1, "shown in the chat");

			await send("Again");
			await answered(2);
			assert.deepEqual((await prompts()).slice(3), ["Again"], "it goes on, and is told nothing twice");
			assert.equal(await compactions(), 1);

			const compacting = compact({ instructions: "the colour" });
			await eventually("compacting", async () => (await prompts()).some((line) => line.includes("the colour")));
			await send("Meanwhile");
			await compacting;
			await answered(3);
			const last = (await prompts()).slice(4);
			assert.deepEqual(last.slice(-2), ["compacted", "Meanwhile"], last.join(" / "));
			assert.equal(await compactions(), 2);
		}, context);
	} finally {
		await t.close(context);
	}
});
