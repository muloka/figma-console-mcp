/**
 * Recorded IDs and values, trusted only from the same file (#86, first half).
 *
 * A token file records, for each token, the Figma variableId it was exported
 * from and its values at export (lastSyncedValue), and for each set its
 * figmaCollectionId. IDs are only unique within one Figma file, so an import
 * trusts them only when the file's recorded figmaFileKey is the file being
 * written to. Recorded values count mode by mode, from the input file that
 * supplies each mode's value.
 */

import { convertFigmaVariablesToDocument, type TokenDocument } from "../src/core/tokens/index.js";
import { parseDtcg } from "../src/core/tokens/parsers/dtcg.js";
import { dropUntrustedRecords } from "../src/core/tokens/records.js";
import { rejectedRecordedIds } from "../src/core/tokens/pairing.js";
import { makeAliasIdResolver, mergeDocuments } from "../src/core/tokens-tools.js";
import { createFakeFigma, figmaConnector } from "./helpers/fake-figma";
import {
  captureImportHandler,
  captureImportHandlerWith,
  edit,
  exportFrom,
  makeMockConnector,
  runImport,
  runImportRaw,
  type FigmaState,
} from "./helpers/token-bridge";

// ============================================================================
// Fixtures
// ============================================================================

const red = { r: 1, g: 0, b: 0, a: 1 };
const blue = { r: 0, g: 0, b: 1, a: 1 };
const white = { r: 1, g: 1, b: 1, a: 1 };
const black = { r: 0, g: 0, b: 0, a: 1 };

/** The target, Figma file "FILE": Theme/color.primary (1:10) and Theme/color.other (1:12). */
function fileState(): FigmaState {
  return {
    variableCollections: [
      {
        id: "VariableCollectionId:1:1",
        name: "Theme",
        modes: [{ modeId: "m1", name: "Default" }],
        variableIds: ["VariableID:1:10", "VariableID:1:12"],
      },
    ],
    variables: [
      {
        id: "VariableID:1:10",
        name: "color/primary",
        resolvedType: "COLOR" as const,
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { m1: red },
      },
      {
        id: "VariableID:1:12",
        name: "color/other",
        resolvedType: "COLOR" as const,
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { m1: blue },
      },
    ],
  };
}

/** One collection with Light and Dark modes: Theme/color.bg (1:10). */
function themedState(dark = black): FigmaState {
  return {
    variableCollections: [
      {
        id: "VariableCollectionId:1:1",
        name: "Theme",
        modes: [
          { modeId: "mL", name: "Light" },
          { modeId: "mD", name: "Dark" },
        ],
        variableIds: ["VariableID:1:10"],
      },
    ],
    variables: [
      {
        id: "VariableID:1:10",
        name: "color/bg",
        resolvedType: "COLOR" as const,
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { mL: white, mD: dark },
      },
    ],
  };
}

const parse = (content: string): TokenDocument => parseDtcg({ payload: content }).document;

/** The target's export, with color.other renamed in code to color.renamed (it keeps variableId 1:12). */
function renamedExport(recordedKey: string): string {
  return edit(exportFrom(fileState(), recordedKey)[0].content, (doc) => {
    doc.theme.color.renamed = doc.theme.color.other;
    delete doc.theme.color.other;
  });
}

/** As renamedExport, with color.other renamed to color.gone and color.primary pointed at it. */
function aliasExport(recordedKey: string): string {
  return edit(exportFrom(fileState(), recordedKey)[0].content, (doc) => {
    doc.theme.color.gone = doc.theme.color.other;
    delete doc.theme.color.other;
    doc.theme.color.primary.$value = "{theme.color.gone}";
  });
}

const mcp = (token: any) => token?.extensions?.["figma-console-mcp"];
const tokenAt = (doc: TokenDocument, set: string, path: string) =>
  doc.sets.find((s) => s.name === set)?.tokens.find((t) => t.path.join(".") === path);
const updatesOf = (calls: Array<{ type: string; detail: any }>) =>
  calls.filter((c) => c.type === "update").flatMap((c) => c.detail);
const createsOf = (calls: Array<{ type: string; detail: any }>) =>
  calls.filter((c) => c.type === "create").map((c) => c.detail);
const recordsWarnings = (body: any) =>
  body.warnings.filter((w: string) => /exported from another Figma file/.test(w));

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

// ============================================================================
// dropUntrustedRecords (unit)
// ============================================================================

