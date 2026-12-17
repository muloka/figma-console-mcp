import { describe, expect, it } from "@jest/globals";
import { extractVisualSpec, spreadIsDrawn } from "../src/core/design-system-tools";

describe("extractVisualSpec colour alpha", () => {
	it("a translucent shadow, stroke and fill keep their alpha", () => {
		const vs: any = extractVisualSpec({
			type: "COMPONENT",
			effects: [{ type: "DROP_SHADOW", color: { r: 0, g: 0, b: 0, a: 0.25 }, offset: { x: 0, y: 2 }, radius: 4 }],
			strokes: [{ type: "SOLID", color: { r: 1, g: 0, b: 0, a: 0.5 } }],
			fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 1, a: 0.12 } }],
		});
		expect(vs.effects[0].color).toBe("#00000040");
		expect(vs.strokes[0].color).toBe("#FF000080");
		expect(vs.fills[0].color).toBe("#0000FF1F");
	});

	it("a fully transparent shadow is #00000000", () => {
		const vs: any = extractVisualSpec({
			type: "COMPONENT",
			effects: [{ type: "DROP_SHADOW", color: { r: 0, g: 0, b: 0, a: 0 }, offset: { x: 0, y: 2 }, radius: 4 }],
		});
		expect(vs.effects[0].color).toBe("#00000000");
	});

	// Regression control: passes before the change.
	it("an opaque or alpha-less colour stays six digits", () => {
		const vs: any = extractVisualSpec({
			type: "RECTANGLE",
			fills: [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }, { type: "SOLID", color: { r: 0, g: 1, b: 0, a: 1 } }],
		});
		expect(vs.fills.map((f: any) => f.color)).toEqual(["#FF0000", "#00FF00"]);
	});
});

describe("extractVisualSpec paint opacity", () => {
	// Regression control: passes before the change.
	it("a fill keeps reporting its opacity apart from the hex", () => {
		const vs: any = extractVisualSpec({
			type: "RECTANGLE",
			fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 0.4 }],
		});
		expect(vs.fills[0]).toEqual({ type: "SOLID", color: "#000000", opacity: 0.4 });
	});

	it("a stroke reports its paint opacity apart from the hex", () => {
		const vs: any = extractVisualSpec({
			type: "RECTANGLE",
			strokes: [{ type: "SOLID", color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 0.5 }],
			strokeWeight: 2,
			strokeAlign: "INSIDE",
		});
		expect(vs.strokes[0]).toEqual({ type: "SOLID", color: "#FF0000", opacity: 0.5, weight: 2, align: "INSIDE" });

		const plain: any = extractVisualSpec({
			type: "RECTANGLE",
			strokes: [{ type: "SOLID", color: { r: 1, g: 0, b: 0, a: 1 } }],
		});
		expect("opacity" in plain.strokes[0]).toBe(false);
	});

	it("a paint's alpha and opacity stay apart", () => {
		const paint = { type: "SOLID", color: { r: 0, g: 0, b: 0, a: 0.5 }, opacity: 0.5 };
		const vs: any = extractVisualSpec({ type: "RECTANGLE", fills: [paint], strokes: [paint] });
		expect(vs.fills[0]).toMatchObject({ color: "#00000080", opacity: 0.5 });
		expect(vs.strokes[0]).toMatchObject({ color: "#00000080", opacity: 0.5 });
	});
});

const vis = { type: "SOLID", color: { r: 1, g: 1, b: 1 } };

