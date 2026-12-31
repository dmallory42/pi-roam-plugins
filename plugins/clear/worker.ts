// Clears a chat by giving it a new, empty main conversation. Pi keeps the old one but no longer shows it.

import { type Context, defineFacet, idOf, invalid, ThingsList, until, withTicks } from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { stopConversation } from "@earendil-works/pi-roam/v1/worker/sessions";
import { Clear } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((host) => {
	host.serve(
		Clear,
		({ session }, _principal, _admitted, self) => {
			const harnesses = self.registry(SessionHarness);
			const ready = async (ctx: Context): Promise<OpenHarness> => {
				const open = (await until(harnesses, (value) => value !== undefined, ctx))!;
				await open.ready(ctx);
				return open;
			};
			return {
				clear: async ({ conversation }, ctx) => {
					const open = await ready(ctx);
					const { list } = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
					const { rows } = await until(list, (now) => now.rows.length > 0, ctx);
					const agent = await ctx.get(AgentKind.contract, {
						workspace: session,
						thing: idOf(AgentKind, rows[0]!)!,
					});
					if ((await until(agent.main, (key) => key !== null, ctx)) !== conversation)
						throw invalid("args", "clear: not the main conversation", { message: messages.message("mainOnly") });
					const old = (await open.durable.conversation(conversationId(conversation), ctx))!;
					if ((await old.entries({}, 1, undefined, ctx)).items.length === 0) return { conversation };

					const { id } = await open.durable.createConversation({ ownership: { kind: "ownerless" } }, ctx);
					const fresh = conversationKey(id);
					await withTicks(agent, "configure")!.setMain({ conversation: fresh }, ctx);
					// Otherwise the agent would carry on with work nobody can see.
					await stopConversation(open, conversation, ctx);
					return { conversation: fresh };
				},
			};
		},
		{ admit: admitBySessionAccess(Clear) },
	);
});
