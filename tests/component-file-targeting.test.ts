/**
 * The fileUrl tools read the plugin in the file the URL names, not whichever
 * file is active. Node and variable IDs are unique only within a file, so a
 * read from the active file can return another component's description,
 * annotations or token names for the same ID.
 *
 * figma_get_component builds a reconstruction spec from the REST node tree
 * only: the plugin's component lookup has no geometry.
 */

import { asRegisterTool } from "./helpers/as-register-tool";
import { registerFigmaAPITools } from "../src/core/figma-tools";
import { registerDesignCodeTools } from "../src/core/design-code-tools";
import { FigmaAPI } from "../src/core/figma-api";

const DOC = "DOC";
const ACTIVE = "ACTIVE";
const DOC_URL = `https://www.figma.com/design/${DOC}/Doc`;

const CHIP = {
	id: "1:1",
	name: "Chip",
	type: "COMPONENT",
	absoluteBoundingBox: { x: 0, y: 0, width: 320, height: 48 },
	fills: [{ type: "SOLID", color: { r: 1, g: 0, b: 0 }, boundVariables: { color: { id: "VariableID:1:1" } } }],
	children: [],
};

// Two files on the bridge, each answering for itself with the same IDs.
const FILES: Record<string, { variableName: string; description: string; annotations: Array<{ label: string }> }> = {
	[DOC]: { variableName: "color/danger", description: "The real chip.", annotations: [{ label: "doc note" }] },
	[ACTIVE]: {
		variableName: "WRONG/from-other-file",
		description: "A DIFFERENT component that shares id 1:1.",
		annotations: [{ label: "WRONG note" }],
	},
};

function connectorFor(fileKey: string) {
	const file = FILES[fileKey];
	return {
		readVariables: jest.fn(async () => ({
			success: true,
			timestamp: 1,
			fileKey,
			variables: [{ id: "VariableID:1:1", name: file.variableName }],
			variableCollections: [],
		})),
		getComponentFromPluginUI: jest.fn(async () => ({
			success: true,
			component: { description: file.description, annotations: file.annotations },
		})),
		getAnnotations: jest.fn(async () => ({ data: { annotations: file.annotations } })),
	};
}

function setup(opts: { docConnected?: boolean; noToken?: boolean } = {}) {
	const tools: Record<string, (args: any) => Promise<any>> = {};
	const server = {
		registerTool: jest.fn(
			asRegisterTool((name: string, _description: string, _schema: any, handler: any) => {
				tools[name] = handler;
			}),
		),
	};
	const api = {
		getNodes: jest.fn(async (_fileKey: string, ids: string[]) => ({
			nodes: Object.fromEntries(ids.map((id) => [id, { document: CHIP, components: {}, componentSets: {} }])),
		})),
		getComponentData: jest.fn(async () => ({ document: CHIP })),
		getComponents: jest.fn(async () => ({ meta: { components: [] } })),
		getImages: jest.fn(async () => ({ images: {} })),
	};
	const getFigmaAPI = async () => {
		if (opts.noToken) throw new Error("FIGMA_ACCESS_TOKEN not configured.");
		return api as any;
	};
	const factory = jest.fn(async (fileKey?: string) => {
		if (fileKey === DOC && opts.docConnected === false) throw new Error("File DOC is not connected");
		return connectorFor(fileKey ?? ACTIVE);
	});
	const getCurrentUrl = () => `https://www.figma.com/design/${ACTIVE}/Active`;
	registerFigmaAPITools(server as any, getFigmaAPI, getCurrentUrl, undefined, undefined, factory);
	registerDesignCodeTools(server as any, getFigmaAPI, getCurrentUrl, undefined, undefined, factory);
	return { tools, api, factory };
}

/** The distinct file keys the connector factory was asked for. */
const keysAsked = (factory: jest.Mock) => [...new Set(factory.mock.calls.map((c) => c[0]))];

