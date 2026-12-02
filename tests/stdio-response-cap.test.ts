/**
 * stdio caps an oversized tool result (an MCP client drops the connection when
 * one message gets too large); the HTTP endpoint does not (see
 * http-dual-era.test.ts). Spawns tests/helpers/serve-stdio.ts, which adds a
 * test-only tool returning one byte more than MAX_TOOL_RESPONSE_BYTES.
 */

import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import {
	CLIENT_CAPABILITIES_META_KEY,
	CLIENT_INFO_META_KEY,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { rawStdioSession } from "./helpers/raw-stdio";

const SCRIPT = join(__dirname, "helpers", "serve-stdio.ts");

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

async function session() {
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
	delete env.MCP_HTTP_PORT;
	return rawStdioSession(SCRIPT, { ...env, FIGMA_WS_PORT: String(await freePort()), LOG_LEVEL: "silent" });
}

const callHuge = (id: number) => ({
	jsonrpc: "2.0",
	id,
	method: "tools/call",
	params: { name: "test_huge_result", arguments: {} },
});

describe("stdio response cap", () => {
	it("caps an oversized result on stdio and keeps the session", async () => {
		const s = await session();
		try {
			s.send({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "cap", version: "0" } },
			});
			expect((await s.reply(1)).error).toBeUndefined();
			s.send({ jsonrpc: "2.0", method: "notifications/initialized" });

			s.send(callHuge(2));
			const call = await s.reply(2);
			expect(call.result.isError).toBe(true);
			expect(call.result.content[0].text).toContain("above the 8.0 MB");

			s.send({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} });
			expect((await s.reply(3)).error).toBeUndefined();
		} finally {
			s.kill();
		}
	});

	it("caps the server built for a server/discover -> initialize fallback", async () => {
		const s = await session();
		try {
			s.send({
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
			await s.reply(1);
			s.send({
				jsonrpc: "2.0",
				id: 2,
				method: "initialize",
				params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fallback", version: "0" } },
			});
			expect((await s.reply(2)).error).toBeUndefined();
			s.send({ jsonrpc: "2.0", method: "notifications/initialized" });

			s.send(callHuge(3));
			const call = await s.reply(3);
			expect(call.result.isError).toBe(true);
		} finally {
			s.kill();
		}
	});
});
