/**
 * A stdio-only server (no HTTP transport) must exit when its client closes
 * stdin, releasing its WebSocket port; a server with MCP_HTTP_PORT keeps
 * serving HTTP after stdin EOF.
 */
import { existsSync, mkdtempSync } from "node:fs";
import { request } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rawStdioSession } from "./helpers/raw-stdio";

jest.setTimeout(60_000);

const LOCAL = join(__dirname, "..", "src", "local.ts");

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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const INIT = {
	jsonrpc: "2.0",
	id: 1,
	method: "initialize",
	params: {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "stdin-eof-test", version: "0" },
	},
};

function postInitialize(port: number): Promise<number> {
	const payload = JSON.stringify(INIT);
	return new Promise((resolve, reject) => {
		const req = request(
			{
				host: "127.0.0.1",
				port,
				method: "POST",
				path: "/mcp",
				headers: {
					Host: `127.0.0.1:${port}`,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
			},
			(res) => {
				res.resume();
				res.on("end", () => resolve(res.statusCode ?? 0));
			},
		);
		req.once("error", reject);
		req.end(payload);
	});
}

async function waitForHttp(port: number, ms: number): Promise<number> {
	const end = Date.now() + ms;
	let last: unknown;
	while (Date.now() < end) {
		try {
			return await postInitialize(port);
		} catch (e) {
			last = e;
			await sleep(200);
		}
	}
	throw new Error(`HTTP never came up on ${port}: ${String(last)}`);
}

async function setup(withHttp: boolean, opts?: { stdinClosed?: boolean }) {
	const dir = mkdtempSync(join(tmpdir(), "fcm-eof-"));
	const wsPort = await freePort();
	const httpPort = withHttp ? await freePort() : 0;
	const env: Record<string, string> = { FIGMA_WS_PORT: String(wsPort), TMPDIR: dir, LOG_LEVEL: "silent" };
	if (withHttp) env.MCP_HTTP_PORT = String(httpPort);
	const s = rawStdioSession(LOCAL, env, opts);
	return { s, dir, wsPort, httpPort };
}

describe("stdin EOF", () => {
	it("a stdio-only server exits 0 when stdin closes", async () => {
		const { s, dir, wsPort } = await setup(false);
		try {
			s.send(INIT);
			await s.reply(1);
			// The port file must exist before EOF, or "gone" below proves nothing.
			expect(existsSync(portFile(dir, wsPort))).toBe(true);
			s.closeStdin();
			expect(await s.exited(5000)).toMatchObject({ code: 0 });
			expect(existsSync(portFile(dir, wsPort))).toBe(false);
		} finally {
			await s.kill();
		}
	});

	it("a stdio-only server started with stdin closed exits 0", async () => {
		const { s } = await setup(false, { stdinClosed: true });
		try {
			expect(await s.exited(10_000)).toMatchObject({ code: 0 });
		} finally {
			await s.kill();
		}
	});

	it("with MCP_HTTP_PORT, stdin EOF leaves HTTP serving", async () => {
		const { s, httpPort } = await setup(true);
		try {
			expect(await waitForHttp(httpPort, 20_000)).toBe(200);
			s.closeStdin();
			await sleep(2000);
			expect(await postInitialize(httpPort)).toBe(200);
		} finally {
			await s.kill();
		}
	});

	it("an HTTP daemon started with stdin closed keeps serving", async () => {
		const { s, httpPort } = await setup(true, { stdinClosed: true });
		try {
			await sleep(3000);
			expect(await waitForHttp(httpPort, 20_000)).toBe(200);
		} finally {
			await s.kill();
		}
	});
});
