/**
 * MCP tool registrar for figma_export_tokens and figma_import_tokens.
 *
 * Current scope (v1.27.0):
 *   - figma_export_tokens: working for DTCG JSON (canonical) and CSS
 *     custom properties output. Other formats (Tailwind v4, SCSS, TS
 *     module, Tokens Studio, Style Dictionary v3) are scaffolded and
 *     return TokenFormatNotImplementedError with a helpful message
 *     directing users to DTCG.
 *   - figma_import_tokens: working for DTCG JSON input with full
 *     diff-aware merge and a complete apply phase:
 *       • toUpdate — value updates batched via the plugin bridge,
 *         including alias-target updates ({ type: "VARIABLE_ALIAS", id })
 *         when the reference resolves to an existing or just-created
 *         variable.
 *       • toCreate — missing collections (created with the token file's
 *         full mode list) and missing variables in one batched script;
 *         literal values first, alias values in a second pass so
 *         within-batch alias targets exist. TIMING/EASING cannot be
 *         created via the Plugin API and are skipped with a warning.
 *       • toDelete — STRICTLY gated behind strategy: "replace". Merge
 *         (default) preserves Figma-only variables and only reports them.
 *
 * Both tools auto-discover `tokens.config.json` at the project root and use
 * its source/generated/modes/conflictResolution settings as defaults. They
 * stay zero-arg in normal use.
 */

import { PLUGIN_NAME_WITH_OLD } from "./plugin-name.js";
import { z } from "zod";
import {
  writeFileSync,
  mkdirSync,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";

import type { McpServer } from "@modelcontextprotocol/server";

import { createChildLogger } from "./logger.js";
import {
  ambiguousAliasWarnings,
  buildTokenLookup,
  clamp01,
  convertFigmaVariablesToDocument,
  ExportTokensInputSchema,
  FIGMA_MCP_EXTENSION_KEY,
  ImportTokensInputSchema,
  format as formatTokenDocument,
  hexToRawRgba,
  loadTokensConfig,
  parse as parseTokenPayload,
  resolveConflictStrategy,
  resolveOutputTargets,
  slugifySetName,
  stripRawColorFromValues,
  type FigmaMcpExtensions,
  type Token,
  type TokenDocument,
  type TokenSet,
} from "./tokens/index.js";
import { pairCodeTokens, tokensByDiffKey } from "./tokens/pairing.js";
import { reconcileWithLastExport } from "./tokens/reconcile.js";
import { dropUntrustedRecords } from "./tokens/records.js";
import { resolveTokenTarget } from "./tokens/target.js";
import { deepEqual, modeValue, tokenValueEqual } from "./tokens/value-equality.js";
import { FormatterNotImplementedError } from "./tokens/formatters/stubs.js";
import { TokenFormatNotImplementedError } from "./tokens/parsers/stubs.js";
import { fileKeyArg } from "./write-tools.js";

const logger = createChildLogger({ component: "tokens-tools" });

/**
 * MCP version stamp embedded in DTCG `$extensions["figma-console-mcp"].mcpVersion`
 * on every exported token document. Kept in sync with package.json by
 * scripts/release.sh — see step 3 of the release flow.
 */
const MCP_VERSION = "1.36.0";

const EXPORT_TOOL_DESCRIPTION = `Export Figma variables to design token files in your codebase. Bidirectional with figma_import_tokens — together they replace Style Dictionary and Tokens Studio's export pipeline for the popular styling methods.

FULLY-IMPLEMENTED OUTPUT FORMATS:
  • dtcg — W3C DTCG JSON. Canonical pivot format. Round-trip safe via \`$extensions["figma-console-mcp"]\`.
  • css-vars — CSS custom properties with mode-aware selectors (\`:root\`, \`.dark\`, \`[data-theme=...]\`).
  • tailwind-v4 — Tailwind v4 \`@theme inline\` block. Token-to-namespace mapping (color/*, spacing/*, radius/*, etc.) generates Tailwind utility classes.
  • tailwind-v3 — \`tailwind.config.js\` theme.extend object grouped under Tailwind's theme keys (colors, spacing, fontFamily, etc.).
  • scss — \`$var: value;\` declarations. Multi-mode emits a primary variable + a mode-keyed SCSS map for runtime access.
  • ts-module — \`export const tokens = { ... } as const\` with derived \`Tokens\` type. Multi-mode tokens emit as \`{ Light: ..., Dark: ... }\` objects.
  • json-flat — flat key-value JSON (\`{"ds-color-primary": "#4085F2"}\`) for custom build scripts.
  • json-nested — nested object JSON mirroring the token path tree.
  • style-dictionary-v3 — SD v3 source format with bare \`value\`/\`type\` keys (back-compat for existing SD users).
  • tokens-studio — Tokens Studio multi-file layout (\`$themes.json\` + \`$metadata.json\` + per-set files). Preserves Figma collection/mode bindings for round-trip with the TS plugin.

ZERO-ARG USAGE: With a tokens.config.json at your project root, just call the tool with no args — it picks up source dir, output formats, modes, prefix, etc. from config. See the response's \`suggestedScaffold\` payload when no config is detected — present it to the user, write the scaffold via your file tools, then call again.

TARGET FILE: Reads one Figma file per call, \`fileKey\` if given, else tokens.config.json's \`figmaFile\` (a file key or figma.com URL; a branch URL names the branch), else the file active when the call starts, and fails if the plugin isn't connected in that file rather than falling back to another file.

WRITE SAFETY: Export replaces each target file's contents with what it read from Figma; it doesn't merge into them. Every check runs before the first write, for \`dry-run\` too, and a refusal writes nothing. Under any strategy it refuses a requested collectionId the file doesn't have; an export with no tokens, or a collection with no values in the requested \`modes\` (returned inline, these two are warnings); two outputs with the same destination; two collections whose names become the same set key in token files ("Brand/Light" and "Brand Light", or two collections with one name), which would merge into one; and a destination something is in the way of (a regular file where a folder should be, or a folder where the file goes). Unless \`strategy\` is \`replace\`, which overrides these checks on existing files, it also refuses to overwrite an existing file it can't read; a DTCG file that isn't valid JSON, or that output in another format would replace; a DTCG file exported from a different Figma file (a branch and its main file are different files); and a DTCG file holding tokens this export doesn't manage, such as tokens added by hand or from collections it didn't export (a split-by-collection file speaks only for its own collection). A variable deleted in Figma drops out of the file as normal. Only DTCG files record their source Figma file (\`figmaFileKey\`), so text formats aren't checked for it.

DTCG DIALECT (\`dtcgDialect\`, applies to dtcg/json-flat/json-nested outputs): legacy (default): hex-string colors, maximum compatibility (Style Dictionary v4, Tokens Studio). 2025: DTCG 2025.10 object colors/dimensions (Style Dictionary v5+). figma_import_tokens accepts BOTH dialects regardless of this setting.

ROUND-TRIP SAFETY: Figma variable IDs are preserved in DTCG \`$extensions["figma-console-mcp"]\` so renames on either side don't create duplicates. The same metadata enables non-destructive incremental sync via figma_import_tokens. Variable scopes (when non-default) and per-platform codeSyntax (when set) are stashed there too and round-trip through import.`;

const IMPORT_TOOL_DESCRIPTION = `Push design tokens from your codebase into Figma as variables. Bidirectional with figma_export_tokens.

TARGET FILE: Reads and writes one Figma file per call, \`fileKey\` if given, else tokens.config.json's \`figmaFile\` (a file key or figma.com URL; a branch URL names the branch), else the file active when the call starts, and fails if the plugin isn't connected in that file rather than falling back to another file.

ACCEPTS: DTCG JSON (canonical, fully supported including round-trip metadata preservation). Tokens Studio JSON, CSS custom properties, Tailwind v4 @theme, SCSS, and Style Dictionary v3 are scaffolded but return a NotImplementedError — convert to DTCG first via figma_export_tokens or hand-author DTCG. Use \`format: "auto"\` to sniff the input.

APPLY PHASE (full bidirectional sync): toCreate entries create missing collections (with the token file's full mode list) and missing variables in one batched plugin round-trip — literal values first, alias values in a second pass so aliases between newly-created variables resolve. toUpdate entries push value updates in a batched round-trip, INCLUDING alias-target updates: when a token's value is a reference, it's written as a Figma variable alias if the reference resolves to an existing or just-created variable (unresolvable references skip with a warning). toDelete entries are STRICTLY gated behind \`strategy: "replace"\` — in replace mode, Figma variables absent from the token files are permanently deleted inside the collections the token files name; variables in other collections are left alone, with a warning. A loud warning lists the deleted count. merge (default) deletes nothing and only reports the Figma-only variables. TIMING/EASING variables cannot be created or written via the Plugin API and are skipped with a warning. Variable scopes and per-platform codeSyntax (from \`$extensions["figma-console-mcp"].scopes/.codeSyntax\`) are diffed and applied too — absent fields mean "no opinion" (Figma-side metadata is preserved), an explicit value is authoritative. Partial-success semantics: per-item errors surface in applyResult.errors[] without failing the batch; when nothing was written and something failed, the reply is an error.

DIFF-AWARE: Default \`strategy: "merge"\` diffs against current Figma state and applies only deltas. The hacked-color scenario — designer edits one hex value in their CSS — produces exactly one Figma API update, not a full collection rewrite. Match priority: exact token path first; a token with no path match is a rename of the variable its recorded variableId names, when the token file was exported from this Figma file or records no file.

CONFLICT HANDLING: A \`merge\` import, and its dry-run, compare each token's value in each mode three ways: the token file's, the one the file recorded at its last export (\`lastSyncedValue\`), and Figma's. A token renamed in the file is compared with the variable its recorded variableId names, so the rename lands without writing an old value over a Figma edit. Changed only in Figma: kept, and listed in \`sync.figmaEditsKept\`. Changed only in the file: written. Changed the same way on both sides: nothing to write. Changed differently on both sides: a conflict, listed in \`sync.conflicts\` with all three values and settled by \`onConflict\` (the call's, else tokens.config.json's \`conflictResolution\`, else \`ask\`). \`ask\` writes nothing at all, creates included, and returns an error listing every conflict; \`figma-wins\` keeps Figma's value in each conflicting mode and applies the token's other changes; \`code-wins\` writes the file's value; \`skip\` leaves each conflicting token whole (values, rename, scopes, code syntax) and applies the rest. A dry-run lists the conflicts; its plan leaves them out under \`ask\` and \`figma-wins\`, leaves each conflicting token out whole under \`skip\`, and has the file's values under \`code-wins\`. A mode with no recorded value (a hand-written file, or one exported from another Figma file) follows the file, and \`sync.withoutRecord\` counts those tokens. A mode the file leaves out is left as Figma has it, and an update writes only the modes whose value differs from Figma's. The record changes only on export, so until the next export a value an import wrote counts as a Figma change: a Figma edit to it, or a new edit to it in the file, reads as a conflict, and a file reverted to its last-export value reads as a Figma edit and is kept. To use a file's value anyway, set it with figma_update_variable. Export refreshes the records, but it replaces the token files' values with Figma's, so export first only when the files hold no edits you haven't imported. \`replace\` skips the compare and writes the files' values over any Figma edits.

DRY-RUN: the default strategy, \`merge\`, writes. To preview, call with \`dryRun: true\` (or \`strategy: "dry-run"\`): the reply holds the diff plan and nothing is written. Then call again without it to apply.`;

/** Every `replace` import's warning: it skips the three-way compare (decision 10). */
const REPLACE_OVERWRITES_FIGMA_EDITS =
  "replace writes the token files' values over any Figma edits made since the last export.";

/** The token tools' `fileKey` input: the shared fileKeyArg, described for these tools. */
const tokenFileKeyArg = (verb: "read" | "read and write") =>
  fileKeyArg.describe(
    `The Figma file to ${verb} (its fileKey, as figma_list_open_files reports it). Wins over tokens.config.json's figmaFile; without either, the file active when the call starts. Fails if the plugin isn't connected in that file; never falls back to another file.`,
  );

/** Hands out a connector bound to `fileKey`, or one for the active file without it. */
export type TokenConnectorFactory = (fileKey?: string) => Promise<any>;

export interface RegisterTokensToolsOptions {
  /**
   * True when registering in upstream's Cloud Mode (Cloudflare Workers),
   * which this fork does not ship — src/local.ts never sets it; the option is
   * kept for parity with upstream. In Cloud Mode the MCP server has no local
   * filesystem access, so the tools surface a
   * clear "inline payload required" error instead of letting an fs ENOENT
   * bubble up cryptically. Export still works with explicit content return;
   * import still works with inline payload/files. tokens.config.json
   * autodiscovery, outputPath disk writes, and config-source file reads
   * are all Local Mode only.
   */
  isRemoteMode?: boolean;
  /**
   * Called after figma_import_tokens writes to the file, so caches can
   * invalidate immediately. Also called when an apply phase fails partway,
   * since what it wrote before failing has landed.
   */
  onVariableWrite?: () => void;
}

export function registerExportTokensTool(
  server: McpServer,
  getDesktopConnector: TokenConnectorFactory,
  opts: RegisterTokensToolsOptions = {},
): void {
  server.registerTool(
    "figma_export_tokens",
    {
      description: EXPORT_TOOL_DESCRIPTION,
      inputSchema: z.object({ ...ExportTokensInputSchema.shape, fileKey: tokenFileKeyArg("read") }),
    },
    async (args) => {
      try {
        return await handleExport(args, getDesktopConnector, opts);
      } catch (err) {
        logger.error({ err }, "figma_export_tokens failed");
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                error: err instanceof Error ? err.message : String(err),
                // Only a format that isn't implemented gets the format hint;
                // every other error (a refusal, a target that isn't connected,
                // an output location) says what to do itself.
                ...(err instanceof FormatterNotImplementedError || err instanceof TokenFormatNotImplementedError
                  ? {
                      hint: "This format isn't implemented: export to one of the formats the error lists instead, such as 'dtcg', the canonical format. DTCG JSON can be consumed by Style Dictionary v4 or any other DTCG-aware tooling.",
                    }
                  : {}),
              }),
            },
          ],
          isError: true,
        };
      }
    },
  );
}

export function registerImportTokensTool(
  server: McpServer,
  getDesktopConnector: TokenConnectorFactory,
  opts: RegisterTokensToolsOptions = {},
): void {
  server.registerTool(
    "figma_import_tokens",
    {
      description: IMPORT_TOOL_DESCRIPTION,
      inputSchema: z.object({ ...ImportTokensInputSchema.shape, fileKey: tokenFileKeyArg("read and write") }),
    },
    async (args) => {
      // handleImport sets `started` just before an apply phase writes.
      const writes = { started: false };
      try {
        return await handleImport(args, getDesktopConnector, opts, writes);
      } catch (err) {
        logger.error({ err }, "figma_import_tokens failed");
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                error: err instanceof Error ? err.message : String(err),
                // Only a format that isn't parsed yet gets the convert-to-DTCG
                // hint; a refusal says what to change itself.
                ...(writes.started
                  ? {
                      hint: "The import stopped after it started writing, so some writes may have landed or may still land. Run it again with dryRun: true to see what's left.",
                    }
                  : err instanceof TokenFormatNotImplementedError
                    ? {
                        hint: "This is a NotImplementedError for a non-DTCG format: convert the source to DTCG first (e.g. via figma_export_tokens then edit the JSON).",
                      }
                    : {}),
              }),
            },
          ],
          isError: true,
        };
      } finally {
        if (writes.started) opts.onVariableWrite?.();
      }
    },
  );
}

/**
 * Convenience: register both tools at once.
 */
export function registerTokensTools(
  server: McpServer,
  getDesktopConnector: TokenConnectorFactory,
  opts: RegisterTokensToolsOptions = {},
): void {
  registerExportTokensTool(server, getDesktopConnector, opts);
  registerImportTokensTool(server, getDesktopConnector, opts);
}

/**
 * Standardized error for fs-dependent paths called in Cloud Mode.
 */
function cloudModeFsError(operation: string): Error {
  return new Error(
    `[figma-console-mcp] ${operation} is a Local Mode operation — Cloud Mode (Cloudflare Workers) has no local filesystem access. ` +
      "Use one of these alternatives:\n" +
      "  • Export: omit `configPath` and `outputPath` — the tool will return token content inline in the response. Have your AI client write the files via its own Edit/Write tools.\n" +
      "  • Import: pass token data inline via the `payload` argument (single file) or `files` argument (multi-file). Omit `configPath`.\n" +
      "For full filesystem support (tokens.config.json autodiscovery, automatic writes to source/generated dirs), run the MCP in Local Mode via NPX.",
  );
}

// ============================================================================
// HANDLERS
// ============================================================================

