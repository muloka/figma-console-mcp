/**
 * Drives the four design-system manifest tools (figma_search_components,
 * figma_get_component_details, figma_get_token_values and
 * figma_get_design_system_summary) on a real LocalFigmaConsoleMCP over a fake
 * bridge whose component scan or variable read can fail, and prints each
 * reply's parsed body and isError. Each call runs on a fresh server, so none is
 * answered from another call's cached manifest. Each scenario also lists the
 * commands it sent. Executed via `tsx` from Jest.
 *
 * The helper calls each executor with its arguments as given, without the
 * schema's defaults, so token values is asked for `type: "all"` explicitly.
 */
import { LocalFigmaConsoleMCP } from "../../src/local.js";

type Registered = { executor: (args: unknown, ctx: unknown) => Promise<unknown> };
type Internals = {
	wsServer: unknown;
	server: { _registeredTools: Record<string, Registered> };
	registerTools(): void;
};
type Reply = { content: { text: string }[]; isError?: boolean };
type Scenario = "componentsFail" | "variablesFail" | "bothFail" | "ok" | "emptyScan" | "figjam";

const BUTTON = { key: "k1", nodeId: "1:1", name: "Button", width: 10, height: 10 };
const SPACING_SM = {
	id: "V1",
	name: "spacing/sm",
	resolvedType: "FLOAT",
	variableCollectionId: "C1",
	valuesByMode: { m1: 8 },
};
const SPACING = { id: "C1", name: "Spacing", modes: [{ modeId: "m1", name: "Default" }], defaultModeId: "m1" };

/**
 * The bridge for one scenario. `figjam` makes the active file a FigJam board,
 * so readVariables answers empty without sending anything.
 */
function fakeWsServer(scenario: Scenario, sent: string[]) {
	const componentsFail = scenario === "componentsFail" || scenario === "bothFail";
	const variablesFail = scenario === "variablesFail" || scenario === "bothFail";
	return {
		isClientConnected: () => true,
		isStarted: () => true,
		getActiveFileKey: () => "A",
		getConnectedFileInfo: () => ({ fileKey: "A", fileName: "a" }),
		getFileEditorType: () => (scenario === "figjam" ? "figjam" : "figma"),
		shareRead: (_key: string, read: () => Promise<unknown>) => read(),
		forgetSharedReads: () => {},
		sendCommand: async (method: string) => {
			sent.push(method);
			if (method === "GET_LOCAL_COMPONENTS") {
				if (componentsFail) throw new Error("scan broke");
				const components = scenario === "emptyScan" ? [] : [BUTTON];
				return { success: true, data: { components, componentSets: [] } };
			}
			if (method === "REFRESH_VARIABLES") {
				if (variablesFail) throw new Error("vars broke");
				return { success: true, data: { variables: [SPACING_SM], variableCollections: [SPACING] } };
			}
			throw new Error(`fake bridge: unexpected command ${method}`);
		},
	};
}

/** One tool call on a fresh server over the scenario's bridge. */
async function call(
	scenario: Scenario,
	sent: string[],
	tool: string,
	args: Record<string, unknown>,
): Promise<{ body: Record<string, unknown>; isError: boolean }> {
	const instance = new LocalFigmaConsoleMCP() as unknown as Internals;
	instance.wsServer = fakeWsServer(scenario, sent);
	instance.registerTools();
	const reply = (await instance.server._registeredTools[tool].executor(args, {})) as Reply;
	return { body: JSON.parse(reply.content[0].text), isError: reply.isError === true };
}

async function scenario(name: Scenario): Promise<Record<string, unknown>> {
	const sent: string[] = [];
	const out: Record<string, unknown> = {
		search: await call(name, sent, "figma_search_components", { query: "Button" }),
		details: await call(name, sent, "figma_get_component_details", { componentName: "Button" }),
		tokens: await call(name, sent, "figma_get_token_values", { type: "all" }),
		summary: await call(name, sent, "figma_get_design_system_summary", {}),
	};
	if (name === "ok") {
		out.searchNope = await call(name, sent, "figma_search_components", { query: "Nope" });
		out.detailsNope = await call(name, sent, "figma_get_component_details", { componentName: "Nope" });
	}
	out.sent = sent;
	return out;
}

async function main(): Promise<void> {
	const result: Record<string, unknown> = {};
	for (const name of ["componentsFail", "variablesFail", "bothFail", "ok", "emptyScan", "figjam"] as const) {
		result[name] = await scenario(name);
	}
	process.stdout.write(JSON.stringify(result) + "\n", () => process.exit(0));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
