/**
 * Design System Manifest Tests
 *
 * Unit tests for DesignSystemManifestCache, searchComponents, getCategories,
 * getTokenSummary, rgbToHex, figmaColorToHex, generateManifestSummary, createEmptyManifest.
 */

import {
	DesignSystemManifestCache,
	searchComponents,
	getCategories,
	getTokenSummary,
	rgbToHex,
	figmaColorToHex,
	generateManifestSummary,
	createEmptyManifest,
	addVariablesToManifest,
	loadManifestVariables,
	invalidateAfterVariableWrite,
} from "../src/core/design-system-manifest";
import type { DesignSystemManifest } from "../src/core/design-system-manifest";
import { VariablesCache, setCacheIfCurrent, cacheGeneration } from "../src/core/variables-cache";
import { fixtureVariables, fixtureCollections, extraVariables } from "./fixtures/variable-resolution-fixture";

// ============================================================================
// Helpers
// ============================================================================

function makeManifest(overrides: Partial<DesignSystemManifest> = {}): DesignSystemManifest {
	return {
		version: "1.0.0",
		generatedAt: Date.now(),
		fileKey: "test-file",
		fileName: "Test Design System",
		collections: [],
		tokens: {
			colors: {},
			spacing: {},
			typography: {},
			effects: {},
			other: {},
		},
		components: {},
		componentSets: {},
		patterns: {},
		rules: [],
		summary: {
			totalTokens: 0,
			totalComponents: 0,
			totalComponentSets: 0,
			colorPalette: [],
			spacingScale: [],
			typographyScale: [],
			componentCategories: [],
		},
		...overrides,
	};
}

// ============================================================================
// Tests
// ============================================================================

