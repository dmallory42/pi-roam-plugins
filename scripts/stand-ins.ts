// Fake versions of gh, claude, codex and agy for the tests and screenshots.
// Set `STAND_IN` to `signed-out` or `hang` to test errors. The fake `gh` returns the contents of `pull.json`.

import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SCRIPT = `
const { existsSync, readFileSync } = require("node:fs");
const name = process.argv[2];
const mode = process.env.STAND_IN;
const say = (value) => console.log(JSON.stringify(value));
const at = (hours) => new Date(Date.now() + hours * 3600000).toISOString();
const quit = (words) => { console.error(words); process.exit(1); };
if (mode === "hang") setInterval(() => {}, 1000);
else if (name === "gh") {
	const file = __dirname + "/pull.json";
	existsSync(file) ? console.log(readFileSync(file, "utf8")) : quit('no pull requests found for branch "main"');
} else if (name === "agy") {
	if (mode === "signed-out") quit("Error: Please sign in first");
	const buckets = (id, day, week) => [
		{ id: id + "-weekly", window: "weekly", remaining_fraction: week, reset_time: at(114) },
		{ id: id + "-5h", window: "5h", remaining_fraction: day, reset_time: at(3.1) }];
	say({ status: "SUCCESS", command: { data: { groups: [
		{ name: "Gemini Models", buckets: buckets("gemini", 0.21, 0.79) },
		{ name: "Claude and GPT models", buckets: buckets("3p", 1, 0.98) }] } } });
} else require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, request_id, request } = JSON.parse(line);
	if (name === "claude") {
		const response = request.subtype === "initialize" ? {} : { subscription_type: "max", rate_limits: {
			five_hour: { utilization: 38, resets_at: at(1.2) }, seven_day: { utilization: 22, resets_at: at(105) },
			model_scoped: [{ display_name: "Fable", utilization: 0, resets_at: at(105) }] } };
		say({ type: "control_response", response: { subtype: "success", request_id, response } });
	} else if (id === 1) { console.log("a line for people"); say({ id, result: {}, error: null }); }
	else if (id === 2) say(mode === "signed-out"
		? { id, error: { message: "codex account authentication required to read rate limits" } }
		: { id, result: { rateLimits: { planType: "plus",
			primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: Date.parse(at(3)) / 1000 },
			secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: Date.parse(at(80)) / 1000 } } } });
});
`;

/** Writes the fake commands to `folder`, which should be first on the PATH. */
export async function standIns(folder: string): Promise<void> {
	await writeFile(join(folder, "stand-in.cjs"), SCRIPT);
	for (const name of ["gh", "claude", "codex", "agy"]) {
		const file = join(folder, name);
		await writeFile(file, `#!/bin/sh\nexec "${process.execPath}" "${folder}/stand-in.cjs" ${name} "$@"\n`);
		await chmod(file, 0o755);
	}
}
