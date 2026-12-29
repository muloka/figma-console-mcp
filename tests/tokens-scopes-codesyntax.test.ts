/**
 * Round-trip tests for variable `scopes` and `codeSyntax` through the token
 * pipeline (export → DTCG → parse → diff → apply):
 *
 *   - Converter stashes non-default scopes and non-empty codeSyntax in
 *     $extensions["figma-console-mcp"]; ALL_SCOPES and an absent field are
 *     OMITTED so output for unscoped variables stays byte-identical. `[]` (in
 *     no picker) is its own value and is written (#72).
 *   - Full round-trip (both dialects) diffs as unchanged — no false
 *     positives on scoped variables.
 *   - Diff detects scope changes (order-insensitively) and codeSyntax
 *     changes; code-side ABSENT fields mean "no opinion" (never reset
 *     Figma-side metadata).
 *   - Apply payloads carry `scopes` (wholesale) and `codeSyntax`
 *     ({ set, remove }) writes; newly-created variables carry them too.
 *   - An update whose write threw after others landed counts as partly
 *     applied, and its error says which landed (#72, decision 10).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asRegisterTool } from "./helpers/as-register-tool";
import {
  convertFigmaVariablesToDocument,
  type TokenDocument,
} from "../src/core/tokens/index.js";
import { formatDtcg } from "../src/core/tokens/formatters/dtcg.js";
import { parseDtcg } from "../src/core/tokens/parsers/dtcg.js";
import {
  buildCreatePlan,
  computeDiffPlan,
  makeAliasIdResolver,
  registerExportTokensTool,
  registerImportTokensTool,
} from "../src/core/tokens-tools.js";
import { buildUpdateScript } from "../src/core/tokens/apply.js";
import {
  createFakeFigma,
  figmaConnector,
  runScript,
  type FakeCall,
  type FakeFigma,
  type FigmaState,
} from "./helpers/fake-figma";
import { edit, exportFrom, makeMockConnector, runImportRaw } from "./helpers/token-bridge";

// ============================================================================
// Fixtures & helpers
// ============================================================================

/**
 * Live-Figma fixture: "Theme" collection, one mode, two color variables.
 *   - color/primary: restrictive scopes + WEB/ANDROID codeSyntax
 *   - color/accent: default ALL_SCOPES + empty codeSyntax (must be omitted)
 */
function figmaState() {
  return {
    variableCollections: [
      {
        id: "VariableCollectionId:1:1",
        name: "Theme",
        modes: [{ modeId: "m1", name: "Default" }],
        variableIds: ["VariableID:1:10", "VariableID:1:11"],
      },
    ],
    variables: [
      {
        id: "VariableID:1:10",
        name: "color/primary",
        resolvedType: "COLOR" as const,
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { m1: { r: 1, g: 0, b: 0, a: 1 } }, // #FF0000
        scopes: ["FILL_COLOR", "STROKE_COLOR"],
        codeSyntax: { WEB: "var(--color-primary)", ANDROID: "colorPrimary" },
      },
      {
        id: "VariableID:1:11",
        name: "color/accent",
        resolvedType: "COLOR" as const,
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { m1: { r: 0, g: 1, b: 0, a: 1 } }, // #00FF00
        scopes: ["ALL_SCOPES"],
        codeSyntax: {},
      },
    ],
  };
}

function normalizedFigmaPayload() {
  const s = figmaState();
  return { collections: s.variableCollections, variables: s.variables };
}

function convertFixture() {
  return convertFigmaVariablesToDocument(normalizedFigmaPayload()).document;
}

function mcpExt(doc: TokenDocument, tokenPath: string): any {
  for (const set of doc.sets) {
    for (const t of set.tokens) {
      if (t.path.join("/") === tokenPath) {
        return t.extensions?.["figma-console-mcp"];
      }
    }
  }
  throw new Error(`token not found: ${tokenPath}`);
}

/** Round-trip a document through the DTCG formatter + parser. */
function roundTrip(doc: TokenDocument, dialect: "legacy" | "2025") {
  const formatted = formatDtcg(doc, {
    target: { format: "dtcg", dtcgDialect: dialect },
  });
  expect(formatted.files).toHaveLength(1);
  return parseDtcg({ payload: formatted.files[0].content }).document;
}

