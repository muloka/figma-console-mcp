/**
 * Builds the real stdio and HTTP servers over a fake bridge whose active file
 * is a FigJam board, B, and prints which VARIABLE_TOOLS are missing and what
 * each one answers. Any other file key is a design file. It also prints what
 * figma_import_tokens answers when a tokens.config.json names design file D,
 * and which files that call sent commands to. And what
 * figma_import_library_variable answers, and where it sends, with fileKey D.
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

const fakeWsServer = {
	isClientConnected: () => true,
	isStarted: () => true,
	getActiveFileKey: () => "B",
	getConnectedFileInfo: () => ({ fileKey: "B", fileName: "B" }),
	getConnectedFiles: () => [
		{ fileKey: "B", fileName: "B", isActive: true },
		{ fileKey: "D", fileName: "D", isActive: false },
	],
	getFileEditorType: (fileKey?: string) => ((fileKey ?? "B") === "B" ? "figjam" : "figma"),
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
	};
	instance.wsServer = fakeWsServer;
	const missing: Record<string, string[]> = {};
	const refusals: Record<string, unknown[]> = {};
	const unguardedRan: Record<string, boolean> = {};
	const configTarget: Record<string, unknown> = {};
	const libraryTarget: Record<string, unknown> = {};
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
	}
	rmSync(dir, { recursive: true, force: true });
	process.stdout.write(JSON.stringify({ missing, refusals, unguardedRan, configTarget, libraryTarget }) + "\n", () => process.exit(0));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
