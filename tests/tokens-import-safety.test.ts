/**
 * Import input refusals and scoped deletes (#50 items 1-2, #86's mappings):
 * unsupported or empty input is refused before Figma is read, and `replace`
 * deletes only inside the collections the token files name.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { heldCollections, registerImportTokensTool } from "../src/core/tokens-tools.js";
import { createFakeFigma, figmaConnector } from "./helpers/fake-figma";
import {
  captureImportHandlerWith,
  edit,
  exportFrom,
  figmaState,
  makeMockConnector,
  runImport,
  runImportRaw,
  type FigmaState,
} from "./helpers/token-bridge";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const color = (hex: string) => ({ $type: "color", $value: hex });

/** A project folder with a tokens.config.json and a source folder holding `files`. */
function project(files: Record<string, string>, source: Record<string, unknown> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "tokens-import-safety-"));
  dirs.push(root);
  mkdirSync(join(root, "tokens"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, "tokens", name), content);
  writeFileSync(
    join(root, "tokens.config.json"),
    JSON.stringify({ source: { dir: "tokens", canonical: "dtcg", ...source } }),
  );
  return join(root, "tokens.config.json");
}

function harness(state: FigmaState = figmaState()) {
  const connector = makeMockConnector(state);
  const handler = captureImportHandlerWith(async () => connector, {});
  return { connector, handler };
}

/** Two collections: Theme { primary, accent } and Spacing { s }. */
function twoCollections(): FigmaState {
  const base = figmaState();
  return {
    variableCollections: [
      ...base.variableCollections,
      {
        id: "VariableCollectionId:2:1",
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
        variableCollectionId: "VariableCollectionId:2:1",
        valuesByMode: { m2: 4 },
      },
    ],
  };
}

const deletes = (calls: Array<{ type: string; detail: any }>) =>
  calls.filter((c) => c.type === "delete").map((c) => c.detail);

describe("import refusals", () => {
  it("refuses collectionMapping and modeMapping, naming each, before reading Figma", async () => {
    const { connector, handler } = harness();
    const payload = JSON.stringify({ Theme: { color: { primary: color("#FF0000") } } });

    const one = await runImportRaw(handler, { format: "dtcg", payload, collectionMapping: { a: "b" } });
    expect(one.res.isError).toBe(true);
    expect(one.body.error).toMatch(/^\[figma-console-mcp\] collectionMapping is not supported yet, so nothing was imported/);
    expect(one.body.error).not.toMatch(/modeMapping/);

    const both = await runImportRaw(handler, {
      format: "dtcg",
      payload,
      collectionMapping: {},
      modeMapping: { light: "Light" },
    });
    expect(both.res.isError).toBe(true);
    expect(both.body.error).toMatch(/modeMapping is not supported yet/);
    expect(both.body.error).not.toMatch(/collectionMapping/);
    expect(both.body.error.match(/\[figma-console-mcp\]/g)).toHaveLength(1);
    expect(connector.reads).toEqual([]);
    expect(connector.calls).toEqual([]);
  });

  it("ignores collectionMapping: {} and modeMapping: {}, and imports as without them", async () => {
    const { handler } = harness();
    const payload = JSON.stringify({ Theme: { color: { primary: color("#FF0000") } } });
    const res = await runImportRaw(handler, { format: "dtcg", payload, collectionMapping: {}, modeMapping: {}, dryRun: true });
    expect(res.res.isError).toBeUndefined();
  });

  it("refuses an empty payload even with a config whose source folder has tokens", async () => {
    const configPath = project({
      "a.tokens.json": JSON.stringify({ Theme: { color: { primary: color("#FF0000") } } }),
    });
    const { connector, handler } = harness();
    for (const payload of ["", "  \n\t"]) {
      const { res, body } = await runImportRaw(handler, { configPath, payload, strategy: "replace" });
      expect(res.isError).toBe(true);
      expect(body.error).toMatch(/^\[figma-console-mcp\] The payload is empty, so nothing was imported/);
    }
    expect(connector.reads).toEqual([]);
    expect(connector.calls).toEqual([]);
  });

  it("refuses files: [] the same way", async () => {
    const configPath = project({
      "a.tokens.json": JSON.stringify({ Theme: { color: { primary: color("#FF0000") } } }),
    });
    const { connector, handler } = harness();
    const { res, body } = await runImportRaw(handler, { configPath, files: [], strategy: "replace" });
    expect(res.isError).toBe(true);
    expect(body.error).toMatch(/files is empty, so nothing was imported/);
    expect(connector.reads).toEqual([]);
    expect(connector.calls).toEqual([]);
  });

  it("names the JSON files in a source folder that has no pattern matches", async () => {
    const configPath = project({ "colors.json": "{}" });
    const { connector, handler } = harness();
    const { res, body } = await runImportRaw(handler, { configPath, strategy: "replace" });
    expect(res.isError).toBe(true);
    expect(body.error).toMatch(/Nothing was imported or changed/);
    expect(body.error).toMatch(/colors\.json/);
    expect(body.error).toMatch(/source\.pattern/);
    expect(connector.reads).toEqual([]);
    expect(connector.calls).toEqual([]);
  });

  it("refuses an import that parses 0 tokens, and never reads Figma", async () => {
    const { connector, handler } = harness();
    const { res, body } = await runImportRaw(handler, { format: "dtcg", payload: "{}", strategy: "replace" });
    expect(res.isError).toBe(true);
    expect(body.error).toMatch(/Nothing was imported or changed: 1 input file\(s\) produced 0 tokens/);
    expect(body.error).toMatch(/0 tokens/);
    expect(connector.reads).toEqual([]);
    expect(connector.calls).toEqual([]);
  });

  it("gives a refusal no format hint, and keeps it for an unparsed format", async () => {
    const { handler } = harness();
    const refusal = await runImportRaw(handler, { format: "dtcg", payload: "{}" });
    expect(refusal.res.isError).toBe(true);
    expect(JSON.stringify(refusal.body)).not.toMatch(/NotImplementedError/);
    expect(refusal.body.hint).toBeUndefined();

    const stub = await runImportRaw(handler, { format: "css-vars", payload: ":root { --a: 1; }" });
    expect(stub.res.isError).toBe(true);
    expect(stub.body.hint).toMatch(/convert the source to DTCG/);
  });
});

