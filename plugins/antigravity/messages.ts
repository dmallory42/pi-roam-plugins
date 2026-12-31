import { antigravityPlugin } from "./plugin.ts";

export const messages = antigravityPlugin.messages({
	en: {
		title: "Antigravity",
		tickConfigure: "Choose which chats ask first",
		permissionTitle: "Antigravity wants to do something",
		did: (title: string) => title,
		read: (file: string) => `Read ${file}`,
		edited: (file: string) => `Edited ${file}`,
		reading: (file: string) => `Reading ${file}`,
		editing: (file: string) => `Editing ${file}`,
		worked: "Antigravity worked",
		free: "Works freely",
		freeWhy:
			"Edits files and runs commands without asking you or any safety check. Press to make this chat ask first.",
		asks: "Asks first",
		asksWhy: "Asks you before each edit and command. Press to let this chat work freely.",
		askEverywhere: "Ask before each edit and command",
		askEverywhereWhy: "For chats without a choice of their own. A chat's own choice is under its message box.",
		ready: (count: number) => `Connected · ${count} models`,
		notReady: "Not connected. Run agy in a terminal and sign in, then refresh the models.",
		refresh: "Refresh models",
		noCache: "Antigravity manages its own prompt cache.",
		signIn: "Run agy in a terminal and sign in there, then refresh the models.",
	},
});
