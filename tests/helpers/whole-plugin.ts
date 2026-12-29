/**
 * Run all of figma-desktop-bridge/code.js, once, against a fake `figma`.
 *
 * `runHandler` (./plugin-handlers) cuts one command out and runs it alone. This
 * runs the file as Figma does: start-up, listeners and the message dispatcher,
 * in strict mode. A script sent with EXECUTE_CODE sees Figma's globals and none of
 * the names in code.js, as measured live (live check 3 for 0.6.12).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const codeJs = readFileSync(join(__dirname, "..", "..", "figma-desktop-bridge", "code.js"), "utf8");

export interface WholePlugin {
	/** The fake code.js runs against. */
	figma: any;
	/** Messages to the window since load, without CONSOLE_CAPTURE and WRITE_ENDED: replies and events. */
	posted: any[];
	/** What happened since load, in order: each message's `type`, without CONSOLE_CAPTURE, and "commitUndo" for each call. */
	events: string[];
	/** The live COMMAND_KINDS: each command, and whether it writes, reads or only touches the window. */
	kinds: Map<string, string>;
	/** Sends a message through `figma.ui.onmessage`; settles with the command. */
	send(msg: Record<string, unknown>): Promise<void>;
	/** Runs the listeners registered with `figma.on`. */
	emit(event: string, payload?: unknown): void;
}

export interface WholePluginOptions {
	/** Laid over the default fake. `ui` can't be replaced. A `commitUndo` here is called after the call is noted in `events`. */
	figma?: Record<string, unknown>;
	/** Called with every message to the window except CONSOLE_CAPTURE, start-up's included. */
	onPost?: (message: any) => void;
	setTimeout?: (fn: () => void, ms: number) => unknown;
	clearTimeout?: (id: unknown) => void;
}

/**
 * A script that never ends leaves its time-out timer running, and a live timer
 * keeps a Jest worker from exiting.
 */
function unrefTimeout(fn: () => void, ms: number): unknown {
	const timer = setTimeout(fn, ms);
	timer.unref();
	return timer;
}

/** The one line of code.js that evaluates a script. In Node it would be a direct eval, which sees code.js's names. */
const EVAL_LINE = "return eval(arguments[0]);";

/** Runs code.js, waits for start-up to settle, and starts `posted` and `events` empty. */
export async function loadWholePlugin(options: WholePluginOptions = {}): Promise<WholePlugin> {
	const posted: any[] = [];
	const events: string[] = [];
	const commitUndo = options.figma?.commitUndo as (() => void) | undefined;
	const listeners = new Map<string, Array<(payload?: unknown) => void>>();
	const page = { id: "0:1", type: "PAGE", name: "Page 1", selection: [], children: [], loadAsync: async () => {} };
	const figma: any = {
		showUI: () => {},
		editorType: "figma",
		fileKey: "FILE",
		mixed: Symbol("mixed"),
		root: { id: "0:0", type: "DOCUMENT", name: "Test file", children: [page] },
		currentPage: page,
		variables: {
			getLocalVariablesAsync: async () => [],
			getLocalVariableCollectionsAsync: async () => [],
		},
		clientStorage: { getAsync: async () => undefined, setAsync: async () => {} },
		getNodeByIdAsync: async () => null,
		loadAllPagesAsync: async () => {},
		on: (event: string, listener: (payload?: unknown) => void) => {
			listeners.set(event, [...(listeners.get(event) ?? []), listener]);
		},
		...options.figma,
		commitUndo: () => {
			events.push("commitUndo");
			commitUndo?.();
		},
		ui: {
			onmessage: undefined,
			resize: () => {},
			postMessage: (message: any) => {
				if (message?.type === "CONSOLE_CAPTURE") return;
				if (message?.type !== "WRITE_ENDED") posted.push(message);
				events.push(message?.type);
				options.onPost?.(message);
			},
		},
	};
	// A new object each time: code.js replaces all five methods.
	const quiet = { log: () => {}, info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
	const timers = [options.setTimeout ?? unrefTimeout, options.clearTimeout ?? clearTimeout];
	const runScript = (script: string) =>
		new Function("figma", "console", "setTimeout", "clearTimeout", `"use strict";\nreturn ${script}`)(figma, quiet, ...timers);
	if (codeJs.split(EVAL_LINE).length !== 2) throw new Error("code.js doesn't evaluate scripts in the one place this knows");
	const { kinds } = new Function(
		"figma",
		"__html__",
		"runScript",
		"console",
		"setTimeout",
		"clearTimeout",
		`"use strict";\n${codeJs.replace(EVAL_LINE, "return runScript(arguments[0]);")}\nreturn { kinds: COMMAND_KINDS };`,
	)(figma, "<html></html>", runScript, quiet, ...timers);
	await new Promise((resolve) => setImmediate(resolve));
	posted.length = 0;
	events.length = 0;
	return {
		figma,
		posted,
		events,
		kinds,
		send: async (msg) => {
			await figma.ui.onmessage(msg);
		},
		emit: (event, payload) => {
			for (const listener of listeners.get(event) ?? []) listener(payload);
		},
	};
}
