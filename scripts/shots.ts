// Runs the plugins in a temporary Pi, checks that a PR shows up, clears a chat and saves screenshots.
// Usage: `CHROMIUM_BIN=<path to Chrome> npm run shots -- [folder]`
// Set `BESIDE` to the folder of another plugin, such as a theme, to load it too.

import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	ids,
	openPage,
	owner,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { standIns } from "./stand-ins.ts";

const plugins = resolve(import.meta.dirname, "../plugins");
const folder = resolve(process.argv[2] ?? "shots");
await mkdir(folder, { recursive: true });
const temporary = await mkdtemp(join(tmpdir(), "pi-roam-plugins-"));
await standIns(temporary);
process.env.PATH = `${temporary}:${process.env.PATH}`;

const loaded: string[] = [];
const beside = process.env.BESIDE === undefined ? [] : [resolve(process.env.BESIDE)];
for (const from of [...["clear", "pull-request", "usage"].map((name) => join(plugins, name)), ...beside]) {
	const to = join(temporary, basename(from));
	await cp(from, to, { recursive: true, filter: (path) => !/\/(node_modules|test|\.git)$/.test(path) });
	loaded.push(to);
}

const run = (name: string, conclusion: string) => ({
	name,
	workflowName: "CI",
	conclusion,
	startedAt: "2026-12-30T10:00:00Z",
	detailsUrl: "https://ci.example/run",
});
const github = (over: object) =>
	writeFile(
		join(temporary, "pull.json"),
		JSON.stringify({
			number: 12,
			title: "Rebuild the settings screen's cards",
			url: "https://github.com/acme/notes/pull/12",
			state: "OPEN",
			isDraft: false,
			mergeable: "MERGEABLE",
			reviewDecision: "REVIEW_REQUIRED",
			statusCheckRollup: [run("Unit tests", "SUCCESS"), run("Lint", "SUCCESS")],
			...over,
		}),
	);

const page = await openPage(
	{
		plugins: [...loaded, TEST_MODEL_PROVIDER],
		as: owner,
		viewport: DESKTOP,
		colorScheme: "dark",
		allowWarnings: "pictures only",
		idleMs: 60_000,
	},
	context,
);
const { browser, server } = page;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const shot = async (name: string) => {
	await wait(500);
	await browser.screenshot(join(folder, `${name}.png`));
};
const shows = async (selector: string) => {
	for (let tries = 0; tries < 80; tries++) {
		if (await browser.evaluate(`document.querySelector(${JSON.stringify(selector)}) !== null`)) return;
		await wait(250);
	}
	await shot("failed");
	console.log("page:", browser.errors, "server:", server.errors, server.pageErrors);
	assert.fail(`never shown: ${selector}`);
};

const say = async (session: SessionId, words: string) =>
	(await server.client(page.as, context)).root(async (ctx) => {
		const { list } = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
		const { rows } = await until(list, (now) => now.rows.length > 0, within("the agent", ctx));
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, rows[0]!)! });
		const conversation = (await until(agent.main!, (key) => key !== null, within("its main", ctx)))!;
		const feed = await ctx.get(AgentConversation, { session, conversation });
		await withTicks(feed, "send")!.submit({ parts: [words], whenBusy: "steer", requestId: uuidv7() }, ctx);
	}, context);

try {
	const things = await server.host.get(Things, {}, context);
	const by = { kind: "person", person: page.as.person } as const;
	const pi = await things.pi({}, context);
	const script = ["The cards are rebuilt and the pull request is open.", "Fixed.", "Merged."];
	const provider = await testModelProvider(server, { workspace: pi, by: page.as, script }, context);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const project = await makeWorkspace(
		things,
		Project,
		{ workspace: pi, name: "Notes", input: { folder: ids.folder(server.home) }, by },
		context,
	);
	const chat = async (name: string) => {
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace: project.workspace, name, input: { model }, by },
			context,
		);
		return sessionOf(made.workspace);
	};
	const cards = await chat("Settings cards");
	const other = await chat("Release notes");

	// The PR should be found without the chat being open.
	await page.open("/");
	await shows("[data-usage-meter=google][data-tone=warning]");
	await github({});
	await say(cards, "Rebuild the cards");
	await page.open(`/at/w/${other}?app=pi.coding.app`);
	await shows(`[data-coding-row="${cards}"] + * [data-pull-rail="12"][data-status=review]`);
	assert.ok(await browser.evaluate(`document.querySelectorAll("[data-pull-rail]").length === 1`), "only its own chat");
	await page.open(`/at/w/${cards}?app=pi.coding.app`);
	await shows("[data-pull-chip][data-status=review]");
	await shot("review-dark");

	await github({ statusCheckRollup: [run("Unit tests", "FAILURE"), run("Lint", "SUCCESS"), run("End to end", "")] });
	await say(cards, "Now the tests");
	await shows("[data-pull-chip][data-status=failing]");
	await browser.click("[data-pull-chip]");
	await shows("[data-pull-popup][data-open]");
	await shot("failing-dark");
	await browser.colorScheme("light");
	await shot("failing-light");
	await browser.escape();
	await browser.click("[data-usage-button]");
	await shows("[data-usage-popup][data-open]");
	await shot("usage-light");
	await browser.colorScheme("dark");
	await shot("usage-dark");
	await browser.escape();

	await github({ state: "MERGED" });
	await say(cards, "Merge it");
	await shows("[data-pull-rail][data-status=merged]");
	await shot("merged-dark");

	const field = "document.activeElement?.closest('[data-message]')";
	await browser.type("[data-message]", "/cl");
	await browser.wait(`document.body.innerText.includes("Empty this chat and start again")`);
	await shot("clear-list-dark");
	await browser.type("[data-message]", "ear");
	await browser.escape();
	await browser.enter();
	await browser.wait(`!document.querySelector("[data-transcript]")?.innerText.includes("Merge it")`);
	await wait(1_000);
	await shot("cleared-dark");
	assert.equal(await browser.evaluate(`${field}?.innerText.trim()`), "", "ready to type");
	await say(cards, "Hello again");
	await browser.wait(`document.querySelector("[data-transcript]")?.innerText.includes("Hello again")`);
	await shot("after-clear-dark");
	await page.open(`/at/w/${cards}?app=pi.coding.app`);
	await browser.wait(`document.querySelector("[data-transcript]")?.innerText.includes("Hello again")`);
	assert.ok(!(await browser.evaluate(`document.body.innerText.includes("Merge it")`)), "still clear after a reload");
	console.log("page:", browser.errors, "server:", server.errors, server.pageErrors);
} finally {
	await page.close(context);
	await rm(temporary, { recursive: true, force: true });
}
