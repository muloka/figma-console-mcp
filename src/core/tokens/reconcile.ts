/**
 * The import's three-way compare (#86): each paired token's value in each
 * mode, as the token file has it, as the file recorded it at its last export
 * (`lastSyncedValue`), and as Figma has it now.
 *
 *   - changed only in Figma (the file's value is the recorded one): Figma's is kept;
 *   - changed only in the file (Figma's value is the recorded one): written;
 *   - changed on both sides, and not the same way: a conflict, which
 *     `onConflict` settles;
 *   - no recorded value for the mode: the file wins, as before records were read.
 *
 * Renames are compared with the variable they pair with (decision 8), so a
 * rename never writes an old value over a Figma edit. The records reaching
 * here are trusted and cut to the modes each token supplies (records.ts and
 * mergeDocuments), so they're read mode by mode. The compare covers values
 * only: creates, deletes, scopes, code syntax and a rename's name change go
 * on as the diff plans them, except that `skip` takes a conflicting token
 * out of the plan whole (decision 6).
 */

import { stripRawColorFromValues } from "./dialect.js";
import { tokensByDiffKey, type pairCodeTokens } from "./pairing.js";
import { FIGMA_MCP_EXTENSION_KEY, type ConflictResolution, type TokenDocument, type TokenValue } from "./types.js";
import { modeValue, tokenValueEqual } from "./value-equality.js";

export interface TokenConflict { path: string; mode: string; file: unknown; lastExport: unknown; figma: unknown }

export interface Reconciliation {
  /** codeDoc with Figma's value in every mode Figma wins; feed it to the diff and every later step instead of the merged doc. */
  document: TokenDocument;
  figmaEdits: Array<{ path: string; mode: string }>;
  conflicts: TokenConflict[];
  /** Code diff keys taken out of the plan under onConflict "skip". */
  skippedTokens: string[];
  /** Code diff keys written with no last-export value for a mode they change. */
  withoutRecord: string[];
}

/**
 * Compares each paired code token with its Figma variable and its last
 * export, mode by mode, for the modes the code token has (a mode the file
 * leaves out is no opinion). Paths are code diff keys,
 * `${set.name}::${path.join(".")}`. Never mutates `codeDoc`.
 *
 * Figma wins a mode, and its value goes into the returned document, when
 * only Figma changed it, or on a conflict under `ask` (which writes nothing,
 * so a dry-run's plan shows what it would keep) and `figma-wins`. Under
 * `code-wins` the file's value stays; under `skip` the token is listed in
 * `skippedTokens` for the caller to take out of the plan.
 */
export function reconcileWithLastExport(
  figmaDoc: TokenDocument,
  codeDoc: TokenDocument,
  pairs: ReturnType<typeof pairCodeTokens>,
  onConflict: ConflictResolution,
): Reconciliation {
  const figmaTokens = tokensByDiffKey(figmaDoc);
  const codeTokens = tokensByDiffKey(codeDoc);
  const figmaEdits: Array<{ path: string; mode: string }> = [];
  const conflicts: TokenConflict[] = [];
  const skipped = new Set<string>();
  const withoutRecord = new Set<string>();
  // Code diff key → mode → Figma's value, for each mode Figma wins.
  const figmaWins = new Map<string, Map<string, TokenValue>>();
  const keepFigma = (path: string, mode: string, value: TokenValue) => {
    if (!figmaWins.has(path)) figmaWins.set(path, new Map());
    figmaWins.get(path)!.set(mode, withoutRawColor(value) as TokenValue);
  };

  for (const [path, codeToken] of codeTokens) {
    const pair = pairs.get(path);
    const figmaToken = pair ? figmaTokens.get(pair.figmaKey) : undefined;
    if (!figmaToken) continue;
    const record: unknown = codeToken.extensions?.[FIGMA_MCP_EXTENSION_KEY]?.lastSyncedValue;
    const base = record && typeof record === "object" && !Array.isArray(record) ? (record as Record<string, unknown>) : undefined;

    for (const mode of Object.keys(codeToken.values)) {
      const figma = modeValue(figmaToken.values, mode) as TokenValue | undefined;
      // Figma has no value there to keep: the file's value is written.
      if (figma === undefined) continue;
      const file = codeToken.values[mode];
      // Nothing to write; this is also "both made the same change".
      if (tokenValueEqual(file, figma)) continue;
      const lastExport = modeValue(base, mode);
      if (lastExport === undefined) {
        withoutRecord.add(path);
        continue;
      }
      if (tokenValueEqual(file, lastExport)) {
        // Changed only in Figma.
        figmaEdits.push({ path, mode });
        keepFigma(path, mode, figma);
        continue;
      }
      // Changed only in the file: written.
      if (tokenValueEqual(figma, lastExport)) continue;
      conflicts.push({
        path,
        mode,
        file: withoutRawColor(file),
        lastExport: withoutRawColor(lastExport),
        figma: withoutRawColor(figma),
      });
      if (onConflict === "skip") skipped.add(path);
      else if (onConflict === "ask" || onConflict === "figma-wins") keepFigma(path, mode, figma);
    }
  }

  const document: TokenDocument =
    figmaWins.size === 0
      ? codeDoc
      : {
          ...codeDoc,
          sets: codeDoc.sets.map((set) => ({
            ...set,
            tokens: set.tokens.map((token) => {
              const key = `${set.name}::${token.path.join(".")}`;
              const kept = figmaWins.get(key);
              // A duplicate key is diffed as its last token, so only that one changes.
              if (!kept || codeTokens.get(key) !== token) return token;
              return { ...token, values: { ...token.values, ...Object.fromEntries(kept) } };
            }),
          })),
        };

  return {
    document,
    figmaEdits,
    conflicts,
    skippedTokens: [...skipped],
    // A skipped token isn't written at all.
    withoutRecord: [...withoutRecord].filter((path) => !skipped.has(path)),
  };
}

/** A token value as a token file would hold it: without the converter's transient rawColor. */
function withoutRawColor(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return stripRawColorFromValues({ value: value as { rawColor?: unknown } }).value;
}