function captureImportHandler(connector: any) {
  const handlers: Record<string, any> = {};
  const fakeServer = {
    registerTool: asRegisterTool((name: string, _desc: string, _schema: any, cb: any) => {
      handlers[name] = cb;
    }),
  } as any;
  registerImportTokensTool(fakeServer, async () => connector, {
    isRemoteMode: true,
  });
  return handlers["figma_import_tokens"];
}

async function runImport(handler: any, args: Record<string, unknown>) {
  const res = await handler(args);
  expect(res.isError).toBeUndefined();
  return JSON.parse(res.content[0].text);
}

// ============================================================================
// Converter — export-side stash
// ============================================================================

describe("DTCG export metadata", () => {
  it("stamps the running server package version", async () => {
    const handlers: Record<string, any> = {};
    const fakeServer = {
      registerTool: asRegisterTool((name: string, _desc: string, _schema: any, cb: any) => {
        handlers[name] = cb;
      }),
    } as any;
    registerExportTokensTool(fakeServer, async () => ({
      readVariables: async () => figmaState(),
    }), { isRemoteMode: true });

    const result = await handlers["figma_export_tokens"]({ format: "dtcg" });
    expect(result.isError).toBeUndefined();
    const { outputs } = JSON.parse(result.content[0].text);
    const exported = JSON.parse(outputs[0].content);
    const pkg = JSON.parse(readFileSync(join(__dirname, "../package.json"), "utf8"));
    expect(exported.$extensions["figma-console-mcp"].mcpVersion).toBe(pkg.version);
  });
});

describe("scopes/codeSyntax — converter stash", () => {
  it("stashes non-default scopes and non-empty codeSyntax in $extensions", () => {
    const ext = mcpExt(convertFixture(), "color/primary");
    expect(ext.scopes).toEqual(["FILL_COLOR", "STROKE_COLOR"]);
    expect(ext.codeSyntax).toEqual({
      WEB: "var(--color-primary)",
      ANDROID: "colorPrimary",
    });
  });

  it("OMITS scopes for ALL_SCOPES and codeSyntax when empty (byte-identity for unscoped variables)", () => {
    const ext = mcpExt(convertFixture(), "color/accent");
    expect(ext).not.toHaveProperty("scopes");
    expect(ext).not.toHaveProperty("codeSyntax");
  });

  it("OMITS scopes when the payload has no scopes field at all (older plugin payloads)", () => {
    const payload = normalizedFigmaPayload();
    for (const v of payload.variables) {
      delete (v as any).scopes;
      delete (v as any).codeSyntax;
    }
    const { document } = convertFigmaVariablesToDocument(payload);
    const ext = mcpExt(document, "color/primary");
    expect(ext).not.toHaveProperty("scopes");
    expect(ext).not.toHaveProperty("codeSyntax");
  });
});

// ============================================================================
// Round-trip — no diff false-positives
// ============================================================================

describe("scopes/codeSyntax — round-trip diffs as unchanged", () => {
  it.each(["legacy", "2025"] as const)(
    "export → parse → diff = unchanged (%s dialect)",
    (dialect) => {
      const figmaDoc = convertFixture();
      const parsed = roundTrip(figmaDoc, dialect);

      // The stash survives the DTCG round-trip verbatim.
      expect(mcpExt(parsed, "color/primary").scopes).toEqual([
        "FILL_COLOR",
        "STROKE_COLOR",
      ]);
      expect(mcpExt(parsed, "color/primary").codeSyntax).toEqual({
        WEB: "var(--color-primary)",
        ANDROID: "colorPrimary",
      });

      const diff = computeDiffPlan(figmaDoc, parsed);
      expect(diff.toCreate).toEqual([]);
      expect(diff.toUpdate).toEqual([]);
      expect(diff.toDelete).toEqual([]);
      expect(diff.unchanged).toBe(2);
    },
  );

  it("treats code-side ABSENT scopes/codeSyntax as no opinion (pre-feature files never reset Figma metadata)", () => {
    const figmaDoc = convertFixture();
    const parsed = roundTrip(figmaDoc, "legacy");
    // Simulate a token file that predates the feature (or was hand-authored
    // without metadata): strip the fields entirely.
    const ext = mcpExt(parsed, "color/primary");
    delete ext.scopes;
    delete ext.codeSyntax;

    const diff = computeDiffPlan(figmaDoc, parsed);
    expect(diff.toUpdate).toEqual([]);
    expect(diff.unchanged).toBe(2);
  });
});

// ============================================================================
// Diff — change detection
// ============================================================================

