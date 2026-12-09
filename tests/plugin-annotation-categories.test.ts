/**
 * Annotation categories come back with their labels.
 *
 * Figma's AnnotationCategory has `label`, not `name`. The plugin used to read
 * `c.name`, so categories came back as bare IDs and `categoryName` was always
 * null. These tests run the real handlers from code.js against a fake figma.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const codeJs = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "code.js"), "utf8");

function sliceHandler(type: string): string {
	const start = codeJs.indexOf("else if (msg.type === '" + type + "')");
	expect(start).toBeGreaterThan(-1);
	return codeJs.slice(start, codeJs.indexOf("else if (msg.type ===", start + 1));
}

const CATEGORIES = [
	{ id: "1:0", label: "Development", color: "green", isPreset: true },
	{ id: "1:1", label: "Team notes", color: "yellow", isPreset: false },
];

async function runHandler(type: string, msg: Record<string, unknown>) {
	const postMessage = jest.fn();
	const figma = {
		annotations: { getAnnotationCategoriesAsync: async () => CATEGORIES.map((c) => ({ ...c })) },
		getNodeByIdAsync: async () => ({
			id: "n:1",
			name: "Node",
			type: "FRAME",
			annotations: [{ label: "a", categoryId: "1:0" }, { label: "b", categoryId: "9:9" }, { label: "c" }],
		}),
		ui: { postMessage },
	};
	const quiet = { log: () => {}, error: () => {} };
	const run = new Function(
		"msg",
		"figma",
		"console",
		"return (async () => { if (false) {} " + sliceHandler(type) + " })();",
	);
	await run({ type, requestId: "r1", nodeId: "n:1", ...msg }, figma, quiet);
	expect(postMessage).toHaveBeenCalledTimes(1);
	const reply = postMessage.mock.calls[0][0];
	expect(reply).toMatchObject({ type: type + "_RESULT", success: true });
	return JSON.parse(JSON.stringify(reply.data));
}

describe("annotation categories", () => {
	it("GET_ANNOTATION_CATEGORIES returns each category's label, color and isPreset", async () => {
		const data = await runHandler("GET_ANNOTATION_CATEGORIES", {});
		expect(data.categories).toEqual(CATEGORIES);
		for (const c of data.categories) expect(c).not.toHaveProperty("name");
	});

	it("GET_ANNOTATIONS names each annotation's category", async () => {
		const data = await runHandler("GET_ANNOTATIONS", {});
		expect(data.annotations.map((a: { categoryName: string | null }) => a.categoryName)).toEqual([
			"Development",
			null,
			null,
		]);
	});

	it("GET_ANNOTATIONS lists the categories in full", async () => {
		const data = await runHandler("GET_ANNOTATIONS", {});
		expect(data.availableCategories).toEqual(CATEGORIES);
	});
});