async function handleExport(
  args: any,
  getDesktopConnector: TokenConnectorFactory,
  opts: RegisterTokensToolsOptions,
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  // Cloud Mode guard. Any filesystem operation needs to bail with a clear
  // message before the fs call actually throws something cryptic.
  if (opts.isRemoteMode) {
    if (args.configPath) {
      throw cloudModeFsError("`configPath` (tokens.config.json autodiscovery)");
    }
    if (args.outputPath) {
      throw cloudModeFsError("`outputPath` (writing token files to disk)");
    }
  }

  // scope "collection" names its collections: refuse before Figma is read.
  if (
    args.scope === "collection" &&
    !(Array.isArray(args.collectionIds) && args.collectionIds.length > 0)
  ) {
    throw new Error(
      '[figma-console-mcp] scope is "collection", but collectionIds is missing or empty, so nothing was exported. Pass collectionIds (figma_get_variables lists them), or leave scope out to export every collection.',
    );
  }

  // 1. Load config (autodiscover or explicit). Skip entirely in Cloud Mode
  //    — tokens.config.json lookup requires a filesystem.
  const loaded = opts.isRemoteMode
    ? null
    : loadTokensConfig({ explicitPath: args.configPath });

  // 2. Resolve the one file this call reads (#67), then fetch its variables
  //    through a connector bound to it. readVariables reads the Plugin API
  //    live (all plans, full fidelity incl. codeSyntax).
  const target = await resolveTokenTarget({
    fileKey: args.fileKey,
    figmaFile: loaded?.config?.figmaFile,
    getDesktopConnector,
  });
  const fileKey = target.fileKey;

  const variableData = await target.connector.readVariables(fileKey);

  if (!variableData?.variables) {
    throw new Error(
      "[figma-console-mcp] No variables found in the connected Figma file. Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running and the file has at least one variable collection.",
    );
  }

  // 3. Normalize to the converter's expected shape.
  const payload = normalizeFigmaPayload(variableData);

  // 3b. Every requested collection must be in the file read, whatever the
  //     strategy (decision 1): a partial match written over a token file is
  //     still data loss, just a quieter one.
  const file = { fileKey: target.fileKey, fileName: target.fileName };
  assertRequestedCollectionsFound(args.collectionIds, payload.collections, file);

  // 4. Convert to canonical TokenDocument. It records the file it was read
  //    from, the active file included.
  const { document, warnings } = convertFigmaVariablesToDocument(payload, {
    figmaFileKey: fileKey,
    collectionIds: args.collectionIds,
    modes: args.modes,
    stripPrefix: args.prefix,
    mcpVersion: MCP_VERSION,
  });

  // 4b. Collections whose names slugify alike share one set key in token
  //     files, so they would merge into one (decision 12). Refused whatever
  //     the format, strategy and output, inline included.
  assertDistinctSetSlugs(document);

  // 5. Resolve which output formats to emit.
  const targets = resolveOutputTargets(loaded?.config ?? null, args.format);

  // 6. Format the document for each output target.
  const allFiles: Array<{
    format: string;
    path: string;
    content: string;
    splitByCollection: boolean;
  }> = [];
  const allWarnings: string[] = [...warnings];

  for (const outputTarget of targets) {
    const splitByCollection = args.splitByCollection ?? outputTarget.splitByCollection;
    try {
      const result = formatTokenDocument(document, {
        target: {
          ...outputTarget,
          splitByMode: args.splitByMode ?? outputTarget.splitByMode,
          splitByCollection,
          prefix: args.prefix ?? outputTarget.prefix,
          resolveAliases: args.resolveAliases ?? outputTarget.resolveAliases,
          dtcgDialect: args.dtcgDialect ?? outputTarget.dtcgDialect,
          transforms: {
            colorFormat: args.colorFormat ?? outputTarget.transforms?.colorFormat,
            sizeUnit: args.sizeUnit ?? outputTarget.transforms?.sizeUnit,
            remBase: args.remBase ?? outputTarget.transforms?.remBase,
          },
        },
        projectRoot: loaded?.projectRoot,
      });
      for (const formatted of result.files) {
        allFiles.push({
          format: outputTarget.format,
          ...formatted,
          splitByCollection: !!splitByCollection,
        });
      }
      allWarnings.push(...result.warnings);
    } catch (err) {
      // Non-DTCG formatters throw NotImplementedError. Surface it without
      // bailing on the other targets.
      allWarnings.push(
        `[${outputTarget.format}] ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // 7. Plan every write, check the whole plan, then write. Output routing:
  //    outputPath wins; else canonical-format files (matching
  //    config.source.canonical) go to source.dir and everything else to
  //    generated.dir; else the output is returned inline. The checks run for
  //    dry-runs too, and a refusal throws before the first write, so it
  //    leaves every file as it was.
  const dryRun = args.strategy === "dry-run";
  const plan = planExportWrites(allFiles, args.outputPath, loaded);
  allWarnings.push(...plan.warnings);
  checkExportPlan({
    document,
    collections: payload.collections,
    files: allFiles,
    writes: plan.writes,
    file,
    strategy: args.strategy,
    modes: args.modes,
    outputPath: args.outputPath,
    loaded,
    warnings: allWarnings,
  });

  const writtenPaths: string[] = [];
  if (!dryRun) {
    for (const write of plan.writes) {
      try {
        mkdirSync(dirname(write.fullPath), { recursive: true });
        writeFileSync(write.fullPath, write.content, "utf-8");
      } catch (err) {
        throw describeExportWriteError(
          err,
          write.fullPath,
          describeOutputOrigin(write, args.outputPath, loaded),
          writtenPaths,
        );
      }
      writtenPaths.push(write.fullPath);
    }
  }
  const outputBase = writtenPaths.length > 0 ? "(multiple)" : null;

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            success: true,
            mode: dryRun ? "dry-run" : outputBase ? "written" : "inline",
            file: { fileKey: target.fileKey, fileName: target.fileName, from: target.from },
            configFound: !!loaded,
            configPath: loaded?.configPath ?? null,
            collections: document.sets.map((s) => ({
              name: s.name,
              modes: s.modes,
              tokenCount: s.tokens.length,
              figmaCollectionId: s.meta?.figmaCollectionId,
            })),
            outputs: dryRun
              ? allFiles.map((f) => {
                  const planned = plan.writes.find(
                    (w) => w.format === f.format && w.sourcePath === f.path,
                  );
                  return {
                    format: f.format,
                    path: f.path,
                    ...(planned ? { wouldWriteTo: planned.fullPath } : {}),
                    preview: f.content.slice(0, 500) + (f.content.length > 500 ? "…" : ""),
                  };
                })
              : outputBase
                ? writtenPaths.map((p) => ({ writtenTo: p }))
                : allFiles.map(({ format, path, content }) => ({ format, path, content })),
            warnings: allWarnings,
            ...(loaded
              ? {}
              : {
                  suggestedScaffold: {
                    note: "No tokens.config.json detected. Recommended scaffold:",
                    configContent: JSON.stringify(
                      {
                        source: { dir: "src/styles/tokens", canonical: "dtcg" },
                        generated: {
                          dir: "src/styles/generated",
                          formats: [{ format: "css-vars", splitByMode: true }],
                        },
                        conflictResolution: "ask",
                      },
                      null,
                      2,
                    ),
                    directories: ["src/styles/tokens", "src/styles/generated"],
                    nextSteps:
                      "Write tokens.config.json at the project root, create the directories, then call figma_export_tokens again — zero args needed.",
                  },
                }),
          },
          null,
          2,
        ),
      },
    ],
  };
}

async function handleImport(
  args: any,
  getDesktopConnector: TokenConnectorFactory,
  opts: RegisterTokensToolsOptions,
  writes: { started: boolean } = { started: false },
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  // 1. Refuse the inputs that aren't supported, before anything is read.
  const mappingsGiven = [
    args.collectionMapping !== undefined ? "collectionMapping" : null,
    args.modeMapping !== undefined ? "modeMapping" : null,
  ].filter((n): n is string => n !== null);
  if (mappingsGiven.length > 0) {
    throw new Error(
      "[figma-console-mcp] " +
        mappingsGiven
          .map(
            (n) =>
              `${n} is not supported yet, so nothing was imported. ${
                n === "collectionMapping"
                  ? "Name the token sets after their Figma collections instead."
                  : "Name the modes after Figma's modes instead."
              }`,
          )
          .join(" "),
    );
  }

  // Cloud Mode guard: filesystem operations are unavailable. Inline
  // `payload` / `files` arguments still work and are the supported path.
  if (opts.isRemoteMode) {
    if (args.configPath) {
      throw cloudModeFsError("`configPath` (tokens.config.json autodiscovery)");
    }
    if (args.payload === undefined && args.files === undefined) {
      throw cloudModeFsError(
        "Implicit source-dir reads (when neither `payload` nor `files` is provided)",
      );
    }
  }

  // 2. Load config + resolve where the source payload(s) live.
  const loaded = opts.isRemoteMode
    ? null
    : loadTokensConfig({ explicitPath: args.configPath });

  // 3. Collect input payloads.
  const inputFiles = collectInputFiles(args, loaded);

  // 4. Parse each input file to a TokenDocument.
  const parsed: TokenDocument[] = [];
  const parseWarnings: string[] = [];
  for (const file of inputFiles) {
    const parseResult = parseTokenPayload(args.format ?? "auto", {
      payload: file.content,
      sourcePath: file.path,
    });
    parsed.push(parseResult.document);
    parseWarnings.push(...parseResult.warnings);
  }

  // 5. Resolve the one file this call reads and writes (#67). Everything
  //    above is synchronous, so the active file is read in the tick the
  //    editor guard checked it in (decision 13). From here on, every command
  //    goes through target.connector, which is bound to that file.
  const target = await resolveTokenTarget({
    fileKey: args.fileKey,
    figmaFile: loaded?.config?.figmaFile,
    getDesktopConnector,
  });
  const connector = target.connector;
  const fileKey = target.fileKey;

  // 6. Trust what each file recorded only when it was exported from the
  //    target (#86), checked file by file before the merge, which keeps
  //    only the first file's meta. Every later use of a recorded ID (rename
  //    pairing, the alias fallback, the create plan's collection) then sees
  //    trusted ones only.
  const recordsIgnored: Array<{ file: string; exportedFrom: string }> = [];
  const droppedLibraryAliases: string[] = [];
  // Tokens a file names whose every value was a dropped library alias.
  const unwritableKeys = new Set<string>();
  const documents = parsed.map((doc, i) => {
    const result = dropUntrustedRecords(doc, fileKey);
    if (!result.trusted) {
      recordsIgnored.push({ file: inputFiles[i].path, exportedFrom: result.recordedFileKey as string });
      droppedLibraryAliases.push(...result.droppedLibraryAliases);
      const kept = diffKeysOf(result.document);
      for (const key of diffKeysOf(doc)) if (!kept.has(key)) unwritableKeys.add(key);
    }
    return result.document;
  });
  if (recordsIgnored.length > 0) {
    const keys = [...new Set(recordsIgnored.map((r) => r.exportedFrom))];
    parseWarnings.push(
      `${recordsIgnored.length} token file(s) were exported from another Figma file (${keys.join(", ")}), so their recorded variable and collection IDs and last-export values were ignored. Tokens were matched by collection and path.`,
    );
  }
  if (droppedLibraryAliases.length > 0) {
    const shown = droppedLibraryAliases.slice(0, 10).join(", ");
    const more = droppedLibraryAliases.length - 10;
    parseWarnings.push(
      `Skipped ${shown}${more > 0 ? `, and ${more} more` : ""}: aliases to library variables recorded in another file can't be checked here and weren't written; set them in Figma.`,
    );
  }

  // 7. Merge documents into a single TokenDocument (sets are concatenated;
  //    tokens within sets are combined by path).
  const merged = mergeDocuments(documents);

  // 8. Refuse an import that holds no tokens, before reading Figma: diffing
  //    nothing against Figma would plan every variable for deletion.
  const parsedTokenCount = merged.sets.reduce((n, set) => n + set.tokens.length, 0);
  if (parsedTokenCount === 0) {
    throw new Error(
      `[figma-console-mcp] Nothing was imported or changed: ${inputFiles.length} input file(s) produced 0 tokens. ` +
        (inputFiles.length === 0
          ? "No token files were found."
          : `Files read: ${inputFiles.map((f) => f.path).slice(0, 5).join(", ")}. ` +
            (droppedLibraryAliases.length > 0
              ? `${droppedLibraryAliases.length} value(s) in them were aliases to library variables recorded in another Figma file, which can't be checked here; set those in Figma.`
              : "Check that they are token files in the expected format.")),
    );
  }

  // 9. Fetch the file's current state for diffing.
  const variableData = await connector.readVariables(fileKey);
  const figmaPayload = normalizeFigmaPayload(variableData ?? { variables: [], variableCollections: [] });
  const { document: figmaDoc } = convertFigmaVariablesToDocument(figmaPayload, {
    figmaFileKey: fileKey,
    mcpVersion: MCP_VERSION,
  });

  // 10. Refuse a set whose trusted collection id and name point to two live
  //     collections, dry-run included: the diff would pair its tokens by
  //     name while creates went by id, splitting the set across both.
  assertCollectionIdsMatchNames(merged, figmaPayload.collections);

  const dryRun = args.dryRun === true || args.strategy === "dry-run";
  const strategy: "merge" | "replace" =
    args.strategy === "replace" ? "replace" : "merge";

  // 11. Compare each token with its last export (#86): Figma edits the
  //     files didn't make are kept, and a value changed on both sides is a
  //     conflict that onConflict settles. Renames are compared with the
  //     variable they pair with (decision 8). From here on the reconciled
  //     document stands in for the merged one. replace means the files
  //     win, so it skips the compare and says so (decision 10).
  const onConflict = resolveConflictStrategy(loaded?.config ?? null, args.onConflict);
  const reconciliation =
    strategy === "replace"
      ? null
      : reconcileWithLastExport(figmaDoc, merged, pairCodeTokens(figmaDoc, merged), onConflict);
  const codeDoc = reconciliation?.document ?? merged;
  if (strategy === "replace") parseWarnings.push(REPLACE_OVERWRITES_FIGMA_EDITS);

  // 12. Compute the diff plan. Under skip, a conflicting token leaves the
  //     plan whole: no values, rename, scopes or code syntax (decision 6).
  const diff = computeDiffPlan(figmaDoc, codeDoc);
  if (reconciliation && reconciliation.skippedTokens.length > 0) {
    const skipped = new Set(reconciliation.skippedTokens);
    diff.toUpdate = diff.toUpdate.filter((e) => !skipped.has(e.path));
    diff.toRename = diff.toRename.filter((r) => !skipped.has(r.path));
  }
  // ask writes nothing while there's a conflict, creates and deletes
  // included (decision 7). A dry-run lists them without stopping.
  const askStop = !dryRun && onConflict === "ask" && (reconciliation?.conflicts.length ?? 0) > 0;

  // 13. Scope deletes. A token left out only because its library aliases
  //     were dropped is still named by its file, so it's never one. And the
  //     collections the token files name (#50): a file that holds "Theme"
  //     says nothing about "Spacing", so replace must not read it as "delete
  //     every Spacing variable". Only replace deletes, so only replace is
  //     told what was left out.
  if (unwritableKeys.size > 0) diff.toDelete = diff.toDelete.filter((e) => !unwritableKeys.has(e.path));
  const held = heldCollections(figmaDoc, merged);
  const setByDiffKey = new Map<string, string>();
  for (const set of figmaDoc.sets) {
    for (const t of set.tokens) setByDiffKey.set(`${set.name}::${t.path.join(".")}`, set.name);
  }
  const outOfScope = diff.toDelete.filter((e) => !held.has(setByDiffKey.get(e.path) ?? ""));
  if (outOfScope.length > 0) {
    diff.toDelete = diff.toDelete.filter((e) => held.has(setByDiffKey.get(e.path) ?? ""));
    const skippedSets = [...new Set(outOfScope.map((e) => setByDiffKey.get(e.path) ?? e.path))];
    if (strategy === "replace") parseWarnings.push(
      `${outOfScope.length} Figma variable(s) in collection(s) the token files don't name were left alone and are not candidates for deletion: ${skippedSets.slice(0, 10).join(", ")}${skippedSets.length > 10 ? ", …" : ""}. To remove them, include those collections in the import or delete them in Figma.`,
    );
  }

  // Value and rename updates. A rename looks the Figma variable up at its
  // old path (`path`) and the code token at its new one (`codePath`).
  const updateEntries = [
    ...diff.toRename.map((r) => ({
      path: r.from,
      codePath: r.path,
      newName: r.newName,
      before: undefined,
      after: undefined,
      changes: r.changes,
    })),
    ...diff.toUpdate,
  ];

  // The dry-run plan, and an ask stop's, carry the composed-colour skips
  // the apply phase would make (buildUpdatePayloads pushes the same
  // messages on apply).
  if (dryRun || askStop) {
    parseWarnings.push(
      ...composedSkipWarnings(updateEntries, figmaDoc, codeDoc).map((s) => s.message),
    );
  }

  // 14. Apply phase: when not dry-run, mutate Figma via the plugin bridge in
  //    three ordered sub-phases. Order matters: creates run FIRST so that
  //    alias-target updates in the update phase can point at just-created
  //    variables; deletes run LAST (and only under strategy "replace").
  let applyResult: ApplyResult | null = null;
  let deleteWarning: string | undefined;
  // An alias two sets could answer is left unresolved (the resolver never
  // falls back to Figma for it). Warn once per such key a token's alias
  // uses, the same way in a dry-run, an ask stop and an apply. Paths that
  // collections merely share, as per-brand collections do, aren't warned.
  parseWarnings.push(...ambiguousAliasWarnings(codeDoc));

  // Slim the diff for the response: full entries blow past LLM context for
  // large design systems. Show counts + a sample of first N entries from
  // each bucket; the caller can re-run with format=detailed if they want
  // everything.
  const SAMPLE_LIMIT = 20;
  const slimDiff = {
    summary: {
      toCreate: diff.toCreate.length,
      toUpdate: diff.toUpdate.length,
      toRename: diff.toRename.length,
      toDelete: diff.toDelete.length,
      unchanged: diff.unchanged,
    },
    samples: {
      toCreate: diff.toCreate.slice(0, SAMPLE_LIMIT).map((e) => ({
        path: e.path,
        type: e.type,
      })),
      toUpdate: diff.toUpdate.slice(0, SAMPLE_LIMIT),
      toRename: diff.toRename.slice(0, SAMPLE_LIMIT).map((e) => ({
        from: e.from,
        to: e.path,
        variableId: e.variableId,
      })),
      toDelete: diff.toDelete.slice(0, SAMPLE_LIMIT),
    },
    truncated: {
      toCreate: diff.toCreate.length > SAMPLE_LIMIT,
      toUpdate: diff.toUpdate.length > SAMPLE_LIMIT,
      toRename: diff.toRename.length > SAMPLE_LIMIT,
      toDelete: diff.toDelete.length > SAMPLE_LIMIT,
    },
  };

  // What the compare found, on every merge reply. replace doesn't compare.
  const sync = reconciliation && {
    onConflict,
    figmaEditsKept: reconciliation.figmaEdits,
    conflicts: reconciliation.conflicts,
    resolved:
      reconciliation.conflicts.length > 0 && (onConflict === "figma-wins" || onConflict === "code-wins")
        ? onConflict
        : null,
    skippedTokens: reconciliation.skippedTokens,
    withoutRecord: reconciliation.withoutRecord.length,
  };

  if (askStop) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              success: false,
              mode: "conflicts",
              error:
                `[figma-console-mcp] Nothing was written: ${reconciliation!.conflicts.length} token value(s) were changed both in Figma and in the token files since the last export. ` +
                'Call again with onConflict: "code-wins" to write the files\' values, "figma-wins" to keep Figma\'s, or "skip" to leave those tokens and apply the rest. ' +
                // The records go stale after an import (only export writes them), and
                // exporting to refresh them would overwrite the files' unimported edits.
                'Only an export updates the recorded values, so a value an earlier import wrote counts as a Figma change: when a conflict\'s figma value came from an import, "code-wins" is the right choice. ' +
                "Don't export to clear this unless the token files hold no edits you haven't imported: export replaces their values with Figma's.",
              file: { fileKey: target.fileKey, fileName: target.fileName, from: target.from },
              recordsIgnored,
              sync,
              diff: slimDiff,
              warnings: parseWarnings,
            },
            null,
            2,
          ),
        },
      ],
      isError: true,
    };
  }

  if (!dryRun) {
    const acc: ApplyResult = {
      applied: 0,
      created: 0,
      createdCollections: 0,
      renamed: 0,
      deleted: 0,
      failed: 0,
      errors: [],
      newCollections: [],
      timedOut: false,
    };

    const createValueErrors: Array<{ variableId: string; error: string }> = [];
    const collectionModeMap = buildCollectionModeMap(figmaPayload);
    const toCreateKeys = new Set(diff.toCreate.map((e) => e.path));
    // Mutable map the alias resolver closes over — populated by the create
    // phase so later alias resolutions see freshly-created variable IDs.
    const createdIdByKey = new Map<string, string>();
    const resolveAliasId = makeAliasIdResolver(
      figmaDoc,
      codeDoc,
      toCreateKeys,
      createdIdByKey,
    );

    // 14a. CREATE phase — missing collections (with the token file's full
    //     mode list) and missing variables. Literal values are set at
    //     creation; alias values apply in a second in-script pass after ALL
    //     variables exist, so aliases among created variables resolve.
    if (diff.toCreate.length > 0) {
      const createPlan = buildCreatePlan(
        diff.toCreate,
        codeDoc,
        figmaPayload,
        resolveAliasId,
        parseWarnings,
      );
      if (
        createPlan.newCollections.length > 0 ||
        createPlan.existingCollections.length > 0
      ) {
        writes.started = true;
        const createResult = await applyCreates(connector, createPlan);
        acc.created += createResult.created;
        acc.createdCollections += createResult.createdCollections;
        acc.failed += createResult.failed;
        acc.errors.push(...createResult.errors);
        createValueErrors.push(...createResult.valueErrors);
        acc.newCollections.push(...createResult.newCollections);
        acc.timedOut ||= createResult.timedOut;
        for (const [key, id] of createResult.createdIdByKey) {
          createdIdByKey.set(key, id);
        }
      }
    }

    // 14b. UPDATE phase — value updates including alias-target updates
    //     (references resolved to { type: "VARIABLE_ALIAS", id }) AND
    //     renames (ID-matched tokens whose path moved: variable.name is set
    //     to the new '/'-joined path instead of create+delete).
    if (updateEntries.length > 0) {
      const updates = buildUpdatePayloads(
        updateEntries,
        figmaDoc,
        codeDoc,
        collectionModeMap,
        parseWarnings,
        resolveAliasId,
      );
      if (updates.length > 0) {
        writes.started = true;
        const renameIds = new Set(
          updates.filter((u) => u.newName !== undefined).map((u) => u.variableId),
        );
        const updateResult = await applyUpdates(connector, updates);
        const renamedOk = updateResult.succeededIds.filter((id) =>
          renameIds.has(id),
        ).length;
        acc.renamed += renamedOk;
        // `applied` counts successful non-rename update entries; a rename
        // entry (even one that also carried value changes) counts once,
        // under `renamed`.
        acc.applied += updateResult.applied - renamedOk;
        acc.failed += updateResult.failed;
        acc.errors.push(...updateResult.errors);
        acc.timedOut ||= updateResult.timedOut;
      }
    }

    // 14c. DELETE phase — STRICTLY gated behind strategy "replace". Merge
    //     (the default) never deletes; it only reports Figma-only tokens.
    if (strategy === "replace" && diff.toDelete.length > 0) {
      writes.started = true;
      const deleteResult = await applyDeletes(
        connector,
        diff.toDelete,
        figmaDoc,
      );
      acc.deleted += deleteResult.deleted;
      acc.failed += deleteResult.failed;
      acc.errors.push(...deleteResult.errors);
      if (deleteResult.deleted > 0) {
        deleteWarning = `⚠️ REPLACE STRATEGY: permanently deleted ${deleteResult.deleted} Figma variable(s) that were not present in the token file. Recover via Figma's version history / Edit > Undo if this was unintended.`;
        parseWarnings.push(deleteWarning);
      }
    }

    // Counted failures come first; created variables' value errors last.
    acc.errors.push(...createValueErrors);
    if (writes.started) applyResult = acc;
  }

  const failedApply = applyResult !== null && nothingWritten(applyResult);
  const keptNote = sync?.figmaEditsKept.length
    ? `Left ${sync.figmaEditsKept.length} value(s) as Figma has them: they changed in Figma since the last export and not in the token files (a value an earlier import wrote counts as a Figma change until the next export). To use a file's value anyway, set it with figma_update_variable.`
    : null;
  // The note when nothing was written. "Already in sync" only when the
  // compare kept no Figma edit, found no conflict and skipped no token.
  let notAppliedNote: string;
  if (diff.toUpdate.length > 0 || diff.toCreate.length > 0 || diff.toRename.length > 0) {
    notAppliedNote =
      "Changes were detected but skipped (likely all unresolvable aliases, composed colours, or non-writable TIMING/EASING types — see warnings).";
  } else if (keptNote || (sync?.conflicts.length ?? 0) > 0 || (sync?.skippedTokens.length ?? 0) > 0) {
    notAppliedNote = "Nothing to apply.";
  } else {
    notAppliedNote = "Nothing to apply — all tokens already in sync.";
  }

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            success: !failedApply,
            mode: dryRun ? "dry-run" : applyResult ? "applied" : "no-changes",
            file: { fileKey: target.fileKey, fileName: target.fileName, from: target.from },
            recordsIgnored,
            sync,
            applyNote: dryRun
              ? "Dry-run only — no Figma mutations performed."
              : applyResult
                ? [
                    applyResult.createdCollections > 0
                      ? `Created ${applyResult.createdCollections} collection(s).`
                      : null,
                    applyResult.created > 0
                      ? `Created ${applyResult.created} variable(s).`
                      : null,
                    applyResult.renamed > 0
                      ? `Renamed ${applyResult.renamed} variable(s).`
                      : null,
                    `Applied ${applyResult.applied} value update(s).`,
                    keptNote,
                    applyResult.deleted > 0
                      ? `Deleted ${applyResult.deleted} variable(s) (replace strategy).`
                      : null,
                    `${applyResult.failed} failed.`,
                    failedApply && applyResult.newCollections.length > 0
                      ? `New collection(s) still in the file: ${applyResult.newCollections
                          .map((c) => JSON.stringify(c.name))
                          .join(", ")}. Their ids are in applyResult.newCollections.`
                      : null,
                    applyResult.timedOut
                      ? "The plugin timed out, so some of these writes may still land."
                      : null,
                    failedApply || applyResult.timedOut
                      ? "Run the import again with dryRun: true to see what's left."
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" ")
                : [notAppliedNote, keptNote].filter(Boolean).join(" "),
            deleteNote: deleteWarning
              ? deleteWarning
              : diff.toDelete.length > 0
                ? strategy === "replace" && dryRun
                  ? `${diff.toDelete.length} Figma-only token(s) would be PERMANENTLY DELETED on apply (replace strategy + dry-run).`
                  : strategy === "replace"
                    ? `${diff.toDelete.length} Figma-only token(s) targeted for deletion (replace strategy) — see applyResult for outcome.`
                    : `${diff.toDelete.length} Figma-only token(s) preserved (merge strategy). Use strategy: "replace" to delete them, or figma_delete_variable manually.`
                : undefined,
            inputFileCount: inputFiles.length,
            parsedSetCount: merged.sets.length,
            parsedTokenCount,
            diff: slimDiff,
            applyResult: applyResult
              ? {
                  applied: applyResult.applied,
                  created: applyResult.created,
                  createdCollections: applyResult.createdCollections,
                  renamed: applyResult.renamed,
                  deleted: applyResult.deleted,
                  failed: applyResult.failed,
                  errors: applyResult.errors.slice(0, 10),
                  newCollections: applyResult.newCollections,
                  timedOut: applyResult.timedOut,
                }
              : null,
            warnings: parseWarnings,
          },
          null,
          2,
        ),
      },
    ],
    ...(failedApply ? { isError: true as const } : {}),
  };
}

