import { hintUnlessDeleted } from "./deleted-node-hint.js";
import { PLUGIN_NAME, PLUGIN_NAME_WITH_OLD } from "./plugin-name.js";
import { IS_DELETED_NODE_SOURCE } from "./deleted-node-script.js";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { fileKeyArg } from "./write-tools.js";
import { createChildLogger } from "./logger.js";
import { NODE_LOOKUP_TIMEOUT_MS } from "./figma-timeout-error.js";

const logger = createChildLogger({ component: "slot-tools" });

/** The plugin's node object for a layer keeps the type it had when the plugin started. */
export const REOPEN_NOTE = `This layer became a slot after ${PLUGIN_NAME} was opened, so Figma can't report its limits or reset it yet. Close ${PLUGIN_NAME} in this file and run it again.`;

const SLOT_LAYOUT_MODES = ["NONE", "HORIZONTAL", "VERTICAL"] as const;
const SLOT_CHILD_NODE_TYPES = [
	"FRAME",
	"RECTANGLE",
	"ELLIPSE",
	"TEXT",
	"LINE",
	"POLYGON",
	"STAR",
	"VECTOR",
] as const;

const preferredValueSchema = z.object({
	type: z.enum(["COMPONENT", "COMPONENT_SET"]).describe("Type of preferred value"),
	key: z.string().describe("Component or component set key"),
});

/** What a new slot's property means for variant switches. Undefined when the plugin says nothing about sharing, as for a standalone component. */
function sharingNote(slot: { propertyKey?: string; shared?: boolean } | undefined): string | undefined {
	if (slot?.shared === undefined) return undefined;
	return slot.shared
		? `This slot uses the property "${slot.propertyKey}", which was there already. An instance keeps what's in it when it switches between variants whose slots use that property.`
		: `This slot has a property of its own, "${slot.propertyKey}". An instance that switches to a variant without a slot on it loses what was in the slot. To share it, call figma_create_slot on the other variants with shareWith set to that key.`;
}

/**
 * Register MCP tools for Figma Slots (open beta).
 * Requires Desktop Bridge and a Figma Desktop version with SlotNode API support.
 */