describe("scopes/codeSyntax — diff detection", () => {
  it("detects a scope change as a metadata-only update", () => {
    const figmaDoc = convertFixture();
    const parsed = roundTrip(figmaDoc, "legacy");
    mcpExt(parsed, "color/primary").scopes = ["TEXT_FILL"];

    const diff = computeDiffPlan(figmaDoc, parsed);
    expect(diff.toUpdate).toHaveLength(1);
    const entry = diff.toUpdate[0];
    expect(entry.path).toBe("Theme::color.primary");
    expect(entry.changes).toEqual({
      values: false,
      scopes: true,
      codeSyntax: false,
    });
    expect(entry.before).toEqual({ scopes: ["FILL_COLOR", "STROKE_COLOR"] });
    expect(entry.after).toEqual({ scopes: ["TEXT_FILL"] });
    expect(diff.unchanged).toBe(1);
  });

  it("compares scopes order-insensitively (reorder is NOT a change)", () => {
    const figmaDoc = convertFixture();
    const parsed = roundTrip(figmaDoc, "legacy");
    mcpExt(parsed, "color/primary").scopes = ["STROKE_COLOR", "FILL_COLOR"];

    const diff = computeDiffPlan(figmaDoc, parsed);
    expect(diff.toUpdate).toEqual([]);
    expect(diff.unchanged).toBe(2);
  });

  it("treats explicit ['ALL_SCOPES'] on the code side as equal to Figma's omitted default", () => {
    const figmaDoc = convertFixture();
    const parsed = roundTrip(figmaDoc, "legacy");
    // accent has default scoping — Figma side omits. Explicit ALL_SCOPES on
    // the code side must not diff.
    mcpExt(parsed, "color/accent").scopes = ["ALL_SCOPES"];

    const diff = computeDiffPlan(figmaDoc, parsed);
    expect(diff.toUpdate).toEqual([]);
  });

  it("detects codeSyntax edits and removals", () => {
    const figmaDoc = convertFixture();
    const parsed = roundTrip(figmaDoc, "legacy");
    // WEB value changed, ANDROID entry dropped.
    mcpExt(parsed, "color/primary").codeSyntax = { WEB: "var(--brand)" };

    const diff = computeDiffPlan(figmaDoc, parsed);
    expect(diff.toUpdate).toHaveLength(1);
    expect(diff.toUpdate[0].changes).toEqual({
      values: false,
      scopes: false,
      codeSyntax: true,
    });
  });

  it("flags combined value + metadata changes on one entry", () => {
    const figmaDoc = convertFixture();
    const parsed = roundTrip(figmaDoc, "legacy");
    const token = parsed.sets[0].tokens.find(
      (t) => t.path.join("/") === "color/primary",
    )!;
    token.values.Default = { literal: "#0000FF" };
    mcpExt(parsed, "color/primary").scopes = ["TEXT_FILL"];

    const diff = computeDiffPlan(figmaDoc, parsed);
    expect(diff.toUpdate).toHaveLength(1);
    expect(diff.toUpdate[0].changes).toEqual({
      values: true,
      scopes: true,
      codeSyntax: false,
    });
    // Value change keeps the historical before/after shape (mode → value).
    expect((diff.toUpdate[0].after as any).Default.literal).toBe("#0000FF");
  });
});

// ============================================================================
// Apply — update payload carries the writes
// ============================================================================

