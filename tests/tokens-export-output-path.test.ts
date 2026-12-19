/**
 * figma_export_tokens: an outputPath that names a file (#51 item 6).
 *
 * Before, outputPath was always a folder, so an existing `typography.tokens.json`
 * failed with EEXIST and a fresh one became a folder holding `tokens.tokens.json`.
 * Now an existing file, or a path with a token-file extension, is the file to
 * write when the export produces one file, and Task 3's write checks apply to it.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { convertFigmaVariablesToDocument } from "../src/core/tokens/figma-converter.js";
import { formatDtcg } from "../src/core/tokens/formatters/dtcg.js";
import { planExportWrites } from "../src/core/tokens-tools.js";
import { captureExportHandlerWith, figmaState, makeMockConnector, type FigmaState } from "./helpers/token-bridge";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "tokens-export-output-path-"));
  dirs.push(dir);
  return dir;
}

const one = [{ format: "dtcg", path: "tokens.tokens.json", content: '{"a":1}' }];
const many = [
  { format: "dtcg", path: "typography.tokens.json", content: "{}" },
  { format: "dtcg", path: "colors.tokens.json", content: "{}" },
];

describe("planExportWrites with an outputPath that names a file", () => {
  it("writes a single-file export at exactly an existing file's path", () => {
    const target = join(folder(), "typography.tokens.json");
    writeFileSync(target, "old");
    const plan = planExportWrites(one, target, null);
    expect(plan.writes.map((w) => w.fullPath)).toEqual([target]);
    expect(plan.warnings).toEqual([]);
  });

  it("treats a fresh path with a token-file extension as a file, not a folder", () => {
    const target = join(folder(), "typography-fresh.tokens.json");
    expect(planExportWrites(one, target, null).writes[0].fullPath).toBe(target);
  });

  it("refuses a file target for a multi-file export, before writing", () => {
    const tmp = folder();
    const target = join(tmp, "typography.tokens.json");
    writeFileSync(target, "old");
    expect(() => planExportWrites(many, target, null)).toThrow(/Nothing was written.*is an existing file, but this export produces 2 files/);
    expect(() => planExportWrites(many, target, null)).toThrow(/DIRECTORY/);
    expect(() => planExportWrites(many, join(tmp, "new.tokens.json"), null)).toThrow(/looks like a file path/);
    expect(readFileSync(target, "utf-8")).toBe("old");
  });

  it("keeps folders, extension-less paths and trailing slashes as folders", () => {
    const tmp = folder();
    const dir = join(tmp, "out");
    expect(planExportWrites(many, dir, null).writes.map((w) => w.fullPath)).toEqual([
      join(dir, "typography.tokens.json"),
      join(dir, "colors.tokens.json"),
    ]);
    const oddDir = join(tmp, "legacy.json");
    mkdirSync(oddDir);
    expect(planExportWrites(one, oddDir, null).writes[0].fullPath).toBe(join(oddDir, "tokens.tokens.json"));
    const forced = join(tmp, "forced.json");
    expect(planExportWrites(one, `${forced}/`, null).writes[0].fullPath).toBe(join(forced, "tokens.tokens.json"));
  });

  it("warns when the extension doesn't match the format", () => {
    const css = [{ format: "css-vars", path: "tokens.css", content: ":root{}" }];
    const plan = planExportWrites(css, join(folder(), "typography.tokens.json"), null);
    expect(plan.warnings[0]).toMatch(/ends in \.json but the css-vars format produces \.css/);
  });

  it("plans no writes without an outputPath or a config", () => {
    expect(planExportWrites(one, undefined, null).writes).toEqual([]);
  });
});

describe("figma_export_tokens with an outputPath that names a file, end to end", () => {
  function harness(state: FigmaState = figmaState()) {
    const connector = makeMockConnector(state, { fileKey: "A" });
    return { connector, handler: captureExportHandlerWith(async () => connector, {}) };
  }
  const run = async (handler: any, args: Record<string, unknown>) => {
    const res = await handler(args);
    return { res, body: JSON.parse(res.content[0].text) };
  };
  const ids = ["VariableCollectionId:1:1"];

  it("re-exports a collection into an existing per-topic token file", async () => {
    const target = join(folder(), "typography.tokens.json");
    writeFileSync(target, "");
    const { handler } = harness();
    const { res, body } = await run(handler, { scope: "collection", collectionIds: ids, format: "dtcg", outputPath: target });
    expect(res.isError).toBeUndefined();
    expect(body.outputs).toEqual([{ writtenTo: target }]);
    expect(statSync(target).isFile()).toBe(true);
    expect(readFileSync(target, "utf-8")).toContain("primary");
  });

  it("re-exports over its own earlier export at that file, and refuses one from another Figma file, naming the file", async () => {
    const target = join(folder(), "theme.tokens.json");
    const { handler } = harness();
    const first = await run(handler, { format: "dtcg", outputPath: target });
    expect(first.res.isError).toBeUndefined();
    const earlier = readFileSync(target, "utf-8");
    expect(JSON.parse(earlier).$extensions["figma-console-mcp"].figmaFileKey).toBe("A");

    const again = await run(handler, { format: "dtcg", outputPath: target });
    expect(again.res.isError).toBeUndefined();
    expect(again.body.outputs).toEqual([{ writtenTo: target }]);

    const fromOther = earlier.replace('"figmaFileKey": "A"', '"figmaFileKey": "OTHER"');
    expect(fromOther).not.toBe(earlier);
    writeFileSync(target, fromOther);
    const refused = await run(handler, { format: "dtcg", outputPath: target });
    expect(refused.res.isError).toBe(true);
    expect(refused.body.error).toMatch(/Nothing was written/);
    expect(refused.body.error).toContain("OTHER");
    expect(refused.body.error).toContain(JSON.stringify(target));
    expect(readFileSync(target, "utf-8")).toBe(fromOther);
  });

  it("never turns a fresh *.tokens.json path into a folder", async () => {
    const target = join(folder(), "fresh.tokens.json");
    const { handler } = harness();
    await run(handler, { scope: "collection", collectionIds: ids, format: "dtcg", outputPath: target });
    expect(statSync(target).isFile()).toBe(true);
    expect(existsSync(join(target, "tokens.tokens.json"))).toBe(false);
  });

  it("previews the destination on a dry-run without writing", async () => {
    const target = join(folder(), "typography.tokens.json");
    const { handler } = harness();
    const { body } = await run(handler, { format: "dtcg", outputPath: target, strategy: "dry-run" });
    expect(body.outputs[0].wouldWriteTo).toBe(target);
    expect(existsSync(target)).toBe(false);
  });

  it("an existing file named by outputPath gets Task 3's checks", async () => {
    const target = join(folder(), "theme.tokens.json");
    const state = figmaState();
    const { document } = convertFigmaVariablesToDocument(
      { collections: state.variableCollections, variables: state.variables },
      { figmaFileKey: "A", mcpVersion: "1.36.0" },
    );
    const doc = JSON.parse(formatDtcg(document, { target: { format: "dtcg" } }).files[0].content);
    const set = doc[Object.keys(doc).find((k) => !k.startsWith("$"))!];
    set.handAdded = { $type: "color", $value: "#123456" };
    const content = JSON.stringify(doc, null, 2) + "\n";
    writeFileSync(target, content);

    const { handler } = harness();
    const { res, body } = await run(handler, { format: "dtcg", outputPath: target });
    expect(res.isError).toBe(true);
    expect(body.error).toMatch(/Nothing was written/);
    expect(body.error).toContain("handAdded");
    expect(readFileSync(target, "utf-8")).toBe(content);
  });

  it("names outputPath, and leaves the format hint off, when something blocks the file target", async () => {
    const tmp = folder();
    writeFileSync(join(tmp, "notafolder"), "x");
    const { handler } = harness();
    const { res, body } = await run(handler, { format: "dtcg", outputPath: join(tmp, "notafolder", "t.tokens.json") });
    expect(res.isError).toBe(true);
    expect(body.error).toMatch(/Nothing was written/);
    expect(body.error).toContain("which comes from outputPath");
    expect(body.hint).toBeUndefined();
  });

  it("refuses a file target for a split export in the handler, without the format hint", async () => {
    const tmp = folder();
    const state = figmaState();
    const two: FigmaState = {
      variableCollections: [
        ...state.variableCollections,
        { id: "VariableCollectionId:2:1", name: "Spacing", modes: [{ modeId: "m2", name: "Default" }], variableIds: ["VariableID:2:10"] },
      ],
      variables: [
        ...state.variables,
        { id: "VariableID:2:10", name: "space/s", resolvedType: "FLOAT" as const, variableCollectionId: "VariableCollectionId:2:1", valuesByMode: { m2: 4 } },
      ],
    };
    const target = join(tmp, "all.tokens.json");
    const { handler } = harness(two);
    const { res, body } = await run(handler, { format: "dtcg", splitByCollection: true, outputPath: target });
    expect(res.isError).toBe(true);
    expect(body.error).toMatch(/Nothing was written.*produces 2 files/);
    expect(body.hint).toBeUndefined();
    expect(existsSync(target)).toBe(false);
  });

  it("refuses scope 'collection' without collectionIds, before reading Figma", async () => {
    const { connector, handler } = harness();
    for (const extra of [{}, { collectionIds: [] }]) {
      const { res, body } = await run(handler, { scope: "collection", format: "dtcg", ...extra });
      expect(res.isError).toBe(true);
      expect(body.error).toBe(
        '[figma-console-mcp] scope is "collection", but collectionIds is missing or empty, so nothing was exported. Pass collectionIds (figma_get_variables lists them), or leave scope out to export every collection.',
      );
      expect(body.hint).toBeUndefined();
    }
    expect(connector.reads).toEqual([]);
  });
});

describe("figma_export_tokens at a file outputPath that already exists and isn't ours (release review O1)", () => {
  const harness = () => {
    const connector = makeMockConnector(figmaState(), { fileKey: "A" });
    return captureExportHandlerWith(async () => connector, {});
  };
  const run = async (handler: any, args: Record<string, unknown>) => {
    const res = await handler(args);
    return { res, body: JSON.parse(res.content[0].text) };
  };

  it.each([
    ["tailwind.config.js", "tailwind-v3", "module.exports = { content: ['./src/**/*.tsx'] };\n"],
    ["README.md", "css-vars", "# My project\nImportant docs.\n"],
    ["package.json", "json-flat", '{ "name": "app", "dependencies": { "a": "1" } }\n'],
    ["GUIDE.md", "css-vars", '# Build guide\nFind the text "Generated by figma-console-mcp" in tokens.css.\nKeep this guide.\n'],
    ["BUILD.md", "css-vars", "# Build\n* Generated by figma-console-mcp — do not edit by hand means the file is generated.\nKeep this.\n"],
    ["EXAMPLE.md", "css-vars", "# Example\n```css\n/* Generated by figma-console-mcp — do not edit by hand */\n```\nKeep this.\n"],
    ["notes.scss", "scss", "// Our tokens\n// Generated by figma-console-mcp — do not edit by hand\n$keep: 1;\n"],
    ["quote.scss", "scss", "// Generated by figma-console-mcp — do not edit by hand is the header to look for.\n$keep: 1;\n"],
  ])("refuses to overwrite %s at a file outputPath, which it didn't write, and leaves it as it was", async (name, format, body) => {
    const path = join(folder(), name);
    writeFileSync(path, body);
    const { res, body: reply } = await run(harness(), { format, outputPath: path });
    expect(res.isError).toBe(true);
    expect(reply.error).toMatch(/^\[figma-console-mcp\] Nothing was written\./);
    expect(reply.error).toContain(`"${path}" already exists`);
    expect(reply.error).toContain('strategy: "replace"');
    // A file showing the header anywhere but its opening is told why.
    const shown = body.includes("Generated by figma-console-mcp — do not edit by hand");
    expect(reply.error.includes("alone, on its first line")).toBe(shown);
    expect(reply.error).not.toContain("not on its first line");
    expect(readFileSync(path, "utf8")).toBe(body);
  });

  it("refuses a DTCG file with merge-conflict markers with the invalid-JSON message, not the header suffix", async () => {
    const path = join(folder(), "tokens.json");
    const conflicted =
      '{\n<<<<<<< HEAD\n  "theme": { "a": { "$type": "color", "$value": "#000000" } }\n=======\n  "theme": { "a": { "$type": "color", "$value": "#111111" } }\n>>>>>>> branch\n}\n';
    writeFileSync(path, conflicted);
    const { res, body: reply } = await run(harness(), { format: "dtcg", outputPath: path });
    expect(res.isError).toBe(true);
    expect(reply.error).toContain("isn't valid JSON");
    expect(reply.error).not.toContain("carries no");
    expect(readFileSync(path, "utf8")).toBe(conflicted);
  });

  it("refuses a DTCG export over a package.json without the header suffix", async () => {
    const path = join(folder(), "package.json");
    const body = '{ "name": "app" }\n';
    writeFileSync(path, body);
    const { res, body: reply } = await run(harness(), { format: "dtcg", outputPath: path });
    expect(res.isError).toBe(true);
    expect(reply.error).toContain(`"${path}" already exists`);
    expect(reply.error).not.toContain("carries no");
    expect(readFileSync(path, "utf8")).toBe(body);
  });

  it("overwrites its own earlier css-vars export at a file outputPath", async () => {
    const path = join(folder(), "tokens.css");
    const handler = harness();
    expect((await run(handler, { format: "css-vars", outputPath: path })).res.isError).toBeUndefined();
    expect(readFileSync(path, "utf8")).toContain("Generated by figma-console-mcp");
    expect((await run(handler, { format: "css-vars", outputPath: path })).res.isError).toBeUndefined();
  });

  it.each([
    ["css-vars", "tokens.css"],
    ["tailwind-v4", "theme.css"],
    ["tailwind-v3", "tailwind.tokens.js"],
    ["scss", "tokens.scss"],
    ["ts-module", "tokens.ts"],
  ])("overwrites its own earlier %s export at a file outputPath, by the header it wrote", async (format, name) => {
    const path = join(folder(), name);
    const handler = harness();
    expect((await run(handler, { format, outputPath: path })).res.isError).toBeUndefined();
    expect(readFileSync(path, "utf8")).toContain("Generated by figma-console-mcp");
    expect((await run(handler, { format, outputPath: path })).res.isError).toBeUndefined();
    // As an editor on Windows may save it: a BOM, and CRLF line ends.
    writeFileSync(path, `\uFEFF${readFileSync(path, "utf8").replace(/\n/g, "\r\n")}`);
    expect((await run(handler, { format, outputPath: path })).res.isError).toBeUndefined();
  });

  it("writes over an empty file at a file outputPath", async () => {
    for (const blank of ["", "\n  \n"]) {
      const path = join(folder(), "tokens.css");
      writeFileSync(path, blank);
      const { res } = await run(harness(), { format: "css-vars", outputPath: path });
      expect(res.isError).toBeUndefined();
      expect(readFileSync(path, "utf8")).toContain("--");
    }
  });

  it("overwrites a file it didn't write with strategy replace", async () => {
    const path = join(folder(), "package.json");
    writeFileSync(path, '{ "name": "app" }\n');
    const { res } = await run(harness(), { format: "json-flat", outputPath: path, strategy: "replace" });
    expect(res.isError).toBeUndefined();
    expect(readFileSync(path, "utf8")).not.toContain('"name": "app"');
  });

  it("refuses a json-flat export again over its own file, and says replace writes it again", async () => {
    const path = join(folder(), "tokens.json");
    const handler = harness();
    expect((await run(handler, { format: "json-flat", outputPath: path })).res.isError).toBeUndefined();
    const { res, body } = await run(handler, { format: "json-flat", outputPath: path });
    expect(res.isError).toBe(true);
    expect(body.error).toContain('carries no "Generated by figma-console-mcp" header');
    expect((await run(handler, { format: "json-flat", outputPath: path, strategy: "replace" })).res.isError).toBeUndefined();
  });

  it("still overwrites an existing file inside a folder outputPath, as 0.6.10 did", async () => {
    const dir = join(folder(), "out");
    const handler = harness();
    expect((await run(handler, { format: "json-flat", outputPath: dir })).res.isError).toBeUndefined();
    expect((await run(handler, { format: "json-flat", outputPath: dir })).res.isError).toBeUndefined();
  });
});
