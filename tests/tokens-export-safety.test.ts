/**
 * Export write checks (#50 item 3): figma_export_tokens builds its whole write
 * plan and checks it before writing anything, for dry-runs too. It refuses a
 * requested collection the file doesn't have, an empty export, a collection
 * with no values in the requested modes, two outputs with one destination and
 * an output location something is in the way of under any strategy; unless
 * `strategy: "replace"`, it also refuses to overwrite a file it can't read or
 * parse, a DTCG file exported from another Figma file or about to be replaced
 * by another format, and tokens the export doesn't manage. A refusal leaves
 * every file on disk as it was.
 */

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { convertFigmaVariablesToDocument } from "../src/core/tokens/figma-converter.js";
import { formatDtcg } from "../src/core/tokens/formatters/dtcg.js";
import {
  assertRequestedCollectionsFound,
  findUnmanagedTokenLoss,
  planExportWrites,
  readRecordedFileKey,
} from "../src/core/tokens-tools.js";
import { captureExportHandlerWith, figmaState, makeMockConnector, type FigmaState } from "./helpers/token-bridge";

// ============================================================================
// Fixtures
// ============================================================================

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "tokens-export-safety-"));
  dirs.push(dir);
  return dir;
}

/** Every file under `dir`, by path, as raw bytes: a refusal must leave it equal. */
function snapshot(dir: string): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else out[p] = readFileSync(p);
    }
  };
  walk(dir);
  return out;
}

const THEME = "VariableCollectionId:1:1";
const SPACING = "VariableCollectionId:2:1";
const BRAND = "VariableCollectionId:3:1";

/** Theme { color/primary, color/accent } and Spacing { space/s }, one mode each. */
function twoCollections(): FigmaState {
  const base = figmaState();
  return {
    variableCollections: [
      ...base.variableCollections,
      {
        id: SPACING,
        name: "Spacing",
        modes: [{ modeId: "m2", name: "Default" }],
        variableIds: ["VariableID:2:10"],
      },
    ],
    variables: [
      ...base.variables,
      {
        id: "VariableID:2:10",
        name: "space/s",
        resolvedType: "FLOAT" as const,
        variableCollectionId: SPACING,
        valuesByMode: { m2: 4 },
      },
    ],
  };
}

/** Theme with Light and Dark modes; Brand with a Default mode only. */
function themeAndBrand(): FigmaState {
  return {
    variableCollections: [
      {
        id: THEME,
        name: "Theme",
        modes: [
          { modeId: "l", name: "Light" },
          { modeId: "d", name: "Dark" },
        ],
        variableIds: ["VariableID:1:10"],
      },
      {
        id: BRAND,
        name: "Brand",
        modes: [{ modeId: "b", name: "Default" }],
        variableIds: ["VariableID:3:10"],
      },
    ],
    variables: [
      {
        id: "VariableID:1:10",
        name: "color/bg",
        resolvedType: "COLOR" as const,
        variableCollectionId: THEME,
        valuesByMode: { l: { r: 1, g: 1, b: 1, a: 1 }, d: { r: 0, g: 0, b: 0, a: 1 } },
      },
      {
        id: "VariableID:3:10",
        name: "brand/primary",
        resolvedType: "COLOR" as const,
        variableCollectionId: BRAND,
        valuesByMode: { b: { r: 1, g: 0, b: 0, a: 1 } },
      },
    ],
  };
}

/** Existing token files, made the way export makes them. */
function exported(
  state: FigmaState,
  opts: { fileKey?: string; collectionIds?: string[]; splitByCollection?: boolean; splitByMode?: boolean } = {},
) {
  const { document } = convertFigmaVariablesToDocument(
    { collections: state.variableCollections, variables: state.variables },
    { figmaFileKey: opts.fileKey ?? "A", collectionIds: opts.collectionIds, mcpVersion: "1.36.0" },
  );
  return formatDtcg(document, {
    target: { format: "dtcg", splitByCollection: opts.splitByCollection, splitByMode: opts.splitByMode },
  }).files;
}

function writeAll(dir: string, files: Array<{ path: string; content: string }>): void {
  for (const f of files) {
    mkdirSync(dirname(join(dir, f.path)), { recursive: true });
    writeFileSync(join(dir, f.path), f.content);
  }
}

/** Parse, change and re-serialize an exported DTCG file. */
function edit(content: string, change: (doc: any) => void): string {
  const doc = JSON.parse(content);
  change(doc);
  return JSON.stringify(doc, null, 2) + "\n";
}

/** A tokens.config.json in `root`. */
function config(root: string, content: Record<string, unknown>): string {
  const path = join(root, "tokens.config.json");
  writeFileSync(path, JSON.stringify(content));
  return path;
}

/** The export handler over one connected file, reading tokens.config.json when a call gives configPath. */
function harness(state: FigmaState = figmaState(), fileKey = "A") {
  const connector = makeMockConnector(state, { fileKey });
  const handler = captureExportHandlerWith(async () => connector, {});
  return { connector, handler };
}

async function run(handler: any, args: Record<string, unknown>) {
  const res = await handler(args);
  return { res, body: JSON.parse(res.content[0].text) };
}

