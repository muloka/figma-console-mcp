/**
 * LINT_DESIGN's token-misuse rule: local variable names are read before the
 * walk, library variable names after it (#34).
 */
import { DEFAULT_TOKEN_ROLES, resolveTokenRoles } from "../src/core/token-roles";
import { bound, lint, node } from "./helpers/lint-tree";

type Entry = string | null | Error;

/** A fake `figma.variables`: `locals` by ID, `library` lookups through a jest.fn. */
function variables(locals: Record<string, string>, library: Record<string, Entry> = {}) {
	const getLocalVariablesAsync = jest.fn(async () => Object.entries(locals).map(([id, name]) => ({ id, name })));
	const getVariableByIdAsync = jest.fn(async (id: string) => {
		const hit = library[id];
		if (hit instanceof Error) throw hit;
		return hit ? { id, name: hit } : null;
	});
	return { getLocalVariablesAsync, getVariableByIdAsync };
}

const text = (name: string, varId: string, extra: Record<string, unknown> = {}) =>
	node(name, { type: "TEXT", fills: bound(varId), ...extra });

const names = (list: any[] | undefined) => (list ?? []).map((n) => n.name);

describe("LINT_DESIGN token-misuse", () => {
	it("a local variable is judged during the walk, and counts toward maxFindings in walk order", async () => {
		const root = node("Frame 1", {
			children: [text("Label", "L:1"), node("Frame 2"), text("Caption", "L:1")],
		});
		const { by, data } = await lint(
			root,
			{ rules: ["token-misuse", "default-name"], maxFindings: 2 },
			{ variables: variables({ "L:1": "bg/surface" }) },
		);
		expect(names(by["default-name"])).toEqual(["Frame 1"]);
		expect(names(by["token-misuse"])).toEqual(["Label"]);
		expect(data.warning).toBe("Showing first 2 findings...");
	});

	it("a library variable is resolved once after the walk, even when bound on many nodes", async () => {
		const a = text("A", "VariableID:abc/9:1");
		const b = text("B", "VariableID:abc/9:1");
		const c = text("C", "VariableID:abc/9:1");
		const vars = variables({}, { "VariableID:abc/9:1": "Color / Surface / Primary" });
		const { by } = await lint(node("Root", { children: [a, b, c] }), { rules: ["token-misuse"] }, { variables: vars });
		expect(vars.getVariableByIdAsync).toHaveBeenCalledTimes(1);
		expect(vars.getVariableByIdAsync).toHaveBeenCalledWith("VariableID:abc/9:1");
		expect(by["token-misuse"].map((n) => n.id)).toEqual([a.id, b.id, c.id]);
		for (const f of by["token-misuse"]) {
			expect(f).toMatchObject({ usage: "text fill", variable: "Color / Surface / Primary" });
		}
	});

	it("local findings come first, then library findings in walk order", async () => {
		const root = node("Root", {
			children: [text("L1", "VariableID:lib/1"), text("A", "L:1"), text("L2", "VariableID:lib/2")],
		});
		const vars = variables({ "L:1": "bg/surface" }, { "VariableID:lib/1": "bg/one", "VariableID:lib/2": "bg/two" });
		const { by } = await lint(root, { rules: ["token-misuse"] }, { variables: vars });
		expect(names(by["token-misuse"])).toEqual(["A", "L1", "L2"]);
	});

	it("a library finding never displaces a walk finding", async () => {
		const root = node("Panel", {
			children: [
				text("L", "VariableID:lib/1"),
				text("A", "L:1"),
				node("Frame 1"),
				node("Frame 2"),
				node("Frame 3"),
				node("Frame 4"),
			],
		});
		const vars = variables({ "L:1": "bg/surface" }, { "VariableID:lib/1": "bg/one" });
		const { by, data } = await lint(root, { rules: ["token-misuse", "default-name"], maxFindings: 3 }, { variables: vars });
		expect(names(by["token-misuse"])).toEqual(["A"]);
		expect(names(by["default-name"])).toEqual(["Frame 1", "Frame 2"]);
		expect(data.warning).toBeDefined();
		expect(vars.getVariableByIdAsync).not.toHaveBeenCalled();
	});

	it("rules ['token-misuse'] alone stops the walk at maxFindings", async () => {
		const kids = [1, 2, 3, 4, 5].map((i) => text(`T${i}`, "L:1"));
		const { by, data } = await lint(
			node("Panel", { children: kids }),
			{ rules: ["token-misuse"], maxFindings: 2 },
			{ variables: variables({ "L:1": "bg/surface" }) },
		);
		expect(by["token-misuse"]).toHaveLength(2);
		expect(data.nodesScanned).toBe(4);
		expect(data.warning).toBeDefined();
	});

	it("the role decides the finding", async () => {
		const locals = {
			"L:1": "color/surface/text",
			"L:2": "primary-foreground",
			"L:3": "container/stroke-subtle",
			"L:4": "gray/900",
			"L:5": "text-muted",
			"L:6": "bg/surface",
		};
		const hidden = [{ ...bound("L:6")[0], visible: false }];
		const root = node("Root", {
			children: [
				node("F1", { fills: bound("L:1") }),
				node("R1", { type: "RECTANGLE", fills: bound("L:2") }),
				text("T1", "L:3"),
				node("F2", { fills: bound("L:4") }),
				node("E1", { type: "ELLIPSE", fills: bound("L:5") }),
				text("T2", "L:5"),
				node("T3", { type: "TEXT", fills: hidden }),
			],
		});
		const { by } = await lint(root, { rules: ["token-misuse"] }, { variables: variables(locals) });
		expect(names(by["token-misuse"])).toEqual(["F1", "R1"]);
		for (const f of by["token-misuse"]) {
			expect(f.usage).toBe("background fill");
			expect(f.expectedPrefix).toContain("surface");
		}
	});

	it("custom lists reach the matcher", async () => {
		const build = () => node("Root", { children: [text("T", "L:1")] });
		const v = () => variables({ "L:1": "surface-container-high" });
		const withDefaults = await lint(build(), { rules: ["token-misuse"], tokenRoles: DEFAULT_TOKEN_ROLES }, { variables: v() });
		expect(withDefaults.by["token-misuse"]).toHaveLength(1);
		const custom = await lint(
			build(),
			{ rules: ["token-misuse"], tokenRoles: resolveTokenRoles({ neither: ["container"] }) },
			{ variables: v() },
		);
		expect(custom.by["token-misuse"]).toBeUndefined();
	});

	it("a library variable that doesn't resolve is skipped", async () => {
		const root = node("Root", {
			children: [
				text("X", "VariableID:lib/x"),
				text("X2", "VariableID:lib/x"),
				text("Y", "VariableID:lib/y"),
				text("Y2", "VariableID:lib/y"),
				text("Z", "VariableID:lib/z"),
			],
		});
		const vars = variables({}, { "VariableID:lib/x": null, "VariableID:lib/y": new Error("no access"), "VariableID:lib/z": "bg/z" });
		const { by } = await lint(root, { rules: ["token-misuse"] }, { variables: vars });
		expect(names(by["token-misuse"])).toEqual(["Z"]);
		// A failed lookup is cached too: one call per distinct ID.
		expect(vars.getVariableByIdAsync).toHaveBeenCalledTimes(3);
	});

	it("with no lists, token-misuse is skipped with a note, and the other rules run", async () => {
		const root = node("Frame 1", { children: [text("T", "L:1")] });
		const vars = variables({ "L:1": "bg/surface" });
		const { by, data } = await lint(root, { rules: ["token-misuse", "default-name"], tokenRoles: null }, { variables: vars });
		expect(data.skippedRules).toEqual([{ rule: "token-misuse", reason: expect.stringMatching(/token role lists/) }]);
		expect(names(by["default-name"])).toEqual(["Frame 1"]);
		expect(by["token-misuse"]).toBeUndefined();
		expect(vars.getLocalVariablesAsync).not.toHaveBeenCalled();
	});

	it("in FigJam, with no figma.variables, the rule is skipped without an error or a note", async () => {
		const root = node("Frame 1", { children: [text("T", "L:1")] });
		const { by, data } = await lint(
			root,
			{ rules: ["wcag", "design-system", "layout"], tokenRoles: DEFAULT_TOKEN_ROLES },
			{ variables: undefined },
		);
		expect(by["token-misuse"]).toBeUndefined();
		expect(data.skippedRules).toBeUndefined();
		expect(names(by["default-name"])).toContain("Frame 1");
	});
});
