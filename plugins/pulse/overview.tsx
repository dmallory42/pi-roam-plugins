// The overview's tiles: a resource each, with its last hour.
import { Card } from "@earendil-works/elanor-react";
import { blue, bytes, clip, gold, green, grid, muted, panel, pct, rate, viz } from "./charts.tsx";
import { point, used } from "./history.ts";
import type { Stats } from "./stats.ts";
import type { Part } from "./system.tsx";
import type { Row } from "./timeline.ts";

type Values = { time: number; value: number | null }[];
const HOUR = 3_600_000;
/** The last hour, up to now; broken where nothing was recorded. */
function Spark({ values, now, top, color }: { values: Values; now: number; top?: number; color: string }) {
	const max = top ?? Math.max(1, ...values.map((v) => v.value ?? 0)) * 1.1;
	const parts: { x: number; y: number }[][] = [];
	let last = 0;
	for (const { time, value } of values) {
		if (value === null || time < now - HOUR) continue;
		if (time - last > 150_000) parts.push([]);
		last = time;
		parts.at(-1)?.push({ x: 100 - (100 * (now - time)) / HOUR, y: 30 - (28 * Math.min(value, max)) / max });
	}
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 100 30"
			preserveAspectRatio="none"
			style={{ display: "block", width: "100%", height: 38 }}
		>
			{parts
				.filter((part) => part.length > 1)
				.map((part) => {
					const line = part.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(1)}`).join(" ");
					return (
						<g key={part[0]?.x}>
							<polygon points={`${part[0]?.x},30 ${line} ${part.at(-1)?.x},30`} fill={color} opacity={0.16} />
							<polyline
								points={line}
								fill="none"
								stroke={color}
								strokeWidth={1.75}
								strokeLinejoin="round"
								vectorEffect="non-scaling-stroke"
							/>
						</g>
					);
				})}
		</svg>
	);
}
/** How full something is. */
function Level({ percent, color }: { percent: number; color: string }) {
	return (
		<span aria-hidden="true" style={{ display: "flex", alignItems: "center", height: 38, padding: "0 15px" }}>
			<span
				style={{
					flex: 1,
					height: 6,
					borderRadius: 3,
					overflow: "hidden",
					background: "var(--semantic-color-background-fill-secondary)",
				}}
			>
				<span style={{ display: "block", height: "100%", width: `${percent}%`, background: color }} />
			</span>
		</span>
	);
}
export function Tiles({ d, hour, open }: { d: Stats; hour: Row[]; open: (part: Part) => void }) {
	const now = point(d);
	const of = (key: "cpu" | "mem" | "rx" | "battery"): Values => [
		...hour.filter((r) => r.t < d.time - 60_000).map((r) => ({ time: r.t, value: r[key] })),
		{ time: d.time, value: now[key] },
	];
	const tiles: {
		part: Part;
		value: string;
		detail: string;
		/** Its last hour; none for one that shows how full it is. */
		values?: Values;
		top?: number;
		color: string;
		/** Needs attention: its detail is marked. */
		low?: boolean;
	}[] = [
		{ part: "CPU", value: pct(d.cpu), detail: `${d.cores.length} cores`, values: of("cpu"), top: 100, color: blue },
		{
			part: "Memory",
			value: `${used(d).toFixed(1)} GiB`,
			detail: `of ${Math.round(d.ram)} GiB · ${d.pressure.toLowerCase()} pressure`,
			values: of("mem"),
			top: 100,
			color: viz(6),
			low: d.pressure === "Warning" || d.pressure === "Critical",
		},
		{ part: "Network", value: `↓ ${rate(d.rx)}`, detail: `↑ ${rate(d.tx)}`, values: of("rx"), color: viz(3) },
		{
			part: "Disk",
			value: `${bytes(d.free * 1e9)} free`,
			detail: `of ${bytes(d.size * 1e9)}`,
			color: viz(1),
			low: d.free / d.size < 0.1,
		},
		...(d.battery
			? [
					{
						part: "Battery" as const,
						value: d.battery,
						detail: d.remaining ? `${d.remaining} left` : d.charging || "",
						values: of("battery"),
						top: 100,
						color: green,
						low: parseFloat(d.battery) <= 15 && d.source?.includes("Battery") === true,
					},
				]
			: []),
	];
	return (
		<div style={grid(10.5)}>
			{tiles.map((t) => (
				<Card
					key={t.part}
					padded={false}
					render={
						<button
							type="button"
							aria-label={`${t.part}: ${t.value}, ${t.detail}. Open details`}
							onClick={() => open(t.part)}
						/>
					}
					style={{
						...panel,
						padding: 0,
						overflow: "hidden",
						appearance: "none",
						background: "var(--semantic-color-background-canvas)",
						font: "inherit",
						color: "inherit",
						textAlign: "start",
						cursor: "pointer",
						width: "100%",
					}}
				>
					<span style={{ display: "grid", gap: 3, padding: "13px 15px 8px" }}>
						<span style={{ ...muted, fontSize: "0.87rem" }}>{t.part}</span>
						<span style={{ ...clip, fontSize: "1.4rem", fontWeight: 600, lineHeight: 1.15 }}>{t.value}</span>
						<span style={{ ...muted, ...clip, fontSize: "0.84rem", ...(t.low ? { color: gold } : {}) }}>
							{t.detail}
						</span>
					</span>
					{t.values ? (
						<Spark values={t.values} now={d.time} color={t.color} {...(t.top ? { top: t.top } : {})} />
					) : (
						<Level percent={now.disk} color={t.low ? gold : t.color} />
					)}
				</Card>
			))}
		</div>
	);
}
