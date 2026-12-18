/**
 * The import's apply phase: pushes the diff's creates, updates and deletes to
 * Figma through the plugin bridge. Moved out of tokens-tools.ts so the scripts
 * and their result handling live apart from the tool registrar.
 */

import { sandboxSafeJson } from "../plugin-script-helpers.js";
import { buildTokenLookup, isQualifiedOwner } from "./alias-resolver.js";
import { clamp01, hexToRawRgba } from "./dialect.js";
import { tokensByDiffKey } from "./pairing.js";
import type { Token, TokenDocument } from "./types.js";
import { modeValue, tokenValueEqual } from "./value-equality.js";

// ============================================================================
// APPLY PHASE — push code-side changes back to Figma via the plugin
// ============================================================================

/**
 * One apply error, in any phase. A batch that failed whole has neither a key
 * nor a variable id.
 */
export interface ApplyError {
  phase: "create" | "update" | "delete";
  /** The token's diff key ("Set::dot.path"), when the error is about one token. */
  key?: string;
  /** A Figma variable id, when the variable exists. Never a key. */
  variableId?: string;
  /** The mode a value or alias write failed in. */
  modeId?: string;
  /**
   * Update phase, when some of the entry's writes landed before one threw
   * (decision 10): the update counts as partly applied.
   */
  landed?: UpdateLanded;
  error: string;
}

/**
 * The writes of one update that landed before a later one threw, in the
 * script's write order: rename, values, scopes, then code syntax.
 */
export interface UpdateLanded {
  renamed: boolean;
  /** The mode ids whose value was set. */
  modes: string[];
  scopes: boolean;
  /** The platforms whose code syntax was set or removed. */
  codeSyntax: string[];
}

/**
 * Aggregate result of the apply phase (create + update + delete sub-phases).
 * Returned in the tool response so the AI can report what actually happened
 * to the user. Per-item failures accumulate in errors[] without failing the
 * batch (partial-success semantics).
 */
export interface ApplyResult {
  /** Value updates applied (toUpdate). */
  applied: number;
  /** Variables created with at least one value set (toCreate). */
  created: number;
  /** Collections created (sets with no matching Figma collection). */
  createdCollections: number;
  /** Variables renamed (ID-matched path moves; may include value changes). */
  renamed: number;
  /** Variables deleted (toDelete, strategy "replace" only). */
  deleted: number;
  /**
   * Updates a write failed on after others had landed (decision 10). Each
   * update counts once: applied (or renamed), partly applied, or failed. Its
   * error's `landed` says which writes landed.
   */
  partlyApplied: number;
  failed: number;
  errors: ApplyError[];
  /**
   * Variables the create phase made but set no value on, so they hold Figma's
   * defaults. Each counts as failed. Not capped in the reply, unlike errors.
   */
  createdButFailed: Array<{ key: string; variableId: string }>;
  /** Collections the create phase made. */
  newCollections: Array<{ name: string; id: string }>;
  /**
   * New collections whose modes failed and whose removal threw too, so they
   * may still be in the file. `error` is the removal's. Not capped in the
   * reply, unlike errors.
   */
  rollbackFailed: Array<{ name: string; id: string; error: string }>;
  /** True when a phase's plugin call timed out (PLUGIN_TIMED_OUT). */
  timedOut: boolean;
  /**
   * True when a plugin call timed out or got no answer, so no later phase ran
   * (decision 8). Not in the reply: timedOut, notRun and applyNote say it.
   */
  stopped: boolean;
  /**
   * What didn't run after a stop, none of it counted as failed (decision 9):
   * each later phase that had work, and every delete that wasn't attempted,
   * whether its phase didn't run or stopped partway. Empty when nothing was
   * skipped.
   */
  notRun: {
    phases: Array<"update" | "delete">;
    deletes: Array<{ key: string; variableId?: string }>;
  };
}

/**
 * Any command's time-out, in the three texts it comes in (decision 8):
 * - the plugin's, "Error: Execution timed out after <ms>ms": code.js races an
 *   EXECUTE_CODE script against its `timeout` and answers with this, so it
 *   arrives resolved, as `{ success: false, error }`;
 * - the relay's, "<COMMAND> request timed out after <ms>ms": ui.html's
 *   sendPluginCommand timer. The relay's wrappers (window.executeCode,
 *   window.deleteVariable) catch it and resolve `{ success: false, error }`,
 *   and the server passes that on as a result, so it arrives resolved too.
 *   DELETE_VARIABLE's relay timer is sendPluginCommand's 15 s default, under
 *   the server's 17 s, so this is the usual delete time-out. EXECUTE_CODE's
 *   relay timer is as long as the server's and starts later, so its text
 *   can't arrive before the server's own time-out: it's kept as a guard;
 * - the server's, "WebSocket command <COMMAND> timed out after <ms>ms":
 *   websocket-server.ts sendCommand's timer, which rejects.
 * Unanchored, because the server may append a note to a time-out. None of
 * them stops the plugin's work, so the write may still land.
 */
export const PLUGIN_TIMED_OUT =
  /Execution timed out after \d+ms|\b[A-Z_]+ request timed out after \d+ms|WebSocket command [A-Z_]+ timed out after \d+ms/;

/** A rejected plugin call's message: the call got no answer. */
function rejectionMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The apply wrote nothing and something failed. A created variable none of
 * whose values could be set counts as failed, not written, as setup's does (#59).
 * A partly applied update wrote something (decision 10).
 */
export function nothingWritten(r: ApplyResult): boolean {
  return r.created + r.applied + r.renamed + r.deleted + r.partlyApplied === 0 && r.failed > 0;
}

/**
 * How an alias reference resolves for the apply phase:
 *   - { id }      → an existing (or already-created) Figma variable ID
 *   - { pending } → the target is itself in this import's toCreate batch;
 *                   the create script resolves it in its second pass via the
 *                   returned key
 *   - null        → unresolvable; caller skips with a warning
 */
export type AliasIdResolution = { id: string } | { pending: string } | null;

/**
 * Build a resolver that maps a DTCG alias reference (set-qualified
 * `{theme.color.primary}`, bare `{color.primary}` when unambiguous, or the
 * converter's `{__library:VariableID:...}` cross-library form) to a Figma
 * variable ID.
 *
 * Resolution priority for a matched code-side token:
 *   1. a variable created earlier in THIS apply run (createdIdByKey — the
 *      resolver closes over the mutable map, so the create phase's results
 *      are visible to the later update phase)
 *   2. the live Figma snapshot's variable ID for the same set::path
 *   3. "pending" when the target is queued in this run's toCreate batch
 *   4. the token's own $extensions variableId (stale-but-recorded fallback;
 *      the import drops it from files exported from another Figma file,
 *      along with their `{__library:…}` references, in dropUntrustedRecords)
 * References that don't match a code-side token fall back to the live Figma
 * snapshot lookup. Exported for test coverage.
 */
