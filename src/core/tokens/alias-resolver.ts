/**
 * Alias reference resolution and validation.
 *
 * DTCG alias references look like `{color.primary}` or `{tier-1.color.blue.500}`.
 * They can chain (an alias can reference another alias), but cycles are an
 * error.
 *
 * This module:
 *   - Resolves an alias to its eventual literal value (for formatters that
 *     can't natively express references — CSS, SCSS, Tailwind).
 *   - Validates that every alias points to an existing token.
 *   - Detects cycles.
 */

import type { Token, TokenDocument, TokenValue } from "./types.js";

/**
 * Slugify a set/collection name into the key used for the top-level set
 * group in DTCG output AND the set-qualifier prefix in alias references
 * (`{<set-slug>.<path.to.token>}`). Must stay in sync with the DTCG
 * formatter's group keys so emitted references resolve inside the file.
 */
export function slugifySetName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Build a lookup map for alias resolution. Every token is indexed under its
 * set-qualified key (`<set-slug>.<dot.path>` — the same shape the converter
 * emits in references), and additionally under its bare dot-path
 * (`color.primary`) when that bare path is unambiguous across sets.
 *
 * When two collections both contain the same bare path (e.g. two collections
 * each defining `color/primary`), the bare key is NOT indexed — resolving a
 * bare reference to "whichever set was indexed last" is exactly the
 * cross-collection misresolution bug this guards against. Callers that pass
 * a `warnings` array get one warning per ambiguous bare path. The same rule
 * applies one level up, per key: when two DIFFERENT collection names slugify
 * to the same set key (e.g. "Set 一" / "Set 二", or "Brand/Light" /
 * "Brand Light") and both define the same path, that `<slug>.<path>` key is
 * not indexed (it would resolve to whichever set was indexed last) and a
 * warning tells the user to rename. Paths that only one of those
 * collections defines still resolve under the shared slug.
 */
export function buildTokenIndex(
  doc: TokenDocument,
  warnings?: string[],
): Map<string, Token> {
  const index = new Map<string, Token>();
  for (const [key, entry] of buildTokenLookup(doc, warnings)) {
    index.set(key, entry.token);
  }
  return index;
}

/**
 * A token plus its owning set. The set name is what the import apply phase
 * needs to build `<set-name>::<dot.path>` diff keys from a resolved alias
 * target (variable creation and alias-target updates).
 */
export interface TokenLookupEntry {
  setName: string;
  token: Token;
}

/**
 * Set-aware variant of buildTokenIndex — identical key scheme and ambiguity
 * rules (set-qualified keys always; bare-path fallback only when unambiguous
 * across sets), but each entry carries the owning set's name alongside the
 * token. buildTokenIndex delegates to this so the two can never drift.
 *
 * `ambiguous`, when given, collects every key left out of the index because
 * two sets could answer it (bare or set-qualified), so a caller can refuse
 * to resolve it some other way. `bareAmbiguous` collects the subset that is
 * only a bare path several sets share, the only kind a set-qualified owner on
 * the Figma side may still answer: a key that is also a clash of same-slug set
 * names stays out, because Figma's one owner could be the wrong collection.
 */
export function buildTokenLookup(
  doc: TokenDocument,
  warnings?: string[],
  ambiguous?: Set<string>,
  bareAmbiguous?: Set<string>,
): Map<string, TokenLookupEntry> {
  const { index, ambiguities } = indexTokens(doc);
  const clashes = new Set(ambiguities.filter((a) => !a.bare).map((a) => a.key));
  for (const { key, message, bare } of ambiguities) {
    ambiguous?.add(key);
    if (bare && !clashes.has(key)) bareAmbiguous?.add(key);
    warnings?.push(message);
  }
  return index;
}

/**
 * One warning for each key that a token's alias reference in `doc` uses and
 * that two sets could answer (a bare path in several sets, or a
 * `<slug>.<path>` two same-slug sets both define). The import resolver leaves
 * those references unresolved, so this says why. The exception is a key
 * that's only a shared bare path and that a token in `figmaDoc` owns by its
 * set-qualified key: the import resolves it there, so it isn't warned
 * about. A shared path nothing
 * references gets no warning: per-brand and per-theme collections share
 * every path, and that alone is fine.
 */