describe("figma_generate_component_doc reads the plugin in the fileUrl's file", () => {
	it("takes token names, description and annotations from that file while another is active", async () => {
		const { tools, factory } = setup();
		const res = await tools.figma_generate_component_doc({ fileUrl: DOC_URL, nodeId: "1:1", enrich: false });
		const md: string = JSON.parse(res.content[0].text).markdown;
		expect(md).toContain("`color/danger`");
		expect(md).toContain("The real chip.");
		expect(md).toContain("doc note");
		expect(md).not.toContain("WRONG/from-other-file");
		expect(md).not.toContain("DIFFERENT component");
		expect(md).not.toContain("WRONG note");
		expect(keysAsked(factory)).toEqual([DOC]);
	});

	it("writes hex colours, never the active file's names, when that file isn't on the bridge", async () => {
		const { tools, factory } = setup({ docConnected: false });
		const res = await tools.figma_generate_component_doc({ fileUrl: DOC_URL, nodeId: "1:1", enrich: false });
		const md: string = JSON.parse(res.content[0].text).markdown;
		expect(md).toContain("#FF0000");
		expect(md).not.toContain("WRONG/from-other-file");
		expect(md).not.toContain("DIFFERENT component");
		expect(md).not.toContain("WRONG note");
		expect(factory).not.toHaveBeenCalledWith(ACTIVE);
		expect(factory).not.toHaveBeenCalledWith();
		expect(factory).not.toHaveBeenCalledWith(undefined);
	});

	it("a query-form branch URL reads the branch and links to it", async () => {
		const { tools, factory } = setup();
		const branchUrl = `https://www.figma.com/design/MAIN/Doc?branch-id=${DOC}`;
		const res = await tools.figma_generate_component_doc({ fileUrl: branchUrl, nodeId: "1:1", enrich: false });
		const md: string = JSON.parse(res.content[0].text).markdown;
		expect(keysAsked(factory)).toEqual([DOC]);
		expect(md).toContain(`https://www.figma.com/design/MAIN/Doc?branch-id=${DOC}&node-id=1-1`);
		expect(md).not.toContain("https://www.figma.com/design/MAIN/Doc?node-id=");
	});

	it("without fileUrl, reads the file active when the call started, by its key", async () => {
		const { tools, factory } = setup();
		await tools.figma_generate_component_doc({ nodeId: "1:1", enrich: false });
		expect(keysAsked(factory)).toEqual([ACTIVE]);
	});
});

describe("figma_get_component reads the fileUrl's file", () => {
	it("metadata comes from the plugin in that file", async () => {
		const { tools, factory } = setup();
		const res = await tools.figma_get_component({ fileUrl: DOC_URL, nodeId: "1:1" });
		expect(JSON.parse(res.content[0].text).component.description).toBe("The real chip.");
		expect(keysAsked(factory)).toEqual([DOC]);
	});

	it("reconstruction asks the plugin nothing and reads the whole REST subtree", async () => {
		const { tools, api, factory } = setup();
		const res = await tools.figma_get_component({ fileUrl: DOC_URL, nodeId: "1:1", format: "reconstruction" });
		expect(factory).not.toHaveBeenCalled();
		expect(api.getComponentData).toHaveBeenCalledWith(DOC, "1:1", null);
		expect(JSON.parse(res.content[0].text)).toMatchObject({ name: "Chip", width: 320, height: 48 });
	});

	it("without a REST token, says the fileUrl's file isn't connected rather than to open the plugin", async () => {
		const { tools, factory } = setup({ docConnected: false, noToken: true });
		const res = await tools.figma_get_component({ fileUrl: DOC_URL, nodeId: "1:1" });
		expect(res.isError).toBe(true);
		expect(res.content[0].text).toContain("File DOC is not connected");
		expect(res.content[0].text).not.toContain("see logs above");
		expect(res.content[0].text).not.toContain("plugin in Figma Desktop to enable the plugin-based fallback");
		expect(keysAsked(factory)).toEqual([DOC]);
	});

	it("reconstruction without a REST token is an error that says why and what to use", async () => {
		const { tools, factory } = setup({ noToken: true });
		const res = await tools.figma_get_component({ fileUrl: DOC_URL, nodeId: "1:1", format: "reconstruction" });
		expect(res.isError).toBe(true);
		expect(res.content[0].text).toContain("Cannot build a reconstruction spec");
		expect(res.content[0].text).toContain("figma_get_component_for_development_deep");
		expect(factory).not.toHaveBeenCalled();
	});
});

describe("figma_get_component_for_development reads the plugin in the fileUrl's file", () => {
	it("takes annotations and the description from that file", async () => {
		const { tools, factory } = setup();
		const res = await tools.figma_get_component_for_development({ fileUrl: DOC_URL, nodeId: "1:1" });
		const body = JSON.parse(res.content[0].text);
		expect(body.annotations.labels).toEqual([{ text: "doc note" }]);
		expect(body.component.description).toBe("The real chip.");
		expect(keysAsked(factory)).toEqual([DOC]);
	});
});

describe("FigmaAPI.getComponentData", () => {
	it("sends no depth for null, and depth 4 by default", async () => {
		const api = new FigmaAPI({ accessToken: "t" });
		const getNodes = jest.spyOn(api, "getNodes").mockResolvedValue({ nodes: {} });
		await api.getComponentData("k", "1-2", null);
		expect(getNodes).toHaveBeenLastCalledWith("k", ["1:2"], undefined);
		await api.getComponentData("k", "1-2");
		expect(getNodes).toHaveBeenLastCalledWith("k", ["1:2"], { depth: 4 });
	});
});
