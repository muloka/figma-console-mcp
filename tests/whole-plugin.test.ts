/**
 * All of code.js, run in strict mode as Figma runs it (#133). These tests hold
 * for any way of getting a message to its command.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { branchNames, commandTable, fnName, nodeCases } from "./helpers/plugin-handlers";
import { sliceSection } from "./helpers/plugin-sections";
import { loadWholePlugin } from "./helpers/whole-plugin";

const CODE_JS = join(__dirname, "..", "figma-desktop-bridge", "code.js");

const liveNode = (id = "1:2") => nodeCases("RECTANGLE", id).live.node;

describe("a command sent to the whole plugin", () => {
	it("succeeds with one reply", async () => {
		const node = liveNode();
		const plugin = await loadWholePlugin({ figma: { getNodeByIdAsync: async () => node } });
		await plugin.send({ type: "RENAME_NODE", requestId: "r1", nodeId: "1:2", newName: "Card" });
		expect(node.name).toBe("Card");
		expect(plugin.posted).toEqual([
			{
				type: "RENAME_NODE_RESULT",
				requestId: "r1",
				success: true,
				node: { id: "1:2", name: "Card", oldName: "Node" },
			},
		]);
	});

	it("fails with one reply, and doesn't reject", async () => {
		const plugin = await loadWholePlugin();
		await expect(
			plugin.send({ type: "RENAME_NODE", requestId: "r1", nodeId: "1:2", newName: "Card" }),
		).resolves.toBeUndefined();
		expect(plugin.posted).toEqual([
			{ type: "RENAME_NODE_RESULT", requestId: "r1", success: false, error: "Node not found: 1:2" },
		]);
	});

	it("settles when it's done, and doesn't hold up the next one", async () => {
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const nodes: Record<string, any> = { "1:1": liveNode("1:1"), "1:2": liveNode("1:2") };
		const plugin = await loadWholePlugin({
			figma: {
				getNodeByIdAsync: async (id: string) => {
					if (id === "1:1") await held;
					return nodes[id];
				},
			},
		});
		const replies = () => plugin.posted.map((m) => m.requestId);
		let firstSettled = false;
		const first = plugin
			.send({ type: "RENAME_NODE", requestId: "first", nodeId: "1:1", newName: "One" })
			.then(() => {
				firstSettled = true;
			});
		await plugin.send({ type: "RENAME_NODE", requestId: "second", nodeId: "1:2", newName: "Two" });
		expect(replies()).toEqual(["second"]);
		expect(firstSettled).toBe(false);
		release();
		await first;
		expect(replies()).toEqual(["second", "first"]);
		expect(nodes["1:1"].name).toBe("One");
	});
});

describe("a type that isn't a command", () => {
	it.each(["NOT_A_COMMAND", "constructor", "toString", "__proto__", "hasOwnProperty", undefined])(
		"%s posts nothing and doesn't reject",
		async (type) => {
			const plugin = await loadWholePlugin();
			await expect(plugin.send({ type, requestId: "r1" })).resolves.toBeUndefined();
			expect(plugin.posted).toEqual([]);
		},
	);

	it("a name inherited from Object.prototype isn't called", async () => {
		const plugin = await loadWholePlugin();
		const inherited = jest.fn();
		Object.defineProperty(Object.prototype, "INHERITED", { value: inherited, configurable: true });
		try {
			await plugin.send({ type: "INHERITED", requestId: "r1" });
		} finally {
			delete (Object.prototype as any).INHERITED;
		}
		expect(inherited).not.toHaveBeenCalled();
		expect(plugin.posted).toEqual([]);
	});

	it("a list holding a command's name doesn't run the command", async () => {
		const node = liveNode();
		const plugin = await loadWholePlugin({ figma: { getNodeByIdAsync: async () => node } });
		await plugin.send({ type: ["RENAME_NODE"], requestId: "r1", nodeId: "1:2", newName: "Card" });
		expect(node.name).toBe("Node");
		expect(plugin.posted).toEqual([]);
	});
});

describe("EXECUTE_CODE in the whole plugin", () => {
	it("returns a script's value", async () => {
		const plugin = await loadWholePlugin();
		await plugin.send({ type: "EXECUTE_CODE", requestId: "r1", code: "return figma.root.name;" });
		expect(plugin.posted).toHaveLength(1);
		expect(plugin.posted[0]).toMatchObject({
			type: "EXECUTE_CODE_RESULT",
			requestId: "r1",
			success: true,
			result: "Test file",
		});
	});

	it("reports what a script threw", async () => {
		const plugin = await loadWholePlugin();
		await plugin.send({ type: "EXECUTE_CODE", requestId: "r1", code: "throw new TypeError('no');" });
		expect(plugin.posted).toHaveLength(1);
		expect(plugin.posted[0]).toMatchObject({
			type: "EXECUTE_CODE_RESULT",
			requestId: "r1",
			success: false,
			error: "TypeError: no",
		});
	});
});

/** The commands that don't answer with one `<TYPE>_RESULT`. */
const OTHER_REPLIES: Record<string, string[]> = {
	REFRESH_VARIABLES: ["VARIABLES_DATA", "REFRESH_VARIABLES_RESULT"],
	GET_COMPONENT: ["COMPONENT_ERROR"],
	GET_UI_PREFS: ["UI_PREFS"],
	SET_UI_PREFS: [],
	RESIZE_UI: [],
};