export function makeAliasIdResolver(
  figmaDoc: TokenDocument,
  codeDoc: TokenDocument,
  toCreateKeys: Set<string>,
  createdIdByKey: Map<string, string>,
): (reference: string) => AliasIdResolution {
  // Keys the code document can't answer because two sets could (a bare path
  // in several sets, or a `<slug>.<path>` two same-slug sets both define).
  // Such a reference never falls back to the live Figma lookup: that could
  // find one unique match and bind the alias to the wrong collection.
  // handleImport warns about the ones a token uses (ambiguousAliasWarnings).
  const ambiguous = new Set<string>();
  const bareAmbiguous = new Set<string>();
  const codeLookup = buildTokenLookup(codeDoc, undefined, ambiguous, bareAmbiguous);
  const figmaLookup = buildTokenLookup(figmaDoc);
  // "SetName::dot.path" → live Figma variable ID.
  const figmaIdByKey = new Map<string, string>();
  for (const set of figmaDoc.sets) {
    for (const t of set.tokens) {
      const id = t.extensions?.["figma-console-mcp"]?.variableId;
      if (typeof id === "string") {
        figmaIdByKey.set(`${set.name}::${t.path.join(".")}`, id);
      }
    }
  }

  return (reference: string): AliasIdResolution => {
    const bare = reference.replace(/^\{|\}$/g, "");
    // Cross-library references preserve the original Figma variable ID —
    // usable directly as an alias target.
    if (bare.startsWith("__library:")) {
      return { id: bare.slice("__library:".length) };
    }
    // An ambiguous reference never binds to a bare-path match, but a Figma
    // token whose set-qualified key is this text owns it, as in 0.6.10.
    if (ambiguous.has(bare)) {
      // (Not a `<slug>.<path>` two same-slug sets both define: Figma's one
      // match there could be the wrong collection.)
      const owner = bareAmbiguous.has(bare) ? figmaLookup.get(bare) : undefined;
      const ownerId = isQualifiedOwner(owner, bare)
        ? owner?.token.extensions?.["figma-console-mcp"]?.variableId
        : undefined;
      return typeof ownerId === "string" ? { id: ownerId } : null;
    }
    const codeEntry = codeLookup.get(bare);
    if (codeEntry) {
      const key = `${codeEntry.setName}::${codeEntry.token.path.join(".")}`;
      const createdId = createdIdByKey.get(key);
      if (createdId) return { id: createdId };
      const liveId = figmaIdByKey.get(key);
      if (liveId) return { id: liveId };
      if (toCreateKeys.has(key)) return { pending: key };
      const extId =
        codeEntry.token.extensions?.["figma-console-mcp"]?.variableId;
      if (typeof extId === "string") return { id: extId };
      return null;
    }
    // Not in the code document — the reference may point at a Figma-only
    // token (present in the live snapshot but absent from the import file).
    const figmaEntry = figmaLookup.get(bare);
    if (figmaEntry) {
      const id = figmaEntry.token.extensions?.["figma-console-mcp"]?.variableId;
      if (typeof id === "string") return { id };
    }
    return null;
  };
}

/**
 * One variable update to push to Figma. mapping is by modeId (Figma's
 * native identifier), not mode name, because that's what the Plugin API
 * needs.
 */
export interface VariableUpdate {
  /**
   * The token's diff key: the code side's (`codePath ?? path`), so a rename
   * names the token's new path. The update script returns it in each result.
   */
  key: string;
  variableId: string;
  variableName: string;
  resolvedType: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN";
  valuesByMode: Record<string, unknown>; // modeId → Figma-native value
  /**
   * Rename op: set `variable.name` to this '/'-joined path before any value
   * writes. Produced by the ID-first rename classification in
   * computeDiffPlan — never combined with a create/delete of the same
   * variable.
   */
  newName?: string;
  /** Full replacement scopes array (`variable.scopes = [...]`). */
  scopes?: string[];
  /**
   * Per-platform code syntax ops: `set` maps platform → value
   * (setVariableCodeSyntax), `remove` lists platforms to clear
   * (removeVariableCodeSyntax).
   */
  codeSyntax?: { set?: Record<string, string>; remove?: string[] };
}

/**
 * Build a quick lookup of (collectionId, modeName) → modeId from the raw
 * Figma payload. Needed because our internal model is keyed by mode name
 * but the Plugin API wants the modeId.
 */
export function buildCollectionModeMap(
  payload: { collections: any[]; variables: any[] },
): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const c of payload.collections) {
    const modes = new Map<string, string>();
    for (const m of c.modes ?? []) {
      modes.set(m.name, m.modeId);
    }
    out.set(c.id, modes);
  }
  return out;
}

/**
 * Convert a TokenValue back to Figma's native value shape. Required for the
 * Plugin API's setValueForMode call.
 *
 *   - color hex string "#RRGGBB(AA)" → { r, g, b, a } floats in [0, 1].
 *     Non-hex color strings ("rgb(255,0,0)", "transparent", named colors
 *     like "salmon") return skip-invalid instead of throwing — a throw here
 *     would abort the import mid-apply.
 *   - DTCG 2025.10 color objects → { r, g, b, a }: srgb components map
 *     directly (clamped to [0, 1]); non-srgb colorSpaces (display-p3,
 *     oklch, …) fall back to the object's `hex` field when present, else
 *     skip-invalid; hex-only objects are accepted too
 *   - FLOAT-typed number → number ("16px"-style strings and DTCG
 *     { value, unit } objects are parsed to their numeric part; anything
 *     that still comes out NaN is skipped rather than pushed to Figma)
 *   - STRING-typed string → string
 *   - BOOLEAN → boolean
 *   - Alias references return `skip-alias` so the CALLER resolves them —
 *     both apply paths pass the reference through their alias-ID resolver
 *     (just-created variable → live snapshot → pending in batch → recorded
 *     $extensions ID) and write { type: "VARIABLE_ALIAS", id }. Only when
 *     the resolver comes up empty does the reference stay skipped, with a
 *     warning rather than a silent drop.
 *
 * Exported for test coverage of the value-conversion edge cases.
 */
export function tokenValueToFigma(
  value: { literal?: unknown; reference?: string },
  resolvedType: VariableUpdate["resolvedType"],
):
  | { kind: "value"; value: unknown }
  | { kind: "skip-alias"; reference: string }
  | { kind: "skip-empty" }
  | { kind: "skip-invalid"; reason: string } {
  if (value.reference) {
    // References aren't converted here — the caller resolves them to a
    // Figma variable ID via its alias-ID resolver and writes a real
    // { type: "VARIABLE_ALIAS", id } payload. Returning skip-alias hands
    // the reference back for that resolution; if the resolver can't find
    // a target, the caller surfaces a warning instead of silently wiping
    // the reference with a literal.
    return { kind: "skip-alias", reference: value.reference };
  }
  if (value.literal === undefined || value.literal === null) {
    return { kind: "skip-empty" };
  }

  let figmaValue: unknown;
  if (resolvedType === "COLOR" && typeof value.literal === "string") {
    // Guarded: hexToRgba throws on anything that isn't a hex color
    // ("rgb(255,0,0)", "transparent", "salmon", "oklch(...)"). A throw here
    // would abort the whole import AFTER the create phase already mutated
    // Figma — so malformed colors become a per-value skip instead.
    try {
      figmaValue = hexToRgba(value.literal);
    } catch (err) {
      return {
        kind: "skip-invalid",
        reason: `cannot convert ${JSON.stringify(value.literal)} to a Figma color (${
          err instanceof Error ? err.message : String(err)
        })`,
      };
    }
  } else if (
    resolvedType === "COLOR" &&
    typeof value.literal === "object" &&
    value.literal !== null &&
    !Array.isArray(value.literal)
  ) {
    // DTCG 2025.10 object-form color. Without this branch the object fell
    // through to String(literal) → "[object Object]" pushed at a COLOR
    // variable.
    const converted = colorObjectToFigmaRgba(
      value.literal as Record<string, unknown>,
    );
    if (converted.kind !== "value") return converted;
    figmaValue = converted.value;
  } else if (resolvedType === "FLOAT") {
    const parsed = parseNumericLiteral(value.literal);
    if (Number.isNaN(parsed)) {
      // Never push NaN into setValueForMode — skip with a reason instead.
      return {
        kind: "skip-invalid",
        reason: `cannot convert ${JSON.stringify(value.literal)} to a number for a FLOAT variable`,
      };
    }
    figmaValue = parsed;
  } else if (resolvedType === "BOOLEAN") {
    figmaValue = Boolean(value.literal);
  } else {
    figmaValue = typeof value.literal === "string" ? value.literal : String(value.literal);
  }
  return { kind: "value", value: figmaValue };
}

