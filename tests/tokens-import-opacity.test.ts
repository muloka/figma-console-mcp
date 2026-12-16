/**
 * Import reads an opacity written from 0 to 1 as a fraction (#85).
 *
 * Figma reads a FLOAT bound to opacity as a percent. So for a FLOAT the
 * opacity rule picks, judged as the variable will be after the import, a JSON
 * number from 0 to 1 is written as its percent (decision 6), unless the file
 * left that mode as it recorded it at its last export (decision 7). The pass
 * runs on the merged token document before the three-way compare, so every
 * later step sees the converted value (decision 4), and the reply lists what
 * it read as a fraction in `opacityConverted` (decision 8).
 *
 * The import runs against a fake figma that keeps what's written, so each
 * test reads back what landed. Token files are made as export makes them,
 * then edited.
 */

import { convertFigmaVariablesToDocument } from "../src/core/tokens/index.js";
import { convertOpacityTokens, opacityLiteralToPercent } from "../src/core/tokens/opacity.js";
import { pairCodeTokens } from "../src/core/tokens/pairing.js";
import { parseDtcg } from "../src/core/tokens/parsers/dtcg.js";
import { createFakeFigma, figmaConnector, type FakeFigma, type FigmaState } from "./helpers/fake-figma";
import { captureImportHandler, edit, exportFrom, runImportRaw } from "./helpers/token-bridge";

// ============================================================================
// Fixtures
// ============================================================================

const OPACITY = "VariableCollectionId:1:1";
const THEME = "VariableCollectionId:2:1";
const OTHER = "VariableCollectionId:3:1";
const FADE = "VariableCollectionId:4:1";
/** p/pct, the FLOAT the composed colours use as their opacity part. */
const PCT = "VariableID:1:8";
const black = { r: 0, g: 0, b: 0, a: 1 };

/** A FLOAT in Opacity (mode Default, mD). Scopes left out read as ALL_SCOPES. */
function float(n: number, name: string, value: number, scopes?: string[]) {
  return {
    id: `VariableID:1:${n}`,
    name,
    resolvedType: "FLOAT" as const,
    variableCollectionId: OPACITY,
    valuesByMode: { mD: value },
    ...(scopes ? { scopes } : {}),
  };
}

/**
 * The target, Figma file "FILE": Opacity (Default, mD) with seven FLOATs.
 * Pass values by name to stand for another state of it.
 */
function opacityState(values: Record<string, number> = {}): FigmaState {
  const at = (name: string, value: number) => values[name] ?? value;
  return {
    variableCollections: [{ id: OPACITY, name: "Opacity", modes: [{ modeId: "mD", name: "Default" }] }],
    variables: [
      float(1, "opacity/disabled", at("opacity/disabled", 100)),
      float(2, "opacity/full", at("opacity/full", 50)),
      float(3, "opacity/zero", at("opacity/zero", 50)),
      float(4, "overlay/strong", at("overlay/strong", 50), ["OPACITY"]),
      float(5, "overlay/opacity", at("overlay/opacity", 8), ["CORNER_RADIUS"]),
      float(6, "space/4", at("space/4", 4)),
      float(7, "opacity/hairline", at("opacity/hairline", 0.5)),
    ],
  };
}

const colorVar = (id: string, name: string, collectionId: string, valuesByMode: Record<string, unknown>) => ({
  id,
  name,
  resolvedType: "COLOR" as const,
  variableCollectionId: collectionId,
  valuesByMode,
});

/** Black at the opacity `id` holds: a composed colour. */
const composedOver = (id: string) => ({ color: black, opacity: { type: "VARIABLE_ALIAS", id } });

/**
 * opacityState plus p/pct (FLOAT 50, scoped to CORNER_RADIUS, so neither its
 * scopes nor its name make it an opacity), and Theme (Default, mT) with
 * color/scrim, black over p/pct, and color/ink, plain black. `veil` adds
 * Theme's color/veil over p/pct too, and `other` adds the collection Other
 * (Default, mO) with other/scrim over p/pct.
 */
function composedState(opts: { veil?: boolean; other?: boolean } = {}): FigmaState {
  const state = opacityState();
  state.variables.push(float(8, "p/pct", 50, ["CORNER_RADIUS"]));
  state.variableCollections.push({ id: THEME, name: "Theme", modes: [{ modeId: "mT", name: "Default" }] });
  state.variables.push(
    colorVar("VariableID:2:1", "color/scrim", THEME, { mT: composedOver(PCT) }),
    colorVar("VariableID:2:2", "color/ink", THEME, { mT: black }),
  );
  if (opts.veil) state.variables.push(colorVar("VariableID:2:3", "color/veil", THEME, { mT: composedOver(PCT) }));
  if (opts.other) {
    state.variableCollections.push({ id: OTHER, name: "Other", modes: [{ modeId: "mO", name: "Default" }] });
    state.variables.push(colorVar("VariableID:3:1", "other/scrim", OTHER, { mO: composedOver(PCT) }));
  }
  return state;
}

