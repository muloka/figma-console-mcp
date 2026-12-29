/**
 * The lint's two opt-in rules (#40), and the names `rules` takes. Through the
 * whole of code.js, and at the end through the tool.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LINT_GROUPS, LINT_RULES } from "../src/core/lint-rules";
import { fakeSlots } from "./helpers/fake-slots";
import { joinedTools } from "./helpers/joined-tools";
import { bound, lint, node, type NodeOptions, solid } from "./helpers/lint-tree";

const STROKES = "hardcoded-stroke-color";
const NUMBERS = "unbound-dimension";
const BLUE = solid("#0000FF");
const alias = { type: "VARIABLE_ALIAS", id: "V:1" };
const MIXED = Symbol("figma.mixed");
const CORNERS = ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"];
const SIDES = ["strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight"];
const PADDING = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"];
const four = (names: string[], values: number | number[]) => Object.fromEntries(names.map((name, i) => [name, Array.isArray(values) ? values[i] : values]));
const same = (value: number | undefined, values: number | number[]) => (Array.isArray(values) ? MIXED : (value ?? values));

/** A frame as Figma has one: all four corners and sides, and no stroke. */
function frame(name: string, { radius = 0, weight = 1, more, ...rest }: NodeOptions & { radius?: number | number[]; weight?: number | number[] } = {}) {
	return node(name, {
		...rest,
		more: { ...four(CORNERS, radius), cornerRadius: same(undefined, radius), ...four(SIDES, weight), strokeWeight: same(undefined, weight), strokeStyleId: "", boundVariables: {}, layoutMode: "NONE", ...more },
	});
}
const two = () => [node("a", { type: "TEXT" }), node("b", { type: "TEXT" })];
const row = (more: Record<string, unknown>, children = two()) =>
	frame("Row", { children, more: { layoutMode: "HORIZONTAL", primaryAxisAlignItems: "MIN", ...four(PADDING, 0), itemSpacing: 0, ...more } });

const strokes = async (root: any) => (await lint(root, { rules: [STROKES] })).by[STROKES] ?? [];
const numbers = async (root: any) => ((await lint(root, { rules: [NUMBERS] })).by[NUMBERS] ?? []).map((f) => [f.name, f.values]);

describe("hardcoded-stroke-color", () => {
	it("a typed-in stroke color is found, with its color", async () => {
		const box = frame("Box", { strokes: BLUE });
		expect(await strokes(box)).toEqual([{ id: box.id, name: "Box", color: "#0000FF" }]);
	});

	it.each<[string, any]>([
		["a variable", frame("Box", { strokes: bound("V:1") })],
		["a style", frame("Box", { strokes: BLUE, more: { strokeStyleId: "S:1" } })],
		["no stroke", frame("Box")],
		["a hidden one", frame("Box", { strokes: [{ ...BLUE[0], visible: false }] })],
		["one that can't be seen", frame("Box", { strokes: solid("#0000FF", 0) })],
		["a weight of 0", frame("Box", { strokes: BLUE, weight: 0 })],
		["a gradient", frame("Box", { strokes: [{ type: "GRADIENT_LINEAR", gradientStops: [] }] })],
		["a component set's outline", frame("Button", { type: "COMPONENT_SET", strokes: BLUE, radius: 5 })],
		["a section", frame("Drafts", { type: "SECTION", strokes: BLUE, radius: 5 })],
	])("nothing for %s", async (_, root) => {
		expect(await strokes(root)).toEqual([]);
	});

	it("a component set's and a section's own radius don't count either", async () => {
		for (const type of ["COMPONENT_SET", "SECTION"]) expect(await numbers(frame("Outline", { type, strokes: BLUE, radius: 5 }))).toEqual([]);
	});

	it("one side is enough, and text and lines count", async () => {
		const page = node("Page", { type: "PAGE", children: [
			frame("Underline", { strokes: BLUE, weight: [0, 0, 1, 0] }),
			node("Title", { type: "TEXT", strokes: BLUE, strokeWeight: 1 }),
			node("Divider", { type: "LINE", strokes: BLUE, strokeWeight: 1 }),
			node("Icon", { type: "VECTOR", strokes: BLUE, more: { strokeWeight: MIXED } }),
		] });
		expect((await strokes(page)).map((f) => f.name)).toEqual(["Underline", "Title", "Divider", "Icon"]);
	});

	it("the second of two strokes counts when the first has a variable", async () => {
		expect(await strokes(frame("Box", { strokes: [...bound("V:1"), ...solid("#FF0000")] }))).toEqual([expect.objectContaining({ color: "#FF0000" })]);
	});
});