/**
 * Convert a DTCG 2025.10 color object literal to Figma's { r, g, b, a }
 * floats. Handles, in priority order:
 *   1. srgb (or unspecified) colorSpace + 3 numeric components → direct
 *      mapping, each channel clamped to [0, 1]; optional `alpha` (default 1)
 *   2. any object with a `hex` string field (covers non-srgb colorSpaces
 *      like display-p3/oklch that carry the hex interop fallback, and
 *      hex-only objects) → hexToRgba, with the `alpha` field taking
 *      precedence over hex-embedded alpha when present
 *   3. non-srgb colorSpace without a hex fallback → skip-invalid (we can't
 *      do color-space conversion, and guessing would corrupt the variable)
 */
function colorObjectToFigmaRgba(
  obj: Record<string, unknown>,
):
  | { kind: "value"; value: { r: number; g: number; b: number; a: number } }
  | { kind: "skip-invalid"; reason: string } {
  const colorSpace =
    typeof obj.colorSpace === "string" ? obj.colorSpace : undefined;
  const comps = obj.components;
  if (
    (colorSpace === undefined || colorSpace === "srgb") &&
    Array.isArray(comps) &&
    comps.length === 3 &&
    comps.every((c) => typeof c === "number")
  ) {
    const [r, g, b] = (comps as number[]).map(clamp01);
    const a = typeof obj.alpha === "number" ? clamp01(obj.alpha) : 1;
    return { kind: "value", value: { r, g, b, a } };
  }
  if (typeof obj.hex === "string") {
    try {
      const rgba = hexToRgba(obj.hex);
      if (typeof obj.alpha === "number") rgba.a = clamp01(obj.alpha);
      return { kind: "value", value: rgba };
    } catch {
      return {
        kind: "skip-invalid",
        reason: `color object has an unparseable hex field ${JSON.stringify(obj.hex)}`,
      };
    }
  }
  if (colorSpace !== undefined && colorSpace !== "srgb") {
    return {
      kind: "skip-invalid",
      reason: `unsupported colorSpace "${colorSpace}" without hex fallback`,
    };
  }
  return {
    kind: "skip-invalid",
    reason: `cannot convert ${JSON.stringify(obj)} to a Figma color — expected srgb components or a hex field`,
  };
}

/**
 * The number in a numeric string literal, as a RegExp source: what
 * parseNumericLiteral writes for "16px" or "40%", and what the opacity pass
 * reads in "40%" (opacity.ts), so the two always agree.
 */
export const NUMBER_IN_LITERAL = String.raw`-?(?:\d+\.?\d*|\.\d+)`;

/**
 * Parse a token literal into a number for FLOAT variables. Handles:
 *   - plain numbers → as-is
 *   - unit-bearing dimension strings ("16px", "1.5rem", "-4pt") → numeric part
 *   - DTCG dimension AND duration objects: { value: 16, unit: "px" } → 16,
 *     { value: 300, unit: "ms" } → 300, and { value: 0.3, unit: "s" } → 300
 *     — seconds MULTIPLY to milliseconds so the write path agrees with the
 *     diff canonicalization (canonicalizeTokenValueForComparison, which
 *     treats {0.3, "s"} ≡ {300, "ms"} ≡ 300). If the write path took the
 *     raw 0.3 instead, the diff would report a change, apply would write a
 *     1000x-wrong value, and every subsequent import would rewrite it
 *     forever. Other units (px/rem/…) keep the raw value — Figma FLOAT is
 *     unitless. True TIMING-typed variables are skipped before import ever
 *     reaches this path (Plugin API can't write them), so plain FLOAT is
 *     the only consumer here.
 * Anything unparseable returns NaN — callers must skip (never push NaN
 * into setValueForMode).
 */
function parseNumericLiteral(literal: unknown): number {
  if (typeof literal === "number") return literal;
  if (typeof literal === "string") {
    const match = literal
      .trim()
      .match(new RegExp(`^(${NUMBER_IN_LITERAL})\\s*(px|rem|em|pt|dp|ms|s|%)?$`, "i"));
    if (match) return Number(match[1]);
    return Number(literal);
  }
  if (
    literal !== null &&
    typeof literal === "object" &&
    "value" in (literal as Record<string, unknown>)
  ) {
    const obj = literal as Record<string, unknown>;
    const inner = parseNumericLiteral(obj.value);
    // s → ms, matching the diff-side canonicalization (see doc above).
    if (obj.unit === "s") return inner * 1000;
    return inner;
  }
  return Number(literal);
}

/**
 * Parse a hex color string to Figma rgba floats. Validates through the
 * dialect module's colorLiteralToCanonicalHex (via hexToRawRgba) so ONLY
 * genuine 3/6/8-digit hex strings pass — the previous implementation
 * dispatched on string LENGTH alone, so named colors like "red" (3 chars)
 * or "salmon" (6 chars) produced NaN channels that reached setValueForMode.
 * A bare hex without the leading "#" is still tolerated (historical
 * behavior). Throws on anything else; tokenValueToFigma catches and turns
 * it into a skip-invalid.
 */
function hexToRgba(hex: string): {
  r: number;
  g: number;
  b: number;
  a: number;
} {
  const trimmed = hex.trim();
  const normalized = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  const rgba = hexToRawRgba(normalized);
  if (!rgba) {
    throw new Error(
      `[figma-console-mcp] Invalid hex color ${JSON.stringify(hex)} — expected #RGB, #RRGGBB, or #RRGGBBAA.`,
    );
  }
  return rgba;
}

/**
 * The modes an update would write over a composed colour (a colour at an
 * opacity) in Figma, with a warning for each. A token file holds a flat
 * colour or a plain reference, and either would lose the composition, so
 * import skips these modes whatever the file holds there. An entry that
 * writes no values (a pure rename, or scopes / codeSyntax only) skips
 * nothing, and neither does a mode whose value matches Figma's, which an
 * update never writes (decision 11). An unchanged token isn't an update
 * entry at all: its exported flat colour matches Figma's.
 */
export function composedSkipWarnings(
  entries: Array<{
    path: string;
    codePath?: string;
    changes?: { values: boolean };
  }>,
  figmaDoc: TokenDocument,
  codeDoc: TokenDocument,
): Array<{ path: string; modeName: string; message: string }> {
  const figmaLookup = tokensByDiffKey(figmaDoc);
  const codeLookup = tokensByDiffKey(codeDoc);
  const skips: Array<{ path: string; modeName: string; message: string }> = [];
  for (const entry of entries) {
    if (entry.changes && !entry.changes.values) continue;
    const figmaToken = figmaLookup.get(entry.path);
    const composed = figmaToken?.extensions?.["figma-console-mcp"]?.composed;
    const codeToken = codeLookup.get(entry.codePath ?? entry.path);
    if (!composed || !codeToken) continue;
    for (const modeName of Object.keys(codeToken.values)) {
      if (!modeValue(composed, modeName)) continue;
      if (tokenValueEqual(codeToken.values[modeName], modeValue(figmaToken!.values, modeName))) continue;
      skips.push({
        path: entry.path,
        modeName,
        message: `Skipped ${entry.path} (mode "${modeName}") — it's a composed colour (a colour at an opacity) in Figma, which a token file can't express. Change it in Figma or with figma_update_variable.`,
      });
    }
  }
  return skips;
}