export function ambiguousAliasWarnings(
  doc: TokenDocument,
  figmaDoc?: TokenDocument,
): string[] {
  const figmaLookup = figmaDoc ? buildTokenLookup(figmaDoc) : undefined;
  const referenced = new Set<string>();
  for (const set of doc.sets) {
    for (const token of set.tokens) {
      for (const value of Object.values(token.values)) {
        if (value.reference) referenced.add(bareReference(value.reference));
      }
    }
  }
  // One warning per key, even when a key is ambiguous both ways.
  const byKey = new Map<string, string[]>();
  const { ambiguities } = indexTokens(doc);
  const clashes = new Set(ambiguities.filter((a) => !a.bare).map((a) => a.key));
  for (const { key, message, bare } of ambiguities) {
    if (!referenced.has(key)) continue;
    // The import resolves a key that's only a shared bare path to a
    // set-qualified owner only Figma has.
    if (bare && !clashes.has(key) && figmaDoc && figmaLookup && figmaQualifiedOwner(figmaDoc, figmaLookup, key)) {
      continue;
    }
    byKey.set(key, [...(byKey.get(key) ?? []), message]);
  }
  return [...byKey.values()].map((messages) => messages.join(" "));
}

/**
 * One warning for each set slug a token's alias reference in `doc` starts
 * with and that two live collections' names in `figmaDoc` share. An alias
 * reference names a collection by its slug, so neither the diff nor the
 * resolver can tell those collections apart: Figma's alias to either reads
 * the same. A slug two of `doc`'s own sets share is left to
 * ambiguousAliasWarnings.
 */
export function sharedLiveSlugWarnings(doc: TokenDocument, figmaDoc: TokenDocument): string[] {
  const namesBySlug = (d: TokenDocument) => {
    const names = new Map<string, Set<string>>();
    for (const set of d.sets) {
      const slug = slugifySetName(set.name);
      names.set(slug, (names.get(slug) ?? new Set()).add(set.name));
    }
    return names;
  };
  const live = [...namesBySlug(figmaDoc)].filter(([, names]) => names.size > 1);
  if (live.length === 0) return [];
  const own = namesBySlug(doc);
  const example = new Map<string, string>();
  for (const set of doc.sets) {
    for (const token of set.tokens) {
      for (const value of Object.values(token.values)) {
        if (!value.reference) continue;
        const body = bareReference(value.reference);
        for (const [slug] of live) {
          if ((own.get(slug)?.size ?? 0) > 1 || example.has(slug)) continue;
          if (body.startsWith(`${slug}.`)) example.set(slug, value.reference);
        }
      }
    }
  }
  return [...example].map(([slug, reference]) => {
    const names = [...live.find(([s]) => s === slug)![1]].map((n) => `"${n}"`).join(", ");
    return `Collections ${names} in Figma all become "${slug}" in alias references, so a reference like ${reference} can't say which one it means: this import can't check an alias to either, or correct one that points at the wrong one. Rename one in Figma so their names slugify differently.`;
  });
}

/**
 * The token in `figmaDoc` that owns `key` by its set-qualified name, the one
 * place a key the code document leaves ambiguous as a shared bare path may
 * still resolve. None when the owner's collection shares its name with
 * another live collection that also has the token's path: `figmaLookup` kept
 * only one of them, and it could be the wrong one.
 */
export function figmaQualifiedOwner(
  figmaDoc: TokenDocument,
  figmaLookup: Map<string, TokenLookupEntry>,
  key: string,
): TokenLookupEntry | undefined {
  const owner = figmaLookup.get(key);
  if (!owner || !isQualifiedOwner(owner, key)) return undefined;
  const path = owner.token.path.join(".");
  const holders = figmaDoc.sets.filter(
    (set) => set.name === owner.setName && set.tokens.some((t) => t.path.join(".") === path),
  );
  return holders.length === 1 ? owner : undefined;
}

/**
 * True when `entry` owns `key` by its set-qualified name (`<slug>.<path>`),
 * not merely because its bare path is `key`.
 */
export function isQualifiedOwner(entry: TokenLookupEntry | undefined, key: string): boolean {
  return (
    entry !== undefined &&
    `${slugifySetName(entry.setName)}.${entry.token.path.join(".")}` === key
  );
}

/**
 * The lookup buildTokenLookup returns, and every key it leaves out because
 * two sets could answer it, each with the warning that explains it.
 */
