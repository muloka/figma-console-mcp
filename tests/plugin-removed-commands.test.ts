/**
 * Commands and wrappers the fork deleted, kept out on purpose:
 *  - SET_NODE_FILLS / SET_NODE_STROKES (#43): figma_set_fills and
 *    figma_set_strokes run as scripts (src/core/paint-scripts.ts) since 0.6.9,
 *    and the plugin handlers still had the rebinding bug.
 *  - ui.html's window.getAnnotations / setAnnotations /
 *    getAnnotationCategories (#35): the method table calls the plugin
 *    directly, so nothing used them.
 * Upstream still has all of these, so a cherry-pick has to leave them out.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocketConnector } from "../src/core/websocket-connector";

const PLUGIN_DIR = join(__dirname, "..", "figma-desktop-bridge");
const codeJs = readFileSync(join(PLUGIN_DIR, "code.js"), "utf8");
const uiHtml = readFileSync(join(PLUGIN_DIR, "ui.html"), "utf8");

describe("removed plugin commands stay removed", () => {
	it("the plugin has no SET_NODE_FILLS or SET_NODE_STROKES", () => {
		for (const word of ["SET_NODE_FILLS", "SET_NODE_STROKES", "setNodeFills", "setNodeStrokes"]) {
			expect({ file: "code.js", word, found: codeJs.includes(word) }).toEqual({ file: "code.js", word, found: false });
			expect({ file: "ui.html", word, found: uiHtml.includes(word) }).toEqual({ file: "ui.html", word, found: false });
		}
	});

	it("ui.html defines no annotation wrappers", () => {
		for (const def of ["window.getAnnotations =", "window.setAnnotations =", "window.getAnnotationCategories ="]) {
			expect({ def, found: uiHtml.includes(def) }).toEqual({ def, found: false });
		}
	});

	it("the connector has no paint commands", () => {
		expect("setNodeFills" in WebSocketConnector.prototype).toBe(false);
		expect("setNodeStrokes" in WebSocketConnector.prototype).toBe(false);
	});
});