/**
 * A token's scopes as the apply phase writes them, or undefined to write
 * none. No scopes array is no opinion. An array whose entries aren't all
 * scope names is left out too, with a warning naming the token: create
 * would otherwise make the variable at [], shown in no picker, and Figma
 * refuses it on an update.
 */
function writableScopes(
  raw: unknown,
  tokenKey: string,
  warnings: string[],
): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  if (raw.every((s) => typeof s === "string")) return raw as string[];
  warnings.push(
    `Skipped the scopes of ${tokenKey} — ${JSON.stringify(raw)} isn't a list of scope names, so none were written.`,
  );
  return undefined;
}

/**
 * Walk the toUpdate diff entries and translate each into a VariableUpdate,
 * with only the modes whose value differs from Figma's (decision 11). An
 * entry left with no values, metadata or rename isn't sent. Tokens that
 * lack a Figma variable ID (never been synced) or have no resolvable value
 * for any mode get skipped with a warning.
 */
export function buildUpdatePayloads(
  toUpdate: Array<{
    /** Figma-side diff key (where the live variable is today). */
    path: string;
    /**
     * Code-side diff key when it differs from `path` — set for RENAME
     * entries, where the code token lives at the NEW path while the Figma
     * variable is still indexed under the old one.
     */
    codePath?: string;
    /** Rename op: new '/'-joined variable name. */
    newName?: string;
    before: unknown;
    after: unknown;
    changes?: { values: boolean; scopes: boolean; codeSyntax: boolean };
  }>,
  figmaDoc: TokenDocument,
  codeDoc: TokenDocument,
  collectionModeMap: Map<string, Map<string, string>>,
  warnings: string[],
  resolveAliasId?: (reference: string) => AliasIdResolution,
): VariableUpdate[] {
  const figmaLookup = tokensByDiffKey(figmaDoc);
  const codeLookup = tokensByDiffKey(codeDoc);
  // A token file can't express a composed colour, so those modes are never
  // written.
  const composedSkips = composedSkipWarnings(toUpdate, figmaDoc, codeDoc);

  const updates: VariableUpdate[] = [];
  for (const entry of toUpdate) {
    // Rename entries look up the code token at its NEW path (codePath) and
    // the Figma variable at its OLD path (path).
    const codeToken = codeLookup.get(entry.codePath ?? entry.path);
    const figmaToken = figmaLookup.get(entry.path);
    if (!codeToken || !figmaToken) continue;

    const variableId = figmaToken.extensions?.["figma-console-mcp"]?.variableId;
    const collectionId =
      figmaToken.extensions?.["figma-console-mcp"]?.collectionId;
    if (!variableId || !collectionId) {
      warnings.push(
        `Cannot update ${entry.path} — missing Figma variable ID in extensions. Run figma_export_tokens first to populate.`,
      );
      continue;
    }

    const modeMap = collectionModeMap.get(collectionId);
    if (!modeMap) {
      warnings.push(
        `Cannot update ${entry.path} — collection ${collectionId} not found in current Figma state.`,
      );
      continue;
    }

    // Map our token type → Figma resolvedType. Prefer the actual
    // Figma-native type recorded at export time
    // (extensions.figmaResolvedType) — critical so FLOAT variables whose
    // token type was name-inferred as "duration" keep writing as FLOAT,
    // while true TIMING/EASING variables are recognized. Fall back to
    // inferring from the DTCG type when the extension is absent.
    const recordedType =
      figmaToken.extensions?.["figma-console-mcp"]?.figmaResolvedType;
    const figmaNativeType: string =
      typeof recordedType === "string"
        ? recordedType
        : inferFigmaResolvedType(figmaToken.type);

    if (figmaNativeType === "TIMING" || figmaNativeType === "EASING") {
      // The Figma Plugin API cannot create or setValueForMode on
      // TIMING/EASING variables — only BOOLEAN/COLOR/FLOAT/STRING are
      // writable. Sending these would be rejected (or worse); skip loudly.
      warnings.push(
        `Skipped ${entry.path} — Figma Plugin API cannot write ${
          figmaNativeType === "TIMING" ? "Timing" : "Easing"
        } variables (only BOOLEAN/COLOR/FLOAT/STRING are writable). Update this variable in the Figma UI instead.`,
      );
      continue;
    }
    const resolvedType = figmaNativeType as VariableUpdate["resolvedType"];

    // Value updates apply unless the diff explicitly flagged this entry as
    // metadata-only (changes.values === false) — re-pushing unchanged values
    // would be wasteful and could trip alias-resolution warnings.
    const wantValues = !entry.changes || entry.changes.values;

    const valuesByMode: Record<string, unknown> = {};
    const valueEntries = wantValues
      ? Object.entries(codeToken.values)
      : [];
    for (const [modeName, value] of valueEntries) {
      // Only the modes whose value differs from Figma's are written
      // (decision 11): rewriting an unchanged mode would round a colour
      // through its hex again, or re-resolve an alias, and would write back
      // a Figma edit the three-way compare kept. A rename compares the code
      // token at its new path with the variable at its old one.
      if (tokenValueEqual(value, modeValue(figmaToken.values, modeName))) continue;
      const composedSkip = composedSkips.find(
        (s) => s.path === entry.path && s.modeName === modeName,
      );
      if (composedSkip) {
        warnings.push(composedSkip.message);
        continue;
      }
      const modeId = modeMap.get(modeName);
      if (!modeId) {
        warnings.push(
          `Cannot update ${entry.path} (mode "${modeName}") — modeId not found in Figma collection.`,
        );
        continue;
      }
      const conversion = tokenValueToFigma(value as any, resolvedType);
      if (conversion.kind === "skip-alias") {
        // Alias-target update: resolve the reference to a Figma variable ID
        // and write it as a native variable alias. Creates run before
        // updates, so references to just-created variables resolve too.
        const resolved = resolveAliasId?.(conversion.reference);
        if (resolved && "id" in resolved) {
          valuesByMode[modeId] = { type: "VARIABLE_ALIAS", id: resolved.id };
          continue;
        }
        warnings.push(
          `Skipped ${entry.path} (mode "${modeName}") — alias reference "${conversion.reference}" could not be resolved to an existing or newly-created Figma variable. Fix the reference, or edit the alias target's value instead.`,
        );
        continue;
      }
      if (conversion.kind === "skip-invalid") {
        warnings.push(
          `Skipped ${entry.path} (mode "${modeName}") — ${conversion.reason}.`,
        );
        continue;
      }
      if (conversion.kind === "skip-empty") continue;
      valuesByMode[modeId] = conversion.value;
    }

    // Metadata ops (scopes / codeSyntax) — flagged by the diff phase, which
    // flags scopes only when the token has a scopes array.
    let scopes: string[] | undefined;
    if (entry.changes?.scopes) {
      // Written as given: ["ALL_SCOPES"] resets to the default, and []
      // shows the variable in no picker (#72), which a BOOLEAN refuses.
      scopes = writableScopes(
        codeToken.extensions?.["figma-console-mcp"]?.scopes,
        entry.codePath ?? entry.path,
        warnings,
      );
    }

    let codeSyntaxOps: VariableUpdate["codeSyntax"];
    if (entry.changes?.codeSyntax) {
      const codeCS: Record<string, string> =
        codeToken.extensions?.["figma-console-mcp"]?.codeSyntax ?? {};
      const figmaCS: Record<string, string> =
        figmaToken.extensions?.["figma-console-mcp"]?.codeSyntax ?? {};
      const toSet: Record<string, string> = {};
      for (const [platform, value] of Object.entries(codeCS)) {
        if (typeof value === "string" && figmaCS[platform] !== value) {
          toSet[platform] = value;
        }
      }
      const toRemove = Object.keys(figmaCS).filter((p) => !(p in codeCS));
      if (Object.keys(toSet).length > 0 || toRemove.length > 0) {
        codeSyntaxOps = {
          ...(Object.keys(toSet).length > 0 ? { set: toSet } : {}),
          ...(toRemove.length > 0 ? { remove: toRemove } : {}),
        };
      }
    }

    if (
      Object.keys(valuesByMode).length === 0 &&
      scopes === undefined &&
      codeSyntaxOps === undefined &&
      entry.newName === undefined
    ) {
      continue;
    }

    updates.push({
      key: entry.codePath ?? entry.path,
      variableId,
      variableName: figmaToken.path.join("/"),
      resolvedType,
      valuesByMode,
      ...(entry.newName !== undefined ? { newName: entry.newName } : {}),
      ...(scopes !== undefined ? { scopes } : {}),
      ...(codeSyntaxOps !== undefined ? { codeSyntax: codeSyntaxOps } : {}),
    });
  }

  return updates;
}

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
function inferFigmaResolvedType(
  type: string,
): VariableUpdate["resolvedType"] | "TIMING" | "EASING" {
  if (type === "color") return "COLOR";
  if (type === "boolean") return "BOOLEAN";
  if (type === "string" || type === "fontFamily") return "STRING";
  if (type === "duration") return "TIMING";
  if (type === "cubicBezier") return "EASING";
  return "FLOAT"; // dimension, number, fontWeight, etc.
}

