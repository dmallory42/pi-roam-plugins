// The Pi terminals kept on this device, each with its session: programs in them run below Pi's terminal daemon, not
// below the session's own process.
import { type Context, checkValue, int, lit, obj, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { MachineKeep } from "@earendil-works/pi-roam/v1/server/environments";
import type { Proc, Terminal } from "./usage.ts";

/** What the terminals plugin keeps with a terminal, as far as it is read here. */
const Tag = obj({ owner: obj({ kind: lit("session"), session: SessionId }), number: int({ min: 1 }), name: str() });

export async function terminalsOf(
	keep: MachineKeep,
	pi: string,
	device: Parameters<MachineKeep["reach"]>[0] | "",
	processes: readonly Proc[],
	context: Context,
): Promise<Terminal[]> {
	// Reaching the machine starts its daemon: asked only while one runs already.
	if (device === "" || !processes.some((p) => p.name === "Pi terminals")) return [];
	try {
		// The scope is the terminals plugin's own (its `host.ts`): another one there answers no terminals here.
		const host = await keep.reach(device, ThisDevice.name, context);
		const kept = (await host?.terminals?.list(`pi.terminals.kept:${pi}`)) ?? [];
		return kept.flatMap(({ pid, tag, exitCode }) => {
			// The tag has more fields than are read here: only these are checked.
			const { owner, number, name } = (tag ?? {}) as Partial<Static<typeof Tag>>;
			const read = { owner, number, name };
			if (exitCode !== null || checkValue(Tag, read) !== undefined) return [];
			const known = read as Static<typeof Tag>;
			return [{ session: known.owner.session, pid, name: known.name || `Terminal ${known.number}` }];
		});
	} catch {
		// The daemon can't be reached now: the sessions show without their terminals.
		return [];
	}
}
