/**
 * Drives real write tools on a real LocalFigmaConsoleMCP over a fake bridge and
 * prints which files' caches survived each call, plus the tools whose handler
 * isn't wrapped (stdio and http servers).
 *
 * Executed via `tsx` from Jest, like cache-hooks.ts.
 */
import { LocalFigmaConsoleMCP } from "../../src/local.js";
import { recordCommandTarget } from "../../src/core/call-context.js";
import { isWriteInvalidationWrapped } from "../../src/core/cache-invalidation.js";
import { cacheGeneration, setCacheIfCurrent } from "../../src/core/variables-cache.js";
import { createEmptyManifest } from "../../src/core/design-system-manifest.js";

type Registered = { handler: unknown; executor: (args: unknown, ctx: unknown) => Promise<unknown> };
type Internals = {
	wsServer: unknown;
	variablesCache: Map<string, unknown> & { has(k: string): boolean };
	manifestCache: {
		get(k: string): unknown;
		setIfCurrent(f: string, m: unknown, ttl: undefined, startedAt: number): boolean;
		generation(f: string): number;
	};
	server: { _registeredTools: Record<string, Registered> };
	registerTools(): void;
	createRequestServer(transport: "stdio" | "http"): { _registeredTools: Record<string, Registered> };
	invalidateVariablesCache(): void;
};

const FILES = ["A", "B"];
let connected = true;

// Reply shaped for each command the tools below send.
function reply(method: string): unknown {
	if (method === "DELETE_NODE") return { success: true, deleted: { id: "1:1" } };
	if (method === "CREATE_VARIABLE") return { success: true, variable: { id: "VariableID:1:1" } };
	throw new Error(`fake bridge: unexpected command ${method}`);
}

const fakeWsServer = {
	isClientConnected: () => connected,
	isStarted: () => true,
	getActiveFileKey: () => "B",
	getConnectedFileInfo: () => ({ fileKey: "B", fileName: "B" }),
	getFileEditorType: () => "figma",
	shareRead: (_key: string, read: () => Promise<unknown>) => read(),
	forgetSharedReads: () => {},
	sendCommand: async (method: string, _params: unknown, _timeout?: number, target?: string) => {
		recordCommandTarget(target ?? "B");
		return reply(method);
	},
};

function unwrapped(tools: Record<string, Registered>): string[] {
	return Object.entries(tools)
		.filter(([, t]) => !isWriteInvalidationWrapped(t.handler))
		.map(([name]) => name);
}

function seed(instance: Internals): void {
	for (const f of FILES) {
		setCacheIfCurrent(
			instance.variablesCache as never,
			f,
			{ data: { variables: [], variableCollections: [] }, timestamp: Date.now() },
			cacheGeneration(instance.variablesCache as never, f),
		);
		instance.manifestCache.setIfCurrent(f, createEmptyManifest(f), undefined, instance.manifestCache.generation(f));
	}
}

function kept(instance: Internals): Record<string, boolean> {
	return Object.fromEntries(
		FILES.map((f) => [f, instance.variablesCache.has(f) && instance.manifestCache.get(f) !== null]),
	);
}

async function main(): Promise<void> {
	const instance = new LocalFigmaConsoleMCP() as unknown as Internals;
	instance.wsServer = fakeWsServer;
	instance.registerTools();
	const http = instance.createRequestServer("http");

	// Whether each connected call's reply was an error: an error reply would
	// skip the variable tool's onVariableWrite hook and prove nothing about it.
	const errors: Record<string, boolean> = {};
	const call = async (tool: string, args: unknown, scenario: string): Promise<Record<string, boolean>> => {
		seed(instance);
		// The SDK's own path for tools/call: the executor it rebuilt around the wrapper.
		const reply = (await instance.server._registeredTools[tool].executor(args, {})) as { isError?: boolean };
		errors[scenario] = reply.isError === true;
		return kept(instance);
	};

	const result: Record<string, unknown> = {
		unwrapped: { stdio: unwrapped(instance.server._registeredTools), http: unwrapped(http._registeredTools) },
	};
	result.deleteNode = await call("figma_delete_node", { nodeId: "1:1", fileKey: "A" }, "deleteNode");
	result.createVariable = await call("figma_create_variable", {
		name: "v",
		collectionId: "VariableCollectionId:1:1",
		resolvedType: "COLOR",
		fileKey: "A",
	}, "createVariable");
	connected = false;
	result.noBridge = await call("figma_delete_node", { nodeId: "1:1", fileKey: "A" }, "noBridge");
	delete errors.noBridge;
	connected = true;
	seed(instance);
	instance.invalidateVariablesCache();
	result.hookOutsideCall = kept(instance);
	result.errors = errors;

	process.stdout.write(JSON.stringify(result) + "\n", () => process.exit(0));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