describe("dropUntrustedRecords", () => {
  /** FILE's state with scopes and code syntax on primary, so the kept fields show. */
  function richState(): FigmaState {
    const state = fileState();
    Object.assign(state.variables[0], { scopes: ["FILL_COLOR"], codeSyntax: { WEB: "var(--primary)" } });
    return state;
  }

  it("drops IDs and last-export values from a document recorded from another file", () => {
    const doc = parse(exportFrom(richState(), "OTHER")[0].content);
    // The fixture really does carry every recorded field.
    expect(mcp(tokenAt(doc, "Theme", "color.primary"))).toEqual(
      expect.objectContaining({
        variableId: "VariableID:1:10",
        collectionId: "VariableCollectionId:1:1",
        lastSyncedValue: { Default: { literal: "#FF0000" } },
        lastSyncedAt: expect.any(String),
      }),
    );
    expect(doc.sets[0].meta?.figmaCollectionId).toBe("VariableCollectionId:1:1");

    const result = dropUntrustedRecords(doc, "FILE");
    expect(result.trusted).toBe(false);
    expect(result.recordedFileKey).toBe("OTHER");
    expect(result.droppedLibraryAliases).toEqual([]);
    const primary = tokenAt(result.document, "Theme", "color.primary")!;
    expect(mcp(primary)).toEqual({
      figmaResolvedType: "COLOR",
      scopes: ["FILL_COLOR"],
      codeSyntax: { WEB: "var(--primary)" },
    });
    expect(primary.values).toEqual({ Default: { literal: "#FF0000" } });
    // color.other kept only figmaResolvedType.
    expect(mcp(tokenAt(result.document, "Theme", "color.other"))).toEqual({ figmaResolvedType: "COLOR" });
    expect(result.document.sets[0].meta?.figmaCollectionId).toBeUndefined();
    expect(result.document.meta?.figmaFileKey).toBe("OTHER");
  });

  it("returns a document recorded from the target with its IDs", () => {
    const doc = parse(exportFrom(richState(), "FILE")[0].content);
    const result = dropUntrustedRecords(doc, "FILE");
    expect(result.trusted).toBe(true);
    expect(result.recordedFileKey).toBe("FILE");
    expect(result.droppedLibraryAliases).toEqual([]);
    expect(result.document).toEqual(doc);
  });

  it("returns a document with no record with its IDs, trusted: true, recordedFileKey: null", () => {
    const doc = parse(exportFrom(richState(), undefined)[0].content);
    expect(doc.meta?.figmaFileKey).toBeUndefined();
    const result = dropUntrustedRecords(doc, "FILE");
    expect(result).toEqual({ document: doc, recordedFileKey: null, trusted: true, droppedLibraryAliases: [] });
    expect(mcp(tokenAt(result.document, "Theme", "color.primary")).variableId).toBe("VariableID:1:10");
  });

  it("cuts every document's recorded values to the modes each token supplies", () => {
    for (const key of ["FILE", undefined]) {
      const [light, dark] = exportFrom(themedState(), key, { splitByMode: true });
      expect(light.path).toBe("light.tokens.json");
      expect(dark.path).toBe("dark.tokens.json");
      const lightDoc = parse(light.content);
      // A split file supplies one mode but carries the whole recorded map.
      expect(Object.keys(tokenAt(lightDoc, "Theme", "color.bg")!.values)).toEqual(["Light"]);
      expect(mcp(tokenAt(lightDoc, "Theme", "color.bg")).lastSyncedValue).toEqual({
        Light: { literal: "#FFFFFF" },
        Dark: { literal: "#000000" },
      });

      const result = dropUntrustedRecords(lightDoc, "FILE");
      expect(result.trusted).toBe(true);
      const bg = tokenAt(result.document, "Theme", "color.bg")!;
      expect(mcp(bg).lastSyncedValue).toEqual({ Light: { literal: "#FFFFFF" } });
      expect(mcp(bg).variableId).toBe("VariableID:1:10");
    }
  });

  it("drops {__library:…} values from a foreign document only, and lists them", () => {
    // Theme (Light/Dark): bg's Dark and all of fg alias variables the export
    // couldn't find (a library's), so the converter wrote {__library:…}.
    const state = themedState();
    state.variables[0].valuesByMode.mD = { type: "VARIABLE_ALIAS", id: "VariableID:9:99" };
    state.variableCollections[0].variableIds.push("VariableID:1:11");
    state.variables.push({
      id: "VariableID:1:11",
      name: "color/fg",
      resolvedType: "COLOR" as const,
      variableCollectionId: "VariableCollectionId:1:1",
      valuesByMode: {
        mL: { type: "VARIABLE_ALIAS", id: "VariableID:9:98" },
        mD: { type: "VARIABLE_ALIAS", id: "VariableID:9:98" },
      },
    });

    const foreign = parse(exportFrom(state, "OTHER")[0].content);
    expect(tokenAt(foreign, "Theme", "color.bg")!.values.Dark).toEqual({ reference: "{__library:VariableID:9:99}" });
    const dropped = dropUntrustedRecords(foreign, "FILE");
    expect(dropped.droppedLibraryAliases).toEqual([
      "Theme::color.bg (Dark)",
      "Theme::color.fg (Light)",
      "Theme::color.fg (Dark)",
    ]);
    expect(tokenAt(dropped.document, "Theme", "color.bg")!.values).toEqual({ Light: { literal: "#FFFFFF" } });
    // A token left with no values is removed.
    expect(tokenAt(dropped.document, "Theme", "color.fg")).toBeUndefined();

    for (const key of ["FILE", undefined]) {
      const kept = dropUntrustedRecords(parse(exportFrom(state, key)[0].content), "FILE");
      expect(kept.droppedLibraryAliases).toEqual([]);
      expect(tokenAt(kept.document, "Theme", "color.bg")!.values.Dark).toEqual({
        reference: "{__library:VariableID:9:99}",
      });
      expect(tokenAt(kept.document, "Theme", "color.fg")!.values).toEqual({
        Light: { reference: "{__library:VariableID:9:98}" },
        Dark: { reference: "{__library:VariableID:9:98}" },
      });
    }
  });

  it("never mutates its input", () => {
    const state = themedState();
    state.variables[0].valuesByMode.mD = { type: "VARIABLE_ALIAS", id: "VariableID:9:99" };
    for (const [file] of [
      exportFrom(state, "OTHER"),
      exportFrom(state, "FILE", { splitByMode: true }),
    ]) {
      const doc = parse(file.content);
      const before = JSON.parse(JSON.stringify(doc));
      deepFreeze(doc);
      const result = dropUntrustedRecords(doc, "FILE");
      expect(doc).toEqual(before);
      expect(result.document).not.toBe(doc);
    }
  });
});

