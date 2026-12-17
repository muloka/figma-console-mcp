import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TOOL_KINDS } from "../src/core/tool-annotations";
import { testRunMarker } from "./helpers/raw-stdio";

/**
 * Full `tools/list` Snapshot & Schema Invariants Test
 *
 * Captures the exact JSON-RPC `tools/list` output emitted by LocalFigmaConsoleMCP
 * and enforces the fork's schema invariants across the Zod 4 + MCP SDK v2 migration:
 *
 * 1. Claude-clean:
 *    - Every `inputSchema` root is plain `type: "object"` with no top-level
 *      `anyOf` / `oneOf` / `allOf` / `$ref`.
 *    - Every tool name matches `^[a-zA-Z0-9_-]+$` and fits within the 64-char
 *      prefixed budget (`mcp__figma-console__` = 20 chars => name <= 44 chars).
 * 2. Gemini-clean:
 *    - Zero `propertyNames` keywords anywhere (Zod 4 emits
 *      `propertyNames: { type: "string" }` for `z.record(z.string(), ...)`
 *      which Gemini rejects with HTTP 400).
 *    - Zero tuple-shaped `items` arrays or `prefixItems` anywhere (`z.tuple()`).
 *    - Zero empty `z.any()` schemas anywhere.
 * 3. Consumer-compatible:
 *    - All 55 fileKey tools keep `inputSchema.properties.fileKey` top-level.
 *    - `figma_get_variables` keeps `inputSchema.properties.fileUrl` top-level.
 */

interface ToolDefinition {
	name: string;
	description?: string;
	inputSchema: Record<string, unknown>;
	[key: string]: unknown;
}

const REPO_ROOT = join(__dirname, "..");
const HELPER_PATH = join(REPO_ROOT, "tests", "helpers", "dump-tools-list.ts");
const SNAPSHOT_PATH = join(REPO_ROOT, "tests", "snapshots", "tools-list.baseline.json");
const TSX_BIN = join(
	REPO_ROOT,
	"node_modules",
	".bin",
	process.platform === "win32" ? "tsx.cmd" : "tsx",
);

const TOOL_NAME_RE = /^[a-zA-Z0-9_-]+$/;
const MCP_PREFIX_BUDGET = "mcp__figma-console__".length; // 20 chars
const MAX_PREFIXED_NAME_LEN = 64;
const MAX_TOOL_NAME_LEN = MAX_PREFIXED_NAME_LEN - MCP_PREFIX_BUDGET; // 44 chars
const EXPECTED_TOOL_COUNT = 112;

/**
 * Tools that take neither `fileKey` nor `fileUrl`. Every other tool works on a
 * Design file and takes one of the two.
 */
const NO_FILE_TARGET_TOOLS: readonly string[] = [
	// Session and connection: about the plugin connection, not a file.
	// `figma_get_design_changes` reads the active file's change buffer.
	"figma_get_status",
	"figma_diagnose",
	"figma_list_open_files",
	"figma_navigate",
	"figma_reconnect",
	"figma_reload_plugin",
	"figma_get_console_logs",
	"figma_watch_console",
	"figma_clear_console",
	"figma_get_design_changes",
	// A published library, read by key over the REST API.
	"figma_get_library_components",
	"figma_get_library_component_by_key",
	// Reads code, not a file.
	"figma_scan_code_accessibility",
	// FigJam tools work in the active board.
	"figjam_create_sticky",
	"figjam_create_stickies",
	"figjam_create_connector",
	"figjam_create_shape_with_text",
	"figjam_create_section",
	"figjam_create_table",
	"figjam_create_code_block",
	"figjam_auto_arrange",
	"figjam_get_board_contents",
	"figjam_get_connections",
	// Slides tools work in the active deck (`figma_get_text_styles` also works
	// in a Design file and takes `fileKey`).
	"figma_list_slides",
	"figma_get_slide_content",
	"figma_get_slide_grid",
	"figma_get_slide_transition",
	"figma_get_focused_slide",
	"figma_create_slide",
	"figma_delete_slide",
	"figma_duplicate_slide",
	"figma_reorder_slides",
	"figma_set_slide_transition",
	"figma_skip_slide",
	"figma_add_text_to_slide",
	"figma_add_shape_to_slide",
	"figma_set_slide_background",
	"figma_set_slides_view_mode",
	"figma_focus_slide",
];

