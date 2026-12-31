import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import { extras } from "./extras.ts";

const run = promisify(execFile);
const sysctl = "/usr/sbin/sysctl",
	ioreg = "/usr/sbin/ioreg";
async function cmd(path: string, ...args: string[]) {
	try {
		return (await run(path, args, { timeout: 2500, maxBuffer: 4 * 1024 * 1024, env: { LC_ALL: "C" } })).stdout.trim();
	} catch {
		return "";
	}
}

// Only label cores with explicit logical IDs and independently matching perf-level counts.
async function coreGroups(count: number): Promise<string[]> {
	const [tree, levels] = await Promise.all([
		cmd(ioreg, "-p", "IODeviceTree", "-r", "-n", "cpus", "-d", "2", "-l"),
		cmd(
			sysctl,
			"-i",
			"hw.perflevel0.name",
			"hw.perflevel0.logicalcpu",
			"hw.perflevel1.name",
			"hw.perflevel1.logicalcpu",
			"hw.perflevel2.name",
			"hw.perflevel2.logicalcpu",
		),
	]);
	const groups = Array<string>(count).fill("");
	for (const node of tree.split("+-o ")) {
		const id = Number(node.match(/"logical-cpu-id" = (\d+)/)?.[1]);
		const type = node.match(/"cluster-type" = <"([EMP])">/)?.[1];
		if (type && id >= 0 && id < count) groups[id] = type;
	}
	if (groups.some((g) => !g)) return [];
	const names = new Map<string, string>();
	for (const type of new Set(groups)) {
		const n = groups.filter((g) => g === type).length;
		const matches = [
			...levels.matchAll(/hw\.perflevel(\d+)\.name: (\w+)\s+hw\.perflevel\1\.logicalcpu: (\d+)/g),
		].filter((m) => Number(m[3]) === n);
		const name = matches[0]?.[2];
		if (matches.length !== 1 || !name || [...names.values()].includes(name)) return [];
		names.set(type, name);
	}
	return groups.map((g) => names.get(g) ?? "");
}
async function machine() {
	const cpus = os.cpus();
	const [model, version, groups] = await Promise.all([
		cmd(sysctl, "-n", "hw.model"),
		cmd("/usr/bin/sw_vers", "-productVersion"),
		coreGroups(cpus.length),
	]);
	return { model, version, groups, chip: cpus[0]?.model, ram: os.totalmem() / 2 ** 30 };
}
let info: Awaited<ReturnType<typeof machine>> | undefined;

// Darwin ps has no thread-count column. Its -M listing is expensive, so refresh it infrequently.
let refreshed = 0,
	thermal = "Unavailable";