describe("unbound-dimension", () => {
	it("padding, spacing, radius and stroke weight, in one finding for a layer", async () => {
		const card = row({ ...four(PADDING, [12, 16, 12, 16]), itemSpacing: 8, ...four(CORNERS, 4), ...four(SIDES, 2) });
		card.strokes = bound("V:1");
		expect(await numbers(card)).toEqual([["Row", { paddingTop: 12, paddingRight: 16, paddingBottom: 12, paddingLeft: 16, itemSpacing: 8, cornerRadius: 4, strokeWeight: 2 }]]);
	});

	it("what's bound isn't in it, side by side", async () => {
		const card = row({
			...four(PADDING, 12), itemSpacing: 8, ...four(CORNERS, 4), ...four(SIDES, 2),
			boundVariables: { paddingTop: alias, paddingLeft: alias, itemSpacing: alias, topLeftRadius: alias, strokeBottomWeight: alias },
		});
		card.strokes = BLUE;
		expect(await numbers(card)).toEqual([["Row", {
			paddingRight: 12, paddingBottom: 12,
			topRightRadius: 4, bottomRightRadius: 4, bottomLeftRadius: 4,
			strokeTopWeight: 2, strokeRightWeight: 2, strokeLeftWeight: 2,
		}]]);
	});

	it("all of it bound, as Figma binds a radius and a weight: nothing", async () => {
		const all = [...PADDING, ...CORNERS, ...SIDES, "itemSpacing"];
		const card = row({ ...four(PADDING, 12), itemSpacing: 8, ...four(CORNERS, 4), ...four(SIDES, 2), boundVariables: Object.fromEntries(all.map((name) => [name, alias])) });
		card.strokes = BLUE;
		expect(await numbers(card)).toEqual([]);
	});

	it("zeros are skipped, and what differs is named by corner and side", async () => {
		const tab = frame("Tab", { radius: [8, 8, 0, 0], weight: [0, 0, 1, 0], strokes: BLUE });
		expect(await numbers(tab)).toEqual([["Tab", { topLeftRadius: 8, topRightRadius: 8, strokeBottomWeight: 1 }]]);
	});

	it("a stroke style doesn't give the weight, and a layer without a stroke has none", async () => {
		expect(await numbers(frame("Box", { strokes: BLUE, more: { strokeStyleId: "S:1" } }))).toEqual([["Box", { strokeWeight: 1 }]]);
		expect(await numbers(frame("Box"))).toEqual([]);
	});

	it.each<[string, any, unknown]>([
		["without auto layout, padding and spacing don't count", row({ layoutMode: "NONE", ...four(PADDING, 12), itemSpacing: 8 }), undefined],
		["in a grid, padding does and spacing doesn't", row({ layoutMode: "GRID", ...four(PADDING, [12, 0, 0, 0]), itemSpacing: 8 }), { paddingTop: 12 }],
		["automatic spacing doesn't use the number", row({ itemSpacing: 8, primaryAxisAlignItems: "SPACE_BETWEEN" }), undefined],
		["nor does the newer kind", row({ itemSpacing: 8, primaryAxisAlignItems: "SPACE_EVENLY" }), undefined],
		["a single layer has nothing to be spaced from", row({ itemSpacing: 10 }, [node("a", { type: "TEXT" })]), undefined],
		["nor has one with only an absolute one beside it", row({ itemSpacing: 10 }, [...two().slice(1), node("Badge", { more: { layoutPositioning: "ABSOLUTE" } })]), undefined],
		["a hidden one is spaced as soon as it's shown", row({ itemSpacing: 10 }, [...two().slice(1), node("Badge", { visible: false })]), { itemSpacing: 10 }],
		["a column has a spacing too", row({ layoutMode: "VERTICAL", itemSpacing: 8 }), { itemSpacing: 8 }],
		["what's rounded to 0 is 0", row({ itemSpacing: 0.0000019, paddingTop: 0.004 }), undefined],
		["layers that overlap have a spacing too", row({ itemSpacing: -8 }), { itemSpacing: -8 }],
		["long decimals are rounded", row({ itemSpacing: 6.666666507720947 }), { itemSpacing: 6.67 }],
	])("%s", async (_, root, values) => {
		expect(await numbers(root)).toEqual(values ? [["Row", values]] : []);
	});

	it("lines and circles have one weight, and icons are left out", async () => {
		const page = node("Page", { type: "PAGE", children: [
			node("Divider", { type: "LINE", strokes: BLUE, strokeWeight: 1 }),
			node("Dot", { type: "ELLIPSE", strokes: BLUE, strokeWeight: 2, more: { cornerRadius: 0, boundVariables: { strokeWeight: alias } } }),
			...["VECTOR", "BOOLEAN_OPERATION", "STAR", "POLYGON"].map((type) => node(type, { type, strokes: BLUE, strokeWeight: 1.5, more: { cornerRadius: 2 } })),
		] });
		expect(await numbers(page)).toEqual([["Divider", { strokeWeight: 1 }]]);
	});
});

