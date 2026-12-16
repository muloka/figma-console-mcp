/**
 * Three-way conflict handling (#86, second half).
 *
 * A `merge` import compares each token's value in each mode three ways: the
 * token file's, the value the file recorded at its last export
 * (lastSyncedValue), and Figma's. Changed only in Figma: kept. Changed only
 * in the file: written. Changed on both sides: a conflict, which onConflict
 * settles. Renames are compared with the variable their recorded ID names
 * (decision 8). A mode the file leaves out is no opinion, and an update
 * writes only the modes whose value differs from Figma's (decision 11).
 *
 * Fixtures are made the way export makes them (exportFrom), then edited.
 * Handler tests assert the update payload the bridge receives, by mode ID.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { convertFigmaVariablesToDocument, type TokenDocument } from "../src/core/tokens/index.js";
import { parseDtcg } from "../src/core/tokens/parsers/dtcg.js";
import { pairCodeTokens } from "../src/core/tokens/pairing.js";
import { reconcileWithLastExport } from "../src/core/tokens/reconcile.js";
import { tokenValueEqual } from "../src/core/tokens/value-equality.js";
import { computeDiffPlan } from "../src/core/tokens-tools.js";
import type { ConflictResolution } from "../src/core/tokens/types.js";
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

const white = { r: 1, g: 1, b: 1, a: 1 }; // #FFFFFF
const black = { r: 0, g: 0, b: 0, a: 1 }; // #000000
const red = { r: 1, g: 0, b: 0, a: 1 }; // #FF0000
const green = { r: 0, g: 1, b: 0, a: 1 }; // #00FF00
const blue = { r: 0, g: 0, b: 1, a: 1 }; // #0000FF
const gray = { r: 0.2, g: 0.2, b: 0.2, a: 1 }; // #333333

type Pair = [unknown, unknown];

/**
 * The target, Figma file "FILE": Theme (Light mL, Dark mD) with color.bg
 * (1:10, white/black) and color.fg (1:11, black/white). Pass values to
 * stand for a later state of the file.
 */
function themeState(v: { bg?: Pair; fg?: Pair } = {}): FigmaState {
  const [bgL, bgD] = v.bg ?? [white, black];
  const [fgL, fgD] = v.fg ?? [black, white];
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
        valuesByMode: { mL: bgL, mD: bgD },
      },
      {
        id: "VariableID:1:11",
        name: "color/fg",
        resolvedType: "COLOR" as const,
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { mL: fgL, mD: fgD },
      },
    ],
  };
}

/** Another Figma file's "Spacing" collection: space.s (FLOAT 4). */
function spacingState(): FigmaState {
  return {
    variableCollections: [
      {
        id: "VariableCollectionId:7:1",
        name: "Spacing",
        modes: [{ modeId: "s1", name: "Default" }],
        variableIds: ["VariableID:7:10"],
      },
    ],
    variables: [
      {
        id: "VariableID:7:10",
        name: "space/s",
        resolvedType: "FLOAT" as const,
        variableCollectionId: "VariableCollectionId:7:1",
        valuesByMode: { s1: 4 },
      },
    ],
  };
}

/** `state`'s export (recorded from `key`, FILE by default), edited by `change` to make the file-side change. */
function tokenFile(state: FigmaState, change: (doc: any) => void = () => {}, key: string | undefined = "FILE"): string {
  return edit(exportFrom(state, key)[0].content, change);
}

const mcpExt = (token: any) => token.$extensions["figma-console-mcp"];
/** Set a token's Light value (export's primary mode, its `$value`). */
const setLight = (token: any, value: string) => {
  token.$value = value;
};
/** Set a token's Dark value (export keeps the other modes in the extension's `modes`). */
const setDark = (token: any, value: string) => {
  mcpExt(token).modes.Dark = value;
};
/** Rename a token in code: the copy at `to` keeps its recorded variableId. */
const rename = (doc: any, from: string, to: string) => {
  doc.theme.color[to] = doc.theme.color[from];
  delete doc.theme.color[from];
};

const parse = (content: string): TokenDocument => parseDtcg({ payload: content }).document;

/** The live Figma document for `state`, as the import reads it. */
function figmaDocOf(state: FigmaState): TokenDocument {
  return convertFigmaVariablesToDocument(
    { collections: state.variableCollections, variables: state.variables as any },
    { figmaFileKey: "FILE" },
  ).document;
}

function reconcile(figmaDoc: TokenDocument, codeDoc: TokenDocument, onConflict: ConflictResolution = "ask") {
  return reconcileWithLastExport(figmaDoc, codeDoc, pairCodeTokens(figmaDoc, codeDoc), onConflict);
}

const tokenAt = (doc: TokenDocument, path: string) =>
  doc.sets.find((s) => s.name === "Theme")?.tokens.find((t) => t.path.join(".") === path);
const updatesOf = (calls: Array<{ type: string; detail: any }>) =>
  calls.filter((c) => c.type === "update").flatMap((c) => c.detail);
