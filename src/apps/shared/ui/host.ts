/**
 * Host theming shared by the MCP App UIs.
 *
 * Ported from upstream southleft/figma-console-mcp e777225b
 * (src/apps/shared/ui/host.ts) — only the theming helper; the rest of that file
 * belongs to upstream's 2.x app features.
 */
import {
	applyDocumentTheme,
	applyHostFonts,
	applyHostStyleVariables,
	type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";

/**
 * The SDK helpers each take one part of the host context. onhostcontextchanged
 * carries only the fields that changed, so apply whichever are present.
 */
export function applyHostContext(ctx: McpUiHostContext | undefined): void {
	if (!ctx) return;
	if (ctx.theme) applyDocumentTheme(ctx.theme);
	if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
	if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}
