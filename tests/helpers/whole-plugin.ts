/**
 * Run all of figma-desktop-bridge/code.js, once, against a fake `figma`.
 *
 * `runHandler` (./plugin-handlers) cuts one command out and runs it alone. This
 * runs the file as Figma does: start-up, listeners and the message dispatcher,
 * in strict mode.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const codeJs = readFileSync(join(__dirname, "..", "..", "figma-desktop-bridge", "code.js"), "utf8");

export interface WholePlugin {
	/** The fake code.js runs against. */
	figma: any;
	/** Messages to the window since load, without CONSOLE_CAPTURE. */
	posted: any[];
	/** Sends a message through `figma.ui.onmessage`; settles with the command. */
	send(msg: Record<string, unknown>): Promise<void>;
	/** Runs the listeners registered with `figma.on`. */
	emit(event: string, payload?: unknown): void;
}

export interface WholePluginOptions {
	/** Laid over the default fake. `ui` can't be replaced. */
	figma?: Record<string, unknown>;
	setTimeout?: (fn: () => void, ms: number) => unknown;
	clearTimeout?: (id: unknown) => void;
}

/**
 * EXECUTE_CODE leaves its time-out timer running after the script ends, and a
 * live timer keeps a Jest worker from exiting.
 */
function unrefTimeout(fn: () => void, ms: number): unknown {
	const timer = setTimeout(fn, ms);
	timer.unref();
	return timer;
}

/** Runs code.js, waits for start-up to settle, and starts `posted` empty. */
export async function loadWholePlugin(options: WholePluginOptions = {}): Promise<WholePlugin> {
	const posted: any[] = [];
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
		ui: {
			onmessage: undefined,
			resize: () => {},
			postMessage: (message: any) => {
				if (message?.type !== "CONSOLE_CAPTURE") posted.push(message);
			},
		},
	};
	// A new object each time: code.js replaces all five methods.
	const quiet = { log: () => {}, info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
	new Function("figma", "__html__", "console", "setTimeout", "clearTimeout", `"use strict";\n${codeJs}`)(
		figma,
		"<html></html>",
		quiet,
		options.setTimeout ?? unrefTimeout,
		options.clearTimeout ?? clearTimeout,
	);
	await new Promise((resolve) => setImmediate(resolve));
	posted.length = 0;
	return {
		figma,
		posted,
		send: async (msg) => {
			await figma.ui.onmessage(msg);
		},
		emit: (event, payload) => {
			for (const listener of listeners.get(event) ?? []) listener(payload);
		},
	};
}
