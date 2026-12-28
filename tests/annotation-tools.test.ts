/**
 * Annotation tools: the "requires the plugin" hint is added only when no plugin
 * is connected (#35). A timeout or any other failure leaves it out.
 */

import { asRegisterTool } from "./helpers/as-register-tool";
import { fakeSlots } from "./helpers/fake-slots";
import { joinedTools } from "./helpers/joined-tools";
import { cleanAnnotations, registerAnnotationTools, isNoPluginError } from "../src/core/annotation-tools";

jest.mock("../src/core/logger", () => {
	const quiet = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
	return { createChildLogger: () => quiet, logger: quiet };
});

function createMockServer() {
	const tools: Record<string, (args: any) => Promise<any>> = {};
	return {
		registerTool: jest.fn(
			asRegisterTool((name: string, _description: string, _schema: any, handler: any) => {
				tools[name] = handler;
			}),
		),
		call: (name: string, args: any = {}) => tools[name](args),
	};
}

const TIMEOUT = "WebSocket command GET_ANNOTATIONS timed out after 10000ms";
const NO_CLIENT = "No WebSocket client connected. Make sure the Toko Relay plugin is open in Figma.";

describe("isNoPluginError", () => {
	it.each([
		["no active file", new Error("No active file connected. Make sure the Toko Relay plugin is open in Figma.")],
		["no client", new Error(NO_CLIENT)],
		["file not connected", new Error("File K is not connected to the Toko Relay plugin, so nothing was sent.")],
		["held pin", new Error('The pinned file "Deck" (K) isn\'t connected, so this wasn\'t sent to another file.')],
		["disconnected", new Error("WebSocket client disconnected")],
		["cannot connect", new Error("Cannot connect to Figma Desktop.\n\nTo fix this, open the plugin.")],
		["connectionError set", Object.assign(new Error("anything"), { connectionError: { code: "x" } })],
	])("is true for %s", (_name, err) => {
		expect(isNoPluginError(err)).toBe(true);
	});

	it("is true for a plain string carrying one of the messages", () => {
		expect(isNoPluginError(NO_CLIENT)).toBe(true);
	});

	it.each([
		["a server timeout", new Error(TIMEOUT)],
		["a plugin error", new Error("Node not found: 1:2")],
		["nothing", undefined],
		["null", null],
	])("is false for %s", (_name, err) => {
		expect(isNoPluginError(err)).toBe(false);
	});
});

const TOOLS: Array<[string, string, string, any]> = [
	["figma_get_annotations", "getAnnotations", "Annotations require", { nodeId: "1:2" }],
	["figma_set_annotations", "setAnnotations", "Annotations require", { nodeId: "1:2", annotations: [] }],
	["figma_get_annotation_categories", "getAnnotationCategories", "Annotation categories require", {}],
];

describe.each(TOOLS)("%s", (tool, method, hintStart, args) => {
	async function run(getDesktopConnector: () => Promise<any>) {
		const server = createMockServer();
		registerAnnotationTools(server as any, getDesktopConnector);
		const res = await server.call(tool, args);
		expect(res.isError).toBe(true);
		return JSON.parse(res.content[0].text);
	}

	it("leaves the hint out when the command timed out", async () => {
		const body = await run(async () => ({ [method]: jest.fn().mockRejectedValue(new Error(TIMEOUT)) }));
		expect(body.message).toContain(TIMEOUT);
		expect(body).not.toHaveProperty("hint");
	});

	it("gives the hint when no plugin client is connected", async () => {
		const body = await run(async () => ({ [method]: jest.fn().mockRejectedValue(new Error(NO_CLIENT)) }));
		expect(body.hint).toContain(hintStart);
		expect(body.hint).toContain("plugin to be running in Figma");
	});

	it("gives the hint when getDesktopConnector throws a connectionError", async () => {
		const body = await run(async () => {
			throw Object.assign(new Error("boom"), { connectionError: { code: "no_plugin" } });
		});
		expect(body.hint).toContain(hintStart);
	});
});

describe("figma_get_annotations' reply goes back in as it is", () => {
	/** Figma gives both labels on a read, and refuses both on a write. */
	async function start() {
		const file = fakeSlots();
		const layer = file.rect("Box");
		let kept: any[] = [];
		Object.defineProperty(layer, "annotations", {
			get: () => kept.map((a) => ({ label: a.label ?? a.labelMarkdown?.replaceAll("*", "") ?? "", labelMarkdown: a.labelMarkdown ?? a.label ?? "", ...(a.properties && { properties: a.properties }) })),
			set: (value: any[]) => {
				for (const a of value) if (a.label !== undefined && a.labelMarkdown !== undefined) throw new Error("Only one of label or labelMarkdown should be given.");
				kept = value;
			},
		});
		layer.annotations = [{ labelMarkdown: "**Slow** fade", properties: [{ type: "fills" }] }, { label: "Plain" }, { properties: [{ type: "width" }] }];
		const { call } = await joinedTools(file.figma);
		const read = async () => (await call("figma_get_annotations", { nodeId: layer.id })).annotations;
		return { layer, read, set: (args: Record<string, unknown>) => call("figma_set_annotations", { nodeId: layer.id, ...args }) };
	}
	it.each([["a list", (v: unknown) => v], ["JSON text", (v: unknown) => JSON.stringify(v)]])("as %s", async (_name, form) => {
		const t = await start();
		const before = await t.read();
		expect(await t.set({ annotations: form(before) })).toMatchObject({ isError: false, annotationCount: 3 });
		expect(await t.read()).toEqual(before);
	});
	it("appended", async () => {
		const t = await start();
		const before = await t.read();
		expect(await t.set({ annotations: [before[0]], mode: "append" })).toMatchObject({ isError: false, annotationCount: 4 });
		expect((await t.read())[3]).toEqual(before[0]);
	});
	it("a new label needs the old labelMarkdown left out", async () => {
		const t = await start();
		const [first] = await t.read();
		await t.set({ annotations: [{ ...first, label: "Fast" }] });
		expect((await t.read())[0].labelMarkdown).toBe("**Slow** fade");
		await t.set({ annotations: [{ ...first, label: "Fast", labelMarkdown: null }] });
		expect((await t.read())[0].label).toBe("Fast");
	});
});

describe("cleanAnnotations", () => {
	it.each<[string, unknown, unknown]>([
		["both labels", [{ label: "a", labelMarkdown: "**a**" }], [{ labelMarkdown: "**a**" }]],
		["an empty labelMarkdown", [{ label: "a", labelMarkdown: "" }], [{ label: "a", labelMarkdown: "" }]],
		["null", [{ label: "a", labelMarkdown: null, properties: null, categoryId: null }], [{ label: "a" }]],
		["what isn't an annotation", [null, 3, ["x"]], [null, 3, ["x"]]],
		["what isn't a list", { label: null }, { label: null }],
	])("%s", (_name, given, expected) => {
		expect(cleanAnnotations(given)).toEqual(expected);
	});
});
