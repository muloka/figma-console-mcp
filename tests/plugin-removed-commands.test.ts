/**
 * Commands and wrappers the fork deleted, kept out on purpose:
 *  - SET_NODE_FILLS / SET_NODE_STROKES (#43): figma_set_fills and
 *    figma_set_strokes run as scripts (src/core/paint-scripts.ts) since 0.6.9,
 *    and the plugin handlers still had the rebinding bug.
 *  - ui.html's window.getAnnotations / setAnnotations /
 *    getAnnotationCategories (#35): the method table calls the plugin
 *    directly, so nothing used them.
 *  - the 16 Slides commands (#134): their tools went in 0.6.12, since they
 *    cost upkeep in every release and no use of them turned up. The plugin
 *    still runs in a Slides deck, for figma_execute and the variable tools.
 * Upstream still has all of these, so a cherry-pick has to leave them out.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocketConnector } from "../src/core/websocket-connector";

/** Each Slides command, and the connector method that sent it. */
const SLIDES_COMMANDS = {
	LIST_SLIDES: "listSlides",
	GET_SLIDE_CONTENT: "getSlideContent",
	CREATE_SLIDE: "createSlide",
	DELETE_SLIDE: "deleteSlide",
	DUPLICATE_SLIDE: "duplicateSlide",
	GET_SLIDE_GRID: "getSlideGrid",
	REORDER_SLIDES: "reorderSlides",
	SET_SLIDE_TRANSITION: "setSlideTransition",
	GET_SLIDE_TRANSITION: "getSlideTransition",
	SET_SLIDES_VIEW_MODE: "setSlidesViewMode",
	GET_FOCUSED_SLIDE: "getFocusedSlide",
	FOCUS_SLIDE: "focusSlide",
	SKIP_SLIDE: "skipSlide",
	ADD_TEXT_TO_SLIDE: "addTextToSlide",
	ADD_SHAPE_TO_SLIDE: "addShapeToSlide",
	SET_SLIDE_BACKGROUND: "setSlideBackground",
};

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

	it.each(Object.entries(SLIDES_COMMANDS))("%s is gone, and so is the connector's %s", (command, method) => {
		// The reply's type, such as CREATE_SLIDE_RESULT, counts too.
		const word = new RegExp(`\\b${command}(_RESULT)?\\b`);
		const found = { code: word.test(codeJs), ui: word.test(uiHtml), connector: method in WebSocketConnector.prototype };
		expect(found).toEqual({ code: false, ui: false, connector: false });
	});
});
