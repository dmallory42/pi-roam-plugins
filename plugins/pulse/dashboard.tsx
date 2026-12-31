import { Button, Card, Chip, Heading, Stack, Tabs, Text } from "@earendil-works/elanor-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type AlertActions, AlertCards, AlertSettings } from "./alerts-view.tsx";
import { between, blue, muted, panel } from "./charts.tsx";
import type { AlertsView } from "./contract.ts";
import { append, type Point, type Prefs, point, save, settings } from "./history.ts";
import { Tiles } from "./overview.tsx";
import { Processes } from "./processes.tsx";
import { Sessions } from "./sessions.tsx";
import type { Stats } from "./stats.ts";
import { type Part, System } from "./system.tsx";
import type { Row, Timeline } from "./timeline.ts";
import { type Metric, Pick, type Span, spans, TimelineView } from "./timeline-view.tsx";
import type { SessionUse } from "./usage.ts";

export type Snapshot = Stats & { sessions: SessionUse[]; recording: boolean };
/** Where the dashboard's data comes from (the server's `Monitor`; a test's own). */
export type Source = {
	snapshot(): Promise<Snapshot>;
	timeline(hours: number): Promise<Timeline>;
	setRecording(on: boolean): Promise<unknown>;
	clearHistory(): Promise<unknown>;
};
const tabs = ["Overview", "Pi sessions", "Processes", "Developer", "System"] as const;
type Tab = (typeof tabs)[number];
const local = (t: number) => {
	const at = new Date(t);
	return new Date(t - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
function question(from?: number, to?: number) {
	const tools = "Use the Pulse tools (mal__pulse__tools) and only read; don't change or quit anything.";
	return from === undefined || to === undefined
		? `What is my Mac busy with, and is anything worth fixing? ${tools}`
		: `What was my Mac busy with between ${local(from)} and ${local(to)}, and why? ${tools}`;
}

export function Dashboard({
	source,
	ask,
	session = (id) => id.slice(-6),
	alerts,
	alertActions,
}: {
	source: Source;
	ask?: (text: string) => void;
	session?: (id: string) => ReactNode;
	alerts?: AlertsView | undefined;
	alertActions?: AlertActions;
}) {
	const [prefs, configure] = useState(settings);
	const [tab, open] = useState<Tab>("Overview");
	const [part, setPart] = useState<Part>("CPU");
	const [span, setSpan] = useState<Span>("1h");
	const [paused, pause] = useState(false);
	const [options, toggle] = useState(false);
	const [clearing, setClearing] = useState(false);
	const [offline, fail] = useState(false);
	const [problem, setProblem] = useState("");
	const [view, update] = useState<{ d: Snapshot; live: Point[] }>();
	const [line, setLine] = useState<{ span: Span; line: Timeline }>();
	const [hour, setHour] = useState<Row[]>([]);
	const [focus, setFocus] = useState<{ time: number; metric: Metric }>();
	const current = useRef(source);
	useEffect(() => {
		current.current = source;
	}, [source]);
	const live = useRef<Point[]>([]);
	function adjust(patch: Partial<Prefs>) {
		const next = { ...prefs, ...patch };
		configure(next);
		save(next);
	}
	useEffect(() => {
		if (paused) return;
		let stopped = false,
			busy = false;
		async function refresh() {
			if (stopped || busy || document.hidden) return;
			busy = true;
			try {
				const d = await current.current.snapshot();
				if (stopped) return;
				live.current = append(live.current, point(d));
				update({ d, live: live.current });
				fail(false);
			} catch {
				if (!stopped) fail(true);
			} finally {
				busy = false;
			}
		}
		void refresh();
		const timer = setInterval(refresh, prefs.interval * 1000);
		document.addEventListener("visibilitychange", refresh);
		return () => {
			stopped = true;
			clearInterval(timer);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, [paused, prefs.interval]);
	const asked = useRef(0);
	const readLine = useCallback(async () => {
		const turn = ++asked.current;
		try {
			const read = await current.current.timeline(spans[span]);
			// A slower answer for a span left since is dropped.
			if (turn === asked.current) setLine({ span, line: read });
			// The tiles show the last hour whatever the timeline shows.
			setHour((span === "1h" ? read : await current.current.timeline(1)).rows);
		} catch {
			// The live readings say it when the server can't be reached.
		}
	}, [span]);
	useEffect(() => {
		if (paused) return;
		const refresh = () => {
			if (!document.hidden) void readLine();
		};
		refresh();
		const timer = setInterval(refresh, 30_000);
		document.addEventListener("visibilitychange", refresh);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, [paused, readLine]);
	async function change(act: () => Promise<unknown>) {
		try {
			await act();
			setProblem("");
			await readLine();
		} catch {
			setProblem("Couldn't save the change.");
		}
	}
	// Shown on the overview is seen: the title bar's badge goes.
	const loaded = view !== undefined;
	const unseen = (alerts?.alerts ?? [])
		.filter((a) => !a.seen)
		.map((a) => a.id)
		.join("\n");
	const mark = useRef(alertActions?.mark);
	useEffect(() => {
		mark.current = alertActions?.mark;
	}, [alertActions]);
	useEffect(() => {
		if (!loaded || !unseen || tab !== "Overview") return;
		const see = () => {
			if (!document.hidden) mark.current?.(unseen.split("\n"), "seen").catch(() => {});
		};
		see();
		document.addEventListener("visibilitychange", see);
		return () => document.removeEventListener("visibilitychange", see);
	}, [loaded, unseen, tab]);
	if (!view) return <Text style={{ padding: 24 }}>{offline ? "Can't read this Mac. Retrying…" : "Loading…"}</Text>;
	const { d } = view;
	const shown = line?.span === span ? line.line : undefined;
	const recording = shown?.recording ?? d.recording;
	return (
		<div
			style={{
				height: "100%",
				overflow: "auto",
				background: "var(--semantic-color-background-canvas)",
				fontVariantNumeric: "tabular-nums",
			}}
		>
			<Stack
				align="stretch"
				gap="medium"
				style={{
					boxSizing: "border-box",
					maxWidth: "76rem",
					marginInline: "auto",
					padding: "clamp(14px, 2.5vw, 32px)",
				}}
			>
				<Stack direction="row" align="center" wrap="wrap" gap="medium" style={between}>
					<Heading level={1} size={2}>
						Pulse
					</Heading>
					<Stack direction="row" align="center" wrap="wrap" gap="small">
						{(paused || offline) && (
							<Chip.Root variant="soft" semantic={offline ? "warning" : "neutral"}>
								<Chip.Label>{paused ? "Paused" : "Reconnecting"}</Chip.Label>
							</Chip.Root>
						)}
						{paused && (
							<Button hierarchy="secondary" density="compact" onClick={() => pause(false)}>
								Resume
							</Button>
						)}
						<Button
							hierarchy="secondary"
							density="compact"
							aria-expanded={options}
							onClick={() => toggle(!options)}
						>
							Settings
						</Button>
						{ask && (
							<Button density="compact" onClick={() => ask(question())}>
								Ask Pi
							</Button>
						)}
					</Stack>
				</Stack>
				{options && (
					<Card style={panel}>
						<Stack gap="medium" align="stretch">
							<Stack direction="row" wrap="wrap" align="center" gap="small" style={between}>
								<Text>Live updates</Text>
								<Pick
									label="Live updates"
									options={["Off", "On"]}
									value={paused ? "Off" : "On"}
									set={(v) => pause(v === "Off")}
								/>
							</Stack>
							<Stack direction="row" wrap="wrap" align="center" gap="small" style={between}>
								<Text>Refresh every</Text>
								<Pick
									label="Refresh every"
									options={["2s", "5s", "10s"]}
									value={`${prefs.interval}s`}
									set={(v) => adjust({ interval: parseInt(v, 10) })}
								/>
							</Stack>
							<Stack direction="row" wrap="wrap" align="center" gap="small" style={between}>
								<Text>Record history</Text>
								<Pick
									label="Record history"
									options={["Off", "On"]}
									value={recording ? "On" : "Off"}
									set={(v) => void change(() => source.setRecording(v === "On"))}
								/>
							</Stack>
							<Text style={muted}>
								Kept on this Mac for 7 days. Agents that can work on this Mac can read it.
							</Text>
							<Stack direction="row" wrap="wrap" gap="small">
								<Button
									hierarchy="secondary"
									semantic={clearing ? "negative" : "neutral"}
									density="compact"
									onClick={() => {
										if (clearing) void change(() => source.clearHistory());
										setClearing(!clearing);
									}}
								>
									{clearing ? "Delete all recorded history" : "Clear history"}
								</Button>
								{clearing && (
									<Button hierarchy="tertiary" density="compact" onClick={() => setClearing(false)}>
										Keep it
									</Button>
								)}
							</Stack>
							{alerts && alertActions && (
								<AlertSettings view={alerts} act={(run) => void change(run)} actions={alertActions} />
							)}
						</Stack>
					</Card>
				)}
				{problem && <Text role="alert">{problem}</Text>}
				<Tabs.Root value={tab} onValueChange={(v) => open(v as Tab)}>
					<Tabs.List aria-label="Pulse views" style={{ flexWrap: "wrap", height: "auto", rowGap: 6 }}>
						{tabs.map((t) => (
							<Tabs.Tab
								key={t}
								value={t}
								style={tab === t ? { color: blue, boxShadow: `inset 0 -2px ${blue}` } : {}}
							>
								{t}
							</Tabs.Tab>
						))}
					</Tabs.List>
					<Tabs.Panel key={tab} value={tab} style={{ paddingTop: 16 }}>
						{tab === "Overview" && (
							<Stack gap="medium" align="stretch">
								{alerts && alertActions && (
									<AlertCards
										alerts={alerts.alerts}
										now={d.time}
										session={session}
										ask={ask && ((from, to) => ask(question(from, to)))}
										act={(run) => void change(run)}
										actions={alertActions}
										show={(a) => {
											const hours = (d.time - a.from) / 3_600_000;
											setSpan(hours < 0.9 ? "1h" : hours < 5.9 ? "6h" : hours < 23.9 ? "24h" : "7d");
											setFocus({
												time: (a.from + (a.to || d.time)) / 2,
												metric: a.kind === "memory" ? "Memory" : "CPU",
											});
										}}
									/>
								)}
								<Tiles
									d={d}
									hour={hour}
									open={(p) => {
										setPart(p);
										open("System");
									}}
								/>
								<TimelineView
									line={shown}
									span={span}
									setSpan={setSpan}
									coreCount={d.cores.length}
									ram={d.ram}
									session={session}
									ask={ask && ((from, to) => ask(question(from, to)))}
									focus={focus}
									turnOn={() => void change(() => source.setRecording(true))}
								/>
							</Stack>
						)}
						{tab === "Pi sessions" && (
							<Sessions sessions={d.sessions} name={session} coreCount={d.cores.length} />
						)}
						{(tab === "Processes" || tab === "Developer") && (
							<Processes key={tab} d={d} developer={tab === "Developer"} />
						)}
						{tab === "System" && (
							<System
								d={d}
								live={view.live}
								part={part}
								open={setPart}
								range={prefs.range}
								setRange={(range) => adjust({ range })}
							/>
						)}
					</Tabs.Panel>
				</Tabs.Root>
			</Stack>
		</div>
	);
}
