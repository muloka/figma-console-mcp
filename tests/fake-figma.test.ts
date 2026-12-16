/**
 * The fake `figma` that runs the import's scripts (tests/helpers/fake-figma.ts).
 *
 * Each model test names the field-notes entry it pins, or field-notes #21
 * (the 2026-12-16 live probes). The script tests run the real create and
 * update scripts, built with buildCreateScript and buildUpdateScript.
 */

import {
  buildCreateScript,
  buildUpdateScript,
  type CreatePlan,
  type VariableUpdate,
} from "../src/core/tokens/apply.js";
import {
  createFakeFigma,
  failOnNotModelled,
  figmaConnector,
  runScript,
  takeNotModelled,
  type FakeCall,
  type FakeFigma,
  type FigmaState,
} from "./helpers/fake-figma";

const red = { r: 1, g: 0, b: 0, a: 1 };
const blue = { r: 0, g: 0, b: 1, a: 1 };
const white = { r: 1, g: 1, b: 1, a: 1 };

/** The Plugin API the scripts reach as figma.variables. */
const api = (fake: FakeFigma) => fake.figma.variables as any;

/**
 * "Theme" (Light mL, Dark mD) with color/primary (1:10) and color/accent
 * (1:11), and "Other" (one mode, mO) with size/gap (2:20).
 */
function twoCollections(): FigmaState {
  return {
    variableCollections: [
      {
        id: "VariableCollectionId:1:1",
        name: "Theme",
        modes: [
          { modeId: "mL", name: "Light" },
          { modeId: "mD", name: "Dark" },
        ],
        defaultModeId: "mL",
        variableIds: ["VariableID:1:10", "VariableID:1:11"],
      },
      {
        id: "VariableCollectionId:2:2",
        name: "Other",
        modes: [{ modeId: "mO", name: "Only" }],
        defaultModeId: "mO",
        variableIds: ["VariableID:2:20"],
      },
    ],
    variables: [
      {
        id: "VariableID:1:10",
        name: "color/primary",
        resolvedType: "COLOR",
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { mL: red, mD: blue },
        scopes: ["ALL_SCOPES"],
        codeSyntax: { ANDROID: "colorPrimary" },
        description: "",
      },
      {
        id: "VariableID:1:11",
        name: "color/accent",
        resolvedType: "COLOR",
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { mL: blue, mD: red },
        scopes: ["ALL_SCOPES"],
        codeSyntax: {},
        description: "",
      },
      {
        id: "VariableID:2:20",
        name: "size/gap",
        resolvedType: "FLOAT",
        variableCollectionId: "VariableCollectionId:2:2",
        valuesByMode: { mO: 8 },
        scopes: ["ALL_SCOPES"],
        codeSyntax: {},
        description: "",
      },
    ],
  };
}

const variableIn = (state: FigmaState, id: string) => state.variables.find((v) => v.id === id);

/** A new variable of `type` in a new one-mode collection, made through the fake. */
function newVariable(type: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN") {
  const fake = createFakeFigma({ variableCollections: [], variables: [] });
  const collection = api(fake).createVariableCollection("Scratch");
  const variable = api(fake).createVariable("v", collection, type);
  return { fake, variable };
}

// ============================================================================
// The model
// ============================================================================

