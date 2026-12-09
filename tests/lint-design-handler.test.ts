/**
 * Runs the REAL LINT_DESIGN handler from figma-desktop-bridge/code.js against
 * mock nodes. Covers false positives found grading a generated sign-up form:
 *  - a transparent (0% opacity) fill read as solid black
 *  - an input whose border meets 3:1 flagged because its fill doesn't
 */
import { hex, lint, node, solid } from "./helpers/lint-tree";

/** Dark sign-up form: page #131311, inputs with #1D1D1A fill + border, checkbox, link. */
function signUpForm(border: string) {
	const input = (y: number) =>
		node("Input", {
			type: "INSTANCE",
			y,
			w: 416,
			h: 92,
			children: [
				node("al-c-input__input", { y: y + 24, w: 416, h: 40, fills: solid("#1D1D1A"), strokes: solid(border) }),
				node("al-c-input__footer", { y: y + 68, w: 74, h: 20 }),
				node("al-c-input__field-notes", { y: y + 68, w: 74, h: 20 }),
			],
		});
	const checkbox = node("Checkbox", {
		type: "INSTANCE",
		y: 320,
		w: 149,
		h: 20,
		children: [
			node("al-c-checkbox__container", {
				y: 320,
				w: 149,
				h: 20,
				children: [
					node("al-c-checkbox__checkbox", { y: 321, w: 18, h: 18, fills: [{ type: "SOLID", visible: true, opacity: 0, color: hex("#000000") }] }),
					node("al-c-checkbox__label", { x: 22, y: 320, w: 127, h: 20 }),
				],
			}),
		],
	});
	const button = node("Button", { type: "INSTANCE", y: 356, w: 416, h: 40, fills: solid("#8EA6FF") });
	const link = node("Link", { type: "INSTANCE", y: 412, w: 248, h: 20 });
	return node("Sign-up", { fills: solid("#131311"), w: 480, h: 500, children: [input(0), input(108), input(216), checkbox, button, link] });
}

describe("paint alpha (WCAG 1.4.3)", () => {
	const text = () => node("Label", { type: "TEXT", fills: solid("#CCCCCC") });
	const tree = (panelFills: any[], pageFill = "#121212") =>
		node("Page root", { fills: solid(pageFill), children: [node("Panel", { fills: panelFills, children: [text()] })] });

	it("text over a clear (0%) fill is measured against the background below it", async () => {
		const { by } = await lint(tree(solid("#FFFFFF", 0)));
		expect(by["wcag-contrast"] ?? []).toEqual([]);
	});

	it("text over a faint (5%) fill is too", async () => {
		const { by } = await lint(tree(solid("#FFFFFF", 0.05)));
		expect(by["wcag-contrast"] ?? []).toEqual([]);
	});

	it("a paint's color alpha counts as well as its opacity", async () => {
		const fills = [{ type: "SOLID", visible: true, opacity: 1, color: { ...hex("#FFFFFF"), a: 0.05 } }];
		const { by } = await lint(tree(fills));
		expect(by["wcag-contrast"] ?? []).toEqual([]);
	});

	it("a fill at exactly 10% still counts", async () => {
		const { by } = await lint(tree(solid("#FFFFFF", 0.1)));
		expect(by["wcag-contrast"]).toHaveLength(1);
		expect(by["wcag-contrast"][0]).toMatchObject({ bg: "#FFFFFF", approximate: true });
	});

	it("a clear fill over a light page surfaces the true finding", async () => {
		const { by } = await lint(tree(solid("#000000", 0), "#FFFFFF"));
		expect(by["wcag-contrast"]).toHaveLength(1);
		expect(by["wcag-contrast"][0]).toMatchObject({ ratio: "1.6:1", bg: "#FFFFFF" });
		expect(by["wcag-contrast"][0].approximate).toBeUndefined();
	});
});

describe("non-text contrast on either side (WCAG 1.4.11)", () => {
	it("a field whose border reaches 3:1 passes", async () => {
		const { by } = await lint(signUpForm("#7C7A70")); // 4.3:1 on #131311
		expect(by["wcag-non-text-contrast"] ?? []).toEqual([]);
	});

	it("a field nothing identifies is still flagged, once", async () => {
		const { by } = await lint(signUpForm("#3C3C35")); // 1.7:1
		const nt = by["wcag-non-text-contrast"] ?? [];
		expect(nt.map((n: any) => n.name)).toEqual(["al-c-input__input", "al-c-input__input", "al-c-input__input"]);
		expect(nt[0]).toMatchObject({
			element: "stroke",
			ratio: "1.7:1",
			strokeRatio: "1.7:1",
			elementIs: expect.stringMatching(/closest to passing/),
		});
		expect(typeof nt[0].fillRatio).toBe("string");
	});

	it("a transparent fill is never read as black", async () => {
		const { by } = await lint(signUpForm("#7C7A70"));
		const names = (by["wcag-non-text-contrast"] ?? []).map((n: any) => n.name);
		expect(names).not.toContain("al-c-checkbox__checkbox");
	});

	it("a stroke alone is judged on the stroke", async () => {
		const radio = node("Radio", { type: "INSTANCE", strokes: solid("#DDDDDD") });
		const { by } = await lint(node("Form", { fills: solid("#FFFFFF"), children: [radio] }));
		expect(by["wcag-non-text-contrast"]).toHaveLength(1);
		expect(by["wcag-non-text-contrast"][0]).toMatchObject({ element: "stroke", fillRatio: null });
	});
});