describe("scopes/codeSyntax — apply phase", () => {
  function payloadWithMeta(mutate: (ext: any, token: any) => void): string {
    const figmaDoc = convertFixture();
    const formatted = formatDtcg(figmaDoc, { target: { format: "dtcg" } });
    const tree = JSON.parse(formatted.files[0].content);
    const primary = tree.theme.color.primary;
    mutate(primary.$extensions["figma-console-mcp"], primary);
    return JSON.stringify(tree);
  }

  it("pushes a metadata-only update with scopes + codeSyntax {set, remove} and NO value writes", async () => {
    const payload = payloadWithMeta((ext) => {
      ext.scopes = ["TEXT_FILL"];
      ext.codeSyntax = { WEB: "var(--brand)" }; // edits WEB, drops ANDROID
    });

    const connector = makeMockConnector(figmaState());
    const res = await runImport(captureImportHandler(connector), {
      payload,
      dryRun: false,
      strategy: "merge",
    });

    expect(res.mode).toBe("applied");
    expect(connector.calls.map((c) => c.type)).toEqual(["update"]);
    const updates = connector.calls[0].detail;
    expect(updates).toHaveLength(1);
    expect(updates[0].variableId).toBe("VariableID:1:10");
    // Metadata-only: unchanged values are NOT re-pushed.
    expect(updates[0].valuesByMode).toEqual({});
    expect(updates[0].scopes).toEqual(["TEXT_FILL"]);
    expect(updates[0].codeSyntax).toEqual({
      set: { WEB: "var(--brand)" },
      remove: ["ANDROID"],
    });
    expect(res.applyResult.applied).toBe(1);
  });

  it("resets scopes to ['ALL_SCOPES'] when the code side explicitly asks for the default", async () => {
    const payload = payloadWithMeta((ext) => {
      ext.scopes = ["ALL_SCOPES"];
    });
    const connector = makeMockConnector(figmaState());
    await runImport(captureImportHandler(connector), {
      payload,
      dryRun: false,
      strategy: "merge",
    });
    const updates = connector.calls[0].detail;
    expect(updates[0].scopes).toEqual(["ALL_SCOPES"]);
    expect(updates[0].codeSyntax).toBeUndefined();
  });

  it("carries scopes/codeSyntax into buildCreatePlan defs (and omits defaults)", () => {
    const codeDoc: TokenDocument = {
      sets: [
        {
          name: "Brand",
          modes: ["Default"],
          tokens: [
            {
              path: ["color", "scoped"],
              type: "color",
              values: { Default: { literal: "#112233" } },
              extensions: {
                "figma-console-mcp": {
                  scopes: ["FILL_COLOR"],
                  codeSyntax: { WEB: "var(--scoped)" },
                },
              },
            },
            {
              path: ["color", "unscoped"],
              type: "color",
              values: { Default: { literal: "#445566" } },
              extensions: {
                "figma-console-mcp": { scopes: ["ALL_SCOPES"], codeSyntax: {} },
              },
            },
          ],
        },
      ],
    };
    const figmaDoc = convertFixture();
    const toCreate = [
      { path: "Brand::color.scoped" },
      { path: "Brand::color.unscoped" },
    ];
    const warnings: string[] = [];
    const plan = buildCreatePlan(
      toCreate,
      codeDoc,
      normalizedFigmaPayload(),
      makeAliasIdResolver(
        figmaDoc,
        codeDoc,
        new Set(toCreate.map((e) => e.path)),
        new Map(),
      ),
      warnings,
    );

    const byKey = new Map(
      plan.newCollections[0].variables.map((v) => [v.key, v]),
    );
    expect(byKey.get("Brand::color.scoped")!.scopes).toEqual(["FILL_COLOR"]);
    expect(byKey.get("Brand::color.scoped")!.codeSyntax).toEqual({
      WEB: "var(--scoped)",
    });
    expect(byKey.get("Brand::color.unscoped")).not.toHaveProperty("scopes");
    expect(byKey.get("Brand::color.unscoped")).not.toHaveProperty("codeSyntax");
    expect(warnings).toEqual([]);
  });

  it("end-to-end: created variables ship scopes/codeSyntax to the plugin script", async () => {
    const payload = JSON.stringify({
      Brand: {
        color: {
          scoped: {
            $type: "color",
            $value: "#112233",
            $extensions: {
              "figma-console-mcp": {
                scopes: ["TEXT_FILL"],
                codeSyntax: { WEB: "var(--scoped)" },
              },
            },
          },
        },
      },
    });
    const connector = makeMockConnector(figmaState());
    const res = await runImport(captureImportHandler(connector), {
      payload,
      dryRun: false,
      strategy: "merge",
    });

    const plan = connector.calls.find((c) => c.type === "create")!.detail;
    const def = plan.newCollections[0].variables[0];
    expect(def.scopes).toEqual(["TEXT_FILL"]);
    expect(def.codeSyntax).toEqual({ WEB: "var(--scoped)" });
    expect(res.applyResult.created).toBe(1);
  });
});

// ============================================================================
// Empty scopes (#72): [] shows a variable in no picker, and is its own value
// ============================================================================

const red = { r: 1, g: 0, b: 0, a: 1 }; // #FF0000
const green = { r: 0, g: 1, b: 0, a: 1 }; // #00FF00
const blue = { r: 0, g: 0, b: 1, a: 1 }; // #0000FF
const cyan = { r: 0, g: 1, b: 1, a: 1 }; // #00FFFF
const white = { r: 1, g: 1, b: 1, a: 1 }; // #FFFFFF

