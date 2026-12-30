// Caches the limits for each service, so several open pages share one request.
// If a request fails, the previous limits are kept.

import { UsageError } from "./commands.ts";
import { AGENTS, type AgentId, type AgentUsage } from "./contract.ts";
import type { Limits } from "./limits.ts";

export class Readings {
	readonly #read: (agent: AgentId) => Promise<Limits>;
	readonly #changed: (agents: AgentUsage[]) => void;
	readonly #now: () => number;
	readonly #known = new Map<AgentId, AgentUsage>();
	readonly #startedAt = new Map<AgentId, number>();
	readonly #busy = new Map<AgentId, Promise<void>>();

	constructor(
		read: (agent: AgentId) => Promise<Limits>,
		changed: (agents: AgentUsage[]) => void,
		now: () => number = Date.now,
	) {
		this.#read = read;
		this.#changed = changed;
		this.#now = now;
	}

	async read(maxAge: number): Promise<void> {
		await Promise.all(AGENTS.map((agent) => this.#busy.get(agent) ?? this.#start(agent, maxAge)));
	}

	#start(agent: AgentId, maxAge: number): Promise<void> | undefined {
		const started = this.#startedAt.get(agent);
		if (started !== undefined && this.#now() - started < maxAge) return undefined;
		this.#startedAt.set(agent, this.#now());
		const reading = this.#readNow(agent).finally(() => this.#busy.delete(agent));
		this.#busy.set(agent, reading);
		return reading;
	}

	async #readNow(agent: AgentId): Promise<void> {
		try {
			this.#known.set(agent, { agent, ...(await this.#read(agent)), readAt: this.#now() });
		} catch (error) {
			const problem = error instanceof UsageError ? error.problem : "failed";
			const known = this.#known.get(agent);
			// Old limits don't apply if the CLI is signed out or missing.
			this.#known.set(agent, { ...(problem === "failed" && known ? known : { agent, limits: [] }), problem });
			if (problem === "failed") console.warn(`usage: ${agent}: ${error instanceof Error ? error.message : error}`);
		}
		this.#changed(AGENTS.flatMap((each) => this.#known.get(each) ?? []));
	}
}
