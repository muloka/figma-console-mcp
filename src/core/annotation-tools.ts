/**
 * Figma Annotations MCP Tools
 * Tools for reading, writing, and managing design annotations on Figma nodes.
 * Annotations are a Plugin API feature — requires Desktop Bridge plugin connection.
 *
 * Annotations are distinct from comments: they are node-level design specs that
 * can pin specific properties (fills, width, typography, etc.) and support
 * markdown-formatted labels. Designers use them to communicate animation timings,
 * accessibility requirements, interaction specs, and other implementation details
 * that don't fit in the description field.
 */

import { PLUGIN_NAME, PLUGIN_NAME_WITH_OLD } from "./plugin-name.js";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { fileKeyArg } from "./write-tools.js";
import { createChildLogger } from "./logger.js";

const logger = createChildLogger({ component: "annotation-tools" });

// Valid AnnotationPropertyType values from the Figma Plugin API
// Sourced from @figma/plugin-typings — keep in sync with AnnotationPropertyType union
// Reference: https://developers.figma.com/docs/plugins/api/AnnotationProperty
const ANNOTATION_PROPERTY_TYPES = [
	"width",
	"height",
	"maxWidth",
	"minWidth",
	"maxHeight",
	"minHeight",
	"fills",
	"strokes",
	"effects",
	"strokeWeight",
	"cornerRadius",
	"textStyleId",
	"textAlignHorizontal",
	"fontFamily",
	"fontStyle",
	"fontSize",
	"fontWeight",
	"lineHeight",
	"letterSpacing",
	"itemSpacing",
	"padding",
	"layoutMode",
	"alignItems",
	"opacity",
	"mainComponent",
	"gridRowGap",
	"gridColumnGap",
	"gridRowCount",
	"gridColumnCount",
	"gridRowAnchorIndex",
	"gridColumnAnchorIndex",
	"gridRowSpan",
	"gridColumnSpan",
] as const;

// Zod schema for annotation property
const annotationPropertySchema = z.object({
	type: z
		.enum(ANNOTATION_PROPERTY_TYPES)
		.describe("Design property to pin (e.g., 'fills', 'width', 'fontSize')"),
});

// Zod schema for a single annotation
const annotationSchema = z.object({
	label: z
		.string()
		.optional()
		.describe("Plain text annotation label"),
	labelMarkdown: z
		.string()
		.optional()
		.describe("Rich text annotation label with markdown formatting. Supports bold, italic, links, lists, code, and headers."),
	properties: z
		.array(annotationPropertySchema)
		.optional()
		.describe("Design properties to pin to this annotation (e.g., fills, width, fontSize)"),
	categoryId: z
		.string()
		.optional()
		.describe("Annotation category ID. Use figma_get_annotation_categories to list available categories."),
});

/**
 * Makes what figma_get_annotations returned fit to be written: a read gives null
 * for what an annotation doesn't have, and both labels, and Figma refuses both on
 * a write. labelMarkdown wins, since it says more. What isn't a list of objects
 * comes back as it was, for the schema to refuse.
 */
export function cleanAnnotations(annotations: unknown): unknown {
	if (!Array.isArray(annotations)) return annotations;
	return annotations.map((annotation) => {
		if (annotation === null || typeof annotation !== "object" || Array.isArray(annotation)) return annotation;
		const given = Object.entries(annotation).filter(([, value]) => value !== null);
		return Object.fromEntries(annotation.labelMarkdown ? given.filter(([field]) => field !== "label") : given);
	});
}

/**
 * True when a failure means no plugin is connected (so "open the plugin" is the
 * right advice), not that a command timed out or the plugin answered with an error.
 * Matches the messages sendCommand, the file-target refusals, a dropped socket and
 * getDesktopConnector produce.
 */
export function isNoPluginError(err: unknown): boolean {
	if (err && typeof err === "object" && (err as { connectionError?: unknown }).connectionError) return true;
	const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
	return /Cannot connect to Figma Desktop|No active file connected|No WebSocket client connected|isn't connected|is not connected|WebSocket client disconnected/.test(message);
}

// ============================================================================
// Tool Registration
// ============================================================================

