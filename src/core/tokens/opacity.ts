/**
 * The opacity rule (#85, #51 item 2): which FLOAT variables are opacities.
 * Export's token type and import's conversion both ask it.
 */

import { isComposedColor } from "../variable-resolution.js";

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
