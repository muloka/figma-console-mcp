import { describe, expect, it } from "@jest/globals";
import { extractVisualSpec } from "../src/core/design-system-tools";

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
