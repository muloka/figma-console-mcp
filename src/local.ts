#!/usr/bin/env node

/**
 * Figma Console MCP Server - Local Mode
 *
 * Entry point for local MCP server that connects to Figma Desktop
 * via the WebSocket Desktop Bridge plugin.
 *
 * This implementation uses stdio transport for MCP communication,
 * suitable for local IDE integrations and development workflows.
 *
 * Requirements:
 * - Desktop Bridge plugin open in Figma (Plugins → Development → Figma Desktop Bridge)
 * - FIGMA_ACCESS_TOKEN environment variable for API access
 */

import { createMcpHandler, isLegacyRequest, McpServer, type McpHttpHandler } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { NodeStreamableHTTPServerTransport, toNodeHandler, toWebRequest } from "@modelcontextprotocol/node";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { guardLocalHttpRequest } from "./core/http-request-guard.js";
import { z } from "zod";
import { fileURLToPath } from "url";
import { dirname, resolve, join } from "path";
import { realpathSync, existsSync, readFileSync } from "fs";
import { getConfig } from "./core/config.js";
import { createChildLogger, isTerminal } from "./core/logger.js";
import { StartScreen } from "./core/start-screen.js";
import { terminalStyle, streamHasColors } from "./core/terminal-style.js";
import { readRelayRecord, rememberConnectedRelay, startState } from "./core/relay-record.js";
import { attachCacheInvalidation, attachWriteInvalidation } from "./core/cache-invalidation.js";
import { attachEditorGuards, inputFileKey } from "./core/editor-guards.js";
import { attachReplyExplanations } from "./core/reply-explanations.js";
import { onStdinClosed } from "./core/stdin-lifecycle.js";
import {
	FigmaAPI,
	extractFileKey,
	extractFigmaUrlInfo,
	figmaFileUrl,
	openFileEntry,
	restVariablesCacheData,
	desktopVariablesCacheData,
} from "./core/figma-api.js";
import { registerFigmaAPITools } from "./core/figma-tools.js";
import { registerDesignCodeTools } from "./core/design-code-tools.js";
import { registerCommentTools } from "./core/comment-tools.js";
import { registerVersionTools } from "./core/version-tools.js";
import { registerAnnotationTools } from "./core/annotation-tools.js";
import { registerDeepComponentTools } from "./core/deep-component-tools.js";
import { registerDesignSystemTools } from "./core/design-system-tools.js";
import { registerLibraryTools, registerLibraryVariableTools } from "./core/library-tools.js";
import { registerAccessibilityTools } from "./core/accessibility-tools.js";
import { registerDiagnoseTool } from "./core/diagnose-tool.js";
import { PLUGIN_MENU_PATH, PLUGIN_NAME, PLUGIN_NAME_WITH_OLD, OLD_PLUGIN_NAME, pluginUpdateHint } from "./core/plugin-name.js";
import { pluginImportDir, setupStablePluginDir } from "./core/plugin-import-dir.js";
import { registerWriteTools, fileKeyArg } from "./core/write-tools.js";
import { isNodeNotInFileError, nodeNotInFileMessage } from "./core/screenshot-errors.js";
import { isFigmaTimeoutError, NODE_LOOKUP_TIMEOUT_MS } from "./core/figma-timeout-error.js";
import { registerTokensTools } from "./core/tokens-tools.js";
import { tokenToolFileKey } from "./core/tokens/target.js";
import { MAX_TOOL_RESPONSE_BYTES, withToolIdentity } from "./core/identity.js";
import { PACKAGE_ROOT } from "./core/resolve-package-root.js";
import type { IFigmaConnector } from "./core/figma-connector.js";
import {
	FigmaWebSocketServer,
	getBundledPluginVersion,
	getBundledForkPluginRevision,
	heldPinStatusWarning,
} from "./core/websocket-server.js";
import { WebSocketConnector } from "./core/websocket-connector.js";
import {
	DesignSystemManifestCache,
	getCategories,
	getTokenSummary,
	invalidateAfterVariableWrite,
	searchComponents,
} from "./core/design-system-manifest.js";
import { ensureManifest, manifestLoadError, type ManifestBuildResult } from "./core/manifest-build.js";
import { VariablesCache, cacheGeneration, isVariablesCacheData, setCacheIfCurrent } from "./core/variables-cache.js";
import {
	DEFAULT_WS_PORT,
	getPortRange,
	advertisePort,
	unadvertisePort,
	registerPortCleanup,
	startPeriodicReaper,
	discoverActiveInstances,
	cleanupStalePortFiles,
	cleanupOrphanedProcesses,
	evictOldestInstance,
	refreshPortAdvertisement,
	setAdvertisedMcpHttpPort,
	HEARTBEAT_INTERVAL_MS,
} from "./core/port-discovery.js";
import { registerTokenBrowserApp } from "./apps/token-browser/server.js";
import { registerDesignSystemDashboardApp } from "./apps/design-system-dashboard/server.js";
import { registerFigJamTools } from "./core/figjam-tools.js";
import { registerSlidesTools } from "./core/slides-tools.js";
import { registerSlotTools } from "./core/slot-tools.js";
import { applyToolAnnotations } from "./core/tool-annotations.js";
import { callFileKey, currentCallFiles } from "./core/call-context.js";
import { buildSelectionDetailsScript, selectionDetailsFields } from "./core/selection-details.js";

const logger = createChildLogger({ component: "local-server" });

// Every McpServer this process builds (stdio and per-request HTTP) stamps tool
// responses and thrown errors with our MCP identity, so LLMs can attribute
// output unambiguously when several Figma-related MCPs are connected.
const IdentifiedMcpServer = withToolIdentity(McpServer);
// stdio additionally withholds a result above MAX_TOOL_RESPONSE_BYTES: an MCP
// client drops the connection when one message gets too large. HTTP is not
// capped (IdentifiedMcpServer).
const StdioMcpServer = withToolIdentity(McpServer, { maxResponseBytes: MAX_TOOL_RESPONSE_BYTES });

/** Largest JSON-RPC body the MCP_HTTP_PORT endpoint reads (both protocol eras). */
const MAX_HTTP_BODY_BYTES = 4 * 1024 * 1024;

/**
 * The reply when a `libraryFileUrl` doesn't name a file. figma_search_components
 * and figma_get_library_components share it, so the two refusals can't drift.
 */
function libraryUrlNotAFileReply() {
	return {
		content: [
			{
				type: "text" as const,
				text: JSON.stringify({
					error:
						"Could not extract file key from URL. Please provide a valid Figma file URL or use libraryFileKey directly.",
					example: "https://www.figma.com/design/abc123/My-Design-System",
				}),
			},
		],
		isError: true,
	};
}

/** Read and parse a JSON request body, refusing oversized or malformed ones. */
function readJsonBody(req: IncomingMessage): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let tooLarge = false;
		req.on("data", (chunk: Buffer) => {
			if (tooLarge) return; // drain and discard the rest
			size += chunk.length;
			if (size > MAX_HTTP_BODY_BYTES) {
				// Stop buffering, but keep reading: destroying the socket here would
				// reset the connection before the 413 can be written.
				tooLarge = true;
				chunks.length = 0;
				reject(Object.assign(new Error("Request body too large"), { status: 413, code: -32000 }));
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString("utf-8")));
			} catch {
				reject(Object.assign(new Error("Parse error: request body is not valid JSON"), { status: 400, code: -32700 }));
			}
		});
		req.on("error", reject);
	});
}

/**
 * Server version reported in the MCP handshake's serverInfo.version — read from
 * package.json (not hardcoded) so a client's status check can detect
 * which sidecar build it's talking to via peer_info(). Falls back to "0.0.0"
 * if package.json can't be resolved.
 */
let SERVER_VERSION = "0.0.0";
try {
	SERVER_VERSION = JSON.parse(
		readFileSync(join(PACKAGE_ROOT, "package.json"), "utf-8"),
	).version;
} catch (error) {
	logger.warn({ error }, "Could not read version from package.json");
}

/** Instructions shared by both the stdio and HTTP MCP server instances. */
const MCP_SERVER_INSTRUCTIONS = `## Figma Console MCP - Visual Design Workflow

This MCP server enables AI-assisted design creation in Figma. Follow these mandatory workflows:

### SETUP (read first if any tool reports no Figma connection)
Call figma_get_status and read its \`pluginPath\` field — never guess or hardcode that path.
Then tell the user to run \`npx @muloka/figma-console-mcp --print-path\` and import the printed
manifest.json in Figma: Plugins → Development → Import plugin from manifest. On macOS that
folder is hidden, so the file dialog will not show it: tell them to press Cmd+Shift+G in the
dialog and paste the path. (On Windows the folder is visible; navigate to it normally.)
Then run it: Plugins → Development → ${PLUGIN_NAME}.

### VISUAL VALIDATION WORKFLOW (Required)
After creating or modifying ANY visual design elements:
1. **CREATE**: Execute design code via figma_execute
2. **SCREENSHOT**: Capture result with figma_take_screenshot
3. **ANALYZE**: Check alignment, spacing, proportions, visual balance
4. **ITERATE**: Fix issues and repeat (max 3 iterations)
5. **VERIFY**: Final screenshot to confirm

### COMPONENT INSTANTIATION
- ALWAYS call figma_search_components at the start of each session
- NodeIds are session-specific and become stale across conversations
- Never reuse nodeIds from previous sessions without re-searching

### PAGE CREATION
- Before creating a page, check if it already exists to avoid duplicates
- Use: await figma.loadAllPagesAsync(); const existing = figma.root.children.find(p => p.name === 'PageName');

### COMMON DESIGN ISSUES TO CHECK
- Elements using "hug contents" instead of "fill container" (causes lopsided layouts)
- Inconsistent padding (elements not visually balanced)
- Text/inputs not filling available width
- Items not centered properly in their containers
- Components floating on blank canvas - always place within a Section or Frame

### COMPONENT PLACEMENT (REQUIRED)
Before creating ANY component, check for or create a proper parent container:
1. First, check if a Section or Frame already exists on the current page
2. If no container exists, create a Section first (e.g., "Design Components")
3. Place all new components INSIDE the Section/Frame, not on blank canvas
4. This keeps designs organized and prevents "floating" components

Example pattern:
\`\`\`javascript
// Find or create a Section for components
let section = figma.currentPage.findOne(n => n.type === 'SECTION' && n.name === 'Components');
if (!section) {
  section = figma.createSection();
  section.name = 'Components';
  section.x = 0;
  section.y = 0;
}
// Now create your component INSIDE the section
const frame = figma.createFrame();
section.appendChild(frame);
\`\`\`

### BATCH OPERATIONS (Performance Critical)
When creating or updating **multiple variables**, ALWAYS prefer batch tools over repeated individual calls:
- **figma_batch_create_variables**: Create up to 100 variables in one call (vs. N calls to figma_create_variable)
- **figma_batch_update_variables**: Update up to 100 variable values in one call (vs. N calls to figma_update_variable)
- **figma_setup_design_tokens**: Create a complete token system (collection + modes + variables) in one call

Batch tools are 10-50x faster because they execute in a single roundtrip. Use individual tools only for one-off operations.

### DESIGN BEST PRACTICES
For component-specific design guidance (sizing, proportions, accessibility, etc.), query the Design Systems Assistant MCP which provides up-to-date best practices for any component type.

If Design Systems Assistant MCP is not available, install it from: https://github.com/southleft/design-systems-mcp`;

/**
 * Local MCP Server
 * Connects to Figma Desktop through the Desktop Bridge plugin and serves the tools over stdio (and HTTP with MCP_HTTP_PORT)
 */
class LocalFigmaConsoleMCP {
	private server: McpServer;
	private figmaAPI: FigmaAPI | null = null;
	private wsServer: FigmaWebSocketServer | null = null;
	private startScreen: StartScreen | null = null;
	private wsStartupError: { code: string; port: number } | null = null;
	/** The port the WebSocket server actually bound to (may differ from preferred if fallback occurred) */
	private wsActualPort: number | null = null;
	private unregisterPortCleanup: (() => void) | null = null;
	/** The preferred port requested (from env var or default) */
	private wsPreferredPort: number = DEFAULT_WS_PORT;
	/** Stops the periodic background reaper (set once the WS port is bound) */
	private wsReaperStop: (() => void) | null = null;
	/** Heartbeat timer that refreshes port file to prove this server is active */
	private wsHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
	/** HTTP server for Streamable HTTP MCP transport (opt-in via MCP_HTTP_PORT) */
	private httpServer: ReturnType<typeof createServer> | null = null;
	/** The port the HTTP MCP server is listening on, if enabled */
	private mcpHttpPort: number | null = null;
	/** MCP_HTTP_PORT's 2026-07-28 leg (one fresh server per request). */
	private modernHttpHandler: McpHttpHandler | null = null;
	private config = getConfig();

	// In-memory cache for variables data to avoid MCP token limits
	// Maps fileKey -> {data, timestamp}
	//
	// Every invalidation also ends in-flight read sharing, for the files it
	// invalidates: a read that starts after the invalidation must not join a
	// read that started before it, or it would store pre-change data under the
	// new generation. Writes, document changes and disconnects invalidate per
	// file (a variable write outside a tool call, every file), through
	// src/core/cache-invalidation.ts, and end only those files' shared reads.
	private variablesCache = new VariablesCache((fileKey) => this.wsServer?.forgetSharedReads(fileKey));
	// Design-system manifests, one per file; its invalidations end shared reads the same way.
	private manifestCache = new DesignSystemManifestCache((fileKey) => this.wsServer?.forgetSharedReads(fileKey));

	/**
	 * Invalidate the variables cache after a write operation.
	 * Called after any successful variable create/update/delete/batch operation
	 * to ensure the next figma_get_variables call returns fresh data.
	 */
	private invalidateVariablesCache(): void {
		// Inside a tool call, clears only the files that call reached; outside
		// one, every file. Also drops the design-system manifests: a variable
		// write that touches no node fires no documentChange, so nothing else
		// would, and the summary / token-value tools would serve pre-write
		// tokens (#14).
		const files = currentCallFiles();
		invalidateAfterVariableWrite(this.variablesCache, this.manifestCache, files);
		if (!files) {
			logger.info('Caches invalidated after write operation: all files');
		} else if (files.size > 0) {
			logger.info({ files: [...files] }, 'Caches invalidated after write operation');
		}
	}

	constructor() {
		this.server = new StdioMcpServer(
			{
				name: "Figma Console MCP (Local)",
				version: SERVER_VERSION,
			},
			{
				instructions: MCP_SERVER_INSTRUCTIONS,
			},
		);
	}

	/**
	 * Get or create Figma API client
	 */
	private async getFigmaAPI(): Promise<FigmaAPI> {
		if (!this.figmaAPI) {
			const accessToken = process.env.FIGMA_ACCESS_TOKEN;

			if (!accessToken) {
				throw new Error(
					"FIGMA_ACCESS_TOKEN not configured. " +
						"Set it as an environment variable. " +
						"Get your token at: https://www.figma.com/developers/api#access-tokens",
				);
			}

			logger.debug({ authMethod: accessToken.startsWith('figu_') ? 'OAuth' : 'PAT' }, 'Initializing Figma API');

			this.figmaAPI = new FigmaAPI({ accessToken });
		}

		return this.figmaAPI;
	}

	/**
	 * Get or create Desktop Connector for write operations.
	 * Returns a connector bound to a file, which refuses rather than falls back
	 * if that file isn't connected: the `fileKey` file, or without one, the file
	 * the call first found active. Every connector a call makes without
	 * `fileKey` is bound to that same file, so a switch or close during the call
	 * never moves its later commands to another file (#112). With no active
	 * file, or outside a tool call, the connector is unbound: the server routes
	 * each command itself, and refuses it while no file is active.
	 */
	private async getDesktopConnector(fileKey?: string): Promise<IFigmaConnector> {
		// A const, so the callback below reads the server the check narrowed.
		const ws = this.wsServer;
		if (ws?.isClientConnected()) {
			try {
				const boundKey = fileKey || callFileKey(() => ws.getActiveFileKey() ?? undefined);
				const wsConnector = new WebSocketConnector(ws, boundKey);
				await wsConnector.initialize();
				logger.debug("Desktop connector initialized via WebSocket bridge");
				return wsConnector;
			} catch (wsError) {
				const errorMsg = wsError instanceof Error ? wsError.message : String(wsError);
				logger.debug({ error: errorMsg }, "WebSocket connector init failed");
			}
		}

		const wsPort = this.wsActualPort || this.wsPreferredPort || DEFAULT_WS_PORT;
		const err = new Error(
			"Cannot connect to Figma Desktop.\n\n" +
			"Open the " + PLUGIN_NAME + " plugin in Figma (" + PLUGIN_MENU_PATH + ").\n" +
			`The plugin will connect automatically to ws://localhost:${wsPort}.\n` +
			"No special launch flags needed."
		);
		// Attach structured connection error for programmatic agent recovery
		(err as any).connectionError = this.buildConnectionError(err);
		throw err;
	}

	/**
	 * Build a bridge tool error response with structured connectionError.
	 * Extracts connectionError from enhanced Error objects thrown by getDesktopConnector(),
	 * or computes it on-demand for other errors. Backward compatible — adds connectionError
	 * alongside existing error/message/hint fields.
	 */
	private bridgeToolError(error: unknown, message: string, hint: string) {
		const errorMsg = error instanceof Error ? error.message : String(error);
		const connectionError = (error as any)?.connectionError || this.buildConnectionError(error);
		return {
			content: [
				{
					type: "text" as const,
					text: JSON.stringify({
						error: errorMsg,
						message,
						hint,
						connectionError,
					}),
				},
			],
			isError: true as const,
		};
	}