// ============================================================================
// HELPERS
// ============================================================================

/**
 * Normalize the plugin's variable response into the converter's expected
 * shape. The plugin may return collections keyed by ID or as an array;
 * normalize both into an array.
 */
function normalizeFigmaPayload(raw: any): {
  collections: any[];
  variables: any[];
} {
  const collections = Array.isArray(raw.variableCollections)
    ? raw.variableCollections
    : Object.entries(raw.variableCollections ?? {}).map(
        ([id, c]: [string, any]) => ({ id, ...c }),
      );
  const variables = Array.isArray(raw.variables)
    ? raw.variables
    : Object.entries(raw.variables ?? {}).map(([id, v]: [string, any]) => ({
        id,
        ...v,
      }));
  return { collections, variables };
}

/**
 * Resolve where to write output files for a specific format. Canonical formats
 * (matching config.source.canonical) go to source.dir; everything else goes
 * to generated.dir. Caller-supplied outputPath wins over both.
 */
function resolveOutputBaseForFormat(
  outputPath: string | undefined,
  loaded: ReturnType<typeof loadTokensConfig>,
  format: string,
): string | null {
  // Explicit outputPath always wins.
  if (outputPath) {
    return isAbsolute(outputPath)
      ? outputPath
      : resolve(loaded?.projectRoot ?? process.cwd(), outputPath);
  }
  if (!loaded) return null;
  // Canonical format goes to source.dir.
  if (format === loaded.config.source.canonical) {
    return resolve(loaded.projectRoot, loaded.config.source.dir);
  }
  // Otherwise generated.dir.
  if (loaded.config.generated?.dir) {
    return resolve(loaded.projectRoot, loaded.config.generated.dir);
  }
  return null;
}

// ============================================================================
// EXPORT WRITE PLAN AND CHECKS (#50 item 3)
// ============================================================================

/** The Figma file a token tool call read, as resolved for it (#67). */
interface ReadTokenFile {
  fileKey: string;
  fileName: string | null;
}

/** `Figma file "<name>" (<key>)`, or `Figma file <key>` when it has no name. */
function describeTokenFile(file: ReadTokenFile): string {
  return file.fileName
    ? `Figma file "${file.fileName}" (${file.fileKey})`
    : `Figma file ${file.fileKey}`;
}

/** A single file the export is going to write, with its resolved destination. */
export interface PlannedExportWrite {
  format: string;
  /** Formatter-chosen file name (e.g. `tokens.tokens.json`). */
  sourcePath: string;
  /** Absolute destination on disk. */
  fullPath: string;
  content: string;
  /** True when this file holds one collection (a splitByCollection target). */
  splitByCollection?: boolean;
  /** True when outputPath itself is this file's path. */
  fileTarget?: boolean;
}

/**
 * Extensions the formatters emit. An `outputPath` ending in one of these is a
 * file target, not a folder: nobody wants a folder named
 * `typography.tokens.json`.
 */
const EXPORT_FILE_EXTENSIONS = new Set([
  ".json",
  ".css",
  ".scss",
  ".less",
  ".ts",
  ".js",
  ".mjs",
  ".cjs",
]);

/**
 * Decide where every formatted file lands, before anything is written.
 * outputPath is a folder when it exists as one, ends in a path separator, or
 * has no token-file extension: file names are joined onto it. It is the file
 * to write when it exists as a regular file or ends in a token-file
 * extension; the export must then produce exactly one file, which lands at
 * that path (a multi-file export is refused). Without outputPath the files go
 * to the config's source.dir (the canonical format) or generated.dir (every
 * other format). A file with neither isn't planned, and the caller returns it
 * inline.
 */
export function planExportWrites(
  files: Array<{ format: string; path: string; content: string; splitByCollection?: boolean }>,
  outputPath: string | undefined,
  loaded: ReturnType<typeof loadTokensConfig>,
): { writes: PlannedExportWrite[]; warnings: string[] } {
  const warnings: string[] = [];

  if (outputPath) {
    const target = resolveOutputBaseForFormat(outputPath, loaded, "")!;
    const stat = statSync(target, { throwIfNoEntry: false });
    const isFileTarget =
      !/[\\/]$/.test(outputPath) &&
      !stat?.isDirectory() &&
      (stat?.isFile() === true || EXPORT_FILE_EXTENSIONS.has(extname(target).toLowerCase()));

    if (isFileTarget) {
      if (files.length > 1) {
        const names = files.map((f) => f.path);
        throw new Error(
          `[figma-console-mcp] Nothing was written. outputPath "${outputPath}" ${stat?.isFile() ? "is an existing file" : "looks like a file path"}, but this export produces ${files.length} files (${names.slice(0, 6).join(", ")}${names.length > 6 ? ", …" : ""}). ` +
            "Pass a DIRECTORY as outputPath (each file is written inside it), or narrow the export to one file: one `format`, `collectionIds` for the collection you want, and no splitByMode or splitByCollection.",
        );
      }
      if (files.length === 0) return { writes: [], warnings };
      const file = files[0];
      const wantExt = extname(file.path).toLowerCase();
      const gotExt = extname(target).toLowerCase();
      if (wantExt && gotExt && wantExt !== gotExt) {
        warnings.push(
          `outputPath "${basename(target)}" ends in ${gotExt} but the ${file.format} format produces ${wantExt} content. It is written as requested; double-check the file name.`,
        );
      }
      return {
        writes: [
          {
            format: file.format,
            sourcePath: file.path,
            fullPath: target,
            content: file.content,
            splitByCollection: file.splitByCollection,
            fileTarget: true,
          },
        ],
        warnings,
      };
    }
  }

  const writes: PlannedExportWrite[] = [];
  for (const file of files) {
    const base = resolveOutputBaseForFormat(outputPath, loaded, file.format);
    if (!base) continue; // No config or outputPath → caller gets content inline.
    writes.push({
      format: file.format,
      sourcePath: file.path,
      fullPath: isAbsolute(file.path) ? file.path : join(base, file.path),
      content: file.content,
      splitByCollection: file.splitByCollection,
    });
  }
  return { writes, warnings };
}

/**
 * Throw unless every requested collection id is in the file read, whatever
 * the strategy (decision 1). All-or-nothing on purpose: exporting 1 of 2
 * requested collections over an existing file is still data loss, just a
 * quieter one.
 */
