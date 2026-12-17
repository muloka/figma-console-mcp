/**
 * Builds the real stdio and HTTP servers over a fake bridge and prints, for
 * each case, the commands the tool sent and where it sent them. The bridge has
 * three design files, A (active), D and E, all connected. Any other file key
 * is not connected, so a command aimed at it is refused. The connected list is
 * mutable, so a sequence can close a file between two calls.
 *
 * The manifest cache is cleared before each case, so no case answers from an
 * earlier case's manifest.
 *
 * The REST client is a fake too, so no call reaches the network. Each case
 * also lists its REST calls, with the file key each one was given.
 *
 * Each case's arguments go through the tool's inputSchema first, as the SDK's
 * validateToolInput does, so an argument the schema lacks fails the run.
 *
 * Executed via `tsx` from Jest, like editor-guards.ts.
 */
import { LocalFigmaConsoleMCP } from "../../src/local.js";
import { PLUGIN_NAME } from "../../src/core/plugin-name.js";
import { _clearVersionSnapshotCacheForTesting } from "../../src/core/version-tools.js";

type Registered = {
	inputSchema: { parseAsync(args: unknown): Promise<unknown> };
	executor: (args: unknown, ctx: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
};
type Tools = Record<string, Registered>;
type Sent = { method: string; to: string | null; refused: boolean };
type Rest = { method: string; fileKey: string };
type CaseResult = { sent: Sent[]; isError: boolean; text: string; rest: Rest[] };
type Case = { name: string; tool: string; args: Record<string, unknown> };

const FILES = [
	{ fileKey: "A", fileName: "A", isActive: true },
	{ fileKey: "D", fileName: "D", isActive: false },
	{ fileKey: "E", fileName: "E", isActive: false },
];
/** The files connected now: FILES, less any a sequence has closed. */
let connected = [...FILES];

const SELECTIONS: Record<string, unknown> = {
	A: { nodes: [{ id: "1:1", name: "A node", type: "FRAME" }], count: 1, page: "Page A", timestamp: 1 },
	D: { nodes: [{ id: "2:2", name: "D node", type: "FRAME" }], count: 1, page: "Page D", timestamp: 2 },
};

// The tools that take fileKey, and the arguments each needs.
const FILE_KEY_ARGS: Record<string, Record<string, unknown>> = {
	figma_create_slot: { nodeId: "1:1" },
	figma_add_slot_property: { nodeId: "1:1", propertyName: "Content", frameNodeId: "1:2" },
	figma_append_to_slot: { slotId: "1:3", nodeType: "FRAME" },
	figma_reset_slot: { slotId: "1:3" },
	figma_get_slots: { nodeId: "1:1" },
	figma_set_instance_properties: { nodeId: "1:4", properties: { Label: "Hi" } },
	figma_set_annotations: { nodeId: "1:1", annotations: [{ label: "Note" }] },
	figma_get_annotations: { nodeId: "1:1" },
	figma_get_annotation_categories: {},
	figma_analyze_component_set: { nodeId: "1:1" },
	figma_get_component_for_development_deep: { nodeId: "1:1" },
	figma_get_library_variables: {},
	figma_import_library_variable: { variableKey: "key-1" },
	figma_get_text_styles: {},
};

// The manifest tools, and the arguments each needs. Kept apart from
// FILE_KEY_ARGS: their `:Z` cases are refused before anything is sent.
const MANIFEST_ARGS: Record<string, Record<string, unknown>> = {
	figma_get_design_system_summary: {},
	figma_search_components: { query: "Chip" },
	figma_get_component_details: { componentName: "Chip" },
	figma_get_token_values: {},
};

const CASES: Case[] = [];
for (const [tool, args] of Object.entries({ ...FILE_KEY_ARGS, ...MANIFEST_ARGS })) {
	CASES.push({ name: `${tool}:D`, tool, args: { ...args, fileKey: "D" } });
	CASES.push({ name: `${tool}:active`, tool, args });
	CASES.push({ name: `${tool}:Z`, tool, args: { ...args, fileKey: "Z" } });
}

CASES.push(
	{ name: "summary:empty-key", tool: "figma_get_design_system_summary", args: { fileKey: "" } },
	// A library is read over REST, and fileKey isn't used or checked.
	{ name: "search:library-key", tool: "figma_search_components", args: { query: "Chip", libraryFileKey: "LIB", fileKey: "Z" } },
	{
		name: "search:library-url",
		tool: "figma_search_components",
		args: { query: "Chip", libraryFileUrl: "https://www.figma.com/design/LIB/Lib", fileKey: "Z" },
	},
	// A libraryFileUrl that doesn't name a file is refused (#107).
	{
		name: "search:library-bad-branch",
		tool: "figma_search_components",
		args: { query: "Chip", libraryFileUrl: "https://www.figma.com/design/LIB/Lib?branch-id=a-b", fileKey: "D" },
	},
	{ name: "search:library-not-figma", tool: "figma_search_components", args: { query: "Chip", libraryFileUrl: "https://example.com/lib" } },
);

CASES.push(
	{ name: "selection:D", tool: "figma_get_selection", args: { fileKey: "D" } },
	{ name: "selection:D:verbose", tool: "figma_get_selection", args: { fileKey: "D", verbose: true } },
	{ name: "selection:active:verbose", tool: "figma_get_selection", args: { verbose: true } },
	{ name: "selection:empty-key", tool: "figma_get_selection", args: { fileKey: "" } },
	{ name: "selection:Z", tool: "figma_get_selection", args: { fileKey: "Z" } },
	{ name: "selection:E", tool: "figma_get_selection", args: { fileKey: "E" } },
);

// The fileUrl tools: the URL names the file, or the active file's URL does.
CASES.push(
	{ name: "component:D", tool: "figma_get_component", args: { fileUrl: "https://www.figma.com/design/D/Doc", nodeId: "1:1" } },
	{ name: "component:active", tool: "figma_get_component", args: { nodeId: "1:1" } },
	{
		name: "component:branch",
		tool: "figma_get_component",
		args: { fileUrl: "https://www.figma.com/design/A/branch/BR/Doc", nodeId: "1:1" },
	},
	{
		name: "component:branch-query",
		tool: "figma_get_component",
		args: { fileUrl: "https://www.figma.com/design/A/Doc?branch-id=BR", nodeId: "1:1" },
	},
	{
		name: "component:reconstruction",
		tool: "figma_get_component",
		args: { fileUrl: "https://www.figma.com/design/D/Doc", nodeId: "1:1", format: "reconstruction" },
	},
	{
		name: "for-development:D",
		tool: "figma_get_component_for_development",
		args: { fileUrl: "https://www.figma.com/design/D/Doc", nodeId: "1:1" },
	},
	{
		name: "component-doc:D",
		tool: "figma_generate_component_doc",
		args: { fileUrl: "https://www.figma.com/design/D/Doc", nodeId: "1:1", enrich: false },
	},
);

// The version tools read over REST only, and use A's selection only for A.
CASES.push(
	{
		name: "diff:D",
		tool: "figma_diff_versions",
		args: { fileUrl: "https://www.figma.com/design/D/Doc", from_version: "v1", to_version: "v2" },
	},
	{ name: "diff:active", tool: "figma_diff_versions", args: { from_version: "v1", to_version: "v2" } },
);

let sent: Sent[] = [];
let rest: Rest[] = [];

const CHIP = {
	id: "1:1",
	name: "Chip",
	type: "COMPONENT",
	absoluteBoundingBox: { x: 0, y: 0, width: 320, height: 48 },
	children: [],
};

// What each REST method the cases reach answers. Any other method throws,
// naming itself, so a case's text shows which one to add.
const REST_ANSWERS: Record<string, (...args: any[]) => unknown> = {
	getNodes: (_fileKey: string, ids: string[]) => ({
		nodes: Object.fromEntries(ids.map((id) => [id, { document: CHIP, components: {}, componentSets: {} }])),
	}),
	getComponentData: () => ({ document: CHIP }),
	getFile: () => ({
		name: "Doc",
		version: "v",
		lastModified: "2026-01-01T00:00:00Z",
		document: {
			id: "0:0",
			name: "Document",
			type: "DOCUMENT",
			children: [{ id: "0:1", name: "Page", type: "CANVAS", children: [] }],
		},
		components: {},
		componentSets: {},
	}),
	getComponents: () => ({ meta: { components: [] } }),
	getComponentSets: () => ({ meta: { component_sets: [] } }),
	getImages: () => ({ images: {} }),
	getFileVersions: () => ({ versions: [], pagination: { prev_page: null, next_page: null } }),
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
				return answer(...args);
			};
		},
	},
);

