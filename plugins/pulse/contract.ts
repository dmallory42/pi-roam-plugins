import { arr, bool, method, num, obj, oneOf, opt, Server, type Static, str } from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { pulsePlugin } from "./plugin.ts";

export const app = pulsePlugin.app("app");

/** What the dashboard reads, for owners only: JSON texts of `Snapshot` and `Timeline`. */
export const Monitor = pulsePlugin.remote("monitor", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		snapshot: method(obj({}), str()),
		timeline: method(obj({ hours: num({ min: 0.1, max: 168 }) }), str()),
		setRecording: method(obj({ on: bool() })),
		clearHistory: method(obj({})),
	},
});

/** The agents' tools, a switch each in Settings. All of them only read. */
export const PULSE_SWITCHES = ["now", "history", "processes"] as const;
export const PulseToolsKind = pulsePlugin.thing("tools", toolSwitches(PULSE_SWITCHES, "Pulse"));

const AlertKind = oneOf("app", "memory", "disk");
const Rules = obj({ app: bool(), memory: bool(), disk: bool() });
export const AlertsView = obj({
	on: bool(),
	notify: bool(),
	rules: Rules,
	muted: arr(str()),
	alerts: arr(
		obj({
			id: str(),
			kind: AlertKind,
			app: str(),
			session: str(),
			value: num(),
			from: num(),
			to: num(),
			seen: bool(),
			dismissed: bool(),
		}),
	),
});
export type AlertsView = Static<typeof AlertsView>;

/** The alerts, followed live by an owner's pages (the title bar's badge, the dashboard). */
export const Alerts = pulsePlugin.remote("alerts", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { view: AlertsView },
	methods: {
		configure: method(obj({ on: opt(bool()), notify: opt(bool()), rules: opt(Rules) })),
		mark: method(obj({ ids: arr(str({ max: 400 })), as: oneOf("seen", "dismissed") })),
		mute: method(obj({ app: str({ min: 1, max: 300 }), on: bool() })),
		/** Shows a test notification; whether macOS took it. */
		test: method(obj({}), bool()),
	},
});
