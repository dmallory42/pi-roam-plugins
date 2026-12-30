// Watches for chats that finish a turn, then looks for a PR. This runs on the server so it works without
// an open page, and with models whose commands aren't visible to Pi.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	type Context,
	contribute,
	defineFacet,
	idOf,
	PI_WORKSPACE,
	SelectionList,
	type SessionId,
	sleep,
	ThingsList,
	until,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { admitOwner, OneThing, People, ServerRuntime, serveSelections } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type ChatPull, Pulls } from "./contract.ts";
import { askGh } from "./gh.ts";
import { pullRequestPlugin } from "./plugin.ts";
import { type Kept, shown, Tracker } from "./tracker.ts";

const RETRY_MS = 5_000;
const FOLLOW_MS = 30_000;

const RecentChats = pullRequestPlugin.selection("recent-chats", {
	kinds: [SessionWorkspace],
	depth: "everything",
	sort: [{ by: "touchedAt", dir: "desc" }],
});

export default defineFacet((host) => {
	serveSelections(host, [RecentChats]);

	let latest: ChatPull[] = [];
	const pages = new Set<(chats: ChatPull[]) => void>();
	/** Set once the state folder is available. */
	let save: ((chats: readonly Kept[]) => void) | undefined;
	const tracker = new Tracker(askGh, (chats) => {
		latest = chats.map(shown);
		for (const page of pages) page(latest);
		save?.(chats);
	});
	let folderOf: ((session: SessionId) => Promise<string | undefined>) | undefined;

	host.serve(
		Pulls,
		(_params, _principal, _admitted, self) => {
			const chats = self.writable<ChatPull[]>(latest);
			self.open(
				async () => {
					const page = (now: ChatPull[]) => chats.set(now);
					pages.add(page);
					page(latest);
					return page;
				},
				async (page) => void pages.delete(page),
			);
			return {
				chats: self.derive([chats], ([now]) => now),
				look: async ({ session }) => {
					const folder = await folderOf?.(session);
					if (folder !== undefined) await tracker.look(session, folder);
					return null;
				},
			};
		},
		{ admit: admitOwner },
	);

	contribute(host, pullRequestPlugin.id("watch"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const people = self.get(People, {});
		self.onLive(async (ctx) => {
			const { host: server, stateDir } = runtime.value;
			const file = join(stateDir, pullRequestPlugin.name, "chats.json");
			tracker.restore(await readKept(file));
			let writing = Promise.resolve();
			save = (chats) => {
				const text = JSON.stringify(chats.filter(({ own }) => own));
				writing = writing.then(() => write(file, text)).catch((error) => console.error("pull-request:", error));
			};

			const owner = { kind: "person", ...(await people.owner({}, ctx)) } as const;
			const over = () => ctx.abortSignal?.aborted === true;

			/** Returns the folder of the chat's main agent, or undefined if it's on another machine. */
			folderOf = (session) =>
				server.root(
					async (as) => {
						const device = await as.get(OneThing, { kind: ThisDevice.name });
						const { list } = await as.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
						const { rows } = await until(list, (now) => now.rows.length > 0, as);
						const thing = idOf(AgentKind, rows[0]!);
						if (thing === undefined) return undefined;
						const agent = await as.get(AgentKind.contract, { workspace: session, thing });
						// The other values are ready once `main` is set.
						const main = await until(agent.main, (key) => key !== null, as);
						const settings = await until(agent.settings, () => true, as);
						const chats = await until(agent.location, () => true, as);
						const mine = await until(device.thing, (thing) => thing !== null, as);
						const own = settings.rows.find(({ conversation }) => conversation === main)?.location;
						const at = own === undefined ? chats : own;
						return at !== null && at.machine === mine ? at.folder : undefined;
					},
					ctx,
					{ principal: owner },
				);

			const worked = async (session: SessionId) => {
				try {
					const folder = await folderOf?.(session);
					if (folder !== undefined) await tracker.worked(session, folder);
				} catch (error) {
					if (!over()) console.error("pull-request: couldn't get the chat's folder or PR:", error);
				}
			};

			const chats = async (as: Parameters<Parameters<typeof server.root>[0]>[0]) => {
				const { list } = await as.get(SelectionList, {
					screen: pullRequestPlugin.id("watch"),
					selection: RecentChats.name,
					workspace: PI_WORKSPACE,
				});
				const known = new Map<string, { readonly working: boolean; readonly answeredAt: number }>();
				let first = true;
				const read = async () => {
					for (const row of list.value.rows) {
						const working = row.attention === "working";
						const answeredAt = Number(row.summary?.answeredAt ?? 0);
						const before = known.get(row.row);
						known.set(row.row, { working, answeredAt });
						const ended = before === undefined ? !first : before.working || answeredAt > before.answeredAt;
						if (!working && ended && answeredAt > 0) void worked(row.row as unknown as SessionId);
					}
					first = false;
				};
				const followed = await list.watch(as);
				followed.start(read);
				await read();
				await untilAborted(as);
			};

			const watching = async () => {
				while (!over()) {
					try {
						await server.root(chats, ctx, { principal: owner });
					} catch (error) {
						if (!over()) console.error("pull-request: stopped watching chats, retrying:", error);
					}
					await pause(RETRY_MS, ctx);
				}
			};
			const following = async () => {
				while (!over()) {
					// Only refresh while a page is open.
					if (pages.size > 0) await tracker.follow().catch((error) => console.error("pull-request:", error));
					await pause(FOLLOW_MS, ctx);
				}
			};
			await Promise.all([watching(), following()]);
		});
	});
});

const pause = (ms: number, ctx: Context) => sleep(ms, ctx).catch(() => {});

async function readKept(file: string): Promise<Kept[]> {
	try {
		return JSON.parse(await readFile(file, "utf8")) as Kept[];
	} catch {
		return []; // The file is missing or invalid. PRs are found again as chats are used.
	}
}

async function write(file: string, text: string): Promise<void> {
	await mkdir(join(file, ".."), { recursive: true });
	await writeFile(`${file}.new`, text, { mode: 0o600 });
	await rename(`${file}.new`, file);
}