const createsOf = (calls: Array<{ type: string; detail: any }>) =>
  calls.filter((c) => c.type === "create").map((c) => c.detail);
const deletesOf = (calls: Array<{ type: string; detail: any }>) =>
  calls.filter((c) => c.type === "delete").map((c) => c.detail);

/**
 * The update payload entry for one variable, as the bridge receives it. Its
 * key is the token's diff key in the file: the new path, for a rename.
 */
const update = (id: "VariableID:1:10" | "VariableID:1:11", rest: Record<string, unknown>) => {
  const variableName = id === "VariableID:1:10" ? "color/bg" : "color/fg";
  const codeName = typeof rest.newName === "string" ? rest.newName : variableName;
  return {
    key: `Theme::${codeName.replace(/\//g, ".")}`,
    variableId: id,
    variableName,
    resolvedType: "COLOR",
    ...rest,
  };
};

const ASK_STOP = (n: number) =>
  `[figma-console-mcp] Nothing was written: ${n} token value(s) were changed both in Figma and in the token files since the last export. Call again with onConflict: "code-wins" to write the files' values, "figma-wins" to keep Figma's, or "skip" to leave those tokens and apply the rest. Only an export updates the recorded values, so a value an earlier import wrote counts as a Figma change: when a conflict's figma value came from an import, "code-wins" is the right choice. Don't export to clear this unless the token files hold no edits you haven't imported: export replaces their values with Figma's.`;
const KEPT = (n: number) =>
  `Left ${n} value(s) as Figma has them: they changed in Figma since the last export and not in the token files (a value an earlier import wrote counts as a Figma change until the next export). To use a file's value anyway, set it with figma_update_variable.`;
const REPLACE_WARNING = "replace writes the token files' values over any Figma edits made since the last export.";

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

// ============================================================================
// value-equality
// ============================================================================

describe("tokenValueEqual", () => {
  it("tokenValueEqual treats a 2025-dialect colour and its hex as equal, and an alias and a literal as different", () => {
    const hex = { literal: "#FF0000" };
    const dtcg2025 = { literal: { colorSpace: "srgb", components: [1, 0, 0], alpha: 1, hex: "#ff0000" } };
    expect(tokenValueEqual(dtcg2025, hex)).toBe(true);
    expect(tokenValueEqual(hex, { literal: "#ff0000", rawColor: red })).toBe(true);
    expect(tokenValueEqual(hex, { literal: "#FE0000" })).toBe(false);

    const alias = { reference: "{theme.color.bg}" };
    expect(tokenValueEqual(alias, { reference: "{theme.color.bg}" })).toBe(true);
    expect(tokenValueEqual(alias, { literal: "#FFFFFF" })).toBe(false);
    expect(tokenValueEqual(alias, { reference: "{theme.color.fg}" })).toBe(false);
    expect(tokenValueEqual(hex, undefined)).toBe(false);
  });
});

// ============================================================================
// pairing
// ============================================================================

describe("pairCodeTokens", () => {
  it("pairs by path, then by a guarded recorded id; an id whose path is also in the code doc isn't a rename", () => {
    const state = themeState();
    state.variableCollections[0].variableIds.push("VariableID:1:12");
    state.variables.push({
      id: "VariableID:1:12",
      name: "color/other",
      resolvedType: "COLOR" as const,
      variableCollectionId: "VariableCollectionId:1:1",
      valuesByMode: { mL: red, mD: red },
    });
    const figmaDoc = figmaDocOf(state);
    const withId = (path: string, id: string) => ({
      path: ["color", path],
      type: "color" as const,
      values: { Light: { literal: "#FF0000" } },
      extensions: { "figma-console-mcp": { variableId: id } },
    });
    const codeDoc: TokenDocument = {
      sets: [
        {
          name: "Theme",
          modes: ["Light"],
          tokens: [
            { path: ["color", "bg"], type: "color", values: { Light: { literal: "#FFFFFF" } } },
            // other moved to renamed: a rename.
            withId("renamed", "VariableID:1:12"),
            // fg is in the code doc too, so this id was copied, not renamed.
            withId("copy", "VariableID:1:11"),
            { path: ["color", "fg"], type: "color", values: { Light: { literal: "#000000" } } },
            // 1:12 was claimed by renamed first.
            withId("again", "VariableID:1:12"),
          ],
        },
      ],
    };

    const pairs = pairCodeTokens(figmaDoc, codeDoc);
    expect(pairs).toEqual(
      new Map([
        ["Theme::color.bg", { figmaKey: "Theme::color.bg", rename: false }],
        ["Theme::color.renamed", { figmaKey: "Theme::color.other", rename: true }],
        ["Theme::color.fg", { figmaKey: "Theme::color.fg", rename: false }],
      ]),
    );

    // computeDiffPlan pairs the same way: the unpaired are creates.
    const diff = computeDiffPlan(figmaDoc, codeDoc);
    expect(diff.toRename.map((r) => [r.path, r.from])).toEqual([["Theme::color.renamed", "Theme::color.other"]]);
    expect(diff.toCreate.map((c) => c.path)).toEqual(["Theme::color.copy", "Theme::color.again"]);
    expect(diff.toDelete).toEqual([]);
  });
});