/** Fade (Light mL, Dark mK) with opacity/hint, no scopes. */
function fadeState(light: number, dark: number): FigmaState {
  return {
    variableCollections: [
      {
        id: FADE,
        name: "Fade",
        modes: [
          { modeId: "mL", name: "Light" },
          { modeId: "mK", name: "Dark" },
        ],
      },
    ],
    variables: [
      {
        id: "VariableID:4:1",
        name: "opacity/hint",
        resolvedType: "FLOAT" as const,
        variableCollectionId: FADE,
        valuesByMode: { mL: light, mK: dark },
      },
    ],
  };
}

const mcp = (token: any) => token.$extensions["figma-console-mcp"];

/** The token at `name` ("/"-separated) in the exported Opacity set. */
const at = (doc: any, name: string) => name.split("/").reduce((node, segment) => node[segment], doc.opacity);

/** A number token as a file would add it. */
const numberToken = (value: number, extension?: Record<string, unknown>) => ({
  $type: "number",
  $value: value,
  ...(extension ? { $extensions: { "figma-console-mcp": extension } } : {}),
});

/** `state`'s export (opacityState's by default), recorded from `key`, edited by `change`. */
function tokenFile(
  change: (doc: any) => void = () => {},
  state: FigmaState = opacityState(),
  key: string | undefined = "FILE",
): string {
  return edit(exportFrom(state, key)[0].content, change);
}

/** Imports a payload, or files, into a fake over `state` (opacityState by default) that keeps what's written. */
async function importInto(
  source: string | Array<{ path: string; content: string }>,
  opts: { state?: FigmaState; strategy?: string; onConflict?: string; dryRun?: boolean } = {},
) {
  const fake = createFakeFigma(opts.state ?? opacityState());
  const connector = figmaConnector(fake);
  const { res, body } = await runImportRaw(captureImportHandler(connector), {
    ...(typeof source === "string" ? { payload: source } : { files: source }),
    dryRun: opts.dryRun ?? false,
    strategy: opts.strategy ?? "merge",
    ...(opts.onConflict ? { onConflict: opts.onConflict } : {}),
  });
  return { res, body, fake };
}

/** The variable `name` in `collectionName`, as the fake holds it now. */
function variableIn(fake: FakeFigma, collectionName: string, name: string): any {
  const { variableCollections, variables } = fake.snapshot();
  const collection = variableCollections.find((c) => c.name === collectionName);
  return variables.find((v) => v.variableCollectionId === collection?.id && v.name === name);
}

/** The variable `id`, as the fake holds it now. */
const byId = (fake: FakeFigma, id: string): any => fake.snapshot().variables.find((v) => v.id === id);

/** Opacity's `name` in its one mode, as the fake holds it now. */
const valueOf = (fake: FakeFigma, name: string): unknown => variableIn(fake, "Opacity", name)?.valuesByMode.mD;

const valueWrites = (fake: FakeFigma) => fake.calls.filter((c) => c.method === "setValueForMode");

const conversion = (path: string, from: number | string, to: number, mode = "Default") => ({ path, mode, from, to });

/** The reply's opacityConverted, sorted by path and mode. */
const convertedOf = (body: any) =>
  [...body.opacityConverted].sort((a, b) => a.path.localeCompare(b.path) || a.mode.localeCompare(b.mode));

const fractionsWarning = (n: number) =>
  `${n} opacity value(s) from 0 to 1 were read as fractions and converted to percents, because Figma reads a FLOAT bound to opacity as a percent (0.4 → 40). opacityConverted lists them.`;

// ============================================================================
// Which literals convert (decision 6)
// ============================================================================

describe("opacityLiteralToPercent", () => {
  it.each([
    [0.4, { percent: 40, scaled: true }],
    [0.07, { percent: 7, scaled: true }],
    [0.29, { percent: 29, scaled: true }],
    [0.123456789, { percent: 12.3456789, scaled: true }],
    [1e-9, { percent: 1e-7, scaled: true }],
    [1, { percent: 100, scaled: true }],
    [0, { percent: 0, scaled: false }],
    ["40%", { percent: 40, scaled: false }],
    ["0.5%", { percent: 0.5, scaled: false }],
    ["0.4", null],
    [40, null],
    [150, null],
    [-0.2, null],
    [{ value: 0.4, unit: "px" }, null],
    ["dim", null],
  ])("%j", (literal, expected) => expect(opacityLiteralToPercent(literal)).toEqual(expected));
});

