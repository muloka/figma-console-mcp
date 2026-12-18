/**
 * Builds the real stdio and HTTP servers over a fake bridge with four open
 * files: FigJam board B (active), design file D, Slides deck S and design
 * file V, open in Dev Mode. Any other file key is a design file. It prints
 * which VARIABLE_TOOLS are missing and what each one answers. It also prints
 * what figma_import_tokens answers when a tokens.config.json names design file
 * D, and which files that call sent commands to; what
 * figma_import_library_variable answers, and where it sends, with fileKey D;
 * and the files figma_list_open_files lists. Once, it prints
 * getCurrentFileUrl() and what figma_get_library_variables answers, and where
 * it sends, with fileKey D.
 *
 * With V active, it calls every create, update and destructive tool but
 * DEV_MODE_ALLOWED, and prints which were refused for Dev Mode, which sent
 * anything and which threw; and what the exempt calls answer, send and ask
 * the REST API. With D active, it prints what an import answers when a
 * tokens.config.json names V, with and without dryRun; and what
 * figma_rename_node answers and sends with fileKey D while V is active, and
 * with fileKey V while D is active. Still with D active, it prints what
 * figma_execute, figma_rename_node and figma_update_variable answer when the
 * bridge answers with Figma's read-only error or rejects with a cancellation
 * (`explanations`). B is active again afterwards.
 *
 * Executed via `tsx` from Jest, like write-invalidation.ts.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalFigmaConsoleMCP } from "../../src/local.js";
import { CancelledCommandError } from "../../src/core/cancelled-command.js";
import { DEV_MODE_ALLOWED, DEV_MODE_EXPLANATION, VARIABLE_TOOLS } from "../../src/core/editor-guards.js";
import { TOOL_KINDS } from "../../src/core/tool-annotations.js";

type Reply = { isError?: boolean; content: Array<{ text: string }> };
type Registered = { executor: (args: unknown, ctx: unknown) => Promise<Reply> };
type Tools = Record<string, Registered>;

// The file each command was sent to (undefined: the active file), and each send's method beside it.
const sentTo: Array<string | undefined> = [];
const sends: Array<{ method: string; to: string | undefined }> = [];
// Each REST call, with the file it was for.
const rest: Array<{ method: string; fileKey: string }> = [];
const clearCalls = () => {
	sentTo.length = 0;
	sends.length = 0;
	rest.length = 0;
};

// A case's own answer to a command, by method: it resolves or rejects in the bridge's place.
const answers: Record<string, () => Promise<unknown>> = {};

// Each open file's editor type, and the active file.
const editorTypes: Record<string, string> = { B: "figjam", D: "figma", S: "slides", V: "dev" };
let active = "B";
const openFiles = () =>
	Object.entries(editorTypes).map(([fileKey, editorType]) => ({
		fileKey,
		fileName: fileKey,
		editorType,
		connectedAt: 1,
		isActive: fileKey === active,
	}));

const fakeWsServer = {
	isClientConnected: () => true,
	isStarted: () => true,
	getActiveFileKey: () => active,
	isTargetLocked: () => false,
	getHeldPin: () => null,
	getConnectedFileInfo: () => ({ ...openFiles().find((f) => f.fileKey === active), currentPageId: "0:1" }),
	getConnectedFiles: openFiles,
	getFileEditorType: (fileKey?: string) => editorTypes[fileKey ?? active] ?? "figma",
	shareRead: (_key: string, read: () => Promise<unknown>) => read(),
	forgetSharedReads: () => {},
	sendCommand: async (method: string, _params?: unknown, _timeoutMs?: number, targetFileKey?: string) => {
		sentTo.push(targetFileKey);
		sends.push({ method, to: targetFileKey });
		const answer = answers[method];
		if (answer) return answer();
		if (method === "REFRESH_VARIABLES") {
			// readVariables returns `data`, which figma_get_variables reads only when data.success is set.
			return {
				success: true,
				data: { success: true, timestamp: Date.now(), fileKey: targetFileKey ?? active, variables: [], variableCollections: [] },
			};
		}
		return { success: true, variables: [], variableCollections: [] };
	},
};

// The comment tools' REST client: anything else would reach Figma with the environment's token.
const REST_ANSWERS: Record<string, () => unknown> = {
	postComment: () => ({ id: "c1" }),
	deleteComment: () => ({}),
};
const fakeFigmaAPI = new Proxy(
	{},
	{
		get(_target, name) {
			// getFigmaAPI is async: resolving its result reads `then`.
			if (name === "then" || typeof name === "symbol") return undefined;
			const answer = REST_ANSWERS[name];
			if (!answer) {
				return () => {
					throw new Error(`fake figmaAPI: ${name}`);
				};
			}
			return async (...args: unknown[]) => {
				rest.push({ method: name, fileKey: args[0] as string });
				return answer();
			};
		},
	},
);

/** The reply's top-level `error`, when its text is a JSON object with one. */
function replyError(r: Reply): string | undefined {
	try {
		const error = JSON.parse(r.content[0].text).error;
		return typeof error === "string" ? error : undefined;
	} catch {
		return undefined;
	}
}