/** Every tool that exposes a top-level `fileKey`. */
const WRITE_TOOLS_WITH_FILE_KEY = [
	"figma_execute",
	"figma_update_variable",
	"figma_create_variable",
	"figma_create_variable_collection",
	"figma_delete_variable",
	"figma_delete_variable_collection",
	"figma_rename_variable",
	"figma_add_mode",
	"figma_rename_mode",
	"figma_batch_create_variables",
	"figma_batch_update_variables",
	"figma_setup_design_tokens",
	"figma_instantiate_component",
	"figma_set_description",
	"figma_add_component_property",
	"figma_edit_component_property",
	"figma_delete_component_property",
	"figma_resize_node",
	"figma_move_node",
	"figma_set_fills",
	"figma_set_image_fill",
	"figma_set_strokes",
	"figma_clone_node",
	"figma_delete_node",
	"figma_rename_node",
	"figma_set_text",
	"figma_create_child",
	"figma_arrange_component_set",
	"figma_create_component_set",
	"figma_lint_design",
	"figma_audit_component_accessibility",
	"figma_import_tokens",
	"figma_export_tokens",
	"figma_create_slot",
	"figma_add_slot_property",
	"figma_append_to_slot",
	"figma_reset_slot",
	"figma_get_slots",
	"figma_set_instance_properties",
	"figma_set_annotations",
	"figma_get_annotations",
	"figma_get_annotation_categories",
	"figma_analyze_component_set",
	"figma_get_component_for_development_deep",
	"figma_get_library_variables",
	"figma_import_library_variable",
	"figma_get_text_styles",
	"figma_get_selection",
	"figma_take_screenshot",
	"figma_capture_screenshot",
	"figma_get_design_system_kit",
	"figma_get_design_system_summary",
	"figma_search_components",
	"figma_get_component_details",
	"figma_get_token_values",
] as const;

/** The fileKey tools in the list above that only read. */
const READ_ONLY_FILE_KEY_TOOLS = [
	"figma_lint_design",
	"figma_audit_component_accessibility",
	"figma_get_slots",
	"figma_analyze_component_set",
	"figma_get_component_for_development_deep",
	"figma_get_annotations",
	"figma_get_annotation_categories",
	"figma_get_text_styles",
	"figma_get_library_variables",
	"figma_get_selection",
	"figma_take_screenshot",
	"figma_capture_screenshot",
	"figma_get_design_system_kit",
	"figma_get_design_system_summary",
	"figma_search_components",
	"figma_get_component_details",
	"figma_get_token_values",
];

const STRUCTURAL_SCHEMA_KEYS = [
	"type",
	"anyOf",
	"oneOf",
	"allOf",
	"properties",
	"items",
	"prefixItems",
	"additionalProperties",
	"enum",
	"const",
	"pattern",
	"minimum",
	"maximum",
	"$ref",
];

function isEmptyAnySchema(node: Record<string, unknown>): boolean {
	const keys = Object.keys(node);
	const hasStructure = STRUCTURAL_SCHEMA_KEYS.some((k) => keys.includes(k));
	return !hasStructure && keys.every((k) => k === "$schema" || k === "description" || k === "default");
}

function findKeywordPaths(value: unknown, keyword: string, path = "root"): string[] {
	const found: string[] = [];
	if (value === null || typeof value !== "object") return found;

	if (Array.isArray(value)) {
		value.forEach((entry, idx) => {
			found.push(...findKeywordPaths(entry, keyword, `${path}[${idx}]`));
		});
		return found;
	}

	const obj = value as Record<string, unknown>;
	for (const [k, v] of Object.entries(obj)) {
		const nextPath = `${path}.${k}`;
		if (k === keyword) {
			found.push(nextPath);
		}
		found.push(...findKeywordPaths(v, keyword, nextPath));
	}
	return found;
}

function findTupleSchemas(value: unknown, path = "root"): string[] {
	const found: string[] = [];
	if (value === null || typeof value !== "object") return found;

	if (Array.isArray(value)) {
		value.forEach((entry, idx) => {
			found.push(...findTupleSchemas(entry, `${path}[${idx}]`));
		});
		return found;
	}

	const obj = value as Record<string, unknown>;
	if (Array.isArray(obj.items)) {
		found.push(`${path}.items (array length=${obj.items.length})`);
	}
	if (Array.isArray(obj.prefixItems)) {
		found.push(`${path}.prefixItems (array length=${obj.prefixItems.length})`);
	}

	for (const [k, v] of Object.entries(obj)) {
		found.push(...findTupleSchemas(v, `${path}.${k}`));
	}
	return found;
}

