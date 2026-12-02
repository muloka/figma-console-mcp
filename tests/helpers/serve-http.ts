/**
 * Starts LocalFigmaConsoleMCP's MCP_HTTP_PORT endpoint in-process for the HTTP
 * integration tests — no stdio, no WebSocket bridge, no startup reaper — and
 * prints `READY <port>` once it listens.
 *
 * Every McpServer the endpoint builds gets the real tools plus three test-only
 * tools, registered on the same server (so through the same
 * IdentifiedMcpServer class), which make identity tagging observable without a
 * Figma connection: one returns JSON, one throws, one returns a result above the stdio cap
 * (HTTP must deliver it in full).
 *
 * Run via tsx: src/local.ts is native ESM (import.meta.url).
 */
import { LocalFigmaConsoleMCP } from "../../src/local.js";
import { MAX_TOOL_RESPONSE_BYTES } from "../../src/core/identity.js";

type Registrar = {
	registerTool: (name: string, config: { description: string }, cb: () => Promise<unknown>) => unknown;
};

const instance = new LocalFigmaConsoleMCP() as unknown as {
	server: Registrar;
	registerTools: (target?: Registrar) => void;
	startHttpServer: () => Promise<void>;
	mcpHttpPort: number | null;
};

const registerReal = instance.registerTools.bind(instance);
instance.registerTools = (target?: Registrar) => {
	registerReal(target);
	const server = target ?? instance.server;
	server.registerTool("test_identity_json", { description: "test-only: returns JSON" }, async () => ({
		content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
	}));
	server.registerTool("test_identity_throw", { description: "test-only: throws" }, async () => {
		throw new Error("boom from test tool");
	});
	server.registerTool("test_huge_result", { description: "test-only: result above the stdio cap" }, async () => ({
		content: [{ type: "text", text: "x".repeat(MAX_TOOL_RESPONSE_BYTES + 1) }],
	}));
};

await instance.startHttpServer();
if (!instance.mcpHttpPort) throw new Error("HTTP endpoint did not start (is MCP_HTTP_PORT set?)");
process.stdout.write(`READY ${instance.mcpHttpPort}\n`);