export function registerSlotTools(
	server: McpServer,
	getDesktopConnector: (fileKey?: string) => Promise<any>,
): void {
	server.registerTool(
		"figma_create_slot",
		{
			description: `Create a SlotNode inside a component using createSlot(). Automatically creates a linked SLOT component property named after the slot (renaming the slot renames the property). Slots are freeform drop zones for instance content — more flexible than INSTANCE_SWAP. Works on standalone COMPONENTs and variant COMPONENTs inside a COMPONENT_SET. On a variant, the slot shares the set's slot property of the same name, so an instance keeps its content when it switches variant; shareWith picks a property by its key. GRID layout is not allowed on slots. Requires the ${PLUGIN_NAME} plugin.`,
			inputSchema: z.object({
				fileKey: fileKeyArg,
				nodeId: z
					.string()
					.describe("The COMPONENT node ID to add a slot to"),
				name: z
					.string()
					.optional()
					.describe("Slot layer name (e.g. 'Content', 'Footer')"),
				width: z
					.number()
					.optional()
					.describe("Initial slot width in pixels"),
				height: z
					.number()
					.optional()
					.describe("Initial slot height in pixels"),
				layoutMode: z
					.enum(SLOT_LAYOUT_MODES)
					.optional()
					.describe("Auto-layout mode for the slot (GRID is not supported)"),
				shareWith: z
					.string()
					.optional()
					.describe("The key of a SLOT property this slot should share, such as 'Content#12:34' (from figma_get_slots). Without it, a variant shares the set's slot property of the same name."),
			}),
		},
		async ({ fileKey, nodeId, name, width, height, layoutMode, shareWith }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.createSlot(nodeId, {
					name,
					width,
					height,
					layoutMode,
					shareWith,
				});

				if (!result.success) {
					throw new Error(result.error || "Failed to create slot");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								success: true,
								slot: result.slot,
								note: sharingNote(result.slot),
								hint: "Use figma_get_slots to inspect slots. Populate instance slots with figma_append_to_slot (not figma_set_instance_properties).",
							}),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "figma_create_slot failed");
				const errorText = error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								error: errorText,
								hint: hintUnlessDeleted(errorText, "Target a COMPONENT node (standalone or a variant inside a COMPONENT_SET). Ensure Figma Desktop supports Slots."),
							}),
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		"figma_get_slots",
		{
			description: `List SlotNode children on a component, component set, or instance. Returns slot IDs, names, property keys, dimensions, and current child nodes. Use on instances before figma_append_to_slot to discover slot names/IDs. On an instance, each slot also has limitViolations, the limits its content breaks, or needsReopen when Figma can't say yet.`,
			inputSchema: z.object({
				fileKey: fileKeyArg,
				nodeId: z
					.string()
					.describe("COMPONENT, COMPONENT_SET, or INSTANCE node ID"),
			}),
		},
		async ({ fileKey, nodeId }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.getSlots(nodeId);

				if (!result.success) {
					throw new Error(result.error || "Failed to get slots");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								success: true,
								...(result.data ?? {}),
								note: result.data?.slots?.some((slot: { needsReopen?: boolean }) => slot.needsReopen) ? REOPEN_NOTE : undefined,
							}),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "figma_get_slots failed");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								error: error instanceof Error ? error.message : String(error),
								hint: "Ensure the node is a component or instance with slots, and the " + PLUGIN_NAME_WITH_OLD + " plugin is connected.",
							}),
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		"figma_append_to_slot",
		{
			description: `Add content to a slot on a component instance. Clones sourceNodeId into the slot, or creates a new node (nodeType). SLOT content cannot be set via figma_set_instance_properties — use this tool instead. Widgets, stickies, and raw ComponentNodes cannot be appended to slots.`,
			inputSchema: z.object({
				fileKey: fileKeyArg,
				slotId: z
					.string()
					.optional()
					.describe("Direct SlotNode ID (from figma_get_slots)"),
				instanceId: z
					.string()
					.optional()
					.describe("Instance ID — use with slotName when slotId is unknown"),
				slotName: z
					.string()
					.optional()
					.describe("Slot layer name on the instance (e.g. 'Content')"),
				sourceNodeId: z
					.string()
					.optional()
					.describe("Node to clone into the slot (default: clone=true)"),
				nodeType: z
					.enum(SLOT_CHILD_NODE_TYPES)
					.optional()
					.describe("Create a new node in the slot instead of cloning"),
				properties: z
					.record(z.string(), z.union([z.string(), z.number()]))
					.optional()
					.describe("Properties for created nodes: name, text, width, height"),
				clone: z
					.boolean()
					.optional()
					.default(true)
					.describe("When using sourceNodeId, clone the node (default true). Set false to move."),
				clearExisting: z
					.boolean()
					.optional()
					.default(false)
					.describe("Remove existing slot children before appending"),
			}),
		},
		async ({ fileKey, ...args }) => {
			try {
				if (!args.slotId && !(args.instanceId && args.slotName)) {
					throw new Error("Provide slotId OR (instanceId + slotName)");
				}
				if (!args.sourceNodeId && !args.nodeType) {
					throw new Error("Provide sourceNodeId (clone into slot) or nodeType (create new content)");
				}

				const connector = await getDesktopConnector(fileKey);
				const result = await connector.appendToSlot(args);

				if (!result.success) {
					throw new Error(result.error || "Failed to append to slot");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								success: true,
								slot: result.slot,
								appendedNode: result.appendedNode,
								hint: "Use figma_capture_screenshot to verify slot content visually.",
							}),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "figma_append_to_slot failed");
				const errorText = error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								error: errorText,
								hints: hintUnlessDeleted(errorText, [
									"Use figma_get_slots on the instance to find slot IDs/names",
									"Clone instances or frames — not raw ComponentNodes",
									"SLOT properties cannot be set via figma_set_instance_properties",
								]),
							}),
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		"figma_reset_slot",
		{
			description: `Reset a slot on a component instance to its default (empty) state from the main component. Uses SlotNode.resetSlot().`,
			inputSchema: z.object({
				fileKey: fileKeyArg,
				slotId: z
					.string()
					.optional()
					.describe("Direct SlotNode ID"),
				instanceId: z
					.string()
					.optional()
					.describe("Instance ID — use with slotName when slotId is unknown"),
				slotName: z
					.string()
					.optional()
					.describe("Slot layer name on the instance"),
			}),
		},
		async ({ fileKey, slotId, instanceId, slotName }) => {
			try {
				if (!slotId && !(instanceId && slotName)) {
					throw new Error("Provide slotId OR (instanceId + slotName)");
				}

				const connector = await getDesktopConnector(fileKey);
				const result = await connector.resetSlot({ slotId, instanceId, slotName });

				if (!result.success) {
					throw new Error(result.error || "Failed to reset slot");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								success: true,
								slot: result.slot,
							}),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "figma_reset_slot failed");
				const errorText = error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								error: errorText,
								hint: errorText.includes("became a slot after the plugin was opened") ? REOPEN_NOTE : undefined,
							}),
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		"figma_add_slot_property",
		{
			description: `Manually add a SLOT component property and bind it to an existing frame (alternative to figma_create_slot). The frame must be a direct child of the component, must not use GRID layout, and must not be nested inside another slot. Supports description and preferredValues.`,
			inputSchema: z.object({
				fileKey: fileKeyArg,
				nodeId: z.string().describe("COMPONENT or COMPONENT_SET node ID"),
				propertyName: z.string().describe("Slot property name (e.g. 'Content')"),
				frameNodeId: z
					.string()
					.describe("Frame node ID to bind as the slot content area"),
				description: z
					.string()
					.optional()
					.describe("Slot property description (SLOT-only)"),
				preferredValues: z
					.array(preferredValueSchema)
					.optional()
					.describe("Preferred components for slot content (SLOT-only)"),
			}),
		},
		async ({ fileKey, nodeId, propertyName, frameNodeId, description, preferredValues }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const code = `${IS_DELETED_NODE_SOURCE}
const component = await figma.getNodeByIdAsync(${JSON.stringify(nodeId)});
if (component && isDeletedNode(component)) {
  throw new Error('Node ' + ${JSON.stringify(nodeId)} + " isn't on a page: it was deleted, or it's inside a component that was deleted.");
}
if (!component || (component.type !== 'COMPONENT' && component.type !== 'COMPONENT_SET')) {
  throw new Error('Node must be COMPONENT or COMPONENT_SET');
}
const frame = await figma.getNodeByIdAsync(${JSON.stringify(frameNodeId)});
if (frame && isDeletedNode(frame)) {
  throw new Error('Node ' + ${JSON.stringify(frameNodeId)} + " isn't on a page: it was deleted, or it's inside a component that was deleted.");
}
if (!frame || frame.type !== 'FRAME') {
  throw new Error('frameNodeId must be a FRAME node');
}
// For a COMPONENT the frame must be its direct child. For a COMPONENT_SET the
// property lives on the set but the frame lives inside a variant COMPONENT —
// accept a frame whose parent is a variant of this set.
const directChild = frame.parent === component;
const variantChild = component.type === 'COMPONENT_SET' &&
  frame.parent && frame.parent.type === 'COMPONENT' && frame.parent.parent === component;
if (!directChild && !variantChild) {
  throw new Error(component.type === 'COMPONENT_SET'
    ? 'Frame must be a direct child of one of the set\\'s variant components'
    : 'Frame must be a direct child of the component');
}
if (frame.layoutMode === 'GRID') {
  throw new Error('GRID layoutMode is not allowed on slot frames');
}
const options = {};
${description ? `options.description = ${JSON.stringify(description)};` : ""}
${preferredValues ? `options.preferredValues = ${JSON.stringify(preferredValues)};` : ""}
const propKey = component.addComponentProperty(${JSON.stringify(propertyName)}, 'SLOT', '', Object.keys(options).length ? options : undefined);
// Merge — assigning a fresh object would wipe the frame's existing bindings
// (e.g. a BOOLEAN property driving 'visible').
frame.componentPropertyReferences = Object.assign({}, frame.componentPropertyReferences, { slotContentId: propKey });
return { propertyKey: propKey, frameId: frame.id, frameName: frame.name };
`;
				const result = await connector.executeCodeViaUI(code, NODE_LOOKUP_TIMEOUT_MS);

				if (!result.success) {
					throw new Error(result.error || "Failed to add slot property");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								success: true,
								result: result.result,
								hint: "Prefer figma_create_slot() for new slots — it creates the SlotNode and property automatically.",
							}),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "figma_add_slot_property failed");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								error: error instanceof Error ? error.message : String(error),
							}),
						},
					],
					isError: true,
				};
			}
		},
	);
}
