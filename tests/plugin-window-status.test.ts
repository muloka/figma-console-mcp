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
	sub: "Close this window and run the plugin again",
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
});
