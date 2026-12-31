// The recorded timeline: use stacked by app, a moment picked by pointer or arrow keys, and what stood out.
import { Button, Card, Heading, SegmentedControl, Stack, Text } from "@earendil-works/elanor-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { between, clip, gold, muted, panel, share, viz } from "./charts.tsx";
import type { Event, Row, Timeline } from "./timeline.ts";

export type Metric = "CPU" | "Memory";
export const spans = { "1h": 1, "6h": 6, "24h": 24, "7d": 168 };
export type Span = keyof typeof spans;
const OTHER = "Other";
const HATCH = "repeating-linear-gradient(135deg, var(--semantic-color-border-secondary) 0 1px, transparent 1px 7px)";
const SHOWN = 6;

export const size = (mib: number) => (mib >= 1024 ? `${(mib / 1024).toFixed(1)} GiB` : `${Math.round(mib)} MiB`);
const clock = (t: number, long: boolean) =>
	new Date(t).toLocaleString([], {
		...(long ? { weekday: "short" as const } : {}),
		hour: "2-digit",
		minute: "2-digit",
	});
const lasted = (e: Event) => {
	const m = Math.max(1, Math.round((e.to - e.from) / 60_000));
	return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
export function told(e: Event): string {
	if (e.kind === "cpu") return `CPU ${Math.round(e.value)}% · ${e.app}`;
	if (e.kind === "memory") return `Memory pressure ${e.value > 1 ? "critical" : "high"} · ${e.app}`;
	if (e.kind === "app") return `${e.app} · ${(e.value / 100).toFixed(1)} cores`;
	return "Not recorded";
}

const colours = new Map<string, number>();
/** Each name's colour: the one it had before while no other shown name has it, else the first one free. */
function coloursOf(names: string[]): number[] {
	const taken = new Set<number>();
	const kept = names.map((name) => {
		const before = colours.get(name);
		if (before === undefined || taken.has(before)) return undefined;
		taken.add(before);
		return before;
	});
	return kept.map((colour, i) => {
		let free = colour ?? 0;
		while (colour === undefined && taken.has(free)) free++;
		taken.add(free);
		colours.set(names[i] ?? "", free);
		return free;
	});
}
/** The lowest round scale that holds `most`: CPU in percent of the Mac. */
const scaleFor = (most: number) => [2, 5, 10, 20, 50].find((top) => top >= most) ?? 100;
const TICKS = [5, 10, 15, 30, 60, 120, 240, 360, 720, 1440, 2880].map((m) => m * 60_000);
/** Round local times between `from` and `to`, five at most, away from the ends. */
function ticksIn(from: number, to: number) {
	const every = TICKS.find((step) => (to - from) / step <= 5) ?? 2880 * 60_000;
	const offset = new Date(to).getTimezoneOffset() * 60_000;
	const ticks: number[] = [];
	for (let t = Math.ceil((from - offset) / every) * every + offset; t < to; t += every)
		if (t - from > (to - from) * 0.05 && to - t > (to - from) * 0.05) ticks.push(t);
	return { ticks, days: every >= 1440 * 60_000 };
}
/** The apps with a colour of their own, each row's layers from the bottom up, and the top of the scale. */
function layered(rows: Row[], metric: Metric, coreCount: number, ram: number) {
	const at = metric === "CPU" ? 1 : 2;
	const sums = new Map<string, number>();
	for (const row of rows) for (const use of row.apps) sums.set(use[0], (sums.get(use[0]) ?? 0) + use[at]);
	const names = [...sums]
		.sort((a, b) => b[1] - a[1])
		.slice(0, SHOWN)
		.map(([name]) => name);
	const stacks = rows.map((row) => {
		const parts = names.map((name) => row.apps.find((a) => a[0] === name)?.[at] ?? 0);
		// A minute's apps can add up to a little more than its CPU, measured another way: the higher one counts.
		const total = metric === "CPU" ? row.cpu * coreCount : (row.mem / 100) * ram * 1024;
		parts.push(Math.max(0, total - parts.reduce((a, b) => a + b, 0)));
		return parts;
	});
	const most = Math.max(0, ...stacks.map((s) => s.reduce((a, b) => a + b, 0)));
	const top = metric === "CPU" ? scaleFor(most / coreCount) * coreCount : Math.max(most, ram * 1024);
	return { names: [...names, OTHER], stacks, top, colour: coloursOf(names) };
}

export function TimelineView({
	line,
	span,
	setSpan,
	coreCount,
	ram,
	session,
	ask,
	turnOn,
	focus,
}: {
	line: Timeline | undefined;
	span: Span;
	setSpan: (span: Span) => void;
	coreCount: number;
	ram: number;
	session: (id: string) => ReactNode;
	ask?: ((from: number, to: number) => void) | undefined;
	turnOn: () => void;
	/** A moment to hold, asked from outside (an alert): a new object each time. */
	focus?: { time: number; metric: Metric } | undefined;
}) {
	const [metric, setMetric] = useState<Metric>("CPU");
	const [hover, setHover] = useState<number>();
	const [pinned, pin] = useState<number>();
	const [unfolded, unfold] = useState(false);
	const card = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!focus) return;
		setMetric(focus.metric);
		setHover(undefined);
		pin(focus.time);
		card.current?.scrollIntoView({ block: "nearest" });
	}, [focus]);
	const rows = useMemo(() => line?.rows ?? [], [line]);
	const {
		names,
		stacks,
		top,
		colour: chosen,
	} = useMemo(() => layered(rows, metric, coreCount, ram), [rows, metric, coreCount, ram]);
	const first = rows[0],
		last = rows.at(-1);
	const step = line?.step ?? 60_000;
	// The span asked for, or since recording began.
	const start = Math.min(first?.t ?? 0, Math.max(line?.from ?? 0, line?.since ?? 0));
	const finish = Math.max(last?.t ?? 1, line?.to ?? 1);
	const width = Math.max(1, finish - start);
	const x = (t: number) => Math.max(0, Math.min(1000, (1000 * (t - start)) / width));
	const gaps = useMemo(() => {
		const ends = [start - step, ...rows.map((r) => r.t), finish];
		return ends.flatMap((t, i) => {
			const before = ends[i - 1];
			return before !== undefined && t - before > step * 2.5 ? [{ from: before + step, to: t }] : [];
		});
	}, [rows, start, finish, step]);
	const { ticks, days } = ticksIn(start, finish);
	const nearest = (t: number) =>
		rows.reduce((best, row, i) => (Math.abs(row.t - t) < Math.abs((rows[best]?.t ?? 0) - t) ? i : best), 0);
	const wanted = hover ?? pinned;
	const index = wanted === undefined ? rows.length - 1 : nearest(wanted);
	const row = rows[index];
	const long = span === "7d" || span === "24h";
	const say = metric === "CPU" ? (cpu: number) => share(cpu, coreCount) : size;
	const areas = useMemo(() => {
		if (!first) return [];
		const px = (t: number) => ((1000 * (t - start)) / width).toFixed(1);
		const py = (v: number) => (100 - (100 * v) / top).toFixed(2);
		// Unbroken stretches only: nothing is drawn over minutes that weren't recorded.
		const stretches: number[][] = [];
		rows.forEach((r, i) => {
			const before = rows[i - 1];
			if (before && r.t - before.t <= step * 2.5) stretches.at(-1)?.push(i);
			else stretches.push([i]);
		});
		return names.map((name, layer) => {
			const height = (i: number, to: number) => (stacks[i] ?? []).slice(0, to).reduce((a, b) => a + b, 0);
			const d = stretches
				.map((s) => {
					const t = (i: number) => rows[i]?.t ?? 0;
					const up = s.map((i) => `${px(t(i))},${py(height(i, layer + 1))}`);
					const down = [...s].reverse().map((i) => `${px(t(i))},${py(height(i, layer))}`);
					return `M${up.join("L")}L${down.join("L")}Z`;
				})
				.join("");
			return { name, d };
		});
	}, [rows, names, stacks, top, first, start, width, step]);
	const colour = (i: number) =>
		names[i] === OTHER ? "var(--semantic-color-background-fill-secondary-active)" : viz(chosen[i] ?? i);
	const events = line?.events ?? [];
	// The latest of each kind and app: one app busy on and off is one line, its other times marked under the chart.
	const notable = events
		.filter((e, i) => e.kind !== "gap" && events.findIndex((o) => o.kind === e.kind && o.app === e.app) === i)
		.slice(0, 5);
	const parts = names
		.map((name, i) => ({ name, i, value: stacks[index]?.[i] ?? 0 }))
		.filter((p) => p.value > 0.5)
		.sort((a, b) => Number(a.name === OTHER) - Number(b.name === OTHER) || b.value - a.value);
	const total = (stacks[index] ?? []).reduce((a, b) => a + b, 0);
	// What the grey layer holds: the recorded apps without a colour, and what no recorded app accounts for.
	const at = metric === "CPU" ? 1 : 2;
	const others = (row?.apps ?? [])
		.filter((a) => !names.includes(a[0]) && a[at] > (metric === "CPU" ? 0.05 * coreCount : 1))
		.sort((a, b) => b[at] - a[at]);
	const rest = (stacks[index]?.at(-1) ?? 0) - others.reduce((n, a) => n + a[at], 0);
	const move = (by: number) => {
		const next = rows[Math.max(0, Math.min(rows.length - 1, index + by))];
		setHover(undefined);
		if (next) pin(next.t);
	};
	return (
		<Card ref={card} style={panel}>
			<Stack align="stretch" gap="medium">
				<Stack direction="row" align="center" wrap="wrap" gap="small" style={between}>
					<Heading level={2} size={4}>
						Activity
					</Heading>
					<Stack direction="row" wrap="wrap" gap="small">
						<Pick
							label="Measure"
							value={metric}
							options={["CPU", "Memory"]}
							set={(v) => setMetric(v as Metric)}
						/>
						<Pick
							label="Time span"
							value={span}
							options={Object.keys(spans)}
							set={(v) => {
								pin(undefined);
								setSpan(v as Span);
							}}
						/>
					</Stack>
				</Stack>
				{line && !line.recording && (
					<Stack direction="row" align="center" wrap="wrap" gap="small" style={between}>
						<Text style={{ color: gold }}>Recording is off.</Text>
						<Button hierarchy="secondary" density="compact" onClick={turnOn}>
							Turn on
						</Button>
					</Stack>
				)}
				{rows.length < 2 || !first || !last || !row ? (
					<Text style={{ ...muted, minHeight: 200, display: "grid", placeItems: "center", textAlign: "center" }}>
						{!line ? "Loading…" : line.recording ? "No history yet." : "No history in this range."}
					</Text>
				) : (
					<div style={{ display: "flex", flexWrap: "wrap", gap: "1.25rem" }}>
						<div style={{ flex: "3 1 22rem", minWidth: 0 }}>
							<div
								role="slider"
								tabIndex={0}
								aria-label={`${metric} by app over time`}
								aria-valuemin={0}
								aria-valuemax={rows.length - 1}
								aria-valuenow={index}
								aria-valuetext={`${clock(row.t, long)}: ${parts
									.slice(0, 3)
									.map((p) => `${p.name} ${say(p.value)}`)
									.join(", ")}`}
								style={{ position: "relative", height: 210, cursor: "crosshair", touchAction: "pan-y" }}
								onPointerMove={(e) => setHover(timeAt(e, start, width))}
								onPointerLeave={() => setHover(undefined)}
								onClick={(e) => pin(timeAt(e, start, width))}
								onKeyDown={(e) => {
									const by = { ArrowLeft: -1, ArrowRight: 1, PageUp: 10, PageDown: -10, Home: -1e6, End: 1e6 }[
										e.key
									];
									if (by !== undefined) {
										e.preventDefault();
										move(by);
									} else if (e.key === "Escape") pin(undefined);
								}}
							>
								<svg
									aria-hidden="true"
									viewBox="0 0 1000 100"
									preserveAspectRatio="none"
									style={{ display: "block", width: "100%", height: "100%" }}
								>
									{[0, 50, 100].map((v) => (
										<line
											key={v}
											x2={1000}
											y1={v}
											y2={v}
											stroke="var(--semantic-color-border-secondary)"
											vectorEffect="non-scaling-stroke"
										/>
									))}
									{areas.map(({ name, d }, i) => (
										<path key={name} d={d} fill={colour(i)} opacity={name === OTHER ? 0.75 : 0.92} />
									))}
									<line
										x1={x(row.t)}
										x2={x(row.t)}
										y2={100}
										stroke="var(--semantic-color-text-primary)"
										strokeWidth={wanted === undefined ? 0 : 1.5}
										vectorEffect="non-scaling-stroke"
									/>
								</svg>
								{[top, top / 2].map((v, i) => (
									<span
										key={v}
										style={{
											...muted,
											position: "absolute",
											insetInlineStart: 4,
											top: `calc(${i * 50}% + 2px)`,
											fontSize: "0.78rem",
											pointerEvents: "none",
										}}
									>
										{metric === "CPU" ? `${v / coreCount}%` : `${Math.round(v / 1024)} GiB`}
									</span>
								))}
								{gaps.map((g) => {
									const wide = (x(g.to) - x(g.from)) / 10;
									return (
										<span
											key={g.from}
											title="Not recorded"
											style={{
												...muted,
												position: "absolute",
												insetBlock: 0,
												insetInlineStart: `${x(g.from) / 10}%`,
												width: `${wide}%`,
												background: HATCH,
												opacity: 0.8,
											}}
										></span>
									);
								})}
							</div>
							<div aria-hidden="true" style={{ position: "relative", height: 5, marginTop: 5 }}>
								{events
									.filter((e) => e.kind !== "gap")
									.map((e) => (
										<span
											key={`${e.kind}${e.app}${e.from}`}
											style={{
												position: "absolute",
												height: 4,
												borderRadius: 2,
												insetInlineStart: `${x(e.from) / 10}%`,
												width: `max(4px, ${(x(e.to) - x(e.from)) / 10}%)`,
												background: gold,
												opacity: e.kind === "app" ? 0.45 : 1,
											}}
										/>
									))}
							</div>
							<div style={{ ...muted, position: "relative", height: "1.4rem", fontSize: "0.8rem" }}>
								{ticks.map((t) => (
									<span
										key={t}
										style={{
											position: "absolute",
											insetInlineStart: `${x(t) / 10}%`,
											transform: "translateX(-50%)",
										}}
									>
										{days
											? new Date(t).toLocaleDateString([], { weekday: "short", day: "numeric" })
											: clock(t, false)}
									</span>
								))}
							</div>
							{gaps.length > 0 && (
								<span style={{ ...muted, display: "flex", alignItems: "center", gap: 8, fontSize: "0.8rem" }}>
									<span
										aria-hidden="true"
										style={{
											width: 18,
											height: 12,
											border: "1px solid var(--semantic-color-border-secondary)",
											background: HATCH,
										}}
									/>
									Not recorded
								</span>
							)}
						</div>
						<Stack gap="xSmall" align="stretch" style={{ flex: "1 1 14rem", minWidth: 0 }}>
							<Stack direction="row" align="center" gap="xSmall" style={{ ...between, minHeight: "2rem" }}>
								<Text>
									<strong>{wanted === undefined ? "Latest" : clock(row.t, long)}</strong>{" "}
									<span style={muted}>
										{say(total)} {metric === "CPU" ? "CPU" : `of ${Math.round(ram)} GiB`}
									</span>
								</Text>
								{pinned !== undefined && (
									<Button hierarchy="tertiary" density="compact" onClick={() => pin(undefined)}>
										Latest
									</Button>
								)}
							</Stack>
							{parts.map((p) =>
								p.name === OTHER ? (
									<div key={p.name}>
										<Button
											hierarchy="tertiary"
											density="compact"
											aria-expanded={unfolded}
											style={{ width: "100%", paddingInline: 0, color: "inherit" }}
											onClick={() => unfold(!unfolded)}
										>
											<Item
												name={`${OTHER} ${unfolded ? "▾" : "▸"}`}
												value={say(p.value)}
												colour={colour(p.i)}
											/>
										</Button>
										{unfolded && (
											<div style={{ paddingInlineStart: 18 }}>
												{others.map((a) => (
													<Item key={a[0]} name={a[0]} value={say(a[at])} />
												))}
												{rest > 0 && (
													<Item
														name={
															metric === "CPU"
																? "Kernel and small processes"
																: "macOS and small processes"
														}
														value={say(rest)}
													/>
												)}
											</div>
										)}
									</div>
								) : (
									<Item key={p.name} name={p.name} value={say(p.value)} colour={colour(p.i)} />
								),
							)}
							<SessionRows
								uses={row.sessions.filter((s) => (metric === "CPU" ? s[1] >= 1 : s[2] >= 1)).slice(0, 3)}
								say={(s) => say(metric === "CPU" ? s[1] : s[2])}
								session={session}
							/>
							{ask && pinned !== undefined && (
								<Button
									hierarchy="secondary"
									density="compact"
									onClick={() => ask(row.t - 5 * 60_000, row.t + step + 5 * 60_000)}
								>
									Ask Pi
								</Button>
							)}
						</Stack>
					</div>
				)}
				{notable.length > 0 && (
					<Stack align="stretch" gap="xxSmall">
						<Text style={muted}>Events</Text>
						{notable.map((e) => (
							<Button
								key={`${e.kind}${e.app}${e.from}`}
								hierarchy="tertiary"
								density="compact"
								style={{
									justifyContent: "flex-start",
									textAlign: "start",
									width: "100%",
									whiteSpace: "normal",
								}}
								onClick={() => pin((e.from + e.to) / 2)}
							>
								<span style={{ ...muted, marginInlineEnd: 10 }}>{clock(e.from, long)}</span>
								{told(e)} <span style={{ ...muted, marginInlineStart: 6 }}>{lasted(e)}</span>
							</Button>
						))}
					</Stack>
				)}
			</Stack>
		</Card>
	);
}
function Item({ name, value, colour }: { name: string; value: string; colour?: string }) {
	return (
		<span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, width: "100%", textAlign: "start" }}>
			{colour && (
				<span
					aria-hidden="true"
					style={{ width: 10, height: 10, borderRadius: 3, flexShrink: 0, background: colour }}
				/>
			)}
			<span style={{ ...clip, flex: 1 }} title={name}>
				{name}
			</span>
			<span style={muted}>{value}</span>
		</span>
	);
}
/** The Pi sessions' share of the apps above, under a line of its own: not more use, the same use by session. */
function SessionRows({
	uses,
	say,
	session,
}: {
	uses: Row["sessions"];
	say: (use: Row["sessions"][number]) => string;
	session: (id: string) => ReactNode;
}) {
	if (uses.length === 0) return null;
	return (
		<Stack
			align="stretch"
			gap="xxSmall"
			style={{ borderTop: "1px solid var(--semantic-color-border-secondary)", paddingTop: 8 }}
		>
			<span style={{ ...muted, fontSize: "0.85rem" }}>From Pi sessions</span>
			{uses.map((use) => (
				<div key={use[0]} style={{ display: "flex", gap: 8, minWidth: 0 }}>
					<span style={{ ...clip, flex: 1 }}>{session(use[0])}</span>
					<span style={muted}>{say(use)}</span>
				</div>
			))}
		</Stack>
	);
}
function timeAt(e: { clientX: number; currentTarget: Element }, start: number, width: number) {
	const box = e.currentTarget.getBoundingClientRect();
	return start + (width * (e.clientX - box.left)) / Math.max(1, box.width);
}
export function Pick({
	label,
	value,
	options,
	set,
}: {
	label: string;
	value: string;
	options: string[];
	set: (value: string) => void;
}) {
	return (
		<SegmentedControl.Root
			aria-label={label}
			density="compact"
			value={[value]}
			onValueChange={(v) => {
				if (v[0]) set(v[0]);
			}}
		>
			{options.map((option) => (
				<SegmentedControl.Item key={option} value={option}>
					{option}
				</SegmentedControl.Item>
			))}
		</SegmentedControl.Root>
	);
}
