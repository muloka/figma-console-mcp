import { PLUGIN_NAME, PLUGIN_NAME_WITH_OLD } from "./plugin-name.js";
import { hintUnlessDeleted } from "./deleted-node-hint.js";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { LINT_GROUPS, LINT_RULES } from "./lint-rules.js";
import { createChildLogger } from "./logger.js";
import { NODE_LOOKUP_TIMEOUT_MS } from "./figma-timeout-error.js";
import { reviewExecuteReply } from "./execute-reply.js";
import { CancelledCommandError } from "./cancelled-command.js";
import { isComposedColor } from "./variable-resolution.js";
import { HEX_TO_RGBA_HELPER, sandboxSafeJson } from "./plugin-script-helpers.js";
import { buildSetPaintsScript } from "./paint-scripts.js";
import { DEFAULT_TOKEN_ROLES, TOKEN_ROLE_WORD, hasOwnTokenRoles, resolveTokenRoles } from "./token-roles.js";

export { sandboxSafeJson };

const logger = createChildLogger({ component: "write-tools" });

/**
 * Optional target file (TECH-32), on all write tools. Without it a tool
 * runs in the active file, as before. With it, the connector is built for that
 * file and every command it sends goes only to that file's plugin.
 */
export const fileKeyArg = z
	.string()
	.optional()
	.describe(
		"Run in this file (its fileKey, as figma_list_open_files reports it) instead of the active file. " +
			"Fails if the " + PLUGIN_NAME + " plugin is not connected in that file; never falls back to the active file. " +
			"Ignores the active file and the target lock. Leave it out to use the active file.",
	);

/**
 * Figma's own alias value ({ type: 'VARIABLE_ALIAS', id }), accepted wherever a
 * variable value is set. Written as an enum, not a literal, so the emitted JSON
 * Schema carries `enum` (never `const`) for strict schema consumers.
 */
const variableAliasValue = z.object({
	type: z.enum(["VARIABLE_ALIAS"]),
	id: z.string(),
});

const ALIAS_NOTE =
	" To alias another variable, pass { type: 'VARIABLE_ALIAS', id: 'VariableID:…' } (recommended). A string starting with 'VariableID:' still aliases today, but from 0.7.0 it will be literal text on STRING variables.";

// figma_create_variable forwards valuesByMode to the plugin unchanged, and the
// plugin's CREATE_VARIABLE converts only hex strings, so a 'VariableID:' string
// never aliases there; ALIAS_NOTE would be false for it.
const CREATE_VARIABLE_ALIAS_NOTE =
	" To alias another variable, pass { type: 'VARIABLE_ALIAS', id: 'VariableID:…' }. This tool never treats a 'VariableID:' string as an alias (a COLOR value must be hex; a STRING value is stored as written).";

/**
 * A composed colour (Figma's `VariableComposedColor`): a colour at an opacity
 * percent, at least one part an alias. Figma applies the opacity only when the
 * colour part is opaque; a translucent colour part keeps its own alpha.
 */
const composedColorValue = z.object({
	color: z.union([z.string(), variableAliasValue]),
	opacity: z.union([z.number(), variableAliasValue]),
});

/** figma_setup_design_tokens only: either part may also be a brace reference ('{color.grey.900}'). */
const composedColorValueWithRefs = z.object({
	color: z.union([z.string(), variableAliasValue]),
	opacity: z.union([z.number(), z.string(), variableAliasValue]),
});

const COMPOSED_NOTE =
	"A COLOR value can also be composed, a colour at an opacity: `{ color, opacity }`. `color` is a hex or `{ type: 'VARIABLE_ALIAS', id }`, and `opacity` is a percent (0–100) or an alias. At least one part must be an alias. If the colour part is translucent, Figma ignores the opacity.";

const OPACITY_PERCENT_NOTE =
	"A FLOAT bound to a layer's opacity is a percent: 40 is 40%, and 0.4 is 0.4%, all but invisible.";

const TRANSLUCENT_COMPOSED_WARNING =
	"The colour part is translucent, so Figma ignores the opacity: the opacity has no effect.";

type ComposedInput = { color: unknown; opacity: unknown };

const isAliasPart = (part: unknown): boolean =>
	!!part &&
	typeof part === "object" &&
	(part as { type?: unknown }).type === "VARIABLE_ALIAS" &&
	typeof (part as { id?: unknown }).id === "string";

/** The setup script's isReference test: a whole string like '{color.grey.900}'. */
const isBraceReference = (part: unknown): boolean =>
	typeof part === "string" && /^\{[^{}]+\}$/.test(part.trim());

/** Parses a hex colour by HEX_TO_RGBA_HELPER's rules (#RGB, #RGBA, #RRGGBB or #RRGGBBAA, the # optional), or null. */
function parseHexColor(hex: string): { r: number; g: number; b: number; a: number } | null {
	let h = hex.trim().replace(/^#/, "");
	if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
	if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(h)) return null;
	const byte = (i: number) => parseInt(h.substring(i, i + 2), 16) / 255;
	return { r: byte(0), g: byte(2), b: byte(4), a: h.length === 8 ? byte(6) : 1 };
}

/** null when fine; otherwise the refusal reason. allowRefs: brace references ("{p.red}") count as alias parts (figma_setup_design_tokens only). */
function composedValueProblem(v: ComposedInput, opts?: { allowRefs?: boolean }): string | null {
	const allowRefs = opts?.allowRefs === true;
	const refs = allowRefs ? ", a brace reference such as '{color.grey.900}'," : "";
	const colorIsRef = allowRefs && isBraceReference(v.color);
	if (typeof v.color === "string") {
		if (!colorIsRef && !parseHexColor(v.color)) {
			return `The colour part ${JSON.stringify(v.color)} isn't a hex colour${allowRefs ? " or a brace reference" : ""}. To alias a variable, pass { type: 'VARIABLE_ALIAS', id }: a 'VariableID:' string isn't an alias here.`;
		}
	} else if (!isAliasPart(v.color)) {
		return `The colour part must be a hex colour${refs} or { type: 'VARIABLE_ALIAS', id }.`;
	}
	if (typeof v.opacity === "number") {
		if (!Number.isFinite(v.opacity) || v.opacity < 0 || v.opacity > 100) {
			return `The opacity ${v.opacity} is outside 0–100: it's a percent.`;
		}
		if (typeof v.color === "string" && !colorIsRef) {
			return "A hex colour at a literal opacity isn't a composed colour, since at least one part must be an alias: use an eight-digit hex such as #3366FF80 instead.";
		}
	} else if (!isAliasPart(v.opacity) && !(allowRefs && isBraceReference(v.opacity))) {
		return `The opacity must be a percent from 0 to 100${refs} or { type: 'VARIABLE_ALIAS', id }.`;
	}
	return null;
}

/** The translucent-colour warning text, or null. */
function composedValueWarning(v: ComposedInput): string | null {
	if (typeof v.color !== "string" || typeof v.opacity === "number") return null;
	const rgba = parseHexColor(v.color);
	return rgba && rgba.a < 1 ? TRANSLUCENT_COMPOSED_WARNING : null;
}

/** Converts a hex colour part to { r, g, b, a }; alias parts pass through. Accepts #RGB, #RGBA, #RRGGBB and #RRGGBBAA. */
function toFigmaComposed(v: ComposedInput): ComposedInput {
	const rgba = typeof v.color === "string" ? parseHexColor(v.color) : null;
	return { color: rgba ?? v.color, opacity: v.opacity };
}

/** A value as figma_update_variable and figma_create_variable send it: a composed colour's hex part converted, anything else as given. */
const toFigmaValue = (value: unknown): unknown => (isComposedColor(value) ? toFigmaComposed(value) : value);

const notColorRefusal = (resolvedType: string) =>
	`A composed colour { color, opacity } needs a COLOR variable, not ${resolvedType}.`;

/**
 * The composed-colour checks a tool runs over the values it writes, before it
 * sends anything. Each value has a label naming where it is ('Mode "1:0"'),
 * and the variable's type when the call knows it. `refusal` is the first
 * problem, prefixed with its label; `translucent` lists the indexes of the
 * values that get the translucent-colour warning.
 */
function checkComposedValues(
	values: Array<{ label: string; value: unknown; resolvedType?: string }>,
	opts?: { allowRefs?: boolean },
): { refusal: string | null; translucent: number[] } {
	const translucent: number[] = [];
	for (const [i, { label, value, resolvedType }] of values.entries()) {
		if (!isComposedColor(value)) continue;
		const problem =
			resolvedType !== undefined && resolvedType !== "COLOR"
				? notColorRefusal(resolvedType)
				: composedValueProblem(value, opts);
		if (problem) return { refusal: label ? `${label}: ${problem}` : problem, translucent: [] };
		if (composedValueWarning(value)) translucent.push(i);
	}
	return { refusal: null, translucent };
}

/** The error result for a value refused before anything was sent. */
function composedRefusal(message: string, error: string) {
	return {
		content: [
			{
				type: "text" as const,
				text: JSON.stringify({ error, message, hint: "Nothing was sent to Figma." }),
			},
		],
		isError: true,
	};
}

/**
 * The batch and setup scripts catch each item's error and return counts. When
 * no item succeeded, the reply is an error (#57); a partial batch still
 * succeeds, with its failures in `results`.
 */
function noItemSucceeded(result: unknown, countKey: "created" | "updated"): boolean {
	if (!result || typeof result !== "object") return false;
	const r = result as Record<string, unknown>;
	return r[countKey] === 0 && typeof r.failed === "number" && r.failed > 0;
}

/** For an all-failed reply: the variables that exist anyway (created: true, valueSet: false). */
function leftoverVariablesNote(result: unknown): string {
	const results = (result as { results?: unknown } | null)?.results;
	if (!Array.isArray(results)) return "";
	const n = results.filter((r) => (r as { created?: unknown } | null)?.created === true).length;
	return n ? ` ${n} of them exist without their values: see results for their ids.` : "";
}

/** For a reply that isn't all-failed: how many created variables have modes that weren't set. */
function unsetModesNote(result: unknown): string {
	const results = (result as { results?: unknown } | null)?.results;
	if (!Array.isArray(results)) return "";
	const n = results.filter((r) => {
		const item = r as { success?: unknown; valueErrors?: unknown } | null;
		return item?.success === true && Array.isArray(item.valueErrors) && item.valueErrors.length > 0;
	}).length;
	return n ? `. ${n} of them have modes that weren't set: see valueErrors in results.` : "";
}

/**
 * In-script twin of toFigmaComposed, embedded after HEX_TO_RGBA_HELPER in the
 * batch and setup scripts: a hex colour part becomes hexToRgba's { r, g, b, a },
 * and alias parts and a numeric opacity pass through. It throws for a variable
 * that isn't COLOR, which the batch update script only learns after its lookup.
 */
const COMPOSED_VALUE_HELPER = `function isComposed(value) {
  return value !== null && typeof value === 'object' && 'color' in value && 'opacity' in value;
}
function composedForFigma(value, resolvedType) {
  if (resolvedType !== 'COLOR') throw new Error('A composed colour { color, opacity } needs a COLOR variable, not ' + resolvedType + '.');
  return {
    color: typeof value.color === 'string' ? hexToRgba(value.color) : value.color,
    opacity: value.opacity
  };
}`;

const REBIND_NOTE = "Binding again to the variable a paint already uses keeps the variable's colour.";

const TRANSLUCENT_VARIABLE_HINT =
	"For a translucent variable colour, bind a variable whose colour has an alpha, or a composed colour.";

/** Figma sets a bound paint's opacity from the variable, and sets it again on every mode switch or value change (checked live for 0.6.9). */
const VARIABLE_OPACITY_NOTE =
	"Ignored when variableId is set: Figma draws a variable's colour at the variable's own alpha, so a variable with an opaque colour draws fully opaque. " +
	TRANSLUCENT_VARIABLE_HINT;

/** figma_set_fills / figma_set_strokes: an opacity sent with a variableId changes nothing, so the reply says so. */
function ignoredOpacityWarning(
	paints: ReadonlyArray<{ variableId?: string; opacity?: number }>,
	noun: "fill" | "stroke",
): string | undefined {
	if (!paints.some((p) => p.variableId && p.opacity !== undefined && p.opacity !== 1)) return undefined;
	return (
		`The opacity was ignored on a ${noun} bound to a variable: Figma draws a variable's colour at the variable's own alpha. ` +
		TRANSLUCENT_VARIABLE_HINT
	);
}

export interface WriteToolsOptions {
	/** Called after a variable, collection, or mode write succeeds, and after every figma_execute run, so caches can invalidate immediately. */
	onVariableWrite?: () => void;
}

/**
 * Register write/manipulation tools that require a Desktop Bridge connector.
 * Registered by src/local.ts.
 * `getDesktopConnector(fileKey)` returns a connector bound to that file;
 * with no key, one that follows the active file.
 */
