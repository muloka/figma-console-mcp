/**
 * Drives the MCP Apps tools on a real LocalFigmaConsoleMCP, once over a bridge
 * that serves variables and once over a bridge that throws (so the REST API
 * serves), and prints how many variables and collections each reply carried.
 *
 * Executed via `tsx` from Jest, like write-invalidation.ts.
 */
process.env.ENABLE_MCP_APPS = "true";

import { LocalFigmaConsoleMCP } from "../../src/local.js";

type Registered = { executor: (args: unknown, ctx: unknown) => Promise<unknown> };
type Internals = {
	variablesCache: { clear(): void };
	server: { _registeredTools: Record<string, Registered> };
	registerTools(): void;
	getCurrentFileUrl: () => string | null;
	getDesktopConnector: () => Promise<unknown>;
	getFigmaAPI: () => Promise<unknown>;
};
type Counts = { variables: number; collections: number };

const FILE_URL = "https://www.figma.com/design/TESTKEY/Test-File";

// 2 variables in 1 collection, as the bridge reports them.
const bridgeVariables = [
	{ id: "VariableID:1:1", name: "color/a", resolvedType: "COLOR", variableCollectionId: "VariableCollectionId:1:0" },
	{ id: "VariableID:1:2", name: "color/b", resolvedType: "COLOR", variableCollectionId: "VariableCollectionId:1:0" },
];
const bridgeCollections = [
	{ id: "VariableCollectionId:1:0", name: "Colors", modes: [{ modeId: "1:0", name: "Default" }], variableIds: ["VariableID:1:1", "VariableID:1:2"] },
];

// The same 2 variables in 1 collection, in the REST API's keyed shape.
const restLocal = {
	variables: {
		"VariableID:1:1": { name: "color/a", key: "k1", resolvedType: "COLOR", valuesByMode: {}, variableCollectionId: "VariableCollectionId:1:0" },
		"VariableID:1:2": { name: "color/b", key: "k2", resolvedType: "COLOR", valuesByMode: {}, variableCollectionId: "VariableCollectionId:1:0" },
	},
	variableCollections: {
		"VariableCollectionId:1:0": { name: "Colors", key: "kc", modes: [{ modeId: "1:0", name: "Default" }], variableIds: ["VariableID:1:1", "VariableID:1:2"] },
	},
};

// Reads each fake served since the last reset: a reader that swallows a bridge
// failure falls through to REST, so the counts alone can't tell the paths apart.
const reads = { bridge: 0, rest: 0 };

const workingConnector = {
	readVariables: async () => (reads.bridge++, { success: true, variables: bridgeVariables, variableCollections: bridgeCollections }),
};
const throwingConnector = {
	readVariables: async () => {
		reads.bridge++;
		throw new Error("fake bridge: not connected");
	},
};

const fakeApi = {
	getFile: async () => ({ name: "Test File", lastModified: "2026-01-01T00:00:00Z", version: "1" }),
	getComponents: async () => ({ meta: { components: [] } }),
	getComponentSets: async () => ({ meta: { component_sets: [] } }),
	getStyles: async () => ({ meta: { styles: [] } }),
	getAllVariables: async () => (reads.rest++, { local: restLocal, localError: undefined }),
};

function textOf(reply: unknown): string {
	const r = reply as { isError?: boolean; content: Array<{ text: string }> };
	if (r.isError) throw new Error(`tool replied with an error: ${r.content[0].text}`);
	return r.content[0].text;
}

async function main(): Promise<void> {
	const instance = new LocalFigmaConsoleMCP() as unknown as Internals;
	instance.getCurrentFileUrl = () => FILE_URL;
	instance.getFigmaAPI = async () => fakeApi;
	instance.registerTools();

	const tools = instance.server._registeredTools;
	const run = async (tool: string): Promise<string> => {
		instance.variablesCache.clear();
		return textOf(await tools[tool].executor({}, {}));
	};

	const tokens = async (connector: unknown): Promise<Counts> => {
		instance.getDesktopConnector = async () => connector;
		// figma_browse_tokens replies with a summary line; its refresh tool
		// carries the full data. Both go through the same reader.
		const summary = await run("figma_browse_tokens");
		const m = /(\d+) tokens across (\d+) collections/.exec(summary);
		const data = JSON.parse(await run("token_browser_refresh")) as { variables: unknown[]; collections: unknown[] };
		const counts = { variables: data.variables.length, collections: data.collections.length };
		if (!m || Number(m[1]) !== counts.variables || Number(m[2]) !== counts.collections) {
			throw new Error(`figma_browse_tokens summary disagrees with its data: ${summary}`);
		}
		return counts;
	};

	const audit = async (connector: unknown): Promise<Counts> => {
		instance.getDesktopConnector = async () => connector;
		await run("figma_audit_design_system");
		const scored = JSON.parse(await run("ds_dashboard_refresh")) as {
			meta: { variableCount: number; collectionCount: number };
		};
		return { variables: scored.meta.variableCount, collections: scored.meta.collectionCount };
	};

	const calls: Record<string, Record<string, { bridgeReads: number; restReads: number }>> = { tokens: {}, audit: {} };
	const counted = async (group: "tokens" | "audit", path: "bridge" | "rest", fn: (c: unknown) => Promise<Counts>) => {
		reads.bridge = 0;
		reads.rest = 0;
		const counts = await fn(path === "bridge" ? workingConnector : throwingConnector);
		calls[group][path] = { bridgeReads: reads.bridge, restReads: reads.rest };
		return counts;
	};
	const result = {
		tokens: { bridge: await counted("tokens", "bridge", tokens), rest: await counted("tokens", "rest", tokens) },
		audit: { bridge: await counted("audit", "bridge", audit), rest: await counted("audit", "rest", audit) },
		calls,
	};
	process.stdout.write(JSON.stringify(result) + "\n", () => process.exit(0));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