describe("in an instance, only what was changed there", () => {
	/** An instance `5:1` with a Box inside that has a typed-in radius and stroke, and those changes. */
	function card(changes: Record<string, string[]>, extra: any[] = []) {
		const box = frame("Box", { id: "I5:1;1:3", radius: 4, strokes: BLUE });
		const deep = frame("Deep", { id: "I5:1;1:4;2:2", radius: 6 });
		const nested = frame("Nested", { id: "I5:1;1:4", type: "INSTANCE", radius: 2, children: [deep], more: { overrides: [{ id: "I5:1;1:4;2:2", overriddenFields: ["cornerRadius"] }] } });
		const instance = frame("Card", {
			id: "5:1", type: "INSTANCE", radius: 8, children: [box, nested, ...extra],
			more: { overrides: Object.entries(changes).map(([id, overriddenFields]) => ({ id, overriddenFields })) },
		});
		return { instance, box, nested, page: node("Page", { type: "PAGE", children: [instance] }) };
	}
	const both = async (root: any) => {
		const { by } = await lint(root, { rules: [STROKES, NUMBERS] });
		return [(by[STROKES] ?? []).map((f) => f.name), (by[NUMBERS] ?? []).map((f) => [f.name, f.values])];
	};

	it("nothing was: nothing, also for what its main component set on a nested instance", async () => {
		expect(await both(card({}).page)).toEqual([[], []]);
	});

	it.each<[string, Record<string, string[]>, unknown]>([
		["the instance's own radius", { "5:1": ["cornerRadius"] }, [[], [["Card", { cornerRadius: 8 }]]]],
		["the same, by corner", { "5:1": CORNERS }, [[], [["Card", { cornerRadius: 8 }]]]],
		["one corner", { "5:1": ["topLeftRadius"] }, [[], [["Card", { topLeftRadius: 8 }]]]],
		["a stroke inside it", { "I5:1;1:3": ["strokes"] }, [["Box"], []]],
		["its weight, with the side the typings misspell", { "I5:1;1:3": ["stokeTopWeight"] }, [[], [["Box", { strokeTopWeight: 1 }]]]],
		["a layer of the nested instance", { "I5:1;1:4;2:2": ["cornerRadius"] }, [[], [["Deep", { cornerRadius: 6 }]]]],
		["something else", { "5:1": ["width", "fills"], "I5:1;1:3": ["visible"] }, [[], []]],
	])("%s", async (_, changes, expected) => {
		expect(await both(card(changes).page)).toEqual(expected);
	});

	it("a lint that starts inside the instance says the same", async () => {
		const { box, nested } = card({ "I5:1;1:3": ["strokes"], "I5:1;1:4;2:2": ["cornerRadius"] });
		expect(await both(box)).toEqual([["Box"], []]);
		expect(await both(nested)).toEqual([[], [["Deep", { cornerRadius: 6 }]]]);
	});

	/** The Card with an edited slot: a Default that it has from the main component, and a frame that was put in, with an instance in it. */
	function edited(changes: Record<string, string[]> = {}) {
		const inner = frame("Inner", { id: "I7:2;3:3", radius: 3, strokes: BLUE });
		const badge = frame("Badge", { id: "7:2", type: "INSTANCE", radius: 9, children: [inner], more: { overrides: [{ id: "I7:2;3:3", overriddenFields: ["strokes"] }] } });
		const own = frame("Own", { id: "7:1", radius: 5, children: [badge] });
		const copy = frame("Default", { id: "I5:1;1:9;1:10", radius: 4 });
		const slot = node("Slot", { id: "I5:1;1:9", type: "SLOT", children: [copy, own] });
		return { page: card(changes, [slot]).page, slot, copy, own, badge, inner };
	}

	it("layers put into a slot are the caller's own, and the ones it has from the main component aren't", async () => {
		const { page, slot, copy, own, badge, inner } = edited();
		for (const root of [page, slot, own]) expect(await both(root)).toEqual([["Inner"], [["Own", { cornerRadius: 5 }]]]);
		for (const root of [badge, inner]) expect(await both(root)).toEqual([["Inner"], []]);
		expect(await both(copy)).toEqual([[], []]);
	});

	it("a layer the slot has from the main component is reported once it's changed", async () => {
		const { page, slot, copy } = edited({ "I5:1;1:9;1:10": ["cornerRadius"] });
		for (const root of [page, slot]) expect(await both(root)).toEqual([["Inner"], [["Default", { cornerRadius: 4 }], ["Own", { cornerRadius: 5 }]]]);
		expect(await both(copy)).toEqual([[], [["Default", { cornerRadius: 4 }]]]);
	});

	it("after a reset, the live layers count where Figma's list has removed ones", async () => {
		const gone = () => Object.defineProperty({ id: "I5:1;1:9;1:10", removed: true }, "layoutPositioning", { get() { throw new Error("in get_layoutPositioning: The node does not exist"); } });
		const [one, other] = ["1:10", "1:11"].map((id) => frame("Default", { id: `I5:1;1:9;${id}`, radius: 4 }));
		const slot = row({ itemSpacing: 8 }, [one, other]);
		Object.assign(slot, { id: "I5:1;1:9", name: "Slot", children: [gone(), gone()], findAllWithCriteria: () => [one, other] });
		const { page } = card({ "I5:1;1:9": ["itemSpacing"], "I5:1;1:9;1:11": ["cornerRadius"] }, [slot]);
		expect(await both(page)).toEqual([[], [["Slot", { itemSpacing: 8 }], ["Default", { cornerRadius: 4 }]]]);
	});

	it("when Figma can't say where a copy is, nothing of it is reported", async () => {
		const { box, instance } = card({ "I5:1;1:3": ["cornerRadius"] });
		Object.defineProperty(instance, "parent", { get: () => { throw new Error("Figma said no"); } });
		expect(await both(box)).toEqual([[], []]);
	});

	it("when Figma can't say what was changed, nothing in it is reported", async () => {
		const { instance, page } = card({});
		Object.defineProperty(instance, "overrides", { get: () => { throw new Error("Figma said no"); } });
		page.children.push(Object.assign(frame("Loose", { radius: 3 }), { parent: page }));
		expect(await both(page)).toEqual([[], [["Loose", { cornerRadius: 3 }]]]);
	});

	it("a main component is reported in full", async () => {
		const main = frame("Card", { type: "COMPONENT", radius: 8, children: [frame("Box", { radius: 4, strokes: BLUE })] });
		expect(await both(main)).toEqual([["Box"], [["Card", { cornerRadius: 8 }], ["Box", { cornerRadius: 4, strokeWeight: 1 }]]]);
	});
});

