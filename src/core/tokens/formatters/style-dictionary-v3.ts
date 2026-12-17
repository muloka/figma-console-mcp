/**
 * Style Dictionary v3 source-format JSON formatter.
 *
 * SD v3 uses bare `value` / `type` fields (no `$` prefix, that's the DTCG
 * convention SD v4 adopted). Output is structurally similar to DTCG but
 * without the dollar signs, and groups have no special meta — just
 * nested objects.
 *
 * Output shape:
 *
 *   {
 *     "color": {
 *       "primary": {
 *         "value": "#4085F2",
 *         "type": "color",
 *         "comment": "Primary brand color"
 *       },
 *       "brand": {
 *         "blue": { "value": "#0066FF", "type": "color" }
 *       }
 *     },
 *     "spacing": {
 *       "md": { "value": "16px", "type": "size" }
 *     }
 *   }
 *
 * SD v3 type names differ slightly from DTCG:
 *
 *   DTCG type    →  SD v3 type
 *   ----------------------------
 *   dimension    →  size (or spacing for spacing tokens)
 *   color        →  color
 *   fontFamily   →  string
 *   fontWeight   →  number
 *
 * Aliases use SD v3's `{path.to.token}` syntax (same as DTCG, which copied
 * it from SD).
 *
 * For back-compat with cbds-components / blocks / czi-edu / eddie-design-system
 * which still use SD v3's bare-key source format.
 */

import type { Token, TokenDocument, TokenSet, TokenValue } from "../types.js";
import {
  ambiguousAliasWarnings,
  buildTokenIndex,
  isOpaqueReference,
  pickPrimaryMode,
  referenceTargetPath,
} from "../alias-resolver.js";
import { skipReferencesToSkipped, type SkipRule } from "../skip-references.js";
import type { FormatOptions, FormatResult } from "./index.js";

export function formatStyleDictionaryV3(
  input: TokenDocument,
  opts: FormatOptions,
): FormatResult {
  const warnings: string[] = [];
  const files: FormatResult["files"] = [];

  const splitByMode = opts.target.splitByMode ?? false;
  const splitByCollection = opts.target.splitByCollection ?? false;

  const allModes = [...new Set(input.sets.flatMap((s) => s.modes))];

  // Split by mode, each file holds one mode. Otherwise an alias refers to the
  // one value the output writes for its target (sdWrittenMode), chosen from
  // every set's modes together, or from the set's own when split by collection.
  const setModes = new Map(input.sets.map((s) => [s.name, s.modes]));
  const rule: SkipRule = splitByMode
    ? { kind: "same-mode" }
    : {
        kind: "written-mode",
        writtenMode: (setName, token) =>
          sdWrittenMode(splitByCollection ? (setModes.get(setName) ?? []) : allModes, token),
      };
  const doc = skipReferencesToSkipped(input, rule).document;

  // Whole-document index so set-qualified alias references resolve to the
  // target token's own path (SD v3 trees are path-based, no set groups).
  const tokenIndex = buildTokenIndex(doc);
  warnings.push(...ambiguousAliasWarnings(doc));

  if (splitByMode && splitByCollection) {
    for (const set of doc.sets) {
      for (const mode of set.modes) {
        files.push({
          path: filenameFor(opts, set, mode),
          content: renderSdJson([set], [mode], tokenIndex, warnings),
        });
      }
    }
  } else if (splitByMode) {
    for (const mode of allModes) {
      const sets = doc.sets.filter((s) => s.modes.includes(mode));
      files.push({
        path: filenameFor(opts, undefined, mode),
        content: renderSdJson(sets, [mode], tokenIndex, warnings),
      });
    }
  } else if (splitByCollection) {
    for (const set of doc.sets) {
      files.push({
        path: filenameFor(opts, set),
        content: renderSdJson([set], set.modes, tokenIndex, warnings),
      });
    }
  } else {
    files.push({
      path: filenameFor(opts),
      content: renderSdJson(doc.sets, allModes, tokenIndex, warnings),
    });
  }

  return { files, warnings };
}

