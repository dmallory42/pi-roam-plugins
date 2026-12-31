import assert from "node:assert/strict";
import { test } from "node:test";
import { append, type Point } from "../history.ts";

const start = 1_800_000_000_000;
const item = (seconds: number) => ({ time: start + seconds * 1000, cpu: 95 }) as Point;
test("keeps recent readings whole, older ones a minute apart, and an hour at most", () => {
	const kept = append([-3700, -700, -699, -6, -4, 0].map(item), item(0));
	assert.deepEqual(
		kept.map((p) => p.time),
		[-699, -6, -4, 0].map((s) => item(s).time),
	);
});
