// Status labels and the PR icon.

import type { Pull, Status } from "./contract.ts";

export const STATUS: Readonly<Record<Status, string>> = {
	merged: "Merged",
	closed: "Closed",
	failing: "Checks failing",
	conflicts: "Conflicts",
	changes: "Changes requested",
	running: "Checks running",
	draft: "Draft",
	review: "Needs review",
	approved: "Approved",
	open: "Open",
};

export const nameOf = ({ number, status }: Pull): string => `Pull request #${number}: ${STATUS[status]}`;

/** Shows a merge icon for merged PRs. */
export function PullIcon({ status }: { readonly status: Status }) {
	return (
		<svg
			aria-hidden="true"
			fill="none"
			stroke="currentColor"
			strokeLinecap="round"
			strokeLinejoin="round"
			strokeWidth="1.5"
			viewBox="0 0 16 16"
		>
			<circle cx="4" cy="3.5" r="1.75" />
			<circle cx="4" cy="12.5" r="1.75" />
			{status === "merged" ? (
				<>
					<circle cx="12" cy="9" r="1.75" />
					<path d="M4 5.25v5.5M4 5.25c0 2.5 2 3.75 6.25 3.75" />
				</>
			) : (
				<>
					<circle cx="12" cy="12.5" r="1.75" />
					<path d="M4 5.25v5.5M12 10.75V6a2.5 2.5 0 0 0-2.5-2.5h-2M9.25 1.75 7.5 3.5l1.75 1.75" />
				</>
			)}
		</svg>
	);
}
