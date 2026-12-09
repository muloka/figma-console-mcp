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

/** `ids`: the message fields that carry the node's ID (default `nodeId`). */
type RowOptions = { ids?: string[]; sections?: string[]; globals?: Record<string, unknown> };

const SLOT_SECTIONS = ["live-node", "resolve-slot-node"];

const SLIDES = { __editorType: "slides" };
const SLIDE_WRITES = [
	"DELETE_SLIDE",
	"DUPLICATE_SLIDE",
	"SET_SLIDE_TRANSITION",
	"FOCUS_SLIDE",
	"SKIP_SLIDE",
	"SET_SLIDE_BACKGROUND",
	"ADD_TEXT_TO_SLIDE",
	"ADD_SHAPE_TO_SLIDE",
];
const SLIDE_READS = ["GET_SLIDE_CONTENT", "GET_SLIDE_TRANSITION"];
const SLIDE_FIELDS: Record<string, Record<string, unknown>> = {
	SET_SLIDE_TRANSITION: { style: "DISSOLVE" },
	SKIP_SLIDE: { skip: true },
	SET_SLIDE_BACKGROUND: { color: "#FF0000" },
	ADD_TEXT_TO_SLIDE: { text: "t" },
	ADD_SHAPE_TO_SLIDE: { shapeType: "RECTANGLE" },
};

const HANDLERS: Array<[string, string, Record<string, unknown>, RowOptions?]> = [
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
	["CREATE_CHILD_NODE", "FRAME", { nodeType: "RECTANGLE", properties: {} }, { ids: ["parentId"] }],
	["ADD_COMPONENT_PROPERTY", "COMPONENT", { propertyName: "p", propertyType: "BOOLEAN", defaultValue: true }],
	["EDIT_COMPONENT_PROPERTY", "COMPONENT", { propertyName: "p", newValue: { name: "q" } }],
	["DELETE_COMPONENT_PROPERTY", "COMPONENT", { propertyName: "p" }],
	["CREATE_SLOT", "COMPONENT", {}],
	["SET_INSTANCE_PROPERTIES", "INSTANCE", { properties: { p: true } }],
	[
		"CREATE_CONNECTOR",
		"SHAPE_WITH_TEXT",
		{},
		{ ids: ["startNodeId", "endNodeId"], globals: { __editorType: "figjam" } },
	],
	["RESET_SLOT", "SLOT", {}, { ids: ["slotId"], sections: SLOT_SECTIONS }],
	["APPEND_TO_SLOT", "SLOT", { nodeType: "RECTANGLE" }, { ids: ["slotId"], sections: SLOT_SECTIONS }],
	...SLIDE_WRITES.map(
		(type) => [type, "SLIDE", SLIDE_FIELDS[type] ?? {}, { ids: ["slideId"], globals: SLIDES }] as [string, string, Record<string, unknown>, RowOptions],
	),
];

