/**
 * One target file per token tool call (#67): the fileKey input, else
 * tokens.config.json's figmaFile, else the file active when the call starts.
 * The read and every write go to that one file, and a named file that isn't
 * connected is refused rather than replaced by another.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PLUGIN_NAME } from "../src/core/plugin-name.js";
import { FormatterNotImplementedError } from "../src/core/tokens/formatters/stubs.js";
import { parseFigmaFileRef, tokenToolFileKey } from "../src/core/tokens/target.js";
import {
  captureExportHandlerWith,
  captureImportHandlerWith,
  figmaState,
  makeMockConnector,
  runImportRaw,
  type FigmaState,
} from "./helpers/token-bridge";

// ============================================================================
// Fixtures
// ============================================================================

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** Writes a tokens.config.json into a fresh folder and returns its path. */
function configWith(content: string | Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "tokens-target-"));
  dirs.push(dir);
  const path = join(dir, "tokens.config.json");
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content), "utf-8");
  return path;
}

/** A connector bound to a file that isn't connected: the first command is refused. */
function notConnected(k: string) {
  const calls: Array<{ type: string; detail: unknown }> = [];
  const refusal = () => new Error(`File ${k} is not connected to the ${PLUGIN_NAME} plugin, so nothing was sent.`);
  return {
    calls,
    getTargetFile: () => ({ fileKey: k, fileName: undefined }),
    readVariables: async () => {
      throw refusal();
    },
    executeCodeViaUI: async (script: string) => {
      calls.push({ type: "exec", detail: script });
      throw refusal();
    },
    deleteVariable: async (variableId: string) => {
      calls.push({ type: "delete", detail: variableId });
      throw refusal();
    },
  };
}

/**
 * Two connected files, A and B, and a factory that hands out the connector
 * bound to a key, a not-connected one for any other key, and, without a key,
 * an unbound connector that reports whichever file is active right now.
 */
function bridge(active: string | undefined, states: { A?: FigmaState; B?: FigmaState } = {}) {
  const conns = {
    A: makeMockConnector(states.A ?? figmaState(), { fileKey: "A" }),
    B: makeMockConnector(states.B ?? figmaState(), { fileKey: "B" }),
  };
  const others: Record<string, ReturnType<typeof notConnected>> = {};
  const live = { active };
  const factory = jest.fn(async (k?: string): Promise<any> => {
    if (!k) return { getTargetFile: () => ({ fileKey: live.active }) };
    if (k === "A" || k === "B") return conns[k];
    return (others[k] ??= notConnected(k));
  });
  return { conns, others, live, factory };
}

/** Theme with the fixture's two colors plus two variables a token file can leave out. */
function themeWithExtras(): FigmaState {
  const base = figmaState();
  const extra = (n: number, name: string) => ({
    id: `VariableID:1:${n}`,
    name,
    resolvedType: "COLOR" as const,
    variableCollectionId: "VariableCollectionId:1:1",
    valuesByMode: { m1: { r: 0, g: 0, b: 1, a: 1 } },
  });
  return figmaState({
    variableCollections: [
      { ...base.variableCollections[0], variableIds: ["VariableID:1:10", "VariableID:1:11", "VariableID:1:12", "VariableID:1:13"] },
    ],
    variables: [...base.variables, extra(12, "color/old-one"), extra(13, "color/old-two")],
  });
}

/** Changes primary, keeps accent, adds fresh. */
const CHANGES = JSON.stringify({
  Theme: {
    color: {
      primary: { $type: "color", $value: "#0000FF" },
      accent: { $type: "color", $value: "#00FF00" },
      fresh: { $type: "color", $value: "#123456" },
    },
  },
});

const untouched = (c: { reads: unknown[]; calls: unknown[] }) => {
  expect(c.reads).toEqual([]);
  expect(c.calls).toEqual([]);
};

// ============================================================================
// parseFigmaFileRef
// ============================================================================

