/**
 * Annotation categories come back with their labels.
 *
 * Figma's AnnotationCategory has `label`, not `name`. The plugin used to read
 * `c.name`, so categories came back as bare IDs and `categoryName` was always
 * null. These tests run the real handlers from code.js against a fake figma.
 */
import { runHandler } from "./helpers/plugin-handlers";

const CATEGORIES = [
	{ id: "1:0", label: "Development", color: "green", isPreset: true },
	{ id: "1:1", label: "Team notes", color: "yellow", isPreset: false },
];

async function run(type: string) {
	const figma = {
		annotations: { getAnnotationCategoriesAsync: async () => CATEGORIES.map((c) => ({ ...c })) },
		getNodeByIdAsync: async () => ({
			id: "n:1",
			name: "Node",
			type: "FRAME",
			annotations: [{ label: "a", categoryId: "1:0" }, { label: "b", categoryId: "9:9" }, { label: "c" }],
		}),
	};
	const sent = await runHandler(type, { msg: { nodeId: "n:1" }, figma, sections: ["live-node"], clone: true });
	expect(sent).toEqual([expect.objectContaining({ type: `${type}_RESULT`, success: true })]);
	return sent[0].data;
}

describe("annotation categories", () => {
	it("GET_ANNOTATION_CATEGORIES returns each category's label, color and isPreset", async () => {
		const data = await run("GET_ANNOTATION_CATEGORIES");
		expect(data.categories).toEqual(CATEGORIES);
		for (const c of data.categories) expect(c).not.toHaveProperty("name");
	});

	it("GET_ANNOTATIONS names each annotation's category", async () => {
		const data = await run("GET_ANNOTATIONS");
		expect(data.annotations.map((a: { categoryName: string | null }) => a.categoryName)).toEqual([
			"Development",
			null,
			null,
		]);
	});

	it("GET_ANNOTATIONS lists the categories in full", async () => {
		const data = await run("GET_ANNOTATIONS");
		expect(data.availableCategories).toEqual(CATEGORIES);
	});
});
