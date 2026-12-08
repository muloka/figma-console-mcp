/**
 * The "Live evidence" fixture from the 0.6.9 design, written as variables-cache
 * data. Collection IDs are C:prim, C:brand and C:theme; a variable's ID is "V:"
 * plus its name with "/" turned into "-".
 */
import type { ResolvableCollection, ResolvableVariable } from "../../src/core/variable-resolution";

const alias = (name: string) => ({ type: "VARIABLE_ALIAS", id: idOf(name) });
const idOf = (name: string) => `V:${name.replace(/\//g, "-")}`;
const rgb = (r: number, g: number, b: number, a?: number) => (a === undefined ? { r, g, b } : { r, g, b, a });

const WHITE = rgb(1, 1, 1, 1);
const BLACK = rgb(0, 0, 0, 1);

const make = (
	name: string,
	collectionId: string,
	resolvedType: string,
	valuesByMode: Record<string, unknown>,
): ResolvableVariable => ({ id: idOf(name), name, resolvedType, variableCollectionId: collectionId, valuesByMode });

export const fixtureCollections: ResolvableCollection[] = [
	{
		id: "C:prim",
		name: "zz-probe-primitives",
		defaultModeId: "m:p",
		modes: [{ modeId: "m:p", name: "Mode 1" }],
	},
	{
		id: "C:brand",
		name: "zz-probe-brands",
		defaultModeId: "m:a",
		modes: [
			{ modeId: "m:a", name: "brand-a" },
			{ modeId: "m:b", name: "brand-b" },
		],
	},
	{
		id: "C:theme",
		name: "zz-probe-themes",
		defaultModeId: "m:l",
		modes: [
			{ modeId: "m:l", name: "light" },
			{ modeId: "m:d", name: "dark" },
		],
	},
];

/** A theme variable with the same value in light and dark. */
const theme = (name: string, value: unknown) => make(name, "C:theme", "COLOR", { "m:l": value, "m:d": value });

export const fixtureVariables: ResolvableVariable[] = [
	make("p/red", "C:prim", "COLOR", { "m:p": rgb(1, 0, 0, 1) }),
	make("p/blue", "C:prim", "COLOR", { "m:p": rgb(0, 0, 1, 1) }),
	make("p/pct", "C:prim", "FLOAT", { "m:p": 40 }),
	make("b/accent", "C:brand", "COLOR", { "m:a": alias("p/red"), "m:b": alias("p/blue") }),
	make("b/semi", "C:brand", "COLOR", { "m:a": rgb(0, 0, 0, 0.5), "m:b": rgb(0, 0, 0, 0.5) }),
	make("t/base", "C:theme", "COLOR", { "m:l": WHITE, "m:d": BLACK }),
	theme("t/same", alias("t/base")),
	theme("t/chain", alias("t/same")),
	theme("t/cross", alias("b/accent")),
	theme("t/composed-alias", { color: alias("p/blue"), opacity: 50 }),
	theme("t/composed-pct", { color: rgb(1, 0, 0), opacity: alias("p/pct") }),
	theme("t/composed-semi", { color: alias("b/semi"), opacity: 80 }),
	theme("t/composed-mode", { color: alias("t/base"), opacity: 50 }),
	theme("t/composed-cross", { color: alias("b/accent"), opacity: 50 }),
];

/** The fixture plus the edge cases: cycles, long and broken chains, and odd composed values. */
export function extraVariables(): ResolvableVariable[] {
	const extras: ResolvableVariable[] = [
		theme("x/cycle-a", alias("x/cycle-b")),
		theme("x/cycle-b", alias("x/cycle-a")),
		...Array.from({ length: 12 }, (_, i) =>
			theme(`x/long-${i}`, i === 11 ? rgb(1, 1, 1, 1) : alias(`x/long-${i + 1}`)),
		),
		theme("x/missing", { type: "VARIABLE_ALIAS", id: "V:nope" }),
		theme("x/no-mode", alias("x/sparse")),
		make("x/sparse", "C:brand", "COLOR", { "m:b": rgb(0, 1, 0, 1) }),
		theme("x/bad-opacity", { color: alias("p/red"), opacity: alias("t/base") }),
		theme("x/nested", { color: alias("t/composed-alias"), opacity: 80 }),
		theme("x/over", { color: alias("p/blue"), opacity: 150 }),
	];
	return [...fixtureVariables, ...extras];
}
