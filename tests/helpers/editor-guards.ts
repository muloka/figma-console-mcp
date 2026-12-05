/**
 * Builds the real stdio and HTTP servers over a fake bridge whose active file
 * is a FigJam board, and prints which VARIABLE_TOOLS are missing and what each
 * one answers.
 *
 * Executed via `tsx` from Jest, like write-invalidation.ts.
 */
import { LocalFigmaConsoleMCP } from "../../src/local.js";
import { VARIABLE_TOOLS } from "../../src/core/editor-guards.js";

type Registered = { executor: (args: unknown, ctx: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }> };
type Tools = Record<string, Registered>;

const fakeWsServer = {
	isClientConnected: () => true,
	isStarted: () => true,
	getActiveFileKey: () => "B",
	getConnectedFileInfo: () => ({ fileKey: "B", fileName: "B" }),
	getFileEditorType: () => "figjam",
	shareRead: (_key: string, read: () => Promise<unknown>) => read(),
	forgetSharedReads: () => {},
	sendCommand: async () => {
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
	}
	process.stdout.write(JSON.stringify({ missing, refusals, unguardedRan }) + "\n", () => process.exit(0));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