describe("fake figma — the model", () => {
  it("gives a new variable a value in every mode: 0, white, 'String value' and false", () => {
    // Field notes: "A new variable has a value in every mode before you set
    // one, and a new mode copies the last mode's values".
    const fake = createFakeFigma({ variableCollections: [], variables: [] });
    const collection = api(fake).createVariableCollection("Brand");
    const second = collection.addMode("Dark");
    const first = collection.modes[0].modeId;
    expect(collection.defaultModeId).toBe(first);

    for (const [type, unset] of [
      ["FLOAT", 0],
      ["COLOR", white],
      ["STRING", "String value"],
      ["BOOLEAN", false],
    ] as const) {
      const v = api(fake).createVariable(`unset/${type}`, collection, type);
      expect(v.valuesByMode).toEqual({ [first]: unset, [second]: unset });
      // A new variable's metadata: scopes ["ALL_SCOPES"], no code syntax, no description.
      expect(v.scopes).toEqual(["ALL_SCOPES"]);
      expect(v.codeSyntax).toEqual({});
      expect(v.description).toBe("");
    }

    const { variableCollections, variables } = fake.snapshot();
    expect(variableCollections).toEqual([
      {
        id: "VariableCollectionId:new:0",
        name: "Brand",
        modes: [
          { modeId: "new-mode:0", name: expect.any(String) },
          { modeId: "new-mode:1", name: "Dark" },
        ],
        defaultModeId: "new-mode:0",
        variableIds: ["VariableID:new:0", "VariableID:new:1", "VariableID:new:2", "VariableID:new:3"],
      },
    ]);
    expect(variables.map((v) => [v.id, v.resolvedType, v.valuesByMode["new-mode:1"]])).toEqual([
      ["VariableID:new:0", "FLOAT", 0],
      ["VariableID:new:1", "COLOR", white],
      ["VariableID:new:2", "STRING", "String value"],
      ["VariableID:new:3", "BOOLEAN", false],
    ]);
  });

  it("gives each variable the collection's last mode's value when a mode is added, an alias included", async () => {
    // Field notes: "A new variable has a value in every mode before you set
    // one, and a new mode copies the last mode's values" — the last mode, not
    // the default. #21: a last mode holding an alias gives the new mode the
    // same alias object, whether its target is in the same collection or not.
    const state = twoCollections();
    variableIn(state, "VariableID:1:11")!.valuesByMode.mD = { type: "VARIABLE_ALIAS", id: "VariableID:1:10" };
    state.variableCollections[0].variableIds.push("VariableID:1:12", "VariableID:1:13");
    state.variables.push(
      {
        id: "VariableID:1:12",
        name: "size/cross",
        resolvedType: "FLOAT",
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { mL: 4, mD: { type: "VARIABLE_ALIAS", id: "VariableID:2:20" } },
      },
      {
        id: "VariableID:1:13",
        name: "size/first",
        resolvedType: "FLOAT",
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { mL: { type: "VARIABLE_ALIAS", id: "VariableID:2:20" }, mD: 5 },
      },
    );
    const fake = createFakeFigma(state);
    const theme = await api(fake).getVariableCollectionByIdAsync("VariableCollectionId:1:1");
    const added = theme.addMode("High contrast");
    expect(added).toBe("new-mode:0");
    expect(theme.modes.map((m: any) => m.name)).toEqual(["Light", "Dark", "High contrast"]);

    const after = fake.snapshot();
    const valueIn = (id: string) => variableIn(after, id)!.valuesByMode[added];
    expect(valueIn("VariableID:1:10")).toEqual(blue); // Dark's value, not Light's
    expect(valueIn("VariableID:1:11")).toEqual({ type: "VARIABLE_ALIAS", id: "VariableID:1:10" });
    expect(valueIn("VariableID:1:12")).toEqual({ type: "VARIABLE_ALIAS", id: "VariableID:2:20" });
    expect(valueIn("VariableID:1:13")).toBe(5);
    // The other collection's variable gets no new mode.
    expect(Object.keys(variableIn(after, "VariableID:2:20")!.valuesByMode)).toEqual(["mO"]);
  });

  it("refuses a mode outside the variable's collection, and changes nothing", async () => {
    // Field notes: "`setValueForMode()` throws for a mode outside the
    // variable's collection, and changes nothing".
    const fake = createFakeFigma(twoCollections());
    const before = fake.snapshot();
    const primary = await api(fake).getVariableByIdAsync("VariableID:1:10");
    expect(() => primary.setValueForMode("mO", blue)).toThrow(
      new Error("in setValueForMode: mode with id mO not defined for variable"),
    );
    // An id that exists nowhere threw the same.
    expect(() => primary.setValueForMode("999:9", blue)).toThrow(
      new Error("in setValueForMode: mode with id 999:9 not defined for variable"),
    );
    expect(fake.snapshot()).toEqual(before);
    expect(fake.calls).toEqual([]);
  });

  it("refuses scopes [] on a BOOLEAN and keeps its scopes, and accepts [] on COLOR, FLOAT and STRING", () => {
    // Field notes: "Assigning `scopes` that don't fit the variable's type
    // throws, and keeps the old scopes" — BOOLEAN accepts ALL_SCOPES only.
    const flag = newVariable("BOOLEAN");
    expect(() => {
      flag.variable.scopes = [];
    }).toThrow(new Error("in set_scopes: Invalid scope for this variable type"));
    expect(flag.variable.scopes).toEqual(["ALL_SCOPES"]);
    expect(flag.fake.calls.map((c) => c.method)).toEqual(["createVariableCollection", "createVariable"]);

    for (const type of ["COLOR", "FLOAT", "STRING"] as const) {
      const { fake, variable } = newVariable(type);
      variable.scopes = [];
      expect(variable.scopes).toEqual([]);
      expect(fake.snapshot().variables[0].scopes).toEqual([]);
      expect(fake.calls.at(-1)).toEqual(expect.objectContaining({ method: "setScopes", value: [] }));
    }
  });

  it("refuses an unknown scope name such as FILL_COLOR, ALL_FILLS with another fill scope, and a duplicate", () => {
    // Field notes: "Assigning `scopes` that don't fit the variable's type
    // throws, and keeps the old scopes"; #21 saw the same messages on FLOAT,
    // STRING and BOOLEAN. Each refusal keeps the scopes set first.
    const refusals: Array<[type: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN", start: string[], scopes: unknown, message: string | RegExp]> = [
      ["COLOR", ["STROKE_COLOR"], ["FILL_COLOR"], /^in set_scopes: Property "scopes" failed validation: Invalid option: .* at index 0$/],
      // #21: the index is the unknown name's position.
      ["FLOAT", ["STROKE_FLOAT"], ["GAP", "FILL_COLOR"], /^in set_scopes: Property "scopes" failed validation: Invalid option: .* at index 1$/],
      ["COLOR", ["STROKE_COLOR"], ["ALL_FILLS", "FRAME_FILL"], "in set_scopes: If ALL_FILLS is set, other fill scopes cannot be set"],
      ["FLOAT", ["STROKE_FLOAT"], ["GAP", "GAP"], "in set_scopes: Duplicate scopes"],
      // #21: on BOOLEAN, ALL_SCOPES twice is a duplicate, not a wrong-type scope.
      ["BOOLEAN", ["ALL_SCOPES"], ["ALL_SCOPES", "ALL_SCOPES"], "in set_scopes: Duplicate scopes"],
      ["COLOR", ["STROKE_COLOR"], ["ALL_SCOPES", "TEXT_FILL"], "in set_scopes: If ALL_SCOPES is set, other scopes cannot be set"],
      // #21: a scope of another type, first or last.
      ["FLOAT", ["STROKE_FLOAT"], ["GAP", "TEXT_FILL"], "in set_scopes: Invalid scope for this variable type"],
      ["STRING", ["TEXT_CONTENT"], ["GAP", "FONT_FAMILY"], "in set_scopes: Invalid scope for this variable type"],
      ["STRING", ["TEXT_CONTENT"], "FONT_FAMILY", 'in set_scopes: Property "scopes" failed validation: Expected array, received string'],
    ];
    for (const [type, start, scopes, message] of refusals) {
      const { fake, variable } = newVariable(type);
      variable.scopes = start;
      const callsBefore = fake.calls.length;
      let thrown: unknown;
      try {
        variable.scopes = scopes;
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(Error);
      if (typeof message === "string") expect((thrown as Error).message).toBe(message);
      else expect((thrown as Error).message).toMatch(message);
      expect(variable.scopes).toEqual(start);
      expect(fake.calls).toHaveLength(callsBefore);
    }
  });

  it("accepts several fitting scopes on COLOR, FLOAT and STRING", () => {
    // Field notes entry (COLOR) and #21 (FLOAT, STRING). Figma reads several
    // scopes back in its own order, which the fake doesn't model, so they
    // are compared sorted.
    for (const [type, scopes] of [
      ["COLOR", ["STROKE_COLOR", "FRAME_FILL"]],
      ["COLOR", ["FRAME_FILL", "SHAPE_FILL", "TEXT_FILL"]],
      ["FLOAT", ["WIDTH_HEIGHT", "GAP"]],
      ["FLOAT", ["CORNER_RADIUS", "GAP", "OPACITY", "FONT_SIZE"]],
      ["STRING", ["FONT_FAMILY", "FONT_STYLE"]],
      ["STRING", ["TEXT_CONTENT", "FONT_FAMILY", "FONT_STYLE"]],
    ] as const) {
      const { fake, variable } = newVariable(type);
      variable.scopes = [...scopes];
      expect([...variable.scopes].sort()).toEqual([...scopes].sort());
      expect([...fake.snapshot().variables[0].scopes].sort()).toEqual([...scopes].sort());
    }
  });

  it("stores an alias object as given, and refuses a bare id string on COLOR", async () => {
    // Field notes: "Writing variable aliases requires Figma's `VARIABLE_ALIAS`
    // object".
    const state = twoCollections();
    state.variableCollections[0].variableIds.push("VariableID:1:14");
    state.variables.push({
      id: "VariableID:1:14",
      name: "text/label",
      resolvedType: "STRING",
      variableCollectionId: "VariableCollectionId:1:1",
      valuesByMode: { mL: "Hi", mD: "Hi" },
    });
    const fake = createFakeFigma(state);
    const accent = await api(fake).getVariableByIdAsync("VariableID:1:11");
    accent.setValueForMode("mD", { type: "VARIABLE_ALIAS", id: "VariableID:1:10" });
    expect(variableIn(fake.snapshot(), "VariableID:1:11")!.valuesByMode).toEqual({
      mL: blue,
      mD: { type: "VARIABLE_ALIAS", id: "VariableID:1:10" },
    });

    const before = fake.snapshot();
    expect(() => accent.setValueForMode("mL", "VariableID:1:10")).toThrow(
      new Error("in setValueForMode: Mismatched variable resolved type for mode mL"),
    );
    expect(fake.snapshot()).toEqual(before);

    // On a STRING variable the bare id is stored as a string.
    const label = await api(fake).getVariableByIdAsync("VariableID:1:14");
    label.setValueForMode("mL", "VariableID:1:10");
    expect(variableIn(fake.snapshot(), "VariableID:1:14")!.valuesByMode.mL).toBe("VariableID:1:10");

    // createVariableAlias(v) builds that object from a variable (setup's script uses it).
    const all = await api(fake).getLocalVariablesAsync();
    expect(all.map((v: any) => v.name)).toEqual(["color/primary", "color/accent", "size/gap", "text/label"]);
    expect(api(fake).createVariableAlias(all[0])).toEqual({ type: "VARIABLE_ALIAS", id: "VariableID:1:10" });
    expect((await api(fake).getLocalVariableCollectionsAsync()).map((c: any) => c.name)).toEqual(["Theme", "Other"]);
  });

  it("refuses a collection id in createVariable", async () => {
    // Field notes: "Passing an id instead of the variable or collection
    // throws under `documentAccess: "dynamic-page"`".
    const fake = createFakeFigma(twoCollections());
    const before = fake.snapshot();
    expect(() => api(fake).createVariable("color/new", "VariableCollectionId:1:1", "COLOR")).toThrow(
      new Error(
        "in createVariable: Cannot call createVariable with a collection id in incremental mode. Please pass the collection node instead.",
      ),
    );
    expect(fake.snapshot()).toEqual(before);
    expect(fake.calls).toEqual([]);
  });

  it("throws 'not modelled' for input the field notes don't cover", async () => {
    const fake = createFakeFigma(twoCollections());
    const gap = await api(fake).getVariableByIdAsync("VariableID:2:20");
    const notModelled = /^fake figma: not modelled: /;
    // A value of another type.
    expect(() => gap.setValueForMode("mO", "8px")).toThrow(notModelled);
    expect(() => gap.setValueForMode("mO", red)).toThrow(notModelled);
    // An alias to a variable the file doesn't have.
    expect(() => gap.setValueForMode("mO", { type: "VARIABLE_ALIAS", id: "VariableID:9:99" })).toThrow(notModelled);
    // Two faults at once: neither the entry nor #21 says which message wins.
    expect(() => {
      gap.scopes = ["GAP", "GAP", "TEXT_FILL"];
    }).toThrow(notModelled);
    expect(() => {
      gap.scopes = ["NOPE", "ALSO_NOPE"];
    }).toThrow(notModelled);
    // ALL_FILLS with a scope that isn't a fill wasn't tried.
    const { variable: color } = newVariable("COLOR");
    expect(() => {
      color.scopes = ["ALL_FILLS", "STROKE_COLOR"];
    }).toThrow(notModelled);
    // A property the fake doesn't let a script set.
    expect(() => {
      gap.hiddenFromPublishing = true;
    }).toThrow(notModelled);
    // A method it doesn't model isn't there at all.
    const other = await api(fake).getVariableCollectionByIdAsync("VariableCollectionId:2:2");
    expect(() => other.removeMode("mO")).toThrow(TypeError);
    expect(fake.calls).toEqual([]);
    // Each throw above was recorded. Taking the record keeps the after-each guard from failing this test.
    const hits = takeNotModelled();
    expect(hits).toHaveLength(7);
    for (const hit of hits) expect(hit).toMatch(notModelled);
  });

  it("fails the test after a script catches a not-modelled throw", async () => {
    // The create script catches each value's throw into valueErrors and carries on.
    const plan: CreatePlan = {
      newCollections: [],
      existingCollections: [
        {
          collectionId: "VariableCollectionId:2:2",
          variables: [
            {
              key: "Other::size.pad",
              name: "size/pad",
              resolvedType: "FLOAT",
              values: [{ modeId: "mO", kind: "literal", value: "12px" }],
            },
          ],
        },
      ],
    };
    const result = await runScript(createFakeFigma(twoCollections()), buildCreateScript(plan));
    expect(result.created).toBe(1);
    expect(result.results[0].valueErrors).toEqual([
      { modeId: "mO", error: 'mode mO: fake figma: not modelled: setValueForMode("12px") on a FLOAT variable' },
    ]);
    // failOnNotModelled is what the after-each guard runs: it throws, and takes the record.
    expect(() => failOnNotModelled()).toThrow(
      /^The fake figma was asked for something it doesn't model \(a script may have caught the throw\):\nfake figma: not modelled: setValueForMode\("12px"\) on a FLOAT variable$/,
    );
    expect(takeNotModelled()).toEqual([]);
    expect(() => failOnNotModelled()).not.toThrow();
  });

  it("throws a throwOn message before the call changes anything, lookups included", async () => {
    const seen: FakeCall[] = [];
    const fake = createFakeFigma(twoCollections(), {
      throwOn: (call) => {
        seen.push(call);
        if (call.method === "setValueForMode" && call.modeId === "mD") return "boom-value";
        if (call.method === "getVariableCollectionByIdAsync") return "boom-lookup";
        return undefined;
      },
    });
    const before = fake.snapshot();
    const primary = await api(fake).getVariableByIdAsync("VariableID:1:10");
    expect(() => primary.setValueForMode("mD", red)).toThrow(new Error("boom-value"));
    await expect(api(fake).getVariableCollectionByIdAsync("VariableCollectionId:1:1")).rejects.toThrow("boom-lookup");
    expect(fake.snapshot()).toEqual(before);
    expect(fake.calls).toEqual([]);

    // throwOn saw both lookups and the write, with the variable's collection.
    expect(seen).toEqual([
      { method: "getVariableByIdAsync", variableId: "VariableID:1:10" },
      {
        method: "setValueForMode",
        collectionId: "VariableCollectionId:1:1",
        collectionName: "Theme",
        variableId: "VariableID:1:10",
        variableName: "color/primary",
        modeId: "mD",
        value: red,
      },
      { method: "getVariableCollectionByIdAsync", collectionId: "VariableCollectionId:1:1" },
    ]);

    // A call throwOn lets through is recorded; a lookup isn't.
    primary.setValueForMode("mL", blue);
    expect(fake.calls.map((c) => c.method)).toEqual(["setValueForMode"]);
  });
});

// ============================================================================
// The real scripts
// ============================================================================

describe("fake figma — the import's scripts", () => {
  it("runs the create script: a new collection with the set's modes, literal values, then within-batch aliases", async () => {
    const plan: CreatePlan = {
      newCollections: [
        {
          setName: "Brand",
          modes: ["Light", "Dark"],
          variables: [
            {
              key: "Brand::color.alias",
              name: "color/alias",
              resolvedType: "COLOR",
              description: "Points at base",
              values: [
                { modeName: "Light", kind: "alias-pending", targetKey: "Brand::color.base" },
                { modeName: "Dark", kind: "literal", value: blue },
              ],
              scopes: ["TEXT_FILL"],
              codeSyntax: { WEB: "var(--alias)" },
            },
            {
              key: "Brand::color.base",
              name: "color/base",
              resolvedType: "COLOR",
              values: [
                { modeName: "Light", kind: "literal", value: red },
                { modeName: "Dark", kind: "literal", value: white },
              ],
            },
          ],
        },
      ],
      existingCollections: [],
    };
    const fake = createFakeFigma({ variableCollections: [], variables: [] });
    const result = await runScript(fake, buildCreateScript(plan));

    expect(result).toEqual({
      createdCollections: [{ name: "Brand", id: "VariableCollectionId:new:0" }],
      created: 2,
      failed: 0,
      // valuesSet counts literal and alias values: alias's Light alias landed in pass 2.
      results: [
        { key: "Brand::color.alias", name: "color/alias", id: "VariableID:new:0", success: true, valuesSet: 2, valueErrors: [] },
        { key: "Brand::color.base", name: "color/base", id: "VariableID:new:1", success: true, valuesSet: 2, valueErrors: [] },
      ],
      createdIds: { "Brand::color.alias": "VariableID:new:0", "Brand::color.base": "VariableID:new:1" },
    });

    const { variableCollections, variables } = fake.snapshot();
    expect(variableCollections).toEqual([
      {
        id: "VariableCollectionId:new:0",
        name: "Brand",
        modes: [
          { modeId: "new-mode:0", name: "Light" },
          { modeId: "new-mode:1", name: "Dark" },
        ],
        defaultModeId: "new-mode:0",
        variableIds: ["VariableID:new:0", "VariableID:new:1"],
      },
    ]);
    expect(variables).toEqual([
      {
        id: "VariableID:new:0",
        name: "color/alias",
        resolvedType: "COLOR",
        variableCollectionId: "VariableCollectionId:new:0",
        // The alias is set in pass 2, after base exists.
        valuesByMode: { "new-mode:0": { type: "VARIABLE_ALIAS", id: "VariableID:new:1" }, "new-mode:1": blue },
        scopes: ["TEXT_FILL"],
        codeSyntax: { WEB: "var(--alias)" },
        description: "Points at base",
      },
      {
        id: "VariableID:new:1",
        name: "color/base",
        resolvedType: "COLOR",
        variableCollectionId: "VariableCollectionId:new:0",
        valuesByMode: { "new-mode:0": red, "new-mode:1": white },
        scopes: ["ALL_SCOPES"],
        codeSyntax: {},
        description: "",
      },
    ]);
    expect(fake.calls.map((c) => c.method)).toEqual([
      "createVariableCollection",
      "renameMode",
      "addMode",
      "createVariable",
      "setDescription",
      "setScopes",
      "setVariableCodeSyntax",
      "setValueForMode",
      "createVariable",
      "setValueForMode",
      "setValueForMode",
      "setValueForMode",
    ]);
  });

  it("runs the create script into an existing collection by id", async () => {
    const plan: CreatePlan = {
      newCollections: [],
      existingCollections: [
        {
          collectionId: "VariableCollectionId:1:1",
          variables: [
            {
              key: "Theme::color.new",
              name: "color/new",
              resolvedType: "COLOR",
              values: [
                { modeId: "mL", kind: "literal", value: white },
                { modeId: "mD", kind: "alias", targetId: "VariableID:1:10" },
              ],
            },
          ],
        },
      ],
    };
    const fake = createFakeFigma(twoCollections());
    const result = await runScript(fake, buildCreateScript(plan));

    expect(result).toEqual(
      expect.objectContaining({
        createdCollections: [],
        created: 1,
        failed: 0,
        results: [
          { key: "Theme::color.new", name: "color/new", id: "VariableID:new:0", success: true, valuesSet: 2, valueErrors: [] },
        ],
        createdIds: { "Theme::color.new": "VariableID:new:0" },
      }),
    );
    const after = fake.snapshot();
    expect(after.variableCollections[0].variableIds).toEqual(["VariableID:1:10", "VariableID:1:11", "VariableID:new:0"]);
    expect(variableIn(after, "VariableID:new:0")).toEqual(
      expect.objectContaining({
        name: "color/new",
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { mL: white, mD: { type: "VARIABLE_ALIAS", id: "VariableID:1:10" } },
      }),
    );
    // The script found the collection by id, and the lookup isn't a recorded call.
    expect(fake.calls.map((c) => c.method)).toEqual(["createVariable", "setValueForMode", "setValueForMode"]);
    expect(fake.calls[0]).toEqual(
      expect.objectContaining({ collectionId: "VariableCollectionId:1:1", collectionName: "Theme", variableName: "color/new" }),
    );

    // A collection id that matches nothing: the lookup answers null.
    const missing = await runScript(
      fake,
      buildCreateScript({ newCollections: [], existingCollections: [{ ...plan.existingCollections[0], collectionId: "VariableCollectionId:9:9" }] }),
    );
    expect(missing.results).toEqual([
      { key: "Theme::color.new", name: "color/new", success: false, error: "collection not found: VariableCollectionId:9:9" },
    ]);
    expect(fake.calls).toHaveLength(3);
  });

  it("runs the update script: a rename, values in two modes, scopes and code syntax", async () => {
    const updates: VariableUpdate[] = [
      {
        key: "Theme::color.brand",
        variableId: "VariableID:1:10",
        variableName: "color/primary",
        resolvedType: "COLOR",
        newName: "color/brand",
        valuesByMode: { mL: white, mD: { type: "VARIABLE_ALIAS", id: "VariableID:1:11" } },
        scopes: ["TEXT_FILL", "STROKE_COLOR"],
        codeSyntax: { set: { WEB: "var(--brand)" }, remove: ["ANDROID"] },
      },
    ];
    const fake = createFakeFigma(twoCollections());
    const result = await runScript(fake, buildUpdateScript(updates));

    expect(result).toEqual({
      applied: 1,
      failed: 0,
      results: [{ key: "Theme::color.brand", id: "VariableID:1:10", name: "color/brand", success: true, appliedModes: 2 }],
    });
    const primary = variableIn(fake.snapshot(), "VariableID:1:10")!;
    expect(primary.name).toBe("color/brand");
    expect(primary.valuesByMode).toEqual({ mL: white, mD: { type: "VARIABLE_ALIAS", id: "VariableID:1:11" } });
    expect([...primary.scopes].sort()).toEqual(["STROKE_COLOR", "TEXT_FILL"]);
    expect(primary.codeSyntax).toEqual({ WEB: "var(--brand)" });

    expect(fake.calls.map((c) => c.method)).toEqual([
      "setName",
      "setValueForMode",
      "setValueForMode",
      "setScopes",
      "setVariableCodeSyntax",
      "removeVariableCodeSyntax",
    ]);
    // Each call names the variable as it was before that call.
    expect(fake.calls[0]).toEqual(expect.objectContaining({ variableName: "color/primary", value: "color/brand" }));
    expect(fake.calls[1]).toEqual(expect.objectContaining({ variableName: "color/brand", modeId: "mL" }));
  });
});

// ============================================================================
// The connector
// ============================================================================

describe("fake figma — figmaConnector", () => {
  const plan: CreatePlan = {
    newCollections: [],
    existingCollections: [
      {
        collectionId: "VariableCollectionId:2:2",
        variables: [
          {
            key: "Other::size.pad",
            name: "size/pad",
            resolvedType: "FLOAT",
            values: [{ modeId: "mO", kind: "literal", value: 12 }],
          },
        ],
      },
    ],
  };
  const script = buildCreateScript(plan);

  it("figmaConnector reads back what a script wrote, deletes through deleteVariable, and records calls", async () => {
    const fake = createFakeFigma(twoCollections());
    const connector = figmaConnector(fake);
    expect(connector.getTargetFile()).toEqual({ fileKey: "FILE", fileName: "Test file" });

    const answer = await connector.executeCodeViaUI(script, 15000);
    expect(answer.success).toBe(true);
    expect(answer.result.createdIds).toEqual({ "Other::size.pad": "VariableID:new:0" });

    const read = await connector.readVariables("FILE");
    expect(read.success).toBe(true);
    expect(read.variables.find((v: any) => v.id === "VariableID:new:0")).toEqual(
      expect.objectContaining({ name: "size/pad", valuesByMode: { mO: 12 } }),
    );

    // DELETE_VARIABLE (code.js): looks the variable up, removes it, answers with its id and name.
    expect(await connector.deleteVariable("VariableID:new:0")).toEqual({
      success: true,
      deleted: { id: "VariableID:new:0", name: "size/pad" },
    });
    expect(await connector.deleteVariable("VariableID:new:0")).toEqual({
      success: false,
      error: "Variable not found: VariableID:new:0",
    });
    const reread = await connector.readVariables();
    expect(reread.variables.map((v: any) => v.id)).toEqual(["VariableID:1:10", "VariableID:1:11", "VariableID:2:20"]);
    expect(reread.variableCollections[1].variableIds).toEqual(["VariableID:2:20"]);

    expect(connector.calls.map((c) => c.type)).toEqual(["create", "delete", "delete"]);
    expect(connector.calls[0]).toEqual({ type: "create", detail: plan, script });
    expect(connector.calls[1].detail).toBe("VariableID:new:0");
    expect(connector.reads).toEqual(["FILE", undefined]);
    expect(fake.calls.map((c) => c.method)).toEqual(["createVariable", "setValueForMode", "removeVariable"]);

    // failDelete resolves a failure, rejectDelete rejects: neither deletes.
    const refusing = figmaConnector(fake, {
      failDelete: (id) => (id === "VariableID:1:10" ? "DELETE_VARIABLE request timed out after 15000ms" : undefined),
      rejectDelete: (id) => (id === "VariableID:1:11" ? "Connection replaced by same file reconnection" : undefined),
    });
    expect(await refusing.deleteVariable("VariableID:1:10")).toEqual({
      success: false,
      error: "DELETE_VARIABLE request timed out after 15000ms",
    });
    await expect(refusing.deleteVariable("VariableID:1:11")).rejects.toThrow("Connection replaced by same file reconnection");
    expect(fake.snapshot().variables.map((v) => v.id)).toEqual(["VariableID:1:10", "VariableID:1:11", "VariableID:2:20"]);
    expect(refusing.calls.map((c) => c.type)).toEqual(["delete", "delete"]);
  });

  it("landThenReject writes, then rejects; rejectExec rejects without writing", async () => {
    const late = createFakeFigma(twoCollections());
    const lateConnector = figmaConnector(late, {
      landThenReject: (s) => (s.includes("const plan = ") ? "WebSocket command EXECUTE_CODE timed out after 32000ms" : undefined),
    });
    await expect(lateConnector.executeCodeViaUI(script)).rejects.toThrow("WebSocket command EXECUTE_CODE timed out after 32000ms");
    expect(late.snapshot().variables.map((v) => v.id)).toContain("VariableID:new:0");
    expect(lateConnector.calls.map((c) => c.type)).toEqual(["create"]);

    const never = createFakeFigma(twoCollections());
    const rejecting = figmaConnector(never, { rejectExec: () => "WebSocket command EXECUTE_CODE timed out after 32000ms" });
    await expect(rejecting.executeCodeViaUI(script)).rejects.toThrow("timed out");
    expect(never.snapshot()).toEqual(createFakeFigma(twoCollections()).snapshot());
    expect(never.calls).toEqual([]);
    expect(rejecting.calls.map((c) => c.type)).toEqual(["create"]);

    // failExec resolves a failure without running the script either.
    const failing = figmaConnector(never, { failExec: () => "Error: Execution timed out after 30000ms" });
    expect(await failing.executeCodeViaUI(script)).toEqual({ success: false, error: "Error: Execution timed out after 30000ms" });
    expect(never.calls).toEqual([]);
  });
});