describe("when they run", () => {
	const busy = (count: number) => node("Page", { type: "PAGE", children: Array.from({ length: count }, (_, i) => frame(`Box ${i}`, { radius: 4, strokes: BLUE, fills: BLUE })) });

	it("neither is in the default lint or a group, except all", async () => {
		for (const rules of [undefined, ["design-system"], ["wcag", "design-system", "layout", "best-practice"]]) {
			const { by } = await lint(busy(1), { rules });
			expect([by[STROKES], by[NUMBERS]]).toEqual([undefined, undefined]);
		}
		const { by, data } = await lint(busy(1), { rules: ["all"] });
		expect([by[STROKES], by[NUMBERS]].map((list) => list.length)).toEqual([1, 1]);
		expect(data.categories.filter((c: any) => [STROKES, NUMBERS].includes(c.rule))).toEqual([
			expect.objectContaining({ severity: "warning", wcagLevel: "design-system", count: 1 }),
			expect.objectContaining({ severity: "warning", wcagLevel: "design-system", count: 1 }),
		]);
	});

	it("each runs without the other", async () => {
		expect(Object.keys((await lint(busy(2), { rules: [STROKES] })).by)).toEqual([STROKES]);
		expect(Object.keys((await lint(busy(2), { rules: [NUMBERS] })).by)).toEqual([NUMBERS]);
	});

	it("with all, the other rules' findings come first, and these get what's left of the limit", async () => {
		const rules = ["hardcoded-color", STROKES, NUMBERS];
		const { by, data } = await lint(busy(3), { rules, maxFindings: 4 });
		expect([by["hardcoded-color"].length, by[STROKES].length, by[NUMBERS]]).toEqual([3, 1, undefined]);
		expect(data).toMatchObject({ nodesScanned: 4, summary: { total: 4 }, warning: "Showing first 4 findings..." });
		expect(data.skippedRules.map((skipped: any) => skipped.rule)).toEqual([NUMBERS]);
	});

	it.each([
		["before they start", 2],
		["with the last place taken", 3],
	])("a limit that was reached %s is said, by rule", async (_when, maxFindings) => {
		const { by, data } = await lint(busy(3), { rules: ["hardcoded-color", NUMBERS], maxFindings });
		expect(by[NUMBERS]).toBeUndefined();
		expect(data.skippedRules).toEqual([{ rule: NUMBERS, reason: `The lint reached its limit of ${maxFindings} findings before this rule found anything. Ask for the rule by itself, or raise maxFindings.` }]);
	});

	it("exactly the limit isn't more than it", async () => {
		const { data } = await lint(busy(3), { rules: [NUMBERS], maxFindings: 3 });
		expect(data.summary.total).toBe(3);
		expect(data.warning).toBeUndefined();
	});

	it("a FigJam board has no variables, so there's nothing to bind, and the reply says so", async () => {
		const { by, data } = await lint(busy(1), { rules: ["all"] }, { variables: undefined });
		expect(by["hardcoded-color"]).toHaveLength(1);
		expect([by[STROKES], by[NUMBERS]]).toEqual([undefined, undefined]);
		const reason = "FigJam has no variables, so there's nothing to bind here.";
		expect(data.skippedRules).toEqual([STROKES, NUMBERS].map((rule) => ({ rule, reason })));
	});

	it("maxDepth counts for them too", async () => {
		const nested = frame("Outer", { radius: 1, children: [frame("Middle", { radius: 2, children: [frame("Inner", { radius: 3 })] })] });
		expect(((await lint(nested, { rules: [NUMBERS], maxDepth: 1 })).by[NUMBERS]).map((f) => f.name)).toEqual(["Outer", "Middle"]);
	});

	it("a layer that can't be read doesn't hide what's in it, or beside it", async () => {
		const bad = frame("Bad", { children: [frame("In bad", { radius: 2 })] });
		Object.defineProperty(bad, "strokes", { get() { throw new Error("in get_strokes: The node does not exist"); } });
		expect(await numbers(node("Page", { type: "PAGE", children: [bad, frame("Good", { radius: 4 })] }))).toEqual([["In bad", { cornerRadius: 2 }], ["Good", { cornerRadius: 4 }]]);
	});
});

