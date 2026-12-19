/**
 * The Figma variable type a token type maps to. Lives apart from apply.ts so
 * pairing.ts can use it (apply.ts imports pairing.ts).
 */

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
export function inferFigmaResolvedType(
  type: string,
): "COLOR" | "FLOAT" | "STRING" | "BOOLEAN" | "TIMING" | "EASING" {
  if (type === "color") return "COLOR";
  if (type === "boolean") return "BOOLEAN";
  if (type === "string" || type === "fontFamily") return "STRING";
  if (type === "duration") return "TIMING";
  if (type === "cubicBezier") return "EASING";
  return "FLOAT"; // dimension, number, fontWeight, etc.
}

/** Whether a code token of `tokenType` can stand for a Figma variable of `resolvedType` (none recorded: any). */
export function typeFits(tokenType: string, resolvedType: string | undefined): boolean {
  if (resolvedType === undefined || resolvedType === "") return true;
  if (inferFigmaResolvedType(tokenType) === resolvedType) return true;
  // Export names a FLOAT variable whose name says duration or delay "duration".
  return tokenType === "duration" && resolvedType === "FLOAT";
}
