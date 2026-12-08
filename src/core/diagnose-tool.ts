/**
 * figma_diagnose — a designer-readable health check for figma-console-mcp.
 *
 * This is the one tool to point a confused user at. It self-identifies the
 * server, reports the transport / plugin / token state in plain language,
 * and explicitly disclaims any token or OAuth error a user might be seeing
 * in chat (those typically come from a different MCP). The response is
 * structured so an LLM is likely to surface the `report` field verbatim.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { MCP_NAME, withIdentity } from "./identity.js";
import { PLUGIN_NAME, PLUGIN_NAME_WITH_OLD, pluginUpdateHint } from "./plugin-name.js";

export interface DiagnoseToolOptions {
	/** Server build version (e.g. from package.json) */
	getServerVersion: () => string;
	/**
	 * Version of the plugin files bundled with this server (what a manifest
	 * re-import installs). May lag the server version on server-only releases.
	 * Falls back to getServerVersion when absent.
	 */
	getBundledPluginVersion?: () => string;
	/** FORK_PLUGIN_REVISION of the bundled plugin files (#19). Treated as 0 when absent. */
	getBundledForkPluginRevision?: () => number;
	/** Always "local": Local Mode is the only mode this fork ships. */
	mode: "local";
	/** Path of the manifest.json to import, or null when none is known. */
	getPluginPath?: () => string | null;
	/** Snapshot of plugin connection state (or null if no WS server) */
	getPluginState?: () => {
		connected: boolean;
		fileName?: string;
		fileKey?: string | null;
		currentPage?: string;
		editorType?: string;
		port?: number;
		portFallbackFrom?: number;
		pluginVersion?: string | null;
		/** Null when the plugin predates revision reporting (pre-0.6.1). */
		forkPluginRevision?: number | null;
		pluginUpdateAvailable?: boolean;
	} | null;
	/**
	 * The plugin's most recent close, or null when none has closed. Its Pause
	 * button closes the socket with code 1000 and reason "Manual disconnect".
	 */
	getLastPluginClose?: () => { code: number; reason: string } | null;
	/** The transports this server is serving: stdio always, HTTP when `httpPort` is set. */
	getTransports?: () => { httpPort: number | null };
	/** Snapshot of REST API auth state (best-effort) */
	getTokenState?: () => {
		hasToken: boolean;
		source?: "env";
	};
}

