/**
 * Tests for the complete figma_import_tokens apply phase:
 *
 *   - CREATE: missing collections (full mode list) + missing variables in
 *     dependency order — collections → variables/literals → aliases in a
 *     second pass so within-batch alias targets exist.
 *   - ALIAS-TARGET UPDATES: references written as { type: "VARIABLE_ALIAS",
 *     id } when resolvable to an existing or just-created variable.
 *   - DELETE: strictly gated behind strategy "replace"; merge reports only.
 *   - TIMING/EASING create skip (Plugin API hard constraint).
 *   - Per-item error isolation (partial-success semantics).
 *
 * The Desktop Bridge connector is mocked: scripts sent to executeCodeViaUI
 * run against a fake figma (./helpers/fake-figma), and their embedded
 * plan/update payloads are parsed for inspection.
 */

import { asRegisterTool } from "./helpers/as-register-tool";
import {
  ambiguousAliasWarnings,
  convertFigmaVariablesToDocument,
  type TokenDocument,
} from "../src/core/tokens/index.js";
import { formatDtcg } from "../src/core/tokens/formatters/dtcg.js";
import {
  buildCreatePlan,
  computeDiffPlan,
  makeAliasIdResolver,
  registerImportTokensTool,
  tokenValueToFigma,
} from "../src/core/tokens-tools.js";
import { buildCreateScript, buildUpdateScript } from "../src/core/tokens/apply.js";
import { createFakeFigma, figmaConnector, type FakeCall } from "./helpers/fake-figma";
import {
  captureImportHandler,
  edit,
  figmaState,
  makeMockConnector,
  normalizedFigmaPayload,
  runImport,
  runImportRaw,
} from "./helpers/token-bridge";

// ============================================================================
// Fixtures & helpers (the shared ones live in ./helpers/token-bridge)
// ============================================================================

/** The plugin's real time-out text. */
const TIMED_OUT = "Error: Execution timed out after 30000ms";

// ============================================================================
// buildCreatePlan (pure)
// ============================================================================

describe("import apply phase — buildCreatePlan", () => {
  function codeDocWith(tokens: {
    setName: string;
    modes?: string[];
    entries: any[];
  }): TokenDocument {
    return {
      sets: [
        {
          name: tokens.setName,
          modes: tokens.modes ?? ["Default"],
          tokens: tokens.entries,
        },
      ],
    };
  }

  function resolverFor(codeDoc: TokenDocument, toCreateKeys: Set<string>) {
    const { document: figmaDoc } = convertFigmaVariablesToDocument(
      normalizedFigmaPayload(),
    );
    return makeAliasIdResolver(figmaDoc, codeDoc, toCreateKeys, new Map());
  }

  it("plans a NEW collection with the token file's full mode list and literal values by mode name", () => {
    const codeDoc = codeDocWith({
      setName: "Brand",
      modes: ["Light", "Dark"],
      entries: [
        {
          path: ["color", "base"],
          type: "color",
          values: {
            Light: { literal: "#FF00FF" },
            Dark: {
              // 2025 dialect object literal — must convert like hex does.
              literal: { colorSpace: "srgb", components: [0, 0, 1] },
            },
          },
        },
      ],
    });
    const toCreate = [{ path: "Brand::color.base" }];
    const warnings: string[] = [];
    const plan = buildCreatePlan(
      toCreate,
      codeDoc,
      normalizedFigmaPayload(),
      resolverFor(codeDoc, new Set(toCreate.map((e) => e.path))),
      warnings,
    );

    expect(plan.existingCollections).toEqual([]);
    expect(plan.newCollections).toHaveLength(1);
    const nc = plan.newCollections[0];
    expect(nc.setName).toBe("Brand");
    expect(nc.modes).toEqual(["Light", "Dark"]);
    expect(nc.variables).toHaveLength(1);
    const def = nc.variables[0];
    expect(def.name).toBe("color/base");
    expect(def.resolvedType).toBe("COLOR");
    // New-collection values are keyed by mode NAME (script resolves IDs).
    expect(def.values).toEqual([
      { modeName: "Light", kind: "literal", value: { r: 1, g: 0, b: 1, a: 1 } },
      { modeName: "Dark", kind: "literal", value: { r: 0, g: 0, b: 1, a: 1 } },
    ]);
    expect(warnings).toEqual([]);
  });

  it("puts a set into the collection with its name, not one its recorded id names under another name", () => {
    const codeDoc: TokenDocument = {
      sets: [
        {
          name: "Theme Dark",
          modes: ["Default"],
          meta: { figmaCollectionId: "VariableCollectionId:1:1" },
          tokens: [{ path: ["color", "x"], type: "color", values: { Default: { literal: "#112233" } } }],
        },
      ],
    } as any;
    const toCreate = [{ path: "Theme Dark::color.x" }];
    const plan = buildCreatePlan(
      toCreate,
      codeDoc,
      normalizedFigmaPayload(), // 1:1 is named "Theme"
      resolverFor(codeDoc, new Set(toCreate.map((e) => e.path))),
      [],
    );
    expect(plan.existingCollections).toEqual([]);
    expect(plan.newCollections.map((c) => c.setName)).toEqual(["Theme Dark"]);
  });

  it("routes variables for an EXISTING collection with modeId-keyed values, warning on unknown modes", () => {
    const codeDoc = codeDocWith({
      setName: "Theme",
      entries: [
        {
          path: ["color", "brandnew"],
          type: "color",
          values: {
            Default: { literal: "#123456" },
            Dark: { literal: "#654321" }, // Theme has no Dark mode in Figma
          },
        },
      ],
    });
    const toCreate = [{ path: "Theme::color.brandnew" }];
    const warnings: string[] = [];
    const plan = buildCreatePlan(
      toCreate,
      codeDoc,
      normalizedFigmaPayload(),
      resolverFor(codeDoc, new Set(toCreate.map((e) => e.path))),
      warnings,
    );

    expect(plan.newCollections).toEqual([]);
    expect(plan.existingCollections).toHaveLength(1);
    expect(plan.existingCollections[0].collectionId).toBe(
      "VariableCollectionId:1:1",
    );
    const def = plan.existingCollections[0].variables[0];
    // Existing-collection values pre-resolve to modeIds server-side.
    expect(def.values).toHaveLength(1);
    expect(def.values[0]).toMatchObject({ modeId: "m1", kind: "literal" });
    expect(warnings.join("\n")).toContain('mode not found in existing Figma collection "Theme"');
  });

  it("skips TIMING/EASING creates with a warning (Plugin API cannot create them)", () => {
    const codeDoc = codeDocWith({
      setName: "Motion",
      entries: [
        {
          path: ["duration", "quick"],
          type: "duration",
          values: { Default: { literal: { value: 300, unit: "ms" } } },
          extensions: {
            "figma-console-mcp": { figmaResolvedType: "TIMING" },
          },
        },
        {
          // No recorded figmaResolvedType — cubicBezier infers EASING.
          path: ["easing", "standard"],
          type: "cubicBezier",
          values: { Default: { literal: [0.4, 0, 0.2, 1] } },
        },
        {
          // Name-inferred duration WITHOUT a TIMING record stays skipped
          // too (inferFigmaResolvedType maps duration → TIMING), but a
          // recorded FLOAT must create as FLOAT.
          path: ["delay", "short"],
          type: "duration",
          values: { Default: { literal: 200 } },
          extensions: {
            "figma-console-mcp": { figmaResolvedType: "FLOAT" },
          },
        },
      ],
    });
    const toCreate = [
      { path: "Motion::duration.quick" },
      { path: "Motion::easing.standard" },
      { path: "Motion::delay.short" },
    ];
    const warnings: string[] = [];
    const plan = buildCreatePlan(
      toCreate,
      codeDoc,
      normalizedFigmaPayload(),
      resolverFor(codeDoc, new Set(toCreate.map((e) => e.path))),
      warnings,
    );

    const planned = plan.newCollections[0]?.variables ?? [];
    expect(planned.map((v) => v.key)).toEqual(["Motion::delay.short"]);
    expect(planned[0].resolvedType).toBe("FLOAT");
    expect(warnings.join("\n")).toContain("cannot create Timing");
    expect(warnings.join("\n")).toContain("cannot create Easing");
  });

  it("resolves aliases: existing target → alias, within-batch target → alias-pending, unresolvable → warning", () => {
    const codeDoc = codeDocWith({
      setName: "Brand",
      entries: [
        {
          path: ["color", "base"],
          type: "color",
          values: { Default: { literal: "#FF00FF" } },
        },
        {
          path: ["color", "fellow"],
          type: "color",
          // Points at another token created in this SAME batch.
          values: { Default: { reference: "{brand.color.base}" } },
        },
        {
          path: ["color", "toexisting"],
          type: "color",
          // Points at a variable already live in Figma.
          values: { Default: { reference: "{theme.color.primary}" } },
        },
        {
          path: ["color", "broken"],
          type: "color",
          values: { Default: { reference: "{nowhere.to.be.found}" } },
        },
      ],
    });
    const toCreate = [
      { path: "Brand::color.base" },
      { path: "Brand::color.fellow" },
      { path: "Brand::color.toexisting" },
      { path: "Brand::color.broken" },
    ];
    const warnings: string[] = [];
    const plan = buildCreatePlan(
      toCreate,
      codeDoc,
      normalizedFigmaPayload(),
      resolverFor(codeDoc, new Set(toCreate.map((e) => e.path))),
      warnings,
    );

    const byKey = new Map(
      plan.newCollections[0].variables.map((v) => [v.key, v]),
    );
    expect(byKey.get("Brand::color.fellow")!.values).toEqual([
      {
        modeName: "Default",
        kind: "alias-pending",
        targetKey: "Brand::color.base",
      },
    ]);
    expect(byKey.get("Brand::color.toexisting")!.values).toEqual([
      { modeName: "Default", kind: "alias", targetId: "VariableID:1:10" },
    ]);
    // Unresolvable: variable still planned, but with no values + a warning.
    expect(byKey.get("Brand::color.broken")!.values).toEqual([]);
    expect(warnings.join("\n")).toContain("{nowhere.to.be.found}");
  });
});

