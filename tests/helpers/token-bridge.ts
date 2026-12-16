/**
 * Shared fixtures for the token tools' handler tests: a live-Figma variable
 * state, a mocked Desktop Bridge connector that runs the create and update
 * scripts it is sent against a fake figma, and fake-server captures of the
 * registered handlers.
 */

import { asRegisterTool } from "./as-register-tool";
import { createFakeFigma, figmaConnector, type FakeCall, type FigmaState } from "./fake-figma";
import { convertFigmaVariablesToDocument } from "../../src/core/tokens/index.js";
import { formatDtcg } from "../../src/core/tokens/formatters/dtcg.js";
import {
  registerExportTokensTool,
  registerImportTokensTool,
  type RegisterTokensToolsOptions,
} from "../../src/core/tokens-tools.js";

/** The variable state a mocked plugin answers REFRESH_VARIABLES with. */
export type { FigmaState };

/**
 * Live-Figma fixture: one "Theme" collection with two color variables.
 * Pass `override` to replace its collections and variables (two collections,
 * multi-mode collections, aliases).
 */
export function figmaState(override?: FigmaState): FigmaState {
  if (override) {
    return { variableCollections: override.variableCollections, variables: override.variables };
  }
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
      },
      {
        id: "VariableID:1:11",
        name: "color/accent",
        resolvedType: "COLOR" as const,
        variableCollectionId: "VariableCollectionId:1:1",
        valuesByMode: { m1: { r: 0, g: 1, b: 0, a: 1 } }, // #00FF00
      },
    ],
  };
}

/** Normalized converter-shaped payload for pure plan-builder tests. */
export function normalizedFigmaPayload() {
  const s = figmaState();
  return { collections: s.variableCollections, variables: s.variables };
}

/** The token files export writes for `state`, recording `figmaFileKey` (none when undefined). */
export function exportFrom(
  state: FigmaState,
  figmaFileKey: string | undefined,
  target: { splitByMode?: boolean } = {},
): Array<{ path: string; content: string }> {
  const { document } = convertFigmaVariablesToDocument(
    { collections: state.variableCollections, variables: state.variables },
    { figmaFileKey, mcpVersion: "1.36.0" },
  );
  return formatDtcg(document, { target: { format: "dtcg", ...target } }).files;
}

/** Edit a serialized token file. */
export function edit(content: string, change: (doc: any) => void): string {
  const doc = JSON.parse(content);
  change(doc);
  return JSON.stringify(doc, null, 2);
}

/** A variable call's import key: `<collection name>::<variable name with / as .>`. */
function keyOf(call: FakeCall): string | undefined {
  if (call.collectionName === undefined || call.variableName === undefined) return undefined;
  return `${call.collectionName}::${call.variableName.replace(/\//g, ".")}`;
}

/** The fake's calls that write to an existing variable. */
const VARIABLE_WRITES = new Set<FakeCall["method"]>([
  "setName",
  "setDescription",
  "setValueForMode",
  "setScopes",
  "setVariableCodeSyntax",
  "removeVariableCodeSyntax",
  "removeVariable",
]);

const isAliasValue = (value: unknown) =>
  !!value && typeof value === "object" && (value as { type?: unknown }).type === "VARIABLE_ALIAS";

/**
 * Mock Desktop Bridge connector. Each script it is sent runs against a fresh
 * fake figma over `state` (./fake-figma), so nothing written persists and
 * `state` stays the caller's to change between calls. Use figmaConnector to
 * keep what's written.
 *
 * `calls` records every write; `reads` records each readVariables call's
 * fileKey argument separately, so assertions that count `calls` don't change.
 */