function buildReport(opts: DiagnoseToolOptions): string {
	const lines: string[] = [];
	lines.push(`# ${MCP_NAME} diagnostic`);
	lines.push("");
	lines.push(`Server version: ${opts.getServerVersion()}`);
	const httpPort = opts.getTransports?.().httpPort ?? null;
	lines.push(`Mode: Local (stdio${httpPort != null ? ` + HTTP on port ${httpPort}` : ""})`);
	lines.push("");

	const plugin = opts.getPluginState?.();
	lines.push("## Plugin connection");
	if (!plugin) {
		lines.push("- ⚠️ No WebSocket server is running, so the " + PLUGIN_NAME + " plugin can't connect.");
	} else if (plugin.connected) {
		const portInfo = plugin.portFallbackFrom && plugin.port && plugin.port !== plugin.portFallbackFrom
			? `port ${plugin.port} (fallback from ${plugin.portFallbackFrom})`
			: plugin.port
				? `port ${plugin.port}`
				: "connected";
		lines.push(`- ✅ The ${PLUGIN_NAME} plugin connected on ${portInfo}.`);
		if (plugin.fileName) {
			lines.push(`- Active file: **${plugin.fileName}**${plugin.currentPage ? ` (page: ${plugin.currentPage})` : ""}.`);
		}
		if (plugin.editorType && plugin.editorType !== "figma") {
			lines.push(`- Editor type: ${plugin.editorType}.`);
		}
		if (plugin.pluginUpdateAvailable) {
			const bundledVersion = opts.getBundledPluginVersion?.() ?? opts.getServerVersion();
			// With equal versions only the fork revision differs (#19), so name it
			// rather than print "v1.35.0 … v1.35.0".
			const sameVersion = !!plugin.pluginVersion && plugin.pluginVersion === bundledVersion;
			const importedRevision = sameVersion ? `, revision ${plugin.forkPluginRevision ?? 0}` : "";
			const bundledRevision = sameVersion ? `, revision ${opts.getBundledForkPluginRevision?.() ?? 0}` : "";
			lines.push(
				`- ⚠️ **Plugin update available**: the imported plugin${plugin.pluginVersion ? ` (v${plugin.pluginVersion}${importedRevision})` : " (version unknown — very old)"} is older than the plugin files this server ships (v${bundledVersion}${bundledRevision}). Figma caches plugin files. Until you re-import, recently added or fixed plugin features may silently misbehave. ${pluginUpdateHint(plugin.forkPluginRevision, opts.getPluginPath?.() ?? null)}`,
			);
		}
	} else {
		lines.push(`- ⚠️ The ${PLUGIN_NAME_WITH_OLD} plugin is not connected${plugin.port ? ` (server is listening on port ${plugin.port})` : ""}.`);
		const close = opts.getLastPluginClose?.();
		if (close && close.code === 1000 && close.reason === "Manual disconnect") {
			lines.push("- The " + PLUGIN_NAME + " plugin is paused: press Resume in its window, or open the plugin again if you closed it.");
		} else {
			lines.push("- To fix: open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma Desktop. If it was already running, close and reopen it once.");
		}
	}
	lines.push("");

	const token = opts.getTokenState?.();
	lines.push("## REST API token");
	if (!token) {
		lines.push("- Token state not available in this mode.");
	} else if (token.hasToken) {
		lines.push(`- ✅ Figma access token detected (source: ${token.source ?? "unknown"}). REST-based tools should work.`);
	} else {
		lines.push("- ⚠️ No Figma access token detected. Plugin-based tools still work; REST-only tools (file data, version history, image rendering) will return an auth error.");
		lines.push("- To enable REST tools: set FIGMA_ACCESS_TOKEN in your MCP client config. Generate a token at https://www.figma.com/developers/api#access-tokens.");
	}
	lines.push("");

	lines.push("## If you're seeing token / OAuth errors in chat");
	lines.push(`If you see messages like "API token has expired" or "Bearer token has expired" and the response above does NOT show a token problem, the error is most likely coming from a **different MCP server**, not from ${MCP_NAME}.`);
	lines.push("");
	lines.push("Common cause: Figma's native MCP (often listed as just `Figma` in your MCP client) is also installed and its OAuth session expired. Check your MCP client's server list. Errors from those servers are not produced by figma-console-mcp.");
	lines.push("");

	return lines.join("\n");
}

export function registerDiagnoseTool(
	server: McpServer,
	options: DiagnoseToolOptions,
): void {
	server.registerTool(
		"figma_diagnose",
		{
			description: `Designer-readable health check for ${MCP_NAME}. Use this when something seems wrong — it self-identifies the server, reports plugin connection / file / token status in plain language, and disambiguates errors that may be coming from a different Figma-related MCP server. Recommended as the first step when a user reports a "token expired" or "plugin disconnected" issue.`,
			inputSchema: z.object({
				verbose: z
					.boolean()
					.optional()
					.default(false)
					.describe("Include the raw structured state alongside the human-readable report."),
			}),
		},
		async ({ verbose }) => {
			const report = buildReport(options);
			const details = verbose
				? {
						plugin: options.getPluginState?.() ?? null,
						token: options.getTokenState?.() ?? null,
					}
				: undefined;

			const payload = withIdentity({
				report,
				...(details ? { details } : {}),
			});

			return {
				content: [
					{
						type: "text",
						text: JSON.stringify(payload),
					},
				],
			};
		},
	);
}