describe("node handlers refuse a node that isn't in the document", () => {
	const rows = HANDLERS.flatMap(([type, nodeType, fields, options]) =>
		Object.entries(nodeCases(nodeType)).map(([name]) => [type, name, nodeType, fields, options ?? {}] as const),
	);
	it.each(rows)("%s with %s", async (type, name, nodeType, fields, options) => {
		const { node, expected } = nodeCases(nodeType)[name];
		const ids = Object.fromEntries((options.ids ?? ["nodeId"]).map((field) => [field, "1:2"]));
		const figma = {
			getNodeByIdAsync: async () => node,
			createText: jest.fn(() => nodeCases("TEXT").live.node),
			createEllipse: jest.fn(() => nodeCases("ELLIPSE").live.node),
			viewport: {},
			createRectangle: jest.fn(() => nodeCases("RECTANGLE").live.node),
			createFrame: jest.fn(() => nodeCases("FRAME").live.node),
			createConnector: jest.fn(() => ({ id: "c:1", type: "CONNECTOR", name: "Connector", text: {} })),
			currentPage: { appendChild: jest.fn() },
			mixed: Symbol("mixed"),
			loadFontAsync: async () => {},
		};
		const sent = await runHandler(type, {
			msg: { ...ids, ...fields },
			figma,
			sections: options.sections,
			globals: { loadFontsForNode: async () => {}, loadFontWithFallback: async () => ({}), ...options.globals },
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

	it("a deleted connector end is refused before anything is created", async () => {
		const nodes: Record<string, unknown> = {
			"1:1": nodeCases("STICKY", "1:1").live.node,
			"1:2": nodeCases("STICKY").deletedComponent.node,
		};
		const createConnector = jest.fn();
		const sent = await runHandler("CREATE_CONNECTOR", {
			msg: { startNodeId: "1:1", endNodeId: "1:2" },
			figma: { getNodeByIdAsync: async (id: string) => nodes[id] ?? null, createConnector },
			globals: { __editorType: "figjam" },
		});
		expect(sent).toHaveLength(1);
		expect(sent[0].success).toBe(false);
		expect(sent[0].error).toMatch(/was deleted/);
		expect(createConnector).not.toHaveBeenCalled();
	});
});

/** A lookup where each ID resolves to its entry, and any other ID to null. */
const lookupOf =
	(nodes: Record<string, unknown>) =>
	async (id: string): Promise<unknown> =>
		nodes[id] ?? null;

const deletedComponent = () => nodeCases("COMPONENT").deletedComponent.node;

function componentSetFigma(nodes: Record<string, unknown>) {
	return {
		getNodeByIdAsync: lookupOf(nodes),
		combineAsVariants: jest.fn((variants: any[], parent: any) => ({
			id: "SET:1",
			name: "Set",
			key: "set-key",
			x: 0,
			y: 0,
			width: 10,
			height: 10,
			parent,
			children: variants,
			componentPropertyDefinitions: {},
		})),
		currentPage: { id: "0:1", type: "PAGE", selection: [] as unknown[] },
		viewport: { scrollAndZoomIntoView: () => {} },
	};
}

describe("every ID a handler resolves", () => {
	it("APPEND_TO_SLOT refuses a deleted sourceNodeId", async () => {
		const slot = nodeCases("SLOT", "1:1").live.node;
		const sent = await runHandler("APPEND_TO_SLOT", {
			msg: { slotId: "1:1", sourceNodeId: "1:2" },
			figma: { getNodeByIdAsync: lookupOf({ "1:1": slot, "1:2": deletedComponent() }) },
			sections: SLOT_SECTIONS,
		});
		expect(sent).toHaveLength(1);
		expect(sent[0].success).toBe(false);
		expect(sent[0].error).toMatch(/was deleted/);
		expect(slot.appendChild).not.toHaveBeenCalled();
	});

	it("RESET_SLOT refuses a deleted instanceId", async () => {
		const sent = await runHandler("RESET_SLOT", {
			msg: { instanceId: "1:2", slotName: "Content" },
			figma: { getNodeByIdAsync: lookupOf({ "1:2": deletedComponent() }) },
			sections: SLOT_SECTIONS,
		});
		expect(sent).toHaveLength(1);
		expect(sent[0].success).toBe(false);
		expect(sent[0].error).toMatch(/was deleted/);
	});

	it("CREATE_COMPONENT_SET refuses a deleted entry of componentIds, and restores the renames before it", async () => {
		const first = nodeCases("COMPONENT", "1:1").live.node;
		const figma = componentSetFigma({ "1:1": first, "1:2": deletedComponent() });
		const sent = await runHandler("CREATE_COMPONENT_SET", {
			msg: { componentIds: ["1:1", "1:2"], variantProperties: [{ State: "a" }, { State: "b" }] },
			figma,
		});
		expect(sent).toHaveLength(1);
		expect(sent[0].success).toBe(false);
		expect(sent[0].error).toMatch(/was deleted/);
		expect(first.name).toBe("Node");
		expect(figma.combineAsVariants).not.toHaveBeenCalled();
	});

	it("CREATE_COMPONENT_SET puts the set on the current page when parentId was deleted", async () => {
		const figma = componentSetFigma({ "1:1": nodeCases("COMPONENT", "1:1").live.node, "1:2": deletedComponent() });
		const sent = await runHandler("CREATE_COMPONENT_SET", {
			msg: { componentIds: ["1:1"], variantProperties: [{ State: "a" }], parentId: "1:2" },
			figma,
		});
		expect(sent).toHaveLength(1);
		expect(sent[0].success).toBe(true);
		expect(sent[0].data.warnings.join(";")).toMatch(/was deleted; created on the current page instead/);
		expect(figma.combineAsVariants.mock.calls[0][1]).toBe(figma.currentPage);
		expect(sent[0].data.componentSet.parentId).toBe("0:1");
	});
});

describe("INSTANTIATE_COMPONENT", () => {
	const instanceFake = () => ({
		id: "I:1",
		name: "Instance",
		x: 0,
		y: 0,
		width: 10,
		height: 10,
		resize: jest.fn(),
		setProperties: jest.fn(),
	});
	/** The node, made instanceable with a `createInstance` mock. */
	const instanceable = (node: any) => Object.assign(node, { createInstance: jest.fn(instanceFake) });

	/** A COMPONENT_SET with no parent, and its two variants. */
	function deletedSet() {
		const set: any = { ...nodeCases("COMPONENT_SET", "9:1").live.node, name: "Button", parent: null };
		set.children = ["Size=S", "Size=L"].map((name, i) =>
			instanceable({ ...nodeCases("COMPONENT", `9:${i + 2}`).live.node, name, parent: set }),
		);
		return set;
	}

	const run = (nodes: Record<string, unknown>, msg: Record<string, unknown>) =>
		runHandler("INSTANTIATE_COMPONENT", {
			msg,
			figma: { getNodeByIdAsync: lookupOf(nodes) },
			globals: { loadFontsForNode: async () => {} },
		});

	function expectRefused(sent: any[]) {
		expect(sent).toHaveLength(1);
		expect(sent[0].success).toBe(false);
		expect(sent[0].error).toMatch(/was deleted/);
		expect(sent[0].error).toMatch(/figma_search_components/);
	}

	it("refuses a deleted component", async () => {
		const component = instanceable(deletedComponent());
		expectRefused(await run({ "1:2": component }, { nodeId: "1:2" }));
		expect(component.createInstance).not.toHaveBeenCalled();
	});

	it("refuses a deleted set, with and without a variant", async () => {
		const set = deletedSet();
		expectRefused(await run({ "9:1": set }, { nodeId: "9:1" }));
		expectRefused(await run({ "9:1": set }, { nodeId: "9:1", variant: { Size: "L" } }));
		for (const variant of set.children) expect(variant.createInstance).not.toHaveBeenCalled();
	});

	it("refuses a variant of a deleted set", async () => {
		const variant = deletedSet().children[1];
		expectRefused(await run({ "9:3": variant }, { nodeId: "9:3" }));
		expect(variant.createInstance).not.toHaveBeenCalled();
	});

	it("instances a library component by nodeId", async () => {
		const library = instanceable(nodeCases("COMPONENT").libraryComponent.node);
		const sent = await run({ "1:2": library }, { nodeId: "1:2" });
		expect(sent).toHaveLength(1);
		expect(sent[0].success).toBe(true);
		expect(library.createInstance).toHaveBeenCalledTimes(1);
	});

	it("a deleted parentId falls back to the page", async () => {
		const component = instanceable(nodeCases("COMPONENT", "1:1").live.node);
		const parent = deletedComponent();
		const sent = await run({ "1:1": component, "1:2": parent }, { nodeId: "1:1", parentId: "1:2" });
		expect(sent).toHaveLength(1);
		expect(sent[0].success).toBe(true);
		expect(sent[0].warnings.join(";")).toMatch(/was deleted; instance placed on current page/);
		expect(parent.appendChild).not.toHaveBeenCalled();
	});
});

describe("slide handlers", () => {
	const slideFigma = (node: unknown) => ({ getNodeByIdAsync: async () => node, mixed: Symbol("mixed") });
	const run = (type: string, node: unknown) =>
		runHandler(type, { msg: { slideId: "9:9", ...SLIDE_FIELDS[type] }, figma: slideFigma(node), globals: SLIDES });

	it.each([...SLIDE_WRITES, ...SLIDE_READS])("%s: a missing slide says not found", async (type) => {
		const sent = await run(type, null);
		expect(sent).toHaveLength(1);
		expect(sent[0].error).toBe("Slide not found: 9:9");
	});

	it.each([...SLIDE_WRITES, ...SLIDE_READS])("%s: a node of another type is not a slide", async (type) => {
		const sent = await run(type, nodeCases("FRAME", "9:9").live.node);
		expect(sent).toHaveLength(1);
		expect(sent[0].error).toBe("Node 9:9 is not a SLIDE");
	});
});
