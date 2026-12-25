/**
 * A deleted node's refusal carries no hint that assumes the node exists;
 * any other refusal keeps its hint. Also the instantiate success message.
 */

import { asRegisterTool } from "./helpers/as-register-tool";
import { registerWriteTools } from "../src/core/write-tools";
import { registerSlotTools } from "../src/core/slot-tools";
import { registerFigmaAPITools } from "../src/core/figma-tools";
import { isDeletedNodeError } from "../src/core/deleted-node-hint";
import { pluginTooOldMessage } from "../src/core/plugin-minimums";
import { PLUGIN_NAME_WITH_OLD } from "../src/core/plugin-name";

const DELETED_NODE = "Node 1:2 isn't on a page: it was deleted, or it's inside a component that was deleted.";
const DELETED_COMPONENT =
	"Component 1:2 was deleted, or it's inside a component set that was deleted. Call figma_search_components for current IDs.";

describe("isDeletedNodeError", () => {
	it("matches the plugin's two refusals", () => {
		expect(isDeletedNodeError(DELETED_NODE)).toBe(true);
		expect(isDeletedNodeError(DELETED_COMPONENT)).toBe(true);
	});
	it("does not match other errors or the parentId warning", () => {
		expect(isDeletedNodeError("Node not found: 1:2")).toBe(false);
		expect(isDeletedNodeError('parentId "1:2" was deleted; instance placed on current page')).toBe(false);
	});
});

const tools: Record<string, { handler: (args: any) => Promise<any> }> = {};
const connector: Record<string, jest.Mock> = {};
const server = {
	registerTool: asRegisterTool((name: string, _d: string, _s: any, handler: any) => {
		tools[name] = { handler };
	}),
} as any;
const getConnector = async () => connector as any;
registerWriteTools(server, getConnector);
registerSlotTools(server, getConnector);
registerFigmaAPITools(
	server,
	async () => ({}) as any,
	() => "https://www.figma.com/design/abc123/Test",
	new Map(),
	undefined,
	getConnector,
);

type Row = [string, string, Record<string, unknown>, string, unknown];
const ROWS: Row[] = [
	["figma_instantiate_component", "instantiateComponent", { nodeId: "1:2" }, "hint", "Make sure the component key is correct and the " + PLUGIN_NAME_WITH_OLD + " plugin is running"],
	["figma_set_description", "setNodeDescription", { nodeId: "1:2", description: "x" }, "hint", "Make sure the node supports descriptions (components, component sets, styles)"],
	["figma_add_component_property", "addComponentProperty", { nodeId: "1:2", propertyName: "P", type: "BOOLEAN", defaultValue: true }, "hint", "Cannot add properties to variant components. Add to the parent component set instead."],
	["figma_delete_component_property", "deleteComponentProperty", { nodeId: "1:2", propertyName: "P#1:3" }, "hint", "Cannot delete VARIANT properties. BOOLEAN, TEXT, INSTANCE_SWAP, and SLOT can be deleted."],
	["figma_set_text", "setTextContent", { nodeId: "1:2", text: "x" }, "hint", "Make sure the node is a TEXT node"],
	["figma_create_child", "createChildNode", { parentId: "1:2", nodeType: "RECTANGLE" }, "hint", "Make sure the parent node supports children (frames, groups, etc.)"],
	["figma_create_slot", "createSlot", { nodeId: "1:2" }, "hint", "Target a COMPONENT node (standalone or a variant inside a COMPONENT_SET). Ensure Figma Desktop supports Slots."],
	["figma_append_to_slot", "appendToSlot", { slotId: "1:2", nodeType: "RECTANGLE" }, "hints", [
		"Use figma_get_slots on the instance to find slot IDs/names",
		"Clone instances or frames — not raw ComponentNodes",
		"SLOT properties cannot be set via figma_set_instance_properties",
	]],
	["figma_set_instance_properties", "setInstanceProperties", { nodeId: "1:2", properties: { P: true } }, "suggestions", [
		"Verify the node is a component INSTANCE (not a regular frame)",
		"Check available properties with figma_get_component first",
		"Ensure property names match exactly (case-sensitive)",
		"For TEXT properties, provide string values",
		"For BOOLEAN properties, provide true/false",
	]],
];

async function call(tool: string, method: string, args: Record<string, unknown>, error: string) {
	connector[method] = jest.fn().mockResolvedValue({ success: false, error });
	const result = await tools[tool].handler(args);
	return { result, parsed: JSON.parse(result.content[0].text) };
}

