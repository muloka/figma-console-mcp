/**
 * The plugin window's status model: the pure block in ui.html between the
 * "window-model" marker comments. It uses no DOM, window or globals, so it
 * runs here on its own.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PLUGIN_DIR = join(__dirname, "..", "figma-desktop-bridge");
const uiHtml = readFileSync(join(PLUGIN_DIR, "ui.html"), "utf8");
const codeJs = readFileSync(join(PLUGIN_DIR, "code.js"), "utf8");

type Action = { summary: string; failed: boolean; at: number } | null;
interface Facts {
	bridgeError: boolean;
	paused: boolean;
	live: number;
	retryFailed: boolean;
	ctaState: "on" | "paused" | "reconnect" | "scanning" | null;
	lastAction: Action;
	now: number;
}
interface Status {
	badge: "err" | "pause" | "ok" | "wait";
	title: string;
	count: string;
	sub: string;
	subTone: "muted" | "bad";
	button: "pause" | "resume" | "retry" | null;
}
interface Model {
	windowStatus: (f: Facts) => Status;
	footerText: (revision: number | null, serverVersion: string | null, live: number) => string;
	actionLabel: (summary: string, failed: boolean) => string;
}

function loadModel(): Model {
	const BEGIN = "// window-model:begin";
	const END = "// window-model:end";
	const start = uiHtml.indexOf(BEGIN);
	const end = uiHtml.indexOf(END);
	if (start < 0 || end < start) {
		throw new Error("ui.html has no window-model block");
	}
	const block = uiHtml.slice(uiHtml.indexOf("\n", start) + 1, end);
	return new Function(block + "; return { windowStatus, footerText, actionLabel };")() as Model;
}

const NOW = 100000;
const AT = 88000; // 12s before NOW

const facts = (over: Partial<Facts>): Facts => ({
	bridgeError: false,
	paused: false,
	live: 0,
	retryFailed: false,
	ctaState: null,
	lastAction: null,
	now: NOW,
	...over,
});

const ERR_ROW: Status = {
	badge: "err",
	title: "Something went wrong",
	count: "",
	sub: "Close this window and run it again",
	subTone: "muted",
	button: null,
};

describe("plugin window status", () => {
	let model: Model;
	beforeAll(() => {
		model = loadModel();
	});

	it("a plugin error wins over everything", () => {
		expect(model.windowStatus(facts({ bridgeError: true, live: 1, paused: true }))).toEqual(ERR_ROW);
	});

	it("paused", () => {
		expect(model.windowStatus(facts({ paused: true }))).toEqual({
			badge: "pause",
			title: "Paused",
			count: "",
			sub: "AI can't make changes",
			subTone: "muted",
			button: "resume",
		});
	});

	it("connected, nothing run yet", () => {
		expect(model.windowStatus(facts({ live: 1, ctaState: "on" }))).toEqual({
			badge: "ok",
			title: "Connected",
			count: "· 1 AI app",
			sub: "Ready",
			subTone: "muted",
			button: "pause",
		});
	});

	it("connected after a command", () => {
		const s = model.windowStatus(
			facts({ live: 2, lastAction: { summary: "Create rectangle", failed: false, at: AT } }),
		);
		expect(s).toEqual({
			badge: "ok",
			title: "Connected",
			count: "· 2 AI apps",
			sub: "12s ago: Create rectangle",
			subTone: "muted",
			button: "pause",
		});
	});

	it("an unnamed script reads Ran a script", () => {
		const s = model.windowStatus(
			facts({ live: 1, lastAction: { summary: "<Code> const x = 1", failed: false, at: AT } }),
		);
		expect(s.sub).toBe("12s ago: Ran a script");
		expect(s.subTone).toBe("muted");
	});

	it("a failed command turns the line red, not the icon", () => {
		const s = model.windowStatus(
			facts({ live: 1, lastAction: { summary: "Load font", failed: true, at: AT } }),
		);
		expect(s.sub).toBe("12s ago: Load font failed");
		expect(s.subTone).toBe("bad");
		expect(s.badge).toBe("ok");
	});

	it("a failed unnamed script reads Script failed", () => {
		const s = model.windowStatus(
			facts({ live: 1, lastAction: { summary: "<Code> const x = 1", failed: true, at: AT } }),
		);
		expect(s.sub).toBe("12s ago: Script failed");
		expect(s.subTone).toBe("bad");
	});

	it("a restart keeps every window amber", () => {
		const looking = {
			badge: "wait",
			title: "Looking for your AI app",
			count: "",
			sub: "Start it, or check it's running",
			subTone: "muted",
		};
		expect(model.windowStatus(facts({ live: 0, retryFailed: false, ctaState: "reconnect" }))).toEqual({
			...looking,
			button: "retry",
		});
		expect(model.windowStatus(facts({ live: 0, retryFailed: false, ctaState: "scanning" }))).toEqual({
			...looking,
			button: null,
		});
	});

	it("a failed press shows Couldn't connect", () => {
		expect(model.windowStatus(facts({ retryFailed: true, live: 0, ctaState: "reconnect" }))).toEqual({
			badge: "err",
			title: "Couldn't connect",
			count: "",
			sub: "Is your AI app open?",
			subTone: "muted",
			button: "retry",
		});
	});

	it("a connection clears Couldn't connect", () => {
		const s = model.windowStatus(facts({ retryFailed: true, live: 1, ctaState: "reconnect" }));
		expect(s.badge).toBe("ok");
		expect(s.title).toBe("Connected");
		expect(s.button).toBe("pause");
	});

	it("actionLabel names the action", () => {
		expect(model.actionLabel("Create rectangle", false)).toBe("Create rectangle");
		expect(model.actionLabel("Create rectangle", true)).toBe("Create rectangle failed");
		expect(model.actionLabel("<Code>", false)).toBe("Ran a script");
		expect(model.actionLabel("<Code>", true)).toBe("Script failed");
	});

	it("the activity header's version", () => {
		expect(model.footerText(2, "0.6.6", 1)).toBe("Plugin r2 · Server 0.6.6");
		expect(model.footerText(2, "0.6.6", 0)).toBe("Plugin r2");
		expect(model.footerText(null, null, 0)).toBe("Plugin —");
		expect(model.footerText(null, "0.6.6", 1)).toBe("Plugin — · Server 0.6.6");
	});
});

describe("plugin window size", () => {
	it("the window opens at its closed height", () => {
		// The two calls: at startup and in RELOAD_UI. A comment also names
		// figma.showUI(__html__), with no options.
		const calls = [...codeJs.matchAll(/figma\.showUI\(__html__,\s*(\{[^}]*\})\)/g)].map((m) => m[1]);
		expect(calls.length).toBe(2);
		for (const options of calls) {
			expect(options).toContain("height: 68");
		}
	});

	it("RESIZE_UI without a size falls back to the closed window, 240 x 68", () => {
		const start = codeJs.indexOf("else if (msg.type === 'RESIZE_UI')");
		const slice = codeJs.slice(start, codeJs.indexOf("else if (msg.type ===", start + 1));
		const resize = jest.fn();
		const run = new Function("msg", "figma", "if (false) {} " + slice);
		run({ type: "RESIZE_UI" }, { ui: { resize } });
		run({ type: "RESIZE_UI", width: 240, height: 169 }, { ui: { resize } });
		expect(resize.mock.calls).toEqual([
			[240, 68],
			[240, 169],
		]);
	});

	it("sendResize measures the fractional height, so the window never comes up 1px short", () => {
		const start = uiHtml.indexOf("    function sendResize() {");
		const end = uiHtml.indexOf("\n    }\n", start);
		const postMessage = jest.fn();
		const wrap = { offsetHeight: 67, getBoundingClientRect: () => ({ height: 67.4 }) };
		new Function(
			"document",
			"window",
			"parent",
			"var PLUGIN_WIDTH = 240;\n" + uiHtml.slice(start, end + 6) + "\nsendResize();",
		)(
			{ body: { offsetHeight: 0 }, querySelector: () => wrap },
			{ getComputedStyle: () => ({ paddingTop: "0px", paddingBottom: "0px" }) },
			{ postMessage },
		);
		expect(postMessage).toHaveBeenCalledWith({ pluginMessage: { type: "RESIZE_UI", width: 240, height: 68 } }, "*");
	});
});

describe("command summaries", () => {
	function loadSummariser(): (type: string, params: Record<string, unknown>) => string {
		const start = uiHtml.indexOf("    var COMMAND_LABELS = {");
		const fn = uiHtml.indexOf("function summariseCommand(", start);
		const end = uiHtml.indexOf("\n    }\n", fn);
		if (start < 0 || fn < 0 || end < 0) throw new Error("ui.html has no summariser");
		return new Function(uiHtml.slice(start, end + 6) + "\nreturn summariseCommand;")();
	}
	const summarise = (code: string) => loadSummariser()("EXECUTE_CODE", { code });

	it("a leading comment names the command", () => {
		expect(summarise("// Make a card\nfigma.createFrame()")).toBe("Make a card");
	});

	it("a bare // first line falls through to the Figma call", () => {
		expect(summarise("//\nconst r = figma.createRectangle()")).toBe("Create rectangle");
	});

	it("a separator comment such as // ===== falls through like a bare //", () => {
		expect(summarise("// =====\nconst r = figma.createRectangle()")).toBe("Create rectangle");
		expect(summarise("// ---- -- ----\nconst x = 1")).toBe("<Code> const x = 1");
	});

	it("a name in any script counts as a name", () => {
		expect(summarise("// カードを作る\nfigma.createFrame()")).toBe("カードを作る");
		expect(summarise("// 2\nfigma.createFrame()")).toBe("2");
	});

	it("a // with only spaces falls through to <Code>", () => {
		expect(summarise("//   \nconst x = 1")).toBe("<Code> const x = 1");
	});

	it("a script that is only // still gets a summary", () => {
		expect(summarise("//")).toBe("<Code>");
	});
});

/**
 * "Ready" means nothing the AI asked for has run yet. The plugin's own
 * handshake on each new connection (GET_FILE_INFO, forwarded as FILE_INFO)
 * must not become the last action; a command the server sends still does,
 * even a GET_FILE_INFO. This runs ui.html's real command wrapper,
 * initializeConnection and methodMap entry against fakes, with no DOM.
 */
