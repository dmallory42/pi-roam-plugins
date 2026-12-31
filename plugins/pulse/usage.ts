// Who is using the machine: processes added up by app, and by the Pi session whose worker started them.
export type Proc = {
	pid: number;
	ppid: number;
	name: string;
	app: string;
	cpu: number;
	mem: number;
	system?: boolean;
};
/** `system`: all of it is macOS's own background work. */
export type AppUse = { app: string; cpu: number; mem: number; count: number; system?: boolean };
/** One thing a session runs: Pi's own process, a command its agent started, or a terminal. */
export type Part = {
	kind: "pi" | "command" | "terminal";
	/** A terminal's name or number; empty for the others. */
	name: string;
	/** The programs in it, the busiest first, without the shells around them; none for a shell at its prompt. */
	programs: string[];
	cpu: number;
	mem: number;
};
export type SessionUse = {
	session: string;
	cpu: number;
	mem: number;
	count: number;
	top: AppUse[];
	parts: Part[];
};
export type Worker = { session: string; pid: number };
export type Terminal = { session: string; pid: number; name: string };

/** Processes added up by app, the busiest first (CPU: 100 is one core; memory in MiB). */
export function byApp(processes: readonly Proc[]): AppUse[] {
	const apps = new Map<string, AppUse>();
	for (const p of processes) {
		const use = apps.get(p.app) ?? { app: p.app, cpu: 0, mem: 0, count: 0, system: true };
		use.cpu += p.cpu;
		use.mem += p.mem;
		use.count += 1;
		use.system = use.system === true && p.system === true;
		apps.set(p.app, use);
	}
	return [...apps.values()].sort((a, b) => b.cpu - a.cpu || b.mem - a.mem);
}

const SHELL = /^-?(?:ba|z|da|fi|k|tc|c)?sh$|^login$/;

/** What each session runs: its worker, the commands started below it, and its terminals. */
export function bySession(
	processes: readonly Proc[],
	workers: readonly Worker[],
	terminals: readonly Terminal[] = [],
): SessionUse[] {
	const known = new Map(processes.map((p) => [p.pid, p]));
	const children = new Map<number, Proc[]>();
	for (const p of processes) {
		const siblings = children.get(p.ppid);
		if (siblings) siblings.push(p);
		else children.set(p.ppid, [p]);
	}
	const below = (root: Proc): Proc[] => {
		const seen = new Set([root.pid]);
		const all = [root];
		for (const p of all)
			for (const child of children.get(p.pid) ?? [])
				if (!seen.has(child.pid)) {
					seen.add(child.pid);
					all.push(child);
				}
		return all;
	};
	const sum = (all: Proc[], by: "cpu" | "mem") => all.reduce((n, p) => n + p[by], 0);
	const part = (kind: Part["kind"], name: string, all: Proc[]): Part => ({
		kind,
		name,
		programs: [
			...new Set(
				all
					.filter((p) => !SHELL.test(p.name))
					.sort((a, b) => b.cpu - a.cpu || b.mem - a.mem)
					.map((p) => p.name),
			),
		],
		cpu: sum(all, "cpu"),
		mem: sum(all, "mem"),
	});
	const sessions = new Map<string, { members: Proc[]; parts: Part[] }>();
	const add = (session: string, members: Proc[], made: Part) => {
		const use = sessions.get(session) ?? { members: [], parts: [] };
		use.members.push(...members);
		use.parts.push(made);
		sessions.set(session, use);
	};
	for (const { session, pid } of workers) {
		const root = known.get(pid);
		if (!root) continue;
		add(session, [root], { ...part("pi", "", [root]), programs: [] });
		for (const child of children.get(pid) ?? []) {
			const all = below(child);
			// A command that has ended and only waits to be collected holds no memory.
			if (sum(all, "mem") > 0) add(session, all, part("command", "", all));
		}
	}
	for (const { session, pid, name } of terminals) {
		const root = known.get(pid);
		if (root) add(session, below(root), part("terminal", name, below(root)));
	}
	return [...sessions]
		.map(([session, { members, parts }]) => ({
			session,
			cpu: sum(members, "cpu"),
			mem: sum(members, "mem"),
			count: members.length,
			top: byApp(members).slice(0, 6),
			parts,
		}))
		.sort((a, b) => b.cpu - a.cpu || b.mem - a.mem);
}