// ============================================================================
// reconcileWithLastExport (unit)
// ============================================================================

describe("reconcileWithLastExport", () => {
  it("a token changed only in Figma is kept and listed", () => {
    const codeDoc = parse(tokenFile(themeState()));
    const figmaDoc = figmaDocOf(themeState({ bg: [gray, black] }));
    const before = JSON.parse(JSON.stringify(codeDoc));
    deepFreeze(codeDoc);

    const result = reconcile(figmaDoc, codeDoc);
    expect(result.figmaEdits).toEqual([{ path: "Theme::color.bg", mode: "Light" }]);
    expect(result.conflicts).toEqual([]);
    expect(result.skippedTokens).toEqual([]);
    expect(result.withoutRecord).toEqual([]);
    // Figma's value stands in the returned document, so the diff sees no change.
    expect(tokenAt(result.document, "color.bg")!.values).toEqual({
      Light: { literal: "#333333" },
      Dark: { literal: "#000000" },
    });
    expect(computeDiffPlan(figmaDoc, result.document).toUpdate).toEqual([]);
    expect(codeDoc).toEqual(before);
  });

  it("a token changed only in the file is written", () => {
    const codeDoc = parse(tokenFile(themeState(), (doc) => setLight(doc.theme.color.bg, "#FF0000")));
    const figmaDoc = figmaDocOf(themeState());
    const result = reconcile(figmaDoc, codeDoc);
    expect(result).toEqual(expect.objectContaining({ figmaEdits: [], conflicts: [], skippedTokens: [], withoutRecord: [] }));
    expect(tokenAt(result.document, "color.bg")!.values.Light).toEqual({ literal: "#FF0000" });
    expect(computeDiffPlan(figmaDoc, result.document).toUpdate.map((u) => u.path)).toEqual(["Theme::color.bg"]);
  });

  it("both sides making the same change isn't a conflict", () => {
    const codeDoc = parse(tokenFile(themeState(), (doc) => setLight(doc.theme.color.bg, "#FF0000")));
    const figmaDoc = figmaDocOf(themeState({ bg: [red, black] }));
    const result = reconcile(figmaDoc, codeDoc);
    expect(result).toEqual(expect.objectContaining({ figmaEdits: [], conflicts: [], skippedTokens: [], withoutRecord: [] }));
    expect(computeDiffPlan(figmaDoc, result.document).toUpdate).toEqual([]);
  });

  it("a two-sided change is a conflict, with all three values", () => {
    const codeDoc = parse(tokenFile(themeState(), (doc) => setLight(doc.theme.color.bg, "#FF0000")));
    const figmaDoc = figmaDocOf(themeState({ bg: [gray, black] }));
    const conflict = {
      path: "Theme::color.bg",
      mode: "Light",
      file: { literal: "#FF0000" },
      lastExport: { literal: "#FFFFFF" },
      // No rawColor: the reply shows the value as a token file would.
      figma: { literal: "#333333" },
    };
    const lightAfter: Record<ConflictResolution, string> = {
      ask: "#333333",
      "figma-wins": "#333333",
      "code-wins": "#FF0000",
      skip: "#FF0000",
    };
    for (const onConflict of ["ask", "figma-wins", "code-wins", "skip"] as const) {
      const result = reconcile(figmaDoc, codeDoc, onConflict);
      expect(result.conflicts).toEqual([conflict]);
      expect(result.figmaEdits).toEqual([]);
      expect(result.withoutRecord).toEqual([]);
      expect(result.skippedTokens).toEqual(onConflict === "skip" ? ["Theme::color.bg"] : []);
      expect(tokenAt(result.document, "color.bg")!.values.Light).toEqual({ literal: lightAfter[onConflict] });
    }
  });

  it("a mode with no record follows the file and is counted", () => {
    const codeDoc = parse(
      tokenFile(themeState(), (doc) => {
        // bg: Light changed in the file with no record; Dark compared as usual.
        setLight(doc.theme.color.bg, "#FF0000");
        delete mcpExt(doc.theme.color.bg).lastSyncedValue.Light;
        // fg: both modes changed with no record: listed once.
        setLight(doc.theme.color.fg, "#0000FF");
        setDark(doc.theme.color.fg, "#0000FF");
        delete mcpExt(doc.theme.color.fg).lastSyncedValue;
      }),
    );
    const figmaDoc = figmaDocOf(themeState({ bg: [gray, gray], fg: [gray, gray] }));
    const result = reconcile(figmaDoc, codeDoc);
    expect(result.withoutRecord).toEqual(["Theme::color.bg", "Theme::color.fg"]);
    // bg's Dark has its record, so Figma's edit there is still found and kept.
    expect(result.figmaEdits).toEqual([{ path: "Theme::color.bg", mode: "Dark" }]);
    expect(result.conflicts).toEqual([]);
    expect(tokenAt(result.document, "color.bg")!.values).toEqual({
      Light: { literal: "#FF0000" },
      Dark: { literal: "#333333" },
    });
    expect(tokenAt(result.document, "color.fg")!.values).toEqual({
      Light: { literal: "#0000FF" },
      Dark: { literal: "#0000FF" },
    });

    // A token skipped for a conflict in another mode isn't written, so it isn't counted.
    const skipDoc = parse(
      tokenFile(themeState(), (doc) => {
        setLight(doc.theme.color.bg, "#FF0000");
        delete mcpExt(doc.theme.color.bg).lastSyncedValue.Light;
        setDark(doc.theme.color.bg, "#0000FF"); // Figma has gray: a conflict
      }),
    );
    const skipped = reconcile(figmaDoc, skipDoc, "skip");
    expect(skipped.skippedTokens).toEqual(["Theme::color.bg"]);
    expect(skipped.withoutRecord).toEqual([]);
    expect(reconcile(figmaDoc, skipDoc, "code-wins").withoutRecord).toEqual(["Theme::color.bg"]);
  });

  it("an alias Figma re-pointed is a Figma edit", () => {
    // At export fg's Light aliased bg; in Figma it now aliases accent (1:12).
    const withAccent = (fgLight: unknown) => {
      const state = themeState({ fg: [fgLight, white] });
      state.variableCollections[0].variableIds.push("VariableID:1:12");
      state.variables.push({
        id: "VariableID:1:12",
        name: "color/accent",
        resolvedType: "COLOR" as const,
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { mL: red, mD: red },
      });
      return state;
    };
    const exported = withAccent({ type: "VARIABLE_ALIAS", id: "VariableID:1:10" });
    const codeDoc = parse(tokenFile(exported));
    expect(tokenAt(codeDoc, "color.fg")!.values.Light).toEqual({ reference: "{theme.color.bg}" });
    const figmaDoc = figmaDocOf(withAccent({ type: "VARIABLE_ALIAS", id: "VariableID:1:12" }));

    const result = reconcile(figmaDoc, codeDoc);
    expect(result.figmaEdits).toEqual([{ path: "Theme::color.fg", mode: "Light" }]);
    expect(result.conflicts).toEqual([]);
    expect(tokenAt(result.document, "color.fg")!.values.Light).toEqual({ reference: "{theme.color.accent}" });
    expect(computeDiffPlan(figmaDoc, result.document).toUpdate).toEqual([]);
  });

  it("a mode Figma has no value for is written", () => {
    // The file changed Dark; the variable has no Dark value in Figma.
    const codeDoc = parse(tokenFile(themeState(), (doc) => setDark(doc.theme.color.bg, "#0000FF")));
    const now = themeState();
    delete (now.variables[0].valuesByMode as Record<string, unknown>).mD;
    const figmaDoc = figmaDocOf(now);
    expect(tokenAt(figmaDoc, "color.bg")!.values.Dark).toBeUndefined();

    const result = reconcile(figmaDoc, codeDoc);
    expect(result).toEqual(expect.objectContaining({ figmaEdits: [], conflicts: [], skippedTokens: [], withoutRecord: [] }));
    expect(tokenAt(result.document, "color.bg")!.values.Dark).toEqual({ literal: "#0000FF" });
    expect(computeDiffPlan(figmaDoc, result.document).toUpdate.map((u) => u.path)).toEqual(["Theme::color.bg"]);
  });
});