export function registerAnnotationTools(
	server: McpServer,
	getDesktopConnector: (fileKey?: string) => Promise<any>,
): void {
	// -----------------------------------------------------------------------
	// Tool: figma_get_annotations
	// -----------------------------------------------------------------------
	server.registerTool(
		"figma_get_annotations",
		{
			description: "Read annotations from a Figma node. Annotations are designer-authored specs attached to nodes — they can include notes (plain text or markdown), pinned design properties (fills, width, fontSize, etc.), and category labels. Use this to discover animation timings, interaction specs, accessibility requirements, and other implementation details that designers annotate directly on the design. Set include_children=true to get annotations from child nodes too (useful for full component documentation). Requires the " + PLUGIN_NAME + " plugin.",
			inputSchema: z.object({
				fileKey: fileKeyArg,
				nodeId: z
					.string()
					.describe("Node ID to read annotations from (e.g., '695:313')"),
				include_children: z.preprocess(
					(v) => (typeof v === "string" ? v === "true" : v),
					z.boolean().optional().default(false),
				).describe("Also read annotations from child nodes. Useful for getting all annotations within a component tree."),
				depth: z.preprocess(
					(v) => (typeof v === "string" ? Number(v) : v),
					z.number().optional().default(1),
				).describe("How many levels deep to traverse when include_children is true (default: 1, max recommended: 5)"),
			}),
		},
		async ({ fileKey, nodeId, include_children = false, depth = 1 }) => {
			try {
				logger.info({ nodeId, include_children, depth }, "Getting annotations");

				const connector = await getDesktopConnector(fileKey);
				const result = await connector.getAnnotations(
					nodeId,
					include_children,
					Math.min(depth, 10),
				);

				if (!result || (result.success === false)) {
					throw new Error(result?.error || "Failed to get annotations");
				}

				// The result may come back as { success, data } (WebSocket) or directly as data
				const data = result.data || result;

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(data),
						},
					],
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				logger.error({ error }, "Failed to get annotations");

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								error: "get_annotations_failed",
								message: `Cannot get annotations. ${message}`,
								...(isNoPluginError(error) ? { hint: "Annotations require the " + PLUGIN_NAME_WITH_OLD + " plugin to be running in Figma." } : {}),
							}),
						},
					],
					isError: true,
				};
			}
		},
	);

	// -----------------------------------------------------------------------
	// Tool: figma_set_annotations
	// -----------------------------------------------------------------------
	server.registerTool(
		"figma_set_annotations",
		{
			description: "Write or clear annotations on a Figma node. Annotations communicate design specs to developers — use them to document animation timings, easing curves, interaction behaviors, accessibility requirements, and implementation notes. Supports plain text labels, rich markdown labels, pinned design properties, and annotation categories. Pass an empty array to clear all annotations. Use mode='append' to add to existing annotations, or mode='replace' (default) to overwrite. Takes what figma_get_annotations returns: when an annotation has both label and labelMarkdown, labelMarkdown wins, so to change the text of one you read, change labelMarkdown, or leave it out. Requires the " + PLUGIN_NAME + " plugin. This operation is undoable in Figma (Cmd+Z).",
			inputSchema: z.object({
				fileKey: fileKeyArg,
				nodeId: z
					.string()
					.describe("Node ID to write annotations to (e.g., '695:313')"),
				annotations: z.preprocess(
					(v) => {
						if (typeof v === "string") {
							try { return cleanAnnotations(JSON.parse(v)); } catch { return v; }
						}
						return cleanAnnotations(v);
					},
					z.array(annotationSchema),
				).describe("Array of annotations to set. Each annotation can have a label (plain or markdown), pinned properties, and a category. Pass an empty array [] to clear all annotations."),
				mode: z
					.enum(["replace", "append"])
					.optional()
					.default("replace")
					.describe("'replace' (default) overwrites all existing annotations. 'append' adds new annotations while keeping existing ones."),
			}),
		},
		async ({ fileKey, nodeId, annotations, mode = "replace" }) => {
			try {
				logger.info({ nodeId, count: annotations.length, mode }, "Setting annotations");

				const connector = await getDesktopConnector(fileKey);
				const result = await connector.setAnnotations(nodeId, annotations, mode);

				if (!result || (result.success === false)) {
					throw new Error(result?.error || "Failed to set annotations");
				}

				const data = result.data || result;

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								success: true,
								...data,
								note: "Annotations set successfully. This operation is undoable in Figma (Cmd+Z).",
							}),
						},
					],
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				logger.error({ error }, "Failed to set annotations");

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								error: "set_annotations_failed",
								message: `Cannot set annotations. ${message}`,
								...(isNoPluginError(error) ? { hint: "Annotations require the " + PLUGIN_NAME_WITH_OLD + " plugin to be running in Figma." } : {}),
							}),
						},
					],
					isError: true,
				};
			}
		},
	);

	// -----------------------------------------------------------------------
	// Tool: figma_get_annotation_categories
	// -----------------------------------------------------------------------
	server.registerTool(
		"figma_get_annotation_categories",
		{
			description: "List available annotation categories in the current Figma file. Categories group annotations by purpose (e.g., interactions, accessibility, development notes). Use the returned category IDs when creating annotations with figma_set_annotations. Each category has an id, label, color and isPreset (true for Figma's four built-in categories). Requires the " + PLUGIN_NAME + " plugin.",
			inputSchema: z.object({ fileKey: fileKeyArg }),
		},
		async ({ fileKey }) => {
			try {
				logger.info("Getting annotation categories");

				const connector = await getDesktopConnector(fileKey);
				const result = await connector.getAnnotationCategories();

				if (!result || (result.success === false)) {
					throw new Error(result?.error || "Failed to get annotation categories");
				}

				const data = result.data || result;

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(data),
						},
					],
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				logger.error({ error }, "Failed to get annotation categories");

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								error: "get_annotation_categories_failed",
								message: `Cannot get annotation categories. ${message}`,
								...(isNoPluginError(error) ? { hint: "Annotation categories require the " + PLUGIN_NAME_WITH_OLD + " plugin to be running in Figma." } : {}),
							}),
						},
					],
					isError: true,
				};
			}
		},
	);
}
