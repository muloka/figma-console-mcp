/**
 * The plugin window's icons and its action button, run from ui.html's own
 * code with no DOM. Icon strings are read the way an HTML parser reads
 * them: when a tag repeats an attribute, only the first one counts.
 * renderActionButton runs against a fake document.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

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

/** ui.html from `var SVG_OPEN` through the end of renderActionButton. */
function iconBlock(): string {
	const start = uiHtml.indexOf("    var SVG_OPEN = ");
	const fn = uiHtml.indexOf("function renderActionButton(", start);
	const end = uiHtml.indexOf("\n    }\n", fn);
	if (start < 0 || fn < 0 || end < 0) throw new Error("ui.html has no icon block");
	return uiHtml.slice(start, end + "\n    }\n".length);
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
		iconBlock() +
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
