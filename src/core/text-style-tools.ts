import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createChildLogger } from "./logger.js";
import { fileKeyArg } from "./write-tools.js";

const logger = createChildLogger({ component: "text-style-tools" });

/**
 * Wrap a plugin reply. A reply whose `success` is `false` is flagged
 * `isError`; any other reply (including one with no `success` field) isn't.
 */
function pluginReply(result: unknown): {
	content: Array<{ type: "text"; text: string }>;
	isError?: true;
} {
	const failed =
		typeof result === "object" &&
		result !== null &&
		(result as { success?: unknown }).success === false;
	return {
		content: [{ type: "text" as const, text: JSON.stringify(result) }],
		...(failed ? { isError: true as const } : {}),
	};
}

/** Register figma_get_text_styles, which reads a file's local text styles. Called by src/local.ts. */
export function registerTextStyleTools(
	server: McpServer,
	getDesktopConnector: (fileKey?: string) => Promise<any>,
): void {
	server.registerTool(
		"figma_get_text_styles",
		{
			description: `Get all local text styles in the current file. Returns style IDs, names, font info, and sizes. Use these IDs when setting textStyleId on text nodes via figma_execute.`,
			inputSchema: z.object({ fileKey: fileKeyArg }),
		},
		async ({ fileKey }) => {
			try {
				const connector = await getDesktopConnector(fileKey);
				const result = await connector.getTextStyles();
				return pluginReply(result);
			} catch (error) {
				logger.error({ error }, "figma_get_text_styles failed");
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
