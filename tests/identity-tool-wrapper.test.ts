/**
 * withToolIdentity: every tool registered on the wrapped McpServer class tags
 * its JSON replies with `_mcp: "figma-console-mcp"` and prefixes thrown errors
 * with `[figma-console-mcp]`, so an LLM juggling several Figma MCP servers can
 * tell which one answered. Drives a real McpServer and Client over an
 * in-memory transport: the assertions are on what a client receives.
 */

import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ERROR_PREFIX, MCP_NAME, withToolIdentity } from "../src/core/identity";

type ToolResult = { content: Array<{ type: string; text?: string }>; isError?: boolean };

async function connect(server: McpServer): Promise<{ client: Client; close: () => Promise<void> }> {
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await server.connect(serverTransport);
	const client = new Client({ name: "c", version: "0" });
	await client.connect(clientTransport);
	return {
		client,
		close: async () => {
			await client.close();
			await server.close();
		},
	};
}

async function call(server: McpServer, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
	const { client, close } = await connect(server);
	try {
		return (await client.callTool({ name, arguments: args })) as ToolResult;
	} finally {
		await close();
	}
}

const IdentifiedMcpServer = withToolIdentity(McpServer);

describe("withToolIdentity", () => {
	it("tags a registerTool JSON reply with _mcp", async () => {
		const server = new IdentifiedMcpServer({ name: "t", version: "0" });
		server.registerTool(
			"json_tool",
			{ description: "test", inputSchema: z.object({ n: z.number() }) },
			async ({ n }) => ({ content: [{ type: "text", text: JSON.stringify({ doubled: n * 2 }) }] }),
		);
		const result = await call(server, "json_tool", { n: 21 });
		expect(JSON.parse(result.content[0].text!)).toEqual({ _mcp: MCP_NAME, doubled: 42 });
	});

	it("leaves plain-text replies untouched", async () => {
		const server = new IdentifiedMcpServer({ name: "t", version: "0" });
		server.registerTool("text_tool", { description: "test" }, async () => ({
			content: [{ type: "text", text: "just prose" }],
		}));
		const result = await call(server, "text_tool");
		expect(result.content[0].text).toBe("just prose");
	});

	it("prefixes a thrown error with [figma-console-mcp]", async () => {
		const server = new IdentifiedMcpServer({ name: "t", version: "0" });
		server.registerTool("throwing_tool", { description: "test" }, async () => {
			throw new Error("Desktop Bridge not connected");
		});
		const result = await call(server, "throwing_tool");
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain(`${ERROR_PREFIX} Desktop Bridge not connected`);
	});

	it("still wraps the legacy server.tool() registration path", async () => {
		const server = new IdentifiedMcpServer({ name: "t", version: "0" });
		server.tool("legacy_tool", "test", {}, async () => ({
			content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
		}));
		const result = await call(server, "legacy_tool");
		expect(JSON.parse(result.content[0].text!)).toEqual({ _mcp: MCP_NAME, ok: true });
	});

	it("tags and prefixes exactly once when the class is wrapped twice", async () => {
		const Twice = withToolIdentity(withToolIdentity(McpServer));
		const server = new Twice({ name: "t", version: "0" });
		server.registerTool("throwing_tool", { description: "test" }, async () => {
			throw new Error("boom");
		});
		server.registerTool("json_tool", { description: "test" }, async () => ({
			content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
		}));
		const thrown = await call(server, "throwing_tool");
		expect(thrown.content[0].text).toContain(`${ERROR_PREFIX} boom`);
		expect(thrown.content[0].text).not.toContain(`${ERROR_PREFIX} ${ERROR_PREFIX}`);
		const tagged = await call(server, "json_tool");
		expect(JSON.parse(tagged.content[0].text!)).toEqual({ _mcp: MCP_NAME, ok: true });
	});

	it("quiets string record keys in registerTool schemas", async () => {
		const server = new IdentifiedMcpServer({ name: "t", version: "0" });
		server.registerTool(
			"record_tool",
			{
				description: "test",
				inputSchema: z.object({ m: z.record(z.string(), z.string()).optional() }),
			},
			async () => ({ content: [{ type: "text", text: "ok" }] }),
		);
		const { client, close } = await connect(server);
		try {
			const { tools } = await client.listTools();
			expect(JSON.stringify(tools)).not.toContain("propertyNames");
		} finally {
			await close();
		}
	});
});