describe("replace deletes only inside the collections the files name", () => {
  it("deletes from a named collection and leaves the others, with a warning", async () => {
    const { connector, handler } = harness(twoCollections());
    const body = await runImport(handler, {
      format: "dtcg",
      strategy: "replace",
      payload: JSON.stringify({ Theme: { color: { primary: color("#FF0000") } } }),
    });
    // Theme's accent is gone from the file; Spacing isn't named at all.
    expect(deletes(connector.calls)).toEqual(["VariableID:1:11"]);
    expect(body.diff.summary.toDelete).toBe(1);
    expect(body.warnings.join("\n")).toMatch(/left alone[^]*Spacing/);
    expect(body.warnings.join("\n")).not.toMatch(/left alone[^]*Theme/);
  });

  it("merge, which never deletes, doesn't warn about the collections it left out", async () => {
    const { connector, handler } = harness(twoCollections());
    const body = await runImport(handler, {
      format: "dtcg",
      payload: JSON.stringify({ Theme: { color: { primary: color("#FF0000") } } }),
    });
    expect(deletes(connector.calls)).toEqual([]);
    expect(body.warnings.join("\n")).not.toMatch(/left alone/);
    expect(body.deleteNote).toMatch(/^1 Figma-only token\(s\) preserved/);
  });

  it("counts only held collections in the dry-run note", async () => {
    const { connector, handler } = harness(twoCollections());
    const body = await runImport(handler, {
      format: "dtcg",
      strategy: "replace",
      dryRun: true,
      payload: JSON.stringify({ Theme: { color: { primary: color("#FF0000") } } }),
    });
    expect(connector.calls).toEqual([]);
    expect(body.deleteNote).toMatch(/^1 Figma-only token\(s\) would be PERMANENTLY DELETED/);
  });

  it("a set with no tokens holds nothing", async () => {
    const { connector, handler } = harness(twoCollections());
    const body = await runImport(handler, {
      format: "dtcg",
      strategy: "replace",
      payload: JSON.stringify({ Theme: { color: { primary: color("#FF0000") } }, Spacing: {} }),
    });
    expect(deletes(connector.calls)).toEqual(["VariableID:1:11"]);
    expect(body.warnings.join("\n")).toMatch(/Spacing/);
  });

  it("a collection whose name contains :: is scoped correctly", async () => {
    const base = twoCollections();
    const state: FigmaState = {
      variableCollections: [
        ...base.variableCollections,
        {
          id: "VariableCollectionId:3:1",
          name: "A::B",
          modes: [{ modeId: "m3", name: "Default" }],
          variableIds: ["VariableID:3:10", "VariableID:3:11"],
        },
      ],
      variables: [
        ...base.variables,
        ...["x", "y"].map((n, i) => ({
          id: `VariableID:3:1${i}`,
          name: `color/${n}`,
          resolvedType: "COLOR" as const,
          variableCollectionId: "VariableCollectionId:3:1",
          valuesByMode: { m3: { r: 1, g: 0, b: 0, a: 1 } },
        })),
      ],
    };
    const { connector, handler } = harness(state);
    await runImport(handler, {
      format: "dtcg",
      strategy: "replace",
      payload: JSON.stringify({ "A::B": { color: { x: color("#FF0000") } } }),
    });
    // y is missing from the named collection; Theme and Spacing aren't named.
    expect(deletes(connector.calls)).toEqual(["VariableID:3:11"]);
  });

  it("a renamed collection isn't held through its recorded id", async () => {
    // Figma's "Theme" was renamed "Renamed". (When another collection has
    // since taken the name "Theme" too, the import is refused before this
    // point: tokens-import-records.test.ts.)
    const base = figmaState();
    const state: FigmaState = {
      variableCollections: [{ ...base.variableCollections[0], name: "Renamed" }],
      variables: base.variables,
    };
    const { connector, handler } = harness(state);
    const { res, body } = await runImportRaw(handler, {
      format: "dtcg",
      strategy: "replace",
      payload: JSON.stringify({
        Theme: {
          $extensions: { "figma-console-mcp": { figmaCollectionId: "VariableCollectionId:1:1" } },
          color: { fresh: color("#0000FF") },
        },
      }),
    });
    // The file's "Theme" records the id of Figma's "Renamed", and no
    // collection is named "Theme": the import is refused (the set may be the
    // renamed collection or a copy), so nothing in "Renamed" is deleted.
    expect(res.isError).toBe(true);
    expect(body.error).toMatch(/records the id of the collection now named "Renamed"/);
    expect(deletes(connector.calls)).toEqual([]);
  });

  it("heldCollections holds the Figma sets a code set with tokens names", () => {
    const set = (name: string, n: number) => ({
      name,
      modes: ["Default"],
      tokens: Array.from({ length: n }, (_, i) => ({ path: [`t${i}`] })) as any[],
    });
    const held = heldCollections(
      { sets: [set("A", 1), set("B", 1), set("C", 0)], meta: {} } as any,
      { sets: [set("A", 2), set("B", 0), set("C", 1), set("D", 1)], meta: {} } as any,
    );
    expect([...held].sort()).toEqual(["A", "C"]);
  });
});

describe("the import description", () => {
  it("describes merge as the default that writes, and dryRun as the preview", async () => {
    const descriptions: string[] = [];
    registerImportTokensTool(
      { registerTool: (_n: string, def: { description: string }) => void descriptions.push(def.description) } as any,
      async () => ({}),
      {},
    );
    expect(descriptions[0]).toContain("the default strategy, `merge`, writes");
    expect(descriptions[0]).toContain("`dryRun: true`");
    expect(descriptions[0]).not.toMatch(/dry-run for safety/);
  });

  it("says replace deletes only inside the collections the token files name", async () => {
    const descriptions: string[] = [];
    registerImportTokensTool(
      { registerTool: (_n: string, def: { description: string }) => void descriptions.push(def.description) } as any,
      async () => ({}),
      {},
    );
    expect(descriptions[0]).toContain(
      "permanently deleted inside the collections the token files name; variables in other collections are left alone, with a warning.",
    );
  });

  it("says how to use a reverted file value that the compare keeps as a Figma edit", async () => {
    const descriptions: string[] = [];
    registerImportTokensTool(
      { registerTool: (_n: string, def: { description: string }) => void descriptions.push(def.description) } as any,
      async () => ({}),
      {},
    );
    expect(descriptions[0]).toContain(
      "a file reverted to its last-export value reads as a Figma edit and is kept. To use a file's value anyway, set it with figma_update_variable.",
    );
  });
});

describe("sets whose names slugify alike", () => {
  const alike = () =>
    JSON.stringify({
      "Brand/Light": { color: { primary: color("#111111") } },
      "Brand Light": { color: { primary: color("#222222") } },
      Theme: { color: { link: color("{brand-light.color.primary}") } },
    });
  /** Figma holds "Brand Light" only, so the live lookup has one match for the alias. */
  const figmaBrandLight = (): FigmaState => ({
    variableCollections: [
      {
        id: "VariableCollectionId:7:1",
        name: "Brand Light",
        modes: [{ modeId: "m7", name: "Default" }],
        variableIds: ["VariableID:7:10"],
      },
    ],
    variables: [
      {
        id: "VariableID:7:10",
        name: "color/primary",
        resolvedType: "COLOR" as const,
        variableCollectionId: "VariableCollectionId:7:1",
        valuesByMode: { m7: { r: 0.1, g: 0.1, b: 0.1, a: 1 } },
      },
    ],
  });

  it("an alias two input sets could answer stays unresolved even when Figma has one match, and the reply warns", async () => {
    const { connector, handler } = harness(figmaBrandLight());
    const body = await runImport(handler, { format: "dtcg", strategy: "merge", payload: alike() });
    expect(body.warnings.join("\n")).toMatch(/"Brand\/Light", "Brand Light" all slugify to "brand-light"[^]*\{brand-light\.color\.primary\}/);
    expect(body.warnings.filter((w: string) => /all slugify to "brand-light"/.test(w))).toHaveLength(1);
    // No call bound an alias to Figma's one match: the new variable gets no value.
    const create = connector.calls.find((c) => c.type === "create")!.detail;
    const link = create.newCollections.flatMap((c: any) => c.variables).find((v: any) => v.key === "Theme::color.link");
    expect(link.values).toEqual([]);
    expect(JSON.stringify(connector.calls.map((c) => c.detail))).not.toMatch(/VARIABLE_ALIAS|"kind":"alias"/);
  });

  it("warns on a dry-run too, and writes nothing", async () => {
    const { connector, handler } = harness(figmaBrandLight());
    const body = await runImport(handler, { format: "dtcg", strategy: "dry-run", payload: alike() });
    const hits = body.warnings.filter((w: string) => /all slugify to "brand-light"/.test(w));
    expect(hits).toHaveLength(1);
    expect(connector.calls).toEqual([]);
  });
});

