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

/** A new slot property next to one of the same name, which is what #62 was: a slot in each variant, each with its own property. */
function sameNameNote(name: string | undefined, key: string, sameName: string[] | undefined): string | undefined {
	if (!sameName?.length) return undefined;
	const others = sameName.map((k) => `"${k}"`).join(", ");
	return `There was already a slot property named "${name}" here: ${others}. This frame is on a new one, "${key}", and an instance doesn't carry a slot's content from one to the other when it switches variant. If they're the same slot, delete the new property with figma_delete_component_property, then call this again with propertyKey.`;
}

interface FilledSlot {
	inInstance?: boolean;
	needsReopen?: boolean;
	notRemoved?: Array<{ id: string; error: string }>;
	/** Why none of the old layers could be found. */
	notCleared?: string;
}

/** What an append did to an instance's slot. Undefined for a main component's, which follows nothing. */
function appendNote(slot: FilledSlot | undefined): string | undefined {
	if (!slot?.inInstance) return undefined;
	const stopped =
		"This slot no longer follows its main component's: what's in it stays when the main slot changes, and when the instance switches to a variant whose slot uses the same property. figma_reset_slot brings the main slot's content back and drops this edit.";
	return slot.needsReopen ? `${stopped} ${REOPEN_NOTE}` : stopped;
}

function notRemovedWarning(slot: FilledSlot | undefined): string | undefined {
	if (slot?.notCleared) return `The new content is in, but the old layers are still there, because Figma couldn't list them: ${slot.notCleared.replace(/\.$/, "")}. Find them with figma_get_slots, and remove them with figma_delete_node.`;
	if (!slot?.notRemoved?.length) return undefined;
	const ids = slot.notRemoved.map(({ id }) => id).join(", ");
	return `The new content is in, but ${slot.notRemoved.length} of the old layers couldn't be removed: ${ids}. Remove them by hand, or with figma_delete_node.`;
}

/*
 * The two ends of figma_add_slot_property's script. `owner` holds the
 * properties, `frame` is the layer, and `bindFrame(key)` links the two.
 */
function newPropertyScript(name: string, description?: string, preferredValues?: unknown[]): string {
	return `const options = {};
${description ? `options.description = ${JSON.stringify(description)};` : ""}
${preferredValues ? `options.preferredValues = ${JSON.stringify(preferredValues)};` : ""}
const key = owner.addComponentProperty(${JSON.stringify(name)}, 'SLOT', '', Object.keys(options).length ? options : undefined);
try {
  bindFrame(key);
} catch (error) {
  // Figma refuses some frames, such as one that holds a slot. The property goes again.
  try {
    owner.deleteComponentProperty(key);
  } catch (e) {
    throw new Error(String((error && error.message) || error) + ' The new property "' + key + '" couldn\\'t be deleted again.');
  }
  throw error;
}
// Other slot properties with this name. The frame is a slot by now, so a read
// that throws can't undo that.
let sameName = [];
try {
  const definitions = owner.componentPropertyDefinitions;
  sameName = Object.keys(definitions).filter((k) => k !== key && definitions[k].type === 'SLOT' && k.replace(/#[^#]*$/, '') === ${JSON.stringify(name)});
} catch (e) {}
return { propertyKey: key, frameId: frame.id, frameName: frame.name, shared: false, sameName };
`;
}