function indexTokens(doc: TokenDocument): {
  index: Map<string, TokenLookupEntry>;
  ambiguities: Array<{ key: string; message: string; bare: boolean }>;
} {
  const index = new Map<string, TokenLookupEntry>();
  const ambiguities: Array<{ key: string; message: string; bare: boolean }> = [];
  // barePath → owning entries, used to detect cross-set ambiguity.
  const bareOwners = new Map<string, TokenLookupEntry[]>();

  // Two DIFFERENT collection names can slugify to the same set key ("Set 一"
  // and "Set 二" → "set"; "Brand/Light" and "Brand Light" → "brand-light").
  // Collisions are detected PER KEY: a `<slug>.<path>` is only ambiguous when
  // two different collections both define that path. Keeping whichever set
  // was indexed last would reintroduce the misresolution the bare-path guard
  // below exists to prevent, so a clashing key is dropped and warned about.
  // Keys under a shared slug that only one collection defines still resolve.
  const qualifiedOwners = new Map<string, TokenLookupEntry[]>();
  for (const set of doc.sets) {
    const setKey = slugifySetName(set.name);
    for (const token of set.tokens) {
      const bare = token.path.join(".");
      const entry = { setName: set.name, token };
      const key = `${setKey}.${bare}`;
      const qualified = qualifiedOwners.get(key) ?? [];
      qualified.push(entry);
      qualifiedOwners.set(key, qualified);
      const owners = bareOwners.get(bare) ?? [];
      owners.push(entry);
      bareOwners.set(bare, owners);
    }
  }

  const clashingKeys = new Set<string>();
  for (const [key, owners] of qualifiedOwners) {
    const names = [...new Set(owners.map((o) => o.setName))];
    if (names.length === 1) {
      // Last entry wins, as before, when the same set name repeats.
      index.set(key, owners[owners.length - 1]);
      continue;
    }
    clashingKeys.add(key);
    const slug = slugifySetName(names[0]);
    ambiguities.push({
      key,
      bare: false,
      message: `Collections ${names
        .map((n) => `"${n}"`)
        .join(", ")} all slugify to "${
        slug === "" ? "(empty)" : slug
      }" and each define "${owners[0].token.path.join(".")}" — the alias reference {${key}} is ambiguous and will not resolve. Rename one collection so its slug is unique.`,
    });
  }

  // Bare-path fallback: only when a path exists in exactly one set, and only
  // when it doesn't shadow a set-qualified key that's already indexed (or
  // one that was dropped as a clash).
  for (const [bare, owners] of bareOwners) {
    if (owners.length === 1) {
      if (!index.has(bare) && !clashingKeys.has(bare)) {
        index.set(bare, owners[0]);
      }
    } else if (!index.has(bare)) {
      // (A set-qualified key with this text already owns it and wins, as in
      // 0.6.10, so the bare path isn't ambiguous: `{color.red}` is
      // Color::red though Light and Dark share `color.red`.)
      // If the suggested set-qualified key is itself a clash, suggesting it
      // would be no better than the bare reference.
      const suggestedKey = `${slugifySetName(owners[0].setName)}.${bare}`;
      const suggestion = clashingKeys.has(suggestedKey)
        ? "Rename the collections so their names slugify differently."
        : `Use a set-qualified reference like {${suggestedKey}}.`;
      ambiguities.push({
        key: bare,
        bare: true,
        message: `Token path "${bare}" exists in multiple collections (${owners
          .map((o) => `"${o.setName}"`)
          .join(", ")}) — bare alias references to it are ambiguous and will not resolve. ${suggestion}`,
      });
    }
  }

  return { index, ambiguities };
}

/** A reference without its braces: "{color.bg}" → "color.bg". */
export function bareReference(reference: string): string {
  return reference.replace(/^\{|\}$/g, "");
}

/**
 * "{__library:<id>}" or "{unknown}": a reference no output can define. The
 * converter writes the first for an alias to a library variable this file
 * doesn't hold (figma-converter.ts), keeping the variable's ID.
 */
export function isOpaqueReference(reference: string | undefined): boolean {
  if (!reference) return false;
  const bare = bareReference(reference);
  return bare.startsWith("__library:") || bare === "unknown";
}

/**
 * The library variable ID an opaque reference names: `<id>` for
 * "{__library:<id>}", and "unknown" for "{unknown}" or an empty ID. Null when
 * the reference isn't opaque.
 */
export function opaqueLibraryId(reference: string | undefined): string | null {
  if (!reference || !isOpaqueReference(reference)) return null;
  return bareReference(reference).replace(/^__library:/, "") || "unknown";
}

/**
 * The mode a format writes as a set's main value (SCSS's `$token`, Style
 * Dictionary's one value per token): the first mode named Default, Light or
 * Value, in any case, else the first mode.
 */
export function pickPrimaryMode(modes: string[]): string {
  return modes.find((m) => /^(default|light|value)$/i.test(m)) ?? modes[0];
}

