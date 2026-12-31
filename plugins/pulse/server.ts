// Pulse on the server: the recorder, the owner's dashboard object, and the agents' (each call checked for Work on
// This device, since process names and ports are that machine's).
import { join } from "node:path";
import {
	allow,
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	idOf,
	type PiRoamPrincipal,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { Machine, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { admitOwner, OneThing, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { agentsHoldWork } from "@earendil-works/pi-roam/v1/server/control";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { historyAnswer, nowAnswer, processAnswer, timeOf } from "./agent-answers.ts";
import { Alerter, FIRST } from "./alerter.ts";
import { Alerts, Monitor, PULSE_SWITCHES, PulseToolsKind } from "./contract.ts";
import { point } from "./history.ts";
import { PulseForAgents } from "./own.ts";
import { pulsePlugin } from "./plugin.ts";
import { KEPT_DAYS, Recorder } from "./recorder.ts";
import { readSample, type Stats } from "./stats.ts";
import { terminalsOf } from "./terminals.ts";
import { byApp, bySession } from "./usage.ts";

const EVERY = 30_000;
const HOUR = 3_600_000;
const Switches = pulsePlugin.thingValue(PulseToolsKind, "switches", switchesValue(PULSE_SWITCHES));

let opened: Promise<Recorder> | undefined;
/** The one recorder of this generation of the plugin. */
function recorderOf(runtime: ServerRuntime): Promise<Recorder> {
	opened ??= (async () => {
		const recorder = new Recorder(join(runtime.stateDir, pulsePlugin.name));
		await recorder.start();
		return recorder;
	})();
	return opened;
}
let alerting: Promise<Alerter> | undefined;
/** The one alerter of this generation of the plugin. */
function alerterOf(runtime: ServerRuntime): Promise<Alerter> {
	alerting ??= (async () => {
		const alerter = new Alerter(join(runtime.stateDir, pulsePlugin.name));
		await alerter.start();
		return alerter;
	})();
	return alerting;
}
async function workersOf(runtime: ServerRuntime, context: Context) {
	const state = (await runtime.runner(context))?.state() ?? {};
	return Object.entries(state).flatMap(([session, worker]) =>
		worker.status === "failed" ? [] : [{ session, pid: worker.pid }],
	);
}
type Self = Parameters<Parameters<typeof contribute>[2]>[0];
/** What a reading needs, held by the object that asks for it (in its factory only). */
function sourcesOf(self: Pick<Self, "registry" | "get">) {
	return {
		runtime: self.registry(ServerRuntime),
		keep: self.registry(MachineConnections),
		things: self.get(Things, {}),
		device: self.get(OneThing, { kind: ThisDevice.name }).thing,
	};
}
let recorded: Stats | undefined;
/** A reading now with each session's share, recorded once whoever asked for it. */
async function reading(from: ReturnType<typeof sourcesOf>, context: Context) {
	const runtime = from.runtime.value;
	const [stats, workers, recorder, alerter] = await Promise.all([
		readSample(),
		workersOf(runtime, context),
		recorderOf(runtime),
		alerterOf(runtime),
	]);
	const pids = new Set(workers.map((w) => w.pid));
	for (const p of stats.processes)
		if (pids.has(p.pid)) {
			p.name = "Pi session";
			p.app = "Pi Roam";
		}
	const pi = await from.things.pi({}, context);
	const device = idOf(ThisDevice, { thing: from.device.value, kind: ThisDevice.name, implements: Machine.name });
	const terminals = device ? await terminalsOf(from.keep.value, pi, device, stats.processes, context) : [];
	const sessions = bySession(stats.processes, workers, terminals);
	if (recorded !== stats) {
		recorded = stats;
		const { time, cpu, mem, pressure, rx, tx, read, write, battery } = point(stats);
		const apps = byApp(stats.processes);
		const large = [...apps].sort((a, b) => b.mem - a.mem).slice(0, 10);
		const kept = [...new Set([...apps.slice(0, 16), ...large])];
		void recorder.add({ time, cpu, mem, pressure, rx, tx, read, write, battery, apps: kept, sessions });
		alerter.feed({ time, pressure, diskFree: (100 * stats.free) / stats.size, apps, sessions });
	}
	return { stats, sessions, roots: [...workers, ...terminals], recorder };
}

export default defineFacet((host) => {
	contribute(host, pulsePlugin.id("recording"), (self) => {
		const from = sourcesOf(self);
		self.open(
			async () => {
				const tick = async () => {
					try {
						if ((await recorderOf(from.runtime.value)).on || (await alerterOf(from.runtime.value)).now.on)
							await reading(from, BACKGROUND_CONTEXT);
					} catch (error) {
						console.error("pulse: a reading failed:", error);
					}
				};
				void tick();
				return setInterval(tick, EVERY);
			},
			async (timer) => {
				clearInterval(timer);
				await (await opened)?.flush();
			},
		);
	});

	host.serve(
		Monitor,
		(_params, _principal, _admitted, self) => {
			const from = sourcesOf(self);
			return {
				snapshot: async (_args, ctx) => {
					const { stats, sessions, recorder } = await reading(from, ctx);
					return JSON.stringify({ ...stats, sessions, recording: recorder.on });
				},
				timeline: async ({ hours }) => {
					const now = Date.now();
					return JSON.stringify(await (await recorderOf(from.runtime.value)).timeline(now - hours * HOUR, now));
				},
				setRecording: async ({ on }) => {
					await (await recorderOf(from.runtime.value)).setOn(on);
					return null;
				},
				clearHistory: async () => {
					await (await recorderOf(from.runtime.value)).clear();
					return null;
				},
			};
		},
		{ admit: admitOwner, untraced: true },
	);

	host.serve(
		Alerts,
		(_params, _principal, _admitted, self) => {
			const from = sourcesOf(self);
			const view = self.writable(FIRST);
			self.open(
				async () => {
					const alerter = await alerterOf(from.runtime.value);
					view.set(alerter.now);
					return alerter.follow((now) => view.set(now));
				},
				(unfollow) => unfollow(),
			);
			return {
				view: self.derive([view], ([now]) => now),
				configure: async (change) => {
					await (await alerterOf(from.runtime.value)).set(change);
					return null;
				},
				mark: async ({ ids, as }) => {
					await (await alerterOf(from.runtime.value)).mark(ids, as);
					return null;
				},
				mute: async ({ app, on }) => {
					await (await alerterOf(from.runtime.value)).mute(app, on);
					return null;
				},
				test: async () => (await alerterOf(from.runtime.value)).test(),
			};
		},
		{ admit: admitOwner, untraced: true },
	);

	serveToolSwitches(host, PulseToolsKind, PULSE_SWITCHES, Switches);
	host.serve(
		PulseForAgents,
		(_params, _principal, { session }, self) => {
			const from = sourcesOf(self);
			return {
				now: async (_args, ctx) => {
					await allowed(session, ctx);
					const { stats, sessions } = await reading(from, ctx);
					return nowAnswer(stats, sessions, session);
				},
				history: async (args, ctx) => {
					await allowed(session, ctx);
					const now = Date.now();
					const to = Math.min(now, timeOf(args.to, now));
					const start = Math.max(now - KEPT_DAYS * 24 * HOUR, timeOf(args.from, to - HOUR));
					const line = await (await recorderOf(from.runtime.value)).timeline(Math.min(start, to), to, 60);
					return historyAnswer(line, now, session);
				},
				processes: async (args, ctx) => {
					await allowed(session, ctx);
					const { stats, roots } = await reading(from, ctx);
					return processAnswer(stats, roots, args);
				},
			};
		},
		{
			admit: (_params: object, principal: PiRoamPrincipal) =>
				constant(
					principal.kind === "worker"
						? allow({ session: principal.session })
						: deny("pulse: a session's agents only"),
				),
			untraced: true,
		},
	);
});

async function allowed(session: SessionId, ctx: Ctx<PiRoamPrincipal>) {
	if (!(await agentsHoldWork(session, ctx)))
		throw forbidden("pulse: this session's agents need Work on This device to read its processes and history");
}