describe("Design System Manifest", () => {
	// ========================================================================
	// rgbToHex
	// ========================================================================

	describe("rgbToHex", () => {
		it("converts pure red", () => {
			expect(rgbToHex({ r: 1, g: 0, b: 0 })).toBe("#FF0000");
		});

		it("converts pure green", () => {
			expect(rgbToHex({ r: 0, g: 1, b: 0 })).toBe("#00FF00");
		});

		it("converts pure blue", () => {
			expect(rgbToHex({ r: 0, g: 0, b: 1 })).toBe("#0000FF");
		});

		it("converts black", () => {
			expect(rgbToHex({ r: 0, g: 0, b: 0 })).toBe("#000000");
		});

		it("converts white", () => {
			expect(rgbToHex({ r: 1, g: 1, b: 1 })).toBe("#FFFFFF");
		});

		it("handles fractional values", () => {
			// 0.5 * 255 = 127.5 → rounds to 128 = 0x80
			expect(rgbToHex({ r: 0.5, g: 0.5, b: 0.5 })).toBe("#808080");
		});
	});

	// ========================================================================
	// figmaColorToHex
	// ========================================================================

	describe("figmaColorToHex", () => {
		it("returns string values as-is", () => {
			expect(figmaColorToHex("#FF0000")).toBe("#FF0000");
		});

		it("converts RGB object to hex", () => {
			expect(figmaColorToHex({ r: 1, g: 0, b: 0 })).toBe("#FF0000");
		});

		it("returns #000000 for unknown values", () => {
			expect(figmaColorToHex(null)).toBe("#000000");
			expect(figmaColorToHex(undefined)).toBe("#000000");
			expect(figmaColorToHex(42)).toBe("#000000");
		});
	});

	// ========================================================================
	// createEmptyManifest
	// ========================================================================

	describe("createEmptyManifest", () => {
		it("creates a manifest with the given fileKey", () => {
			const manifest = createEmptyManifest("abc123");
			expect(manifest.fileKey).toBe("abc123");
			expect(manifest.version).toBe("1.0.0");
		});

		it("has empty token collections", () => {
			const manifest = createEmptyManifest("key");
			expect(Object.keys(manifest.tokens.colors)).toHaveLength(0);
			expect(Object.keys(manifest.tokens.spacing)).toHaveLength(0);
			expect(Object.keys(manifest.tokens.typography)).toHaveLength(0);
			expect(Object.keys(manifest.tokens.effects)).toHaveLength(0);
		});

		it("has zero summary counts", () => {
			const manifest = createEmptyManifest("key");
			expect(manifest.summary.totalTokens).toBe(0);
			expect(manifest.summary.totalComponents).toBe(0);
			expect(manifest.summary.totalComponentSets).toBe(0);
		});
	});

	// ========================================================================
	// searchComponents
	// ========================================================================

	describe("searchComponents", () => {
		const manifest = makeManifest({
			componentSets: {
				"Button/Primary": {
					key: "btn-key",
					nodeId: "1:1",
					name: "Button/Primary",
					description: "Main action button",
					variants: [],
					variantAxes: [],
				},
				"Input/Text": {
					key: "inp-key",
					nodeId: "2:1",
					name: "Input/Text",
					description: "Text input field",
					variants: [],
					variantAxes: [],
				},
			},
			components: {
				"Icon/Arrow": {
					key: "ico-key",
					nodeId: "3:1",
					name: "Icon/Arrow",
					description: "Arrow icon",
				},
			},
		});

		it("finds components by name query", () => {
			const { results, total } = searchComponents(manifest, "Button");
			expect(total).toBe(1);
			expect(results[0].name).toBe("Button/Primary");
		});

		it("finds components by description", () => {
			const { results } = searchComponents(manifest, "arrow");
			expect(results).toHaveLength(1);
			expect(results[0].name).toBe("Icon/Arrow");
		});

		it("returns all with empty query", () => {
			const { total } = searchComponents(manifest, "");
			expect(total).toBe(3); // 2 sets + 1 component
		});

		it("filters by category", () => {
			const { results } = searchComponents(manifest, "", { category: "Input" });
			expect(results).toHaveLength(1);
			expect(results[0].name).toBe("Input/Text");
		});

		it("supports pagination with limit and offset", () => {
			const { results, hasMore } = searchComponents(manifest, "", {
				limit: 2,
				offset: 0,
			});
			expect(results).toHaveLength(2);
			expect(hasMore).toBe(true);

			const page2 = searchComponents(manifest, "", { limit: 2, offset: 2 });
			expect(page2.results).toHaveLength(1);
			expect(page2.hasMore).toBe(false);
		});

		it("returns empty for no matches", () => {
			const { results, total } = searchComponents(manifest, "nonexistent");
			expect(results).toHaveLength(0);
			expect(total).toBe(0);
		});
	});

	// ========================================================================
	// getCategories
	// ========================================================================

	describe("getCategories", () => {
		it("extracts categories from component names", () => {
			const manifest = makeManifest({
				componentSets: {
					"Button/Primary": { key: "k", nodeId: "1", name: "Button/Primary", variants: [], variantAxes: [] },
					"Button/Secondary": { key: "k2", nodeId: "2", name: "Button/Secondary", variants: [], variantAxes: [] },
				},
				components: {
					"Icon/Arrow": { key: "k3", nodeId: "3", name: "Icon/Arrow" },
				},
			});

			const categories = getCategories(manifest);
			expect(categories).toHaveLength(2);

			const button = categories.find((c) => c.name === "Button");
			expect(button).toBeDefined();
			expect(button!.componentSetCount).toBe(2);

			const icon = categories.find((c) => c.name === "Icon");
			expect(icon).toBeDefined();
			expect(icon!.componentCount).toBe(1);
		});

		it("returns empty for empty manifest", () => {
			const manifest = makeManifest();
			expect(getCategories(manifest)).toHaveLength(0);
		});

		it("sorts by total count descending", () => {
			const manifest = makeManifest({
				componentSets: {
					"A/One": { key: "k", nodeId: "1", name: "A/One", variants: [], variantAxes: [] },
				},
				components: {
					"B/One": { key: "k2", nodeId: "2", name: "B/One" },
					"B/Two": { key: "k3", nodeId: "3", name: "B/Two" },
					"B/Three": { key: "k4", nodeId: "4", name: "B/Three" },
				},
			});

			const categories = getCategories(manifest);
			expect(categories[0].name).toBe("B"); // 3 items
			expect(categories[1].name).toBe("A"); // 1 item
		});
	});

	// ========================================================================
	// getTokenSummary
	// ========================================================================

	describe("getTokenSummary", () => {
		it("counts tokens by type", () => {
			const manifest = makeManifest({
				tokens: {
					colors: {
						"primary/500": { name: "primary/500", value: "#3B82F6" },
						"primary/600": { name: "primary/600", value: "#2563EB" },
					},
					spacing: {
						"sm": { name: "sm", value: 4 },
						"md": { name: "md", value: 8 },
						"lg": { name: "lg", value: 16 },
					},
					typography: {},
					effects: {},
					other: {},
				},
				collections: [{ id: "c1", name: "Primitives", modes: [], defaultModeId: "m1" }],
			});

			const summary = getTokenSummary(manifest);
			expect(summary.colors.count).toBe(2);
			expect(summary.spacing.count).toBe(3);
			expect(summary.spacing.scale).toEqual([4, 8, 16]);
			expect(summary.collections).toEqual(["Primitives"]);
		});

		it("groups colors by prefix", () => {
			const manifest = makeManifest({
				tokens: {
					colors: {
						"primary/100": { name: "primary/100", value: "#EFF6FF" },
						"primary/500": { name: "primary/500", value: "#3B82F6" },
						"secondary/500": { name: "secondary/500", value: "#8B5CF6" },
					},
					spacing: {},
					typography: {},
					effects: {},
					other: {},
				},
			});

			const summary = getTokenSummary(manifest);
			expect(summary.colors.groups).toContain("primary");
			expect(summary.colors.groups).toContain("secondary");
		});

		it("deduplicates spacing values", () => {
			const manifest = makeManifest({
				tokens: {
					colors: {},
					spacing: {
						"padding-sm": { name: "padding-sm", value: 4 },
						"gap-sm": { name: "gap-sm", value: 4 },
						"padding-md": { name: "padding-md", value: 8 },
					},
					typography: {},
					effects: {},
					other: {},
				},
			});

			const summary = getTokenSummary(manifest);
			expect(summary.spacing.scale).toEqual([4, 8]);
		});
	});

	// ========================================================================
	// generateManifestSummary
	// ========================================================================

	describe("generateManifestSummary", () => {
		it("generates markdown with file name", () => {
			const manifest = makeManifest({ fileName: "My Design System" });
			const md = generateManifestSummary(manifest);
			expect(md).toContain("My Design System");
			expect(md).toContain("# Design System Manifest");
		});

		it("includes token and component counts", () => {
			const manifest = makeManifest({
				summary: {
					totalTokens: 42,
					totalComponents: 10,
					totalComponentSets: 5,
					colorPalette: ["#FF0000"],
					spacingScale: [4, 8, 16],
					typographyScale: ["Heading 1"],
					componentCategories: ["Buttons"],
				},
			});

			const md = generateManifestSummary(manifest);
			expect(md).toContain("**42** design tokens");
			expect(md).toContain("**10** components");
			expect(md).toContain("**5** component sets");
		});
	});

	// ========================================================================
	// DesignSystemManifestCache
	// ========================================================================

	describe("DesignSystemManifestCache", () => {
		let cache: DesignSystemManifestCache;

		/** Stores the way production does: through setIfCurrent, at the file's current generation. */
		const store = (target: DesignSystemManifestCache, fileKey: string, manifest = makeManifest()) =>
			target.setIfCurrent(fileKey, manifest, undefined, target.generation(fileKey));

		beforeEach(() => {
			cache = new DesignSystemManifestCache();
		});

		afterEach(() => {
			jest.restoreAllMocks();
		});

		it("two instances don't share entries", () => {
			const other = new DesignSystemManifestCache();
			expect(store(cache, "f1")).toBe(true);
			expect(other.get("f1")).toBeNull();
			other.invalidateAll();
			expect(cache.get("f1")).not.toBeNull();
		});

		it("stores and retrieves a manifest", () => {
			const manifest = makeManifest({ fileKey: "f1" });
			store(cache, "f1", manifest);

			const entry = cache.get("f1");
			expect(entry).not.toBeNull();
			expect(entry!.manifest.fileKey).toBe("f1");
		});

		it("returns null for missing keys", () => {
			expect(cache.get("nonexistent")).toBeNull();
		});

		it("invalidates a specific key", () => {
			store(cache, "f1");
			cache.invalidate("f1");
			expect(cache.get("f1")).toBeNull();
		});

		it("invalidates all keys", () => {
			store(cache, "f1");
			store(cache, "f2");
			cache.invalidateAll();
			expect(cache.get("f1")).toBeNull();
			expect(cache.get("f2")).toBeNull();
		});

		it("invalidate bumps even with no entry and calls onInvalidate with the file key", () => {
			const onInvalidate = jest.fn();
			const hooked = new DesignSystemManifestCache(onInvalidate);
			const before = hooked.generation("A");

			hooked.invalidate("A");

			expect(hooked.generation("A")).toBeGreaterThan(before);
			expect(onInvalidate).toHaveBeenCalledTimes(1);
			expect(onInvalidate).toHaveBeenCalledWith("A");
		});

		it("invalidateAll moves every file and calls onInvalidate with no key", () => {
			const onInvalidate = jest.fn();
			const hooked = new DesignSystemManifestCache(onInvalidate);
			hooked.invalidate("A");
			onInvalidate.mockClear();
			const beforeA = hooked.generation("A");
			const beforeB = hooked.generation("B");

			hooked.invalidateAll();

			expect(hooked.generation("A")).toBeGreaterThan(beforeA);
			expect(hooked.generation("B")).toBeGreaterThan(beforeB);
			expect(onInvalidate).toHaveBeenCalledTimes(1);
			expect(onInvalidate).toHaveBeenCalledWith();
		});

		it("setIfCurrent refuses after invalidate(A) and invalidateAll, but not after invalidate(B)", () => {
			let startedAt = cache.generation("A");
			cache.invalidate("A");
			expect(cache.setIfCurrent("A", makeManifest(), undefined, startedAt)).toBe(false);
			expect(cache.get("A")).toBeNull();

			startedAt = cache.generation("A");
			cache.invalidateAll();
			expect(cache.setIfCurrent("A", makeManifest(), undefined, startedAt)).toBe(false);
			expect(cache.get("A")).toBeNull();

			startedAt = cache.generation("A");
			cache.invalidate("B");
			const rawComponents = { components: [{ key: "c1" }], componentSets: [] };
			expect(cache.setIfCurrent("A", makeManifest(), rawComponents, startedAt)).toBe(true);
			expect(cache.get("A")).toMatchObject({ fileKey: "A", rawComponents });
		});

		it("a TTL expiry in get doesn't move the generation", () => {
			const onInvalidate = jest.fn();
			const hooked = new DesignSystemManifestCache(onInvalidate);
			const now = Date.now();
			const clock = jest.spyOn(Date, "now").mockReturnValue(now);
			store(hooked, "A");
			const before = hooked.generation("A");

			clock.mockReturnValue(now + 5 * 60 * 1000 + 1);

			expect(hooked.get("A")).toBeNull();
			expect(hooked.generation("A")).toBe(before);
			expect(onInvalidate).not.toHaveBeenCalled();
		});

		it("reports stats for cached entries", () => {
			store(cache, "f1", makeManifest({
				summary: { totalTokens: 10, totalComponents: 5, totalComponentSets: 2, colorPalette: [], spacingScale: [], typographyScale: [], componentCategories: [] },
			}));

			const stats = cache.getStats();
			expect(stats).toHaveLength(1);
			expect(stats[0].fileKey).toBe("f1");
			expect(stats[0].tokenCount).toBe(10);
			expect(stats[0].componentCount).toBe(7); // 5 + 2
		});

		it("expires entries after TTL", () => {
			const manifest = makeManifest();
			store(cache, "f1", manifest);

			// Get the entry and manually backdate it
			const entry = cache.get("f1")!;
			entry.timestamp = Date.now() - 6 * 60 * 1000; // 6 minutes ago (TTL is 5 min)

			expect(cache.isValid(entry)).toBe(false);
			// get() should also return null for expired entries
			expect(cache.get("f1")).toBeNull();
		});
	});
});