// ============================================================================
// The import handler
// ============================================================================

describe("figma_import_tokens trusts recorded IDs only from the target file", () => {
  it("a recorded variableId from another file doesn't rename the variable it names in this one", async () => {
    const payload = renamedExport("OTHER");
    const dry = await runImport(captureImportHandler(makeMockConnector(fileState())), { payload, dryRun: true });
    expect(dry.diff.summary).toEqual(expect.objectContaining({ toRename: 0, toCreate: 1 }));

    const connector = makeMockConnector(fileState());
    const body = await runImport(captureImportHandler(connector), { payload });
    expect(updatesOf(connector.calls).filter((u: any) => u.newName !== undefined)).toEqual([]);
    const [plan] = createsOf(connector.calls);
    expect(plan.existingCollections).toEqual([
      expect.objectContaining({
        collectionId: "VariableCollectionId:1:1",
        variables: [expect.objectContaining({ name: "color/renamed" })],
      }),
    ]);
    expect(body.applyResult).toEqual(expect.objectContaining({ created: 1, renamed: 0 }));
  });

  it("a file recorded from the target keeps today's ID-matched rename", async () => {
    const connector = makeMockConnector(fileState());
    const body = await runImport(captureImportHandler(connector), { payload: renamedExport("FILE") });
    expect(body.diff.summary).toEqual(expect.objectContaining({ toRename: 1, toCreate: 0 }));
    expect(createsOf(connector.calls)).toEqual([]);
    expect(updatesOf(connector.calls)).toEqual([
      expect.objectContaining({ variableId: "VariableID:1:12", newName: "color/renamed" }),
    ]);
    expect(body.recordsIgnored).toEqual([]);
    expect(recordsWarnings(body)).toEqual([]);
  });

  it("a file recorded from the target's main file, when the target is a branch, is another file", async () => {
    const connector = makeMockConnector(fileState(), { fileKey: "BR" });
    const handler = captureImportHandlerWith(async () => connector);
    const body = await runImport(handler, {
      payload: renamedExport("MAIN"),
      fileKey: "https://www.figma.com/design/MAIN/branch/BR/Name",
    });
    expect(connector.reads).toEqual(["BR"]);
    expect(body.file.fileKey).toBe("BR");
    expect(body.diff.summary).toEqual(expect.objectContaining({ toRename: 0, toCreate: 1 }));
    expect(updatesOf(connector.calls).filter((u: any) => u.newName !== undefined)).toEqual([]);
    expect(body.recordsIgnored).toEqual([{ file: "<inline>", exportedFrom: "MAIN" }]);
  });

  it("an alias doesn't fall back to a recorded ID from another file", async () => {
    // The target, color.gone, is in neither Figma nor this run's creates, so
    // only the recorded-ID fallback could answer.
    const { document: figmaDoc } = convertFigmaVariablesToDocument(
      { collections: fileState().variableCollections, variables: fileState().variables },
      { figmaFileKey: "FILE" },
    );
    const { document } = dropUntrustedRecords(parse(aliasExport("OTHER")), "FILE");
    const resolve = makeAliasIdResolver(figmaDoc, document, new Set(), new Map());
    expect(resolve("{theme.color.gone}")).toBeNull();

    // End to end, color.gone is created and the alias points at the new
    // variable. The fake keeps the create's variable, so the update's alias lands.
    const fake = createFakeFigma(fileState());
    const connector = figmaConnector(fake);
    await runImport(captureImportHandler(connector), { payload: aliasExport("OTHER") });
    const primary = updatesOf(connector.calls).find((u: any) => u.variableId === "VariableID:1:10");
    expect(primary.valuesByMode.m1).toEqual({ type: "VARIABLE_ALIAS", id: "VariableID:new:0" });
    expect(JSON.stringify(connector.calls.map((c) => c.detail))).not.toContain("VariableID:1:12");
    expect(fake.snapshot().variables.find((v) => v.id === "VariableID:1:10").valuesByMode.m1).toEqual({
      type: "VARIABLE_ALIAS",
      id: "VariableID:new:0",
    });
  });

  it("a file from the target keeps the recorded-ID alias fallback", async () => {
    const { document: figmaDoc } = convertFigmaVariablesToDocument(
      { collections: fileState().variableCollections, variables: fileState().variables },
      { figmaFileKey: "FILE" },
    );
    const { document } = dropUntrustedRecords(parse(aliasExport("FILE")), "FILE");
    const resolve = makeAliasIdResolver(figmaDoc, document, new Set(), new Map());
    expect(resolve("{theme.color.gone}")).toEqual({ id: "VariableID:1:12" });

    // End to end, color.other is renamed to color.gone and primary aliases it.
    const connector = makeMockConnector(fileState());
    await runImport(captureImportHandler(connector), { payload: aliasExport("FILE") });
    expect(createsOf(connector.calls)).toEqual([]);
    const updates = updatesOf(connector.calls);
    expect(updates.find((u: any) => u.variableId === "VariableID:1:10").valuesByMode.m1).toEqual({
      type: "VARIABLE_ALIAS",
      id: "VariableID:1:12",
    });
    expect(updates.find((u: any) => u.variableId === "VariableID:1:12").newName).toBe("color/gone");
  });

  it("a new variable doesn't go into the collection a foreign record names", async () => {
    // Another file's "Brand" collection has the id Theme has here.
    const otherState: FigmaState = {
      variableCollections: [
        {
          id: "VariableCollectionId:1:1",
          name: "Brand",
          modes: [{ modeId: "m1", name: "Default" }],
          variableIds: ["VariableID:1:20"],
        },
      ],
      variables: [
        {
          id: "VariableID:1:20",
          name: "color/x",
          resolvedType: "COLOR" as const,
          variableCollectionId: "VariableCollectionId:1:1",
          valuesByMode: { m1: red },
        },
      ],
    };
    const createPlanFor = async (recordedKey: string) => {
      const connector = makeMockConnector(fileState());
      await runImport(captureImportHandler(connector), { payload: exportFrom(otherState, recordedKey)[0].content });
      return createsOf(connector.calls)[0];
    };

    const foreign = await createPlanFor("OTHER");
    expect(foreign.newCollections).toEqual([
      expect.objectContaining({ setName: "Brand", variables: [expect.objectContaining({ name: "color/x" })] }),
    ]);
    expect(foreign.existingCollections).toEqual([]);

    // The same file recorded from the target records the id of the collection now
    // named "Theme", under the set name "Brand": refused, since no collection is
    // named "Brand".
    const connector = makeMockConnector(fileState());
    const { res, body } = await runImportRaw(captureImportHandler(connector), {
      payload: exportFrom(otherState, "FILE")[0].content,
    });
    expect(res.isError).toBe(true);
    expect(body.error).toContain('token set "Brand" records the id of the collection now named "Theme"');
    expect(connector.calls).toEqual([]);
  });

  it("refuses a set whose recorded collection id and name point to different live collections", async () => {
    // Exported when collection 1:1 was called "Brand"; since then it was
    // renamed "Theme", and a new collection took the name "Brand".
    const before: FigmaState = {
      variableCollections: [
        {
          id: "VariableCollectionId:1:1",
          name: "Brand",
          modes: [{ modeId: "m1", name: "Default" }],
          variableIds: ["VariableID:1:20"],
        },
      ],
      variables: [
        {
          id: "VariableID:1:20",
          name: "color/x",
          resolvedType: "COLOR" as const,
          variableCollectionId: "VariableCollectionId:1:1",
          valuesByMode: { m1: red },
        },
      ],
    };
    const now = fileState();
    now.variableCollections.push({
      id: "VariableCollectionId:2:1",
      name: "Brand",
      modes: [{ modeId: "m2", name: "Default" }],
      variableIds: ["VariableID:2:10"],
    });
    now.variables.push({
      id: "VariableID:2:10",
      name: "color/y",
      resolvedType: "COLOR" as const,
      variableCollectionId: "VariableCollectionId:2:1",
      valuesByMode: { m2: blue },
    });

    for (const dryRun of [true, false]) {
      const connector = makeMockConnector(now);
      const { res, body } = await runImportRaw(captureImportHandler(connector), {
        payload: exportFrom(before, "FILE")[0].content,
        dryRun,
      });
      expect(res.isError).toBe(true);
      expect(body.error).toMatch(/^\[figma-console-mcp\] Nothing was imported or changed/);
      expect(body.error).toContain('token set "Brand"');
      expect(body.error).toContain('"Theme" (VariableCollectionId:1:1)');
      expect(body.error).toContain('"Brand" (VariableCollectionId:2:1)');
      expect(body.error).toContain('change the set\'s originalName to "Theme" in the token files');
      expect(body.error).toContain("If it's a copy meant for the collection \"Brand\"");
      expect(connector.calls).toEqual([]);
    }

    // From another file, the id is ignored and the set goes by its name.
    const connector = makeMockConnector(now);
    await runImport(captureImportHandler(connector), { payload: exportFrom(before, "OTHER")[0].content });
    expect(createsOf(connector.calls)[0].existingCollections).toEqual([
      expect.objectContaining({ collectionId: "VariableCollectionId:2:1" }),
    ]);
  });

  it("asks only for a rename when the recorded collection and another one both have the set's name", async () => {
    // Exporting again can't help here: export refuses two collections that
    // share a name, so the only way out is renaming one of them.
    const before: FigmaState = {
      variableCollections: [
        { id: "VariableCollectionId:1:1", name: "Brand", modes: [{ modeId: "m1", name: "Default" }], variableIds: ["VariableID:1:20"] },
      ],
      variables: [
        { id: "VariableID:1:20", name: "color/x", resolvedType: "COLOR" as const, variableCollectionId: "VariableCollectionId:1:1", valuesByMode: { m1: red } },
      ],
    };
    const now: FigmaState = {
      variableCollections: [
        ...before.variableCollections,
        { id: "VariableCollectionId:2:1", name: "Brand", modes: [{ modeId: "m2", name: "Default" }], variableIds: ["VariableID:2:10"] },
      ],
      variables: [
        ...before.variables,
        { id: "VariableID:2:10", name: "color/y", resolvedType: "COLOR" as const, variableCollectionId: "VariableCollectionId:2:1", valuesByMode: { m2: blue } },
      ],
    };
    const connector = makeMockConnector(now);
    const { res, body } = await runImportRaw(captureImportHandler(connector), {
      payload: exportFrom(before, "FILE")[0].content,
    });
    expect(res.isError).toBe(true);
    expect(body.error).toContain('2 live collections are named "Brand" (VariableCollectionId:1:1, VariableCollectionId:2:1)');
    expect(body.error).toMatch(/Rename all but one of them in Figma\.$/);
    expect(body.error).not.toMatch(/export the tokens again/);
    expect(connector.calls).toEqual([]);
  });

  it("lists the ignored files and warns once", async () => {
    const warning =
      "1 token file(s) were exported from another Figma file (OTHER), so their recorded variable and collection IDs and last-export values were ignored. Tokens were matched by collection and path.";
    for (const dryRun of [true, false]) {
      const body = await runImport(captureImportHandler(makeMockConnector(fileState())), {
        payload: renamedExport("OTHER"),
        dryRun,
      });
      expect(body.recordsIgnored).toEqual([{ file: "<inline>", exportedFrom: "OTHER" }]);
      expect(recordsWarnings(body)).toEqual([warning]);
    }

    const content = (key: string) => exportFrom(fileState(), key)[0].content;
    const body = await runImport(captureImportHandler(makeMockConnector(fileState())), {
      files: [
        { path: "a.tokens.json", content: content("OTHER") },
        { path: "b.tokens.json", content: content("FILE") },
        { path: "c.tokens.json", content: content("OTHER2") },
        { path: "d.tokens.json", content: content("OTHER") },
      ],
      dryRun: true,
    });
    expect(body.recordsIgnored).toEqual([
      { file: "a.tokens.json", exportedFrom: "OTHER" },
      { file: "c.tokens.json", exportedFrom: "OTHER2" },
      { file: "d.tokens.json", exportedFrom: "OTHER" },
    ]);
    expect(recordsWarnings(body)).toEqual([
      "3 token file(s) were exported from another Figma file (OTHER, OTHER2), so their recorded variable and collection IDs and last-export values were ignored. Tokens were matched by collection and path.",
    ]);

    // A file with no record is used as it is, and the field is still there.
    const plain = await runImport(captureImportHandler(makeMockConnector(fileState())), {
      payload: exportFrom(fileState(), undefined)[0].content,
      dryRun: true,
    });
    expect(plain.recordsIgnored).toEqual([]);
    expect(recordsWarnings(plain)).toEqual([]);
  });

  it("a foreign {__library:…} alias isn't written, even when its id exists in the target", async () => {
    // In the other file, primary aliases a variable it doesn't hold, so the
    // export wrote {__library:VariableID:1:12}. Here, 1:12 is color.other.
    const otherState = fileState();
    otherState.variables = [
      { ...otherState.variables[0], valuesByMode: { m1: { type: "VARIABLE_ALIAS", id: "VariableID:1:12" } as any } },
      { ...otherState.variables[0], id: "VariableID:1:11", name: "color/accent", valuesByMode: { m1: white } },
    ];
    const payload = exportFrom(otherState, "OTHER")[0].content;
    expect(payload).toContain("{__library:VariableID:1:12}");

    for (const dryRun of [true, false]) {
      const connector = makeMockConnector(fileState());
      const body = await runImport(captureImportHandler(connector), { payload, dryRun });
      expect(JSON.stringify(connector.calls.map((c) => c.detail))).not.toContain("VariableID:1:12");
      expect(updatesOf(connector.calls).find((u: any) => u.variableId === "VariableID:1:10")).toBeUndefined();
      expect(body.warnings).toContain(
        "Skipped Theme::color.primary (Default): aliases to library variables recorded in another file can't be checked here and weren't written; set them in Figma.",
      );
      if (!dryRun) expect(body.applyResult.created).toBe(1); // accent
    }
  });

  it("a token whose every value was a dropped library alias is never a replace delete candidate", async () => {
    const otherState = fileState();
    otherState.variables = [
      { ...otherState.variables[0], valuesByMode: { m1: { type: "VARIABLE_ALIAS", id: "VariableID:9:99" } as any } },
      { ...otherState.variables[1] },
    ];
    const connector = makeMockConnector(fileState());
    const body = await runImport(captureImportHandler(connector), {
      payload: exportFrom(otherState, "OTHER")[0].content,
      strategy: "replace",
    });
    // The file names primary; it just can't say what primary aliases here.
    expect(connector.calls.filter((c) => c.type === "delete")).toEqual([]);
    expect(body.diff.summary.toDelete).toBe(0);
  });

  it("lists the dropped library aliases ten at most, then a count", async () => {
    const otherState = fileState();
    otherState.variables = Array.from({ length: 12 }, (_, i) => ({
      ...otherState.variables[0],
      id: `VariableID:1:${30 + i}`,
      name: `color/lib${String(i).padStart(2, "0")}`,
      valuesByMode: { m1: { type: "VARIABLE_ALIAS", id: `VariableID:9:${i}` } as any },
    }));
    otherState.variables.push({ ...fileState().variables[0] });
    const body = await runImport(captureImportHandler(makeMockConnector(fileState())), {
      payload: exportFrom(otherState, "OTHER")[0].content,
      dryRun: true,
    });
    const listed = body.warnings.find((w: string) => w.includes("aliases to library variables"));
    expect(listed).toMatch(/^Skipped Theme::color\.lib00 \(Default\), [^]*Theme::color\.lib09 \(Default\), and 2 more: /);
    expect(listed).not.toContain("lib10");
  });

  it("an import whose every token was a dropped library alias is refused, and says why", async () => {
    const otherState = fileState();
    otherState.variables = [
      { ...otherState.variables[0], valuesByMode: { m1: { type: "VARIABLE_ALIAS", id: "VariableID:9:99" } as any } },
    ];
    otherState.variableCollections[0].variableIds = ["VariableID:1:10"];
    const connector = makeMockConnector(fileState());
    const { res, body } = await runImportRaw(captureImportHandler(connector), {
      payload: exportFrom(otherState, "OTHER")[0].content,
    });
    expect(res.isError).toBe(true);
    expect(body.error).toMatch(/^\[figma-console-mcp\] Nothing was imported or changed: 1 input file\(s\) produced 0 tokens/);
    expect(body.error).toMatch(/library variables recorded in another Figma file/);
    expect(connector.reads).toEqual([]);
  });
});