/**
 * The target file for the #72 tests: Theme (one mode, m1) with a COLOR
 * variable at each scoping export tells apart, and a BOOLEAN one.
 */
function scopesState(): FigmaState {
  const inTheme = { resolvedType: "COLOR" as const, variableCollectionId: "VariableCollectionId:1:1" };
  return {
    variableCollections: [
      {
        id: "VariableCollectionId:1:1",
        name: "Theme",
        modes: [{ modeId: "m1", name: "Default" }],
        variableIds: ["VariableID:1:10", "VariableID:1:11", "VariableID:1:12", "VariableID:1:13", "VariableID:1:14"],
      },
    ],
    variables: [
      { ...inTheme, id: "VariableID:1:10", name: "color/hidden", valuesByMode: { m1: red }, scopes: [] },
      { ...inTheme, id: "VariableID:1:11", name: "color/all", valuesByMode: { m1: green }, scopes: ["ALL_SCOPES"] },
      { ...inTheme, id: "VariableID:1:12", name: "color/restricted", valuesByMode: { m1: blue }, scopes: ["TEXT_FILL", "STROKE_COLOR"] },
      // No scopes field, as from a payload that doesn't send them.
      { ...inTheme, id: "VariableID:1:13", name: "color/plain", valuesByMode: { m1: white } },
      {
        id: "VariableID:1:14",
        name: "flag/on",
        resolvedType: "BOOLEAN" as const,
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { m1: false },
        scopes: ["ALL_SCOPES"],
      },
    ],
  };
}

/** A token's figma-console-mcp extension in a parsed token file. */
const ext = (token: any): any => token.$extensions["figma-console-mcp"];

/** scopesState's export, as export writes it. */
const exported = (): string => exportFrom(scopesState(), "FILE")[0].content;

/** scopesState's export, edited by `change`. */
const tokenFile = (change: (doc: any) => void): string => edit(exported(), change);

/** Imports `payload` into a fake over scopesState that keeps what's written. */
async function importInto(payload: string, throwOn?: (call: FakeCall) => string | undefined) {
  const fake = createFakeFigma(scopesState(), { throwOn });
  const connector = figmaConnector(fake);
  const { res, body } = await runImportRaw(captureImportHandler(connector), {
    payload,
    dryRun: false,
    strategy: "merge",
  });
  return { res, body, fake, connector };
}

/** The variable with `id` (or, given a name, the one with that name) as the fake holds it now. */
function variableIn(fake: FakeFigma, by: { id?: string; name?: string }): any {
  return fake.snapshot().variables.find((v) => (by.id ? v.id === by.id : v.name === by.name));
}

