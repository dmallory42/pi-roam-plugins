import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToString } from "react-dom/server";
import { Dashboard, type Source } from "../dashboard.tsx";

const nothing = async (): Promise<never> => {
	throw Error("offline");
};
const source: Source = { snapshot: nothing, timeline: nothing, setRecording: nothing, clearHistory: nothing };
test("no metrics before the first authorized response", () => {
	assert.match(renderToString(<Dashboard source={source} />), /Loading/);
});
