// The alerts on the dashboard: those not dismissed, each with what can be done about it; and their settings.
import { Button, Card, Menu, Stack, Text } from "@earendil-works/elanor-react";
import { type ReactNode, useState } from "react";
import { type Alert, wordsOf } from "./alert-rules.ts";
import { between, gold, muted, panel, when } from "./charts.tsx";
import type { AlertsView } from "./contract.ts";
import { Pick } from "./timeline-view.tsx";

/** What the page may do with the alerts (the server's `Alerts`; a test's own). */
export type AlertActions = {
	configure(change: Partial<Settings>): Promise<unknown>;
	mark(ids: string[], as: "seen" | "dismissed"): Promise<unknown>;
	mute(app: string, on: boolean): Promise<unknown>;
	test(): Promise<boolean>;
};
type Settings = { on: boolean; notify: boolean; rules: AlertsView["rules"] };
const WEEK = 7 * 86_400_000;
type Common = {
	now: number;
	session: (id: string) => ReactNode;
	show: (alert: Alert) => void;
	ask?: ((from: number, to: number) => void) | undefined;
	act: (run: () => Promise<unknown>) => void;
	actions: AlertActions;
};

/** The alerts going on, a card each; those over, a line that opens to their list. */
export function AlertCards({ alerts, ...common }: Common & { alerts: Alert[] }) {
	const { now, act, actions } = common;
	const [listed, list] = useState(false);
	const open = alerts.filter((a) => !a.dismissed);
	const going = open.filter((a) => a.to === 0);
	// The recorded history they point into is kept as long.
	const over = open.filter((a) => a.to !== 0 && a.to > now - WEEK);
	if (going.length + over.length === 0) return null;
	return (
		<Stack align="stretch" gap="small" role="region" aria-label="Alerts">
			{going.map((a) => (
				<Card key={a.id} style={{ ...panel, borderColor: gold }}>
					<AlertRow alert={a} {...common} />
				</Card>
			))}
			{over.length > 0 && (
				<Stack align="stretch" gap="xSmall">
					<Stack direction="row" align="center" gap="small">
						<Button hierarchy="tertiary" density="compact" aria-expanded={listed} onClick={() => list(!listed)}>
							<span aria-hidden="true" style={{ marginInlineEnd: 6 }}>
								{listed ? "▾" : "▸"}
							</span>
							{over.length} earlier alert{over.length === 1 ? "" : "s"}
						</Button>
						{listed && (
							<Button
								hierarchy="tertiary"
								density="compact"
								onClick={() =>
									act(() =>
										actions.mark(
											over.map((a) => a.id),
											"dismissed",
										),
									)
								}
							>
								Dismiss all
							</Button>
						)}
					</Stack>
					{listed && (
						<Card style={{ ...panel, paddingBlock: 4 }}>
							{over.map((a, i) => (
								<div
									key={a.id}
									style={{
										paddingBlock: 8,
										...(i ? { borderTop: "1px solid var(--semantic-color-border-secondary)" } : {}),
									}}
								>
									<AlertRow alert={a} {...common} />
								</div>
							))}
						</Card>
					)}
				</Stack>
			)}
		</Stack>
	);
}

