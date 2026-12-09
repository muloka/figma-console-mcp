/**
 * Writes stay on the plugin's shared deleted-node lookup (#45). A read handler
 * may call `figma.getNodeByIdAsync` itself, because a read of a stale ID returns
 * what Figma returns. A write handler goes through `getLiveNodeAsync`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { branchNames, sliceHandler } from "./helpers/plugin-handlers";
import { sliceSection } from "./helpers/plugin-sections";

const codeJs = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "code.js"), "utf8");

const READ_HANDLERS = [
	"GET_COMPONENT",
	"ANALYZE_COMPONENT_SET",
	"DEEP_GET_COMPONENT",
	"GET_ANNOTATIONS",
	"GET_SLOTS",
	"CAPTURE_SCREENSHOT",
	"LINT_DESIGN",
	"AUDIT_COMPONENT_ACCESSIBILITY",
	"GET_CONNECTIONS",
	"GET_SLIDE_CONTENT",
	"GET_SLIDE_TRANSITION",
];

const WRITE_HANDLERS = [
	"SET_NODE_DESCRIPTION",
	"SET_ANNOTATIONS",
	"RESIZE_NODE",
	"MOVE_NODE",
	"SET_IMAGE_FILL",
	"SET_NODE_OPACITY",
	"SET_NODE_CORNER_RADIUS",
	"CLONE_NODE",
	"DELETE_NODE",
	"RENAME_NODE",
	"SET_TEXT_CONTENT",
	"CREATE_CHILD_NODE",
	"INSTANTIATE_COMPONENT",
	"CREATE_COMPONENT_SET",
	"ADD_COMPONENT_PROPERTY",
	"EDIT_COMPONENT_PROPERTY",
	"DELETE_COMPONENT_PROPERTY",
	"CREATE_SLOT",
	"SET_INSTANCE_PROPERTIES",
	"APPEND_TO_SLOT",
	"RESET_SLOT",
	"CREATE_CONNECTOR",
	"DELETE_SLIDE",
	"DUPLICATE_SLIDE",
	"SET_SLIDE_TRANSITION",
	"FOCUS_SLIDE",
	"SKIP_SLIDE",
	"SET_SLIDE_BACKGROUND",
	"ADD_TEXT_TO_SLIDE",
	"ADD_SHAPE_TO_SLIDE",
];

const LOOKUP = "getNodeByIdAsync(";

describe("node lookups in code.js", () => {
	it("only read handlers look up nodes directly", () => {
		const lines = codeJs.split("\n");
		const liveNode = sliceSection(codeJs, "live-node", "code.js");
		const liveStart = lines.findIndex((l) => /^\s*\/\/ live-node:begin\s*$/.test(l));
		const liveEnd = lines.findIndex((l) => /^\s*\/\/ live-node:end\s*$/.test(l));
		const inLive = liveNode.split(LOOKUP).length - 1;
		const reads = new Set(READ_HANDLERS);
		let handler = "";
		let inReads = 0;
		const offenders: Array<{ line: number; handler: string }> = [];
		lines.forEach((text, i) => {
			const head = /^\s*(?:else )?if \(msg\.type === '([A-Z0-9_]+)'\)/.exec(text);
			if (head) handler = head[1];
			if (i > liveStart && i < liveEnd) return;
			const count = text.split(LOOKUP).length - 1;
			if (count === 0) return;
			if (reads.has(handler)) inReads += count;
			else offenders.push({ line: i + 1, handler });
		});
		expect(offenders).toEqual([]);
		expect(inLive).toBe(1);
		expect(inReads).toBeGreaterThanOrEqual(12);
	});

	it("every write handler uses the shared lookup", () => {
		const offenders = WRITE_HANDLERS.filter((name) => {
			const body = sliceHandler(name);
			return !body.includes("getLiveNodeAsync(") && !body.includes("resolveSlotNode(");
		});
		expect(offenders).toEqual([]);
	});

	it("the lists cover every handler that looks up a node", () => {
		const names = branchNames();
		expect(names.length).toBeGreaterThanOrEqual(70);
		const lookers = names.filter((name) => {
			const body = sliceHandler(name);
			return body.includes(LOOKUP) || body.includes("getLiveNodeAsync(") || body.includes("resolveSlotNode(");
		});
		const uncovered = lookers.filter((n) => [...READ_HANDLERS, ...WRITE_HANDLERS].filter((x) => x === n).length !== 1);
		expect(uncovered).toEqual([]);
		expect(READ_HANDLERS.filter((n) => WRITE_HANDLERS.includes(n))).toEqual([]);
	});
});
