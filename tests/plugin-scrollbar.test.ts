/**
 * The activity log's thin scrollbar: ui.html marks platforms other than macOS
 * with body[data-scrollbars="thin"], and styles the log's scrollbar only
 * through ::-webkit-scrollbar.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const UI = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "ui.html"), "utf8");

function runMarker(nav: Record<string, unknown>): Record<string, string> {
	const start = UI.indexOf("(function markScrollbarPlatform() {");
	expect(start).toBeGreaterThan(-1);
	const end = UI.indexOf("})();", start);
	expect(end).toBeGreaterThan(start);
	const body = { dataset: {} as Record<string, string> };
	new Function("navigator", "document", UI.slice(start, end + "})();".length))(nav, { body });
	return body.dataset;
}

describe("plugin window: activity log scrollbar", () => {
	it("Windows gets the thin scrollbar", () => {
		expect(runMarker({ userAgentData: { platform: "Windows" }, platform: "Win32" }).scrollbars).toBe("thin");
	});

	it("without userAgentData, navigator.platform decides", () => {
		expect(runMarker({ platform: "Win32" }).scrollbars).toBe("thin");
		expect(runMarker({ platform: "MacIntel" }).scrollbars).toBeUndefined();
	});

	it("macOS keeps its own overlay scrollbar", () => {
		expect(runMarker({ userAgentData: { platform: "macOS" }, platform: "MacIntel" }).scrollbars).toBeUndefined();
	});

	it("the thin scrollbar rules are scoped to the marked log", () => {
		const css = UI.replace(/\/\*[\s\S]*?\*\//g, "");
		const rules = css.match(/[^{}]*::-webkit-scrollbar[^{]*\{/g) ?? [];
		expect(rules.length).toBeGreaterThanOrEqual(4);
		for (const rule of rules) expect(rule).toContain('body[data-scrollbars="thin"] .log-entries::-webkit-scrollbar');
	});

	it("never sets scrollbar-width or scrollbar-color, which switch ::-webkit-scrollbar off in Chromium", () => {
		expect(UI).not.toMatch(/scrollbar-(width|color)\s*:/);
	});
});