describe("token paths two collections share", () => {
  const rgb = (r: number, g: number, b: number) => ({ r, g, b, a: 1 });
  /** Per-brand collections with the same token paths, and a Theme collection. */
  function brands(paths: string[], accent = rgb(0, 0, 1)): FigmaState {
    const collection = (n: number, name: string, ids: string[]) => ({
      id: `VariableCollectionId:${n}:1`,
      name,
      modes: [{ modeId: `m${n}`, name: "Default" }],
      variableIds: ids,
    });
    const variable = (n: number, i: number, name: string, value: object) => ({
      id: `VariableID:${n}:${10 + i}`,
      name,
      resolvedType: "COLOR" as const,
      variableCollectionId: `VariableCollectionId:${n}:1`,
      valuesByMode: { [`m${n}`]: value },
    });
    const brand = (n: number) => paths.map((p, i) => variable(n, i, p, rgb(n === 1 ? 1 : 0, n === 2 ? 1 : 0, 0)));
    return {
      variableCollections: [
        collection(1, "Brand A", paths.map((_, i) => `VariableID:1:${10 + i}`)),
        collection(2, "Brand B", paths.map((_, i) => `VariableID:2:${10 + i}`)),
        collection(3, "Theme", ["VariableID:3:10"]),
      ],
      variables: [...brand(1), ...brand(2), variable(3, 0, "color/accent", accent)],
    };
  }
  const ambiguity = (warnings: string[]) => warnings.filter((w) => /ambiguous|will not resolve|slugify/.test(w));

  it("an in-sync import of two collections with the same token paths has no ambiguity warnings", async () => {
    const state = brands(["color/primary", "color/secondary"]);
    const [file] = exportFrom(state, "FILE");

    const dry = await runImport(harness(state).handler, { format: "dtcg", payload: file.content, dryRun: true });
    expect(ambiguity(dry.warnings)).toEqual([]);

    const { connector, handler } = harness(state);
    const applied = await runImport(handler, { format: "dtcg", payload: file.content });
    expect(ambiguity(applied.warnings)).toEqual([]);
    expect(applied.applyNote).toBe("Nothing to apply — all tokens already in sync.");
    expect(connector.calls).toEqual([]);
  });

  it("a bare reference to a shared path warns once, in a dry-run, an ask stop and an apply, and stays unresolved", async () => {
    // color.secondary is shared too, but nothing references it.
    const exported = brands(["color/primary", "color/secondary"]);
    const [file] = exportFrom(exported, "FILE");
    // Two tokens alias color.primary bare, and accent is edited in the file.
    const payload = edit(file.content, (doc) => {
      doc.theme.color.link = color("{color.primary}");
      doc.theme.color.border = color("{color.primary}");
      doc.theme.color.accent.$value = "#111111";
    });
    // Figma's accent was edited too, so accent is a conflict.
    const live = () => brands(["color/primary", "color/secondary"], rgb(0x22 / 255, 0x22 / 255, 0x22 / 255));
    const once = (warnings: string[]) => {
      expect(ambiguity(warnings)).toEqual([
        'Token path "color.primary" exists in multiple collections ("Brand A", "Brand B") — bare alias references to it are ambiguous and will not resolve. Use a set-qualified reference like {brand-a.color.primary}.',
      ]);
    };

    const dry = await runImport(harness(live()).handler, { format: "dtcg", payload, dryRun: true });
    once(dry.warnings);

    const stopped = harness(live());
    const stop = await runImportRaw(stopped.handler, { format: "dtcg", payload });
    expect(stop.res.isError).toBe(true);
    expect(stop.body.mode).toBe("conflicts");
    once(stop.body.warnings);
    expect(stopped.connector.calls).toEqual([]);

    const { connector, handler } = harness(live());
    const applied = await runImport(handler, { format: "dtcg", payload, onConflict: "code-wins" });
    once(applied.warnings);
    const create = connector.calls.find((c) => c.type === "create")!.detail;
    const created = [...create.newCollections, ...create.existingCollections].flatMap((c: any) => c.variables);
    for (const key of ["Theme::color.link", "Theme::color.border"]) {
      expect(created.find((v: any) => v.key === key).values).toEqual([]);
    }
    expect(JSON.stringify(connector.calls.map((c) => c.detail))).not.toMatch(/VARIABLE_ALIAS|"kind":"alias"/);
  });
});

describe("a set named after two live collections", () => {
  const rgb = (r: number, g: number, b: number) => ({ r, g, b, a: 1 });
  const collection = (n: number, name: string, ids: string[]) => ({
    id: `VariableCollectionId:${n}:1`,
    name,
    modes: [{ modeId: `m${n}`, name: "Default" }],
    variableIds: ids,
  });
  const variable = (n: number, id: number, name: string) => ({
    id: `VariableID:${n}:${id}`,
    name,
    resolvedType: "COLOR" as const,
    variableCollectionId: `VariableCollectionId:${n}:1`,
    valuesByMode: { [`m${n}`]: rgb(1, 0, 0) },
  });
  /** Two collections named Theme (bg, fg), and one named Brand. */
  function twins(): FigmaState {
    return {
      variableCollections: [
        collection(1, "Theme", ["VariableID:1:10"]),
        collection(2, "Theme", ["VariableID:2:10"]),
        collection(3, "Brand", ["VariableID:3:10"]),
      ],
      variables: [variable(1, 10, "bg"), variable(2, 10, "fg"), variable(3, 10, "logo")],
    };
  }

  it.each([["replace"], ["merge"], ["dry-run"]])(
    "refuses a set named after two live collections under %s, before anything is written",
    async (strategy) => {
      const { connector, handler } = harness(twins());
      const payload = JSON.stringify({ Theme: { bg: color("#00FF00") } });
      const { res, body } = await runImportRaw(handler, { format: "dtcg", payload, strategy });
      expect(res.isError).toBe(true);
      expect(body.error).toMatch(/^\[figma-console-mcp\] Nothing was imported or changed:/);
      expect(body.error).toContain("VariableCollectionId:1:1");
      expect(body.error).toContain("VariableCollectionId:2:1");
      expect(body.error).toContain("Rename");
      expect(connector.calls).toEqual([]);
    },
  );

  it("imports a set whose name only one live collection has, though two others share a name", async () => {
    const { connector, handler } = harness(twins());
    const payload = JSON.stringify({ Brand: { logo: color("#00FF00") } });
    const { res } = await runImportRaw(handler, { format: "dtcg", payload });
    expect(res.isError).toBeFalsy();
    expect(connector.calls.length).toBeGreaterThan(0);
  });

  it("doesn't refuse a set with no tokens named after two collections", async () => {
    const { connector, handler } = harness(twins());
    const payload = JSON.stringify({ Theme: {}, Brand: { logo: color("#00FF00") } });
    const { res } = await runImportRaw(handler, { format: "dtcg", payload });
    expect(res.isError).toBeFalsy();
    expect(connector.calls.length).toBeGreaterThan(0);
  });
});

