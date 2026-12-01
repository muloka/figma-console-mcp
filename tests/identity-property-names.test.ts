/**
 * zod 4 converts every z.record(z.string(), …) to JSON Schema with
 * `propertyNames: {type:"string"}`. The keyword says nothing (JSON object keys
 * are always strings) and Gemini rejects it with a 400, so tools/list must not
 * carry it. withToolIdentity quiets it on every tool registered through the
 * wrapped server class; records whose keys actually constrain keep it.
 *
 * Drives a real McpServer and Client over an in-memory transport, so the
 * assertions are on the JSON Schema a client actually receives.
 */

import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { quietStringRecordKeys, withToolIdentity } from "../src/core/identity";

type JsonSchema = Record<string, any>;

async function listInputSchemas(
	register: (server: McpServer) => void,
): Promise<Record<string, JsonSchema>> {
	const server = new (withToolIdentity(McpServer))({ name: "t", version: "0" });
	register(server);
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await server.connect(serverTransport);
	const client = new Client({ name: "c", version: "0" });
	await client.connect(clientTransport);
	try {
		const { tools } = await client.listTools();
		return Object.fromEntries(tools.map((t) => [t.name, t.inputSchema as JsonSchema]));
	} finally {
		await client.close();
		await server.close();
	}
}

const ok = async () => ({ content: [{ type: "text" as const, text: "ok" }] });

describe("withToolIdentity quiets string record keys", () => {
	it("serves a bare string-keyed record without propertyNames, keeping its value schema", async () => {
		const schemas = await listInputSchemas((server) => {
			server.registerTool(
				"record_tool",
				{
					description: "test",
					inputSchema: z.object({ overrides: z.record(z.string(), z.union([z.string(), z.number()])).optional() }),
				},
				ok,
			);
		});
		const overrides = schemas.record_tool.properties.overrides;
		expect(overrides.type).toBe("object");
		expect(overrides.additionalProperties).toBeDefined();
		expect(JSON.stringify(schemas)).not.toContain("propertyNames");
	});

	it("quiets records nested inside arrays and objects of the input schema", async () => {
		const schemas = await listInputSchemas((server) => {
			server.registerTool(
				"nested_tool",
				{
					description: "test",
					inputSchema: z.object({
						rows: z.array(z.object({ values: z.record(z.string(), z.string()) })),
						maps: z.array(z.record(z.string(), z.string())).optional(),
					}),
				},
				ok,
			);
		});
		expect(JSON.stringify(schemas)).not.toContain("propertyNames");
	});

	it("keeps propertyNames on a record whose keys constrain (enum keys)", async () => {
		const schemas = await listInputSchemas((server) => {
			server.registerTool(
				"enum_keyed_tool",
				{ description: "test", inputSchema: z.object({ byMode: z.record(z.enum(["light", "dark"]), z.string()) }) },
				ok,
			);
		});
		expect(schemas.enum_keyed_tool.properties.byMode.propertyNames).toEqual(
			expect.objectContaining({ enum: ["light", "dark"] }),
		);
	});

	it("keeps propertyNames on a record whose string keys carry a pattern", async () => {
		const schemas = await listInputSchemas((server) => {
			server.registerTool(
				"pattern_keyed_tool",
				{ description: "test", inputSchema: z.object({ ids: z.record(z.string().regex(/^VariableID:/), z.string()) }) },
				ok,
			);
		});
		expect(schemas.pattern_keyed_tool.properties.ids.propertyNames).toEqual(
			expect.objectContaining({ pattern: "^VariableID:" }),
		);
	});
});

describe("quietStringRecordKeys", () => {
	it("leaves a z.toJSONSchema conversion of a bare string record without propertyNames", () => {
		const schema = z.object({ m: z.record(z.string(), z.number()) });
		expect(JSON.stringify(z.toJSONSchema(schema))).toContain("propertyNames");
		quietStringRecordKeys(schema);
		expect(JSON.stringify(z.toJSONSchema(schema))).not.toContain("propertyNames");
	});

	it("ignores non-zod values and cycles without throwing", () => {
		const cyclic: Record<string, unknown> = { n: 1, s: "x", f: () => 0 };
		cyclic.self = cyclic;
		expect(() => quietStringRecordKeys(cyclic)).not.toThrow();
		expect(() => quietStringRecordKeys(null)).not.toThrow();
		expect(() => quietStringRecordKeys(new Date())).not.toThrow();
	});
});
