/**
 * How the import counts the variables it creates (#61), and the shape of
 * every apply error.
 *
 * #59's rule, applied on the server (decision 4): a created variable none of
 * whose values could be set counts as failed, and its id is kept in
 * applyResult.createdButFailed; one with any value set counts as created,
 * with each mode that wasn't set in applyResult.errors. Each error names its
 * phase and, where known, its token key, variable id and mode apart
 * (decision 5).
 *
 * The import runs against a fake figma that keeps what's written, so each
 * test can check what landed. Token files are made as export makes them,
 * then edited.
 */

import { applyDeletes } from "../src/core/tokens/apply.js";
import type { TokenDocument } from "../src/core/tokens/index.js";
import {
  createFakeFigma,
  figmaConnector,
  isVariableAlias,
  type FakeCall,
  type FakeFigma,
  type FigmaConnectorOptions,
  type FigmaState,
} from "./helpers/fake-figma";
import { captureImportHandler, edit, exportFrom, runImportRaw } from "./helpers/token-bridge";

// ============================================================================
// Fixtures
// ============================================================================

const white = { r: 1, g: 1, b: 1, a: 1 }; // #FFFFFF, and a new COLOR variable's value in every mode
const black = { r: 0, g: 0, b: 0, a: 1 }; // #000000

/** The counted error for a created variable none of whose values could be set. */
const NO_VALUE_SET = "Created, but none of its values could be set, so it holds Figma's default in every mode.";

/** The target file: Theme (Light mL, Dark mD) with color.bg (1:10, white/black) and color.fg (1:11, black/white). */
function themeState(): FigmaState {
  return {
    variableCollections: [
      {
        id: "VariableCollectionId:1:1",
        name: "Theme",
        modes: [
          { modeId: "mL", name: "Light" },
          { modeId: "mD", name: "Dark" },
        ],
        variableIds: ["VariableID:1:10", "VariableID:1:11"],
      },
    ],
    variables: [
      {
        id: "VariableID:1:10",
        name: "color/bg",
        resolvedType: "COLOR" as const,
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { mL: white, mD: black },
      },
      {
        id: "VariableID:1:11",
        name: "color/fg",
        resolvedType: "COLOR" as const,
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { mL: black, mD: white },
      },
    ],
  };
}

/** A two-mode colour token as export writes one: Light in `$value`, Dark in the extension's `modes`. */
const twoModes = (light: string, dark: string) => ({
  $type: "color",
  $value: light,
  $extensions: { "figma-console-mcp": { primaryMode: "Light", modes: { Dark: dark } } },
});

/** A one-mode colour token: its mode is "Default". */
const oneMode = (value: string) => ({ $type: "color", $value: value });

/** `state`'s export (themeState's by default), edited by `change`. */
function tokenFile(change: (doc: any) => void, state: FigmaState = themeState()): string {
  return edit(exportFrom(state, "FILE")[0].content, change);
}

/** Imports `payload` into a fake over `state` (themeState by default) that keeps what's written. */
async function importInto(
  payload: string,
  opts: {
    state?: FigmaState;
    throwOn?: (call: FakeCall) => string | undefined;
    strategy?: string;
    connector?: FigmaConnectorOptions;
  } = {},
) {
  const fake = createFakeFigma(opts.state ?? themeState(), { throwOn: opts.throwOn });
  const connector = figmaConnector(fake, opts.connector);
  const { res, body } = await runImportRaw(captureImportHandler(connector), {
    payload,
    dryRun: false,
    strategy: opts.strategy ?? "merge",
  });
  return { res, body, fake, connector };
}

/** The variable `name` in the collection `collectionName`, as the fake holds it now. */
function variableIn(fake: FakeFigma, collectionName: string, name: string): any {
  const { variableCollections, variables } = fake.snapshot();
  const collection = variableCollections.find((c) => c.name === collectionName);
  return variables.find((v) => v.variableCollectionId === collection?.id && v.name === name);
}

