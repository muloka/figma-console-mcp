/**
 * The plugin's GET_FILE_INFO handshake carries the current selection, so the
 * server knows what is selected from the moment a file connects. These tests
 * run the real `selection-snapshot` section and the GET_FILE_INFO handler
 * from code.js against a fake `figma`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sliceSection } from "./helpers/plugin-sections";

const codeJs = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "code.js"), "utf8");

const snapshotSource = sliceSection(codeJs, "selection-snapshot", "code.js");
const START = "else if (msg.type === 'GET_FILE_INFO')";
const handlerStart = codeJs.indexOf(START);
const handlerSlice = codeJs.slice(handlerStart, codeJs.indexOf("else if (msg.type ===", handlerStart + 1));

type Fake = Record<string, any>;

function frame(id: string, extra: Fake = {}): Fake {
	return { id, name: `Frame ${id}`, type: "FRAME", width: 100, height: 50, ...extra };
}

function run(selection: Fake[] | (() => Fake[])) {
	const postMessage = jest.fn();
	const currentPage: Fake = { name: "Reference", id: "0:1" };
	Object.defineProperty(currentPage, "selection", {
		get: typeof selection === "function" ? selection : () => selection,
	});
	const figma = {
		currentPage,
		root: { name: "My File" },
		fileKey: "abc",
		ui: { postMessage },
	};
	const handler = new Function(
		"msg",
		"figma",
		"PLUGIN_VERSION",
		"FORK_PLUGIN_REVISION",
		"__editorType",
		snapshotSource +
			"\nreturn (async () => { if (false) {} " +
			handlerSlice +
			" })();",
	);
	return handler({ type: "GET_FILE_INFO", requestId: "r1" }, figma, "9.9.9", 77, "figma").then(() => {
		expect(postMessage).toHaveBeenCalledTimes(1);
		return postMessage.mock.calls[0][0];
	});
}

describe("GET_FILE_INFO selection snapshot", () => {
	it("GET_FILE_INFO carries the selection", async () => {
		const reply = await run([frame("1:1"), frame("1:2", { width: 7, height: 9 })]);
		expect(reply.success).toBe(true);
		const info = reply.fileInfo;
		expect(info.selection.nodes).toEqual([
			{ id: "1:1", name: "Frame 1:1", type: "FRAME", width: 100, height: 50 },
			{ id: "1:2", name: "Frame 1:2", type: "FRAME", width: 7, height: 9 },
		]);
		expect(info.selection.count).toBe(2);
		expect(info.selection.page).toBe("Reference");
		expect(typeof info.selection.timestamp).toBe("number");
		expect(info.selectionCount).toBe(2);
		expect(info.forkPluginRevision).toBe(77);
	});

	it("a node that throws is skipped", async () => {
		const bad = frame("1:2");
		Object.defineProperty(bad, "name", {
			get() {
				throw new Error("does not exist");
			},
		});
		const reply = await run([frame("1:1"), bad, frame("1:3")]);
		expect(reply.success).toBe(true);
		expect(reply.fileInfo.selection.nodes.map((n: Fake) => n.id)).toEqual(["1:1", "1:3"]);
		expect(reply.fileInfo.selection.count).toBe(3);
	});

	it("at most 50 nodes are listed", async () => {
		const many = Array.from({ length: 60 }, (_, i) => frame(`1:${i}`));
		const reply = await run(many);
		expect(reply.fileInfo.selection.nodes).toHaveLength(50);
		expect(reply.fileInfo.selection.count).toBe(60);
	});

	it("a selection that can't be read still sends the file info", async () => {
		const reply = await run(() => {
			throw new Error("selection unavailable");
		});
		expect(reply.success).toBe(true);
		expect("selection" in reply.fileInfo).toBe(false);
		expect(reply.fileInfo.selectionCount).toBe(0);
		expect(reply.fileInfo.fileName).toBe("My File");
	});
});

describe("selectionchange listener", () => {
	it("the selectionchange listener is registered at load", () => {
		const needle = "figma.on('selectionchange'";
		const first = codeJs.indexOf(needle);
		expect(first).toBeGreaterThan(-1);
		expect(codeJs.indexOf(needle, first + 1)).toBe(-1);
		const loadAll = codeJs.indexOf("figma.loadAllPagesAsync().then(");
		expect(loadAll).toBeGreaterThan(-1);
		expect(first).toBeLessThan(loadAll);
		const block = codeJs.slice(loadAll, codeJs.indexOf(".catch(", loadAll));
		expect(block).not.toContain("selectionchange");
	});
});

describe("currentpagechange listener", () => {
	it("the currentpagechange listener is registered at load", () => {
		const needle = "figma.on('currentpagechange'";
		const first = codeJs.indexOf(needle);
		expect(first).toBeGreaterThan(-1);
		expect(codeJs.indexOf(needle, first + 1)).toBe(-1);
		const loadAll = codeJs.indexOf("figma.loadAllPagesAsync().then(");
		expect(loadAll).toBeGreaterThan(-1);
		expect(first).toBeLessThan(loadAll);
		const block = codeJs.slice(loadAll, codeJs.indexOf(".catch(", loadAll));
		expect(block).not.toContain("currentpagechange");
	});
});
