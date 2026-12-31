import assert from "node:assert/strict";
import { it } from "node:test";
import { type Chat, ChatWatch, questionIn, short } from "../rules.ts";

it("finds the question an answer ends on", () => {
	assert.equal(questionIn("Done.\n\nShall I **push** it?"), "Shall I push it?");
	assert.equal(questionIn("Which one?\n\n1. This\n2. That"), "Which one?");
	assert.equal(questionIn("Which one?\n- This\n- That"), "Which one? - This - That");
	assert.equal(questionIn("Want me to go on? I can start now."), "Want me to go on? I can start now.");
});

it("leaves an answer alone that only mentions a question", () => {
	assert.equal(questionIn("Why did it fail? A typo.\n\nIt's fixed and the tests pass."), undefined);
	assert.equal(questionIn("Open http://localhost:80/?a=1 to see it."), undefined);
	assert.equal(questionIn("Use `a ? b : c` here."), undefined);
	assert.equal(questionIn("Run this:\n\n```\nwhat?\n```"), undefined);
	assert.equal(questionIn(""), undefined);
});

it("cuts a long text", () => assert.equal(short("a ".repeat(300)).length <= 220, true));

const chat = (more: Partial<Chat>): Chat => ({
	id: "a",
	name: "A",
	attention: "none",
	touchedAt: 10,
	answeredAt: 10,
	readAt: 0,
	...more,
});

it("tells only what happens after the start, once each", () => {
	const watch = new ChatWatch(100);
	const none = { answered: [], failed: [], working: [] };
	assert.deepEqual(watch.feed([chat({}), chat({ id: "b", attention: "failed" })]), none, "all from before");
	assert.equal(watch.feed([chat({ attention: "working", answeredAt: 200 })]).answered.length, 0, "still at work");
	assert.equal(watch.feed([chat({ answeredAt: 200 })]).answered.length, 1);
	assert.deepEqual(watch.feed([chat({ answeredAt: 200 })]), none);
	assert.equal(watch.feed([chat({ attention: "failed", answeredAt: 200 })]).failed.length, 1);
	assert.equal(watch.feed([chat({ attention: "failed", answeredAt: 200 })]).failed.length, 0);
	assert.equal(watch.feed([chat({ id: "new", touchedAt: 300, answeredAt: 300 })]).answered.length, 1);
});