export function assertRequestedCollectionsFound(
  requested: string[] | undefined,
  available: Array<{ id: string; name?: string }>,
  file: ReadTokenFile,
): void {
  if (!Array.isArray(requested) || requested.length === 0) return;
  const have = new Set(available.map((c) => c.id));
  const missing = requested.filter((id) => !have.has(id));
  if (missing.length === 0) return;
  const listed = available
    .slice(0, 12)
    .map((c) => `${c.name ?? "(unnamed)"} [${c.id}]`)
    .join(", ");
  throw new Error(
    `[figma-console-mcp] ${missing.length} of ${requested.length} requested collection(s) not found in ${describeTokenFile(file)}: ${missing.join(", ")}. Nothing was written. ` +
      (available.length > 0
        ? `Collections in that file: ${listed}${available.length > 12 ? ", …" : ""}. `
        : "That file has no variable collections. ") +
      "Pass collectionIds from that file (figma_get_variables lists them), or name the file that has them with fileKey.",
  );
}

/** Editors on Windows like a UTF-8 BOM; JSON.parse doesn't. */
function stripBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
}

/** The parsed JSON, or undefined when the content isn't JSON. */
function parseJsonContent(content: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(stripBom(content)) };
  } catch {
    return undefined;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** This tool's `$extensions` payload on a DTCG node, if it has one. */
function mcpExtension(node: Record<string, unknown>): Record<string, unknown> | undefined {
  const extensions = node.$extensions;
  if (!isPlainObject(extensions)) return undefined;
  const ours = extensions[FIGMA_MCP_EXTENSION_KEY];
  return isPlainObject(ours) ? ours : undefined;
}

/**
 * The Figma file key an exported DTCG file records in its root
 * `$extensions["figma-console-mcp"].figmaFileKey`, or null when it records
 * none (an older export, a hand-made file, or not DTCG JSON). Only DTCG files
 * record their source (decision 2). Strips a UTF-8 BOM first.
 */
export function readRecordedFileKey(content: string): string | null {
  const parsed = parseJsonContent(content);
  if (!parsed || !isPlainObject(parsed.value)) return null;
  const key = mcpExtension(parsed.value)?.figmaFileKey;
  return typeof key === "string" && key ? key : null;
}

/** Number of `$value` leaves in a DTCG document; 0 when it isn't one. */
function dtcgTokenCount(content: string): number {
  const parsed = parseJsonContent(content);
  if (!parsed) return 0;
  let count = 0;
  const walk = (node: unknown): void => {
    if (!isPlainObject(node)) return;
    if ("$value" in node) {
      count++;
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (!key.startsWith("$")) walk(child);
    }
  };
  walk(parsed.value);
  return count;
}

/** Collection ids a DTCG document records (set-level and token-level). */
function collectionIdsInDtcg(content: string): string[] {
  const parsed = parseJsonContent(content);
  if (!parsed) return [];
  const ids = new Set<string>();
  const walk = (node: unknown): void => {
    if (!isPlainObject(node)) return;
    const ext = mcpExtension(node);
    if (typeof ext?.figmaCollectionId === "string") ids.add(ext.figmaCollectionId);
    if (typeof ext?.collectionId === "string") ids.add(ext.collectionId);
    if ("$value" in node) return;
    for (const [key, child] of Object.entries(node)) {
      if (!key.startsWith("$")) walk(child);
    }
  };
  walk(parsed.value);
  return [...ids];
}

/** Tokens an overwrite would delete that the export has no authority over. */
export interface UnmanagedTokenLoss {
  /** Tokens with no recorded variable: added by hand, or code-only. */
  codeOnly: string[];
  /** Tokens recorded with a collection that isn't part of this export. */
  otherCollections: string[];
}

/**
 * Compare an existing DTCG token file with the content about to replace it.
 *
 * A token that disappears is a legitimate drop only when the export manages
 * it: it records a variableId AND a collection in `exportedCollectionIds`,
 * so the variable was deleted (or renamed) in Figma. Anything else that would
 * vanish is loss nobody asked for:
 *   • code-only tokens (no record) someone added by hand, and
 *   • tokens from collections outside this export: a scoped export over a
 *     shared file, or another collection's token pasted into a
 *     split-by-collection file.
 *
 * Returns null when nothing unmanaged is lost, or when either side isn't
 * JSON (CSS, SCSS and TS outputs are generated files).
 */
export function findUnmanagedTokenLoss(
  existingContent: string,
  newContent: string,
  exportedCollectionIds: Set<string>,
): UnmanagedTokenLoss | null {
  const existing = parseJsonContent(existingContent);
  const next = parseJsonContent(newContent);
  if (!existing || !next) return null;

  const collect = (
    node: unknown,
    path: string[],
    out: Map<string, Record<string, unknown> | undefined>,
  ): void => {
    if (!isPlainObject(node)) return;
    if ("$value" in node) {
      out.set(path.join("."), mcpExtension(node));
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key.startsWith("$")) continue;
      collect(child, [...path, key], out);
    }
  };

  const before = new Map<string, Record<string, unknown> | undefined>();
  const after = new Map<string, Record<string, unknown> | undefined>();
  collect(existing.value, [], before);
  collect(next.value, [], after);
  if (before.size === 0) return null;

  const loss: UnmanagedTokenLoss = { codeOnly: [], otherCollections: [] };
  for (const [path, record] of before) {
    if (after.has(path)) continue;
    if (!record || typeof record.variableId !== "string") {
      loss.codeOnly.push(path);
    } else if (
      typeof record.collectionId !== "string" ||
      !exportedCollectionIds.has(record.collectionId)
    ) {
      loss.otherCollections.push(path);
    }
    // else: recorded, its collection exported, and gone: deleted in Figma.
  }
  return loss.codeOnly.length + loss.otherCollections.length > 0 ? loss : null;
}

function unmanagedLossError(loss: UnmanagedTokenLoss, fullPath: string, read: string): Error {
  const sample = (paths: string[]) =>
    `${paths.slice(0, 5).join(", ")}${paths.length > 5 ? `, +${paths.length - 5} more` : ""}`;
  const parts: string[] = [];
  if (loss.otherCollections.length > 0) {
    parts.push(
      `${loss.otherCollections.length} token(s) from collections this export doesn't write to this file (${sample(loss.otherCollections)})`,
    );
  }
  if (loss.codeOnly.length > 0) {
    parts.push(
      `${loss.codeOnly.length} token(s) that weren't exported from Figma, e.g. added by hand (${sample(loss.codeOnly)})`,
    );
  }
  return new Error(
    `[figma-console-mcp] Nothing was written. Overwriting "${fullPath}" with this export (read from ${read}) would delete ${parts.join(" and ")}. ` +
      "Export replaces the whole file; it doesn't merge into it. If that isn't the file you meant to read, name the right one with fileKey or tokens.config.json's figmaFile. " +
      'If the loss is intended, pass strategy: "replace" to overwrite anyway; otherwise export to a different path and reconcile by hand.',
  );
}

/** `dtcg output "a.tokens.json" 3 times and css-vars output "a.tokens.json"`. */
function describeProducers(producers: string[]): string {
  const counts = new Map<string, number>();
  for (const p of producers) counts.set(p, (counts.get(p) ?? 0) + 1);
  return [...counts].map(([p, n]) => (n > 1 ? `${p} ${n} times` : p)).join(" and ");
}

/**
 * Where a planned write's destination comes from, for messages: the config
 * filename when it's absolute, else outputPath, else the config's source.dir
 * (the canonical format) or generated.dir.
 */
function describeOutputOrigin(
  write: PlannedExportWrite,
  outputPath: string | undefined,
  loaded: ReturnType<typeof loadTokensConfig>,
): string {
  if (write.fileTarget && outputPath) return `outputPath ("${outputPath}")`;
  if (isAbsolute(write.sourcePath)) return `the ${write.format} filename in tokens.config.json`;
  if (outputPath) return `outputPath ("${outputPath}")`;
  if (loaded && write.format === loaded.config.source.canonical) {
    return `tokens.config.json's source.dir ("${loaded.config.source.dir}")`;
  }
  return `tokens.config.json's generated.dir ("${loaded?.config.generated?.dir ?? ""}")`;
}

/**
 * Why a planned destination can't be written, or null when nothing is in the
 * way: a folder at the path itself, or a regular file where one of its
 * folders should be. Reads only; a path it can't stat counts as absent, and
 * the write reports it.
 */