// ============================================================================
// makeAliasIdResolver
// ============================================================================

describe("import apply phase — alias ID resolver", () => {
  const { document: figmaDoc } = convertFigmaVariablesToDocument(
    normalizedFigmaPayload(),
  );
  const codeDoc: TokenDocument = {
    sets: [
      {
        name: "Brand",
        modes: ["Default"],
        tokens: [
          {
            path: ["color", "base"],
            type: "color",
            values: { Default: { literal: "#FF00FF" } },
          },
        ],
      },
    ],
  };

  it("prefers IDs created earlier in the same run (createdIdByKey)", () => {
    const created = new Map([["Brand::color.base", "VariableID:new:0"]]);
    const resolve = makeAliasIdResolver(
      figmaDoc,
      codeDoc,
      new Set(["Brand::color.base"]),
      created,
    );
    expect(resolve("{brand.color.base}")).toEqual({ id: "VariableID:new:0" });
  });

  it("returns pending for targets still queued in the toCreate batch", () => {
    const resolve = makeAliasIdResolver(
      figmaDoc,
      codeDoc,
      new Set(["Brand::color.base"]),
      new Map(),
    );
    expect(resolve("{brand.color.base}")).toEqual({
      pending: "Brand::color.base",
    });
  });

  it("resolves against the live Figma snapshot when the reference isn't in the code doc", () => {
    const resolve = makeAliasIdResolver(figmaDoc, codeDoc, new Set(), new Map());
    expect(resolve("{theme.color.accent}")).toEqual({ id: "VariableID:1:11" });
  });

  it("passes cross-library references through as raw variable IDs", () => {
    const resolve = makeAliasIdResolver(figmaDoc, codeDoc, new Set(), new Map());
    expect(resolve("{__library:VariableID:9:99}")).toEqual({
      id: "VariableID:9:99",
    });
  });

  it("returns null for unresolvable references", () => {
    const resolve = makeAliasIdResolver(figmaDoc, codeDoc, new Set(), new Map());
    expect(resolve("{ghost.color.void}")).toBeNull();
  });
});

describe("import apply phase — a set-qualified alias that is also a shared bare path", () => {
  const live = (id: string) => ({ "figma-console-mcp": { variableId: id } });
  const tok = (path: string[], id: string, reference?: string) => ({
    path,
    type: "color" as const,
    values: {
      Default: reference ? { reference } : { literal: "#FF0000" },
    },
    extensions: live(id),
  });
  const doc: TokenDocument = {
    sets: [
      { name: "Color", modes: ["Default"], tokens: [tok(["red"], "VariableID:c:red")] },
      {
        name: "Light",
        modes: ["Default"],
        tokens: [
          tok(["color", "red"], "VariableID:l:red"),
          tok(["color", "blue"], "VariableID:l:blue"),
          tok(["alias", "red"], "VariableID:l:ar", "{color.red}"),
          tok(["alias", "blue"], "VariableID:l:ab", "{color.blue}"),
        ],
      },
      {
        name: "Dark",
        modes: ["Default"],
        tokens: [
          tok(["color", "red"], "VariableID:d:red"),
          tok(["color", "blue"], "VariableID:d:blue"),
        ],
      },
    ],
  };
  const resolve = makeAliasIdResolver(
    { sets: [] },
    doc,
    new Set(),
    new Map(),
  );

  it("resolves {color.red} to Color::red, though Light and Dark share the bare path color.red", () => {
    expect(resolve("{color.red}")).toEqual({ id: "VariableID:c:red" });
  });

  it("still leaves {color.blue} unresolved, a bare path Light and Dark share with no qualified key of that text", () => {
    expect(resolve("{color.blue}")).toBeNull();
  });

  it("ambiguousAliasWarnings warns for {color.blue} and not for {color.red}", () => {
    const warnings = ambiguousAliasWarnings(doc);
    expect(warnings.some((w) => w.includes('"color.red"'))).toBe(false);
    expect(warnings.some((w) => w.includes('"color.blue"'))).toBe(true);
  });
});

