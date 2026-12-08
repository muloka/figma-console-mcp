/**
 * The Token Browser's value cells (#46). A composed colour ("grey/900 at 50%")
 * used to fall into the COLOR branch, which read `value.r` and drew black.
 */
import { copyAttr, esc, fmtCell } from "../src/apps/token-browser/ui/cell-format";

const alias = (id: string) => ({ type: "VARIABLE_ALIAS", id });
const allVars = [
	{ id: "VariableID:1:1", name: "grey/900", resolvedType: "COLOR" },
	{ id: "VariableID:1:2", name: "opacity/half", resolvedType: "FLOAT" },
];

describe("Token Browser cells", () => {
	it("shows a composed colour with an aliased colour as the colour's name and the opacity", () => {
		const html = fmtCell("COLOR", { color: alias("VariableID:1:1"), opacity: 50 }, allVars);
		expect(html).toContain("→ 900 · 50%");
		expect(html).toContain('class="alias-ref"');
		expect(html).toContain('title="Color at an opacity: grey/900 at 50%"');
		expect(html).not.toContain("#000000");
		expect(html).not.toContain("swatch");
	});

	it("shows a composed colour with a literal colour and an aliased opacity", () => {
		const html = fmtCell("COLOR", { color: { r: 1, g: 0, b: 0, a: 1 }, opacity: alias("VariableID:1:2") }, allVars);
		expect(html).toContain("→ #FF0000 · half");
		expect(html).toContain('title="Color at an opacity: #FF0000 at opacity/half"');
	});

	it("shows an aliased part it can't find as ref", () => {
		const html = fmtCell("COLOR", { color: alias("VariableID:9:9"), opacity: 25 }, allVars);
		expect(html).toContain("→ ref · 25%");
		expect(html).toContain('title="Color at an opacity: unresolved VariableID:9:9 at 25%"');
	});

	it("gives a composed colour no click-to-copy, like an alias", () => {
		expect(copyAttr("COLOR", { color: alias("VariableID:1:1"), opacity: 50 })).toBe("");
		expect(copyAttr("COLOR", alias("VariableID:1:1"))).toBe("");
	});

	it("still shows a plain colour as a swatch and its hex, and copies the hex", () => {
		const red = { r: 1, g: 0, b: 0, a: 1 };
		const html = fmtCell("COLOR", red, allVars);
		expect(html).toContain('<span class="swatch" style="background:rgba(255,0,0,1)"></span>#FF0000');
		expect(copyAttr("COLOR", red)).toBe('data-copy="#FF0000" title="Click to copy: #FF0000"');
	});

	it("escapes a variable name that holds markup or quotes, in the text and in the title", () => {
		const vars = [{ id: "VariableID:2:1", name: `x/<b>&"'`, resolvedType: "COLOR" }];
		const html = fmtCell("COLOR", { color: alias("VariableID:2:1"), opacity: 50 }, vars);
		expect(html).toContain(`→ &lt;b&gt;&amp;"' · 50%`);
		expect(html).toContain('title="Color at an opacity: x/&lt;b&gt;&amp;&quot;&#39; at 50%"');
		expect(html).not.toContain("<b>");
		expect(esc("a < b & c > d")).toBe("a &lt; b &amp; c &gt; d");
	});

	it("escapes a missing value as empty text, as the DOM helper did", () => {
		expect(esc(undefined)).toBe("");
		expect(esc(null)).toBe("");
	});
});