const threadCounts = new Map<number, number>();
async function slowReadings() {
	if (Date.now() - refreshed < 10000) return;
	const [threads, therm] = await Promise.all([
		cmd("/bin/ps", "-axMc", "-o", "pid="),
		cmd("/usr/bin/pmset", "-g", "therm"),
	]);
	threadCounts.clear();
	for (const m of threads.matchAll(/\s(\d+) *$/gm)) {
		const pid = Number(m[1]);
		threadCounts.set(pid, (threadCounts.get(pid) ?? 0) + 1);
	}
	thermal = therm.match(/Thermal_Warning_Level\s*=\s*\d+/)?.[0] ?? "Unavailable";
	refreshed = Date.now();
}
function processList(ps: string) {
	return ps.split("\n").flatMap((line) => {
		const m = line.match(/^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/);
		if (!m?.[5]) return [];
		const pid = Number(m[1]);
		// ps puts an exiting process's name in parentheses and a dash before a login shell's.
		const file =
			m[5]
				.split("/")
				.pop()
				?.replace(/^\((.*)\)$/, "$1")
				.replace(/^-/, "") || "?";
		const own = !m[5].includes("/Pi/runtime/")
			? undefined
			: file.startsWith("pi-env")
				? "Pi terminals"
				: file === "node"
					? "Pi server"
					: undefined;
		const name = own ?? file;
		const app = own ? "Pi Roam" : (m[5].match(/(?:^|\/)([^/]+)\.app\//i)?.[1] ?? name);
		// macOS's own background work, by where it lives; not its apps, nor the web pages WebKit runs for one.
		const system =
			/^\/(?:System\/(?!Applications\/)|(?:usr\/)?(?:libexec|sbin)\/)/.test(m[5]) &&
			!file.startsWith("com.apple.WebKit.");
		return [
			{
				name,
				app,
				system,
				pid,
				ppid: Number(m[2]),
				threads: threadCounts.get(pid) ?? null,
				cpu: Number(m[3]),
				mem: Number(m[4]) / 1024,
			},
		];
	});
}

let diskLast: { time: number; read: number; write: number; ids: string } | undefined;
function diskRates(text: string) {
	const ids = [...text.matchAll(/, id (0x[\da-f]+),/gi)]
		.map((m) => m[1])
		.sort()
		.join(",");
	const stats = [...text.matchAll(/"Statistics" = (.*)/g)].map((m) => m[1] ?? "");
	const read = stats.reduce((s, v) => s + Number(v.match(/"Bytes \(Read\)"=(\d+)/)?.[1]), 0);
	const write = stats.reduce((s, v) => s + Number(v.match(/"Bytes \(Write\)"=(\d+)/)?.[1]), 0);
	const time = performance.now(),
		prev = diskLast;
	diskLast = ids && stats.length && Number.isFinite(read + write) ? { time, read, write, ids } : undefined;
	if (
		!prev ||
		!diskLast ||
		prev.ids !== ids ||
		time <= prev.time ||
		time - prev.time > 90000 ||
		read < prev.read ||
		write < prev.write
	)
		return { diskRead: null, diskWrite: null };
	const seconds = (time - prev.time) / 1000;
	return { diskRead: (read - prev.read) / seconds, diskWrite: (write - prev.write) / seconds };
}
function storage(df: string) {
	const volumes = df.split("\n").flatMap((line) => {
		const m = line.match(/^\/dev\/disk\S+\s+(\d+)\s+\d+\s+(\d+)\s+\d+%\s+(.+)$/);
		const mount = m?.[3];
		if (!m || !mount || !(Number(m[1]) > 0)) return [];
		const name =
			mount === "/System/Volumes/Data"
				? "Data"
				: mount.startsWith("/Volumes/")
					? mount.slice(9)
					: mount === "/"
						? "/"
						: "";
		return name ? [{ name, size: (Number(m[1]) * 1024) / 1e9, free: (Number(m[2]) * 1024) / 1e9 }] : [];
	});
	const primary = volumes.find((v) => v.name === "Data") ?? volumes.find((v) => v.name === "/");
	if (!primary) throw Error("Unavailable storage reading");
	return {
		size: primary.size,
		free: primary.free,
		volumes: volumes.filter((v) => v === primary || v.name !== "/"),
	};
}
function memoryStats(vm: string, sys: string) {
	const page = Number(vm.match(/page size of (\d+)/)?.[1]);
	const mem = (key: string) => (Number(vm.match(new RegExp(`${key}:\\s+(\\d+)`))?.[1]) * page) / 2 ** 30;
	const memory = [mem("Anonymous pages"), mem("Pages wired down"), mem("Pages occupied by compressor")];
	if (!memory.every(Number.isFinite)) throw Error("Unavailable memory reading");
	const cached = mem("File-backed pages") + mem("Pages purgeable");
	const level = Number(sys.match(/memorystatus_vm_pressure_level:\s*(\d+)/)?.[1]);
	const pressure = level === 1 ? "Normal" : level === 2 ? "Warning" : level === 4 ? "Critical" : "Unavailable";
	const used = sys.match(/used\s*=\s*([\d.]+)([KMGT])/);
	const swap = Number(used?.[1]) * 1024 ** ("KMGT".indexOf(used?.[2] ?? "") - 2);
	return {
		memory,
		pressure,
		cached: Number.isFinite(cached) ? cached : null,
		swap: Number.isFinite(swap) ? swap : null,
	};
}
function ticks() {
	return os.cpus().map(({ times: t }) => ({
		user: t.user + t.nice,
		system: t.sys + t.irq,
		total: t.idle + t.sys + t.user + t.irq + t.nice,
	}));
}
let last = ticks(),
	previous = 0;
const history: number[] = [];
async function sample() {
	const [machineInfo, vm, df, power, ps, sys, gpuInfo, disk, extra] = await Promise.all([
		info ?? machine(),
		cmd("/usr/bin/vm_stat"),
		cmd("/bin/df", "-klP"),
		cmd("/usr/bin/pmset", "-g", "batt"),
		cmd("/bin/ps", "-axo", "pid=,ppid=,pcpu=,rss=,comm="),
		cmd(sysctl, "-i", "kern.memorystatus_vm_pressure_level", "vm.swapusage"),
		cmd(ioreg, "-r", "-l", "-d", "1", "-c", "IOAccelerator"),
		cmd(ioreg, "-r", "-l", "-d", "1", "-c", "IOBlockStorageDriver").then(diskRates),
		extras(),
		slowReadings(),
	]);
	info = machineInfo;
	const memory = memoryStats(vm, sys),
		volumes = storage(df),
		processes = processList(ps);
	const gpu = Number(gpuInfo.match(/"Device Utilization %"=([\d.]+)/)?.[1]);
	const time = Date.now();
	if (time - previous > 10000) history.length = 0;
	const now = ticks();
	let user = 0,
		system = 0;
	const cores = now.map((t, i) => {
		const l = last[i];
		if (!l || t.total <= l.total) return 0;
		const u = (100 * (t.user - l.user)) / (t.total - l.total),
			s = (100 * (t.system - l.system)) / (t.total - l.total);
		user += u;
		system += s;
		return Math.min(100, u + s);
	});
	last = now;
	previous = time;
	const count = cores.length || 1;
	const cpu = cores.reduce((a, b) => a + b, 0) / count;
	history.push(cpu);
	if (history.length > 60) history.shift();
	return {
		...info,
		...extra,
		...memory,
		...volumes,
		...disk,
		time,
		cores,
		cpu,
		user: user / count,
		system: system / count,
		load: os.loadavg(),
		thermal,
		gpu: gpu >= 0 && gpu <= 100 ? gpu : null,
		history: [...history],
		processes,
		battery: power.match(/\d+%/)?.[0] ?? "",
		source: power.split("'")[1],
		up: os.uptime(),
	};
}
export type Stats = Awaited<ReturnType<typeof sample>>;
let pending: Promise<Stats> | undefined;
let busy = false;
/** A reading of the Mac now; callers within 1.4 seconds share one. */
export function readSample(): Promise<Stats> {
	if (!pending || (Date.now() - previous > 1400 && !busy)) {
		busy = true;
		pending = sample().finally(() => {
			busy = false;
		});
	}
	return pending;
}
export async function readStats() {
	return JSON.stringify(await readSample());
}