// ============================================================================
// 0.6.1: the manifest builders read variables live (final-review fixes)
// ============================================================================

describe("manifest variables (0.6.1)", () => {
	const alias = (id: string) => ({ type: "VARIABLE_ALIAS", id });
	const SNAPSHOT = {
		variableCollections: [
			{ id: "C1", name: "primitives", modes: [{ modeId: "m1", name: "Default" }], defaultModeId: "m1" },
			{ id: "C2", name: "semantic", modes: [{ modeId: "m2", name: "Light" }], defaultModeId: "m2" },
		],
		variables: [
			{ id: "V1", name: "color/blue", resolvedType: "COLOR", variableCollectionId: "C1", valuesByMode: { m1: { r: 0, g: 0, b: 1, a: 1 } } },
			{ id: "V2", name: "bg/primary", resolvedType: "COLOR", variableCollectionId: "C2", valuesByMode: { m2: alias("V1") } },
			{ id: "V3", name: "space/4", resolvedType: "FLOAT", variableCollectionId: "C1", valuesByMode: { m1: 16 } },
			{ id: "V4", name: "space/md", resolvedType: "FLOAT", variableCollectionId: "C2", valuesByMode: { m2: alias("V5") } },
			{ id: "V5", name: "space/base", resolvedType: "FLOAT", variableCollectionId: "C2", valuesByMode: { m2: alias("V3") } },
			{ id: "V6", name: "bg/brand", resolvedType: "COLOR", variableCollectionId: "C2", valuesByMode: { m2: alias("VariableID:lib/1:2") } },
			{ id: "V7", name: "loop/a", resolvedType: "COLOR", variableCollectionId: "C2", valuesByMode: { m2: alias("V8") } },
			{ id: "V8", name: "loop/b", resolvedType: "COLOR", variableCollectionId: "C2", valuesByMode: { m2: alias("V7") } },
		],
	};

	function built() {
		const manifest = createEmptyManifest("F");
		addVariablesToManifest(manifest, SNAPSHOT);
		return manifest;
	}

	it("adds the collections and their default modes", () => {
		expect(built().collections.map((c) => c.name)).toEqual(["primitives", "semantic"]);
	});

	it("keeps literal values as before", () => {
		const m = built();
		expect(m.tokens.colors["color/blue"]).toMatchObject({ value: "#0000FF", variableId: "V1" });
		expect(m.tokens.colors["color/blue"].aliasOf).toBeUndefined();
		expect(m.tokens.spacing["space/4"].value).toBe(16);
	});

	it("resolves a COLOR alias to its target's default-mode value", () => {
		expect(built().tokens.colors["bg/primary"]).toMatchObject({ value: "#0000FF", aliasOf: "color/blue" });
	});

	it("follows a FLOAT alias chain", () => {
		expect(built().tokens.spacing["space/md"]).toMatchObject({ value: 16, aliasOf: "space/base" });
	});

	it("reports value null, never a fake #000000, for an alias whose target isn't in the file", () => {
		expect(built().tokens.colors["bg/brand"]).toMatchObject({ value: null, aliasOf: "VariableID:lib/1:2" });
	});

	it("reports value null for an alias cycle instead of looping", () => {
		const m = built();
		expect(m.tokens.colors["loop/a"].value).toBeNull();
		expect(m.tokens.colors["loop/b"].value).toBeNull();
	});

	it("leaves unresolved spacing values out of the spacing scale", () => {
		const m = createEmptyManifest("F");
		addVariablesToManifest(m, {
			variableCollections: SNAPSHOT.variableCollections,
			variables: [
				SNAPSHOT.variables[2],
				{ id: "V9", name: "space/lib", resolvedType: "FLOAT", variableCollectionId: "C2", valuesByMode: { m2: alias("VariableID:lib/9:9") } },
			],
		});
		expect(getTokenSummary(m).spacing.scale).toEqual([16]);
	});

	it("loadManifestVariables returns null and adds the tokens when the read succeeds", async () => {
		const m = createEmptyManifest("F");
		await expect(loadManifestVariables(m, async () => SNAPSHOT)).resolves.toBeNull();
		expect(Object.keys(m.tokens.colors)).toContain("bg/primary");
	});

	it("loadManifestVariables returns the error and adds nothing when the read fails", async () => {
		const m = createEmptyManifest("F");
		const error = await loadManifestVariables(m, async () => {
			throw new Error("plugin refresh failed");
		});
		expect(error).toBe("plugin refresh failed");
		expect(m.tokens.colors).toEqual({});
		expect(m.collections).toEqual([]);
	});

	function seeded(...files: string[]) {
		const manifestCache = new DesignSystemManifestCache();
		const variablesCache = new VariablesCache();
		for (const f of files) {
			manifestCache.setIfCurrent(f, createEmptyManifest(f), undefined, manifestCache.generation(f));
			setCacheIfCurrent(
				variablesCache,
				f,
				{ data: { variables: [], variableCollections: [] }, timestamp: Date.now() },
				cacheGeneration(variablesCache, f),
			);
		}
		return { manifestCache, variablesCache };
	}

	it("invalidateAfterVariableWrite with no files clears both caches for every file", () => {
		const { manifestCache: cache, variablesCache } = seeded("F1", "F2");
		const startedAt = cache.generation("F1");
		invalidateAfterVariableWrite(variablesCache, cache);
		expect(variablesCache.size).toBe(0);
		expect(cache.get("F1")).toBeNull();
		expect(cache.get("F2")).toBeNull();
		// It's an invalidation, so a manifest build already in flight can't store.
		expect(cache.generation("F1")).not.toBe(startedAt);
	});

	it("with files, it clears only those files", () => {
		const { manifestCache, variablesCache } = seeded("F1", "F2");
		const m1 = manifestCache.generation("F1");
		const m2 = manifestCache.generation("F2");
		const v1 = cacheGeneration(variablesCache, "F1");
		const v2 = cacheGeneration(variablesCache, "F2");
		invalidateAfterVariableWrite(variablesCache, manifestCache, new Set(["F1"]));
		expect(variablesCache.has("F1")).toBe(false);
		expect(manifestCache.get("F1")).toBeNull();
		expect(manifestCache.generation("F1")).not.toBe(m1);
		expect(cacheGeneration(variablesCache, "F1")).not.toBe(v1);
		expect(variablesCache.has("F2")).toBe(true);
		expect(manifestCache.get("F2")).not.toBeNull();
		expect(manifestCache.generation("F2")).toBe(m2);
		expect(cacheGeneration(variablesCache, "F2")).toBe(v2);
	});

	it("with an empty set, it clears nothing", () => {
		const { manifestCache, variablesCache } = seeded("F1", "F2");
		const m1 = manifestCache.generation("F1");
		invalidateAfterVariableWrite(variablesCache, manifestCache, new Set());
		expect(variablesCache.size).toBe(2);
		expect(manifestCache.get("F1")).not.toBeNull();
		expect(manifestCache.get("F2")).not.toBeNull();
		expect(manifestCache.generation("F1")).toBe(m1);
	});
});