describe("the names figma_lint_design takes", () => {
	const code = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "code.js"), "utf8");

	it("are the plugin's own", () => {
		const list = /var allRuleIds = (\[[\s\S]*?\]);/.exec(code)![1];
		const groups = /var ruleGroups = (\{[\s\S]*?\n {6}\});/.exec(code)![1];
		expect([...LINT_RULES].sort()).toEqual([...new Function(`return ${list}`)()].sort());
		expect([...LINT_GROUPS].sort()).toEqual(Object.keys(new Function("allRuleIds", `return ${groups}`)([])).sort());
	});

	async function tool() {
		const file = fakeSlots();
		const tools = await joinedTools(file.figma);
		const box = file.frame("Box");
		Object.assign(box, { ...four(CORNERS, 4), boundVariables: {}, strokes: BLUE, ...four(SIDES, 1) });
		return { ...tools, box };
	}

	it.each([["a misspelled rule", ["unbound-dimensions"]], ["one beside a good one", ["wcag", "wcag-contrst"]], ["a word every object has", ["constructor"]]])("%s is refused, with the names there are", async (_, rules) => {
		const { call, box } = await tool();
		await expect(call("figma_lint_design", { nodeId: box.id, rules })).rejects.toThrow(/unbound-dimension/);
	});

	it("an empty list is the default lint", async () => {
		const { call, box } = await tool();
		const [empty, left] = [await call("figma_lint_design", { nodeId: box.id, rules: [] }), await call("figma_lint_design", { nodeId: box.id })];
		expect(empty.summary.total).toBeGreaterThan(0);
		expect(empty).toEqual(left);
	});

	it("the two rules' findings, in the tool's own reply", async () => {
		const { call, box } = await tool();
		const { categories } = await call("figma_lint_design", { nodeId: box.id, rules: [STROKES, NUMBERS] });
		expect(categories.map((c: any) => [c.rule, c.nodes])).toEqual([
			[STROKES, [{ id: box.id, name: "Box", color: "#0000FF" }]],
			[NUMBERS, [{ id: box.id, name: "Box", values: { cornerRadius: 4, strokeWeight: 1 } }]],
		]);
	});
});