function blockedOutputLocation(fullPath: string): string | null {
  const stat = (p: string) => {
    try {
      return statSync(p, { throwIfNoEntry: false });
    } catch {
      return undefined;
    }
  };
  if (stat(fullPath)?.isDirectory()) return "a folder already exists at that path";
  let dir = dirname(fullPath);
  for (;;) {
    const found = stat(dir);
    if (found) return found.isDirectory() ? null : `"${dir}" is a file, not a folder`;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Refuse two sets whose names slugify alike (decision 12): they would share
 * one top-level group in a token file and merge into one collection.
 */
function assertDistinctSetSlugs(document: TokenDocument): void {
  const bySlug = new Map<string, Array<{ name: string; id: string }>>();
  document.sets.forEach((set, i) => {
    const slug = slugifySetName(set.name);
    const list = bySlug.get(slug) ?? [];
    // A set with no recorded collection ID counts as its own collection.
    list.push({ name: set.name, id: set.meta?.figmaCollectionId ?? `#${i}` });
    bySlug.set(slug, list);
  });
  for (const [slug, sets] of bySlug) {
    if (new Set(sets.map((s) => s.id)).size < 2) continue;
    const names = sets.map((s) => s.name);
    const distinct = [...new Set(names)];
    const who =
      distinct.length === 1
        ? `${sets.length === 2 ? "two" : sets.length} collections named "${distinct[0]}"`
        : `collections ${distinct.slice(0, -1).map((n) => `"${n}"`).join(", ")} and "${distinct[distinct.length - 1]}"`;
    throw new Error(
      `[figma-console-mcp] Nothing was written: ${who} both become "${slug === "" ? "(empty)" : slug}" in token files, so they would merge into one. Rename one of them in Figma, or export them separately with collectionIds and different outputPaths.`,
    );
  }
}

/**
 * Check a whole export plan before anything is written; throws on the first
 * refusal. Dry-runs run it too. Refused whatever the strategy (decisions 1 and
 * 12): an export with no tokens, or a collection with no values in the
 * requested modes, when it would write a file (inline, both are warnings);
 * two outputs with one destination; and a destination something is in the
 * way of. Refused unless `replace`, the checks on existing files: one that
 * can't be read, a DTCG file that isn't valid JSON or would be replaced by
 * output in another format, a DTCG file exported from another Figma file, and
 * tokens the export doesn't manage.
 */
function checkExportPlan(opts: {
  document: TokenDocument;
  collections: Array<{ id: string; name?: string; modes?: Array<{ name: string }> }>;
  files: Array<{ format: string; path: string }>;
  writes: PlannedExportWrite[];
  file: ReadTokenFile;
  strategy: string | undefined;
  modes: string[] | "all" | undefined;
  outputPath: string | undefined;
  loaded: ReturnType<typeof loadTokensConfig>;
  warnings: string[];
}): void {
  const { document, writes } = opts;
  const read = describeTokenFile(opts.file);
  const writesFiles = writes.length > 0;

  // An empty export (decision 1): a file of tokens with no values is as
  // empty as a file with no tokens.
  const totalTokens = document.sets.reduce((n, s) => n + s.tokens.length, 0);
  if (totalTokens === 0) {
    const check = "Check that collectionIds and modes match that file (figma_get_variables lists its collections).";
    if (writesFiles) {
      throw new Error(
        `[figma-console-mcp] Nothing was written. The export read 0 tokens from ${read}, and writing it would leave ${writes.length === 1 ? `"${writes[0].fullPath}"` : `${writes.length} files`} with no tokens. ${check}`,
      );
    }
    opts.warnings.push(`The export read 0 tokens from ${read}. ${check}`);
  }
  const emptySets = document.sets.filter(
    (s) => s.tokens.length > 0 && s.tokens.every((t) => Object.keys(t.values).length === 0),
  );
  if (emptySets.length > 0) {
    const asked = Array.isArray(opts.modes)
      ? opts.modes.map((m) => JSON.stringify(m)).join(", ")
      : "all";
    const listed = emptySets
      .map((s) => {
        const id = s.meta?.figmaCollectionId;
        const own = opts.collections.find((c) => c.id === id)?.modes?.map((m) => m.name) ?? [];
        return `"${s.name}" [${id}]${own.length > 0 ? ` (its modes: ${own.join(", ")})` : ""}`;
      })
      .join(", ");
    const found = `${emptySets.length} collection(s) in ${read} have no values in the requested modes (${asked}): ${listed}.`;
    const fix = "Leave them out with collectionIds, or ask for modes they have.";
    if (writesFiles) {
      throw new Error(
        `[figma-console-mcp] Nothing was written. ${found} Their tokens would have been written with empty values. ${fix}`,
      );
    }
    opts.warnings.push(`${found} Their tokens are returned with empty values. ${fix}`);
  }

  // Two outputs with one destination (decision 12): planned writes by their
  // resolved path, inline outputs by their path.
  const planned = new Map<string, number>();
  for (const w of writes) {
    const key = `${w.format}\0${w.sourcePath}`;
    planned.set(key, (planned.get(key) ?? 0) + 1);
  }
  const destinations = new Map<string, string[]>();
  const produce = (destination: string, producer: string) => {
    const list = destinations.get(destination) ?? [];
    list.push(producer);
    destinations.set(destination, list);
  };
  for (const w of writes) produce(w.fullPath, `${w.format} output "${w.sourcePath}"`);
  for (const f of opts.files) {
    const key = `${f.format}\0${f.path}`;
    const left = planned.get(key) ?? 0;
    if (left > 0) planned.set(key, left - 1);
    else produce(`\0inline\0${f.path}`, `${f.format} output`);
  }
  const duplicates = [...destinations].filter(([, producers]) => producers.length > 1);
  if (duplicates.length > 0) {
    const listed = duplicates
      .map(([destination, producers]) => `"${destination.replace(/^\0inline\0/, "")}" (${describeProducers(producers)})`)
      .join("; ");
    throw new Error(
      `[figma-console-mcp] Nothing was written. Outputs of this export (read from ${read}) share a destination: ${listed}. ` +
        "That happens when tokens.config.json gives a format a filename and also splits it by mode or collection, or when two modes or collections have names that become the same file name. " +
        "Remove the filename or the split, or rename one of the modes or collections in Figma.",
    );
  }

  // A destination something is in the way of: caught here, so it can't stop
  // the writes partway.
  for (const write of writes) {
    const blocked = blockedOutputLocation(write.fullPath);
    if (blocked) {
      throw new Error(
        `[figma-console-mcp] Nothing was written. Can't write "${write.fullPath}", which comes from ${describeOutputOrigin(write, opts.outputPath, opts.loaded)}: ${blocked} (this export read ${read}). ` +
          "Change that setting, or move what's in the way.",
      );
    }
  }

  if (opts.strategy === "replace") return;

  // The collections a file speaks for. A split-by-collection file holds one
  // collection, so only that one (another collection's token pasted in isn't
  // ours to drop). Otherwise every exported collection feeds the file,
  // including one that just lost the mode a split-by-mode file is for.
  // Exported collections with no tokens are in no file's content, yet a
  // token recorded with one that vanishes was still deleted in Figma.
  const exportedCollectionIds = document.sets
    .map((s) => s.meta?.figmaCollectionId)
    .filter((id): id is string => typeof id === "string");
  const emptyCollectionIds = document.sets
    .filter((s) => s.tokens.length === 0)
    .map((s) => s.meta?.figmaCollectionId)
    .filter((id): id is string => typeof id === "string");

  for (const write of writes) {
    if (!existsSync(write.fullPath)) continue;
    let existing: string;
    try {
      existing = readFileSync(write.fullPath, "utf-8");
    } catch (err) {
      throw new Error(
        `[figma-console-mcp] Nothing was written. "${write.fullPath}" exists but couldn't be read (${err instanceof Error ? err.message : String(err)}), so what overwriting it with this export from ${read} would delete can't be checked. ` +
          'Make it a file this server can read, or pass strategy: "replace" to overwrite it without the check.',
      );
    }

    const recorded = readRecordedFileKey(existing);
    if (recorded !== null && recorded !== opts.file.fileKey) {
      throw new Error(
        `[figma-console-mcp] Nothing was written. "${write.fullPath}" was exported from Figma file ${recorded}, but this export read ${read}. ` +
          "Keys compare exactly, so a branch and its main file are different files. " +
          'Export from the file it records (fileKey, or tokens.config.json\'s figmaFile), or pass strategy: "replace" to overwrite it with this file\'s tokens.',
      );
    }

    // A DTCG target that can't be parsed (merge-conflict markers, a
    // truncated write) can't be checked: refuse rather than overwrite it.
    if (write.format === "dtcg" && stripBom(existing).trim() !== "" && !parseJsonContent(existing)) {
      throw new Error(
        `[figma-console-mcp] Nothing was written. "${write.fullPath}" isn't valid JSON (an unresolved merge conflict, or a partial write?), so what overwriting it with this export from ${read} would delete can't be checked. ` +
          'Fix the file, or pass strategy: "replace" to overwrite it.',
      );
    }

    // A DTCG token file must never be replaced by output in another format.
    // No other formatter writes $value leaves, so the token comparison below
    // would read every recorded token as deleted in Figma and see no loss.
    const existingTokens = dtcgTokenCount(existing);
    if (existingTokens > 0 && write.format !== "dtcg") {
      throw new Error(
        `[figma-console-mcp] Nothing was written. "${write.fullPath}" is a DTCG token file (${existingTokens} tokens), and this export from ${read} would replace it with ${write.format} output, deleting every token in it with its Figma records. ` +
          `Write the ${write.format} output to another file, or pass strategy: "replace" to convert this one.`,
      );
    }

    const loss = findUnmanagedTokenLoss(
      existing,
      write.content,
      new Set(
        write.splitByCollection
          ? [...collectionIdsInDtcg(write.content), ...emptyCollectionIds]
          : exportedCollectionIds,
      ),
    );
    if (loss) throw unmanagedLossError(loss, write.fullPath, read);
  }
}

/**
 * Turn an fs error from a write into something the caller can act on: what
 * failed, where its path came from, and which files were already written.
 * The plan check catches a blocked location first, so here it's a race or a
 * permission or disk error.
 */
function describeExportWriteError(
  err: unknown,
  fullPath: string,
  origin: string,
  written: string[],
): Error {
  const code = (err as NodeJS.ErrnoException)?.code;
  const already =
    written.length > 0
      ? `It had already written ${written.length} file(s): ${written.map((p) => `"${p}"`).join(", ")}; nothing after it was written.`
      : undefined;
  if (code === "EEXIST" || code === "ENOTDIR" || code === "EISDIR") {
    const what =
      code === "EISDIR"
        ? "a folder already exists at that path"
        : "part of that path already exists as a regular file, so the folder can't be created";
    return new Error(
      `[figma-console-mcp] Cannot write "${fullPath}", which comes from ${origin}: ${what}. Change that setting, or move what's in the way. ${already ?? "Nothing was written."}`,
    );
  }
  return new Error(
    `[figma-console-mcp] Cannot write "${fullPath}", which comes from ${origin} (${err instanceof Error ? err.message : String(err)}). ` +
      `That file may be left incomplete. ${already ?? "No other file was written."}`,
  );
}

/**
 * Gather input files for import. Priority:
 *   1. Explicit payload string.
 *   2. Explicit files array.
 *   3. Config-derived source dir (read every *.tokens.json file).
 */
function collectInputFiles(
  args: any,
  loaded: ReturnType<typeof loadTokensConfig>,
): Array<{ path: string; content: string }> {
  // A source that's given but empty is refused, never swapped for the
  // config's source folder: the caller named something, and it holds nothing.
  if (args.payload !== undefined) {
    if (args.payload.trim() === "") {
      throw new Error(
        "[figma-console-mcp] The payload is empty, so nothing was imported. Pass the token file's content, or leave payload out to read the config's source folder.",
      );
    }
    return [{ path: "<inline>", content: args.payload }];
  }
  if (args.files !== undefined) {
    if (args.files.length === 0) {
      throw new Error(
        "[figma-console-mcp] files is empty, so nothing was imported. Pass at least one file, or leave files out to read the config's source folder.",
      );
    }
    return args.files;
  }
  if (!loaded) {
    throw new Error(
      "[figma-console-mcp] No payload, files, or tokens.config.json supplied. Pass one of: { payload }, { files }, or have tokens.config.json at the project root.",
    );
  }
  // Walk the source dir for *.tokens.json files. Currently a flat scan;
  // the config's source.pattern is honored as a simple glob (just suffix
  // matching for now).
  const sourceDir = resolve(loaded.projectRoot, loaded.config.source.dir);
  if (!existsSync(sourceDir)) {
    throw new Error(
      `[figma-console-mcp] Source dir does not exist: ${sourceDir}. Make sure tokens.config.json's source.dir points at a directory that exists.`,
    );
  }
  const pattern = loaded.config.source.pattern ?? "*.tokens.json";
  const suffix = pattern.replace(/^\*/, "");
  const entries = readdirSync(sourceDir);
  const matched = entries.filter((e: string) => e.endsWith(suffix));
  if (matched.length === 0) {
    const jsonFiles = entries.filter((e: string) => e.endsWith(".json"));
    throw new Error(
      `[figma-console-mcp] Nothing was imported or changed: no files in ${sourceDir} match source.pattern "${pattern}"` +
        (jsonFiles.length > 0
          ? ` (JSON files there: ${jsonFiles.slice(0, 5).join(", ")}). Rename them to end in "${suffix}", or set "source": { "pattern": "*.json" } in tokens.config.json.`
          : "."),
    );
  }
  return matched.map((name: string) => {
    const full = join(sourceDir, name);
    return { path: full, content: readFileSync(full, "utf-8") };
  });
}

/**
 * The names of the Figma sets a `replace` import may delete from: those a
 * code set with at least one token names exactly. Recorded collection IDs
 * don't count (a set that records a renamed collection's ID would otherwise
 * hold it and a new collection of the same name), and a set with no tokens
 * holds nothing.
 */
export function heldCollections(figmaDoc: TokenDocument, codeDoc: TokenDocument): Set<string> {
  const named = new Set(codeDoc.sets.filter((set) => set.tokens.length > 0).map((set) => set.name));
  return new Set(figmaDoc.sets.filter((set) => named.has(set.name)).map((set) => set.name));
}

/** The diff keys (`Set::dot.path`) of a document's tokens. */
function diffKeysOf(doc: TokenDocument): Set<string> {
  const keys = new Set<string>();
  for (const set of doc.sets) for (const t of set.tokens) keys.add(`${set.name}::${t.path.join(".")}`);
  return keys;
}

/**
 * Refuses, before anything is written, a code set with tokens whose
 * recorded figmaCollectionId names one live collection while a different
 * live collection has the set's name (#86). The diff pairs tokens by set
 * name, but buildCreatePlan puts new variables in the collection the id
 * names, so the import would split the set across the two. Recorded IDs
 * reach here only from files exported from the target (dropUntrustedRecords).
 */
function assertCollectionIdsMatchNames(
  codeDoc: TokenDocument,
  collections: Array<{ id: string; name: string }>,
): void {
  const clashes: string[] = [];
  // When both collections have the set's name, a fresh export can't record
  // the right one (export refuses two collections that share a name).
  let sameName = false;
  for (const set of codeDoc.sets) {
    const id = set.meta?.figmaCollectionId;
    if (set.tokens.length === 0 || id === undefined) continue;
    const recorded = collections.find((c) => c.id === id);
    const named = collections.find((c) => c.name === set.name && c.id !== id);
    if (recorded && named) {
      if (recorded.name === set.name) sameName = true;
      clashes.push(
        `token set ${JSON.stringify(set.name)} records the id of the collection ${JSON.stringify(recorded.name)} (${recorded.id}), while the collection ${JSON.stringify(named.name)} (${named.id}) has the set's name.`,
      );
    }
  }
  if (clashes.length === 0) return;
  throw new Error(
    `[figma-console-mcp] Nothing was imported or changed: ${clashes.join(" ")} ` +
      "Tokens are matched to a collection by its name, but new variables go into the collection the recorded id names, so the import would split the set across both. " +
      (sameName
        ? "Rename one of the collections in Figma."
        : "Rename one of the collections in Figma, or export the tokens again so the file records the collection it's named after."),
  );
}

/**
 * Merge multiple TokenDocuments. Sets with the same name combine their
 * tokens; tokens with the same path within a set have their mode-values
 * merged (so splitByMode files reassemble cleanly into one multi-mode
 * representation). Modes are unioned. Document-level metadata uses the
 * first document's values; a set's figmaCollectionId is the first any
 * document gives for it, so a file whose IDs were dropped (records.ts)
 * doesn't hide a trusted one behind it.
 *
 * Recorded values go mode by mode with the values they were recorded for
 * (#86, Review Focus 2 and 3): a later document that supplies mode `m`
 * supplies `m`'s record too, its own or none. So a record never stays with
 * a value another file supplied. Never mutates its input.
 *
 * Exported for test coverage.
 */
export function mergeDocuments(docs: TokenDocument[]): TokenDocument {
  if (docs.length === 0) {
    return { sets: [], meta: {} };
  }
  if (docs.length === 1) return docs[0];

  const setsByName = new Map<string, TokenSet>();
  for (const doc of docs) {
    for (const set of doc.sets) {
      const existing = setsByName.get(set.name);
      if (!existing) {
        setsByName.set(set.name, { ...set, modes: [...set.modes], tokens: set.tokens.map((t) => ({ ...t })) });
        continue;
      }
      existing.modes = [...new Set([...existing.modes, ...set.modes])];
      if (existing.meta?.figmaCollectionId === undefined && set.meta?.figmaCollectionId !== undefined) {
        existing.meta = { ...existing.meta, figmaCollectionId: set.meta.figmaCollectionId };
      }
      // Dedupe by path: tokens with the same path merge their values.
      // Critical for splitByMode output where each file has the same tokens
      // with a different mode's value, and the import needs to reassemble
      // them into one multi-mode token instead of triplicating.
      const byPath = new Map(
        existing.tokens.map((t) => [t.path.join("/"), t]),
      );
      for (const incoming of set.tokens) {
        const key = incoming.path.join("/");
        const found = byPath.get(key);
        if (found) {
          const extensions = mergedTokenExtensions(found, incoming);
          found.values = { ...found.values, ...incoming.values };
          if (extensions) found.extensions = extensions;
          else delete found.extensions;
        } else {
          const copy = { ...incoming };
          existing.tokens.push(copy);
          byPath.set(key, copy);
        }
      }
    }
  }
  return {
    $schema: docs[0].$schema,
    sets: [...setsByName.values()],
    meta: docs[0].meta,
  };
}

/**
 * `found`'s extensions once `incoming` has supplied its modes. The MCP
 * fields of the later document win, except the record: each mode
 * `incoming` supplies takes `incoming`'s record for it, or loses the one it
 * had, and the other modes keep theirs.
 */
function mergedTokenExtensions(found: Token, incoming: Token): Token["extensions"] {
  const aExt = found.extensions?.[FIGMA_MCP_EXTENSION_KEY];
  const bExt = incoming.extensions?.[FIGMA_MCP_EXTENSION_KEY];
  if (!aExt && !bExt) return found.extensions;
  const merged: FigmaMcpExtensions = { ...(aExt ?? {}), ...(bExt ?? {}) };
  const record = new Map(Object.entries(aExt?.lastSyncedValue ?? {}));
  const theirs = bExt?.lastSyncedValue;
  for (const mode of Object.keys(incoming.values)) {
    if (theirs && Object.prototype.hasOwnProperty.call(theirs, mode)) record.set(mode, theirs[mode]);
    else record.delete(mode);
  }
  if (record.size > 0) merged.lastSyncedValue = Object.fromEntries(record);
  else delete merged.lastSyncedValue;

  const extensions: Record<string, unknown> = { ...(found.extensions ?? {}) };
  if (Object.keys(merged).length > 0) extensions[FIGMA_MCP_EXTENSION_KEY] = merged;
  else delete extensions[FIGMA_MCP_EXTENSION_KEY];
  return Object.keys(extensions).length > 0 ? (extensions as Token["extensions"]) : undefined;
}

/**
 * Compute a diff plan between Figma's current state (left) and the code's
 * proposed state (right). Returns a structured diff plan; value-update
 * mutations are applied via the plugin bridge below.
 *
 * MATCH PRIORITY (as the tool description promises): exact set::path
 * first. A code-side token whose path has no Figma counterpart but whose
 * $extensions["figma-console-mcp"].variableId matches a live variable is a
 * RENAME. Pairing is pairCodeTokens, which the three-way compare
 * (reconcileWithLastExport) shares, so a rename is compared with the
 * variable it renames. The import drops recorded IDs from token files
 * exported from another Figma file before this runs (dropUntrustedRecords),
 * so only IDs from this file get here. A rename is routed to toRename (name
 * change + any value/meta changes), and its Figma-side counterpart is
 * EXCLUDED from toDelete. Without this, a path rename in the code file would
 * create a duplicate variable under merge, and under replace would
 * permanently delete the original (detaching all its bindings).
 *
 * Values are compared only in the modes the code token has (decision 11):
 * a mode the token file leaves out is no opinion.
 *
 * Exported for test coverage of the dialect-normalized comparison
 * (round-trip exports in both DTCG dialects must diff as unchanged) and
 * rename classification.
 */
export function computeDiffPlan(
  figmaDoc: TokenDocument,
  codeDoc: TokenDocument,
): {
  toCreate: Array<{ path: string; type: string; value: unknown }>;
  toUpdate: Array<{
    path: string;
    before: unknown;
    after: unknown;
    /**
     * Present when variable metadata (scopes/codeSyntax) changed. Absent for
     * plain value-only updates (the historical entry shape). `values: false`
     * tells the apply phase to skip setValueForMode entirely and only write
     * the metadata.
     */
    changes?: { values: boolean; scopes: boolean; codeSyntax: boolean };
  }>;
  toRename: Array<{
    /** New (code-side) diff key. */
    path: string;
    /** Old (Figma-side) diff key the variableId matched. */
    from: string;
    variableId: string;
    /** New Figma variable name — the '/'-joined code-side token path. */
    newName: string;
    /** Value/meta changes to apply alongside the rename. */
    changes: { values: boolean; scopes: boolean; codeSyntax: boolean };
  }>;
  toDelete: Array<{ path: string }>;
  unchanged: number;
} {
  const figmaTokens = tokensByDiffKey(figmaDoc);
  const codeTokens = tokensByDiffKey(codeDoc);
  const pairs = pairCodeTokens(figmaDoc, codeDoc);

  const toCreate: Array<{ path: string; type: string; value: unknown }> = [];
  const toUpdate: Array<{
    path: string;
    before: unknown;
    after: unknown;
    changes?: { values: boolean; scopes: boolean; codeSyntax: boolean };
  }> = [];
  const toRename: Array<{
    path: string;
    from: string;
    variableId: string;
    newName: string;
    changes: { values: boolean; scopes: boolean; codeSyntax: boolean };
  }> = [];
  // Figma-side keys a code token paired with, by path or by rename — never in toDelete.
  const pairedFigmaKeys = new Set([...pairs.values()].map((p) => p.figmaKey));
  const toDelete: Array<{ path: string }> = [];
  let unchanged = 0;

  for (const [key, codeToken] of codeTokens) {
    const pair = pairs.get(key);
    if (!pair) {
      toCreate.push({
        path: key,
        type: codeToken.type,
        value: codeToken.values,
      });
      continue;
    }
    const figmaToken = figmaTokens.get(pair.figmaKey)!;

    if (pair.rename) {
      const meta = diffVariableMeta(figmaToken, codeToken);
      toRename.push({
        path: key,
        from: pair.figmaKey,
        variableId: codeToken.extensions?.[FIGMA_MCP_EXTENSION_KEY]?.variableId as string,
        newName: codeToken.path.join("/"),
        changes: {
          values: !codeModesMatchFigma(figmaToken.values, codeToken.values),
          scopes: meta.scopesChanged,
          codeSyntax: meta.codeSyntaxChanged,
        },
      });
      continue;
    }

    const valuesChanged = !codeModesMatchFigma(figmaToken.values, codeToken.values);
    const meta = diffVariableMeta(figmaToken, codeToken);

    if (valuesChanged || meta.scopesChanged || meta.codeSyntaxChanged) {
      if (valuesChanged && !meta.scopesChanged && !meta.codeSyntaxChanged) {
        // Value-only update — historical entry shape, no `changes` field, so
        // pre-existing consumers/tests see exactly what they always saw.
        toUpdate.push({
          path: key,
          // Figma-side values carry the transient rawColor floats — strip
          // them so diff samples in the tool response stay shaped as before.
          before: stripRawColorFromValues(figmaToken.values),
          after: codeToken.values,
        });
      } else {
        toUpdate.push({
          path: key,
          before: valuesChanged
            ? stripRawColorFromValues(figmaToken.values)
            : meta.before,
          after: valuesChanged ? codeToken.values : meta.after,
          changes: {
            values: valuesChanged,
            scopes: meta.scopesChanged,
            codeSyntax: meta.codeSyntaxChanged,
          },
        });
      }
    } else {
      unchanged++;
    }
  }

  for (const key of figmaTokens.keys()) {
    if (!pairedFigmaKeys.has(key)) {
      // Reports as "would delete if strategy=replace" but defaults to
      // preserve under merge strategy. Keys consumed by a rename are NOT
      // deletions — the variable lives on under its new name.
      toDelete.push({ path: key });
    }
  }

  return { toCreate, toUpdate, toRename, toDelete, unchanged };
}

/**
 * True when every mode the code token has holds Figma's value (decision 11).
 * A mode the token file leaves out is no opinion, so a file with fewer modes
 * than the variable isn't a change; a mode Figma has no value for is.
 *
 * Values compare with tokenValueEqual: an alias equals only the same
 * reference, a DTCG 2025.10 colour object equals the same colour's legacy
 * hex string (both quantized to 1/255 per channel), `{ value: 16, unit:
 * "px" }` equals bare 16, and the transient rawColor field is ignored.
 * Without that, importing a 2025-dialect file would report EVERY color as
 * toUpdate on EVERY import, forever.
 */
function codeModesMatchFigma(
  figmaValues: Record<string, unknown>,
  codeValues: Record<string, unknown>,
): boolean {
  return Object.keys(codeValues).every((mode) =>
    tokenValueEqual(codeValues[mode], modeValue(figmaValues, mode)),
  );
}

/**
 * Compare variable metadata (scopes + codeSyntax) between the Figma-side and
 * code-side tokens.
 *
 * Semantics (deliberately merge-friendly):
 *   - Code-side ABSENT field = "no opinion" — never a change, so token files
 *     that predate this feature (or hand-authored files without extensions)
 *     can't silently reset Figma-side scopes/codeSyntax.
 *   - Scopes compare order-insensitively; []/["ALL_SCOPES"]/absent all
 *     normalize to the default (export omits the default, so a round-trip of
 *     an ALL_SCOPES variable is absent on both sides → unchanged).
 *   - codeSyntax compares by deep equality ({} counts as an explicit "clear
 *     every platform" opinion; absent counts as no opinion).
 */
function diffVariableMeta(
  figmaToken: any,
  codeToken: any,
): {
  scopesChanged: boolean;
  codeSyntaxChanged: boolean;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
} {
  const figmaExt = figmaToken.extensions?.["figma-console-mcp"] ?? {};
  const codeExt = codeToken.extensions?.["figma-console-mcp"] ?? {};

  let scopesChanged = false;
  if (Array.isArray(codeExt.scopes)) {
    const codeScopes = normalizeScopesForComparison(codeExt.scopes);
    const figmaScopes = normalizeScopesForComparison(figmaExt.scopes);
    scopesChanged = !deepEqual(codeScopes, figmaScopes);
  }

  let codeSyntaxChanged = false;
  if (
    codeExt.codeSyntax !== undefined &&
    codeExt.codeSyntax !== null &&
    typeof codeExt.codeSyntax === "object" &&
    !Array.isArray(codeExt.codeSyntax)
  ) {
    codeSyntaxChanged = !deepEqual(codeExt.codeSyntax, figmaExt.codeSyntax ?? {});
  }

  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  if (scopesChanged) {
    before.scopes = figmaExt.scopes ?? ["ALL_SCOPES"];
    after.scopes = codeExt.scopes;
  }
  if (codeSyntaxChanged) {
    before.codeSyntax = figmaExt.codeSyntax ?? {};
    after.codeSyntax = codeExt.codeSyntax;
  }
  return { scopesChanged, codeSyntaxChanged, before, after };
}

/**
 * Normalize a scopes array to a sorted, default-collapsed form: absent,
 * empty, and ["ALL_SCOPES"] all mean "the default scoping" in Figma.
 */
function normalizeScopesForComparison(scopes: unknown): string[] {
  if (!Array.isArray(scopes) || scopes.length === 0) return ["ALL_SCOPES"];
  const cleaned = scopes.filter((s): s is string => typeof s === "string");
  if (cleaned.length === 0) return ["ALL_SCOPES"];
  if (cleaned.length === 1 && cleaned[0] === "ALL_SCOPES") return ["ALL_SCOPES"];
  return [...cleaned].sort();
}

// ============================================================================
// APPLY PHASE — push code-side changes back to Figma via the plugin
// ============================================================================

/**
 * Aggregate result of the apply phase (create + update + delete sub-phases).
 * Returned in the tool response so the AI can report what actually happened
 * to the user. Per-item failures accumulate in errors[] without failing the
 * batch (partial-success semantics).
 */
interface ApplyResult {
  /** Value updates applied (toUpdate). */
  applied: number;
  /** Variables created (toCreate). */
  created: number;
  /** Collections created (sets with no matching Figma collection). */
  createdCollections: number;
  /** Variables renamed (ID-matched path moves; may include value changes). */
  renamed: number;
  /** Variables deleted (toDelete, strategy "replace" only). */
  deleted: number;
  failed: number;
  errors: Array<{ variableId: string; error: string }>;
  /** Collections the create phase made. */
  newCollections: Array<{ name: string; id: string }>;
  /** True when a phase's plugin call came back with the plugin's time-out error. */
  timedOut: boolean;
}

/**
 * The plugin's own time-out ("Error: Execution timed out after <ms>ms") and
 * the relay's ("EXECUTE_CODE request timed out after <ms>ms"). Unanchored, so
 * it matches both. Neither stops the script, so its writes may still land.
 */
const PLUGIN_TIMED_OUT =
  /Execution timed out after \d+ms|EXECUTE_CODE request timed out after \d+ms/;

/** The apply wrote nothing and something failed. */
function nothingWritten(r: ApplyResult): boolean {
  return r.created + r.applied + r.renamed + r.deleted === 0 && r.failed > 0;
}

/**
 * How an alias reference resolves for the apply phase:
 *   - { id }      → an existing (or already-created) Figma variable ID
 *   - { pending } → the target is itself in this import's toCreate batch;
 *                   the create script resolves it in its second pass via the
 *                   returned key
 *   - null        → unresolvable; caller skips with a warning
 */
type AliasIdResolution = { id: string } | { pending: string } | null;

/**
 * Build a resolver that maps a DTCG alias reference (set-qualified
 * `{theme.color.primary}`, bare `{color.primary}` when unambiguous, or the
 * converter's `{__library:VariableID:...}` cross-library form) to a Figma
 * variable ID.
 *
 * Resolution priority for a matched code-side token:
 *   1. a variable created earlier in THIS apply run (createdIdByKey — the
 *      resolver closes over the mutable map, so the create phase's results
 *      are visible to the later update phase)
 *   2. the live Figma snapshot's variable ID for the same set::path
 *   3. "pending" when the target is queued in this run's toCreate batch
 *   4. the token's own $extensions variableId (stale-but-recorded fallback;
 *      the import drops it from files exported from another Figma file,
 *      along with their `{__library:…}` references, in dropUntrustedRecords)
 * References that don't match a code-side token fall back to the live Figma
 * snapshot lookup. Exported for test coverage.
 */
export function makeAliasIdResolver(
  figmaDoc: TokenDocument,
  codeDoc: TokenDocument,
  toCreateKeys: Set<string>,
  createdIdByKey: Map<string, string>,
): (reference: string) => AliasIdResolution {
  // Keys the code document can't answer because two sets could (a bare path
  // in several sets, or a `<slug>.<path>` two same-slug sets both define).
  // Such a reference never falls back to the live Figma lookup: that could
  // find one unique match and bind the alias to the wrong collection.
  // handleImport warns about the ones a token uses (ambiguousAliasWarnings).
  const ambiguous = new Set<string>();
  const codeLookup = buildTokenLookup(codeDoc, undefined, ambiguous);
  const figmaLookup = buildTokenLookup(figmaDoc);
  // "SetName::dot.path" → live Figma variable ID.
  const figmaIdByKey = new Map<string, string>();
  for (const set of figmaDoc.sets) {
    for (const t of set.tokens) {
      const id = t.extensions?.["figma-console-mcp"]?.variableId;
      if (typeof id === "string") {
        figmaIdByKey.set(`${set.name}::${t.path.join(".")}`, id);
      }
    }
  }

  return (reference: string): AliasIdResolution => {
    const bare = reference.replace(/^\{|\}$/g, "");
    // Cross-library references preserve the original Figma variable ID —
    // usable directly as an alias target.
    if (bare.startsWith("__library:")) {
      return { id: bare.slice("__library:".length) };
    }
    if (ambiguous.has(bare)) return null;
    const codeEntry = codeLookup.get(bare);
    if (codeEntry) {
      const key = `${codeEntry.setName}::${codeEntry.token.path.join(".")}`;
      const createdId = createdIdByKey.get(key);
      if (createdId) return { id: createdId };
      const liveId = figmaIdByKey.get(key);
      if (liveId) return { id: liveId };
      if (toCreateKeys.has(key)) return { pending: key };
      const extId =
        codeEntry.token.extensions?.["figma-console-mcp"]?.variableId;
      if (typeof extId === "string") return { id: extId };
      return null;
    }
    // Not in the code document — the reference may point at a Figma-only
    // token (present in the live snapshot but absent from the import file).
    const figmaEntry = figmaLookup.get(bare);
    if (figmaEntry) {
      const id = figmaEntry.token.extensions?.["figma-console-mcp"]?.variableId;
      if (typeof id === "string") return { id };
    }
    return null;
  };
}

/**
 * One variable update to push to Figma. mapping is by modeId (Figma's
 * native identifier), not mode name, because that's what the Plugin API
 * needs.
 */
interface VariableUpdate {
  variableId: string;
  variableName: string;
  resolvedType: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN";
  valuesByMode: Record<string, unknown>; // modeId → Figma-native value
  /**
   * Rename op: set `variable.name` to this '/'-joined path before any value
   * writes. Produced by the ID-first rename classification in
   * computeDiffPlan — never combined with a create/delete of the same
   * variable.
   */
  newName?: string;
  /** Full replacement scopes array (`variable.scopes = [...]`). */
  scopes?: string[];
  /**
   * Per-platform code syntax ops: `set` maps platform → value
   * (setVariableCodeSyntax), `remove` lists platforms to clear
   * (removeVariableCodeSyntax).
   */
  codeSyntax?: { set?: Record<string, string>; remove?: string[] };
}

/**
 * Build a quick lookup of (collectionId, modeName) → modeId from the raw
 * Figma payload. Needed because our internal model is keyed by mode name
 * but the Plugin API wants the modeId.
 */
function buildCollectionModeMap(
  payload: { collections: any[]; variables: any[] },
): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const c of payload.collections) {
    const modes = new Map<string, string>();
    for (const m of c.modes ?? []) {
      modes.set(m.name, m.modeId);
    }
    out.set(c.id, modes);
  }
  return out;
}

