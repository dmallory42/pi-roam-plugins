// macOS: shows notifications through "Pi Nudge" (`notifier/`), and hears which one was clicked through a file it writes.

import { execFile } from "node:child_process";
import { appendFileSync, existsSync, type FSWatcher, watch } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Notifier } from "./desk.ts";

const APP = join(homedir(), "Applications/Pi Nudge.app");
const CLICKED = "clicked";
/** A test's file: what would be shown or removed is written there, and nothing reaches macOS. */
export const TEST_LOG = process.env.NUDGE_TEST_LOG;

function run(command: string, args: readonly string[]): void {
	execFile(command, args, { timeout: 60_000 }, (error) => {
		if (error) console.error(`nudge: ${command} failed: ${error.message.split("\n")[0]}`);
	});
}

export function macNotifier(dir: string): Notifier {
	if (TEST_LOG !== undefined) {
		const log = (line: object) => appendFileSync(TEST_LOG!, `${JSON.stringify(line)}\n`);
		return { post: (nudge) => log({ post: nudge }), remove: (id) => log({ remove: id }) };
	}
	const open = (...args: string[]) => run("/usr/bin/open", ["-g", "-n", APP, "--args", ...args]);
	return {
		post: ({ id, title, body, workspace, seen }) => {
			if (existsSync(APP)) open("post", id, title, body, workspace, join(dir, CLICKED), ...(seen ? ["seen"] : []));
			else if (!seen) {
				// Not built: macOS's own way still tells, but a click opens nothing useful. The texts are arguments, never script.
				const script = [
					"on run argv",
					"display notification (item 2 of argv) with title (item 1 of argv)",
					"end run",
				];
				run("/usr/bin/osascript", [...script.flatMap((line) => ["-e", line]), "--", title, body]);
			}
		},
		remove: (id) => {
			if (existsSync(APP)) open("remove", id);
		},
	};
}

/** Tells `clicked` the workspace of each clicked notification, until closed. */
export async function followClicks(dir: string, clicked: (workspace: string) => void): Promise<FSWatcher> {
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const file = join(dir, CLICKED);
	const read = async () => {
		const workspace = await readFile(file, "utf8").catch(() => undefined);
		if (workspace === undefined) return;
		await rm(file, { force: true });
		clicked(workspace.trim());
	};
	return watch(dir, (_event, name) => {
		if (name === CLICKED) void read();
	});
}
