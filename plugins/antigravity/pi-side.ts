// What Pi tells every model of itself, read from a request's system messages: its instructions, by section, and its
// tools. Antigravity has files and commands of its own, so Pi's are left out.

import { globSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-roam/v1/worker";
import type { PiTool } from "./bridge.ts";
import { STEP_TOOL } from "./contract.ts";

export type PiSide = { readonly sections: ReadonlyMap<string, string>; readonly tools: readonly PiTool[] };

const OWN = new Set([STEP_TOOL, "read", "write", "edit", "bash"]);

export function piSide(messages: readonly Message[]): PiSide {
	const sections = new Map<string, string>();
	const tools = new Map<string, PiTool>();
	for (const message of messages) {
		if (message.role !== "system") continue;
		const content =
			typeof message.content === "string" ? message.content : message.content.map(({ text }) => text).join("\n");
		if (content !== "") sections.set("", [sections.get(""), content].filter(Boolean).join("\n\n"));
		for (const [name, said] of Object.entries(message.sections ?? {}))
			if (said === null) sections.delete(name);
			else sections.set(name, said);
		for (const { name } of message.toolsRemoved ?? []) tools.delete(name);
		for (const { name, description, parameters } of message.toolsAdded ?? [])
			if (!OWN.has(name)) tools.set(name, { name, description, parameters });
	}
	if (sameRules()) sections.delete(PI_RULES);
	return { sections, tools: [...tools.values()] };
}

const PI_RULES = join(homedir(), ".config/pi/AGENTS.md");
const AGY_RULES = join(homedir(), ".gemini/config/plugins/*/rules/*.md");

/** Whether `agy` already loads the personal rules Pi would pass on, through a link to the same file. */
function sameRules(): boolean {
	try {
		const rules = realpathSync(PI_RULES);
		return globSync(AGY_RULES).some((file) => realpathSync(file) === rules);
	} catch {
		return false;
	}
}

const INSTRUCTIONS =
	"You are running inside Pi Roam, a chat app that shows the user your replies as Markdown and each of your steps. " +
	"Reply in the chat. Conversations may include turns another assistant answered.";

const TOOLS =
	"The sections below are what Pi tells every model it runs. For files and commands use your own tools, also where " +
	"Pi names its read, write, edit or bash. Everything else Pi names (boards, documents, widgets, other sessions, " +
	"subagents, plugins, docs, its MCP servers) you reach through the MCP server `pi`. Its `codemode` tool runs " +
	"JavaScript that calls them as `tools.<name>(args)`; `return await api(...)` there shows what they take. Prefer " +
	"them to your own artifacts, subagents and MCP servers: the user sees and shares what Pi's tools make.";

/** Told on top of Antigravity's own instructions when its process starts. */
export function instructions({ sections, tools }: PiSide): string {
	if (tools.length === 0) return INSTRUCTIONS;
	return [INSTRUCTIONS, TOOLS, ...sections.values()].join("\n\n");
}

/** What changed since `before`, as text for the next message; `""` for nothing. */
export function changes(before: PiSide, { sections }: PiSide): string {
	const said = [...sections].flatMap(([name, text]) => (before.sections.get(name) === text ? [] : [text]));
	const gone = [...before.sections.keys()].filter((name) => !sections.has(name));
	if (gone.length > 0) said.push(`No longer applies: ${gone.join(", ")}.`);
	return said.length === 0 ? "" : `<pi_instructions_changed>\n${said.join("\n\n")}\n</pi_instructions_changed>`;
}
