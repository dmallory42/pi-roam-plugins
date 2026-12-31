// Clears chats on a real Pi server with a fake model.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	type PagePerson,
	person,
	owner as serverOwner,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { Clear } from "../contract.ts";

const plugin = fileURLToPath(new URL("../", import.meta.url));

let server: TestServer;
let owner: PagePerson;
let workspace: WorkspaceId;
let session: SessionId;

beforeEach(async () => {
	server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	owner = await serverOwner(server, context);
	const by = { kind: "person", person: owner.person } as const;
	const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	// The fake model picks its answer by how many of its own it can see, so an empty chat gets the first one again.
	const spawn = 'return tools.pi__subagents__tools__spawn({ name: "helper", task: "Wait", context: "fork" })';
	const script = [
		"This is my first answer.",
		callAnswer("codemode", { code: spawn }),
		callAnswer("bash", { command: "sleep 5" }),
		"The helper has finished.",
	];
	const provider = await testModelProvider(server, { workspace: pi, by: owner, script }, context);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	workspace = await server.host.root(async (ctx) => {
		const input = { workspace: pi, name: "Work", input: { model }, by };
		return (await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, input, ctx)).workspace;
	}, context);
	session = sessionOf(workspace);
});
afterEach(() => server?.close(context));

const as = async <T>(who: PagePerson, work: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> =>
	(await server.client(who, context)).root(work, context);

const agentOf = async (ctx: Ctx<PiRoamPrincipal>) => {
	const { list } = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const { rows } = await until(list, (now) => now.rows.length > 0, within("the agent", ctx));
	return ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, rows[0]!)! });
};

const main = () =>
	as(owner, async (ctx) => {
		const agent = await agentOf(ctx);
		return (await until(agent.main, (key) => key !== null, within("the main conversation", ctx)))!;
	});

const say = (conversation: ConversationKey, words: string) =>
	as(owner, async (ctx) => {
		const feed = await ctx.get(AgentConversation, { session, conversation });
		await withTicks(feed, "send")!.submit({ parts: [words], whenBusy: "steer", requestId: uuidv7() }, ctx);
	});

type View = { entries?: unknown; docs: Record<string, { run?: unknown; tools?: unknown[] } | undefined> } | null;
const waitFor = (conversation: ConversationKey, what: string, test: (view: View) => boolean) =>
	as(owner, async (ctx) => {
		const feed = withTicks(await ctx.get(AgentConversation, { session, conversation }), "read")!;
		await until(feed.view, (view) => test(view as View), within(what, ctx));
	});
const idle = (view: View) => view !== null && view.docs["pi.live"]?.run === undefined;
const answered = (conversation: ConversationKey, words: string) =>
	waitFor(conversation, words, (view) => idle(view) && JSON.stringify(view?.entries ?? "").includes(words));

const clear = (conversation: ConversationKey, who = owner) =>
	as(who, async (ctx) => withTicks(await ctx.get(Clear, { session }), "configure")!.clear({ conversation }, ctx));

const entriesOf = (conversation: ConversationKey) =>
	as(owner, async (ctx) => {
		const feed = withTicks(await ctx.get(AgentConversation, { session, conversation }), "read")!;
		return (await feed.entries({ limit: 100 }, ctx)).items;
	});

it("stops the agent and gives the chat an empty conversation with the same model", async () => {
	const old = await main();
	await say(old, "Hello.");
	await answered(old, "first answer");
	await say(old, "Start a helper and do something slow.");
	await waitFor(old, "a running command", (view) =>
		JSON.stringify(view?.docs["pi.live"]?.tools ?? "").includes('"bash"'),
	);

	const { conversation } = await clear(old);
	assert.notEqual(conversation, old);
	assert.equal(await main(), conversation);
	assert.deepEqual(await entriesOf(conversation), []);
	await waitFor(old, "the old conversation to stop", idle);

	await say(conversation, "Hello again.");
	await answered(conversation, "first answer");
	await waitFor(conversation, "the helper's report", (view) =>
		JSON.stringify(view?.entries ?? "").includes("The helper has finished."),
	);
	assert.doesNotMatch(JSON.stringify(await entriesOf(old)), /The helper has finished/);

	server = await server.restart(context);
	assert.equal(await main(), conversation, "still clear after a restart");
	assert.deepEqual(server.errors, []);
});

it("leaves an empty chat alone", async () => {
	const old = await main();
	assert.deepEqual(await clear(old), { conversation: old });
});

it("only clears the main conversation, for people who can change the chat", async () => {
	const old = await main();
	await say(old, "Hello.");
	await answered(old, "first answer");
	await assert.rejects(clear("999" as ConversationKey), /main conversation/);
	const participant = await person(server, { name: "Paul", in: [workspace], role: "participant" }, context);
	await as(participant, async (ctx) =>
		assert.equal(withTicks(await ctx.get(Clear, { session }), "configure"), undefined),
	);
	assert.equal(await main(), old);
});
