// The models the signed-in Google account may use, as `agy` lists them. Asking sends no message to any model.

import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Model } from "@earendil-works/pi-roam/v1/worker";
import { Acp, agyCommand, type Json, list, type Pipe, text } from "./acp.ts";
import { API, PROVIDER_TYPE } from "./contract.ts";

export type Offered = {
	readonly id: string;
	readonly name: string;
	readonly contextWindow: number;
	readonly levels: string[];
};

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const READ_MS = 60_000;
const GOOGLE_CONTEXT_WINDOW = 400_000;

const isGoogleModel = (id: string) => /^(?:gemini|google)-/i.test(id);

function openHere(cwd: string): Pipe {
	const [command, ...args] = agyCommand();
	const child = spawn(command!, args, { cwd, env: { HOME: homedir(), PATH: process.env.PATH ?? "" } });
	let words = "";
	child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
		words = (words + chunk).slice(-2_000);
	});
	child.stdin.on("error", () => {});
	return {
		write: (line) => void child.stdin.write(line),
		onOutput: (handler) => void child.stdout.setEncoding("utf8").on("data", handler),
		ended: new Promise((resolve) => {
			child.on("error", (error) => resolve(error.message));
			child.on("close", () => resolve(words.trim()));
		}),
		close: () => void child.kill(),
	};
}

const option = (options: unknown, category: string) => list(options).find((one) => one.category === category);

export async function offered(signal?: AbortSignal): Promise<Offered[]> {
	const cwd = await mkdtemp(join(tmpdir(), "pi-antigravity-models-"));
	let window = 0;
	const acp = new Acp(openHere(cwd), {
		update: (update) => {
			if (update.sessionUpdate === "usage_update") window = Number(update.size ?? 0) || window;
		},
		permission: async () => undefined,
	});
	const stop = () => acp.close();
	const late = setTimeout(stop, READ_MS);
	signal?.addEventListener("abort", stop, { once: true });
	try {
		await acp.hello();
		const { sessionId, configOptions } = await acp.request("session/new", { cwd, mcpServers: [] });
		const models: Offered[] = [];
		for (const { value, name } of list(option(configOptions, "model")?.options)) {
			// Each model tells its thinking levels, and just after its context window, once chosen.
			const chosen: Json = await acp.request("session/set_config_option", { sessionId, configId: "model", value });
			await new Promise((resolve) => setTimeout(resolve, 50));
			const levels = list(option(chosen.configOptions, "thought_level")?.options).map((one) => text(one.value));
			models.push({ id: text(value), name: text(name), contextWindow: window || 200_000, levels });
		}
		return models;
	} finally {
		clearTimeout(late);
		signal?.removeEventListener("abort", stop);
		acp.close();
		await rm(cwd, { recursive: true, force: true }).catch(() => {});
	}
}

/** One as Pi defines a model. It has no price: it counts against the Google plan. */
export function modelOf({ id, name, contextWindow, levels }: Offered): Model<typeof API> {
	return {
		id,
		name,
		api: API,
		provider: PROVIDER_TYPE,
		baseUrl: "process://agy",
		reasoning: levels.length > 0,
		thinkingLevelMap: Object.fromEntries(LEVELS.map((level) => [level, levels.includes(level) ? level : null])),
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: isGoogleModel(id) ? GOOGLE_CONTEXT_WINDOW : contextWindow,
		maxTokens: 64_000,
	};
}
