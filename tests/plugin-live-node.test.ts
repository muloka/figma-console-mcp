/**
 * The plugin's shared deleted-node lookup (#45), and the node handlers that use it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { branchNames, nodeCases, runHandler, sliceHandler } from "./helpers/plugin-handlers";
import { sliceSection } from "./helpers/plugin-sections";

const codeJs = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "code.js"), "utf8");

const SRC = [
	"figma.ui.onmessage = async (msg) => {",
	"  // message-handlers:begin",
	"  if (msg.type === 'A') {",
	"    a();",
	"  }",
	"  else if (msg.type === 'B') {",
	"    b1();",
	"  }",
	"  else if (msg.type === 'B') {",
	"    b2();",
	"  }",
	"  else if (msg.type === 'C') {",
	"    c();",
	"  }",
	"  // message-handlers:end",
	"};",
].join("\n");

describe("sliceHandler", () => {
	it("throws for a missing head and a repeated one", () => {
		expect(() => sliceHandler("D", SRC)).toThrow();
		expect(() => sliceHandler("B", SRC)).toThrow();
	});

	it("returns the branch alone, ending at the next branch or the end marker", () => {
		const a = sliceHandler("A", SRC);
		expect(a).toContain("a();");
		expect(a).not.toContain("b1();");
		const c = sliceHandler("C", SRC);
		expect(c).toContain("c();");
		expect(c).not.toContain("message-handlers:end");
	});

	it("throws when the last branch has no end marker", () => {
		expect(() => sliceHandler("C", SRC.replace("  // message-handlers:end\n", ""))).toThrow();
	});

	it("slices the first and the last branch of the real code.js", () => {
		expect(sliceHandler("EXECUTE_CODE")).toContain("EXECUTE_CODE");
		expect(sliceHandler("ADD_SHAPE_TO_SLIDE")).toContain("ADD_SHAPE_TO_SLIDE");
		const names = branchNames();
		expect(names).toContain("EXECUTE_CODE");
		expect(names).toContain("ADD_SHAPE_TO_SLIDE");
		expect(names[0]).toBe("EXECUTE_CODE");
	});
});

const CASES = Object.entries(nodeCases("FRAME")).map(([name, c]) => [name, c.expected] as const);

describe("isDeletedNode", () => {
	const run = new Function("node", sliceSection(codeJs, "live-node") + "\nreturn isDeletedNode(node);");
	it.each(CASES)("%s is %s", (name, expected) => {
		expect(run(nodeCases("FRAME")[name].node)).toBe(expected === "deleted");
	});
});

describe("getLiveNodeAsync", () => {
	const lookup = (node: unknown) =>
		new Function(
			"figma",
			sliceSection(codeJs, "live-node") + "\nreturn getLiveNodeAsync('1:2');",
		)({ getNodeByIdAsync: async () => node });

	it("never calls a null lookup deleted", async () => {
		expect(await lookup(null)).toEqual({ node: null, deleted: false });
	});
	it("reports a deleted component", async () => {
		expect(await lookup(nodeCases("FRAME").deletedComponent.node)).toEqual({ node: null, deleted: true });
	});
	it("returns a live node", async () => {
		const live = nodeCases("FRAME").live.node;
		const result = await lookup(live);
		expect(result.deleted).toBe(false);
		expect(result.node).toBe(live);
	});
});

const HANDLERS: Array<[string, string, Record<string, unknown>]> = [
	["CLONE_NODE", "RECTANGLE", {}],
	["DELETE_NODE", "RECTANGLE", {}],
	["MOVE_NODE", "RECTANGLE", { x: 1, y: 2 }],
	["RENAME_NODE", "RECTANGLE", { newName: "x" }],
	["RESIZE_NODE", "RECTANGLE", { width: 5, height: 5 }],
	["SET_NODE_OPACITY", "RECTANGLE", { opacity: 0.5 }],
	["SET_NODE_CORNER_RADIUS", "RECTANGLE", { radius: 4 }],
	["SET_ANNOTATIONS", "RECTANGLE", { annotations: [{ label: "a" }] }],
	["SET_NODE_DESCRIPTION", "COMPONENT", { description: "d" }],
	["SET_TEXT_CONTENT", "TEXT", { text: "t" }],
	["CREATE_CHILD_NODE", "FRAME", { nodeType: "RECTANGLE", properties: {} }],
];

describe("node handlers refuse a node that isn't in the document", () => {
	const rows = HANDLERS.flatMap(([type, nodeType, fields]) =>
		Object.entries(nodeCases(nodeType)).map(([name]) => [type, name, nodeType, fields] as const),
	);
	it.each(rows)("%s with %s", async (type, name, nodeType, fields) => {
		const { node, expected } = nodeCases(nodeType)[name];
		const idField = type === "CREATE_CHILD_NODE" ? "parentId" : "nodeId";
		const figma = {
			getNodeByIdAsync: async () => node,
			createRectangle: jest.fn(() => nodeCases("RECTANGLE").live.node),
			createFrame: jest.fn(() => nodeCases("FRAME").live.node),
			currentPage: { appendChild: jest.fn() },
			mixed: Symbol("mixed"),
			loadFontAsync: async () => {},
		};
		const sent = await runHandler(type, {
			msg: { [idField]: "1:2", ...fields },
			figma,
			globals: { loadFontsForNode: async () => {} },
		});
		expect(sent).toHaveLength(1);
		if (expected === "deleted") {
			expect(sent[0].success).toBe(false);
			expect(sent[0].error).toMatch(/isn't on a page: it was deleted/);
		} else if (sent[0].error) {
			expect(sent[0].error).not.toMatch(/was deleted/);
			expect(sent[0].error).not.toMatch(/not found/);
		}
	});

	it("a missing node keeps its message", async () => {
		const sent = await runHandler("RENAME_NODE", {
			msg: { nodeId: "1:2", newName: "x" },
			figma: { getNodeByIdAsync: async () => null },
		});
		expect(sent[0].error).toBe("Node not found: 1:2");
	});

	it("CREATE_CHILD_NODE creates nothing under a deleted parent", async () => {
		const createRectangle = jest.fn();
		const sent = await runHandler("CREATE_CHILD_NODE", {
			msg: { parentId: "1:2", nodeType: "RECTANGLE", properties: {} },
			figma: { getNodeByIdAsync: async () => nodeCases("FRAME").deletedComponent.node, createRectangle },
		});
		expect(sent[0].success).toBe(false);
		expect(createRectangle).not.toHaveBeenCalled();
	});

	it("SET_IMAGE_FILL skips a deleted node and fills the rest", async () => {
		const live = (id: string) => nodeCases("RECTANGLE", id).live.node;
		const nodes: Record<string, unknown> = {
			"1:1": live("1:1"),
			"1:2": nodeCases("RECTANGLE").deletedComponent.node,
			"1:3": live("1:3"),
		};
		const sent = await runHandler("SET_IMAGE_FILL", {
			msg: { nodeIds: ["1:1", "1:2", "1:3"], imageBytes: [1, 2, 3] },
			figma: { getNodeByIdAsync: async (id: string) => nodes[id], createImage: () => ({ hash: "h" }) },
		});
		expect(sent[0]).toMatchObject({ success: true, updatedCount: 2 });
		expect(sent[0].warnings.join(";")).toContain('node "1:2" was deleted');
	});
});
