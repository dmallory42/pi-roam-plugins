import { Button, Card, Heading, Input, SegmentedControl, Stack, Text } from "@earendil-works/elanor-react";
import { useState } from "react";
import { share } from "./charts.tsx";
import type { Stats } from "./stats.ts";

type Process = Stats["processes"][number];
type Row = { id: string; name: string; cpu: number; mem: number; members: Process[] };
const columns = { name: "Name", cpu: "CPU", mem: "Memory" };
type Sort = keyof typeof columns;
const muted = { color: "var(--semantic-color-text-secondary)" };
const accent = "var(--semantic-color-text-information)";
const between = { justifyContent: "space-between" };
const truncate = { overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis", minWidth: 0 } as const;
const grid = {
	display: "grid",
	gridTemplateColumns: "minmax(0,1fr) 5.2em 6.8em",
	alignItems: "center",
	gap: 0,
	width: "100%",
	paddingInline: 0,
};
const edge = "1px solid var(--semantic-color-border-secondary)";
const memory = (n: number) => (n >= 1024 ? `${(n / 1024).toFixed(2)} GiB` : `${Math.round(n)} MiB`);
const categories = ["All", "Dev servers", "Runtimes", "Pi", "Docker"] as const;
type Category = (typeof categories)[number];

function tags(p: Process, ports: number[]) {
	const result: Category[] = [];
	const runtime =
		/^(?:node(?:js)?|bun|deno|python[\d.]*|ruby|java|php[\d.]*|go|dotnet|elixir|beam.smp|perl|swift|tsx|npm|pnpm|yarn)(?:$|\s)/i.test(
			p.name,
		);
	const server =
		/^(?:vite|next-server|webpack|uvicorn|gunicorn|rails|nginx|httpd|caddy|postgres|mysqld|redis-server|mongod)\b/i.test(
			p.name,
		);
	if (
		ports.length &&
		(runtime ||
			server ||
			ports.some((port) => [3000, 3001, 4200, 4321, 5001, 5173, 5174, 8000, 8080, 8081, 8888].includes(port)))
	)
		result.push("Dev servers");
	if (runtime) result.push("Runtimes");
	if ([p.name, p.app].some((s) => /^pi(?:$|[ ._-])/i.test(s))) result.push("Pi");
	if (/docker|containerd|vpnkit/i.test(`${p.name} ${p.app}`)) result.push("Docker");
	return result;
}

function rowsFor(items: Process[], grouped: boolean) {
	const groups = new Map<string, Row>();
	for (const p of items) {
		const name = grouped ? p.app : p.name;
		const id = grouped ? `app:${name}` : `${p.pid}:${p.name}`;
		const row = groups.get(id) ?? { name, id, cpu: 0, mem: 0, members: [] as Process[] };
		row.members.push(p);
		row.cpu += p.cpu;
		row.mem += p.mem;
		groups.set(id, row);
	}
	return Array.from(groups.values());
}

function Detail({
	p,
	byPid,
	ports,
	coreCount,
}: {
	p: Process;
	byPid: Map<number, Process>;
	ports: number[];
	coreCount: number;
}) {
	const parent = byPid.get(p.ppid);
	return (
		<Stack gap="xxSmall" style={{ padding: "0.6rem 0.8rem", borderInlineStart: edge, overflowWrap: "anywhere" }}>
			<Text>
				<strong>{p.name}</strong> · PID {p.pid}
			</Text>
			<Text>
				{share(p.cpu, coreCount)} CPU · {memory(p.mem)} ·{" "}
				{p.threads === null ? "Threads unavailable" : `${p.threads} thread${p.threads === 1 ? "" : "s"}`}
			</Text>
			<Text style={muted}>
				App: {p.app} · Parent: {p.ppid === p.pid ? "None" : `${parent?.name ?? "Unknown"} (${p.ppid})`}
			</Text>
			{ports.length > 0 && (
				<Text style={{ color: accent }}>Listening on {ports.map((n) => `:${n}`).join(", ")}</Text>
			)}
		</Stack>
	);
}

export function Processes({ d, developer = false }: { d: Stats; developer?: boolean }) {
	return <Browser key={developer ? "dev" : "all"} d={d} developer={developer} />;
}

function Browser({ d, developer }: { d: Stats; developer: boolean }) {
	const [query, setQuery] = useState("");
	const [category, setCategory] = useState<Category>("All");
	const [grouped, setGrouped] = useState(!developer);
	const [sort, setSort] = useState<{ key: Sort; dir: number }>({ key: "cpu", dir: -1 });
	const [expanded, expand] = useState<string | null>(null);
	const [limit, setLimit] = useState(20);
	const [portLimit, setPortLimit] = useState(6);
	const [selected, select] = useState<string | null>(null);
	const coreCount = d.cores.length;
	const byPid = new Map(d.processes.map((p) => [p.pid, p] as const));
	const listening = new Map<number, number[]>();
	for (const { pid, port } of d.ports) {
		const list = listening.get(pid) ?? [];
		if (!list.includes(port)) list.push(port);
		listening.set(pid, list);
	}
	const term = query.trim().toLowerCase();
	const match = (...fields: (string | number)[]) =>
		!term || fields.some((field) => String(field).toLowerCase().includes(term));
	const ports = d.ports
		.filter((p) => match(p.name, p.pid, `:${p.port}`, byPid.get(p.pid)?.app ?? ""))
		.sort((a, b) => a.port - b.port || a.pid - b.pid);
	const items = d.processes.filter((p) => {
		const numbers = listening.get(p.pid) ?? [];
		if (!match(p.name, p.app, p.pid, ...numbers.map((n) => `:${n}`))) return false;
		if (!developer) return true;
		const labels = tags(p, numbers);
		return category === "All" ? numbers.length > 0 || labels.length > 0 : labels.includes(category);
	});
	const rows = rowsFor(items, grouped);
	const { key, dir } = sort;
	const compare = (a: Pick<Row, Sort>, b: Pick<Row, Sort>) =>
		dir * (key === "name" ? a.name.localeCompare(b.name) : a[key] - b[key]) || a.name.localeCompare(b.name);
	rows.sort(compare);
	function reset() {
		setLimit(20);
		expand(null);
	}
	return (
		<Stack align="stretch" gap="medium" style={{ minWidth: 0, fontVariantNumeric: "tabular-nums" }}>
			<Stack direction="row" wrap="wrap" align="center" gap="small" style={between}>
				<div style={{ width: "19rem", maxWidth: "100%" }}>
					<Input
						aria-label="Search by app, process, PID or port"
						placeholder="Search app, process, PID or port"
						value={query}
						onValueChange={(v) => {
							setQuery(v);
							reset();
							setPortLimit(6);
							select(null);
						}}
					/>
				</div>
			</Stack>
			{developer && (
				<Card style={{ minWidth: 0 }}>
					<Stack gap="small" align="stretch">
						<Heading level={3} size={4}>
							Listening ports · {ports.length}
						</Heading>
						<div
							style={{
								display: "grid",
								gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,20rem),1fr))",
								gap: "0.35rem",
							}}
						>
							{ports.slice(0, portLimit).map(({ pid, name, port }) => {
								const p = byPid.get(pid),
									id = `${port}:${pid}`,
									open = selected === id;
								return (
									<div key={id} style={{ minWidth: 0 }}>
										<Button
											hierarchy={open ? "secondary" : "tertiary"}
											style={{
												display: "grid",
												width: "100%",
												gridTemplateColumns: "4em minmax(0,1fr) auto",
												textAlign: "start",
											}}
											aria-expanded={open}
											onClick={() => select(open ? null : id)}
										>
											<span style={{ color: accent }}>:{port}</span>
											<span style={truncate}>{p?.name ?? name}</span>
											<span style={muted}>PID {pid}</span>
										</Button>
										{open &&
											(p ? (
												<Detail
													coreCount={coreCount}
													p={p}
													byPid={byPid}
													ports={listening.get(pid) ?? []}
												/>
											) : (
												<Text style={muted}>Process details unavailable.</Text>
											))}
									</div>
								);
							})}
						</div>
						{!ports.length && (
							<Text style={muted}>{term ? "No matching listeners." : "No listening ports reported."}</Text>
						)}
						{portLimit < ports.length && (
							<Button hierarchy="secondary" onClick={() => setPortLimit(portLimit + 12)}>
								Show more ports ({ports.length - portLimit})
							</Button>
						)}
					</Stack>
				</Card>
			)}
			{developer && (
				<Stack direction="row" wrap="wrap" gap="small" aria-label="Developer process filters">
					{categories.map((c) => (
						<Button
							density="compact"
							key={c}
							hierarchy={category === c ? "secondary" : "tertiary"}
							aria-pressed={category === c}
							onClick={() => {
								reset();
								setCategory(c);
							}}
						>
							{c}
						</Button>
					))}
				</Stack>
			)}
			<Card style={{ minWidth: 0 }}>
				<Stack gap="small" align="stretch">
					<Stack direction="row" wrap="wrap" align="center" gap="small" style={between}>
						<Heading level={3} size={4}>
							{items.length} {items.length === 1 ? "process" : "processes"}
							{grouped ? ` · ${rows.length} ${rows.length === 1 ? "app" : "apps"}` : ""}
						</Heading>
						<SegmentedControl.Root
							density="compact"
							aria-label="Group processes"
							value={[grouped ? "app" : "pid"]}
							onValueChange={(v) => {
								if (v[0]) {
									setGrouped(v[0] === "app");
									reset();
								}
							}}
						>
							<SegmentedControl.Item value="app">By app</SegmentedControl.Item>
							<SegmentedControl.Item value="pid">By PID</SegmentedControl.Item>
						</SegmentedControl.Root>
					</Stack>
					<div style={grid}>
						{(Object.keys(columns) as Sort[]).map((k) => (
							<Button
								key={k}
								hierarchy="tertiary"
								density="compact"
								style={{ justifySelf: k === "name" ? "start" : "end", color: key === k ? accent : muted.color }}
								aria-label={`Sort by ${columns[k]}${key === k ? (dir === 1 ? ", ascending" : ", descending") : ""}`}
								onClick={() => setSort({ key: k, dir: k === key ? -dir : k === "name" ? 1 : -1 })}
							>
								{columns[k]}
								{key === k ? (dir === 1 ? " ↑" : " ↓") : ""}
							</Button>
						))}
					</div>
					<div>
						{rows.slice(0, limit).map((row) => {
							const open = expanded === row.id;
							const count = row.members.length;
							return (
								<div key={row.id} style={{ borderTop: edge }}>
									<Button
										hierarchy="tertiary"
										aria-expanded={open}
										style={{ ...grid, textAlign: "start", minHeight: "2.45rem" }}
										onClick={() => expand(open ? null : row.id)}
									>
										<span style={{ display: "flex", alignItems: "center", gap: "0.4em", minWidth: 0 }}>
											<span aria-hidden="true" style={{ ...muted, flexShrink: 0 }}>
												{open ? "▾" : "▸"}
											</span>
											<span
												style={{
													display: "flex",
													alignItems: "baseline",
													flexWrap: grouped ? "nowrap" : "wrap",
													columnGap: "0.45em",
													minWidth: 0,
												}}
											>
												<span style={truncate} title={row.name}>
													{row.name}
												</span>
												{(!grouped || count > 1) && (
													<span style={{ ...muted, flexShrink: 0 }}>
														{grouped ? `×${count}` : `PID ${row.members[0]?.pid}`}
													</span>
												)}
											</span>
										</span>
										<span
											style={{ textAlign: "end", color: key === "cpu" && row.cpu > 0 ? accent : undefined }}
										>
											{share(row.cpu, coreCount)}
										</span>
										<span style={{ textAlign: "end", color: key === "mem" ? accent : undefined }}>
											{memory(row.mem)}
										</span>
									</Button>
									{open && (
										<div style={{ maxHeight: "22rem", overflow: "auto", marginBottom: "0.5rem" }}>
											{row.members.sort(compare).map((p) => (
												<Detail
													coreCount={coreCount}
													key={p.pid}
													p={p}
													byPid={byPid}
													ports={listening.get(p.pid) ?? []}
												/>
											))}
										</div>
									)}
								</div>
							);
						})}
					</div>
					{!rows.length && <Text style={muted}>No matching processes.</Text>}
					{limit < rows.length && (
						<Button hierarchy="secondary" onClick={() => setLimit(limit + 25)}>
							Show more ({rows.length - limit})
						</Button>
					)}
				</Stack>
			</Card>
		</Stack>
	);
}
