// Adds `/clear` to the message box and to the list that opens when you type `/`.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { composerPart, type TextSourceProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { CLEAR } from "./command.ts";
import { wrapComposer } from "./composer.tsx";
import { messages } from "./messages.ts";
import { clearPlugin } from "./plugin.ts";

export default defineFacet((host, self) => {
	self.contribute(Translations, messages.translations);
	wrapComposer(host);
	composerPart(self, {
		slot: "suggestions",
		part: clearPlugin.id("commands"),
		trigger: { character: "/", position: "start" },
		completes: { kind: "text", title: messages.message("title"), source: ClearSource },
	});
});

function ClearSource({ query, where, report }: TextSourceProps) {
	const { t } = useMessages(messages);
	const hint = t("hint");
	const inChat = where.conversation !== undefined;
	useEffect(() => {
		const score = rankLabel(query, CLEAR);
		const items = inChat && score > 0 ? [{ key: CLEAR, label: CLEAR, hint, score, insert: `/${CLEAR} ` }] : [];
		report({ query, items, done: true });
	}, [query, report, inChat, hint]);
	return null;
}