// ============================================================================
// 0.6.9: the manifest resolves with the shared resolver (#42, #44)
// ============================================================================

describe("manifest variables use the shared resolver (0.6.9)", () => {
	it("composed colours and translucent colours get the colour Figma draws", () => {
		const m = createEmptyManifest("F");
		addVariablesToManifest(m, { variables: fixtureVariables, variableCollections: fixtureCollections });
		expect(m.tokens.colors["t/composed-alias"].value).toBe("#0000FF80"); // 0.6.8: #000000
		expect(m.tokens.colors["b/semi"].value).toBe("#00000080"); // 0.6.8: #000000
		expect(m.tokens.colors["t/same"].value).toBe("#FFFFFF"); // default mode, unchanged
		expect(m.tokens.colors["t/same"].aliasOf).toBe("t/base");
		expect(m.tokens.spacing["p/pct"].value).toBe(40);
	});

	it("a composed colour's translucent colour part keeps its alpha, and an opacity alias is followed", () => {
		const m = createEmptyManifest("F");
		addVariablesToManifest(m, { variables: fixtureVariables, variableCollections: fixtureCollections });
		expect(m.tokens.colors["t/composed-semi"].value).toBe("#00000080"); // the 80% opacity is ignored: the colour is already translucent
		expect(m.tokens.colors["t/composed-semi"].aliasOf).toBeUndefined(); // aliasOf is for a value that is itself an alias
		expect(m.tokens.colors["t/composed-pct"].value).toBe("#FF000066"); // p/pct is 40
	});

	it("a composed colour whose opacity isn't a number reports null", () => {
		const m = createEmptyManifest("F");
		addVariablesToManifest(m, { variables: extraVariables(), variableCollections: fixtureCollections });
		expect(m.tokens.colors["x/bad-opacity"].value).toBeNull(); // opacity aliases a colour
		expect(m.tokens.colors["x/over"].value).toBe("#0000FF"); // 150% clamps to opaque
	});

	it("an alias to a variable outside the file stays null", () => {
		const m = createEmptyManifest("F");
		addVariablesToManifest(m, { variables: extraVariables(), variableCollections: fixtureCollections });
		expect(m.tokens.colors["x/missing"].value).toBeNull();
		expect(m.tokens.colors["x/missing"].aliasOf).toBe("V:nope");
	});

	it("a variable in a collection with no modes and no values reports null", () => {
		const m = createEmptyManifest("F");
		addVariablesToManifest(m, {
			variableCollections: [{ id: "C:empty", name: "empty", modes: [] }],
			variables: [
				{ id: "V:c", name: "e/color", resolvedType: "COLOR", variableCollectionId: "C:empty", valuesByMode: {} },
				{ id: "V:f", name: "e/float", resolvedType: "FLOAT", variableCollectionId: "C:empty", valuesByMode: {} },
			],
		});
		expect(m.tokens.colors["e/color"].value).toBeNull();
		expect(m.tokens.spacing["e/float"].value).toBeNull();
	});
});