/** The first mode of the collection `collectionName`: a new one-mode collection's only mode. */
function firstModeOf(fake: FakeFigma, collectionName: string): string {
  return fake.snapshot().variableCollections.find((c) => c.name === collectionName)!.modes[0].modeId;
}

/** throwOn: setting an alias on any of these variables throws "boom-alias". */
const failAliasOn =
  (...names: string[]) =>
  (call: FakeCall): string | undefined =>
    call.method === "setValueForMode" && isVariableAlias(call.value) && names.includes(call.variableName!)
      ? "boom-alias"
      : undefined;

/** Every error's variableId, where it has one, is a Figma variable id. */
function expectIdsOnly(errors: any[]): void {
  for (const e of errors) {
    if ("variableId" in e) expect(e.variableId).toMatch(/^VariableID:/);
  }
}

// ============================================================================
// #59's rule
// ============================================================================

describe("figma_import_tokens counts created variables by #59's rule (#61)", () => {
  it("an alias-only variable whose alias landed counts as created", async () => {
    const payload = tokenFile((doc) => {
      doc.Brand = { color: { alias: oneMode("{theme.color.bg}") } };
    });
    const { res, body, fake } = await importInto(payload);

    expect(res.isError).toBeUndefined();
    expect(body.applyResult).toEqual(expect.objectContaining({ created: 1, failed: 0, createdButFailed: [], errors: [] }));
    expect(variableIn(fake, "Brand", "color/alias").valuesByMode).toEqual({
      [firstModeOf(fake, "Brand")]: { type: "VARIABLE_ALIAS", id: "VariableID:1:10" },
    });
  });

  it("an alias-only variable whose alias failed counts as failed, with its id and the failed mode", async () => {
    const payload = tokenFile((doc) => {
      doc.Brand = { color: { alias: oneMode("{theme.color.bg}") } };
    });
    const { body, fake } = await importInto(payload, { throwOn: failAliasOn("color/alias") });

    expect(body.applyResult).toEqual(expect.objectContaining({ created: 0, failed: 1 }));
    // It's still in the file, at Figma's default.
    const alias = variableIn(fake, "Brand", "color/alias");
    const mode = firstModeOf(fake, "Brand");
    expect(alias.valuesByMode).toEqual({ [mode]: white });
    expect(body.applyResult.createdButFailed).toEqual([{ key: "Brand::color.alias", variableId: alias.id }]);
    expect(body.applyResult.errors).toEqual([
      { phase: "create", key: "Brand::color.alias", variableId: alias.id, error: NO_VALUE_SET },
      {
        phase: "create",
        key: "Brand::color.alias",
        variableId: alias.id,
        modeId: mode,
        error: expect.stringContaining("alias"),
      },
    ]);
  });

  it("a variable with a literal mode set and its alias mode failed counts as created, naming the alias's mode", async () => {
    // Review Focus 2.
    const payload = tokenFile((doc) => {
      doc.theme.color.mixed = twoModes("#FF00FF", "{theme.color.bg}");
    });
    const { res, body, fake } = await importInto(payload, { throwOn: failAliasOn("color/mixed") });

    expect(res.isError).toBeUndefined();
    expect(body.applyResult).toEqual(expect.objectContaining({ created: 1, failed: 0, createdButFailed: [] }));
    const mixed = variableIn(fake, "Theme", "color/mixed");
    expect(mixed.valuesByMode).toEqual({ mL: { r: 1, g: 0, b: 1, a: 1 }, mD: white });
    expect(body.applyResult.errors).toEqual([
      { phase: "create", key: "Theme::color.mixed", variableId: mixed.id, modeId: "mD", error: "alias: boom-alias" },
    ]);
  });

  it("a variable whose literal writes all failed counts as failed, with its id and each mode", async () => {
    const payload = tokenFile((doc) => {
      doc.theme.color.both = twoModes("#111111", "#222222");
    });
    const { body, fake } = await importInto(payload, {
      throwOn: (call) =>
        call.method === "setValueForMode" && call.variableName === "color/both" ? "boom-value" : undefined,
    });

    expect(body.applyResult).toEqual(expect.objectContaining({ created: 0, failed: 1 }));
    const both = variableIn(fake, "Theme", "color/both");
    expect(both.valuesByMode).toEqual({ mL: white, mD: white });
    expect(body.applyResult.createdButFailed).toEqual([{ key: "Theme::color.both", variableId: both.id }]);
    expect(body.applyResult.errors).toEqual([
      { phase: "create", key: "Theme::color.both", variableId: both.id, error: NO_VALUE_SET },
      { phase: "create", key: "Theme::color.both", variableId: both.id, modeId: "mL", error: "mode mL: boom-value" },
      { phase: "create", key: "Theme::color.both", variableId: both.id, modeId: "mD", error: "mode mD: boom-value" },
    ]);
  });

  it("a variable with one of two literal writes failed counts as created, naming the failed mode", async () => {
    const payload = tokenFile((doc) => {
      doc.theme.color.both = twoModes("#111111", "#222222");
    });
    const { res, body, fake } = await importInto(payload, {
      throwOn: (call) =>
        call.method === "setValueForMode" && call.variableName === "color/both" && call.modeId === "mD"
          ? "boom-value"
          : undefined,
    });

    expect(res.isError).toBeUndefined();
    expect(body.applyResult).toEqual(expect.objectContaining({ created: 1, failed: 0, createdButFailed: [] }));
    const both = variableIn(fake, "Theme", "color/both");
    expect(body.applyResult.errors).toEqual([
      { phase: "create", key: "Theme::color.both", variableId: both.id, modeId: "mD", error: "mode mD: boom-value" },
    ]);
  });

  it("an alias whose target wasn't created fails its variable, naming the target and the mode", async () => {
    const payload = tokenFile((doc) => {
      doc.Brand = { color: { base: oneMode("#FF00FF"), alias: oneMode("{brand.color.base}") } };
    });
    const { body, fake } = await importInto(payload, {
      throwOn: (call) =>
        call.method === "createVariable" && call.variableName === "color/base" ? "boom-create" : undefined,
    });

    expect(body.applyResult).toEqual(expect.objectContaining({ created: 0, failed: 2 }));
    expect(variableIn(fake, "Brand", "color/base")).toBeUndefined();
    const alias = variableIn(fake, "Brand", "color/alias");
    expect(body.applyResult.createdButFailed).toEqual([{ key: "Brand::color.alias", variableId: alias.id }]);
    expect(body.applyResult.errors).toContainEqual({ phase: "create", key: "Brand::color.base", error: "boom-create" });
    expect(body.applyResult.errors).toContainEqual({
      phase: "create",
      key: "Brand::color.alias",
      variableId: alias.id,
      modeId: firstModeOf(fake, "Brand"),
      error: "alias target was not created: Brand::color.base",
    });
  });

  it("a variable whose values were all skipped while planning counts as failed, with its id", async () => {
    // Review Focus 3: ghost's only value is an unresolvable reference, and
    // elsewhere's only value is in a mode Theme doesn't have. Each is sent
    // with no values, so it holds Figma's default.
    const payload = tokenFile((doc) => {
      doc.Brand = { color: { ghost: oneMode("{nowhere.to.be.found}") } };
      doc.theme.color.elsewhere = oneMode("#123456");
    });
    const { body, fake } = await importInto(payload);

    expect(body.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Skipped Brand::color.ghost (mode "Default") — alias reference "{nowhere.to.be.found}"'),
        expect.stringContaining('Cannot set Theme::color.elsewhere (mode "Default") — mode not found'),
      ]),
    );
    expect(body.applyResult).toEqual(expect.objectContaining({ created: 0, failed: 2 }));
    const ghost = variableIn(fake, "Brand", "color/ghost");
    const elsewhere = variableIn(fake, "Theme", "color/elsewhere");
    expect(ghost.valuesByMode).toEqual({ [firstModeOf(fake, "Brand")]: white });
    expect(elsewhere.valuesByMode).toEqual({ mL: white, mD: white });
    expect(body.applyResult.createdButFailed).toEqual(
      expect.arrayContaining([
        { key: "Brand::color.ghost", variableId: ghost.id },
        { key: "Theme::color.elsewhere", variableId: elsewhere.id },
      ]),
    );
    expect(body.applyResult.errors).toEqual(
      expect.arrayContaining([
        { phase: "create", key: "Brand::color.ghost", variableId: ghost.id, error: NO_VALUE_SET },
        { phase: "create", key: "Theme::color.elsewhere", variableId: elsewhere.id, error: NO_VALUE_SET },
      ]),
    );
    expect(body.applyResult.errors).toHaveLength(2);
  });

  it("a variable that threw after createVariable counts as failed, with its id, and can still be an alias target", async () => {
    const payload = tokenFile((doc) => {
      doc.theme.color.described = { ...twoModes("#111111", "#222222"), $description: "Has one" };
      doc.theme.color.pointer = twoModes("{theme.color.described}", "#333333");
    });
    const { body, fake } = await importInto(payload, {
      throwOn: (call) => (call.method === "setDescription" ? "boom-description" : undefined),
    });

    expect(body.applyResult).toEqual(expect.objectContaining({ created: 1, failed: 1 }));
    const described = variableIn(fake, "Theme", "color/described");
    expect(described).toBeDefined();
    expect(body.applyResult.createdButFailed).toEqual([{ key: "Theme::color.described", variableId: described.id }]);
    expect(body.applyResult.errors).toEqual([
      { phase: "create", key: "Theme::color.described", variableId: described.id, error: "boom-description" },
    ]);
    // The script records the id before the description write, so pointer's alias still lands on it.
    expect(variableIn(fake, "Theme", "color/pointer").valuesByMode.mL).toEqual({
      type: "VARIABLE_ALIAS",
      id: described.id,
    });
  });

  it("an update can alias a created-but-failed variable: the reference resolves to that variable's id", async () => {
    const payload = tokenFile((doc) => {
      doc.Brand = { color: { alias: oneMode("{theme.color.bg}") } };
      doc.theme.color.fg.$value = "{brand.color.alias}";
    });
    const { res, body, fake } = await importInto(payload, { throwOn: failAliasOn("color/alias") });

    expect(res.isError).toBeUndefined();
    const alias = variableIn(fake, "Brand", "color/alias");
    expect(body.applyResult).toEqual(
      expect.objectContaining({
        created: 0,
        applied: 1,
        failed: 1,
        createdButFailed: [{ key: "Brand::color.alias", variableId: alias.id }],
      }),
    );
    expect(variableIn(fake, "Theme", "color/fg").valuesByMode).toEqual({
      mL: { type: "VARIABLE_ALIAS", id: alias.id },
      mD: white,
    });
  });

  it("a collection lookup that throws fails only that collection's variables, and the new collection's results and aliases come back", async () => {
    // themeState plus a second existing collection, Accent (one mode, a1).
    const state = themeState();
    state.variableCollections.push({
      id: "VariableCollectionId:2:2",
      name: "Accent",
      modes: [{ modeId: "a1", name: "Default" }],
      variableIds: ["VariableID:2:20"],
    });
    state.variables.push({
      id: "VariableID:2:20",
      name: "color/ink",
      resolvedType: "COLOR" as const,
      variableCollectionId: "VariableCollectionId:2:2",
      valuesByMode: { a1: black },
    });
    const payload = tokenFile((doc) => {
      doc.theme.color.brandnew = twoModes("#111111", "#222222");
      doc.accent.color.extra = oneMode("#ABCDEF");
      doc.Brand = { color: { base: oneMode("#FF00FF"), alias: oneMode("{brand.color.base}") } };
    }, state);
    const { res, body, fake, connector } = await importInto(payload, {
      state,
      throwOn: (call) =>
        call.method === "getVariableCollectionByIdAsync" && call.collectionId === "VariableCollectionId:2:2"
          ? "boom-lookup"
          : undefined,
    });

    // Accent's group, whose lookup throws, comes before Theme's.
    const plan = connector.calls.find((c) => c.type === "create")!.detail;
    expect(plan.existingCollections.map((g: any) => g.collectionId)).toEqual([
      "VariableCollectionId:2:2",
      "VariableCollectionId:1:1",
    ]);
    expect(res.isError).toBeUndefined();
    const brand = fake.snapshot().variableCollections.find((c) => c.name === "Brand")!;
    expect(body.applyResult).toEqual(
      expect.objectContaining({
        created: 3,
        createdCollections: 1,
        failed: 1,
        createdButFailed: [],
        newCollections: [{ name: "Brand", id: brand.id }],
      }),
    );
    expect(body.applyResult.errors).toEqual([
      { phase: "create", key: "Accent::color.extra", error: expect.stringContaining("boom-lookup") },
    ]);
    expect(variableIn(fake, "Accent", "color/extra")).toBeUndefined();
    // The group after the one that threw still ran.
    expect(variableIn(fake, "Theme", "color/brandnew").valuesByMode).toEqual({
      mL: { r: 0x11 / 255, g: 0x11 / 255, b: 0x11 / 255, a: 1 },
      mD: { r: 0x22 / 255, g: 0x22 / 255, b: 0x22 / 255, a: 1 },
    });
    const base = variableIn(fake, "Brand", "color/base");
    expect(variableIn(fake, "Brand", "color/alias").valuesByMode).toEqual({
      [brand.modes[0].modeId]: { type: "VARIABLE_ALIAS", id: base.id },
    });
  });

  it("more than 10 failed creates keep every id, while errors keeps 10 and the note says so", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `a${i + 1}`);
    const payload = tokenFile((doc) => {
      doc.Brand = { color: Object.fromEntries(names.map((n) => [n, oneMode("{theme.color.bg}")])) };
    });
    const { body, fake } = await importInto(payload, { throwOn: failAliasOn(...names.map((n) => `color/${n}`)) });

    expect(body.applyResult).toEqual(expect.objectContaining({ created: 0, failed: 12 }));
    const byKey = (a: { key: string }, b: { key: string }) => a.key.localeCompare(b.key);
    expect([...body.applyResult.createdButFailed].sort(byKey)).toEqual(
      names.map((n) => ({ key: `Brand::color.${n}`, variableId: variableIn(fake, "Brand", `color/${n}`).id })).sort(byKey),
    );
    // Each one has its counted error, then its alias's value error, so the
    // 10 shown are five such pairs.
    expect(body.applyNote).toContain("applyResult.errors shows the first 10 of 24.");
    const errors = body.applyResult.errors;
    expect(errors).toHaveLength(10);
    for (let i = 0; i < 10; i += 2) {
      const { key, variableId } = errors[i];
      expect(errors[i]).toEqual({ phase: "create", key, variableId, error: NO_VALUE_SET });
      expect(errors[i + 1]).toEqual({
        phase: "create",
        key,
        variableId,
        modeId: firstModeOf(fake, "Brand"),
        error: "alias: boom-alias",
      });
    }
  });

  it("a created-but-failed variable's reason follows its error, inside the first 10, however many updates failed", async () => {
    // themeState plus ten more Theme variables, u1–u10, each of whose updates fails.
    const state = themeState();
    const updated = Array.from({ length: 10 }, (_, i) => `u${i + 1}`);
    for (const [i, name] of updated.entries()) {
      const id = `VariableID:1:${20 + i}`;
      state.variableCollections[0].variableIds.push(id);
      state.variables.push({
        id,
        name: `color/${name}`,
        resolvedType: "COLOR" as const,
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { mL: white, mD: black },
      });
    }
    const payload = tokenFile((doc) => {
      for (const name of updated) doc.theme.color[name].$value = "#123456";
      doc.Brand = { color: { alias: oneMode("{theme.color.bg}") } };
    }, state);
    const { body, fake } = await importInto(payload, {
      state,
      throwOn: (call) =>
        call.method === "setValueForMode" && updated.some((n) => call.variableName === `color/${n}`)
          ? "boom-update"
          : failAliasOn("color/alias")(call),
    });

    expect(body.applyResult).toEqual(expect.objectContaining({ created: 0, applied: 0, failed: 11 }));
    expect(body.applyNote).toContain("applyResult.errors shows the first 10 of 12.");
    const alias = variableIn(fake, "Brand", "color/alias");
    const errors = body.applyResult.errors;
    expect(errors).toHaveLength(10);
    expect(errors.slice(0, 2)).toEqual([
      { phase: "create", key: "Brand::color.alias", variableId: alias.id, error: NO_VALUE_SET },
      {
        phase: "create",
        key: "Brand::color.alias",
        variableId: alias.id,
        modeId: firstModeOf(fake, "Brand"),
        error: "alias: boom-alias",
      },
    ]);
    for (const e of errors.slice(2)) expect(e).toEqual(expect.objectContaining({ phase: "update", error: "boom-update" }));
  });

  it("an apply whose creates all exist without values is an error, and the note says they exist", async () => {
    const payload = tokenFile((doc) => {
      doc.theme.color.one = twoModes("{theme.color.bg}", "{theme.color.fg}");
      doc.theme.color.two = twoModes("{theme.color.fg}", "{theme.color.bg}");
    });
    const { res, body, fake } = await importInto(payload, { throwOn: failAliasOn("color/one", "color/two") });

    expect(res.isError).toBe(true);
    expect(body.success).toBe(false);
    expect(body.applyResult).toEqual(expect.objectContaining({ created: 0, failed: 2 }));
    expect(body.applyResult.createdButFailed).toEqual(
      expect.arrayContaining([
        { key: "Theme::color.one", variableId: variableIn(fake, "Theme", "color/one").id },
        { key: "Theme::color.two", variableId: variableIn(fake, "Theme", "color/two").id },
      ]),
    );
    expect(body.applyNote).toContain(
      "2 variable(s) were created, but none of their values could be set, so they hold Figma's defaults: their ids are in applyResult.createdButFailed, and applyResult.errors and warnings say why.",
    );
    expect(body.applyNote).toContain("dryRun: true");
    expect(body.applyNote).not.toContain("errors shows the first");
    expect(body.applyNote).not.toContain("  ");
  });
});

