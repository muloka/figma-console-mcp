import { buildSelectionDetailsScript, selectionDetailsFields } from "../src/core/selection-details";

const MIXED = Symbol("mixed");
const PAGE = { type: "PAGE", parent: { type: "DOCUMENT" } };

function fakeFigma(nodes: Record<string, any>) {
	return {
		mixed: MIXED,
		getNodeById() {
			throw new Error("in getNodeById: Cannot call with documentAccess: dynamic-page");
		},
		async getNodeByIdAsync(id: string) {
			const node = nodes[id];
			if (node && !("parent" in node)) node.parent = PAGE;
			return node ?? null;
		},
	};
}

async function run(ids: string[], nodes: Record<string, any>): Promise<any> {
	const script = buildSelectionDetailsScript(ids);
	const fn = new Function("figma", "return (async () => {" + script + "})();");
	return fn(fakeFigma(nodes));
}

describe("buildSelectionDetailsScript", () => {
	it("returns a frame's fields", async () => {
		const out = await run(["1:1"], {
			"1:1": { id: "1:1", name: "Frame", type: "FRAME", fills: [{ type: "SOLID" }], strokes: [], effects: [], opacity: 1, cornerRadius: 4 },
		});
		expect(out).toEqual([
			{ id: "1:1", name: "Frame", type: "FRAME", fills: [{ type: "SOLID" }], strokes: [], effects: [], opacity: 1, cornerRadius: 4 },
		]);
	});

	it("writes mixed values as MIXED and survives JSON.stringify", async () => {
		const out = await run(["2:2"], {
			"2:2": { id: "2:2", name: "T", type: "TEXT", fills: MIXED, fontName: MIXED, fontSize: MIXED, characters: "hi", cornerRadius: MIXED },
		});
		expect(out[0].fills).toBe("MIXED");
		expect(out[0].fontName).toBe("MIXED");
		expect(out[0].fontSize).toBe("MIXED");
		expect(out[0].cornerRadius).toBe("MIXED");
		expect(JSON.parse(JSON.stringify(out))).toEqual(out);
		expect(out[0].characters).toBe("hi");
	});

	it("skips a missing id", async () => {
		const out = await run(["9:9", "1:1"], { "1:1": { id: "1:1", name: "A", type: "FRAME" } });
		expect(out.map((n: any) => n.id)).toEqual(["1:1"]);
	});

	it("one that can't be read doesn't hide the others", async () => {
		const gone = { id: "1:2", removed: true, get name(): string { throw new Error("in get_name: The node does not exist"); } };
		const stuck = { id: "1:3", get name(): string { throw new Error("in get_name: no"); } };
		const out = await run(["1:2", "1:3", "1:1"], { "1:2": gone, "1:3": stuck, "1:1": { id: "1:1", name: "A", type: "FRAME" } });
		expect(out.map((n: any) => n.id)).toEqual(["1:1"]);
	});

	it("a layer whose component was deleted isn't listed as the instance it was in", async () => {
		const out = await run(["I1:2;3:4", "1:1"], {
			"I1:2;3:4": { id: "I1:2;3:4", name: "Label", type: "TEXT", get parent(): any { throw new Error("in get_parent: The node does not exist"); } },
			"1:2": { id: "1:2", name: "Badge", type: "INSTANCE", parent: { id: "1:5", type: "COMPONENT", parent: null } },
			"1:1": { id: "1:1", name: "A", type: "FRAME" },
		});
		expect(out.map((n: any) => n.name)).toEqual(["A"]);
	});

	it("passes an id containing a quote through intact", async () => {
		const id = 'a"b\\c';
		const out = await run([id], { [id]: { id, name: "Q", type: "FRAME" } });
		expect(out[0].id).toBe(id);
	});

	it("adds annotations only when non-empty", async () => {
		const out = await run(["1", "2"], {
			"1": { id: "1", name: "A", type: "FRAME", annotations: [] },
			"2": { id: "2", name: "B", type: "FRAME", annotations: [{ label: "x" }] },
		});
		expect("annotations" in out[0]).toBe(false);
		expect(out[1].annotations).toEqual([{ label: "x" }]);
	});

	it("uses no sync lookup", () => {
		expect(buildSelectionDetailsScript(["1:1"])).not.toContain("getNodeById(");
	});
});

describe("selectionDetailsFields", () => {
	it("maps a success with a result to details", () => {
		expect(selectionDetailsFields({ success: true, result: [1] })).toEqual({ details: [1] });
	});
	it("maps a failure to detailsError", () => {
		expect(selectionDetailsFields({ success: false, error: "boom" })).toEqual({
			detailsError: "Could not fetch detailed properties: boom",
		});
	});
	it("maps anything else to nothing", () => {
		expect(selectionDetailsFields({ success: true })).toEqual({});
		expect(selectionDetailsFields({})).toEqual({});
	});
});
