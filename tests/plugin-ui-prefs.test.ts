/**
 * The plugin remembers whether its window is minimized, in
 * figma.clientStorage under one key. code.js answers GET_UI_PREFS and stores
 * SET_UI_PREFS; these tests run each handler for real against a fake figma.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PLUGIN_DIR = join(__dirname, "..", "figma-desktop-bridge");
const codeJs = readFileSync(join(PLUGIN_DIR, "code.js"), "utf8");

function handlerSlice(type: string): string {
	const start = codeJs.indexOf(`else if (msg.type === '${type}')`);
	if (start < 0) throw new Error(`code.js has no ${type} handler`);
	const end = codeJs.indexOf("else if (msg.type ===", start + 1);
	return codeJs.slice(start, end);
}

function fakeFigma() {
	return {
		clientStorage: { getAsync: jest.fn(), setAsync: jest.fn() },
		ui: { postMessage: jest.fn() },
	};
}

function run(type: string, msg: Record<string, unknown>, figma: ReturnType<typeof fakeFigma>): Promise<void> {
	const fn = new Function(
		"msg",
		"figma",
		"return (async () => { if (false) {} " + handlerSlice(type) + " })();",
	);
	return fn(msg, figma);
}

describe("window setting (code.js)", () => {
	let warn: jest.SpyInstance;
	beforeEach(() => {
		warn = jest.spyOn(console, "warn").mockImplementation(() => {});
	});
	afterEach(() => {
		warn.mockRestore();
	});

	it("a stored minimized window reopens minimized", async () => {
		const figma = fakeFigma();
		figma.clientStorage.getAsync.mockResolvedValue(true);
		await run("GET_UI_PREFS", { type: "GET_UI_PREFS" }, figma);
		expect(figma.clientStorage.getAsync).toHaveBeenCalledWith("uiMinimized");
		expect(figma.ui.postMessage).toHaveBeenCalledWith({ type: "UI_PREFS", minimized: true });
	});

	it("nothing stored opens normal", async () => {
		const figma = fakeFigma();
		figma.clientStorage.getAsync.mockResolvedValue(undefined);
		await run("GET_UI_PREFS", { type: "GET_UI_PREFS" }, figma);
		expect(figma.ui.postMessage).toHaveBeenCalledWith({ type: "UI_PREFS", minimized: false });
	});

	it("a storage error opens normal", async () => {
		const figma = fakeFigma();
		figma.clientStorage.getAsync.mockRejectedValue(new Error("storage unavailable"));
		await run("GET_UI_PREFS", { type: "GET_UI_PREFS" }, figma);
		expect(figma.ui.postMessage).toHaveBeenCalledWith({ type: "UI_PREFS", minimized: false });
	});

	it("minimizing is remembered", async () => {
		const figma = fakeFigma();
		figma.clientStorage.setAsync.mockResolvedValue(undefined);
		await run("SET_UI_PREFS", { type: "SET_UI_PREFS", minimized: true }, figma);
		expect(figma.clientStorage.setAsync).toHaveBeenCalledWith("uiMinimized", true);
		expect(figma.ui.postMessage).not.toHaveBeenCalled();
	});

	it("a failed write doesn't throw", async () => {
		const figma = fakeFigma();
		figma.clientStorage.setAsync.mockRejectedValue(new Error("quota"));
		await expect(run("SET_UI_PREFS", { type: "SET_UI_PREFS", minimized: false }, figma)).resolves.toBeUndefined();
		expect(figma.clientStorage.setAsync).toHaveBeenCalledWith("uiMinimized", false);
		expect(warn).toHaveBeenCalled();
		expect(figma.ui.postMessage).not.toHaveBeenCalled();
	});
});