/** A refusal: an error that starts with the prefix, says nothing was written and names the file read. */
function expectRefused(r: { res: any; body: any }, file = 'Figma file "Test file" (A)'): string {
  expect(r.res.isError).toBe(true);
  const error: string = r.body.error;
  expect(error).toMatch(/^\[figma-console-mcp\] /);
  expect(error).toMatch(/[Nn]othing was written/);
  expect(error).toContain(file);
  return error;
}

function expectWritten(r: { res: any; body: any }): void {
  expect(r.res.isError).toBeUndefined();
  expect(r.body.success).toBe(true);
}

// Root reads and writes past file modes, so the mode-based cases can't run as root.
const itUnlessRoot = process.getuid?.() === 0 ? it.skip : it;

// ============================================================================
// Refused under any strategy
// ============================================================================

describe("export refusals under any strategy", () => {
  it("refuses collectionIds that match nothing in the file it read, listing that file's collections, even under replace", async () => {
    const dir = folder();
    writeAll(dir, exported(figmaState()));
    const before = snapshot(dir);
    const { handler } = harness();

    for (const strategy of [undefined, "merge", "replace", "dry-run"]) {
      const r = await run(handler, {
        format: "dtcg",
        outputPath: dir,
        collectionIds: ["VariableCollectionId:9:9"],
        ...(strategy ? { strategy } : {}),
      });
      const error = expectRefused(r);
      expect(error).toContain('not found in Figma file "Test file" (A): VariableCollectionId:9:9');
      expect(error).toContain(`Theme [${THEME}]`);
      expect(snapshot(dir)).toEqual(before);
    }

    // Inline too: the check comes before conversion, not before the write.
    const inline = await run(handler, { format: "dtcg", collectionIds: ["VariableCollectionId:9:9"] });
    expectRefused(inline);
  });

  it("refuses when only some requested collections are found", async () => {
    const dir = folder();
    writeAll(dir, exported(twoCollections()));
    const before = snapshot(dir);
    const { handler } = harness(twoCollections());

    const r = await run(handler, {
      format: "dtcg",
      outputPath: dir,
      collectionIds: [THEME, "VariableCollectionId:9:9"],
      strategy: "replace",
    });
    const error = expectRefused(r);
    expect(error).toContain("1 of 2 requested collection(s) not found");
    expect(error).toContain(": VariableCollectionId:9:9.");
    expect(error).not.toContain(`: ${THEME}`);
    expect(error).toContain(`Spacing [${SPACING}]`);
    expect(snapshot(dir)).toEqual(before);
  });

  it("refuses an export with 0 tokens over an existing file, even under replace", async () => {
    const dir = folder();
    writeAll(dir, exported(figmaState()));
    const before = snapshot(dir);
    const base = figmaState();
    const empty: FigmaState = {
      variableCollections: [{ ...base.variableCollections[0], variableIds: [] }],
      variables: [],
    };
    const { handler } = harness(empty);

    for (const strategy of ["merge", "replace", "dry-run"]) {
      const r = await run(handler, { format: "dtcg", outputPath: dir, strategy });
      const error = expectRefused(r);
      expect(error).toContain("0 tokens");
      expect(error).toContain(join(dir, "tokens.tokens.json"));
      expect(snapshot(dir)).toEqual(before);
    }

    // Returned inline, it's a warning.
    const inline = await run(handler, { format: "dtcg" });
    expectWritten(inline);
    expect(inline.body.warnings.join(" ")).toContain("0 tokens");
  });

  it("refuses a split-by-collection export when one collection has no values in the requested modes, leaving both files as they were", async () => {
    const dir = folder();
    writeAll(dir, exported(themeAndBrand(), { splitByCollection: true }));
    expect(Object.keys(snapshot(dir)).sort()).toEqual([join(dir, "brand.tokens.json"), join(dir, "theme.tokens.json")]);
    const before = snapshot(dir);
    const { handler } = harness(themeAndBrand());

    for (const strategy of ["merge", "replace"]) {
      const r = await run(handler, {
        format: "dtcg",
        outputPath: dir,
        splitByCollection: true,
        modes: ["Light"],
        strategy,
      });
      const error = expectRefused(r);
      expect(error).toContain(`"Brand" [${BRAND}]`);
      expect(error).toContain('"Light"');
      expect(error).toContain("collectionIds");
      expect(error).not.toContain('"Theme"');
      expect(snapshot(dir)).toEqual(before);
    }
  });

  it("refuses the same in a combined file", async () => {
    const dir = folder();
    writeAll(dir, exported(themeAndBrand()));
    const before = snapshot(dir);
    const { handler } = harness(themeAndBrand());

    const r = await run(handler, { format: "dtcg", outputPath: dir, modes: ["Light"], strategy: "replace" });
    const error = expectRefused(r);
    expect(error).toContain(`"Brand" [${BRAND}]`);
    expect(snapshot(dir)).toEqual(before);

    // Returned inline, it's a warning that names the collection.
    const inline = await run(handler, { format: "dtcg", modes: ["Light"] });
    expectWritten(inline);
    expect(inline.body.warnings.join(" ")).toContain(`"Brand" [${BRAND}]`);

    // Leaving Brand out writes the Light values.
    const scoped = await run(handler, { format: "dtcg", outputPath: dir, modes: ["Light"], collectionIds: [THEME], strategy: "replace" });
    expectWritten(scoped);
    expect(readFileSync(join(dir, "tokens.tokens.json"), "utf-8")).not.toContain("brand");
  });

  it("refuses two outputs with the same destination", async () => {
    // A config filename together with splitByMode: three modes, one file name.
    const root = folder();
    const configPath = config(root, {
      source: { dir: "tokens", canonical: "dtcg" },
      generated: { dir: "gen", formats: [{ format: "dtcg", filename: "tokens.tokens.json", splitByMode: true }] },
    });
    const before = snapshot(root);
    const { handler } = harness(themeAndBrand());

    for (const strategy of ["replace", "dry-run"]) {
      const r = await run(handler, { configPath, strategy });
      const error = expectRefused(r);
      expect(error).toContain(`"${join(root, "tokens", "tokens.tokens.json")}"`);
      expect(error).toContain('dtcg output "tokens.tokens.json" 3 times');
      expect(snapshot(root)).toEqual(before);
    }

    // Inline: two mode names that become the same file name.
    const state: FigmaState = {
      variableCollections: [
        {
          id: THEME,
          name: "Theme",
          modes: [
            { modeId: "l1", name: "Light" },
            { modeId: "l2", name: "light" },
          ],
          variableIds: ["VariableID:1:10"],
        },
      ],
      variables: [
        {
          id: "VariableID:1:10",
          name: "color/bg",
          resolvedType: "COLOR" as const,
          variableCollectionId: THEME,
          valuesByMode: { l1: { r: 1, g: 1, b: 1, a: 1 }, l2: { r: 0, g: 0, b: 0, a: 1 } },
        },
      ],
    };
    const inlineHandler = captureExportHandlerWith(async () => makeMockConnector(state, { fileKey: "A" }));
    const inline = await run(inlineHandler, { format: "dtcg", splitByMode: true });
    const error = expectRefused(inline);
    expect(error).toContain('"light.tokens.json"');
  });
});

