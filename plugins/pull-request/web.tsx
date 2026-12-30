// Adds the PR status to the message box and the icons to the sidebar.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { PullChip } from "./chip.tsx";
import { pullRequestPlugin } from "./plugin.ts";
import { RailIcons } from "./rail.tsx";

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "footer", part: pullRequestPlugin.id("chip"), component: PullChip });
	self.contribute(CodingRailSections, [
		{ slot: "body", part: pullRequestPlugin.id("icons"), order: 99, component: RailIcons },
	]);
});
