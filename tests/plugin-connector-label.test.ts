import { nodeCases, runHandler } from "./helpers/plugin-handlers";

function setup(loadFontAsync: jest.Mock) {
	const document = { type: "DOCUMENT", removed: false, parent: null };
	const page = { type: "PAGE", removed: false, parent: document };
	const endpoint = (id: string) => ({ ...nodeCases("SHAPE_WITH_TEXT", id).live.node, parent: page });
	const connector = {
		id: "9:1",
		type: "CONNECTOR",
		name: "Connector",
		text: { fontName: { family: "", style: "" }, characters: "" },
		remove: jest.fn(),
	};
	const figma = {
		getNodeByIdAsync: async (id: string) => endpoint(id),
		createConnector: () => connector,
		loadFontAsync,
	};
	return { connector, figma };
}

const msg = { startNodeId: "1:1", endNodeId: "1:2", label: "hello" };
const globals = { __editorType: "figjam" };

describe("CREATE_CONNECTOR label", () => {
	it("loads Inter Medium and sets the label", async () => {
		const loadFontAsync = jest.fn(async () => {});
		const { connector, figma } = setup(loadFontAsync);
		const sent = await runHandler("CREATE_CONNECTOR", { msg, figma, globals });
		expect(sent[0].success).toBe(true);
		expect(loadFontAsync).toHaveBeenCalledTimes(1);
		expect(loadFontAsync).toHaveBeenCalledWith({ family: "Inter", style: "Medium" });
		expect(connector.text.characters).toBe("hello");
		expect(connector.text.fontName).toEqual({ family: "", style: "" });
	});

	it("a failed label removes the connector", async () => {
		const loadFontAsync = jest.fn(async () => {
			throw new Error("font failed");
		});
		const { connector, figma } = setup(loadFontAsync);
		const sent = await runHandler("CREATE_CONNECTOR", { msg, figma, globals });
		expect(sent[0].success).toBe(false);
		expect(sent[0].error).toMatch(/\(partially-created node was removed\)$/);
		expect(connector.remove).toHaveBeenCalledTimes(1);
	});
});
