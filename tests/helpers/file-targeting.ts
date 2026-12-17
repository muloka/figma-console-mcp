/**
 * Builds the real stdio and HTTP servers over a fake bridge and prints, for
 * each case, the commands the tool sent and where it sent them. The bridge has
 * two design files, A (active) and D, both connected. Any other file key is
 * not connected, so a command aimed at it is refused.
 *
 * Each case's arguments go through the tool's inputSchema first, as the SDK's
 * validateToolInput does, so an argument the schema lacks fails the run.
 *
 * Executed via `tsx` from Jest, like editor-guards.ts.
 */
import { LocalFigmaConsoleMCP } from "../../src/local.js";
import { PLUGIN_NAME } from "../../src/core/plugin-name.js";

type Registered = {
	inputSchema: { parseAsync(args: unknown): Promise<unknown> };
	executor: (args: unknown, ctx: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
};
type Tools = Record<string, Registered>;
type Sent = { method: string; to: string | null; refused: boolean };
type CaseResult = { sent: Sent[]; isError: boolean; text: string };
type Case = { name: string; tool: string; args: Record<string, unknown> };

const FILES = [
	{ fileKey: "A", fileName: "A", isActive: true },
	{ fileKey: "D", fileName: "D", isActive: false },
	{ fileKey: "E", fileName: "E", isActive: false },
];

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

const CASES: Case[] = [];
for (const [tool, args] of Object.entries(FILE_KEY_ARGS)) {
	CASES.push({ name: `${tool}:D`, tool, args: { ...args, fileKey: "D" } });
	CASES.push({ name: `${tool}:active`, tool, args });
	CASES.push({ name: `${tool}:Z`, tool, args: { ...args, fileKey: "Z" } });
}

CASES.push(
	{ name: "selection:D", tool: "figma_get_selection", args: { fileKey: "D" } },
	{ name: "selection:D:verbose", tool: "figma_get_selection", args: { fileKey: "D", verbose: true } },
	{ name: "selection:active:verbose", tool: "figma_get_selection", args: { verbose: true } },
	{ name: "selection:empty-key", tool: "figma_get_selection", args: { fileKey: "" } },
	{ name: "selection:Z", tool: "figma_get_selection", args: { fileKey: "Z" } },
	{ name: "selection:E", tool: "figma_get_selection", args: { fileKey: "E" } },
);

let sent: Sent[] = [];

const targetNotConnectedMessage = (k: string) =>
	`File ${k} is not connected to the ${PLUGIN_NAME} plugin, so nothing was sent.`;

const fakeWsServer = {
	isClientConnected: () => true,
	isStarted: () => true,
	getActiveFileKey: () => "A",
	getConnectedFileInfo: () => ({ fileKey: "A", fileName: "A" }),
	getConnectedFiles: () => FILES,
	getCurrentSelection: (k?: string) => SELECTIONS[k ?? "A"] ?? null,
	getFileEditorType: (fileKey?: string) => (fileKey === undefined || fileKey === "A" || fileKey === "D" ? "figma" : undefined),
	shareRead: (_key: string, read: () => Promise<unknown>) => read(),
	forgetSharedReads: () => {},
	targetNotConnectedMessage,
	sendCommand: async (method: string, _params?: unknown, _timeoutMs?: number, target?: string) => {
		const refused = target !== undefined && !FILES.some((f) => f.fileKey === target);
		sent.push({ method, to: target ?? null, refused });
		if (refused) throw new Error(targetNotConnectedMessage(target as string));
		return {
			success: true,
			data: { variables: [], variableCollections: [] },
			variables: [],
			variableCollections: [],
			component: { id: "1:1", name: "Chip", type: "COMPONENT", description: "", annotations: [] },
		};
	},
};

async function main(): Promise<void> {
	const instance = new LocalFigmaConsoleMCP() as unknown as {
		wsServer: unknown;
		createRequestServer(t: "stdio" | "http"): { _registeredTools: Tools };
	};
	instance.wsServer = fakeWsServer;
	const out: Record<string, Record<string, CaseResult>> = {};
	for (const transport of ["stdio", "http"] as const) {
		const tools = instance.createRequestServer(transport)._registeredTools;
		out[transport] = {};
		for (const c of CASES) {
			const tool = tools[c.tool];
			if (!tool) throw new Error(`${c.tool} is not registered on the ${transport} server`);
			sent = [];
			const parsed = await tool.inputSchema.parseAsync(c.args);
			const r = await tool.executor(parsed, {});
			out[transport][c.name] = { sent: [...sent], isError: r.isError === true, text: r.content[0].text };
		}
	}
	process.stdout.write(JSON.stringify(out) + "\n", () => process.exit(0));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
