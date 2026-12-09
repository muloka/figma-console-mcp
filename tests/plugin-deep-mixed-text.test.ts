/**
 * DEEP_GET_COMPONENT survives mixed text, corners and strokes.
 *
 * `figma.mixed` is a Symbol, and a Symbol in a `postMessage` reply throws in
 * Figma's structured clone. `runHandler` with `clone: true` models that.
 */
import { runHandler } from "./helpers/plugin-handlers";

const TYPO_FIELDS = [
	"fontName",
	"fontSize",
	"fontWeight",
	"textDecoration",
	"textCase",
	"lineHeight",
	"letterSpacing",
	"fills",
	"textStyleId",
	"fillStyleId",
];

type Fake = Record<string, any>;

const mixed = Symbol("mixed");

const SEGMENTS = [
	{
		characters: "Hel",
		start: 0,
		end: 3,
		fontName: { family: "Inter", style: "Bold" },
		fontSize: 14,
		fontWeight: 700,
		textDecoration: "NONE",
		textCase: "ORIGINAL",
		lineHeight: { unit: "AUTO" },
		letterSpacing: { unit: "PIXELS", value: 0 },
		fills: [],
		textStyleId: "S:1",
		fillStyleId: "",
	},
	{
		characters: "lo",
		start: 3,
		end: 5,
		fontName: { family: "Inter", style: "Regular" },
		fontSize: 14,
		textDecoration: "UNDERLINE",
		textCase: "UPPER",
		fillStyleId: "S:2",
	},
];

const MAPPED = [
	{
		characters: "Hel",
		start: 0,
		end: 3,
		fontFamily: "Inter",
		fontStyle: "Bold",
		fontSize: 14,
		fontWeight: 700,
		lineHeight: { unit: "AUTO" },
		letterSpacing: { unit: "PIXELS", value: 0 },
		textDecoration: "NONE",
		textCase: "ORIGINAL",
		fills: [],
		textStyleId: "S:1",
	},
	{
		characters: "lo",
		start: 3,
		end: 5,
		fontFamily: "Inter",
		fontStyle: "Regular",
		fontSize: 14,
		textDecoration: "UNDERLINE",
		textCase: "UPPER",
		fillStyleId: "S:2",
	},
];

function node(type: string, id: string, props: Fake = {}): Fake {
	return { type, id, name: id, visible: true, ...props };
}

function textNode(extra: Fake = {}): Fake {
	return node("TEXT", "t:1", {
		characters: "Hello",
		fontName: mixed,
		textCase: mixed,
		textDecoration: mixed,
		fontSize: 14,
		getStyledTextSegments: jest.fn(() => SEGMENTS),
		...extra,
	});
}

const rect = () =>
	node("RECTANGLE", "r:1", {
		cornerRadius: mixed,
		topLeftRadius: 1,
		topRightRadius: 2,
		bottomRightRadius: 3,
		bottomLeftRadius: 4,
		strokeWeight: mixed,
		strokeTopWeight: 5,
		strokeRightWeight: 6,
		strokeBottomWeight: 7,
		strokeLeftWeight: 8,
	});

async function deepGet(children: Fake[]) {
	const root = node("COMPONENT", "c:1", { children });
	const sent = await runHandler("DEEP_GET_COMPONENT", {
		msg: { nodeId: "c:1" },
		clone: true,
		globals: { extractSlots: () => [] },
		figma: {
			mixed,
			getNodeByIdAsync: async (id: string) => (id === root.id ? root : null),
			variables: {
				getLocalVariablesAsync: async () => [],
				getLocalVariableCollectionsAsync: async () => [],
			},
		},
	});
	return sent;
}

describe("DEEP_GET_COMPONENT with mixed values", () => {
	it("a mixed read still succeeds", async () => {
		const sent = await deepGet([textNode(), rect()]);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({ type: "DEEP_GET_COMPONENT_RESULT", success: true });
	});

	it("mixed text", async () => {
		const sent = await deepGet([textNode()]);
		const props = sent[0].data.children[0];
		expect(props).not.toHaveProperty("fontFamily");
		expect(props).not.toHaveProperty("fontStyle");
		expect(props.textCase).toBe("MIXED");
		expect(props.textDecoration).toBe("MIXED");
		expect(props.fontSize).toBe(14);
		expect(props.styledSegments).toEqual(MAPPED);
	});

	it("getStyledTextSegments gets the ten fields", async () => {
		const text = textNode();
		await deepGet([text]);
		expect(text.getStyledTextSegments).toHaveBeenCalledTimes(1);
		expect(text.getStyledTextSegments).toHaveBeenCalledWith(TYPO_FIELDS);
	});

	it("mixed corners and strokes", async () => {
		const sent = await deepGet([rect()]);
		const props = sent[0].data.children[0];
		expect(props.cornerRadius).toBe("MIXED");
		expect(props.cornerRadiuses).toEqual({ topLeft: 1, topRight: 2, bottomRight: 3, bottomLeft: 4 });
		expect(props.strokeWeight).toBe("MIXED");
		expect(props.strokeWeights).toEqual({ top: 5, right: 6, bottom: 7, left: 8 });
	});

	it("no mixed field, no segments", async () => {
		const text = node("TEXT", "t:2", {
			characters: "Hi",
			fontName: { family: "Inter", style: "Regular" },
			fontSize: 12,
			fontWeight: 400,
			textCase: "ORIGINAL",
			textDecoration: "NONE",
			fills: [],
			textStyleId: "",
			fillStyleId: "",
			getStyledTextSegments: jest.fn(() => SEGMENTS),
		});
		const sent = await deepGet([text]);
		expect(sent[0].data.children[0]).not.toHaveProperty("styledSegments");
		expect(text.getStyledTextSegments).not.toHaveBeenCalled();
	});
});