/**
 * Walk JSON Schema positions (respecting schema-map vs schema-object keywords)
 * and report any empty `{}` schema produced by `z.any()`.
 */
function findEmptyAnySchemas(schema: unknown, path = "root"): string[] {
	const found: string[] = [];
	if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
		return found;
	}

	const obj = schema as Record<string, unknown>;
	if (isEmptyAnySchema(obj)) {
		found.push(path);
		return found;
	}

	// Map of property/definition name -> subschema
	for (const mapKey of ["properties", "patternProperties", "$defs", "definitions"]) {
		const map = obj[mapKey];
		if (map && typeof map === "object" && !Array.isArray(map)) {
			for (const [entryKey, entrySchema] of Object.entries(map as Record<string, unknown>)) {
				found.push(...findEmptyAnySchemas(entrySchema, `${path}.${mapKey}.${entryKey}`));
			}
		}
	}

	// Single-schema keywords
	for (const singleKey of ["items", "additionalProperties", "contains", "propertyNames", "if", "then", "else"]) {
		const sub = obj[singleKey];
		if (sub && typeof sub === "object" && !Array.isArray(sub)) {
			found.push(...findEmptyAnySchemas(sub, `${path}.${singleKey}`));
		}
	}

	// Array-of-schemas keywords
	for (const listKey of ["anyOf", "oneOf", "allOf", "prefixItems"]) {
		const arr = obj[listKey];
		if (Array.isArray(arr)) {
			arr.forEach((entry, idx) => {
				found.push(...findEmptyAnySchemas(entry, `${path}.${listKey}[${idx}]`));
			});
		}
	}

	return found;
}

function validateClaudeRootSchema(tool: ToolDefinition): string[] {
	const issues: string[] = [];
	const schema = tool.inputSchema;

	if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
		issues.push(`${tool.name}: inputSchema is not an object`);
		return issues;
	}

	if (schema.type !== "object") {
		issues.push(`${tool.name}: inputSchema.type is ${JSON.stringify(schema.type)}, expected "object"`);
	}

	for (const forbidden of ["anyOf", "oneOf", "allOf", "$ref"]) {
		if (forbidden in schema) {
			issues.push(`${tool.name}: inputSchema has forbidden top-level "${forbidden}"`);
		}
	}

	return issues;
}

function dumpLiveToolsList(extraEnv: Record<string, string> = {}): ToolDefinition[] {
	const env = { ...process.env, LOG_LEVEL: "silent" };
	delete env.ENABLE_MCP_APPS;
	Object.assign(env, extraEnv);

	const outFile = join(tmpdir(), `tools-list-${process.pid}-${Date.now()}.json`);
	try {
		execFileSync(TSX_BIN, [HELPER_PATH, outFile, testRunMarker()], {
			cwd: REPO_ROOT,
			env,
			stdio: ["ignore", "pipe", "pipe"],
			timeout: 30_000,
		});
		return JSON.parse(readFileSync(outFile, "utf-8")) as ToolDefinition[];
	} finally {
		rmSync(outFile, { force: true });
	}
}