describe("a set whose recorded collection now has another name", () => {
  /** figmaState() with its one collection renamed "Brand". */
  const renamedState = (): FigmaState => {
    const base = figmaState();
    return { variableCollections: [{ ...base.variableCollections[0], name: "Brand" }], variables: base.variables };
  };
  /** The "Theme" export of figmaState(), recorded from file "FILE". */
  const exported = () => exportFrom(figmaState(), "FILE")[0].content;
  const clash = /^\[figma-console-mcp\] Nothing was imported or changed: token set "Theme" records the id of the collection now named "Brand" \(VariableCollectionId:1:1\), and no collection is named "Theme"\./;

  it.each([["replace"], ["merge"], ["dry-run"]])(
    "refuses a set whose recorded collection was renamed, under %s, and names both fixes",
    async (strategy) => {
      const connector = makeMockConnector(renamedState());
      const handler = captureImportHandlerWith(async () => connector, { isRemoteMode: true });
      const { res, body } = await runImportRaw(handler, { strategy, payload: exported() });
      expect(res.isError).toBe(true);
      expect(body.error).toMatch(clash);
      expect(body.error).toContain('change the set\'s originalName to "Brand" in the token files');
      expect(body.error).toContain('rename the collection to "Theme" in Figma');
      expect(body.error).toContain("delete its figmaCollectionId from the token files");
      expect(connector.calls).toEqual([]);
    },
  );

  it("refuses a set two files give different recorded collections, whatever the files' order", async () => {
    const base = figmaState();
    const state: FigmaState = {
      variableCollections: [
        ...base.variableCollections,
        { id: "VariableCollectionId:2:1", name: "Brand", modes: [{ modeId: "m2", name: "Default" }], variableIds: ["VariableID:2:10"] },
      ],
      variables: [
        ...base.variables,
        { id: "VariableID:2:10", name: "ink", resolvedType: "COLOR" as const, variableCollectionId: "VariableCollectionId:2:1", valuesByMode: { m2: { r: 1, g: 0, b: 0, a: 1 } } },
      ],
    };
    const both = exportFrom(state, "FILE")[0].content;
    const theme = edit(both, (doc) => {
      delete doc.brand;
    });
    // A copy of Brand renamed "Theme" in its own file, its figmaCollectionId left behind.
    const copy = edit(both, (doc) => {
      delete doc.theme;
      doc.brand.$extensions["figma-console-mcp"].originalName = "Theme";
      doc.brand.color = { primary: { ...doc.brand.ink, $value: "#0000ff" } };
      delete doc.brand.ink;
    });
    const files = [
      { path: "theme.tokens.json", content: theme },
      { path: "copy.tokens.json", content: copy },
    ];
    for (const order of [files, [...files].reverse()]) {
      const connector = makeMockConnector(state);
      const handler = captureImportHandlerWith(async () => connector, { isRemoteMode: true });
      const { res, body } = await runImportRaw(handler, { files: order });
      expect(res.isError).toBe(true);
      expect(body.error).toContain('token set "Theme" records the id of the collection "Brand" (VariableCollectionId:2:1)');
      expect(body.error.match(/token set "Theme" records/g)).toHaveLength(1);
      expect(connector.calls).toEqual([]);
    }
  });

  it("keeps the file's aliases in their own set once originalName is changed, though another live collection now has the old name", async () => {
    const aliased = figmaState();
    aliased.variables[1] = { ...aliased.variables[1], valuesByMode: { m1: { type: "VARIABLE_ALIAS", id: "VariableID:1:10" } } };
    const file = exportFrom(aliased, "FILE")[0].content;
    expect(JSON.parse(file).theme.color.accent.$value).toBe("{theme.color.primary}");
    // Theme renamed "Brand" in Figma, and a new, unrelated "Theme" made.
    const live = (): FigmaState => ({
      variableCollections: [
        { ...aliased.variableCollections[0], name: "Brand" },
        { id: "VariableCollectionId:3:1", name: "Theme", modes: [{ modeId: "m3", name: "Default" }], variableIds: ["VariableID:3:10"] },
      ],
      variables: [
        ...aliased.variables,
        { id: "VariableID:3:10", name: "color/primary", resolvedType: "COLOR" as const, variableCollectionId: "VariableCollectionId:3:1", valuesByMode: { m3: { r: 0, g: 0, b: 0, a: 1 } } },
      ],
    });
    const fixed = edit(file, (doc) => {
      doc.theme.$extensions["figma-console-mcp"].originalName = "Brand";
      doc.theme.color.fresh = { $type: "color", $value: "{theme.color.primary}" };
    });
    for (const strategy of ["replace", "merge"]) {
      const fake = createFakeFigma(live());
      const handler = captureImportHandlerWith(async () => figmaConnector(fake), { isRemoteMode: true });
      await runImport(handler, { strategy, payload: fixed });
      const byName = (name: string) =>
        fake.snapshot().variables.find((v) => v.name === name && v.variableCollectionId === "VariableCollectionId:1:1");
      expect(byName("color/accent")?.valuesByMode.m1).toEqual({ type: "VARIABLE_ALIAS", id: "VariableID:1:10" });
      expect(Object.values(byName("color/fresh")?.valuesByMode ?? {})).toEqual([{ type: "VARIABLE_ALIAS", id: "VariableID:1:10" }]);
    }
  });

  describe("a set keyed in its file by a name that isn't its own", () => {
    // Theme renamed "Brand" in Figma, and a new, unrelated "Theme" made.
    const live = (accent?: string): FigmaState => {
      const base = figmaState();
      if (accent) base.variables[1] = { ...base.variables[1], valuesByMode: { m1: { type: "VARIABLE_ALIAS", id: accent } } };
      return {
        variableCollections: [
          { ...base.variableCollections[0], name: "Brand" },
          { id: "VariableCollectionId:3:1", name: "Theme", modes: [{ modeId: "m3", name: "Default" }], variableIds: ["VariableID:3:10"] },
        ],
        variables: [
          ...base.variables,
          { id: "VariableID:3:10", name: "color/primary", resolvedType: "COLOR" as const, variableCollectionId: "VariableCollectionId:3:1", valuesByMode: { m3: { r: 0, g: 0, b: 0, a: 1 } } },
        ],
      };
    };
    const brandSet = (key: string, tokens: Record<string, unknown>) =>
      JSON.stringify({ [key]: { $extensions: { "figma-console-mcp": { originalName: "Brand" } }, ...tokens } });
    const ref = (key: string) => ({ $type: "color", $value: `{${key}}` });
    const importFiles = async (files: string[], strategy = "merge") => {
      const fake = createFakeFigma(live());
      const handler = captureImportHandlerWith(async () => figmaConnector(fake), { isRemoteMode: true });
      const body = await runImport(handler, { strategy, files: files.map((content, i) => ({ path: `f${i}.json`, content })) });
      const alias = (name: string) =>
        Object.values(
          fake.snapshot().variables.find((v) => v.name === name && v.variableCollectionId === "VariableCollectionId:1:1")?.valuesByMode ?? {},
        );
      return { body, alias };
    };

    it("doesn't take another file's alias to the live collection with that name", async () => {
      const legacy = brandSet("theme", { tint: color("#00ff00") });
      const ordinary = brandSet("brand", { color: { primary: color("#ff0000") }, fresh: ref("theme.color.primary") });
      for (const files of [[legacy, ordinary], [ordinary, legacy]]) {
        const { alias } = await importFiles(files);
        expect(alias("fresh")).toEqual([{ type: "VARIABLE_ALIAS", id: "VariableID:3:10" }]);
      }
    });

    it("gives each file's alias the set its own file means, though both files hold the path", async () => {
      const legacy = brandSet("theme", { color: { primary: color("#ff0000") }, own: ref("theme.color.primary") });
      const ordinary = brandSet("brand", { color: { primary: color("#ff0000") }, other: ref("theme.color.primary") });
      const palette = brandSet("palette", { tint: color("#00ff00") });
      for (const files of [[legacy, ordinary, palette], [palette, ordinary, legacy]]) {
        const { alias } = await importFiles(files);
        expect(alias("own")).toEqual([{ type: "VARIABLE_ALIAS", id: "VariableID:1:10" }]);
        expect(alias("other")).toEqual([{ type: "VARIABLE_ALIAS", id: "VariableID:3:10" }]);
      }
    });

    it("leaves a reference as written when its file's set with that key doesn't hold the path", async () => {
      // Live: Theme (1:1, color/primary 1:10) and Brand (3:1, primary 3:10).
      const state = (): FigmaState => {
        const base = figmaState();
        return {
          variableCollections: [
            ...base.variableCollections,
            { id: "VariableCollectionId:3:1", name: "Brand", modes: [{ modeId: "m3", name: "Default" }], variableIds: ["VariableID:3:10"] },
          ],
          variables: [
            ...base.variables,
            { id: "VariableID:3:10", name: "primary", resolvedType: "COLOR" as const, variableCollectionId: "VariableCollectionId:3:1", valuesByMode: { m3: { r: 0, g: 0, b: 0, a: 1 } } },
          ],
        };
      };
      const theme = JSON.stringify({ theme: { $extensions: { "figma-console-mcp": { originalName: "Theme" } }, color: { primary: color("#ff0000") } } });
      const linked = (doc: Record<string, unknown>) => JSON.stringify(doc);
      const cases = [
        // Its own "theme" set holds only tint: the reference is Theme's.
        linked({ theme: { $extensions: { "figma-console-mcp": { originalName: "Brand" } }, tint: color("#00ff00"), link: ref("theme.color.primary") } }),
        // "theme.color" is Brand's key, but Brand holds no "primary".
        linked({ "theme.color": { $extensions: { "figma-console-mcp": { originalName: "Brand" } }, tint: color("#00ff00") }, links: { link: ref("theme.color.primary") } }),
      ];
      for (const own of cases) {
        for (const files of [[own, theme], [theme, own]]) {
          const fake = createFakeFigma(state());
          const handler = captureImportHandlerWith(async () => figmaConnector(fake), { isRemoteMode: true });
          const body = await runImport(handler, { files: files.map((content, i) => ({ path: `f${i}.json`, content })) });
          expect(body.warnings).toEqual([]);
          const link = fake.snapshot().variables.find((v) => v.name === "link");
          expect(Object.values(link?.valuesByMode ?? {})).toEqual([{ type: "VARIABLE_ALIAS", id: "VariableID:1:10" }]);
        }
      }
    });

    it("reads a reference as the one key of its file whose set holds the path, not the longest", async () => {
      const fake = createFakeFigma(figmaState());
      const handler = captureImportHandlerWith(async () => figmaConnector(fake), { isRemoteMode: true });
      const payload = JSON.stringify({
        Old: { $extensions: { "figma-console-mcp": { originalName: "Theme" } }, color: { primary: color("#ff0000") }, link: ref("Old.color.primary") },
        "Old.color": { $extensions: { "figma-console-mcp": { originalName: "Brand" } }, tint: color("#00ff00") },
      });
      const body = await runImport(handler, { payload });
      expect(body.warnings).toEqual([]);
      const link = fake.snapshot().variables.find((v) => v.name === "link");
      expect(Object.values(link?.valuesByMode ?? {})).toEqual([{ type: "VARIABLE_ALIAS", id: "VariableID:1:10" }]);
    });

    it("leaves a reference as written when a set keyed by its own slug in the file holds the path too", async () => {
      const state = figmaState();
      state.variableCollections.push({ id: "VariableCollectionId:3:1", name: "Brand", modes: [{ modeId: "m3", name: "Default" }], variableIds: ["VariableID:3:10"] });
      state.variables.push({ id: "VariableID:3:10", name: "primary", resolvedType: "COLOR" as const, variableCollectionId: "VariableCollectionId:3:1", valuesByMode: { m3: { r: 0, g: 0, b: 0, a: 1 } } });
      const fake = createFakeFigma(state);
      const handler = captureImportHandlerWith(async () => figmaConnector(fake), { isRemoteMode: true });
      const payload = JSON.stringify({
        theme: { $extensions: { "figma-console-mcp": { originalName: "Theme" } }, color: { primary: color("#ff0000") }, link: ref("theme.color.primary") },
        "theme.color": { $extensions: { "figma-console-mcp": { originalName: "Brand" } }, primary: color("#00ff00") },
      });
      const body = await runImport(handler, { payload });
      expect(body.warnings).toEqual([]);
      const link = fake.snapshot().variables.find((v) => v.name === "link");
      expect(Object.values(link?.valuesByMode ?? {})).toEqual([{ type: "VARIABLE_ALIAS", id: "VariableID:1:10" }]);
    });

    it("keeps a Tokens Studio file's bare path though a set has its first segment as its name", async () => {
      const fake = createFakeFigma(figmaState());
      const handler = captureImportHandlerWith(async () => figmaConnector(fake), { isRemoteMode: true });
      const payload = JSON.stringify({
        $metadata: { tokenSetOrder: ["Brand", "Base"] },
        Brand: { tint: color("#00ff00") },
        Base: { Brand: { ink: color("#000000") }, brand: { ink: color("#111111") }, link: ref("Brand.ink") },
      });
      await runImport(handler, { format: "auto", payload });
      const byName = (name: string) => fake.snapshot().variables.find((v) => v.name === name);
      expect(Object.values(byName("link")?.valuesByMode ?? {})).toEqual([{ type: "VARIABLE_ALIAS", id: byName("Brand/ink")?.id }]);
    });

    it("warns that an alias to two live collections whose names share a slug can't be checked", async () => {
      // The file's set is renamed in Figma to a name another live collection
      // shares a slug with, and Figma's alias points at the other one.
      for (const [renamed, other, slug] of [
        ["THEME", "Theme", "theme"],
        ["Brand Light", "Brand/Light", "brand-light"],
      ]) {
        const aliased = figmaState();
        aliased.variables[1] = { ...aliased.variables[1], valuesByMode: { m1: { type: "VARIABLE_ALIAS", id: "VariableID:1:10" } } };
        const payload = edit(exportFrom(aliased, "FILE")[0].content, (doc) => {
          doc.theme.$extensions["figma-console-mcp"].originalName = renamed;
        });
        const live = (): FigmaState => {
          const base = figmaState();
          base.variables[1] = { ...base.variables[1], valuesByMode: { m1: { type: "VARIABLE_ALIAS", id: "VariableID:3:10" } } };
          return {
            variableCollections: [
              { ...base.variableCollections[0], name: renamed },
              { id: "VariableCollectionId:3:1", name: other, modes: [{ modeId: "m3", name: "Default" }], variableIds: ["VariableID:3:10"] },
            ],
            variables: [
              ...base.variables,
              { id: "VariableID:3:10", name: "color/primary", resolvedType: "COLOR" as const, variableCollectionId: "VariableCollectionId:3:1", valuesByMode: { m3: { r: 0, g: 0, b: 0, a: 1 } } },
            ],
          };
        };
        for (const strategy of ["replace", "merge"]) {
          const fake = createFakeFigma(live());
          const handler = captureImportHandlerWith(async () => figmaConnector(fake), { isRemoteMode: true });
          const body = await runImport(handler, { strategy, payload });
          const warning = body.warnings.find((w: string) => w.includes("can't say which one it means"));
          expect(warning).toContain(`Collections "${renamed}", "${other}" in Figma all become "${slug}" in alias references`);
          expect(warning).toContain(`{${slug}.color.primary}`);
        }
      }
    });

    it("warns about the file's own aliases, not the values merge keeps from Figma", async () => {
      // Two live collections share the slug "brand-light"; accent is the
      // only token whose value is, on one side, an alias to it.
      const state = (accent: unknown): FigmaState => {
        const base = figmaState();
        base.variables[1] = { ...base.variables[1], valuesByMode: { m1: accent as any } };
        for (const [n, name] of [[3, "Brand Light"], [4, "Brand/Light"]] as const) {
          base.variableCollections.push({ id: `VariableCollectionId:${n}:1`, name, modes: [{ modeId: `m${n}`, name: "Default" }], variableIds: [`VariableID:${n}:10`] });
          base.variables.push({ id: `VariableID:${n}:10`, name: "ink", resolvedType: "COLOR" as const, variableCollectionId: `VariableCollectionId:${n}:1`, valuesByMode: { [`m${n}`]: { r: 0, g: 0, b: 0, a: 1 } } });
        }
        return base;
      };
      const aliasTo = { type: "VARIABLE_ALIAS", id: "VariableID:3:10" };
      const blue = { r: 0, g: 0, b: 1, a: 1 };
      const liveWarning = (body: any) => body.warnings.filter((w: string) => w.includes("can't say which one it means"));
      const exported = (accent: unknown) => {
        const one = state(accent);
        one.variableCollections = one.variableCollections.filter((c) => c.name !== "Brand/Light");
        one.variables = one.variables.filter((v) => v.variableCollectionId !== "VariableCollectionId:4:1");
        return exportFrom(one, "FILE")[0].content;
      };
      // [the file's accent, Figma's accent, whether the file's aliases use the shared slug]
      for (const [fileAccent, figmaAccent, warned] of [
        [blue, aliasTo, false],
        [aliasTo, blue, true],
      ] as const) {
        for (const dryRun of [true, false]) {
          const fake = createFakeFigma(state(figmaAccent));
          const handler = captureImportHandlerWith(async () => figmaConnector(fake), { isRemoteMode: true });
          const body = await runImport(handler, { payload: exported(fileAccent), dryRun });
          expect(body.sync.figmaEditsKept).toHaveLength(1);
          expect(liveWarning(body)).toHaveLength(warned ? 1 : 0);
        }
      }
    });

    it("rebinds under replace an alias an earlier import pointed at the live collection with the old name", async () => {
      const aliased = figmaState();
      aliased.variables[1] = { ...aliased.variables[1], valuesByMode: { m1: { type: "VARIABLE_ALIAS", id: "VariableID:1:10" } } };
      const fixed = edit(exportFrom(aliased, "FILE")[0].content, (doc) => {
        doc.theme.$extensions["figma-console-mcp"].originalName = "Brand";
      });
      const fake = createFakeFigma(live("VariableID:3:10"));
      const handler = captureImportHandlerWith(async () => figmaConnector(fake), { isRemoteMode: true });
      await runImport(handler, { strategy: "replace", payload: fixed });
      expect(fake.snapshot().variables.find((v) => v.id === "VariableID:1:11")?.valuesByMode.m1).toEqual({
        type: "VARIABLE_ALIAS",
        id: "VariableID:1:10",
      });
    });
  });

  it("imports into the renamed collection once the set's originalName is changed to its name", async () => {
    const fake = createFakeFigma(renamedState());
    const connector = figmaConnector(fake);
    const handler = captureImportHandlerWith(async () => connector, { isRemoteMode: true });
    await runImport(handler, {
      payload: edit(exported(), (doc) => {
        doc.theme.$extensions["figma-console-mcp"].originalName = "Brand";
        doc.theme.color.primary.$value = "#0000FF";
        doc.theme.color.fresh = { $type: "color", $value: "#123456" };
      }),
    });
    const after = fake.snapshot();
    expect(after.variableCollections.map((c: any) => c.name)).toEqual(["Brand"]);
    const named = (n: string) => after.variables.find((v: any) => v.name === n);
    expect(Object.values(named("color/primary").valuesByMode)).toEqual([{ r: 0, g: 0, b: 1, a: 1 }]);
    expect(named("color/fresh").variableCollectionId).toBe("VariableCollectionId:1:1");
  });

  /** The export copied to a set "Theme Dark", its records kept and its values changed. */
  const copied = (keepCollectionId: boolean) =>
    edit(exported(), (doc) => {
      doc["theme-dark"] = doc.theme;
      delete doc.theme;
      doc["theme-dark"].$extensions["figma-console-mcp"].originalName = "Theme Dark";
      if (!keepCollectionId) delete doc["theme-dark"].$extensions["figma-console-mcp"].figmaCollectionId;
      doc["theme-dark"].color.primary.$value = "#111111";
      doc["theme-dark"].color.accent.$value = "#222222";
    });

  it("refuses a copied set imported on its own, and leaves the collection its id names as it was", async () => {
    const fake = createFakeFigma(figmaState());
    const before = JSON.stringify(fake.snapshot());
    const connector = figmaConnector(fake);
    const handler = captureImportHandlerWith(async () => connector, { isRemoteMode: true });
    const { res, body } = await runImportRaw(handler, { payload: copied(true) });
    expect(res.isError).toBe(true);
    expect(body.error).toContain(
      'token set "Theme Dark" records the id of the collection now named "Theme" (VariableCollectionId:1:1), and no collection is named "Theme Dark"',
    );
    expect(connector.calls).toEqual([]);
    expect(JSON.stringify(fake.snapshot())).toBe(before);
  });

  it("creates a copied set as a new collection once its figmaCollectionId is deleted, and warns", async () => {
    const connector = makeMockConnector(figmaState());
    const handler = captureImportHandlerWith(async () => connector, { isRemoteMode: true });
    const body = await runImport(handler, { payload: copied(false) });
    const creates = connector.calls.filter((c) => c.type === "create").map((c) => c.detail);
    expect(creates).toHaveLength(1);
    expect(creates[0].existingCollections).toEqual([]);
    expect(creates[0].newCollections.map((c: any) => c.setName)).toEqual(["Theme Dark"]);
    expect(creates[0].newCollections[0].variables.map((v: any) => v.name).sort()).toEqual(["color/accent", "color/primary"]);
    const updated = connector.calls.filter((c) => c.type === "update").flatMap((c) => c.detail);
    expect(updated.filter((u: any) => ["VariableID:1:10", "VariableID:1:11"].includes(u.variableId))).toEqual([]);
    expect(body.warnings.join("\n")).toContain(
      "Theme Dark::color.primary (records Theme::color.primary, in another collection)",
    );
  });

  it("refuses two sets whose collections were both renamed, giving each set its own fixes", async () => {
    const base = figmaState();
    const state: FigmaState = {
      variableCollections: [
        { ...base.variableCollections[0], name: "Brand" },
        {
          id: "VariableCollectionId:2:1",
          name: "Space",
          modes: [{ modeId: "m2", name: "Default" }],
          variableIds: ["VariableID:2:10"],
        },
      ],
      variables: [
        ...base.variables,
        {
          id: "VariableID:2:10",
          name: "gap",
          resolvedType: "FLOAT" as const,
          variableCollectionId: "VariableCollectionId:2:1",
          valuesByMode: { m2: 4 },
        },
      ],
    };
    const was = figmaState({
      variableCollections: [
        base.variableCollections[0],
        { ...state.variableCollections[1], name: "Spacing" },
      ],
      variables: state.variables,
    });
    const connector = makeMockConnector(state);
    const handler = captureImportHandlerWith(async () => connector, { isRemoteMode: true });
    const files = exportFrom(was, "FILE");
    const { res, body } = await runImportRaw(handler, { payload: files[0].content });
    expect(res.isError).toBe(true);
    expect(body.error).toContain('token set "Theme" records the id of the collection now named "Brand"');
    expect(body.error).toContain('token set "Spacing" records the id of the collection now named "Space"');
    expect(body.error).not.toContain("For each");
    expect(body.error).toContain('rename the collection to "Spacing" in Figma');
    expect(body.error).toContain('rename the collection to "Theme" in Figma');
    expect(connector.calls).toEqual([]);
  });

  it.each([["merge"], ["dry-run"]])(
    "a copy imported with its original is refused with only the delete-figmaCollectionId fix, under %s",
    async (strategy) => {
      const connector = makeMockConnector(figmaState());
      const handler = captureImportHandlerWith(async () => connector, { isRemoteMode: true });
      const { res, body } = await runImportRaw(handler, {
        strategy,
        payload: edit(exported(), (doc) => {
          doc["theme-dark"] = JSON.parse(JSON.stringify(doc.theme));
          doc["theme-dark"].$extensions["figma-console-mcp"].originalName = "Theme Dark";
        }),
      });
      expect(res.isError).toBe(true);
      expect(body.error).toContain(
        'records the id of the collection "Theme" (VariableCollectionId:1:1), which the token set "Theme" in this import is named after',
      );
      expect(body.error).toContain(
        'The set is a copy: delete its figmaCollectionId from the token files, and it imports into a new collection "Theme Dark"',
      );
      expect(body.error).not.toContain("originalName to");
      expect(connector.calls).toEqual([]);
    },
  );

  it("a copy aimed at an existing collection is refused with the copy fix, and imports there once its id is deleted", async () => {
    const base = figmaState();
    const state: FigmaState = {
      variableCollections: [
        ...base.variableCollections,
        { id: "VariableCollectionId:2:1", name: "Theme Dark", modes: [{ modeId: "m2", name: "Default" }], variableIds: ["VariableID:2:10"] },
      ],
      variables: [
        ...base.variables,
        { id: "VariableID:2:10", name: "color/primary", resolvedType: "COLOR" as const, variableCollectionId: "VariableCollectionId:2:1", valuesByMode: { m2: { r: 0, g: 0, b: 0, a: 1 } } },
      ],
    };
    const file = (keepId: boolean) =>
      edit(exported(), (doc) => {
        doc["theme-dark"] = doc.theme;
        delete doc.theme;
        doc["theme-dark"].$extensions["figma-console-mcp"].originalName = "Theme Dark";
        if (!keepId) delete doc["theme-dark"].$extensions["figma-console-mcp"].figmaCollectionId;
        delete doc["theme-dark"].color.accent;
        doc["theme-dark"].color.primary.$value = "#111111";
      });
    const refused = makeMockConnector(state);
    const { res, body } = await runImportRaw(captureImportHandlerWith(async () => refused, { isRemoteMode: true }), { payload: file(true) });
    expect(res.isError).toBe(true);
    expect(body.error).toContain(
      'If it\'s a copy meant for the collection "Theme Dark", delete its figmaCollectionId from the token files instead',
    );
    expect(body.error).toContain('change the set\'s originalName to "Theme" in the token files');
    expect(body.error).not.toMatch(/export the tokens again/);
    expect(refused.calls).toEqual([]);

    const ok = makeMockConnector(state);
    // The file's records are Theme's, so its value reads as a conflict with the live "Theme Dark".
    await runImport(captureImportHandlerWith(async () => ok, { isRemoteMode: true }), {
      payload: file(false),
      onConflict: "code-wins",
    });
    const updates = ok.calls.filter((c) => c.type === "update").flatMap((c) => c.detail);
    expect(updates.map((u: any) => u.variableId)).toEqual(["VariableID:2:10"]);
  });

  it("a copy in an existing collection keeps the collection's value for a token it didn't change, until that token's lastSyncedValue is deleted", async () => {
    const base = figmaState();
    const state: FigmaState = {
      variableCollections: [
        ...base.variableCollections,
        { id: "VariableCollectionId:2:1", name: "Theme Dark", modes: [{ modeId: "m2", name: "Default" }], variableIds: ["VariableID:2:10"] },
      ],
      variables: [
        ...base.variables,
        { id: "VariableID:2:10", name: "color/primary", resolvedType: "COLOR" as const, variableCollectionId: "VariableCollectionId:2:1", valuesByMode: { m2: { r: 0, g: 0, b: 0, a: 1 } } },
      ],
    };
    const file = (dropSaved: boolean) =>
      edit(exported(), (doc) => {
        doc["theme-dark"] = doc.theme;
        delete doc.theme;
        doc["theme-dark"].$extensions["figma-console-mcp"].originalName = "Theme Dark";
        delete doc["theme-dark"].$extensions["figma-console-mcp"].figmaCollectionId;
        delete doc["theme-dark"].color.accent;
        if (dropSaved) delete doc["theme-dark"].color.primary.$extensions["figma-console-mcp"].lastSyncedValue;
      });

    // The copy's primary is Theme's last-export value, so Theme Dark's black reads as a Figma edit.
    const kept = makeMockConnector(state);
    const { res, body } = await runImportRaw(captureImportHandlerWith(async () => kept, { isRemoteMode: true }), {
      payload: file(false),
      onConflict: "code-wins",
    });
    expect(res.isError).toBeFalsy();
    expect(body.sync.figmaEditsKept).toEqual([{ path: "Theme Dark::color.primary", mode: "Default" }]);
    expect(kept.calls.filter((c) => c.type === "update")).toEqual([]);

    const written = makeMockConnector(state);
    const after = await runImportRaw(captureImportHandlerWith(async () => written, { isRemoteMode: true }), {
      payload: file(true),
    });
    expect(after.body.sync.withoutRecord).toBe(1);
    const updates = written.calls.filter((c) => c.type === "update").flatMap((c) => c.detail);
    expect(updates.map((u: any) => u.variableId)).toEqual(["VariableID:2:10"]);
  });
});