const targetNotConnectedMessage = (k: string) =>
	`File ${k} is not connected to the ${PLUGIN_NAME} plugin, so nothing was sent.`;

const fakeWsServer = {
	isClientConnected: () => true,
	isStarted: () => true,
	getActiveFileKey: () => "A",
	getConnectedFileInfo: () => ({ fileKey: "A", fileName: "A" }),
	getConnectedFiles: () => connected,
	getCurrentSelection: (k?: string) => SELECTIONS[k ?? "A"] ?? null,
	getMetadataChanges: () => [],
	getFileEditorType: (fileKey?: string) => (fileKey === undefined || fileKey === "A" || fileKey === "D" ? "figma" : undefined),
	shareRead: (_key: string, read: () => Promise<unknown>) => read(),
	forgetSharedReads: () => {},
	targetNotConnectedMessage,
	sendCommand: async (method: string, _params?: unknown, _timeoutMs?: number, target?: string) => {
		const refused = target !== undefined && !connected.some((f) => f.fileKey === target);
		sent.push({ method, to: target ?? null, refused });
		if (refused) throw new Error(targetNotConnectedMessage(target as string));
		return {
			success: true,
			data: {
				variables: [],
				variableCollections: [],
				components: [{ key: "k-chip", nodeId: "1:1", name: "Chip", width: 80, height: 32 }],
				componentSets: [],
			},
			variables: [],
			variableCollections: [],
			component: { id: "1:1", name: "Chip", type: "COMPONENT", description: "", annotations: [] },
		};
	},
};