// ============================================================================
// The import handler: what the bridge receives
// ============================================================================

describe("figma_import_tokens compares each token with its last export", () => {
  it("a Figma-only edit in Light and a file-only edit in Dark: only Dark is sent", async () => {
    const payload = tokenFile(themeState(), (doc) => setDark(doc.theme.color.bg, "#FF0000"));
    const connector = makeMockConnector(themeState({ bg: [gray, black] }));
    const body = await runImport(captureImportHandler(connector), { payload });

    expect(updatesOf(connector.calls)).toEqual([update("VariableID:1:10", { valuesByMode: { mD: red } })]);
    expect(body.sync).toEqual({
      onConflict: "ask",
      figmaEditsKept: [{ path: "Theme::color.bg", mode: "Light" }],
      conflicts: [],
      resolved: null,
      skippedTokens: [],
      withoutRecord: 0,
    });
    expect(body.applyNote).toContain(KEPT(1));

    // With no file-side change, nothing is written, and the note doesn't call that "in sync".
    const unchanged = makeMockConnector(themeState({ bg: [gray, black] }));
    const again = await runImport(captureImportHandler(unchanged), { payload: tokenFile(themeState()) });
    expect(unchanged.calls).toEqual([]);
    expect(again.mode).toBe("no-changes");
    expect(again.applyNote).toBe(`Nothing to apply. ${KEPT(1)}`);
  });

  it("a rename in code with a Figma-only value edit: the rename lands, and no value is sent", async () => {
    // Review Focus 4: the designer changed bg's Light in Figma; the file renamed bg.
    const payload = tokenFile(themeState(), (doc) => rename(doc, "bg", "surface"));
    for (const dryRun of [true, false]) {
      const connector = makeMockConnector(themeState({ bg: [gray, black] }));
      const body = await runImport(captureImportHandler(connector), { payload, dryRun });
      expect(body.diff.summary).toEqual(expect.objectContaining({ toRename: 1, toCreate: 0, toUpdate: 0, toDelete: 0 }));
      expect(body.sync.figmaEditsKept).toEqual([{ path: "Theme::color.surface", mode: "Light" }]);
      expect(body.sync.conflicts).toEqual([]);
      if (dryRun) {
        expect(connector.calls).toEqual([]);
        continue;
      }
      expect(updatesOf(connector.calls)).toEqual([
        update("VariableID:1:10", { valuesByMode: {}, newName: "color/surface" }),
      ]);
      expect(createsOf(connector.calls)).toEqual([]);
      expect(deletesOf(connector.calls)).toEqual([]);
      expect(body.applyResult).toEqual(expect.objectContaining({ renamed: 1, applied: 0, created: 0 }));
    }
  });

  it("a rename with a real conflict stops under ask", async () => {
    const payload = tokenFile(themeState(), (doc) => {
      setLight(doc.theme.color.bg, "#FF0000");
      rename(doc, "bg", "surface");
    });
    const connector = makeMockConnector(themeState({ bg: [gray, black] }));
    const { res, body } = await runImportRaw(captureImportHandler(connector), { payload });
    expect(res.isError).toBe(true);
    expect(body.success).toBe(false);
    expect(body.mode).toBe("conflicts");
    expect(body.error).toBe(ASK_STOP(1));
    expect(body.sync.conflicts).toEqual([
      {
        path: "Theme::color.surface",
        mode: "Light",
        file: { literal: "#FF0000" },
        lastExport: { literal: "#FFFFFF" },
        figma: { literal: "#333333" },
      },
    ]);
    expect(connector.calls).toEqual([]);
  });

  it("figma-wins sends the token's other changes but not the conflicting mode", async () => {
    const payload = tokenFile(themeState(), (doc) => {
      const bg = doc.theme.color.bg;
      setLight(bg, "#FF0000"); // Figma changed Light to gray: a conflict
      setDark(bg, "#0000FF"); // changed only in the file
      mcpExt(bg).scopes = ["FRAME_FILL"];
    });
    const connector = makeMockConnector(themeState({ bg: [gray, black] }));
    const body = await runImport(captureImportHandler(connector), { payload, onConflict: "figma-wins" });

    expect(updatesOf(connector.calls)).toEqual([
      update("VariableID:1:10", { valuesByMode: { mD: blue }, scopes: ["FRAME_FILL"] }),
    ]);
    expect(body.sync).toEqual({
      onConflict: "figma-wins",
      figmaEditsKept: [],
      conflicts: [
        {
          path: "Theme::color.bg",
          mode: "Light",
          file: { literal: "#FF0000" },
          lastExport: { literal: "#FFFFFF" },
          figma: { literal: "#333333" },
        },
      ],
      resolved: "figma-wins",
      skippedTokens: [],
      withoutRecord: 0,
    });
  });

  it("skip sends nothing for the token: no values, rename, scopes or code syntax", async () => {
    const payload = tokenFile(themeState(), (doc) => {
      const bg = doc.theme.color.bg;
      setLight(bg, "#FF0000"); // a conflict
      setDark(bg, "#0000FF"); // changed only in the file
      mcpExt(bg).scopes = ["FRAME_FILL"];
      mcpExt(bg).codeSyntax = { WEB: "var(--surface)" };
      rename(doc, "bg", "surface");
      setDark(doc.theme.color.fg, "#00FF00"); // an unrelated change, applied
    });
    for (const dryRun of [true, false]) {
      const connector = makeMockConnector(themeState({ bg: [gray, black] }));
      const body = await runImport(captureImportHandler(connector), { payload, onConflict: "skip", dryRun });
      expect(body.sync.skippedTokens).toEqual(["Theme::color.surface"]);
      expect(body.sync.resolved).toBeNull();
      expect(body.sync.conflicts).toHaveLength(1);
      expect(body.diff.summary).toEqual(
        expect.objectContaining({ toRename: 0, toUpdate: 1, toCreate: 0, toDelete: 0 }),
      );
      if (dryRun) continue;
      expect(updatesOf(connector.calls)).toEqual([update("VariableID:1:11", { valuesByMode: { mD: green } })]);
      expect(createsOf(connector.calls)).toEqual([]);
      expect(deletesOf(connector.calls)).toEqual([]);
    }

    // With only the conflicting token, nothing is written and nothing is "in sync".
    const connector = makeMockConnector(themeState({ bg: [gray, black] }));
    const body = await runImport(captureImportHandler(connector), {
      payload: tokenFile(themeState(), (doc) => setLight(doc.theme.color.bg, "#FF0000")),
      onConflict: "skip",
    });
    expect(connector.calls).toEqual([]);
    expect(body.sync.skippedTokens).toEqual(["Theme::color.bg"]);
    expect(body.applyNote).toBe("Nothing to apply.");
  });

  it("code-wins sends the file's value", async () => {
    const payload = tokenFile(themeState(), (doc) => setLight(doc.theme.color.bg, "#FF0000"));
    const connector = makeMockConnector(themeState({ bg: [gray, black] }));
    const body = await runImport(captureImportHandler(connector), { payload, onConflict: "code-wins" });
    expect(updatesOf(connector.calls)).toEqual([update("VariableID:1:10", { valuesByMode: { mL: red } })]);
    expect(body.sync.resolved).toBe("code-wins");
    expect(body.sync.conflicts).toHaveLength(1);
  });

  it("a figma-wins conflict that leaves nothing to write isn't called in sync", async () => {
    const payload = tokenFile(themeState(), (doc) => setLight(doc.theme.color.bg, "#FF0000"));
    const connector = makeMockConnector(themeState({ bg: [gray, black] }));
    const body = await runImport(captureImportHandler(connector), { payload, onConflict: "figma-wins" });
    expect(connector.calls).toEqual([]);
    expect(body.mode).toBe("no-changes");
    expect(body.sync.conflicts).toHaveLength(1);
    expect(body.applyNote).toBe("Nothing to apply.");
  });

  it("a file with only Light against a Light/Dark variable sends nothing for Dark, under ask, skip and figma-wins", async () => {
    const payload = tokenFile(themeState(), (doc) => {
      for (const token of [doc.theme.color.bg, doc.theme.color.fg]) delete mcpExt(token).modes;
      setLight(doc.theme.color.bg, "#FF0000");
    });
    expect(Object.keys(tokenAt(parse(payload), "color.fg")!.values)).toEqual(["Light"]);
    for (const onConflict of ["ask", "skip", "figma-wins"] as const) {
      // The designer changed both Dark values since the export.
      const connector = makeMockConnector(themeState({ bg: [white, gray], fg: [black, gray] }));
      const body = await runImport(captureImportHandler(connector), { payload, onConflict });
      expect(updatesOf(connector.calls)).toEqual([update("VariableID:1:10", { valuesByMode: { mL: red } })]);
      // fg's Light matches Figma, and its missing Dark is no opinion: unchanged.
      expect(body.diff.summary).toEqual(expect.objectContaining({ toUpdate: 1, unchanged: 1 }));
      expect(body.sync.conflicts).toEqual([]);
      expect(body.sync.figmaEditsKept).toEqual([]);
    }
  });

  it("ask writes nothing, creates and deletes included, and returns every conflict as an error reply", async () => {
    const payload = tokenFile(themeState(), (doc) => {
      setLight(doc.theme.color.bg, "#FF0000"); // Figma: gray
      setDark(doc.theme.color.bg, "#00FF00"); // Figma: blue
      setDark(doc.theme.color.fg, "#0000FF"); // an unrelated update
      doc.theme.color.added = { $type: "color", $value: "#123456" }; // an unrelated create
    });
    const connector = makeMockConnector(themeState({ bg: [gray, blue] }));
    const { res, body } = await runImportRaw(captureImportHandler(connector), { payload });

    expect(connector.calls).toEqual([]);
    expect(res.isError).toBe(true);
    expect(body.success).toBe(false);
    expect(body.mode).toBe("conflicts");
    expect(body.error).toBe(ASK_STOP(2));
    expect(body.sync).toEqual({
      onConflict: "ask",
      figmaEditsKept: [],
      conflicts: [
        {
          path: "Theme::color.bg",
          mode: "Light",
          file: { literal: "#FF0000" },
          lastExport: { literal: "#FFFFFF" },
          figma: { literal: "#333333" },
        },
        {
          path: "Theme::color.bg",
          mode: "Dark",
          file: { literal: "#00FF00" },
          lastExport: { literal: "#000000" },
          figma: { literal: "#0000FF" },
        },
      ],
      resolved: null,
      skippedTokens: [],
      withoutRecord: 0,
    });
    expect(body.file).toEqual(expect.objectContaining({ fileKey: "FILE" }));
    expect(body.recordsIgnored).toEqual([]);
    expect(body.warnings).toEqual(expect.any(Array));
    // The plan as it would apply once the conflicts are settled Figma's way.
    expect(body.diff.summary).toEqual(expect.objectContaining({ toCreate: 1, toUpdate: 1, toRename: 0 }));
    expect(body.diff.samples.toUpdate.map((u: any) => u.path)).toEqual(["Theme::color.fg"]);
  });

  it("the call's onConflict beats the config's, and the config's applies when the call gives none", async () => {
    const root = mkdtempSync(join(tmpdir(), "tokens-import-conflicts-"));
    dirs.push(root);
    mkdirSync(join(root, "tokens"));
    writeFileSync(
      join(root, "tokens", "theme.tokens.json"),
      tokenFile(themeState(), (doc) => {
        setLight(doc.theme.color.bg, "#FF0000"); // a conflict: Figma has gray
        setDark(doc.theme.color.bg, "#0000FF"); // changed only in the file
      }),
    );
    const configPath = join(root, "tokens.config.json");
    writeFileSync(
      configPath,
      JSON.stringify({ source: { dir: "tokens", canonical: "dtcg" }, conflictResolution: "figma-wins" }),
    );
    const run = async (extra: Record<string, unknown>) => {
      const connector = makeMockConnector(themeState({ bg: [gray, black] }));
      const { res, body } = await runImportRaw(captureImportHandlerWith(async () => connector, {}), {
        configPath,
        ...extra,
      });
      return { res, body, connector };
    };

    const fromConfig = await run({});
    expect(fromConfig.res.isError).toBeUndefined();
    expect(fromConfig.body.sync.onConflict).toBe("figma-wins");
    expect(updatesOf(fromConfig.connector.calls)).toEqual([update("VariableID:1:10", { valuesByMode: { mD: blue } })]);

    const codeWins = await run({ onConflict: "code-wins" });
    expect(codeWins.body.sync.onConflict).toBe("code-wins");
    expect(updatesOf(codeWins.connector.calls)).toEqual([
      update("VariableID:1:10", { valuesByMode: { mL: red, mD: blue } }),
    ]);

    const ask = await run({ onConflict: "ask" });
    expect(ask.res.isError).toBe(true);
    expect(ask.body.mode).toBe("conflicts");
    expect(ask.connector.calls).toEqual([]);
  });

  it("the dry-run preview lists the conflicts and leaves them out of the plan", async () => {
    const payload = tokenFile(themeState(), (doc) => {
      setLight(doc.theme.color.bg, "#FF0000"); // a conflict: Figma has gray
      setDark(doc.theme.color.fg, "#0000FF"); // changed only in the file
    });
    const connector = makeMockConnector(themeState({ bg: [gray, black] }));
    const body = await runImport(captureImportHandler(connector), { payload, dryRun: true });
    expect(body.mode).toBe("dry-run");
    expect(body.success).toBe(true);
    expect(body.sync.conflicts).toEqual([
      expect.objectContaining({ path: "Theme::color.bg", mode: "Light", file: { literal: "#FF0000" } }),
    ]);
    expect(body.diff.summary).toEqual(expect.objectContaining({ toUpdate: 1, unchanged: 1 }));
    expect(body.diff.samples.toUpdate.map((u: any) => u.path)).toEqual(["Theme::color.fg"]);
    expect(connector.calls).toEqual([]);
  });

  it("replace writes over a Figma edit and says so", async () => {
    // The file is the export as it was; the designer changed bg's Light since.
    const payload = tokenFile(themeState());
    for (const dryRun of [true, false]) {
      const connector = makeMockConnector(themeState({ bg: [gray, black] }));
      const body = await runImport(captureImportHandler(connector), {
        payload,
        strategy: "replace",
        onConflict: "ask",
        dryRun,
      });
      expect(body.sync).toBeNull();
      expect(body.warnings).toContain(REPLACE_WARNING);
      expect(body.diff.summary).toEqual(expect.objectContaining({ toUpdate: 1 }));
      if (dryRun) {
        expect(connector.calls).toEqual([]);
      } else {
        expect(updatesOf(connector.calls)).toEqual([update("VariableID:1:10", { valuesByMode: { mL: white } })]);
      }
    }

    // merge carries no such warning.
    const merge = await runImport(captureImportHandler(makeMockConnector(themeState())), { payload });
    expect(merge.warnings).not.toContain(REPLACE_WARNING);
  });

  it("after an import, a Figma edit to a token it changed reads as a conflict until the next export", async () => {
    // Exported when bg's Light was red; the file then changed it to green.
    const exported = themeState({ bg: [red, black] });
    const payload = tokenFile(exported, (doc) => setLight(doc.theme.color.bg, "#00FF00"));

    const first = makeMockConnector(exported);
    await runImport(captureImportHandler(first), { payload });
    expect(updatesOf(first.calls)).toEqual([update("VariableID:1:10", { valuesByMode: { mL: green } })]);

    // The import wrote green; the designer then changed it to blue. The
    // record still says red, since only an export refreshes it.
    const second = makeMockConnector(themeState({ bg: [blue, black] }));
    const { res, body } = await runImportRaw(captureImportHandler(second), { payload });
    expect(res.isError).toBe(true);
    expect(body.error).toBe(ASK_STOP(1));
    expect(body.error).toContain('"code-wins" is the right choice');
    expect(body.error).toContain("export replaces their values with Figma's");
    expect(body.error).not.toContain("export first to refresh");
    expect(body.sync.conflicts).toEqual([
      {
        path: "Theme::color.bg",
        mode: "Light",
        file: { literal: "#00FF00" },
        lastExport: { literal: "#FF0000" },
        figma: { literal: "#0000FF" },
      },
    ]);
    expect(second.calls).toEqual([]);

    // After the next export the record is Figma's value again: nothing to do.
    const now = themeState({ bg: [blue, black] });
    const third = makeMockConnector(now);
    const fresh = await runImport(captureImportHandler(third), { payload: tokenFile(now) });
    expect(fresh.sync.conflicts).toEqual([]);
    expect(third.calls).toEqual([]);
    expect(fresh.applyNote).toBe("Nothing to apply — all tokens already in sync.");
  });

  it("after an import, editing that token again in the file reads as a conflict, and the stop points at code-wins", async () => {
    // Exported when bg's Light was red. The file changed it to green, and an
    // import wrote green; nobody has touched Figma since. Now the file says blue.
    const exported = themeState({ bg: [red, black] });
    const payload = tokenFile(exported, (doc) => setLight(doc.theme.color.bg, "#0000FF"));
    const afterImport = () => makeMockConnector(themeState({ bg: [green, black] }));

    const connector = afterImport();
    const { res, body } = await runImportRaw(captureImportHandler(connector), { payload });
    expect(res.isError).toBe(true);
    expect(connector.calls).toEqual([]);
    expect(body.sync.conflicts[0]).toEqual({
      path: "Theme::color.bg",
      mode: "Light",
      file: { literal: "#0000FF" },
      lastExport: { literal: "#FF0000" },
      figma: { literal: "#00FF00" },
    });
    expect(body.error).toContain('"code-wins" is the right choice');

    // The choice the stop points at writes the file's value.
    const codeWins = afterImport();
    await runImport(captureImportHandler(codeWins), { payload, onConflict: "code-wins" });
    expect(updatesOf(codeWins.calls)).toEqual([update("VariableID:1:10", { valuesByMode: { mL: blue } })]);
  });

  it("after an import, a file reverted to its last-export value is kept as Figma has it, and the note says why", async () => {
    // Exported when bg's Light was red. The file changed it to green, and an
    // import wrote green. Then the file went back to red: its last-export value.
    const exported = themeState({ bg: [red, black] });
    const connector = makeMockConnector(themeState({ bg: [green, black] }));
    const body = await runImport(captureImportHandler(connector), { payload: tokenFile(exported) });

    expect(updatesOf(connector.calls)).toEqual([]);
    expect(connector.calls).toEqual([]);
    expect(body.sync.figmaEditsKept).toEqual([{ path: "Theme::color.bg", mode: "Light" }]);
    expect(body.sync.conflicts).toEqual([]);
    expect(body.applyNote).toContain("counts as a Figma change until the next export");
    expect(body.applyNote).toBe(`Nothing to apply. ${KEPT(1)}`);
  });

  it("a file from another Figma file has no record, so the file wins and withoutRecord counts it", async () => {
    const change = (doc: any) => setLight(doc.theme.color.bg, "#FF0000");
    const connector = makeMockConnector(themeState({ bg: [gray, black] }));
    const body = await runImport(captureImportHandler(connector), {
      payload: tokenFile(themeState(), change, "OTHER"),
    });
    expect(body.recordsIgnored).toEqual([{ file: "<inline>", exportedFrom: "OTHER" }]);
    expect(updatesOf(connector.calls)).toEqual([update("VariableID:1:10", { valuesByMode: { mL: red } })]);
    expect(body.sync).toEqual(expect.objectContaining({ conflicts: [], figmaEditsKept: [], withoutRecord: 1 }));

    // The same edit in a file exported from the target is a conflict.
    const { res } = await runImportRaw(captureImportHandler(makeMockConnector(themeState({ bg: [gray, black] }))), {
      payload: tokenFile(themeState(), change, "FILE"),
    });
    expect(res.isError).toBe(true);
  });

  it("the ask stop carries recordsIgnored and the warnings", async () => {
    const connector = makeMockConnector(themeState({ bg: [gray, black] }));
    const { res, body } = await runImportRaw(captureImportHandler(connector), {
      files: [
        { path: "theme.tokens.json", content: tokenFile(themeState(), (doc) => setLight(doc.theme.color.bg, "#FF0000")) },
        { path: "spacing.tokens.json", content: exportFrom(spacingState(), "OTHER")[0].content },
      ],
    });
    expect(res.isError).toBe(true);
    expect(body.mode).toBe("conflicts");
    expect(body.recordsIgnored).toEqual([{ file: "spacing.tokens.json", exportedFrom: "OTHER" }]);
    expect(body.warnings).toContain(
      "1 token file(s) were exported from another Figma file (OTHER), so their recorded variable and collection IDs and last-export values were ignored. Tokens were matched by collection and path.",
    );
    expect(body.diff.summary).toEqual(expect.objectContaining({ toCreate: 1 }));
    expect(connector.calls).toEqual([]);
  });
});
