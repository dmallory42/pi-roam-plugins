// Gets PR details from the `gh` CLI, using the user's existing sign-in.

import { execFile } from "node:child_process";
import { delimiter } from "node:path";
import type { Pull } from "./contract.ts";
import { FIELDS, pullOf } from "./pull.ts";

export type Answer =
	| { readonly kind: "found"; readonly pull: Pull }
	| { readonly kind: "none" }
	/** The request failed, for example because `gh` is missing or offline. */
	| { readonly kind: "unknown"; readonly why: string };

/** Gets the PR at `url`, or the PR for the current branch in `folder`. */
export type Ask = (folder: string, url?: string) => Promise<Answer>;

const TIMEOUT_MS = 20_000;
/** Apps opened from the Dock do not have Homebrew on their PATH. */
const PLACES = ["/opt/homebrew/bin", "/usr/local/bin"];

/** Errors from `gh` that mean there is no PR, not that the request failed. */
const NONE = /no pull requests found|not a git repository|no git remotes|none of the git remotes|not on any branch/i;

export const askGh: Ask = (folder, url) =>
	new Promise((resolve) => {
		execFile(
			"gh",
			["pr", "view", ...(url === undefined ? [] : [url]), "--json", FIELDS],
			{
				cwd: folder,
				timeout: TIMEOUT_MS,
				maxBuffer: 8 * 1024 * 1024,
				env: {
					...process.env,
					PATH: [process.env.PATH ?? "", ...PLACES].join(delimiter),
					GH_PROMPT_DISABLED: "1",
					GH_NO_UPDATE_NOTIFIER: "1",
					GIT_TERMINAL_PROMPT: "0",
					GIT_OPTIONAL_LOCKS: "0",
					NO_COLOR: "1",
					// Don't run a program set in the repository's git config.
					GIT_CONFIG_COUNT: "1",
					GIT_CONFIG_KEY_0: "core.fsmonitor",
					GIT_CONFIG_VALUE_0: "",
				},
			},
			(error, stdout, stderr) => {
				if (error !== null) {
					if (NONE.test(stderr)) return resolve({ kind: "none" });
					return resolve({ kind: "unknown", why: stderr.trim().split("\n")[0] || error.message });
				}
				const pull = pullOf(stdout);
				resolve(
					pull === undefined
						? { kind: "unknown", why: "gh returned an unexpected response" }
						: { kind: "found", pull },
				);
			},
		);
	});