describe("empty scopes (#72)", () => {
  it("exports scopes [] for a variable at [], and nothing for ALL_SCOPES or no scopes field", () => {
    const theme = JSON.parse(exported()).theme;
    expect(ext(theme.color.hidden).scopes).toEqual([]);
    expect(ext(theme.color.all)).not.toHaveProperty("scopes");
    expect(ext(theme.color.plain)).not.toHaveProperty("scopes");
    expect(ext(theme.flag.on)).not.toHaveProperty("scopes");
  });

  it("an export, then an import, of a variable at [] sends nothing", async () => {
    const payload = exported();
    expect(ext(JSON.parse(payload).theme.color.hidden).scopes).toEqual([]);

    const { res, body, fake, connector } = await importInto(payload);
    expect(res.isError).toBeUndefined();
    expect(body.mode).toBe("no-changes");
    expect(connector.calls).toEqual([]);
    expect(fake.calls).toEqual([]);
    expect(variableIn(fake, { id: "VariableID:1:10" }).scopes).toEqual([]);
  });

  it("a token at [] against a variable at ALL_SCOPES writes [], and the variable reads []", async () => {
    const payload = tokenFile((doc) => {
      ext(doc.theme.color.all).scopes = [];
    });

    const { res, body, fake, connector } = await importInto(payload);
    expect(res.isError).toBeUndefined();
    expect(connector.calls.map((c) => c.type)).toEqual(["update"]);
    expect(connector.calls[0].detail).toEqual([
      expect.objectContaining({ variableId: "VariableID:1:11", valuesByMode: {}, scopes: [] }),
    ]);
    expect(body.applyResult).toEqual(expect.objectContaining({ applied: 1, failed: 0, errors: [] }));
    expect(variableIn(fake, { id: "VariableID:1:11" }).scopes).toEqual([]);
  });

  it("a token at [] against a restricted variable writes [], not ALL_SCOPES", async () => {
    const payload = tokenFile((doc) => {
      ext(doc.theme.color.restricted).scopes = [];
    });

    const { res, body, fake, connector } = await importInto(payload);
    expect(res.isError).toBeUndefined();
    expect(connector.calls[0].detail).toEqual([
      expect.objectContaining({ variableId: "VariableID:1:12", valuesByMode: {}, scopes: [] }),
    ]);
    expect(body.applyResult).toEqual(expect.objectContaining({ applied: 1, failed: 0, errors: [] }));
    expect(variableIn(fake, { id: "VariableID:1:12" }).scopes).toEqual([]);
  });

  it("a token at [] is created at []", async () => {
    const payload = tokenFile((doc) => {
      doc.theme.color.fresh = {
        $type: "color",
        $value: "#0000FF",
        $extensions: { "figma-console-mcp": { scopes: [] } },
      };
    });

    const { res, body, fake, connector } = await importInto(payload);
    expect(res.isError).toBeUndefined();
    // Both of buildCreatePlan's checks let [] through to the definition.
    const plan = connector.calls.find((c) => c.type === "create")!.detail;
    expect(plan.existingCollections).toEqual([
      {
        collectionId: "VariableCollectionId:1:1",
        variables: [expect.objectContaining({ key: "Theme::color.fresh", scopes: [] })],
      },
    ]);
    expect(body.applyResult).toEqual(expect.objectContaining({ created: 1, failed: 0, errors: [] }));
    const fresh = variableIn(fake, { name: "color/fresh" });
    expect(fresh.scopes).toEqual([]);
    expect(fresh.valuesByMode).toEqual({ m1: blue });
  });

  // A scopes array with an entry that isn't a scope name: create would have
  // filtered it to [] (shown in no picker), and update would send it for
  // Figma to refuse. Both leave it out, and a warning names the token.
  it("a token whose scopes aren't all scope names is created with Figma's default scopes, and a warning names it", async () => {
    const payload = tokenFile((doc) => {
      doc.theme.color.fresh = {
        $type: "color",
        $value: "#0000FF",
        $extensions: { "figma-console-mcp": { scopes: [1] } },
      };
    });

    const { res, body, fake, connector } = await importInto(payload);
    expect(res.isError).toBeUndefined();
    const plan = connector.calls.find((c) => c.type === "create")!.detail;
    expect(plan.existingCollections[0].variables[0]).not.toHaveProperty("scopes");
    expect(body.applyResult).toEqual(expect.objectContaining({ created: 1, failed: 0, errors: [] }));
    expect(body.warnings).toContain(
      "Skipped the scopes of Theme::color.fresh — [1] isn't a list of scope names, so none were written.",
    );
    const fresh = variableIn(fake, { name: "color/fresh" });
    expect(fresh.scopes).toEqual(["ALL_SCOPES"]);
    expect(fresh.valuesByMode).toEqual({ m1: blue });
  });

  it("a token whose scopes aren't all scope names leaves the variable's scopes alone, and a warning names it", async () => {
    const payload = tokenFile((doc) => {
      ext(doc.theme.color.restricted).scopes = ["TEXT_FILL", null];
    });

    const { res, body, fake, connector } = await importInto(payload);
    expect(res.isError).toBeUndefined();
    // Its scopes were the only change, so nothing is sent.
    expect(connector.calls).toEqual([]);
    expect(fake.calls).toEqual([]);
    expect(body.warnings).toContain(
      'Skipped the scopes of Theme::color.restricted — ["TEXT_FILL",null] isn\'t a list of scope names, so none were written.',
    );
    expect(variableIn(fake, { id: "VariableID:1:12" }).scopes).toEqual(["TEXT_FILL", "STROKE_COLOR"]);
  });

  // Review Focus 1: an export from before 0.6.11 left scopes out for [].
  it("a token with no scopes field leaves a variable at [] alone", async () => {
    const payload = tokenFile((doc) => {
      const hidden = doc.theme.color.hidden;
      delete ext(hidden).scopes;
      hidden.$value = "#00FFFF"; // so an update is sent
    });

    const { res, body, fake, connector } = await importInto(payload);
    expect(res.isError).toBeUndefined();
    expect(connector.calls.map((c) => c.type)).toEqual(["update"]);
    expect(connector.calls[0].detail).toHaveLength(1);
    expect(connector.calls[0].detail[0].variableId).toBe("VariableID:1:10");
    expect(connector.calls[0].detail[0]).not.toHaveProperty("scopes");
    expect(fake.calls.map((c) => c.method)).toEqual(["setValueForMode"]);
    expect(body.applyResult).toEqual(expect.objectContaining({ applied: 1, failed: 0, errors: [] }));
    const hidden = variableIn(fake, { id: "VariableID:1:10" });
    expect(hidden.valuesByMode).toEqual({ m1: cyan });
    expect(hidden.scopes).toEqual([]);
  });
});