describe("replace deletes only once every create and update landed (round-2 review: GPT 5)", () => {
  /** figmaState()'s export with color.primary retyped to `type`, keeping its recorded id. */
  const retyped = (type: string, value: unknown) =>
    edit(exportFrom(figmaState(), "FILE")[0].content, (doc) => {
      doc.theme.radius = { ...doc.theme.color.primary, $type: type, $value: value };
      delete doc.theme.color.primary;
    });

  it("doesn't delete the variable a failed create's token recorded, and says why", async () => {
    const fake = createFakeFigma(figmaState(), {
      throwOn: (call: any) => (call.method === "createVariable" ? "creation failed" : undefined),
    });
    const handler = captureImportHandlerWith(async () => figmaConnector(fake), { isRemoteMode: true });
    const { body } = await runImportRaw(handler, { strategy: "replace", payload: retyped("number", 4) });
    expect(body.applyResult.failed).toBe(1);
    expect(body.applyResult.deleted).toBe(0);
    expect(body.applyResult.notRun.phases).toEqual(["delete"]);
    expect(body.applyResult.notRun.deletes.map((d: any) => d.variableId)).toEqual(["VariableID:1:10"]);
    expect(body.applyNote).toContain("Under replace, deletes wait until every create and update has landed");
    expect(fake.snapshot().variables.map((v) => v.id)).toContain("VariableID:1:10");
  });

  it("waits when a created variable's value failed in one of its modes", async () => {
    const twoModes = (): FigmaState => {
      const state = figmaState();
      state.variableCollections[0].modes.push({ modeId: "m2", name: "Dark" });
      for (const v of state.variables) v.valuesByMode.m2 = v.valuesByMode.m1;
      return state;
    };
    const files = exportFrom(twoModes(), "FILE", { splitByMode: true }).map((o) => ({
      ...o,
      content: edit(o.content, (doc) => {
        doc.theme.radius = { ...doc.theme.color.primary, $type: "number", $value: 4 };
        delete doc.theme.color.primary;
      }),
    }));
    const fake = createFakeFigma(twoModes(), {
      throwOn: (call: any) => (call.method === "setValueForMode" && call.modeId === "m2" ? "write failed" : undefined),
    });
    const handler = captureImportHandlerWith(async () => figmaConnector(fake), { isRemoteMode: true });
    const { body } = await runImportRaw(handler, { strategy: "replace", files });
    expect(body.applyResult.created).toBe(1);
    expect(body.applyResult.errors).toEqual([expect.objectContaining({ modeId: "m2" })]);
    expect(body.applyResult.deleted).toBe(0);
    expect(body.applyResult.notRun.deletes.map((d: any) => d.variableId)).toEqual(["VariableID:1:10"]);
    expect(body.applyNote).toContain("Under replace, deletes wait until every create and update has landed");
    expect(fake.snapshot().variables.map((v) => v.id)).toContain("VariableID:1:10");
  });

  it("waits when a create's scopes failed, and doesn't call that a failed value", async () => {
    const fake = createFakeFigma(figmaState(), {
      throwOn: (call: any) => (call.method === "setScopes" ? "refused" : undefined),
    });
    const handler = captureImportHandlerWith(async () => figmaConnector(fake), { isRemoteMode: true });
    const payload = JSON.stringify({
      theme: {
        $extensions: { "figma-console-mcp": { originalName: "Theme" } },
        size: { $type: "number", $value: 4, $extensions: { "figma-console-mcp": { scopes: ["OPACITY"] } } },
      },
    });
    const { body } = await runImportRaw(handler, { strategy: "replace", payload });
    expect(body.applyResult).toMatchObject({ created: 1, failed: 0, deleted: 0 });
    expect(body.applyResult.notRun.deletes).toHaveLength(2);
    expect(body.applyNote).toContain("deletes wait until every create and update has landed, and some didn't (applyResult.errors)");
    expect(body.applyNote).not.toContain("some failed");
  });

  it("keeps the variable a token records when Figma can't create the token, and deletes the rest", async () => {
    const payload = edit(retyped("duration", 200), (doc) => {
      delete doc.theme.color.accent;
    });
    for (const dryRun of [true, false]) {
      const fake = createFakeFigma(figmaState());
      const handler = captureImportHandlerWith(async () => figmaConnector(fake), { isRemoteMode: true });
      const { body } = await runImportRaw(handler, { strategy: "replace", dryRun, payload });
      const warnings = body.warnings.join("\n");
      if (!dryRun) expect(warnings).toContain("Skipped create for Theme::radius");
      expect(warnings).toContain("Theme::color.primary (recorded by Theme::radius)");
      expect(warnings).toContain("remove that token's recorded variableId");
      // The rejected-id warning doesn't name it as due to be deleted.
      expect(warnings).not.toContain("due to be deleted");
      expect(body.diff.summary.toDelete).toBe(1);
      const ids = fake.snapshot().variables.map((v) => v.id);
      expect(ids).toContain("VariableID:1:10");
      if (!dryRun) {
        expect(body.applyResult.deleted).toBe(1);
        expect(body.applyResult.notRun.deletes).toEqual([]);
        expect(ids).not.toContain("VariableID:1:11");
      }
    }
  });
});
