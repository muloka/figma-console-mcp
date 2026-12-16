/**
 * A token that aliases a skipped token is skipped too (#51 item 5).
 *
 * The formatters that write references (CSS, Tailwind v4, SCSS, Style
 * Dictionary v3, Tokens Studio) skip a value whose reference is opaque
 * (`{__library:<id>}` or `{unknown}`): its target isn't in the file. A value
 * that aliases such a token, directly or along a chain, would reference a
 * declaration the output never writes. skipReferencesToSkipped gives those
 * values their chain's root opaque reference, so each formatter skips them as
 * it skips the root: with a comment naming the library variable (CSS,
 * Tailwind v4, SCSS), or left out with a warning (Style Dictionary, Tokens
 * Studio). Each formatter runs it first, with the rule for its mode layout.
 *
 * JSON, the TS module and Tailwind v3 resolve chains themselves
 * (resolveAliasChain), and DTCG writes references as they are, so none of
 * them runs it.
 */

import type { Token, TokenDocument, TokenValue } from "./types.js";
import {
  bareReference,
  buildTokenLookup,
  isOpaqueReference,
  pickPrimaryMode,
} from "./alias-resolver.js";

/**
 * Which value of the target a reference depends on, as the output writes it:
 *   - "same-mode": each mode is written on its own (a block or a file per
 *     mode), so the target's value in the same mode, or its only value, or,
 *     with neither, any of its values. CSS, Tailwind v4 and Tokens Studio;
 *     SCSS and Style Dictionary split by mode.
 *   - "primary-mode": as "same-mode", and also the target's value in its
 *     set's primary mode, which is what `$target` holds. SCSS, not split by
 *     mode.
 *   - "written-mode": only the target's value in the mode the output writes
 *     for it. Style Dictionary, not split by mode.
 */
export type SkipRule =
  | { kind: "same-mode" }
  | { kind: "primary-mode" }
  | { kind: "written-mode"; writtenMode: (setName: string, token: Token) => string | undefined };

/**
 * Decision 13. Each value whose reference is opaque, or leads to a skipped token in the mode the
 * output uses (decision 14), rewritten to its chain's root opaque reference, to a fixed point.
 * Returns `doc` itself when nothing is skipped. Never mutates.
 *
 * A reference buildTokenLookup can't find (missing, or ambiguous between
 * sets) isn't skipped: it's written as it is today.
 */
export function skipReferencesToSkipped(
  doc: TokenDocument,
  rule: SkipRule,
): { document: TokenDocument; skipped: number } {
  // Nothing opaque anywhere (most files): nothing to skip.
  const anyOpaque = doc.sets.some((set) =>
    set.tokens.some((token) => Object.values(token.values).some((v) => isOpaqueReference(v.reference))),
  );
  if (!anyOpaque) return { document: doc, skipped: 0 };

  const lookup = buildTokenLookup(doc);
  // Each token's set's primary mode, for "primary-mode".
  const primaryOf = new Map<Token, string>();
  if (rule.kind === "primary-mode") {
    for (const set of doc.sets) {
      if (set.modes.length === 0) continue;
      const primary = pickPrimaryMode(set.modes);
      for (const token of set.tokens) primaryOf.set(token, primary);
    }
  }

  // token → mode → the opaque reference at the root of the chain it's skipped for.
  const skippedBy = new Map<Token, Map<string, string>>();
  const cause = (token: Token, mode: string) => skippedBy.get(token)?.get(mode);
  const mark = (token: Token, mode: string, root: string) => {
    let modes = skippedBy.get(token);
    if (!modes) skippedBy.set(token, (modes = new Map()));
    modes.set(mode, root);
  };

  // The root opaque reference a reference (in a value of the given mode) is skipped for, if it is.
  const refSkipped = (reference: string | undefined, mode: string): string | undefined => {
    if (!reference) return undefined;
    if (isOpaqueReference(reference)) return reference;
    const entry = lookup.get(bareReference(reference));
    if (!entry) return undefined;
    const target = entry.token;
    if (rule.kind === "written-mode") {
      const written = rule.writtenMode(entry.setName, target);
      return written !== undefined ? cause(target, written) : undefined;
    }
    if (rule.kind === "primary-mode") {
      const primary = primaryOf.get(target);
      if (primary !== undefined && primary !== mode && target.values[primary] !== undefined) {
        const root = cause(target, primary);
        if (root) return root;
      }
    }
    if (target.values[mode] !== undefined) return cause(target, mode);
    const modes = Object.keys(target.values);
    if (modes.length === 1) return cause(target, modes[0]);
    // No value in this mode: the output can reach the target in any of its modes.
    for (const m of modes) {
      const root = cause(target, m);
      if (root) return root;
    }
    return undefined;
  };

  // Fixed point by worklist: check every value once, then, whenever a token
  // gains a skipped mode, re-check only the values that reference it. Pairs
  // are only ever added, so it ends, loops included.
  const dependents = new Map<Token, Array<[Token, string, TokenValue]>>();
  const queue: Token[] = [];
  for (const set of doc.sets) {
    for (const token of set.tokens) {
      for (const [mode, value] of Object.entries(token.values)) {
        const target =
          value.reference && !isOpaqueReference(value.reference)
            ? lookup.get(bareReference(value.reference))?.token
            : undefined;
        if (target) {
          let list = dependents.get(target);
          if (!list) dependents.set(target, (list = []));
          list.push([token, mode, value]);
        }
        const root = refSkipped(value.reference, mode);
        if (root) {
          mark(token, mode, root);
          queue.push(token);
        }
      }
    }
  }
  while (queue.length > 0) {
    const target = queue.pop()!;
    for (const [token, mode, value] of dependents.get(target) ?? []) {
      if (cause(token, mode)) continue;
      const root = refSkipped(value.reference, mode);
      if (root) {
        mark(token, mode, root);
        queue.push(token);
      }
    }
  }

  // The rewrite: a skipped value that isn't already opaque takes its root's reference.
  let skipped = 0;
  const sets = doc.sets.map((set) => {
    let setChanged = false;
    const tokens = set.tokens.map((token) => {
      const roots = skippedBy.get(token);
      if (!roots) return token;
      let changed = false;
      const values: Record<string, TokenValue> = {};
      for (const [mode, value] of Object.entries(token.values)) {
        const root = roots.get(mode);
        if (root && !isOpaqueReference(value.reference)) {
          values[mode] = { reference: root };
          skipped++;
          changed = true;
        } else {
          values[mode] = value;
        }
      }
      if (!changed) return token;
      setChanged = true;
      return { ...token, values };
    });
    return setChanged ? { ...set, tokens } : set;
  });
  return skipped > 0 ? { document: { ...doc, sets }, skipped } : { document: doc, skipped: 0 };
}
