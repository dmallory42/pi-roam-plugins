// Follows the owner's Inbox and chats on the server, so it tells also while no Pi window is open.

import { join } from "node:path";
import {
	type Context,
	contribute,
	defineFacet,
	PI_WORKSPACE,
	RequestInbox,
	SelectionList,
	type SessionId,
	sleep,
	untilAborted,
	uuidv7,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { admitOwner, People, ServerRuntime, serveSelections } from "@earendil-works/pi-roam/v1/server";
import { ReadAt, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type Click, Clicks } from "./contract.ts";
import { Desk } from "./desk.ts";
import { followClicks, macNotifier, TEST_LOG } from "./mac.ts";
import { nudgePlugin } from "./plugin.ts";
import { type Chat, ChatWatch, questionIn, short } from "./rules.ts";

/** Long enough to answer something you are looking at without being told of it too. */
const WAIT_MS = TEST_LOG === undefined ? 5_000 : 50;
const RETRY_MS = 5_000;
/** A click nobody took (Pi took long to open) is over. */
const CLICK_MS = 60_000;
/** A request this old at the start was told before the restart. */
const FRESH_MS = 60_000;
/** A chat's id: it becomes part of an address, and `WorkspaceId` takes any text. */
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const RecentChats = nudgePlugin.selection("recent-chats", {
	kinds: [SessionWorkspace],
	depth: "everything",
	sort: [{ by: "touchedAt", dir: "desc" }],
});

let latest: Click | null = null;
const followers = new Set<(click: Click | null) => void>();
function setClick(click: Click | null): void {
	latest = click;
	for (const follower of followers) follower(click);
}

const number = (value: unknown): number => (typeof value === "number" ? value : 0);

export default defineFacet((host) => {
	serveSelections(host, [RecentChats]);

	host.serve(
		Clicks,
		(_params, _principal, _admitted, self) => {
			const shown = self.writable<Click | null>(latest);
			self.open(
				async () => {
					const follow = (click: Click | null) => shown.set(click);
					followers.add(follow);
					follow(latest);
					return follow;
				},
				async (follow) => void followers.delete(follow),
			);
			return {
				latest: self.derive([shown], ([click]) => click),
				take: async ({ id }) => {
					if (latest?.id !== id) return false;
					setClick(null);
					return true;
				},
			};
		},
		{ admit: admitOwner },
	);

	contribute(host, nudgePlugin.id("watch"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const people = self.get(People, {});
		self.onLive(async (ctx) => {
			const dir = join(runtime.value.stateDir, nudgePlugin.name);
			const clicks = await followClicks(dir, (workspace) => {
				if (!UUID.test(workspace)) return;
				const click = { id: uuidv7(), workspace: workspace as WorkspaceId };
				setClick(click);
				setTimeout(() => latest?.id === click.id && setClick(null), CLICK_MS).unref();
			});
			const desk = new Desk(macNotifier(dir), WAIT_MS);
			const { host } = runtime.value;
			const owner = { kind: "person", ...(await people.owner({}, ctx)) } as const;

			/** Runs `follow` as the owner, reading only, and again if what it holds goes away. */
			const keep = async (follow: (ctx: Parameters<Parameters<typeof host.root>[0]>[0]) => Promise<void>) => {
				const over = () => ctx.abortSignal?.aborted === true;
				while (!over()) {
					try {
						await host.root(follow, ctx, { principal: owner });
					} catch (error) {
						if (over()) return;
						console.error("nudge: lost track, trying again:", error);
					}
					await sleep(RETRY_MS, ctx).catch(() => {});
				}
			};

			let waiting: Set<string> | undefined;
			const requests = keep(async (as) => {
				const inbox = await as.get(RequestInbox, {});
				const read = async () => {
					const { rows } = await inbox.actionablePage({ limit: 100 }, as);
					const now = new Set(rows.map(({ request }) => `request:${request}`));
					for (const id of waiting ?? []) if (!now.has(id)) desk.over(id);
					for (const row of rows) {
						const id = `request:${row.request}`;
						if (waiting?.has(id) || (waiting === undefined && row.raisedAt < Date.now() - FRESH_MS)) continue;
						desk.soon(id, () => ({
							id,
							// Its place is the whole way there ("Root › Studio"): the chat's own name is enough.
							title: `${row.place.split(" › ").at(-1) || "Pi"} needs you`,
							body: short(row.description || row.why),
							workspace: row.conversation?.session ?? row.workspace,
						}));
					}
					waiting = now;
				};
				const followed = await inbox.revision.watch(as);
				followed.start(read);
				await read();
				await untilAborted(as);
			});

			const watch = new ChatWatch(Date.now());
			const known = new Map<string, Chat>();
			const chats = keep(async (as) => {
				const { list } = await as.get(SelectionList, {
					screen: nudgePlugin.id("watch"),
					selection: RecentChats.name,
					workspace: PI_WORKSPACE,
				});
				const read = async () => {
					const now = list.value.rows.map(
						(row): Chat => ({
							id: row.row,
							name: row.name || "A chat",
							attention: row.attention,
							touchedAt: row.touchedAt,
							answeredAt: number(row.summary?.answeredAt),
							readAt: number(row.marks[ReadAt.name]),
						}),
					);
					for (const chat of now) {
						const before = known.get(chat.id);
						// Read since: the question was seen, wherever that was.
						if (before && before.readAt < chat.readAt && chat.readAt >= chat.answeredAt)
							desk.over(`answer:${chat.id}`);
						if (chat.attention !== "failed") desk.over(`failed:${chat.id}`);
						known.set(chat.id, chat);
					}
					const { answered, failed, working } = watch.feed(now);
					for (const { id } of working) desk.over(`answer:${id}`);
					for (const { id, name } of failed)
						desk.soon(`failed:${id}`, () => ({
							id: `failed:${id}`,
							title: `${name} stopped with an error`,
							body: "Open the chat to see what happened.",
							workspace: id,
						}));
					for (const chat of answered) void question(chat, ctx);
				};
				const followed = await list.watch(as);
				followed.start(read);
				await read();
				await untilAborted(as);
			});

			const question = async ({ id, name, answeredAt }: Chat, context: Context) => {
				try {
					const { answers } = await host.root(
						async (server) =>
							(await server.get(SessionControl, { session: id as unknown as SessionId })).answer({}, server),
						context,
					);
					const answer = answers.at(-1);
					// What another agent asked for is that agent's to read.
					if (answer === undefined || answer.author?.kind === "agent") return;
					const asked = questionIn(answer.text);
					if (asked === undefined || known.get(id)?.attention === "working") return;
					desk.soon(`answer:${id}`, () => ({
						id: `answer:${id}`,
						title: `${name} has a question`,
						body: asked,
						workspace: id,
						seen: (known.get(id)?.readAt ?? 0) >= answeredAt,
					}));
				} catch (error) {
					if (context.abortSignal?.aborted !== true) console.error("nudge: an answer wasn't read:", error);
				}
			};

			try {
				await Promise.all([requests, chats]);
			} finally {
				desk.close();
				clicks.close();
			}
		});
	});
});