	/**
	 * Build a structured connectionError object for bridge-dependent tool failures.
	 * Added alongside existing error/message/hint fields for backward compatibility.
	 * Agents can key on this field for programmatic recovery instead of parsing hint strings.
	 */
	private buildConnectionError(error: Error | unknown): {
		layer: 1 | 2;
		type: string;
		canRetry: boolean;
		recoverySteps: string[];
	} {
		const errorMsg = error instanceof Error ? error.message : String(error);
		const wsServerRunning = this.wsServer?.isStarted() ?? false;
		const isTimeout = errorMsg.includes('timed out');
		const isNoClient = errorMsg.includes('No active file') || errorMsg.includes('No WebSocket client');

		if (!wsServerRunning) {
			return {
				layer: 1,
				type: 'MCP_SERVER_UNAVAILABLE',
				canRetry: true,
				recoverySteps: [
					"Ensure your AI client is running with figma-console-mcp configured",
					"Check for port conflicts: lsof -i :9223-9232 | grep LISTEN",
					"Restart your AI client — the MCP server starts automatically",
				],
			};
		}

		if (isTimeout) {
			return {
				layer: 2,
				type: 'BRIDGE_COMMAND_TIMEOUT',
				canRetry: true,
				recoverySteps: [
					"The plugin may be unresponsive — close and reopen the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma",
					"If the issue persists, restart Figma Desktop",
					"Call figma_get_status with probe:true to verify the connection",
				],
			};
		}

		return {
			layer: isNoClient ? 2 : 2,
			type: isNoClient ? 'BRIDGE_NOT_CONNECTED' : 'BRIDGE_ERROR',
			canRetry: !isNoClient,
			recoverySteps: [
				"Open Figma Desktop with your target file",
				"Go to " + PLUGIN_MENU_PATH,
				"Click 'Run' to open the plugin",
				"Wait 3 seconds, then call figma_get_status with probe:true to verify",
			],
		};
	}

	/**
	 * Get the current Figma file URL from the best available source.
	 * Priority: Browser URL (full URL with branch/node info) → WebSocket file identity (synthesized URL).
	 * The synthesized URL is compatible with extractFileKey() and extractFigmaUrlInfo().
	 *
	 * With a fileKey, the URL of that connected file instead of the active one,
	 * built the same way; null when that file isn't connected.
	 */
	private getCurrentFileUrl(fileKey?: string): string | null {
		// Synthesize the URL from the WebSocket plugin's reported file identity.
		// (Pre-Phase-3 this also tried a live Puppeteer browser URL; that path is
		// gone now along with the LocalBrowserManager.)
		const wsFileInfo = fileKey
			? this.wsServer?.getConnectedFiles().find((f) => f.fileKey === fileKey) ?? null
			: this.wsServer?.getConnectedFileInfo() ?? null;
		if (wsFileInfo?.fileKey) {
			const pageIdParam = wsFileInfo.currentPageId
				? `?node-id=${wsFileInfo.currentPageId.replace(/:/g, '-')}`
				: '';
			return `${figmaFileUrl(wsFileInfo.fileKey, wsFileInfo.fileName, wsFileInfo.editorType)}${pageIdParam}`;
		}

		return null;
	}

	/**
	 * Check if Figma Desktop is accessible via WebSocket
	 */
	private async checkFigmaDesktop(): Promise<void> {
		// Check WebSocket availability
		const wsAvailable = this.wsServer?.isClientConnected() ?? false;

		if (wsAvailable) {
			logger.info("Transport: WebSocket bridge connected");
		} else if (!isTerminal()) {
			// Not available yet — log guidance but don't throw
			// The user may open the plugin later. In a terminal the start
			// screen already says to run the plugin, and this runs before it
			// can have connected, so the warning would always show there.
			logger.warn(
				`WebSocket transport not available yet.\n\n` +
				`Open the ${PLUGIN_NAME} plugin in Figma (${PLUGIN_MENU_PATH}).\n` +
				`No special launch flags needed — the plugin connects automatically.`,
			);
		}
	}

	/** Stable plugin directory path (set during startup) */
	private stablePluginPath: string | null = null;

	/**
	 * Resolve the path to the Desktop Bridge plugin manifest.
	 * Prefers the plugin's own import directory (see pluginImportDir) over the npx cache path.
	 */
	private getPluginPath(): string | null {
		// Prefer stable path — consistent across npx updates
		if (this.stablePluginPath && existsSync(this.stablePluginPath)) {
			return this.stablePluginPath;
		}
		try {
			const thisFile = fileURLToPath(import.meta.url);
			// From dist/local.js → go up to package root, then into figma-desktop-bridge
			const packageRoot = dirname(dirname(thisFile));
			const manifestPath = resolve(packageRoot, "figma-desktop-bridge", "manifest.json");
			return existsSync(manifestPath) ? manifestPath : null;
		} catch {
			return null;
		}
	}



