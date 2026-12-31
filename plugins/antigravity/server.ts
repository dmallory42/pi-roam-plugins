// Pi's server: lists Antigravity's models and keeps which chats ask first.

import {
	constant,
	defineFacet,
	epochNow,
	int,
	invalid,
	type JsonValue,
	method,
	obj,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { ModelCatalog, ModelId, ModelsRefreshedAt } from "@earendil-works/pi-roam/v1/providers";
import { OneThing, serveRequestTypes, thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	ModelDefinitions,
	ModelRows,
	modelDefinition,
	modelInfo,
	modelRows,
} from "@earendil-works/pi-roam/v1/server/providers";
import { explain } from "./acp.ts";
import { Antigravity, Asking, Permission, PROVIDER_TYPE } from "./contract.ts";
import { messages } from "./messages.ts";
import { modelOf, type Offered, offered } from "./models.ts";
import { antigravityPlugin } from "./plugin.ts";

/** The most chats whose own choice is kept; the oldest goes first. */
const CHOICES_MAX = 500;

const Models = antigravityPlugin.local("models", {
	version: 1,
	params: {},
	members: {
		count: int(),
		rows: ModelRows,
		catalog: ModelCatalog,
		refreshedAt: ModelsRefreshedAt,
		definition: method(obj({ model: ModelId }), unknown()),
		refresh: method(obj({})),
	},
});

const AskingValue = antigravityPlugin.thingValue(Antigravity, "asking", {
	version: 1,
	schema: Asking,
	empty: { everywhere: false, sessions: [] },
});

type Read = { readonly models: Offered[]; readonly catalog: ModelCatalog; readonly refreshedAt: ModelsRefreshedAt };

export default defineFacet((host, self) => {
	host.serve(Models, (_params, own) => {
		const read = own.writable<Read>({ models: [], catalog: { kind: "listed" }, refreshedAt: { kind: "none" } });
		const refresh = async (signal: AbortSignal | undefined) => {
			try {
				const models = await offered(signal);
				read.set({ models, catalog: { kind: "listed" }, refreshedAt: { kind: "refreshed", at: epochNow() } });
			} catch (error) {
				signal?.throwIfAborted();
				// The models read before stay.
				const details = explain(error).slice(0, 2_000);
				read.set({ ...read.value, catalog: { kind: "failed", message: messages.message("notReady"), details } });
			}
		};
		// A chat going on right after Pi starts waits for the first list.
		let listed: () => void = () => {};
		const first = new Promise<void>((resolve) => {
			listed = resolve;
		});
		own.onLive(async (ctx) => {
			await refresh(ctx.abortSignal).catch(() => {});
			listed();
		});
		return {
			count: own.derive([read], ([{ models }]) => models.length),
			rows: modelRows(
				own,
				own.derive([read], ([{ models }]) => models.map((one) => modelInfo(modelOf(one)))),
			),
			catalog: own.derive([read], ([{ catalog }]) => catalog),
			refreshedAt: own.derive([read], ([{ refreshedAt }]) => refreshedAt),
			definition: async ({ model }) => {
				await first;
				const found = read.value.models.find(({ id }) => id === model);
				return found === undefined ? null : modelDefinition(modelOf(found));
			},
			refresh: async (_args, ctx) => {
				await refresh(ctx.abortSignal);
				return null;
			},
		};
	});

	serveRequestTypes(self, [Permission]);
	thingServer(host, Antigravity, {
		values: [AskingValue],
		implement: ({ thing, self: own }) => {
			const models = own.get(Models, {});
			const device = own.get(OneThing, { kind: ThisDevice.name });
			const asking = AskingValue.at(own, thing);
			return {
				info: own.derive([models.count, models.catalog], ([count, catalog]) => ({
					providerType: PROVIDER_TYPE,
					providerName: "Antigravity",
					method: "oauth" as const,
					status: count > 0 ? ("signedIn" as const) : ("signInAgain" as const),
					catalog,
				})),
				models: own.list("models", models.rows).value,
				modelsRefreshedAt: own.derive([models.refreshedAt], ([at]) => at),
				promptCache: constant({ retention: "short" as const, warm: false }),
				asking: asking.value,
				device: own.derive([device.thing], ([id]) => id),
				// There is no key: `agy` signs in by itself.
				authorize: async () => ({ auth: { apiKey: "none" } }),
				signInAgain: async () => {
					throw invalid("args", "antigravity: agy signs in", { message: messages.message("signIn") });
				},
				refreshModels: (_args, ctx) => models.refresh({}, ctx),
				setPromptCache: async () => {
					throw invalid("args", "antigravity: no cache settings", { message: messages.message("noCache") });
				},
				setAsking: async ({ session, ask }, ctx) => {
					await asking.update((now) => {
						if (session === undefined) return { ...now, everywhere: ask };
						const others = now.sessions.filter((one) => one.session !== session);
						return { ...now, sessions: [...others, { session, ask }].slice(-CHOICES_MAX) };
					}, ctx);
					return null;
				},
			};
		},
	});

	self.contribute(ModelDefinitions, [
		{
			kind: Antigravity.name,
			definition: async (_provider, model, ctx) => {
				const found = await (await ctx.get(Models, {})).definition({ model }, ctx);
				return (found ?? undefined) as JsonValue | undefined;
			},
		},
	]);
});
