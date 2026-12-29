// Reconstruction fixtures adapted from southleft/figma-console-mcp@5cd0f7fa.
import { extractNodeSpec } from "../src/core/figma-reconstruction-spec";

// REST-shaped node, as GET /files/:key/nodes returns it: absolute boxes, no x/y,
// and fields at their default (AUTO sizing, 0 spacing) omitted.
const restComponent = {
	id: "15:436",
	name: "MinMaxProbe",
	type: "COMPONENT",
	absoluteBoundingBox: { x: 1276, y: 40, width: 320, height: 56 },
	layoutMode: "HORIZONTAL",
	paddingLeft: 16,
	paddingRight: 16,
	paddingTop: 8,
	paddingBottom: 8,
	layoutSizingHorizontal: "HUG",
	layoutSizingVertical: "HUG",
	minWidth: 320,
	maxWidth: 640,
	fills: [],
	children: [
		{
			id: "15:437",
			name: "Inner",
			type: "FRAME",
			absoluteBoundingBox: { x: 1292, y: 48, width: 288, height: 40 },
			layoutMode: "VERTICAL",
			primaryAxisSizingMode: "FIXED",
			counterAxisSizingMode: "FIXED",
			layoutSizingHorizontal: "FILL",
			layoutSizingVertical: "FIXED",
			minHeight: 40,
			maxHeight: 200,
			fills: [],
			children: [],
		},
	],
};

describe("reconstruction spec (REST node tree)", () => {
	const spec: any = extractNodeSpec(restComponent);

	it("keeps min/max constraints on the root and children", () => {
		expect(spec.minWidth).toBe(320);
		expect(spec.maxWidth).toBe(640);
		expect(spec.minHeight).toBeUndefined();
		expect(spec.children[0].minHeight).toBe(40);
		expect(spec.children[0].maxHeight).toBe(200);
	});

	it("uses real dimensions, not placeholders", () => {
		expect(spec.width).toBe(320);
		expect(spec.height).toBe(56);
	});

	it("places children relative to the parent instead of at 0,0", () => {
		expect(spec.x).toBe(0);
		expect(spec.y).toBe(0);
		expect(spec.children[0].x).toBe(16);
		expect(spec.children[0].y).toBe(8);
	});

	it("fills in REST defaults for required auto-layout fields", () => {
		expect(spec.primaryAxisSizingMode).toBe("AUTO");
		expect(spec.counterAxisSizingMode).toBe("AUTO");
		expect(spec.itemSpacing).toBe(0);
		expect(spec.paddingLeft).toBe(16);
		expect(spec.children[0].primaryAxisSizingMode).toBe("FIXED");
		expect(spec.children[0].paddingLeft).toBe(0);
	});
});

describe("reconstruction spec: layout fields a rebuild depends on", () => {
	const box = (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h });

	it("keeps alignment (REST omits MIN), wrap, hidden and absolute-positioned children", () => {
		const spec: any = extractNodeSpec({
			name: "Button", type: "COMPONENT", absoluteBoundingBox: box(0, 0, 120, 40),
			layoutMode: "HORIZONTAL", primaryAxisAlignItems: "CENTER", layoutWrap: "WRAP", counterAxisSpacing: 4,
			layoutSizingHorizontal: "FIXED", layoutSizingVertical: "HUG",
			clipsContent: false, strokesIncludedInLayout: true,
			children: [
				{ name: "Icon", type: "FRAME", visible: false, absoluteBoundingBox: box(10, 10, 20, 20) },
				{ name: "Badge", type: "FRAME", layoutPositioning: "ABSOLUTE", absoluteBoundingBox: box(100, -4, 12, 12) },
				{ name: "Label", type: "FRAME", layoutGrow: 1, layoutAlign: "STRETCH", absoluteBoundingBox: box(30, 10, 60, 20) },
			],
		});
		expect(spec.primaryAxisAlignItems).toBe("CENTER");
		expect(spec.counterAxisAlignItems).toBe("MIN");
		expect(spec.layoutWrap).toBe("WRAP");
		expect(spec.counterAxisSpacing).toBe(4);
		expect(spec.clipsContent).toBe(false);
		expect(spec.strokesIncludedInLayout).toBe(true);
		// Missing sizing modes derived from the axis resizing, not assumed AUTO
		expect(spec.primaryAxisSizingMode).toBe("FIXED");
		expect(spec.counterAxisSizingMode).toBe("AUTO");
		expect(spec.children[0].visible).toBe(false);
		expect(spec.children[1]).toMatchObject({ layoutPositioning: "ABSOLUTE", x: 100, y: -4 });
		expect(spec.children[2]).toMatchObject({ layoutGrow: 1, layoutAlign: "STRETCH" });
	});

	it("positions a group's children relative to the group's parent", () => {
		const spec: any = extractNodeSpec({
			name: "Card", type: "FRAME", absoluteBoundingBox: box(100, 100, 300, 200),
			children: [{
				name: "Group", type: "GROUP", absoluteBoundingBox: box(150, 120, 100, 50),
				children: [{ name: "Dot", type: "ELLIPSE", absoluteBoundingBox: box(160, 130, 8, 8) }],
			}],
		});
		expect(spec.children[0]).toMatchObject({ x: 50, y: 20 });
		expect(spec.children[0].children[0]).toMatchObject({ x: 60, y: 30 });
	});

	it("keeps grid fields and does not invent flex defaults for GRID", () => {
		const spec: any = extractNodeSpec({
			name: "Grid", type: "FRAME", absoluteBoundingBox: box(0, 0, 200, 200),
			layoutMode: "GRID", gridRowCount: 2, gridColumnCount: 3, gridRowGap: 8, gridColumnGap: 12,
		});
		expect(spec).toMatchObject({ layoutMode: "GRID", gridRowCount: 2, gridColumnCount: 3, gridRowGap: 8, gridColumnGap: 12 });
		expect(spec.primaryAxisSizingMode).toBeUndefined();
		expect(spec.itemSpacing).toBeUndefined();
	});
});

it("prefers an explicit Plugin API position over an absolute box", () => {
	const spec: any = extractNodeSpec({
		name: "Parent",
		type: "FRAME",
		absoluteBoundingBox: { x: 100, y: 100, width: 200, height: 200 },
		children: [{
			name: "Plugin child",
			type: "FRAME",
			x: 8,
			y: -5,
			absoluteBoundingBox: { x: 115, y: 112, width: 60, height: 40 },
		}],
	});
	expect(spec.children[0]).toMatchObject({ x: 8, y: -5 });
});
