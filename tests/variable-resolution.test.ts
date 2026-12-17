import {
	buildResolveContext,
	composedAlpha,
	defaultModeIdOf,
	formatColorHex,
	isComposedColor,
	parseResolveModes,
	resolveVariablesForResponse,
	resolveVariableValue,
} from "../src/core/variable-resolution";
import type { ResolvableCollection, ResolvableVariable } from "../src/core/variable-resolution";
import { extraVariables, fixtureCollections, fixtureVariables } from "./fixtures/variable-resolution-fixture";

const ctx = (pins?: Record<string, string>) =>
	buildResolveContext(fixtureVariables, fixtureCollections, pins ? new Map(Object.entries(pins)) : undefined);
const v = (name: string) => fixtureVariables.find((x) => x.name === name)!;

it("same-collection aliases follow the row's mode", () => {
	expect(resolveVariableValue(v("t/same"), "m:l", ctx()).value).toBe("#FFFFFF");
	expect(resolveVariableValue(v("t/same"), "m:d", ctx()).value).toBe("#000000"); // 0.6.8 gave #FFFFFF
	expect(resolveVariableValue(v("t/chain"), "m:d", ctx()).value).toBe("#000000");
	expect(resolveVariableValue(v("t/chain"), "m:d", ctx()).aliasChain.map((h) => h.variable)).toEqual(["t/same", "t/base"]);
});
it("a cross-collection alias without a pin reads the default and says so", () => {
	const aliasModes = {};
	const r = resolveVariableValue(v("t/cross"), "m:d", ctx(), aliasModes);
	expect(r.value).toBe("#FF0000");
	expect(r.defaulted).toBe(true);
	expect(aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-a", source: "default", collectionId: "C:brand" } });
});
it("a pin picks the other collection's mode", () => {
	const aliasModes = {};
	const r = resolveVariableValue(v("t/cross"), "m:l", ctx({ "C:brand": "m:b" }), aliasModes);
	expect(r.value).toBe("#0000FF"); // 0.6.8 gave #FF0000
	expect(r.defaulted).toBeUndefined();
	expect(aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-b", source: "resolveModes", collectionId: "C:brand" } });
});
it("a pin on the row's own collection changes nothing", () => {
	expect(resolveVariableValue(v("t/same"), "m:l", ctx({ "C:theme": "m:d" })).value).toBe("#FFFFFF");
	expect(resolveVariableValue(v("b/accent"), "m:a", ctx({ "C:brand": "m:b" })).value).toBe("#FF0000");
});
it("a single-mode collection is never defaulted", () => {
	const r = resolveVariableValue(v("b/accent"), "m:b", ctx());
	expect(r.value).toBe("#0000FF");
	expect(r.defaulted).toBeUndefined();
});
it("a colour result carries full-precision rgba and the first hop's name", () => {
	const r = resolveVariableValue(v("t/same"), "m:d", ctx());
	expect(r.rgba).toEqual({ r: 0, g: 0, b: 0, a: 1 });
	expect(r.aliasTo).toBe("t/base");
});
it("a literal value has no alias chain", () => {
	const r = resolveVariableValue(v("p/pct"), "m:p", ctx());
	expect(r.value).toBe(40);
	expect(r.aliasChain).toEqual([]);
	expect(r.aliasTo).toBeUndefined();
});
it.each([
	["x/cycle-a", /cycle/i],
	["x/long-0", /longer than 10/i],
	["x/missing", /isn't in this file/i],
	["x/no-mode", /no value for mode/i],
])("%s resolves to null with a reason", (name, re) => {
	const all = extraVariables();
	const c = buildResolveContext(all, fixtureCollections);
	const r = resolveVariableValue(all.find((x) => x.name === name)!, "m:l", c);
	expect(r.value).toBeNull();
	expect(r.reason).toMatch(re);
});
it("a chain of exactly 10 hops still resolves", () => {
	const all = extraVariables();
	const c = buildResolveContext(all, fixtureCollections);
	expect(resolveVariableValue(all.find((x) => x.name === "x/long-1")!, "m:l", c).value).toBe("#FFFFFF");
});
it.each([
	["t/composed-alias", "m:l", undefined, "#0000FF80"],
	["t/composed-pct", "m:l", undefined, "#FF000066"],
	["t/composed-semi", "m:l", undefined, "#00000080"], // 80% ignored: the colour part is translucent
	["t/composed-mode", "m:l", undefined, "#FFFFFF80"],
	["t/composed-mode", "m:d", undefined, "#00000080"],
	["t/composed-cross", "m:l", undefined, "#FF000080"],
	["t/composed-cross", "m:l", { "C:brand": "m:b" }, "#0000FF80"],
])("%s in %s with pins %j is %s", (name, mode, pins, hex) => {
	expect(resolveVariableValue(v(name), mode, ctx(pins)).value).toBe(hex); // 0.6.8 gave null
});
it("composed parts report defaulted and their hops", () => {
	const r = resolveVariableValue(v("t/composed-cross"), "m:l", ctx());
	expect(r.defaulted).toBe(true);
	expect(r.aliasTo).toBe("b/accent");
	expect(r.rgba).toEqual({ r: 1, g: 0, b: 0, a: 0.5 });
});
it("untested Figma cases: nested composed, out-of-range opacity, non-number opacity", () => {
	const all = extraVariables();
	const c = buildResolveContext(all, fixtureCollections);
	const x = (n: string) => all.find((y) => y.name === n)!;
	expect(resolveVariableValue(x("x/nested"), "m:l", c).value).toBe("#0000FF80"); // inner alpha 0.5 < 1, so 80% is ignored
	expect(resolveVariableValue(x("x/over"), "m:l", c).value).toBe("#0000FF"); // clamped to alpha 1
	const bad = resolveVariableValue(x("x/bad-opacity"), "m:l", c);
	expect(bad.value).toBeNull();
	expect(bad.reason).toMatch(/opacity/i);
});
describe("a chain that leaves the row's collection and comes back", () => {
	const alias = (id: string) => ({ type: "VARIABLE_ALIAS", id });
	const make = (name: string, collectionId: string, resolvedType: string, valuesByMode: Record<string, unknown>): ResolvableVariable => ({
		id: `V:${name}`,
		name,
		resolvedType,
		variableCollectionId: collectionId,
		valuesByMode,
	});
	// t/leave (theme) -> b/back (brand, read in its default brand-a) -> t/base (theme again).
	const all = [
		...fixtureVariables,
		make("b/back", "C:brand", "COLOR", { "m:a": alias("V:t-base"), "m:b": alias("V:t-base") }),
		make("t/leave", "C:theme", "COLOR", { "m:l": alias("V:b/back"), "m:d": alias("V:b/back") }),
	];
	const row = all.find((x) => x.name === "t/leave")!;

	it("reads the row's mode again after the detour", () => {
		const c = buildResolveContext(all, fixtureCollections);
		expect(resolveVariableValue(row, "m:l", c).value).toBe("#FFFFFF");
		expect(resolveVariableValue(row, "m:d", c).value).toBe("#000000");
	});
	it("lists each hop in the mode it was read in, and defaults only the foreign read", () => {
		const aliasModes = {};
		const r = resolveVariableValue(row, "m:d", buildResolveContext(all, fixtureCollections), aliasModes);
		expect(r.aliasChain).toEqual([
			{ variable: "b/back", collection: "zz-probe-brands", mode: "brand-a" },
			{ variable: "t/base", collection: "zz-probe-themes", mode: "dark" },
		]);
		expect(r.defaulted).toBe(true);
		expect(aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-a", source: "default", collectionId: "C:brand" } }); // the theme hop isn't reported
	});
	it("a pin on the foreign collection changes the detour but not the return", () => {
		const r = resolveVariableValue(row, "m:d", buildResolveContext(all, fixtureCollections, new Map([["C:brand", "m:b"]])));
		expect(r.aliasChain.map((h) => h.mode)).toEqual(["brand-b", "dark"]);
		expect(r.value).toBe("#000000");
		expect(r.defaulted).toBeUndefined();
	});
});
describe("defaultModeIdOf", () => {
	const variable = { id: "V:x", name: "x", resolvedType: "FLOAT", variableCollectionId: "C:x", valuesByMode: { "m:v1": 1, "m:v2": 2 } };
	const collection = (extra: Partial<ResolvableCollection>): ResolvableCollection => ({ id: "C:x", name: "x", ...extra });
	it("takes defaultModeId first, even when it isn't the first mode", () => {
		expect(defaultModeIdOf(collection({ defaultModeId: "m:b", modes: [{ modeId: "m:a" }, { modeId: "m:b" }] }), variable)).toBe("m:b");
	});
	it("then the first mode, by modeId or by id", () => {
		expect(defaultModeIdOf(collection({ modes: [{ modeId: "m:a" }, { modeId: "m:b" }] }), variable)).toBe("m:a");
		expect(defaultModeIdOf(collection({ modes: [{ id: "m:c" }, { id: "m:d" }] }), variable)).toBe("m:c");
	});
	it("then the variable's first valuesByMode key, when the collection has no usable mode", () => {
		expect(defaultModeIdOf(collection({ modes: [] }), variable)).toBe("m:v1");
		expect(defaultModeIdOf(collection({ modes: [{ name: "no id" }] }), variable)).toBe("m:v1");
		expect(defaultModeIdOf(undefined, variable)).toBe("m:v1");
	});
	it("is null when nothing names a mode", () => {
		expect(defaultModeIdOf(collection({}))).toBeNull();
		expect(defaultModeIdOf(undefined, { ...variable, valuesByMode: {} })).toBeNull();
		expect(defaultModeIdOf(undefined, { ...variable, valuesByMode: undefined })).toBeNull();
	});
});
describe("a composed colour whose opacity aliases into a multi-mode collection", () => {
	// b/op holds 40 in brand-a and 80 in brand-b.
	const all: ResolvableVariable[] = [
		...extraVariables(),
		{ id: "V:b-op", name: "b/op", resolvedType: "FLOAT", variableCollectionId: "C:brand", valuesByMode: { "m:a": 40, "m:b": 80 } },
		{
			id: "V:x-op",
			name: "x/op",
			resolvedType: "COLOR",
			variableCollectionId: "C:theme",
			valuesByMode: { "m:l": { color: { r: 1, g: 0, b: 0 }, opacity: { type: "VARIABLE_ALIAS", id: "V:b-op" } } },
		},
	];
	const row = all.find((x) => x.name === "x/op")!;
	it("reads the default mode and says so", () => {
		const aliasModes = {};
		const r = resolveVariableValue(row, "m:l", buildResolveContext(all, fixtureCollections), aliasModes);
		expect(r.value).toBe("#FF000066");
		expect(r.rgba).toEqual({ r: 1, g: 0, b: 0, a: 0.4 });
		expect(r.defaulted).toBe(true);
		expect(r.aliasTo).toBe("b/op");
		expect(aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-a", source: "default", collectionId: "C:brand" } });
	});
	it("reads the pinned mode and reports resolveModes", () => {
		const aliasModes = {};
		const r = resolveVariableValue(row, "m:l", buildResolveContext(all, fixtureCollections, new Map([["C:brand", "m:b"]])), aliasModes);
		expect(r.value).toBe("#FF0000CC");
		expect(r.rgba).toEqual({ r: 1, g: 0, b: 0, a: 0.8 });
		expect(r.defaulted).toBeUndefined();
		expect(aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-b", source: "resolveModes", collectionId: "C:brand" } });
	});
});
it("a negative opacity on a composed colour gives alpha 0, not a negative or an opaque one", () => {
	const neg: ResolvableVariable = {
		id: "V:x-neg",
		name: "x/neg",
		resolvedType: "COLOR",
		variableCollectionId: "C:theme",
		valuesByMode: { "m:l": { color: { r: 0, g: 0, b: 1 }, opacity: -20 } },
	};
	const r = resolveVariableValue(neg, "m:l", buildResolveContext([...fixtureVariables, neg], fixtureCollections));
	expect(r.rgba).toEqual({ r: 0, g: 0, b: 1, a: 0 });
	expect(r.value).toBe("#0000FF00");
});
describe("composed colours with both parts aliased", () => {
	const alias = (id: string) => ({ type: "VARIABLE_ALIAS", id });
	const composed = (name: string, value: unknown) => ({
		id: `V:${name}`,
		name,
		resolvedType: "COLOR",
		variableCollectionId: "C:theme",
		valuesByMode: { "m:l": value },
	});
	const resolve = (extra: ReturnType<typeof composed>[], name: string) => {
		const all = [...extraVariables(), ...extra];
		return resolveVariableValue(all.find((y) => y.name === name)!, "m:l", buildResolveContext(all, fixtureCollections));
	};
	it("lists the colour part's hops, then the opacity part's", () => {
		const r = resolve([composed("x-both", { color: alias("V:p-red"), opacity: alias("V:p-pct") })], "x-both");
		expect(r.value).toBe("#FF000066");
		expect(r.aliasChain.map((h) => h.variable)).toEqual(["p/red", "p/pct"]);
		expect(r.aliasTo).toBe("p/red");
	});
	it("a variable used as the opacity of two nested composed colours isn't a cycle", () => {
		const r = resolve(
			[
				composed("x-inner", { color: alias("V:p-red"), opacity: alias("V:p-pct") }),
				composed("x-outer", { color: alias("V:x-inner"), opacity: alias("V:p-pct") }),
			],
			"x-outer",
		);
		expect(r.value).toBe("#FF000066");
	});
	it("a composed colour whose colour part aliases itself is a cycle", () => {
		const r = resolve([composed("x-self", { color: alias("V:x-self"), opacity: 50 })], "x-self");
		expect(r.value).toBeNull();
		expect(r.reason).toMatch(/cycle/i);
	});
});
it("formats colours as six-digit hex when opaque and eight when translucent", () => {
	expect(formatColorHex({ r: 1, g: 0, b: 0 })).toBe("#FF0000");
	expect(formatColorHex({ r: 0, g: 0, b: 0, a: 0.5 })).toBe("#00000080");
});
it("isComposedColor tells a composed value from a colour", () => {
	expect(isComposedColor({ color: { r: 1, g: 0, b: 0 }, opacity: 50 })).toBe(true);
	expect(isComposedColor({ r: 1, g: 0, b: 0, a: 1 })).toBe(false);
	expect(isComposedColor({ r: 1, g: 0, b: 0, color: { r: 1, g: 0, b: 0 }, opacity: 50 })).toBe(false); // has r: a colour
	expect(isComposedColor(null)).toBe(false);
});
it("composedAlpha keeps a translucent colour's alpha and clamps the opacity", () => {
	expect(composedAlpha(1, 40)).toBeCloseTo(0.4);
	expect(composedAlpha(0.5, 30)).toBe(0.5);
	expect(composedAlpha(1, 150)).toBe(1);
	expect(composedAlpha(1, -5)).toBe(0);
});
describe("parseResolveModes", () => {
	it("matches names and IDs, exact then case-insensitive", () => {
		const r = parseResolveModes({ "ZZ-PROBE-BRANDS": "Brand-B", "C:theme": "m:d" }, fixtureCollections);
		expect("pins" in r && [...r.pins]).toEqual([["C:brand", "m:b"], ["C:theme", "m:d"]]);
	});
	it("an exact-case match wins over a case-insensitive one", () => {
		const collection = (id: string, name: string, modes: string[]): ResolvableCollection => ({
			id,
			name,
			modes: modes.map((m) => ({ modeId: `${id}:${m}`, name: m })),
		});
		// "Brand" and "brand" are different collections; "Dark" and "dark" are different modes.
		const cs = [collection("C:1", "Brand", ["Dark", "dark"]), collection("C:2", "brand", ["Dark", "dark"])];
		const pins = (input: Record<string, string>) => {
			const r = parseResolveModes(input, cs);
			return "pins" in r ? [...r.pins] : r.error;
		};
		expect(pins({ brand: "dark" })).toEqual([["C:2", "C:2:dark"]]);
		expect(pins({ Brand: "Dark" })).toEqual([["C:1", "C:1:Dark"]]);
		// No exact match: both collections fit case-insensitively, so it's ambiguous.
		expect(pins({ BRAND: "dark" })).toMatch(/matches more than one collection \(C:1, C:2\)/);
		// No exact mode name: the first case-insensitive match.
		expect(pins({ brand: "DARK" })).toEqual([["C:2", "C:2:Dark"]]);
	});
	it("no input means no pins", () => {
		const r = parseResolveModes(undefined, fixtureCollections);
		expect("pins" in r && r.pins.size).toBe(0);
	});
	it("refuses an unknown collection or mode and lists the multi-mode collections", () => {
		for (const input of [{ nope: "x" }, { "zz-probe-brands": "brand-z" }] as Record<string, string>[]) {
			const r = parseResolveModes(input, fixtureCollections);
			expect("error" in r && r.error).toMatch(/zz-probe-brands \(brand-a, brand-b\)/);
			expect("error" in r && r.error).toMatch(/zz-probe-themes \(light, dark\)/);
		}
	});
	it("refuses a name two collections share, naming both IDs", () => {
		const twin = { ...fixtureCollections.find((c) => c.id === "C:brand")!, id: "C:brand-pub" };
		const r = parseResolveModes({ "zz-probe-brands": "brand-b" }, [...fixtureCollections, twin]);
		expect("error" in r && r.error).toMatch(/C:brand\b/);
		expect("error" in r && r.error).toMatch(/C:brand-pub/);
		expect("pins" in parseResolveModes({ "C:brand-pub": "brand-b" }, [...fixtureCollections, twin])).toBe(true); // an ID still works
	});
});
it("resolveVariablesForResponse decorates rows and reports aliasModes once", () => {
	const out = resolveVariablesForResponse([v("t/cross"), v("t/same")], ctx(), { includeChain: false });
	expect(out.variables[0].resolvedValuesByMode).toEqual({
		light: { value: "#FF0000", aliasTo: "b/accent", defaulted: true },
		dark: { value: "#FF0000", aliasTo: "b/accent", defaulted: true },
	});
	expect(out.aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-a", source: "default", collectionId: "C:brand" } });
	const full = resolveVariablesForResponse([v("t/chain")], ctx(), { includeChain: true });
	expect(full.variables[0].resolvedValuesByMode.dark.aliasChain).toEqual([
		{ variable: "t/same", collection: "zz-probe-themes", mode: "dark" },
		{ variable: "t/base", collection: "zz-probe-themes", mode: "dark" },
	]);
	expect(resolveVariablesForResponse([v("t/same")], ctx(), { includeChain: false }).aliasModes).toBeUndefined();
});
describe("aliasModes' keys (#47)", () => {
	const alias = (id: string) => ({ type: "VARIABLE_ALIAS", id });
	const collection = (id: string, name: string, modes: string[], defaultMode: string): ResolvableCollection => ({
		id,
		name,
		defaultModeId: `m:${defaultMode}`,
		modes: modes.map((m) => ({ modeId: `m:${m}`, name: m })),
	});
	const make = (name: string, collectionId: string, valuesByMode: Record<string, unknown>): ResolvableVariable => ({
		id: `V:${name}`,
		name,
		resolvedType: "FLOAT",
		variableCollectionId: collectionId,
		valuesByMode,
	});

	it("aliasModes keys two collections with one name by ID, each with its own mode", () => {
		const collections = [
			collection("C:b1", "Brands", ["a1", "a2"], "a1"),
			collection("C:b2", "Brands", ["b1", "b2"], "b2"),
			collection("C:t", "Tokens", ["t"], "t"),
			collection("C:s", "Sizes", ["s1", "s2"], "s1"),
		];
		const variables = [
			make("brand-one", "C:b1", { "m:a1": 1, "m:a2": 2 }),
			make("brand-two", "C:b2", { "m:b1": 3, "m:b2": 4 }),
			make("size-gap", "C:s", { "m:s1": 8, "m:s2": 16 }),
			make("tokens-one", "C:t", { "m:t": alias("V:brand-one") }),
			make("tokens-two", "C:t", { "m:t": alias("V:brand-two") }),
			make("tokens-gap", "C:t", { "m:t": alias("V:size-gap") }),
		];
		const c = buildResolveContext(variables, collections);
		const row = (name: string) => variables.find((x) => x.name === name)!;

		const brands = resolveVariablesForResponse([row("tokens-one"), row("tokens-two")], c, { includeChain: false });
		expect(brands.aliasModes).toEqual({
			"C:b1": { mode: "a1", source: "default", collectionId: "C:b1" },
			"C:b2": { mode: "b2", source: "default", collectionId: "C:b2" },
		});
		// Each chain still reads its own collection's default.
		expect(brands.variables.map((x) => x.resolvedValuesByMode.t.value)).toEqual([1, 4]);

		// A third multi-mode collection whose name no other collection has keeps its name as the key.
		const all = resolveVariablesForResponse([row("tokens-one"), row("tokens-two"), row("tokens-gap")], c, { includeChain: false });
		expect(all.aliasModes).toEqual({
			"C:b1": { mode: "a1", source: "default", collectionId: "C:b1" },
			"C:b2": { mode: "b2", source: "default", collectionId: "C:b2" },
			Sizes: { mode: "s1", source: "default", collectionId: "C:s" },
		});
	});

	it("aliasModes keeps a collection named __proto__", () => {
		const collections = [collection("C:proto", "__proto__", ["p1", "p2"], "p2"), collection("C:t", "Tokens", ["t"], "t")];
		const variables = [make("proto-size", "C:proto", { "m:p1": 1, "m:p2": 2 }), make("tokens-size", "C:t", { "m:t": alias("V:proto-size") })];
		const out = resolveVariablesForResponse([variables[1]], buildResolveContext(variables, collections), { includeChain: false });
		expect(out.variables[0].resolvedValuesByMode.t.value).toBe(2);
		expect(Object.keys(out.aliasModes ?? {})).toEqual(["__proto__"]);
		expect(Object.getOwnPropertyDescriptor(out.aliasModes, "__proto__")?.value).toEqual({
			mode: "p2",
			source: "default",
			collectionId: "C:proto",
		});
	});
});
it("a row stripped by verbosity still resolves from the context's full variable", () => {
	const stripped = { id: "V:t-same", name: "t/same", collectionId: "C:theme" };
	const out = resolveVariablesForResponse([stripped], ctx(), { includeChain: false });
	expect(out.variables[0].resolvedValuesByMode.dark.value).toBe("#000000");
	expect(out.variables[0].resolvedValuesByMode.light.value).toBe("#FFFFFF");
});
it("a row's own valuesByMode (a mode filter) limits the modes resolved", () => {
	const row = { ...v("t/same"), valuesByMode: { "m:d": v("t/same").valuesByMode!["m:d"] } };
	const out = resolveVariablesForResponse([row], ctx(), { includeChain: false });
	expect(Object.keys(out.variables[0].resolvedValuesByMode)).toEqual(["dark"]);
});
it("a null result carries its reason into the response, and no aliasChain unless asked", () => {
	const all = extraVariables();
	const c = buildResolveContext(all, fixtureCollections);
	const row = all.find((x) => x.name === "x/missing")!;
	const out = resolveVariablesForResponse([row], c, { includeChain: false });
	const light = out.variables[0].resolvedValuesByMode.light;
	expect(light.value).toBeNull();
	expect(light.reason).toMatch(/isn't in this file/);
	expect("aliasChain" in light).toBe(false);
});
