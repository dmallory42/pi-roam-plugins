// Nudge on Pi's real server, in a folder of its own, the model scripted: what it tells and takes back. Nothing reaches
// macOS (`NUDGE_TEST_LOG`).
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	Request,
	RequestInbox,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { Clicks } from "../contract.ts";

const dir = await mkdtemp(join(tmpdir(), "nudge-test-"));
const log = join(dir, "log");
process.env.NUDGE_TEST_LOG = log;
after(() => rm(dir, { recursive: true, force: true }));

let t: TestServer;
let owner: PagePerson;
beforeEach(async () => {
	await writeFile(log, "");
	t = await testServer({ plugins: [fileURLToPath(new URL("..", import.meta.url)), TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
});
afterEach(() => t?.close(context));

type Line = { post?: { id: string; title: string; body: string; workspace: string; seen?: boolean }; remove?: string };
const lines = async (): Promise<Line[]> =>
	(await readFile(log, "utf8"))
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
async function told(what: (line: Line) => boolean): Promise<Line> {
	for (let tries = 0; tries < 200; tries++) {
		const found = (await lines()).find(what);
		if (found) return found;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(`never told; the log has ${JSON.stringify(await lines())}`);
}
const quiet = () => new Promise((resolve) => setTimeout(resolve, 1_500));

async function as<T>(who: PagePerson, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return (await t.client(who, context)).root(fn, context);
}

async function chat(name: string, script: Parameters<typeof testModelProvider>[1]["script"]): Promise<SessionId> {
	const things = await t.host.get(Things, {}, context);
	const pi = await things.pi({}, context);
	const provider = await testModelProvider(t, { workspace: pi, by: owner, script }, context);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const by = { kind: "person", person: owner.person } as const;
	const made = await makeWorkspace(things, SessionWorkspace, { workspace: pi, name, input: { model }, by }, context);
	return sessionOf(made.workspace);
}

async function say(session: SessionId, words: string): Promise<void> {
	await as(owner, async (ctx) => {
		const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
		const { rows } = await until(things.list, (list) => list.rows.length > 0, within("the agent", ctx));
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, rows[0]!)! });
		const main = (await until(agent.main!, (key) => key !== null, within("its main", ctx)))!;
		const feed = await ctx.get(AgentConversation, { session, conversation: main });
		await withTicks(feed, "send")!.submit({ parts: [words], whenBusy: "steer", requestId: uuidv7() }, ctx);
	});
}

it("tells of a question, and takes it back once the chat goes on", async () => {
	const session = await chat("Studio", ["All done.\n\nShall I push it?", "Pushed."]);
	await say(session, "Fix it");
	const { post } = await told(({ post }) => post !== undefined);
	assert.deepEqual(post, {
		id: `answer:${session}`,
		title: "Studio has a question",
		body: "Shall I push it?",
		workspace: session,
		seen: false,
	});
	await say(session, "Yes");
	await told(({ remove }) => remove === `answer:${session}`);
	await quiet();
	assert.equal((await lines()).length, 2, "a plain answer tells nothing");
});

it("tells of a request, and takes it back once answered", async () => {
	const code = `return await tools.pi__things__workspace__ask({ question: "Which colour?", choices: ["Red", "Blue"], why: "To paint" })`;
	const session = await chat("Painter", [callAnswer("codemode", { code }), "Waiting for you."]);
	await say(session, "Paint it");
	const { post } = await told(({ post }) => post !== undefined);
	assert.equal(post!.title, "Painter needs you");
	assert.match(post!.body, /Which colour\?/);
	assert.equal(post!.workspace, session);
	await as(owner, async (ctx) => {
		const { rows } = await (await ctx.get(RequestInbox, {})).actionablePage({ limit: 5 }, ctx);
		const request = await ctx.get(Request, { request: rows[0]!.request });
		await withTicks(request, "respond")!.answer({ answer: { text: "Red" } }, ctx);
	});
	await told(({ remove }) => remove === post!.id);
});

it("hands a click to one page only, and takes no other text for a chat", async () => {
	const session = await chat("Clicked", ["Hi."]);
	const runtime = await t.host.registry(ServerRuntime, context);
	const file = join(runtime.value.stateDir, "mal.nudge", "clicked");
	await as(owner, async (ctx) => {
		const clicks = await ctx.get(Clicks, {});
		await until(clicks.latest, () => true, within("the clicks", ctx));
		await writeFile(file, "../../etc");
		await quiet();
		assert.equal(clicks.latest.value, null);
		await writeFile(file, session);
		const click = (await until(clicks.latest, (one) => one !== null, within("the click", ctx)))!;
		assert.equal(click.workspace, session);
		assert.deepEqual(
			[await clicks.take({ id: click.id }, ctx), await clicks.take({ id: click.id }, ctx)],
			[true, false],
		);
	});
});
