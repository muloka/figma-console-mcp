/**
 * The opacity rule (#85, #51 item 2): which FLOAT variables are opacities.
 * Export's token type and import's conversion both ask it.
 */

import { isComposedColor } from "../variable-resolution.js";
import { createResolvedType, NUMBER_IN_LITERAL } from "./apply.js";
import { tokensByDiffKey, type pairCodeTokens } from "./pairing.js";
import { FIGMA_MCP_EXTENSION_KEY, type Token, type TokenDocument, type TokenValue } from "./types.js";
import { modeValue, tokenValueEqual } from "./value-equality.js";

/** The scopes that make a FLOAT an opacity when they're all it has (#85, #51 item 2). */
export const OPACITY_SCOPES: ReadonlySet<string> = new Set(["OPACITY", "COLOR_OPACITY"]);

export interface OpacityRuleInput {
  resolvedType: string;
  /** The variable's name, "/"-separated. */
  name: string;
  /** Its scopes as Figma or the token file has them. Anything but an array of strings is no opinion. */
  scopes?: unknown;
  /** A composed colour uses it as its opacity part (composedOpacityVariableIds). */
  composedOpacityPart?: boolean;
}

/** Scopes that name properties: an array of strings that isn't `[]` or exactly `["ALL_SCOPES"]`. */
export function specificScopes(scopes: unknown): string[] | undefined {
  if (!Array.isArray(scopes) || !scopes.every((s) => typeof s === "string")) return undefined;
  if (scopes.length === 0) return undefined;
  if (scopes.length === 1 && scopes[0] === "ALL_SCOPES") return undefined;
  return scopes as string[];
}

/** Whether the name says opacity ("opacity" or "alpha", any case). */
export function nameSaysOpacity(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.includes("opacity") || lower.includes("alpha");
}

/** Decisions 1 and 2: whether a variable is an opacity, for export's token type and import's conversion. */
export function isOpacityVariable(v: OpacityRuleInput): boolean {
  if (v.resolvedType !== "FLOAT") return false;
  if (v.composedOpacityPart) return true;
  const specific = specificScopes(v.scopes);
  if (specific) return specific.every((s) => OPACITY_SCOPES.has(s));
  return nameSaysOpacity(v.name);
}

/** Ids of the variables some COLOR variable's composed value names as its opacity alias, in any mode. */
export function composedOpacityVariableIds(
  variables: ReadonlyArray<{ resolvedType?: string; valuesByMode?: Record<string, unknown> }>,
): Set<string> {
  const ids = new Set<string>();
  for (const v of variables) {
    if (v.resolvedType !== "COLOR" || !v.valuesByMode) continue;
    for (const value of Object.values(v.valuesByMode)) {
      if (!isComposedColor(value)) continue;
      const op = value.opacity as { type?: unknown; id?: unknown } | null;
      if (op && typeof op === "object" && op.type === "VARIABLE_ALIAS" && typeof op.id === "string") {
        ids.add(op.id);
      }
    }
  }
  return ids;
}

// ============================================================================
// Import: an opacity written from 0 to 1 is a fraction (#85)
// ============================================================================

export interface OpacityConversion {
  /** The code token's diff key, `${set.name}::${path.join(".")}`. */
  path: string;
  mode: string;
  /** The literal as the file wrote it. */
  from: number | string;
  /** The percent written instead. */
  to: number;
}

/** A percent string, as the apply phase reads one (parseNumericLiteral): "40%" holds 40. */
const PERCENT_STRING = new RegExp(`^(${NUMBER_IN_LITERAL})\\s*%$`);

/**
 * Decision 6. The percent import writes for an opacity's literal, or null to leave it as written.
 * Only a JSON number from 0 to 1 scales, cleaned with toPrecision(15); a "N%" string gives N.
 * `scaled` is true when the value was read as a fraction (0 < n ≤ 1).
 */
export function opacityLiteralToPercent(literal: unknown): { percent: number; scaled: boolean } | null {
  if (typeof literal === "number") {
    // NaN fails both comparisons.
    if (!(literal >= 0 && literal <= 1)) return null;
    if (literal === 0) return { percent: 0, scaled: false };
    // toPrecision(15) drops the product's floating-point noise (0.07 × 100 is
    // 7.000000000000001) and keeps every real digit, down to 1e-9's 1e-7.
    return { percent: Number((literal * 100).toPrecision(15)), scaled: true };
  }
  if (typeof literal === "string") {
    const match = literal.trim().match(PERCENT_STRING);
    if (match) return { percent: Number(match[1]), scaled: false };
  }
  return null;
}

