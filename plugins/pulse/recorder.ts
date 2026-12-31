// The recorder: a reading every 30 seconds, one row a minute in a file per UTC day under the Pi's state directory,
// kept 7 days. Its own files, not the Pi's store: every write to the store starts a backup upload.
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bucket, eventsIn, MINUTE, type Reading, type Row, rowOf, type Timeline } from "./timeline.ts";

const DAY = 86_400_000;
export const KEPT_DAYS = 7;
const FILE = /^\d{4}-\d\d-\d\d\.jsonl$/;
const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);

export class Recorder {
	readonly #dir: string;
	#on = true;
	#minute: Reading[] = [];
	#writing: Promise<void> = Promise.resolve();
	#pruned = "";
	constructor(dir: string) {
		this.#dir = dir;
	}
	get on() {
		return this.#on;
	}
	async start() {
		await mkdir(this.#dir, { recursive: true, mode: 0o700 });
		try {
			this.#on = JSON.parse(await readFile(join(this.#dir, "settings.json"), "utf8")).recording !== false;
		} catch {
			this.#on = true;
		}
	}
	async setOn(on: boolean) {
		await writeFile(join(this.#dir, "settings.json"), JSON.stringify({ recording: on }), { mode: 0o600 });
		this.#on = on;
		if (!on) await this.flush();
	}
	/** Takes a reading in; the first of a new minute writes the minute before. */
	add(reading: Reading): Promise<void> {
		if (!this.#on) return this.#writing;
		const first = this.#minute[0];
		const done =
			first && Math.floor(first.time / MINUTE) !== Math.floor(reading.time / MINUTE) ? this.flush() : this.#writing;
		this.#minute.push(reading);
		return done;
	}
	flush(): Promise<void> {
		const row = this.#current();
		this.#minute = [];
		if (row) this.#writing = this.#writing.then(() => this.#write(row)).catch((e) => console.error("pulse:", e));
		return this.#writing;
	}
	async clear() {
		this.#minute = [];
		await this.#writing;
		await Promise.all((await this.#days()).map((file) => rm(join(this.#dir, file), { force: true })));
	}
	/** Every row from `from` to `to`, the running minute included. */
	async rows(from: number, to: number): Promise<Row[]> {
		await this.#writing;
		const files = (await this.#days()).filter((f) => f >= `${dayOf(from)}.jsonl` && f <= `${dayOf(to)}.jsonl`);
		const texts = await Promise.all(files.map((file) => readFile(join(this.#dir, file), "utf8").catch(() => "")));
		const byMinute = new Map<number, Row>();
		for (const line of texts.join("\n").split("\n")) {
			if (!line) continue;
			try {
				const row: Row = JSON.parse(line);
				if (row.t >= from - MINUTE && row.t <= to) byMinute.set(row.t, row);
			} catch {
				// A line cut short by a crash: that minute is missing.
			}
		}
		const current = this.#current();
		if (current && current.t <= to && !byMinute.has(current.t)) byMinute.set(current.t, current);
		return [...byMinute.values()].sort((a, b) => a.t - b.t);
	}
	async timeline(from: number, to: number, most = 240): Promise<Timeline> {
		const rows = await this.rows(from, to);
		const step = Math.max(1, Math.ceil((to - from) / MINUTE / most)) * MINUTE;
		return {
			from,
			to,
			step,
			since: await this.#since(),
			recording: this.#on,
			rows: bucket(rows, step),
			events: eventsIn(rows),
		};
	}
	#current(): Row | undefined {
		const first = this.#minute[0];
		return first && rowOf(Math.floor(first.time / MINUTE) * MINUTE, this.#minute);
	}
	async #days() {
		return (await readdir(this.#dir).catch(() => [])).filter((file) => FILE.test(file)).sort();
	}
	async #since(): Promise<number | null> {
		const first = (await this.#days())[0];
		if (!first) return this.#current()?.t ?? null;
		try {
			return JSON.parse((await readFile(join(this.#dir, first), "utf8")).split("\n", 1)[0] ?? "").t;
		} catch {
			return null;
		}
	}
	async #write(row: Row) {
		const day = dayOf(row.t);
		await appendFile(join(this.#dir, `${day}.jsonl`), `${JSON.stringify(row)}\n`, { mode: 0o600 });
		if (this.#pruned === day) return;
		const oldest = `${dayOf(row.t - KEPT_DAYS * DAY)}.jsonl`;
		for (const file of await this.#days()) if (file < oldest) await rm(join(this.#dir, file), { force: true });
		this.#pruned = day;
	}
}
