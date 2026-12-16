/**
 * Shared fixtures for the token tools' handler tests: a live-Figma variable
 * state, a mocked Desktop Bridge connector that parses the create and update
 * scripts it is sent, and fake-server captures of the registered handlers.
 */

import { asRegisterTool } from "./as-register-tool";
import { convertFigmaVariablesToDocument } from "../../src/core/tokens/index.js";
import { formatDtcg } from "../../src/core/tokens/formatters/dtcg.js";
import {
  registerExportTokensTool,
  registerImportTokensTool,
  type RegisterTokensToolsOptions,
} from "../../src/core/tokens-tools.js";

/** The variable state a mocked plugin answers REFRESH_VARIABLES with. */
export interface FigmaState {
  variableCollections: any[];
  variables: any[];
}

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

/** Extract the JSON payload embedded in a bridge script after `marker`. */
export function extractJson(script: string, marker: string): any {
  const idx = script.indexOf(marker);
  if (idx === -1) throw new Error(`marker not found: ${marker}`);
  const start = idx + marker.length;
  const end = script.indexOf(";\n", start);
  return JSON.parse(script.slice(start, end));
}

/**
 * Mock Desktop Bridge connector. Parses create/update scripts and simulates
 * plugin-side behavior (created IDs, per-item failures) so the server-side
 * orchestration can be asserted end-to-end.
 *
 * `calls` records every write; `reads` records each readVariables call's
 * fileKey argument separately, so assertions that count `calls` don't change.
 */
export function makeMockConnector(
  state: FigmaState,
  opts: {
    /** The file this connector is bound to, as getTargetFile reports it. Default "FILE". */
    fileKey?: string;
    failCreateKeys?: string[];
    failUpdateIds?: string[];
    /**
     * Keys whose variable CREATE succeeds but whose second-pass alias
     * value application fails (plugin-side aliasFailures entries).
     */
    aliasFailKeys?: string[];
    /** When it returns a message, executeCodeViaUI resolves a failure for that script. */
    failExec?: (script: string) => string | undefined;
    /** When it returns a message, executeCodeViaUI REJECTS with that message (the server's own time-out). */
    rejectExec?: (script: string) => string | undefined;
    /** Variable IDs whose deleteVariable resolves a failure. */
    failDeleteIds?: string[];
    /** Per-key valueErrors added to the create simulation's successful result. */
    valueErrorsByKey?: Record<string, string[]>;
  } = {},
) {
  const fileKey = opts.fileKey ?? "FILE";
  const calls: Array<{
    type: "create" | "update" | "delete";
    detail: any;
    script?: string;
  }> = [];
  const reads: Array<string | undefined> = [];
  return {
    calls,
    reads,
    getTargetFile: () => ({ fileKey, fileName: "Test file" }),
    readVariables: async (readKey?: string) => {
      reads.push(readKey);
      return { success: true, timestamp: 0, fileKey: null, ...state };
    },
    executeCodeViaUI: async (script: string) => {
      const rejection = opts.rejectExec?.(script);
      if (rejection !== undefined) {
        if (script.includes("const plan = ")) {
          calls.push({ type: "create", detail: extractJson(script, "const plan = "), script });
        } else {
          calls.push({ type: "update", detail: extractJson(script, "const updates = "), script });
        }
        throw new Error(rejection);
      }
      const failure = opts.failExec?.(script);
      if (failure !== undefined) {
        if (script.includes("const plan = ")) {
          calls.push({ type: "create", detail: extractJson(script, "const plan = "), script });
        } else {
          calls.push({ type: "update", detail: extractJson(script, "const updates = "), script });
        }
        return { success: false, error: failure };
      }
      if (script.includes("const plan = ")) {
        const plan = extractJson(script, "const plan = ");
        calls.push({ type: "create", detail: plan, script });
        const allVars = [
          ...plan.newCollections.flatMap((c: any) => c.variables),
          ...plan.existingCollections.flatMap((c: any) => c.variables),
        ];
        const results: any[] = [];
        const createdIds: Record<string, string> = {};
        for (const v of allVars) {
          if (opts.failCreateKeys?.includes(v.key)) {
            results.push({ key: v.key, name: v.name, success: false, error: "boom-create" });
          } else {
            const id = `VariableID:new:${results.length}`;
            createdIds[v.key] = id;
            results.push({
              key: v.key,
              name: v.name,
              id,
              success: true,
              ...(opts.valueErrorsByKey?.[v.key]
                ? { valueErrors: opts.valueErrorsByKey[v.key] }
                : {}),
            });
          }
        }
        const aliasFailures = (opts.aliasFailKeys ?? [])
          .filter((k) => createdIds[k] !== undefined)
          .map((k) => ({ key: k, error: "alias: boom-alias" }));
        return {
          success: true,
          result: {
            createdCollections: plan.newCollections.map((c: any, i: number) => ({
              name: c.setName,
              id: `VariableCollectionId:new:${i}`,
            })),
            created: results.filter((r) => r.success).length,
            failed: results.filter((r) => !r.success).length,
            results,
            aliasFailures,
            createdIds,
          },
        };
      }
      const updates = extractJson(script, "const updates = ");
      calls.push({ type: "update", detail: updates, script });
      const results = updates.map((u: any) =>
        opts.failUpdateIds?.includes(u.variableId)
          ? { id: u.variableId, success: false, error: "boom-update" }
          : { id: u.variableId, success: true },
      );
      return {
        success: true,
        result: {
          applied: results.filter((r: any) => r.success).length,
          failed: results.filter((r: any) => !r.success).length,
          results,
        },
      };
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
