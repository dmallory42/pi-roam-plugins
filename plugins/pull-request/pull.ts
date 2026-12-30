// Parses the output of `gh pr view --json`.

import type { Check, Pull, Status } from "./contract.ts";

export const FIELDS =
	"number,title,url,state,isDraft,mergeable,reviewDecision,reviewRequests,latestReviews,statusCheckRollup";

type Json = { readonly [key: string]: unknown };
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;
const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);
const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

type Checks = { readonly failing: Check[]; readonly running: number; readonly passed: number };

/** Counts checks from GitHub Actions (`status`, `conclusion`) and commit statuses (`state`). */
function checksOf(all: readonly Json[]): Checks {
	const nameOf = (check: Json) => textOf(check.name) || textOf(check.context) || "A check";
	const keyOf = (check: Json) => `${textOf(check.workflowName)}\n${nameOf(check)}`;
	const failing: Check[] = [];
	let running = 0;
	let passed = 0;
	for (const check of all) {
		const result = textOf(check.state) || textOf(check.conclusion);
		if (PASSED.has(result)) passed += 1;
		else if (result === "" || result === "PENDING" || result === "EXPECTED") running += 1;
		// Ignore a cancelled check if the same check was started again later.
		else if (
			result === "CANCELLED" &&
			all.some((other) => keyOf(other) === keyOf(check) && textOf(other.startedAt) > textOf(check.startedAt))
		)
			continue;
		else failing.push({ name: nameOf(check), url: webAddress(check.detailsUrl) || webAddress(check.targetUrl) });
	}
	return { failing, running, passed };
}

/** Returns the URL if it's http or https, otherwise an empty string. */
const webAddress = (value: unknown): string => (/^https?:\/\//.test(textOf(value)) ? textOf(value) : "");

/** Picks the most important status to show. */
function statusOf(view: Json, checks: Checks): Status {
	if (view.state === "MERGED") return "merged";
	if (view.state === "CLOSED") return "closed";
	if (checks.failing.length > 0) return "failing";
	if (view.mergeable === "CONFLICTING") return "conflicts";
	// `reviewDecision` is empty when the branch does not require a review.
	const decision = textOf(view.reviewDecision);
	const reviews = listOf(view.latestReviews).map(({ state }) => state);
	if (decision === "CHANGES_REQUESTED" || (decision === "" && reviews.includes("CHANGES_REQUESTED"))) return "changes";
	if (checks.running > 0) return "running";
	if (view.isDraft === true) return "draft";
	if (decision === "REVIEW_REQUIRED") return "review";
	if (decision === "APPROVED") return "approved";
	if (listOf(view.reviewRequests).length > 0) return "review";
	return reviews.includes("APPROVED") ? "approved" : "open";
}

/** Returns undefined if the output is not a PR. */
export function pullOf(json: string): Pull | undefined {
	let view: unknown;
	try {
		view = JSON.parse(json);
	} catch {
		return undefined;
	}
	if (!isObject(view)) return undefined;
	const url = webAddress(view.url);
	const [, repo] = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/\d+$/.exec(url) ?? [];
	if (repo === undefined || typeof view.number !== "number") return undefined;
	const checks = checksOf(listOf(view.statusCheckRollup));
	return { url, repo, number: view.number, title: textOf(view.title), status: statusOf(view, checks), ...checks };
}

export const isOver = ({ status }: Pick<Pull, "status">): boolean => status === "merged" || status === "closed";
