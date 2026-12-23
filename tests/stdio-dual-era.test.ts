/**
 * stdio serves both protocol eras: a 2025-era client (initialize handshake)
 * and a 2026-07-28 client (server/discover + per-request _meta). Each test
 * spawns the real entry point (src/local.ts) through the SDK's stdio client.
 */

import { createServer, type AddressInfo } from "node:net";
import {
	CLIENT_CAPABILITIES_META_KEY,
	CLIENT_INFO_META_KEY,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { rawStdioSession, testRunMarker } from "./helpers/raw-stdio";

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
		args: [join(REPO_ROOT, "src", "local.ts"), testRunMarker()],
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
			expect(tools.length).toBe(95);
			expect(tools.filter((t) => !t.annotations).map((t) => t.name)).toEqual([]);
		} finally {
			await client.close();
		}
	});

	it("serves a client that probes with server/discover, then falls back to initialize", async () => {
		// A v2 client in `auto` mode does this when its probe times out (a slow
		// cold start such as `npx -y` downloading the package). serveStdio then
		// discards the probe's server and asks the factory for another one.
		const wsPort = await freePort();
		const { send, reply, kill } = rawStdioSession(join(REPO_ROOT, "src", "local.ts"), {
			FIGMA_WS_PORT: String(wsPort),
			LOG_LEVEL: "silent",
		});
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
			expect(list.result.tools).toHaveLength(95);
			expect(list.result.tools.filter((t: { annotations?: unknown }) => !t.annotations).map((t: { name: string }) => t.name)).toEqual([]);
		} finally {
			await kill();
		}
	});

	it("a removed tool's name gets an error, and the server goes on", async () => {
		// A saved prompt or an old session can still name a tool that went in 0.6.12 (#134).
		const wsPort = await freePort();
		const { send, reply, kill } = rawStdioSession(join(REPO_ROOT, "src", "local.ts"), {
			FIGMA_WS_PORT: String(wsPort),
			LOG_LEVEL: "silent",
		});
		try {
			send({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old-prompt", version: "0" } },
			});
			await reply(1);
			send({ jsonrpc: "2.0", method: "notifications/initialized" });

			const notFound = (name: string) => ({ code: -32602, message: `Tool ${name} not found` });
			send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "figma_create_slide", arguments: {} } });
			expect((await reply(2)).error).toEqual(notFound("figma_create_slide"));

			const scan = { name: "figma_scan_code_accessibility", arguments: { html: "<p>x</p>" } };
			send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: scan });
			expect((await reply(3)).error).toEqual(notFound("figma_scan_code_accessibility"));

			send({ jsonrpc: "2.0", id: 4, method: "tools/list", params: {} });
			expect((await reply(4)).result.tools).toHaveLength(95);
		} finally {
			await kill();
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
			expect(tools.length).toBe(95);
			expect(JSON.stringify(tools)).not.toContain("propertyNames");
		} finally {
			await client.close();
		}
	});
});
