/**
 * buildSetPaintsScript (#43): the script figma_set_fills and figma_set_strokes
 * send. Each test runs the generated script against a fake `figma` whose node
 * records every paint assignment and binding in one log, in order.
 */
import { buildSetPaintsScript, type PaintInput } from "../src/core/paint-scripts";

const MIXED = Symbol("mixed");

interface LogEntry {
	op: string;
	value: unknown;
}

interface FakeOptions {
	/** Replaces the default rectangle; null means getNodeByIdAsync finds nothing. */
	node?: Record<string, unknown> | null;
	fills?: unknown;
	strokes?: unknown;
	boundVariables?: Record<string, unknown>;
	/** Throw from the n-th assignment (1-based) to `fills` or `strokes`. */
	throwOnSet?: (prop: "fills" | "strokes", n: number) => string | null;
}

const VARIABLES: Record<string, { id: string; name: string; resolvedType: string }> = {
	"VariableID:2:2": { id: "VariableID:2:2", name: "color/accent", resolvedType: "COLOR" },
	"VariableID:9:1": { id: "VariableID:9:1", name: "border/width", resolvedType: "FLOAT" },
	"VariableID:9:2": { id: "VariableID:9:2", name: "border/all", resolvedType: "FLOAT" },
};

const ORIGINAL_FILLS = [{ type: "SOLID", color: { r: 0, g: 0, b: 1 }, opacity: 1 }];
const ORIGINAL_STROKES = [{ type: "SOLID", color: { r: 0, g: 1, b: 0 }, opacity: 1 }];

function makeFake(opts: FakeOptions = {}) {
	const log: LogEntry[] = [];
	const boundForPaint: unknown[] = [];
	const counts = { fills: 0, strokes: 0 };
	let fills: unknown = "fills" in opts ? opts.fills : ORIGINAL_FILLS;
	let strokes: unknown = "strokes" in opts ? opts.strokes : ORIGINAL_STROKES;
	const assign = (prop: "fills" | "strokes", value: unknown) => {
		counts[prop]++;
		log.push({ op: `set ${prop}`, value });
		const failure = opts.throwOnSet?.(prop, counts[prop]);
		if (failure) throw new Error(failure);
		return value;
	};
	const node: Record<string, any> =
		opts.node === undefined
			? {
					id: "1:1",
					name: "Rect",
					type: "RECTANGLE",
					removed: false,
					parent: { type: "PAGE", parent: { type: "DOCUMENT", parent: null } },
					boundVariables: opts.boundVariables ?? {
						strokeTopWeight: { type: "VARIABLE_ALIAS", id: "VariableID:9:1" },
					},
					get fills() {
						return fills;
					},
					set fills(v: unknown) {
						fills = assign("fills", v);
					},
					get strokes() {
						return strokes;
					},
					set strokes(v: unknown) {
						strokes = assign("strokes", v);
					},
					set strokeWeight(v: unknown) {
						log.push({ op: "set strokeWeight", value: v });
					},
					setBoundVariable(field: string, value: unknown) {
						log.push({ op: `setBoundVariable ${field}`, value });
					},
				}
			: (opts.node as Record<string, any>);
	const figma = {
		mixed: MIXED,
		getNodeByIdAsync: async (id: string) => (node && id === node.id ? node : null),
		variables: {
			getVariableByIdAsync: async (id: string) => VARIABLES[id] ?? null,
			setBoundVariableForPaint: (p: Record<string, unknown>, field: string, v: { id: string }) => {
				boundForPaint.push(p);
				return { ...p, boundVariables: { [field]: { type: "VARIABLE_ALIAS", id: v.id } } };
			},
		},
	};
	return { log, node, figma, boundForPaint };
}