	/**
	 * Register all MCP tools
	 */
	private registerTools(target?: McpServer): void {
		const server = target ?? this.server;
		// Tool 1: Get Console Logs
		server.registerTool(
			"figma_get_console_logs",
			{
				description: "Retrieve console logs from Figma Desktop. FOR PLUGIN DEVELOPERS: This works immediately - no navigation needed! Just check logs, run your plugin in Figma Desktop, check logs again. All plugin logs ([Main], [Swapper], etc.) appear instantly.",
				inputSchema: z.object({
					count: z
						.number()
						.optional()
						.default(100)
						.describe("Number of recent logs to retrieve"),
					level: z
						.enum(["log", "info", "warn", "error", "debug", "all"])
						.optional()
						.default("all")
						.describe("Filter by log level"),
					since: z
						.number()
						.optional()
						.describe("Only logs after this timestamp (Unix ms)"),
				}),
			},
			async ({ count, level, since }) => {
				try {
					// Try console monitor first, fall back to WebSocket console buffer
					let logs: import("./core/types/index.js").ConsoleLogEntry[];
					let status: ReturnType<NonNullable<typeof this.wsServer>["getConsoleStatus"]>;
					let source: "websocket" = "websocket";

					if (this.wsServer?.isClientConnected()) {
						// Plugin-captured console logs delivered via WebSocket bridge
						logs = this.wsServer.getConsoleLogs({ count, level, since });
						status = this.wsServer.getConsoleStatus();
						source = "websocket";
					} else {
						throw new Error(
							"No console monitoring available. Open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma for console capture.",
						);
					}

					const responseData: any = {
						logs,
						totalCount: logs.length,
						oldestTimestamp: logs[0]?.timestamp,
						newestTimestamp: logs[logs.length - 1]?.timestamp,
						status,
						transport: source,
					};

					if (source === "websocket") {
						responseData.ai_instruction =
							"Console logs captured via WebSocket Bridge (plugin sandbox only). These logs include output from the " + PLUGIN_NAME + " plugin's code.js context.";
					}

					if (logs.length === 0) {
						if (source === "websocket") {
							responseData.ai_instruction =
								"No console logs captured yet via WebSocket. The " + PLUGIN_NAME + " plugin is connected and monitoring. Plugin console output (console.log/warn/error from code.js) will appear here automatically. Try running a design operation that triggers plugin logging.";
						} else {
							const isMonitoring = (status as any).isMonitoring;
							if (!isMonitoring) {
								responseData.ai_instruction =
									"Console monitoring is not active (likely lost connection after computer sleep). TAKE THESE STEPS: 1) Call figma_get_status to check connection, 2) Call figma_navigate with the Figma file URL to reconnect and restart monitoring, 3) Retry this tool.";
							} else {
								responseData.ai_instruction =
									"No console logs found. This usually means the Figma plugin hasn't run since monitoring started. Try running your Figma plugin, then check logs again.";
							}
						}
					}

					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(responseData),
							},
						],
					};
				} catch (error) {
					logger.error({ error }, "Failed to get console logs");
					const errorMessage =
						error instanceof Error ? error.message : String(error);

					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										error: errorMessage,
										message: "Failed to retrieve console logs.",
										troubleshooting: [
											"Open the " + PLUGIN_NAME + " plugin in Figma for WebSocket-based console capture",
											"Ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is open and connected in Figma",
										],
									},
								),
							},
						],
						isError: true,
					};
				}
			},
		);

		// Tool 2: Take Screenshot (Desktop Bridge first, REST API fallback)
		// Bridge-first: the plugin's exportAsync works on any Figma plan with no REST
		// token, and reflects the current runtime state (no cloud-sync lag).
		// Note: For screenshots of specific components, use figma_get_component_image instead
		server.registerTool(
			"figma_take_screenshot",
			{
				description: `Export an image of the current Figma page or specific node. Uses the ${PLUGIN_NAME} plugin (exportAsync) when connected — works on any plan, no REST token needed, reflects current runtime state. Captures from the active file (figma_list_open_files shows which); pass fileKey to capture from another connected file. Falls back to the Figma REST API when the ${PLUGIN_NAME} plugin isn't connected or for PDF format. Use for visual validation after design changes — check alignment, spacing, proportions. Pass nodeId to target specific elements. For components, prefer figma_get_component_image.`,
				inputSchema: z.object({
					nodeId: z
						.string()
						.optional()
						.describe(
							"Optional node ID to screenshot (e.g., '123:456'). If omitted, uses the node-id from the " + PLUGIN_NAME + " plugin's reported file URL when present. To screenshot what the user is currently looking at on the canvas, prefer figma_capture_screenshot (uses the plugin's exportAsync and reflects the current state).",
						),
					scale: z
						.number()
						.min(0.01)
						.max(4)
						.optional()
						.default(2)
						.describe("Image scale factor (0.01-4, default: 2 for high quality)"),
					format: z
						.enum(["png", "jpg", "svg", "pdf"])
						.optional()
						.default("png")
						.describe("Image format (default: png)"),
					fileKey: fileKeyArg.describe(
						"Capture from this file (its fileKey, as figma_list_open_files reports it) instead of the active file; never falls back to the active file. " +
							"If the " + PLUGIN_NAME + " plugin can't capture from that file (it isn't connected there, or the capture fails for a reason other than a missing node) and FIGMA_ACCESS_TOKEN is set, renders the file through the Figma REST API instead (its saved cloud state, not the live canvas); without a token it fails. " +
							"Ignores the active file and the target lock. Leave it out to use the active file.",
					),
				}),
			},
			async ({ nodeId, scale, format, fileKey: fileKeyArgValue }) => {
				// Callers routinely paste URL-format ids (123-456); both the Plugin
				// API and REST response maps use colon format (123:456).
				nodeId = nodeId?.replace(/-/g, ":");
				// Bridge-first: exportAsync via the Desktop Bridge works on any plan
				// (no REST token) and reflects the current runtime state. PDF is the
				// only format exportAsync can't produce, so it goes straight to REST.
				// With a fileKey the bridge is tried for that file alone, and a
				// failure never falls back to the active file's REST render.
				let bridgeErrorMessage: string | undefined;
				// Without fileKey: the file the capture was sent to, and its URL as
				// read before the capture. The REST fallback renders that file, so a
				// switch during the capture doesn't move it to another file (#112).
				let captured: { fileKey: string; url: string | null } | undefined;
				if (format !== "pdf" && (fileKeyArgValue || this.wsServer?.isClientConnected())) {
					let targetFile: { fileKey?: string; fileName?: string } | undefined;
					try {
						const connector = await this.getDesktopConnector(fileKeyArgValue);
						targetFile = connector.getTargetFile?.();
						// The URL's node-id belongs to the active file, so the URL is
						// kept only when that is the file the capture goes to.
						const activeUrl = this.getCurrentFileUrl();
						const targetUrl =
							activeUrl && targetFile?.fileKey && extractFileKey(activeUrl) === targetFile.fileKey ? activeUrl : null;
						if (!fileKeyArgValue && targetFile?.fileKey) {
							captured = { fileKey: targetFile.fileKey, url: targetUrl };
						}

						// Resolve the target node the same way the REST path does;
						// empty string means the plugin captures the current page.
						let bridgeNodeId = nodeId || "";
						if (!bridgeNodeId) {
							const nodeIdParam = targetUrl ? new URL(targetUrl).searchParams.get("node-id") : null;
							if (nodeIdParam) {
								bridgeNodeId = nodeIdParam.replace(/-/g, ":");
							}
						}

						const bridgeFormat =
							format === "jpg" ? "JPG" : format === "svg" ? "SVG" : "PNG";
						// exportAsync scale floor is 0.5 (REST allows 0.01)
						const bridgeScale = Math.min(Math.max(scale, 0.5), 4);

						logger.info(
							{ nodeId: bridgeNodeId, format: bridgeFormat, scale: bridgeScale },
							"Capturing screenshot via Desktop Bridge (bridge-first)",
						);

						let result = await connector.captureScreenshot(bridgeNodeId, {
							format: bridgeFormat,
							scale: bridgeScale,
						});
						if (
							result &&
							typeof result.success === "undefined" &&
							result.image
						) {
							result = { success: true, image: result };
						}

						if (!result?.success || !result.image?.base64) {
							throw new Error(result?.error || "Bridge screenshot returned no image");
						}

						const bridgeMimeType =
							bridgeFormat === "JPG"
								? "image/jpeg"
								: bridgeFormat === "SVG"
									? "image/svg+xml"
									: "image/png";

						return {
							content: [
								{
									type: "text" as const,
									text: JSON.stringify({
										nodeId: result.image.node?.id || bridgeNodeId || null,
										scale: result.image.scale,
										format,
										byteLength: result.image.byteLength,
										source: "desktop_bridge",
										note: "Screenshot captured via the " + PLUGIN_NAME + " plugin (current runtime state, no REST token required). The image is included below for visual analysis.",
									}),
								},
								{
									type: "image" as const,
									data: result.image.base64,
									mimeType: bridgeMimeType,
								},
							],
						};
					} catch (bridgeError) {
						bridgeErrorMessage = bridgeError instanceof Error ? bridgeError.message : String(bridgeError);
						if (nodeId && isNodeNotInFileError(bridgeErrorMessage)) {
							// A REST render of the same file can only fail the same way,
							// about 9 s later, so say what happened now.
							return {
								content: [
									{
										type: "text" as const,
										text: JSON.stringify({
											error: nodeNotInFileMessage({
												nodeId,
												fileName: targetFile?.fileName,
												fileKey: fileKeyArgValue ?? targetFile?.fileKey,
												fileKeyGiven: !!fileKeyArgValue,
												figmaTimedOut: isFigmaTimeoutError(bridgeErrorMessage),
											}),
											message: "Failed to capture screenshot via the " + PLUGIN_NAME + " plugin",
											hint: "Pass the fileKey of the file the node is in.",
										}),
									},
								],
								isError: true,
							};
						}
						logger.warn(
							{ error: bridgeError },
							"Desktop Bridge screenshot failed, falling back to REST API",
						);
					}
				}

				try {
					const api = await this.getFigmaAPI();

					// Get current URL to extract file key and node ID if not provided.
					// After a capture without fileKey, the URL read before it.
					const currentUrl = captured ? captured.url : this.getCurrentFileUrl();

					// With a fileKey, the REST call is for that file, never the active
					// one; after a capture without one, for the file it was sent to.
					if (!currentUrl && !fileKeyArgValue && !captured) {
						throw new Error(
							"No Figma file open. Either provide a nodeId parameter, call figma_navigate, or ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is connected.",
						);
					}

					const fileKey = fileKeyArgValue ?? captured?.fileKey ?? extractFileKey(currentUrl as string);
					if (!fileKey) {
						throw new Error(`Invalid Figma URL: ${currentUrl}`);
					}

					// Extract node ID from URL if not provided. The URL's node-id
					// is the active file's, so it counts only for that file.
					let targetNodeId = nodeId;
					if (!targetNodeId && (!currentUrl || extractFileKey(currentUrl) !== fileKey)) {
						throw new Error(
							"No node ID found. Provide a nodeId parameter when fileKey names a file other than the active one.",
						);
					}
					if (!targetNodeId) {
						const urlObj = new URL(currentUrl as string);
						const nodeIdParam = urlObj.searchParams.get("node-id");
						if (nodeIdParam) {
							// Convert 123-456 to 123:456
							targetNodeId = nodeIdParam.replace(/-/g, ":");
						} else {
							throw new Error(
								"No node ID found. Either provide nodeId parameter or ensure the Figma URL contains a node-id parameter (e.g., ?node-id=123-456)",
							);
						}
					}

					logger.info(
						{ fileKey, nodeId: targetNodeId, scale, format },
						"Rendering image via Figma API",
					);

					// Use Figma REST API to get image
					const result = await api.getImages(fileKey, targetNodeId, {
						scale,
						format: format === "jpg" ? "jpg" : format, // normalize jpeg -> jpg
						contents_only: true,
					});

					const imageUrl = result.images[targetNodeId];

					if (!imageUrl) {
						throw new Error(
							`Failed to render image for node ${targetNodeId}. The node may not exist or may not be renderable.`,
						);
					}

					// Fetch the image and convert to base64 so Claude can actually see it
					logger.info({ imageUrl }, "Fetching image from Figma S3 URL");
					const imageResponse = await fetch(imageUrl);
					if (!imageResponse.ok) {
						throw new Error(
							`Failed to fetch image: ${imageResponse.status} ${imageResponse.statusText}`,
						);
					}

					const imageBuffer = await imageResponse.arrayBuffer();
					const base64Data = Buffer.from(imageBuffer).toString("base64");
					const mimeType =
						format === "jpg"
							? "image/jpeg"
							: format === "svg"
								? "image/svg+xml"
								: format === "pdf"
									? "application/pdf"
									: "image/png";

					logger.info(
						{ byteLength: imageBuffer.byteLength, mimeType },
						"Image fetched and converted to base64",
					);

					// Return as MCP image content type so Claude can actually see the image
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										fileKey,
										nodeId: targetNodeId,
										scale,
										format,
										byteLength: imageBuffer.byteLength,
										note: "Screenshot captured successfully. The image is included below for visual analysis.",
									},
								),
							},
							{
								type: "image",
								data: base64Data,
								mimeType: mimeType,
							},
						],
					};
				} catch (error) {
					logger.error({ error }, "Failed to capture screenshot");
					let errorMessage =
						error instanceof Error ? error.message : String(error);
					if (bridgeErrorMessage) {
						// With a fileKey the bridge is the primary path for that file, so
						// its reason leads; the REST error follows.
						errorMessage = fileKeyArgValue
							? bridgeErrorMessage + " (REST fallback also failed: " + errorMessage + ")"
							: errorMessage + " (the " + PLUGIN_NAME + " plugin also failed: " + bridgeErrorMessage + ")";
					}
					// FigmaAPI.request() tags real token failures with isAuthError —
					// a bare "403" substring also matches node IDs like "403:12"
					// and permission-denied responses, which are not token problems.
					const isAuthError =
						(error as any)?.isAuthError === true ||
						errorMessage.toLowerCase().includes("token expired") ||
						errorMessage.toLowerCase().includes("invalid token");
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										error: errorMessage,
										message: "Failed to capture screenshot via Figma API",
										hint: isAuthError
											? "Your FIGMA_ACCESS_TOKEN is expired or invalid. Generate a new personal access token at figma.com → Settings → Security → Personal access tokens, then update FIGMA_ACCESS_TOKEN in your MCP config. Alternatively, open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma Desktop — screenshots work through the plugin without any REST token."
											: fileKeyArgValue
												? "Check the fileKey with figma_list_open_files, or open the " + PLUGIN_NAME_WITH_OLD + " plugin in that file. Screenshots through the plugin don't need a REST token."
												: "Make sure you've called figma_navigate to open a file, or provide a valid nodeId parameter. Tip: with the " + PLUGIN_NAME_WITH_OLD + " plugin open, screenshots don't need a REST token at all.",
									},
								),
							},
						],
						isError: true,
					};
				}
			},
		);

		// Tool 3: Watch Console (Real-time streaming)
		server.registerTool(
			"figma_watch_console",
			{
				description: "Stream console logs in real-time for a specified duration (max 5 minutes). Use for monitoring plugin execution while user tests manually. Returns all logs captured during watch period with summary statistics. NOT for retrieving past logs (use figma_get_console_logs). Best for: watching plugin output during manual testing, debugging race conditions, monitoring async operations.",
				inputSchema: z.object({
					duration: z
						.number()
						.optional()
						.default(30)
						.describe("How long to watch in seconds"),
					level: z
						.enum(["log", "info", "warn", "error", "debug", "all"])
						.optional()
						.default("all")
						.describe("Filter by log level"),
				}),
			},
			async ({ duration, level }) => {
				if (!this.wsServer?.isClientConnected()) {
					throw new Error(
						"No console monitoring available. Open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma for console capture.",
					);
				}

				const startTime = Date.now();
				const startLogCount = this.wsServer.getConsoleStatus().logCount;

				// Wait for the specified duration while collecting logs
				await new Promise((resolve) => setTimeout(resolve, duration * 1000));

				const watchedLogs = this.wsServer.getConsoleLogs({
					level: level === "all" ? undefined : level,
					since: startTime,
				});

				const endLogCount = this.wsServer.getConsoleStatus().logCount;
				const newLogsCount = endLogCount - startLogCount;

				const responseData: any = {
					status: "completed",
					duration: `${duration} seconds`,
					startTime: new Date(startTime).toISOString(),
					endTime: new Date(Date.now()).toISOString(),
					filter: level,
					transport: "websocket",
					statistics: {
						totalLogsInBuffer: endLogCount,
						logsAddedDuringWatch: newLogsCount,
						logsMatchingFilter: watchedLogs.length,
					},
					logs: watchedLogs,
					ai_instruction:
						"Console logs captured via WebSocket Bridge (plugin sandbox only).",
				};

				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(responseData),
						},
					],
				};
			},
		);

		// Tool 4: Reload Plugin
		server.registerTool(
			"figma_reload_plugin",
			{
				description: "Reload the current Figma page/plugin to test code changes. Optionally clears console logs before reload. Use when user says: 'reload plugin', 'refresh page', 'restart plugin', 'test my changes'. Returns reload confirmation and current URL. Best for rapid iteration during plugin development.",
				inputSchema: z.object({
					clearConsole: z
						.boolean()
						.optional()
						.default(true)
						.describe("Clear console logs before reload"),
				}),
			},
			async ({ clearConsole: clearConsoleBefore }) => {
				try {
					let transport: "websocket" = "websocket";
					let clearedCount = 0;
					let currentUrl: string | null = null;

					// Reload the plugin UI iframe through the WebSocket bridge.
					if (this.wsServer?.isClientConnected()) {
						transport = "websocket";
						if (clearConsoleBefore) {
							clearedCount = this.wsServer.clearConsoleLogs();
						}
						await this.wsServer.sendCommand("RELOAD_UI", {}, 10000);
						// Wait for the UI to reload and WebSocket to reconnect
						await new Promise((resolve) => setTimeout(resolve, 3000));
					} else {
						throw new Error(
							"No connection available. Open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma.",
						);
					}

					const responseData: any = {
						status: "reloaded",
						timestamp: Date.now(),
						transport,
						consoleCleared: clearConsoleBefore,
						clearedCount: clearConsoleBefore ? clearedCount : 0,
					};

					if (currentUrl) {
						responseData.url = currentUrl;
					}

					if (transport === "websocket") {
						responseData.ai_instruction =
							"Plugin UI reloaded via WebSocket. The plugin's code.js continues running; only the UI iframe was refreshed. The WebSocket connection will auto-reconnect in a few seconds.";
					}

					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(responseData),
							},
						],
					};
				} catch (error) {
					logger.error({ error }, "Failed to reload plugin");
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										error: String(error),
										message: "Failed to reload plugin",
										troubleshooting: [
											"Open the " + PLUGIN_NAME + " plugin in Figma for WebSocket-based reload",
											"Ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is open and connected in Figma",
										],
									},
								),
							},
						],
						isError: true,
					};
				}
			},
		);

		// Tool 5: Clear Console
		server.registerTool(
			"figma_clear_console",
			{
				description: "Clear the console log buffer. Safely clears the buffer without disrupting the connection. Returns number of logs cleared.",
				inputSchema: z.object({}),
			},
			async () => {
				try {
					let clearedCount = 0;
					let transport: "websocket" = "websocket";

					// Clear the WebSocket plugin-side log buffer (non-disruptive)
					if (this.wsServer?.isClientConnected()) {
						clearedCount = this.wsServer.clearConsoleLogs();
						transport = "websocket";
					} else {
						throw new Error(
							"No console monitoring available. Open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma.",
						);
					}

					const responseData: any = {
						status: "cleared",
						clearedCount,
						timestamp: Date.now(),
						transport,
					};

					if (transport === "websocket") {
						responseData.ai_instruction =
							"Console buffer cleared via WebSocket. No reconnection needed — monitoring continues automatically.";
					} else {
						responseData.ai_instruction =
							"Console cleared successfully.";
					}

					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(responseData),
							},
						],
					};
				} catch (error) {
					logger.error({ error }, "Failed to clear console");
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										error: String(error),
										message: "Failed to clear console buffer",
									},
								),
							},
						],
						isError: true,
					};
				}
			},
		);

		// Tool 6: Navigate / switch active file
		server.registerTool(
			"figma_navigate",
			{
				description: "Switch the active Figma file target among files that already have the " + PLUGIN_NAME + " plugin running. Local mode is WebSocket-only — this tool does NOT launch a browser or open files. If the requested URL is already the active file, it confirms the connection. If another connected plugin matches the URL, it switches the active target so subsequent tool calls hit that file. If no connected plugin matches, returns an error with guidance for the user to open the " + PLUGIN_NAME + " plugin in the target file. Use figma_list_open_files to see all connected files.\n\nPass lock: true to PIN this file as the target — new connections, reconnects, and the user's own selection/page changes in other files will no longer move the target. Use this for parallel work (agent edits one file while the user works in another) so commands can't silently route to the wrong file. If the pinned file disconnects, the pin is held (untargeted commands are refused rather than routed elsewhere) until it reconnects, you switch files, or you unlock with lock: false.",
				inputSchema: z.object({
					url: z
						.string()
						.url()
						.describe(
							"Figma URL to navigate to (e.g., https://www.figma.com/design/abc123)",
						),
					lock: z
						.boolean()
						.optional()
						.describe(
							"Pin this file as the active target so connections, reconnects, and user interaction in other files won't move it. Defaults to false.",
						),
				}),
			},
			async ({ url, lock }) => {
				try {
					// Phase 3: local mode now talks to Figma exclusively through the
					// WebSocket Desktop Bridge plugin. Navigation is plugin-side: we
					// either switch the active file (if the target file already has
					// the plugin open) or ask the user to open the plugin in the
					// target file. Cross-file browser navigation via the old CDP
					// path no longer exists.
					if (this.wsServer?.isClientConnected()) {
						{
							const fileInfo = this.wsServer.getConnectedFileInfo();
							// Check if the requested URL points to the same file already connected via WebSocket
							const requestedFileKey = extractFileKey(url);
							const isSameFile = !!(requestedFileKey && fileInfo?.fileKey && requestedFileKey === fileInfo.fileKey);

							if (isSameFile) {
								// Apply/release the pin even when already active, so
								// `figma_navigate(url, lock: true)` on the current file works.
								if (lock !== undefined && requestedFileKey) {
									this.wsServer.setActiveFile(requestedFileKey, lock);
								}
								return {
									content: [
										{
											type: "text",
											text: JSON.stringify(
												{
													status: "already_connected",
													timestamp: Date.now(),
													connectedFile: {
														fileName: fileInfo!.fileName,
														fileKey: fileInfo!.fileKey,
													},
													locked: this.wsServer.isTargetLocked(),
													message:
														"Already connected to this file via WebSocket. All tools are ready to use — no navigation needed." +
														(lock ? " Target is now pinned to this file." : ""),
													ai_instruction:
														"The requested file is already connected via WebSocket. You can proceed with any tool calls (figma_get_variables, figma_get_file_data, figma_execute, etc.) without further navigation.",
												},
											),
										},
									],
								};
							}

							// Check if the requested file is connected via multi-client WebSocket
							if (requestedFileKey) {
								const connectedFiles = this.wsServer.getConnectedFiles();
								const targetFile = connectedFiles.find(f => f.fileKey === requestedFileKey);
								if (targetFile) {
									this.wsServer.setActiveFile(requestedFileKey, lock ?? false);
									return {
										content: [
											{
												type: "text",
												text: JSON.stringify(
													{
														status: "switched_active_file",
														timestamp: Date.now(),
														activeFile: {
															fileName: targetFile.fileName,
															fileKey: targetFile.fileKey,
														},
														locked: this.wsServer.isTargetLocked(),
														connectedFiles: connectedFiles.map(f => ({
															fileName: f.fileName,
															fileKey: f.fileKey,
															isActive: f.fileKey === requestedFileKey,
														})),
														message: `Switched active file to "${targetFile.fileName}". All tools now target this file.` +
															(lock ? " Target is pinned — it won't move until you switch files or unlock." : ""),
														ai_instruction:
															"Active file has been switched via WebSocket. All subsequent tool calls (figma_get_variables, figma_execute, etc.) will target this file. No browser navigation needed." +
															(lock ? " The target is now pinned to this file." : ""),
													},
												),
											},
										],
									};
								}
							}

							// Pinning a file that isn't open holds commands for it, so they can't
							// fall through to whichever file is active. Without lock the target
							// stays where it was; either way this is an error the agent must see.
							const heldFor = lock && requestedFileKey ? requestedFileKey : null;
							if (heldFor) this.wsServer.holdPin(heldFor);
							const stillActive = heldFor ? null : this.wsServer.getConnectedFileInfo();
							return {
								isError: true,
								content: [
									{
										type: "text",
										text: JSON.stringify(
											{
												status: "websocket_file_not_connected",
												code: "FILE_NOT_CONNECTED",
												target: heldFor
													? `Pinned to ${requestedFileKey}, which isn't connected: commands without a fileKey are refused until it connects or you switch files.`
													: stillActive
														? `Unchanged: tools still target "${stillActive.fileName}" (${stillActive.fileKey}), not the requested file.`
														: "No file is active.",
												timestamp: Date.now(),
												connectedFile: !heldFor && fileInfo
													? {
															fileName: fileInfo.fileName,
															fileKey: fileInfo.fileKey,
														}
													: undefined,
												connectedFiles: this.wsServer.getConnectedFiles().map(f => ({
													fileName: f.fileName,
													fileKey: f.fileKey,
													isActive: f.isActive,
												})),
												requestedFileKey,
												message:
													"The requested file is not connected via WebSocket. Open the " + PLUGIN_NAME_WITH_OLD + " plugin in the target file — it will auto-connect. Use figma_list_open_files to see all connected files.",
												ai_instruction:
													"The requested file is not in the connected files list. The user needs to open the " + PLUGIN_NAME_WITH_OLD + " plugin in the target Figma file. Once opened, it will auto-connect and appear in figma_list_open_files. Then use figma_navigate to switch to it.",
											},
										),
									},
								],
							};
						}
						throw new Error(
							"No connection available. Open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma.",
						);
					}

					// If we got here, the WebSocket plugin bridge wasn't connected.
					// Tell the user how to recover — local mode has no Puppeteer
					// fallback after the Phase 3 CDP cleanup.
					throw new Error(
						"The " + PLUGIN_NAME + " plugin is not connected. Open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma Desktop and try again.",
					);
				} catch (error) {
					logger.error({ error }, "Failed to navigate to Figma");
					const errorMessage =
						error instanceof Error ? error.message : String(error);
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										error: errorMessage,
										message: "Failed to navigate to Figma URL",
										troubleshooting: [
											"In WebSocket mode: navigate manually in Figma and ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is open",
											"Ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is open in the target file",
										],
									},
								),
							},
						],
						isError: true,
					};
				}
			},
		);

		// Tool 7: Get Status (with setup validation)
		server.registerTool(
			"figma_get_status",
			{
				description: "Check connection status to Figma Desktop. Reports transport status and connection health via the " + PLUGIN_NAME + " plugin (WebSocket transport). Use probe:true for an active roundtrip verification that the plugin is actually responding.",
				inputSchema: z.object({
					probe: z.boolean().optional().describe("When true, sends a live roundtrip command to the plugin to verify the connection is actually responsive (not just TCP-open). Returns probeResult with success/latency. Recommended for health checks."),
				}),
			},
			async ({ probe }) => {
				try {
					// Check WebSocket availability
					const wsConnected = this.wsServer?.isClientConnected() ?? false;

					// ConsoleMonitor is gone in WS-only local mode — both fields below
					// (monitorWorkerCount, consoleMonitor) report static zero/null so the
					// status-shape stays stable for any consumer that parses it.
					let currentUrl = this.getCurrentFileUrl();

					// Determine active transport
					let activeTransport: string = "none";
					if (wsConnected) {
						activeTransport = "websocket";
					}

					// Get current file name — prefer cached info from WebSocket (instant, no roundtrip)
					let currentFileName: string | null = null;
					let currentFileKey: string | null = null;
					const wsFileInfo = this.wsServer?.getConnectedFileInfo() ?? null;
					if (wsFileInfo) {
						currentFileName = wsFileInfo.fileName;
						currentFileKey = wsFileInfo.fileKey;
					} else if (activeTransport !== "none") {
						// Fallback: ask the plugin directly (requires roundtrip)
						try {
							const connector = await this.getDesktopConnector();
							const fileInfo = await connector.executeCodeViaUI(
								"return { fileName: figma.root.name, fileKey: figma.fileKey }",
								5000,
							);
							if (fileInfo.success && fileInfo.result) {
								currentFileName = fileInfo.result.fileName;
								currentFileKey = fileInfo.result.fileKey;
							}
						} catch {
							// Non-critical - Desktop Bridge might not be running yet
						}
					}

					const setupValid = activeTransport !== "none";

					// Compute failure layer for machine-readable diagnostics
					// Layer 1 = MCP server/WS server issue, Layer 2 = plugin bridge not connected
					const wsServerRunning = this.wsServer?.isStarted() ?? false;
					const failureLayer: 1 | 2 | null = setupValid
						? null
						: !wsServerRunning
							? 1
							: 2;

					// Active probe: verify the plugin actually responds to commands
					let probeResult: { success: boolean; latencyMs: number; error?: string } | undefined;
					if (probe) {
						const probeStart = Date.now();
						try {
							const result = await this.wsServer!.sendCommand('GET_FILE_INFO', {}, 3000);
							probeResult = {
								success: !!(result && result.fileInfo),
								latencyMs: Date.now() - probeStart,
							};
						} catch (probeError: any) {
							probeResult = {
								success: false,
								latencyMs: Date.now() - probeStart,
								error: probeError?.message || String(probeError),
							};
						}
					}

					// Recovery steps for agents to act on programmatically
					const recoverySteps: string[] | undefined = setupValid
						? undefined
						: failureLayer === 1
							? [
								"Ensure your AI client (Claude Code, Cursor, etc.) is running with figma-console-mcp configured",
								"Check if all ports 9223-9232 are occupied: lsof -i :9223-9232 | grep LISTEN",
								"Kill stale processes if needed: pkill -f figma-console-mcp",
								"Restart your AI client — the MCP server will start automatically on the next tool call",
							]
							: [
								"Open Figma Desktop with your target file",
								"Go to " + PLUGIN_MENU_PATH,
								"Click 'Run' to open the plugin",
								"Wait 3 seconds for the WebSocket connection to establish",
								"Call figma_get_status with probe:true to verify the connection",
							];

					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										mode: "local",
										currentFileName:
											currentFileName ||
											"(unable to retrieve - the " + PLUGIN_NAME_WITH_OLD + " plugin may need to be opened)",
										currentFileKey: currentFileKey || undefined,
										editorType: this.wsServer?.getEditorType() || "figma",
										monitoredPageUrl: currentUrl,
										monitorWorkerCount: 0,
										transport: {
											active: activeTransport,
											websocket: {
												available: wsConnected,
												serverRunning: this.wsServer?.isStarted() ?? false,
												// Version of the plugin files this server ships — what a
												// manifest re-import installs. pluginUpdateAvailable on
												// connected files compares against THIS, not the server
												// version (which can be newer on server-only releases).
												bundledPluginVersion: getBundledPluginVersion(),
												bundledForkPluginRevision: getBundledForkPluginRevision(),
												port: this.wsActualPort ? String(this.wsActualPort) : null,
												preferredPort: String(this.wsPreferredPort),
												...(this.wsServer?.loopbackFallback
													? {
															loopbackFallback: `IPv6 loopback (::1) wasn't accepting connections, so the bridge listens on ${this.wsServer.loopbackFallback}. On a Mac this usually means it has run out of local ports (closed connections stuck after a long uptime); restarting the Mac fixes it.`,
														}
													: {}),
												portFallbackUsed: this.wsActualPort !== null && this.wsActualPort !== this.wsPreferredPort,
												startupError: this.wsStartupError ? {
													code: this.wsStartupError.code,
													port: this.wsStartupError.port,
													message: `All ports in range ${this.wsPreferredPort}-${this.wsPreferredPort + 9} are in use`,
												} : undefined,
												otherInstances: (() => {
													try {
														const instances = discoverActiveInstances(this.wsPreferredPort);
														const others = instances.filter(i => i.pid !== process.pid);
														if (others.length === 0) return undefined;
														return others.map(i => ({
															port: i.port,
															pid: i.pid,
															startedAt: i.startedAt,
														}));
													} catch { return undefined; }
												})(),
												connectedFile: wsFileInfo ? {
													fileName: wsFileInfo.fileName,
													fileKey: wsFileInfo.fileKey,
													currentPage: wsFileInfo.currentPage,
													connectedAt: new Date(wsFileInfo.connectedAt).toISOString(),
													pluginVersion: wsFileInfo.pluginVersion ?? undefined,
													forkPluginRevision: wsFileInfo.forkPluginRevision ?? null,
													pluginUpdateAvailable: wsFileInfo.pluginUpdateAvailable || undefined,
													pluginUpdateHint: wsFileInfo.pluginUpdateAvailable
														? pluginUpdateHint(wsFileInfo.forkPluginRevision, this.getPluginPath())
														: undefined,
												} : undefined,
												connectedFiles: (() => {
													const files = this.wsServer?.getConnectedFiles();
													if (!files || files.length === 0) return undefined;
													return files.map(f => ({
														fileName: f.fileName,
														fileKey: f.fileKey,
														currentPage: f.currentPage,
														editorType: f.editorType || 'figma',
														isActive: f.isActive,
														connectedAt: new Date(f.connectedAt).toISOString(),
														pluginVersion: f.pluginVersion ?? undefined,
														forkPluginRevision: f.forkPluginRevision ?? null,
														pluginUpdateAvailable: f.pluginUpdateAvailable || undefined,
														pluginUpdateHint: f.pluginUpdateAvailable
															? pluginUpdateHint(f.forkPluginRevision, this.getPluginPath())
															: undefined,
													}));
												})(),
												currentSelection: (() => {
													const sel = this.wsServer?.getCurrentSelection();
													if (!sel || sel.count === 0) return undefined;
													return {
														count: sel.count,
														nodes: sel.nodes.slice(0, 5).map((n: any) => `${n.name} (${n.type})`),
														page: sel.page,
													};
												})(),
												lastPongAt: this.wsServer?.getActiveClientLastPongAt() ? new Date(this.wsServer.getActiveClientLastPongAt()!).toISOString() : undefined,
											},
										},
										setup: {
											valid: setupValid,
											failureLayer,
											probeResult,
											recoverySteps,
											message: activeTransport === "websocket"
												? this.wsActualPort !== this.wsPreferredPort
													? `✅ Connected to Figma Desktop via WebSocket Bridge (port ${this.wsActualPort}, fallback from ${this.wsPreferredPort})`
													: "✅ Connected to Figma Desktop via WebSocket Bridge"
												: this.wsStartupError?.code === "EADDRINUSE"
													? `❌ All WebSocket ports ${this.wsPreferredPort}-${this.wsPreferredPort + 9} are in use`
													: this.wsActualPort !== null && this.wsActualPort !== this.wsPreferredPort
													? `❌ WebSocket server running on port ${this.wsActualPort} (fallback) but no plugin connected. Restart the ${PLUGIN_NAME_WITH_OLD} plugin in Figma to reconnect.`
													: "❌ No connection to Figma Desktop",
											setupInstructions: !setupValid
												? this.wsStartupError?.code === "EADDRINUSE"
													? {
														cause: `All ports in range ${this.wsPreferredPort}-${this.wsPreferredPort + 9} are in use by other MCP server instances.`,
														fix: "Close some of the other Claude Desktop tabs or terminal sessions running the MCP server, then restart this one.",
													}
													: {
														instructions: `Open the ${PLUGIN_NAME} plugin in Figma (${PLUGIN_MENU_PATH}). No special launch flags needed.${this.getPluginPath() ? ' Plugin manifest: ' + this.getPluginPath() : ''}`,
													}
												: undefined,
											ai_instruction: !setupValid
												? this.wsStartupError?.code === "EADDRINUSE"
													? `All WebSocket ports in range ${this.wsPreferredPort}-${this.wsPreferredPort + 9} are in use — most likely multiple Claude Desktop tabs or terminal sessions are running the Figma Console MCP server. Ask the user to close some sessions and restart.`
													: this.wsActualPort !== null && this.wsActualPort !== this.wsPreferredPort
														? `Server is running on fallback port ${this.wsActualPort} (port ${this.wsPreferredPort} was taken by another instance). The ${PLUGIN_NAME_WITH_OLD} plugin is not connected. TELL THE USER: Close and reopen the ${PLUGIN_NAME_WITH_OLD} plugin in Figma to reconnect. The plugin scans the whole port range (9223–9232) on launch and will pick up this server automatically.`
														: `No connection to Figma Desktop. Open the ${PLUGIN_NAME_WITH_OLD} plugin in Figma to connect.${this.getPluginPath() ? ' Plugin manifest: ' + this.getPluginPath() : ''}`
												: activeTransport === "websocket"
													? `Connected via WebSocket Bridge to "${currentFileName || "unknown file"}" on port ${this.wsActualPort}. All design tools and console monitoring tools are available. Console logs are captured from the plugin sandbox (code.js). IMPORTANT: Always verify the file name before destructive operations when multiple files have the plugin open.`
													: "All tools are ready to use.",
										},
										pluginPath: this.getPluginPath() || undefined,
										consoleMonitor: null,
										initialized: setupValid,
										timestamp: Date.now(),
									},
								),
							},
						],
					};
				} catch (error) {
					logger.error({ error }, "Failed to get status");
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										error: String(error),
										message: "Failed to retrieve status",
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
		// CONNECTION MANAGEMENT TOOLS
		// ============================================================================

		// Tool: Force reconnect to Figma Desktop
		server.registerTool(
			"figma_reconnect",
			{
				description: "Force a complete reconnection to Figma Desktop. Use when connection seems stale or after switching files.",
				inputSchema: z.object({}),
			},
			async () => {
				try {
					// figma_reconnect is informational in WebSocket-only mode — the
					// plugin handles its own reconnect logic. A TCP-open socket is not
					// proof of health (the plugin sandbox can be dead while ui.html
					// still pongs), so a live roundtrip through the sandbox is the
					// success criterion here.
					if (!this.wsServer?.isClientConnected()) {
						throw new Error(
							"Cannot connect to Figma Desktop.\n\n" +
							"Open the " + PLUGIN_NAME + " plugin in Figma (" + PLUGIN_MENU_PATH + ")."
						);
					}

					const connector = await this.getDesktopConnector();
					const probe = async () =>
						connector.executeCodeViaUI(
							"return { fileName: figma.root.name, fileKey: figma.fileKey }",
							5000,
						);

					let fileInfo = await probe().catch(
						() => ({ success: false, result: null }) as any,
					);
					let selfHealed = false;
					// The server's refusal of the reload, when it wasn't sent at all.
					let reloadRefusal: string | undefined;

					if (!fileInfo.success) {
						// Sandbox-dead / wedged-relay state: attempt self-healing by
						// reloading the plugin iframe (RELOAD_UI re-runs figma.showUI,
						// which triggers a fresh port scan and reconnection). This only
						// works when the message relay is still partially functional —
						// if code.js itself is dead, the command times out and we fall
						// through to the honest error below.
						// The reload goes where the probe went: the call's file, not
						// whichever file is active now (#112).
						const reloadTarget = connector.getTargetFile?.().fileKey;
						try {
							logger.info(
								"Reconnect probe failed — attempting RELOAD_UI self-heal",
							);
							await this.wsServer.sendCommand("RELOAD_UI", {}, 5000, reloadTarget);
							// Give the fresh iframe time to rescan and re-identify
							await new Promise((resolve) => setTimeout(resolve, 4000));
							fileInfo = await probe().catch(
								() => ({ success: false, result: null }) as any,
							);
							selfHealed = fileInfo.success;
						} catch (reloadError) {
							// RELOAD_UI itself failed — the sandbox is truly unreachable —
							// unless the call's file closed, so the server refused it and
							// nothing was sent. The server refuses before sending, in the
							// same turn, so its message still matches here.
							const message = reloadError instanceof Error ? reloadError.message : String(reloadError);
							if (reloadTarget && message === this.wsServer.targetNotConnectedMessage(reloadTarget)) {
								reloadRefusal = message;
							}
						}
					}

					if (!fileInfo.success) {
						const probeErr = new Error(
							reloadRefusal ??
								"The " + PLUGIN_NAME + " plugin's socket is open but it is not responding to commands " +
								"(automatic plugin reload was attempted and did not help). " +
								"Close and reopen the " + PLUGIN_NAME + " plugin in Figma Desktop (" + PLUGIN_MENU_PATH + ")."
						);
						(probeErr as any).connectionError = this.buildConnectionError(probeErr);
						throw probeErr;
					}
					const fileName: string | null = fileInfo.result?.fileName || null;

					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										status: "connected",
										transport: "websocket",
										probeVerified: true,
										selfHealed: selfHealed || undefined,
										fileName,
										timestamp: Date.now(),
										message: selfHealed
											? `Plugin was unresponsive; automatically reloaded it and verified the connection. Connected to: "${fileName || "(unnamed file)"}"`
											: `Connection verified via live roundtrip. Connected to: "${fileName || "(unnamed file)"}"`,
									},
								),
							},
						],
					};
				} catch (error) {
					logger.error({ error }, "Failed to reconnect");
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										error:
											error instanceof Error ? error.message : String(error),
										message: "Failed to reconnect to Figma Desktop",
										hint: "Open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma",
										connectionError: this.buildConnectionError(error),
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
		// REAL-TIME AWARENESS TOOLS (WebSocket-only)
		// ============================================================================

		// Tool: Get current user selection in Figma
		server.registerTool(
			"figma_get_selection",
			{
				description: "Get the currently selected nodes in Figma. Returns node IDs, names, types, and dimensions. WebSocket-only — requires the " + PLUGIN_NAME + " plugin. Use this to understand what the user is pointing at instead of asking them to describe it.",
				inputSchema: z.object({
					verbose: z
						.boolean()
						.optional()
						.default(false)
						.describe("If true, fetches additional details (fills, strokes, styles) for each selected node via figma_execute"),
					fileKey: fileKeyArg,
				}),
			},
			async ({ verbose, fileKey }) => {
				try {
					if (!this.wsServer?.isClientConnected()) {
						return {
							content: [{
								type: "text",
								text: JSON.stringify({
									error: "WebSocket not connected. Open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma.",
									selection: null,
								}),
							}],
							isError: true,
						};
					}

					if (fileKey && !this.wsServer.getConnectedFiles().some((f) => f.fileKey === fileKey)) {
						return {
							content: [{
								type: "text",
								text: JSON.stringify({
									error: this.wsServer.targetNotConnectedMessage(fileKey),
									selection: null,
								}),
							}],
							isError: true,
						};
					}
					// One file for the whole call, so a file switch can't mix two files.
					const target = fileKey || this.wsServer.getActiveFileKey() || undefined;
					const selection = this.wsServer.getCurrentSelection(target) ?? null;

					if (!selection || selection.count === 0) {
						return {
							content: [{
								type: "text",
								text: JSON.stringify({
									selection: [],
									count: 0,
									page: selection?.page ?? "unknown",
									message: "Nothing is selected in Figma. Select one or more elements to use this tool.",
								}),
							}],
						};
					}

					let result: Record<string, any> = {
						selection: selection.nodes,
						count: selection.count,
						page: selection.page,
						timestamp: selection.timestamp,
					};

					// If verbose, fetch additional details for selected nodes
					if (verbose && selection.nodes.length > 0 && selection.nodes.length <= 10) {
						try {
							const connector = await this.getDesktopConnector(target);
							const nodeIds = selection.nodes.map((n: any) => String(n.id));
							const details = await connector.executeCodeViaUI(
								buildSelectionDetailsScript(nodeIds),
								NODE_LOOKUP_TIMEOUT_MS,
							);
							Object.assign(result, selectionDetailsFields(details));
						} catch (err) {
							result.detailsError = "Could not fetch detailed properties";
						}
					}

					return {
						content: [{
							type: "text",
							text: JSON.stringify(result),
						}],
					};
				} catch (error) {
					return {
						content: [{
							type: "text",
							text: JSON.stringify({
								error: error instanceof Error ? error.message : String(error),
								message: "Failed to get selection",
							}),
						}],
						isError: true,
					};
				}
			},
		);

		// Tool: Get recent design changes
		server.registerTool(
			"figma_get_design_changes",
			{
				description: "Get recent document changes detected in Figma. Returns buffered change events including which nodes changed, whether styles were modified, and change counts. WebSocket-only — events are captured via the " + PLUGIN_NAME + " plugin. Use this to understand what changed since you last checked.",
				inputSchema: z.object({
					since: z
						.number()
						.optional()
						.describe("Only return changes after this Unix timestamp (ms). Useful for incremental polling."),
					count: z
						.number()
						.optional()
						.describe("Maximum number of change events to return (chronological order, oldest to newest; returns the last N events)"),
					clear: z
						.boolean()
						.optional()
						.default(false)
						.describe("Clear the change buffer after reading. Set to true for polling workflows."),
				}),
			},
			async ({ since, count, clear }) => {
				try {
					if (!this.wsServer?.isClientConnected()) {
						return {
							content: [{
								type: "text",
								text: JSON.stringify({
									error: "WebSocket not connected. Open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma.",
									changes: [],
								}),
							}],
							isError: true,
						};
					}

					const changes = this.wsServer.getDocumentChanges({ since, count });

					// Compute summary
					let totalNodeChanges = 0;
					let totalStyleChanges = 0;
					const allChangedNodeIds = new Set<string>();
					for (const change of changes) {
						if (change.hasNodeChanges) totalNodeChanges++;
						if (change.hasStyleChanges) totalStyleChanges++;
						for (const id of change.changedNodeIds) {
							allChangedNodeIds.add(id);
						}
					}

					if (clear) {
						this.wsServer.clearDocumentChanges();
					}

					return {
						content: [{
							type: "text",
							text: JSON.stringify({
								changes,
								summary: {
									eventCount: changes.length,
									nodeChangeEvents: totalNodeChanges,
									styleChangeEvents: totalStyleChanges,
									uniqueNodesChanged: allChangedNodeIds.size,
									oldestTimestamp: changes[0]?.timestamp,
									newestTimestamp: changes[changes.length - 1]?.timestamp,
								},
								bufferCleared: clear,
							}),
						}],
					};
				} catch (error) {
					return {
						content: [{
							type: "text",
							text: JSON.stringify({
								error: error instanceof Error ? error.message : String(error),
								message: "Failed to get design changes",
							}),
						}],
						isError: true,
					};
				}
			},
		);

		// Tool: List all open files connected via WebSocket
		server.registerTool(
			"figma_list_open_files",
			{
				description: "List all Figma files currently connected via the " + PLUGIN_NAME + " plugin. Shows which files have the plugin open, each file's editorType (figma = Design, figjam, slides, dev = Dev Mode) and which one is the active target for tool calls. Variable tools need a Design or Slides file. In Dev Mode, write tools are refused, except figma_set_annotations, the comment tools, a dry-run figma_import_tokens and figma_execute. Use figma_navigate to switch between files. WebSocket multi-client mode — each file with the " + PLUGIN_NAME + " plugin maintains its own connection.",
				inputSchema: z.object({}),
			},
			async () => {
				try {
					if (!this.wsServer?.isClientConnected()) {
						return {
							content: [{
								type: "text",
								text: JSON.stringify({
									error: "No files connected. Open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma to connect files.",
									files: [],
								}),
							}],
							isError: true,
						};
					}

					const connectedFiles = this.wsServer.getConnectedFiles();
					const activeFileKey = this.wsServer.getActiveFileKey();
					const targetLocked = this.wsServer.isTargetLocked();
					const heldPin = this.wsServer.getHeldPin();

					return {
						content: [{
							type: "text",
							text: JSON.stringify({
								transport: "websocket",
								activeFileKey,
								targetLocked,
								...(heldPin
									? {
											pinnedFileNotConnected: heldPin,
											warning: heldPinStatusWarning(heldPin),
										}
									: {}),
								files: connectedFiles.map(openFileEntry),
								totalFiles: connectedFiles.length,
								message: connectedFiles.length === 1
									? `Connected to 1 file: "${connectedFiles[0].fileName}"`
									: `Connected to ${connectedFiles.length} files. Active: "${connectedFiles.find(f => f.isActive)?.fileName || 'none'}"`,
								ai_instruction: `Use figma_navigate with a file URL to switch the active file. All tools target the active file by default. ${targetLocked ? "The active target is currently PINNED (locked) — it won't move on reconnects or user interaction until you switch files. " : "To work in one file while the user works in another, call figma_navigate with lock: true to pin the target so it can't silently switch. "}`,
							}),
						}],
					};
				} catch (error) {
					return {
						content: [{
							type: "text",
							text: JSON.stringify({
								error: error instanceof Error ? error.message : String(error),
								message: "Failed to list open files",
							}),
						}],
						isError: true,
					};
				}
			},
		);

		// ============================================================================
		// DESIGN SYSTEM TOOLS (Token-Efficient Tool Family)
		// ============================================================================
		// These tools provide progressive disclosure of design system data
		// to minimize context window usage. Start with summary, then search,
		// then get details for specific components.

		// Helper function to ensure design system cache is loaded (auto-loads if needed).
		// The build itself, shared by the four manifest tools, is ensureManifest
		// (core/manifest-build.ts); this also joins its fetch errors into one
		// warning, for the replies that succeed despite a load they don't need.
		// With a fileKey it builds that file's manifest, without one (or with an
		// empty one) the active file's.
		const ensureDesignSystemCache = async (
			opts: { forceRefresh?: boolean; fileKey?: string } = {},
		): Promise<ManifestBuildResult & { warning?: string }> => {
			const { forceRefresh, fileKey } = opts;
			// A named file must be connected. Checked before the cache is read, so
			// a manifest cached for a file that has since closed isn't served.
			// Each tool's catch returns the refusal as an error.
			if (fileKey) {
				if (!this.wsServer) {
					throw new Error("WebSocket not connected. Open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma.");
				}
				if (!this.wsServer.getConnectedFiles().some((f) => f.fileKey === fileKey)) {
					throw new Error(this.wsServer.targetNotConnectedMessage(fileKey));
				}
			}
			const result = await ensureManifest(
				{
					manifestCache: this.manifestCache,
					getConnector: (key) => this.getDesktopConnector(key),
					getFileUrl: (key) => this.getCurrentFileUrl(key),
				},
				{ forceRefresh, fileKey: fileKey || undefined },
			);
			const { componentsError, variablesError } = result;
			return {
				...result,
				warning:
					[
						componentsError
							? `Components fetch failed (${componentsError}) — results may be incomplete and were NOT cached; retry after checking the ${PLUGIN_NAME} plugin.`
							: null,
						variablesError
							? `Variables fetch failed (${variablesError}) — tokens are missing and the result was NOT cached; retry after checking the ${PLUGIN_NAME} plugin.`
							: null,
					]
						.filter(Boolean)
						.join(" ") || undefined,
			};
		};
		// A manifest tool whose answer needs a load that failed answers with an
		// error, not empty data, so a failed load never reads as an empty file
		// (#52 item 4). Each tool decides from componentsError and
		// variablesError, never from the joined warning; a load it doesn't need
		// stays a warning. The error names the file (manifestLoadError), so each
		// hint ends by sending the person to "that file".
		const runPluginInThatFile = `Make sure the ${PLUGIN_NAME_WITH_OLD} plugin is running in that file, then retry.`;
		const manifestLoadFailure = (body: Record<string, unknown>) => ({
			content: [{ type: "text" as const, text: JSON.stringify(body) }],
			isError: true,
		});

		// ============================================================================
		// READ-SIDE LIBRARY / DESIGN-SYSTEM TOOLS
		// (Previously interleaved with write tools in local.ts; restored after the
		// Phase-2 write-tools dedupe excised them along with the surrounding writes.)
		// ============================================================================

		server.registerTool(
			"figma_get_design_system_summary",
			{
				description: "Get a compact overview of the design system. Returns categories, component counts, and token collection names WITHOUT full details. Use this first to understand what's available, then use figma_search_components to find specific components. This tool is optimized for minimal token usage.",
				inputSchema: z.object({
					forceRefresh: z
						.boolean()
						.optional()
						.default(false)
						.describe(
							"Force refresh the cached data (use sparingly - extraction can take minutes for large files)",
						),
					fileKey: fileKeyArg,
				}),
			},
			async ({ forceRefresh, fileKey: targetFileKey }) => {
				try {
					const { cacheEntry, fileKey, wasLoaded, componentsError, variablesError } =
						await ensureDesignSystemCache({ forceRefresh, fileKey: targetFileKey });
					const categories = getCategories(cacheEntry.manifest);
					const tokenSummary = getTokenSummary(cacheEntry.manifest);

					if (!wasLoaded) {
						return {
							content: [
								{
									type: "text",
									text: JSON.stringify(
										{
											success: true,
											cached: true,
											cacheAge: Math.round(
												(Date.now() - cacheEntry.timestamp) / 1000,
											),
											fileKey,
											categories: categories.slice(0, 15),
											tokens: tokenSummary,
											totals: {
												components: cacheEntry.manifest.summary.totalComponents,
												componentSets:
													cacheEntry.manifest.summary.totalComponentSets,
												tokens: cacheEntry.manifest.summary.totalTokens,
											},
											hint: "Use figma_search_components to find specific components by name or category.",
										},
									),
								},
							],
						};
					}

					// Each failed load nulls the fields it fills, checked apart, so a
					// null is unknown, not 0, and both sets are null when both
					// failed. A failed scan makes the summary an error, whose error
					// names every failed load; a failed variable read alone keeps it
					// a success, with its warning.
					const { manifest } = cacheEntry;
					const loadError = componentsError
						? [
							manifestLoadError("components", fileKey, componentsError),
							...(variablesError ? [manifestLoadError("variables", fileKey, variablesError)] : []),
						].join(" ")
						: undefined;
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										success: !componentsError,
										cached: false,
										fileKey,
										error: loadError,
										categories: componentsError ? null : categories.slice(0, 15),
										tokens: variablesError ? null : tokenSummary,
										totals: {
											components: componentsError ? null : manifest.summary.totalComponents,
											componentSets: componentsError ? null : manifest.summary.totalComponentSets,
											tokens: variablesError ? null : manifest.summary.totalTokens,
										},
										warnings:
											variablesError && !componentsError
												? [
													`Variables fetch failed (${variablesError}) — tokens are missing and the result was NOT cached. Check the ${PLUGIN_NAME} plugin and retry.`,
												]
												: undefined,
										hint: componentsError
											? `This is not a "no components" answer: a null count is unknown, not 0, because what it counts couldn't be loaded. ${runPluginInThatFile}`
											: "Use figma_search_components to find specific components by name or category.",
									},
								),
							},
						],
						...(componentsError ? { isError: true } : {}),
					};
				} catch (error) {
					logger.error({ error }, "Failed to get design system summary");
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										error:
											error instanceof Error ? error.message : String(error),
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

		// Tool 2: Search Components (~3000 tokens response max, paginated)
		server.registerTool(
			"figma_search_components",
			{
				description: `Search for components by name, category, or description. Returns paginated results with component keys for instantiation. Automatically loads the design system cache if needed.

**NEW: Cross-file library search!** Pass a libraryFileKey or libraryFileUrl to search for components in a published shared library (different file). This uses the REST API and requires FIGMA_ACCESS_TOKEN.

Without libraryFileKey or libraryFileUrl, searches the file fileKey names, or the active file, through the ${PLUGIN_NAME} plugin (local components via the Plugin API). fileKey names a file open in Figma with the ${PLUGIN_NAME} plugin running; libraryFileKey (or libraryFileUrl) names a published library read over the REST API, and takes precedence: with either, fileKey isn't used.`,
				inputSchema: z.object({
					query: z
						.string()
						.optional()
						.default("")
						.describe("Search query to match component names or descriptions"),
					category: z
						.string()
						.optional()
						.describe("Filter by category (e.g., 'Button', 'Input', 'Card')"),
					libraryFileKey: z
						.string()
						.optional()
						.describe(
							"File key of a published library to search in (for cross-file library access). Overrides local search.",
						),
					libraryFileUrl: z
						.string()
						.optional()
						.describe(
							"URL of a published library file to search in (e.g., https://www.figma.com/design/abc123/...). Alternative to libraryFileKey.",
						),
					limit: z
						.number()
						.optional()
						.default(10)
						.describe("Maximum results to return (default: 10, max: 25)"),
					offset: z
						.number()
						.optional()
						.default(0)
						.describe("Offset for pagination"),
					fileKey: fileKeyArg,
				}),
			},
			async ({ query, category, libraryFileKey, libraryFileUrl, limit, offset, fileKey }) => {
				try {
					// Determine if this is a library search or local search
					let resolvedLibraryKey = libraryFileKey;
					if (!resolvedLibraryKey && libraryFileUrl) {
						resolvedLibraryKey = extractFileKey(libraryFileUrl) ?? undefined;
						// A libraryFileUrl that doesn't name a file is refused before
						// any search, as figma_get_library_components refuses it:
						// searching the connected file instead would answer with
						// another file's components.
						if (!resolvedLibraryKey) {
							return libraryUrlNotAFileReply();
						}
					}

					// LIBRARY SEARCH PATH: Use REST API for cross-file access
					if (resolvedLibraryKey) {
						const api = await this.getFigmaAPI();
						const [componentsResponse, componentSetsResponse] =
							await Promise.all([
								api.getComponents(resolvedLibraryKey).catch((err: Error) => {
									logger.warn(
										{ error: err },
										"Failed to fetch components from library",
									);
									return { meta: { components: [] } };
								}),
								api
									.getComponentSets(resolvedLibraryKey)
									.catch((err: Error) => {
										logger.warn(
											{ error: err },
											"Failed to fetch component sets from library",
										);
										return { meta: { component_sets: [] } };
									}),
							]);

						const rawComponents =
							componentsResponse?.meta?.components || [];
						const rawComponentSets =
							componentSetsResponse?.meta?.component_sets || [];

						// Build combined results — component sets + standalone components
						const componentSetNodeIds = new Set(
							rawComponentSets.map((cs: any) => cs.node_id),
						);

						let results: any[] = [];

						// Add component sets with their variant info
						// NOTE: REST API returns containingComponentSet as an object { name, nodeId }
						// not a boolean. Match via containingComponentSet.nodeId or component_set_id.
						for (const cs of rawComponentSets) {
							const variants = rawComponents.filter((c: any) => {
								const ccs = c.containing_frame?.containingComponentSet;
								// Match via containingComponentSet object (preferred)
								if (ccs && typeof ccs === "object" && ccs.nodeId === cs.node_id) return true;
								// Fallback: match via containing_frame.nodeId (some API versions)
								if (ccs && c.containing_frame?.nodeId === cs.node_id) return true;
								// Fallback: match via component_set_id field
								if (c.component_set_id === cs.node_id) return true;
								return false;
							});
							results.push({
								name: cs.name,
								key: cs.key,
								nodeId: cs.node_id,
								description: cs.description || undefined,
								type: "COMPONENT_SET",
								variantCount: variants.length,
								variants: variants.slice(0, 5).map((v: any) => ({
									name: v.name,
									key: v.key,
								})),
								source: "library",
							});
						}

						// Add standalone components (not part of a set)
						for (const c of rawComponents) {
							const ccs = c.containing_frame?.containingComponentSet;
							const isVariant = ccs || c.component_set_id;
							if (!isVariant) {
								results.push({
									name: c.name,
									key: c.key,
									nodeId: c.node_id,
									description: c.description || undefined,
									type: "COMPONENT",
									source: "library",
								});
							}
						}

						// Apply search filter
						if (query) {
							const queryLower = query.toLowerCase();
							results = results.filter(
								(item) =>
									item.name.toLowerCase().includes(queryLower) ||
									item.description?.toLowerCase().includes(queryLower),
							);
						}

						if (category) {
							const catLower = category.toLowerCase();
							results = results.filter(
								(item) =>
									item.name.toLowerCase().includes(catLower) ||
									item.description?.toLowerCase().includes(catLower),
							);
						}

						// Sort and paginate
						results.sort((a: any, b: any) => a.name.localeCompare(b.name));
						const effectiveLimit = Math.min(limit || 10, 25);
						const effectiveOffset = offset || 0;
						const total = results.length;
						const paginatedResults = results
							.slice(effectiveOffset, effectiveOffset + effectiveLimit)
							// Search hits only need a teaser — some design systems carry
							// multi-KB doc blocks per component, which multiplies across
							// a result page. figma_get_component_details returns full text.
							.map((item: any) =>
								item.description && item.description.length > 200
									? {
										...item,
										description: `${item.description.slice(0, 200)}…`,
										descriptionTruncated: true,
									}
									: item,
							);

						return {
							content: [
								{
									type: "text",
									text: JSON.stringify({
										success: true,
										source: "library",
										libraryFileKey: resolvedLibraryKey,
										query: query || "(all)",
										category: category || "(all)",
										results: paginatedResults,
										pagination: {
											offset: effectiveOffset,
											limit: effectiveLimit,
											total,
											hasMore: effectiveOffset + effectiveLimit < total,
										},
										hint: "Use figma_instantiate_component with the componentKey to place library components in your current file.",
									}),
								},
							],
						};
					}

					// LOCAL SEARCH PATH: Use cached design system manifest (existing behavior)
					// Auto-load design system cache if needed; a fileKey that isn't connected is refused.
					// Only this path uses fileKey: a library search reads the library.
					const {
						cacheEntry,
						fileKey: builtFileKey,
						componentsError,
						warning: cacheWarning,
					} = await ensureDesignSystemCache({ fileKey });

					// A failed scan leaves nothing to search, and an empty result
					// would read as "no such component": say the search didn't run.
					if (componentsError) {
						return manifestLoadFailure({
							error: `Component search could not run: ${manifestLoadError("components", builtFileKey, componentsError)}`,
							searched: false,
							fileKey: builtFileKey,
							hint: `This is not a "no matches" answer: the search didn't run. ${runPluginInThatFile} To search a published library instead, pass libraryFileKey.`,
						});
					}

					const effectiveLimit = Math.min(limit || 10, 25);
					const results = searchComponents(cacheEntry.manifest, query || "", {
						category,
						limit: effectiveLimit,
						offset: offset || 0,
					});

					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										success: true,
										source: "local",
										query: query || "(all)",
										category: category || "(all)",
										results: results.results,
										warnings: cacheWarning ? [cacheWarning] : undefined,
										pagination: {
											offset: offset || 0,
											limit: effectiveLimit,
											total: results.total,
											hasMore: results.hasMore,
										},
										hint: results.hasMore
											? `Use offset=${(offset || 0) + effectiveLimit} to get more results.`
											: "Use figma_get_component_details with a component key for full details. To search a published library, pass libraryFileKey.",
									},
								),
							},
						],
					};
				} catch (error) {
					logger.error({ error }, "Failed to search components");
					return {
						content: [
							{
								type: "text",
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

		// Tool 3: Get Component Details (~500 tokens per component)
		server.registerTool(
			"figma_get_component_details",
			{
				description: "Get full details for a specific component including all variants, properties, and keys needed for instantiation. Use the component key or name from figma_search_components.",
				inputSchema: z.object({
					componentKey: z
						.string()
						.optional()
						.describe("The component key (preferred for exact match)"),
					componentName: z
						.string()
						.optional()
						.describe("The component name (used if key not provided)"),
					fileKey: fileKeyArg,
				}),
			},
			async ({ componentKey, componentName, fileKey }) => {
				try {
					if (!componentKey && !componentName) {
						return {
							content: [
								{
									type: "text",
									text: JSON.stringify(
										{
											error: "Either componentKey or componentName is required",
										},
									),
								},
							],
							isError: true,
						};
					}

					// Auto-load design system cache if needed
					const { cacheEntry, fileKey: builtFileKey, componentsError, warning } =
						await ensureDesignSystemCache({ fileKey });

					// After a failed scan the component wasn't looked up, so "not
					// found" would be wrong.
					if (componentsError) {
						return manifestLoadFailure({
							error: manifestLoadError("components", builtFileKey, componentsError),
							fileKey: builtFileKey,
							hint: `This is not a "not found" answer: the component wasn't looked up. ${runPluginInThatFile}`,
						});
					}

					// Search for the component
					let component: any = null;
					let isComponentSet = false;

					// Check component sets first (they have variants).
					// Maps are keyed by component key; match names via the entry's
					// own name field, not the map key.
					for (const compSet of Object.values(
						cacheEntry.manifest.componentSets,
					) as any[]) {
						if (
							(componentKey && compSet.key === componentKey) ||
							(componentName && compSet.name === componentName)
						) {
							component = compSet;
							isComponentSet = true;
							break;
						}
					}

					// Check standalone components
					if (!component) {
						for (const comp of Object.values(
							cacheEntry.manifest.components,
						) as any[]) {
							if (
								(componentKey && comp.key === componentKey) ||
								(componentName && comp.name === componentName)
							) {
								component = comp;
								break;
							}
						}
					}

					if (!component) {
						return {
							content: [
								{
									type: "text",
									text: JSON.stringify(
										{
											error: `Component not found: ${componentKey || componentName}`,
											hint: "Use figma_search_components to find available components.",
											warnings: warning ? [warning] : undefined,
										},
									),
								},
							],
							isError: true,
						};
					}

					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										success: true,
										type: isComponentSet ? "componentSet" : "component",
										component,
										instantiation: {
											key: component.key,
											example: `Use figma_instantiate_component with componentKey: "${component.key}"`,
										},
										warnings: warning ? [warning] : undefined,
									},
								),
							},
						],
					};
				} catch (error) {
					logger.error({ error }, "Failed to get component details");
					return {
						content: [
							{
								type: "text",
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

		// Tool 4: Get Token Values (~2000 tokens response max)
		server.registerTool(
			"figma_get_token_values",
			{
				description: "Get actual values for design tokens (colors, spacing, etc). Use after figma_get_design_system_summary to get specific token values for implementation.",
				inputSchema: z.object({
					type: z
						.enum(["colors", "spacing", "all"])
						.optional()
						.default("all")
						.describe("Type of tokens to retrieve"),
					filter: z
						.string()
						.optional()
						.describe(
							"Filter token names (e.g., 'primary' to get all primary colors)",
						),
					limit: z
						.number()
						.optional()
						.default(50)
						.describe("Maximum tokens to return (default: 50)"),
					fileKey: fileKeyArg,
				}),
			},
			async ({ type, filter, limit, fileKey }) => {
				try {
					// Auto-load design system cache if needed
					const { cacheEntry, fileKey: builtFileKey, variablesError, warning } =
						await ensureDesignSystemCache({ fileKey });

					// After a failed variable read there are no tokens to give, and
					// empty ones would read as a file without any.
					if (variablesError) {
						return manifestLoadFailure({
							error: manifestLoadError("variables", builtFileKey, variablesError),
							fileKey: builtFileKey,
							hint: `This is not a "no tokens" answer: the file's tokens weren't read. ${runPluginInThatFile}`,
						});
					}

					const tokens = cacheEntry.manifest.tokens;
					const effectiveLimit = Math.min(limit || 50, 100);
					const filterLower = filter?.toLowerCase();

					const result: Record<string, any> = {};

					if (type === "colors" || type === "all") {
						const colors: Record<string, any> = {};
						let count = 0;
						for (const [name, token] of Object.entries(tokens.colors) as [
							string,
							any,
						][]) {
							if (count >= effectiveLimit) break;
							if (!filterLower || name.toLowerCase().includes(filterLower)) {
								colors[name] = { value: token.value, scopes: token.scopes, ...(token.aliasOf ? { aliasOf: token.aliasOf } : {}) };
								count++;
							}
						}
						result.colors = colors;
					}

					if (type === "spacing" || type === "all") {
						const spacing: Record<string, any> = {};
						let count = 0;
						for (const [name, token] of Object.entries(tokens.spacing) as [
							string,
							any,
						][]) {
							if (count >= effectiveLimit) break;
							if (!filterLower || name.toLowerCase().includes(filterLower)) {
								spacing[name] = { value: token.value, ...(token.aliasOf ? { aliasOf: token.aliasOf } : {}) };
								count++;
							}
						}
						result.spacing = spacing;
					}

					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										success: true,
										type,
										filter: filter || "(none)",
										tokens: result,
										hint: "Use these exact token names and values when generating designs.",
										warnings: warning ? [warning] : undefined,
									},
								),
							},
						],
					};
				} catch (error) {
					logger.error({ error }, "Failed to get token values");
					return {
						content: [
							{
								type: "text",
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

		// Tool 5: Instantiate Component
		server.registerTool(
			"figma_get_library_components",
			{
				description: `Discover published components from a shared/team library file.

**USE THIS when you need to use components from a published design system library** (a different file than the one currently open). This bridges the gap between library discovery and instantiation.

**WORKFLOW:**
1. Call this tool with the library file's URL or file key
2. Browse the returned components — results include COMPONENT_SET (with variants array) and standalone COMPONENT types
3. Use figma_instantiate_component with a VARIANT key (from the variants array inside a COMPONENT_SET result, NOT the component set key itself)

**SEARCH NOTE:** The query filter matches both component names AND descriptions. If you get unexpected results (e.g., "Accordion" when searching "Button"), verify the result name matches what you need — it may have matched on a description mention.

**MULTI-FILE TIP:** If you need to find a specific component and REST API search returns too many results, you can switch to the library file via figma_navigate, use figma_execute to find the exact component and its variant key, then switch back.

**NOTE:** Requires FIGMA_ACCESS_TOKEN to be set (uses the Figma REST API to read the library file).`,
				inputSchema: z.object({
					libraryFileUrl: z
						.string()
						.optional()
						.describe(
							"The URL of the library file (e.g., https://www.figma.com/design/abc123/My-Design-System). Either this or libraryFileKey is required.",
						),
					libraryFileKey: z
						.string()
						.optional()
						.describe(
							"The file key of the library file (e.g., 'abc123'). Either this or libraryFileUrl is required.",
						),
					query: z
						.string()
						.optional()
						.describe(
							"Search query to filter components by name (e.g., 'Button', 'Card'). Leave empty to get all components.",
						),
					limit: z
						.number()
						.optional()
						.default(25)
						.describe("Maximum results to return (default: 25, max: 100)"),
					offset: z
						.number()
						.optional()
						.default(0)
						.describe("Offset for pagination"),
					includeVariants: z
						.boolean()
						.optional()
						.default(false)
						.describe(
							"Include individual variant components (default: false, only returns component sets)",
						),
				}),
			},
			async ({
				libraryFileUrl,
				libraryFileKey,
				query,
				limit,
				offset,
				includeVariants,
			}) => {
				try {
					// Resolve file key from URL or direct key
					let fileKey = libraryFileKey;
					if (!fileKey && libraryFileUrl) {
						fileKey = extractFileKey(libraryFileUrl) ?? undefined;
						if (!fileKey) {
							return libraryUrlNotAFileReply();
						}
					}

					if (!fileKey) {
						return {
							content: [
								{
									type: "text",
									text: JSON.stringify({
										error:
											"Either libraryFileUrl or libraryFileKey is required.",
										hint: "Provide the URL of your design system file, e.g., https://www.figma.com/design/abc123/My-Design-System",
									}),
								},
							],
							isError: true,
						};
					}

					// Use REST API to get published components from the library file
					const api = await this.getFigmaAPI();

					// Fetch both components and component sets in parallel
					// Surface errors instead of swallowing them — token/scope issues need to be visible
					const apiErrors: string[] = [];
					const [componentsResponse, componentSetsResponse] =
						await Promise.all([
							api.getComponents(fileKey).catch((err: Error) => {
								const msg = err.message || String(err);
								logger.warn(
									{ error: err },
									"Failed to fetch components from library",
								);
								apiErrors.push(`Components API: ${msg}`);
								return { meta: { components: [] } };
							}),
							api.getComponentSets(fileKey).catch((err: Error) => {
								const msg = err.message || String(err);
								logger.warn(
									{ error: err },
									"Failed to fetch component sets from library",
								);
								apiErrors.push(`Component Sets API: ${msg}`);
								return { meta: { component_sets: [] } };
							}),
						]);

					const rawComponents =
						componentsResponse?.meta?.components || [];
					const rawComponentSets =
						componentSetsResponse?.meta?.component_sets || [];

					// Helper: check if a component belongs to a given component set
					// REST API returns containingComponentSet as an object { name, nodeId }
					const isVariantOf = (c: any, csNodeId: string): boolean => {
						const ccs = c.containing_frame?.containingComponentSet;
						if (ccs && typeof ccs === "object" && ccs.nodeId === csNodeId) return true;
						if (ccs && c.containing_frame?.nodeId === csNodeId) return true;
						if (c.component_set_id === csNodeId) return true;
						return false;
					};
					const isVariant = (c: any): boolean => {
						return !!(c.containing_frame?.containingComponentSet || c.component_set_id);
					};
					const getParentSetName = (c: any): string | undefined => {
						const ccs = c.containing_frame?.containingComponentSet;
						if (ccs && typeof ccs === "object" && ccs.name) return ccs.name;
						return c.containing_frame?.name || c.component_set_name || undefined;
					};

					// Process component sets (groups of variants)
					const componentSets = rawComponentSets.map((cs: any) => {
						const variants = rawComponents.filter((c: any) => isVariantOf(c, cs.node_id));

						return {
							name: cs.name,
							key: cs.key,
							nodeId: cs.node_id,
							description: cs.description || undefined,
							type: "COMPONENT_SET" as const,
							variantCount: variants.length,
							variants: variants.map((v: any) => ({
								name: v.name,
								key: v.key,
								nodeId: v.node_id,
							})),
						};
					});

					// Process standalone components (not part of a set)
					const standaloneComponents = rawComponents
						.filter((c: any) => !isVariant(c))
						.map((c: any) => ({
							name: c.name,
							key: c.key,
							nodeId: c.node_id,
							description: c.description || undefined,
							type: "COMPONENT" as const,
						}));

					// Combine results
					let allResults: any[] = [
						...componentSets,
						...standaloneComponents,
					];

					// Include individual variants if requested
					if (includeVariants) {
						const variantComponents = rawComponents
							.filter((c: any) => isVariant(c))
							.map((c: any) => ({
								name: c.name,
								key: c.key,
								nodeId: c.node_id,
								description: c.description || undefined,
								type: "VARIANT" as const,
								parentSetName: getParentSetName(c),
							}));
						allResults = [...allResults, ...variantComponents];
					}

					// Apply search filter
					if (query) {
						const queryLower = query.toLowerCase();
						allResults = allResults.filter(
							(item) =>
								item.name
									.toLowerCase()
									.includes(queryLower) ||
								item.description
									?.toLowerCase()
									.includes(queryLower),
						);
					}

					// Sort by name for consistent results
					allResults.sort((a, b) => a.name.localeCompare(b.name));

					// Apply pagination
					const effectiveLimit = Math.min(limit || 25, 100);
					const effectiveOffset = offset || 0;
					const total = allResults.length;
					const paginatedResults = allResults.slice(
						effectiveOffset,
						effectiveOffset + effectiveLimit,
					);
					const hasMore =
						effectiveOffset + effectiveLimit < total;

					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									success: apiErrors.length === 0,
									libraryFileKey: fileKey,
									query: query || "(all)",
									...(apiErrors.length > 0 && {
										apiErrors,
										hint: "REST API errors occurred. Check that FIGMA_ACCESS_TOKEN is valid and has file_content:read scope. If the token is correct, the library components may not be published to a team library.",
									}),
									summary: {
										totalComponentSets:
											componentSets.length,
										totalStandaloneComponents:
											standaloneComponents.length,
										totalComponents: rawComponents.length,
									},
									results: paginatedResults,
									pagination: {
										offset: effectiveOffset,
										limit: effectiveLimit,
										total,
										hasMore,
									},
									usage: {
										instantiate: `To use a component: call figma_instantiate_component with a VARIANT key (not the component set key). For COMPONENT_SET results, pick a variant from the "variants" array.`,
										example: (() => {
											const first = paginatedResults[0];
											if (!first) return undefined;
											if (first.type === "COMPONENT_SET" && first.variants?.length > 0) {
												return `figma_instantiate_component({ componentKey: "${first.variants[0].key}" }) — using first variant of "${first.name}"`;
											}
											return `figma_instantiate_component({ componentKey: "${first.key}" })`;
										})(),
										note: "IMPORTANT: Use variant keys (type COMPONENT), not component set keys (type COMPONENT_SET). Component set keys will fail. Also pre-load any custom fonts the component uses via figma_execute before instantiating.",
									},
								}),
							},
						],
					};
				} catch (error) {
					const errorMessage =
						error instanceof Error ? error.message : String(error);
					logger.error(
						{ error },
						"Failed to get library components",
					);

					// Provide helpful guidance based on error type
					let hint =
						"Make sure FIGMA_ACCESS_TOKEN is set and the library file key is correct.";
					if (errorMessage.includes("FIGMA_ACCESS_TOKEN")) {
						hint =
							"Set FIGMA_ACCESS_TOKEN environment variable with your Figma personal access token. Get one at: https://www.figma.com/developers/api#access-tokens";
					} else if (
						errorMessage.includes("403") ||
						errorMessage.includes("Forbidden")
					) {
						hint =
							"Access denied. Make sure your Figma token has access to this file and the file's library is published.";
					} else if (
						errorMessage.includes("404") ||
						errorMessage.includes("Not found")
					) {
						hint =
							"File not found. Check the file URL/key and make sure the file exists and you have access to it.";
					} else if (
						errorMessage.includes("429") ||
						errorMessage.includes("Rate")
					) {
						hint =
							"Rate limited by Figma API. Wait a moment and try again, or reduce the number of requests.";
					}

					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									error: errorMessage,
									hint,
								}),
							},
						],
						isError: true,
					};
				}
			},
		);

		// ============================================================================
		// NEW: Component Property Management Tools
		// ============================================================================

		// Tool: Set Node Description
		// Register all write/manipulation tools (figma_execute, variable CRUD, node mutations,
		// design-token setup, accessibility audits, etc.), sourced from src/core/write-tools.ts.
		registerWriteTools(server, (fileKey) => this.getDesktopConnector(fileKey), {
			onVariableWrite: () => this.invalidateVariablesCache(),
		});

		// Register token sync tools — figma_export_tokens and figma_import_tokens.
		// Replace Style Dictionary and Tokens Studio's export pipeline for the
		// popular styling methods (DTCG canonical — legacy + 2025.10 dialects —
		// plus CSS/Tailwind/SCSS/TS/JSON/Style Dictionary/Tokens Studio, all
		// derived from a single internal token model). Each call works on one
		// file: fileKey, else tokens.config.json's figmaFile, else the active one.
		registerTokensTools(server, (fileKey) => this.getDesktopConnector(fileKey), {
			onVariableWrite: () => this.invalidateVariablesCache(),
		});

		// Register Figma API tools (Tools 8-11)
		registerFigmaAPITools(
			server,
			() => this.getFigmaAPI(),
			() => this.getCurrentFileUrl(),
			this.variablesCache, // Pass cache for efficient variable queries
			undefined, // options (use default)
			(fileKey) => this.getDesktopConnector(fileKey), // Transport-aware connector factory
		);

		// Register Design-Code Parity & Documentation tools
		registerDesignCodeTools(
			server,
			() => this.getFigmaAPI(),
			() => this.getCurrentFileUrl(),
			this.variablesCache,
			undefined, // options
			(fileKey) => this.getDesktopConnector(fileKey), // Desktop Bridge for description fallback
		);

		// Register Comment tools
		registerCommentTools(
			server,
			() => this.getFigmaAPI(),
			() => this.getCurrentFileUrl(),
		);

		// Register Version History tools
		registerVersionTools(
			server,
			() => this.getFigmaAPI(),
			() => this.getCurrentFileUrl(),
			undefined, // options
			() => {
				// Selection fallback for blame/diff/changelog tools. The active
				// file is read once, so the IDs and the key come from one file.
				const fileKey = this.wsServer?.getActiveFileKey();
				if (!fileKey) return null;
				const nodeIds = this.wsServer?.getCurrentSelection(fileKey)?.nodes?.map((n) => n.id) ?? [];
				return nodeIds.length > 0 ? { fileKey, nodeIds } : null;
			},
			// v1.25.0: metadata-change buffer reader. Surfaces description/annotation
			// edits captured by the Desktop Bridge plugin while it was connected.
			// Returns [] if the WebSocket server isn't running.
			(opts) => {
				if (!this.wsServer) return [];
				return this.wsServer.getMetadataChanges(opts);
			},
		);

		// Register Design System Kit tool
		registerDesignSystemTools(
			server,
			() => this.getFigmaAPI(),
			() => this.getCurrentFileUrl(),
			this.variablesCache,
			undefined, // options (use default)
			() => this.getDesktopConnector(), // bridge-first variable resolution (works on any plan)
		);

		// Register Library Tools (key-based component inspection across shared libraries)
		registerLibraryTools(server, () => this.getFigmaAPI());

		// Register Library Variable Tools (Plugin-API based — list + import variables
		// from subscribed team libraries; works on every Figma plan, no Enterprise needed)
		registerLibraryVariableTools(server, (fileKey) => this.getDesktopConnector(fileKey), {
			onVariableWrite: () => this.invalidateVariablesCache(),
		});

		// Register code-side accessibility scanning (axe-core + JSDOM)
		registerAccessibilityTools(server);

		// Register figma_diagnose — designer-readable health check + cross-MCP disambiguator.
		// This is the first tool to point a confused user at: it self-identifies the server,
		// reports plugin/token state in plain language, and explicitly disclaims any
		// token/OAuth error that may have been emitted by a different Figma-related MCP.
		registerDiagnoseTool(server, {
			mode: "local",
			getServerVersion: () => {
				try {
					return JSON.parse(
						readFileSync(join(PACKAGE_ROOT, "package.json"), "utf-8"),
					).version;
				} catch {
					return "0.0.0";
				}
			},
			getBundledPluginVersion,
			getBundledForkPluginRevision,
			getPluginPath: () => this.getPluginPath(),
			getLastPluginClose: () => this.wsServer?.getLastClose() ?? null,
			getTransports: () => ({ httpPort: this.mcpHttpPort }),
			getPluginState: () => {
				if (!this.wsServer) return null;
				const fileInfo = this.wsServer.getConnectedFileInfo();
				const connected = this.wsServer.isClientConnected();
				return {
					connected,
					fileName: fileInfo?.fileName,
					fileKey: fileInfo?.fileKey ?? undefined,
					currentPage: fileInfo?.currentPage,
					editorType: fileInfo?.editorType,
					port: this.wsActualPort ?? undefined,
					portFallbackFrom: this.wsPreferredPort,
					pluginVersion: fileInfo?.pluginVersion,
					forkPluginRevision: fileInfo?.forkPluginRevision ?? null,
					pluginUpdateAvailable: fileInfo?.pluginUpdateAvailable,
				};
			},
			getTokenState: () => {
				const hasToken = !!process.env.FIGMA_ACCESS_TOKEN;
				return { hasToken, source: hasToken ? "env" : undefined };
			},
		});

		// Register Annotation tools (read/write design annotations via Desktop Bridge)
		registerAnnotationTools(
			server,
			(fileKey) => this.getDesktopConnector(fileKey),
		);

		// Register Deep Component tools (full Plugin API tree extraction for code generation)
		registerDeepComponentTools(
			server,
			(fileKey) => this.getDesktopConnector(fileKey),
		);

		// Register FigJam-specific tools (sticky notes, connectors, tables, etc.)
		registerFigJamTools(
			server,
			() => this.getDesktopConnector(),
		);

		// Register Figma Slides tools (slide management, transitions, content)
		registerSlidesTools(
			server,
			(fileKey) => this.getDesktopConnector(fileKey),
		);

		registerSlotTools(
			server,
			(fileKey) => this.getDesktopConnector(fileKey),
		);

		// MCP Apps - gated behind ENABLE_MCP_APPS env var
		if (process.env.ENABLE_MCP_APPS === "true") {
			registerTokenBrowserApp(server, async (fileUrl?: string) => {
				const url = fileUrl || this.getCurrentFileUrl();
				if (!url) {
					throw new Error(
						"No Figma file URL available. Either pass a fileUrl, call figma_navigate, or ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is connected.",
					);
				}

				const urlInfo = extractFigmaUrlInfo(url);
				if (!urlInfo) {
					throw new Error(`Invalid Figma URL: ${url}`);
				}

				const fileKey = urlInfo.branchId || urlInfo.fileKey;

				// Fetch file info for display (non-blocking, best-effort)
				let fileInfo: { name: string } | undefined;
				try {
					const api = await this.getFigmaAPI();
					const fileData = await api.getFile(fileKey, { depth: 0 });
					if (fileData?.name) {
						fileInfo = { name: fileData.name };
					}
				} catch {
					// Fall back to extracting name from URL
					try {
						const urlObj = new URL(url);
						const segments = urlObj.pathname.split("/").filter(Boolean);
						const branchIdx = segments.indexOf("branch");
						const nameSegment =
							branchIdx >= 0
								? segments[branchIdx + 2]
								: segments.length >= 3
									? segments[2]
									: undefined;
						if (nameSegment) {
							fileInfo = {
								name: decodeURIComponent(nameSegment).replace(/-/g, " "),
							};
						}
					} catch {
						// Leave fileInfo undefined
					}
				}

				// Check cache first (works for both Desktop Bridge and REST API data)
				const cacheEntry = this.variablesCache.get(fileKey);
				if (
					cacheEntry &&
					Date.now() - cacheEntry.timestamp < 5 * 60 * 1000 &&
					isVariablesCacheData(cacheEntry.data)
				) {
					const cached = cacheEntry.data;
					return {
						variables: cached.variables,
						collections: cached.variableCollections || [],
						fileInfo,
					};
				}

				// Priority 1: Try Desktop Bridge via transport-agnostic connector
				try {
					const startedAt = cacheGeneration(this.variablesCache, fileKey);
					const connector = await this.getDesktopConnector();
					const desktopResult =
						await connector.readVariables(fileKey);

					if (desktopResult.success && desktopResult.variables) {
						// Cache the desktop result, unless the cache was invalidated
						// while it was read
						setCacheIfCurrent(this.variablesCache, fileKey, {
							data: desktopVariablesCacheData(
								fileKey,
								desktopResult.variables,
								desktopResult.variableCollections,
							),
							timestamp: Date.now(),
						}, startedAt);

						return {
							variables: desktopResult.variables,
							collections: desktopResult.variableCollections || [],
							fileInfo,
						};
					}
				} catch (desktopErr) {
					logger.warn(
						{
							error:
								desktopErr instanceof Error
									? desktopErr.message
									: String(desktopErr),
						},
						"Desktop Bridge failed for token browser, trying REST API",
					);
				}

				// Priority 2: Fall back to REST API (requires Enterprise plan)
				const restStartedAt = cacheGeneration(this.variablesCache, fileKey);
				const api = await this.getFigmaAPI();
				const { local, localError } = await api.getAllVariables(fileKey);

				if (localError) {
					throw new Error(
						`Could not fetch variables. The ${PLUGIN_NAME} plugin is unavailable, and the REST API returned: ${localError}`,
					);
				}

				// Cache in the shared array shape, unless the cache was invalidated while it was read
				const restData = restVariablesCacheData(fileKey, local);
				setCacheIfCurrent(this.variablesCache, fileKey, {
					data: restData,
					timestamp: Date.now(),
				}, restStartedAt);

				return {
					variables: restData.variables,
					collections: restData.variableCollections,
					fileInfo,
				};
			});

			registerDesignSystemDashboardApp(
				server,
				async (fileUrl?: string) => {
					const url = fileUrl || this.getCurrentFileUrl();
					if (!url) {
						throw new Error(
							"No Figma file URL available. Either pass a fileUrl, call figma_navigate, or ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is connected.",
						);
					}

					const urlInfo = extractFigmaUrlInfo(url);
					if (!urlInfo) {
						throw new Error(`Invalid Figma URL: ${url}`);
					}

					const fileKey = urlInfo.branchId || urlInfo.fileKey;

					// Track data availability for transparent scoring
					let variablesAvailable = false;
					let variableError: string | undefined;
					let desktopBridgeAttempted = false;
					let desktopBridgeFailed = false;
					let restApiAttempted = false;
					let restApiFailed = false;

					// Fetch variables + collections
					// Fallback chain: Cache → Desktop Bridge → REST API → Actionable error
					let variables: any[] = [];
					let collections: any[] = [];

					// 1. Check cache first
					const cacheEntry = this.variablesCache.get(fileKey);
					if (
						cacheEntry &&
						Date.now() - cacheEntry.timestamp < 5 * 60 * 1000 &&
						isVariablesCacheData(cacheEntry.data)
					) {
						const cached = cacheEntry.data;
						variables = cached.variables;
						collections = cached.variableCollections || [];
						variablesAvailable = variables.length > 0;
					}

					// 2. Try Desktop Bridge via transport-agnostic connector
					if (variables.length === 0) {
						desktopBridgeAttempted = true;
						try {
							const startedAt = cacheGeneration(this.variablesCache, fileKey);
							const connector = await this.getDesktopConnector();
							const desktopResult =
								await connector.readVariables(fileKey);

							if (desktopResult.success && desktopResult.variables) {
								setCacheIfCurrent(this.variablesCache, fileKey, {
									data: desktopVariablesCacheData(
										fileKey,
										desktopResult.variables,
										desktopResult.variableCollections,
									),
									timestamp: Date.now(),
								}, startedAt);
								variables = desktopResult.variables;
								collections = desktopResult.variableCollections || [];
								variablesAvailable = true;
							} else {
								desktopBridgeFailed = true;
							}
						} catch (desktopErr) {
							desktopBridgeFailed = true;
							logger.warn(
								{
									error:
										desktopErr instanceof Error
											? desktopErr.message
											: String(desktopErr),
								},
								"Desktop Bridge failed for dashboard, trying REST API for variables",
							);
						}
					}

					// 3. Try REST API (works only with Enterprise plan)
					if (variables.length === 0) {
						restApiAttempted = true;
						try {
							const startedAt = cacheGeneration(this.variablesCache, fileKey);
							const api = await this.getFigmaAPI();
							const { local, localError } = await api.getAllVariables(fileKey);
							if (!localError && local) {
								const restData = restVariablesCacheData(fileKey, local);
								setCacheIfCurrent(this.variablesCache, fileKey, {
									data: restData,
									timestamp: Date.now(),
								}, startedAt);
								variables = restData.variables;
								collections = restData.variableCollections;
								variablesAvailable = true;
							} else {
								restApiFailed = true;
							}
						} catch (varErr) {
							restApiFailed = true;
							logger.warn(
								{
									error:
										varErr instanceof Error ? varErr.message : String(varErr),
								},
								"REST API variable fetch failed for dashboard",
							);
						}
					}

					// 4. Build actionable error message based on what was tried
					if (!variablesAvailable) {
						if (desktopBridgeFailed && restApiFailed) {
							variableError =
								"The " + PLUGIN_NAME + " plugin is not connected and REST API requires Enterprise plan. Please open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma to enable variable/token analysis.";
						} else if (desktopBridgeFailed) {
							variableError =
								"The " + PLUGIN_NAME + " plugin is not connected. Please open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma to enable variable/token analysis.";
						} else if (restApiFailed) {
							variableError =
								"REST API requires Figma Enterprise plan. Connect the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma for variable/token access.";
						} else if (!desktopBridgeAttempted && !restApiAttempted) {
							variableError =
								"No variable fetch methods available. Connect the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma.";
						}
					}

					// Fetch file metadata, components, component sets, and styles via REST API
					let fileInfo:
						| {
								name: string;
								lastModified: string;
								version?: string;
								thumbnailUrl?: string;
						  }
						| undefined;
					let components: any[] = [];
					let componentSets: any[] = [];
					let styles: any[] = [];

					try {
						const api = await this.getFigmaAPI();
						const [fileData, compResult, compSetResult, styleResult] =
							await Promise.all([
								api.getFile(fileKey, { depth: 0 }).catch(() => null),
								api
									.getComponents(fileKey)
									.catch(() => ({ meta: { components: [] } })),
								api
									.getComponentSets(fileKey)
									.catch(() => ({ meta: { component_sets: [] } })),
								api.getStyles(fileKey).catch(() => ({ meta: { styles: [] } })),
							]);
						if (fileData) {
							fileInfo = {
								name: fileData.name || "Unknown",
								lastModified: fileData.lastModified || "",
								version: fileData.version,
								thumbnailUrl: fileData.thumbnailUrl,
							};
						}
						components = compResult?.meta?.components || [];
						componentSets = compSetResult?.meta?.component_sets || [];
						styles = styleResult?.meta?.styles || [];
					} catch (apiErr) {
						logger.warn(
							{
								error:
									apiErr instanceof Error ? apiErr.message : String(apiErr),
							},
							"REST API fetch failed for dashboard",
						);
					}

					// Fallback: extract file name from URL if getFile failed
					if (!fileInfo) {
						try {
							const urlObj = new URL(url);
							const segments = urlObj.pathname.split("/").filter(Boolean);
							// /design/KEY/File-Name or /design/KEY/branch/BRANCHKEY/File-Name
							const branchIdx = segments.indexOf("branch");
							const nameSegment =
								branchIdx >= 0
									? segments[branchIdx + 2]
									: segments.length >= 3
										? segments[2]
										: undefined;
							if (nameSegment) {
								fileInfo = {
									name: decodeURIComponent(nameSegment).replace(/-/g, " "),
									lastModified: "",
								};
							}
						} catch {
							// URL parsing failed — leave fileInfo undefined
						}
					}

					return {
						variables,
						collections,
						components,
						styles,
						componentSets,
						fileInfo,
						dataAvailability: {
							variables: variablesAvailable,
							collections: variablesAvailable,
							components: components.length > 0,
							styles: styles.length > 0,
							variableError,
						},
					};
				},
				// Pass getCurrentUrl so dashboard can track which file was audited
				() => this.getCurrentFileUrl(),
			);

			logger.info("MCP Apps registered (ENABLE_MCP_APPS=true)");
		}

		const unclassified = applyToolAnnotations(server);
		attachWriteInvalidation(server, { variablesCache: this.variablesCache, manifestCache: this.manifestCache });
		// Between the two: outside the tool and its cache clearing, whose replies it
		// rewrites, and inside the guards, so a refusal passes through nothing.
		attachReplyExplanations(server);
		// Outermost, so a refused call sends nothing. figma_import_tokens is checked
		// against the file its own resolver will pick, config's figmaFile included.
		attachEditorGuards(server, {
			getFileEditorType: (fileKey) => this.wsServer?.getFileEditorType(fileKey),
			targetFileKey: (tool, input) =>
				tool === "figma_import_tokens" ? tokenToolFileKey(input) : inputFileKey(input),
		});
		if (unclassified.length > 0) logger.warn({ unclassified }, "Tools registered without annotation hints");

		logger.info(
			"All MCP tools registered successfully (including write operations)",
		);
	}

	/**
	 * A fresh, fully registered server: one per MCP_HTTP_PORT request (either
	 * era), or for a stdio connection that serveStdio re-pins to another era.
	 * Only stdio servers cap oversized results.
	 */
	private createRequestServer(transport: "stdio" | "http"): McpServer {
		const ServerClass = transport === "stdio" ? StdioMcpServer : IdentifiedMcpServer;
		const server = new ServerClass(
			{ name: "Figma Console MCP (Local)", version: SERVER_VERSION },
			{ instructions: MCP_SERVER_INSTRUCTIONS },
		);
		this.registerTools(server);
		return server;
	}

	/**
	 * Start an optional Streamable HTTP MCP server.
	 * Only starts if MCP_HTTP_PORT env var is set. This provides an HTTP-based
	 * transport alongside the default stdio transport, useful for HTTP-native
	 * clients (Cursor, web UIs, etc.).
	 */
	private async startHttpServer(): Promise<void> {
		const portStr = process.env.MCP_HTTP_PORT;
		if (!portStr) return;

		const port = parseInt(portStr, 10);
		if (isNaN(port) || port < 1 || port > 65535) {
			logger.warn({ portStr }, "Invalid MCP_HTTP_PORT, skipping HTTP server");
			return;
		}

		// Both protocol eras are served at /mcp, each by a fresh server per request
		// (IdentifiedMcpServer: every handler gets `_mcp` tagging and
		// `[figma-console-mcp]` error prefixing, and results are never capped):
		//  - 2026-07-28 requests (per-request `_meta`, no initialize) go to the SDK's
		//    createMcpHandler. `legacy: "reject"` keeps its own stateless fallback
		//    from ever answering 2025-era traffic, which is routed below instead.
		//  - 2025-era requests keep this endpoint's stateless Streamable HTTP
		//    contract: no session id, one transport per request.
		const reportModernError = (error: Error) =>
			logger.warn({ err: error.message }, "HTTP MCP (2026-07-28) request error");
		this.modernHttpHandler = createMcpHandler(() => this.createRequestServer("http"), {
			legacy: "reject",
			onerror: reportModernError,
			maxRequestBodySize: MAX_HTTP_BODY_BYTES,
		});
		const serveModern = toNodeHandler(this.modernHttpHandler, {
			onerror: reportModernError,
			maxRequestBodySize: MAX_HTTP_BODY_BYTES,
		});

		this.httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
			// Before any routing — and so before the era split, for both eras:
			// DNS-rebinding and cross-site requests get a 403.
			if (!guardLocalHttpRequest(req, res, port)) return;
			const url = new URL(req.url ?? "/", `http://localhost:${port}`);

			if (url.pathname === "/mcp") {
				try {
					// Only a POST carries a JSON-RPC body to classify. GET/DELETE are
					// 2025-era verbs; the stateless transport answers them.
					let body: unknown;
					if (req.method === "POST") {
						try {
							body = await readJsonBody(req);
						} catch (err) {
							const e = err as Error & { status?: number; code?: number };
							if (!res.headersSent) {
								// Connection: close — an oversized body may still be arriving.
								res.writeHead(e.status ?? 400, { "Content-Type": "application/json", Connection: "close" });
								res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: e.code ?? -32000, message: e.message }, id: null }));
							}
							return;
						}
						// The SDK's own era predicate, so routing can't disagree with createMcpHandler.
						if (!(await isLegacyRequest(await toWebRequest(req, body), body))) {
							await serveModern(req, res, body);
							return;
						}
					}

					// 2025 era. The SDK enforces one-request-per-transport in stateless
					// mode, so each request gets a fresh transport + server.
					const transport = new NodeStreamableHTTPServerTransport({
						sessionIdGenerator: undefined,
					});
					const reqServer = this.createRequestServer("http");
					await reqServer.connect(transport);
					res.once("close", () => {
						reqServer.close().catch(() => {});
					});
					await transport.handleRequest(req, res, body);
				} catch (error) {
					logger.error({ error }, "Error handling HTTP MCP request");
					if (!res.headersSent) {
						res.writeHead(500, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ error: "Internal server error" }));
					}
				}
				return;
			}

			if (url.pathname === "/" && req.method === "GET") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({
					status: "ok",
					mode: "local",
					mcpEndpoint: "/mcp",
					wsPort: this.wsActualPort,
					mcpHttpPort: port,
				}));
				return;
			}

			res.writeHead(404);
			res.end("Not Found");
		});

		await new Promise<void>((resolve, reject) => {
			this.httpServer!.once("error", reject);
			this.httpServer!.listen(port, "127.0.0.1", () => {
				this.httpServer!.removeListener("error", reject);
				this.mcpHttpPort = port;
				logger.info({ port }, `Streamable HTTP MCP listening on http://localhost:${port}/mcp`);
				resolve();
			});
		});
	}

	/** True once the Streamable HTTP listener is up (MCP_HTTP_PORT set and listen succeeded). */
	public isHttpServing(): boolean {
		return this.mcpHttpPort !== null;
	}

	/**
	 * Start the MCP server
	 */
	async start(): Promise<void> {
		try {
			logger.info(
				{
					version: SERVER_VERSION,
					bundledPluginVersion: getBundledPluginVersion(),
					config: this.config,
				},
				`Starting Figma Console MCP v${SERVER_VERSION} (Local Mode)`,
			);

			// Copy plugin files to the plugin's own import directory
			// so users have a permanent import path that survives npx cache changes.
			try {
				const thisFile = fileURLToPath(import.meta.url);
				const packageRoot = dirname(dirname(thisFile));
				const sourcePluginDir = resolve(packageRoot, "figma-desktop-bridge");
				if (existsSync(sourcePluginDir)) {
					this.stablePluginPath = setupStablePluginDir(sourcePluginDir);
				}
			} catch {
				// Non-critical — stable dir is a convenience feature
			}

			// A person at a terminal gets a friendly start screen on stderr (stdout
			// carries JSON-RPC); an AI app that started the server sees nothing new.
			this.startScreen?.stop();
			this.startScreen = null;
			if (isTerminal()) {
				this.startScreen = new StartScreen({
					write: (t) => process.stderr.write(t),
					style: terminalStyle(streamHasColors(process.stderr)),
					platform: process.platform,
					manifestPath: this.getPluginPath() ?? join(pluginImportDir(), "manifest.json"),
					state: startState(readRelayRecord(), getBundledPluginVersion(), getBundledForkPluginRevision()),
				});
			}

			// Start WebSocket bridge server with port range fallback.
			// If the preferred port is taken (e.g., Claude Desktop Chat tab already bound it),
			// try subsequent ports in the range (9223-9232) so multiple instances can coexist.
			const wsHost = process.env.FIGMA_WS_HOST || 'localhost';
			this.wsPreferredPort = parseInt(process.env.FIGMA_WS_PORT || String(DEFAULT_WS_PORT), 10);

			// Clean up stale/orphaned MCP server instances before trying to bind.
			// Step 1: Remove stale port files and terminate zombie processes that have port files
			cleanupStalePortFiles();
			// Step 2: Deep scan for orphaned processes holding ports WITHOUT port files
			// (e.g., old instances from before port file tracking, or files already cleaned up)
			cleanupOrphanedProcesses(this.wsPreferredPort);

			const portsToTry = getPortRange(this.wsPreferredPort);
			let boundPort: number | null = null;
			// Distinguish "every port was in use" from "bind failed for another
			// reason" — eviction must only fire for genuine port exhaustion, and
			// figma_get_status must report the real error code.
			let lastNonPortError: { code: string; message: string } | null = null;

			for (const port of portsToTry) {
				try {
					this.wsServer = new FigmaWebSocketServer({ port, host: wsHost });
					await this.wsServer.start();

					// Get the actual bound port (should match, but verify)
					const addr = this.wsServer.address();
					boundPort = addr?.port ?? port;
					this.wsActualPort = boundPort;

					if (boundPort !== this.wsPreferredPort) {
						logger.info(
							{ preferredPort: this.wsPreferredPort, actualPort: boundPort },
							"Preferred WebSocket port was in use, bound to fallback port",
						);
					} else {
						logger.info({ wsPort: boundPort }, "WebSocket bridge server started");
					}

					// Advertise the port so the Figma plugin and other tools can discover us
					advertisePort(boundPort, wsHost);
					this.unregisterPortCleanup = registerPortCleanup(boundPort);

					// Start heartbeat — periodically refresh the port file to prove this server is active.
					// Other instances use this to detect zombie processes on startup.
					const heartbeatPort = boundPort;
					this.wsHeartbeatTimer = setInterval(() => refreshPortAdvertisement(heartbeatPort), HEARTBEAT_INTERVAL_MS);
					this.wsHeartbeatTimer.unref(); // Don't prevent process exit

					break;
				} catch (wsError) {
					const errorMsg = wsError instanceof Error ? wsError.message : String(wsError);
					const errorCode = wsError instanceof Error ? (wsError as any).code : undefined;

					if (errorCode === "EADDRINUSE" || errorMsg.includes("EADDRINUSE")) {
						logger.debug(
							{ port, error: errorMsg },
							"Port in use, trying next in range",
						);
						this.wsServer = null;
						continue;
					}

					// Non-port-conflict error — don't try more ports
					logger.warn(
						{ error: errorMsg, port },
						"Failed to start WebSocket bridge server",
					);
					lastNonPortError = {
						code: errorCode || "UNKNOWN",
						message: errorMsg,
					};
					this.wsServer = null;
					break;
				}
			}

			// Phase 3: If all ports exhausted, try evicting the oldest instance and
			// retry ONCE. Only for genuine EADDRINUSE exhaustion — killing a healthy
			// sibling can't fix an EACCES/EADDRNOTAVAIL bind failure.
			if (!boundPort && !lastNonPortError && evictOldestInstance(this.wsPreferredPort)) {
				for (const port of portsToTry) {
					try {
						this.wsServer = new FigmaWebSocketServer({ port, host: wsHost });
						await this.wsServer.start();
						const addr = this.wsServer.address();
						boundPort = addr?.port ?? port;
						this.wsActualPort = boundPort;
						logger.info(
							{ wsPort: boundPort, eviction: true },
							"WebSocket bridge server started after evicting stale instance",
						);
						advertisePort(boundPort, wsHost);
						this.unregisterPortCleanup = registerPortCleanup(boundPort);
						const heartbeatPort = boundPort;
						this.wsHeartbeatTimer = setInterval(() => refreshPortAdvertisement(heartbeatPort), HEARTBEAT_INTERVAL_MS);
						this.wsHeartbeatTimer.unref();
						break;
					} catch (wsError) {
						const errorCode = wsError instanceof Error ? (wsError as any).code : undefined;
						if (errorCode === "EADDRINUSE") {
							this.wsServer = null;
							continue;
						}
						this.wsServer = null;
						break;
					}
				}
			}

			if (!boundPort) {
				this.wsStartupError = {
					code: lastNonPortError?.code ?? "EADDRINUSE",
					port: this.wsPreferredPort,
				};
				const rangeEnd = this.wsPreferredPort + portsToTry.length - 1;
				logger.warn(
					lastNonPortError
						? { error: lastNonPortError }
						: { portRange: `${this.wsPreferredPort}-${rangeEnd}` },
					lastNonPortError
						? "WebSocket bridge failed to start (non-port error) — running without WebSocket transport"
						: "All WebSocket ports in range are in use — running without WebSocket transport",
				);
			}

			if (this.wsServer) {
				// Log when plugin files connect/disconnect (with file identity)
				this.wsServer.on("fileConnected", (data: { fileKey: string; fileName: string; pluginVersion: string | null; forkPluginRevision: number | null; pluginUpdateAvailable: boolean }) => {
					logger.info({ fileKey: data.fileKey, fileName: data.fileName }, "Desktop Bridge plugin connected via WebSocket");
					rememberConnectedRelay(data);
					this.startScreen?.fileConnected(data);
				});

				// Cache invalidation on disconnect and document changes lives in
				// core/cache-invalidation.ts so it can be tested by behaviour.
				attachCacheInvalidation(this.wsServer, { variablesCache: this.variablesCache, manifestCache: this.manifestCache });
				this.wsServer.on("fileDisconnected", (data: { fileKey: string; fileName: string }) => {
					logger.info({ fileKey: data.fileKey, fileName: data.fileName }, "Desktop Bridge plugin disconnected from WebSocket");
					this.startScreen?.fileDisconnected(data);
				});
			}

			// Periodically reap orphaned/zombie servers for the whole run, not just
			// at startup, so the port range stays clean over long sessions. Runs
			// only when the WS bridge actually bound a port. Unref'd internally.
			if (this.wsActualPort !== null && !this.wsReaperStop) {
				this.wsReaperStop = startPeriodicReaper(this.wsPreferredPort);
			}

			// Check if Figma Desktop is accessible (non-blocking, just for logging)
			logger.info("Checking Figma Desktop accessibility...");
			await this.checkFigmaDesktop();

			// Register all tools
			this.registerTools();

			// Start optional Streamable HTTP MCP server (if MCP_HTTP_PORT is set)
			await this.startHttpServer();

			// Add the HTTP port to the port discovery file if both WS and HTTP are active.
			// Through port-discovery's record, so the heartbeat keeps it if the file is
			// rewritten or re-created (a one-off edit here was lost on the first re-create).
			if (this.mcpHttpPort && this.wsActualPort) {
				setAdvertisedMcpHttpPort(this.wsActualPort, this.mcpHttpPort);
			}

			// The start screen goes to stderr (stdout carries JSON-RPC) and only in a
			// terminal; an AI app that started the server sees nothing new.
			this.startScreen?.start({ version: SERVER_VERSION, httpPort: this.mcpHttpPort ?? null, bridgeStarted: this.wsServer !== null });

			// Serve stdio for both protocol eras: 2025-era clients (initialize
			// handshake) and 2026-07-28 clients (server/discover + per-request
			// _meta). serveStdio usually calls the factory once, but calls it again
			// when a connection opens with a server/discover probe and then falls
			// back to initialize; it discards the probe's instance, which is pinned
			// to the modern era, so a re-pin must get a fresh server.
			// On stdin EOF the SDK closes the connection but never exits the
			// process. Without HTTP, main() exits on EOF (nothing else can reach
			// this server); with MCP_HTTP_PORT active it keeps serving.
			let stdioServerHandedOut = false;
			serveStdio(
				() => {
					if (stdioServerHandedOut) return this.createRequestServer("stdio");
					stdioServerHandedOut = true;
					return this.server;
				},
				{ onerror: (error) => logger.error({ error }, "stdio transport error") },
			);

			logger.info("MCP server started successfully on stdio transport");

			// 🆕 AUTO-CONNECT: Start monitoring immediately if Figma Desktop is available
			// This enables "get latest logs" workflow without requiring manual setup
			// In WS-only mode, no auto-connect is needed — the Desktop Bridge plugin
			// pushes a connection from the Figma side as soon as the user opens it.
		} catch (error) {
			logger.error({ error }, "Failed to start MCP server");

			// Log helpful error message to stderr
			console.error("\n❌ Failed to start Figma Console MCP:\n");
			console.error(error instanceof Error ? error.message : String(error));
			console.error("\n");

			process.exit(1);
		}
	}

	/**
	 * Cleanup and shutdown
	 */
	async shutdown(): Promise<void> {
		logger.info("Shutting down MCP server...");

		try {
			this.startScreen?.stop();
			// Stop heartbeat timer
			if (this.wsHeartbeatTimer) {
				clearInterval(this.wsHeartbeatTimer);
				this.wsHeartbeatTimer = null;
			}

			// Stop the periodic reaper
			if (this.wsReaperStop) {
				this.wsReaperStop();
				this.wsReaperStop = null;
			}

			// Clean up port advertisement before stopping the server
			if (this.wsActualPort) {
				unadvertisePort(this.wsActualPort);
				this.unregisterPortCleanup?.();
				this.unregisterPortCleanup = null;
			}

			if (this.modernHttpHandler) {
				await this.modernHttpHandler.close();
				this.modernHttpHandler = null;
			}
			if (this.httpServer) {
				this.httpServer.close();
				this.httpServer = null;
			}

			if (this.wsServer) {
				await this.wsServer.stop();
			}

			logger.info("MCP server shutdown complete");
		} catch (error) {
			logger.error({ error }, "Error during shutdown");
		}
	}
}

