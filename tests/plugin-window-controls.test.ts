/**
 * The plugin window's icons and its action button, run from ui.html's own
 * code with no DOM. Icon strings are read the way an HTML parser reads
 * them: when a tag repeats an attribute, only the first one counts.
 * renderActionButton runs against a fake document.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { uiSection } from "./helpers/plugin-sections";

const uiHtml = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "ui.html"), "utf8");

interface FakeEl {
	id: string;
	hidden: boolean;
	innerHTML: string;
	title: string;
	setAttribute(name: string, value: string): void;
	getAttribute(name: string): string | null;
	classList: { toggle(name: string, on?: boolean): void };
	focus(): void;
}
interface FakeDoc {
	activeElement: FakeEl | null;
	getElementById(id: string): FakeEl | null;
	el(id: string): FakeEl;
}
interface Icons {
	SVG_OPEN: string;
	ACTION_BUTTONS: Record<"pause" | "resume" | "retry", { label: string; svg: string }>;
	statusIconSvg: (badge: string) => string;
	renderActionButton: (id: string, action: string | null) => void;
}

function fakeDocument(): FakeDoc {
	const els: Record<string, FakeEl> = {};
	const doc: FakeDoc = {
		activeElement: null,
		getElementById: (id) => els[id] ?? null,
		el: (id) => els[id],
	};
	for (const id of ["action-btn", "activity-btn", "mini-action-btn", "mini-expand-btn", "other"]) {
		const attrs: Record<string, string> = {};
		const el: FakeEl = {
			id,
			hidden: false,
			innerHTML: "",
			title: "",
			setAttribute: (name, value) => {
				attrs[name] = String(value);
			},
			getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
			classList: { toggle: () => {} },
			focus: () => {
				doc.activeElement = el;
			},
		};
		els[id] = el;
	}
	return doc;
}

function load(doc: FakeDoc = fakeDocument()): Icons {
	return new Function(
		"document",
		uiSection("action-buttons") +
			"\nreturn { SVG_OPEN: SVG_OPEN, ACTION_BUTTONS: ACTION_BUTTONS, statusIconSvg: statusIconSvg, renderActionButton: renderActionButton };",
	)(doc) as Icons;
}

interface Tag {
	name: string;
	attrs: Array<[string, string]>;
}

/** Every start tag in `html`, with its attributes in source order. */
function tags(html: string): Tag[] {
	const out: Tag[] = [];
	const tagRe = /<([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g;
	let m: RegExpExecArray | null;
	while ((m = tagRe.exec(html)) !== null) {
		const attrs: Array<[string, string]> = [];
		const attrRe = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
		let a: RegExpExecArray | null;
		while ((a = attrRe.exec(m[2])) !== null) {
			attrs.push([a[1].toLowerCase(), a[2] ?? a[3] ?? a[4] ?? ""]);
		}
		out.push({ name: m[1].toLowerCase(), attrs });
	}
	return out;
}

/** The value the HTML parser keeps: the first occurrence. */
function attr(tag: Tag, name: string): string | null {
	const hit = tag.attrs.find(([n]) => n === name);
	return hit ? hit[1] : null;
}

function repeated(tag: Tag): string[] {
	const names = tag.attrs.map(([n]) => n);
	return names.filter((n, i) => names.indexOf(n) !== i);
}

/** The fill a path is drawn with: its own, else its svg's. */
function pathFill(svg: string): string | null {
	const t = tags(svg);
	const root = t.find((x) => x.name === "svg");
	const path = t.find((x) => x.name === "path");
	if (!root || !path) throw new Error("not an icon: " + svg);
	return attr(path, "fill") ?? attr(root, "fill");
}

describe("plugin window icons", () => {
	const icons = load();
	const iconStrings: Array<[string, string]> = [
		...Object.entries(icons.ACTION_BUTTONS).map(([k, v]): [string, string] => [k, v.svg]),
		...["ok", "pause", "err", "wait"].map((b): [string, string] => ["status " + b, icons.statusIconSvg(b)]),
	];

	it("no icon tag repeats an attribute (the parser would drop the second)", () => {
		for (const [name, svg] of iconStrings) {
			for (const tag of tags(svg)) {
				expect({ icon: name, tag: tag.name, repeated: repeated(tag) }).toEqual({ icon: name, tag: tag.name, repeated: [] });
			}
		}
	});

	it("no tag in the window's markup repeats an attribute", () => {
		const markup = uiHtml.slice(0, uiHtml.indexOf("<script>"));
		const all = tags(markup);
		expect(all.length).toBeGreaterThan(20);
		for (const tag of all) {
			expect({ tag: tag.name, repeated: repeated(tag) }).toEqual({ tag: tag.name, repeated: [] });
		}
	});

	it("Resume's play icon is filled", () => {
		expect(pathFill(icons.ACTION_BUTTONS.resume.svg)).toBe("currentColor");
	});

	it("Pause and Try again stay outlines", () => {
		expect(pathFill(icons.ACTION_BUTTONS.pause.svg)).toBe("none");
		expect(pathFill(icons.ACTION_BUTTONS.retry.svg)).toBe("none");
	});
});

describe("plugin window action button focus", () => {
	it("a focused action button that hides hands focus to Activity", () => {
		const doc = fakeDocument();
		const { renderActionButton } = load(doc);
		renderActionButton("action-btn", "retry");
		doc.el("action-btn").focus();
		renderActionButton("action-btn", null);
		expect(doc.el("action-btn").hidden).toBe(true);
		expect(doc.activeElement?.id).toBe("activity-btn");
	});

	it("in the minimized row, it hands focus to Expand", () => {
		const doc = fakeDocument();
		const { renderActionButton } = load(doc);
		renderActionButton("mini-action-btn", "resume");
		doc.el("mini-action-btn").focus();
		renderActionButton("mini-action-btn", null);
		expect(doc.activeElement?.id).toBe("mini-expand-btn");
	});

	it("an unfocused action button hides without moving focus", () => {
		const doc = fakeDocument();
		const { renderActionButton } = load(doc);
		renderActionButton("action-btn", "retry");
		doc.el("other").focus();
		renderActionButton("action-btn", null);
		expect(doc.activeElement?.id).toBe("other");
	});

	it("a button that changes action keeps its focus", () => {
		const doc = fakeDocument();
		const { renderActionButton } = load(doc);
		renderActionButton("action-btn", "pause");
		doc.el("action-btn").focus();
		renderActionButton("action-btn", "resume");
		expect(doc.el("action-btn").hidden).toBe(false);
		expect(doc.el("action-btn").getAttribute("aria-label")).toBe("Resume");
		expect(doc.activeElement?.id).toBe("action-btn");
	});
});

describe("the connection button", () => {
	type Conn = { ws: { readyState: number } };

	function load() {
		const conns: Conn[] = [];
		let paused = false;
		const logged: Array<{ message: string; level: string }> = [];
		const window = {
			__wsGetActiveConnections: () => conns,
			__wsIsPaused: () => paused,
			__wsIsScanning: () => false,
			__wsManualScan: jest.fn(() => {
				paused = false;
			}),
			__wsDisconnectAll: jest.fn(() => {
				conns.length = 0;
				paused = true;
			}),
		};
		const code =
			"var _ctaState = null; var _retryFailed = false;\n" +
			uiSection("count-live") +
			uiSection("pause-resume") +
			"\nreturn { toggle: toggleLocalConnection, reconcileCta: reconcileCta, state: function () { return { ctaState: _ctaState, retryFailed: _retryFailed }; } };";
		const api = new Function("window", "deriveAndRenderStatus", "logWithHistory", code)(
			window,
			() => {},
			(message: string, level: string) => logged.push({ message, level }),
		);
		return { api, window, conns, logged };
	}

	beforeEach(() => jest.useFakeTimers());
	afterEach(() => {
		jest.clearAllTimers();
		jest.useRealTimers();
	});

	it("Pause right after Resume connects pauses at once, and stays paused", () => {
		const { api, window, conns, logged } = load();
		api.toggle("retry");
		expect(api.state().ctaState).toBe("scanning");
		conns.push({ ws: { readyState: 1 } }); // connected ~50ms later; Pause shows
		jest.advanceTimersByTime(50);

		api.toggle("pause");
		expect(window.__wsDisconnectAll).toHaveBeenCalledTimes(1);
		expect(api.state().ctaState).toBe("paused");

		jest.advanceTimersByTime(15000); // the press's poller would have given up by now
		expect(api.state()).toEqual({ ctaState: "paused", retryFailed: false });
		expect(logged.filter((e) => e.level === "error")).toEqual([]);
	});

	it("Resume and Try again are still ignored while a press is polling", () => {
		const { api, window } = load();
		api.toggle("retry");
		api.toggle("resume");
		api.toggle("retry");
		expect(window.__wsManualScan).toHaveBeenCalledTimes(1);
	});

	it("the press's poller counts only open connections", () => {
		const { api, conns } = load();
		api.toggle("retry");
		conns.push({ ws: { readyState: 0 } }); // still connecting: not live
		jest.advanceTimersByTime(11000);
		expect(api.state()).toEqual({ ctaState: "reconnect", retryFailed: true });
	});

	it("the press's poller turns the button to Pause on a live connection", () => {
		const { api, conns } = load();
		api.toggle("retry");
		conns.push({ ws: { readyState: 1 } });
		jest.advanceTimersByTime(500);
		expect(api.state().ctaState).toBe("on");
	});

	it("a second click of a double-click doesn't resume", () => {
		const { api, window } = load();
		api.toggle("pause");
		api.toggle("resume", { detail: 2 });
		expect(window.__wsManualScan).not.toHaveBeenCalled();
		expect(api.state().ctaState).toBe("paused");
	});

	it("a key press resumes", () => {
		const { api, window } = load();
		api.toggle("pause");
		api.toggle("resume", { detail: 0 });
		expect(window.__wsManualScan).toHaveBeenCalledTimes(1);
	});

	it("a call with no event resumes", () => {
		const { api, window } = load();
		api.toggle("pause");
		api.toggle("resume");
		expect(window.__wsManualScan).toHaveBeenCalledTimes(1);
	});

	it("a single click resumes", () => {
		const { api, window } = load();
		api.toggle("pause");
		api.toggle("resume", { detail: 1 });
		expect(window.__wsManualScan).toHaveBeenCalledTimes(1);
	});

	it("a double-click on Resume doesn't pause once a server connects", () => {
		const { api, window, conns } = load();
		api.toggle("pause");
		(window.__wsDisconnectAll as jest.Mock).mockClear();
		api.toggle("resume", { detail: 1 });
		conns.push({ ws: { readyState: 1 } }); // connects; the button now says Pause
		jest.advanceTimersByTime(50);
		api.toggle("pause", { detail: 2 });
		expect(window.__wsDisconnectAll).not.toHaveBeenCalled();
		expect(api.state().ctaState).not.toBe("paused");
	});

	it("a double-click on Try again doesn't pause", () => {
		const { api, window, conns } = load();
		api.toggle("retry", { detail: 1 });
		conns.push({ ws: { readyState: 1 } });
		jest.advanceTimersByTime(50);
		api.toggle("pause", { detail: 2 });
		expect(window.__wsDisconnectAll).not.toHaveBeenCalled();
		expect(api.state().ctaState).not.toBe("paused");
	});

	it("a key press still pauses", () => {
		const { api, window, conns } = load();
		api.toggle("resume", { detail: 1 });
		conns.push({ ws: { readyState: 1 } });
		jest.advanceTimersByTime(1000);
		api.toggle("pause", { detail: 0 });
		expect(window.__wsDisconnectAll).toHaveBeenCalledTimes(1);
		expect(api.state().ctaState).toBe("paused");
	});

	it("Resume's poller leaves the Connected line to the connection code", () => {
		const { api, conns, logged } = load();
		api.toggle("resume");
		conns.push({ ws: { readyState: 1 } });
		jest.advanceTimersByTime(1000);
		expect(logged.filter((e) => e.message === "Connected")).toEqual([]);
		expect(api.state().ctaState).toBe("on");
	});

	it("both connection buttons pass the click event", () => {
		const call = 'onclick="toggleLocalConnection(this.dataset.action, event)"';
		expect(uiHtml.split(call).length - 1).toBe(2);
		expect(uiHtml).not.toContain('onclick="toggleLocalConnection(this.dataset.action)"');
	});

	it("reconcileCta counts only open connections", () => {
		const { api, conns } = load();
		conns.push({ ws: { readyState: 2 } }); // closing
		api.reconcileCta();
		expect(api.state().ctaState).toBe("reconnect");
		conns.push({ ws: { readyState: 1 } });
		api.reconcileCta();
		expect(api.state().ctaState).toBe("on");
	});
});

describe("the minimized setting", () => {
	function load() {
		const body = { dataset: {} as Record<string, string> };
		const parent = { postMessage: jest.fn() };
		const setLogOpen = jest.fn();
		const code =
			"var _minimized = false; var _viewChosenByClick = false;\n" +
			uiSection("set-minimized") +
			"\nreturn setMinimized;";
		const setMinimized = new Function("document", "parent", "setLogOpen", "deriveAndRenderStatus", "autoResize", code)(
			{ body },
			parent,
			setLogOpen,
			() => {},
			() => {},
		) as (on: boolean, persist: boolean) => void;
		return { setMinimized, body, parent };
	}

	it("a click before the stored setting arrives wins", () => {
		const { setMinimized, body, parent } = load();
		setMinimized(true, true); // the person minimizes at once
		setMinimized(false, false); // then UI_PREFS arrives: "not minimized"
		expect(body.dataset.minimized).toBe("true");
		expect(parent.postMessage).toHaveBeenCalledTimes(1);
		expect(parent.postMessage).toHaveBeenCalledWith({ pluginMessage: { type: "SET_UI_PREFS", minimized: true } }, "*");
	});

	it("with no click yet, the stored setting applies and isn't written back", () => {
		const { setMinimized, body, parent } = load();
		setMinimized(true, false);
		expect(body.dataset.minimized).toBe("true");
		expect(parent.postMessage).not.toHaveBeenCalled();
	});

	it("later clicks still change the view", () => {
		const { setMinimized, body } = load();
		setMinimized(true, true);
		setMinimized(false, true);
		expect(body.dataset.minimized).toBe("false");
	});
});

describe("focus after the update strip's × and Copy", () => {
	function fakeEl(doc: { activeElement: unknown }, id: string) {
		const el: Record<string, any> = {
			id,
			style: {},
			focus: () => {
				doc.activeElement = el;
			},
		};
		return el;
	}

	it("dismissing the update strip from inside it moves focus to Activity", () => {
		const doc: Record<string, any> = { activeElement: null };
		const dismiss = fakeEl(doc, "dismiss");
		const els: Record<string, any> = {
			"activity-btn": fakeEl(doc, "activity-btn"),
			"update-strip": { contains: (el: unknown) => el === dismiss },
		};
		doc.getElementById = (id: string) => els[id] ?? null;
		doc.activeElement = dismiss;
		const code =
			"var _updateBannerDismissed = false;\n" +
			uiSection("dismiss-update-banner") +
			"\nreturn dismissUpdateBanner;";
		const dismissUpdateBanner = new Function("document", "renderUpdateNotice", "autoResize", code)(
			doc,
			() => {
				doc.activeElement = { id: "body" }; // the strip hides; focus falls to body
			},
			() => {},
		);
		dismissUpdateBanner();
		expect(doc.activeElement.id).toBe("activity-btn");
	});

	it("dismissing with focus elsewhere leaves focus alone", () => {
		const doc: Record<string, any> = { activeElement: null };
		const other = fakeEl(doc, "other");
		const els: Record<string, any> = {
			"activity-btn": fakeEl(doc, "activity-btn"),
			"update-strip": { contains: () => false },
		};
		doc.getElementById = (id: string) => els[id] ?? null;
		doc.activeElement = other;
		const code =
			"var _updateBannerDismissed = false;\n" +
			uiSection("dismiss-update-banner") +
			"\nreturn dismissUpdateBanner;";
		new Function("document", "renderUpdateNotice", "autoResize", code)(doc, () => {}, () => {})();
		expect(doc.activeElement.id).toBe("other");
	});

	function runCopy(focusVisible: boolean | "throws") {
		const doc: Record<string, any> = { activeElement: null };
		const copyBtn = fakeEl(doc, "log-copy-btn");
		copyBtn.matches = (sel: string) => {
			if (sel !== ":focus-visible") throw new Error("unexpected selector " + sel);
			if (focusVisible === "throws") throw new SyntaxError("unsupported selector");
			return focusVisible;
		};
		doc.activeElement = copyBtn;
		doc.getElementById = (id: string) => (id === "log-copy-btn" ? copyBtn : null);
		doc.createElement = () => {
			const ta = fakeEl(doc, "textarea");
			ta.select = () => {
				doc.activeElement = ta;
			};
			return ta;
		};
		doc.body = {
			appendChild: () => {},
			removeChild: (el: unknown) => {
				if (doc.activeElement === el) doc.activeElement = { id: "body" };
			},
		};
		doc.execCommand = () => true;
		const logged: string[] = [];
		const code =
			"var logHistory = [{ ts: 't', level: 'info', message: 'm' }]; var PLUGIN_REVISION = 2; var PLUGIN_VERSION = 'v1.35.0';\n" +
			uiSection("copy-log") +
			"\nreturn copyLogToClipboard;";
		new Function("document", "logWithHistory", code)(doc, (m: string) => logged.push(m))();
		expect(logged[0]).toMatch(/^Copied to clipboard/);
		return doc.activeElement.id as string;
	}

	it("Copy pressed from the keyboard keeps focus on the Copy button", () => {
		expect(runCopy(true)).toBe("log-copy-btn");
	});

	it("Copy clicked with the mouse doesn't refocus it, so no focus ring shows", () => {
		expect(runCopy(false)).toBe("body");
	});

	it("without :focus-visible support, Copy keeps its focus", () => {
		expect(runCopy("throws")).toBe("log-copy-btn");
	});
});

describe("hover and open look different", () => {
	const style = uiHtml.slice(uiHtml.indexOf("<style>"), uiHtml.indexOf("</style>"));
	const block = (selector: string): string => {
		const start = style.indexOf(selector + " {");
		expect(start).toBeGreaterThan(-1);
		return style.slice(start, style.indexOf("}", start));
	};
	const prop = (text: string, name: string): string | undefined =>
		new RegExp("(?:^|[\\s;{])" + name + ":\\s*([^;]+);").exec(text)?.[1].trim();

	for (const theme of ["dark", "light"]) {
		it(`${theme} theme: hover differs from pressed`, () => {
			const b = block(`body[data-theme="${theme}"]`);
			const hover = prop(b, "--hover-bg");
			expect(hover).toBeDefined();
			expect(hover).not.toBe(prop(b, "--pressed-bg"));
		});
	}

	it(".btn:hover uses the hover colour; an open button keeps the pressed one, declared later", () => {
		expect(prop(block(".btn:hover"), "background")).toBe("var(--hover-bg)");
		expect(prop(block('.btn[aria-expanded="true"]'), "background")).toBe("var(--pressed-bg)");
		expect(style.indexOf('.btn[aria-expanded="true"] {')).toBeGreaterThan(
			style.indexOf(".btn:hover {"),
		);
	});
});
