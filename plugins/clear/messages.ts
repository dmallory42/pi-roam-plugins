import { clearPlugin } from "./plugin.ts";

export const messages = clearPlugin.messages({
	en: {
		title: "Clear",
		hint: "Empty this chat and start again",
		noChat: "There's no chat to clear yet.",
		mainOnly: "You can only clear the main chat.",
		loading: "The chat is still loading. Try again in a moment.",
		unavailable: "You don't have permission to clear this chat.",
	},
});