/**
 * Convert a TokenValue back to Figma's native value shape. Required for the
 * Plugin API's setValueForMode call.
 *
 *   - color hex string "#RRGGBB(AA)" → { r, g, b, a } floats in [0, 1].
 *     Non-hex color strings ("rgb(255,0,0)", "transparent", named colors
 *     like "salmon") return skip-invalid instead of throwing — a throw here
 *     would abort the import mid-apply.
 *   - DTCG 2025.10 color objects → { r, g, b, a }: srgb components map
 *     directly (clamped to [0, 1]); non-srgb colorSpaces (display-p3,
 *     oklch, …) fall back to the object's `hex` field when present, else
 *     skip-invalid; hex-only objects are accepted too
 *   - FLOAT-typed number → number ("16px"-style strings and DTCG
 *     { value, unit } objects are parsed to their numeric part; anything
 *     that still comes out NaN is skipped rather than pushed to Figma)
 *   - STRING-typed string → string
 *   - BOOLEAN → boolean
 *   - Alias references return `skip-alias` so the CALLER resolves them —
 *     both apply paths pass the reference through their alias-ID resolver
 *     (just-created variable → live snapshot → pending in batch → recorded
 *     $extensions ID) and write { type: "VARIABLE_ALIAS", id }. Only when
 *     the resolver comes up empty does the reference stay skipped, with a
 *     warning rather than a silent drop.
 *
 * Exported for test coverage of the value-conversion edge cases.
 */
export function tokenValueToFigma(
  value: { literal?: unknown; reference?: string },
  resolvedType: VariableUpdate["resolvedType"],
):
  | { kind: "value"; value: unknown }
  | { kind: "skip-alias"; reference: string }
  | { kind: "skip-empty" }
  | { kind: "skip-invalid"; reason: string } {
  if (value.reference) {
    // References aren't converted here — the caller resolves them to a
    // Figma variable ID via its alias-ID resolver and writes a real
    // { type: "VARIABLE_ALIAS", id } payload. Returning skip-alias hands
    // the reference back for that resolution; if the resolver can't find
    // a target, the caller surfaces a warning instead of silently wiping
    // the reference with a literal.
    return { kind: "skip-alias", reference: value.reference };
  }
  if (value.literal === undefined || value.literal === null) {
    return { kind: "skip-empty" };
  }

  let figmaValue: unknown;
  if (resolvedType === "COLOR" && typeof value.literal === "string") {
    // Guarded: hexToRgba throws on anything that isn't a hex color
    // ("rgb(255,0,0)", "transparent", "salmon", "oklch(...)"). A throw here
    // would abort the whole import AFTER the create phase already mutated
    // Figma — so malformed colors become a per-value skip instead.
    try {
      figmaValue = hexToRgba(value.literal);
    } catch (err) {
      return {
        kind: "skip-invalid",
        reason: `cannot convert ${JSON.stringify(value.literal)} to a Figma color (${
          err instanceof Error ? err.message : String(err)
        })`,
      };
    }
  } else if (
    resolvedType === "COLOR" &&
    typeof value.literal === "object" &&
    value.literal !== null &&
    !Array.isArray(value.literal)
  ) {
    // DTCG 2025.10 object-form color. Without this branch the object fell
    // through to String(literal) → "[object Object]" pushed at a COLOR
    // variable.
    const converted = colorObjectToFigmaRgba(
      value.literal as Record<string, unknown>,
    );
    if (converted.kind !== "value") return converted;
    figmaValue = converted.value;
  } else if (resolvedType === "FLOAT") {
    const parsed = parseNumericLiteral(value.literal);
    if (Number.isNaN(parsed)) {
      // Never push NaN into setValueForMode — skip with a reason instead.
      return {
        kind: "skip-invalid",
        reason: `cannot convert ${JSON.stringify(value.literal)} to a number for a FLOAT variable`,
      };
    }
    figmaValue = parsed;
  } else if (resolvedType === "BOOLEAN") {
    figmaValue = Boolean(value.literal);
  } else {
    figmaValue = typeof value.literal === "string" ? value.literal : String(value.literal);
  }
  return { kind: "value", value: figmaValue };
}

/**
 * Convert a DTCG 2025.10 color object literal to Figma's { r, g, b, a }
 * floats. Handles, in priority order:
 *   1. srgb (or unspecified) colorSpace + 3 numeric components → direct
 *      mapping, each channel clamped to [0, 1]; optional `alpha` (default 1)
 *   2. any object with a `hex` string field (covers non-srgb colorSpaces
 *      like display-p3/oklch that carry the hex interop fallback, and
 *      hex-only objects) → hexToRgba, with the `alpha` field taking
 *      precedence over hex-embedded alpha when present
 *   3. non-srgb colorSpace without a hex fallback → skip-invalid (we can't
 *      do color-space conversion, and guessing would corrupt the variable)
 */
function colorObjectToFigmaRgba(
  obj: Record<string, unknown>,
):
  | { kind: "value"; value: { r: number; g: number; b: number; a: number } }
  | { kind: "skip-invalid"; reason: string } {
  const colorSpace =
    typeof obj.colorSpace === "string" ? obj.colorSpace : undefined;
  const comps = obj.components;
  if (
    (colorSpace === undefined || colorSpace === "srgb") &&
    Array.isArray(comps) &&
    comps.length === 3 &&
    comps.every((c) => typeof c === "number")
  ) {
    const [r, g, b] = (comps as number[]).map(clamp01);
    const a = typeof obj.alpha === "number" ? clamp01(obj.alpha) : 1;
    return { kind: "value", value: { r, g, b, a } };
  }
  if (typeof obj.hex === "string") {
    try {
      const rgba = hexToRgba(obj.hex);
      if (typeof obj.alpha === "number") rgba.a = clamp01(obj.alpha);
      return { kind: "value", value: rgba };
    } catch {
      return {
        kind: "skip-invalid",
        reason: `color object has an unparseable hex field ${JSON.stringify(obj.hex)}`,
      };
    }
  }
  if (colorSpace !== undefined && colorSpace !== "srgb") {
    return {
      kind: "skip-invalid",
      reason: `unsupported colorSpace "${colorSpace}" without hex fallback`,
    };
  }
  return {
    kind: "skip-invalid",
    reason: `cannot convert ${JSON.stringify(obj)} to a Figma color — expected srgb components or a hex field`,
  };
}

/**
 * Parse a token literal into a number for FLOAT variables. Handles:
 *   - plain numbers → as-is
 *   - unit-bearing dimension strings ("16px", "1.5rem", "-4pt") → numeric part
 *   - DTCG dimension AND duration objects: { value: 16, unit: "px" } → 16,
 *     { value: 300, unit: "ms" } → 300, and { value: 0.3, unit: "s" } → 300
 *     — seconds MULTIPLY to milliseconds so the write path agrees with the
 *     diff canonicalization (canonicalizeTokenValueForComparison, which
 *     treats {0.3, "s"} ≡ {300, "ms"} ≡ 300). If the write path took the
 *     raw 0.3 instead, the diff would report a change, apply would write a
 *     1000x-wrong value, and every subsequent import would rewrite it
 *     forever. Other units (px/rem/…) keep the raw value — Figma FLOAT is
 *     unitless. True TIMING-typed variables are skipped before import ever
 *     reaches this path (Plugin API can't write them), so plain FLOAT is
 *     the only consumer here.
 * Anything unparseable returns NaN — callers must skip (never push NaN
 * into setValueForMode).
 */
