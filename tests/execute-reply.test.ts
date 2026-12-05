import { reviewExecuteReply } from "../src/core/execute-reply.js";

const EMPTY_OBJ =
	"Code returned an empty object. The operation may not have found what it was looking for.";
const EMPTY_ARR =
	"Code returned an empty array. If you were searching for nodes, none were found.";

function ok(result: unknown, warning: string | null = null) {
	return { success: true, result, resultAnalysis: { warning } };
}

describe("reviewExecuteReply", () => {
	it("a returned node is reported, with its path", () => {
		const out = reviewExecuteReply(ok({ id: "130:41" }));
		expect(out.resultAnalysis?.strippedValues).toEqual({
			count: 1,
			paths: ["result"],
		});
		expect(out.resultAnalysis?.warning).toMatch(
			/^1 value\(s\) came back as \{ id \} only/,
		);
	});

	it("the warning says not to run the script again and how to look the id up", () => {
		const w = reviewExecuteReply(ok({ id: "130:41" })).resultAnalysis
			?.warning as string;
		expect(w).toContain(
			"e.g. { id: n.id, name: n.name, type: n.type }. The script has already run, so don't run it again to get them: look the id up instead, e.g. await figma.getNodeByIdAsync(id).",
		);
	});

	it("says \"At least\" when the visit budget ran out before the walk finished", () => {
		const many = Array.from({ length: 6000 }, (_, i) => ({ id: `1:${i}` }));
		const w = reviewExecuteReply(ok(many)).resultAnalysis?.warning as string;
		expect(w).toMatch(/^At least \d+ value\(s\) came back as \{ id \} only/);
		expect(
			reviewExecuteReply(ok({ id: "1:2" })).resultAnalysis?.warning,
		).not.toMatch(/^At least/);
	});

	it("nested and array values report their paths", () => {
		const out = reviewExecuteReply(
			ok({
				node: { id: "1:2" },
				kids: [{ id: "1:3" }, { id: "1:4" }],
				name: "x",
			}),
		);
		expect(out.resultAnalysis?.strippedValues).toEqual({
			count: 3,
			paths: ["result.node", "result.kids[0]", "result.kids[1]"],
		});
		expect(out.resultAnalysis?.warning).toContain(
			"(at result.node, result.kids[0], result.kids[1])",
		);
	});

	it("instance sublayer, variable, collection and style ids match", () => {
		const ids = ["I1:2;3:4", "VariableID:150:86", "VariableCollectionId:150:85", "S:abc123,1:2"];
		const out = reviewExecuteReply(ok(ids.map((id) => ({ id }))));
		expect(out.resultAnalysis?.strippedValues?.count).toBe(4);
	});

	it("objects with more keys, or non-Figma ids, are left alone", () => {
		const reply = ok([{ id: "1:2", name: "a" }, { id: "abc" }, { id: 3 }]);
		const out = reviewExecuteReply(reply);
		expect(out.resultAnalysis?.strippedValues).toBeUndefined();
		expect(JSON.stringify(out)).toBe(JSON.stringify(reply));
	});

	it("paths stop at five, the count doesn't", () => {
		const out = reviewExecuteReply(
			ok(Array.from({ length: 12 }, (_, i) => ({ id: `1:${i}` }))),
		);
		const s = out.resultAnalysis?.strippedValues as { count: number; paths: string[] };
		expect(s.count).toBe(12);
		expect(s.paths).toHaveLength(5);
		expect(out.resultAnalysis?.warning).toMatch(/^12 value\(s\)/);
	});

	it("the walk is bounded", () => {
		let deep: Record<string, unknown> = { id: "1:2" };
		for (let i = 0; i < 10000; i++) deep = { next: deep, pad: 1 };
		const wide = Array.from({ length: 50000 }, (_, i) => ({ id: `1:${i}` }));
		for (const result of [deep, wide]) {
			const t = performance.now();
			expect(() => reviewExecuteReply(ok(result))).not.toThrow();
			expect(performance.now() - t).toBeLessThan(50);
		}
	});

	it("an existing plugin warning is kept", () => {
		const out = reviewExecuteReply(ok({ a: [], n: { id: "1:2" } }, EMPTY_ARR));
		const w = out.resultAnalysis?.warning as string;
		expect(w.startsWith(EMPTY_ARR + " ")).toBe(true);
		expect(w).toContain("1 value(s) came back as { id } only");
	});

	it("the empty-object warning gains the Map note", () => {
		const out = reviewExecuteReply(ok({}, EMPTY_OBJ));
		expect(out.resultAnalysis?.warning).toBe(
			EMPTY_OBJ +
				" A Map, Set or Date also arrives as {}: convert it first, e.g. Object.fromEntries(map) or date.toISOString().",
		);
	});

	it("postMessage unwrap errors say the script ran", () => {
		for (const kind of ["symbol", "function"]) {
			const out = reviewExecuteReply({
				success: false,
				error: `Error: in postMessage: Cannot unwrap ${kind}`,
			});
			expect(out.scriptRan).toBe(true);
			expect(out.hint).toMatch(/^The script ran to completion/);
		}
	});

	it("an unwrap error from inside the script is left alone", () => {
		const out = reviewExecuteReply({
			success: false,
			error: "Error: in loadFontAsync: Cannot unwrap symbol",
		});
		expect(out.scriptRan).toBeUndefined();
		expect(out.hint).toBeUndefined();
	});

	it("a clean reply is unchanged", () => {
		const reply = ok({ a: 1, b: [1, 2] });
		expect(JSON.stringify(reviewExecuteReply(reply))).toBe(JSON.stringify(reply));
	});

	it("does not mutate its input", () => {
		const reply = ok({ id: "1:2" });
		const before = JSON.stringify(reply);
		reviewExecuteReply(reply);
		expect(JSON.stringify(reply)).toBe(before);
	});
});
