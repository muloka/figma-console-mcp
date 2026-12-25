/**
 * One undo step per write command (#90): when a command that can change the
 * file settles, the plugin calls `figma.commitUndo()` once. All of code.js
 * runs here, because the commit sits around the commands, not in them.
 */
import { branchNames, nodeCases } from "./helpers/plugin-handlers";
import { loadWholePlugin, type WholePlugin } from "./helpers/whole-plugin";

// Spelled out, so the answer isn't read from the code under test.
const READS = [
	"REFRESH_VARIABLES",
	"GET_COMPONENT",
	"ANALYZE_COMPONENT_SET",
	"DEEP_GET_COMPONENT",
	"GET_LOCAL_COMPONENTS",
	"GET_ANNOTATIONS",
	"GET_ANNOTATION_CATEGORIES",
	"GET_SLOTS",
	"CAPTURE_SCREENSHOT",
	"GET_FILE_INFO",
	"LINT_DESIGN",
	"AUDIT_COMPONENT_ACCESSIBILITY",
	"GET_BOARD_CONTENTS",
	"GET_CONNECTIONS",
	"GET_TEXT_STYLES",
];
const WINDOW = ["RESIZE_UI", "GET_UI_PREFS", "SET_UI_PREFS", "RELOAD_UI"];
const kindOf = (type: string) => (READS.includes(type) ? "read" : WINDOW.includes(type) ? "window" : "write");

const commits = (plugin: WholePlugin) => plugin.events.filter((e) => e === "commitUndo").length;
const liveNode = (id = "1:2") => nodeCases("RECTANGLE", id).live.node;
const rename = (requestId = "r1", nodeId = "1:2") => ({ type: "RENAME_NODE", requestId, nodeId, newName: "Card" });
const withNode = () => {
	const node = liveNode();
	return { getNodeByIdAsync: async () => node };
};

/** Every CONSOLE_CAPTURE message that names commitUndo, from now on. */
function commitLogs(plugin: WholePlugin): string[] {
	const logs: string[] = [];
	const post = plugin.figma.ui.postMessage;
	plugin.figma.ui.postMessage = (message: any) => {
		if (message.type === "CONSOLE_CAPTURE" && message.message.includes("commitUndo")) logs.push(message.message);
		post(message);
	};
	return logs;
}

const refuseCommit = () => {
	throw new Error("no undo here");
};

describe("which commands write", () => {
	it("every command is classed", async () => {
		const plugin = await loadWholePlugin();
		expect([...plugin.kinds]).toEqual(branchNames().map((type) => [type, kindOf(type)]));
		expect([...plugin.kinds.values()].filter((kind) => kind === "write")).toHaveLength(38);
	});

	it.each(branchNames())("%s commits only if it writes", async (type) => {
		const plugin = await loadWholePlugin();
		await plugin.send({ type });
		expect(commits(plugin)).toBe(kindOf(type) === "write" ? 1 : 0);
	});

	it("a command nobody classed counts as a write", async () => {
		const plugin = await loadWholePlugin();
		plugin.kinds.delete("GET_SLOTS");
		await plugin.send({ type: "GET_SLOTS" });
		expect(commits(plugin)).toBe(1);
	});

	it.each(["NOT_A_COMMAND", "constructor", undefined])("%s isn't a command, and commits nothing", async (type) => {
		const plugin = await loadWholePlugin();
		await plugin.send({ type });
		expect(plugin.events).toEqual([]);
	});
});