/** One call, with what it answered, sent and asked the REST API; a throw is caught. */
async function run(tools: Tools, tool: string, args: Record<string, unknown>) {
	clearCalls();
	try {
		const r = await tools[tool].executor(args, {});
		return {
			isError: r.isError === true,
			error: replyError(r) ?? null,
			explained: r.content.some((c) => typeof c.text === "string" && c.text.includes(DEV_MODE_EXPLANATION)),
			sends: [...sends],
			rest: [...rest],
			threw: null,
		};
	} catch (err) {
		return { isError: false, error: null, explained: false, sends: [...sends], rest: [...rest], threw: err instanceof Error ? err.message : String(err) };
	}
}

/** One call's isError and parsed reply; a throw is caught. */
async function replyOf(tools: Tools, tool: string, args: Record<string, unknown>) {
	try {
		const r = await tools[tool].executor(args, {});
		return { isError: r.isError === true, body: JSON.parse(r.content[0].text), threw: null };
	} catch (err) {
		return { isError: false, body: null, threw: err instanceof Error ? err.message : String(err) };
	}
}

/** Each case: a call, and how the bridge answers its command (decision 10). */
const EXPLANATION_CASES: Array<{
	name: string;
	tool: string;
	args: Record<string, unknown>;
	method: string;
	answer: () => Promise<unknown>;
}> = [
	{
		name: "execute:read-only",
		tool: "figma_execute",
		args: { code: "x" },
		method: "EXECUTE_CODE",
		answer: async () => ({ success: false, error: 'Error: in createRectangle: Can\'t call "createRectangle" in read-only mode' }),
	},
	{
		name: "rename:read-only",
		tool: "figma_rename_node",
		args: { nodeId: "1:1", newName: "x" },
		method: "RENAME_NODE",
		answer: async () => {
			throw new Error('in set_name: Can\'t set "name" in read-only mode');
		},
	},
	{
		name: "update:replaced",
		tool: "figma_update_variable",
		args: { variableId: "VariableID:1:1", modeId: "1:0", value: 1 },
		method: "UPDATE_VARIABLE",
		answer: async () => {
			throw new CancelledCommandError("replaced");
		},
	},
	{
		name: "execute:replaced",
		tool: "figma_execute",
		args: { code: "x" },
		method: "EXECUTE_CODE",
		answer: async () => {
			throw new CancelledCommandError("replaced");
		},
	},
];