describe("a refusal that isn't about the node as it is has no hint", () => {
	for (const [tool, method, args, key, today] of ROWS) {
		it(`${tool}: no hint for a deleted node`, async () => {
			const { result, parsed } = await call(tool, method, args, DELETED_NODE);
			expect(result.isError).toBe(true);
			expect(parsed.error).toContain("was deleted");
			expect(key in parsed).toBe(false);
		});
		it(`${tool}: no hint for a deleted component`, async () => {
			const { result, parsed } = await call(tool, method, args, DELETED_COMPONENT);
			expect(result.isError).toBe(true);
			expect(parsed.error).toContain("was deleted");
			expect(key in parsed).toBe(false);
		});
		it(`${tool}: no hint for a command that was never sent`, async () => {
			const tooOld = pluginTooOldMessage("LINT_DESIGN", { tokenRolesGiven: true }, { fileName: "Design", forkPluginRevision: 3 }, null)!;
			const { result, parsed } = await call(tool, method, args, tooOld);
			expect(result.isError).toBe(true);
			expect(parsed.error).toContain("so nothing was sent");
			expect(key in parsed).toBe(false);
		});
		it(`${tool}: another error keeps its hint`, async () => {
			const { parsed } = await call(tool, method, args, "Node 1:2 is not a TEXT node");
			expect(parsed[key]).toEqual(today);
		});
	}
});

describe("figma_append_to_slot when Figma doesn't allow the node", () => {
	it("names both kinds it refuses", async () => {
		const { parsed } = await call("figma_append_to_slot", "appendToSlot", { slotId: "1:2", sourceNodeId: "1:3" }, "in appendChild: Cannot move node. Node is not allowed SLOT node");
		expect(parsed.hints).toEqual([
			"A slot doesn't take a main component: put in an instance of it.",
			"A main component's slot doesn't take an instance of that same component. An instance's slot does.",
		]);
	});
});

describe("figma_set_instance_properties with a slot's property", () => {
	const today = ROWS.find(([tool]) => tool === "figma_set_instance_properties")![4] as string[];
	it.each([
		"in setProperties: Slot component property values cannot be edited",
		// The typings' name for it.
		"in setProperties: cannotSetSlotProperty",
	])("the first suggestion names the tool that does it: %s", async (error) => {
		const { parsed } = await call("figma_set_instance_properties", "setInstanceProperties", { nodeId: "1:2", properties: { "Body#1:3": "x" } }, error);
		expect(parsed.suggestions).toEqual(["Slot content isn't a property value: put it in with figma_append_to_slot", ...today]);
	});
});

describe("figma_add_component_property's hint", () => {
	it.each([
		["SLOT", undefined, "No slot uses this property yet. Make one with figma_create_slot and shareWith, or bind a frame with figma_add_slot_property and propertyKey: give the full name above, suffix included."],
		["BOOLEAN", true, "The property name includes a unique suffix (e.g., 'Show Icon#123:456'). Use the full name for editing/deleting."],
	])("%s", async (type, defaultValue, hint) => {
		connector.addComponentProperty = jest.fn().mockResolvedValue({ success: true, propertyName: "P#1:3" });
		const result = await tools.figma_add_component_property.handler({ nodeId: "1:2", propertyName: "P", type, defaultValue });
		expect(JSON.parse(result.content[0].text)).toEqual({ success: true, message: "Component property added", propertyName: "P#1:3", hint });
	});
});

describe("figma_instantiate_component's success message", () => {
	it("a parentId fallback alone doesn't say overrides", async () => {
		connector.instantiateComponent = jest.fn().mockResolvedValue({
			success: true,
			instance: { id: "1:9" },
			warnings: ['parentId "1:5" was deleted; instance placed on current page'],
		});
		const result = await tools.figma_instantiate_component.handler({ nodeId: "1:2", parentId: "1:5" });
		const parsed = JSON.parse(result.content[0].text);
		expect(parsed.message).toBe("Component instantiated, with warnings (see warnings)");
		expect(parsed.message).not.toMatch(/overrides/);
	});
	it("no warnings says successfully", async () => {
		connector.instantiateComponent = jest.fn().mockResolvedValue({ success: true, instance: { id: "1:9" } });
		const result = await tools.figma_instantiate_component.handler({ nodeId: "1:2" });
		expect(JSON.parse(result.content[0].text).message).toBe("Component instantiated successfully");
	});
});

describe("figma_arrange_component_set", () => {
	it("flags a refusal the script returns as { error } as an error", async () => {
		const message = "The component set is from a library, so it can't be arranged in this file.";
		connector.executeCodeViaUI = jest.fn().mockResolvedValue({ success: true, result: { error: message } });
		const result = await tools.figma_arrange_component_set.handler({ componentSetId: "1:2" });
		expect(result.isError).toBe(true);
		expect(JSON.parse(result.content[0].text).error).toBe(message);
	});
	it("does not flag a success", async () => {
		connector.executeCodeViaUI = jest.fn().mockResolvedValue({ success: true, result: { success: true, variants: 2 } });
		const result = await tools.figma_arrange_component_set.handler({ componentSetId: "1:2" });
		expect(result.isError).toBeUndefined();
		expect(JSON.parse(result.content[0].text).hint).toMatch(/arranged in place/);
	});
});