describe("tools/list baseline snapshot and schema invariants", () => {
	let tools: ToolDefinition[];

	beforeAll(() => {
		tools = dumpLiveToolsList();
	});

	describe("invariant checker self-tests", () => {
		it("detects Gemini-rejected propertyNames anywhere in a schema", () => {
			const bad = {
				type: "object",
				properties: {
					values: {
						type: "object",
						propertyNames: { type: "string" },
						additionalProperties: { type: "string" },
					},
				},
			};
			expect(findKeywordPaths(bad, "propertyNames")).toEqual([
				"root.properties.values.propertyNames",
			]);
		});

		it("detects tuple-shaped items arrays and prefixItems", () => {
			expect(findTupleSchemas({ type: "array", items: [{ type: "number" }] })).toHaveLength(1);
			expect(findTupleSchemas({ type: "array", prefixItems: [{ type: "number" }] })).toHaveLength(1);
		});

		it("detects empty z.any() schemas without flagging zero-arg object schemas", () => {
			expect(
				findEmptyAnySchemas({
					type: "object",
					properties: { loose: { description: "anything" } },
				}),
			).toEqual(["root.properties.loose"]);

			expect(
				findEmptyAnySchemas({
					type: "object",
					properties: {},
					additionalProperties: false,
				}),
			).toEqual([]);
		});

		it("detects Claude-incompatible root schemas", () => {
			expect(
				validateClaudeRootSchema({
					name: "bad_tool",
					inputSchema: { anyOf: [{ type: "object" }] },
				}),
			).toEqual([
				'bad_tool: inputSchema.type is undefined, expected "object"',
				'bad_tool: inputSchema has forbidden top-level "anyOf"',
			]);
		});
	});

	describe("Claude-clean invariants", () => {
		it(`exposes all ${EXPECTED_TOOL_COUNT} unique tools`, () => {
			expect(tools).toHaveLength(EXPECTED_TOOL_COUNT);
			const names = tools.map((t) => t.name);
			expect(new Set(names).size).toBe(names.length);
		});

		it("keeps every tool name matching ^[a-zA-Z0-9_-]+$ within the 64-char prefixed budget", () => {
			const invalid: string[] = [];
			for (const tool of tools) {
				if (!TOOL_NAME_RE.test(tool.name)) {
					invalid.push(`${tool.name}: invalid characters`);
				}
				if (tool.name.length > MAX_TOOL_NAME_LEN) {
					invalid.push(
						`${tool.name}: length ${tool.name.length} exceeds ${MAX_TOOL_NAME_LEN} (64 - ${MCP_PREFIX_BUDGET} prefix)`,
					);
				}
			}
			expect(invalid).toEqual([]);
		});

		it("keeps every inputSchema root as plain type: 'object' with no top-level combinators or $ref", () => {
			const issues = tools.flatMap((t) => validateClaudeRootSchema(t));
			expect(issues).toEqual([]);
		});
	});

	describe("Gemini-clean invariants", () => {
		it("emits zero propertyNames keywords across all 112 tools", () => {
			const issues: string[] = [];
			for (const tool of tools) {
				for (const path of findKeywordPaths(tool.inputSchema, "propertyNames")) {
					issues.push(`${tool.name}: ${path}`);
				}
			}
			expect(issues).toEqual([]);
		});

		it("emits zero tuple-shaped items arrays or prefixItems across all 112 tools", () => {
			const issues: string[] = [];
			for (const tool of tools) {
				for (const path of findTupleSchemas(tool.inputSchema)) {
					issues.push(`${tool.name}: ${path}`);
				}
			}
			expect(issues).toEqual([]);
		});

		it("emits zero empty z.any() schemas across all 112 tools", () => {
			const issues: string[] = [];
			for (const tool of tools) {
				for (const path of findEmptyAnySchemas(tool.inputSchema)) {
					issues.push(`${tool.name}: ${path}`);
				}
			}
			expect(issues).toEqual([]);
		});
	});

	describe("Consumer-compatible invariants", () => {
		it("keeps inputSchema.properties.fileKey top-level on all 55 fileKey tools", () => {
			expect(WRITE_TOOLS_WITH_FILE_KEY).toHaveLength(55);
			const byName = new Map(tools.map((t) => [t.name, t]));
			const missing: string[] = [];

			for (const toolName of WRITE_TOOLS_WITH_FILE_KEY) {
				const tool = byName.get(toolName);
				if (!tool) {
					missing.push(`${toolName}: tool not registered`);
					continue;
				}
				const props = tool.inputSchema.properties as Record<string, unknown> | undefined;
				if (!props || !("fileKey" in props)) {
					missing.push(`${toolName}: missing top-level inputSchema.properties.fileKey`);
				}
			}
			expect(missing).toEqual([]);
		});

		it("lists every tool that takes fileKey", () => {
			const withFileKey = tools
				.filter((t) => "fileKey" in ((t.inputSchema.properties as Record<string, unknown> | undefined) ?? {}))
				.map((t) => t.name)
				.sort();
			expect(withFileKey).toEqual([...WRITE_TOOLS_WITH_FILE_KEY].sort());
		});

		it("every tool takes fileKey or fileUrl, or is a named exception", () => {
			const untargeted = tools
				.filter((t) => {
					const props = (t.inputSchema.properties as Record<string, unknown> | undefined) ?? {};
					return !("fileKey" in props) && !("fileUrl" in props);
				})
				.map((t) => t.name)
				.filter((name) => !NO_FILE_TARGET_TOOLS.includes(name));
			expect(untargeted).toEqual([]);
		});

		it("every named exception is registered and takes neither", () => {
			expect(NO_FILE_TARGET_TOOLS).toHaveLength(39);
			const byName = new Map(tools.map((t) => [t.name, t]));
			const wrong: string[] = [];
			for (const name of NO_FILE_TARGET_TOOLS) {
				const tool = byName.get(name);
				if (!tool) {
					wrong.push(`${name}: tool not registered`);
					continue;
				}
				const props = (tool.inputSchema.properties as Record<string, unknown> | undefined) ?? {};
				if ("fileKey" in props || "fileUrl" in props) wrong.push(`${name}: takes fileKey or fileUrl`);
			}
			expect(wrong).toEqual([]);
		});

		it("keeps inputSchema.properties.fileUrl top-level on figma_get_variables", () => {
			const tool = tools.find((t) => t.name === "figma_get_variables");
			expect(tool).toBeDefined();
			const props = tool!.inputSchema.properties as Record<string, unknown> | undefined;
			expect(props).toBeDefined();
			expect(props!.fileUrl).toBeDefined();
		});
	});

	describe("Annotation invariants", () => {
		const hintKeys = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;
		const annotationsOf = (t: ToolDefinition) => (t.annotations ?? {}) as Record<string, unknown>;

		it("gives every tool all four hints as booleans", () => {
			const issues: string[] = [];
			for (const tool of tools) {
				for (const key of hintKeys) {
					if (typeof annotationsOf(tool)[key] !== "boolean") issues.push(`${tool.name}: ${key}`);
				}
			}
			expect(issues).toEqual([]);
		});

		it("keeps the 38 mutating fileKey tools readOnlyHint: false", () => {
			const mutating = WRITE_TOOLS_WITH_FILE_KEY.filter((n) => !READ_ONLY_FILE_KEY_TOOLS.includes(n));
			expect(mutating).toHaveLength(38);
			const byName = new Map(tools.map((t) => [t.name, t]));
			const wrong = mutating.filter((n) => annotationsOf(byName.get(n)!).readOnlyHint !== false);
			expect(wrong).toEqual([]);
		});

		it("marks the 17 read-only fileKey tools readOnlyHint: true", () => {
			expect(READ_ONLY_FILE_KEY_TOOLS).toHaveLength(17);
			const byName = new Map(tools.map((t) => [t.name, t]));
			for (const name of READ_ONLY_FILE_KEY_TOOLS) {
				expect({ name, readOnlyHint: annotationsOf(byName.get(name)!).readOnlyHint }).toEqual({ name, readOnlyHint: true });
			}
		});

		it("marks every *_delete_* tool destructiveHint: true", () => {
			const deletes = tools.filter((t) => t.name.includes("_delete_"));
			expect(deletes).toHaveLength(6);
			expect(deletes.filter((t) => annotationsOf(t).destructiveHint !== true).map((t) => t.name)).toEqual([]);
		});

		it("marks every update-kind tool destructiveHint: true in tools/list", () => {
			const updates = Object.entries(TOOL_KINDS).filter(([, kind]) => kind === "update").map(([name]) => name);
			const byName = new Map(tools.map((t) => [t.name, t]));
			expect(updates.filter((n) => !byName.has(n))).toEqual([]);
			expect(updates.filter((n) => annotationsOf(byName.get(n)!).destructiveHint !== true)).toEqual([]);
		});

		it("annotates all 116 tools when ENABLE_MCP_APPS=true", () => {
			const withApps = dumpLiveToolsList({ ENABLE_MCP_APPS: "true" });
			expect(withApps).toHaveLength(116);
			expect(withApps.filter((t) => !t.annotations).map((t) => t.name)).toEqual([]);
		});
	});

	describe("Full tools/list baseline snapshot", () => {
		it("matches the captured tools/list JSON Schema snapshot", () => {
			const serialized = `${JSON.stringify(tools, null, 2)}\n`;

			if (process.env.UPDATE_TOOLS_SNAPSHOT === "1") {
				mkdirSync(dirname(SNAPSHOT_PATH), { recursive: true });
				writeFileSync(SNAPSHOT_PATH, serialized, "utf-8");
			}

			expect(existsSync(SNAPSHOT_PATH)).toBe(true);
			const baseline = JSON.parse(readFileSync(SNAPSHOT_PATH, "utf-8")) as ToolDefinition[];
			expect(tools).toEqual(baseline);
		});
	});
});