async function main(): Promise<void> {
	const instance = new LocalFigmaConsoleMCP() as unknown as {
		wsServer: unknown;
		figmaAPI: unknown;
		manifestCache: { invalidateAll(): void; get(fileKey: string): unknown };
		createRequestServer(t: "stdio" | "http"): { _registeredTools: Tools };
	};
	instance.wsServer = fakeWsServer;
	instance.figmaAPI = fakeFigmaAPI;
	const out: Record<string, Record<string, CaseResult>> = {};
	for (const transport of ["stdio", "http"] as const) {
		const tools = instance.createRequestServer(transport)._registeredTools;
		out[transport] = {};
		const run = async (tool: string, args: Record<string, unknown>): Promise<CaseResult> => {
			const registered = tools[tool];
			if (!registered) throw new Error(`${tool} is not registered on the ${transport} server`);
			sent = [];
			rest = [];
			const parsed = await registered.inputSchema.parseAsync(args);
			const r = await registered.executor(parsed, {});
			return { sent: [...sent], isError: r.isError === true, text: r.content[0].text, rest: [...rest] };
		};
		for (const c of CASES) {
			// Past versions are cached per process: start each case without
			// them, so its REST calls show which file it read. The manifest
			// cache likewise, so each case builds its own manifest.
			_clearVersionSnapshotCacheForTesting();
			instance.manifestCache.invalidateAll();
			out[transport][c.name] = await run(c.tool, c.args);
		}

		// D's manifest is cached, then D closes: the same call is refused, not
		// answered from the cache.
		instance.manifestCache.invalidateAll();
		const summaryD = { fileKey: "D" };
		const first = await run("figma_get_design_system_summary", summaryD);
		if (first.isError || !instance.manifestCache.get("D")) {
			throw new Error(`summary:D-closed: the first call didn't cache D's manifest: ${first.text}`);
		}
		try {
			connected = FILES.filter((f) => f.fileKey !== "D");
			out[transport]["summary:D-closed"] = await run("figma_get_design_system_summary", summaryD);
		} finally {
			connected = [...FILES];
		}

		// Review Focus 3 through the tools: D's cached manifest isn't served to a
		// call on the active file A, and a forced refresh of D keeps A's entry.
		instance.manifestCache.invalidateAll();
		const dFirst = await run("figma_get_design_system_summary", summaryD);
		if (dFirst.isError || !instance.manifestCache.get("D")) {
			throw new Error(`summary:D-then-active: the first call didn't cache D's manifest: ${dFirst.text}`);
		}
		out[transport]["summary:D-then-active"] = await run("figma_get_design_system_summary", {});
		out[transport]["summary:D-force-refresh"] = await run("figma_get_design_system_summary", { fileKey: "D", forceRefresh: true });
		out[transport]["summary:active-after-D-refresh"] = await run("figma_get_design_system_summary", {});

		// With no WebSocket server at all, a named file is refused too.
		const ws = instance.wsServer;
		try {
			instance.wsServer = null;
			out[transport]["summary:no-server"] = await run("figma_get_design_system_summary", summaryD);
		} finally {
			instance.wsServer = ws;
		}
	}
	process.stdout.write(JSON.stringify(out) + "\n", () => process.exit(0));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
