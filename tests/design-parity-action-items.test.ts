import { generateActionItems } from "../src/core/design-code-tools";

function fakeFigma(node: any) {
	return {
		mixed: Symbol("mixed"),
		getNodeById: jest.fn(() => {
			throw new Error("in getNodeById: Cannot call with documentAccess: dynamic-page");
		}),
		getNodeByIdAsync: jest.fn(async () => node),
	};
}

async function runSuggestion(code: string, node: any) {
	const figma = fakeFigma(node);
	await new Function("figma", "return (async () => {" + code + "})();")(figma);
	expect(figma.getNodeById).not.toHaveBeenCalled();
	expect(figma.getNodeByIdAsync).toHaveBeenCalledWith("1:2");
}

const cases: Array<[string, any, string, any]> = [
	["borderRadius", { category: "visual", property: "borderRadius", codeValue: 8 }, "cornerRadius", 8],
	["borderWidth", { category: "visual", property: "borderWidth", codeValue: 2 }, "strokeWeight", 2],
	["paddingLeft", { category: "spacing", property: "paddingLeft", codeValue: 12 }, "paddingLeft", 12],
	["gap", { category: "spacing", property: "gap", codeValue: 6 }, "itemSpacing", 6],
];

describe("generateActionItems figma_execute suggestions", () => {
	it.each(cases)("%s sets the property through an async lookup", async (_n, d, prop, value) => {
		const items = generateActionItems([{ severity: "minor", designValue: 0, message: "", ...d }], "1:2", "code");
		expect(items[0].figmaTool).toBe("figma_execute");
		const code = items[0].figmaToolParams!.code as string;
		expect(code).toContain("getNodeByIdAsync");
		const node: any = { [prop]: 0 };
		await runSuggestion(code, node);
		expect(node[prop]).toBe(value);
	});

	it("writes a numeric string border radius as a number", async () => {
		const items = generateActionItems(
			[{ category: "visual", property: "borderRadius", severity: "minor", designValue: 0, codeValue: "8", message: "" }],
			"1:2",
			"code",
		);
		const node: any = { cornerRadius: 0 };
		await runSuggestion(items[0].figmaToolParams!.code as string, node);
		expect(node.cornerRadius).toBe(8);
	});

	it("skips the suggestion when the value is not a number (borderRadius '8px' is reachable via the schema)", () => {
		const items = generateActionItems(
			[{ category: "visual", property: "borderRadius", severity: "minor", designValue: 0, codeValue: "8px", message: "" }],
			"1:2",
			"code",
		);
		expect(items[0].figmaTool).toBeUndefined();
		expect(items[0].figmaToolParams).toBeUndefined();
	});

	it("embeds the node id through JSON.stringify", async () => {
		const items = generateActionItems(
			[{ category: "spacing", property: "gap", severity: "major", designValue: 0, codeValue: 4, message: "" }],
			'1:2"x',
			"code",
		);
		const code = items[0].figmaToolParams!.code as string;
		expect(code).toContain(JSON.stringify('1:2"x'));
	});
});
