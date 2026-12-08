/**
 * #31: whole-script checks on the plugin. Slice tests only exercise the
 * blocks they cut out, so these check the rest:
 *  - code.js and ui.html's inline script parse;
 *  - every window.<name>(…) call in ui.html's method table, and every inline
 *    onclick, names a function the script defines (TypeScript reads
 *    `window.setNodeFills` as a property access, so it can't catch these);
 *  - neither script uses a name nothing declares, such as a call to a
 *    function a release deleted.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	PLUGIN_GLOBALS,
	inlineScript,
	onclickTargets,
	syntaxError,
	undeclaredNames,
	undefinedOnclickTargets,
	undefinedWindowCalls,
	windowCalls,
} from "./helpers/plugin-script-checks";
import { uiSection } from "./helpers/plugin-sections";

const PLUGIN_DIR = join(__dirname, "..", "figma-desktop-bridge");
const codeJs = readFileSync(join(PLUGIN_DIR, "code.js"), "utf8");
const uiHtml = readFileSync(join(PLUGIN_DIR, "ui.html"), "utf8");

const ES2020 = ["lib.es2020.d.ts"];
const ES2020_DOM = ["lib.es2020.d.ts", "lib.dom.d.ts"];

describe("the checks can fail", () => {
	it("syntaxError reports a script that doesn't parse", () => {
		expect(syntaxError("function (", "x.js")).not.toBeNull();
	});

	it("syntaxError passes a script that parses", () => {
		expect(syntaxError("var a = 1;", "x.js")).toBeNull();
	});

	it("undefinedWindowCalls reports a method-table call to an undefined function", () => {
		expect(
			undefinedWindowCalls(
				"window.a = function () {};",
				"'A': function () { return window.a(); }, 'B': function () { return window.b(); }",
			),
		).toEqual(["b"]);
	});

	it("undefinedOnclickTargets reports an onclick naming an undefined function", () => {
		expect(
			undefinedOnclickTargets(
				'<button onclick="go()">x</button><button onclick="gone()">y</button><script>function go() {}</script>',
				"function go() {}",
			),
		).toEqual(["gone"]);
	});

	it("windowCalls lists each window.<name>( call", () => {
		expect(windowCalls("'A': function () { return window.a(); }, 'B': function () { return window.b(1) || window.a(); }")).toEqual([
			"a",
			"b",
			"a",
		]);
	});

	it("onclickTargets lists the function each onclick calls", () => {
		expect(onclickTargets('<button onclick="go()">x</button><button onclick=\'stop(1)\'>y</button>')).toEqual(["go", "stop"]);
	});

	it("onclickTargets refuses an onclick it can't read, rather than skipping it", () => {
		expect(() => onclickTargets('<button onclick="window.go()">x</button>')).toThrow(/onclick.*window\.go\(\)/);
	});

	it("undeclaredNames reports a call to an undeclared function", () => {
		const found = undeclaredNames("foo();", { lib: ES2020, globals: PLUGIN_GLOBALS });
		expect(found).toHaveLength(1);
		expect(found[0]).toContain("foo");
	});

	it("undeclaredNames accepts the plugin's globals", () => {
		expect(
			undeclaredNames("figma.notify('x'); setTimeout(function () {}, 0);", { lib: ES2020, globals: PLUGIN_GLOBALS }),
		).toEqual([]);
	});
});

describe("the plugin's scripts", () => {
	it("ui.html's inline script compiles", () => {
		expect(syntaxError(inlineScript(uiHtml), "ui.html")).toBeNull();
	});

	it("code.js compiles", () => {
		expect(syntaxError(codeJs, "code.js")).toBeNull();
	});

	it("every method-table call names a defined window function", () => {
		const table = uiSection("method-table");
		expect(windowCalls(table).length).toBeGreaterThanOrEqual(30);
		expect(undefinedWindowCalls(inlineScript(uiHtml), table)).toEqual([]);
	});

	it("every onclick names a defined function", () => {
		expect(onclickTargets(uiHtml).length).toBeGreaterThanOrEqual(6);
		expect(undefinedOnclickTargets(uiHtml, inlineScript(uiHtml))).toEqual([]);
	});

	it("code.js uses no undeclared name", () => {
		expect(undeclaredNames(codeJs, { lib: ES2020, globals: PLUGIN_GLOBALS })).toEqual([]);
	});

	it("ui.html's script uses no undeclared name", () => {
		expect(undeclaredNames(inlineScript(uiHtml), { lib: ES2020_DOM, globals: "" })).toEqual([]);
	});
});