describe("parseFigmaFileRef", () => {
  it("accepts a bare key", () => expect(parseFigmaFileRef("aBc123")).toBe("aBc123"));
  it("reads a design URL", () => expect(parseFigmaFileRef("https://www.figma.com/design/aBc123/Name")).toBe("aBc123"));
  it("reads file, board and slides URLs, on figma.com and its subdomains", () => {
    expect(parseFigmaFileRef("https://figma.com/file/aBc123/Name?node-id=1-2")).toBe("aBc123");
    expect(parseFigmaFileRef("https://www.figma.com/board/aBc123")).toBe("aBc123");
    expect(parseFigmaFileRef("https://staging.figma.com/slides/aBc123/Deck")).toBe("aBc123");
  });
  it("reads the branch key from a branch URL", () =>
    expect(parseFigmaFileRef("https://www.figma.com/design/aBc123/branch/zZz999/Name")).toBe("zZz999"));
  it("refuses a branch path with no branch key", () =>
    expect(() => parseFigmaFileRef("https://www.figma.com/design/aBc123/branch/")).toThrow(/figmaFile/));
  it("reads the branch key from a ?branch-id= query, with or without other params", () => {
    expect(parseFigmaFileRef("https://www.figma.com/design/abc123/My-File?branch-id=br456")).toBe("br456");
    expect(parseFigmaFileRef("https://www.figma.com/design/abc123/My-File?branch-id=br456&node-id=1-2")).toBe("br456");
  });
  it("prefers a /branch/ path over a ?branch-id= query", () =>
    expect(parseFigmaFileRef("https://www.figma.com/design/abc123/branch/xyz789/File?branch-id=br456")).toBe("xyz789"));
  it("refuses an empty or malformed ?branch-id=", () => {
    expect(() => parseFigmaFileRef("https://www.figma.com/design/abc123/My-File?branch-id=")).toThrow(
      /is neither a Figma file key nor a Figma file URL/,
    );
    expect(() => parseFigmaFileRef("https://www.figma.com/design/abc123/My-File?branch-id=a-b")).toThrow(
      /is neither a Figma file key nor a Figma file URL/,
    );
  });
  it("refuses a URL on another host", () =>
    expect(() => parseFigmaFileRef("https://example.com/design/aBc123")).toThrow(/figmaFile/));
  it("refuses a host that only ends in figma.com", () =>
    expect(() => parseFigmaFileRef("https://notfigma.com/design/aBc123")).toThrow(/figmaFile/));
  it("refuses a figma.com URL whose scheme isn't http(s)", () =>
    expect(() => parseFigmaFileRef("ftp://www.figma.com/design/aBc123/Name")).toThrow(/figmaFile/));
  it("refuses a figma.com URL with no file key in its path", () =>
    expect(() => parseFigmaFileRef("https://www.figma.com/files/recent")).toThrow(/figmaFile/));
  it("refuses anything else, naming it", () =>
    expect(() => parseFigmaFileRef("not a file")).toThrow(/figmaFile "not a file"/));
  it("names the fileKey input when that's where the value came from", () =>
    expect(() => parseFigmaFileRef("not a file", "fileKey")).toThrow(/^\[figma-console-mcp\] fileKey "not a file" is neither/));
});

// ============================================================================
// tokenToolFileKey
// ============================================================================

describe("tokenToolFileKey", () => {
  it("prefers the fileKey input", () => {
    expect(tokenToolFileKey({ fileKey: "A", configPath: configWith({ figmaFile: "B" }) })).toBe("A");
  });

  it("reads the config's figmaFile through configPath", () => {
    expect(tokenToolFileKey({ configPath: configWith({ figmaFile: "B" }) })).toBe("B");
    expect(
      tokenToolFileKey({ configPath: configWith({ figmaFile: "https://www.figma.com/design/A/branch/BR/Name" }) }),
    ).toBe("BR");
    // An empty fileKey is no fileKey.
    expect(tokenToolFileKey({ fileKey: "", configPath: configWith({ figmaFile: "B" }) })).toBe("B");
  });

  it("is undefined with no config, and null for a broken config or figmaFile", () => {
    expect(tokenToolFileKey({ configPath: configWith({}) })).toBeUndefined();
    const empty = mkdtempSync(join(tmpdir(), "tokens-target-none-"));
    dirs.push(empty);
    const cwd = jest.spyOn(process, "cwd").mockReturnValue(empty);
    try {
      expect(tokenToolFileKey({})).toBeUndefined();
    } finally {
      cwd.mockRestore();
    }
    expect(tokenToolFileKey({ configPath: configWith("{ not json") })).toBeNull();
    expect(tokenToolFileKey({ configPath: configWith({ figmaFile: "not a file" }) })).toBeNull();
    expect(tokenToolFileKey({ configPath: join(empty, "missing.json") })).toBeNull();
    expect(tokenToolFileKey({ fileKey: "not a file" })).toBeNull();
  });
});

// ============================================================================
// figma_import_tokens
// ============================================================================