/**
 * Decision 5: scopes Figma takes, an array of distinct strings with ALL_SCOPES
 * only on its own. Figma refuses the others and keeps the variable's old
 * scopes, after the update script has already written its values.
 */
function scopesFigmaTakes(scopes: unknown): scopes is string[] {
  if (!Array.isArray(scopes) || !scopes.every((s) => typeof s === "string")) return false;
  if (new Set(scopes).size !== scopes.length) return false;
  return !scopes.includes("ALL_SCOPES") || scopes.length === 1;
}

/**
 * Decision 5: whether a code token is an opacity as its variable will be after
 * the import. `figmaToken` is the live variable it pairs with, by path or by
 * rename; a token with none is a create.
 */
function isOpacityAfterImport(
  token: Token,
  figmaToken: Token | undefined,
  composedOpacityIds: ReadonlySet<string>,
): boolean {
  const tokenScopes = token.extensions?.[FIGMA_MCP_EXTENSION_KEY]?.scopes;
  const live = figmaToken?.extensions?.[FIGMA_MCP_EXTENSION_KEY];
  const variableId = live?.variableId;
  return isOpacityVariable({
    // The converter records every live variable's type.
    resolvedType: figmaToken ? (live?.figmaResolvedType ?? "") : createResolvedType(token),
    // A rename's is its new name.
    name: token.path.join("/"),
    // A create without scopes Figma takes has none (ALL_SCOPES).
    scopes: scopesFigmaTakes(tokenScopes) ? tokenScopes : live?.scopes,
    composedOpacityPart: typeof variableId === "string" && composedOpacityIds.has(variableId),
  });
}

/**
 * Decisions 4–7. A copy of codeDoc with each opacity's changed fractions as percents, and a list
 * of the values it scaled. Returns codeDoc itself when nothing changes. Never mutates.
 */
export function convertOpacityTokens(
  codeDoc: TokenDocument,
  figmaDoc: TokenDocument,
  pairs: ReturnType<typeof pairCodeTokens>,
  composedOpacityIds: ReadonlySet<string>,
): { document: TokenDocument; converted: OpacityConversion[] } {
  const figmaTokens = tokensByDiffKey(figmaDoc);
  const codeTokens = tokensByDiffKey(codeDoc);
  const converted: OpacityConversion[] = [];
  let changed = false;

  const sets = codeDoc.sets.map((set) => {
    let setChanged = false;
    const tokens = set.tokens.map((token) => {
      const key = `${set.name}::${token.path.join(".")}`;
      // A duplicate key is diffed as its last token, so only that one converts.
      if (codeTokens.get(key) !== token) return token;
      const pair = pairs.get(key);
      if (!isOpacityAfterImport(token, pair ? figmaTokens.get(pair.figmaKey) : undefined, composedOpacityIds)) {
        return token;
      }
      const record: unknown = token.extensions?.[FIGMA_MCP_EXTENSION_KEY]?.lastSyncedValue;
      const base = record && typeof record === "object" && !Array.isArray(record) ? (record as Record<string, unknown>) : undefined;

      let values: Record<string, TokenValue> | undefined;
      for (const [mode, value] of Object.entries(token.values)) {
        // An alias is written as an alias; its target converts on its own.
        if (!value || value.reference !== undefined) continue;
        const result = opacityLiteralToPercent(value.literal);
        if (!result || result.percent === value.literal) continue;
        // Decision 7: a mode the file left as it recorded it at its last export stays as written.
        const lastExport = modeValue(base, mode);
        if (lastExport !== undefined && tokenValueEqual(value, lastExport)) continue;
        values ??= { ...token.values };
        values[mode] = { ...value, literal: result.percent };
        if (result.scaled) converted.push({ path: key, mode, from: value.literal as number, to: result.percent });
      }
      if (!values) return token;
      setChanged = true;
      return { ...token, values };
    });
    if (!setChanged) return set;
    changed = true;
    return { ...set, tokens };
  });

  return { document: changed ? { ...codeDoc, sets } : codeDoc, converted };
}
