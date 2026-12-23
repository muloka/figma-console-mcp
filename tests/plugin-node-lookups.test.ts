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
];

const LOOKUP = "getNodeByIdAsync(";
const lookups = (source: string) => source.split(LOOKUP).length - 1;

describe("node lookups in code.js", () => {
	it("only read handlers look up nodes directly", () => {
		const offenders = branchNames().filter((name) => lookups(sliceHandler(name)) > 0 && !READ_HANDLERS.includes(name));
		expect(offenders).toEqual([]);
	});

	it("outside the read handlers there is one lookup: getLiveNodeAsync's", () => {
		const inReads = READ_HANDLERS.map((name) => lookups(sliceHandler(name)));
		expect(inReads.filter((count) => count === 0)).toEqual([]);
		expect(lookups(sliceSection(codeJs, "live-node", "code.js"))).toBe(1);
		expect(lookups(codeJs)).toBe(inReads.reduce((sum, count) => sum + count, 0) + 1);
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
		expect(names).toHaveLength(57);
		const lookers = names.filter((name) => {
			const body = sliceHandler(name);
			return body.includes(LOOKUP) || body.includes("getLiveNodeAsync(") || body.includes("resolveSlotNode(");
		});
		const uncovered = lookers.filter((n) => [...READ_HANDLERS, ...WRITE_HANDLERS].filter((x) => x === n).length !== 1);
		expect(uncovered).toEqual([]);
		expect(READ_HANDLERS.filter((n) => WRITE_HANDLERS.includes(n))).toEqual([]);
	});
});