/**
 * Resolve a reference to the path segments of its TARGET token — for
 * formatters that name-ify aliases (CSS `var(--...)`, SCSS `$...`,
 * Tokens Studio / SD v3 `{...}` refs). Set-qualified references
 * (`{set-slug.path.to.token}`) resolve to the target token's own path
 * (WITHOUT the set qualifier), matching how those formatters name the
 * target's declaration. Falls back to the raw reference path when the
 * target isn't in the index (e.g. hand-written bare refs to tokens that
 * weren't exported).
 */
export function referenceTargetPath(
  reference: string,
  index: Map<string, Token>,
): string[] {
  const bare = bareReference(reference);
  const target = index.get(bare);
  if (target) return target.path;
  return bare.split(".");
}

/**
 * Resolve a single alias reference. Returns the eventual literal value, or
 * throws if the reference is unresolvable or cyclic.
 */
export function resolveReference(
  reference: string,
  mode: string,
  index: Map<string, Token>,
  seen: Set<string> = new Set(),
): TokenValue {
  // Strip the curly braces if present: "{color.primary}" → "color.primary"
  const path = bareReference(reference);

  if (seen.has(path)) {
    throw new Error(
      `[figma-console-mcp] Alias cycle detected: ${[...seen, path].join(" → ")}`,
    );
  }
  seen.add(path);

  const target = index.get(path);
  if (!target) {
    throw new Error(
      `[figma-console-mcp] Unresolvable alias reference: {${path}}`,
    );
  }

  // Find the value for the requested mode; fall back to the only mode if
  // there's just one (alias's target may be single-mode while the source
  // is multi-mode, or vice versa).
  const value =
    target.values[mode] ??
    (Object.keys(target.values).length === 1
      ? Object.values(target.values)[0]
      : undefined);

  if (!value) {
    throw new Error(
      `[figma-console-mcp] Alias {${path}} has no value for mode "${mode}"`,
    );
  }

  // Chain: if the target's value is itself an alias, recurse.
  if (value.reference) {
    return resolveReference(value.reference, mode, index, seen);
  }
  return value;
}

/**
 * Resolve an alias chain to its final literal value, walking through
 * intermediate alias hops. Returns the final TokenValue (with `literal` set
 * if resolution succeeded) or `null` if the chain ends at a cross-library
 * reference / unresolvable target / cycle.
 *
 * Used by formatters that can't natively express alias references in their
 * output (Tailwind v3, TypeScript modules, plain JSON) — those need literal
 * values at export time.
 *
 * Safer counterpart of `resolveReference` because it swallows errors
 * (unresolvable / cycle) into `null` rather than throwing; formatters can
 * then emit a comment or skip the token instead of failing the whole export.
 */
export function resolveAliasChain(
  value: TokenValue,
  mode: string,
  index: Map<string, Token>,
): TokenValue | null {
  if (!value.reference) return value;

  // Cross-library aliases are not resolvable — formatters should skip with a comment.
  if (isOpaqueReference(value.reference)) return null;

  try {
    const resolved = resolveReference(value.reference, mode, index);
    // resolveReference throws on cycles / unresolvable, so a returned value
    // is either a literal or another reference. If still a reference,
    // recurse (defensive — resolveReference already chases chains, but the
    // top-level call may return a value with `reference` if mode-fallback
    // routes through an aliased entry).
    if (resolved.reference) {
      return resolveAliasChain(resolved, mode, index);
    }
    return resolved;
  } catch {
    return null;
  }
}

/**
 * Validate every alias in the document. Returns a list of error messages —
 * empty array means all aliases resolve cleanly.
 */
export function validateAliases(doc: TokenDocument): string[] {
  const index = buildTokenIndex(doc);
  const errors: string[] = [];
  for (const set of doc.sets) {
    for (const token of set.tokens) {
      for (const [mode, value] of Object.entries(token.values)) {
        if (value.reference) {
          try {
            resolveReference(value.reference, mode, index);
          } catch (err) {
            errors.push(
              `${token.path.join(".")} (mode "${mode}"): ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }
        }
      }
    }
  }
  return errors;
}

/**
 * Format an alias reference for DTCG output. DTCG uses `{path.to.token}`
 * syntax with curly braces.
 */
export function formatDtcgReference(referencePath: string[]): string {
  return `{${referencePath.join(".")}}`;
}

/**
 * Parse a DTCG alias string back into a path array. Returns null if the
 * string isn't an alias reference.
 */
export function parseDtcgReference(s: string): string[] | null {
  const match = s.match(/^\{([^}]+)\}$/);
  if (!match) return null;
  return match[1].split(".");
}