/** The update script for a list of updates: the template that was inline in applyUpdates. */
export function buildUpdateScript(updates: VariableUpdate[]): string {
  // Serialize the update list into the script payload. JSON.stringify
  // handles escape correctly even with nested objects (RGBA color values);
  // sandboxSafeJson then escapes what the other built scripts escape.
  const payload = sandboxSafeJson(JSON.stringify(updates));

  return `
    const updates = ${payload};
    const results = [];
    for (const u of updates) {
      // Each write is recorded as it lands, so a write that throws after
      // others reports which landed, and the server counts the update as
      // partly applied.
      const landed = { renamed: false, modes: [], scopes: false, codeSyntax: [] };
      try {
        const variable = await figma.variables.getVariableByIdAsync(u.variableId);
        if (!variable) {
          results.push({ key: u.key, id: u.variableId, success: false, error: "Variable not found in current file" });
          continue;
        }
        // Rename FIRST — a rename entry may carry no value writes at all.
        if (u.newName) {
          variable.name = u.newName;
          landed.renamed = true;
        }
        for (const modeId in u.valuesByMode) {
          variable.setValueForMode(modeId, u.valuesByMode[modeId]);
          landed.modes.push(modeId);
        }
        // Metadata writes — scopes replace wholesale ([] included: the check
        // below is true for an empty array); codeSyntax applies per-platform
        // sets then removals (removeVariableCodeSyntax is the Plugin API's
        // deletion primitive).
        if (u.scopes) {
          variable.scopes = u.scopes;
          landed.scopes = true;
        }
        if (u.codeSyntax) {
          if (u.codeSyntax.set) {
            for (const platform in u.codeSyntax.set) {
              variable.setVariableCodeSyntax(platform, u.codeSyntax.set[platform]);
              landed.codeSyntax.push(platform);
            }
          }
          if (u.codeSyntax.remove) {
            for (const platform of u.codeSyntax.remove) {
              variable.removeVariableCodeSyntax(platform);
              landed.codeSyntax.push(platform);
            }
          }
        }
        results.push({ key: u.key, id: u.variableId, name: variable.name, success: true });
      } catch (err) {
        const failure = { key: u.key, id: u.variableId, success: false, error: String(err && err.message || err) };
        if (landed.renamed || landed.modes.length > 0 || landed.scopes || landed.codeSyntax.length > 0) {
          failure.landed = landed;
        }
        results.push(failure);
      }
    }
    return { results };
  `;
}

/**
 * Push variable updates to Figma via executeCodeViaUI. The plugin runs the
 * inline script in its sandbox, calling figma.variables.setValueForMode for
 * each (variableId, modeId, value) tuple.
 *
 * Each update counts once (decision 10): applied when every write landed,
 * partly applied when a write threw after others had landed (its error
 * carries `landed`), and failed otherwise.
 */
export async function applyUpdates(
  connector: any,
  updates: VariableUpdate[],
): Promise<
  Pick<ApplyResult, "applied" | "partlyApplied" | "failed" | "errors" | "timedOut" | "stopped"> & {
    succeededIds: string[];
  }
> {
  const script = buildUpdateScript(updates);

  // A rejected call got no answer: it fails the batch like a failure the
  // plugin answered, and stops the import (decision 8).
  let execResult: any;
  let rejected = false;
  try {
    execResult = await connector.executeCodeViaUI(script, 30000);
  } catch (err) {
    execResult = { success: false, error: rejectionMessage(err) };
    rejected = true;
  }

  if (!execResult?.success) {
    const timedOut = PLUGIN_TIMED_OUT.test(execResult?.error ?? "");
    return {
      applied: 0,
      partlyApplied: 0,
      failed: updates.length,
      errors: [
        {
          phase: "update",
          error:
            execResult?.error ??
            "Plugin executeCodeViaUI returned an error or timed out.",
        },
      ],
      timedOut,
      stopped: rejected || timedOut,
      succeededIds: [],
    };
  }

  const inner = execResult.result ?? execResult;
  const results: any[] = inner.results ?? [];
  let applied = 0;
  let partlyApplied = 0;
  let failed = 0;
  const errors: ApplyError[] = [];
  const succeededIds: string[] = [];
  for (const r of results) {
    if (r.success) {
      applied++;
      succeededIds.push(r.id);
      continue;
    }
    if (r.landed) partlyApplied++;
    else failed++;
    errors.push({
      phase: "update",
      key: r.key,
      variableId: r.id,
      ...(r.landed ? { landed: r.landed } : {}),
      error: r.error,
    });
  }

  return {
    applied,
    partlyApplied,
    failed,
    errors,
    timedOut: false,
    stopped: false,
    succeededIds,
  };
}

// ============================================================================
// CREATE PHASE — create missing collections + variables via the plugin
// ============================================================================

/**
 * One value to set on a variable at creation time. New-collection variables
 * carry `modeName` (the script resolves the modeId from the collection it
 * just created); existing-collection variables carry `modeId` (resolved
 * server-side from the live snapshot). Alias values come in two flavors:
 * `alias` (target already exists in Figma) and `alias-pending` (target is
 * created in this same batch; the script resolves `targetKey` against its
 * created-ID map in the second pass).
 */
export type CreateValueEntry = {
  modeName?: string;
  modeId?: string;
} & (
  | { kind: "literal"; value: unknown }
  | { kind: "alias"; targetId: string }
  | { kind: "alias-pending"; targetKey: string }
);

export interface CreateVariableDef {
  /** Diff key ("SetName::dot.path") — primary key for created-ID mapping. */
  key: string;
  /** Figma variable name (slash-joined token path). */
  name: string;
  resolvedType: VariableUpdate["resolvedType"];
  description?: string;
  values: CreateValueEntry[];
  /** Non-default scopes to apply at creation (from token $extensions). */
  scopes?: string[];
  /** Per-platform code syntax to apply at creation (from token $extensions). */
  codeSyntax?: Record<string, string>;
}