export function makeMockConnector(
  state: FigmaState,
  opts: {
    /** The file this connector is bound to, as getTargetFile reports it. Default "FILE". */
    fileKey?: string;
    /** createVariable of these keys (`<collection name>::<variable name with / as .>`) throws "boom-create". */
    failCreateKeys?: string[];
    /** Any write to these variables throws "boom-update". */
    failUpdateIds?: string[];
    /** Setting an alias value on these keys' variables throws "boom-alias". */
    aliasFailKeys?: string[];
    /** When it returns a message, executeCodeViaUI resolves a failure for that script. */
    failExec?: (script: string) => string | undefined;
    /** When it returns a message, executeCodeViaUI REJECTS with that message (the server's own time-out). */
    rejectExec?: (script: string) => string | undefined;
    /** Variable IDs whose deleteVariable resolves a failure. */
    failDeleteIds?: string[];
    /** Asked after the options above: a message makes that fake call throw it. */
    throwOn?: (call: FakeCall) => string | undefined;
  } = {},
) {
  const fileKey = opts.fileKey ?? "FILE";
  const calls: Array<{
    type: "create" | "update" | "delete";
    detail: any;
    script?: string;
  }> = [];
  const reads: Array<string | undefined> = [];
  const throwOn = (call: FakeCall): string | undefined => {
    const key = keyOf(call);
    if (call.method === "createVariable" && key !== undefined && opts.failCreateKeys?.includes(key)) {
      return "boom-create";
    }
    if (VARIABLE_WRITES.has(call.method) && call.variableId !== undefined && opts.failUpdateIds?.includes(call.variableId)) {
      return "boom-update";
    }
    if (
      call.method === "setValueForMode" &&
      isAliasValue(call.value) &&
      key !== undefined &&
      opts.aliasFailKeys?.includes(key)
    ) {
      return "boom-alias";
    }
    return opts.throwOn?.(call);
  };
  return {
    calls,
    reads,
    getTargetFile: () => ({ fileKey, fileName: "Test file" }),
    readVariables: async (readKey?: string) => {
      reads.push(readKey);
      return { success: true, timestamp: 0, fileKey: null, ...state };
    },
    executeCodeViaUI: async (script: string, timeoutMs?: number) => {
      const run = figmaConnector(createFakeFigma(state, { throwOn }), {
        failExec: opts.failExec,
        rejectExec: opts.rejectExec,
      });
      try {
        return await run.executeCodeViaUI(script, timeoutMs);
      } finally {
        calls.push(...run.calls);
      }
    },
    deleteVariable: async (variableId: string) => {
      calls.push({ type: "delete", detail: variableId });
      if (opts.failDeleteIds?.includes(variableId)) {
        return { success: false, error: "delete refused" };
      }
      return { success: true, deleted: { id: variableId } };
    },
  };
}

type ConnectorFactory = (fileKey?: string) => Promise<any>;

/** Register one token tool against a fake McpServer and return its handler. */
function captureHandler(
  register: typeof registerImportTokensTool,
  name: string,
  getDesktopConnector: ConnectorFactory,
  opts: RegisterTokensToolsOptions,
) {
  const handlers: Record<string, any> = {};
  const fakeServer = {
    registerTool: asRegisterTool((toolName: string, _desc: string, _schema: any, cb: any) => {
      handlers[toolName] = cb;
    }),
  } as any;
  register(fakeServer, getDesktopConnector, opts);
  return handlers[name];
}

/**
 * The import handler over a connector factory. By default `isRemoteMode: true`
 * skips tokens.config.json autodiscovery; pass `{}` (and a `configPath` in the
 * call) to read a config.
 */
export function captureImportHandlerWith(
  getDesktopConnector: ConnectorFactory,
  opts: RegisterTokensToolsOptions = { isRemoteMode: true },
) {
  return captureHandler(registerImportTokensTool, "figma_import_tokens", getDesktopConnector, opts);
}

/** The export handler over a connector factory; options as captureImportHandlerWith. */
export function captureExportHandlerWith(
  getDesktopConnector: ConnectorFactory,
  opts: RegisterTokensToolsOptions = { isRemoteMode: true },
) {
  return captureHandler(registerExportTokensTool, "figma_export_tokens", getDesktopConnector, opts);
}

/** Register the import tool against a fake McpServer and return its handler. */
export function captureImportHandler(connector: any) {
  // isRemoteMode: true skips tokens.config.json autodiscovery — the tests
  // always pass inline payloads.
  return captureImportHandlerWith(async () => connector, { isRemoteMode: true });
}

export async function runImport(handler: any, args: Record<string, unknown>) {
  const res = await handler(args);
  expect(res.isError).toBeUndefined();
  return JSON.parse(res.content[0].text);
}

export async function runImportRaw(handler: any, args: Record<string, unknown>) {
  const res = await handler(args);
  return { res, body: JSON.parse(res.content[0].text) };
}
