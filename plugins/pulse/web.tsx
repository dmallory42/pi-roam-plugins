import { CopyButton, IconButton, Link, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import { type Context, defineFacet, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	appView,
	CheckRow,
	type Command,
	command,
	homePath,
	MonitoringIcon,
	navigate,
	pageHold,
	SheetFrame,
	useAction,
	useCommand,
	useComponent,
	useHeld,
	useLinks,
	useMe,
	useMessages,
	useSheet,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { useCallback, useMemo, useState } from "react";
import type { AlertActions } from "./alerts-view.tsx";
import { Alerts, app, Monitor, PULSE_SWITCHES, PulseToolsKind } from "./contract.ts";
import { Dashboard, type Source } from "./dashboard.tsx";
import { messages } from "./messages.ts";
import { pulsePlugin } from "./plugin.ts";

const ui = pulsePlugin.messages(
	{
		en: {
			toolsTitle: "Pulse",
			toolsNote:
				"Agents can read this Mac's activity, now and over the last 7 days. They can't change anything with it.",
			toolsHidden: "Disabled here: agents here and below get no Pulse tools.",
			toolNow: "Read current activity",
			toolHistory: "Read recorded history",
			toolProcesses: "List running processes",
			open: "Open Pulse",
			openAlerts: "Open Pulse: new alerts",
			ask: "Ask Pi",
			hint: "Copy this into a Pi session.",
			prompt: "Prompt for Pi",
			copy: "Copy prompt",
			copied: "Copied",
			owners: "Pulse is available to Pi owners only.",
			connecting: "Connecting to this Mac…",
		},
		de: {
			toolsTitle: "Pulse",
			toolsNote:
				"Agenten können die Aktivität dieses Macs lesen, jetzt und über die letzten 7 Tage. Ändern können sie damit nichts.",
			toolsHidden: "Hier deaktiviert: Agenten hier und darunter bekommen keine Pulse-Werkzeuge.",
			toolNow: "Aktuelle Aktivität lesen",
			toolHistory: "Aufgezeichneten Verlauf lesen",
			toolProcesses: "Laufende Prozesse auflisten",
			open: "Pulse öffnen",
			openAlerts: "Pulse öffnen: neue Warnungen",
			ask: "Pi fragen",
			hint: "Kopiere das in eine Pi-Sitzung.",
			prompt: "Frage an Pi",
			copy: "Text kopieren",
			copied: "Kopiert",
			owners: "Pulse ist nur für Pi-Eigentümer verfügbar.",
			connecting: "Verbindung zu diesem Mac wird hergestellt…",
		},
	},
	"ui",
);

const OpenPulse: Command = {
	id: pulsePlugin.id("open"),
	title: ui.message("open"),
	icon: MonitoringIcon,
};

export default defineFacet((_host, self) => {
	appView(self, { id: app, title: messages.message("title"), icon: MonitoringIcon, component: Pulse });
	command(self, OpenPulse);
	switchesPage(self, PulseToolsKind, {
		makeRow: CheckRow,
		title: ui.message("toolsTitle"),
		icon: MonitoringIcon,
		switches: PULSE_SWITCHES,
		note: ui.message("toolsNote"),
		hiddenLine: ui.message("toolsHidden"),
		labels: {
			now: { label: ui.message("toolNow") },
			history: { label: ui.message("toolHistory") },
			processes: { label: ui.message("toolProcesses") },
		},
	});
	pageHold(self, PulseShortcut);
	self.contribute(Translations, [...messages.translations, ...ui.translations]);
});

function useOwner() {
	const me = useMe();
	return me?.kind === "person" && me.owner;
}

function openPulse() {
	navigate(homePath([], app));
}

const VIEW = ["view"] as const;
// The page-wide shortcut follows the alerts, which change rarely; it never holds Monitor or asks for snapshots.
function PulseShortcut() {
	const owner = useOwner();
	const { t } = useMessages(ui);
	useCommand(OpenPulse, owner ? openPulse : undefined);
	const hold = useHeld(Alerts, owner ? {} : undefined, VIEW);
	const fresh = hold.kind === "ready" && hold.held.data.view.alerts.some((a) => !a.seen);
	if (!owner) return null;
	return (
		<TitleBarItem id={pulsePlugin.id("shortcut")}>
			<IconButton
				aria-label={t(fresh ? "openAlerts" : "open")}
				title={t(fresh ? "openAlerts" : "open")}
				hierarchy="tertiary"
				density="compact"
				onClick={openPulse}
			>
				<span style={{ position: "relative", display: "inline-flex" }}>
					<MonitoringIcon />
					{fresh && (
						<span
							aria-hidden="true"
							style={{
								position: "absolute",
								insetBlockStart: -2,
								insetInlineEnd: -2,
								width: 8,
								height: 8,
								borderRadius: "50%",
								background: "var(--semantic-color-text-warning)",
							}}
						/>
					)}
				</span>
			</IconButton>
		</TitleBarItem>
	);
}

const INFO = ["info"] as const;
/** A session by its name, linking to it; its id's end while it loads or where the reader may not see it. */
function SessionName({ id }: { id: WorkspaceId }) {
	const links = useLinks();
	const hold = useWorkspace(id, INFO);
	const info = hold.kind === "ready" ? hold.held.data.info : undefined;
	if (!info?.present) return <>Session {id.slice(-6)}</>;
	return <Link href={links.href({ kind: "workspace", workspace: id })}>{info.name || "Untitled session"}</Link>;
}
// A session's id is its workspace's.
const sessionName = (id: string) => <SessionName id={id as WorkspaceId} />;

const read = [] as const;
function Pulse() {
	const owner = useOwner();
	const { t } = useMessages(ui);
	const hold = useHeld(Monitor, owner ? {} : undefined, read);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	const source = useMemo<Source>(() => {
		async function call<T>(
			act: (monitor: NonNullable<typeof held>["plain"], ctx: Context) => Promise<T>,
		): Promise<T> {
			if (!held) throw Error("Offline");
			const done = await overlap((ctx) => act(held.plain, ctx));
			if (done.kind !== "done") throw Error("Unavailable");
			return done.value as T;
		}
		return {
			snapshot: async () => JSON.parse(await call((m, ctx) => m.snapshot({}, ctx))),
			timeline: async (hours) => JSON.parse(await call((m, ctx) => m.timeline({ hours }, ctx))),
			setRecording: (on) => call((m, ctx) => m.setRecording({ on }, ctx)),
			clearHistory: () => call((m, ctx) => m.clearHistory({}, ctx)),
		};
	}, [overlap, held]);
	const alertsHold = useHeld(Alerts, owner ? {} : undefined, VIEW);
	const alertsHeld = alertsHold.kind === "ready" ? alertsHold.held : undefined;
	const { overlap: alertCall } = useAction(alertsHeld);
	const alertActions = useMemo<AlertActions>(() => {
		async function call<T>(
			act: (alerts: NonNullable<typeof alertsHeld>["plain"], ctx: Context) => Promise<T>,
		): Promise<T> {
			if (!alertsHeld) throw Error("Offline");
			const done = await alertCall((ctx) => act(alertsHeld.plain, ctx));
			if (done.kind !== "done") throw Error("Unavailable");
			return done.value as T;
		}
		return {
			configure: (change) => call((a, ctx) => a.configure(change, ctx)),
			mark: (ids, as) => call((a, ctx) => a.mark({ ids, as }, ctx)),
			mute: (name, on) => call((a, ctx) => a.mute({ app: name, on }, ctx)),
			test: () => call((a, ctx) => a.test({}, ctx)),
		};
	}, [alertCall, alertsHeld]);
	const canReview = useComponent(SheetFrame) !== undefined;
	const sheet = useSheet();
	const [prompt, setPrompt] = useState("");
	const ask = useCallback(
		(text: string) => {
			setPrompt(text);
			sheet.open("ask", { ended: () => setPrompt("") });
		},
		[sheet],
	);
	if (!owner) return <p>{t("owners")}</p>;
	if (!held) return <p>{hold.kind === "failed" ? hold.error : t("connecting")}</p>;
	return (
		<>
			<Dashboard
				source={source}
				session={sessionName}
				alerts={alertsHeld?.data.view}
				alertActions={alertActions}
				{...(canReview ? { ask } : {})}
			/>
			{sheet.isOpen("ask") ? (
				<SheetFrame onClose={sheet.close} title={t("ask")}>
					<Stack align="stretch" gap="medium">
						<Text>{t("hint")}</Text>
						<TextArea
							aria-label={t("prompt")}
							rows={10}
							value={prompt}
							onValueChange={setPrompt}
							spellCheck={false}
						/>
						<CopyButton aria-label={t("copy")} copiedLabel={t("copied")} value={prompt}>
							{t("copy")}
						</CopyButton>
					</Stack>
				</SheetFrame>
			) : null}
		</>
	);
}
