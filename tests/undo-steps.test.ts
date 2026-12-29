/**
 * One undo step per write command (#90): when a command that can change the
 * file settles, the plugin calls `figma.commitUndo()` once, then says so to
 * the window (#132). All of code.js runs here, because both sit around the
 * commands, not in them.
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

const count = (plugin: WholePlugin, event: string) => plugin.events.filter((e) => e === event).length;
/** How many times a write ended: a commit, with the message straight after it. */
function commits(plugin: WholePlugin): number {
	const pairs = plugin.events.filter((e, i, all) => e === "commitUndo" && all[i + 1] === "WRITE_ENDED").length;
	expect([count(plugin, "commitUndo"), count(plugin, "WRITE_ENDED")]).toEqual([pairs, pairs]);
	return pairs;
}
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
		expect(plugin.events).toEqual(["RENAME_NODE_RESULT", "commitUndo", "WRITE_ENDED"]);
	});

	it("after the reply, when the command replies with a failure", async () => {
		const plugin = await loadWholePlugin();
		await plugin.send(rename());
		expect(plugin.posted[0].success).toBe(false);
		expect(plugin.events).toEqual(["RENAME_NODE_RESULT", "commitUndo", "WRITE_ENDED"]);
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
		expect(plugin.events).toEqual(["RENAME_NODE_RESULT", "commitUndo", "WRITE_ENDED"]);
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
		expect(count(plugin, "commitUndo")).toBe(0);
		expect(logs).toEqual([]);
	});
});

describe("saying that a write ended", () => {
	it("is a message with nothing else in it", async () => {
		const messages: any[] = [];
		const plugin = await loadWholePlugin({ figma: withNode(), onPost: (m) => messages.push(m) });
		messages.length = 0;
		await plugin.send(rename());
		expect(messages.at(-1)).toEqual({ type: "WRITE_ENDED" });
	});

	it("happens in Dev Mode too, where annotations can be written", async () => {
		const plugin = await loadWholePlugin({ figma: { editorType: "dev", commitUndo: refuseCommit } });
		await plugin.send({ type: "SET_ANNOTATIONS", requestId: "r1", nodeId: "1:2", annotations: [] });
		expect(plugin.events).toEqual(["SET_ANNOTATIONS_RESULT", "WRITE_ENDED"]);
	});

	it("happens when Figma has no commitUndo", async () => {
		const plugin = await loadWholePlugin({ figma: withNode() });
		plugin.figma.commitUndo = undefined;
		await plugin.send(rename());
		expect(plugin.events).toEqual(["RENAME_NODE_RESULT", "WRITE_ENDED"]);
	});

	it("changes nothing when it can't be posted", async () => {
		const plugin = await loadWholePlugin({ figma: withNode() });
		const post = plugin.figma.ui.postMessage;
		let threw = 0;
		plugin.figma.ui.postMessage = (message: any) => {
			if (message.type === "WRITE_ENDED") {
				threw++;
				throw new Error("the window is gone");
			}
			post(message);
		};
		await expect(plugin.send(rename())).resolves.toBeUndefined();
		expect(threw).toBe(1);
		expect(plugin.events).toEqual(["RENAME_NODE_RESULT", "commitUndo"]);
	});
});

describe("a script the server marked read-only", () => {
	it("commits nothing", async () => {
		const plugin = await loadWholePlugin();
		await plugin.send({ type: "EXECUTE_CODE", requestId: "r1", code: "return 1;", readOnly: true });
		expect(plugin.events).toEqual(["EXECUTE_CODE_RESULT"]);
	});

	it.each([[false], ["true"], [1], [undefined]])("only `true` marks it: %p doesn't", async (readOnly) => {
		const plugin = await loadWholePlugin();
		await plugin.send({ type: "EXECUTE_CODE", requestId: "r1", code: "return 1;", readOnly });
		expect(commits(plugin)).toBe(1);
	});

	it("the mark means nothing on any other command", async () => {
		const plugin = await loadWholePlugin({ figma: withNode() });
		await plugin.send({ ...rename(), readOnly: true });
		expect(commits(plugin)).toBe(1);
	});
});