describe("spreadIsDrawn", () => {
	it("RECTANGLE and ELLIPSE are true with a visible fill", () => {
		for (const type of ["RECTANGLE", "ELLIPSE"]) expect(spreadIsDrawn({ type, fills: [vis] })).toBe(true);
	});

	// Untested in Figma: applies the rule as written.
	it("RECTANGLE and ELLIPSE with no fills are true (applies the rule as written; untested in Figma)", () => {
		for (const type of ["RECTANGLE", "ELLIPSE"]) {
			expect(spreadIsDrawn({ type })).toBe(true);
			expect(spreadIsDrawn({ type, fills: [] })).toBe(true);
		}
	});

	for (const type of ["FRAME", "COMPONENT", "INSTANCE", "COMPONENT_SET"]) {
		describe(type, () => {
			it("clipped with a visible fill is true", () => {
				expect(spreadIsDrawn({ type, clipsContent: true, fills: [vis] })).toBe(true);
			});
			it("not clipped is false", () => {
				expect(spreadIsDrawn({ type, clipsContent: false, fills: [vis] })).toBe(false);
			});
			it("clipped with no fills is false", () => {
				expect(spreadIsDrawn({ type, clipsContent: true })).toBe(false);
				expect(spreadIsDrawn({ type, clipsContent: true, fills: [] })).toBe(false);
			});
			it("clipped with only a hidden fill is false", () => {
				expect(spreadIsDrawn({ type, clipsContent: true, fills: [{ ...vis, visible: false }] })).toBe(false);
			});
			it("clipped with only a fill at opacity 0 is false", () => {
				expect(spreadIsDrawn({ type, clipsContent: true, fills: [{ ...vis, opacity: 0 }] })).toBe(false);
			});
			it("clipped with one hidden fill and one at opacity 0.3 is true (applies the rule as written; untested in Figma)", () => {
				expect(
					spreadIsDrawn({ type, clipsContent: true, fills: [{ ...vis, visible: false }, { ...vis, opacity: 0.3 }] }),
				).toBe(true);
			});
		});
	}

	it("GROUP, VECTOR, BOOLEAN_OPERATION and TEXT are false", () => {
		for (const type of ["GROUP", "VECTOR", "BOOLEAN_OPERATION", "TEXT"]) {
			expect(spreadIsDrawn({ type, clipsContent: true, fills: [vis] })).toBe(false);
		}
	});
});

describe("extractVisualSpec spread marks", () => {
	const shadow = (spread?: number, r = 0): any => ({
		type: "DROP_SHADOW", color: { r, g: 0, b: 0, a: 1 }, offset: { x: 0, y: 2 }, radius: 4, ...(spread === undefined ? {} : { spread }),
	});

	it("an undrawn spread on an unclipped FRAME keeps spread and gets spreadDrawn: false", () => {
		const vs: any = extractVisualSpec({ type: "FRAME", clipsContent: false, fills: [vis], effects: [shadow(8)] });
		expect(vs.effects[0].spread).toBe(8);
		expect(vs.effects[0].spreadDrawn).toBe(false);
	});

	it("a drawn spread on a RECTANGLE has no spreadDrawn key", () => {
		const vs: any = extractVisualSpec({ type: "RECTANGLE", fills: [vis], effects: [shadow(8)] });
		expect(vs.effects[0].spread).toBe(8);
		expect(vs.effects[0]).not.toHaveProperty("spreadDrawn");
	});

	// Untested in Figma: applies the rule as written.
	it("a negative INNER_SHADOW spread on a GROUP gets spreadDrawn: false (applies the rule as written; untested in Figma)", () => {
		const vs: any = extractVisualSpec({ type: "GROUP", effects: [{ ...shadow(-2), type: "INNER_SHADOW" }] });
		expect(vs.effects[0].spread).toBe(-2);
		expect(vs.effects[0].spreadDrawn).toBe(false);
	});

	// Regression controls: pass before the change.
	it("a spread of 0 or a missing spread gets no spreadDrawn key", () => {
		const vs: any = extractVisualSpec({ type: "GROUP", effects: [shadow(0), shadow()] });
		expect(vs.effects[0]).not.toHaveProperty("spreadDrawn");
		expect(vs.effects[1]).not.toHaveProperty("spreadDrawn");
	});

	it("effects keep Figma's order", () => {
		const vs: any = extractVisualSpec({
			type: "RECTANGLE",
			effects: [shadow(0, 1), { type: "LAYER_BLUR", radius: 3 }, shadow(0, 0.5)],
		});
		expect(vs.effects.map((e: any) => e.type)).toEqual(["DROP_SHADOW", "LAYER_BLUR", "DROP_SHADOW"]);
		expect(vs.effects[0].color).toBe("#FF0000");
		expect(vs.effects[2].color).toBe("#800000");
	});
});