function parseNumericLiteral(literal: unknown): number {
  if (typeof literal === "number") return literal;
  if (typeof literal === "string") {
    const match = literal
      .trim()
      .match(/^(-?(?:\d+\.?\d*|\.\d+))\s*(px|rem|em|pt|dp|ms|s|%)?$/i);
    if (match) return Number(match[1]);
    return Number(literal);
  }
  if (
    literal !== null &&
    typeof literal === "object" &&
    "value" in (literal as Record<string, unknown>)
  ) {
    const obj = literal as Record<string, unknown>;
    const inner = parseNumericLiteral(obj.value);
    // s → ms, matching the diff-side canonicalization (see doc above).
    if (obj.unit === "s") return inner * 1000;
    return inner;
  }
  return Number(literal);
}

/**
 * Parse a hex color string to Figma rgba floats. Validates through the
 * dialect module's colorLiteralToCanonicalHex (via hexToRawRgba) so ONLY
 * genuine 3/6/8-digit hex strings pass — the previous implementation
 * dispatched on string LENGTH alone, so named colors like "red" (3 chars)
 * or "salmon" (6 chars) produced NaN channels that reached setValueForMode.
 * A bare hex without the leading "#" is still tolerated (historical
 * behavior). Throws on anything else; tokenValueToFigma catches and turns
 * it into a skip-invalid.
 */
function hexToRgba(hex: string): {
  r: number;
  g: number;
  b: number;
  a: number;
} {
  const trimmed = hex.trim();
  const normalized = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  const rgba = hexToRawRgba(normalized);
  if (!rgba) {
    throw new Error(
      `[figma-console-mcp] Invalid hex color ${JSON.stringify(hex)} — expected #RGB, #RRGGBB, or #RRGGBBAA.`,
    );
  }
  return rgba;
}

/**
 * The modes an update would write over a composed colour (a colour at an
 * opacity) in Figma, with a warning for each. A token file holds a flat
 * colour or a plain reference, and either would lose the composition, so
 * import skips these modes whatever the file holds there. An entry that
 * writes no values (a pure rename, or scopes / codeSyntax only) skips
 * nothing, and neither does a mode whose value matches Figma's, which an
 * update never writes (decision 11). An unchanged token isn't an update
 * entry at all: its exported flat colour matches Figma's.
 */
export function composedSkipWarnings(
  entries: Array<{
    path: string;
    codePath?: string;
    changes?: { values: boolean };
  }>,
  figmaDoc: TokenDocument,
  codeDoc: TokenDocument,
): Array<{ path: string; modeName: string; message: string }> {
  const figmaLookup = tokensByDiffKey(figmaDoc);
  const codeLookup = tokensByDiffKey(codeDoc);
  const skips: Array<{ path: string; modeName: string; message: string }> = [];
  for (const entry of entries) {
    if (entry.changes && !entry.changes.values) continue;
    const figmaToken = figmaLookup.get(entry.path);
    const composed = figmaToken?.extensions?.["figma-console-mcp"]?.composed;
    const codeToken = codeLookup.get(entry.codePath ?? entry.path);
    if (!composed || !codeToken) continue;
    for (const modeName of Object.keys(codeToken.values)) {
      if (!modeValue(composed, modeName)) continue;
      if (tokenValueEqual(codeToken.values[modeName], modeValue(figmaToken!.values, modeName))) continue;
      skips.push({
        path: entry.path,
        modeName,
        message: `Skipped ${entry.path} (mode "${modeName}") — it's a composed colour (a colour at an opacity) in Figma, which a token file can't express. Change it in Figma or with figma_update_variable.`,
      });
    }
  }
  return skips;
}

/**
 * Walk the toUpdate diff entries and translate each into a VariableUpdate,
 * with only the modes whose value differs from Figma's (decision 11). An
 * entry left with no values, metadata or rename isn't sent. Tokens that
 * lack a Figma variable ID (never been synced) or have no resolvable value
 * for any mode get skipped with a warning.
 */
function buildUpdatePayloads(
  toUpdate: Array<{
    /** Figma-side diff key (where the live variable is today). */
    path: string;
    /**
     * Code-side diff key when it differs from `path` — set for RENAME
     * entries, where the code token lives at the NEW path while the Figma
     * variable is still indexed under the old one.
     */
    codePath?: string;
    /** Rename op: new '/'-joined variable name. */
    newName?: string;
    before: unknown;
    after: unknown;
    changes?: { values: boolean; scopes: boolean; codeSyntax: boolean };
  }>,
  figmaDoc: TokenDocument,
  codeDoc: TokenDocument,
  collectionModeMap: Map<string, Map<string, string>>,
  warnings: string[],
  resolveAliasId?: (reference: string) => AliasIdResolution,
): VariableUpdate[] {
  const figmaLookup = tokensByDiffKey(figmaDoc);
  const codeLookup = tokensByDiffKey(codeDoc);
  // A token file can't express a composed colour, so those modes are never
  // written.
  const composedSkips = composedSkipWarnings(toUpdate, figmaDoc, codeDoc);

  const updates: VariableUpdate[] = [];
  for (const entry of toUpdate) {
    // Rename entries look up the code token at its NEW path (codePath) and
    // the Figma variable at its OLD path (path).
    const codeToken = codeLookup.get(entry.codePath ?? entry.path);
    const figmaToken = figmaLookup.get(entry.path);
    if (!codeToken || !figmaToken) continue;

    const variableId = figmaToken.extensions?.["figma-console-mcp"]?.variableId;
    const collectionId =
      figmaToken.extensions?.["figma-console-mcp"]?.collectionId;
    if (!variableId || !collectionId) {
      warnings.push(
        `Cannot update ${entry.path} — missing Figma variable ID in extensions. Run figma_export_tokens first to populate.`,
      );
      continue;
    }

    const modeMap = collectionModeMap.get(collectionId);
    if (!modeMap) {
      warnings.push(
        `Cannot update ${entry.path} — collection ${collectionId} not found in current Figma state.`,
      );
      continue;
    }

    // Map our token type → Figma resolvedType. Prefer the actual
    // Figma-native type recorded at export time
    // (extensions.figmaResolvedType) — critical so FLOAT variables whose
    // token type was name-inferred as "duration" keep writing as FLOAT,
    // while true TIMING/EASING variables are recognized. Fall back to
    // inferring from the DTCG type when the extension is absent.
    const recordedType =
      figmaToken.extensions?.["figma-console-mcp"]?.figmaResolvedType;
    const figmaNativeType: string =
      typeof recordedType === "string"
        ? recordedType
        : inferFigmaResolvedType(figmaToken.type);

    if (figmaNativeType === "TIMING" || figmaNativeType === "EASING") {
      // The Figma Plugin API cannot create or setValueForMode on
      // TIMING/EASING variables — only BOOLEAN/COLOR/FLOAT/STRING are
      // writable. Sending these would be rejected (or worse); skip loudly.
      warnings.push(
        `Skipped ${entry.path} — Figma Plugin API cannot write ${
          figmaNativeType === "TIMING" ? "Timing" : "Easing"
        } variables (only BOOLEAN/COLOR/FLOAT/STRING are writable). Update this variable in the Figma UI instead.`,
      );
      continue;
    }
    const resolvedType = figmaNativeType as VariableUpdate["resolvedType"];

    // Value updates apply unless the diff explicitly flagged this entry as
    // metadata-only (changes.values === false) — re-pushing unchanged values
    // would be wasteful and could trip alias-resolution warnings.
    const wantValues = !entry.changes || entry.changes.values;

    const valuesByMode: Record<string, unknown> = {};
    const valueEntries = wantValues
      ? Object.entries(codeToken.values)
      : [];
    for (const [modeName, value] of valueEntries) {
      // Only the modes whose value differs from Figma's are written
      // (decision 11): rewriting an unchanged mode would round a colour
      // through its hex again, or re-resolve an alias, and would write back
      // a Figma edit the three-way compare kept. A rename compares the code
      // token at its new path with the variable at its old one.
      if (tokenValueEqual(value, modeValue(figmaToken.values, modeName))) continue;
      const composedSkip = composedSkips.find(
        (s) => s.path === entry.path && s.modeName === modeName,
      );
      if (composedSkip) {
        warnings.push(composedSkip.message);
        continue;
      }
      const modeId = modeMap.get(modeName);
      if (!modeId) {
        warnings.push(
          `Cannot update ${entry.path} (mode "${modeName}") — modeId not found in Figma collection.`,
        );
        continue;
      }
      const conversion = tokenValueToFigma(value as any, resolvedType);
      if (conversion.kind === "skip-alias") {
        // Alias-target update: resolve the reference to a Figma variable ID
        // and write it as a native variable alias. Creates run before
        // updates, so references to just-created variables resolve too.
        const resolved = resolveAliasId?.(conversion.reference);
        if (resolved && "id" in resolved) {
          valuesByMode[modeId] = { type: "VARIABLE_ALIAS", id: resolved.id };
          continue;
        }
        warnings.push(
          `Skipped ${entry.path} (mode "${modeName}") — alias reference "${conversion.reference}" could not be resolved to an existing or newly-created Figma variable. Fix the reference, or edit the alias target's value instead.`,
        );
        continue;
      }
      if (conversion.kind === "skip-invalid") {
        warnings.push(
          `Skipped ${entry.path} (mode "${modeName}") — ${conversion.reason}.`,
        );
        continue;
      }
      if (conversion.kind === "skip-empty") continue;
      valuesByMode[modeId] = conversion.value;
    }

    // Metadata ops (scopes / codeSyntax) — flagged by the diff phase.
    let scopes: string[] | undefined;
    if (entry.changes?.scopes) {
      const codeScopes =
        codeToken.extensions?.["figma-console-mcp"]?.scopes;
      if (Array.isArray(codeScopes) && codeScopes.length > 0) {
        scopes = codeScopes;
      } else {
        // Explicit empty/["ALL_SCOPES"] normalizes to the Figma default.
        scopes = ["ALL_SCOPES"];
      }
    }

    let codeSyntaxOps: VariableUpdate["codeSyntax"];
    if (entry.changes?.codeSyntax) {
      const codeCS: Record<string, string> =
        codeToken.extensions?.["figma-console-mcp"]?.codeSyntax ?? {};
      const figmaCS: Record<string, string> =
        figmaToken.extensions?.["figma-console-mcp"]?.codeSyntax ?? {};
      const toSet: Record<string, string> = {};
      for (const [platform, value] of Object.entries(codeCS)) {
        if (typeof value === "string" && figmaCS[platform] !== value) {
          toSet[platform] = value;
        }
      }
      const toRemove = Object.keys(figmaCS).filter((p) => !(p in codeCS));
      if (Object.keys(toSet).length > 0 || toRemove.length > 0) {
        codeSyntaxOps = {
          ...(Object.keys(toSet).length > 0 ? { set: toSet } : {}),
          ...(toRemove.length > 0 ? { remove: toRemove } : {}),
        };
      }
    }

    if (
      Object.keys(valuesByMode).length === 0 &&
      scopes === undefined &&
      codeSyntaxOps === undefined &&
      entry.newName === undefined
    ) {
      continue;
    }

    updates.push({
      variableId,
      variableName: figmaToken.path.join("/"),
      resolvedType,
      valuesByMode,
      ...(entry.newName !== undefined ? { newName: entry.newName } : {}),
      ...(scopes !== undefined ? { scopes } : {}),
      ...(codeSyntaxOps !== undefined ? { codeSyntax: codeSyntaxOps } : {}),
    });
  }

  return updates;
}

/**
 * Map our internal TokenType to Figma's variable resolvedType.
 *
 * duration/cubicBezier map to the Config-2026 TIMING/EASING variable types
 * — but note the Figma Plugin API CANNOT create or setValueForMode on
 * TIMING/EASING variables (only BOOLEAN/COLOR/FLOAT/STRING are writable),
 * so callers must skip those with a warning instead of pushing them.
 * buildUpdatePayloads prefers the extension-recorded figmaResolvedType over
 * this inference, so FLOAT variables whose token type was name-inferred as
 * "duration" still write correctly as FLOAT.
 */
function inferFigmaResolvedType(
  type: string,
): VariableUpdate["resolvedType"] | "TIMING" | "EASING" {
  if (type === "color") return "COLOR";
  if (type === "boolean") return "BOOLEAN";
  if (type === "string" || type === "fontFamily") return "STRING";
  if (type === "duration") return "TIMING";
  if (type === "cubicBezier") return "EASING";
  return "FLOAT"; // dimension, number, fontWeight, etc.
}

/**
 * Push variable updates to Figma via executeCodeViaUI. The plugin runs the
 * inline script in its sandbox, calling figma.variables.setValueForMode for
 * each (variableId, modeId, value) tuple.
 */
async function applyUpdates(
  connector: any,
  updates: VariableUpdate[],
): Promise<
  Pick<ApplyResult, "applied" | "failed" | "errors" | "timedOut"> & {
    succeededIds: string[];
  }
> {
  // Serialize the update list into the script payload. JSON.stringify
  // handles escape correctly even with nested objects (RGBA color values).
  const payload = JSON.stringify(updates);

  const script = `
    const updates = ${payload};
    const results = [];
    for (const u of updates) {
      try {
        const variable = await figma.variables.getVariableByIdAsync(u.variableId);
        if (!variable) {
          results.push({ id: u.variableId, success: false, error: "Variable not found in current file" });
          continue;
        }
        // Rename FIRST — a rename entry may carry no value writes at all.
        if (u.newName) {
          variable.name = u.newName;
        }
        let appliedModes = 0;
        for (const modeId in u.valuesByMode) {
          variable.setValueForMode(modeId, u.valuesByMode[modeId]);
          appliedModes++;
        }
        // Metadata writes — scopes replace wholesale; codeSyntax applies
        // per-platform sets then removals (removeVariableCodeSyntax is the
        // Plugin API's deletion primitive).
        if (u.scopes) {
          variable.scopes = u.scopes;
        }
        if (u.codeSyntax) {
          if (u.codeSyntax.set) {
            for (const platform in u.codeSyntax.set) {
              variable.setVariableCodeSyntax(platform, u.codeSyntax.set[platform]);
            }
          }
          if (u.codeSyntax.remove) {
            for (const platform of u.codeSyntax.remove) {
              variable.removeVariableCodeSyntax(platform);
            }
          }
        }
        results.push({ id: u.variableId, name: variable.name, success: true, appliedModes });
      } catch (err) {
        results.push({ id: u.variableId, success: false, error: String(err && err.message || err) });
      }
    }
    return {
      applied: results.filter(r => r.success).length,
      failed: results.filter(r => !r.success).length,
      results,
    };
  `;

  const execResult = await connector.executeCodeViaUI(script, 30000);

  if (!execResult?.success) {
    return {
      applied: 0,
      failed: updates.length,
      errors: [
        {
          variableId: "<batch>",
          error:
            execResult?.error ??
            "Plugin executeCodeViaUI returned an error or timed out.",
        },
      ],
      timedOut: PLUGIN_TIMED_OUT.test(execResult?.error ?? ""),
      succeededIds: [],
    };
  }

  const inner = execResult.result ?? execResult;
  const errors = (inner.results ?? [])
    .filter((r: any) => !r.success)
    .map((r: any) => ({ variableId: r.id, error: r.error }));

  return {
    applied: inner.applied ?? 0,
    failed: inner.failed ?? 0,
    errors,
    timedOut: false,
    succeededIds: (inner.results ?? [])
      .filter((r: any) => r.success)
      .map((r: any) => r.id),
  };
}

// ============================================================================
// CREATE PHASE — create missing collections + variables via the plugin
// ============================================================================

/**
 * One value to set on a variable at creation time. New-collection variables
 * carry `modeName` (the script resolves the modeId from the collection it
 * just created); existing-collection variables carry `modeId` (resolved
 * server-side from the live snapshot). Alias values come in two flavors:
 * `alias` (target already exists in Figma) and `alias-pending` (target is
 * created in this same batch; the script resolves `targetKey` against its
 * created-ID map in the second pass).
 */
type CreateValueEntry = {
  modeName?: string;
  modeId?: string;
} & (
  | { kind: "literal"; value: unknown }
  | { kind: "alias"; targetId: string }
  | { kind: "alias-pending"; targetKey: string }
);

interface CreateVariableDef {
  /** Diff key ("SetName::dot.path") — primary key for created-ID mapping. */
  key: string;
  /** Figma variable name (slash-joined token path). */
  name: string;
  resolvedType: VariableUpdate["resolvedType"];
  description?: string;
  values: CreateValueEntry[];
  /** Non-default scopes to apply at creation (from token $extensions). */
  scopes?: string[];
  /** Per-platform code syntax to apply at creation (from token $extensions). */
  codeSyntax?: Record<string, string>;
}

/**
 * The create-phase plan: which collections to create (with the token file's
 * full mode list) and which variables to create where. Built entirely
 * server-side so the plugin script stays a dumb executor.
 */
export interface CreatePlan {
  newCollections: Array<{
    setName: string;
    modes: string[];
    variables: CreateVariableDef[];
  }>;
  existingCollections: Array<{
    collectionId: string;
    variables: CreateVariableDef[];
  }>;
}

