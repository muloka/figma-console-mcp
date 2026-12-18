/**
 * Builds the real stdio and HTTP servers over a fake bridge with three open
 * files: FigJam board B (active), design file D and Slides deck S. Any other
 * file key is a design file. It prints which VARIABLE_TOOLS are missing and
 * what each one answers. It also prints what figma_import_tokens answers when
 * a tokens.config.json names design file D, and which files that call sent
 * commands to; what figma_import_library_variable answers, and where it
 * sends, with fileKey D; and the files figma_list_open_files lists. Once, it
 * prints getCurrentFileUrl() and what figma_get_library_variables answers,
 * and where it sends, with fileKey D.
 *
 * Executed via `tsx` from Jest, like write-invalidation.ts.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalFigmaConsoleMCP } from "../../src/local.js";
import { VARIABLE_TOOLS } from "../../src/core/editor-guards.js";

type Registered = { executor: (args: unknown, ctx: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }> };
type Tools = Record<string, Registered>;

// The file each command was sent to (undefined: the active file).
const sentTo: Array<string | undefined> = [];

// Each open file's editor type. B is the active file.
const editorTypes: Record<string, string> = { B: "figjam", D: "figma", S: "slides" };
const openFiles = () =>
	Object.entries(editorTypes).map(([fileKey, editorType]) => ({
		fileKey,
		fileName: fileKey,
		editorType,
		connectedAt: 1,
		isActive: fileKey === "B",
	}));

const fakeWsServer = {
	isClientConnected: () => true,
	isStarted: () => true,
	getActiveFileKey: () => "B",
	isTargetLocked: () => false,
	getHeldPin: () => null,
	getConnectedFileInfo: () => ({ ...openFiles().find((f) => f.fileKey === "B"), currentPageId: "0:1" }),
	getConnectedFiles: openFiles,
	getFileEditorType: (fileKey?: string) => editorTypes[fileKey ?? "B"] ?? "figma",
	shareRead: (_key: string, read: () => Promise<unknown>) => read(),
	forgetSharedReads: () => {},
	sendCommand: async (_method: string, _params?: unknown, _timeoutMs?: number, targetFileKey?: string) => {
		sentTo.push(targetFileKey);
		return { success: true, variables: [], variableCollections: [] };
	},
};

async function main(): Promise<void> {
	const instance = new LocalFigmaConsoleMCP() as unknown as {
		wsServer: unknown;
		createRequestServer(t: "stdio" | "http"): { _registeredTools: Tools };
		getCurrentFileUrl(): string | null;
	};
	instance.wsServer = fakeWsServer;
	const missing: Record<string, string[]> = {};
	const refusals: Record<string, unknown[]> = {};
	const unguardedRan: Record<string, boolean> = {};
	const configTarget: Record<string, unknown> = {};
	const libraryTarget: Record<string, unknown> = {};
	const openFilesListed: Record<string, unknown> = {};
	const dir = mkdtempSync(join(tmpdir(), "editor-guards-config-"));
	const configPath = join(dir, "tokens.config.json");
	writeFileSync(configPath, JSON.stringify({ figmaFile: "D" }), "utf-8");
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
		sentTo.length = 0;
		const payload = JSON.stringify({ Theme: { color: { primary: { $type: "color", $value: "#FF0000" } } } });
		const imported = await tools.figma_import_tokens.executor({ configPath, format: "dtcg", payload, dryRun: true }, {});
		const body = JSON.parse(imported.content[0].text);
		configTarget[transport] = { error: body.error ?? null, sentTo: [...sentTo] };
		// fileKey names design file D while FigJam B is active: the library import runs, and its command goes to D.
		sentTo.length = 0;
		const library = await tools.figma_import_library_variable.executor({ variableKey: "key-1", fileKey: "D" }, {});
		libraryTarget[transport] = { error: JSON.parse(library.content[0].text).error ?? null, sentTo: [...sentTo] };
		const listed = await tools.figma_list_open_files.executor({}, {});
		openFilesListed[transport] = JSON.parse(listed.content[0].text).files;
	}
	rmSync(dir, { recursive: true, force: true });
	// The active board's URL, with its page.
	const currentUrl = instance.getCurrentFileUrl();
	// fileKey names design file D while FigJam B is active: the library listing runs, and its command goes to D.
	sentTo.length = 0;
	const listing = await instance.createRequestServer("stdio")._registeredTools.figma_get_library_variables.executor({ fileKey: "D" }, {});
	const libraryOnDesign = { isError: listing.isError === true, sentTo: [...sentTo] };
	process.stdout.write(
		JSON.stringify({ missing, refusals, unguardedRan, configTarget, libraryTarget, openFiles: openFilesListed, currentUrl, libraryOnDesign }) + "\n",
		() => process.exit(0),
	);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
