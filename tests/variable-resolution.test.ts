import {
	buildResolveContext,
	composedAlpha,
	formatColorHex,
	isComposedColor,
	parseResolveModes,
	resolveVariablesForResponse,
	resolveVariableValue,
} from "../src/core/variable-resolution";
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
	expect(aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-a", source: "default" } });
});
it("a pin picks the other collection's mode", () => {
	const aliasModes = {};
	const r = resolveVariableValue(v("t/cross"), "m:l", ctx({ "C:brand": "m:b" }), aliasModes);
	expect(r.value).toBe("#0000FF"); // 0.6.8 gave #FF0000
	expect(r.defaulted).toBeUndefined();
	expect(aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-b", source: "resolveModes" } });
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
	expect(out.aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-a", source: "default" } });
	const full = resolveVariablesForResponse([v("t/chain")], ctx(), { includeChain: true });
	expect(full.variables[0].resolvedValuesByMode.dark.aliasChain).toEqual([
		{ variable: "t/same", collection: "zz-probe-themes", mode: "dark" },
		{ variable: "t/base", collection: "zz-probe-themes", mode: "dark" },
	]);
	expect(resolveVariablesForResponse([v("t/same")], ctx(), { includeChain: false }).aliasModes).toBeUndefined();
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