// ============================================================================
// Partly applied updates (#72, decision 10)
// ============================================================================

describe("partly applied updates (#72)", () => {
  const PARTLY_APPLIED_NOTE =
    "1 update(s) partly applied: a write failed after others had landed, and applyResult.errors says which landed.";

  /** flag/on renamed to flag/enabled, set to true, and scoped to [], which a BOOLEAN refuses. */
  const renamedFlag = () =>
    tokenFile((doc) => {
      const flag = doc.theme.flag.on;
      delete doc.theme.flag.on;
      flag.$value = true;
      ext(flag).scopes = [];
      doc.theme.flag.enabled = flag;
    });

  it("a BOOLEAN token at [] whose rename and value landed reads as partly applied", async () => {
    const { res, body, fake } = await importInto(renamedFlag());

    expect(res.isError).toBeUndefined();
    expect(body.success).toBe(true);
    expect(body.applyResult).toEqual(
      expect.objectContaining({ partlyApplied: 1, applied: 0, renamed: 0, failed: 0 }),
    );
    expect(body.applyResult.errors).toEqual([
      {
        phase: "update",
        key: "Theme::flag.enabled",
        variableId: "VariableID:1:14",
        landed: { renamed: true, modes: ["m1"], scopes: false, codeSyntax: [] },
        error: expect.stringContaining("Invalid scope for this variable type"),
      },
    ]);
    expect(body.applyNote).toContain(PARTLY_APPLIED_NOTE);

    const flag = variableIn(fake, { id: "VariableID:1:14" });
    expect(flag.name).toBe("flag/enabled");
    expect(flag.valuesByMode).toEqual({ m1: true });
    expect(flag.scopes).toEqual(["ALL_SCOPES"]);
  });

  it("an update whose first write throws is failed, with nothing landed", async () => {
    const { res, body, fake } = await importInto(renamedFlag(), (call) =>
      call.method === "setName" ? "boom-rename" : undefined,
    );

    // Nothing was written, so the apply is an error.
    expect(res.isError).toBe(true);
    expect(body.applyResult).toEqual(
      expect.objectContaining({ partlyApplied: 0, applied: 0, renamed: 0, failed: 1 }),
    );
    expect(body.applyResult.errors).toEqual([
      { phase: "update", key: "Theme::flag.enabled", variableId: "VariableID:1:14", error: "boom-rename" },
    ]);
    expect(body.applyNote).not.toContain("partly applied");

    const flag = variableIn(fake, { id: "VariableID:1:14" });
    expect(flag.name).toBe("flag/on");
    expect(flag.valuesByMode).toEqual({ m1: false });
    expect(fake.calls).toEqual([]);
  });

  it("a write that throws after the value, the scopes and a code syntax landed lists each in landed", async () => {
    const payload = tokenFile((doc) => {
      const all = doc.theme.color.all;
      all.$value = "#0000FF";
      ext(all).scopes = [];
      ext(all).codeSyntax = { WEB: "var(--all)", ANDROID: "allColor" };
    });
    const { res, body, fake } = await importInto(payload, (call) =>
      call.method === "setVariableCodeSyntax" && (call.value as any).platform === "ANDROID"
        ? "boom-android"
        : undefined,
    );

    expect(res.isError).toBeUndefined();
    expect(body.applyResult).toEqual(
      expect.objectContaining({ partlyApplied: 1, applied: 0, failed: 0 }),
    );
    expect(body.applyResult.errors).toEqual([
      {
        phase: "update",
        key: "Theme::color.all",
        variableId: "VariableID:1:11",
        landed: { renamed: false, modes: ["m1"], scopes: true, codeSyntax: ["WEB"] },
        error: "boom-android",
      },
    ]);
    const all = variableIn(fake, { id: "VariableID:1:11" });
    expect(all.valuesByMode).toEqual({ m1: blue });
    expect(all.scopes).toEqual([]);
    expect(all.codeSyntax).toEqual({ WEB: "var(--all)" });
  });

  describe("the update script's landed record", () => {
    /** Theme with two modes (m1, m2), and color/two at red in both, with WEB and iOS code syntax. */
    function twoModeState(): FigmaState {
      return {
        variableCollections: [
          {
            id: "VariableCollectionId:1:1",
            name: "Theme",
            modes: [
              { modeId: "m1", name: "Light" },
              { modeId: "m2", name: "Dark" },
            ],
            variableIds: ["VariableID:1:20"],
          },
        ],
        variables: [
          {
            id: "VariableID:1:20",
            name: "color/two",
            resolvedType: "COLOR" as const,
            variableCollectionId: "VariableCollectionId:1:1",
            valuesByMode: { m1: red, m2: red },
            scopes: ["ALL_SCOPES"],
            codeSyntax: { WEB: "var(--two)", iOS: "two" },
          },
        ],
      };
    }
    const base = { key: "Theme::color.two", variableId: "VariableID:1:20", variableName: "color/two", resolvedType: "COLOR" as const };

    it("lists only the modes whose value landed before one threw", async () => {
      const fake = createFakeFigma(twoModeState(), {
        throwOn: (call) => (call.method === "setValueForMode" && call.modeId === "m2" ? "boom-m2" : undefined),
      });
      const result = await runScript(fake, buildUpdateScript([{ ...base, valuesByMode: { m1: blue, m2: blue } }]));

      expect(result.results).toEqual([
        {
          id: "VariableID:1:20",
          key: "Theme::color.two",
          success: false,
          landed: { renamed: false, modes: ["m1"], scopes: false, codeSyntax: [] },
          error: "boom-m2",
        },
      ]);
      expect(fake.snapshot().variables[0].valuesByMode).toEqual({ m1: blue, m2: red });
    });

    it("lists a code syntax removal that landed before the next one threw", async () => {
      const fake = createFakeFigma(twoModeState(), {
        throwOn: (call) => (call.method === "removeVariableCodeSyntax" && call.value === "iOS" ? "boom-ios" : undefined),
      });
      const result = await runScript(
        fake,
        buildUpdateScript([{ ...base, valuesByMode: {}, codeSyntax: { remove: ["WEB", "iOS"] } }]),
      );

      expect(result.results).toEqual([
        {
          id: "VariableID:1:20",
          key: "Theme::color.two",
          success: false,
          landed: { renamed: false, modes: [], scopes: false, codeSyntax: ["WEB"] },
          error: "boom-ios",
        },
      ]);
      expect(fake.snapshot().variables[0].codeSyntax).toEqual({ iOS: "two" });
    });
  });

  it("a partly applied update counts as written, so a failure beside it isn't an error reply", async () => {
    // flag is partly applied (its [] is refused); color/all's only write throws.
    const payload = edit(renamedFlag(), (doc) => {
      doc.theme.color.all.$value = "#0000FF";
    });
    const { res, body } = await importInto(payload, (call) =>
      call.method === "setValueForMode" && call.variableId === "VariableID:1:11" ? "boom-value" : undefined,
    );

    expect(res.isError).toBeUndefined();
    expect(body.success).toBe(true);
    expect(body.applyResult).toEqual(
      expect.objectContaining({ created: 0, applied: 0, renamed: 0, deleted: 0, partlyApplied: 1, failed: 1 }),
    );
    expect(body.applyNote).toContain(PARTLY_APPLIED_NOTE);
  });

  it("a BOOLEAN token at [] is created with its values, and its scopes error is listed", async () => {
    const payload = tokenFile((doc) => {
      doc.theme.flag.fresh = {
        $type: "boolean",
        $value: true,
        $extensions: { "figma-console-mcp": { scopes: [] } },
      };
    });

    const { res, body, fake } = await importInto(payload);
    expect(res.isError).toBeUndefined();
    const fresh = variableIn(fake, { name: "flag/fresh" });
    expect(body.applyResult).toEqual(
      expect.objectContaining({ created: 1, failed: 0, createdButFailed: [] }),
    );
    expect(body.applyResult.errors).toEqual([
      {
        phase: "create",
        key: "Theme::flag.fresh",
        variableId: fresh.id,
        error: "scopes: in set_scopes: Invalid scope for this variable type",
      },
    ]);
    expect(fresh.valuesByMode).toEqual({ m1: true });
    expect(fresh.scopes).toEqual(["ALL_SCOPES"]);
  });
});
