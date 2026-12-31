import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
async function read(path: string, ...args: string[]) {
	if (process.platform !== "darwin") return "";
	try {
		const { stdout } = await run(path, args, { timeout: 2000, env: { LC_ALL: "C" } });
		return stdout;
	} catch {
		return "";
	}
}

type Counters = { received: number; sent: number };
let previous = new Map<string, Counters>();
let sampledAt = 0;

async function network() {
	const output = await read("/usr/sbin/netstat", "-ibn");
	const now = performance.now();
	const seconds = (now - sampledAt) / 1000;
	const current = new Map<string, Counters>();
	for (const line of output.split("\n")) {
		const fields = line.trim().split(/\s+/);
		const name = fields[0];
		// Count Wi-Fi/Ethernet links once, never their IP aliases, VPNs, bridges or loopback.
		if (!/^en\d+$/.test(name) || !/^<Link#\d+>$/.test(fields[2])) continue;
		// The hardware address column can be empty. Count from Coll at the right.
		const received = Number(fields.at(-5));
		const sent = Number(fields.at(-2));
		if ([received, sent].every((n) => Number.isSafeInteger(n) && n >= 0)) current.set(name, { received, sent });
	}

	let rx: number | null = null;
	let tx: number | null = null;
	const interfaces = [];
	for (const [name, { received, sent }] of current) {
		const last = previous.get(name);
		const down =
			last && seconds > 0 && seconds < 90 && received >= last.received ? (received - last.received) / seconds : null;
		const up = last && seconds > 0 && seconds < 90 && sent >= last.sent ? (sent - last.sent) / seconds : null;
		if (down !== null) rx = (rx ?? 0) + down;
		if (up !== null) tx = (tx ?? 0) + up;
		if (received || sent) interfaces.push({ name, rx: down, tx: up, received, sent });
	}
	previous = current;
	sampledAt = now;
	interfaces.sort((a, b) => b.received + b.sent - (a.received + a.sent));
	return { rx, tx, interfaces };
}

async function battery() {
	const [power, registry] = await Promise.all([
		read("/usr/bin/pmset", "-g", "batt"),
		read("/usr/sbin/ioreg", "-r", "-c", "AppleSmartBattery", "-d", "1", "-w", "0"),
	]);
	const status = power.split("\n").find((line) => line.includes("InternalBattery")) ?? "";
	const charging = status.match(/%\s*;\s*([^;]+)/)?.[1].trim() ?? "";
	const remaining = status.match(/(\d+:\d{2}) remaining/)?.[1] ?? "";
	// Apple silicon can put mAh values in a nested dictionary and report MaxCapacity as 100.
	const value = (key: string) => Number(registry.match(new RegExp(`"${key}"\\s*=\\s*(\\d+)`))?.[1]);
	const cycles = value("CycleCount");
	const design = value("DesignCapacity");
	const full = value("NominalChargeCapacity") || value("AppleRawMaxCapacity") || value("MaxCapacity");
	const health = design > 100 && full > 100 ? Math.min(100, Math.round((100 * full) / design)) : null;
	return { health, cycles: Number.isSafeInteger(cycles) ? cycles : null, remaining, charging };
}

async function listeners() {
	const output = await read("/usr/sbin/lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-F0pcn");
	const ports = new Map<string, { pid: number; port: number; name: string }>();
	let pid = 0;
	let name = "";
	for (const field of output.split(/\0\n?/)) {
		if (field.startsWith("p")) {
			pid = Number(field.slice(1));
			name = "";
		} else if (field.startsWith("c")) {
			name = field.slice(1);
		} else if (field.startsWith("n") && !field.includes("->")) {
			const port = Number(field.match(/:(\d+)$/)?.[1]);
			if (pid > 0 && port > 0 && port <= 65535) ports.set(`${pid}:${port}`, { pid, port, name });
		}
	}
	return [...ports.values()].sort((a, b) => a.port - b.port || a.pid - b.pid);
}

async function slowFields() {
	const [power, ports] = await Promise.all([battery(), listeners()]);
	return { ...power, ports };
}

let cached: ReturnType<typeof slowFields> | undefined;
let expires = 0;
export async function extras() {
	const now = performance.now();
	if (!cached || now >= expires) {
		cached = slowFields();
		expires = now + 20_000;
	}
	const [traffic, slow] = await Promise.all([network(), cached]);
	return { ...traffic, ...slow };
}
