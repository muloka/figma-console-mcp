/**
 * Which live Figma variable each code token stands for (#86, decision 8).
 * The diff (computeDiffPlan) and the three-way compare
 * (reconcileWithLastExport) both pair through here, so a rename is compared
 * with the same variable the diff renames.
 */

import { FIGMA_MCP_EXTENSION_KEY, type Token, type TokenDocument } from "./types.js";

/** Each token of `doc` under its diff key, `<set name>::<dot.path>`. A later duplicate key wins, in the first one's place. */
export function tokensByDiffKey(doc: TokenDocument): Map<string, Token> {
  const lookup = new Map<string, Token>();
  for (const set of doc.sets) {
    for (const t of set.tokens) lookup.set(`${set.name}::${t.path.join(".")}`, t);
  }
  return lookup;
}

/**
 * Code diff key → the Figma diff key it pairs with: the same set::path, else (a rename)
 * the live variable its recorded variableId names, when that variable's path isn't also
 * in the code doc and no other code token claimed it first. Unpaired code tokens are creates.
 *
 * Recorded IDs reach here only from token files exported from the target, or
 * recording no file: the import drops the others first (dropUntrustedRecords).
 */
export function pairCodeTokens(
  figmaDoc: TokenDocument,
  codeDoc: TokenDocument,
): Map<string, { figmaKey: string; rename: boolean }> {
  const figmaTokens = tokensByDiffKey(figmaDoc);
  const codeTokens = tokensByDiffKey(codeDoc);
  // Live variableId → its diff key.
  const figmaKeyByVariableId = new Map<string, string>();
  for (const [key, token] of figmaTokens) {
    const id = token.extensions?.[FIGMA_MCP_EXTENSION_KEY]?.variableId;
    if (typeof id === "string") figmaKeyByVariableId.set(id, key);
  }

  const pairs = new Map<string, { figmaKey: string; rename: boolean }>();
  // Figma keys a rename claimed: each variable is renamed by one code token at most.
  const claimed = new Set<string>();
  for (const [key, codeToken] of codeTokens) {
    if (figmaTokens.has(key)) {
      pairs.set(key, { figmaKey: key, rename: false });
      continue;
    }
    // When the matched variable's path is also in the code doc, the ID was
    // copied, not renamed.
    const id = codeToken.extensions?.[FIGMA_MCP_EXTENSION_KEY]?.variableId;
    const figmaKey = typeof id === "string" ? figmaKeyByVariableId.get(id) : undefined;
    if (figmaKey !== undefined && !codeTokens.has(figmaKey) && !claimed.has(figmaKey)) {
      claimed.add(figmaKey);
      pairs.set(key, { figmaKey, rename: true });
    }
  }
  return pairs;
}