const WRITABLE_RESOLVED_TYPES = new Set(["COLOR", "FLOAT", "STRING", "BOOLEAN"]);

/**
 * Translate the diff's toCreate entries into a CreatePlan.
 *
 *   - Sets with no matching Figma collection (matched by the round-trip
 *     figmaCollectionId first, then by name) become newCollections carrying
 *     the set's FULL mode list. The import keeps a set's figmaCollectionId
 *     only from a file exported from this Figma file, and refuses one that
 *     names a different collection than the set's name does
 *     (assertCollectionIdsMatchNames).
 *   - Variables missing from an existing collection go to that collection,
 *     with values pre-resolved to modeIds; values for modes the collection
 *     doesn't have are skipped with a warning.
 *   - resolvedType honors $extensions.figmaResolvedType when recorded, else
 *     falls back to inferFigmaResolvedType. TIMING/EASING variables are
 *     skipped with a warning — the Figma Plugin API cannot create them.
 *   - Literal values convert via tokenValueToFigma (both DTCG dialects);
 *     alias values resolve via the alias-ID resolver (existing target →
 *     "alias", within-batch target → "alias-pending", unresolvable → skip
 *     with warning).
 *
 * Exported for test coverage.
 */
export function buildCreatePlan(
  toCreate: Array<{ path: string }>,
  codeDoc: TokenDocument,
  figmaPayload: { collections: any[]; variables: any[] },
  resolveAliasId: (reference: string) => AliasIdResolution,
  warnings: string[],
): CreatePlan {
  // Code-side lookup: "SetName::dot.path" → { set, token }.
  const codeByKey = new Map<string, { set: any; token: any }>();
  for (const set of codeDoc.sets) {
    for (const token of set.tokens) {
      codeByKey.set(`${set.name}::${token.path.join(".")}`, { set, token });
    }
  }

  // Figma collection lookup by ID and by name.
  const collectionById = new Map<string, any>();
  const collectionByName = new Map<string, any>();
  for (const c of figmaPayload.collections) {
    collectionById.set(c.id, c);
    collectionByName.set(c.name, c);
  }

  const newBySet = new Map<
    string,
    { setName: string; modes: string[]; variables: CreateVariableDef[] }
  >();
  const existingById = new Map<
    string,
    { collectionId: string; variables: CreateVariableDef[] }
  >();

  for (const entry of toCreate) {
    const match = codeByKey.get(entry.path);
    if (!match) continue; // Defensive — toCreate keys come from codeDoc.
    const { set, token } = match;

    // Which Figma collection does this set map to? Round-trip collection ID
    // wins; name match second; otherwise the set needs a new collection.
    const existingCollection =
      (set.meta?.figmaCollectionId
        ? collectionById.get(set.meta.figmaCollectionId)
        : undefined) ?? collectionByName.get(set.name);

    // Resolve the Figma-native type, honoring the recorded resolvedType.
    const recorded =
      token.extensions?.["figma-console-mcp"]?.figmaResolvedType;
    const figmaNativeType: string =
      typeof recorded === "string" &&
      ["COLOR", "FLOAT", "STRING", "BOOLEAN", "TIMING", "EASING"].includes(
        recorded,
      )
        ? recorded
        : inferFigmaResolvedType(token.type);
    if (!WRITABLE_RESOLVED_TYPES.has(figmaNativeType)) {
      warnings.push(
        `Skipped create for ${entry.path} — Figma Plugin API cannot create ${
          figmaNativeType === "TIMING" ? "Timing" : "Easing"
        } variables (only BOOLEAN/COLOR/FLOAT/STRING are creatable). Create this variable in the Figma UI instead.`,
      );
      continue;
    }
    const resolvedType = figmaNativeType as VariableUpdate["resolvedType"];

    // Mode-name → modeId map for existing collections.
    const modeIdByName = new Map<string, string>();
    if (existingCollection) {
      for (const m of existingCollection.modes ?? []) {
        modeIdByName.set(m.name, m.modeId);
      }
    }

    const values: CreateValueEntry[] = [];
    for (const [modeName, value] of Object.entries(
      token.values as Record<string, any>,
    )) {
      let modeKeying: { modeName?: string; modeId?: string };
      if (existingCollection) {
        const modeId = modeIdByName.get(modeName);
        if (!modeId) {
          warnings.push(
            `Cannot set ${entry.path} (mode "${modeName}") — mode not found in existing Figma collection "${set.name}". Add the mode in Figma first (figma_add_mode).`,
          );
          continue;
        }
        modeKeying = { modeId };
      } else {
        modeKeying = { modeName };
      }

      if (value?.reference) {
        const resolved = resolveAliasId(value.reference);
        if (!resolved) {
          warnings.push(
            `Skipped ${entry.path} (mode "${modeName}") — alias reference "${value.reference}" could not be resolved to an existing or newly-created Figma variable.`,
          );
          continue;
        }
        if ("id" in resolved) {
          values.push({ ...modeKeying, kind: "alias", targetId: resolved.id });
        } else {
          values.push({
            ...modeKeying,
            kind: "alias-pending",
            targetKey: resolved.pending,
          });
        }
        continue;
      }

      const conversion = tokenValueToFigma(value, resolvedType);
      if (conversion.kind === "skip-invalid") {
        warnings.push(
          `Skipped ${entry.path} (mode "${modeName}") — ${conversion.reason}.`,
        );
        continue;
      }
      if (conversion.kind !== "value") continue; // skip-empty / skip-alias (handled above)
      values.push({ ...modeKeying, kind: "literal", value: conversion.value });
    }

    // Stashed variable metadata rides along to creation. Scopes: only
    // meaningful (non-default) arrays; codeSyntax: only non-empty maps.
    const ext = token.extensions?.["figma-console-mcp"] ?? {};
    const createScopes =
      Array.isArray(ext.scopes) &&
      ext.scopes.length > 0 &&
      !(ext.scopes.length === 1 && ext.scopes[0] === "ALL_SCOPES")
        ? ext.scopes.filter((s: unknown): s is string => typeof s === "string")
        : undefined;
    const createCodeSyntax =
      ext.codeSyntax &&
      typeof ext.codeSyntax === "object" &&
      !Array.isArray(ext.codeSyntax) &&
      Object.keys(ext.codeSyntax).length > 0
        ? (ext.codeSyntax as Record<string, string>)
        : undefined;

    const def: CreateVariableDef = {
      key: entry.path,
      name: token.path.join("/"),
      resolvedType,
      ...(token.description ? { description: token.description } : {}),
      values,
      ...(createScopes && createScopes.length > 0
        ? { scopes: createScopes }
        : {}),
      ...(createCodeSyntax ? { codeSyntax: createCodeSyntax } : {}),
    };

    if (existingCollection) {
      let bucket = existingById.get(existingCollection.id);
      if (!bucket) {
        bucket = { collectionId: existingCollection.id, variables: [] };
        existingById.set(existingCollection.id, bucket);
      }
      bucket.variables.push(def);
    } else {
      let bucket = newBySet.get(set.name);
      if (!bucket) {
        bucket = {
          setName: set.name,
          modes: set.modes?.length ? [...set.modes] : ["Default"],
          variables: [],
        };
        newBySet.set(set.name, bucket);
      }
      bucket.variables.push(def);
    }
  }

  return {
    newCollections: [...newBySet.values()],
    existingCollections: [...existingById.values()],
  };
}

/**
 * Execute a CreatePlan via the plugin bridge in ONE batched script (same
 * executeCodeViaUI transport the update phase and figma_setup_design_tokens
 * use — see write-tools.ts for the precedent):
 *
 *   Pass 0 — create missing collections; rename the auto-created default
 *            mode to the set's first mode, addMode() for the rest.
 *   Pass 1 — create every variable and set its LITERAL values.
 *   Pass 2 — set alias values, after all variables exist, so aliases among
 *            just-created variables resolve via the in-script created-ID map.
 *
 * Per-item failures are collected and surfaced without failing the batch.
 */
async function applyCreates(
  connector: any,
  plan: CreatePlan,
): Promise<{
  created: number;
  createdCollections: number;
  failed: number;
  errors: Array<{ variableId: string; error: string }>;
  /** A failed scope, code syntax or value on a variable that was created; not counted as failures. */
  valueErrors: Array<{ variableId: string; error: string }>;
  createdIdByKey: Map<string, string>;
  newCollections: Array<{ name: string; id: string }>;
  timedOut: boolean;
}> {
  const payload = JSON.stringify(plan);
  const totalVars =
    plan.newCollections.reduce((n, c) => n + c.variables.length, 0) +
    plan.existingCollections.reduce((n, c) => n + c.variables.length, 0);
  const timeout = Math.min(
    60000,
    Math.max(15000, totalVars * 200 + plan.newCollections.length * 500),
  );

  const script = `
    const plan = ${payload};
    const results = [];
    const aliasFailures = [];
    const createdIds = {};
    const createdCollections = [];
    const pendingAliases = [];

    function createVariableWithValues(def, collection, modeMap) {
      try {
        const variable = figma.variables.createVariable(def.name, collection, def.resolvedType);
        if (def.description) variable.description = def.description;
        createdIds[def.key] = variable.id;
        let appliedModes = 0;
        const valueErrors = [];
        // Variable metadata (scopes / per-platform code syntax) — failures
        // are per-item value errors, never batch failures.
        if (def.scopes) {
          try { variable.scopes = def.scopes; }
          catch (err) { valueErrors.push('scopes: ' + String(err && err.message || err)); }
        }
        if (def.codeSyntax) {
          for (const platform in def.codeSyntax) {
            try { variable.setVariableCodeSyntax(platform, def.codeSyntax[platform]); }
            catch (err) { valueErrors.push('codeSyntax ' + platform + ': ' + String(err && err.message || err)); }
          }
        }
        for (const val of def.values) {
          const modeId = val.modeId || (modeMap ? modeMap[val.modeName] : null);
          if (!modeId) { valueErrors.push('unknown mode: ' + (val.modeName || val.modeId)); continue; }
          if (val.kind === 'literal') {
            try { variable.setValueForMode(modeId, val.value); appliedModes++; }
            catch (err) { valueErrors.push('mode ' + modeId + ': ' + String(err && err.message || err)); }
          } else {
            // Alias values apply in pass 2, after ALL variables exist.
            pendingAliases.push({ variable: variable, key: def.key, modeId: modeId, targetId: val.targetId || null, targetKey: val.targetKey || null });
          }
        }
        results.push({ key: def.key, name: def.name, id: variable.id, success: true, appliedModes: appliedModes, valueErrors: valueErrors });
      } catch (err) {
        results.push({ key: def.key, name: def.name, success: false, error: String(err && err.message || err) });
      }
    }

    // Pass 0 + 1a — new collections (full mode list), then their variables.
    for (const nc of plan.newCollections) {
      let collection;
      const modeMap = {};
      try {
        collection = figma.variables.createVariableCollection(nc.setName);
        const defaultModeId = collection.modes[0].modeId;
        collection.renameMode(defaultModeId, nc.modes[0]);
        modeMap[nc.modes[0]] = defaultModeId;
        for (let i = 1; i < nc.modes.length; i++) {
          modeMap[nc.modes[i]] = collection.addMode(nc.modes[i]);
        }
        createdCollections.push({ name: nc.setName, id: collection.id });
      } catch (err) {
        // Roll back the orphaned collection if creation succeeded but mode
        // setup (renameMode/addMode) threw — otherwise a half-configured
        // empty collection is left behind in the file.
        let rolledBack = false;
        if (collection) {
          try { collection.remove(); rolledBack = true; } catch (removeErr) {}
        }
        const suffix = rolledBack ? ' (partially-created collection rolled back)' : '';
        for (const def of nc.variables) {
          results.push({ key: def.key, name: def.name, success: false, error: 'collection "' + nc.setName + '" creation failed' + suffix + ': ' + String(err && err.message || err) });
        }
        continue;
      }
      for (const def of nc.variables) createVariableWithValues(def, collection, modeMap);
    }

    // Pass 1b — variables missing from EXISTING collections.
    for (const group of plan.existingCollections) {
      const collection = await figma.variables.getVariableCollectionByIdAsync(group.collectionId);
      if (!collection) {
        for (const def of group.variables) {
          results.push({ key: def.key, name: def.name, success: false, error: 'collection not found: ' + group.collectionId });
        }
        continue;
      }
      for (const def of group.variables) createVariableWithValues(def, collection, null);
    }

    // Pass 2 — alias values. Targets are either pre-resolved IDs or keys of
    // variables created above (createdIds).
    for (const pa of pendingAliases) {
      try {
        const targetId = pa.targetId || (pa.targetKey ? createdIds[pa.targetKey] : null);
        if (!targetId) {
          aliasFailures.push({ key: pa.key, error: 'alias target was not created: ' + (pa.targetKey || 'unknown') });
          continue;
        }
        pa.variable.setValueForMode(pa.modeId, { type: 'VARIABLE_ALIAS', id: targetId });
      } catch (err) {
        aliasFailures.push({ key: pa.key, error: 'alias: ' + String(err && err.message || err) });
      }
    }

    return {
      createdCollections: createdCollections,
      created: results.filter(r => r.success).length,
      failed: results.filter(r => !r.success).length,
      results: results,
      aliasFailures: aliasFailures,
      createdIds: createdIds,
    };
  `;

  const execResult = await connector.executeCodeViaUI(script, timeout);

  if (!execResult?.success) {
    return {
      created: 0,
      createdCollections: 0,
      failed: totalVars,
      errors: [
        {
          variableId: "<create-batch>",
          error:
            execResult?.error ??
            "Plugin executeCodeViaUI returned an error or timed out.",
        },
      ],
      valueErrors: [],
      createdIdByKey: new Map(),
      newCollections: [],
      timedOut: PLUGIN_TIMED_OUT.test(execResult?.error ?? ""),
    };
  }

  const inner = execResult.result ?? execResult;
  const errors: Array<{ variableId: string; error: string }> = [];
  const valueErrors: Array<{ variableId: string; error: string }> = [];
  const results: any[] = inner.results ?? [];
  const aliasFailures: any[] = inner.aliasFailures ?? [];
  for (const r of results) {
    if (!r.success) {
      errors.push({ variableId: r.key, error: r.error });
    } else {
      // A failed scope, code syntax or value on a variable that was created.
      for (const e of r.valueErrors ?? []) {
        valueErrors.push({ variableId: r.key, error: e });
      }
    }
  }
  for (const f of aliasFailures) {
    errors.push({ variableId: f.key, error: f.error });
  }

  // Count each variable exactly ONCE: a variable that was created but whose
  // alias pass failed counts as failed, not as created+failed (the previous
  // arithmetic double-counted it across both buckets). Alias failures can
  // repeat per mode — dedupe by variable key.
  const aliasFailedKeys = new Set(aliasFailures.map((f) => f.key));
  const createFailed = results.filter((r) => !r.success).length;
  const createdOk = results.filter(
    (r) => r.success && !aliasFailedKeys.has(r.key),
  ).length;

  return {
    created: createdOk,
    createdCollections: (inner.createdCollections ?? []).length,
    newCollections: (inner.createdCollections ?? []).map((c: any) => ({
      name: c.name,
      id: c.id,
    })),
    timedOut: false,
    failed: createFailed + aliasFailedKeys.size,
    errors,
    valueErrors,
    // Alias-failed variables DO exist — keep their IDs resolvable for the
    // later update phase.
    createdIdByKey: new Map(Object.entries(inner.createdIds ?? {})),
  };
}

// ============================================================================
// DELETE PHASE — strategy "replace" only
// ============================================================================

/**
 * Delete Figma variables that are absent from the token file. STRICTLY
 * gated by the caller behind strategy "replace" — merge never reaches this.
 * Uses the connector's DELETE_VARIABLE bridge command (the same one behind
 * figma_delete_variable), one call per variable, with per-item error
 * isolation.
 */
async function applyDeletes(
  connector: any,
  toDelete: Array<{ path: string }>,
  figmaDoc: TokenDocument,
): Promise<{
  deleted: number;
  failed: number;
  errors: Array<{ variableId: string; error: string }>;
}> {
  // Diff key → live Figma variable ID.
  const figmaIdByKey = new Map<string, string>();
  for (const set of figmaDoc.sets) {
    for (const t of set.tokens) {
      const id = t.extensions?.["figma-console-mcp"]?.variableId;
      if (typeof id === "string") {
        figmaIdByKey.set(`${set.name}::${t.path.join(".")}`, id);
      }
    }
  }

  let deleted = 0;
  let failed = 0;
  const errors: Array<{ variableId: string; error: string }> = [];

  for (const entry of toDelete) {
    const variableId = figmaIdByKey.get(entry.path);
    if (!variableId) {
      failed++;
      errors.push({
        variableId: entry.path,
        error: "no Figma variable ID recorded for this token — cannot delete",
      });
      continue;
    }
    try {
      const result = await connector.deleteVariable(variableId);
      if (result && result.success === false) {
        throw new Error(result.error ?? "delete failed");
      }
      deleted++;
    } catch (err) {
      failed++;
      errors.push({
        variableId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { deleted, failed, errors };
}