/**
 * The create-phase plan: which collections to create (with the token file's
 * full mode list) and which variables to create where. Built entirely
 * server-side so the plugin script stays a dumb executor.
 */
export interface CreatePlan {
  newCollections: Array<{
    setName: string;
    modes: string[];
    variables: CreateVariableDef[];
  }>;
  existingCollections: Array<{
    collectionId: string;
    variables: CreateVariableDef[];
  }>;
}

const WRITABLE_RESOLVED_TYPES = new Set(["COLOR", "FLOAT", "STRING", "BOOLEAN"]);

/** The Figma type a create gives a token: its recorded figmaResolvedType when that's one of the six, else inferred from its type. */
export function createResolvedType(token: Token): string {
  const recorded = token.extensions?.["figma-console-mcp"]?.figmaResolvedType;
  return typeof recorded === "string" &&
    ["COLOR", "FLOAT", "STRING", "BOOLEAN", "TIMING", "EASING"].includes(recorded)
    ? recorded
    : inferFigmaResolvedType(token.type);
}

/**
 * Translate the diff's toCreate entries into a CreatePlan.
 *
 *   - Sets with no matching Figma collection (matched by the round-trip
 *     figmaCollectionId first, then by name) become newCollections carrying
 *     the set's FULL mode list. The import keeps a set's figmaCollectionId
 *     only from a file exported from this Figma file, and refuses one that
 *     names a different collection than the set's name does
 *     (assertCollectionIdsMatchNames).
 *   - Variables missing from an existing collection go to that collection,
 *     with values pre-resolved to modeIds; values for modes the collection
 *     doesn't have are skipped with a warning.
 *   - resolvedType honors $extensions.figmaResolvedType when recorded, else
 *     falls back to inferFigmaResolvedType. TIMING/EASING variables are
 *     skipped with a warning — the Figma Plugin API cannot create them.
 *   - Literal values convert via tokenValueToFigma (both DTCG dialects);
 *     alias values resolve via the alias-ID resolver (existing target →
 *     "alias", within-batch target → "alias-pending", unresolvable → skip
 *     with warning).
 *
 * Exported for test coverage.
 */
export function buildCreatePlan(
  toCreate: Array<{ path: string }>,
  codeDoc: TokenDocument,
  figmaPayload: { collections: any[]; variables: any[] },
  resolveAliasId: (reference: string) => AliasIdResolution,
  warnings: string[],
): CreatePlan {
  // Code-side lookup: "SetName::dot.path" → { set, token }.
  const codeByKey = new Map<string, { set: any; token: any }>();
  for (const set of codeDoc.sets) {
    for (const token of set.tokens) {
      codeByKey.set(`${set.name}::${token.path.join(".")}`, { set, token });
    }
  }

  // Figma collection lookup by ID and by name.
  const collectionById = new Map<string, any>();
  const collectionByName = new Map<string, any>();
  for (const c of figmaPayload.collections) {
    collectionById.set(c.id, c);
    collectionByName.set(c.name, c);
  }

  const newBySet = new Map<
    string,
    { setName: string; modes: string[]; variables: CreateVariableDef[] }
  >();
  const existingById = new Map<
    string,
    { collectionId: string; variables: CreateVariableDef[] }
  >();

  for (const entry of toCreate) {
    const match = codeByKey.get(entry.path);
    if (!match) continue; // Defensive — toCreate keys come from codeDoc.
    const { set, token } = match;

    // Which Figma collection does this set map to? Round-trip collection ID
    // wins; name match second; otherwise the set needs a new collection.
    const existingCollection =
      (set.meta?.figmaCollectionId
        ? collectionById.get(set.meta.figmaCollectionId)
        : undefined) ?? collectionByName.get(set.name);

    // Resolve the Figma-native type, honoring the recorded resolvedType.
    const figmaNativeType = createResolvedType(token);
    if (!WRITABLE_RESOLVED_TYPES.has(figmaNativeType)) {
      warnings.push(
        `Skipped create for ${entry.path} — Figma Plugin API cannot create ${
          figmaNativeType === "TIMING" ? "Timing" : "Easing"
        } variables (only BOOLEAN/COLOR/FLOAT/STRING are creatable). Create this variable in the Figma UI instead.`,
      );
      continue;
    }
    const resolvedType = figmaNativeType as VariableUpdate["resolvedType"];

    // Mode-name → modeId map for existing collections.
    const modeIdByName = new Map<string, string>();
    if (existingCollection) {
      for (const m of existingCollection.modes ?? []) {
        modeIdByName.set(m.name, m.modeId);
      }
    }

    const values: CreateValueEntry[] = [];
    for (const [modeName, value] of Object.entries(
      token.values as Record<string, any>,
    )) {
      let modeKeying: { modeName?: string; modeId?: string };
      if (existingCollection) {
        const modeId = modeIdByName.get(modeName);
        if (!modeId) {
          warnings.push(
            `Cannot set ${entry.path} (mode "${modeName}") — mode not found in existing Figma collection "${set.name}". Add the mode in Figma first (figma_add_mode).`,
          );
          continue;
        }
        modeKeying = { modeId };
      } else {
        modeKeying = { modeName };
      }

      if (value?.reference) {
        const resolved = resolveAliasId(value.reference);
        if (!resolved) {
          warnings.push(
            `Skipped ${entry.path} (mode "${modeName}") — alias reference "${value.reference}" could not be resolved to an existing or newly-created Figma variable.`,
          );
          continue;
        }
        if ("id" in resolved) {
          values.push({ ...modeKeying, kind: "alias", targetId: resolved.id });
        } else {
          values.push({
            ...modeKeying,
            kind: "alias-pending",
            targetKey: resolved.pending,
          });
        }
        continue;
      }

      const conversion = tokenValueToFigma(value, resolvedType);
      if (conversion.kind === "skip-invalid") {
        warnings.push(
          `Skipped ${entry.path} (mode "${modeName}") — ${conversion.reason}.`,
        );
        continue;
      }
      if (conversion.kind !== "value") continue; // skip-empty / skip-alias (handled above)
      values.push({ ...modeKeying, kind: "literal", value: conversion.value });
    }

    // Stashed variable metadata rides along to creation. Scopes: any array
    // but the default ["ALL_SCOPES"], which a new variable already has; []
    // included, which shows it in no picker (#72) and which a BOOLEAN
    // refuses. codeSyntax: only non-empty maps.
    const ext = token.extensions?.["figma-console-mcp"] ?? {};
    const tokenScopes = writableScopes(ext.scopes, entry.path, warnings);
    const createScopes =
      tokenScopes && !(tokenScopes.length === 1 && tokenScopes[0] === "ALL_SCOPES")
        ? [...tokenScopes]
        : undefined;
    const createCodeSyntax =
      ext.codeSyntax &&
      typeof ext.codeSyntax === "object" &&
      !Array.isArray(ext.codeSyntax) &&
      Object.keys(ext.codeSyntax).length > 0
        ? (ext.codeSyntax as Record<string, string>)
        : undefined;

    const def: CreateVariableDef = {
      key: entry.path,
      name: token.path.join("/"),
      resolvedType,
      ...(token.description ? { description: token.description } : {}),
      values,
      ...(createScopes ? { scopes: createScopes } : {}),
      ...(createCodeSyntax ? { codeSyntax: createCodeSyntax } : {}),
    };

    if (existingCollection) {
      let bucket = existingById.get(existingCollection.id);
      if (!bucket) {
        bucket = { collectionId: existingCollection.id, variables: [] };
        existingById.set(existingCollection.id, bucket);
      }
      bucket.variables.push(def);
    } else {
      let bucket = newBySet.get(set.name);
      if (!bucket) {
        bucket = {
          setName: set.name,
          modes: set.modes?.length ? [...set.modes] : ["Default"],
          variables: [],
        };
        newBySet.set(set.name, bucket);
      }
      bucket.variables.push(def);
    }
  }

  return {
    newCollections: [...newBySet.values()],
    existingCollections: [...existingById.values()],
  };
}