function joinPropertyScript(propertyKey: string): string {
	return `const key = ${JSON.stringify(propertyKey)};
const definitions = owner.componentPropertyDefinitions;
const keys = Object.keys(definitions);
const slotKeysHere = ' Slot properties here: ' + (keys.filter((k) => definitions[k].type === 'SLOT').join(', ') || '(none)') + '.';
if (!keys.includes(key)) {
  throw new Error('There\\'s no property "' + key + '" here.' + slotKeysHere);
}
if (definitions[key].type !== 'SLOT') {
  throw new Error('"' + key + '" is a ' + definitions[key].type + ' property, not a SLOT.' + slotKeysHere);
}
// What Figma does with two slots on one property in one component isn't known.
// A nested instance's slot belongs to that instance.
const isNested = (slot) => {
  for (let n = slot.parent; n; n = n.parent) if (n.type === 'INSTANCE') return true;
  return false;
};
const taken = frame.parent
  .findAllWithCriteria({ types: ['SLOT'] })
  .find((slot) => (slot.componentPropertyReferences || {}).slotContentId === key && !isNested(slot));
if (taken) {
  throw new Error('This component already has a slot on "' + key + '": ' + taken.id + '.');
}
bindFrame(key);
return { propertyKey: key, frameId: frame.id, frameName: frame.name, shared: true };
`;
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
								hint: errorText.startsWith("Node must be a COMPONENT") ? "Target a COMPONENT node (standalone or a variant inside a COMPONENT_SET)." : undefined,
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
			description: `List SlotNode children on a component, component set, or instance. Returns slot IDs, names, property keys, dimensions, and current child nodes. Use on instances before figma_append_to_slot to discover slot names/IDs. On an instance, each slot also has limitViolations, the limits its content breaks, or needsReopen when Figma can't say yet. A slot inside a nested instance also has nestedInstanceId and nestedInstanceName: to use it by name, give that ID as instanceId.`,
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
			description: `Add content to a slot, on an instance or on a main component. Clones sourceNodeId into the slot, or creates a new node (nodeType). SLOT content cannot be set via figma_set_instance_properties — use this tool instead. Widgets, stickies, and raw ComponentNodes cannot be appended to slots. clone: false moves the node, unless it or a layer in it is linked to a component property.`,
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
					.describe("Replace what's in the slot. The old layers go once the new content is in, so a refused append leaves the slot as it was."),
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
								note: appendNote(result.slot),
								warning: notRemovedWarning(result.slot),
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
								hints: hintUnlessDeleted(errorText, errorText.includes("Node is not allowed SLOT node") ? [
									"A slot doesn't take a main component: put in an instance of it.",
									"A main component's slot doesn't take an instance of that same component. An instance's slot does.",
								] : [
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
			description: `Reset a slot on an instance to the main component's slot content, dropping the instance's edits to it.`,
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
								warnings: result.warnings,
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
			description: `Turn an existing frame into a slot (alternative to figma_create_slot): add a SLOT component property and bind the frame to it, or give propertyKey to join a property the component already has, as each variant's frame should. The frame must be a direct child of the component, must not use GRID layout, must not be nested inside another slot, and must not hold a layer that's linked to a component property, since the link would be cut. A new property supports description and preferredValues.`,
			inputSchema: z.object({
				fileKey: fileKeyArg,
				nodeId: z.string().describe("COMPONENT or COMPONENT_SET node ID"),
				propertyName: z.string().optional().describe("Name for a new slot property (e.g. 'Content')"),
				propertyKey: z
					.string()
					.optional()
					.describe("The key of a SLOT property the component already has, such as 'Content#12:34'. The frame joins it, and no new property is made. Give this or propertyName."),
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
		async ({ fileKey, nodeId, propertyName, propertyKey, frameNodeId, description, preferredValues }) => {
			try {
				if ((propertyName === undefined) === (propertyKey === undefined)) {
					throw new Error("Give propertyName to make a new slot property, or propertyKey to join one the component already has. Give one of them.");
				}
				if (propertyKey !== undefined && (description !== undefined || preferredValues !== undefined)) {
					throw new Error(`description and preferredValues belong to a new property. "${propertyKey}" already exists, so leave them out.`);
				}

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
const boundTo = frame && (frame.componentPropertyReferences || {}).slotContentId;
if (boundTo) {
  throw new Error('Frame ' + frame.id + ' is already a slot, on "' + boundTo + '".');
}
// A layer whose slot property was deleted still reads SLOT until the plugin is
// opened again. To Figma it's a plain frame.
if (!frame || (frame.type !== 'FRAME' && frame.type !== 'SLOT')) {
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
// Figma cuts the links of every layer in a frame that becomes a slot, and
// doesn't say so. The frame's own links stay. So do those inside an instance,
// which belong to that instance's component. A slot in the frame is refused by
// Figma itself.
const linkedLayerIn = (node) => {
  if (node.type === 'INSTANCE') return null;
  for (const child of node.children || []) {
    const links = child.componentPropertyReferences || {};
    if (Object.keys(links).some((field) => field !== 'slotContentId' && links[field])) return child;
    const deeper = linkedLayerIn(child);
    if (deeper) return deeper;
  }
  return null;
};
const linked = linkedLayerIn(frame);
if (linked) {
  throw new Error('"' + linked.name + '" (' + linked.id + '), in this frame, is linked to a component property. Making the frame a slot would cut that link, and instances would lose what they set there. Move the layer out of the frame first, or remove its link if nothing needs it.');
}
// A set holds its variants' properties.
const owner = component.parent && component.parent.type === 'COMPONENT_SET' ? component.parent : component;
// Merge: assigning a fresh object would wipe the frame's existing bindings
// (e.g. a BOOLEAN property driving 'visible').
const bindFrame = (key) => {
  frame.componentPropertyReferences = Object.assign({}, frame.componentPropertyReferences, { slotContentId: key });
  if ((frame.componentPropertyReferences || {}).slotContentId !== key) {
    throw new Error('Figma didn\\'t link the frame to "' + key + '".');
  }
};
${propertyKey !== undefined ? joinPropertyScript(propertyKey) : newPropertyScript(propertyName as string, description, preferredValues)}`;
				const result = await connector.executeCodeViaUI(code, NODE_LOOKUP_TIMEOUT_MS);

				if (!result.success) {
					throw new Error(result.error || "Failed to add slot property");
				}

				const { sameName, ...bound } = result.result ?? {};
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								success: true,
								result: bound,
								note: sameNameNote(propertyName, bound.propertyKey, sameName),
								hint: bound.shared
									? undefined
									: "Prefer figma_create_slot() for new slots — it creates the SlotNode and property automatically.",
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