function filenameFor(
  opts: FormatOptions,
  set?: TokenSet,
  mode?: string,
): string {
  if (opts.target.filename) return opts.target.filename;
  const parts: string[] = [];
  if (set) parts.push(slugify(set.name));
  if (mode) parts.push(slugify(mode));
  if (parts.length === 0) parts.push("tokens");
  return `${parts.join(".")}.sd.json`;
}

function slugify(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Map DTCG type names to SD v3 conventions.
 */
function sdTypeFor(token: Token): string {
  const lower = token.path[0]?.toLowerCase() ?? "";
  if (token.type === "dimension") {
    if (lower.startsWith("spacing") || lower === "space") return "spacing";
    return "size";
  }
  if (token.type === "color") return "color";
  if (token.type === "fontFamily") return "string";
  if (token.type === "fontWeight") return "number";
  if (token.type === "duration") return "time";
  if (token.type === "number") return "number";
  if (token.type === "string") return "string";
  if (token.type === "boolean") return "boolean";
  // Composites / less-common types: pass through.
  return token.type;
}

function renderSdJson(
  sets: TokenSet[],
  modes: string[],
  tokenIndex: Map<string, Token>,
  warnings: string[],
): string {
  const tree: Record<string, unknown> = {};

  for (const set of sets) {
    for (const token of set.tokens) {
      // SD v3 has no native multi-mode encoding: one value per token.
      const valueMode = sdWrittenMode(modes, token);
      if (valueMode === undefined) continue;
      const tokenValue = token.values[valueMode];

      const sdValue = sdValueFor(tokenValue, token, tokenIndex, warnings);
      if (sdValue === undefined) continue;

      // Walk the path, creating nested groups.
      let cursor = tree;
      for (let i = 0; i < token.path.length - 1; i++) {
        const segment = token.path[i];
        if (!cursor[segment] || typeof cursor[segment] !== "object") {
          cursor[segment] = {};
        }
        cursor = cursor[segment] as Record<string, unknown>;
      }
      const leafKey = token.path[token.path.length - 1];
      const leaf: Record<string, unknown> = {
        value: sdValue,
        type: sdTypeFor(token),
      };
      if (token.description) leaf.comment = token.description;
      cursor[leafKey] = leaf;
    }
  }

  return JSON.stringify(sortKeys(tree), null, 2) + "\n";
}

/**
 * The mode whose value the file writes for a token, out of the modes it
 * covers: the primary of those modes when the token has a value there, else
 * its first value in their order. If splitByMode is being used (a single mode
 * in the file), that's the file's mode. Undefined when the token has no value
 * in any of them, and the file leaves it out. The skip rule reads the same
 * choice, so an alias is judged by the value its target is written with.
 */
function sdWrittenMode(modes: string[], token: Token): string | undefined {
  const usableModes = modes.filter((m) => token.values[m]);
  if (usableModes.length === 0) return undefined;
  const primaryMode = pickPrimaryMode(modes);
  return usableModes.includes(primaryMode) ? primaryMode : usableModes[0];
}

function sdValueFor(
  value: TokenValue,
  token: Token,
  tokenIndex: Map<string, Token>,
  warnings: string[],
): unknown {
  if (value.reference) {
    // Cross-library alias, or an alias that leads to one (skipReferencesToSkipped).
    if (isOpaqueReference(value.reference)) {
      warnings.push(
        `Skipped ${token.path.join(".")} in Style Dictionary v3 — cross-library alias unresolved.`,
      );
      return undefined;
    }
    // SD v3 uses the same `{path.to.token}` alias syntax as DTCG, but its
    // tree has no set groups — resolve set-qualified references to the
    // target token's own path.
    return `{${referenceTargetPath(value.reference, tokenIndex).join(".")}}`;
  }
  if (value.literal === undefined || value.literal === null) return undefined;

  if (typeof value.literal === "number" && token.type === "dimension") {
    return `${value.literal}px`;
  }
  return value.literal;
}

function sortKeys<T>(node: T): T {
  if (node === null || typeof node !== "object" || Array.isArray(node)) {
    return node;
  }
  const obj = node as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  const keys = Object.keys(obj).sort();
  for (const k of keys) sorted[k] = sortKeys(obj[k] as unknown);
  return sorted as T;
}