describe("every command answers", () => {
	it("there are 57", () => {
		expect(branchNames()).toHaveLength(57);
	});

	it.each(branchNames())("%s, sent with only its type", async (type) => {
		const plugin = await loadWholePlugin();
		await plugin.send({ type });
		expect(plugin.posted.map((m) => m.type)).toEqual(OTHER_REPLIES[type] ?? [`${type}_RESULT`]);
	});
});

describe("listeners in the whole plugin", () => {
	it("a selection change reaches the window", async () => {
		const plugin = await loadWholePlugin();
		plugin.figma.currentPage.selection = [liveNode()];
		plugin.emit("selectionchange");
		expect(plugin.posted).toHaveLength(1);
		expect(plugin.posted[0]).toMatchObject({
			type: "SELECTION_CHANGE",
			data: { count: 1, page: "Page 1", nodes: [{ id: "1:2", name: "Node" }] },
		});
	});
});

describe("each command is its own function", () => {
	it("the table pairs every command with its function, in the file's order", () => {
		const table = commandTable();
		expect(table).toHaveLength(57);
		expect(table).toEqual(table.map(([type]) => [type, fnName(type)]));
		const section = sliceSection(readFileSync(CODE_JS, "utf8"), "message-handlers", "code.js");
		const functions = [...section.matchAll(/^\s*async function (handle\w+)\(msg\) \{$/gm)].map((m) => m[1]);
		expect(functions).toEqual(table.map(([, name]) => name));
	});

	it.each([
		["read", "createdClones", "return createdClones;"],
		["set", "i", "i = 0; return i;"],
	])("a script can't %s another command's variable", async (_verb, name, code) => {
		const plugin = await loadWholePlugin();
		await plugin.send({ type: "EXECUTE_CODE", requestId: "r1", code });
		expect(plugin.posted).toHaveLength(1);
		expect(plugin.posted[0]).toMatchObject({
			success: false,
			error: `ReferenceError: ${name} is not defined`,
		});
	});

	it("every name code.js uses is defined", () => {
		const program = ts.createProgram([CODE_JS], {
			allowJs: true,
			checkJs: true,
			noEmit: true,
			alwaysStrict: true,
			types: [],
			lib: ["lib.es2022.d.ts"],
			target: ts.ScriptTarget.ES2022,
		});
		const undefinedNames = program
			.getSemanticDiagnostics(program.getSourceFile(CODE_JS))
			.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))
			.map((text) => /^(?:Cannot find name|No value exists in scope for the shorthand property) '([^']+)'/.exec(text)?.[1])
			.filter((name) => name !== undefined);
		// Figma gives code.js all of these but rollbackComponentSetWork: that's #129's bug, and it leaves this list with its fix.
		expect([...new Set(undefinedNames)].sort()).toEqual([
			"__html__",
			"clearTimeout",
			"console",
			"rollbackComponentSetWork",
			"setTimeout",
		]);
	});
});
