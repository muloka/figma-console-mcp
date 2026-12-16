/**
 * What a token file recorded at export, and when the import may trust it (#86).
 *
 * Export records, for each token, the Figma variable it came from
 * (`variableId`, `collectionId`) and its values at export (`lastSyncedValue`,
 * by mode name, with `lastSyncedAt`), and for each set its
 * `figmaCollectionId`. The file's `meta.figmaFileKey` records which Figma
 * file that was. IDs are only unique within one file, so they're trusted
 * only when that file is the one the import writes to: a branch and its
 * main file are different files.
 *
 * The import runs this on each input file before merging them, so every
 * later use of a recorded ID (rename pairing, the alias fallback, the create
 * plan's collection choice) sees only trusted ones.
 */

import type { FigmaMcpExtensions, Token, TokenDocument, TokenSet, TokenValue } from "./types.js";
import { FIGMA_MCP_EXTENSION_KEY } from "./types.js";

/** The token fields that name another file's variables, or hold its values. */
const RECORDED_TOKEN_FIELDS = ["variableId", "collectionId", "lastSyncedValue", "lastSyncedAt"] as const;

/** The form the converter writes for an alias whose target it couldn't find: a raw variable ID. */
const LIBRARY_ALIAS_PREFIX = "{__library:";

/**
 * Every document: each token's recorded values are cut to the modes it supplies.
 * A document recorded from another Figma file also loses every recorded ID, every
 * recorded value, and every {__library:…} alias value. Never mutates its input.
 */
export function dropUntrustedRecords(
  doc: TokenDocument,
  targetFileKey: string,
): { document: TokenDocument; recordedFileKey: string | null; trusted: boolean; droppedLibraryAliases: string[] } {
  const recorded: unknown = doc.meta?.figmaFileKey;
  const recordedFileKey = typeof recorded === "string" ? recorded : null;
  const trusted = recordedFileKey === null || recordedFileKey === targetFileKey;
  const droppedLibraryAliases: string[] = [];

  const sets = doc.sets.map((set): TokenSet => {
    const tokens: Token[] = [];
    for (const token of set.tokens) {
      let values = token.values;
      if (!trusted) {
        // A library alias in another file's export is a raw variable ID from
        // that file, which can't be checked here (decision 9).
        const kept: Array<[string, TokenValue]> = [];
        for (const [mode, value] of Object.entries(token.values)) {
          if (isLibraryAlias(value)) {
            droppedLibraryAliases.push(`${set.name}::${token.path.join(".")} (${mode})`);
          } else {
            kept.push([mode, value]);
          }
        }
        if (kept.length === 0) continue;
        if (kept.length < Object.keys(token.values).length) values = Object.fromEntries(kept);
      }
      const copy: Token = { ...token, values };
      const extensions = recordsFor(token, Object.keys(values), trusted);
      if (extensions) copy.extensions = extensions;
      else delete copy.extensions;
      tokens.push(copy);
    }
    return { ...set, tokens, ...(trusted ? {} : { meta: withoutCollectionId(set.meta) }) };
  });

  return { document: { ...doc, sets }, recordedFileKey, trusted, droppedLibraryAliases };
}

function isLibraryAlias(value: TokenValue | undefined): boolean {
  return typeof value?.reference === "string" && value.reference.startsWith(LIBRARY_ALIAS_PREFIX);
}

/**
 * A copy of a token's extensions with its records cut to the modes it
 * supplies, and with no records at all when untrusted. A vendor entry, or
 * extensions, left empty go.
 */
function recordsFor(token: Token, modes: string[], trusted: boolean): Token["extensions"] {
  const ext = token.extensions;
  if (!ext) return undefined;
  const rest: Record<string, unknown> = { ...ext };
  const mcp = ext[FIGMA_MCP_EXTENSION_KEY];
  if (mcp && typeof mcp === "object") {
    const next: FigmaMcpExtensions = { ...mcp };
    if (!trusted) for (const field of RECORDED_TOKEN_FIELDS) delete next[field];
    const record: unknown = next.lastSyncedValue;
    if (record !== undefined) {
      const cut =
        record && typeof record === "object" && !Array.isArray(record)
          ? Object.fromEntries(
              modes
                .filter((m) => Object.prototype.hasOwnProperty.call(record, m))
                .map((m) => [m, (record as Record<string, TokenValue>)[m]]),
            )
          : {};
      if (Object.keys(cut).length > 0) next.lastSyncedValue = cut;
      else delete next.lastSyncedValue;
    }
    if (Object.keys(next).length > 0) rest[FIGMA_MCP_EXTENSION_KEY] = next;
    else delete rest[FIGMA_MCP_EXTENSION_KEY];
  }
  return Object.keys(rest).length > 0 ? (rest as Token["extensions"]) : undefined;
}

function withoutCollectionId(meta: TokenSet["meta"]): TokenSet["meta"] {
  if (!meta || meta.figmaCollectionId === undefined) return meta;
  const { figmaCollectionId: _dropped, ...rest } = meta;
  return Object.keys(rest).length > 0 ? rest : undefined;
}