describe("figma_import_tokens target", () => {
  it("sends every command to the config's figmaFile when another file is active", async () => {
    const b = bridge("A", { B: themeWithExtras() });
    const handler = captureImportHandlerWith(b.factory, {});
    const { res, body } = await runImportRaw(handler, {
      payload: CHANGES,
      configPath: configWith({ figmaFile: "B" }),
      strategy: "replace",
      dryRun: false,
    });
    expect(res.isError).toBeUndefined();
    expect(body.applyResult).toEqual(expect.objectContaining({ created: 1, applied: 1, deleted: 2, failed: 0 }));
    expect(b.conns.B.reads).toEqual(["B"]);
    expect(b.conns.B.calls.map((c) => c.type)).toEqual(["create", "update", "delete", "delete"]);
    expect(b.conns.B.calls.filter((c) => c.type === "delete").map((c) => c.detail)).toEqual([
      "VariableID:1:12",
      "VariableID:1:13",
    ]);
    untouched(b.conns.A);
    expect(b.factory.mock.calls).toEqual([["B"]]);
    expect(body.file).toEqual({ fileKey: "B", fileName: "Test file", from: "figmaFile" });
  });

  it("lets fileKey win over the config", async () => {
    const b = bridge("B");
    const handler = captureImportHandlerWith(b.factory, {});
    const { res, body } = await runImportRaw(handler, {
      payload: CHANGES,
      fileKey: "A",
      configPath: configWith({ figmaFile: "B" }),
      dryRun: false,
    });
    expect(res.isError).toBeUndefined();
    expect(b.conns.A.reads).toEqual(["A"]);
    expect(b.conns.A.calls.map((c) => c.type)).toEqual(["create", "update"]);
    untouched(b.conns.B);
    expect(body.file).toEqual({ fileKey: "A", fileName: "Test file", from: "fileKey" });
  });

  it("refuses a named file that isn't connected, and writes nothing", async () => {
    const b = bridge("A");
    const handler = captureImportHandlerWith(b.factory);
    const { res, body } = await runImportRaw(handler, { payload: CHANGES, fileKey: "C", dryRun: false });
    expect(res.isError).toBe(true);
    expect(body.error).toMatch(/File C is not connected/);
    untouched(b.conns.A);
    untouched(b.conns.B);
    expect(b.others.C.calls).toEqual([]);
    expect(b.factory.mock.calls).toEqual([["C"]]);
  });

  it("refuses a branch whose branch isn't connected, even when its main file is", async () => {
    const b = bridge("A");
    const handler = captureImportHandlerWith(b.factory, {});
    const { res, body } = await runImportRaw(handler, {
      payload: CHANGES,
      configPath: configWith({ figmaFile: "https://www.figma.com/design/A/branch/BR/Name" }),
      dryRun: false,
    });
    expect(res.isError).toBe(true);
    expect(body.error).toMatch(/File BR is not connected/);
    untouched(b.conns.A);
    untouched(b.conns.B);
    expect(b.others.BR.calls).toEqual([]);
  });

  it("keeps the file it started with when the active file changes mid-call", async () => {
    const b = bridge("A");
    const read = b.conns.A.readVariables;
    b.conns.A.readVariables = async (k?: string) => {
      b.live.active = "B";
      return read(k);
    };
    const handler = captureImportHandlerWith(b.factory);
    const { res, body } = await runImportRaw(handler, { payload: CHANGES, dryRun: false });
    expect(res.isError).toBeUndefined();
    expect(b.live.active).toBe("B");
    expect(b.conns.A.reads).toEqual(["A"]);
    expect(b.conns.A.calls.map((c) => c.type)).toEqual(["create", "update"]);
    untouched(b.conns.B);
    // Asked once for the active file, then bound to it.
    expect(b.factory.mock.calls).toEqual([[], ["A"]]);
    expect(body.file).toEqual({ fileKey: "A", fileName: "Test file", from: "active" });
  });

  it("refuses when no file is active", async () => {
    const b = bridge(undefined);
    const handler = captureImportHandlerWith(b.factory);
    const { res, body } = await runImportRaw(handler, { payload: CHANGES, dryRun: false });
    expect(res.isError).toBe(true);
    expect(body.error).toMatch(/No Figma file is active, so nothing was read or written/);
    expect(body.error).toMatch(/or pass fileKey\.$/);
    untouched(b.conns.A);
    untouched(b.conns.B);
  });

  it("refuses a malformed figmaFile before acquiring any connector", async () => {
    const b = bridge("A");
    const handler = captureImportHandlerWith(b.factory, {});
    const { res, body } = await runImportRaw(handler, {
      payload: CHANGES,
      configPath: configWith({ figmaFile: "not a file" }),
      dryRun: false,
    });
    expect(res.isError).toBe(true);
    expect(body.error).toMatch(/tokens\.config\.json's figmaFile "not a file" is neither a Figma file key nor a Figma file URL/);
    expect(b.factory).not.toHaveBeenCalled();
  });

  it("refuses a malformed fileKey before acquiring any connector", async () => {
    const b = bridge("A");
    const handler = captureImportHandlerWith(b.factory);
    const { res, body } = await runImportRaw(handler, { payload: CHANGES, fileKey: "not a file", dryRun: false });
    expect(res.isError).toBe(true);
    expect(body.error).toMatch(/fileKey "not a file" is neither/);
    expect(b.factory).not.toHaveBeenCalled();
  });

  it("reports the file it used", async () => {
    const b = bridge("A");
    const handler = captureImportHandlerWith(b.factory);
    const { res, body } = await runImportRaw(handler, { payload: CHANGES, dryRun: true });
    expect(res.isError).toBeUndefined();
    expect(body.file).toEqual({ fileKey: "A", fileName: "Test file", from: "active" });
  });
});

// ============================================================================
// figma_export_tokens
// ============================================================================

describe("figma_export_tokens target", () => {
  const recordedKey = (body: any) =>
    JSON.parse(body.outputs[0].content).$extensions["figma-console-mcp"].figmaFileKey;

  it("records the file it read in the DTCG figmaFileKey, for the active file too", async () => {
    const b = bridge("A");
    const handler = captureExportHandlerWith(b.factory);
    const { res, body } = await runImportRaw(handler, { format: "dtcg" });
    expect(res.isError).toBeUndefined();
    expect(recordedKey(body)).toBe("A");
    expect(b.conns.A.reads).toEqual(["A"]);
    expect(body.file).toEqual({ fileKey: "A", fileName: "Test file", from: "active" });
  });

  it("reads the fileKey file, not the active one", async () => {
    const b = bridge("A");
    const handler = captureExportHandlerWith(b.factory);
    const { res, body } = await runImportRaw(handler, { format: "dtcg", fileKey: "B" });
    expect(res.isError).toBeUndefined();
    expect(b.conns.B.reads).toEqual(["B"]);
    untouched(b.conns.A);
    expect(recordedKey(body)).toBe("B");
    expect(body.file).toEqual({ fileKey: "B", fileName: "Test file", from: "fileKey" });
  });

  it("reads the config's figmaFile when no fileKey is given", async () => {
    const b = bridge("A");
    const handler = captureExportHandlerWith(b.factory, {});
    const { res, body } = await runImportRaw(handler, {
      format: "dtcg",
      strategy: "dry-run",
      configPath: configWith({ figmaFile: "https://www.figma.com/design/B/Name" }),
    });
    expect(res.isError).toBeUndefined();
    expect(b.conns.B.reads).toEqual(["B"]);
    untouched(b.conns.A);
    expect(body.file).toEqual({ fileKey: "B", fileName: "Test file", from: "figmaFile" });
  });

  it("refuses a named file that isn't connected without the format hint, like the other target refusals", async () => {
    const b = bridge(undefined);
    const handler = captureExportHandlerWith(b.factory);
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ fileKey: "C" }, /^File C is not connected to the .* plugin, so nothing was sent\.$/],
      [{}, /^\[figma-console-mcp\] No Figma file is active, so nothing was read or written\./],
      [{ fileKey: "not a key" }, /^\[figma-console-mcp\] fileKey "not a key" is neither a Figma file key nor a Figma file URL/],
    ];
    for (const [args, error] of cases) {
      const { res, body } = await runImportRaw(handler, { format: "dtcg", ...args });
      expect(res.isError).toBe(true);
      expect(body.error).toMatch(error);
      expect(body.hint).toBeUndefined();
    }
    untouched(b.conns.A);
    untouched(b.conns.B);
  });

  it("keeps the format hint for a format that isn't implemented", async () => {
    // Export turns a formatter's own error into a warning, so this one comes from the read.
    const handler = captureExportHandlerWith(async () => ({
      getTargetFile: () => ({ fileKey: "A" }),
      readVariables: async () => {
        throw new FormatterNotImplementedError("Less variables");
      },
    }));
    const { res, body } = await runImportRaw(handler, { format: "dtcg", fileKey: "A" });
    expect(res.isError).toBe(true);
    expect(body.hint).toMatch(/This format isn't implemented/);
  });
});