// ============================================================================
// A recorded variableId pairs only inside its own collection and a fitting type
// ============================================================================

describe("a recorded variableId renames only a variable in the set's own collection whose type fits", () => {
  /** Theme (color/bg COLOR, 1:10) and Spacing (gap FLOAT, VariableID:2:10). */
  function twoSets(): FigmaState {
    return {
      variableCollections: [
        { id: "VariableCollectionId:1:1", name: "Theme", modes: [{ modeId: "m1", name: "Default" }], variableIds: ["VariableID:1:10"] },
        { id: "VariableCollectionId:2:1", name: "Spacing", modes: [{ modeId: "m2", name: "Default" }], variableIds: ["VariableID:2:10"] },
      ],
      variables: [
        { id: "VariableID:1:10", name: "color/bg", resolvedType: "COLOR" as const, variableCollectionId: "VariableCollectionId:1:1", valuesByMode: { m1: red } },
        { id: "VariableID:2:10", name: "gap", resolvedType: "FLOAT" as const, variableCollectionId: "VariableCollectionId:2:1", valuesByMode: { m2: 4 } },
      ],
    };
  }
  /** A hand-written Theme file recording the target, whose `other` carries `variableId`. */
  const themeWithOther = (variableId: string, other: Record<string, unknown>) =>
    JSON.stringify({
      $extensions: { "figma-console-mcp": { figmaFileKey: "FILE" } },
      Theme: {
        color: { bg: { $type: "color", $value: "#FF0000" } },
        other: { ...other, $extensions: { "figma-console-mcp": { variableId } } },
      },
    });

  it("a recorded variableId from another collection doesn't rename or write that variable (GPT B1)", async () => {
    const connector = makeMockConnector(twoSets());
    const body = await runImport(captureImportHandler(connector), {
      payload: themeWithOther("VariableID:2:10", { $type: "number", $value: 55 }),
    });
    expect(updatesOf(connector.calls).filter((u: any) => u.variableId === "VariableID:2:10")).toEqual([]);
    const creates = createsOf(connector.calls);
    expect(creates).toHaveLength(1);
    expect(creates[0].existingCollections).toEqual([
      expect.objectContaining({
        collectionId: "VariableCollectionId:1:1",
        variables: [expect.objectContaining({ name: "other" })],
      }),
    ]);
    expect(body.applyResult.renamed).toBe(0);
    expect(body.warnings.join("\n")).toContain("Theme::other (records Spacing::gap, in another collection)");
  });

  it("under replace the rejected-ids warning names only the recorded variables replace deletes", async () => {
    const rejectedWarning = (body: any) => body.warnings.find((w: string) => /can't stand for/.test(w));
    // Spacing::gap sits in a collection the files don't name: replace leaves it, so it isn't named.
    for (const strategy of ["replace", "merge"]) {
      const connector = makeMockConnector(twoSets());
      const body = await runImport(captureImportHandler(connector), {
        strategy,
        payload: themeWithOther("VariableID:2:10", { $type: "number", $value: 55 }),
      });
      expect(rejectedWarning(body)).not.toContain("Under replace");
    }

    // A token retyped in its own collection: replace deletes the COLOR variable it records.
    const retyped = edit(exportFrom(fileState(), "FILE")[0].content, (doc) => {
      doc.theme.radius = { ...doc.theme.color.primary, $type: "number", $value: 4 };
      delete doc.theme.color.primary;
    });
    const replaced = await runImport(captureImportHandler(makeMockConnector(fileState())), { strategy: "replace", payload: retyped });
    const deleteNote =
      "Under replace, 1 variable(s) they record are due to be deleted, and their bindings detach once they are: Theme::color.primary.";
    expect(rejectedWarning(replaced)).toContain(deleteNote);
    expect(replaced.applyResult.deleted).toBe(1);
    // A create that fails holds the delete, and the warning doesn't say it ran.
    // Nor when the delete itself fails (round-2 re-check 2: GPT E).
    const failing = createFakeFigma(fileState(), { throwOn: (call) => (call.method === "createVariable" ? "create failed" : undefined) });
    const held = (await runImportRaw(captureImportHandler(figmaConnector(failing)), { strategy: "replace", payload: retyped })).body;
    expect(rejectedWarning(held)).toContain(deleteNote);
    expect(held.applyResult.notRun.deletes).toEqual([expect.objectContaining({ key: "Theme::color.primary" })]);
    expect(failing.snapshot().variables.map((v) => v.name)).toContain("color/primary");
    const refusing = createFakeFigma(fileState(), { throwOn: (call) => (call.method === "removeVariable" ? "refused" : undefined) });
    const unremoved = (await runImportRaw(captureImportHandler(figmaConnector(refusing)), { strategy: "replace", payload: retyped })).body;
    expect(rejectedWarning(unremoved)).toContain(deleteNote);
    expect(unremoved.applyResult).toMatchObject({ created: 1, deleted: 0 });
    const merged = await runImport(captureImportHandler(makeMockConnector(fileState())), { strategy: "merge", payload: retyped });
    expect(rejectedWarning(merged)).not.toContain("Under replace");

    // Another token renames the recorded variable, so replace deletes nothing (round-2 review, GPT 7).
    const renamedToo = edit(exportFrom(fileState(), "FILE")[0].content, (doc) => {
      const primary = doc.theme.color.primary;
      delete doc.theme.color.primary;
      doc.theme.radius = { ...primary, $type: "number", $value: 4 };
      doc.theme.color.renamed = primary;
    });
    const kept = await runImport(captureImportHandler(makeMockConnector(fileState())), { strategy: "replace", payload: renamedToo });
    expect(rejectedWarning(kept)).not.toContain("Under replace");
    expect(kept.applyResult.renamed).toBe(1);
    expect(kept.applyResult.deleted).toBe(0);
  });

  it("warns about a recorded id from another collection whether or not a token earlier in the file renamed that variable (round-2 review, Gemini Minor 4)", () => {
    const state = twoSets();
    const figmaDoc = convertFigmaVariablesToDocument(
      { collections: state.variableCollections, variables: state.variables } as any,
      { figmaFileKey: "FILE", mcpVersion: "test" },
    ).document;
    const live = figmaDoc.sets.find((set) => set.name === "Spacing")!.tokens[0];
    const id = live.extensions?.["figma-console-mcp"]?.variableId as string;
    const renamed = { name: "Spacing", modes: figmaDoc.sets.find((s) => s.name === "Spacing")!.modes, tokens: [{ ...live, path: ["renamed"] }] };
    const copied = { name: "Theme", modes: ["Default"], tokens: [{ ...live, path: ["copied"], extensions: { "figma-console-mcp": { variableId: id } } }] };
    for (const sets of [[renamed, copied], [copied, renamed]]) {
      const rejected = rejectedRecordedIds(figmaDoc, { sets } as TokenDocument);
      expect(rejected.map((r) => [r.key, r.reason])).toEqual([["Theme::copied", "collection"]]);
    }
  });

  it("a recorded variableId of a variable whose type the token can't be is a create", async () => {
    const state = fileState();
    state.variables = [
      { ...state.variables[0], name: "color/bg" },
      { ...state.variables[1], name: "color/other" },
    ];
    const connector = makeMockConnector(state);
    const body = await runImport(captureImportHandler(connector), {
      strategy: "merge",
      payload: JSON.stringify({
        $extensions: { "figma-console-mcp": { figmaFileKey: "FILE" } },
        Theme: {
          color: { bg: { $type: "color", $value: "#FF0000" } },
          radius: { $type: "number", $value: 4, $extensions: { "figma-console-mcp": { variableId: "VariableID:1:12" } } },
        },
      }),
    });
    expect(updatesOf(connector.calls).filter((u: any) => u.newName === "radius")).toEqual([]);
    const created = createsOf(connector.calls).flatMap((c: any) => c.existingCollections.flatMap((e: any) => e.variables));
    expect(created).toEqual([expect.objectContaining({ name: "radius", resolvedType: "FLOAT" })]);
    expect(body.warnings.join("\n")).toContain("Theme::radius (records Theme::color.other, a COLOR variable)");
  });

  it("a token whose type changed since export is created with its new type, not the recorded one", async () => {
    const connector = makeMockConnector(fileState());
    const body = await runImport(captureImportHandler(connector), {
      payload: edit(exportFrom(fileState(), "FILE")[0].content, (doc) => {
        // Moved to a new name and retyped, keeping the COLOR record it was exported with.
        doc.theme.radius = { ...doc.theme.color.other, $type: "number", $value: 4 };
        delete doc.theme.color.other;
      }),
    });
    expect(body.warnings.join("\n")).toContain("Theme::radius (records Theme::color.other, a COLOR variable)");
    const created = createsOf(connector.calls).flatMap((c: any) => c.existingCollections.flatMap((e: any) => e.variables));
    expect(created).toEqual([expect.objectContaining({ name: "radius", resolvedType: "FLOAT" })]);
    expect(body.applyResult.createdButFailed ?? []).toEqual([]);
  });

  it("a FLOAT variable exported as duration still renames by its recorded id", async () => {
    const state: FigmaState = {
      variableCollections: [
        { id: "VariableCollectionId:1:1", name: "Theme", modes: [{ modeId: "m1", name: "Default" }], variableIds: ["VariableID:1:10"] },
      ],
      variables: [
        { id: "VariableID:1:10", name: "motion/duration-fast", resolvedType: "FLOAT" as const, variableCollectionId: "VariableCollectionId:1:1", valuesByMode: { m1: 150 } },
      ],
    };
    const connector = makeMockConnector(state);
    const body = await runImport(captureImportHandler(connector), {
      payload: edit(exportFrom(state, "FILE")[0].content, (doc) => {
        doc.theme.motion["duration-quick"] = doc.theme.motion["duration-fast"];
        delete doc.theme.motion["duration-fast"];
      }),
    });
    expect(body.diff.summary.toRename).toBe(1);
    expect(body.diff.summary.toCreate).toBe(0);
    expect(updatesOf(connector.calls).find((u: any) => u.variableId === "VariableID:1:10").newName).toBe("motion/duration-quick");
  });

  it("an alias to a token its recorded id can't pair with points at the token's new variable", async () => {
    const connector = makeMockConnector(twoSets());
    await runImport(captureImportHandler(connector), {
      payload: JSON.stringify({
        $extensions: { "figma-console-mcp": { figmaFileKey: "FILE" } },
        Theme: {
          color: { bg: { $type: "color", $value: "#FF0000" } },
          other: { $type: "number", $value: 55, $extensions: { "figma-console-mcp": { variableId: "VariableID:2:10" } } },
          alias: { $type: "number", $value: "{other}" },
        },
      }),
    });
    const ids = JSON.stringify([...updatesOf(connector.calls), ...createsOf(connector.calls)]);
    expect(ids).not.toContain("VariableID:2:10");
    const [plan] = createsOf(connector.calls);
    const defs = plan.existingCollections.flatMap((e: any) => e.variables);
    expect(defs.find((d: any) => d.name === "alias").values).toEqual([
      expect.objectContaining({ kind: "alias-pending" }),
    ]);
  });
});

// ============================================================================
// mergeDocuments: per-mode provenance (Review Focus 2 and 3)
// ============================================================================

describe("mergeDocuments keeps each mode's record with the file that supplied the value", () => {
  /** Parse each file and run it through the handler's trust filter, for target "FILE". */
  const filtered = (...contents: string[]) =>
    contents.map((c) => dropUntrustedRecords(parse(c), "FILE").document);

  /** primary is #FF0000 in FILE's export and #00FF00 in OTHER's. */
  const trustedFile = () => exportFrom(fileState(), "FILE")[0].content;
  const foreignFile = () => {
    const state = fileState();
    state.variables[0].valuesByMode = { m1: { r: 0, g: 1, b: 0, a: 1 } };
    return exportFrom(state, "OTHER")[0].content;
  };

  it("trusted then foreign for the same token and mode: the foreign value has no record", () => {
    const merged = mergeDocuments(filtered(trustedFile(), foreignFile()));
    const primary = tokenAt(merged, "Theme", "color.primary")!;
    expect(primary.values).toEqual({ Default: { literal: "#00FF00" } });
    expect(mcp(primary).lastSyncedValue).toBeUndefined();
    // The trusted file's id stays: it names this file's variable.
    expect(mcp(primary).variableId).toBe("VariableID:1:10");
  });

  it("foreign then trusted: the trusted value keeps its record", () => {
    const merged = mergeDocuments(filtered(foreignFile(), trustedFile()));
    const primary = tokenAt(merged, "Theme", "color.primary")!;
    expect(primary.values).toEqual({ Default: { literal: "#FF0000" } });
    expect(mcp(primary).lastSyncedValue).toEqual({ Default: { literal: "#FF0000" } });
    expect(mcp(primary).variableId).toBe("VariableID:1:10");
  });

  it("a split-by-mode export's Light file doesn't give a record to a Dark value from another file", () => {
    const [fileLight, fileDark] = exportFrom(themedState(), "FILE", { splitByMode: true });
    const [, otherDark] = exportFrom(themedState({ r: 0.2, g: 0.2, b: 0.2, a: 1 }), "OTHER", { splitByMode: true });
    expect(fileLight.path).toBe("light.tokens.json");
    expect(otherDark.path).toBe("dark.tokens.json");

    for (const order of [
      [fileLight.content, otherDark.content],
      [otherDark.content, fileLight.content],
    ]) {
      const bg = tokenAt(mergeDocuments(filtered(...order)), "Theme", "color.bg")!;
      expect(bg.values).toEqual({ Light: { literal: "#FFFFFF" }, Dark: { literal: "#333333" } });
      expect(mcp(bg).lastSyncedValue).toEqual({ Light: { literal: "#FFFFFF" } });
    }

    // Both halves from the target: each mode keeps its own record.
    const bg = tokenAt(mergeDocuments(filtered(fileLight.content, fileDark.content)), "Theme", "color.bg")!;
    expect(mcp(bg).lastSyncedValue).toEqual({ Light: { literal: "#FFFFFF" }, Dark: { literal: "#000000" } });
  });

  it("a merged set keeps a trusted collection id whatever the input order", () => {
    for (const order of [
      [trustedFile(), foreignFile()],
      [foreignFile(), trustedFile()],
    ]) {
      const merged = mergeDocuments(filtered(...order));
      expect(merged.sets).toHaveLength(1);
      expect(merged.sets[0].meta?.figmaCollectionId).toBe("VariableCollectionId:1:1");
    }
  });

  it("never mutates the documents it merges", () => {
    const docs = filtered(trustedFile(), foreignFile());
    const before = JSON.parse(JSON.stringify(docs));
    deepFreeze(docs);
    mergeDocuments(docs);
    expect(docs).toEqual(before);
  });
});
