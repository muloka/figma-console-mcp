/**
 * The activity log's thin scrollbar: ui.html measures a scrollbar at startup
 * and, where scrollbars take up room, marks body[data-scrollbars="thin"]. The
 * log's scrollbar is styled only through ::-webkit-scrollbar, in each theme's
 * colours.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const UI = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "ui.html"), "utf8");
const CSS = UI.replace(/\/\*[\s\S]*?\*\//g, "");

/** Runs the startup marker against a page whose scrollbars are `scrollbarWidth` wide. */
function runMarker(scrollbarWidth: number) {
	const start = UI.indexOf("(function markScrollbarKind() {");
	expect(start).toBeGreaterThan(-1);
	const end = UI.indexOf("})();", start);
	expect(end).toBeGreaterThan(start);
	const children: unknown[] = [];
	const body = {
		dataset: {} as Record<string, string>,
		appendChild: (el: unknown) => children.push(el),
		removeChild: (el: unknown) => children.splice(children.indexOf(el), 1),
	};
	const document = {
		body,
		createElement: () => {
			const style = { cssText: "" };
			return {
				style,
				get offsetWidth() {
					return 50;
				},
				get clientWidth() {
					return style.cssText.includes("overflow:scroll") && children.length > 0 ? 50 - scrollbarWidth : 50;
				},
			};
		},
	};
	new Function("document", UI.slice(start, end + "})();".length))(document);
	return { marker: body.dataset.scrollbars, leftBehind: children.length };
}

function block(selector: string): string {
	const i = CSS.indexOf(selector + " {");
	expect(i).toBeGreaterThan(-1);
	return CSS.slice(i, CSS.indexOf("}", i));
}

describe("plugin window: activity log scrollbar", () => {
	it("where scrollbars take up room (Windows, Linux, a Mac set to always show them), the log gets the thin one", () => {
		expect(runMarker(17)).toEqual({ marker: "thin", leftBehind: 0 });
		expect(runMarker(15)).toEqual({ marker: "thin", leftBehind: 0 });
	});

	it("overlay scrollbars, which take no room (macOS by default), are left alone", () => {
		expect(runMarker(0)).toEqual({ marker: undefined, leftBehind: 0 });
	});

	it("the thin scrollbar rules are scoped to the marked log", () => {
		const rules = CSS.match(/[^{}]*::-webkit-scrollbar[^{]*\{/g) ?? [];
		expect(rules.length).toBeGreaterThanOrEqual(4);
		for (const rule of rules) expect(rule).toContain('body[data-scrollbars="thin"] .log-entries::-webkit-scrollbar');
	});

	it("each theme gives the thumb its own colour and sets its color-scheme", () => {
		for (const [theme, scheme] of [
			["dark", "dark"],
			["light", "light"],
		]) {
			const b = block(`body[data-theme="${theme}"]`);
			expect(b).toContain(`color-scheme: ${scheme};`);
			expect(b).toMatch(/--scroll-thumb:\s*rgba\(/);
			expect(b).toMatch(/--scroll-thumb-hover:\s*rgba\(/);
		}
		expect(block('body[data-scrollbars="thin"] .log-entries::-webkit-scrollbar-thumb')).toContain(
			"background-color: var(--scroll-thumb);",
		);
		expect(block('body[data-scrollbars="thin"] .log-entries::-webkit-scrollbar-thumb:hover')).toContain(
			"background-color: var(--scroll-thumb-hover);",
		);
	});

	it("never sets scrollbar-width or scrollbar-color, which switch ::-webkit-scrollbar off in Chromium", () => {
		expect(UI).not.toMatch(/scrollbar-(width|color)\s*:/);
	});
});
