import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runHandler } from "./helpers/plugin-handlers";

const globals = { __editorType: "slides" };
const slide = (id: string, skipped = false) => ({ id, name: id, type: "SLIDE", isSkippedSlide: skipped, children: [] });

describe("slides use the canvas grid", () => {
	it("LIST_SLIDES reads the canvas grid", async () => {
		const figma = { getCanvasGrid: () => [[slide("1:1"), slide("1:2", true)], [slide("1:3")]] };
		const sent = await runHandler("LIST_SLIDES", { msg: {}, figma, globals });
		expect(sent[0].success).toBe(true);
		expect(sent[0].data.totalSlides).toBe(3);
		expect(sent[0].data.slides.map((s: any) => [s.id, s.row, s.col, s.isSkippedSlide])).toEqual([
			["1:1", 0, 0, false],
			["1:2", 0, 1, true],
			["1:3", 1, 0, false],
		]);
	});

	it("a grid node that isn't a slide", async () => {
		const frame = { id: "2:1", name: "F", type: "FRAME", children: [] };
		const figma = { getCanvasGrid: () => [[slide("1:1"), frame]] };
		const listed = await runHandler("LIST_SLIDES", { msg: {}, figma, globals });
		expect(listed[0].success).toBe(true);
		expect(listed[0].data.slides[1].isSkippedSlide).toBe(false);
		const grid = await runHandler("GET_SLIDE_GRID", { msg: {}, figma, globals });
		expect(grid[0].success).toBe(true);
		expect(grid[0].data.grid[0].slides[1].isSkippedSlide).toBe(false);
	});

	it("REORDER_SLIDES writes the canvas grid", async () => {
		const a = slide("1:1");
		const b = slide("1:2");
		const setCanvasGrid = jest.fn();
		const figma = { getCanvasGrid: () => [[a, b]], setCanvasGrid };
		const sent = await runHandler("REORDER_SLIDES", { msg: { grid: [["1:2", "1:1"]] }, figma, globals });
		expect(sent[0].success).toBe(true);
		expect(setCanvasGrid).toHaveBeenCalledTimes(1);
		expect(setCanvasGrid).toHaveBeenCalledWith([[b, a]]);
	});

	it("no deprecated grid calls", () => {
		const code = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "code.js"), "utf8");
		expect(code).not.toContain("getSlideGrid");
		expect(code).not.toContain("setSlideGrid");
	});
});
