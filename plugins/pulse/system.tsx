// The hardware in detail, a part at a time, with charts of the readings since this page opened.
import { Card, Heading, Meter, Stack, Text } from "@earendil-works/elanor-react";
import { between, blue, bytes, Facts, Graph, green, grid, muted, panel, pct, rate } from "./charts.tsx";
import { type Point, type Range, windows } from "./history.ts";
import type { Stats } from "./stats.ts";
import { Pick } from "./timeline-view.tsx";

export const parts = ["CPU", "Memory", "Disk", "Network", "Battery"] as const;
export type Part = (typeof parts)[number];
const gib = (v: number | null) => (v === null ? "Unavailable" : `${v.toFixed(1)} GiB`);

export function System({
	d,
	live,
	part,
	open,
	range,
	setRange,
}: {
	d: Stats;
	live: Point[];
	part: Part;
	open: (part: Part) => void;
	range: Range;
	setRange: (range: Range) => void;
}) {
	const data = live.filter((p) => d.time - p.time <= windows[range] * 1000);
	const latest = { disk: 100 * (1 - d.free / d.size) };
	const chartCPU = <Graph title="CPU activity" data={data} series={[["cpu", "Total", blue]]} />;
	const chartNet = (
		<Graph
			title="Network activity"
			data={data}
			series={[
				["rx", "↓", blue],
				["tx", "↑", green],
			]}
			format={rate}
		/>
	);
	return (
		<Stack align="stretch" gap="medium">
			<Stack direction="row" wrap="wrap" gap="small" style={between}>
				<Pick label="Part" value={part} options={[...parts]} set={(v) => open(v as Part)} />
				<Pick label="Live range" value={range} options={Object.keys(windows)} set={(v) => setRange(v as Range)} />
			</Stack>
			{part === "CPU" && (
				<>
					<div style={grid(24)}>
						{chartCPU}
						<Facts
							title="Processor"
							rows={[
								["User", pct(d.user)],
								["System", pct(d.system)],
								["Idle", pct(100 - d.cpu)],
								["Load · 1, 5, 15 min", d.load.map((n) => n.toFixed(2)).join(" · ")],
								["GPU", pct(d.gpu)],
								["Thermal status", d.thermal],
							]}
						/>
					</div>
					<Card style={panel}>
						<Stack align="stretch">
							<Heading level={2} size={4}>
								Per-core activity
							</Heading>
							<div style={grid(12)}>
								{d.cores.map((v, i) => (
									<Stack key={`core-${i + 1}`} gap="xSmall" align="stretch">
										<Stack direction="row" style={between}>
											<Text>
												{d.groups[i] || "Core"} {i + 1}
											</Text>
											<Text>{pct(v)}</Text>
										</Stack>
										<Meter.Root aria-label={`Core ${i + 1}`} value={v}>
											<Meter.Track>
												<Meter.Indicator />
											</Meter.Track>
										</Meter.Root>
									</Stack>
								))}
							</div>
						</Stack>
					</Card>
				</>
			)}
			{part === "Memory" && (
				<>
					<div style={grid(24)}>
						<Graph title="Memory used" data={data} series={[["mem", "Used", blue]]} />
						<Facts
							title={`${d.ram} GiB installed`}
							rows={[
								["Pressure", d.pressure],
								["Anonymous", gib(d.memory[0] ?? null)],
								["Wired", gib(d.memory[1] ?? null)],
								["Compressed", gib(d.memory[2] ?? null)],
								["Cached", gib(d.cached)],
								["Swap used", gib(d.swap)],
							]}
						/>
					</div>
				</>
			)}
			{part === "Disk" && (
				<>
					<div style={grid(24)}>
						<Graph
							title="Disk throughput"
							data={data}
							series={[
								["read", "Read", blue],
								["write", "Write", green],
							]}
							format={rate}
						/>
						<Facts
							title="System storage"
							rows={[
								["Capacity", `${Math.round(d.size)} GB`],
								["Used", `${Math.round(d.size - d.free)} GB`],
								["Available", `${Math.round(d.free)} GB`],
								["Usage", pct(latest.disk)],
							]}
						/>
					</div>
					<Facts
						title="Mounted volumes"
						rows={d.volumes.map((v) => [v.name, `${Math.round(v.free)} of ${Math.round(v.size)} GB free`])}
					/>
				</>
			)}
			{part === "Network" && (
				<>
					{chartNet}
					<div style={grid(18)}>
						{d.interfaces.map((i) => (
							<Facts
								key={i.name}
								title={i.name}
								rows={[
									["Download", rate(i.rx)],
									["Upload", rate(i.tx)],
									["Received in total", bytes(i.received)],
									["Sent in total", bytes(i.sent)],
								]}
							/>
						))}
					</div>
					<Text style={muted}>Ethernet and Wi-Fi only.</Text>
				</>
			)}
			{part === "Battery" && (
				<div style={grid(24)}>
					<Graph title="Charge history" data={data} series={[["battery", "Charge", green]]} />
					<Facts
						title="Power"
						rows={[
							["Power source", d.source],
							["Status", d.charging || "—"],
							["Remaining", d.remaining || "—"],
							["Health", d.health == null ? "—" : `${d.health}%`],
							["Cycles", d.cycles],
							["Uptime", `${Math.floor(d.up / 3600)}h ${Math.floor(d.up / 60) % 60}m`],
						]}
					/>
				</div>
			)}

			<Text style={muted}>
				{d.model} · {d.chip} · macOS {d.version} · started {new Date(d.time - d.up * 1000).toLocaleString()}
			</Text>
		</Stack>
	);
}
