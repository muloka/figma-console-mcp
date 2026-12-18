import type { McpServer } from "@modelcontextprotocol/server";
import { ERROR_PREFIX, withIdentity } from "./identity.js";
import { PLUGIN_NAME_WITH_OLD } from "./plugin-name.js";
import { TOOL_KINDS } from "./tool-annotations.js";

/** Tools that need figma.variables in the target file. */
export const VARIABLE_TOOLS: readonly string[] = [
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
	"figma_import_tokens",
	"figma_import_library_variable",
	"figma_get_library_variables",
];

/**
 * Create, update and destructive tools that run in Dev Mode anyway: Dev Mode
 * lets a plugin write annotations, the comment tools go over the REST API, and
 * figma_execute runs (a write in its script fails with Figma's own error).
 * figma_import_tokens runs as a dry run (`devModeDryRun`).
 */
export const DEV_MODE_ALLOWED: readonly string[] = [
	"figma_set_annotations",
	"figma_post_comment",
	"figma_delete_comment",
	"figma_execute",
];

/** Why a file open in Dev Mode can't be changed, and what to do about it. */
export const DEV_MODE_EXPLANATION =
	"This file is open in Dev Mode, which is read-only for plugins. Switch it to Design mode, then run " +
	PLUGIN_NAME_WITH_OLD +
	" again, because switching modes closes it, and try again.";

/** The tool kinds that change the file, so Dev Mode refuses them. */
const WRITE_KINDS: ReadonlySet<string> = new Set(["create", "update", "destructive"]);

/** A token import that only previews, by the import's own test (tokens-tools.ts): it writes nothing, so Dev Mode lets it run. */
function devModeDryRun(tool: string, input: Record<string, unknown>): boolean {
	return tool === "figma_import_tokens" && (input.dryRun === true || input.strategy === "dry-run");
}

const GUARDED = Symbol.for("figma-console-mcp.editorGuard");

type Handler = (...args: unknown[]) => unknown;

/**
 * The file a guarded call will work on, before it runs: a fileKey, undefined
 * for the active file, or null when the call's own input can't name one (the
 * check is skipped, so the handler runs and reports its own error).
 */
export type TargetFileKey = (tool: string, input: Record<string, unknown>) => string | null | undefined;

/** Without a TargetFileKey, a call targets its `fileKey` input, else the active file. */
export function inputFileKey(input: Record<string, unknown>): string | undefined {
	return typeof input.fileKey === "string" && input.fileKey ? input.fileKey : undefined;
}

/** An isError reply in the guard's shape: `{ _mcp, error }`. */
function refusal(error: string) {
	return {
		content: [{ type: "text" as const, text: JSON.stringify(withIdentity({ error: `${ERROR_PREFIX} ${error}` })) }],
		isError: true,
	};
}

/**
 * Wraps each registered tool a check applies to, once, and refuses a call
 * before anything is sent when its target file can't take it:
 * - a VARIABLE_TOOLS tool aimed at a FigJam board (FigJam has no figma.variables);
 * - a create, update or destructive tool (TOOL_KINDS) aimed at a file open in
 *   Dev Mode, which is read-only for plugins, except DEV_MODE_ALLOWED and a
 *   dry-run token import.
 * Install it after the other wrappers so it is outermost.
 *
 * The target is resolved once per call. `targetFileKey`, when given, decides
 * which file is checked, so a tool that resolves its target from more than its
 * `fileKey` input (figma_import_tokens reads tokens.config.json's figmaFile) is
 * checked against that same file. A file that isn't connected has no editor
 * type and isn't refused: the command's own refusal names it.
 */
export function attachEditorGuards(
	server: McpServer,
	deps: {
		getFileEditorType: (fileKey?: string) => string | undefined;
		targetFileKey?: TargetFileKey;
	},
): void {
	const registered = (
		server as unknown as {
			_registeredTools: Record<
				string,
				{
					handler: Handler;
					inputSchema?: { shape?: Record<string, unknown> };
					update(u: { callback: Handler }): void;
				}
			>;
		}
	)._registeredTools;
	for (const [name, tool] of Object.entries(registered ?? {})) {
		const figjamChecked = VARIABLE_TOOLS.includes(name);
		const devChecked = WRITE_KINDS.has(TOOL_KINDS[name]) && !DEV_MODE_ALLOWED.includes(name);
		if (!figjamChecked && !devChecked) continue;
		if ((tool.handler as unknown as Record<symbol, unknown>)[GUARDED] === true) continue;
		const prev = tool.handler;
		// A tool without a fileKey parameter can't be pointed at another file.
		const hasFileKey = tool.inputSchema?.shape?.fileKey !== undefined;
		const advice = hasFileKey
			? "Open a Figma design or Slides file, or pass its fileKey."
			: "It runs in the active file: switch to a Figma design or Slides file with figma_navigate, then try again.";
		const wrapped = async (...args: unknown[]): Promise<unknown> => {
			const input = (args[0] !== null && typeof args[0] === "object" ? args[0] : {}) as Record<string, unknown>;
			const fileKey = deps.targetFileKey ? deps.targetFileKey(name, input) : inputFileKey(input);
			// A file has one editor type, so at most one of these refuses.
			const editorType = fileKey === null ? undefined : deps.getFileEditorType(fileKey);
			if (figjamChecked && editorType === "figjam") {
				return refusal(`${name} works on variables, and FigJam files have none. ${advice}`);
			}
			if (devChecked && editorType === "dev" && !devModeDryRun(name, input)) {
				return refusal(`${name} changes the file, so nothing was sent. ${DEV_MODE_EXPLANATION}`);
			}
			return prev(...args);
		};
		// Keep the inner wrappers' markers (write invalidation, identity): the guard sits on top of them.
		for (const sym of Object.getOwnPropertySymbols(prev)) {
			(wrapped as unknown as Record<symbol, unknown>)[sym] = (prev as unknown as Record<symbol, unknown>)[sym];
		}
		(wrapped as unknown as Record<symbol, unknown>)[GUARDED] = true;
		tool.update({ callback: wrapped });
	}
}