// ============================================================================
// A new collection whose modes failed and whose removal failed too (#89)
// ============================================================================

const ADD_MODE_FAILS = "in addMode: Limited to 1 modes only";

/** throwOn: addMode throws for each set named, and removeCollection for each of `unremovable`. */
const failModesOn =
  (sets: string[], unremovable: string[]) =>
  (call: FakeCall): string | undefined =>
    call.method === "addMode" && sets.includes(call.collectionName!)
      ? ADD_MODE_FAILS
      : call.method === "removeCollection" && unremovable.includes(call.collectionName!)
        ? "in remove: boom"
        : undefined;

describe("figma_import_tokens says when a new collection couldn't be rolled back (#89)", () => {
  const brandFile = (change: (doc: any) => void = () => {}) =>
    tokenFile((doc) => {
      doc.Brand = { color: { base: twoModes("#FF00FF", "#00FF00") } };
      change(doc);
    });

  it("lists the collection with its id and the removal's error, and tells the user to delete it", async () => {
    const { body, fake } = await importInto(brandFile(), { throwOn: failModesOn(["Brand"], ["Brand"]) });

    const brand = fake.snapshot().variableCollections.find((c) => c.name === "Brand")!;
    expect(body.applyResult.rollbackFailed).toEqual([{ name: "Brand", id: brand.id, error: "in remove: boom" }]);
    expect(body.applyResult.errors).toContainEqual({
      phase: "create",
      key: "Brand::color.base",
      error:
        'collection "Brand" creation failed: ' +
        ADD_MODE_FAILS +
        ' — and removing the collection failed (in remove: boom), so collection "Brand" may still be in the file',
    });
    expect(body.applyResult.newCollections).toEqual([]);
    expect(brand.variableIds).toEqual([]);
    expect(body.applyNote).toContain("couldn't be rolled back");
    expect(body.applyNote).toContain('"Brand"');
    expect(body.applyNote).toContain("figma_delete_variable_collection");
    expect(body.applyNote).toContain(body.file.fileKey);
    expect(body.success).toBe(false);
  });

  it("warns beside writes that landed, where the still-in-the-file sentence doesn't", async () => {
    const payload = brandFile((doc) => {
      doc.theme.color.bg.$value = "#123456";
    });
    const { body } = await importInto(payload, { throwOn: failModesOn(["Brand"], ["Brand"]) });

    expect(body.success).toBe(true);
    expect(body.applyResult.applied).toBeGreaterThanOrEqual(1);
    expect(body.applyResult.rollbackFailed.map((c: any) => c.name)).toEqual(["Brand"]);
    expect(body.applyNote).toContain("couldn't be rolled back");
    expect(body.applyNote).not.toContain("New collection(s) still in the file");
  });

  it("lists every collection past the error cap, which cuts only the errors", async () => {
    const payload = tokenFile((doc) => {
      doc.Brand = { color: {} };
      for (let i = 0; i < 11; i++) doc.Brand.color["t" + String(i).padStart(2, "0")] = twoModes("#FF00FF", "#00FF00");
      doc.Accent = { color: { base: twoModes("#FF0000", "#0000FF") } };
    });
    const { body } = await importInto(payload, { throwOn: failModesOn(["Brand", "Accent"], ["Brand", "Accent"]) });

    expect(body.applyResult.errors).toHaveLength(10);
    expect(body.applyResult.errors.every((e: any) => e.key.startsWith("Brand::"))).toBe(true);
    expect(body.applyNote).toContain("applyResult.errors shows the first 10 of 12.");
    expect(body.applyResult.rollbackFailed.map((c: any) => c.name).sort()).toEqual(["Accent", "Brand"]);
    expect(body.applyNote).toContain('"Brand"');
    expect(body.applyNote).toContain('"Accent"');
  });

  it("keeps today's reply when the removal works", async () => {
    const { body, fake } = await importInto(brandFile(), { throwOn: failModesOn(["Brand"], []) });

    expect(body.applyResult).not.toHaveProperty("rollbackFailed");
    expect(body.applyNote).not.toContain("couldn't be rolled back");
    expect(fake.snapshot().variableCollections.find((c) => c.name === "Brand")).toBeUndefined();
    expect(body.applyResult.errors).toContainEqual({
      phase: "create",
      key: "Brand::color.base",
      error: 'collection "Brand" creation failed (partially-created collection rolled back): ' + ADD_MODE_FAILS,
    });
  });

  it("lists only the collection whose removal failed, among three that failed in their own ways", async () => {
    const payload = tokenFile((doc) => {
      doc.Brand = { color: { base: twoModes("#FF00FF", "#00FF00") } };
      doc.Accent = { color: { base: twoModes("#FF0000", "#0000FF") } };
      doc.Extra = { color: { base: twoModes("#111111", "#222222") } };
    });
    const { body } = await importInto(payload, {
      throwOn: (call) =>
        call.method === "createVariableCollection" && call.collectionName === "Extra"
          ? "boom-create"
          : failModesOn(["Brand", "Accent"], ["Brand"])(call),
    });

    expect(body.applyResult.rollbackFailed.map((c: any) => c.name)).toEqual(["Brand"]);
    const errorOf = (key: string) => body.applyResult.errors.find((e: any) => e.key === key).error;
    expect(errorOf("Accent::color.base")).toBe(
      'collection "Accent" creation failed (partially-created collection rolled back): ' + ADD_MODE_FAILS,
    );
    expect(errorOf("Extra::color.base")).toBe('collection "Extra" creation failed: boom-create');
    expect(errorOf("Brand::color.base")).toContain("and removing the collection failed (in remove: boom)");
  });
});

