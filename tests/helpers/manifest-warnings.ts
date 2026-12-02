/**
 * Drives figma_get_component_details and figma_get_token_values on a real
 * LocalFigmaConsoleMCP over a fake bridge whose component scan or variable read
 * fails, and prints each reply. Executed via `tsx` from Jest.
 */
import { LocalFigmaConsoleMCP } from "../../src/local.js";

type Registered = { executor: (args: unknown, ctx: unknown) => Promise<unknown> };
type Internals = {
	wsServer: unknown;
	server: { _registeredTools: Record<string, Registered> };
	registerTools(): void;
};
type Reply = { content: { text: string }[]; isError?: boolean };

const BUTTON = { key: "k1", nodeId: "1:1", name: "Button", width: 10, height: 10 };

function fakeWsServer(fail: "components" | "variables" | null) {
	return {
		isClientConnected: () => true,
		isStarted: () => true,
		getActiveFileKey: () => "A",
		getConnectedFileInfo: () => ({ fileKey: "A", fileName: "a" }),
		getFileEditorType: () => "figma",
		shareRead: (_key: string, read: () => Promise<unknown>) => read(),
		forgetSharedReads: () => {},
		sendCommand: async (method: string) => {
			if (method === "GET_LOCAL_COMPONENTS") {
				if (fail === "components") throw new Error("scan broke");
				return { success: true, data: { components: [BUTTON], componentSets: [] } };
			}
			if (method === "REFRESH_VARIABLES") {
				if (fail === "variables") throw new Error("vars broke");
				return { success: true, data: { variables: [], variableCollections: [] } };
			}
			throw new Error(`fake bridge: unexpected command ${method}`);
		},
	};
}

async function scenario(fail: "components" | "variables" | null): Promise<unknown> {
	const instance = new LocalFigmaConsoleMCP() as unknown as Internals;
	instance.wsServer = fakeWsServer(fail);
	instance.registerTools();
	const tools = instance.server._registeredTools;
	const details = (await tools.figma_get_component_details.executor({ componentName: "Button" }, {})) as Reply;
	const tokens = (await tools.figma_get_token_values.executor({}, {})) as Reply;
	return {
		details: JSON.parse(details.content[0].text),
		detailsIsError: details.isError === true,
		tokens: JSON.parse(tokens.content[0].text),
	};
}

async function main(): Promise<void> {
	const result = {
		componentsFail: await scenario("components"),
		variablesFail: await scenario("variables"),
		ok: await scenario(null),
	};
	process.stdout.write(JSON.stringify(result) + "\n", () => process.exit(0));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