describe("a script and its time limit", () => {
	const unhandled: unknown[] = [];
	const note = (reason: unknown) => unhandled.push(reason);
	const settled = () => new Promise((resolve) => setImmediate(resolve));
	const TIMED_OUT = "Error: Execution timed out after 5000ms";

	beforeAll(() => {
		process.on("unhandledRejection", note);
	});
	beforeEach(() => {
		unhandled.length = 0;
	});
	afterEach(async () => {
		await settled();
		expect(unhandled).toEqual([]);
	});
	afterAll(() => {
		process.off("unhandledRejection", note);
	});

	/** The plugin on a clock that only moves when told to. A script waits with `await figma.held;`. */
	async function loadWithClock(figma: Record<string, unknown> = {}) {
		const timers = new Map<number, () => void>();
		let last = 0;
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const plugin = await loadWholePlugin({
			figma: { ...figma, held },
			setTimeout: (fn) => {
				timers.set(++last, fn);
				return last;
			},
			clearTimeout: (id) => {
				timers.delete(id as number);
			},
		});
		timers.clear();
		return {
			plugin,
			timers,
			/** Runs every timer that's still set. */
			fire: () => {
				for (const [id, fn] of [...timers]) {
					timers.delete(id);
					fn();
				}
			},
			release: async () => {
				release();
				await settled();
			},
			run: (code: string, more = {}) => plugin.send({ type: "EXECUTE_CODE", requestId: "s1", code, ...more }),
		};
	}

	it.each([
		["works", "await figma.held; return 1;"],
		["throws", "await figma.held; throw new Error('too late');"],
	])("ends late, and %s: a second commit, and no second reply", async (_how, code) => {
		const { plugin, fire, release, run } = await loadWithClock();
		const sent = run(code);
		fire();
		await sent;
		expect(plugin.events).toEqual(["EXECUTE_CODE_RESULT", "commitUndo", "WRITE_ENDED"]);
		expect(plugin.posted[0]).toMatchObject({ requestId: "s1", success: false, error: TIMED_OUT });
		await release();
		expect(plugin.events).toEqual(["EXECUTE_CODE_RESULT", "commitUndo", "WRITE_ENDED", "commitUndo", "WRITE_ENDED"]);
	});

	it.each([
		["works", "return 1;", undefined],
		["throws an error of its own that reads like a time-out", "throw new Error('Execution timed out after 5000ms');", TIMED_OUT],
		["can't be parsed", "return );", expect.stringMatching(/^Syntax error: /)],
	])("in time, a script that %s leaves no timer, and nothing happens later", async (_how, code, error) => {
		const { plugin, timers, fire, run } = await loadWithClock();
		await run(code);
		expect(plugin.posted[0].error).toEqual(error);
		expect(timers.size).toBe(0);
		fire();
		await settled();
		expect(plugin.events).toEqual(["EXECUTE_CODE_RESULT", "commitUndo", "WRITE_ENDED"]);
	});

	it.each(["EXECUTE_CODE_RESULT", "CONSOLE_CAPTURE"])(
		"a %s that can't be posted at the time-out doesn't lose the second commit",
		async (type) => {
			const { plugin, fire, release, run } = await loadWithClock();
			const post = plugin.figma.ui.postMessage;
			const sent = run("await figma.held; return 1;");
			plugin.figma.ui.postMessage = (message: any) => {
				if (message.type === type) throw new Error("the window is gone");
				post(message);
			};
			fire();
			await expect(sent).rejects.toThrow("the window is gone");
			expect(commits(plugin)).toBe(1);
			plugin.figma.ui.postMessage = post;
			await release();
			expect(commits(plugin)).toBe(2);
		},
	);

	it.each([
		["timer", "timer = 1;"],
		["codePromise", "codePromise = null;"],
		["timeoutMs", "timeoutMs = 1;"],
		["msg", "msg.readOnly = true;"],
		["source", "source = 1;"],
	])("a script can't reach the plugin's own %s", async (name, code) => {
		const { plugin, run } = await loadWithClock();
		await run(code);
		expect(plugin.posted[0]).toMatchObject({ success: false, error: `ReferenceError: ${name} is not defined` });
		expect(commits(plugin)).toBe(1);
	});

	// None of these assigns a function: in Jest's sandbox, Node 22 and 24 let that through for a name that isn't there.
	it.each([
		["writeEnded", "writeEnded = null;"],
		["commandWrites", "commandWrites = null;"],
		["COMMAND_KINDS", "COMMAND_KINDS = new Map([['RENAME_NODE', 'read']]);"],
		["evalScript", "evalScript = null;"],
	])(
		"a script can't switch undo steps off through %s",
		async (name, code) => {
			const { plugin, run } = await loadWithClock(withNode());
			await run(code);
			expect(plugin.posted[0]).toMatchObject({ success: false, error: `ReferenceError: ${name} is not defined` });
			expect(commits(plugin)).toBe(1);
			await plugin.send(rename());
			expect(commits(plugin)).toBe(2);
			expect(plugin.events.at(-1)).toBe("WRITE_ENDED");
		},
	);

	it("one marked read-only commits neither at the time-out nor when it ends", async () => {
		const { plugin, fire, release, run } = await loadWithClock();
		const sent = run("await figma.held; return 1;", { readOnly: true });
		fire();
		await sent;
		expect(plugin.posted[0].error).toBe(TIMED_OUT);
		await release();
		expect(plugin.events).toEqual(["EXECUTE_CODE_RESULT"]);
	});

	it("a rename while the script is still running commits for itself", async () => {
		const { plugin, fire, release, run } = await loadWithClock(withNode());
		const sent = run("await figma.held; return 1;");
		fire();
		await sent;
		expect(commits(plugin)).toBe(1);
		await plugin.send(rename());
		expect(commits(plugin)).toBe(2);
		await release();
		expect(commits(plugin)).toBe(3);
		expect(plugin.posted.map((m) => m.requestId)).toEqual(["s1", "r1"]);
	});

	it("a script that never ends stops nothing", async () => {
		const { plugin, fire, run } = await loadWithClock(withNode());
		const sent = run("await new Promise(() => {});");
		fire();
		await sent;
		await plugin.send(rename("r1"));
		await plugin.send(rename("r2"));
		expect(plugin.posted.map((m) => m.requestId)).toEqual(["s1", "r1", "r2"]);
		expect(commits(plugin)).toBe(3);
	});

	describe("figma.skipInvisibleInstanceChildren goes back to its value at the start (#137)", () => {
		const HIDE = "figma.skipInvisibleInstanceChildren = true;";
		const setting = (plugin: WholePlugin) => plugin.figma.skipInvisibleInstanceChildren;

		it.each([
			["returns", `${HIDE} return 1;`],
			["throws", `${HIDE} throw new Error("no");`],
			["throws after a wait", `${HIDE} await null; throw new Error("no");`],
		])("when a script that set it %s", async (_how, code) => {
			const { plugin, run } = await loadWithClock({ skipInvisibleInstanceChildren: false });
			await run(code);
			expect(plugin.posted).toHaveLength(1);
			expect(setting(plugin)).toBe(false);
		});

		it("when that value was true, as in Dev Mode", async () => {
			const { plugin, run } = await loadWithClock({ skipInvisibleInstanceChildren: true });
			await run("figma.skipInvisibleInstanceChildren = false; return 1;");
			expect(setting(plugin)).toBe(true);
		});

		it.each([
			["returns", "return 1;", {}],
			["throws", "throw new Error('late');", {}],
			["returns, and was marked read-only", "return 1;", { readOnly: true }],
			["throws, and was marked read-only", "throw new Error('late');", { readOnly: true }],
		])("at the time limit, and again when the late script %s", async (_how, end, more) => {
			const { plugin, fire, release, run } = await loadWithClock({ skipInvisibleInstanceChildren: false });
			const sent = run(`${HIDE} await figma.held; ${HIDE} ${end}`, more);
			expect(setting(plugin)).toBe(true);
			fire();
			await sent;
			expect(setting(plugin)).toBe(false);
			await release();
			expect(setting(plugin)).toBe(false);
		});

		it("when two overlap: neither puts the other's value back", async () => {
			const { plugin, release, run } = await loadWithClock({ skipInvisibleInstanceChildren: false });
			const first = run(`${HIDE} await figma.held; return 1;`);
			await run("return 2;");
			expect(setting(plugin)).toBe(false);
			await release();
			await first;
			expect(setting(plugin)).toBe(false);
		});

		it("when one starts while a late one still runs", async () => {
			const { plugin, fire, release, run } = await loadWithClock({ skipInvisibleInstanceChildren: false });
			const late = run(`await figma.held; ${HIDE} return 1;`);
			fire();
			await late;
			await run(`${HIDE} return 2;`);
			expect(setting(plugin)).toBe(false);
			await release();
			expect(setting(plugin)).toBe(false);
		});

		it("and a script can't replace what puts it back", async () => {
			const { plugin, run } = await loadWithClock({ skipInvisibleInstanceChildren: false });
			const names = ["SKIPPED_HIDDEN_AT_START", "resetSkipHidden"];
			for (const name of names) await run(`${name} = true;`);
			expect(plugin.posted.map((m) => m.error)).toEqual(names.map((name) => `ReferenceError: ${name} is not defined`));
		});
	});
});
