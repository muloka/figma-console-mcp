import type { McpServer } from "@modelcontextprotocol/server";
import { ERROR_PREFIX, withIdentity } from "./identity.js";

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

/**
 * Wraps each registered VARIABLE_TOOLS handler: a FigJam target is refused
 * before anything is sent (FigJam has no figma.variables). Install it after
 * the other wrappers so it is outermost.
 *
 * `targetFileKey`, when given, decides which file is checked, so a tool that
 * resolves its target from more than its `fileKey` input (figma_import_tokens
 * reads tokens.config.json's figmaFile) is checked against that same file.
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
	for (const name of VARIABLE_TOOLS) {
		const tool = registered?.[name];
		if (!tool || (tool.handler as unknown as Record<symbol, unknown>)[GUARDED] === true) continue;
		const prev = tool.handler;
		// A tool without a fileKey parameter can't be pointed at another file.
		const hasFileKey = tool.inputSchema?.shape?.fileKey !== undefined;
		const advice = hasFileKey
			? "Open a Figma design or Slides file, or pass its fileKey."
			: "It runs in the active file: switch to a Figma design or Slides file with figma_navigate, then try again.";
		const wrapped = async (...args: unknown[]): Promise<unknown> => {
			const input = (args[0] !== null && typeof args[0] === "object" ? args[0] : {}) as Record<string, unknown>;
			const fileKey = deps.targetFileKey ? deps.targetFileKey(name, input) : inputFileKey(input);
			if (fileKey !== null && deps.getFileEditorType(fileKey) === "figjam") {
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(
								withIdentity({
									error: `${ERROR_PREFIX} ${name} works on variables, and FigJam files have none. ${advice}`,
								}),
							),
						},
					],
					isError: true,
				};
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
