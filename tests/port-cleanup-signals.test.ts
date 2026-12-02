/**
 * SIGTERM must always end the process and unadvertise its port, whether or not
 * main() installed its own handlers; and the test run must fail on leftover
 * helper processes.
 */
import { existsSync, mkdtempSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerPortCleanup } from "../src/core/port-discovery";
import { rawStdioSession } from "./helpers/raw-stdio";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { findLeaked, listLeaked } = require("./setup/leaked-processes.cjs");

jest.setTimeout(60_000);

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const s = createServer();
		s.once("error", reject);
		s.listen(0, "127.0.0.1", () => {
			const { port } = s.address() as AddressInfo;
			s.close(() => resolve(port));
		});
	});
}

const portFile = (dir: string, port: number) => join(dir, `figma-console-mcp-${port}.json`);

async function waitFor(cond: () => boolean, ms: number): Promise<boolean> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (cond()) return true;
		await new Promise((r) => setTimeout(r, 50));
	}
	return cond();
}

describe("port cleanup on signals", () => {
	it("a server started without main() exits on SIGTERM and unadvertises its port", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fcm-sig-"));
		const port = await freePort();
		const s = rawStdioSession(join(__dirname, "helpers", "start-only.ts"), {
			FIGMA_WS_PORT: String(port),
			TMPDIR: dir,
			LOG_LEVEL: "silent",
		});
		try {
			expect(await waitFor(() => existsSync(portFile(dir, port)), 10_000)).toBe(true);
		} finally {
			const r = await s.kill();
			expect(r.forced).toBe(false);
		}
		expect(existsSync(portFile(dir, port))).toBe(false);
	});

	it("two ports registered in one process are both unadvertised on SIGTERM", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fcm-sig-"));
		const a = await freePort();
		const b = await freePort();
		const s = rawStdioSession(join(__dirname, "helpers", "port-cleanup-two.ts"), {
			PORT_A: String(a),
			PORT_B: String(b),
			TMPDIR: dir,
			LOG_LEVEL: "silent",
		});
		let forced = true;
		try {
			await s.reply(0);
			expect(existsSync(portFile(dir, a))).toBe(true);
			expect(existsSync(portFile(dir, b))).toBe(true);
		} finally {
			forced = (await s.kill()).forced;
		}
		expect(forced).toBe(false);
		expect(existsSync(portFile(dir, a))).toBe(false);
		expect(existsSync(portFile(dir, b))).toBe(false);
	});

	it("unregistering removes the shared signal listeners", () => {
		const count = () => [process.listenerCount("SIGTERM"), process.listenerCount("SIGINT"), process.listenerCount("exit")];
		const base = count();
		const u1 = registerPortCleanup(59001);
		const u2 = registerPortCleanup(59002);
		const during = count();
		expect(during[0]).toBe(base[0] + 1);
		expect(during[1]).toBe(base[1] + 1);
		u1();
		u2();
		u2();
		expect(count()).toEqual(base);
	});
});

describe("LocalFigmaConsoleMCP start/shutdown", () => {
	it("repeated start/shutdown in one process leaves no signal or exit listeners behind", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fcm-sig-"));
		const port = await freePort();
		const s = rawStdioSession(join(__dirname, "helpers", "start-shutdown-twice.ts"), {
			FIGMA_WS_PORT: String(port),
			TMPDIR: dir,
			LOG_LEVEL: "silent",
		});
		let reply: { cycles: { before: number[]; during: number[]; after: number[]; portFileAfter: boolean }[] };
		try {
			reply = await s.reply(0);
		} finally {
			await s.kill();
		}
		expect(reply.cycles).toHaveLength(2);
		for (const c of reply.cycles) {
			expect(c.during[0]).toBeGreaterThan(c.before[0]);
			expect(c.after).toEqual(c.before);
			expect(c.portFileAfter).toBe(false);
		}
	});
});

describe("leaked process matcher", () => {
	it("matches only this run's marked processes", () => {
		const run = "/tmp/fcm-jest-abc";
		const ps = [
			"  PID COMMAND",
			` 101 node --import tsx x.ts --fcm-test-run=fcm-jest-abc`,
			` 102 node --import tsx x.ts --fcm-test-run=fcm-jest-abc2`,
			` 103 node --import tsx x.ts --fcm-test-run=other`,
			` 104 node -e setInterval -- --fcm-test-run=fcm-jest-abc`,
			` ${process.pid} jest --fcm-test-run=fcm-jest-abc`,
			" 105 node unrelated.js",
		].join("\n");
		expect(findLeaked(ps, run).map((p: { pid: number }) => p.pid)).toEqual([101, 104]);
	});

	it("findLeaked uses the run directory's basename", () => {
		const run = "/tmp/my dir/figma-console-mcp/fcm-jest-abc123";
		const ps = [" 101 node x --fcm-test-run=fcm-jest-abc123", " 102 node x --fcm-test-run=fcm-jest-abc1234"].join("\n");
		expect(findLeaked(ps, run).map((p: { pid: number }) => p.pid)).toEqual([101]);
	});

	it("listLeaked warns and returns [] when ps fails", () => {
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const exec = () => {
				throw new Error("spawn ps ENOENT");
			};
			expect(listLeaked("/tmp/fcm-jest-abc", exec)).toEqual([]);
			expect(warn).toHaveBeenCalledWith(expect.stringContaining("ENOENT"));
		} finally {
			warn.mockRestore();
		}
	});
});
