import assert from "node:assert/strict";
import { it } from "node:test";
import { isClear } from "../command.ts";

it("only accepts /clear by itself", () => {
	for (const said of ["/clear", "/clear ", " /Clear\n"]) assert.equal(isClear([said]), true, said);
	for (const said of ["", "clear", "/clear the cache", "/clear-all", "Type /clear"])
		assert.equal(isClear([said]), false, said);
});