describe("import apply phase — a set-qualified alias whose target only Figma has", () => {
  const live = (id: string) => ({ "figma-console-mcp": { variableId: id } });
  const tok = (path: string[], id: string, reference?: string) => ({
    path,
    type: "color" as const,
    values: { Default: reference ? { reference } : { literal: "#FF0000" } },
    extensions: live(id),
  });
  const light = {
    name: "Light",
    modes: ["Default"],
    tokens: [
      tok(["color", "red"], "VariableID:l:red"),
      tok(["color", "blue"], "VariableID:l:blue"),
      tok(["alias", "red"], "VariableID:l:ar", "{color.red}"),
      tok(["alias", "blue"], "VariableID:l:ab", "{color.blue}"),
    ],
  };
  const dark = {
    name: "Dark",
    modes: ["Default"],
    tokens: [tok(["color", "red"], "VariableID:d:red"), tok(["color", "blue"], "VariableID:d:blue")],
  };
  const codeDoc: TokenDocument = { sets: [light, dark] };
  const figmaDoc: TokenDocument = {
    sets: [{ name: "Color", modes: ["Default"], tokens: [tok(["red"], "VariableID:c:red")] }, light, dark],
  };
  const resolve = makeAliasIdResolver(figmaDoc, codeDoc, new Set(), new Map());

  it("resolves {color.red} to Color::red, which only Figma has", () => {
    expect(resolve("{color.red}")).toEqual({ id: "VariableID:c:red" });
  });

  it("gives no ambiguity warning for {color.red} when Figma holds its qualified owner", () => {
    expect(ambiguousAliasWarnings(codeDoc, figmaDoc).some((w) => w.includes('"color.red"'))).toBe(false);
    expect(ambiguousAliasWarnings(codeDoc).some((w) => w.includes('"color.red"'))).toBe(true);
  });

  it("keeps {color.blue} unresolved and warned: Figma has only the bare-path match", () => {
    // Figma holds Light but not Dark, so its lookup answers color.blue with
    // Light's token by bare path, not by a set-qualified key of that text.
    const lightOnly: TokenDocument = { sets: [figmaDoc.sets[0], light] };
    const resolveLightOnly = makeAliasIdResolver(lightOnly, codeDoc, new Set(), new Map());
    expect(resolveLightOnly("{color.blue}")).toBeNull();
    expect(ambiguousAliasWarnings(codeDoc, lightOnly).some((w) => w.includes('"color.blue"'))).toBe(true);
  });
});

describe("import apply phase — a key ambiguous both as a shared bare path and as a same-slug clash", () => {
  const live = (id: string) => ({ "figma-console-mcp": { variableId: id } });
  const tok = (path: string[], id: string, reference?: string) => ({
    path,
    type: "color" as const,
    values: { Default: reference ? { reference } : { literal: "#FF0000" } },
    extensions: live(id),
  });
  // {brand-light.x} is the set-qualified key "Brand/Light" and "Brand Light"
  // both define, and the bare path A and B share. Figma holds only "Brand Light".
  const brandSlash = { name: "Brand/Light", modes: ["Default"], tokens: [tok(["x"], "VariableID:bs:x")] };
  const brandSpace = { name: "Brand Light", modes: ["Default"], tokens: [tok(["x"], "VariableID:bl:x")] };
  const a = {
    name: "A",
    modes: ["Default"],
    tokens: [tok(["brand-light", "x"], "VariableID:a:x"), tok(["link"], "VariableID:a:link", "{brand-light.x}")],
  };
  const b = { name: "B", modes: ["Default"], tokens: [tok(["brand-light", "x"], "VariableID:b:x")] };
  const codeDoc: TokenDocument = { sets: [brandSlash, brandSpace, a, b] };
  const figmaDoc: TokenDocument = { sets: [brandSpace] };

  it("leaves {brand-light.x} unresolved, as its warning says, though Figma holds one of the clashing collections", () => {
    const resolve = makeAliasIdResolver(figmaDoc, codeDoc, new Set(), new Map());
    expect(resolve("{brand-light.x}")).toBeNull();
    expect(
      ambiguousAliasWarnings(codeDoc, figmaDoc).some((w) =>
        w.includes("the alias reference {brand-light.x} is ambiguous and will not resolve"),
      ),
    ).toBe(true);
  });

  it("warns about both of the key's ambiguities, since neither resolves it", () => {
    const warning = ambiguousAliasWarnings(codeDoc, figmaDoc).find((w) => w.includes("{brand-light.x}"));
    expect(warning).toContain('Token path "brand-light.x" exists in multiple collections ("A", "B")');
  });
});

describe("import apply phase — a shared bare path whose set-qualified owner is in two live collections with one name", () => {
  const live = (id: string) => ({ "figma-console-mcp": { variableId: id } });
  const tok = (path: string[], id: string, reference?: string) => ({
    path,
    type: "color" as const,
    values: { Default: reference ? { reference } : { literal: "#FF0000" } },
    extensions: live(id),
  });
  // Light and Dark share theme.color.primary, and Figma has two collections
  // named "Theme" (Figma allows it), each with color/primary.
  const codeDoc: TokenDocument = {
    sets: [
      {
        name: "Light",
        modes: ["Default"],
        tokens: [tok(["theme", "color", "primary"], "VariableID:l:p"), tok(["link"], "VariableID:l:link", "{theme.color.primary}")],
      },
      { name: "Dark", modes: ["Default"], tokens: [tok(["theme", "color", "primary"], "VariableID:d:p")] },
    ],
  };
  const themeA = { name: "Theme", modes: ["Default"], tokens: [tok(["color", "primary"], "VariableID:ta:p")] };
  const themeB = { name: "Theme", modes: ["Default"], tokens: [tok(["color", "primary"], "VariableID:tb:p")] };

  it.each([
    ["A first", [themeA, themeB]],
    ["B first", [themeB, themeA]],
  ])("leaves {theme.color.primary} unresolved and warned (%s)", (_label, sets) => {
    const figmaDoc: TokenDocument = { sets };
    const resolve = makeAliasIdResolver(figmaDoc, codeDoc, new Set(), new Map());
    expect(resolve("{theme.color.primary}")).toBeNull();
    expect(ambiguousAliasWarnings(codeDoc, figmaDoc).some((w) => w.includes('"theme.color.primary"'))).toBe(true);
  });

  it("still resolves to the owner when only one live collection has the name", () => {
    const figmaDoc: TokenDocument = { sets: [themeA] };
    const resolve = makeAliasIdResolver(figmaDoc, codeDoc, new Set(), new Map());
    expect(resolve("{theme.color.primary}")).toEqual({ id: "VariableID:ta:p" });
    expect(ambiguousAliasWarnings(codeDoc, figmaDoc).some((w) => w.includes('"theme.color.primary"'))).toBe(false);
  });
});

// ============================================================================
// Handler end-to-end (mocked connector)
// ============================================================================

