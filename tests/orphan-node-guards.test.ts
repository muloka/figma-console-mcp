// tests/orphan-node-guards.test.ts
import { asRegisterTool } from "./helpers/as-register-tool";
import { sliceHandler } from "./helpers/plugin-handlers";
import { registerWriteTools } from "../src/core/write-tools";

describe("CREATE_CONNECTOR validates endpoints before creating", () => {
	it("endpoint lookups precede figma.createConnector()", () => {
		const h = sliceHandler("CREATE_CONNECTOR");
		const lookup = h.indexOf("getLiveNodeAsync(msg.startNodeId)");
		const create = h.indexOf("figma.createConnector()");
		expect(lookup).toBeGreaterThan(-1);
		expect(create).toBeGreaterThan(-1);
		expect(lookup).toBeLessThan(create);
	});

	it("CREATE_CONNECTOR's catch removes a created connector", () => {
		const h = sliceHandler("CREATE_CONNECTOR");
		const catchAt = h.indexOf("} catch (error)");
		expect(catchAt).toBeGreaterThan(-1);
		expect(h.slice(catchAt)).toContain("connector.remove()");
	});
});

describe("figma_create_child", () => {
	it("schema accepts every node type the plugin implements", () => {
		const tools: Record<string, any> = {};
		registerWriteTools(
			{ registerTool: asRegisterTool((n: string, _d: string, s: any, h: any) => (tools[n] = { s, h })) } as any,
			async () => ({}),
		);
		const nodeType = tools["figma_create_child"].s.nodeType;
		for (const t of ["RECTANGLE", "ELLIPSE", "FRAME", "TEXT", "LINE", "POLYGON", "STAR", "VECTOR"]) {
			expect(nodeType.safeParse(t).success).toBe(true);
		}
		expect(nodeType.safeParse("SLIDE").success).toBe(false);
	});

	it("plugin catch removes a partially-created node", () => {
		const h = sliceHandler("CREATE_CHILD_NODE");
		expect(h).toContain("newNode.remove()");
		expect(h).toContain("partially-created node was removed");
	});
});

describe("figjam creators clean up on throw", () => {
	it("CREATE_TABLE removes the table", () => {
		const h = sliceHandler("CREATE_TABLE");
		expect(h).toContain("ctTable.remove()");
		expect(h).toContain("partially-created node was removed");
	});
});

describe("CREATE_STICKIES identifies orphans in failed rows", () => {
	it("CREATE_STICKIES failed rows carry the created sticky's id", () => {
		const h = sliceHandler("CREATE_STICKIES");
		expect(h).toMatch(/failed\.push\(\{ index: si, id: batchSticky \? batchSticky\.id : undefined,/);
	});
});
