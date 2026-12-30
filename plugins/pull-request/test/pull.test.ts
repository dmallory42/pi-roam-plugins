// Tests parsing of the `gh pr view` output.
import assert from "node:assert/strict";
import { it } from "node:test";
import { pullOf } from "../pull.ts";

const view = (over: object) =>
	pullOf(
		JSON.stringify({
			number: 7,
			title: "Add notes",
			url: "https://github.com/acme/notes/pull/7",
			state: "OPEN",
			isDraft: false,
			mergeable: "MERGEABLE",
			reviewDecision: "",
			...over,
		}),
	);
const run = (name: string, conclusion: string, startedAt = "2026-12-30T10:00:00Z") => ({
	name,
	workflowName: "CI",
	conclusion,
	startedAt,
	detailsUrl: `https://ci.example/${name}`,
});

it("counts both types of check and links to failing ones", () => {
	const pull = view({
		statusCheckRollup: [
			run("lint", "FAILURE"),
			run("unit", ""),
			run("docs", "SKIPPED"),
			{ context: "deploy", state: "ERROR", targetUrl: "javascript:alert(1)" },
			{ context: "preview", state: "PENDING" },
		],
	});
	assert.deepEqual(pull, {
		url: "https://github.com/acme/notes/pull/7",
		repo: "acme/notes",
		number: 7,
		title: "Add notes",
		status: "failing",
		failing: [
			{ name: "lint", url: "https://ci.example/lint" },
			{ name: "deploy", url: "" },
		],
		running: 2,
		passed: 1,
	});
});

it("ignores a cancelled check only if it was run again", () => {
	const replaced = [run("unit", "CANCELLED"), run("unit", "SUCCESS", "2026-12-30T11:00:00Z")];
	assert.equal(view({ statusCheckRollup: replaced })?.status, "open");
	assert.equal(view({ statusCheckRollup: [run("unit", "CANCELLED")] })?.status, "failing");
});

it("picks the most important status", () => {
	const review = { reviewDecision: "REVIEW_REQUIRED" };
	assert.equal(view({ ...review, state: "MERGED", statusCheckRollup: [run("lint", "FAILURE")] })?.status, "merged");
	assert.equal(view({ ...review, mergeable: "CONFLICTING" })?.status, "conflicts");
	assert.equal(view({ ...review, statusCheckRollup: [run("unit", "")] })?.status, "running");
	assert.equal(view({ ...review, isDraft: true })?.status, "draft");
	assert.equal(view(review)?.status, "review");
	assert.equal(view({ latestReviews: [{ state: "CHANGES_REQUESTED" }], isDraft: true })?.status, "changes");
	assert.equal(view({ latestReviews: [{ state: "APPROVED" }] })?.status, "approved");
});

it("returns undefined if the output isn't a PR", () => {
	assert.equal(pullOf("not json"), undefined);
	assert.equal(view({ url: "https://github.com/acme/notes/issues/7" }), undefined);
});
