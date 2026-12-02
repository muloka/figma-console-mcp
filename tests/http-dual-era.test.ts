/**
 * MCP_HTTP_PORT serves both protocol eras at one URL (/mcp):
 *  - 2025-era clients (an `initialize` handshake, then one POST per request,
 *    no session id — the shape the consumer's rmcp client sends), and
 *  - 2026-07-28 clients (no `initialize`; a per-request `_meta` envelope).
 *
 * Every test drives a real HTTP endpoint (tests/helpers/serve-http.ts, the
 * real LocalFigmaConsoleMCP.startHttpServer) with real requests. The stdin-EOF
 * test spawns the real entry point (src/local.ts).
 */

import { spawn, type ChildProcess } from "node:child_process";
import { request } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
	CLIENT_CAPABILITIES_META_KEY,
	CLIENT_INFO_META_KEY,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";

import { MAX_TOOL_RESPONSE_BYTES } from "../src/core/identity";
import { testRunMarker } from "./helpers/raw-stdio";

const REPO_ROOT = join(__dirname, "..");
const TSX = join(REPO_ROOT, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
const SNAPSHOT = JSON.parse(
	readFileSync(join(REPO_ROOT, "tests", "snapshots", "tools-list.baseline.json"), "utf-8"),
) as Array<{ name: string; inputSchema: Record<string, any> }>;
const TEST_TOOLS = new Set(["test_identity_json", "test_identity_throw", "test_huge_result"]);
const MCP_NAME = "figma-console-mcp";
const ERROR_PREFIX = `[${MCP_NAME}]`;
const MODERN = "2026-07-28";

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

async function killAndWait(child: ChildProcess | undefined): Promise<void> {
	if (!child || child.exitCode !== null || child.signalCode !== null) return;
	const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
	child.kill("SIGTERM");
	await exited;
}

function waitForLine(child: ChildProcess, pattern: RegExp, timeoutMs = 30_000): Promise<RegExpMatchArray> {
	return new Promise((resolve, reject) => {
		let buffer = "";
		let stderr = "";
		const timer = setTimeout(
			() => reject(new Error(`timed out waiting for ${pattern}; stderr:\n${stderr.slice(-2000)}`)),
			timeoutMs,
		);
		child.stderr?.on("data", (d) => (stderr += d.toString()));
		child.stdout?.on("data", (d) => {
			buffer += d.toString();
			const m = buffer.match(pattern);
			if (m) {
				clearTimeout(timer);
				resolve(m);
			}
		});
		child.once("exit", (code) => {
			clearTimeout(timer);
			reject(new Error(`process exited (${code}) before ${pattern}; stderr:\n${stderr.slice(-2000)}`));
		});
	});
}

interface HttpReply {
	status: number;
	headers: Record<string, string | string[] | undefined>;
	text: string;
	/** JSON-RPC messages in the body (plain JSON or SSE `data:` lines). */
	messages: any[];
}

function send(
	port: number,
	options: { method?: string; path?: string; body?: unknown; headers?: Record<string, string>; host?: string },
): Promise<HttpReply> {
	const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
	return new Promise((resolve, reject) => {
		const req = request(
			{
				host: "127.0.0.1",
				port,
				method: options.method ?? "POST",
				path: options.path ?? "/mcp",
				headers: {
					Host: options.host ?? `127.0.0.1:${port}`,
					...(payload ? { "Content-Type": "application/json" } : {}),
					Accept: "application/json, text/event-stream",
					...options.headers,
				},
			},
			(res) => {
				let text = "";
				res.on("data", (d) => (text += d));
				res.on("end", () => {
					const messages: any[] = [];
					const type = String(res.headers["content-type"] ?? "");
					if (type.includes("text/event-stream")) {
						for (const line of text.split("\n")) {
							if (line.startsWith("data:")) {
								try {
									messages.push(JSON.parse(line.slice(5)));
								} catch {
									/* keep-alive or partial line */
								}
							}
						}
					} else if (text.trim()) {
						try {
							const parsed = JSON.parse(text);
							messages.push(...(Array.isArray(parsed) ? parsed : [parsed]));
						} catch {
							/* non-JSON body (e.g. a plain-text 403) */
						}
					}
					resolve({ status: res.statusCode ?? 0, headers: res.headers, text, messages });
				});
			},
		);
		req.on("error", reject);
		if (payload) req.write(payload);
		req.end();
	});
}

function modernMeta(): Record<string, unknown> {
	return {
		[PROTOCOL_VERSION_META_KEY]: MODERN,
		[CLIENT_INFO_META_KEY]: { name: "raw-2026-client", version: "0" },
		[CLIENT_CAPABILITIES_META_KEY]: {},
	};
}

/** The fork's schema invariants, checked on what a client actually receives over HTTP. */
function expectToolsListMatchesSnapshot(tools: Array<{ name: string; inputSchema: Record<string, any> }>): void {
	const real = tools.filter((t) => !TEST_TOOLS.has(t.name));
	// Claude-clean: plain object roots, no root combinators.
	for (const t of real) {
		expect(t.inputSchema.type).toBe("object");
		for (const k of ["anyOf", "oneOf", "allOf", "$ref"]) expect(t.inputSchema).not.toHaveProperty(k);
	}
	// Gemini-clean.
	expect(JSON.stringify(real)).not.toContain("propertyNames");
	// Consumer-compatible.
	const byName = new Map(real.map((t) => [t.name, t]));
	expect(byName.get("figma_execute")?.inputSchema.properties).toHaveProperty("fileKey");
	expect(byName.get("figma_get_variables")?.inputSchema.properties).toHaveProperty("fileUrl");
	// And byte-for-byte what the snapshot test pins (which enforces all of the above on every tool).
	expect(real).toEqual(SNAPSHOT);
}

describe("MCP_HTTP_PORT endpoint", () => {
	let child: ChildProcess;
	let port: number;

	beforeAll(async () => {
		const wanted = await freePort();
		child = spawn(TSX, [join(REPO_ROOT, "tests", "helpers", "serve-http.ts"), testRunMarker()], {
			cwd: REPO_ROOT,
			env: { ...process.env, MCP_HTTP_PORT: String(wanted), LOG_LEVEL: "silent" },
			stdio: ["ignore", "pipe", "pipe"],
		});
		const m = await waitForLine(child, /READY (\d+)/);
		port = Number(m[1]);
	});

	afterAll(async () => {
		await killAndWait(child);
	});

	describe("2025-06-18 client (initialize, then one POST per request, no session)", () => {
		const v = { "mcp-protocol-version": "2025-06-18" };

		it("answers initialize", async () => {
			const reply = await send(port, {
				body: {
					jsonrpc: "2.0",
					id: 1,
					method: "initialize",
					params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "rmcp-like", version: "0" } },
				},
			});
			expect(reply.status).toBe(200);
			const result = reply.messages.find((m) => m.id === 1)?.result;
			expect(result.protocolVersion).toBe("2025-06-18");
			expect(result.serverInfo.name).toBe("Figma Console MCP (Local)");
			expect(reply.headers["mcp-session-id"]).toBeUndefined();
		});

		it("accepts notifications/initialized", async () => {
			const reply = await send(port, { headers: v, body: { jsonrpc: "2.0", method: "notifications/initialized" } });
			expect(reply.status).toBe(202);
		});

		it("lists the tools with the fork's schema invariants", async () => {
			const reply = await send(port, { headers: v, body: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} } });
			expect(reply.status).toBe(200);
			expectToolsListMatchesSnapshot(reply.messages.find((m) => m.id === 2).result.tools);
		});

		it("tags a JSON tool reply with _mcp", async () => {
			const reply = await send(port, {
				headers: v,
				body: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "test_identity_json", arguments: {} } },
			});
			const result = reply.messages.find((m) => m.id === 3).result;
			expect(JSON.parse(result.content[0].text)).toEqual({ _mcp: MCP_NAME, ok: true });
		});

		it("prefixes a thrown tool error with [figma-console-mcp]", async () => {
			const reply = await send(port, {
				headers: v,
				body: { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "test_identity_throw", arguments: {} } },
			});
			const result = reply.messages.find((m) => m.id === 4).result;
			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain(`${ERROR_PREFIX} boom from test tool`);
		});

		it("returns a result above 8 MB in full", async () => {
			const reply = await send(port, {
				headers: v,
				body: { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "test_huge_result", arguments: {} } },
			});
			const result = reply.messages.find((m) => m.id === 5).result;
			expect(result.isError).toBeFalsy();
			expect(result.content[0].text.length).toBe(MAX_TOOL_RESPONSE_BYTES + 1);
		});
	});

	describe("2026-07-28 client (no initialize; per-request _meta)", () => {
		let client: Client;

		beforeAll(async () => {
			client = new Client({ name: "modern", version: "0" }, { versionNegotiation: { mode: { pin: MODERN } } });
			await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
		});

		afterAll(async () => {
			await client?.close();
		});

		it("negotiates 2026-07-28", () => {
			expect(client.getNegotiatedProtocolVersion()).toBe(MODERN);
		});

		it("lists the tools with the fork's schema invariants", async () => {
			const { tools } = await client.listTools();
			expectToolsListMatchesSnapshot(tools as any);
		});

		it("tags a JSON tool reply with _mcp", async () => {
			const result: any = await client.callTool({ name: "test_identity_json", arguments: {} });
			expect(JSON.parse(result.content[0].text)).toEqual({ _mcp: MCP_NAME, ok: true });
		});

		it("prefixes a thrown tool error with [figma-console-mcp]", async () => {
			const result: any = await client.callTool({ name: "test_identity_throw", arguments: {} });
			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain(`${ERROR_PREFIX} boom from test tool`);
		});

		it("returns a result above 8 MB in full", async () => {
			const result: any = await client.callTool({ name: "test_huge_result", arguments: {} });
			expect(result.isError).toBeFalsy();
			expect(result.content[0].text.length).toBe(MAX_TOOL_RESPONSE_BYTES + 1);
		});
	});

	describe("request guard covers both eras", () => {
		const legacyInit = {
			jsonrpc: "2.0",
			id: 10,
			method: "initialize",
			params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "0" } },
		};
		const modernList = { jsonrpc: "2.0", id: 11, method: "tools/list", params: { _meta: modernMeta() } };
		// A 2026-07-28 POST names its method in a header too; the SDK refuses a mismatch (-32020).
		const modernHeaders = { "mcp-protocol-version": MODERN, "mcp-method": "tools/list" };

		it("serves a raw 2026-07-28 request with a loopback Host (control)", async () => {
			const reply = await send(port, { headers: modernHeaders, body: modernList });
			expect(reply.status).toBe(200);
			expect(reply.messages.find((m) => m.id === 11)?.result?.tools?.length).toBeGreaterThan(100);
		});

		it("refuses a 2026-07-28 request with a foreign Host", async () => {
			const reply = await send(port, { host: `evil.example:${port}`, headers: modernHeaders, body: modernList });
			expect(reply.status).toBe(403);
			expect(reply.messages.find((m) => m.id === 11)?.result).toBeUndefined();
		});

		it("refuses a 2025-era initialize with a foreign Host", async () => {
			const reply = await send(port, { host: `evil.example:${port}`, body: legacyInit });
			expect(reply.status).toBe(403);
		});

		it("refuses a 2026-07-28 request from a web-page Origin", async () => {
			const reply = await send(port, {
				headers: { ...modernHeaders, Origin: "https://evil.example" },
				body: modernList,
			});
			expect(reply.status).toBe(403);
		});
	});

	it("answers an oversized (>4 MB) body with 413, not a dropped connection", async () => {
		const reply = await send(port, {
			headers: { "mcp-protocol-version": "2025-06-18" },
			body: {
				jsonrpc: "2.0",
				id: 20,
				method: "tools/call",
				params: { name: "figma_import_tokens", arguments: { payload: "x".repeat(5 * 1024 * 1024) } },
			},
		});
		expect(reply.status).toBe(413);
		expect(reply.messages[0]?.error?.message).toMatch(/too large/i);
	});

	it("still advertises mcpHttpPort on GET /", async () => {
		const reply = await send(port, { method: "GET", path: "/" });
		expect(reply.status).toBe(200);
		expect(JSON.parse(reply.text)).toEqual(expect.objectContaining({ mcpEndpoint: "/mcp", mcpHttpPort: port }));
	});
});

