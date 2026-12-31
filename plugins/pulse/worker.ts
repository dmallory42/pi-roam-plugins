// Pulse for a session's agents: read-only tools in the namespace mal__pulse__tools, each while its switch is on.
import { agentTool, type Ctx, defineFacet, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { PULSE_SWITCHES, PulseToolsKind } from "./contract.ts";
import { HistoryAnswer, HistoryArgs, Now, ProcessAnswer, ProcessArgs, PulseForAgents } from "./own.ts";

const pulse = (ctx: Ctx<PiRoamPrincipal>) => ctx.get(PulseForAgents, {});

const now = defineTool({
	name: agentTool(PulseToolsKind.name, "now"),
	description:
		"Reads the Mac Pi runs on, now: CPU, memory pressure, swap, disk, network, battery, the busiest apps, what each " +
		"running Pi session uses, and listening ports. An app's or a session's `cpu` counts one core as 100; " +
		"`cpuPercent` is of the whole Mac.",
	parameters: obj({}),
	structuredOutputSchema: Now,
	replay: "safe",
	execute: async (_args, _api, context) =>
		answered(await chord(async (ctx) => (await pulse(ctx)).now({}, ctx), context)),
});
const history = defineTool({
	name: agentTool(PulseToolsKind.name, "history"),
	description:
		"Reads the Mac's recorded history between `from` and `to` (ISO times, the Mac's local time without an offset; " +
		"default the last hour, at most 7 days back): at most about 60 points, what stood out (`events`: busy CPU, " +
		"memory pressure, an app holding a core, unrecorded gaps), and average use by app and by Pi session. Check " +
		"`recordedSince` before saying nothing happened. Narrow the range for detail to the minute.",
	parameters: HistoryArgs,
	structuredOutputSchema: HistoryAnswer,
	replay: "safe",
	execute: async (args, _api, context) =>
		answered(await chord(async (ctx) => (await pulse(ctx)).history(args, ctx), context)),
});
const processes = defineTool({
	name: agentTool(PulseToolsKind.name, "processes"),
	description:
		'Lists processes running now on the Mac Pi runs on, the busiest first (`sort: "memory"`: the largest): `search` ' +
		"matches a process's or app's name, `session` keeps what a Pi session started (ids from `now`). Names only, never " +
		"command lines. `cpu` counts one core as 100.",
	parameters: ProcessArgs,
	structuredOutputSchema: ProcessAnswer,
	replay: "safe",
	execute: async (args, _api, context) =>
		answered(await chord(async (ctx) => (await pulse(ctx)).processes(args, ctx), context)),
});

export default defineFacet((_host, self) => {
	switchedTools(self, PulseToolsKind, [now, history, processes]);
	switchesTools(self, PulseToolsKind, {
		description:
			"Pulse: this Mac's CPU, memory, disk, network and battery, now and over the last 7 days, by app and by Pi session. " +
			"For questions like why the Mac is or was slow.",
		names: PULSE_SWITCHES,
		seed: "Pulse",
	});
});
