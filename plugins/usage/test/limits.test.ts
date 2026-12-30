// Tests parsing with shortened copies of real CLI output.
import assert from "node:assert/strict";
import { it } from "node:test";
import { claudeLimits, codexLimits, googleLimits, percent, spanText, tightest, toneOf } from "../limits.ts";

const AT = "2027-01-05T05:14:54Z";

it("parses Claude limits and keeps single-model limits off the meter", () => {
	const read = claudeLimits({
		subscription_type: "max",
		rate_limits: {
			five_hour: { utilization: 91.5, resets_at: AT },
			seven_day: { utilization: 4, resets_at: AT },
			model_scoped: [{ display_name: "Fable", utilization: 99, resets_at: AT }],
		},
	});
	assert.equal(read?.plan, "max");
	assert.deepEqual(
		read.limits.map(({ name, left, main }) => [name, left, main]),
		[
			["5-hour", 8.5, true],
			["Weekly", 96, true],
			["Weekly, Fable", 1, false],
		],
	);
	assert.equal(tightest(read.limits, 0)?.name, "5-hour");
	assert.equal(claudeLimits({ rate_limits: null }), undefined, "an API key has no plan");
});

it("parses Codex limits and names them by duration", () => {
	const read = codexLimits({
		rateLimits: {
			planType: "plus",
			primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1_798_664_380 },
			secondary: { usedPercent: 40 },
		},
	});
	assert.deepEqual(read, {
		plan: "plus",
		limits: [
			{ id: "primary", name: "5-hour", left: 88, resetsAt: 1_798_664_380_000, main: true },
			{ id: "secondary", name: "Weekly", left: 60, main: true },
		],
	});
});

it("parses Google limits and only uses Gemini for the meter", () => {
	const buckets = (prefix: string, left: number) => [
		{ id: `${prefix}-weekly`, window: "weekly", remaining_fraction: 0.71, reset_time: AT },
		{ id: `${prefix}-5h`, window: "5h", remaining_fraction: left },
	];
	const groups = [
		{ name: "Gemini Models", buckets: buckets("gemini", 0.8) },
		{ name: "Claude and GPT models", buckets: buckets("3p", 0) },
	];
	const read = googleLimits({ status: "SUCCESS", command: { data: { groups } } });
	assert.deepEqual(
		read?.limits.map(({ name, left }) => [name, left]),
		[
			["5-hour, Gemini", 80],
			["Weekly, Gemini", 71],
			["5-hour, Claude and GPT", 0],
			["Weekly, Claude and GPT", 71],
		],
	);
	assert.equal(tightest(read.limits, 0)?.name, "Weekly, Gemini");
	assert.equal(googleLimits({ status: "ERROR" }), undefined);
});

it("skips limits that have reset and rounds percentages down", () => {
	const limit = (left: number, resetsAt?: number) => ({
		id: "x",
		name: "x",
		left,
		main: true,
		...(resetsAt === undefined ? {} : { resetsAt }),
	});
	assert.equal(tightest([limit(1, 500), limit(60, 2_000)], 1_000)?.left, 60);
	assert.equal(percent(limit(99.6)), 99);
	assert.deepEqual(
		[26, 25.9, 10.9].map((left) => toneOf(limit(left))),
		["neutral", "warning", "negative"],
	);
});

it("formats durations", () => {
	const minute = 60_000;
	assert.deepEqual(
		[0, 5, 60, 185, 1440, 3060].map((n) => spanText(n * minute)),
		["0m", "5m", "1h", "3h 5m", "1d", "2d 3h"],
	);
});
