// The title bar meters and the list of limits.

import { Meter } from "@earendil-works/elanor-react";
import { AGENTS, type AgentId, type AgentUsage, type Limit } from "./contract.ts";
import { percent, spanText, tightest, toneOf } from "./limits.ts";
import styles from "./usage.module.css";

type Shown = { readonly agents: readonly AgentUsage[]; readonly now: number };

const NAMES: Readonly<Record<AgentId, string>> = { claude: "Claude", codex: "Codex", google: "Google" };
const COMMANDS: Readonly<Record<AgentId, { readonly name: string; readonly signIn: string }>> = {
	claude: { name: "claude", signIn: "claude auth login" },
	codex: { name: "codex", signIn: "codex login" },
	google: { name: "agy", signIn: "agy" },
};

const leastOf = (agents: readonly AgentUsage[], agent: AgentId, now: number) =>
	tightest(agents.find((each) => each.agent === agent)?.limits ?? [], now);

/** Label for the title bar button. */
export function meterText(agents: readonly AgentUsage[], now: number): string {
	const parts = AGENTS.map((agent) => {
		const least = leastOf(agents, agent, now);
		return least === undefined ? "" : `${NAMES[agent]} ${percent(least)}% left`;
	}).filter(Boolean);
	return ["Usage", parts.join(", ")].filter(Boolean).join(": ");
}

/** One meter for each service, showing the lowest limit. A meter is empty with an outline if there is no data. */
export function Meters({ agents, now }: Shown) {
	return AGENTS.map((agent) => {
		const least = leastOf(agents, agent, now);
		return (
			<span
				className={styles.meter}
				data-tone={least === undefined ? "unknown" : toneOf(least)}
				data-usage-meter={agent}
				key={agent}
			>
				<span style={{ blockSize: `${least === undefined ? 0 : least.left}%` }} />
			</span>
		);
	});
}

export function Limits({ agents, now }: Shown) {
	if (agents.length === 0) return <p className={styles.note}>Loading…</p>;
	return agents.map((usage) => {
		const note = noteOf(usage, now);
		return (
			<section
				aria-label={NAMES[usage.agent]}
				className={styles.agent}
				data-usage-agent={usage.agent}
				key={usage.agent}
			>
				<h3 className={styles.name}>
					{NAMES[usage.agent]}
					{usage.plan === undefined ? null : <span className={styles.plan}>{usage.plan}</span>}
				</h3>
				{usage.limits.map((limit) => (
					<Row key={limit.id} limit={limit} now={now} />
				))}
				{note === undefined ? null : <p className={styles.note}>{note}</p>}
			</section>
		);
	});
}

function Row({ limit, now }: { readonly limit: Limit; readonly now: number }) {
	const left = `${percent(limit)}% left`;
	// Don't show a reset time for an unused limit.
	const at = limit.left === 100 ? undefined : limit.resetsAt;
	return (
		<Meter.Root
			className={styles.limit}
			data-tone={toneOf(limit)}
			getAriaValueText={() => left}
			semantic={toneOf(limit)}
			value={limit.left}
		>
			<Meter.Label className={styles.label}>{limit.name}</Meter.Label>
			<span className={styles.reset} title={at === undefined ? undefined : new Date(at).toLocaleString()}>
				{at === undefined ? null : at <= now ? "resets now" : `resets in ${spanText(at - now)}`}
			</span>
			<span className={styles.left}>{left}</span>
			<Meter.Track className={styles.track}>
				<Meter.Indicator className={styles.fill} />
			</Meter.Track>
		</Meter.Root>
	);
}

function noteOf({ agent, limits, problem, readAt }: AgentUsage, now: number): string | undefined {
	const { name, signIn } = COMMANDS[agent];
	switch (problem) {
		case undefined:
			return limits.length === 0 ? "No limits found." : undefined;
		case "missing":
			return `The ${name} command isn't installed.`;
		case "signed-out":
			return `Not signed in. Run ${signIn} in a terminal.`;
		case "failed":
			return readAt === undefined
				? "Couldn't load limits."
				: `Couldn't refresh limits. Last updated ${spanText(now - readAt)} ago.`;
	}
}
