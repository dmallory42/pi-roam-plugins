import { defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { readPlan } from "./commands.ts";
import { type AgentUsage, Usage } from "./contract.ts";
import { Readings } from "./readings.ts";

export default defineFacet((host) => {
	let latest: AgentUsage[] = [];
	const pages = new Set<(agents: AgentUsage[]) => void>();
	// Limits are only read when a page asks for them.
	const readings = new Readings(readPlan, (agents) => {
		latest = agents;
		for (const page of pages) page(agents);
	});
	host.serve(
		Usage,
		(_params, _principal, _admitted, self) => {
			const agents = self.writable<AgentUsage[]>(latest);
			self.open(
				async () => {
					const page = (now: AgentUsage[]) => agents.set(now);
					pages.add(page);
					page(latest);
					return page;
				},
				async (page) => void pages.delete(page),
			);
			return {
				agents: self.derive([agents], ([now]) => now),
				read: async ({ maxAge }) => {
					await readings.read(maxAge);
					return null;
				},
			};
		},
		{ admit: admitOwner },
	);
});