describe("convertOpacityTokens", () => {
  it("returns the document itself when nothing changes, and never mutates it", () => {
    const state = opacityState();
    const figmaDoc = convertFigmaVariablesToDocument(
      { collections: state.variableCollections, variables: state.variables as any },
      { figmaFileKey: "FILE" },
    ).document;

    const unchanged = parseDtcg({ payload: tokenFile() }).document;
    expect(convertOpacityTokens(unchanged, figmaDoc, pairCodeTokens(figmaDoc, unchanged), new Set()).document).toBe(
      unchanged,
    );

    const edited = parseDtcg({
      payload: tokenFile((doc) => {
        at(doc, "opacity/disabled").$value = 0.4;
      }),
    }).document;
    const before = JSON.parse(JSON.stringify(edited));
    const { document, converted } = convertOpacityTokens(edited, figmaDoc, pairCodeTokens(figmaDoc, edited), new Set());
    expect(edited).toEqual(before);
    expect(document).not.toBe(edited);
    expect(converted).toEqual([conversion("Opacity::opacity.disabled", 0.4, 40)]);
  });
});

// ============================================================================
// The import
// ============================================================================

describe("import converts an opacity from 0 to 1 (#85)", () => {
  it('0.4, "40%", 1 and 0 import as 40, 40, 100 and 0, and the reply lists the conversions', async () => {
    const payload = tokenFile((doc) => {
      at(doc, "opacity/disabled").$value = 0.4;
      at(doc, "overlay/strong").$value = "40%";
      at(doc, "opacity/full").$value = 1;
      at(doc, "opacity/zero").$value = 0;
    });
    const { res, body, fake } = await importInto(payload);

    expect(res.isError).toBeUndefined();
    expect(valueOf(fake, "opacity/disabled")).toBe(40);
    expect(valueOf(fake, "overlay/strong")).toBe(40);
    expect(valueOf(fake, "opacity/full")).toBe(100);
    expect(valueOf(fake, "opacity/zero")).toBe(0);
    expect(body.opacityConverted).toEqual([
      conversion("Opacity::opacity.disabled", 0.4, 40),
      conversion("Opacity::opacity.full", 1, 100),
    ]);
    expect(body.warnings).toContain(fractionsWarning(2));
  });

  it("a FLOAT that isn't an opacity is left alone, and so is a number written as a string", async () => {
    const payload = tokenFile((doc) => {
      at(doc, "space/4").$value = 0.5;
      at(doc, "overlay/opacity").$value = 0.5;
      at(doc, "opacity/zero").$value = "0.4";
    });
    const { res, body, fake } = await importInto(payload);

    expect(res.isError).toBeUndefined();
    expect(valueOf(fake, "space/4")).toBe(0.5);
    expect(valueOf(fake, "overlay/opacity")).toBe(0.5);
    // As before this phase: a string is written as its number.
    expect(valueOf(fake, "opacity/zero")).toBe(0.4);
    expect(body.opacityConverted).toEqual([]);
    expect(body.warnings.join("\n")).not.toContain("read as fractions");
  });

  describe("the three-way compare sees the converted value", () => {
    const FULL = "Opacity::opacity.full";

    /** opacity/full's file: exported when Figma held `record` (then its record removed when null), its $value set to `file`. */
    function fullFile(record: number | null, file: unknown): string {
      return tokenFile((doc) => {
        const full = at(doc, "opacity/full");
        full.$value = file;
        if (record === null) delete mcp(full).lastSyncedValue;
      }, opacityState({ "opacity/full": record ?? 50 }));
    }
    const figmaAt = (value: number) => opacityState({ "opacity/full": value });

    it("record 50, file 0.4, Figma 40: unchanged, with no update and no conflict, and listed", async () => {
      const { res, body, fake } = await importInto(fullFile(50, 0.4), { state: figmaAt(40) });

      expect(res.isError).toBeUndefined();
      expect(body.diff.summary.toUpdate).toBe(0);
      expect(body.sync.conflicts).toEqual([]);
      expect(valueWrites(fake)).toEqual([]);
      expect(body.opacityConverted).toEqual([conversion(FULL, 0.4, 40)]);
    });

    it("record 50, file 0.4, Figma 60: a conflict whose file value is 40, settled by onConflict", async () => {
      const ask = await importInto(fullFile(50, 0.4), { state: figmaAt(60) });
      expect(ask.res.isError).toBe(true);
      expect(ask.body.mode).toBe("conflicts");
      expect(ask.body.sync.conflicts).toEqual([
        { path: FULL, mode: "Default", file: { literal: 40 }, lastExport: { literal: 50 }, figma: { literal: 60 } },
      ]);
      expect(ask.fake.calls).toEqual([]);
      expect(ask.body.opacityConverted).toEqual([conversion(FULL, 0.4, 40)]);

      const settled: Array<[{ onConflict?: string; strategy?: string }, number]> = [
        [{ onConflict: "skip" }, 60],
        [{ onConflict: "code-wins" }, 40],
        [{ strategy: "replace" }, 40],
      ];
      for (const [opts, expected] of settled) {
        const { res, body, fake } = await importInto(fullFile(50, 0.4), { state: figmaAt(60), ...opts });
        expect(res.isError).toBeUndefined();
        expect(valueOf(fake, "opacity/full")).toBe(expected);
        expect(body.opacityConverted).toEqual([conversion(FULL, 0.4, 40)]);
      }
    });

    it("record 40, file 0.4, Figma 60: the file now equals its record, so Figma's 60 is kept", async () => {
      const { res, body, fake } = await importInto(fullFile(40, 0.4), { state: figmaAt(60) });

      expect(res.isError).toBeUndefined();
      expect(body.sync.figmaEditsKept).toEqual([{ path: FULL, mode: "Default" }]);
      expect(body.sync.conflicts).toEqual([]);
      expect(valueOf(fake, "opacity/full")).toBe(60);
      expect(body.opacityConverted).toEqual([conversion(FULL, 0.4, 40)]);
    });

    it("record 0.5, file 0.5, Figma 60: not converted (decision 7), and Figma's 60 is kept", async () => {
      const { res, body, fake } = await importInto(fullFile(0.5, 0.5), { state: figmaAt(60) });

      expect(res.isError).toBeUndefined();
      expect(body.sync.figmaEditsKept).toEqual([{ path: FULL, mode: "Default" }]);
      expect(valueOf(fake, "opacity/full")).toBe(60);
      expect(body.opacityConverted).toEqual([]);
    });

    it("record 0.5, file 0.5, Figma 60, under replace: still not converted, so replace writes 0.5", async () => {
      // Decision 7 is about what the file says, so it holds under every strategy.
      const { res, body, fake } = await importInto(fullFile(0.5, 0.5), { state: figmaAt(60), strategy: "replace" });

      expect(res.isError).toBeUndefined();
      expect(valueOf(fake, "opacity/full")).toBe(0.5);
      expect(body.opacityConverted).toEqual([]);
    });

    it("no record, file 0.4, Figma 40: unchanged, and listed", async () => {
      const { res, body, fake } = await importInto(fullFile(null, 0.4), { state: figmaAt(40) });

      expect(res.isError).toBeUndefined();
      expect(body.diff.summary.toUpdate).toBe(0);
      expect(valueWrites(fake)).toEqual([]);
      expect(body.opacityConverted).toEqual([conversion(FULL, 0.4, 40)]);
    });

    it('record 50, file "40%", Figma 40: unchanged, and not listed', async () => {
      const { res, body, fake } = await importInto(fullFile(50, "40%"), { state: figmaAt(40) });

      expect(res.isError).toBeUndefined();
      expect(body.diff.summary.toUpdate).toBe(0);
      expect(body.sync.conflicts).toEqual([]);
      expect(valueWrites(fake)).toEqual([]);
      expect(body.opacityConverted).toEqual([]);
    });
  });

  it("an export, then an import, of an opacity at 40 is unchanged", async () => {
    const state = opacityState({ "opacity/disabled": 40 });
    const { res, body, fake } = await importInto(tokenFile(() => {}, state), { state });

    expect(res.isError).toBeUndefined();
    expect(body.diff.summary.toUpdate).toBe(0);
    expect(body.opacityConverted).toEqual([]);
    expect(valueWrites(fake)).toEqual([]);
  });

  it("an export, then an import into the same file, of one at 0.5 leaves it at 0.5", async () => {
    const { res, body, fake } = await importInto(tokenFile());

    expect(res.isError).toBeUndefined();
    expect(body.diff.summary.toUpdate).toBe(0);
    expect(body.opacityConverted).toEqual([]);
    expect(valueWrites(fake)).toEqual([]);
    expect(valueOf(fake, "opacity/hairline")).toBe(0.5);
  });

  it("the same file imported into another file converts it, and says so", async () => {
    const { res, body, fake } = await importInto(exportFrom(opacityState(), "OTHER")[0].content);

    expect(res.isError).toBeUndefined();
    expect(valueOf(fake, "opacity/hairline")).toBe(50);
    expect(body.opacityConverted).toEqual([conversion("Opacity::opacity.hairline", 0.5, 50)]);
    expect(body.recordsIgnored).toEqual([{ file: "<inline>", exportedFrom: "OTHER" }]);
    expect(body.warnings).toContain(fractionsWarning(1));
  });

  it("the same file with its records removed converts it too", async () => {
    const payload = tokenFile((doc) => {
      delete mcp(at(doc, "opacity/hairline")).lastSyncedValue;
    });
    const { res, body, fake } = await importInto(payload);

    expect(res.isError).toBeUndefined();
    expect(valueOf(fake, "opacity/hairline")).toBe(50);
    expect(body.opacityConverted).toEqual([conversion("Opacity::opacity.hairline", 0.5, 50)]);
  });

  it("an update whose token gives no scopes uses the variable's current scopes in Figma", async () => {
    const payload = tokenFile((doc) => {
      const strong = at(doc, "overlay/strong");
      strong.$value = 0.4;
      delete mcp(strong).scopes;
      const named = at(doc, "overlay/opacity");
      named.$value = 0.5;
      delete mcp(named).scopes;
    });
    const { res, body, fake } = await importInto(payload);

    expect(res.isError).toBeUndefined();
    // ["OPACITY"] makes it an opacity.
    expect(valueOf(fake, "overlay/strong")).toBe(40);
    // ["CORNER_RADIUS"] makes it none, whatever its name says.
    expect(valueOf(fake, "overlay/opacity")).toBe(0.5);
    expect(variableIn(fake, "Opacity", "overlay/strong").scopes).toEqual(["OPACITY"]);
    expect(variableIn(fake, "Opacity", "overlay/opacity").scopes).toEqual(["CORNER_RADIUS"]);
    expect(body.opacityConverted).toEqual([conversion("Opacity::overlay.strong", 0.4, 40)]);
  });

  it("an update whose token's scopes aren't all strings uses the variable's current scopes in Figma", async () => {
    const payload = tokenFile((doc) => {
      const strong = at(doc, "overlay/strong");
      strong.$value = 0.4;
      mcp(strong).scopes = ["OPACITY", 1];
      const space = at(doc, "space/4");
      space.$value = 0.4;
      mcp(space).scopes = ["OPACITY", 1];
    });
    const { body, fake } = await importInto(payload);

    // Figma's ["OPACITY"] makes overlay/strong an opacity.
    expect(valueOf(fake, "overlay/strong")).toBe(40);
    // space/4 has no specific scopes in Figma, and its name isn't an opacity's.
    expect(valueOf(fake, "space/4")).toBe(0.4);
    expect(body.opacityConverted).toEqual([conversion("Opacity::overlay.strong", 0.4, 40)]);
  });

  it("an update whose token gives scopes uses the token's", async () => {
    const payload = tokenFile((doc) => {
      const space = at(doc, "space/4");
      space.$value = 0.5;
      mcp(space).scopes = ["OPACITY"];
      const named = at(doc, "overlay/opacity");
      named.$value = 0.5;
      mcp(named).scopes = ["COLOR_OPACITY"];
      const strong = at(doc, "overlay/strong");
      strong.$value = 0.4;
      mcp(strong).scopes = ["CORNER_RADIUS"];
    });
    const { res, body, fake } = await importInto(payload);

    expect(res.isError).toBeUndefined();
    expect(valueOf(fake, "space/4")).toBe(50);
    expect(variableIn(fake, "Opacity", "space/4").scopes).toEqual(["OPACITY"]);
    expect(valueOf(fake, "overlay/opacity")).toBe(50);
    expect(variableIn(fake, "Opacity", "overlay/opacity").scopes).toEqual(["COLOR_OPACITY"]);
    expect(valueOf(fake, "overlay/strong")).toBe(0.4);
    expect(variableIn(fake, "Opacity", "overlay/strong").scopes).toEqual(["CORNER_RADIUS"]);
    expect(convertedOf(body)).toEqual([
      conversion("Opacity::overlay.opacity", 0.5, 50),
      conversion("Opacity::space.4", 0.5, 50),
    ]);

    // ALL_SCOPES and [] have no opinion, and overlay/strong's name isn't an opacity's.
    for (const scopes of [["ALL_SCOPES"], []]) {
      const reset = tokenFile((doc) => {
        const strong = at(doc, "overlay/strong");
        strong.$value = 0.4;
        mcp(strong).scopes = scopes;
      });
      const run = await importInto(reset);
      expect(run.res.isError).toBeUndefined();
      expect(valueOf(run.fake, "overlay/strong")).toBe(0.4);
      expect(variableIn(run.fake, "Opacity", "overlay/strong").scopes).toEqual(scopes);
      expect(run.body.opacityConverted).toEqual([]);
    }
  });

  it("scopes Figma refuses don't count: the variable keeps its own, and the rule uses them", async () => {
    // space/4 has no scopes in Figma (ALL_SCOPES), and its name isn't an opacity's.
    const payload = tokenFile((doc) => {
      const space = at(doc, "space/4");
      space.$value = 0.4;
      mcp(space).scopes = ["OPACITY", "OPACITY"];
    });
    const { body, fake } = await importInto(payload);

    expect(valueOf(fake, "space/4")).toBe(0.4);
    expect(variableIn(fake, "Opacity", "space/4").scopes).toEqual(["ALL_SCOPES"]);
    expect(body.opacityConverted).toEqual([]);
    expect(body.applyResult.partlyApplied).toBe(1);
    expect(body.applyResult.errors).toEqual([
      expect.objectContaining({
        phase: "update",
        key: "Opacity::space.4",
        error: expect.stringContaining("Duplicate scopes"),
      }),
    ]);

    // ALL_SCOPES beside another scope is refused too: overlay/strong keeps its
    // ["OPACITY"], so its 0.4 converts, though the token's list names no opacity alone.
    const beside = await importInto(
      tokenFile((doc) => {
        const strong = at(doc, "overlay/strong");
        strong.$value = 0.4;
        mcp(strong).scopes = ["ALL_SCOPES", "OPACITY"];
      }),
    );
    expect(valueOf(beside.fake, "overlay/strong")).toBe(40);
    expect(variableIn(beside.fake, "Opacity", "overlay/strong").scopes).toEqual(["OPACITY"]);
    expect(beside.body.opacityConverted).toEqual([conversion("Opacity::overlay.strong", 0.4, 40)]);
    expect(beside.body.applyResult.partlyApplied).toBe(1);
    expect(beside.body.applyResult.errors).toEqual([
      expect.objectContaining({
        phase: "update",
        key: "Opacity::overlay.strong",
        error: expect.stringContaining("If ALL_SCOPES is set, other scopes cannot be set"),
      }),
    ]);

    // A create with them has none.
    const created = tokenFile((doc) => {
      doc.opacity.fade = { dup: numberToken(0.4, { figmaResolvedType: "FLOAT", scopes: ["OPACITY", "OPACITY"] }) };
    });
    const run = await importInto(created);
    const dup = variableIn(run.fake, "Opacity", "fade/dup");
    expect(dup.valuesByMode.mD).toBe(0.4);
    expect(dup.scopes).toEqual(["ALL_SCOPES"]);
    expect(run.body.applyResult.created).toBe(1);
    expect(run.body.applyResult.errors).toEqual([
      { phase: "create", key: "Opacity::fade.dup", variableId: dup.id, error: "scopes: in set_scopes: Duplicate scopes" },
    ]);
    expect(run.body.opacityConverted).toEqual([]);
  });

  it("a create uses the token's scopes and name", async () => {
    const payload = tokenFile((doc) => {
      doc.opacity.fade = { strong: numberToken(0.25, { figmaResolvedType: "FLOAT", scopes: ["OPACITY"] }) };
      doc.opacity.opacity.new = numberToken(0.3, { figmaResolvedType: "FLOAT" });
      doc.opacity.gap = { new: numberToken(0.3, { figmaResolvedType: "FLOAT" }) };
      // No figmaResolvedType: createResolvedType infers FLOAT from "number".
      doc.opacity.opacity.bare = numberToken(0.3);
    });
    const { res, body, fake } = await importInto(payload);

    expect(res.isError).toBeUndefined();
    expect(body.applyResult).toEqual(expect.objectContaining({ created: 4, failed: 0, errors: [] }));
    expect(valueOf(fake, "fade/strong")).toBe(25);
    expect(variableIn(fake, "Opacity", "fade/strong").scopes).toEqual(["OPACITY"]);
    expect(valueOf(fake, "opacity/new")).toBe(30);
    expect(valueOf(fake, "gap/new")).toBe(0.3);
    expect(variableIn(fake, "Opacity", "opacity/bare").resolvedType).toBe("FLOAT");
    expect(valueOf(fake, "opacity/bare")).toBe(30);
    expect(convertedOf(body)).toEqual([
      conversion("Opacity::fade.strong", 0.25, 25),
      conversion("Opacity::opacity.bare", 0.3, 30),
      conversion("Opacity::opacity.new", 0.3, 30),
    ]);
  });

  it("a rename is judged by its new name, and by the variable's scopes and use", async () => {
    // Each keeps its variableId, so it pairs as a rename.
    const payload = tokenFile((doc) => {
      doc.opacity.opacity.space = { ...at(doc, "space/4"), $value: 0.5 };
      delete doc.opacity.space;
      doc.opacity.fill = { full: { ...at(doc, "opacity/full"), $value: 0.5 } };
      delete doc.opacity.opacity.full;
      const strong = at(doc, "overlay/strong");
      delete mcp(strong).scopes;
      doc.opacity.overlay.heavy = { ...strong, $value: 0.4 };
      delete doc.opacity.overlay.strong;
    });
    const { res, body, fake } = await importInto(payload);

    expect(res.isError).toBeUndefined();
    expect(body.applyResult.renamed).toBe(3);
    // The new name is an opacity's.
    expect(byId(fake, "VariableID:1:6")).toEqual(expect.objectContaining({ name: "opacity/space", valuesByMode: { mD: 50 } }));
    // The new name isn't, and the variable has no scopes.
    expect(byId(fake, "VariableID:1:2")).toEqual(expect.objectContaining({ name: "fill/full", valuesByMode: { mD: 0.5 } }));
    // The token gives no scopes, so Figma's ["OPACITY"] decide.
    expect(byId(fake, "VariableID:1:4")).toEqual(
      expect.objectContaining({ name: "overlay/heavy", valuesByMode: { mD: 40 }, scopes: ["OPACITY"] }),
    );
    expect(convertedOf(body)).toEqual([
      conversion("Opacity::opacity.space", 0.5, 50),
      conversion("Opacity::overlay.heavy", 0.4, 40),
    ]);
  });

  it("a composed colour's opacity part converts, whatever its name", async () => {
    const state = composedState();
    const { res, body, fake } = await importInto(
      tokenFile((doc) => {
        at(doc, "p/pct").$value = 0.4;
      }, state),
      { state },
    );
    expect(res.isError).toBeUndefined();
    expect(byId(fake, PCT).valuesByMode).toEqual({ mD: 40 });
    expect(body.opacityConverted).toEqual([conversion("Opacity::p.pct", 0.4, 40)]);

    const renamed = await importInto(
      tokenFile((doc) => {
        doc.opacity.p.percent = { ...at(doc, "p/pct"), $value: 0.4 };
        delete doc.opacity.p.pct;
      }, state),
      { state },
    );
    expect(renamed.res.isError).toBeUndefined();
    expect(byId(renamed.fake, PCT)).toEqual(expect.objectContaining({ name: "p/percent", valuesByMode: { mD: 40 } }));
    expect(renamed.body.opacityConverted).toEqual([conversion("Opacity::p.percent", 0.4, 40)]);
  });

  describe("under replace, the composed use is judged as it will be after the deletes", () => {
    /** `state`'s export with color/scrim removed (and the Other group, when `dropOther`), and p/pct at 0.4. */
    const replaceFile = (state: FigmaState, dropOther = false) =>
      tokenFile((doc) => {
        delete doc.theme.color.scrim;
        if (dropOther) delete doc.other;
        at(doc, "p/pct").$value = 0.4;
      }, state);

    it("color/scrim was the only use: it's deleted, and p/pct is written as 0.4", async () => {
      const state = composedState();
      const { res, body, fake } = await importInto(replaceFile(state), { state, strategy: "replace" });

      expect(res.isError).toBeUndefined();
      expect(byId(fake, "VariableID:2:1")).toBeUndefined();
      expect(byId(fake, PCT).valuesByMode).toEqual({ mD: 0.4 });
      expect(body.opacityConverted).toEqual([]);
    });

    it("color/veil, kept in the file, still uses it: p/pct is written as 40", async () => {
      const state = composedState({ veil: true });
      const { res, body, fake } = await importInto(replaceFile(state), { state, strategy: "replace" });

      expect(res.isError).toBeUndefined();
      expect(byId(fake, "VariableID:2:1")).toBeUndefined();
      expect(byId(fake, "VariableID:2:3")).toBeDefined();
      expect(byId(fake, PCT).valuesByMode).toEqual({ mD: 40 });
      expect(body.opacityConverted).toEqual([conversion("Opacity::p.pct", 0.4, 40)]);
    });

    it("other/scrim, in a collection the files don't name, isn't deleted: p/pct is written as 40", async () => {
      const state = composedState({ other: true });
      const { res, body, fake } = await importInto(replaceFile(state, true), { state, strategy: "replace" });

      expect(res.isError).toBeUndefined();
      expect(byId(fake, "VariableID:2:1")).toBeUndefined();
      expect(byId(fake, "VariableID:3:1")).toBeDefined();
      expect(byId(fake, PCT).valuesByMode).toEqual({ mD: 40 });
      expect(body.opacityConverted).toEqual([conversion("Opacity::p.pct", 0.4, 40)]);
    });
  });
});