describe("the last action counts only what the AI asked for", () => {
	function slice(from: string, to: string): string {
		const start = uiHtml.indexOf(from);
		if (start < 0) throw new Error(`ui.html has no ${JSON.stringify(from)}`);
		const end = uiHtml.indexOf(to, start);
		if (end < 0) throw new Error(`ui.html has no end ${JSON.stringify(to)} after ${JSON.stringify(from)}`);
		return uiHtml.slice(start, end + to.length);
	}

	type Reply = () => Promise<unknown>;

	function load(reply?: Reply) {
		const wrapper = slice("    var _origSendPluginCommand = window.sendPluginCommand;", "\n    };\n");
		const handshake = slice("      function initializeConnection(connWs, port) {", "\n      }\n");
		const entry = slice("'GET_FILE_INFO': function() {", "\n        }");

		const fileInfo = { fileKey: "k", forkPluginRevision: 2 };
		const raw = jest.fn((_type: string, _params: Record<string, unknown>) =>
			reply ? reply() : Promise.resolve({ success: true, fileInfo }),
		);
		const window: Record<string, unknown> = { sendPluginCommand: raw, __figmaVariablesReady: false };
		const logged: Array<{ message: string; level: string }> = [];
		const env = new Function(
			"window",
			"summariseCommand",
			"logWithHistory",
			"ensureLogRefs",
			"deriveAndRenderStatus",
			"var _lastAction = null; var logHistory = []; var logEntriesEl = null;\n" +
				wrapper +
				"\n" +
				handshake +
				"\nreturn { initializeConnection: initializeConnection, server: {" +
				entry +
				"}, lastAction: function () { return _lastAction; } };",
		)(
			window,
			(type: string) => (type === "GET_FILE_INFO" ? "Get file info" : type),
			(message: string, level: string) => logged.push({ message, level }),
			() => {},
			() => {},
		);
		return { env, raw, logged, fileInfo };
	}

	const settle = () => new Promise((resolve) => setImmediate(resolve));

	it("the connect handshake isn't the AI's action", async () => {
		const { env, raw, logged, fileInfo } = load();
		const ws = { readyState: 1, send: jest.fn() };
		env.initializeConnection(ws, 9223);
		await settle();
		expect(env.lastAction()).toBeNull();
		expect(raw).toHaveBeenCalledWith("GET_FILE_INFO", {});
		expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: "FILE_INFO", data: fileInfo }));
		expect(logged).toEqual([]);
	});

	it("a failed handshake is logged once, as an error", async () => {
		const { env, logged } = load(() => Promise.resolve({ success: false, error: "No document" }));
		const ws = { readyState: 1, send: jest.fn() };
		env.initializeConnection(ws, 9223);
		await settle();
		expect(logged).toHaveLength(1);
		expect(logged[0].level).toBe("error");
		expect(logged[0].message).toContain("No document");
		expect(ws.send).not.toHaveBeenCalled();
		expect(env.lastAction()).toBeNull();
	});

	it("a timed-out handshake is logged once, as an error", async () => {
		const { env, logged } = load(() =>
			Promise.reject(new Error("GET_FILE_INFO request timed out after 15000ms")),
		);
		const ws = { readyState: 1, send: jest.fn() };
		env.initializeConnection(ws, 9224);
		await settle();
		expect(logged).toHaveLength(1);
		expect(logged[0].level).toBe("error");
		expect(logged[0].message).toContain("timed out");
		expect(ws.send).not.toHaveBeenCalled();
		expect(env.lastAction()).toBeNull();
	});

	it("a GET_FILE_INFO the server sends still counts", async () => {
		const { env, logged } = load();
		await env.server.GET_FILE_INFO();
		expect(env.lastAction()).toMatchObject({ summary: "Get file info", failed: false });
		expect(logged).toEqual([{ message: "Get file info", level: "info" }]);
	});
});
