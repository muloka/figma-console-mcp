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

describe("large text needs 3:1, and bold counts from weight 700 (#73)", () => {
	// #888888 on white is 3.5:1, between the two limits.
	const label = async (fontSize: number, fontWeight: number | symbol, color = "#888888") => {
		const text = node("Label", { type: "TEXT", fills: solid(color), fontSize, fontWeight });
		const { by, data } = await lint(node("Card", { fills: solid("#FFFFFF"), children: [text] }));
		return { found: by["wcag-contrast"] ?? [], data };
	};

	it.each([[20, 700], [18.66, 700], [Math.fround(18.66), 700], [20, 900], [24, 400]])("%s px at weight %s is large", async (size, weight) => {
		expect((await label(size, weight)).found).toEqual([]);
	});

	it.each([[20, 400], [16, 700], [18.65, 700], [20, 699], [20, Symbol("mixed")]] as const)("%s px at weight %s isn't", async (size, weight) => {
		expect((await label(size, weight)).found).toEqual([expect.objectContaining({ ratio: "3.5:1", required: "4.5:1" })]);
	});

	it("large bold text under 3:1 is still reported, and the rule gives the size the code uses", async () => {
		const { found, data } = await label(20, 700, "#CCCCCC");
		expect(found).toEqual([expect.objectContaining({ required: "3.0:1" })]);
		expect(data.categories.find((c: any) => c.rule === "wcag-contrast").description).toContain("≥18.66px bold");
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

describe("target size (WCAG 2.5.8)", () => {
	const NOTE = "Under 24x24 and too close to another target for the spacing exception.";

	it("BEM sub-layers and a control's own parts aren't separate targets", async () => {
		const { by } = await lint(signUpForm("#7C7A70"));
		expect(by["wcag-target-size"] ?? []).toEqual([]);
	});

	it("phase 0's Table isn't a target", async () => {
		const text = node("Row", { type: "TEXT", w: 40, h: 16 });
		const { by } = await lint(node("Table", { w: 120, h: 20, fills: solid("#FFFFFF"), children: [text] }));
		expect(by["wcag-target-size"] ?? []).toEqual([]);
	});

	it("a group container isn't a target, and its spaced controls pass", async () => {
		const radio = (x: number) => node("Radio", { type: "INSTANCE", x, y: 0, w: 16, h: 16, strokes: solid("#7C7A70") });
		const group = node("Radio group", { w: 200, h: 20, children: [radio(0), radio(60)] });
		const { by } = await lint(node("Form", { fills: solid("#FFFFFF"), w: 300, h: 100, children: [group] }));
		expect(by["wcag-target-size"] ?? []).toEqual([]);
	});

	it("a lone small target passes by spacing", async () => {
		const btn = node("Icon button", { type: "INSTANCE", x: 50, y: 40, w: 16, h: 16 });
		const { by } = await lint(node("Frame", { fills: solid("#FFFFFF"), w: 200, h: 100, children: [btn] }));
		expect(by["wcag-target-size"] ?? []).toEqual([]);
	});

	it("small targets too close together are flagged, with the note", async () => {
		const a = node("Button", { type: "INSTANCE", x: 0, y: 0, w: 20, h: 20, fills: solid("#8EA6FF") });
		const b = node("Button", { type: "INSTANCE", x: 22, y: 0, w: 20, h: 20, fills: solid("#8EA6FF") });
		const { by } = await lint(node("Toolbar", { fills: solid("#FFFFFF"), w: 200, h: 40, children: [a, b] }));
		expect(by["wcag-target-size"]).toHaveLength(2);
		for (const f of by["wcag-target-size"]) expect(f).toMatchObject({ note: NOTE });
	});

	it("small controls inside a group container are still checked", async () => {
		const radio = (x: number) => node("Radio", { type: "INSTANCE", x, y: 0, w: 16, h: 16, strokes: solid("#7C7A70") });
		const group = node("Radio group", { w: 120, h: 16, children: [radio(0), radio(18), radio(36)] });
		const { by } = await lint(node("Form", { fills: solid("#FFFFFF"), w: 300, h: 100, children: [group] }));
		expect((by["wcag-target-size"] ?? []).map((n: any) => n.name)).toEqual(["Radio", "Radio", "Radio"]);
		const tableRow = node("Data Table", {
			type: "INSTANCE",
			w: 300,
			h: 40,
			children: [
				node("Checkbox", { type: "INSTANCE", x: 0, y: 0, w: 16, h: 16 }),
				node("Checkbox", { type: "INSTANCE", x: 18, y: 0, w: 16, h: 16 }),
			],
		});
		const { by: by2 } = await lint(node("Page", { fills: solid("#FFFFFF"), w: 400, h: 100, children: [tableRow] }));
		expect(by2["wcag-target-size"]).toHaveLength(2);
	});

	it("linting one control doesn't treat its parts as targets", async () => {
		const box = node("Checkbox box", { type: "INSTANCE", x: 0, y: 2, w: 16, h: 16, strokes: solid("#7C7A70") });
		const root = node("Checkbox", { type: "COMPONENT", w: 120, h: 24, fills: solid("#FFFFFF"), children: [box] });
		const { by } = await lint(root);
		expect((by["wcag-target-size"] ?? []).map((n: any) => n.name)).not.toContain("Checkbox box");
	});

	it("a control's component set still checks each variant", async () => {
		const v = (x: number) => node("Checkbox / State=Off", { type: "COMPONENT", x, y: 0, w: 16, h: 16, strokes: solid("#7C7A70") });
		const set = node("Checkbox", { type: "COMPONENT_SET", w: 200, h: 80, fills: solid("#FFFFFF"), children: [v(0), v(20)] });
		const { by } = await lint(set);
		expect(by["wcag-target-size"]).toHaveLength(2);
	});
});

describe("whole-word names, and disabled states (WCAG 1.4.3, 1.4.11)", () => {
	const label = (fill: string) => node("Label", { type: "TEXT", w: 60, h: 20, fills: solid(fill) });

	it("a table isn't a tab control, but a camelCase control still is", async () => {
		const tbl = node("al-c-table__table", { w: 400, h: 200, fills: solid("#1D1D1A") });
		const iconButton = node("IconButton", { type: "INSTANCE", w: 40, h: 40, fills: solid("#151515") });
		const { by } = await lint(node("Page", { fills: solid("#131311"), w: 600, h: 300, children: [tbl, iconButton] }));
		const names = (by["wcag-non-text-contrast"] ?? []).map((n: any) => n.name);
		expect(names).not.toContain("al-c-table__table");
		expect(names).toContain("IconButton");
	});

	it("a disabled variant is exempt from contrast", async () => {
		const v = (name: string) => node(name, { type: "COMPONENT", w: 120, h: 40, fills: solid("#131311"), children: [label("#4A4945")] });
		const set = node("Input", { type: "COMPONENT_SET", w: 300, h: 100, fills: solid("#131311"), children: [v("State=Default"), v("State=Disabled")] });
		const { by } = await lint(set);
		const found = by["wcag-contrast"] ?? [];
		expect(found).toHaveLength(1);
		expect(found[0].id).toBe(set.children[0].children[0].id);
	});

	it.each<[string, Record<string, string>, boolean]>([
		["an icon that shows something disabled", { State: "Enabled", Icon: "Disabled bell" }, false],
		["a value that only mentions it", { Kind: "Show disabled rows" }, false],
		["a state in more than one word", { State: "Disabled (no icon)" }, true],
		["a status", { Status: "Not enabled" }, true],
		["a single word on any property", { Kind: "Inactive" }, true],
		["a property written as one word", { isdisabled: "True" }, true],
		["a property that only starts with is", { Island: "True" }, false],
		["a property that's off", { Size: "Extra large", Enabled: "False" }, true],
	])("which values can say that a control is disabled: %s", async (_what, values, exempt) => {
		const name = Object.entries(values).map((pair) => pair.join("=")).join(", ");
		const variant = node(name, { type: "COMPONENT", w: 120, h: 40, fills: solid("#131311"), children: [label("#4A4945")] });
		const set = node("Input", { type: "COMPONENT_SET", w: 300, h: 100, fills: solid("#131311"), children: [variant] });
		const componentProperties = Object.fromEntries(Object.entries(values).map(([property, value]) => [property, { type: "VARIANT", value }]));
		const instance = node("Input", { type: "INSTANCE", w: 200, h: 40, fills: solid("#1D1D1A"), componentProperties, children: [label("#4A4945")] });
		for (const root of [set, node("Page", { fills: solid("#131311"), w: 400, h: 200, children: [instance] })]) {
			expect((await lint(root)).by["wcag-contrast"] ?? []).toHaveLength(exempt ? 0 : 1);
		}
		expect((await lint(set, { rules: ["wcag-disabled-no-context"] })).by["wcag-disabled-no-context"] ?? []).toHaveLength(exempt ? 1 : 0);
	});

	it("Disabled=true in a variant name counts", async () => {
		const variant = node("Size=Sm, Disabled=true", { type: "COMPONENT", w: 120, h: 40, fills: solid("#131311"), children: [label("#4A4945")] });
		const set = node("Input", { type: "COMPONENT_SET", w: 300, h: 100, fills: solid("#131311"), children: [variant] });
		const { by } = await lint(set);
		expect(by["wcag-contrast"] ?? []).toEqual([]);
	});

	describe("an instance's variant property", () => {
		const input = (value: string) =>
			node("Input", {
				type: "INSTANCE",
				w: 200,
				h: 40,
				fills: solid("#1D1D1A"),
				componentProperties: { State: { type: "VARIANT", value } },
				children: [label("#4A4945")],
			});
		const page = (child: any) => node("Page", { fills: solid("#131311"), w: 400, h: 200, children: [child] });

		it("an instance set to a disabled variant is exempt", async () => {
			const { by } = await lint(page(input("Disabled")));
			expect(by["wcag-contrast"] ?? []).toEqual([]);
			expect(by["wcag-non-text-contrast"] ?? []).toEqual([]);
		});

		it("the same instance set to Default is reported", async () => {
			const { by } = await lint(page(input("Default")));
			expect(by["wcag-contrast"]).toHaveLength(1);
			expect(by["wcag-non-text-contrast"]).toHaveLength(1);
		});
	});

	it("a layer that's only named Disabled isn't exempt", async () => {
		const reason = node("Disabled reason", { w: 200, h: 30, children: [label("#4A4945")] });
		const { by } = await lint(node("Page", { fills: solid("#131311"), w: 400, h: 200, children: [reason] }));
		expect(by["wcag-contrast"]).toHaveLength(1);
	});

	it("a non-variant property called Disabled doesn't count", async () => {
		const inst = node("Card", {
			type: "INSTANCE",
			w: 200,
			h: 40,
			componentProperties: { "Disabled#1:2": { type: "BOOLEAN", value: true } },
			children: [label("#4A4945")],
		});
		const { by } = await lint(node("Page", { fills: solid("#131311"), w: 400, h: 200, children: [inst] }));
		expect(by["wcag-contrast"]).toHaveLength(1);
	});
});

describe("focus indicator (WCAG 2.4.7)", () => {
	const ring = () => node("Focus Ring", { w: 26, h: 26, strokes: solid("#8EA6FF") });
	const variant = (state: string, hasRing: boolean) =>
		node(`State=${state}`, { type: "COMPONENT", w: 26, h: 26, children: [node("box", { w: 26, h: 26, children: hasRing ? [ring()] : [] })] });
	const lintSet = (vs: any[], name = "Checkbox") => lint(node(name, { type: "COMPONENT_SET", w: 200, h: 80, fills: solid("#FFFFFF"), children: vs }));

	// Phase 0's Button: a 128x52 "Focus ring" frame behind the label, on State=Focus only.
	const buttonVariant = (state: string, withRing: boolean) =>
		node(`State=${state}`, {
			type: "COMPONENT",
			w: 120,
			h: 44,
			fills: solid("#3366E5"),
			children: [
				node("Button", { type: "TEXT", x: 8, y: 2, w: 60, h: 20, fills: solid("#FFFFFF") }),
				...(withRing ? [node("Focus ring", { x: -4, y: -4, w: 128, h: 52, strokes: solid("#FFCC00"), strokeWeight: 2 })] : []),
			],
		});

	it("a focus ring drawn on a child layer counts", async () => {
		const { by } = await lintSet([variant("Default", false), variant("Focus", true)]);
		expect(by["wcag-focus-indicator"] ?? []).toEqual([]);
	});

	it("phase 0's Button: a Focus ring frame on State=Focus counts", async () => {
		const { by } = await lintSet([buttonVariant("Default", false), buttonVariant("Focus", true)], "Button");
		expect(by["wcag-focus-indicator"] ?? []).toEqual([]);
	});

	it("a focus variant that looks the same as its default is flagged", async () => {
		const { by } = await lintSet([variant("Default", true), variant("Focus", true)]);
		expect((by["wcag-focus-indicator"] ?? []).map((f: any) => f.issue)).toEqual(["no-visible-indicator"]);
	});

	it("every focus variant is checked", async () => {
		const v = (state: string, checked: string, hasRing: boolean) =>
			node(`State=${state}, Checked=${checked}`, { type: "COMPONENT", w: 26, h: 26, children: hasRing ? [ring()] : [] });
		const { by } = await lintSet([v("Default", "On", false), v("Default", "Off", false), v("Focus", "On", true), v("Focus", "Off", false)]);
		expect((by["wcag-focus-indicator"] ?? []).map((f: any) => f.name)).toEqual(["Checkbox / State=Focus, Checked=Off"]);
	});

	it("a boolean Focus property: Focus=False variants aren't focus variants", async () => {
		const v = (focus: string, size: string, hasRing: boolean) =>
			node(`Focus=${focus}, Size=${size}`, { type: "COMPONENT", w: 26, h: 26, children: hasRing ? [ring()] : [] });
		const { by } = await lintSet([v("False", "Sm", false), v("False", "Lg", false), v("True", "Sm", true), v("True", "Lg", true)]);
		expect(by["wcag-focus-indicator"] ?? []).toEqual([]);
	});

	it("a Focus=True variant without a ring is still flagged", async () => {
		const v = (focus: string, size: string, hasRing: boolean) =>
			node(`Focus=${focus}, Size=${size}`, { type: "COMPONENT", w: 26, h: 26, children: hasRing ? [ring()] : [] });
		const { by } = await lintSet([v("False", "Sm", false), v("False", "Lg", false), v("True", "Sm", true), v("True", "Lg", false)]);
		const found = by["wcag-focus-indicator"] ?? [];
		expect(found.map((f: any) => f.issue)).toEqual(["no-visible-indicator"]);
		expect(found[0].name).toBe("Checkbox / Focus=True, Size=Lg");
	});

	it("a Focus=True variant with the ring that Focus=False has too is flagged, and compared with that one", async () => {
		const v = (focus: string, size: string) => node(`Focus=${focus}, Size=${size}`, { type: "COMPONENT", w: 26, h: 26, children: [ring()] });
		const { by } = await lintSet([v("False", "Sm"), v("False", "Lg"), v("True", "Lg")]);
		expect(by["wcag-focus-indicator"]).toMatchObject([{ name: "Checkbox / Focus=True, Size=Lg", issue: "no-visible-indicator", suggestion: expect.stringContaining('the same as "Focus=False, Size=Lg"') }]);
	});

	it.each([
		["State=Focus, Error=True", "State=Default, Error=True"],
		["State=Focus, Error=True", "State=None, Error=True"],
		["Focus=True, State=Error", "Focus=False, State=Error"],
	])("%s is compared with %s: the red border isn't a focus ring", async (focus, same) => {
		const red = (name: string) => node(name, { type: "COMPONENT", w: 26, h: 26, strokes: solid("#FF0000") });
		const rest = node("State=Default, Error=False", { type: "COMPONENT", w: 26, h: 26 });
		const { by } = await lintSet([rest, red(same), red(focus)]);
		expect(by["wcag-focus-indicator"]).toMatchObject([{ issue: "no-visible-indicator", suggestion: expect.stringContaining(`"${same}"`) }]);
	});

	it("without the same variant at rest, it's the closest resting one", async () => {
		const v = (name: string) => node(name, { type: "COMPONENT", w: 26, h: 26, children: [ring()] });
		const { by } = await lintSet([v("State=Default, Size=Sm"), v("State=Hover, Size=Lg"), v("State=Focus, Size=Lg")]);
		expect(by["wcag-focus-indicator"]).toMatchObject([{ suggestion: expect.stringContaining('"State=Default, Size=Sm"') }]);
	});

	it("of several plain variants it's the default one, and never one that shows a state as well", async () => {
		const v = (name: string, hasRing: boolean) => node(name, { type: "COMPONENT", w: 26, h: 26, children: hasRing ? [ring()] : [] });
		const flagged = async (names: string[], standard: string, bare = standard) => {
			const variants = names.map((name) => v(name, name !== bare));
			const set = node("Checkbox", { type: "COMPONENT_SET", w: 200, h: 80, fills: solid("#FFFFFF"), children: variants });
			set.defaultVariant = variants[names.indexOf(standard)];
			return (await lint(set)).by["wcag-focus-indicator"] ?? [];
		};
		expect(await flagged(["State=Enabled Hover", "State=Default", "State=Focus"], "State=Default")).toEqual([]);
		expect(await flagged(["State=Enabled Hover", "State=Default", "State=Focus"], "State=Enabled Hover", "State=Default")).toEqual([]);
		expect(await flagged(["State=Rest", "State=Default", "State=Focus"], "State=Default")).toEqual([]);
		expect(await flagged(["State=Rest", "State=None", "State=Focus"], "State=None")).toEqual([]);
	});

	it("a ring that's as good as invisible doesn't count, and one after 500 layers does", async () => {
		const layers = Array.from({ length: 500 }, (_, i) => node(`Row ${i}`));
		const shadow = (a: number) => [{ type: "DROP_SHADOW", visible: true, color: { r: 0, g: 0, b: 0, a } }];
		const flagged = async (...children: any[]) =>
			((await lintSet([variant("Default", false), node("State=Focus", { type: "COMPONENT", w: 26, h: 26, children })])).by["wcag-focus-indicator"] ?? []).length;
		expect(await flagged(node("Ring", { more: { opacity: 0.05 }, children: [ring()] }))).toBe(1);
		expect(await flagged(node("Ring", { effects: shadow(0.05) }))).toBe(1);
		expect(await flagged(node("Ring", { effects: shadow(0.2), more: { opacity: 0.5 } }))).toBe(0);
		// Three opacities of 40%, one in the other, leave 6%.
		const dim = (child: any) => node("Dim", { more: { opacity: 0.4 }, children: [child] });
		expect(await flagged(dim(node("Ring", { strokes: solid("#8EA6FF"), more: { opacity: 0.4 } })))).toBe(0);
		expect(await flagged(dim(node("Ring", { strokes: solid("#8EA6FF", 0.4), more: { opacity: 0.4 } })))).toBe(1);
		expect(await flagged(dim(node("Ring", { effects: shadow(0.4), more: { opacity: 0.4 } })))).toBe(1);
		expect(await flagged(dim(dim(dim(ring()))))).toBe(1);
		expect(await flagged(...layers, ring())).toBe(0);
	});

	it("State=Focus Visible counts as a focus variant", async () => {
		const { by } = await lintSet([variant("Default", false), variant("Focus Visible", false)]);
		expect((by["wcag-focus-indicator"] ?? []).map((f: any) => f.issue)).toEqual(["no-visible-indicator"]);
	});

	it("container sets aren't asked for a focus variant", async () => {
		for (const name of ["Checkbox Group", "Tabs", "Radio Group"]) {
			const { by } = await lintSet([node("Orientation=Horizontal", { type: "COMPONENT", w: 100, h: 40 })], name);
			expect(by["wcag-focus-indicator"] ?? []).toEqual([]);
		}
	});

	it("a camelCase set is still checked", async () => {
		const { by } = await lintSet([node("State=Default", { type: "COMPONENT" })], "IconButton");
		expect((by["wcag-focus-indicator"] ?? []).map((f: any) => f.issue)).toEqual(["missing-variant"]);
	});
});

describe("reading order (WCAG 1.3.2)", () => {
	const text = (name: string, x: number, y: number) => node(name, { type: "TEXT", x, y, w: 50, h: 20, fills: solid("#000000") });

	it("a focus outline is decoration, not content", async () => {
		const knob = node("Knob", { type: "ELLIPSE", x: 2, y: 2, w: 16, h: 16, fills: solid("#FFFFFF") });
		const outline = node("Focus Outline", { x: -4, y: -4, w: 52, h: 28, strokes: solid("#8EA6FF") });
		const toggle = node("Checked=Off, State=Focus", { type: "COMPONENT", w: 44, h: 20, children: [knob, outline] });
		const { by } = await lint(node("Toggle", { type: "COMPONENT_SET", w: 200, h: 80, fills: solid("#FFFFFF"), children: [toggle] }));
		expect(by["wcag-reading-order"] ?? []).toEqual([]);
	});

	it("phase 0's State=Focus isn't flagged", async () => {
		const focus = node("State=Focus", {
			type: "COMPONENT",
			w: 120,
			h: 44,
			fills: solid("#3366E5"),
			children: [
				text("Button", 8, 2),
				node("Focus ring", { x: -4, y: -4, w: 128, h: 52, strokes: solid("#FFCC00"), strokeWeight: 2 }),
			],
		});
		const { by } = await lint(node("Button", { type: "COMPONENT_SET", w: 200, h: 80, fills: solid("#FFFFFF"), children: [focus] }));
		expect(by["wcag-reading-order"] ?? []).toEqual([]);
	});

	it("content out of order is still caught", async () => {
		const card = node("Card", { w: 200, h: 200, fills: solid("#FFFFFF"), children: [text("Footer", 0, 150), text("Body", 0, 80), text("Title", 0, 0)] });
		const { by } = await lint(node("Page", { fills: solid("#FFFFFF"), w: 400, h: 400, children: [card] }));
		expect((by["wcag-reading-order"] ?? []).map((n: any) => n.name)).toContain("Card");
	});
});

describe("disabled without context", () => {
	const set = (description?: string) =>
		node("Button", {
			type: "COMPONENT_SET",
			w: 300,
			h: 80,
			fills: solid("#FFFFFF"),
			description,
			children: [
				node("State=Default", { type: "COMPONENT", w: 100, h: 40 }),
				node("State=Disabled, Size=Sm", { type: "COMPONENT", w: 100, h: 40 }),
				node("State=Disabled, Size=Lg", { type: "COMPONENT", w: 100, h: 40 }),
			],
		});

	it("treats 'disabled without context' as a best-practice hint, once per component set", async () => {
		const { by } = await lint(set());
		expect(by["wcag-disabled-no-context"]).toBeUndefined();
		const root = set();
		const { data } = await lint(root, { rules: ["best-practice"] });
		const cat = data.categories.find((c: any) => c.rule === "wcag-disabled-no-context");
		expect(cat).toMatchObject({ severity: "info", wcagLevel: "best-practice", count: 1 });
		expect(cat.nodes.map((n: any) => n.id)).toEqual([root.id]);
	});

	it("a variant that isn't disabled doesn't count", async () => {
		const plain = set();
		plain.children = ["Disabled=False", "State=Not disabled"].map((name) => node(name, { type: "COMPONENT", w: 100, h: 40 }));
		const { by } = await lint(plain, { rules: ["wcag-disabled-no-context"] });
		expect(by["wcag-disabled-no-context"] ?? []).toEqual([]);
	});

	it("a description that explains the disabled state clears it", async () => {
		const { by } = await lint(set("When a button is disabled, explain the state in the copy beside it."), { rules: ["wcag-disabled-no-context"] });
		expect(by["wcag-disabled-no-context"] ?? []).toEqual([]);
	});
});