async function run(
	args: { nodeId: string; target: "fills" | "strokes"; paints: PaintInput[]; strokeWeight?: number },
	opts: FakeOptions = {},
) {
	const fake = makeFake(opts);
	const script = buildSetPaintsScript(args);
	const fn = new Function("figma", `return (async () => {\n${script}\n})();`);
	try {
		const result = await fn(fake.figma);
		return { ...fake, script, result, error: undefined as string | undefined };
	} catch (e) {
		return { ...fake, script, result: undefined, error: e instanceof Error ? e.message : String(e) };
	}
}

describe("buildSetPaintsScript", () => {
	it("fills: clears, then assigns the paint setBoundVariableForPaint returned", async () => {
		const { log, node, result, error } = await run({
			nodeId: "1:1",
			target: "fills",
			paints: [{ type: "SOLID", variableId: "VariableID:2:2" }],
		});
		expect(error).toBeUndefined();
		expect(log.map((e) => e.op)).toEqual(["set fills", "set fills"]);
		expect(log[0].value).toEqual([]);
		expect(node!.fills[0].boundVariables.color.id).toBe("VariableID:2:2");
		expect(result).toEqual({ success: true, node: { id: "1:1", name: "Rect" } });
	});

	it("fills: never touches the strokes or their weight bindings", async () => {
		const { log } = await run({ nodeId: "1:1", target: "fills", paints: [{ type: "SOLID", color: "#FF0000" }] });
		expect(log.map((e) => e.op)).toEqual(["set fills", "set fills"]);
	});

	it("strokes: saves the weight bindings, clears, assigns, binds them again as objects, then applies strokeWeight", async () => {
		const { log, error } = await run({
			nodeId: "1:1",
			target: "strokes",
			paints: [{ type: "SOLID", color: "#FF0000" }],
			strokeWeight: 3,
		});
		expect(error).toBeUndefined();
		expect(log.map((e) => e.op)).toEqual([
			"set strokes",
			"set strokes",
			"setBoundVariable strokeTopWeight",
			"set strokeWeight",
		]);
		expect(log[0].value).toEqual([]);
		expect(log[2].value).toEqual(expect.objectContaining({ id: "VariableID:9:1", resolvedType: "FLOAT" })); // an object, never an id string
		expect(log[3].value).toBe(3);
	});

	it("strokes: binds strokeWeight and every bound side again, and leaves strokeWeight alone when it isn't given", async () => {
		const { log } = await run(
			{ nodeId: "1:1", target: "strokes", paints: [{ type: "SOLID", variableId: "VariableID:2:2" }] },
			{
				// strokeWeight is last here, so the order below comes from the script, not from this object.
				boundVariables: {
					strokeTopWeight: { type: "VARIABLE_ALIAS", id: "VariableID:9:1" },
					strokeRightWeight: [{ type: "VARIABLE_ALIAS", id: "VariableID:9:1" }],
					strokeBottomWeight: { type: "VARIABLE_ALIAS", id: "VariableID:9:1" },
					strokeLeftWeight: { type: "VARIABLE_ALIAS", id: "VariableID:9:1" },
					strokeWeight: { type: "VARIABLE_ALIAS", id: "VariableID:9:2" },
				},
			},
		);
		const binds = log.filter((e) => e.op.startsWith("setBoundVariable"));
		// strokeWeight is bound first, so a per-side binding is bound last and isn't overwritten by it.
		expect(binds.map((e) => e.op)).toEqual([
			"setBoundVariable strokeWeight",
			"setBoundVariable strokeTopWeight",
			"setBoundVariable strokeRightWeight",
			"setBoundVariable strokeBottomWeight",
			"setBoundVariable strokeLeftWeight",
		]);
		for (const b of binds) expect(typeof b.value).toBe("object");
		expect(log.map((e) => e.op)).not.toContain("set strokeWeight");
		// The weights are bound again only after the new strokes are in.
		expect(log.slice(0, 2).map((e) => e.op)).toEqual(["set strokes", "set strokes"]);
	});

	it("opacity: an eight-digit hex wins, else the opacity input, else 1", async () => {
		const { node } = await run({
			nodeId: "1:1",
			target: "fills",
			paints: [
				{ type: "SOLID", color: "#FF000080", opacity: 0.2 },
				{ type: "SOLID", color: "#FF0000", opacity: 0.2 },
				{ type: "SOLID", color: "#FF0000" },
				{ type: "SOLID", color: "#FF0000FF", opacity: 0.2 },
				{ type: "SOLID", color: "#F008", opacity: 0.2 },
			],
		});
		expect(node!.fills.map((p: any) => p.opacity)).toEqual([128 / 255, 0.2, 1, 1, 136 / 255]); // 0.6.8 ignored 0.2
		expect(node!.fills[0].color).toEqual({ r: 1, g: 0, b: 0 });
	});

	it("opacity: with a variableId, the opacity input isn't sent (Figma draws the variable's own alpha)", async () => {
		const { boundForPaint } = await run({
			nodeId: "1:1",
			target: "fills",
			paints: [{ type: "SOLID", variableId: "VariableID:2:2", opacity: 0.4 }],
		});
		expect(boundForPaint).toEqual([expect.objectContaining({ type: "SOLID", opacity: 1 })]);
	});

	it("ignores color and opacity when variableId is set: neither the alpha, the opacity nor a bad hex counts", async () => {
		const { boundForPaint, error } = await run({
			nodeId: "1:1",
			target: "fills",
			paints: [
				{ type: "SOLID", variableId: "VariableID:2:2", color: "#00FF0080", opacity: 0.4 },
				{ type: "SOLID", variableId: "VariableID:2:2", color: "not a colour" },
			],
		});
		expect(error).toBeUndefined();
		expect((boundForPaint as any[]).map((p) => p.opacity)).toEqual([1, 1]);
	});

	it("refuses a bad hex before changing anything", async () => {
		const { log, error } = await run({ nodeId: "1:1", target: "fills", paints: [{ type: "SOLID", color: "#GG0000" }] });
		expect(error).toMatch(/Invalid hex color/);
		expect(log).toEqual([]);
	});

	it("leaves the paints alone when the variable is missing", async () => {
		const { log, error } = await run({
			nodeId: "1:1",
			target: "fills",
			paints: [{ type: "SOLID", variableId: "VariableID:404" }],
		});
		expect(error).toBe(
			'Fill variable not found: "VariableID:404". Pass a local variable id from figma_get_variables (e.g. "VariableID:1:23"). Library variables must be imported first via figma_import_library_variable.',
		);
		expect(log).toEqual([]);
	});

	it("names a missing stroke variable as a stroke variable", async () => {
		const { log, error } = await run({
			nodeId: "1:1",
			target: "strokes",
			paints: [{ type: "SOLID", variableId: "VariableID:404" }],
		});
		expect(error).toMatch(/^Stroke variable not found: "VariableID:404"\./);
		expect(log).toEqual([]);
	});

	it("puts the old paints back when assigning throws", async () => {
		const { log, node, error } = await run(
			{ nodeId: "1:1", target: "fills", paints: [{ type: "SOLID", color: "#FF0000" }] },
			{ throwOnSet: (prop, n) => (prop === "fills" && n === 2 ? "in set_fills: boom" : null) },
		);
		expect(error).toBe("in set_fills: boom");
		expect(log.map((e) => e.op)).toEqual(["set fills", "set fills", "set fills"]);
		expect(log[log.length - 1].value).toEqual(ORIGINAL_FILLS);
		expect(node!.fills).toEqual(ORIGINAL_FILLS);
	});

	it("strokes: puts the old strokes back, then binds the saved weights again", async () => {
		const { log, error } = await run(
			{ nodeId: "1:1", target: "strokes", paints: [{ type: "SOLID", color: "#FF0000" }], strokeWeight: 3 },
			{ throwOnSet: (prop, n) => (prop === "strokes" && n === 2 ? "in set_strokes: boom" : null) },
		);
		expect(error).toBe("in set_strokes: boom");
		expect(log.map((e) => e.op)).toEqual([
			"set strokes",
			"set strokes",
			"set strokes",
			"setBoundVariable strokeTopWeight",
		]);
		expect(log[2].value).toEqual(ORIGINAL_STROKES);
		expect(log[3].value).toEqual(expect.objectContaining({ id: "VariableID:9:1" }));
	});

	it("rethrows the original error when the restore fails too", async () => {
		const { error } = await run(
			{ nodeId: "1:1", target: "fills", paints: [{ type: "SOLID", color: "#FF0000" }] },
			{ throwOnSet: (_prop, n) => (n === 2 ? "in set_fills: boom" : n === 3 ? "restore failed" : null) },
		);
		expect(error).toBe("in set_fills: boom");
	});

	it("does not restore a mixed fill", async () => {
		const { log, error } = await run(
			{ nodeId: "1:1", target: "fills", paints: [{ type: "SOLID", color: "#FF0000" }] },
			{ fills: MIXED, throwOnSet: () => "in set_fills: boom" },
		);
		expect(error).toBe("in set_fills: boom");
		expect(log.map((e) => e.value)).not.toContain(MIXED);
		expect(log).toEqual([{ op: "set fills", value: [] }]);
	});

	const offPage = (extra: Record<string, unknown>) => ({
		id: "1:1",
		name: "Rect",
		type: "RECTANGLE",
		removed: false,
		parent: null,
		fills: [],
		strokes: [],
		...extra,
	});

	// Figma throws when a removed node's parent is read, so the script must check `removed` first.
	const removedNode = {
		id: "1:1",
		name: "Rect",
		type: "RECTANGLE",
		removed: true,
		fills: [],
		strokes: [],
		get parent(): never {
			throw new Error("The node with id 1:1 does not exist");
		},
	};

	it.each([
		["a missing node", null, /Node not found: 1:1/],
		["a node without strokes", { id: "1:1", name: "G", type: "GROUP", removed: false, parent: { type: "DOCUMENT", parent: null } }, /Node type GROUP does not support strokes/],
		["a node that isn't on a page", offPage({}), /isn't on a page/],
		["a removed node", removedNode, /was deleted/],
	])("refuses %s", async (_label, node, message) => {
		const { error } = await run(
			{ nodeId: "1:1", target: "strokes", paints: [{ type: "SOLID", color: "#FF0000" }] },
			{ node: node as Record<string, unknown> | null },
		);
		expect(error).toMatch(message);
	});

	it("interpolates the property name, so the script reads node.fills = [] or node.strokes = []", () => {
		const fillsScript = buildSetPaintsScript({ nodeId: "1:1", target: "fills", paints: [] });
		const strokesScript = buildSetPaintsScript({ nodeId: "1:1", target: "strokes", paints: [] });
		expect(fillsScript).toContain("node.fills = [];");
		expect(fillsScript).not.toContain("node.strokes");
		expect(strokesScript).toContain("node.strokes = [];");
	});

	it("keeps Figma's import scanner quiet, whatever the inputs hold", () => {
		const script = buildSetPaintsScript({
			nodeId: "import(1:1)",
			target: "strokes",
			paints: [{ type: "SOLID", variableId: "import //x" }],
			strokeWeight: 2,
		});
		expect(script).not.toMatch(/^(.*)\bimport\s*(\(|\/\/|\/\*|<!--|-->)/m);
	});

	it("uses only the async lookups", () => {
		const script = buildSetPaintsScript({ nodeId: "1:1", target: "strokes", paints: [{ type: "SOLID", variableId: "VariableID:2:2" }] });
		expect(script).toContain("figma.getNodeByIdAsync(");
		expect(script).toContain("figma.variables.getVariableByIdAsync(");
		expect(script).not.toMatch(/\bgetNodeById\s*\(|\bgetVariableById\s*\(/);
	});
});
