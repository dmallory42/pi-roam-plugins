// Tests which PR each chat shows and when it is refreshed.
import assert from "node:assert/strict";
import { beforeEach, it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { Pull, Status } from "../contract.ts";
import type { Answer } from "../gh.ts";
import { type Kept, Tracker } from "../tracker.ts";

const [one, two] = [ids.session("one"), ids.session("two")];
const pull = (number: number, status: Status = "review", running = 0): Pull => ({
	url: `https://github.com/acme/notes/pull/${number}`,
	repo: "acme/notes",
	number,
	title: `Change ${number}`,
	status,
	failing: [],
	running,
	passed: 0,
});

let now = 0;
let branch: Answer;
let github: Map<string, Pull>;
let asked: string[];
let chats: readonly Kept[];
let tracker: Tracker;
beforeEach(() => {
	now = 1_000_000;
	branch = { kind: "none" };
	github = new Map();
	asked = [];
	chats = [];
	tracker = new Tracker(
		async (folder, url) => {
			asked.push(url ?? folder);
			if (url === undefined) return branch;
			const found = github.get(url);
			return found === undefined ? { kind: "unknown", why: "offline" } : { kind: "found", pull: found };
		},
		(kept) => {
			chats = kept;
		},
		() => now,
	);
});
const open = (what: Pull) => {
	branch = { kind: "found", pull: what };
	github.set(what.url, what);
};
const has = () => chats.map(({ session, own, pull }) => [session, own, pull.number, pull.status]);

it("links a chat to its branch's PR after a turn, and keeps it after merging", async () => {
	open(pull(7));
	await tracker.worked(one, "/notes");
	assert.deepEqual(has(), [[one, true, 7, "review"]]);
	github.set(pull(7).url, pull(7, "merged"));
	branch = { kind: "none" };
	await tracker.worked(one, "/notes");
	assert.deepEqual(has(), [[one, true, 7, "merged"]]);
});

it("ignores a merged PR from an old branch with the same name", async () => {
	branch = { kind: "found", pull: pull(3, "merged") };
	await tracker.worked(one, "/notes");
	assert.deepEqual(has(), []);
});

it("keeps a chat's PR when another chat switches the branch", async () => {
	open(pull(7));
	await tracker.worked(one, "/notes");
	open(pull(8));
	await tracker.worked(two, "/notes");
	now += 600_000;
	await tracker.look(one, "/notes");
	assert.deepEqual(has(), [
		[one, true, 7, "review"],
		[two, true, 8, "review"],
	]);
});

it("shows the current branch's PR in an open chat without linking it", async () => {
	open(pull(7));
	await tracker.look(one, "/notes");
	assert.deepEqual(has(), [[one, false, 7, "review"]]);
	branch = { kind: "none" };
	now += 60_000;
	await tracker.look(one, "/notes");
	assert.deepEqual(has(), []);
});

it("refreshes every minute, more often while checks run, and stops after merging", async () => {
	open(pull(7, "running", 2));
	await tracker.worked(one, "/notes");
	now += 19_000;
	await tracker.look(one, "/notes");
	assert.equal(asked.length, 1);
	github.set(pull(7).url, pull(7));
	now += 1_000;
	await tracker.look(one, "/notes");
	assert.equal(asked.length, 2);
	now += 59_000;
	await tracker.look(one, "/notes");
	assert.equal(asked.length, 2);
	github.set(pull(7).url, pull(7, "merged"));
	now += 1_000;
	await tracker.look(one, "/notes");
	assert.deepEqual(has(), [[one, true, 7, "merged"]]);
	now += 3_600_000;
	await tracker.look(one, "/notes");
	await tracker.follow();
	assert.equal(asked.length, 3);
});

it("keeps the last status if GitHub is unavailable, and waits before retrying", async () => {
	open(pull(7));
	await tracker.worked(one, "/notes");
	github.clear();
	now += 60_000;
	await tracker.look(one, "/notes");
	assert.deepEqual(has(), [[one, true, 7, "review"]]);
	now += 60_000;
	await tracker.look(one, "/notes");
	assert.equal(asked.length, 2);
});

it("refreshes sidebar PRs after a restart", async () => {
	open(pull(7));
	await tracker.worked(one, "/notes");
	const before = chats;
	await tracker.look(two, "/notes");
	tracker = new Tracker(
		async () => ({ kind: "found", pull: pull(7, "approved") }),
		(kept) => {
			chats = kept;
		},
	);
	tracker.restore(before);
	await tracker.follow();
	assert.deepEqual(has(), [[one, true, 7, "approved"]]);
});