describe("stdin EOF with MCP_HTTP_PORT active", () => {
	it("keeps serving HTTP after the stdio client closes stdin", async () => {
		const httpPort = await freePort();
		// A WebSocket port far from the plugin's 9223-9232 scan range: the Figma
		// plugin never sees this instance, and the startup reaper only scans this
		// instance's own range (never a live sidecar's).
		const wsPort = await freePort();
		const child = spawn(TSX, [join(REPO_ROOT, "src", "local.ts"), testRunMarker()], {
			cwd: REPO_ROOT,
			env: {
				...process.env,
				MCP_HTTP_PORT: String(httpPort),
				FIGMA_WS_PORT: String(wsPort),
				LOG_LEVEL: "silent",
			},
			stdio: ["pipe", "pipe", "pipe"],
		});
		try {
			const answered = waitForLine(child, /"id":1[,}].*"result"|"result".*"id":1[,}]/);
			child.stdin!.write(
				`${JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "initialize",
					params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stdio", version: "0" } },
				})}\n`,
			);
			await answered;

			child.stdin!.end();
			await new Promise((r) => setTimeout(r, 1500));

			expect(child.exitCode).toBeNull();
			expect(child.signalCode).toBeNull();
			const reply = await send(httpPort, { method: "GET", path: "/" });
			expect(reply.status).toBe(200);
			expect(JSON.parse(reply.text).mcpHttpPort).toBe(httpPort);
		} finally {
			await killAndWait(child);
		}
	});
});