/** The create script for a plan: the template that was inline in applyCreates. */
export function buildCreateScript(plan: CreatePlan): string {
  const payload = sandboxSafeJson(JSON.stringify(plan));

  return `
    const plan = ${payload};
    const results = [];
    const createdIds = {};
    const createdCollections = [];
    const pendingAliases = [];
    const rollbackFailed = [];

    // Each result reports facts, and the server decides what counts as
    // created: the variable's id once createVariable made it, how many of its
    // values were set (valuesSet, literal and alias), and each one that wasn't
    // (valueErrors, with its modeId when it has one).
    function createVariableWithValues(def, collection, modeMap) {
      let id = null;
      try {
        const variable = figma.variables.createVariable(def.name, collection, def.resolvedType);
        id = variable.id;
        // Recorded straight away, so a variable a later step fails on can
        // still be an alias target.
        createdIds[def.key] = id;
        if (def.description) variable.description = def.description;
        const valueErrors = [];
        const entry = { key: def.key, name: def.name, id: id, success: true, valuesSet: 0, valueErrors: valueErrors };
        const aliases = [];
        // Variable metadata (scopes / per-platform code syntax) — failures
        // are per-item value errors, never batch failures.
        if (def.scopes) {
          try { variable.scopes = def.scopes; }
          catch (err) { valueErrors.push({ error: 'scopes: ' + String(err && err.message || err) }); }
        }
        if (def.codeSyntax) {
          for (const platform in def.codeSyntax) {
            try { variable.setVariableCodeSyntax(platform, def.codeSyntax[platform]); }
            catch (err) { valueErrors.push({ error: 'codeSyntax ' + platform + ': ' + String(err && err.message || err) }); }
          }
        }
        for (const val of def.values) {
          const modeId = val.modeId || (modeMap ? modeMap[val.modeName] : null);
          if (!modeId) { valueErrors.push({ error: 'unknown mode: ' + (val.modeName || val.modeId) }); continue; }
          if (val.kind === 'literal') {
            try { variable.setValueForMode(modeId, val.value); entry.valuesSet++; }
            catch (err) { valueErrors.push({ modeId: modeId, error: 'mode ' + modeId + ': ' + String(err && err.message || err) }); }
          } else {
            // Alias values apply in pass 2, after ALL variables exist.
            aliases.push({ variable: variable, entry: entry, modeId: modeId, targetId: val.targetId || null, targetKey: val.targetKey || null });
          }
        }
        results.push(entry);
        for (const pa of aliases) pendingAliases.push(pa);
      } catch (err) {
        const error = String(err && err.message || err);
        if (id) results.push({ key: def.key, name: def.name, id: id, success: false, created: true, error: error });
        else results.push({ key: def.key, name: def.name, success: false, error: error });
      }
    }

    // Pass 0 + 1a — new collections (full mode list), then their variables.
    for (const nc of plan.newCollections) {
      let collection;
      const modeMap = {};
      try {
        collection = figma.variables.createVariableCollection(nc.setName);
        const defaultModeId = collection.modes[0].modeId;
        collection.renameMode(defaultModeId, nc.modes[0]);
        modeMap[nc.modes[0]] = defaultModeId;
        for (let i = 1; i < nc.modes.length; i++) {
          modeMap[nc.modes[i]] = collection.addMode(nc.modes[i]);
        }
        createdCollections.push({ name: nc.setName, id: collection.id });
      } catch (err) {
        // Roll back the orphaned collection if creation succeeded but mode
        // setup (renameMode/addMode) threw — otherwise a half-configured
        // empty collection is left behind in the file. When the removal
        // throws too, say so: the collection may still be in the file.
        let rolledBack = false;
        let removeMsg = null;
        if (collection) {
          try { collection.remove(); rolledBack = true; }
          catch (removeErr) {
            removeMsg = String(removeErr && removeErr.message || removeErr);
            rollbackFailed.push({ name: nc.setName, id: collection.id, error: removeMsg });
          }
        }
        const msg = String(err && err.message || err);
        const error = rolledBack
          ? 'collection "' + nc.setName + '" creation failed (partially-created collection rolled back): ' + msg
          : removeMsg !== null
            ? 'collection "' + nc.setName + '" creation failed: ' + msg + ' — and removing the collection failed (' + removeMsg + '), so collection "' + nc.setName + '" may still be in the file'
            : 'collection "' + nc.setName + '" creation failed: ' + msg;
        for (const def of nc.variables) {
          results.push({ key: def.key, name: def.name, success: false, error: error });
        }
        continue;
      }
      for (const def of nc.variables) createVariableWithValues(def, collection, modeMap);
    }

    // Pass 1b — variables missing from EXISTING collections. A lookup that
    // throws fails only its group's variables; the rest of the script runs.
    for (const group of plan.existingCollections) {
      let collection;
      try {
        collection = await figma.variables.getVariableCollectionByIdAsync(group.collectionId);
      } catch (err) {
        for (const def of group.variables) {
          results.push({ key: def.key, name: def.name, success: false, error: 'collection lookup failed: ' + group.collectionId + ': ' + String(err && err.message || err) });
        }
        continue;
      }
      if (!collection) {
        for (const def of group.variables) {
          results.push({ key: def.key, name: def.name, success: false, error: 'collection not found: ' + group.collectionId });
        }
        continue;
      }
      for (const def of group.variables) createVariableWithValues(def, collection, null);
    }

    // Pass 2 — alias values. Targets are either pre-resolved IDs or keys of
    // variables created above (createdIds). An alias that lands counts in its
    // variable's valuesSet; one that doesn't is one of its valueErrors.
    for (const pa of pendingAliases) {
      try {
        const targetId = pa.targetId || (pa.targetKey ? createdIds[pa.targetKey] : null);
        if (!targetId) {
          pa.entry.valueErrors.push({ modeId: pa.modeId, error: 'alias target was not created: ' + (pa.targetKey || 'unknown') });
          continue;
        }
        pa.variable.setValueForMode(pa.modeId, { type: 'VARIABLE_ALIAS', id: targetId });
        pa.entry.valuesSet++;
      } catch (err) {
        pa.entry.valueErrors.push({ modeId: pa.modeId, error: 'alias: ' + String(err && err.message || err) });
      }
    }

    return {
      createdCollections: createdCollections,
      rollbackFailed: rollbackFailed,
      results: results,
      createdIds: createdIds,
    };
  `;
}

/** The error for a created variable none of whose values could be set. */
const CREATED_WITH_NO_VALUE =
  "Created, but none of its values could be set, so it holds Figma's default in every mode.";

/**
 * Execute a CreatePlan via the plugin bridge in ONE batched script (same
 * executeCodeViaUI transport the update phase and figma_setup_design_tokens
 * use — see write-tools.ts for the precedent):
 *
 *   Pass 0 — create missing collections; rename the auto-created default
 *            mode to the set's first mode, addMode() for the rest.
 *   Pass 1 — create every variable and set its LITERAL values.
 *   Pass 2 — set alias values, after all variables exist, so aliases among
 *            just-created variables resolve via the in-script created-ID map.
 *
 * Per-item failures are collected and surfaced without failing the batch.
 * Each variable counts once, by #59's rule: created when at least one of its
 * values was set, failed otherwise.
 */
