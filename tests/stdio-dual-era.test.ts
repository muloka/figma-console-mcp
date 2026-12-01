/**
 * stdio serves both protocol eras: a 2025-era client (initialize handshake)
 * and a 2026-07-28 client (server/discover + per-request _meta). Each test
 * spawns the real entry point (src/local.ts) through the SDK's stdio client.
 */

import { spawn } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import {
	CLIENT_CAPABILITIES_META_KEY,
	CLIENT_INFO_META_KEY,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const REPO_ROOT = join(__dirname, "..");
const TSX = join(REPO_ROOT, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");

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

async function stdioTransport(): Promise<StdioClientTransport> {
	// A WebSocket port far from the plugin's 9223-9232 scan range: the Figma
	// plugin never sees this instance, and the startup reaper only scans this
	// instance's own range (never a live sidecar's).
	const wsPort = await freePort();
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
	delete env.MCP_HTTP_PORT;
	return new StdioClientTransport({
		command: TSX,
		args: [join(REPO_ROOT, "src", "local.ts")],
		cwd: REPO_ROOT,
		env: { ...env, FIGMA_WS_PORT: String(wsPort), LOG_LEVEL: "silent" },
		stderr: "ignore",
	});
}

describe("stdio", () => {
	it("serves a 2025-era client (initialize handshake)", async () => {
		const client = new Client({ name: "legacy-stdio", version: "0" });
		await client.connect(await stdioTransport());
		try {
			expect(client.getServerVersion()?.name).toBe("Figma Console MCP (Local)");
			const { tools } = await client.listTools();
			expect(tools.length).toBe(112);
		} finally {
			await client.close();
		}
	});

	it("serves a client that probes with server/discover, then falls back to initialize", async () => {
		// A v2 client in `auto` mode does this when its probe times out (a slow
		// cold start such as `npx -y` downloading the package). serveStdio then
		// discards the probe's server and asks the factory for another one.
		const wsPort = await freePort();
		const env: Record<string, string> = {};
		for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
		delete env.MCP_HTTP_PORT;
		const child = spawn(TSX, [join(REPO_ROOT, "src", "local.ts")], {
			cwd: REPO_ROOT,
			env: { ...env, FIGMA_WS_PORT: String(wsPort), LOG_LEVEL: "silent" },
			stdio: ["pipe", "pipe", "ignore"],
		});
		const replies = new Map<number, any>();
		const waiters = new Map<number, (m: any) => void>();
		let buffer = "";
		child.stdout!.on("data", (d) => {
			buffer += d.toString();
			let nl: number;
			while ((nl = buffer.indexOf("\n")) >= 0) {
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 1);
				try {
					const m = JSON.parse(line);
					if (typeof m.id === "number") {
						replies.set(m.id, m);
						waiters.get(m.id)?.(m);
					}
				} catch {
					/* not a JSON-RPC line */
				}
			}
		});
		const reply = (id: number) =>
			new Promise<any>((resolve, reject) => {
				if (replies.has(id)) return resolve(replies.get(id));
				const t = setTimeout(() => reject(new Error(`no reply to id ${id}`)), 30_000);
				waiters.set(id, (m) => {
					clearTimeout(t);
					resolve(m);
				});
			});
		const send = (m: unknown) => child.stdin!.write(`${JSON.stringify(m)}\n`);
		try {
			send({
				jsonrpc: "2.0",
				id: 1,
				method: "server/discover",
				params: {
					_meta: {
						[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
						[CLIENT_INFO_META_KEY]: { name: "probe", version: "0" },
						[CLIENT_CAPABILITIES_META_KEY]: {},
					},
				},
			});
			await reply(1);

			send({
				jsonrpc: "2.0",
				id: 2,
				method: "initialize",
				params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fallback", version: "0" } },
			});
			const init = await reply(2);
			expect(init.error).toBeUndefined();
			expect(init.result.protocolVersion).toBe("2025-06-18");

			send({ jsonrpc: "2.0", method: "notifications/initialized" });
			send({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} });
			const list = await reply(3);
			expect(list.error).toBeUndefined();
			expect(list.result.tools).toHaveLength(112);
		} finally {
			child.kill("SIGTERM");
		}
	});

	it("serves a 2026-07-28 client (no initialize)", async () => {
		const client = new Client(
			{ name: "modern-stdio", version: "0" },
			{ versionNegotiation: { mode: { pin: "2026-07-28" } } },
		);
		await client.connect(await stdioTransport());
		try {
			expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
			const { tools } = await client.listTools();
			expect(tools.length).toBe(112);
			expect(JSON.stringify(tools)).not.toContain("propertyNames");
		} finally {
			await client.close();
		}
	});
});
