// What the plugin's own agent tools read from the server, and the shapes of the answers.
import {
	arr,
	bool,
	int,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { pulsePlugin } from "./plugin.ts";

const maybe = union([num(), nul()]);
const AppUse = obj({ app: str(), cpu: num(), memoryMiB: num() });
const SessionUse = obj({ session: str(), thisSession: bool(), cpu: num(), memoryMiB: num() });

export const Now = obj({
	time: str(),
	machine: str(),
	cpuPercent: num(),
	loadAverage: arr(num()),
	gpuPercent: maybe,
	memory: obj({ usedGiB: num(), totalGiB: num(), pressure: str(), swapGiB: maybe }),
	disk: obj({ freeGB: num(), sizeGB: num(), readBytesPerSecond: maybe, writeBytesPerSecond: maybe }),
	network: obj({ downBytesPerSecond: maybe, upBytesPerSecond: maybe }),
	battery: obj({ charge: str(), source: str(), status: str(), remaining: str() }),
	apps: arr(AppUse),
	sessions: arr(SessionUse),
	listeningPorts: arr(obj({ port: int(), pid: int(), process: str() })),
});

export const HistoryAnswer = obj({
	now: str(),
	from: str(),
	to: str(),
	recording: bool(),
	recordedSince: union([str(), nul()]),
	minutesPerPoint: num(),
	points: arr(
		obj({
			time: str(),
			cpuPercent: num(),
			peakCpuPercent: num(),
			memoryPercent: num(),
			pressure: str(),
			topApp: str(),
		}),
	),
	events: arr(obj({ what: str(), from: str(), to: str() })),
	apps: arr(AppUse),
	sessions: arr(SessionUse),
});
export const HistoryArgs = obj({ from: opt(str({ max: 40 })), to: opt(str({ max: 40 })) });

export const ProcessArgs = obj({
	search: opt(str({ max: 100 })),
	session: opt(SessionId),
	sort: opt(oneOf("cpu", "memory")),
	limit: opt(int({ min: 1, max: 100 })),
});
export const ProcessAnswer = obj({
	matched: int(),
	processes: arr(
		obj({ pid: int(), parent: int(), name: str(), app: str(), cpu: num(), memoryMiB: num(), ports: arr(int()) }),
	),
});

/** For a session's worker, whose agents hold Work on This device at each call. */
export const PulseForAgents = pulsePlugin.remote("agents", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: {
		now: method(obj({}), Now),
		history: method(HistoryArgs, HistoryAnswer),
		processes: method(ProcessArgs, ProcessAnswer),
	},
});
