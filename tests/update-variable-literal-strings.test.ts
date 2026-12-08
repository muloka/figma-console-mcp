/**
 * The plugin's UPDATE_VARIABLE can keep a "VariableID:" string as text on a
 * STRING variable when the caller sets literalStrings. The 0.6.6 server never
 * sends the flag; this is the plugin-side hook for a later server.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PLUGIN_DIR = join(__dirname, "..", "figma-desktop-bridge");
const codeJs = readFileSync(join(PLUGIN_DIR, "code.js"), "utf8");
const uiHtml = readFileSync(join(PLUGIN_DIR, "ui.html"), "utf8");

const START = "else if (msg.type === 'UPDATE_VARIABLE')";
const handlerStart = codeJs.indexOf(START);
const handlerSlice = codeJs.slice(
	handlerStart,
	codeJs.indexOf("else if (msg.type ===", handlerStart + 1),
);

async function runHandler(
	resolvedType: string,
	value: unknown,
	literalStrings?: boolean,
	hexToFigmaRGB: (v: unknown) => unknown = (v) => v,
) {
	const setValueForMode = jest.fn();
	const postMessage = jest.fn();
	const figma = {
		variables: {
			getVariableByIdAsync: async () => ({ resolvedType, setValueForMode }),
		},
		ui: { postMessage },
	};
	const msg: Record<string, unknown> = {
		type: "UPDATE_VARIABLE",
		requestId: "r1",
		variableId: "V",
		modeId: "M",
		value,
	};
	if (literalStrings !== undefined) msg.literalStrings = literalStrings;
	const run = new Function(
		"msg",
		"figma",
		"hexToFigmaRGB",
		"serializeVariable",
		"return (async () => { if (false) {} " + handlerSlice + " })();",
	);
	await run(msg, figma, hexToFigmaRGB, (v: unknown) => v);
	expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
	return setValueForMode;
}

const ALIAS = { type: "VARIABLE_ALIAS", id: "VariableID:1:2" };

describe("UPDATE_VARIABLE literalStrings (plugin handler)", () => {
	it("finds the handler", () => {
		expect(handlerStart).toBeGreaterThan(-1);
	});

	it("a STRING variable with literalStrings keeps a VariableID: string as text", async () => {
		const set = await runHandler("STRING", "VariableID:1:2", true);
		expect(set).toHaveBeenCalledWith("M", "VariableID:1:2");
	});

	it("without the flag it still becomes an alias", async () => {
		const set = await runHandler("STRING", "VariableID:1:2");
		expect(set).toHaveBeenCalledWith("M", ALIAS);
	});

	it("the flag doesn't affect COLOR", async () => {
		const set = await runHandler("COLOR", "VariableID:1:2", true);
		expect(set).toHaveBeenCalledWith("M", ALIAS);
	});

	it("an alias object passes through with the flag", async () => {
		const set = await runHandler("STRING", { ...ALIAS }, true);
		expect(set).toHaveBeenCalledWith("M", ALIAS);
	});

	it("a plain string on a STRING variable with the flag is set as it is", async () => {
		const set = await runHandler("STRING", "hello", true);
		expect(set).toHaveBeenCalledWith("M", "hello");
	});

	it("a COLOR variable without the flag converts a hex string with hexToFigmaRGB", async () => {
		const rgb = { r: 1, g: 0, b: 0 };
		const hexToFigmaRGB = jest.fn((_v: unknown) => rgb);
		const set = await runHandler("COLOR", "#FF0000", undefined, hexToFigmaRGB);
		expect(hexToFigmaRGB).toHaveBeenCalledWith("#FF0000");
		expect(set).toHaveBeenCalledWith("M", rgb);
	});
});

describe("UPDATE_VARIABLE literalStrings (ui.html relay)", () => {
	function relay() {
		const defStart = uiHtml.indexOf("window.updateVariable = ");
		expect(defStart).toBeGreaterThan(-1);
		const defEnd = uiHtml.indexOf("\n    };", defStart);
		const definition = uiHtml.slice(defStart, defEnd + "\n    };".length);

		const entryStart = uiHtml.indexOf("'UPDATE_VARIABLE': function(params)");
		expect(entryStart).toBeGreaterThan(-1);
		const entry = uiHtml.slice(entryStart, uiHtml.indexOf("\n", entryStart)).replace(/,\s*$/, "");

		const calls: unknown[][] = [];
		const window: Record<string, any> = {
			sendPluginCommand: (...args: unknown[]) => {
				calls.push(args);
				return Promise.resolve({ success: true });
			},
		};
		const table = new Function(
			"window",
			definition + "\nreturn {" + entry + "};",
		)(window);
		return { call: table.UPDATE_VARIABLE as (p: Record<string, unknown>) => Promise<unknown>, calls };
	}

	it("the relay forwards literalStrings", async () => {
		const { call, calls } = relay();
		const base = { variableId: "V", modeId: "M", value: "VariableID:1:2" };
		await call({ ...base, literalStrings: true });
		await call(base);
		expect(calls[0]).toEqual(["UPDATE_VARIABLE", { ...base, literalStrings: true }]);
		expect(calls[1]).toEqual(["UPDATE_VARIABLE", { ...base, literalStrings: false }]);
	});
});