/**
 * Main entry point
 */
async function main() {
	const server = new LocalFigmaConsoleMCP();

	// Handle graceful shutdown. A hard backstop guarantees the process exits even
	// if shutdown() hangs (e.g. an HTTP/WebSocket close that blocks on a lingering
	// connection). Without this, the SIGTERM listener suppresses Node's default
	// terminate-on-SIGTERM and the process zombifies — holding its port forever.
	const SHUTDOWN_TIMEOUT_MS = 5000;
	let shuttingDown = false;
	const gracefulExit = async (code: number) => {
		if (shuttingDown) return;
		shuttingDown = true;
		const backstop = setTimeout(() => {
			logger.error(`Shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms — forcing exit`);
			process.exit(code);
		}, SHUTDOWN_TIMEOUT_MS);
		backstop.unref();
		try {
			await server.shutdown();
		} catch (error) {
			logger.error({ error }, "Error during shutdown");
		}
		clearTimeout(backstop);
		process.exit(code);
	};

	process.on("SIGINT", () => { void gracefulExit(0); });
	process.on("SIGTERM", () => { void gracefulExit(0); });

	// Start the server
	await server.start();

	// Without an HTTP transport, stdin is the only way a client reaches this
	// process: when it closes, nothing can use the server, so exit and release
	// the WebSocket port. With HTTP serving, EOF leaves the daemon running.
	if (!server.isHttpServing()) {
		onStdinClosed(() => { void gracefulExit(0); });
	}
}

