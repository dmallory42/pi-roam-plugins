import { Card, Heading, Stack, Text } from "@earendil-works/elanor-react";
import { type CSSProperties, type ReactNode, useState } from "react";
import type { Point } from "./history.ts";
export const muted = { color: "var(--semantic-color-text-secondary)" };
export const blue = "var(--semantic-color-text-information)",
	green = "var(--semantic-color-text-positive)",
	gold = "var(--semantic-color-text-warning)";
/** Colour `i` of the brand's chart palette. */
export const viz = (i: number) => `var(--semantic-color-background-fill-data-viz-${((i % 9) + 1) * 100})`;
export const clip = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 } as const;
export const between = { justifyContent: "space-between" };
export const panel: CSSProperties = {
	border: "1px solid var(--semantic-color-border-secondary)",
	borderRadius: 10,
	padding: "clamp(12px,1.6vw,20px)",
	minWidth: 0,
};
export const grid = (min = 20): CSSProperties => ({
	display: "grid",
	gap: "1rem",
	gridTemplateColumns: `repeat(auto-fit,minmax(min(100%,${min}rem),1fr))`,
});
export const pct = (v: number | null) => (v == null ? "—" : `${v.toFixed(1)}%`);
export const bytes = (v: number) => {
	const i = Math.max(0, Math.min(4, Math.floor(Math.log10(Math.max(1, v)) / 3)));
	return `${(v / 1000 ** i).toFixed(i === 0 ? 0 : 1)} ${["B", "KB", "MB", "GB", "TB"][i]}`;
};
/** A share of the whole Mac's CPU, from a use counting one core as 100. */
export const share = (cpu: number, coreCount: number) => {
	const of = cpu / Math.max(1, coreCount);
	return of < 0.05 ? "0%" : `${of.toFixed(of < 9.95 ? 1 : 0)}%`;
};
/** A time today by the clock, one before with its date. */
export function when(t: number, now: number): string {
	const at = new Date(t);
	const clock = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	return at.toDateString() === new Date(now).toDateString()
		? clock
		: `${at.toLocaleDateString([], { day: "numeric", month: "short" })}, ${clock}`;
}
export const rate = (v: number | null) => (v == null ? "—" : bytes(v) + "/s");
export function Facts({ title, rows }: { title: string; rows: [string, ReactNode][] }) {
	return (
		<Card style={panel}>
			<Stack align="stretch" gap="small">
				<Heading level={2} size={4}>
					{title}
				</Heading>
				{rows.map(([label, value]) => (
					<Stack
						key={label}
						direction="row"
						wrap="wrap"
						gap="xSmall"
						style={{
							...between,
							borderTop: "1px solid var(--semantic-color-border-secondary)",
							paddingTop: 8,
							overflowWrap: "anywhere",
						}}
					>
						<Text style={muted}>{label}</Text>
						<Text>{value ?? "Unavailable"}</Text>
					</Stack>
				))}
			</Stack>
		</Card>
	);
}
type Metric = Exclude<keyof Point, "time" | "pressure">;
type Series = [Metric, string, string];
export function Graph({
	title,
	series,
	data,
	format = pct,
}: {
	title: string;
	series: Series[];
	data: Point[];
	format?: (v: number | null) => string;
}) {
	const [cursor, setCursor] = useState<number | null>(null);
	const first = data[0],
		last = data.at(-1);
	if (!first || !last) return null;
	const span = Math.max(1, last.time - first.time);
	const x = (p: Point) => (1000 * (p.time - first.time)) / span;
	const ceiling = format === pct ? 100 : Math.max(1, ...data.flatMap((p) => series.map(([k]) => p[k] ?? 0))) * 1.1;
	const y = (v: number) => 100 - Math.max(0, Math.min(100, (100 * v) / ceiling));
	const current =
		cursor === null
			? last
			: data.reduce((best, p) => (Math.abs(x(p) - cursor) < Math.abs(x(best) - cursor) ? p : best), first);
	const stamp = (p: Point) => new Date(p.time).toLocaleTimeString();
	const count = data.filter((p) => series.some(([k]) => p[k] != null)).length;
	return (
		<Card style={panel}>
			<Stack gap="small" align="stretch" style={{ height: "100%" }}>
				<Stack direction="row" align="center" wrap="wrap" gap="xSmall" style={between}>
					<Heading level={2} size={4}>
						{title}
					</Heading>
					<Text style={muted}>
						{cursor !== null
							? stamp(current)
							: count < 2
								? "Waiting for samples"
								: `Peak ${format(Math.max(...data.flatMap((p) => series.map(([k]) => p[k] ?? 0))))}`}
					</Text>
				</Stack>
				<Stack direction="row" wrap="wrap" gap="medium">
					{series.map(([k, label, color]) => (
						<Text key={k} style={{ color }}>
							{label} {format(current[k])}
						</Text>
					))}
				</Stack>
				{count < 2 ? (
					<Text style={{ ...muted, minHeight: 110, display: "grid", placeItems: "center" }}>
						{count ? "Loading…" : "No readings yet"}
					</Text>
				) : (
					<svg
						role="img"
						aria-label={`${title} from ${stamp(first)} to ${stamp(last)}`}
						style={{
							display: "block",
							width: "100%",
							height: 110,
							flex: "1 0 110px",
							cursor: "crosshair",
							overflow: "visible",
						}}
						viewBox="0 0 1000 100"
						preserveAspectRatio="none"
						onPointerMove={(e) => {
							const r = e.currentTarget.getBoundingClientRect();
							setCursor(((e.clientX - r.left) * 1000) / r.width);
						}}
						onPointerLeave={() => setCursor(null)}
					>
						{[0, 25, 50, 75, 100].map((v) => (
							<line
								key={v}
								y1={v}
								y2={v}
								x2={1000}
								stroke="var(--semantic-color-border-secondary)"
								vectorEffect="non-scaling-stroke"
							/>
						))}
						{series.map(([key, , color]) => {
							let path = "";
							let prev: Point | undefined;
							for (const p of data) {
								const val = p[key];
								if (val === null) {
									prev = undefined;
									continue;
								}
								const join = prev && p.time - prev.time <= (last.time - prev.time > 300000 ? 90000 : 16000);
								path += `${join ? "L" : "M"}${x(p).toFixed(1)},${y(val).toFixed(2)}${join ? "" : "h0.1"}`;
								prev = p;
							}
							return (
								<path
									key={key}
									d={path}
									fill="none"
									stroke={color}
									strokeWidth="2"
									strokeLinecap="round"
									strokeLinejoin="round"
									vectorEffect="non-scaling-stroke"
								/>
							);
						})}
						{cursor !== null && (
							<line
								x1={x(current)}
								x2={x(current)}
								y2="100"
								stroke="currentColor"
								opacity={0.5}
								vectorEffect="non-scaling-stroke"
							/>
						)}
					</svg>
				)}
				<Stack direction="row" style={{ ...between, ...muted }}>
					<Text>{stamp(first)}</Text>
					<Text>{stamp(last)}</Text>
				</Stack>
			</Stack>
		</Card>
	);
}