export function registerWriteTools(
	server: McpServer,
	getDesktopConnector: (fileKey?: string) => Promise<any>,
	options?: WriteToolsOptions,
) {
	// ============================================================================
	// EXECUTION TOOL
	// ============================================================================

	server.registerTool(
		"figma_execute",
		{
			description: `Execute arbitrary JavaScript in Figma's plugin context with full access to the figma API. Use for complex operations not covered by other tools. Requires the ${PLUGIN_NAME} plugin. CAUTION: Can modify your document.

**COMPONENT INSTANCES:** For instances (node.type === 'INSTANCE'), use figma_set_instance_properties — direct text editing FAILS SILENTLY. Check instance.componentProperties for available props (may have #nodeId suffixes).

**RESULT ANALYSIS:** Check resultAnalysis.warning for silent failures (empty arrays, null returns, values that came back as { id } only). If the reply has scriptRan: true, the script's changes are in the file: don't run it again. If it has outcomeUnknown: true, the connection to the plugin was replaced or lost while the script ran, so it may have run: check the file before running it again.

**RUNTIME (${PLUGIN_NAME} runs with documentAccess "dynamic-page"):**
- Look nodes up with await figma.getNodeByIdAsync(id). The sync lookups throw: use getMainComponentAsync(), getStyleByIdAsync() and setCurrentPageAsync(), and await page.loadAsync() before reading another page.
- Return plain values. Nodes, pages, variables and styles come back as { id } only, and a return value containing figma.mixed or a function fails after the script has run. Return fields, e.g. { id: n.id, name: n.name, type: n.type }.
- fills, strokes and effects are frozen: copy, change, reassign. Bind paint variables with figma.variables.setBoundVariableForPaint.
- Append to an auto-layout parent before setting layoutSizingHorizontal/Vertical to 'FILL', and set it after any resize(), which resets FILL and HUG to FIXED.
- Load fonts before editing text. fontName can be figma.mixed, and style names are exact ("Semi Bold").

**UNDO:** From plugin revision 5, each call is normally one undo step for the person. Another write at the same moment can share or split it, and a script that runs past its time limit gets a second step when it ends. Await everything the script starts: work that lands after it returns falls into a later step. createSlot(), addComponentProperty(), deleteComponentProperty() and resetSlot() each end a step by themselves. On an older plugin, one undo can take back everything since the plugin was opened.

**VALIDATION:** After creating/modifying visuals: screenshot with figma_capture_screenshot, check alignment/spacing/proportions, iterate up to 3x.

**PLACEMENT:** Always create components inside a Section or Frame, never on blank canvas. Use parent.insertChild(0, bg) for z-ordering backgrounds behind content.

**HOUSEKEEPING (MANDATORY):**
Before creating: screenshot the target page to see existing content and find clear space.
When creating: place inside a named Section, positioned BELOW or AWAY from existing content. Never overlap.
After creating: screenshot to verify clean placement and no overlaps.
On failure/retry: DELETE any partial artifacts (empty frames, orphaned layers, blank pages) before retrying. Use node.remove() to clean up.
Pages: NEVER create a new page if one with that name already exists — use the existing one. If you created a blank page during a failed attempt, delete it.
Layers: If your code creates helper frames, placeholder nodes, or intermediate layers that aren't part of the final result, remove them.`,
			inputSchema: z.object({
				code: z
					.string()
					.describe(
						"JavaScript code to execute. Has access to the 'figma' global object. " +
							"Example: 'const rect = figma.createRectangle(); rect.resize(100, 100); return { id: rect.id };'",
					),
				timeout: z
					.number()
					.optional()
					.default(5000)
					.describe(
						"Execution timeout in milliseconds (default: 5000, max: 30000)",
					),
				fileKey: fileKeyArg,
			}),
		},
		async ({ code, timeout, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				let result: any;
				try {
					result = await connector.executeCodeViaUI(
						code,
						Math.min(timeout, 30000),
					);
				} finally {
					// Even a script that failed or timed out may have written variables: clear the variables cache (which also ends read sharing).
					options?.onVariableWrite?.();
				}

				const reviewed = reviewExecuteReply(result);
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: reviewed.success,
									result: reviewed.result,
									error: reviewed.error,
									scriptRan: reviewed.scriptRan,
									hint: reviewed.hint,
									resultAnalysis: reviewed.resultAnalysis,
									fileContext: reviewed.fileContext,
									timestamp: Date.now(),
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error(
					{ error },
					"Failed to execute code in Figma plugin context",
				);
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
									// A cancelled command was already sent, so the script may have run (#87).
									...(error instanceof CancelledCommandError ? { outcomeUnknown: true } : {}),
									message: "Failed to execute code in Figma plugin context",
									hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running in Figma",
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// ============================================================================
	// VARIABLE MANAGEMENT TOOLS
	// ============================================================================

	// Tool: Update a variable's value
	server.registerTool(
		"figma_update_variable",
		{
			description: "Update a single variable's value and/or its description. Pass modeId+value to change the value in a mode; pass description to set the 'How to use this variable' text shown in the Variables panel (and exported as DTCG $description). At least one of {modeId+value} or {description} is required. For many value updates at once, use figma_batch_update_variables (10-50x faster). Use figma_get_variables first for IDs. COLOR: hex '#FF0000', FLOAT: number, STRING: text, BOOLEAN: true/false. " + COMPOSED_NOTE + " " + OPACITY_PERCENT_NOTE + " Requires the " + PLUGIN_NAME + " plugin.",
			inputSchema: z.object({
				variableId: z
					.string()
					.describe(
						"The variable ID to update (e.g., 'VariableID:123:456'). Get this from figma_get_variables.",
					),
				modeId: z
					.string()
					.optional()
					.describe(
						"The mode ID to update the value in (e.g., '1:0'). Required when updating a value. Get this from the variable's collection modes.",
					),
				value: z.union([z.string(), z.number(), z.boolean(), variableAliasValue, composedColorValue])
					.optional()
					.describe(
						"The new value (requires modeId). For COLOR: hex string like '#FF0000'. For FLOAT: number. For STRING: text. For BOOLEAN: true/false." +
							ALIAS_NOTE,
					),
				description: z
					.string()
					.optional()
					.describe(
						"Set the variable's description (the 'How to use this variable' field; exported as DTCG $description). Pass an empty string to clear it.",
					),
				fileKey: fileKeyArg,
			}),
		},
		async ({ variableId, modeId, value, description, fileKey }) => {
			const composed = checkComposedValues([{ label: "", value }]);
			if (composed.refusal) return composedRefusal("Failed to update variable", composed.refusal);
			try {
				const connector = await getDesktopConnector(fileKey);

				const hasValueUpdate = modeId !== undefined && value !== undefined;
				const hasDescriptionUpdate = description !== undefined;

				if ((modeId !== undefined) !== (value !== undefined)) {
					throw new Error(
						"Both modeId and value are required together to update a value.",
					);
				}
				if (!hasValueUpdate && !hasDescriptionUpdate) {
					throw new Error(
						"Nothing to update: provide modeId+value to change the value, and/or description to set the description.",
					);
				}

				let variable: any;
				const updated: string[] = [];

				if (hasValueUpdate) {
					const result = await connector.updateVariable(
						variableId,
						modeId as string,
						toFigmaValue(value),
					);
					// The bridge resolves plugin failures as {success:false, error} —
					// it never rejects. Check before trusting the payload (issue #6).
					if (!result.success) {
						throw new Error(result.error || "Failed to update variable value");
					}
					variable = result.variable;
					updated.push("value");
				}

				if (hasDescriptionUpdate) {
					const result = await connector.setVariableDescription(
						variableId,
						description as string,
					);
					if (!result.success) {
						throw new Error(
							(result.error || "Failed to set variable description") +
								(updated.includes("value")
									? " (note: the value update had already applied)"
									: ""),
						);
					}
					variable = result.variable || variable;
					updated.push("description");
				}

				options?.onVariableWrite?.();

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: `Variable "${variable?.name ?? variableId}" updated successfully (${updated.join(" + ")})`,
									variable,
									...(composed.translucent.length ? { warning: TRANSLUCENT_COMPOSED_WARNING } : {}),
									timestamp: Date.now(),
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to update variable");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
									message: "Failed to update variable",
									hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running and the variable ID is correct",
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Create a new variable
	server.registerTool(
		"figma_create_variable",
		{
			description: "Create a single Figma variable. For multiple variables, use figma_batch_create_variables instead (10-50x faster). Use figma_get_variables first to get collection IDs. Supports COLOR, FLOAT, STRING, BOOLEAN. " + COMPOSED_NOTE + " " + OPACITY_PERCENT_NOTE + " Requires the " + PLUGIN_NAME + " plugin.",
			inputSchema: z.object({
				name: z
					.string()
					.describe("Name for the new variable (e.g., 'primary-blue')"),
				collectionId: z
					.string()
					.describe(
						"The collection ID to create the variable in (e.g., 'VariableCollectionId:123:456'). Get this from figma_get_variables.",
					),
				resolvedType: z
					.enum(["COLOR", "FLOAT", "STRING", "BOOLEAN"])
					.describe("The variable type: COLOR, FLOAT, STRING, or BOOLEAN"),
				description: z
					.string()
					.optional()
					.describe("Optional description for the variable"),
				valuesByMode: z
					.record(z.string(), z.union([z.string(), z.number(), z.boolean(), variableAliasValue, composedColorValue]))
					.optional()
					.describe(
						"Optional initial values by mode ID. Example: { '1:0': '#FF0000', '1:1': '#0000FF' }." +
							CREATE_VARIABLE_ALIAS_NOTE,
					),
				fileKey: fileKeyArg,
			}),
		},
		async ({
			name,
			collectionId,
			resolvedType,
			description,
			valuesByMode,
			fileKey,
		}) => {
			const values = Object.entries(valuesByMode ?? {}).map(([modeId, value]) => ({
				label: `Mode "${modeId}"`,
				value,
				resolvedType,
			}));
			const composed = checkComposedValues(values);
			if (composed.refusal) return composedRefusal("Failed to create variable", composed.refusal);
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.createVariable(
					name,
					collectionId,
					resolvedType,
					{
						description,
						valuesByMode:
							valuesByMode &&
							Object.fromEntries(
								Object.entries(valuesByMode).map(([modeId, value]) => [modeId, toFigmaValue(value)]),
							),
					},
				);
				if (!result.success) {
					throw new Error(result.error || "Failed to create variable");
				}

				options?.onVariableWrite?.();

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: `Variable "${name}" created successfully`,
									variable: result.variable,
									...(composed.translucent.length
										? {
												warning: composed.translucent
													.map((i) => `${values[i].label}: ${TRANSLUCENT_COMPOSED_WARNING}`)
													.join(" "),
											}
										: {}),
									timestamp: Date.now(),
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to create variable");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
									message: "Failed to create variable",
									hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running and the collection ID is correct",
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Create a new variable collection
	server.registerTool(
		"figma_create_variable_collection",
		{
			description: "Create an empty variable collection. To create a collection WITH variables and modes in one step, use figma_setup_design_tokens instead. Requires the " + PLUGIN_NAME + " plugin.",
			inputSchema: z.object({
				name: z
					.string()
					.describe("Name for the new collection (e.g., 'Brand Colors')"),
				initialModeName: z
					.string()
					.optional()
					.describe(
						"Name for the initial mode (default mode is created automatically). Example: 'Light'",
					),
				additionalModes: z
					.array(z.string())
					.optional()
					.describe(
						"Additional mode names to create. Example: ['Dark', 'High Contrast']",
					),
				fileKey: fileKeyArg,
			}),
		},
		async ({ name, initialModeName, additionalModes, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.createVariableCollection(name, {
					initialModeName,
					additionalModes,
				});
				if (!result.success) {
					throw new Error(
						result.error || "Failed to create variable collection",
					);
				}

				options?.onVariableWrite?.();

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: `Collection "${name}" created successfully`,
									collection: result.collection,
									timestamp: Date.now(),
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to create collection");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
									message: "Failed to create variable collection",
									hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running in Figma",
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Delete a variable
	server.registerTool(
		"figma_delete_variable",
		{
			description: "Delete a Figma variable. WARNING: This is a destructive operation that cannot be undone (except with Figma's undo). Use figma_get_variables first to get variable IDs. Requires the " + PLUGIN_NAME + " plugin to be running.",
			inputSchema: z.object({
				variableId: z
					.string()
					.describe(
						"The variable ID to delete (e.g., 'VariableID:123:456'). Get this from figma_get_variables.",
					),
				fileKey: fileKeyArg,
			}),
		},
		async ({ variableId, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.deleteVariable(variableId);
				if (!result.success) {
					throw new Error(result.error || "Failed to delete variable");
				}

				options?.onVariableWrite?.();

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: `Variable "${result.deleted.name}" deleted successfully`,
									deleted: result.deleted,
									timestamp: Date.now(),
									warning:
										"This action cannot be undone programmatically. Use Figma's Edit > Undo if needed.",
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to delete variable");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
									message: "Failed to delete variable",
									hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running and the variable ID is correct",
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Delete a variable collection
	server.registerTool(
		"figma_delete_variable_collection",
		{
			description: "Delete a Figma variable collection and ALL its variables. WARNING: This is a destructive operation that deletes all variables in the collection and cannot be undone (except with Figma's undo). Requires the " + PLUGIN_NAME + " plugin to be running.",
			inputSchema: z.object({
				collectionId: z
					.string()
					.describe(
						"The collection ID to delete (e.g., 'VariableCollectionId:123:456'). Get this from figma_get_variables.",
					),
				fileKey: fileKeyArg,
			}),
		},
		async ({ collectionId, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.deleteVariableCollection(collectionId);
				if (!result.success) {
					throw new Error(
						result.error || "Failed to delete variable collection",
					);
				}

				options?.onVariableWrite?.();

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: `Collection "${result.deleted.name}" and ${result.deleted.variableCount} variables deleted successfully`,
									deleted: result.deleted,
									timestamp: Date.now(),
									warning:
										"This action cannot be undone programmatically. Use Figma's Edit > Undo if needed.",
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to delete collection");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
									message: "Failed to delete variable collection",
									hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running and the collection ID is correct",
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Rename a variable
	server.registerTool(
		"figma_rename_variable",
		{
			description: "Rename an existing Figma variable. This updates the variable's name while preserving all its values and settings. Requires the " + PLUGIN_NAME + " plugin to be running.",
			inputSchema: z.object({
				variableId: z
					.string()
					.describe(
						"The variable ID to rename (e.g., 'VariableID:123:456'). Get this from figma_get_variables.",
					),
				newName: z
					.string()
					.describe(
						"The new name for the variable. Can include slashes for grouping (e.g., 'colors/primary/background').",
					),
				fileKey: fileKeyArg,
			}),
		},
		async ({ variableId, newName, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.renameVariable(variableId, newName);
				if (!result.success) {
					throw new Error(result.error || "Failed to rename variable");
				}

				options?.onVariableWrite?.();

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: `Variable renamed from "${result.oldName}" to "${result.variable.name}"`,
									oldName: result.oldName,
									variable: result.variable,
									timestamp: Date.now(),
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to rename variable");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
									message: "Failed to rename variable",
									hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running and the variable ID is correct",
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Add a mode to a collection
	server.registerTool(
		"figma_add_mode",
		{
			description: "Add a new mode to an existing Figma variable collection. Modes allow variables to have different values for different contexts (e.g., Light/Dark themes, device sizes). Requires the " + PLUGIN_NAME + " plugin to be running.",
			inputSchema: z.object({
				collectionId: z
					.string()
					.describe(
						"The collection ID to add the mode to (e.g., 'VariableCollectionId:123:456'). Get this from figma_get_variables.",
					),
				modeName: z
					.string()
					.describe(
						"The name for the new mode (e.g., 'Dark', 'Mobile', 'High Contrast').",
					),
				fileKey: fileKeyArg,
			}),
		},
		async ({ collectionId, modeName, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.addMode(collectionId, modeName);
				// Keep the plugin's error text intact — for a plan-limit failure it
				// carries the file's real ceiling ("in addMode: Limited to N modes only").
				if (!result.success) {
					throw new Error(result.error || "Failed to add mode");
				}

				options?.onVariableWrite?.();

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: `Mode "${modeName}" added to collection "${result.collection.name}"`,
									newMode: result.newMode,
									collection: result.collection,
									timestamp: Date.now(),
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to add mode");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
									message: "Failed to add mode to collection",
									hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running, the collection ID is correct, and you haven't exceeded Figma's mode limit",
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Rename a mode in a collection
	server.registerTool(
		"figma_rename_mode",
		{
			description: "Rename an existing mode in a Figma variable collection. Requires the " + PLUGIN_NAME + " plugin to be running.",
			inputSchema: z.object({
				collectionId: z
					.string()
					.describe(
						"The collection ID containing the mode (e.g., 'VariableCollectionId:123:456'). Get this from figma_get_variables.",
					),
				modeId: z
					.string()
					.describe(
						"The mode ID to rename (e.g., '123:0'). Get this from the collection's modes array in figma_get_variables.",
					),
				newName: z
					.string()
					.describe(
						"The new name for the mode (e.g., 'Dark Theme', 'Tablet').",
					),
				fileKey: fileKeyArg,
			}),
		},
		async ({ collectionId, modeId, newName, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.renameMode(
					collectionId,
					modeId,
					newName,
				);
				if (!result.success) {
					throw new Error(result.error || "Failed to rename mode");
				}

				options?.onVariableWrite?.();

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: `Mode renamed from "${result.oldName}" to "${newName}"`,
									oldName: result.oldName,
									collection: result.collection,
									timestamp: Date.now(),
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to rename mode");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
									message: "Failed to rename mode",
									hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running, the collection ID and mode ID are correct",
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// ============================================================================
	// BATCH OPERATIONS (Performance-Optimized)
	// ============================================================================
	// Execute multiple variable operations in a single roundtrip,
	// reducing per-operation overhead from ~60-170ms to near-zero.
	// Use these instead of calling individual tools repeatedly.

	// Tool: Batch create variables
	server.registerTool(
		"figma_batch_create_variables",
		{
			description: "Create multiple variables in one operation. Use instead of calling figma_create_variable repeatedly — up to 50x faster for bulk operations. Get collection IDs from figma_get_variables first. " + COMPOSED_NOTE + " " + OPACITY_PERCENT_NOTE + " Requires the " + PLUGIN_NAME + " plugin.",
			inputSchema: z.object({
				collectionId: z
					.string()
					.describe(
						"Collection ID to create all variables in (e.g., 'VariableCollectionId:123:456')",
					),
				variables: z
					.array(
						z.object({
							name: z.string().describe("Variable name (e.g., 'primary-blue')"),
							resolvedType: z
								.enum(["COLOR", "FLOAT", "STRING", "BOOLEAN"])
								.describe("Variable type"),
							description: z
								.string()
								.optional()
								.describe("Optional description"),
							valuesByMode: z
								.record(
									z.string(),
									z.union([z.string(), z.number(), z.boolean(), variableAliasValue, composedColorValue]),
								)
								.optional()
								.describe(
									"Values by mode ID. For COLOR: hex like '#FF0000'. Example: { '1:0': '#FF0000' }." +
										ALIAS_NOTE,
								),
						}),
					)
					.min(1)
					.max(100)
					.describe("Array of variables to create (1-100)"),
				fileKey: fileKeyArg,
			}),
		},
		async ({ collectionId, variables, fileKey }) => {
			const values = variables.flatMap((v) =>
				Object.entries(v.valuesByMode ?? {}).map(([modeId, value]) => ({
					label: `Variable "${v.name}" (mode "${modeId}")`,
					value,
					resolvedType: v.resolvedType,
				})),
			);
			const composed = checkComposedValues(values);
			if (composed.refusal) return composedRefusal("Failed to batch create variables", composed.refusal);
			const warnings = composed.translucent.map((i) => `${values[i].label}: ${TRANSLUCENT_COMPOSED_WARNING}`);
			try {
				const connector = await getDesktopConnector(fileKey);

				const script = `
const results = [];
const collectionId = ${sandboxSafeJson(JSON.stringify(collectionId))};
const vars = ${sandboxSafeJson(JSON.stringify(variables))};

${HEX_TO_RGBA_HELPER}
${COMPOSED_VALUE_HELPER}

const collection = await figma.variables.getVariableCollectionByIdAsync(collectionId);
if (!collection) return { created: 0, failed: vars.length, results: vars.map(v => ({ success: false, name: v.name, error: 'Collection not found: ' + collectionId })) };

for (const v of vars) {
  let variable = null;
  try {
    variable = figma.variables.createVariable(v.name, collection, v.resolvedType);
    if (v.description) variable.description = v.description;
    const valueErrors = [];
    let valuesSet = 0;
    const modeEntries = Object.entries(v.valuesByMode || {});
    for (const [modeId, value] of modeEntries) {
      try {
        let processed = value;
        if (isComposed(value)) {
          processed = composedForFigma(value, v.resolvedType);
        } else if (typeof value === 'string' && value.startsWith('VariableID:')) {
          processed = { type: 'VARIABLE_ALIAS', id: value };
        } else if (v.resolvedType === 'COLOR' && typeof value === 'string') {
          processed = hexToRgba(value);
        }
        variable.setValueForMode(modeId, processed);
        valuesSet++;
      } catch (err) {
        valueErrors.push('mode "' + modeId + '": ' + String(err));
      }
    }
    if (modeEntries.length > 0 && valuesSet === 0) {
      results.push({ success: false, name: v.name, error: 'No value was set: ' + valueErrors.join('; '), created: true, id: variable.id, valueSet: false, valueErrors });
    } else {
      const entry = { success: true, name: v.name, id: variable.id };
      if (valueErrors.length > 0) entry.valueErrors = valueErrors;
      results.push(entry);
    }
  } catch (err) {
    // If createVariable succeeded before the throw, the variable EXISTS,
    // holding defaults for unset modes — report it so callers can clean
    // up or complete it instead of retrying into a duplicate.
    results.push(variable
      ? { success: false, name: v.name, error: String(err), created: true, id: variable.id, valueSet: false }
      : { success: false, name: v.name, error: String(err) });
  }
}

return {
  created: results.filter(r => r.success).length,
  failed: results.filter(r => !r.success).length,
  results
};`;

				const timeout = Math.max(5000, variables.length * 200);
				const result = await connector.executeCodeViaUI(
					script,
					Math.min(timeout, 30000),
				);

				if (result.error) {
					return {
						content: [
							{
								type: "text" as const,
								text: JSON.stringify(
									{
										error: result.error,
										message:
											"Batch create failed during execution",
										hint: "Check that the collection ID is valid and the " + PLUGIN_NAME_WITH_OLD + " plugin is running",
									},
								),
							},
						],
						isError: true,
					};
				}

				options?.onVariableWrite?.();

				// Items that failed after createVariable (created: true) stay in results.
				const allFailed = noItemSucceeded(result.result, "created");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: !allFailed,
									message:
										`Batch created ${result.result?.created ?? 0} variables (${result.result?.failed ?? 0} failed)` +
										(allFailed ? `.${leftoverVariablesNote(result.result)}` : unsetModesNote(result.result)),
									...result.result,
									...(warnings.length ? { warnings } : {}),
									timestamp: Date.now(),
								},
							),
						},
					],
					...(allFailed ? { isError: true as const } : {}),
				};
			} catch (error) {
				logger.error({ error }, "Failed to batch create variables");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error
											? error.message
											: String(error),
									message: "Failed to batch create variables",
									hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running and the collection ID is correct",
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Batch update variables
	server.registerTool(
		"figma_batch_update_variables",
		{
			description: "Update multiple variable values in one operation. Use instead of calling figma_update_variable repeatedly — up to 50x faster for bulk updates. Get variable/mode IDs from figma_get_variables first. " + COMPOSED_NOTE + " " + OPACITY_PERCENT_NOTE + " Requires the " + PLUGIN_NAME + " plugin.",
			inputSchema: z.object({
				updates: z
					.array(
						z.object({
							variableId: z
								.string()
								.describe(
									"Variable ID (e.g., 'VariableID:123:456')",
								),
							modeId: z
								.string()
								.describe("Mode ID (e.g., '1:0')"),
							value: z
								.union([z.string(), z.number(), z.boolean(), variableAliasValue, composedColorValue])
								.describe(
									"New value. COLOR: hex like '#FF0000'. FLOAT: number. STRING: text. BOOLEAN: true/false." +
										ALIAS_NOTE,
								),
						}),
					)
					.min(1)
					.max(100)
					.describe("Array of updates to apply (1-100)"),
				fileKey: fileKeyArg,
			}),
		},
		async ({ updates, fileKey }) => {
			// The server knows only each variable's ID; the script checks its type after the lookup.
			const values = updates.map((u) => ({ label: `Variable ${u.variableId} (mode "${u.modeId}")`, value: u.value }));
			const composed = checkComposedValues(values);
			if (composed.refusal) return composedRefusal("Failed to batch update variables", composed.refusal);
			try {
				const connector = await getDesktopConnector(fileKey);

				const script = `
const results = [];
const updates = ${sandboxSafeJson(JSON.stringify(updates))};

${HEX_TO_RGBA_HELPER}
${COMPOSED_VALUE_HELPER}

for (const u of updates) {
  try {
    const variable = await figma.variables.getVariableByIdAsync(u.variableId);
    if (!variable) throw new Error('Variable not found: ' + u.variableId);
    let processed = u.value;
    if (isComposed(u.value)) {
      processed = composedForFigma(u.value, variable.resolvedType);
    } else if (typeof u.value === 'string' && u.value.startsWith('VariableID:')) {
      processed = { type: 'VARIABLE_ALIAS', id: u.value };
    } else if (variable.resolvedType === 'COLOR' && typeof u.value === 'string') {
      processed = hexToRgba(u.value);
    }
    variable.setValueForMode(u.modeId, processed);
    results.push({ success: true, variableId: u.variableId, name: variable.name });
  } catch (err) {
    results.push({ success: false, variableId: u.variableId, error: String(err) });
  }
}

return {
  updated: results.filter(r => r.success).length,
  failed: results.filter(r => !r.success).length,
  results
};`;

				const timeout = Math.max(5000, updates.length * 150);
				const result = await connector.executeCodeViaUI(
					script,
					Math.min(timeout, 30000),
				);

				if (result.error) {
					return {
						content: [
							{
								type: "text" as const,
								text: JSON.stringify(
									{
										error: result.error,
										message:
											"Batch update failed during execution",
										hint: "Check that variable IDs and mode IDs are valid",
									},
								),
							},
						],
						isError: true,
					};
				}

				options?.onVariableWrite?.();

				// The script's results line up with updates, and name each variable it found.
				const warnings = composed.translucent.map((i) => {
					const name = result.result?.results?.[i]?.name;
					const label = name ? `Variable "${name}" (mode "${updates[i].modeId}")` : values[i].label;
					return `${label}: ${TRANSLUCENT_COMPOSED_WARNING}`;
				});

				const allFailed = noItemSucceeded(result.result, "updated");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: !allFailed,
									message: `Batch updated ${result.result?.updated ?? 0} variables (${result.result?.failed ?? 0} failed)`,
									...result.result,
									...(warnings.length ? { warnings } : {}),
									timestamp: Date.now(),
								},
							),
						},
					],
					...(allFailed ? { isError: true as const } : {}),
				};
			} catch (error) {
				logger.error({ error }, "Failed to batch update variables");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error
											? error.message
											: String(error),
									message: "Failed to batch update variables",
									hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running and variable/mode IDs are correct",
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Setup design tokens (collection + modes + variables in one call)
	server.registerTool(
		"figma_setup_design_tokens",
		{
			description: "Create a complete design token structure in one operation: collection, modes, and all variables. Ideal for importing CSS custom properties or design tokens into Figma. Values may be literals OR DTCG-style brace references ('{color.blue.600}', or set-qualified '{primitives.color.blue.600}') that resolve to variable ALIASES — first against variables created in this same call, then against existing local variables. Unresolvable references skip that value with a per-item warning (the rest of the batch still applies), so semantic collections referencing primitives no longer need raw figma_execute. " + COMPOSED_NOTE + " Here either part can also be a brace reference such as '{color.grey.900}', which counts as an alias. " + OPACITY_PERCENT_NOTE + " Requires the " + PLUGIN_NAME + " plugin.",
			inputSchema: z.object({
				collectionName: z
					.string()
					.describe("Name for the token collection (e.g., 'Brand Tokens')"),
				modes: z
					.array(z.string().min(1))
					.min(1)
					.max(40)
					.describe(
						"Non-empty mode names (first becomes default). Example: ['Light', 'Dark']. Your Figma plan's per-collection mode limit applies at RUNTIME (e.g. Professional 10, Organization 20) — exceeding it fails with the file's real ceiling in planModeLimit, and the collection is removed (if removing it fails, the reply says rolledBack: false and gives its collectionId).",
					),
				tokens: z
					.array(
						z.object({
							name: z
								.string()
								.describe("Token name (e.g., 'color/primary')"),
							resolvedType: z
								.enum(["COLOR", "FLOAT", "STRING", "BOOLEAN"])
								.describe("Token type"),
							description: z
								.string()
								.optional()
								.describe("Optional description"),
							values: z
								.record(
									z.string(),
									z.union([z.string(), z.number(), z.boolean(), variableAliasValue, composedColorValueWithRefs]),
								)
								.describe(
									"Values keyed by mode NAME (not ID). Example: { 'Light': '#FFFFFF', 'Dark': '#000000' }. A string value wrapped in braces is an ALIAS reference resolved to another variable: '{color.blue.600}' matches variable name 'color/blue/600' — first among variables created in THIS call, then existing local variables (exact match, then case-insensitive). Set-qualified references ('{primitives.color.blue.600}') strip the leading collection name. Unresolvable references skip that value and surface in the response's warnings[]." +
										ALIAS_NOTE,
								),
						}),
					)
					.min(1)
					.max(100)
					.describe("Token definitions (1-100)"),
				fileKey: fileKeyArg,
			}),
		},
		async ({ collectionName, modes, tokens, fileKey }) => {
			const values = tokens.flatMap((t) =>
				Object.entries(t.values).map(([modeName, value]) => ({
					label: `Token "${t.name}" (mode "${modeName}")`,
					value,
					resolvedType: t.resolvedType,
				})),
			);
			const composed = checkComposedValues(values, { allowRefs: true });
			if (composed.refusal) return composedRefusal("Failed to setup design tokens", composed.refusal);
			const composedWarnings = composed.translucent.map((i) => `${values[i].label}: ${TRANSLUCENT_COMPOSED_WARNING}`);
			try {
				const connector = await getDesktopConnector(fileKey);

				const script = `
const collectionName = ${sandboxSafeJson(JSON.stringify(collectionName))};
const modeNames = ${sandboxSafeJson(JSON.stringify(modes))};
const tokenDefs = ${sandboxSafeJson(JSON.stringify(tokens))};

${HEX_TO_RGBA_HELPER}
${COMPOSED_VALUE_HELPER}

// Step 1: Create collection
const collection = figma.variables.createVariableCollection(collectionName);
const modeMap = {};

// Step 2: Set up modes - first mode renames the default mode that was
// auto-created, the rest are added. A failure in either comes AFTER the
// collection exists: remove it so a retry cannot create twins, hand back the
// ceiling a plan-limit error names ("in addMode: Limited to N modes only"),
// and say so when the removal itself failed.
let failedStep = '';
try {
  failedStep = 'The first mode could not be named "' + modeNames[0] + '": ';
  const defaultModeId = collection.modes[0].modeId;
  collection.renameMode(defaultModeId, modeNames[0]);
  modeMap[modeNames[0]] = defaultModeId;
  for (let i = 1; i < modeNames.length; i++) {
    failedStep = 'Mode "' + modeNames[i] + '" could not be added: ';
    modeMap[modeNames[i]] = collection.addMode(modeNames[i]);
  }
} catch (err) {
  const msg = String(err && err.message || err);
  const m = msg.match(/Limited to (\\d+) modes/);
  let rolledBack = true;
  let removeMsg = '';
  try {
    collection.remove();
  } catch (removeErr) {
    rolledBack = false;
    removeMsg = String(removeErr && removeErr.message || removeErr);
  }
  const failure = {
    error: failedStep + msg + (rolledBack
      ? ' — collection rolled back, nothing was created.'
      : ' — and removing the collection failed (' + removeMsg + '), so collection "' + collectionName + '" may still be in the file.'),
    planModeLimit: m ? parseInt(m[1], 10) : null,
    requested: modeNames.length,
    rolledBack: rolledBack
  };
  if (!rolledBack) failure.collectionId = collection.id;
  return failure;
}

// Step 3: Create all variables FIRST (values apply in a second pass so
// brace-reference values can alias variables created later in this call).
const results = [];
const warnings = [];
const resultByName = {};       // ONE results entry per token name — value-phase
                               // problems attach to it as valueErrors instead of
                               // pushing extra entries (which inflated created+failed
                               // past the token count).
const createdByName = {};      // exact name -> variable (this call)
const createdByLower = {};     // lowercased name -> variable (this call)
const createdDefs = [];        // { def, variable } for the value pass
for (const t of tokenDefs) {
  let variable = null;
  try {
    variable = figma.variables.createVariable(t.name, collection, t.resolvedType);
    if (t.description) variable.description = t.description;
    createdByName[t.name] = variable;
    createdByLower[t.name.toLowerCase()] = variable;
    createdDefs.push({ def: t, variable: variable });
    const entry = { success: true, name: t.name, id: variable.id };
    resultByName[t.name] = entry;
    results.push(entry);
  } catch (err) {
    // If createVariable succeeded before the throw, the variable EXISTS,
    // holding defaults for unset modes — report it so callers can clean
    // up or complete it instead of retrying into a duplicate.
    results.push(variable
      ? { success: false, name: t.name, error: String(err), created: true, id: variable.id, valueSet: false }
      : { success: false, name: t.name, error: String(err) });
  }
}

// Reference resolution: '{color.blue.600}' -> variable named 'color/blue/600'.
// Priority: created-in-this-call (exact, then case-insensitive; optionally
// set-qualified by THIS collection's name), then existing local variables
// (exact, then case-insensitive; optionally set-qualified by an existing
// collection's name).
function isReference(value) {
  return typeof value === 'string' && /^\\{[^{}]+\\}$/.test(value.trim());
}
let existingVars = null;
let existingCollections = null;
async function ensureExistingLoaded() {
  if (existingVars === null) {
    existingVars = await figma.variables.getLocalVariablesAsync();
    existingCollections = await figma.variables.getLocalVariableCollectionsAsync();
  }
}
function findCreated(name) {
  return createdByName[name] || createdByLower[name.toLowerCase()] || null;
}
async function resolveReference(raw) {
  const inner = raw.trim().slice(1, -1);
  const segments = inner.split('.').filter(function (s) { return s.length > 0; });
  if (segments.length === 0) return null;
  const fullName = segments.join('/');

  // 1. Variables created in THIS call.
  let match = findCreated(fullName);
  if (match) return match;
  if (segments.length > 1 && segments[0].toLowerCase() === collectionName.toLowerCase()) {
    match = findCreated(segments.slice(1).join('/'));
    if (match) return match;
  }

  // 2. Existing local variables.
  await ensureExistingLoaded();
  match = existingVars.find(function (v) { return v.name === fullName; });
  if (match) return match;
  const lowerName = fullName.toLowerCase();
  match = existingVars.find(function (v) { return v.name.toLowerCase() === lowerName; });
  if (match) return match;
  // 2b. Set-qualified: first segment names an existing collection.
  if (segments.length > 1) {
    const restName = segments.slice(1).join('/');
    const restLower = restName.toLowerCase();
    const setLower = segments[0].toLowerCase();
    for (const c of existingCollections) {
      if (c.name.toLowerCase() !== setLower) continue;
      let m = existingVars.find(function (v) { return v.variableCollectionId === c.id && v.name === restName; });
      if (!m) m = existingVars.find(function (v) { return v.variableCollectionId === c.id && v.name.toLowerCase() === restLower; });
      if (m) return m;
    }
  }
  return null;
}

// Step 4: Apply values — literals directly, brace references as aliases.
// Value-phase problems attach to the token's EXISTING results entry (as
// valueErrors) + warnings; they never add a second entry for the same name.
function noteValueProblem(name, message) {
  const entry = resultByName[name];
  if (entry) {
    entry.valueErrors = entry.valueErrors || [];
    entry.valueErrors.push(message);
  }
  warnings.push('Token "' + name + '": ' + message);
}
function warnUnresolvable(ref, tokenName, modeName) {
  const entry = resultByName[tokenName];
  if (entry) {
    entry.valueErrors = entry.valueErrors || [];
    entry.valueErrors.push('mode "' + modeName + '": unresolvable reference ' + ref + ' — value skipped.');
  }
  warnings.push('Unresolvable reference ' + ref + ' for token "' + tokenName + '" (mode "' + modeName + '") — no matching variable in this call or the local file. Value skipped.');
}
for (const entry of createdDefs) {
  const t = entry.def;
  const variable = entry.variable;
  let valuesSet = 0;
  for (const [modeName, value] of Object.entries(t.values)) {
    const modeId = modeMap[modeName];
    if (!modeId) { noteValueProblem(t.name, 'Unknown mode: ' + modeName + ' — value skipped.'); continue; }
    try {
      if (isReference(value)) {
        const target = await resolveReference(value);
        if (!target) { warnUnresolvable(value, t.name, modeName); continue; }
        variable.setValueForMode(modeId, figma.variables.createVariableAlias(target));
      } else if (isComposed(value)) {
        // A brace-reference part becomes an alias; one that doesn't resolve skips the value.
        const parts = { color: value.color, opacity: value.opacity };
        let unresolved = null;
        for (const key of ['color', 'opacity']) {
          if (!isReference(parts[key])) continue;
          const target = await resolveReference(parts[key]);
          if (!target) { unresolved = parts[key]; break; }
          parts[key] = figma.variables.createVariableAlias(target);
        }
        if (unresolved !== null) { warnUnresolvable(unresolved, t.name, modeName); continue; }
        variable.setValueForMode(modeId, composedForFigma(parts, t.resolvedType));
      } else if (typeof value === 'string' && value.startsWith('VariableID:')) {
        variable.setValueForMode(modeId, { type: 'VARIABLE_ALIAS', id: value });
      } else {
        const processed = t.resolvedType === 'COLOR' && typeof value === 'string' ? hexToRgba(value) : value;
        variable.setValueForMode(modeId, processed);
      }
      valuesSet++;
    } catch (err) {
      noteValueProblem(t.name, 'mode "' + modeName + '": ' + String(err));
    }
  }
  // A token that asked for values and got none exists without them: it failed.
  const result = resultByName[t.name];
  if (result && valuesSet === 0 && Object.keys(t.values).length > 0) {
    const valueErrors = result.valueErrors || [];
    result.success = false;
    result.created = true;
    result.valueSet = false;
    result.error = 'No value was set: ' + valueErrors.join('; ');
    result.valueErrors = valueErrors;
  }
}

return {
  collectionId: collection.id,
  collectionName: collectionName,
  modes: modeMap,
  created: results.filter(r => r.success).length,
  failed: results.filter(r => !r.success).length,
  results,
  warnings
};`;

				const timeout = Math.max(
					10000,
					tokens.length * 200 + modes.length * 500,
				);
				const result = await connector.executeCodeViaUI(
					script,
					Math.min(timeout, 30000),
				);

				if (result.error) {
					return {
						content: [
							{
								type: "text" as const,
								text: JSON.stringify(
									{
										error: result.error,
										message:
											"Design token setup failed during execution",
										hint: "Check the token definitions and ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is running",
									},
								),
							},
						],
						isError: true,
					};
				}

				// The script reports handled failures (e.g. mode-limit rollback) by
				// RETURNING an object with `error` — surface it as an error envelope
				// with its structured fields instead of spreading it into a success.
				if (result.result?.error) {
					const r = result.result;
					// A rollback whose remove() threw may have left the collection
					// in the file, so the file changed. Its hint wins over the
					// plan-limit one; planModeLimit stays in the reply.
					const leftBehind = r.rolledBack === false;
					if (leftBehind) options?.onVariableWrite?.();
					const hint = leftBehind
						? `Collection ${r.collectionId} may still be in the file, with no variables. Delete it with figma_delete_variable_collection, in the same file (pass the same fileKey, if you gave one), before running setup again, or the retry makes a second collection with the same name.`
						: typeof r.planModeLimit === "number"
							? "The file's plan limits how many modes a collection can have — see planModeLimit."
							: undefined;
					return {
						content: [
							{
								type: "text" as const,
								text: JSON.stringify({
									error: r.error,
									...(r.planModeLimit !== undefined
										? { planModeLimit: r.planModeLimit }
										: {}),
									...(r.requested !== undefined
										? { requested: r.requested }
										: {}),
									...(r.rolledBack !== undefined
										? { rolledBack: r.rolledBack }
										: {}),
									...(leftBehind ? { collectionId: r.collectionId } : {}),
									message: "Design token setup failed",
									...(hint !== undefined ? { hint } : {}),
								}),
							},
						],
						isError: true,
					};
				}

				options?.onVariableWrite?.();

				// The collection and its modes exist even when every token failed.
				const allFailed = noItemSucceeded(result.result, "created");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: !allFailed,
									message: allFailed
										? `Created collection "${collectionName}" with ${modes.length} mode(s), but all ${result.result.failed} tokens failed (see results).${leftoverVariablesNote(result.result)} The collection is still in the file: add variables with figma_batch_create_variables, or delete it with figma_delete_variable_collection, using collectionId.`
										: `Created collection "${collectionName}" with ${modes.length} mode(s) and ${result.result?.created ?? 0} tokens`,
									...result.result,
									warnings: [...composedWarnings, ...(result.result?.warnings ?? [])],
									timestamp: Date.now(),
								},
							),
						},
					],
					...(allFailed ? { isError: true as const } : {}),
				};
			} catch (error) {
				logger.error({ error }, "Failed to setup design tokens");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error
											? error.message
											: String(error),
									message: "Failed to setup design tokens",
									hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running in Figma",
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// ============================================================================
	// COMPONENT INSTANTIATION & PROPERTY TOOLS
	// ============================================================================

	// Tool: Instantiate Component
	server.registerTool(
		"figma_instantiate_component",
		{
			description: `Create an instance of a component from the design system.

**CRITICAL: Always pass BOTH componentKey AND nodeId together!**
Search results return both identifiers. Pass both so the tool can automatically fall back to nodeId if the component isn't published to a library. Most local/unpublished components require nodeId.

**IMPORTANT: Always re-search before instantiating!**
NodeIds are session-specific and may be stale from previous conversations. ALWAYS search for components at the start of each design session to get current, valid identifiers.

**VISUAL VALIDATION WORKFLOW:**
After instantiating components, use figma_take_screenshot to verify the result looks correct. Check placement, sizing, and visual balance.`,
			inputSchema: z.object({
				componentKey: z
					.string()
					.optional()
					.describe(
						"The component key from search results. Pass this WITH nodeId for automatic fallback.",
					),
				nodeId: z
					.string()
					.optional()
					.describe(
						"The node ID from search results. ALWAYS pass this alongside componentKey - most local components need it.",
					),
				variant: z
					.record(z.string(), z.string())
					.optional()
					.describe(
						"Which variant to place, by its property values (e.g., { Type: 'Simple', State: 'Active' }). Values are compared whole. For a property you leave out, the default variant's value is preferred. When the set has no such variant, its default one is placed, and the reply says so.",
					),
				overrides: z
					.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
					.optional()
					.describe(
						"Property overrides (e.g., { 'Button Label': 'Click Me' })",
					),
				position: z
					.object({
						x: z.number(),
						y: z.number(),
					})
					.optional()
					.describe("Position on canvas (default: 0, 0)"),
				parentId: z
					.string()
					.optional()
					.describe("Parent node ID to append the instance to"),
				fileKey: fileKeyArg,
			}),
		},
		async ({
			componentKey,
			nodeId,
			variant,
			overrides,
			position,
			parentId,
			fileKey,
		}) => {
			try {
				if (!componentKey && !nodeId) {
					throw new Error("Either componentKey or nodeId is required");
				}
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.instantiateComponent(
					componentKey || "",
					{
						nodeId,
						position,
						overrides,
						variant,
						parentId,
					},
				);

				if (!result.success) {
					throw new Error(result.error || "Failed to instantiate component");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message:
										result.warnings && result.warnings.length
											? "Component instantiated, with warnings (see warnings)"
											: "Component instantiated successfully",
									instance: result.instance,
									...(result.warnings && result.warnings.length
										? { warnings: result.warnings }
										: {}),
									timestamp: Date.now(),
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to instantiate component");
				const errorText = error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error: errorText,
									message: "Failed to instantiate component",
									hint: hintUnlessDeleted(errorText, "Make sure the component key is correct and the " + PLUGIN_NAME_WITH_OLD + " plugin is running"),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// ============================================================================
	// Component Property Management Tools
	// ============================================================================

	// Tool: Set Node Description
	server.registerTool(
		"figma_set_description",
		{
			description: "Set the description text on a component or component set. Descriptions appear in Dev Mode and help document design intent. Supports plain text and markdown formatting. The reply has the markdown as Figma kept it, and a warning when that says something else than what was sent.",
			inputSchema: z.object({
				nodeId: z
					.string()
					.describe(
						"The node ID of the component or component set to update (e.g., '123:456')",
					),
				description: z.string().describe("The plain text description to set"),
				descriptionMarkdown: z
					.string()
					.optional()
					.describe("Optional rich text description using markdown formatting, in place of description. An empty one counts as left out. Nest lists by 4 spaces: Figma flattens 2."),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, description, descriptionMarkdown, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.setNodeDescription(
					nodeId,
					description,
					descriptionMarkdown,
				);

				if (!result.success) {
					throw new Error(result.error || "Failed to set description");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: "Description set successfully",
									node: result.node,
									warnings: result.warnings,
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to set description");
				const errorText = error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error: errorText,
									hint: hintUnlessDeleted(errorText, "Make sure the node is a component or a component set"),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Add Component Property
	server.registerTool(
		"figma_add_component_property",
		{
			description: "Add a new component property to a component or component set. Properties enable dynamic content and behavior in component instances. Supported types: BOOLEAN (toggle), TEXT (string), INSTANCE_SWAP (component swap), VARIANT (variant selection), SLOT (freeform slot — prefer figma_create_slot for new slots).",
			inputSchema: z.object({
				nodeId: z.string().describe("The component or component set node ID"),
				propertyName: z
					.string()
					.describe(
						"Name for the new property (e.g., 'Show Icon', 'Button Label', 'Content')",
					),
				type: z
					.enum(["BOOLEAN", "TEXT", "INSTANCE_SWAP", "VARIANT", "SLOT"])
					.describe(
						"Property type: BOOLEAN for toggles, TEXT for strings, INSTANCE_SWAP for component swaps, VARIANT for variant selection, SLOT for freeform slot areas",
					),
				defaultValue: z
					.union([z.string(), z.number(), z.boolean()])
					.optional()
					.describe(
						"Default value. Required for TEXT (string), INSTANCE_SWAP (component id), and VARIANT (a non-empty variant option name — Figma rejects empty). Optional for BOOLEAN (defaults false). Omit for SLOT.",
					),
				description: z
					.string()
					.optional()
					.describe("Property description (SLOT properties only)"),
				preferredValues: z
					.array(
						z.object({
							type: z.enum(["COMPONENT", "COMPONENT_SET"]),
							key: z.string(),
						}),
					)
					.optional()
					.describe("Preferred components (INSTANCE_SWAP and SLOT only)"),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, propertyName, type, defaultValue, description, preferredValues, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const options: Record<string, unknown> = {};
				if (description) options.description = description;
				if (preferredValues) options.preferredValues = preferredValues;

				// SLOT is the only type that takes no default. VARIANT requires a
				// non-empty default (Figma rejects ''), and TEXT/INSTANCE_SWAP fail
				// deep in the plugin with opaque errors when the default is missing —
				// validate here so the caller gets an actionable message.
				if (
					(type === "TEXT" || type === "INSTANCE_SWAP" || type === "VARIANT") &&
					(defaultValue === undefined || defaultValue === "")
				) {
					throw new Error(
						`defaultValue is required for ${type} properties` +
							(type === "INSTANCE_SWAP"
								? " (a component id)"
								: type === "VARIANT"
									? " (a non-empty variant option name)"
									: ""),
					);
				}
				const resolvedDefault =
					type === "SLOT" ? "" : (defaultValue ?? (type === "BOOLEAN" ? false : ""));

				const result = await connector.addComponentProperty(
					nodeId,
					propertyName,
					type,
					resolvedDefault,
					Object.keys(options).length > 0 ? options : undefined,
				);

				if (!result.success) {
					throw new Error(result.error || "Failed to add property");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: "Component property added",
									propertyName: result.propertyName,
									hint: type === "SLOT"
										? "No slot uses this property yet. Make one with figma_create_slot and shareWith, or bind a frame with figma_add_slot_property and propertyKey: give the full name above, suffix included."
										: "The property name includes a unique suffix (e.g., 'Show Icon#123:456'). Use the full name for editing/deleting.",
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to add component property");
				const errorText = error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error: errorText,
									hint: hintUnlessDeleted(errorText, "Cannot add properties to variant components. Add to the parent component set instead."),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Edit Component Property
	server.registerTool(
		"figma_edit_component_property",
		{
			description: "Edit an existing component property. Can change the name, default value, or preferred values (for INSTANCE_SWAP). Use the full property name including the unique suffix.",
			inputSchema: z.object({
				nodeId: z.string().describe("The component or component set node ID"),
				propertyName: z
					.string()
					.describe(
						"The full property name with suffix (e.g., 'Show Icon#123:456')",
					),
				newValue: z
					.object({
						name: z.string().optional().describe("New name for the property"),
						defaultValue: z
							.union([z.string(), z.number(), z.boolean()])
							.optional()
							.describe("New default value"),
						preferredValues: z
							.array(
								z.object({
									type: z
										.enum(["COMPONENT", "COMPONENT_SET"])
										.describe("Type of preferred value"),
									key: z.string().describe("Component or component set key"),
								}),
							)
							.optional()
							.describe("Preferred values (INSTANCE_SWAP only)"),
					})
					.describe("Object with the values to update"),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, propertyName, newValue, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.editComponentProperty(
					nodeId,
					propertyName,
					newValue,
				);

				if (!result.success) {
					throw new Error(result.error || "Failed to edit property");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: "Component property updated",
									propertyName: result.propertyName,
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to edit component property");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Delete Component Property
	server.registerTool(
		"figma_delete_component_property",
		{
			description: "Delete a component property. Works with BOOLEAN, TEXT, INSTANCE_SWAP, and SLOT properties (not VARIANT). Deleting a SLOT property turns its slots into plain frames and drops what instances had put in them. The reply lists the slots. This is a destructive operation.",
			inputSchema: z.object({
				nodeId: z.string().describe("The component or component set node ID"),
				propertyName: z
					.string()
					.describe(
						"The full property name with suffix (e.g., 'Show Icon#123:456')",
					),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, propertyName, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.deleteComponentProperty(
					nodeId,
					propertyName,
				);

				if (!result.success) {
					throw new Error(result.error || "Failed to delete property");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: "Component property deleted",
									// Only for a SLOT property, and only from a plugin that looks.
									noLongerSlots: result.data?.noLongerSlots,
									note: result.data?.noLongerSlots?.length
										? "These layers are plain frames now, and kept their own content. In instances, whatever was added or changed there is gone, and the component's own content shows instead."
										: undefined,
									warning: result.data?.warning,
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to delete component property");
				const errorText = error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error: errorText,
									hint: hintUnlessDeleted(errorText, "Cannot delete VARIANT properties. BOOLEAN, TEXT, INSTANCE_SWAP, and SLOT can be deleted."),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// ============================================================================
	// Node Manipulation Tools
	// ============================================================================

	// Tool: Resize Node
	server.registerTool(
		"figma_resize_node",
		{
			description: "Resize a node. Without a height it keeps the one it has, and text that sets its own height goes on doing so. By default respects child constraints; use withConstraints=false to ignore them. " +
				"The reply gives the size the node ended up with, and sizingChanged when the resize changed how it sizes itself, such as from FILL to FIXED.",
			inputSchema: z.object({
				nodeId: z.string().describe("The node ID to resize"),
				width: z.number().min(0.01).describe("New width in pixels"),
				height: z.number().optional().describe("New height in pixels. Leave it out to change only the width."),
				withConstraints: z
					.boolean()
					.optional()
					.default(true)
					.describe(
						"Whether to apply child constraints during resize (default: true)",
					),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, width, height, withConstraints, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.resizeNode(
					nodeId,
					width,
					height,
					withConstraints,
				);

				if (!result.success) {
					throw new Error(result.error || "Failed to resize node");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: `Node resized to ${result.node?.width}x${result.node?.height}`,
									node: result.node,
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to resize node");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Move Node
	server.registerTool(
		"figma_move_node",
		{
			description: "Move a node to a new position within its parent.",
			inputSchema: z.object({
				nodeId: z.string().describe("The node ID to move"),
				x: z.number().describe("New X position"),
				y: z.number().describe("New Y position"),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, x, y, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.moveNode(nodeId, x, y);

				if (!result.success) {
					throw new Error(result.error || "Failed to move node");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: `Node moved to (${x}, ${y})`,
									node: result.node,
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to move node");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Set Node Fills
	server.registerTool(
		"figma_set_fills",
		{
			description: "Set the fill colors on a node. Accepts hex color strings (e.g., '#FF0000'). To bind a fill to a design token / color variable, pass that fill's variableId — the variable drives the color and this works on any Figma plan via the " + PLUGIN_NAME + " plugin (no raw figma_execute needed). " + REBIND_NOTE,
			inputSchema: z.object({
				nodeId: z.string().describe("The node ID to modify"),
				fills: z
					.array(
						z.object({
							type: z
								.literal("SOLID")
								.describe("Fill type (currently only SOLID supported)"),
							color: z
								.string()
								.optional()
								.describe(
									"Hex color string (e.g., '#FF0000', '#FF000080' for transparency). Optional when variableId is provided. Ignored when variableId is set.",
								),
							opacity: z
								.number()
								.optional()
								.describe("Opacity 0-1 (default: 1). " + VARIABLE_OPACITY_NOTE),
							variableId: z
								.string()
								.optional()
								.describe(
									"Bind this fill's color to a Figma variable by id (e.g. 'VariableID:1:23' from figma_get_variables). When set, the variable drives the color. Import library variables first via figma_import_library_variable.",
								),
						}),
					)
					.describe("Array of fill objects"),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, fills, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.executeCodeViaUI(
					buildSetPaintsScript({ nodeId, target: "fills", paints: fills }),
					NODE_LOOKUP_TIMEOUT_MS,
				);

				if (!result?.success) {
					throw new Error(result?.error || "Failed to set fills");
				}

				const warning = ignoredOpacityWarning(fills, "fill");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: "Fills updated",
									node: result.result?.node,
									...(warning ? { warning } : {}),
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to set fills");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Set Image Fill on nodes
	server.registerTool(
		"figma_set_image_fill",
		{
			description: "Set an image fill on one or more Figma nodes. The imageData parameter accepts a base64-encoded " +
			"image string (JPEG/PNG), at most 4096 px wide and 4096 px tall. The image is decoded in the " + PLUGIN_NAME + " plugin's window and passed " +
			"as raw bytes to the Figma plugin. Requires the " + PLUGIN_NAME + " plugin.",
			inputSchema: z.object({
				nodeIds: z.array(z.string()).describe("Array of node IDs to apply the image fill to"),
				imageData: z.string().describe("Base64-encoded image data (JPEG/PNG)"),
				scaleMode: z.enum(["FILL", "FIT", "CROP", "TILE"]).optional().describe("How the image fills the node (default: FILL)"),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeIds, imageData, scaleMode, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.setImageFill(nodeIds, imageData, scaleMode || "FILL");

				if (!result.success) {
					throw new Error(result.error || "Failed to set image fill");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								success: true,
								message: `Image fill applied to ${result.updatedCount || 0} node(s)`,
								imageHash: result.imageHash,
								nodes: result.nodes,
								warnings: result.warnings,
							}),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to set image fill");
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

	// Tool: Set Node Strokes
	server.registerTool(
		"figma_set_strokes",
		{
			description: "Set the stroke (border) on a node. Accepts hex color strings and optional stroke weight. To bind a stroke to a design token / color variable, pass that stroke's variableId — works on any Figma plan via the " + PLUGIN_NAME + " plugin. " + REBIND_NOTE,
			inputSchema: z.object({
				nodeId: z.string().describe("The node ID to modify"),
				strokes: z
					.array(
						z.object({
							type: z.literal("SOLID").describe("Stroke type"),
							color: z
								.string()
								.optional()
								.describe("Hex color string. Optional when variableId is provided. Ignored when variableId is set."),
							opacity: z.number().optional().describe("Opacity 0-1. " + VARIABLE_OPACITY_NOTE),
							variableId: z
								.string()
								.optional()
								.describe(
									"Bind this stroke's color to a Figma variable by id (e.g. 'VariableID:1:23' from figma_get_variables). When set, the variable drives the color.",
								),
						}),
					)
					.describe("Array of stroke objects"),
				strokeWeight: z
					.number()
					.optional()
					.describe("Stroke thickness in pixels"),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, strokes, strokeWeight, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.executeCodeViaUI(
					buildSetPaintsScript({ nodeId, target: "strokes", paints: strokes, strokeWeight }),
					NODE_LOOKUP_TIMEOUT_MS,
				);

				if (!result?.success) {
					throw new Error(result?.error || "Failed to set strokes");
				}

				const warning = ignoredOpacityWarning(strokes, "stroke");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: "Strokes updated",
									node: result.result?.node,
									...(warning ? { warning } : {}),
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to set strokes");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Clone Node
	server.registerTool(
		"figma_clone_node",
		{
			description: "Duplicate a node. The copy goes on the page that's open in Figma, with the original's x and y; the reply has its parentId. A copy of a variant is a component of its own, outside the set, and its layers lose their links to the set's properties. To make a new variant, pass variantName: the copy then goes into the set, below the other variants, with its links and slots.",
			inputSchema: z.object({
				nodeId: z.string().describe("The node ID to clone"),
				variantName: z
					.string()
					.optional()
					.describe("Only for a variant: makes the copy a new variant of the same set, with this name, such as 'Size=S, State=Pressed'. Give each of the set's properties a value; a new value is fine, but the combination can't be one the set has. figma_arrange_component_set lays the set out again afterwards."),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, variantName, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.cloneNode(nodeId, variantName);

				if (!result.success) {
					throw new Error(result.error || "Failed to clone node");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: "Node cloned",
									clonedNode: result.node,
									...(result.warnings ? { warnings: result.warnings } : {}),
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to clone node");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Delete Node
	server.registerTool(
		"figma_delete_node",
		{
			description: "Delete a node from the canvas. WARNING: This is a destructive operation. One undo in Figma brings everything back. A frame, group, section or page that holds main components or component sets, at any depth, isn't deleted unless deleteComponents is true, because that would turn their instances into plain frames, on every page. Deleting a component or a component set itself doesn't do that.",
			inputSchema: z.object({
				nodeId: z.string().describe("The node ID to delete"),
				deleteComponents: z
					.boolean()
					.optional()
					.describe("Also delete the main components and component sets inside the node. They're removed first, which keeps their instances instances. The reply lists them. Ask the person before you set it."),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, deleteComponents, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.deleteNode(nodeId, deleteComponents);

				if (!result.success) {
					throw new Error(result.error || "Failed to delete node");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: "Node deleted",
									deleted: result.deleted,
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to delete node");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Rename Node
	server.registerTool(
		"figma_rename_node",
		{
			description: "Rename a node in the layer panel.",
			inputSchema: z.object({
				nodeId: z.string().describe("The node ID to rename"),
				newName: z.string().describe("The new name for the node"),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, newName, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.renameNode(nodeId, newName);

				if (!result.success) {
					throw new Error(result.error || "Failed to rename node");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: `Node renamed to "${newName}"`,
									node: result.node,
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to rename node");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Set Text Content
	server.registerTool(
		"figma_set_text",
		{
			description: "Set the text of a text node, and optionally its font size, family and style. " +
				"What already matches is left alone, so pass the text it has to change only the font or size. New text drops formatting on parts of the old one. " +
				"A font style the family doesn't have is refused before anything changes, and the error lists the ones it has. " +
				"The reply gives the fonts and sizes the text now has (fonts, fontSizes), what was written (changed), and warnings: a text style this took off the layer, or a style the new family lacks.",
			inputSchema: z.object({
				nodeId: z.string().describe("The text node ID"),
				text: z.string().describe("The new text content"),
				fontSize: z.number().min(1).optional().describe("Optional font size to set"),
				fontFamily: z
					.string()
					.min(1)
					.optional()
					.describe("Optional font family to apply (e.g., 'Inter'). Without fontStyle, each part keeps its style, or gets Regular where the family lacks it, with a warning."),
				fontStyle: z
					.string()
					.min(1)
					.optional()
					.describe(
						"Optional font style/weight to apply (e.g., 'Bold', 'Semi Bold'). Case, spaces and hyphens don't matter. Text in several families needs fontFamily too.",
					),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, text, fontSize, fontFamily, fontStyle, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.setTextContent(nodeId, text, { fontSize, fontFamily, fontStyle });

				if (!result.success) {
					throw new Error(result.error || "Failed to set text");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: result.node?.changed?.length === 0
										? "Nothing to change: the text, font and size already match"
										: "Text content updated",
									node: result.node,
									warnings: result.warnings,
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to set text content");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error: error instanceof Error ? error.message : String(error),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Create Child Node
	server.registerTool(
		"figma_create_child",
		{
			description: "Create a new child node inside a parent container. Always place inside an existing Section or Frame — never on a bare page. If no suitable parent exists, create a Section first. Clean up any empty or orphaned nodes if the operation fails.",
			inputSchema: z.object({
				parentId: z.string().describe("The parent node ID"),
				nodeType: z
					.enum(["RECTANGLE", "ELLIPSE", "FRAME", "TEXT", "LINE", "POLYGON", "STAR", "VECTOR"])
					.describe("Type of node to create"),
				properties: z
					.object({
						name: z.string().optional().describe("Name for the new node"),
						x: z.number().optional().describe("X position within parent"),
						y: z.number().optional().describe("Y position within parent"),
						width: z.number().optional().describe("Width (default: 100, or as wide as the text)"),
						height: z.number().optional().describe("Height (default: 100). For TEXT, leave it out and the layer is as tall as its text; with one, it's a fixed box."),
						fills: z
							.array(
								z.object({
									type: z.literal("SOLID"),
									color: z.string(),
								}),
							)
							.optional()
							.describe("Fill colors (hex strings)"),
						text: z
							.string()
							.optional()
							.describe("Text content (for TEXT nodes only)"),
					})
					.optional()
					.describe("Properties for the new node"),
				fileKey: fileKeyArg,
			}),
		},
		async ({ parentId, nodeType, properties, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.createChildNode(
					parentId,
					nodeType,
					properties,
				);

				if (!result.success) {
					throw new Error(result.error || "Failed to create node");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: `Created ${nodeType} node`,
									node: result.node,
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to create child node");
				const errorText = error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error: errorText,
									hint: hintUnlessDeleted(errorText, "Make sure the parent node supports children (frames, groups, etc.)"),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// ============================================================================
	// Component Set Arrangement Tool
	// ============================================================================

	// Builds the in-place grid arrangement script. Shared by
	// figma_arrange_component_set and figma_create_component_set (autoArrange).
	const buildArrangeComponentSetCode = (
		componentSetId: string | null,
		componentSetName: string | null,
		options?: { gap?: number; cellPadding?: number; columnProperty?: string },
		// figma_create_component_set sets it: its new set has no container of its own
		{ freshSet = false }: { freshSet?: boolean } = {},
	): string => `
// Arrange component set
// ============================================================================
// COMPONENT SET ARRANGEMENT WITH PROPER LABELS AND CONTAINER
// Creates: White container frame -> Row labels (left) -> Column headers (top) -> Component set (center)
// Uses auto-layout for proper alignment of labels with grid cells
// IN PLACE: variants are rearranged on the existing set, so the set keeps its
// node ID and placed instances stay linked.
// RE-RUN: replaces the container a previous run built around this set, only
// when it holds nothing but that previous arrangement. If it holds anything
// else (other components or instances, notes, images...), it is kept and the
// new one goes beside it. Other component sets and their containers aren't
// touched.
// ============================================================================

// Configuration
const config = ${JSON.stringify(options || {})};
const gap = config.gap ?? 24;
const cellPadding = config.cellPadding ?? 20;
const columnProperty = config.columnProperty || null;

// Layout constants
const LABEL_FONT_SIZE = 12;
const LABEL_COLOR = { r: 0.4, g: 0.4, b: 0.4 };  // Gray text
const TITLE_FONT_SIZE = 24;
const TITLE_COLOR = { r: 0.1, g: 0.1, b: 0.1 };  // Dark text
const CONTAINER_PADDING = 40;
const LABEL_GAP = 16;  // Gap between labels and component set
const COLUMN_HEADER_HEIGHT = 32;
const KEPT_CONTAINER_GAP = 80;  // Gap between a kept old container and the new one

// Find the component set
let componentSet = null;
const csId = ${JSON.stringify(componentSetId || null)};
const csName = ${JSON.stringify(componentSetName || null)};

if (csId) {
	componentSet = await figma.getNodeByIdAsync(csId);
} else if (csName) {
	const allNodes = figma.currentPage.findAll(n => n.type === "COMPONENT_SET" && n.name === csName);
	componentSet = allNodes[0];
} else {
	const selection = figma.currentPage.selection;
	componentSet = selection.find(n => n.type === "COMPONENT_SET");
}

if (!componentSet) {
	return { error: "Component set not found. Provide componentSetId, componentSetName, or select a component set." };
}
if (componentSet.removed) {
	return { error: "The component set was deleted. Call figma_search_components for current IDs." };
}
if (componentSet.type !== "COMPONENT_SET") {
	return { error: "Component set not found. Provide componentSetId, componentSetName, or select a component set." };
}
if (componentSet.remote === true) {
	return { error: "The component set is from a library, so it can't be arranged in this file." };
}

// The page a node is on. Null when it's on none: a deleted set still resolves by
// ID, without a parent.
const pageOf = (node) => {
	for (let n = node; n && !n.removed; n = n.parent) {
		if (n.type === "PAGE") return n;
	}
	return null;
};

// The set's own page: by id the set can be on any page.
const page = pageOf(componentSet);
if (!page) {
	return { error: "The component set was deleted. Call figma_search_components for current IDs." };
}

// Everything that has to be waited for comes here, before anything is read or
// changed: the labels' fonts, and the page, since the plugin runs with
// documentAccess "dynamic-page". If one can't load, the document is left as it was.
await figma.loadFontAsync({ family: "Inter", style: "Regular" });
await figma.loadFontAsync({ family: "Inter", style: "Semi Bold" });
await page.loadAsync();

// People go on working in the meantime. From here to where the set has moved,
// nothing waits, so what's read stays true.
const pageNow = pageOf(componentSet);
if (!pageNow) {
	return { error: "The component set was deleted. Call figma_search_components for current IDs." };
}
if (pageNow.id !== page.id) {
	return { error: "The component set was moved to another page in the meantime, so nothing was changed. Call this again." };
}
const onCurrentPage = page.id === figma.currentPage.id;

// Absolute page coordinates — the set may be nested inside a previous
// arrangement container, so relative x/y would be wrong for placement
const csAbsX = componentSet.absoluteTransform[0][2];
const csAbsY = componentSet.absoluteTransform[1][2];
const csOriginalName = componentSet.name;

// Get all variant components
const variants = componentSet.children.filter(n => n.type === "COMPONENT");
if (variants.length === 0) {
	return { error: "No variants found in component set" };
}

// Parse variant properties from names
const parseVariantName = (name) => {
	const props = {};
	const parts = name.split(",");
	for (const part of parts) {
		const [key, value] = part.split("=");
		if (key && value) {
			props[key.trim()] = value.trim();
		}
	}
	return props;
};

// Collect all properties and their unique values (preserving order)
const propertyValues = {};
const propertyOrder = [];
for (const variant of variants) {
	const props = parseVariantName(variant.name);
	for (const [key, value] of Object.entries(props)) {
		if (!propertyValues[key]) {
			propertyValues[key] = new Set();
			propertyOrder.push(key);
		}
		propertyValues[key].add(value);
	}
}
// Figma takes the top-left variant for the default one, so the default's values
// come first: that puts it in the first row and column.
const defaultBefore = componentSet.defaultVariant;
const defaultValues = parseVariantName(defaultBefore.name);
for (const key of Object.keys(propertyValues)) {
	const values = Array.from(propertyValues[key]);
	propertyValues[key] = values.filter(v => v === defaultValues[key]).concat(values.filter(v => v !== defaultValues[key]));
}

// Determine grid structure: columns = last property (usually State), rows = other properties
if (propertyOrder.length === 0) {
	return { error: 'The variants of "' + csOriginalName + '" have no names like "State=Hover", so there is nothing to arrange them by, and nothing was changed.' };
}
const unclear = variants.filter(variant => Object.keys(parseVariantName(variant.name)).length < propertyOrder.length);
if (unclear.length > 0) {
	return { error: 'These variants of "' + csOriginalName + '" don\\'t give each property a value: ' + unclear.map(variant => '"' + variant.name + '"').join(", ") + ". The properties are " + propertyOrder.join(", ") + ". Nothing was changed: rename them first." };
}
if (columnProperty && !propertyOrder.includes(columnProperty)) {
	return { error: '"' + csOriginalName + '" has no property "' + columnProperty + '", so nothing was changed. Its properties: ' + propertyOrder.join(", ") + "." };
}
const columnProp = columnProperty || propertyOrder[propertyOrder.length - 1];
const columnValues = propertyValues[columnProp];
const rowProps = propertyOrder.filter(p => p !== columnProp);

// Generate all row combinations
const generateRowCombinations = (props, values) => {
	if (props.length === 0) return [{}];
	if (props.length === 1) {
		return values[props[0]].map(v => ({ [props[0]]: v }));
	}
	const result = [];
	const firstProp = props[0];
	const restProps = props.slice(1);
	const restCombos = generateRowCombinations(restProps, values);
	for (const value of values[firstProp]) {
		for (const combo of restCombos) {
			result.push({ [firstProp]: value, ...combo });
		}
	}
	return result;
};
const rowCombinations = generateRowCombinations(rowProps, propertyValues);

const totalCols = columnValues.length;
const totalRows = rowCombinations.length;

// Calculate max variant dimensions
let maxVariantWidth = 0;
let maxVariantHeight = 0;
for (const v of variants) {
	if (v.width > maxVariantWidth) maxVariantWidth = v.width;
	if (v.height > maxVariantHeight) maxVariantHeight = v.height;
}

// Calculate cell dimensions (each cell in the grid)
const cellWidth = Math.ceil(maxVariantWidth + cellPadding);
const cellHeight = Math.ceil(maxVariantHeight + cellPadding);

// Calculate component set dimensions
const edgePadding = 24;  // Padding inside component set
const csWidth = (totalCols * cellWidth) + ((totalCols - 1) * gap) + (edgePadding * 2);
const csHeight = (totalRows * cellHeight) + ((totalRows - 1) * gap) + (edgePadding * 2);

// ============================================================================
// STEP 1: Find this set's container from a previous run (nothing changes here)
// Only the nearest "Component Container" frame around this set is a candidate;
// nothing else on the page is looked at. It is replaced only if it holds
// nothing but what STEPS 4-6 build around this set. Anything else in it is
// someone else's: the container is kept and the new one goes beside it.
// A set figma_create_component_set has just combined has no container of its
// own, so for it there is no candidate (freshSet), whatever frame it is in.
// ============================================================================
const freshSet = ${JSON.stringify(freshSet)};
let oldContainer = null;
for (let n = componentSet.parent; n && !freshSet && n.type !== "PAGE"; n = n.parent) {
	if (n.type === "FRAME" && n.name === "Component Container") {
		oldContainer = n;
		break;
	}
}

// What STEPS 4-6 build, by part: [type, name, part] for each child a part may
// hold. A name ending in "*" matches by prefix; "*" alone matches any name.
// Absent parts are fine: this lists what may be there, not what must be.
const ARRANGER_PARTS = {
	container: [["TEXT", "Title", "leaf"], ["FRAME", "Content Row", "contentRow"]],
	contentRow: [["FRAME", "Row Labels", "rowLabels"], ["FRAME", "Grid Column", "gridColumn"]],
	rowLabels: [["FRAME", "Spacer", "leaf"], ["FRAME", "Row Gap", "leaf"], ["FRAME", "Row: *", "labelCell"]],
	gridColumn: [["FRAME", "Column Headers", "columnHeaders"], ["FRAME", "Component Set Wrapper", "leaf"]],
	columnHeaders: [["FRAME", "Col: *", "labelCell"]],
	labelCell: [["TEXT", "*", "leaf"]],
	leaf: [],
};
const partOf = (parentPart, node) => {
	for (const [type, name, part] of ARRANGER_PARTS[parentPart]) {
		const nameMatches = name.endsWith("*") ? node.name.startsWith(name.slice(0, -1)) : node.name === name;
		if (node.type === type && nameMatches) return part;
	}
	return null;
};

// Walks the container's layers, skipping this set wherever it is: its own
// variants are COMPONENTs and may hold instances (icons), which must not make
// the container look shared. The wrapper is a leaf because the set is its only
// layer. A foreign layer is reported once, not walked into.
const findForeignLayers = (node, part, found) => {
	for (const child of node.children) {
		if (child.id === componentSet.id) continue;
		const childPart = partOf(part, child);
		if (childPart === null) {
			found.push(child);
		} else if ("children" in child) {
			findForeignLayers(child, childPart, found);
		}
	}
	return found;
};

// Recorded before anything changes: a kept container hugs its contents and
// shrinks once the set moves out of it
let oldParent = null;
let oldIndex = -1;
let oldX = 0;
let oldY = 0;
let oldWidth = 0;
let keptReason = null;
if (oldContainer) {
	oldParent = oldContainer.parent;
	oldIndex = oldParent.children.findIndex(n => n.id === oldContainer.id);
	oldX = oldContainer.x;
	oldY = oldContainer.y;
	oldWidth = oldContainer.width;
	const foreign = findForeignLayers(oldContainer, "container", []);
	if (foreign.length > 0) {
		const named = foreign.slice(0, 3).map(n => '"' + n.name + '" (' + n.type + ")").join(", ");
		keptReason = "It also holds layers the arranger didn't make: " + named +
			(foreign.length > 3 ? " and " + (foreign.length - 3) + " more" : "") +
			". The set was moved out and the old container left in place.";
	}
}

// ============================================================================
// STEP 2: Prepare the EXISTING component set for manual grid positioning.
// No clone/remove/combineAsVariants — the set keeps its node ID, so all
// placed instances survive.
// ============================================================================

// Auto-layout would ignore manual x/y on children — disable it if present
if ("layoutMode" in componentSet && componentSet.layoutMode !== "NONE") {
	componentSet.layoutMode = "NONE";
}

// Apply purple dashed border (Figma's native component set styling)
componentSet.strokes = [{
	type: 'SOLID',
	color: { r: 151/255, g: 71/255, b: 255/255 }  // Figma's purple: #9747FF
}];
componentSet.dashPattern = [10, 5];
componentSet.strokeWeight = 1;
componentSet.strokeAlign = "INSIDE";

// ============================================================================
// STEP 3: Arrange variants in grid pattern inside component set (in place)
// ============================================================================
for (const variant of variants) {
	const props = parseVariantName(variant.name);
	const colValue = props[columnProp];
	const colIdx = columnValues.indexOf(colValue);

	// Find matching row
	let rowIdx = -1;
	for (let i = 0; i < rowCombinations.length; i++) {
		const combo = rowCombinations[i];
		let match = true;
		for (const [key, value] of Object.entries(combo)) {
			if (props[key] !== value) {
				match = false;
				break;
			}
		}
		if (match) {
			rowIdx = i;
			break;
		}
	}

	if (colIdx >= 0 && rowIdx >= 0) {
		// Calculate cell position
		const cellX = edgePadding + colIdx * (cellWidth + gap);
		const cellY = edgePadding + rowIdx * (cellHeight + gap);

		// Center variant within cell
		const variantX = Math.round(cellX + (cellWidth - variant.width) / 2);
		const variantY = Math.round(cellY + (cellHeight - variant.height) / 2);

		variant.x = variantX;
		variant.y = variantY;
	}
}

// Resize component set to fit grid
componentSet.resize(csWidth, csHeight);

// Variants are centered in their cells, so a taller neighbor can start higher than
// the default one, and Figma can take that one instead. In its cell's corner, no
// variant is above or left of it.
if (componentSet.defaultVariant.id !== defaultBefore.id) {
	defaultBefore.x = edgePadding;
	defaultBefore.y = edgePadding;
}
const defaultNow = componentSet.defaultVariant;

// ============================================================================
// STEP 4: Create white container frame with proper structure
// ============================================================================

// Everything this run creates is tracked. If anything throws before the set has
// moved into its wrapper, those layers are removed again; the component set keeps
// the changes earlier steps made to it (layout, stroke, variant positions,
// resize). Once the set is in the wrapper nothing is removed, because
// removing the container would delete the person's component set.
const created = [];
function track(node) {
	created.push(node);
	return node;
}
let containerFrame = null;
let componentSetWrapper = null;

try {
	// Create the main container frame (white background)
	containerFrame = track(figma.createFrame());
	containerFrame.name = "Component Container";
	containerFrame.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }];  // White
	containerFrame.cornerRadius = 8;
	containerFrame.layoutMode = 'VERTICAL';
	containerFrame.primaryAxisSizingMode = 'AUTO';
	containerFrame.counterAxisSizingMode = 'AUTO';
	containerFrame.paddingTop = CONTAINER_PADDING;
	containerFrame.paddingRight = CONTAINER_PADDING;
	containerFrame.paddingBottom = CONTAINER_PADDING;
	containerFrame.paddingLeft = CONTAINER_PADDING;
	containerFrame.itemSpacing = 24;

	// Add title
	const titleText = track(figma.createText());
	titleText.name = "Title";
	titleText.characters = csOriginalName;
	titleText.fontSize = TITLE_FONT_SIZE;
	titleText.fontName = { family: "Inter", style: "Semi Bold" };
	titleText.fills = [{ type: 'SOLID', color: TITLE_COLOR }];
	// Append to parent FIRST, then set layoutSizing
	containerFrame.appendChild(titleText);
	titleText.layoutSizingHorizontal = 'HUG';
	titleText.layoutSizingVertical = 'HUG';

	// Create content row (horizontal: row labels + grid column)
	const contentRow = track(figma.createFrame());
	contentRow.name = "Content Row";
	contentRow.fills = [];  // Transparent
	contentRow.layoutMode = 'HORIZONTAL';
	contentRow.primaryAxisSizingMode = 'AUTO';
	contentRow.counterAxisSizingMode = 'AUTO';
	contentRow.itemSpacing = LABEL_GAP;
	contentRow.counterAxisAlignItems = 'MIN';  // Align to top
	containerFrame.appendChild(contentRow);

	// ============================================================================
	// STEP 5: Create row labels column (left side)
	// ============================================================================
	const rowLabelsFrame = track(figma.createFrame());
	rowLabelsFrame.name = "Row Labels";
	rowLabelsFrame.fills = [];  // Transparent
	rowLabelsFrame.layoutMode = 'VERTICAL';
	rowLabelsFrame.primaryAxisSizingMode = 'AUTO';
	rowLabelsFrame.counterAxisSizingMode = 'AUTO';
	rowLabelsFrame.counterAxisAlignItems = 'MAX';  // Right-align text
	rowLabelsFrame.itemSpacing = 0;  // No spacing - we'll use fixed heights

	// Add spacer for column headers alignment
	// Must account for: column header height + gap + component set's internal edgePadding
	const rowLabelSpacer = track(figma.createFrame());
	rowLabelSpacer.name = "Spacer";
	rowLabelSpacer.fills = [];
	rowLabelSpacer.resize(10, COLUMN_HEADER_HEIGHT + gap + edgePadding);  // Align with first row inside component set
	rowLabelsFrame.appendChild(rowLabelSpacer);
	// IMPORTANT: Set layoutSizing AFTER appendChild (node must be in auto-layout parent first)
	rowLabelSpacer.layoutSizingVertical = 'FIXED';

	// Create row labels - each with VERTICAL layout for direct vertical centering
	// Using VERTICAL layout: primaryAxis = vertical, counterAxis = horizontal
	// So primaryAxisAlignItems = 'CENTER' directly controls vertical centering
	for (let i = 0; i < rowCombinations.length; i++) {
		const combo = rowCombinations[i];
		const labelText = rowProps.map(p => combo[p]).join(" / ");
		const isLastRow = (i === rowCombinations.length - 1);

		// Create a frame to hold the label with VERTICAL layout
		const rowLabelContainer = track(figma.createFrame());
		rowLabelContainer.name = "Row: " + labelText;
		rowLabelContainer.fills = [];
		rowLabelContainer.layoutMode = 'VERTICAL';  // VERTICAL so primaryAxis controls Y
		rowLabelContainer.primaryAxisSizingMode = 'FIXED';  // CRITICAL: Don't hug content, maintain fixed height
		rowLabelContainer.primaryAxisAlignItems = 'CENTER';  // CENTER = vertically centered within fixed height
		rowLabelContainer.counterAxisAlignItems = 'MAX';  // MAX = right-aligned horizontally

		// Fixed height = cellHeight only (gap handled separately below)
		rowLabelContainer.resize(10, cellHeight);

		const label = track(figma.createText());
		label.characters = labelText;
		label.fontSize = LABEL_FONT_SIZE;
		label.fontName = { family: "Inter", style: "Regular" };
		label.fills = [{ type: 'SOLID', color: LABEL_COLOR }];
		label.textAlignHorizontal = 'RIGHT';
		rowLabelContainer.appendChild(label);

		// Append to parent FIRST, then set layoutSizing properties
		rowLabelsFrame.appendChild(rowLabelContainer);
		rowLabelContainer.layoutSizingHorizontal = 'HUG';
		rowLabelContainer.layoutSizingVertical = 'FIXED';

		// Add gap spacer AFTER the row label (except for the last row)
		// This separates the gap from the centering calculation entirely
		if (!isLastRow) {
			const gapSpacer = track(figma.createFrame());
			gapSpacer.name = "Row Gap";
			gapSpacer.fills = [];
			gapSpacer.resize(1, gap);
			rowLabelsFrame.appendChild(gapSpacer);
			// Plain frames can only use FIXED or FILL (not HUG)
			gapSpacer.layoutSizingHorizontal = 'FIXED';
			gapSpacer.layoutSizingVertical = 'FIXED';
		}
	}

	contentRow.appendChild(rowLabelsFrame);

	// ============================================================================
	// STEP 6: Create grid column (column headers + component set)
	// ============================================================================
	const gridColumn = track(figma.createFrame());
	gridColumn.name = "Grid Column";
	gridColumn.fills = [];  // Transparent
	gridColumn.layoutMode = 'VERTICAL';
	gridColumn.primaryAxisSizingMode = 'AUTO';
	gridColumn.counterAxisSizingMode = 'AUTO';
	gridColumn.itemSpacing = gap;

	// Create column headers row
	const columnHeadersRow = track(figma.createFrame());
	columnHeadersRow.name = "Column Headers";
	columnHeadersRow.fills = [];
	columnHeadersRow.layoutMode = 'HORIZONTAL';
	columnHeadersRow.resize(csWidth, COLUMN_HEADER_HEIGHT);
	columnHeadersRow.itemSpacing = 0;  // No spacing - we control widths precisely
	columnHeadersRow.paddingLeft = edgePadding;  // Match component set edge padding
	columnHeadersRow.paddingRight = edgePadding;

	// Create column header labels - each with width matching cell + gap
	for (let i = 0; i < columnValues.length; i++) {
		const colValue = columnValues[i];
		const isLastCol = (i === columnValues.length - 1);

		const colHeaderContainer = track(figma.createFrame());
		colHeaderContainer.name = "Col: " + colValue;
		colHeaderContainer.fills = [];
		colHeaderContainer.layoutMode = 'HORIZONTAL';
		colHeaderContainer.primaryAxisAlignItems = 'CENTER';  // Center horizontally
		colHeaderContainer.counterAxisAlignItems = 'MAX';  // Align to bottom

		// Set width to match cell + gap (except last column)
		// Use paddingRight to push the gap to the RIGHT of the centered text area
		const colWidth = isLastCol ? cellWidth : cellWidth + gap;
		colHeaderContainer.resize(colWidth, COLUMN_HEADER_HEIGHT);
		if (!isLastCol) {
			colHeaderContainer.paddingRight = gap;  // Gap goes right, text centers in cellWidth
		}

		const label = track(figma.createText());
		label.characters = colValue;
		label.fontSize = LABEL_FONT_SIZE;
		label.fontName = { family: "Inter", style: "Regular" };
		label.fills = [{ type: 'SOLID', color: LABEL_COLOR }];
		label.textAlignHorizontal = 'CENTER';
		colHeaderContainer.appendChild(label);

		// Append to parent FIRST, then set layoutSizing
		columnHeadersRow.appendChild(colHeaderContainer);
		colHeaderContainer.layoutSizingHorizontal = 'FIXED';
		colHeaderContainer.layoutSizingVertical = 'FILL';
	}

	// Append to parent FIRST, then set layoutSizing
	gridColumn.appendChild(columnHeadersRow);
	columnHeadersRow.layoutSizingHorizontal = 'FIXED';
	columnHeadersRow.layoutSizingVertical = 'FIXED';

	// Create a wrapper frame to hold the component set (since component sets don't work well in auto-layout)
	componentSetWrapper = track(figma.createFrame());
	componentSetWrapper.name = "Component Set Wrapper";
	componentSetWrapper.fills = [];
	componentSetWrapper.resize(csWidth, csHeight);

	// Append to parent FIRST, then set layoutSizing
	gridColumn.appendChild(componentSetWrapper);
	componentSetWrapper.layoutSizingHorizontal = 'FIXED';
	componentSetWrapper.layoutSizingVertical = 'FIXED';

	contentRow.appendChild(gridColumn);

	// ============================================================================
	// STEP 7: Place the container
	// On a re-run it goes in the old container's parent, directly above it in the
	// layer list (children[0] is the bottom layer): it takes the old one's index
	// and x/y once the old one is removed. Beside a kept container it sits to the
	// right of the width recorded before the set moved out.
	// On a first run it goes on the set's own page, at the set's original location.
	// ============================================================================
	if (oldContainer) {
		oldParent.insertChild(oldIndex + 1, containerFrame);
		containerFrame.x = keptReason ? oldX + oldWidth + KEPT_CONTAINER_GAP : oldX;
		containerFrame.y = oldY;
	} else {
		page.appendChild(containerFrame);
		containerFrame.x = csAbsX - CONTAINER_PADDING - 120;  // Account for row labels width
		containerFrame.y = csAbsY - CONTAINER_PADDING - TITLE_FONT_SIZE - 24 - COLUMN_HEADER_HEIGHT - gap;
	}

	// ============================================================================
	// STEP 8: Move the set into its wrapper, then remove the old container
	// ============================================================================

	// Reparenting preserves the node ID — placed instances are unaffected
	componentSetWrapper.appendChild(componentSet);
} catch (e) {
	if (componentSet.parent !== componentSetWrapper) {
		let k = 0;
		let n = 0;
		for (let i = created.length - 1; i >= 0; i--) {
			const node = created[i];
			try {
				if (!node.removed) {
					node.remove();
					k++;
				}
			} catch (removeError) {
				n++;
				console.warn("arrange cleanup: could not remove a layer this run created", removeError);
			}
		}
		const msg = (e && e.message) ? e.message : String(e);
		const layers = (count) => count + (count === 1 ? " layer" : " layers");
		let note = "";
		if (k > 0) note = "removed the " + layers(k) + " this run created" + (n > 0 ? "; " + n + " could not be removed" : "");
		else if (n > 0) note = layers(n) + " this run created could not be removed";
		throw new Error(note ? msg + " (" + note + ")" : msg);
	}
	throw e;
}

componentSet.x = 0;
componentSet.y = 0;

// Last, and only when it is being replaced: the set has already moved out
let removedContainerId = null;
if (oldContainer && !keptReason) {
	removedContainerId = oldContainer.id;
	oldContainer.remove();
}

// Select on the set's own page (each page keeps its own selection); zoom only
// when that page is the one in view
// The arrange is done; a failure here must not undo or fail it
try {
	page.selection = [containerFrame];
} catch (selectError) {
	console.warn("arrange: could not select the new container", selectError);
}
if (onCurrentPage) {
	try {
		figma.viewport.scrollAndZoomIntoView([containerFrame]);
	} catch (zoomError) {
		console.warn("arrange: could not zoom to the new container", zoomError);
	}
}

return {
	success: true,
	message: "Component set arranged in place with proper container, labels, and alignment. Set identity preserved — placed instances unaffected.",
	containerId: containerFrame.id,
	removedContainerId: removedContainerId,
	keptContainer: keptReason ? { id: oldContainer.id, reason: keptReason } : null,
	...(onCurrentPage ? {} : { setPage: { id: page.id, name: page.name } }),
	componentSetId: componentSet.id,
	componentSetName: componentSet.name,
	defaultVariant: { id: defaultNow.id, name: defaultNow.name },
	...(defaultNow.id === defaultBefore.id ? {} : { defaultVariantBefore: { id: defaultBefore.id, name: defaultBefore.name } }),
	grid: {
		rows: totalRows,
		columns: totalCols,
		cellWidth: cellWidth,
		cellHeight: cellHeight,
		gap: gap,
		columnProperty: columnProp,
		columnValues: columnValues,
		rowProperties: rowProps,
		rowLabels: rowCombinations.map(combo => rowProps.map(p => combo[p]).join(" / "))
	},
	componentSetSize: { width: csWidth, height: csHeight },
	variantCount: variants.length,
	structure: {
		container: "White frame with title, row labels, column headers, and component set",
		rowLabels: "Vertically aligned with each row's center",
		columnHeaders: "Horizontally aligned with each column's center"
	}
};
`;

	// Tool: Arrange Component Set (Professional Layout with Native Visualization)
	// Rearranges variants IN PLACE (sets x/y on existing children) so the component
	// set's identity is preserved and placed instances are unaffected
	server.registerTool(
		"figma_arrange_component_set",
		{
			description: `Organize a component set with Figma's native purple dashed visualization. Use after creating variants, adding states (hover/disabled/pressed), or when component sets need cleanup.

Arranges variants in a labeled grid (columns = last property like State, rows = other properties like Type+Size) and wraps the set in a white container with title, row/column labels. The variants are rearranged in place on the existing set, so the component set keeps its node ID and placed instances stay linked. Re-running replaces the container a previous run built around this set, only when it holds nothing but that previous arrangement; if it holds anything else (other components or instances, notes, images…), it is kept and the new container goes beside it. Other component sets and their containers aren't touched. The set's default variant goes in the first row and column, so that it stays the default. The reply names it, and says so if Figma took another one.`,
			inputSchema: z.object({
				componentSetId: z
					.string()
					.optional()
					.describe(
						"Node ID of the component set to arrange. If not provided, will look for a selected component set.",
					),
				componentSetName: z
					.string()
					.optional()
					.describe(
						"Name of the component set to find. Used if componentSetId not provided.",
					),
				options: z
					.object({
						gap: z
							.number()
							.optional()
							.default(24)
							.describe("Gap between grid cells in pixels (default: 24)"),
						cellPadding: z
							.number()
							.optional()
							.default(20)
							.describe(
								"Padding inside each cell around the variant (default: 20)",
							),
						columnProperty: z
							.string()
							.optional()
							.describe(
								"Property to use for columns (default: auto-detect last property, usually 'State')",
							),
					})
					.optional()
					.describe("Layout options"),
				fileKey: fileKeyArg,
			}),
		},
		async ({ componentSetId, componentSetName, options, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);

				const code = buildArrangeComponentSetCode(
					componentSetId ?? null,
					componentSetName ?? null,
					options,
				);

				const result = await connector.executeCodeViaUI(code, 25000);

				if (!result.success) {
					throw new Error(result.error || "Failed to arrange component set");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									...result.result,
									hint: result.result?.success
										? "Component set arranged in place (same node ID, placed instances unaffected) inside a white container frame with properly aligned row and column labels. The purple dashed border is visible. Use figma_capture_screenshot to validate the layout."
										: undefined,
								},
							),
						},
					],
					// The script refuses by returning { error } rather than throwing
					...(result.result?.error ? { isError: true as const } : {}),
				};
			} catch (error) {
				logger.error({ error }, "Failed to arrange component set");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error:
										error instanceof Error ? error.message : String(error),
									hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running and a component set exists.",
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Create Component Set with variants (structured command — no hand-written
	// figma_execute scripts, no 30s execution-cap juggling for callers)
	server.registerTool(
		"figma_create_component_set",
		{
			description: `Create a component set with variants in one call — replaces hand-written figma.combineAsVariants scripts.

Two modes:
1. **Generate from a base component**: pass baseComponentId + properties (variant axes). The base is cloned for every combination of the axes ({ State: ['default','hover','disabled'], Size: ['sm','lg'] } → 6 variants), each named 'Prop=Value' comma-joined (e.g. 'State=hover, Size=sm'), then combined into a set. The base component itself becomes the FIRST variant (same node ID), so existing instances of the base survive as instances of that variant.
2. **Combine existing components**: pass componentIds, optionally with variantProperties (aligned 1:1) to rename each component to Prop=Value form before combining.

Figma derives the variant property definitions from the names; they live on the SET (componentPropertyDefinitions), not on individual variants. The result includes each variant's key — instantiate with a VARIANT's key/nodeId via figma_instantiate_component, not the set's key.

Set autoArrange:true to lay the new set out as a labeled grid inside a white container (same layout as figma_arrange_component_set). Requires the ${PLUGIN_NAME} plugin.

SIZE GUIDANCE: hard cap 100 variants. The timeout auto-scales with variant count (~1.2s/variant, 30s floor / 2min cap), but above ~40 variants the single-pass clone+combine gets slow and heavy base components may still push the limit — prefer splitting large matrices into multiple sets (e.g. one set per Size).`,
			inputSchema: z.object({
				baseComponentId: z
					.string()
					.optional()
					.describe(
						"Node ID of an existing COMPONENT to use as the base. Cloned per property combination; becomes the set's first variant (keeps its node ID, so placed instances survive). Mutually exclusive with componentIds.",
					),
				properties: z
					.record(z.string(), z.array(z.string()))
					.optional()
					.describe(
						"Variant property axes — required with baseComponentId. Example: { State: ['default','hover','disabled'], Size: ['sm','lg'] } creates 6 variants. Max 100 combinations. Names and values must not contain '=' or ','.",
					),
				componentIds: z
					.array(z.string())
					.optional()
					.describe(
						"Node IDs of existing COMPONENT nodes to combine as variants. Mutually exclusive with baseComponentId. Components already inside a component set are rejected.",
					),
				variantProperties: z
					.array(z.record(z.string(), z.string()))
					.optional()
					.describe(
						"Only with componentIds: one property map per component, aligned by index — e.g. [{ State: 'default' }, { State: 'hover' }]. Each component is renamed to 'Prop=Value, ...' before combining. Without this, existing names are kept: a name with neither '=' nor ',' becomes 'Property 1=<name>', and one that Figma can't read, such as 'Size=S, Hover', is refused.",
					),
				name: z
					.string()
					.optional()
					.describe("Name for the component set (e.g., 'Button'). Defaults to Figma's derived name."),
				parentId: z
					.string()
					.optional()
					.describe(
						"Node ID of the container (frame/section) to create the set in. Defaults to the current page.",
					),
				position: z
					.object({ x: z.number(), y: z.number() })
					.optional()
					.describe("Position of the set within its parent."),
				autoArrange: z
					.boolean()
					.optional()
					.default(false)
					.describe(
						"If true, arrange the new set in a labeled grid (columns = last property, rows = other properties) inside a white container — same in-place layout as figma_arrange_component_set.",
					),
				arrangeOptions: z
					.object({
						gap: z.number().optional().describe("Gap between grid cells in pixels (default: 24)"),
						cellPadding: z.number().optional().describe("Padding inside each cell around the variant (default: 20)"),
						columnProperty: z.string().optional().describe("Property to use for columns (default: last property)"),
					})
					.optional()
					.describe("Grid layout options, used when autoArrange is true."),
				fileKey: fileKeyArg,
			}),
		},
		async ({
			baseComponentId,
			properties,
			componentIds,
			variantProperties,
			name,
			parentId,
			position,
			autoArrange,
			arrangeOptions,
			fileKey,
		}) => {
			/** The set, when the call failed after Figma had made it. */
			let madeAnyway: { componentSet: { id: string; name: string }; warnings?: string[] } | undefined;
			try {
				if (!baseComponentId && (!componentIds || componentIds.length === 0)) {
					throw new Error(
						"Provide either baseComponentId + properties (generate variants from a base) or componentIds (combine existing components)",
					);
				}
				if (baseComponentId && componentIds && componentIds.length > 0) {
					throw new Error(
						"baseComponentId and componentIds are mutually exclusive — pick one mode",
					);
				}
				if (
					baseComponentId &&
					(!properties || Object.keys(properties).length === 0)
				) {
					throw new Error(
						"properties is required with baseComponentId. Example: { State: ['default','hover'], Size: ['sm','lg'] }",
					);
				}

				// Variant count drives the connector's scaled timeout; above ~40 the
				// single-pass clone+combine gets slow, so surface a heads-up.
				let requestedVariantCount = componentIds?.length ?? 1;
				if (properties && !componentIds?.length) {
					requestedVariantCount = 1;
					for (const values of Object.values(properties)) {
						requestedVariantCount *= Math.max(1, values?.length ?? 1);
					}
				}
				const sizeWarning =
					requestedVariantCount > 40
						? `${requestedVariantCount} variants requested — large sets are slow to build (timeout scales automatically, ~1.2s/variant, 2min cap) and heavy base components may still time out. Consider splitting into multiple sets (e.g. one per Size).`
						: undefined;

				const connector = await getDesktopConnector(fileKey);
				const result = await connector.createComponentSet({
					baseComponentId,
					properties,
					componentIds,
					variantProperties,
					name,
					parentId,
					position,
				});

				if (!result.success) {
					madeAnyway = result.data?.componentSet ? result.data : undefined;
					throw new Error(result.error || "Failed to create component set");
				}

				const data = result.data || {};

				// Optional in-place grid arrangement — reuses the same script as
				// figma_arrange_component_set. Creation already succeeded, so an
				// arrange failure is reported as a warning, not an error.
				// The set was just combined, so it has no container of its own:
				// freshSet stops the script taking the frame it was created in
				// (parentId) for one, so nothing is removed.
				let arrange: any;
				if (autoArrange && data.componentSet?.id) {
					try {
						const arrangeResult = await connector.executeCodeViaUI(
							buildArrangeComponentSetCode(
								data.componentSet.id,
								null,
								arrangeOptions,
								{ freshSet: true },
							),
							25000,
						);
						if (
							arrangeResult.success &&
							arrangeResult.result &&
							!arrangeResult.result.error
						) {
							const arranged = arrangeResult.result;
							arrange = {
								arranged: true,
								containerId: arranged.containerId,
								grid: arranged.grid,
								removedContainerId: arranged.removedContainerId ?? null,
								keptContainer: arranged.keptContainer ?? null,
								defaultVariant: arranged.defaultVariant,
								defaultVariantBefore: arranged.defaultVariantBefore,
								...(arranged.setPage ? { setPage: arranged.setPage } : {}),
							};
						} else {
							arrange = {
								arranged: false,
								error:
									arrangeResult.error ||
									arrangeResult.result?.error ||
									"Arrange failed",
							};
						}
					} catch (arrangeError) {
						arrange = {
							arranged: false,
							error:
								arrangeError instanceof Error
									? arrangeError.message
									: String(arrangeError),
						};
					}
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									success: true,
									message: `Created component set "${data.componentSet?.name ?? name ?? ""}" with ${data.variantCount ?? "?"} variants`,
									...data,
									...(sizeWarning ? { sizeWarning } : {}),
									...(arrange ? { arrange } : {}),
									hint: "To place instances, pass a VARIANT's key/nodeId from variants[] to figma_instantiate_component — not the set's key. Property definitions live on the set (componentPropertyDefinitions). Use figma_capture_screenshot to verify the result.",
								},
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to create component set");
				const errorText = error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								{
									error: errorText,
									// The hint is about getting a set made, which it was.
									...(madeAnyway
										? { componentSet: madeAnyway.componentSet, warnings: madeAnyway.warnings }
										: { hint: hintUnlessDeleted(errorText, "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running. baseComponentId/componentIds must reference COMPONENT nodes that are not already inside a component set. Node IDs are session-specific — re-search components if they may be stale.") }),
								},
							),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Lint Design for accessibility and quality issues
	server.registerTool(
		"figma_lint_design",
		{
			description: "Run comprehensive accessibility (WCAG 2.2) and design quality checks on the current page or a specific node tree. " +
			"WCAG conformance checks (9 rules): color contrast (AA), non-text contrast (1.4.11), color-only differentiation (1.4.1), " +
			"focus indicators (2.4.7), touch targets (2.5.8), image alt text (1.1.1), heading hierarchy (1.3.1), " +
			"reflow/responsive (1.4.10), and reading order (1.3.2). " +
			"Best-practice hints (opt-in via rules: ['best-practice'] or ['all']): text sizing, line height, letter spacing, paragraph spacing, and disabled-state guidance on component sets. " +
			"Note: line/paragraph spacing below 1.5x/2x is NOT a WCAG 1.4.12 failure — 1.4.12 requires supporting user spacing overrides without breaking (a code concern), not specific design values — so these are non-normative hints scoped to multi-line text only. " +
			"Design system checks (5 rules): hardcoded colors, missing text styles, default names, detached components, and token misuse (a color variable whose name says one role, used for another: a bg, surface or container variable as a text fill, or a text or foreground variable as a frame's background). token-misuse reads the role from words anywhere in the variable's name; tokenRoles changes the word lists. " +
			"Layout checks: missing auto-layout, empty containers. " +
			"Two more rules run only when named in rules, or with ['all']: hardcoded-stroke-color (a stroke color with no variable or style) and unbound-dimension (padding, item spacing, corner radius and stroke weight with no variable). Both report an instance only for what was changed in it. " +
			"Default audit runs WCAG + design-system + layout. " +
			"Returns categorized findings with severity levels (critical/warning/info) and WCAG conformance level (a/aa/aaa/best-practice) so teams can filter by target level. " +
			"Use natural language like 'check my design for accessibility issues' or 'lint this page'. " +
			"Requires the " + PLUGIN_NAME + " plugin.",
			inputSchema: z.object({
				nodeId: z.string().optional().describe("Node ID to lint (defaults to current page)"),
				rules: z.array(z.enum([...LINT_GROUPS, ...LINT_RULES])).optional().describe("Rule filter. Default (omitted) = ['wcag','design-system','layout'] — real WCAG conformance plus quality checks, with best-practice hints excluded. Groups: ['wcag'] (9 conformance rules), ['best-practice'] (text-size, line-height, letter-spacing, paragraph-spacing, disabled-no-context), ['all'] (everything incl. best-practice and the two rules only 'all' has), ['design-system'], ['layout']. Or specific rule IDs like ['wcag-contrast', 'unbound-dimension']."),
				maxDepth: z.number().optional().describe("Maximum tree depth to traverse (default: 10)"),
				maxFindings: z.number().optional().describe("Maximum findings before stopping (default: 100)"),
				tokenRoles: z.object({
					background: z.array(z.string().regex(TOKEN_ROLE_WORD)).optional().describe("Words that mark a variable as a background. Default: " + DEFAULT_TOKEN_ROLES.background.join(", ")),
					foreground: z.array(z.string().regex(TOKEN_ROLE_WORD)).optional().describe("Words that mark a variable as a text or foreground color. Default: " + DEFAULT_TOKEN_ROLES.foreground.join(", ")),
					neither: z.array(z.string().regex(TOKEN_ROLE_WORD)).optional().describe("Words that mark a variable as neither (strokes, shadows and the like). Default: " + DEFAULT_TOKEN_ROLES.neither.join(", ")),
				}).optional().describe("Word lists token-misuse reads a variable's role from. A list you give replaces its default, and its words leave the other defaults. A variable whose name has a 'neither' word is skipped. Words are single words (no hyphens, underscores, slashes or spaces; camelCase counts as two), compared in lowercase. A word can't be in two lists."),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, rules, maxDepth, maxFindings, tokenRoles, fileKey }) => {
			let roles;
			try {
				roles = resolveTokenRoles(tokenRoles);
			} catch (error) {
				return {
					content: [{ type: "text" as const, text: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) }],
					isError: true,
				};
			}
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.lintDesign(
					nodeId,
					rules?.length ? rules : ['wcag', 'design-system', 'layout'],
					maxDepth || 10,
					maxFindings || 100,
					roles,
					hasOwnTokenRoles(tokenRoles),
				);

				if (!result.success) {
					throw new Error(result.error || "Lint failed");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(result.data || result, null, 2),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to lint design");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								error: error instanceof Error ? error.message : String(error),
								hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running in your Figma file.",
							}),
						},
					],
					isError: true,
				};
			}
		},
	);

	// Tool: Audit Component Accessibility
	server.registerTool(
		"figma_audit_component_accessibility",
		{
			description: "Deep accessibility audit for a specific component or component set. Produces a scorecard covering: " +
			"state coverage (default/hover/focus/disabled/error/active/loading), focus indicator quality and contrast, " +
			"non-color differentiation (WCAG 1.4.1), target size consistency (WCAG 2.5.8), annotation completeness, " +
			"and color-blind simulation (protanopia/deuteranopia/tritanopia). Returns per-category scores (0-100) " +
			"and prioritized recommendations. Use after designing a component to validate accessibility before handoff. " +
			"Requires the " + PLUGIN_NAME + " plugin.",
			inputSchema: z.object({
				nodeId: z.string().optional().describe("Node ID of a COMPONENT_SET, COMPONENT, or INSTANCE to audit. Falls back to current selection if omitted."),
				targetSize: z.number().optional().describe("Minimum touch target size in px (default: 24 per WCAG 2.5.8). Use 44 for iOS or 48 for Android guidelines."),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, targetSize, fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.auditComponentAccessibility(nodeId, targetSize);

				if (!result.success) {
					throw new Error(result.error || "Audit failed");
				}

				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(result.data || result, null, 2),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to audit component accessibility");
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({
								error: error instanceof Error ? error.message : String(error),
								hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running. Provide a COMPONENT_SET nodeId or select one in Figma.",
							}),
						},
					],
					isError: true,
				};
			}
		},
	);
}
