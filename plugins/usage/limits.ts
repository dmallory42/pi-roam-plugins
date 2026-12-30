// Parses the limits returned by each CLI. The formats can change between releases, so each field is
// checked and unknown ones are skipped.

import type { Limit } from "./contract.ts";

export type Limits = { readonly plan?: string; readonly limits: Limit[] };

type Json = { readonly [key: string]: unknown };
const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const objectOf = (value: unknown): Json => (isObject(value) ? value : {});
const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);
const numberOf = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined;
const timeOf = (value: unknown): number | undefined =>
	typeof value === "string" ? numberOf(Date.parse(value)) : undefined;

const planOf = (value: unknown) => (typeof value === "string" && value !== "" ? { plan: value } : {});

function limit(id: string, name: string, used: number, resetsAt: number | undefined, main = true): Limit {
	return {
		id,
		name,
		// Round to two decimal places to remove floating point errors.
		left: Math.round(Math.min(100, Math.max(0, 100 - used)) * 100) / 100,
		...(resetsAt === undefined || resetsAt <= 0 ? {} : { resetsAt: Math.round(resetsAt) }),
		main,
	};
}

/** Parses Claude Code's `get_usage` response. Returns undefined if the account has no plan limits. */
export function claudeLimits(answer: unknown): Limits | undefined {
	const { rate_limits, subscription_type } = objectOf(answer);
	if (!isObject(rate_limits)) return undefined;
	const limits: Limit[] = [];
	const add = (id: string, name: string, from: unknown, main = true) => {
		const { utilization, resets_at } = objectOf(from);
		const used = numberOf(utilization);
		if (used !== undefined) limits.push(limit(id, name, used, timeOf(resets_at), main));
	};
	add("5h", "5-hour", rate_limits.five_hour);
	add("weekly", "Weekly", rate_limits.seven_day);
	for (const model of listOf(rate_limits.model_scoped)) {
		const name = String(model.display_name ?? "");
		if (name !== "") add(`weekly:${name}`, `Weekly, ${name}`, model, false);
	}
	return { ...planOf(subscription_type), limits };
}

/** Parses Codex's `account/rateLimits/read` response. */
export function codexLimits(answer: unknown): Limits | undefined {
	const { rateLimits, rateLimitsByLimitId } = objectOf(answer);
	const plan = objectOf(rateLimitsByLimitId).codex ?? rateLimits;
	if (!isObject(plan)) return undefined;
	const limits: Limit[] = [];
	for (const id of ["primary", "secondary"]) {
		const { usedPercent, windowDurationMins, resetsAt } = objectOf(plan[id]);
		const used = numberOf(usedPercent);
		if (used === undefined) continue;
		const days = (numberOf(windowDurationMins) ?? (id === "primary" ? 300 : 10_080)) / 1440;
		const seconds = numberOf(resetsAt);
		const name =
			days >= 28 ? "Monthly" : days >= 7 ? "Weekly" : days >= 1 ? "Daily" : `${Math.round(days * 24)}-hour`;
		limits.push(limit(id, name, used, seconds === undefined ? undefined : seconds * 1000));
	}
	return { ...planOf(plan.planType), limits };
}

/** Parses the output of `agy usage --json`. The meter only uses the first group, which is Gemini. */
export function googleLimits(answer: unknown): Limits | undefined {
	const { status, command } = objectOf(answer);
	if (status !== "SUCCESS") return undefined;
	const limits: Limit[] = [];
	for (const [at, group] of listOf(objectOf(objectOf(command).data).groups).entries()) {
		const family = String(group.name ?? "").replace(/\s+models$/i, "");
		const buckets = listOf(group.buckets).sort((a, b) => Number(b.window === "5h") - Number(a.window === "5h"));
		for (const { id, name, window, remaining_fraction, reset_time } of buckets) {
			const left = numberOf(remaining_fraction);
			if (left === undefined) continue;
			const length = window === "5h" ? "5-hour" : window === "weekly" ? "Weekly" : String(name ?? window ?? "Limit");
			limits.push(limit(String(id), `${length}, ${family}`, (1 - left) * 100, timeOf(reset_time), at === 0));
		}
	}
	return { limits };
}

/** Returns the lowest limit to show on the meter. Skips limits that have reset since they were read. */
export function tightest(limits: readonly Limit[], now: number): Limit | undefined {
	return limits
		.filter(({ main, resetsAt }) => main && (resetsAt === undefined || resetsAt > now))
		.reduce<Limit | undefined>(
			(least, each) => (least === undefined || each.left < least.left ? each : least),
			undefined,
		);
}

/** Rounds down, so a limit only shows 100% when it is unused. */
export const percent = ({ left }: Limit): number => Math.floor(left);

/** Warning at 25% left, negative at 10%. */
export const toneOf = (limit: Limit): "neutral" | "warning" | "negative" =>
	percent(limit) <= 10 ? "negative" : percent(limit) <= 25 ? "warning" : "neutral";

/** Formats a duration, for example "2d 3h" or "5m". */
export function spanText(ms: number): string {
	const all = Math.max(0, Math.ceil(ms / 60_000));
	const [days, hours, minutes] = [Math.floor(all / 1440), Math.floor((all % 1440) / 60), all % 60];
	const parts =
		days > 0 ? [`${days}d`, hours && `${hours}h`] : [hours && `${hours}h`, (minutes || !hours) && `${minutes}m`];
	return parts.filter(Boolean).join(" ");
}