async function main(): Promise<void> {
	const instance = new LocalFigmaConsoleMCP() as unknown as {
		wsServer: unknown;
		figmaAPI: unknown;
		createRequestServer(t: "stdio" | "http"): { _registeredTools: Tools };
		getCurrentFileUrl(): string | null;
	};
	instance.wsServer = fakeWsServer;
	instance.figmaAPI = fakeFigmaAPI;
	const missing: Record<string, string[]> = {};
	const refusals: Record<string, unknown[]> = {};
	const unguardedRan: Record<string, boolean> = {};
	const configTarget: Record<string, unknown> = {};
	const libraryTarget: Record<string, unknown> = {};
	const openFilesListed: Record<string, unknown> = {};
	const devRefused: Record<string, string[]> = {};
	const devSent: Record<string, unknown[]> = {};
	const devThrew: Record<string, unknown[]> = {};
	const devExempt: Record<string, Record<string, unknown>> = {};
	const devConfig: Record<string, Record<string, unknown>> = {};
	const devFileKey: Record<string, Record<string, unknown>> = {};
	const explanations: Record<string, Record<string, unknown>> = {};
	const dir = mkdtempSync(join(tmpdir(), "editor-guards-config-"));
	const configPath = join(dir, "tokens.config.json");
	writeFileSync(configPath, JSON.stringify({ figmaFile: "D" }), "utf-8");
	// A config of its own naming Dev Mode file V.
	const devDir = mkdtempSync(join(tmpdir(), "editor-guards-dev-config-"));
	const devConfigPath = join(devDir, "tokens.config.json");
	writeFileSync(devConfigPath, JSON.stringify({ figmaFile: "V" }), "utf-8");
	const payload = JSON.stringify({ Theme: { color: { primary: { $type: "color", $value: "#FF0000" } } } });
	for (const transport of ["stdio", "http"] as const) {
		const tools = instance.createRequestServer(transport)._registeredTools;
		missing[transport] = VARIABLE_TOOLS.filter((t) => !tools[t]);
		refusals[transport] = [];
		for (const tool of VARIABLE_TOOLS) {
			if (!tools[tool]) continue;
			const r = await tools[tool].executor({}, {});
			refusals[transport].push({ tool, isError: r.isError === true, error: JSON.parse(r.content[0].text).error });
		}
		// A read tool is not refused (it answers empty for FigJam itself).
		const r = await tools.figma_get_variables.executor({}, {});
		unguardedRan[transport] = !r.content[0].text.includes("works on variables");
		// The config names design file D while FigJam B is active: the guard
		// checks D, the file the import's own resolver picks.
		clearCalls();
		const imported = await tools.figma_import_tokens.executor({ configPath, format: "dtcg", payload, dryRun: true }, {});
		const body = JSON.parse(imported.content[0].text);
		configTarget[transport] = { error: body.error ?? null, sentTo: [...sentTo] };
		// fileKey names design file D while FigJam B is active: the library import runs, and its command goes to D.
		clearCalls();
		const library = await tools.figma_import_library_variable.executor({ variableKey: "key-1", fileKey: "D" }, {});
		libraryTarget[transport] = { error: JSON.parse(library.content[0].text).error ?? null, sentTo: [...sentTo] };
		const listed = await tools.figma_list_open_files.executor({}, {});
		openFilesListed[transport] = { isError: listed.isError === true, files: JSON.parse(listed.content[0].text).files };

		// Dev Mode file V is active: every write tool but the exempt ones is
		// refused. figma_import_tokens names V, so a tokens.config.json above
		// the checkout can't change its target.
		active = "V";
		devRefused[transport] = [];
		devSent[transport] = [];
		devThrew[transport] = [];
		const writes = Object.keys(tools).filter(
			(t) => ["create", "update", "destructive"].includes(TOOL_KINDS[t]) && !DEV_MODE_ALLOWED.includes(t),
		);
		for (const tool of writes) {
			const call = await run(tools, tool, tool === "figma_import_tokens" ? { fileKey: "V" } : {});
			if (call.error?.includes(DEV_MODE_EXPLANATION)) devRefused[transport].push(tool);
			if (call.sends.length > 0) devSent[transport].push({ tool, sends: call.sends });
			if (call.threw !== null) devThrew[transport].push({ tool, message: call.threw });
		}
		// The exempt calls run. refreshCache keeps the second transport's read
		// from answering out of the first one's cache (one server instance).
		devExempt[transport] = {
			figma_set_annotations: await run(tools, "figma_set_annotations", { nodeId: "1:1", annotations: [] }),
			figma_post_comment: await run(tools, "figma_post_comment", { message: "x" }),
			figma_delete_comment: await run(tools, "figma_delete_comment", { comment_id: "1" }),
			figma_execute: await run(tools, "figma_execute", { code: "return 1" }),
			dryRun: await run(tools, "figma_import_tokens", { fileKey: "V", format: "dtcg", payload, dryRun: true }),
			strategyDryRun: await run(tools, "figma_import_tokens", { fileKey: "V", format: "dtcg", payload, strategy: "dry-run" }),
			figma_get_variables: await run(tools, "figma_get_variables", { refreshCache: true }),
		};
		// fileKey names design file D while V is active.
		const toDesign = await run(tools, "figma_rename_node", { fileKey: "D", nodeId: "1:1", newName: "x" });

		// Design file D is active, and the config names V: the import is checked against V.
		active = "D";
		devConfig[transport] = {
			apply: await run(tools, "figma_import_tokens", { configPath: devConfigPath, format: "dtcg", payload }),
			dryRun: await run(tools, "figma_import_tokens", { configPath: devConfigPath, format: "dtcg", payload, dryRun: true }),
		};
		// fileKey names V while D is active.
		const toDev = await run(tools, "figma_rename_node", { fileKey: "V", nodeId: "1:1", newName: "x" });
		devFileKey[transport] = { toDesign, toDev };
		// Still with D active, the bridge answers each case's command its own way.
		explanations[transport] = {};
		for (const { name, tool, args, method, answer } of EXPLANATION_CASES) {
			answers[method] = answer;
			try {
				explanations[transport][name] = await replyOf(tools, tool, args);
			} finally {
				delete answers[method];
			}
		}
		active = "B";
	}
	rmSync(dir, { recursive: true, force: true });
	rmSync(devDir, { recursive: true, force: true });
	// The active board's URL, with its page.
	const currentUrl = instance.getCurrentFileUrl();
	// fileKey names design file D while FigJam B is active: the library listing runs, and its command goes to D.
	clearCalls();
	const listing = await instance.createRequestServer("stdio")._registeredTools.figma_get_library_variables.executor({ fileKey: "D" }, {});
	const libraryOnDesign = { isError: listing.isError === true, sentTo: [...sentTo] };
	process.stdout.write(
		JSON.stringify({
			missing,
			refusals,
			unguardedRan,
			configTarget,
			libraryTarget,
			openFiles: openFilesListed,
			currentUrl,
			libraryOnDesign,
			devRefused,
			devSent,
			devThrew,
			devExempt,
			devConfig,
			devFileKey,
			explanations,
		}) + "\n",
		() => process.exit(0),
	);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
