import { reviewExecuteReply } from "../src/core/execute-reply.js";
import { fakeSlots } from "./helpers/fake-slots";
import { joinedTools } from "./helpers/joined-tools";
import { loadWholePlugin } from "./helpers/whole-plugin";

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

/** Plugin revision 5 says where it saw a node, so the server doesn't guess (#139). */
describe("a script's result, through the plugin", () => {
	/** Stripped to `{ id }` on the way out, as Figma does it: everything but the ID is on the prototype. */
	class FigmaValue {
		constructor(readonly id: string) {}
		get name(): string {
			throw new Error("in get_name: The node does not exist");
		}
		getPluginData() {
			return "";
		}
	}
	async function run(code: string) {
		const file = fakeSlots();
		const real = (id: string) => new FigmaValue(id);
		const { call } = await joinedTools({ ...file.figma, real });
		return call("figma_execute", { code });
	}
	const stripped = async (code: string) => (await run(code)).resultAnalysis.strippedValues;

	it("an { id } that the script built gets no warning, and the reply has nothing about it", async () => {
		const reply = await run("return { id: '1:2' };");
		expect(reply.result).toEqual({ id: "1:2" });
		expect(reply.resultAnalysis).toEqual({ type: "object", isNull: false, isUndefined: false, isEmpty: false, warning: null });
	});

	it("a node beside one does, by its path alone", async () => {
		const reply = await run("return { made: { id: '1:2' }, node: figma.real('1:3'), list: [{ id: '1:4' }, figma.real('1:5')] };");
		expect(reply.resultAnalysis.strippedValues).toEqual({ count: 2, paths: ["result.node", "result.list[1]"] });
		expect(reply.resultAnalysis.warning).toMatch(/^2 value\(s\) came back as \{ id \} only \(at result\.node, result\.list\[1\]\)/);
		expect(reply.resultAnalysis).not.toHaveProperty("figmaValues");
	});

	it("more than five are counted, and five named", async () => {
		const { count, paths } = await stripped("return Array.from({ length: 7 }, (_, i) => figma.real('1:' + i));");
		expect([count, paths.length]).toEqual([7, 5]);
	});

	it.each([
		["a node by itself", "return figma.real('1:2');", ["result"]],
		["a style, whose ID has another form", "return [figma.real('S:abc,')];", ["result[0]"]],
		["the same node twice", "const n = figma.real('1:2'); return { a: n, b: n };", ["result.a", "result.b"]],
		["in a frozen object", "return Object.freeze({ a: figma.real('1:2') });", ["result.a"]],
		["a frozen { id }", "return Object.freeze({ id: '1:2' });", undefined],
	])("%s", async (_, code, paths) => {
		expect(await stripped(code)).toEqual(paths && { count: paths.length, paths });
	});

	it("a result that goes round in circles, or is very deep or wide, still comes back", async () => {
		const plugin = await loadWholePlugin();
		await plugin.send({ type: "EXECUTE_CODE", requestId: "r1", code: "const a = { b: {} }; a.b.a = a; return a;", timeout: 5000 });
		expect(plugin.posted.at(-1)).toMatchObject({ success: true, resultAnalysis: { figmaValues: { count: 0 } } });
		// Each of these would add 5,000 more to look at
		await plugin.send({ type: "EXECUTE_CODE", requestId: "r2", code: "const a = []; for (let i = 0; i < 5000; i++) a.push(a); return a;", timeout: 5000 });
		expect(plugin.posted.at(-1)).toMatchObject({ success: true, resultAnalysis: { figmaValues: { count: 0, truncated: true } } });
		expect((await stripped("let deep = figma.real('1:2'); for (let i = 0; i < 60; i++) deep = { next: deep }; return deep;")).count).toBe(1);
		const wide = await run("return Array.from({ length: 6000 }, (_, i) => figma.real('1:' + i));");
		expect(wide.resultAnalysis.strippedValues).toMatchObject({ count: 5000 });
		expect(wide.resultAnalysis.warning).toMatch(/^At least 5000 /);
	});

	it("a getter runs once, as it did without marks, and what's behind it isn't marked", async () => {
		expect((await run("let reads = 0; return { get late() { if (++reads > 1) throw new Error('again'); return reads; } };")).result).toEqual({ late: 1 });
		expect(await stripped("return { get node() { return figma.real('1:2'); }, other: figma.real('1:3') };")).toEqual({ count: 1, paths: ["result.other"] });
	});

	it("an image's bytes aren't searched", async () => {
		expect(await stripped("return { bytes: new Uint8Array(6000), list: [figma.real('1:2')] };")).toEqual({ count: 1, paths: ["result.list[0]"] });
	});

	it("a value that can't be looked at doesn't make the finished script a failure", async () => {
		const reply = await run("const odd = Object.create(new Proxy({}, { has() { throw new Error('no'); } })); odd.id = '1:2'; return odd;");
		expect(reply).toMatchObject({ success: true, result: { id: "1:2" } });
	});

	it("an object of a class of the script's own isn't Figma's", async () => {
		expect(await stripped("class Row { constructor(id) { this.id = id; } get name() { return 'x'; } } return new Row('1:2');")).toBeUndefined();
	});

	it("an older plugin sends no marks, so the server guesses as before", () => {
		expect(reviewExecuteReply(ok({ id: "1:2" })).resultAnalysis?.strippedValues).toEqual({ count: 1, paths: ["result"] });
		const marks = { count: 0, paths: [], truncated: false };
		expect(reviewExecuteReply({ success: true, result: { id: "1:2" }, resultAnalysis: { warning: null, figmaValues: marks } })).toEqual({ success: true, result: { id: "1:2" }, resultAnalysis: { warning: null } });
	});
});