describe("figma_import_tokens apply phase (mocked connector)", () => {
  const createAndUpdatePayload = JSON.stringify({
    Theme: {
      color: {
        primary: { $type: "color", $value: "#0000FF" }, // literal update
        accent: { $type: "color", $value: "{theme.color.primary}" }, // alias-target update
        brandnew: { $type: "color", $value: "#123456" }, // create in existing collection
      },
    },
    Brand: {
      color: {
        base: { $type: "color", $value: "#FF00FF" }, // create in new collection
        alias: { $type: "color", $value: "{brand.color.base}" }, // within-batch alias
      },
    },
  });

  it("sends exactly the scripts buildCreateScript and buildUpdateScript build", async () => {
    const connector = makeMockConnector(figmaState());
    await runImport(captureImportHandler(connector), { payload: createAndUpdatePayload, dryRun: false });
    const create = connector.calls.find((c) => c.type === "create")!;
    const update = connector.calls.find((c) => c.type === "update")!;
    expect(create.script).toBe(buildCreateScript(create.detail));
    expect(update.script).toBe(buildUpdateScript(update.detail));
  });

  it("escapes the JSON in both scripts, and the fake figma still receives the exact strings", async () => {
    // import( and import /* ... */ trip Figma's import-expression scanner, and raw U+2028 is
    // a line break in older parsers. Every other built script escapes them with sandboxSafeJson.
    const RISK = "see import('x') and import /* y */\u2028next\u2029end";
    const state = figmaState({
      variableCollections: [
        {
          id: "VariableCollectionId:1:1",
          name: "Theme",
          modes: [{ modeId: "m1", name: "Default" }],
          variableIds: ["VariableID:1:20"],
        },
      ],
      variables: [
        {
          id: "VariableID:1:20",
          name: "text/live",
          resolvedType: "STRING" as const,
          variableCollectionId: "VariableCollectionId:1:1",
          valuesByMode: { m1: "old" },
        },
      ],
    });
    const fake = createFakeFigma(state);
    const connector = figmaConnector(fake);
    await runImport(captureImportHandler(connector), {
      payload: JSON.stringify({
        Theme: {
          text: {
            fresh: { $type: "string", $value: RISK, $description: RISK },
            live: { $type: "string", $value: RISK },
          },
        },
      }),
      dryRun: false,
    });

    expect(connector.calls.map((c) => c.type)).toEqual(["create", "update"]);
    const scanner = /^(.*)\bimport\s*(\(|\/\/|\/\*|<!--|-->)/m;
    for (const c of connector.calls) {
      expect(scanner.test(c.script!)).toBe(false);
      expect(c.script!).not.toMatch(/[\u2028\u2029]/);
    }
    const written = fake.snapshot().variables;
    const fresh = written.find((v: any) => v.name === "text/fresh");
    expect(fresh.description).toBe(RISK);
    expect(Object.values(fresh.valuesByMode)).toEqual([RISK]);
    expect(Object.values(written.find((v: any) => v.name === "text/live").valuesByMode)).toEqual([RISK]);
  });

  it("runs create BEFORE update, never deletes under merge, and reports aggregate counts", async () => {
    const connector = makeMockConnector(figmaState());
    const handler = captureImportHandler(connector);
    const res = await runImport(handler, {
      payload: createAndUpdatePayload,
      dryRun: false,
      strategy: "merge",
    });

    expect(res.mode).toBe("applied");
    // Dependency order: creates first (so alias-target updates can point at
    // just-created variables), then updates. No deletes in merge mode.
    expect(connector.calls.map((c) => c.type)).toEqual(["create", "update"]);

    // Create batch: Brand is a NEW collection (full mode list), brandnew
    // lands in the EXISTING Theme collection.
    const plan = connector.calls[0].detail;
    expect(plan.newCollections).toHaveLength(1);
    expect(plan.newCollections[0].setName).toBe("Brand");
    expect(plan.newCollections[0].modes).toEqual(["Default"]);
    expect(
      plan.newCollections[0].variables.map((v: any) => v.key).sort(),
    ).toEqual(["Brand::color.alias", "Brand::color.base"]);
    expect(plan.existingCollections).toHaveLength(1);
    expect(plan.existingCollections[0].variables.map((v: any) => v.key)).toEqual([
      "Theme::color.brandnew",
    ]);
    // Within-batch alias is deferred to the script's second pass.
    const aliasVar = plan.newCollections[0].variables.find(
      (v: any) => v.key === "Brand::color.alias",
    );
    expect(aliasVar.values[0]).toEqual({
      modeName: "Default",
      kind: "alias-pending",
      targetKey: "Brand::color.base",
    });

    expect(res.applyResult.created).toBe(3);
    expect(res.applyResult.createdCollections).toBe(1);
    expect(res.applyResult.deleted).toBe(0);
    expect(res.applyResult.failed).toBe(0);
    expect(res.applyResult.newCollections).toEqual([
      { name: "Brand", id: "VariableCollectionId:new:0" },
    ]);
    expect(res.applyResult.timedOut).toBe(false);
  });

  describe("an apply where nothing was written is an error (#58)", () => {
    const args = (extra: Record<string, unknown> = {}) => ({
      payload: createAndUpdatePayload,
      dryRun: false,
      strategy: "merge",
      ...extra,
    });

    it("the plugin call fails for every write", async () => {
      const connector = makeMockConnector(figmaState(), { failExec: () => TIMED_OUT });
      const handler = captureImportHandler(connector);
      const { res, body } = await runImportRaw(handler, args());
      expect(res.isError).toBe(true);
      expect(body.success).toBe(false);
      expect(body.mode).toBe("applied");
      // The create phase timed out, so the update phase didn't run (#60).
      expect(connector.calls.map((c) => c.type)).toEqual(["create"]);
      expect(body.applyResult.failed).toBe(3);
      expect(body.applyResult.notRun.phases).toEqual(["update"]);
      expect(body.applyResult.timedOut).toBe(true);
      expect(body.applyNote).toContain("may still land");
      expect(body.applyNote).toContain("dryRun: true");
      expect(body.applyNote).not.toContain("  ");
    });

    it("every create and every update fails, and the new collection is named", async () => {
      const handler = captureImportHandler(
        makeMockConnector(figmaState(), {
          failCreateKeys: ["Theme::color.brandnew", "Brand::color.base", "Brand::color.alias"],
          failUpdateIds: ["VariableID:1:10", "VariableID:1:11"],
        }),
      );
      const { res, body } = await runImportRaw(handler, args());
      expect(res.isError).toBe(true);
      expect(body.success).toBe(false);
      expect(body.applyResult.newCollections).toEqual([
        { name: "Brand", id: "VariableCollectionId:new:0" },
      ]);
      expect(body.applyNote).toContain('New collection(s) still in the file: "Brand"');
      expect(body.applyResult.timedOut).toBe(false);
    });

    it("replace, where the update times out, so the delete that would fail isn't attempted", async () => {
      const connector = makeMockConnector(figmaState(), {
        failExec: () => TIMED_OUT,
        failDeleteIds: ["VariableID:1:11"],
      });
      const handler = captureImportHandler(connector);
      const { res, body } = await runImportRaw(handler, {
        payload: JSON.stringify({
          Theme: { color: { primary: { $type: "color", $value: "#0000FF" } } },
        }),
        dryRun: false,
        strategy: "replace",
      });
      expect(res.isError).toBe(true);
      // The delete phase didn't run (#60): the delete is listed, not counted as failed.
      expect(connector.calls.map((c) => c.type)).toEqual(["update"]);
      expect(body.applyResult.deleted).toBe(0);
      expect(body.applyResult.failed).toBe(1);
      expect(body.applyResult.notRun.deletes).toEqual([
        { key: "Theme::color.accent", variableId: "VariableID:1:11" },
      ]);
    });

    it("a time-out on the update phase, after the creates landed, still succeeds", async () => {
      const handler = captureImportHandler(
        makeMockConnector(figmaState(), {
          failExec: (s) => (s.includes("const updates = ") ? TIMED_OUT : undefined),
        }),
      );
      const { res, body } = await runImportRaw(handler, args());
      expect(res.isError).toBeUndefined();
      expect(body.success).toBe(true);
      expect(body.applyResult.created).toBe(3);
      expect(body.applyResult.failed).toBe(2);
      expect(body.applyResult.timedOut).toBe(true);
      expect(body.applyNote).toContain("may still land");
    });

    it("the relay's EXECUTE_CODE time-out text counts too (a guard: over WebSocket the server's own time-out answers first)", async () => {
      const handler = captureImportHandler(
        makeMockConnector(figmaState(), {
          failExec: () => "EXECUTE_CODE request timed out after 32000ms",
        }),
      );
      const { res, body } = await runImportRaw(handler, args());
      expect(res.isError).toBe(true);
      expect(body.applyResult.timedOut).toBe(true);
    });

    it("the server's own time-out stops the import, and the reply says writes may still land", async () => {
      const handler = captureImportHandler(
        makeMockConnector(figmaState(), {
          rejectExec: () => "WebSocket command EXECUTE_CODE timed out after 32000ms",
        }),
      );
      const { res, body } = await runImportRaw(handler, args());
      // An applyResult reply (#60), not the outer error, which drops the counts.
      expect(res.isError).toBe(true);
      expect(body.applyResult.timedOut).toBe(true);
      expect(body.applyNote).toContain("may still land");
      expect(body.applyNote).toContain("dryRun: true");
      expect(body.hint).toBeUndefined();
    });

    it("an error before any write keeps the NotImplementedError hint", async () => {
      const handler = captureImportHandler(makeMockConnector(figmaState()));
      const { res, body } = await runImportRaw(handler, args({ format: "tokens-studio" }));
      expect(res.isError).toBe(true);
      expect(body.hint).toContain("NotImplementedError");
    });

    // brandnew, created with a literal value and scopes, whose scopes write fails.
    const scopedBrandnew = edit(createAndUpdatePayload, (doc) => {
      doc.Theme.color.brandnew.$extensions = { "figma-console-mcp": { scopes: ["TEXT_FILL"] } };
    });
    const refuseBrandnewScopes = (call: FakeCall) =>
      call.method === "setScopes" && call.variableName === "color/brandnew" ? "Invalid scope" : undefined;
    // Each script's fake numbers its ids from 0, and the create script makes
    // the new collection's two variables before brandnew.
    const brandnewScopesError = {
      phase: "create",
      key: "Theme::color.brandnew",
      variableId: "VariableID:new:2",
      error: "scopes: Invalid scope",
    };

    it("counted failures come before created variables' value errors", async () => {
      const handler = captureImportHandler(
        makeMockConnector(figmaState(), {
          throwOn: refuseBrandnewScopes,
          failUpdateIds: ["VariableID:1:10"],
        }),
      );
      const { body } = await runImportRaw(handler, args({ payload: scopedBrandnew }));
      expect(body.applyResult.failed).toBe(1);
      expect(body.applyResult.errors[0].variableId).toBe("VariableID:1:10");
      expect(body.applyResult.errors).toHaveLength(2);
      expect(body.applyResult.errors[1]).toEqual(brandnewScopesError);
    });

    it("a value that failed on a created variable shows in errors", async () => {
      const handler = captureImportHandler(
        makeMockConnector(figmaState(), { throwOn: refuseBrandnewScopes }),
      );
      const { res, body } = await runImportRaw(handler, args({ payload: scopedBrandnew }));
      expect(res.isError).toBeUndefined();
      expect(body.applyResult.created).toBe(3);
      expect(body.applyResult.failed).toBe(0);
      expect(body.applyResult.errors).toContainEqual(brandnewScopesError);
    });
  });

  it("writes alias-target updates as VARIABLE_ALIAS values", async () => {
    const connector = makeMockConnector(figmaState());
    const handler = captureImportHandler(connector);
    const res = await runImport(handler, {
      payload: createAndUpdatePayload,
      dryRun: false,
      strategy: "merge",
    });

    const updates = connector.calls.find((c) => c.type === "update")!.detail;
    const accentUpdate = updates.find(
      (u: any) => u.variableId === "VariableID:1:11",
    );
    expect(accentUpdate).toBeDefined();
    expect(accentUpdate.valuesByMode.m1).toEqual({
      type: "VARIABLE_ALIAS",
      id: "VariableID:1:10",
    });
    expect(res.applyResult.applied).toBe(2);
  });

  it("deletes Figma-only variables ONLY under strategy 'replace', with a loud warning", async () => {
    // Payload omits color/accent — it becomes a toDelete candidate.
    const payload = JSON.stringify({
      Theme: {
        color: { primary: { $type: "color", $value: "#FF0000" } }, // unchanged
      },
    });

    // merge: reported, never deleted.
    const mergeConnector = makeMockConnector(figmaState());
    const mergeRes = await runImport(captureImportHandler(mergeConnector), {
      payload,
      dryRun: false,
      strategy: "merge",
    });
    expect(mergeConnector.calls.filter((c) => c.type === "delete")).toEqual([]);
    expect(mergeRes.deleteNote).toContain("preserved (merge strategy)");

    // replace: deleted, with the loud warning.
    const replaceConnector = makeMockConnector(figmaState());
    const replaceRes = await runImport(
      captureImportHandler(replaceConnector),
      { payload, dryRun: false, strategy: "replace" },
    );
    expect(
      replaceConnector.calls.filter((c) => c.type === "delete").map((c) => c.detail),
    ).toEqual(["VariableID:1:11"]);
    expect(replaceRes.applyResult.deleted).toBe(1);
    expect(replaceRes.deleteNote).toContain("REPLACE STRATEGY");
    // Each delete is its own undo step, so one undo isn't the way back (#90).
    expect(replaceRes.deleteNote).toContain("version history");
    expect(replaceRes.deleteNote).toContain("plugin revision 5");
    expect(replaceRes.deleteNote).toContain("one deleted variable at a time");
    expect(
      replaceRes.warnings.some((w: string) => w.includes("permanently deleted 1")),
    ).toBe(true);

    // replace + dry-run: nothing touched, deletion clearly previewed.
    const dryConnector = makeMockConnector(figmaState());
    const dryRes = await runImport(captureImportHandler(dryConnector), {
      payload,
      dryRun: true,
      strategy: "replace",
    });
    expect(dryConnector.calls).toEqual([]);
    expect(dryRes.mode).toBe("dry-run");
    expect(dryRes.deleteNote).toContain("would be PERMANENTLY DELETED");
  });

  it("isolates per-item failures without failing the batch", async () => {
    const connector = makeMockConnector(figmaState(), {
      failCreateKeys: ["Brand::color.alias"],
      failUpdateIds: ["VariableID:1:10"],
    });
    const handler = captureImportHandler(connector);
    const res = await runImport(handler, {
      payload: createAndUpdatePayload,
      dryRun: false,
      strategy: "merge",
    });

    expect(res.success).toBe(true);
    expect(res.applyResult.created).toBe(2);
    expect(res.applyResult.applied).toBe(1);
    expect(res.applyResult.failed).toBe(2);
    // The create failure names its token; the variable was never made, so it has no id.
    expect(res.applyResult.errors).toEqual([
      { phase: "create", key: "Brand::color.alias", error: "boom-create" },
      { phase: "update", key: "Theme::color.primary", variableId: "VariableID:1:10", error: "boom-update" },
    ]);
  });

  it("dry-run performs zero mutations", async () => {
    const connector = makeMockConnector(figmaState());
    const handler = captureImportHandler(connector);
    const res = await runImport(handler, {
      payload: createAndUpdatePayload,
      dryRun: true,
    });
    expect(res.mode).toBe("dry-run");
    expect(connector.calls).toEqual([]);
    expect(res.diff.summary.toCreate).toBe(3);
    expect(res.diff.summary.toUpdate).toBe(2);
  });

  it("counts an alias-only variable whose alias failed once, as failed, with its id", async () => {
    const connector = makeMockConnector(figmaState(), {
      aliasFailKeys: ["Brand::color.alias"],
    });
    const handler = captureImportHandler(connector);
    const res = await runImport(handler, {
      payload: createAndUpdatePayload,
      dryRun: false,
      strategy: "merge",
    });

    // 3 variables created plugin-side; alias's only value is its alias, and
    // that failed, so it counts once, as failed. created + failed must equal
    // the total (3), never 4.
    expect(res.applyResult.created).toBe(2);
    expect(res.applyResult.failed).toBe(1);
    expect(res.applyResult.created + res.applyResult.failed).toBe(3);
    // The fake numbers its ids and modes from 0: Brand's one mode is
    // new-mode:0, and alias is new:1, made after base.
    expect(res.applyResult.createdButFailed).toEqual([
      { key: "Brand::color.alias", variableId: "VariableID:new:1" },
    ]);
    expect(res.applyResult.errors).toContainEqual({
      phase: "create",
      key: "Brand::color.alias",
      variableId: "VariableID:new:1",
      modeId: "new-mode:0",
      error: "alias: boom-alias",
    });

    // Orphaned-collection rollback lives in the create script's pass-0
    // catch: a failed addMode() must remove() the half-created collection.
    const createCall = connector.calls.find((c) => c.type === "create")!;
    expect(createCall.script).toContain("collection.remove()");
    expect(createCall.script).toContain("rolled back");
  });
});

describe("figma_import_tokens onVariableWrite", () => {
  function handlerWith(connector: any, onVariableWrite: () => void) {
    const handlers: Record<string, any> = {};
    const fakeServer = {
      registerTool: asRegisterTool((name: string, _desc: string, _schema: any, cb: any) => {
        handlers[name] = cb;
      }),
    } as any;
    registerImportTokensTool(fakeServer, async () => connector, {
      isRemoteMode: true,
      onVariableWrite,
    });
    return handlers["figma_import_tokens"];
  }

  const changes = JSON.stringify({
    Theme: { color: { primary: { $type: "color", $value: "#0000FF" } } },
  });

  it("is called once after an apply that changed the file", async () => {
    const onVariableWrite = jest.fn();
    const res = await runImport(handlerWith(makeMockConnector(figmaState()), onVariableWrite), {
      payload: changes,
      dryRun: false,
    });
    expect(res.mode).toBe("applied");
    expect(onVariableWrite).toHaveBeenCalledTimes(1);
  });

  it("is not called on a dry run or when nothing needs changing", async () => {
    const onVariableWrite = jest.fn();
    const dry = await runImport(handlerWith(makeMockConnector(figmaState()), onVariableWrite), {
      payload: changes,
      dryRun: true,
    });
    expect(dry.mode).toBe("dry-run");

    const unchanged = JSON.stringify({
      Theme: {
        color: {
          primary: { $type: "color", $value: "#FF0000" },
          accent: { $type: "color", $value: "#00FF00" },
        },
      },
    });
    const same = await runImport(handlerWith(makeMockConnector(figmaState()), onVariableWrite), {
      payload: unchanged,
      dryRun: false,
    });
    expect(same.mode).toBe("no-changes");
    expect(onVariableWrite).not.toHaveBeenCalled();
  });

  it("is called when an apply phase throws, since earlier writes may have landed", async () => {
    const onVariableWrite = jest.fn();
    const connector = makeMockConnector(figmaState());
    connector.executeCodeViaUI = async () => {
      throw new Error("WebSocket command EXECUTE_CODE timed out after 32000ms");
    };
    const res = await handlerWith(connector, onVariableWrite)({ payload: changes, dryRun: false });
    expect(res.isError).toBe(true);
    expect(onVariableWrite).toHaveBeenCalledTimes(1);
  });
});

// ============================================================================
// FINDING 1 — ID-first rename detection (no duplicate create / no delete)
// ============================================================================

describe("rename detection (ID-first matching)", () => {
  /** DTCG payload: color/primary renamed to color/renamedPrimary, carrying
   *  the round-trip variableId. accent unchanged. */
  function renamePayload(newValue = "#FF0000") {
    return JSON.stringify({
      Theme: {
        color: {
          renamedPrimary: {
            $type: "color",
            $value: newValue,
            $extensions: {
              "figma-console-mcp": {
                variableId: "VariableID:1:10",
                collectionId: "VariableCollectionId:1:1",
                figmaResolvedType: "COLOR",
              },
            },
          },
          accent: { $type: "color", $value: "#00FF00" },
        },
      },
    });
  }

  it("computeDiffPlan classifies an ID-matched path move as toRename, not create+delete", () => {
    const { document: figmaDoc } = convertFigmaVariablesToDocument(
      normalizedFigmaPayload(),
    );
    const codeDoc: TokenDocument = {
      sets: [
        {
          name: "Theme",
          modes: ["Default"],
          tokens: [
            {
              path: ["color", "renamedPrimary"],
              type: "color",
              values: { Default: { literal: "#FF0000" } },
              extensions: {
                "figma-console-mcp": { variableId: "VariableID:1:10" },
              },
            },
            {
              path: ["color", "accent"],
              type: "color",
              values: { Default: { literal: "#00FF00" } },
            },
          ],
        },
      ],
    };
    const diff = computeDiffPlan(figmaDoc, codeDoc);
    expect(diff.toCreate).toEqual([]);
    expect(diff.toDelete).toEqual([]);
    expect(diff.toUpdate).toEqual([]);
    expect(diff.toRename).toEqual([
      {
        path: "Theme::color.renamedPrimary",
        from: "Theme::color.primary",
        variableId: "VariableID:1:10",
        newName: "color/renamedPrimary",
        changes: { values: false, scopes: false, codeSyntax: false },
      },
    ]);
    expect(diff.unchanged).toBe(1); // accent
  });

  it("a rename whose plugin call fails counts nothing as renamed, and the apply is an error", async () => {
    const handler = captureImportHandler(
      makeMockConnector(figmaState(), { failExec: () => TIMED_OUT }),
    );
    const { res, body } = await runImportRaw(handler, {
      payload: renamePayload(),
      dryRun: false,
      strategy: "merge",
    });
    expect(res.isError).toBe(true);
    expect(body.applyResult.renamed).toBe(0);
    expect(body.applyResult.applied).toBe(0);
    expect(body.applyResult.failed).toBe(1);
    expect(body.applyNote).not.toContain("Applied -");
  });

  it("merge: applies a pure rename as ONE name-change update — no create, no delete", async () => {
    const connector = makeMockConnector(figmaState());
    const handler = captureImportHandler(connector);
    const res = await runImport(handler, {
      payload: renamePayload(),
      dryRun: false,
      strategy: "merge",
    });

    expect(res.mode).toBe("applied");
    expect(connector.calls.map((c) => c.type)).toEqual(["update"]);
    const updates = connector.calls[0].detail;
    expect(updates).toHaveLength(1);
    expect(updates[0].variableId).toBe("VariableID:1:10");
    expect(updates[0].newName).toBe("color/renamedPrimary");
    // Pure rename: no value writes.
    expect(updates[0].valuesByMode).toEqual({});

    expect(res.applyResult.renamed).toBe(1);
    expect(res.applyResult.created).toBe(0);
    expect(res.applyResult.deleted).toBe(0);
    expect(res.applyResult.applied).toBe(0);
    expect(res.diff.summary.toRename).toBe(1);
  });

  it("replace: a rename NEVER deletes the original variable", async () => {
    const connector = makeMockConnector(figmaState());
    const handler = captureImportHandler(connector);
    const res = await runImport(handler, {
      payload: renamePayload(),
      dryRun: false,
      strategy: "replace",
    });

    // The old path is consumed by the rename — not a Figma-only leftover.
    expect(connector.calls.filter((c) => c.type === "delete")).toEqual([]);
    expect(connector.calls.filter((c) => c.type === "create")).toEqual([]);
    expect(res.applyResult.renamed).toBe(1);
    expect(res.applyResult.deleted).toBe(0);
    expect(res.diff.summary.toDelete).toBe(0);
  });

  it("rename + value change applies both in a single update entry", async () => {
    const connector = makeMockConnector(figmaState());
    const handler = captureImportHandler(connector);
    const res = await runImport(handler, {
      payload: renamePayload("#123456"),
      dryRun: false,
      strategy: "merge",
    });

    const updates = connector.calls.find((c) => c.type === "update")!.detail;
    expect(updates).toHaveLength(1);
    expect(updates[0].newName).toBe("color/renamedPrimary");
    const written = updates[0].valuesByMode.m1;
    expect(written.r).toBeCloseTo(0x12 / 255, 10);
    expect(written.g).toBeCloseTo(0x34 / 255, 10);
    expect(written.b).toBeCloseTo(0x56 / 255, 10);
    // One variable, one op — counted as a rename (which carried values).
    expect(res.applyResult.renamed).toBe(1);
    expect(res.applyResult.applied).toBe(0);
  });
});

// ============================================================================
// Composed colours (#44): a token file can't express one, so import never
// writes over it
// ============================================================================

describe("composed colours on import", () => {
  /** figmaState() plus Theme/color/overlay: primary (#FF0000) at 50% opacity. */
  function composedState() {
    const state = figmaState();
    state.variableCollections[0].variableIds.push("VariableID:1:12");
    state.variables.push({
      id: "VariableID:1:12",
      name: "color/overlay",
      resolvedType: "COLOR" as const,
      variableCollectionId: "VariableCollectionId:1:1",
      valuesByMode: { m1: { color: { type: "VARIABLE_ALIAS", id: "VariableID:1:10" }, opacity: 50 } as any },
    });
    return state;
  }
  const overlay = (value: string, extensions?: Record<string, unknown>) =>
    JSON.stringify({
      Theme: {
        color: {
          overlay: { $type: "color", $value: value, ...(extensions && { $extensions: { "figma-console-mcp": extensions } }) },
        },
      },
    });
  const composedWarnings = (res: any) => res.warnings.filter((w: string) => /composed/i.test(w));

  it("never writes over a composed colour, and warns in the dry run and on apply", async () => {
    const payload = overlay("#123456");
    for (const dryRun of [true, false]) {
      const connector = makeMockConnector(composedState());
      const res = await runImport(captureImportHandler(connector), { payload, dryRun, strategy: "merge" });
      expect(res.warnings.some((w: string) => /overlay.*composed/i.test(w))).toBe(true);
      expect(composedWarnings(res)).toEqual([
        `Skipped Theme::color.overlay (mode "Default") — it's a composed colour (a colour at an opacity) in Figma, which a token file can't express. Change it in Figma or with figma_update_variable.`,
      ]);
      expect(connector.calls.filter((c) => c.type === "update")).toHaveLength(0);
      if (!dryRun) expect(res.applyNote).toMatch(/composed colours/); // the note names why nothing was written
    }
  });

  it("an unchanged file writes nothing and warns about nothing", async () => {
    const state = composedState();
    const { document } = convertFigmaVariablesToDocument({
      collections: state.variableCollections,
      variables: state.variables as any,
    });
    for (const dialect of ["legacy", "2025"] as const) {
      const payload = formatDtcg(document, { target: { format: "dtcg", dtcgDialect: dialect } }).files[0].content;
      for (const dryRun of [true, false]) {
        const connector = makeMockConnector(composedState());
        const res = await runImport(captureImportHandler(connector), { payload, dryRun, strategy: "merge" });
        expect(res.diff.summary.toUpdate).toBe(0);
        expect(composedWarnings(res)).toEqual([]);
        expect(connector.calls).toEqual([]);
      }
    }
  });

  it("a reference over a composed colour is skipped too", async () => {
    const payload = overlay("{theme.color.primary}");
    for (const dryRun of [true, false]) {
      const connector = makeMockConnector(composedState());
      const res = await runImport(captureImportHandler(connector), { payload, dryRun, strategy: "merge" });
      expect(composedWarnings(res)).toHaveLength(1);
      expect(connector.calls.filter((c) => c.type === "update")).toHaveLength(0);
    }
  });

  it("a rename that changes a composed colour's value renames it and leaves the value alone", async () => {
    const payload = JSON.stringify({
      Theme: {
        color: {
          scrim: {
            $type: "color",
            $value: "#123456",
            $extensions: { "figma-console-mcp": { variableId: "VariableID:1:12", figmaResolvedType: "COLOR" } },
          },
        },
      },
    });
    for (const dryRun of [true, false]) {
      const connector = makeMockConnector(composedState());
      const res = await runImport(captureImportHandler(connector), { payload, dryRun, strategy: "merge" });
      expect(composedWarnings(res)).toEqual([expect.stringContaining(`Skipped Theme::color.overlay (mode "Default")`)]);
      const updates = connector.calls.filter((c) => c.type === "update");
      if (dryRun) {
        expect(updates).toHaveLength(0);
      } else {
        expect(updates).toHaveLength(1);
        expect(updates[0].detail).toEqual([
          expect.objectContaining({ variableId: "VariableID:1:12", newName: "color/scrim", valuesByMode: {} }),
        ]);
      }
    }
  });

  it("a multi-mode variable with one composed mode skips that mode and writes its plain sibling", async () => {
    const state = composedState();
    state.variableCollections[0].modes.push({ modeId: "m2", name: "Dark" });
    const valuesOf = (name: string) => state.variables.find((v) => v.name === name)!.valuesByMode as Record<string, unknown>;
    valuesOf("color/overlay").m2 = { r: 0, g: 1, b: 0, a: 1 }; // Default is composed, Dark is a plain #00FF00
    valuesOf("color/primary").m2 = { r: 1, g: 0, b: 0, a: 1 };
    valuesOf("color/accent").m2 = { r: 0, g: 1, b: 0, a: 1 };
    const payload = JSON.stringify({
      Theme: {
        color: {
          overlay: {
            $type: "color",
            $value: "#123456",
            $extensions: { "figma-console-mcp": { modes: { Dark: "#FF00FF" } } },
          },
        },
      },
    });
    const skipped = `Skipped Theme::color.overlay (mode "Default") — it's a composed colour (a colour at an opacity) in Figma, which a token file can't express. Change it in Figma or with figma_update_variable.`;
    for (const dryRun of [true, false]) {
      const connector = makeMockConnector(state);
      const res = await runImport(captureImportHandler(connector), { payload, dryRun, strategy: "merge" });
      expect(composedWarnings(res)).toEqual([skipped]); // Default only: Dark isn't composed
      const updates = connector.calls.filter((c) => c.type === "update");
      if (dryRun) {
        expect(updates).toHaveLength(0);
      } else {
        expect(updates).toHaveLength(1);
        expect(updates[0].detail).toHaveLength(1);
        expect(updates[0].detail[0].variableId).toBe("VariableID:1:12");
        expect(updates[0].detail[0].valuesByMode).toEqual({ m2: { r: 1, g: 0, b: 1, a: 1 } }); // no m1 entry
        expect(res.applyResult.applied).toBe(1);
      }
    }
  });

  it("a metadata-only update on a composed colour writes its scopes, no value, and no composed warning", async () => {
    // The flat colour matches Figma's (#FF000080), so only the scopes differ.
    const payload = overlay("#FF000080", { scopes: ["ALL_FILLS"] });
    for (const dryRun of [true, false]) {
      const connector = makeMockConnector(composedState());
      const res = await runImport(captureImportHandler(connector), { payload, dryRun, strategy: "merge" });
      expect(res.diff.summary.toUpdate).toBe(1);
      expect(composedWarnings(res)).toEqual([]);
      const updates = connector.calls.filter((c) => c.type === "update");
      if (dryRun) {
        expect(updates).toHaveLength(0);
      } else {
        expect(updates).toHaveLength(1);
        expect(updates[0].detail).toEqual([
          expect.objectContaining({ variableId: "VariableID:1:12", valuesByMode: {}, scopes: ["ALL_FILLS"] }),
        ]);
        expect(updates[0].detail[0]).not.toHaveProperty("newName");
      }
    }
  });

  it("a metadata-only update on a plain variable writes its scopes and no value", async () => {
    const payload = JSON.stringify({
      Theme: {
        color: {
          primary: { $type: "color", $value: "#FF0000", $extensions: { "figma-console-mcp": { scopes: ["ALL_FILLS"] } } },
        },
      },
    });
    const connector = makeMockConnector(figmaState());
    const res = await runImport(captureImportHandler(connector), { payload, dryRun: false, strategy: "merge" });
    expect(res.diff.summary.toUpdate).toBe(1);
    expect(connector.calls.filter((c) => c.type === "update").map((c) => c.detail)).toEqual([
      [expect.objectContaining({ variableId: "VariableID:1:10", valuesByMode: {}, scopes: ["ALL_FILLS"] })],
    ]);
  });

  it("a rename that keeps a composed colour's value warns about nothing", async () => {
    const payload = JSON.stringify({
      Theme: {
        color: {
          scrim: {
            $type: "color",
            $value: "#FF000080",
            $extensions: { "figma-console-mcp": { variableId: "VariableID:1:12", figmaResolvedType: "COLOR" } },
          },
        },
      },
    });
    for (const dryRun of [true, false]) {
      const connector = makeMockConnector(composedState());
      const res = await runImport(captureImportHandler(connector), { payload, dryRun, strategy: "merge" });
      expect(res.diff.summary.toRename).toBe(1);
      expect(composedWarnings(res)).toEqual([]);
    }
  });
});

// ============================================================================
// FINDING 2 + 3 — malformed color literals never throw or emit NaN
// ============================================================================

describe("malformed color literals (skip-invalid, never throw)", () => {
  it("returns skip-invalid for CSS functional notation instead of throwing", () => {
    const result = tokenValueToFigma({ literal: "rgb(255,0,0)" }, "COLOR");
    expect(result.kind).toBe("skip-invalid");
    expect((result as { reason: string }).reason).toContain("rgb(255,0,0)");
  });

  it("returns skip-invalid for CSS keywords like 'transparent'", () => {
    expect(tokenValueToFigma({ literal: "transparent" }, "COLOR").kind).toBe(
      "skip-invalid",
    );
  });

  it("returns skip-invalid for named colors ('salmon' is 6 chars but NOT hex)", () => {
    // Regression: length-only dispatch parsed "salmon" as hex digits and
    // pushed NaN channels into setValueForMode.
    expect(tokenValueToFigma({ literal: "salmon" }, "COLOR").kind).toBe(
      "skip-invalid",
    );
    expect(tokenValueToFigma({ literal: "red" }, "COLOR").kind).toBe(
      "skip-invalid",
    );
  });

  it("still accepts genuine hex, with and without the leading '#'", () => {
    expect(tokenValueToFigma({ literal: "#4085F2" }, "COLOR")).toEqual({
      kind: "value",
      value: { r: 0x40 / 255, g: 0x85 / 255, b: 0xf2 / 255, a: 1 },
    });
    // Bare hex tolerance is historical behavior — keep it.
    expect(tokenValueToFigma({ literal: "4085F2" }, "COLOR")).toEqual({
      kind: "value",
      value: { r: 0x40 / 255, g: 0x85 / 255, b: 0xf2 / 255, a: 1 },
    });
  });
});

// ============================================================================
// FINDING 4 — seconds/milliseconds agreement between diff and write paths
// ============================================================================

describe("duration unit agreement (diff canonicalization vs write path)", () => {
  function figmaSideWith(value: number): TokenDocument {
    return {
      sets: [
        {
          name: "Motion",
          modes: ["Default"],
          tokens: [
            {
              path: ["delay", "short"],
              type: "number",
              values: { Default: { literal: value } },
            },
          ],
        },
      ],
    };
  }
  function codeSideWith(seconds: number): TokenDocument {
    return {
      sets: [
        {
          name: "Motion",
          modes: ["Default"],
          tokens: [
            {
              path: ["delay", "short"],
              type: "number",
              values: {
                Default: { literal: { value: seconds, unit: "s" } },
              },
            },
          ],
        },
      ],
    };
  }

  it("FLOAT 300 vs {value: 0.3, unit: 's'} diffs as UNCHANGED", () => {
    const diff = computeDiffPlan(figmaSideWith(300), codeSideWith(0.3));
    expect(diff.toUpdate).toEqual([]);
    expect(diff.unchanged).toBe(1);
  });

  it("{value: 0.5, unit: 's'} produces ONE update writing 500, and the next diff is clean", () => {
    // Diff detects the change…
    const diff = computeDiffPlan(figmaSideWith(300), codeSideWith(0.5));
    expect(diff.toUpdate).toHaveLength(1);
    // …the write path agrees with the canonicalization (500, NOT raw 0.5)…
    expect(
      tokenValueToFigma({ literal: { value: 0.5, unit: "s" } }, "FLOAT"),
    ).toEqual({ kind: "value", value: 500 });
    // …and once Figma holds 500, the loop closes: no permanent re-diff.
    const nextDiff = computeDiffPlan(figmaSideWith(500), codeSideWith(0.5));
    expect(nextDiff.toUpdate).toEqual([]);
    expect(nextDiff.unchanged).toBe(1);
  });
});
