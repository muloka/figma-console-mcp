/**
 * Which live Figma variable each code token stands for (#86, decision 8).
 * The diff (computeDiffPlan) and the three-way compare
 * (reconcileWithLastExport) both pair through here, so a rename is compared
 * with the same variable the diff renames.
 */

import { inferFigmaResolvedType } from "./resolved-type.js";
import { FIGMA_MCP_EXTENSION_KEY, type Token, type TokenDocument } from "./types.js";

/** Each token of `doc` under its diff key, `<set name>::<dot.path>`. A later duplicate key wins, in the first one's place. */
export function tokensByDiffKey(doc: TokenDocument): Map<string, Token> {
  const lookup = new Map<string, Token>();
  for (const set of doc.sets) {
    for (const t of set.tokens) lookup.set(`${set.name}::${t.path.join(".")}`, t);
  }
  return lookup;
}

/** Diff key → the name of the Figma set it sits in (not read off the key, whose set name may hold "::"). */
function setNamesByDiffKey(doc: TokenDocument): Map<string, string> {
  const names = new Map<string, string>();
  for (const set of doc.sets) {
    for (const t of set.tokens) names.set(`${set.name}::${t.path.join(".")}`, set.name);
  }
  return names;
}

/** Whether a code token of `tokenType` can stand for a Figma variable of `resolvedType` (none recorded: any). */
function typeFits(tokenType: string, resolvedType: string | undefined): boolean {
  if (resolvedType === undefined || resolvedType === "") return true;
  if (inferFigmaResolvedType(tokenType) === resolvedType) return true;
  // Export names a FLOAT variable whose name says duration or delay "duration".
  return tokenType === "duration" && resolvedType === "FLOAT";
}

type Candidate = { key: string; figmaKey: string; reason?: "collection" | "type"; resolvedType?: string };

/**
 * The one loop behind pairCodeTokens and rejectedRecordedIds: each code token
 * with no same-key Figma token that a recorded variableId names a live variable
 * for, with the reason it can't be paired when it can't.
 */
function recordedIdCandidates(figmaDoc: TokenDocument, codeDoc: TokenDocument): Candidate[] {
  const figmaTokens = tokensByDiffKey(figmaDoc);
  const figmaSets = setNamesByDiffKey(figmaDoc);
  const codeTokens = tokensByDiffKey(codeDoc);
  const codeSets = setNamesByDiffKey(codeDoc);
  // Live variableId → its diff key.
  const figmaKeyByVariableId = new Map<string, string>();
  for (const [key, token] of figmaTokens) {
    const id = token.extensions?.[FIGMA_MCP_EXTENSION_KEY]?.variableId;
    if (typeof id === "string") figmaKeyByVariableId.set(id, key);
  }

  const out: Candidate[] = [];
  // Figma keys a rename claimed: each variable is renamed by one code token at most.
  const claimed = new Set<string>();
  for (const [key, codeToken] of codeTokens) {
    if (figmaTokens.has(key)) continue;
    // When the matched variable's path is also in the code doc, the ID was
    // copied, not renamed.
    const id = codeToken.extensions?.[FIGMA_MCP_EXTENSION_KEY]?.variableId;
    const figmaKey = typeof id === "string" ? figmaKeyByVariableId.get(id) : undefined;
    if (figmaKey === undefined || codeTokens.has(figmaKey) || claimed.has(figmaKey)) continue;
    // A variable keeps its collection and its type: a recorded id pairs only
    // with a token of the same set name and a type that fits.
    if (figmaSets.get(figmaKey) !== codeSets.get(key)) {
      out.push({ key, figmaKey, reason: "collection" });
      continue;
    }
    const resolvedType = figmaTokens.get(figmaKey)?.extensions?.[FIGMA_MCP_EXTENSION_KEY]?.figmaResolvedType;
    if (!typeFits(codeToken.type, typeof resolvedType === "string" ? resolvedType : undefined)) {
      out.push({ key, figmaKey, reason: "type", resolvedType: resolvedType as string });
      continue;
    }
    claimed.add(figmaKey);
    out.push({ key, figmaKey });
  }
  return out;
}

/**
 * Code diff key → the Figma diff key it pairs with: the same set::path, else (a rename)
 * the live variable its recorded variableId names, when that variable's path isn't also
 * in the code doc, no other code token claimed it first, it sits in the collection the
 * token's set is named after, and its type fits the token's. Unpaired code tokens are creates.
 *
 * Recorded IDs reach here only from token files exported from the target, or
 * recording no file: the import drops the others first (dropUntrustedRecords).
 */
export function pairCodeTokens(
  figmaDoc: TokenDocument,
  codeDoc: TokenDocument,
): Map<string, { figmaKey: string; rename: boolean }> {
  const figmaTokens = tokensByDiffKey(figmaDoc);
  const recorded = new Map(recordedIdCandidates(figmaDoc, codeDoc).map((c) => [c.key, c]));
  const pairs = new Map<string, { figmaKey: string; rename: boolean }>();
  for (const key of tokensByDiffKey(codeDoc).keys()) {
    if (figmaTokens.has(key)) pairs.set(key, { figmaKey: key, rename: false });
    else {
      const c = recorded.get(key);
      if (c && c.reason === undefined) pairs.set(key, { figmaKey: c.figmaKey, rename: true });
    }
  }
  return pairs;
}

/**
 * The code tokens whose recorded variableId names a live variable that
 * pairCodeTokens refuses them: it's in another collection than the token's
 * set, or its type doesn't fit the token's (collection checked first). Each is
 * a create. Shares its loop with pairCodeTokens, so they can't disagree.
 */
export function rejectedRecordedIds(
  figmaDoc: TokenDocument,
  codeDoc: TokenDocument,
): Array<{ key: string; figmaKey: string; reason: "collection" | "type"; resolvedType?: string }> {
  const rejected: Array<{ key: string; figmaKey: string; reason: "collection" | "type"; resolvedType?: string }> = [];
  for (const c of recordedIdCandidates(figmaDoc, codeDoc)) {
    if (c.reason === "collection") rejected.push({ key: c.key, figmaKey: c.figmaKey, reason: "collection" });
    else if (c.reason === "type") {
      rejected.push({ key: c.key, figmaKey: c.figmaKey, reason: "type", resolvedType: c.resolvedType });
    }
  }
  return rejected;
}
