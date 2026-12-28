/**
 * Run the plugin's message handlers from code.js against a fake `figma`.
 *
 * Each command is a function between the message-handlers markers, such as
 * `handleRenameNode(msg)`, with a row in COMMAND_HANDLERS. `sliceHandler` cuts
 * one out, `handlerSource` adds the call, and `runHandler` runs it through
 * `new Function`, in strict mode as Figma does. To run all of code.js instead,
 * see ./whole-plugin.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sliceSection } from "./plugin-sections";

const codeJs = readFileSync(join(__dirname, "..", "..", "figma-desktop-bridge", "code.js"), "utf8");

/** The first line of any command's function. */
const NEXT_HEAD = /^\s*async function handle\w+\(msg\) \{$/m;
const END_MARKER = /^\s*\/\/ message-handlers:end\s*$/m;

/** The function that runs a command: "RENAME_NODE" → "handleRenameNode". */
export function fnName(type: string): string {
	const words = type.split("_").map((word) => word[0] + word.slice(1).toLowerCase());
	return `handle${words.join("")}`;
}

/** The rows of COMMAND_HANDLERS, `[type, function name]`, in order. Throws on a row it can't read. */
export function commandTable(source = codeJs): Array<[string, string]> {
	const table = /^var COMMAND_HANDLERS = new Map\(\[\n([\s\S]*?)^\]\);$/m.exec(source);
	if (!table) throw new Error("code.js has no COMMAND_HANDLERS table");
	return table[1]
		.trimEnd()
		.split("\n")
		.map((line) => {
			const row = /^\s*\['([A-Z0-9_]+)', (\w+)\],$/.exec(line);
			if (!row) throw new Error(`COMMAND_HANDLERS has a row this can't read: ${line}`);
			return [row[1], row[2]];
		});
}

/**
 * The function for `type`, from its head up to the next command's, or up to the
 * `// message-handlers:end` line. Throws when the head is missing, appears
 * twice, or has neither end after it.
 */
export function sliceHandler(type: string, source = codeJs): string {
	const heads = [...source.matchAll(new RegExp(`^\\s*async function ${fnName(type)}\\(msg\\) \\{$`, "gm"))];
	if (heads.length === 0) throw new Error(`no handler for ${type}`);
	if (heads.length > 1) throw new Error(`${type} has more than one handler`);
	const start = heads[0].index as number;
	const rest = source.slice(start + heads[0][0].length);
	const ends = [rest.search(NEXT_HEAD), rest.search(END_MARKER)].filter((i) => i >= 0);
	if (ends.length === 0) throw new Error(`${type} has no next handler and no message-handlers:end marker`);
	return source.slice(start, start + heads[0][0].length + Math.min(...ends));
}

/** Every command's name, in order. */
export function branchNames(source = codeJs): string[] {
	return commandTable(source).map(([type]) => type);
}

/** Statements that run the command on a variable `msg`, inside an async function. */
export function handlerSource(type: string): string {
	return `${sliceHandler(type)}\nawait ${fnName(type)}(msg);`;
}

export interface RunOptions {
	msg: Record<string, unknown>;
	figma: Record<string, unknown>;
	sections?: string[];
	globals?: Record<string, unknown>;
	clone?: boolean;
}

/** Runs the handler; resolves with every message it passed to `figma.ui.postMessage`. */
export async function runHandler(type: string, options: RunOptions): Promise<any[]> {
	const sent: any[] = [];
	const ui = (options.figma.ui ?? {}) as Record<string, unknown>;
	const figma = {
		...options.figma,
		ui: {
			...ui,
			postMessage: (message: unknown) => {
				sent.push(options.clone ? structuredClone(message) : message);
			},
		},
	};
	const prelude = (options.sections ?? ["live-node", "slot-nodes", "component-sets", "text-format"]).map((name) => sliceSection(codeJs, name, "code.js")).join("\n");
	const globals = options.globals ?? {};
	const quiet = { log: () => {}, error: () => {}, warn: () => {} };
	const run = new Function(
		"msg",
		"figma",
		"console",
		...Object.keys(globals),
		'"use strict";\n' + prelude + "\nreturn (async () => { " + handlerSource(type) + " })();",
	);
	await run({ type, requestId: "r1", ...options.msg }, figma, quiet, ...Object.values(globals));
	return sent;
}

export type NodeCase = { node: any; expected: "deleted" | "present" };

function removedProxy(id: string): any {
	return new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "removed") return true;
				if (prop === "id") return id;
				if (prop === "then") return undefined;
				throw new Error("The node does not exist");
			},
		},
	);
}

function fakeNode(type: string, id: string, parent: unknown, extra: Record<string, unknown> = {}): any {
	return {
		id,
		type,
		name: "Node",
		removed: false,
		remote: false,
		parent,
		x: 0,
		y: 0,
		width: 10,
		height: 10,
		fills: [],
		children: [],
		opacity: 1,
		cornerRadius: 0,
		annotations: [],
		description: "",
		characters: "",
		resize: jest.fn(),
		resizeWithoutConstraints: jest.fn(),
		remove: jest.fn(),
		clone: jest.fn(() => ({ id: "clone:1", name: "Node copy", type, x: 0, y: 0, parent })),
		appendChild: jest.fn(),
		setPluginData: jest.fn(),
		...extra,
	};
}

/** Seven fake nodes, each with whether the shared check should call it deleted. */
export function nodeCases(type: string, id = "1:2"): Record<string, NodeCase> {
	const document = { type: "DOCUMENT", removed: false, parent: null };
	const page = { type: "PAGE", removed: false, parent: document };
	const deletedComponent = fakeNode("COMPONENT", "9:9", null);
	const parentThrows = fakeNode(type, id, null);
	Object.defineProperty(parentThrows, "parent", {
		get() {
			throw new Error("cannot read the parent of this layer");
		},
	});
	return {
		deletedComponent: { node: deletedComponent, expected: "deleted" },
		insideDeleted: { node: fakeNode(type, id, deletedComponent), expected: "deleted" },
		libraryComponent: { node: fakeNode(type, id, null, { remote: true }), expected: "present" },
		removedNode: { node: removedProxy(id), expected: "deleted" },
		removedAncestor: { node: fakeNode(type, id, removedProxy("9:8")), expected: "deleted" },
		parentThrows: { node: parentThrows, expected: "present" },
		live: { node: fakeNode(type, id, page), expected: "present" },
	};
}