export async function applyCreates(
  connector: any,
  plan: CreatePlan,
): Promise<{
  created: number;
  createdCollections: number;
  failed: number;
  /**
   * One per failed variable: not created, created and then a later step
   * threw, or created with no value set. The last kind is followed straight
   * away by its own value errors, which say why, so the reply's cap on the
   * list keeps them with the error rather than behind every later phase's.
   */
  errors: ApplyError[];
  /** Each failed scope, code syntax or value on a variable that counted as created. */
  valueErrors: ApplyError[];
  /** The failed variables that exist, holding Figma's defaults. */
  createdButFailed: Array<{ key: string; variableId: string }>;
  createdIdByKey: Map<string, string>;
  newCollections: Array<{ name: string; id: string }>;
  /** The new collections whose removal failed after their modes did. */
  rollbackFailed: Array<{ name: string; id: string; error: string }>;
  timedOut: boolean;
  /** The call timed out or got no answer, so no later phase should run. */
  stopped: boolean;
}> {
  const totalVars =
    plan.newCollections.reduce((n, c) => n + c.variables.length, 0) +
    plan.existingCollections.reduce((n, c) => n + c.variables.length, 0);
  const timeout = Math.min(
    60000,
    Math.max(15000, totalVars * 200 + plan.newCollections.length * 500),
  );

  const script = buildCreateScript(plan);

  // A rejected call got no answer: it fails the batch like a failure the
  // plugin answered, and stops the import (decision 8).
  let execResult: any;
  let rejected = false;
  try {
    execResult = await connector.executeCodeViaUI(script, timeout);
  } catch (err) {
    execResult = { success: false, error: rejectionMessage(err) };
    rejected = true;
  }

  if (!execResult?.success) {
    const timedOut = PLUGIN_TIMED_OUT.test(execResult?.error ?? "");
    return {
      created: 0,
      createdCollections: 0,
      failed: totalVars,
      errors: [
        {
          phase: "create",
          error:
            execResult?.error ??
            "Plugin executeCodeViaUI returned an error or timed out.",
        },
      ],
      valueErrors: [],
      createdButFailed: [],
      createdIdByKey: new Map(),
      newCollections: [],
      rollbackFailed: [],
      timedOut,
      stopped: rejected || timedOut,
    };
  }

  const inner = execResult.result ?? execResult;
  const results: any[] = inner.results ?? [];
  let created = 0;
  const errors: ApplyError[] = [];
  const valueErrors: ApplyError[] = [];
  const createdButFailed: Array<{ key: string; variableId: string }> = [];
  for (const r of results) {
    if (r.success) {
      const own: ApplyError[] = (r.valueErrors ?? []).map((e: any) => ({
        phase: "create",
        key: r.key,
        variableId: r.id,
        ...(e.modeId ? { modeId: e.modeId } : {}),
        error: e.error,
      }));
      if ((r.valuesSet ?? 0) > 0) {
        created++;
        valueErrors.push(...own);
        continue;
      }
      // Every planned variable comes from a token with a value, so none set
      // means it holds Figma's defaults: the planner skipped them all, or
      // every write failed. The failed writes follow, as the reason.
      createdButFailed.push({ key: r.key, variableId: r.id });
      errors.push({ phase: "create", key: r.key, variableId: r.id, error: CREATED_WITH_NO_VALUE }, ...own);
    } else if (r.created) {
      // createVariable made it, and a later step threw.
      createdButFailed.push({ key: r.key, variableId: r.id });
      errors.push({ phase: "create", key: r.key, variableId: r.id, error: r.error });
    } else {
      errors.push({ phase: "create", key: r.key, error: r.error });
    }
  }

  return {
    created,
    createdCollections: (inner.createdCollections ?? []).length,
    newCollections: (inner.createdCollections ?? []).map((c: any) => ({
      name: c.name,
      id: c.id,
    })),
    rollbackFailed: (inner.rollbackFailed ?? []).map((c: any) => ({
      name: c.name,
      id: c.id,
      error: c.error,
    })),
    timedOut: false,
    stopped: false,
    failed: results.length - created,
    errors,
    valueErrors,
    createdButFailed,
    // Every variable the script made, failed ones included, so the update
    // phase can alias it.
    createdIdByKey: new Map(Object.entries(inner.createdIds ?? {})),
  };
}

// ============================================================================
// DELETE PHASE — strategy "replace" only
// ============================================================================

/** Each planned delete, with the live variable id when figmaDoc records one. */
export function deleteTargets(
  toDelete: Array<{ path: string }>,
  figmaDoc: TokenDocument,
): Array<{ key: string; variableId?: string }> {
  // Diff key → live Figma variable ID.
  const figmaIdByKey = new Map<string, string>();
  for (const set of figmaDoc.sets) {
    for (const t of set.tokens) {
      const id = t.extensions?.["figma-console-mcp"]?.variableId;
      if (typeof id === "string") {
        figmaIdByKey.set(`${set.name}::${t.path.join(".")}`, id);
      }
    }
  }
  return toDelete.map((entry) => {
    const variableId = figmaIdByKey.get(entry.path);
    return variableId ? { key: entry.path, variableId } : { key: entry.path };
  });
}

/**
 * Delete Figma variables that are absent from the token file. STRICTLY
 * gated by the caller behind strategy "replace" — merge never reaches this.
 * Uses the connector's DELETE_VARIABLE bridge command (the same one behind
 * figma_delete_variable), one call per variable, with per-item error
 * isolation.
 *
 * It stops at the first delete that timed out or got no answer (decision 8),
 * since the plugin may still be working on it: that delete counts as failed,
 * and every later one is listed in notAttempted. A failure the plugin
 * answered, such as a missing variable, doesn't stop it.
 */
export async function applyDeletes(
  connector: any,
  toDelete: Array<{ path: string }>,
  figmaDoc: TokenDocument,
): Promise<{
  deleted: number;
  failed: number;
  errors: ApplyError[];
  timedOut: boolean;
  stopped: boolean;
  notAttempted: Array<{ key: string; variableId?: string }>;
}> {
  const targets = deleteTargets(toDelete, figmaDoc);
  let deleted = 0;
  let failed = 0;
  const errors: ApplyError[] = [];

  for (const [i, { key, variableId }] of targets.entries()) {
    if (!variableId) {
      failed++;
      errors.push({
        phase: "delete",
        key,
        error: "no Figma variable ID recorded for this token — cannot delete",
      });
      continue;
    }
    // The relay answers its own time-out as a failure, so a time-out can
    // arrive either way (see PLUGIN_TIMED_OUT).
    let error: string | undefined;
    let rejected = false;
    try {
      const result = await connector.deleteVariable(variableId);
      if (result && result.success === false) error = String(result.error ?? "delete failed");
    } catch (err) {
      error = rejectionMessage(err);
      rejected = true;
    }
    if (error === undefined) {
      deleted++;
      continue;
    }
    failed++;
    errors.push({ phase: "delete", key, variableId, error });
    const timedOut = PLUGIN_TIMED_OUT.test(error);
    if (rejected || timedOut) {
      return { deleted, failed, errors, timedOut, stopped: true, notAttempted: targets.slice(i + 1) };
    }
  }

  return { deleted, failed, errors, timedOut: false, stopped: false, notAttempted: [] };
}
