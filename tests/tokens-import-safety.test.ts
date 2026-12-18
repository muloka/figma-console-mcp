/**
 * Import input refusals and scoped deletes (#50 items 1-2, #86's mappings):
 * unsupported or empty input is refused before Figma is read, and `replace`
 * deletes only inside the collections the token files name.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { heldCollections, registerImportTokensTool } from "../src/core/tokens-tools.js";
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
    const body = await runImport(handler, {
      format: "dtcg",
      strategy: "replace",
      payload: JSON.stringify({
        Theme: {
          $extensions: { "figma-console-mcp": { figmaCollectionId: "VariableCollectionId:1:1" } },
          color: { fresh: color("#0000FF") },
        },
      }),
    });
    // The file's "Theme" records the id of Figma's "Renamed", but only a
    // collection named "Theme" would be held, so nothing in "Renamed" is
    // deleted, though the file holds neither of its variables.
    expect(deletes(connector.calls)).toEqual([]);
    expect(body.warnings.join("\n")).toMatch(/Renamed/);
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
