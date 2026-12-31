import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";

export const CLEAR = "clear";

/** Whether a message is only `/clear`. Anything after it makes it a normal message. */
export const isClear = (parts: readonly SendPart[]): boolean =>
	parts.every((part) => typeof part === "string") && /^\s*\/clear\s*$/i.test(parts.join(""));