// ============================================================================
// Refused unless strategy: "replace"
// ============================================================================

describe("overwrite checks", () => {
  it("refuses to drop a hand-added token from an existing DTCG file", async () => {
    const dir = folder();
    const [file] = exported(figmaState());
    writeAll(dir, [
      { path: file.path, content: edit(file.content, (doc) => (doc.theme.color.handAdded = { $type: "color", $value: "#123456" })) },
    ]);
    const before = snapshot(dir);
    const { handler } = harness();

    for (const strategy of [undefined, "merge"]) {
      const r = await run(handler, { format: "dtcg", outputPath: dir, ...(strategy ? { strategy } : {}) });
      const error = expectRefused(r);
      expect(error).toContain("theme.color.handAdded");
      expect(error).toContain('strategy: "replace"');
      expect(snapshot(dir)).toEqual(before);
    }

    const forced = await run(handler, { format: "dtcg", outputPath: dir, strategy: "replace" });
    expectWritten(forced);
    const after = readFileSync(join(dir, file.path), "utf-8");
    expect(after).not.toContain("handAdded");
    expect(after).toContain("primary");
  });

  it("refuses a scoped export that would drop another collection's tokens from a combined file", async () => {
    const dir = folder();
    writeAll(dir, exported(twoCollections()));
    const before = snapshot(dir);
    const { handler } = harness(twoCollections());

    const r = await run(handler, { format: "dtcg", outputPath: dir, collectionIds: [THEME] });
    const error = expectRefused(r);
    expect(error).toContain("1 token(s) from collections this export doesn't write to this file (spacing.space.s)");
    expect(snapshot(dir)).toEqual(before);
  });

  it("refuses to overwrite a file exported from another Figma file, naming both", async () => {
    const dir = folder();
    writeAll(dir, exported(figmaState(), { fileKey: "OTHER" }));
    const before = snapshot(dir);
    const { handler } = harness();
    const path = join(dir, "tokens.tokens.json");

    for (const strategy of ["merge", "dry-run"]) {
      const r = await run(handler, { format: "dtcg", outputPath: dir, strategy });
      const error = expectRefused(r);
      expect(error).toContain(`"${path}" was exported from Figma file OTHER, but this export read Figma file "Test file" (A)`);
      expect(error).toContain('strategy: "replace"');
      expect(snapshot(dir)).toEqual(before);
    }

    const forced = await run(handler, { format: "dtcg", outputPath: dir, strategy: "replace" });
    expectWritten(forced);
    expect(readRecordedFileKey(readFileSync(path, "utf-8"))).toBe("A");
  });

  it("treats a branch and its main file as different files", async () => {
    const root = folder();
    const dir = join(root, "out");
    writeAll(dir, exported(figmaState(), { fileKey: "MAIN" }));
    const configPath = config(root, { figmaFile: "https://www.figma.com/design/MAIN/branch/BRANCH/Name" });
    const before = snapshot(root);
    const { handler } = harness(figmaState(), "BRANCH");

    const r = await run(handler, { configPath, format: "dtcg", outputPath: dir });
    const error = expectRefused(r, 'Figma file "Test file" (BRANCH)');
    expect(error).toContain("was exported from Figma file MAIN");
    expect(snapshot(root)).toEqual(before);
  });

  it("refuses the other-file overwrite when the existing file starts with a UTF-8 BOM", async () => {
    const dir = folder();
    const [file] = exported(figmaState(), { fileKey: "OTHER" });
    writeAll(dir, [{ path: file.path, content: "\uFEFF" + file.content }]);
    const before = snapshot(dir);
    const { handler } = harness();

    const error = expectRefused(await run(handler, { format: "dtcg", outputPath: dir }));
    expect(error).toContain("was exported from Figma file OTHER");
    expect(snapshot(dir)).toEqual(before);
  });

  it("overwrites an older DTCG file that records no Figma file", async () => {
    const dir = folder();
    const [file] = exported(figmaState());
    writeAll(dir, [
      { path: file.path, content: edit(file.content, (doc) => delete doc.$extensions["figma-console-mcp"].figmaFileKey) },
    ]);
    const { handler } = harness();

    expectWritten(await run(handler, { format: "dtcg", outputPath: dir }));
    expect(readRecordedFileKey(readFileSync(join(dir, file.path), "utf-8"))).toBe("A");
  });

  it("overwrites a DTCG file exported from another Figma file when it records none (#95)", async () => {
    // The limit the export's description states: with no recorded file there is
    // nothing to check the source against. A check added later changes this test.
    const dir = folder();
    const [file] = exported(figmaState(), { fileKey: "OTHER" });
    writeAll(dir, [
      { path: file.path, content: edit(file.content, (doc) => delete doc.$extensions["figma-console-mcp"].figmaFileKey) },
    ]);
    const { handler } = harness();

    expectWritten(await run(handler, { format: "dtcg", outputPath: dir }));
    expect(readRecordedFileKey(readFileSync(join(dir, file.path), "utf-8"))).toBe("A");
  });

  itUnlessRoot("refuses to overwrite a file it can't read, and replace overrides it", async () => {
    const dir = folder();
    writeAll(dir, exported(figmaState()));
    const path = join(dir, "tokens.tokens.json");
    const before = snapshot(dir);
    const { handler } = harness();

    chmodSync(path, 0o200); // writable, not readable
    let error: string;
    try {
      error = expectRefused(await run(handler, { format: "dtcg", outputPath: dir }));
    } finally {
      chmodSync(path, 0o644);
    }
    expect(error).toContain(`"${path}" exists but couldn't be read`);
    expect(error).toContain('strategy: "replace"');
    expect(snapshot(dir)).toEqual(before);

    chmodSync(path, 0o200);
    let forced: { res: any; body: any };
    try {
      forced = await run(handler, { format: "dtcg", outputPath: dir, strategy: "replace" });
    } finally {
      chmodSync(path, 0o644);
    }
    expectWritten(forced);
    expect(readFileSync(path)).not.toEqual(before[path]);
    expect(readRecordedFileKey(readFileSync(path, "utf-8"))).toBe("A");
  });

  it("refuses to overwrite an unparseable DTCG file", async () => {
    const dir = folder();
    const [file] = exported(figmaState());
    const path = join(dir, file.path);
    writeAll(dir, [{ path: file.path, content: "<<<<<<< HEAD\n" + file.content + "=======\n{}\n>>>>>>> theirs\n" }]);
    const before = snapshot(dir);
    const { handler } = harness();

    const error = expectRefused(await run(handler, { format: "dtcg", outputPath: dir }));
    expect(error).toContain(`"${path}" isn't valid JSON`);
    expect(snapshot(dir)).toEqual(before);

    // replace overrides it.
    expectWritten(await run(handler, { format: "dtcg", outputPath: dir, strategy: "replace" }));
    expect(readFileSync(path, "utf-8")).not.toContain("<<<<<<<");
    expect(readRecordedFileKey(readFileSync(path, "utf-8"))).toBe("A");

    // An empty placeholder file is fine to fill.
    writeFileSync(path, "");
    expectWritten(await run(handler, { format: "dtcg", outputPath: dir }));
    expect(readFileSync(path, "utf-8")).toContain("primary");
  });

  it("refuses to replace a DTCG token file with css-vars output", async () => {
    const root = folder();
    writeAll(join(root, "tokens"), exported(figmaState()));
    const configPath = config(root, {
      source: { dir: "tokens", canonical: "dtcg" },
      generated: { dir: "tokens", formats: [{ format: "css-vars", filename: "tokens.tokens.json" }] },
    });
    const before = snapshot(root);
    const { handler } = harness();

    const error = expectRefused(await run(handler, { configPath }));
    expect(error).toContain(`"${join(root, "tokens", "tokens.tokens.json")}" is a DTCG token file (2 tokens)`);
    expect(error).toContain("css-vars output");
    expect(snapshot(root)).toEqual(before);

    expectWritten(await run(handler, { configPath, strategy: "replace" }));
    expect(readFileSync(join(root, "tokens", "tokens.tokens.json"), "utf-8")).toContain(":root");
  });

  it("refuses to replace a DTCG token file with output in another JSON format", async () => {
    // No other format writes $value leaves, so every recorded token would read as deleted in Figma.
    for (const format of ["json-nested", "json-flat", "style-dictionary-v3"]) {
      const root = folder();
      writeAll(join(root, "tokens"), exported(figmaState()));
      const configPath = config(root, {
        source: { dir: "tokens", canonical: "dtcg" },
        generated: { dir: "tokens", formats: [{ format, filename: "tokens.tokens.json" }] },
      });
      const before = snapshot(root);
      const { handler } = harness();

      for (const strategy of [undefined, "merge", "dry-run"]) {
        const error = expectRefused(await run(handler, { configPath, ...(strategy ? { strategy } : {}) }));
        expect(error).toContain(`"${join(root, "tokens", "tokens.tokens.json")}" is a DTCG token file (2 tokens)`);
        expect(error).toContain(`${format} output`);
        expect(snapshot(root)).toEqual(before);
      }

      // replace overrides it: the file is converted.
      expectWritten(await run(handler, { configPath, strategy: "replace" }));
      const after = readFileSync(join(root, "tokens", "tokens.tokens.json"), "utf-8");
      expect(after).not.toContain("$value");
      expect(readRecordedFileKey(after)).toBeNull();
    }
  });

  it("a refusal on the second file leaves the first file unwritten", async () => {
    // css-vars is planned first and has no checks of its own; the DTCG file after it is refused.
    const root = folder();
    const configPath = config(root, {
      source: { dir: "tokens", canonical: "dtcg" },
      generated: { dir: "gen", formats: [{ format: "css-vars" }, { format: "dtcg" }] },
    });
    mkdirSync(join(root, "gen"));
    writeFileSync(join(root, "gen", "tokens.css"), ":root {\n  --color-primary: #000000;\n}\n");
    const [file] = exported(figmaState());
    writeAll(join(root, "tokens"), [
      { path: file.path, content: edit(file.content, (doc) => (doc.theme.mine = { $type: "number", $value: 1 })) },
    ]);
    const before = snapshot(root);
    const { handler } = harness();

    const error = expectRefused(await run(handler, { configPath }));
    expect(error).toContain("theme.mine");
    expect(snapshot(root)).toEqual(before);
  });

  it("lets a token deleted in Figma drop out of the file", async () => {
    const dir = folder();
    writeAll(dir, exported(figmaState()));
    const base = figmaState();
    const { handler } = harness({
      variableCollections: [{ ...base.variableCollections[0], variableIds: ["VariableID:1:10"] }],
      variables: base.variables.filter((v) => v.id !== "VariableID:1:11"),
    });

    expectWritten(await run(handler, { format: "dtcg", outputPath: dir }));
    const after = readFileSync(join(dir, "tokens.tokens.json"), "utf-8");
    expect(after).toContain("primary");
    expect(after).not.toContain("accent");
  });

  it("lets a collection's last variable, deleted in Figma, drop out of a combined file", async () => {
    const dir = folder();
    writeAll(dir, exported(twoCollections()));
    const state = twoCollections();
    const { handler } = harness({
      variableCollections: state.variableCollections.map((c) => (c.id === SPACING ? { ...c, variableIds: [] } : c)),
      variables: state.variables.filter((v) => v.variableCollectionId !== SPACING),
    });

    expectWritten(await run(handler, { format: "dtcg", outputPath: dir }));
    expect(readFileSync(join(dir, "tokens.tokens.json"), "utf-8")).not.toContain('"s"');
  });

  it("lets a split-by-mode file lose a collection that lost the mode in Figma", async () => {
    const dir = folder();
    const both: FigmaState = {
      variableCollections: [
        { ...themeAndBrand().variableCollections[0] },
        { id: BRAND, name: "Brand", modes: themeAndBrand().variableCollections[0].modes, variableIds: ["VariableID:3:10"] },
      ],
      variables: [
        themeAndBrand().variables[0],
        { ...themeAndBrand().variables[1], valuesByMode: { l: { r: 1, g: 0, b: 0, a: 1 }, d: { r: 0, g: 0, b: 1, a: 1 } } },
      ],
    };
    writeAll(dir, exported(both, { splitByMode: true }));
    // The designer removes Dark from Brand only.
    const { handler } = harness({
      variableCollections: [both.variableCollections[0], { ...both.variableCollections[1], modes: [both.variableCollections[1].modes[0]] }],
      variables: [both.variables[0], { ...both.variables[1], valuesByMode: { l: { r: 1, g: 0, b: 0, a: 1 } } }],
    });

    expectWritten(await run(handler, { format: "dtcg", outputPath: dir, splitByMode: true }));
    expect(readFileSync(join(dir, "dark.tokens.json"), "utf-8")).not.toContain("brand");
  });

  it("a split-by-collection file speaks only for its own collection", async () => {
    const dir = folder();
    const files = exported(twoCollections(), { splitByCollection: true });
    const theme = files.find((f) => f.path === "theme.tokens.json")!;
    const spacing = files.find((f) => f.path === "spacing.tokens.json")!;
    // A Spacing token, with its record, pasted into the Theme file.
    const borrowed = JSON.parse(spacing.content).spacing.space.s;
    writeAll(dir, [spacing, { path: theme.path, content: edit(theme.content, (doc) => (doc.theme.borrowed = borrowed)) }]);
    const before = snapshot(dir);
    const { handler } = harness(twoCollections());

    const error = expectRefused(await run(handler, { format: "dtcg", outputPath: dir, splitByCollection: true }));
    expect(error).toContain("theme.borrowed");
    expect(error).toContain(join(dir, "theme.tokens.json"));
    expect(snapshot(dir)).toEqual(before);
  });

  it("a dry-run reports the refusal and writes nothing", async () => {
    const dir = folder();
    const [file] = exported(figmaState());
    writeAll(dir, [
      { path: file.path, content: edit(file.content, (doc) => (doc.theme.color.handAdded = { $type: "color", $value: "#123456" })) },
    ]);
    const before = snapshot(dir);
    const { handler } = harness();

    const error = expectRefused(await run(handler, { format: "dtcg", outputPath: dir, strategy: "dry-run" }));
    expect(error).toContain("theme.color.handAdded");
    expect(snapshot(dir)).toEqual(before);
  });
});