// ============================================================================
// Review Focus
// ============================================================================

describe("Review Focus", () => {
  it("an opacity token whose value is an alias is written as an alias, and its target converts on its own", async () => {
    const payload = tokenFile((doc) => {
      at(doc, "opacity/disabled").$value = "{opacity.opacity.full}";
      at(doc, "opacity/full").$value = 0.4;
    });
    const { res, body, fake } = await importInto(payload);

    expect(res.isError).toBeUndefined();
    expect(valueOf(fake, "opacity/disabled")).toEqual({ type: "VARIABLE_ALIAS", id: "VariableID:1:2" });
    expect(valueOf(fake, "opacity/full")).toBe(40);
    expect(body.opacityConverted).toEqual([conversion("Opacity::opacity.full", 0.4, 40)]);
  });

  it("a two-mode opacity converts mode by mode", async () => {
    const state = fadeState(0.5, 60);
    const payload = edit(exportFrom(state, "FILE")[0].content, (doc) => {
      mcp(doc.fade.opacity.hint).modes.Dark = 0.4;
    });
    const { res, body, fake } = await importInto(payload, { state });

    expect(res.isError).toBeUndefined();
    expect(variableIn(fake, "Fade", "opacity/hint").valuesByMode).toEqual({ mL: 0.5, mK: 40 });
    expect(body.opacityConverted).toEqual([conversion("Fade::opacity.hint", 0.4, 40, "Dark")]);
  });

  it("split-mode files keep each mode's provenance", async () => {
    const [light] = exportFrom(fadeState(0.5, 0.5), "FILE", { splitByMode: true });
    const [, dark] = exportFrom(fadeState(0.5, 0.5), "OTHER", { splitByMode: true });
    expect([light.path, dark.path]).toEqual(["light.tokens.json", "dark.tokens.json"]);
    const { res, body, fake } = await importInto([light, dark], { state: fadeState(0.5, 60) });

    expect(res.isError).toBeUndefined();
    // Light equals its trusted record; Dark has none, its file's records dropped.
    expect(variableIn(fake, "Fade", "opacity/hint").valuesByMode).toEqual({ mL: 0.5, mK: 50 });
    expect(body.opacityConverted).toEqual([conversion("Fade::opacity.hint", 0.5, 50, "Dark")]);
  });

  it("a dry-run and an ask stop list the conversions, and write nothing", async () => {
    const dry = await importInto(
      tokenFile((doc) => {
        at(doc, "opacity/disabled").$value = 0.4;
      }),
      { dryRun: true },
    );
    expect(dry.body.mode).toBe("dry-run");
    expect(dry.body.opacityConverted).toEqual([conversion("Opacity::opacity.disabled", 0.4, 40)]);
    expect(dry.body.diff.samples.toUpdate).toEqual([
      { path: "Opacity::opacity.disabled", before: { Default: { literal: 100 } }, after: { Default: { literal: 40 } } },
    ]);
    expect(dry.body.warnings).toContain(fractionsWarning(1));
    expect(dry.fake.calls).toEqual([]);

    // The converted token is itself the conflict: record 50, file 0.4, Figma 60.
    const state = opacityState({ "opacity/full": 60 });
    const ask = await importInto(
      tokenFile((doc) => {
        at(doc, "opacity/full").$value = 0.4;
      }),
      { state },
    );
    expect(ask.res.isError).toBe(true);
    expect(ask.body.mode).toBe("conflicts");
    expect(ask.body.sync.conflicts).toEqual([
      expect.objectContaining({ path: "Opacity::opacity.full", file: { literal: 40 } }),
    ]);
    expect(ask.body.opacityConverted).toEqual([conversion("Opacity::opacity.full", 0.4, 40)]);
    expect(ask.body.warnings).toContain(fractionsWarning(1));
    expect(ask.fake.calls).toEqual([]);
  });

  it("a file that exported a scoped opacity as a dimension re-imports unchanged", async () => {
    for (const value of [50, { value: 50, unit: "px" }]) {
      const payload = tokenFile((doc) => {
        const strong = at(doc, "overlay/strong");
        strong.$type = "dimension";
        strong.$value = value;
      });
      const { res, body, fake } = await importInto(payload);

      expect(res.isError).toBeUndefined();
      expect(body.diff.summary.toUpdate).toBe(0);
      expect(body.opacityConverted).toEqual([]);
      expect(valueWrites(fake)).toEqual([]);
    }
  });
});