// ============================================================================
// One shape for every apply error (decision 5)
// ============================================================================

describe("figma_import_tokens apply errors", () => {
  it("variableId is only ever an id, in every phase", async () => {
    // A create that fails before the variable exists: key only. An update
    // failure, and a delete failure: key and variableId.
    const payload = tokenFile((doc) => {
      doc.theme.color.bg.$value = "#123456";
      doc.theme.color.fresh = twoModes("#111111", "#222222");
      delete doc.theme.color.fg;
    });
    const { body } = await importInto(payload, {
      strategy: "replace",
      throwOn: (call) => {
        if (call.method === "createVariable" && call.variableName === "color/fresh") return "boom-create";
        if (call.method === "setValueForMode" && call.variableId === "VariableID:1:10") return "boom-update";
        return undefined;
      },
      connector: { failDelete: (id) => (id === "VariableID:1:11" ? "delete refused" : undefined) },
    });
    // replace's deletes wait once a create or update failed.
    expect(body.applyResult.errors).toEqual([
      { phase: "create", key: "Theme::color.fresh", error: "boom-create" },
      { phase: "update", key: "Theme::color.bg", variableId: "VariableID:1:10", error: "boom-update" },
    ]);
    expectIdsOnly(body.applyResult.errors);
    const { body: deleting } = await importInto(payload, {
      strategy: "replace",
      connector: { failDelete: (id) => (id === "VariableID:1:11" ? "delete refused" : undefined) },
    });
    expect(deleting.applyResult.errors).toEqual([
      { phase: "delete", key: "Theme::color.fg", variableId: "VariableID:1:11", error: "delete refused" },
    ]);
    expectIdsOnly(deleting.applyResult.errors);

    // A replace delete with no recorded id: key only. The handler's live
    // snapshot always records ids, so this one calls the delete phase itself.
    const noIds: TokenDocument = {
      sets: [
        {
          name: "Theme",
          modes: ["Light"],
          tokens: [{ path: ["color", "orphan"], type: "color", values: { Light: { literal: "#FFFFFF" } } }],
        },
      ],
    };
    const connector = figmaConnector(createFakeFigma(themeState()));
    const deletes = await applyDeletes(connector, [{ path: "Theme::color.orphan" }], noIds);
    expect(deletes.errors).toEqual([
      { phase: "delete", key: "Theme::color.orphan", error: "no Figma variable ID recorded for this token — cannot delete" },
    ]);
    expect(connector.calls).toEqual([]);

    // A batch failure: neither.
    const batch = await importInto(
      tokenFile((doc) => {
        doc.theme.color.bg.$value = "#123456";
        doc.theme.color.fresh = twoModes("#111111", "#222222");
      }),
      { connector: { failExec: () => "Error: boom-batch" } },
    );
    expect(batch.body.applyResult.errors).toEqual([
      { phase: "create", error: "Error: boom-batch" },
      { phase: "update", error: "Error: boom-batch" },
    ]);
  });
});