function AlertRow({ alert: a, now, session, show, ask, act, actions }: Common & { alert: Alert }) {
	const { title, detail } = wordsOf({ ...a, session: "" }, now);
	const more = a.kind === "app" || (ask && a.kind !== "disk");
	return (
		<Stack direction="row" align="center" gap="small" style={between}>
			<Stack gap="xxSmall" style={{ minWidth: 0, flex: 1 }}>
				{a.kind === "disk" ? (
					<strong>{title}</strong>
				) : (
					<Button
						hierarchy="tertiary"
						density="compact"
						title="Show on timeline"
						style={{ paddingInline: 0, textAlign: "start", whiteSpace: "normal", justifyContent: "flex-start" }}
						onClick={() => show(a)}
					>
						{title}
					</Button>
				)}
				<Text style={{ ...muted, fontSize: "0.9rem" }}>
					{when(a.from, now)}
					{a.to === 0 ? "" : ` to ${clock(a.to)}`} · {detail}
					{a.session && <> Started by {session(a.session)}.</>}
				</Text>
			</Stack>
			<Stack direction="row" gap="xSmall" align="center" style={{ flexShrink: 0 }}>
				<Button hierarchy="tertiary" density="compact" onClick={() => act(() => actions.mark([a.id], "dismissed"))}>
					Dismiss
				</Button>
				{more && (
					<Menu.Root>
						<Menu.Trigger
							render={<Button hierarchy="tertiary" density="compact" aria-label={`More for: ${title}`} />}
						>
							⋯
						</Menu.Trigger>
						<Menu.Portal>
							<Menu.Positioner align="end" sideOffset={4}>
								<Menu.Popup>
									{ask && a.kind !== "disk" && (
										<Menu.Item onClick={() => ask(a.from, a.to || now)}>Ask Pi</Menu.Item>
									)}
									{a.kind === "app" && (
										<Menu.Item onClick={() => act(() => actions.mute(a.app, true))}>Mute {a.app}</Menu.Item>
									)}
								</Menu.Popup>
							</Menu.Positioner>
						</Menu.Portal>
					</Menu.Root>
				)}
			</Stack>
		</Stack>
	);
}
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function OnOff({ label, on, set }: { label: string; on: boolean; set: (on: boolean) => void }) {
	return (
		<Stack direction="row" wrap="wrap" align="center" gap="small" style={between}>
			<Text>{label}</Text>
			<Pick label={label} options={["Off", "On"]} value={on ? "On" : "Off"} set={(v) => set(v === "On")} />
		</Stack>
	);
}
const RULES = {
	app: "App uses a full CPU core for 10 minutes (macOS: 1 hour)",
	memory: "Low memory for 2 minutes",
	disk: "Under 10% storage free",
} as const;

export function AlertSettings({
	view,
	act,
	actions,
}: {
	view: AlertsView;
	act: (run: () => Promise<unknown>) => void;
	actions: AlertActions;
}) {
	const [tested, setTested] = useState<boolean>();
	return (
		<Stack gap="medium" align="stretch">
			<OnOff label="Alerts" on={view.on} set={(on) => act(() => actions.configure({ on }))} />
			{view.on && (
				<>
					{(["app", "memory", "disk"] as const).map((kind) => (
						<OnOff
							key={kind}
							label={RULES[kind]}
							on={view.rules[kind]}
							set={(on) => act(() => actions.configure({ rules: { ...view.rules, [kind]: on } }))}
						/>
					))}
					<OnOff
						label="macOS notifications"
						on={view.notify}
						set={(notify) => act(() => actions.configure({ notify }))}
					/>
					{view.notify && (
						<Stack direction="row" wrap="wrap" align="center" gap="small">
							<Button
								hierarchy="secondary"
								density="compact"
								onClick={() => act(async () => setTested(await actions.test()))}
							>
								Send a test
							</Button>
							{tested !== undefined && (
								<Text role="status" style={{ ...muted, flex: "1 1 16rem" }}>
									{tested
										? "Sent. If nothing appeared, allow Script Editor in System Settings > Notifications."
										: "macOS didn't accept it."}
								</Text>
							)}
						</Stack>
					)}
				</>
			)}
			{view.muted.length > 0 && (
				<Stack direction="row" wrap="wrap" align="center" gap="small">
					<Text style={muted}>Muted apps</Text>
					{view.muted.map((app) => (
						<Button
							key={app}
							hierarchy="secondary"
							density="compact"
							onClick={() => act(() => actions.mute(app, false))}
						>
							Unmute {app}
						</Button>
					))}
				</Stack>
			)}
		</Stack>
	);
}