// ============================================================================
// Write plan
// ============================================================================

describe("export write plan", () => {
  it("a dry-run names where each output would be written, and writes nothing", async () => {
    const dir = folder();
    const { handler } = harness();
    const r = await run(handler, { format: "dtcg", outputPath: dir, strategy: "dry-run" });
    expectWritten(r);
    expect(r.body.outputs[0].wouldWriteTo).toBe(join(dir, "tokens.tokens.json"));
    expect(existsSync(join(dir, "tokens.tokens.json"))).toBe(false);
  });

  it("refuses a generated.dir blocked by a regular file, so the DTCG file isn't written either", async () => {
    const root = folder();
    const configPath = config(root, {
      source: { dir: "tokens", canonical: "dtcg" },
      generated: { dir: "gen", formats: [{ format: "dtcg" }, { format: "css-vars" }] },
    });
    writeAll(join(root, "tokens"), exported(figmaState()));
    writeFileSync(join(root, "gen"), "not a folder");
    const before = snapshot(root);
    const { handler } = harness();

    for (const strategy of ["merge", "replace", "dry-run"]) {
      const error = expectRefused(await run(handler, { configPath, strategy }));
      expect(error).toContain(`Can't write "${join(root, "gen", "tokens.css")}"`);
      expect(error).toContain(`"${join(root, "gen")}" is a file, not a folder`);
      expect(error).toContain(`tokens.config.json's generated.dir ("gen")`);
      expect(snapshot(root)).toEqual(before);
    }
  });

  it("refuses an outputPath through a regular file, or a folder where a file goes, whatever the strategy", async () => {
    const root = folder();
    writeFileSync(join(root, "blocker"), "not a folder");
    mkdirSync(join(root, "out", "tokens.tokens.json"), { recursive: true });
    const before = snapshot(root);
    const { handler } = harness();

    for (const strategy of ["merge", "replace"]) {
      const through = expectRefused(await run(handler, { format: "dtcg", outputPath: join(root, "blocker", "out"), strategy }));
      expect(through).toContain(`"${join(root, "blocker")}" is a file, not a folder`);
      expect(through).toContain(`outputPath ("${join(root, "blocker", "out")}")`);

      const folderInTheWay = expectRefused(await run(handler, { format: "dtcg", outputPath: join(root, "out"), strategy }));
      expect(folderInTheWay).toContain(`Can't write "${join(root, "out", "tokens.tokens.json")}"`);
      expect(folderInTheWay).toContain("a folder already exists at that path");
      expect(snapshot(root)).toEqual(before);
      expect(existsSync(join(root, "out", "tokens.tokens.json", "tokens.tokens.json"))).toBe(false);
    }
  });

  itUnlessRoot("says what it had written when a later write fails", async () => {
    // css-vars lands in gen/ first; the source folder is read-only, so the DTCG write fails.
    const root = folder();
    const configPath = config(root, {
      source: { dir: "tokens", canonical: "dtcg" },
      generated: { dir: "gen", formats: [{ format: "css-vars" }, { format: "dtcg" }] },
    });
    mkdirSync(join(root, "tokens"));
    chmodSync(join(root, "tokens"), 0o555);
    const { handler } = harness();
    let r: { res: any; body: any };
    try {
      r = await run(handler, { configPath });
    } finally {
      chmodSync(join(root, "tokens"), 0o755);
    }
    expect(r.res.isError).toBe(true);
    expect(r.body.error).toMatch(/^\[figma-console-mcp\] Cannot write "/);
    expect(r.body.error).toContain(`"${join(root, "tokens", "tokens.tokens.json")}"`);
    expect(r.body.error).toContain(`It had already written 1 file(s): "${join(root, "gen", "tokens.css")}"`);
    expect(existsSync(join(root, "gen", "tokens.css"))).toBe(true);
  });

  itUnlessRoot("says nothing else was written when the first write fails", async () => {
    const root = folder();
    chmodSync(root, 0o555);
    const { handler } = harness();
    let r: { res: any; body: any };
    try {
      r = await run(handler, { format: "dtcg", outputPath: root });
    } finally {
      chmodSync(root, 0o755);
    }
    expect(r.res.isError).toBe(true);
    expect(r.body.error).toMatch(/^\[figma-console-mcp\] Cannot write "/);
    expect(r.body.error).toContain("No other file was written");
    expect(existsSync(join(root, "tokens.tokens.json"))).toBe(false);
  });

  it("routes each format to outputPath, else the config's source or generated folder, else inline", () => {
    const files = [
      { format: "dtcg", path: "theme.tokens.json", content: "{}", splitByCollection: true },
      { format: "css-vars", path: "tokens.css", content: ":root{}" },
    ];
    const loaded = {
      config: { source: { dir: "tokens", canonical: "dtcg" as const }, generated: { dir: "gen", formats: [] }, conflictResolution: "ask" as const },
      configPath: "/project/tokens.config.json",
      projectRoot: "/project",
    };

    expect(planExportWrites(files, "/out", null)).toEqual({
      writes: [
        { format: "dtcg", sourcePath: "theme.tokens.json", fullPath: join("/out", "theme.tokens.json"), content: "{}", splitByCollection: true },
        { format: "css-vars", sourcePath: "tokens.css", fullPath: join("/out", "tokens.css"), content: ":root{}", splitByCollection: undefined },
      ],
      warnings: [],
    });
    expect(planExportWrites(files, undefined, loaded).writes.map((w) => w.fullPath)).toEqual([
      join("/project", "tokens", "theme.tokens.json"),
      join("/project", "gen", "tokens.css"),
    ]);
    expect(planExportWrites(files, undefined, null)).toEqual({ writes: [], warnings: [] });
  });
});

// ============================================================================
// Helpers
// ============================================================================

describe("assertRequestedCollectionsFound", () => {
  const file = { fileKey: "K", fileName: "File" };

  it("passes when nothing specific was requested, or everything was found", () => {
    expect(() => assertRequestedCollectionsFound(undefined, [], file)).not.toThrow();
    expect(() => assertRequestedCollectionsFound([], [], file)).not.toThrow();
    expect(() => assertRequestedCollectionsFound(["a"], [{ id: "a", name: "A" }], file)).not.toThrow();
  });

  it("says so plainly when the file has no collections at all", () => {
    expect(() => assertRequestedCollectionsFound(["a"], [], file)).toThrow(/not found in Figma file "File" \(K\): a\. .*That file has no variable collections\./);
  });

  it("names a file with no name by its key alone", () => {
    expect(() => assertRequestedCollectionsFound(["a"], [], { fileKey: "K", fileName: null })).toThrow(
      /not found in Figma file K: a\. /,
    );
  });

  it("lists at most 12 of the file's collections", () => {
    const available = Array.from({ length: 13 }, (_, i) => ({ id: `C:${i}`, name: `N${i}` }));
    let message = "";
    try {
      assertRequestedCollectionsFound(["gone"], available, file);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("N11 [C:11], …");
    expect(message).not.toContain("C:12");
  });
});

describe("readRecordedFileKey", () => {
  const dtcg = (key: unknown) => JSON.stringify({ $extensions: { "figma-console-mcp": { figmaFileKey: key } } });

  it("reads a DTCG file's figmaFileKey, after a BOM too", () => {
    expect(readRecordedFileKey(dtcg("k1"))).toBe("k1");
    expect(readRecordedFileKey("\uFEFF" + dtcg("k1"))).toBe("k1");
  });

  it("is null for anything else", () => {
    expect(readRecordedFileKey(dtcg(""))).toBeNull();
    expect(readRecordedFileKey(dtcg(7))).toBeNull();
    expect(readRecordedFileKey("{}")).toBeNull();
    expect(readRecordedFileKey("[]")).toBeNull();
    expect(readRecordedFileKey("not json")).toBeNull();
    expect(readRecordedFileKey("/* Generated by figma-console-mcp */\n/* Source: Figma file zzz */\n:root{}")).toBeNull();
  });
});

describe("findUnmanagedTokenLoss", () => {
  const stamp = (variableId: string, collectionId: string) => ({ "figma-console-mcp": { variableId, collectionId } });
  const tok = (ext?: any) => ({ $value: 1, $type: "number", ...(ext ? { $extensions: ext } : {}) });
  const J = (o: any) => JSON.stringify(o);

  it("allows dropping a managed token (deleted in Figma)", () => {
    const before = J({ g: { a: tok(stamp("V:1", "C:1")), b: tok(stamp("V:2", "C:1")) } });
    const after = J({ g: { a: tok(stamp("V:1", "C:1")) } });
    expect(findUnmanagedTokenLoss(before, after, new Set(["C:1"]))).toBeNull();
  });

  it("flags code-only tokens and other collections separately", () => {
    const before = J({ g: { a: tok(stamp("V:1", "C:1")), mine: tok(), theirs: tok(stamp("V:7", "C:2")) } });
    const after = J({ g: { a: tok(stamp("V:1", "C:1")) } });
    expect(findUnmanagedTokenLoss(before, after, new Set(["C:1"]))).toEqual({
      codeOnly: ["g.mine"],
      otherCollections: ["g.theirs"],
    });
  });

  it("ignores files that are not DTCG JSON, and files with no tokens", () => {
    expect(findUnmanagedTokenLoss(":root{--a:1}", ":root{}", new Set())).toBeNull();
    expect(findUnmanagedTokenLoss(J({ stale: true }), J({}), new Set())).toBeNull();
  });

  it("counts a token recorded with an unexported collection that the new output overwrites at the same path", () => {
    const before = J({ "brand-light": { fg: tok(stamp("V:1", "C:1")) } });
    const after = J({ "brand-light": { fg: tok(stamp("V:2", "C:2")) } });
    expect(findUnmanagedTokenLoss(before, after, new Set(["C:2"]))).toEqual({
      codeOnly: [],
      otherCollections: ["brand-light.fg"],
    });
  });

  it("counts a token with no record of its own, in a set recording an unexported collection, that the new output overwrites at the same path (round-2 review: GPT 9)", () => {
    const set = (collectionId: string, fg: any) => ({ $extensions: { "figma-console-mcp": { figmaCollectionId: collectionId } }, fg });
    const before = J({ theme: set("C:1", tok()) });
    const after = J({ theme: set("C:2", tok(stamp("V:2", "C:2"))) });
    expect(findUnmanagedTokenLoss(before, after, new Set(["C:2"]))).toEqual({
      codeOnly: [],
      otherCollections: ["theme.fg"],
    });
    // The same token in the set of the collection being exported is written over, as before.
    expect(findUnmanagedTokenLoss(J({ theme: set("C:2", tok()) }), after, new Set(["C:2"]))).toBeNull();
  });

  it("finds no loss when the same collection writes the same path again", () => {
    const before = J({ "brand-light": { fg: tok(stamp("V:1", "C:1")) } });
    const after = J({ "brand-light": { fg: tok(stamp("V:1", "C:1")) } });
    expect(findUnmanagedTokenLoss(before, after, new Set(["C:1"]))).toBeNull();
  });

  it("keeps a preserved token out of the loss list, after a BOM too", () => {
    const before = J({ g: { mine: tok() } });
    expect(findUnmanagedTokenLoss(before, before, new Set())).toBeNull();
    expect(findUnmanagedTokenLoss("\uFEFF" + before, J({}), new Set())).toEqual({ codeOnly: ["g.mine"], otherCollections: [] });
  });
});

// ============================================================================
// Collections whose names slugify alike (#51 item 7)
// ============================================================================

/** Two collections with the given names, each holding color/primary in one mode. */
function namedPair(first: string, second: string): FigmaState {
  const make = (id: string, name: string, n: number) => ({
    collection: { id, name, modes: [{ modeId: `m${n}`, name: "Default" }], variableIds: [`VariableID:${n}:10`] },
    variable: {
      id: `VariableID:${n}:10`,
      name: "color/primary",
      resolvedType: "COLOR" as const,
      variableCollectionId: id,
      valuesByMode: { [`m${n}`]: { r: 1, g: 0, b: 0, a: 1 } },
    },
  });
  const a = make("VariableCollectionId:5:1", first, 5);
  const b = make("VariableCollectionId:6:1", second, 6);
  return { variableCollections: [a.collection, b.collection], variables: [a.variable, b.variable] };
}

describe("collections whose names slugify alike", () => {
  it("refuses two collections whose names slugify alike, naming both", async () => {
    for (const format of ["dtcg", "css-vars"]) {
      const dir = folder();
      const before = snapshot(dir);
      const { handler } = harness(namedPair("Brand/Light", "Brand Light"));
      for (const args of [{ outputPath: dir }, {}, { outputPath: dir, strategy: "replace" }, { outputPath: dir, strategy: "dry-run" }]) {
        const r = await run(handler, { format, ...args });
        expect(r.res.isError).toBe(true);
        expect(r.body.error).toBe(
          '[figma-console-mcp] Nothing was written: collections "Brand/Light" and "Brand Light" both become "brand-light" in token files, so they would merge into one. Rename one of them in Figma, or export them separately with collectionIds and different outputPaths.',
        );
      }
      expect(snapshot(dir)).toEqual(before);
    }
  });

  it("refuses to export Brand/Light over the file Brand Light was just exported to, and leaves it as it was", async () => {
    const dir = folder();
    const path = join(dir, "brand.tokens.json");
    const state = namedPair("Brand Light", "Brand/Light");
    state.variables[1].valuesByMode = { m6: { r: 0, g: 0, b: 1, a: 1 } };
    const { handler } = harness(state);
    expectWritten(await run(handler, { format: "dtcg", outputPath: path, collectionIds: ["VariableCollectionId:5:1"] }));
    const afterFirst = readFileSync(path, "utf8");
    const second = await run(handler, { format: "dtcg", outputPath: path, collectionIds: ["VariableCollectionId:6:1"] });
    expect(second.res.isError).toBe(true);
    expect(second.body.error).toMatch(/^\[figma-console-mcp\] Nothing was written\./);
    expect(second.body.error).toContain("from collections this export doesn't write");
    expect(readFileSync(path, "utf8")).toBe(afterFirst);
  });

  it("exports each of them alone with collectionIds", async () => {
    const dir = folder();
    const { handler } = harness(namedPair("Brand/Light", "Brand Light"));
    const r = await run(handler, { format: "dtcg", outputPath: dir, collectionIds: ["VariableCollectionId:5:1"] });
    expectWritten(r);
  });

  it("refuses two collections with the identical name", async () => {
    const dir = folder();
    const { handler } = harness(namedPair("Brand", "Brand"));
    const r = await run(handler, { format: "dtcg", outputPath: dir });
    expect(r.res.isError).toBe(true);
    expect(r.body.error).toMatch(/^\[figma-console-mcp\] Nothing was written: two collections named "Brand" both become "brand" in token files/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("reads an empty slug as (empty)", async () => {
    const { handler } = harness(namedPair("一", "二"));
    const r = await run(handler, { format: "dtcg" });
    expect(r.res.isError).toBe(true);
    expect(r.body.error).toContain('collections "一" and "二" both become "(empty)" in token files');
  });
});