describe("when the commit happens", () => {
	it("after the reply, when the command works", async () => {
		const plugin = await loadWholePlugin({ figma: withNode() });
		await plugin.send(rename());
		expect(plugin.posted[0].success).toBe(true);
		expect(plugin.events).toEqual(["RENAME_NODE_RESULT", "commitUndo"]);
	});

	it("after the reply, when the command replies with a failure", async () => {
		const plugin = await loadWholePlugin();
		await plugin.send(rename());
		expect(plugin.posted[0].success).toBe(false);
		expect(plugin.events).toEqual(["RENAME_NODE_RESULT", "commitUndo"]);
	});

	it("a command that throws still commits, and still rejects", async () => {
		const plugin = await loadWholePlugin({ figma: withNode() });
		const post = plugin.figma.ui.postMessage;
		plugin.figma.ui.postMessage = (message: any) => {
			if (message.type === "RENAME_NODE_RESULT") throw new Error("the window is gone");
			post(message);
		};
		await expect(plugin.send(rename())).rejects.toThrow("the window is gone");
		expect(commits(plugin)).toBe(1);
	});

	it("a slow write commits when it's done, not before", async () => {
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const node = liveNode();
		const plugin = await loadWholePlugin({
			figma: {
				getNodeByIdAsync: async () => {
					await held;
					return node;
				},
			},
		});
		const slow = plugin.send(rename());
		await new Promise((resolve) => setImmediate(resolve));
		expect(plugin.events).toEqual([]);
		release();
		await slow;
		expect(plugin.events).toEqual(["RENAME_NODE_RESULT", "commitUndo"]);
	});

	it("a write that never settles doesn't stop later ones", async () => {
		const node = liveNode();
		const plugin = await loadWholePlugin({
			figma: { getNodeByIdAsync: (id: string) => (id === "1:1" ? new Promise(() => {}) : Promise.resolve(node)) },
		});
		void plugin.send(rename("stuck", "1:1"));
		await plugin.send(rename("second"));
		await plugin.send(rename("third"));
		expect(plugin.posted.map((m) => m.requestId)).toEqual(["second", "third"]);
		expect(commits(plugin)).toBe(2);
	});
});

describe("a commit that can't be made", () => {
	it("changes no reply and stops nothing, when the call throws", async () => {
		const plugin = await loadWholePlugin({ figma: { ...withNode(), commitUndo: refuseCommit } });
		await plugin.send(rename("first"));
		await plugin.send(rename("second"));
		expect(plugin.posted.map((m) => [m.requestId, m.success])).toEqual([
			["first", true],
			["second", true],
		]);
		expect(commits(plugin)).toBe(2);
	});

	it("changes no reply and stops nothing, when Figma has no such call", async () => {
		const plugin = await loadWholePlugin({ figma: withNode() });
		plugin.figma.commitUndo = undefined;
		await plugin.send(rename("first"));
		await plugin.send(rename("second"));
		expect(plugin.posted.map((m) => [m.requestId, m.success])).toEqual([
			["first", true],
			["second", true],
		]);
	});

	it("is logged once, when the call throws", async () => {
		const plugin = await loadWholePlugin({ figma: { ...withNode(), commitUndo: refuseCommit } });
		const logs = commitLogs(plugin);
		await plugin.send(rename());
		expect(logs).toHaveLength(1);
		expect(logs[0]).toContain("no undo here");
	});

	it("is logged once, when Figma has no such call", async () => {
		const plugin = await loadWholePlugin({ figma: withNode() });
		plugin.figma.commitUndo = undefined;
		const logs = commitLogs(plugin);
		await plugin.send(rename());
		expect(logs).toHaveLength(1);
	});

	it("a log that throws changes nothing", async () => {
		const plugin = await loadWholePlugin({ figma: { ...withNode(), commitUndo: refuseCommit } });
		const post = plugin.figma.ui.postMessage;
		let threw = 0;
		plugin.figma.ui.postMessage = (message: any) => {
			if (message.type === "CONSOLE_CAPTURE" && message.message.includes("commitUndo")) {
				threw++;
				throw new Error("the window is gone");
			}
			post(message);
		};
		await expect(plugin.send(rename())).resolves.toBeUndefined();
		expect(threw).toBe(1);
		expect(plugin.posted[0].success).toBe(true);
	});

	it("isn't tried or logged in Dev Mode, where it always throws", async () => {
		const plugin = await loadWholePlugin({ figma: { editorType: "dev", commitUndo: refuseCommit } });
		const logs = commitLogs(plugin);
		await plugin.send({ type: "EXECUTE_CODE", requestId: "r1", code: "return 1;" });
		expect(plugin.events).toEqual(["EXECUTE_CODE_RESULT"]);
		expect(logs).toEqual([]);
	});
});