// Run if executed directly
// Note: On Windows, import.meta.url uses file:/// (3 slashes) while process.argv uses backslashes
// We normalize both paths to compare correctly across platforms
// realpathSync resolves symlinks (e.g. node_modules/.bin/figma-console-mcp -> dist/local.js)
// which is required for npx to work, since npx runs the binary via a symlink
const currentFile = fileURLToPath(import.meta.url);
const entryFile = process.argv[1] ? realpathSync(resolve(process.argv[1])) : "";

if (currentFile === entryFile) {
	// Handle --print-path: print the Desktop Bridge manifest path and exit.
	// MUST always print a path and exit — never fall through to main().
	if (process.argv.includes("--print-path")) {
		try {
			const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
			const sourceDir = resolve(packageRoot, "figma-desktop-bridge");

			// Try to set up stable directory with the latest plugin files.
			const stablePath = setupStablePluginDir(sourceDir);
			if (stablePath && existsSync(stablePath)) {
				console.log(stablePath);
				console.error(
					"\nImport this manifest in Figma (Plugins → Development →\n" +
					"Import plugin from manifest). The MCP server updates the\n" +
					"plugin files in this directory when they change.\n" +
					"\n" +
					"In 0.6.6 the plugin was renamed, so importing this manifest\n" +
					"adds it as a new entry. Then remove the old \"" + OLD_PLUGIN_NAME + "\"\n" +
					"entry: Plugins → Development → Manage plugins in development.\n" +
					"Figma caches plugin files at the app level, so importing is\n" +
					"what makes Figma pick up changes.\n"
				);
				process.exit(0);
			}

			// Fallback to npm package path
			const manifestPath = resolve(sourceDir, "manifest.json");
			if (existsSync(manifestPath)) {
				console.log(manifestPath);
				process.exit(0);
			}

			// Last resort: print the stable dir path even if it doesn't exist yet
			// (the server will create it on first startup)
			const stableDir = join(pluginImportDir(), "manifest.json");
			console.log(stableDir);
			console.error("\nNote: This path will be populated when the MCP server starts.");
			process.exit(0);
		} catch (error) {
			console.error("Error resolving plugin path:", error);
			process.exit(1);
		}
	}

	main().catch((error) => {
		console.error("Fatal error:", error);
		process.exit(1);
	});
}

export { LocalFigmaConsoleMCP };
