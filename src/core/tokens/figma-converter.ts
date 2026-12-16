/**
 * Convert Figma's variables API response into our canonical TokenDocument.
 *
 * Input: the shape produced by `formatVariables()` in src/core/figma-api.ts
 * (an object with `collections` and `variables` arrays, matching either the
 * REST API's response or the Desktop Bridge plugin's `getLocalVariablesAsync`
 * normalized payload).
 *
 * Output: a TokenDocument with one TokenSet per collection, paths derived
 * from Figma variable names (slash-separated → path arrays), values
 * normalized to our TokenValue shape, and Figma IDs preserved in
 * $extensions["figma-console-mcp"] for round-trip non-destructiveness.
 */

import type {
  FigmaMcpExtensions,
  Token,
  TokenDocument,
  TokenSet,
  TokenType,
  TokenValue,
} from "./types.js";
import { slugifySetName } from "./alias-resolver.js";
import { stripRawColorFromValues } from "./dialect.js";
import { composedOpacityVariableIds, isOpacityVariable, nameSaysOpacity } from "./opacity.js";
import {
  buildResolveContext,
  isComposedColor,
  resolveVariableValue,
  type ResolveContext,
} from "../variable-resolution.js";

/**
 * Shape of Figma's variable collection as returned by formatVariables(). We
 * use a narrow structural type rather than importing the existing `any`
 * shape from figma-api.ts.
 */
interface FigmaCollection {
  id: string;
  name: string;
  key?: string;
  modes: Array<{ modeId: string; name: string }>;
  defaultModeId?: string;
  variableIds: string[];
}

interface FigmaVariable {
  id: string;
  name: string; // Slash-separated, e.g. "color/primary"
  key?: string;
  resolvedType: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN" | "TIMING" | "EASING";
  variableCollectionId: string;
  description?: string;
  scopes?: string[];
  /** Per-platform code syntax (WEB / ANDROID / iOS → string). */
  codeSyntax?: Record<string, string>;
  /**
   * Per-mode values. Each value is either a literal or a `{ type: "VARIABLE_ALIAS", id }`
   * pointing at another variable.
   */
  valuesByMode: Record<string, FigmaValue>;
}

/**
 * EASING variable value. Current Figma returns MotionEasing: `{ type,
 * easingFunctionCubicBezier: {x1,y1,x2,y2} }` for bezier types (named ones like
 * EASE_OUT included), `{ type, easingFunctionSpring: {bounce} }` for springs, and
 * `{ type: "HOLD" }`. Older builds returned `{ easingType, bezierValues | springValues }`;
 * both are read.
 */
interface FigmaEasingValue {
  type?: string;
  easingFunctionCubicBezier?: { x1: number; y1: number; x2: number; y2: number };
  easingFunctionSpring?: { bounce: number };
  easingType?: string;
  bezierValues?: { p1x: number; p1y: number; p2x: number; p2y: number };
  springValues?: { mass?: number; stiffness?: number; damping?: number };
}

/**
 * Figma stores motion numbers as 32-bit floats (0.2 reads back as 0.20000000298). Round so an
 * exported value equals what the token file wrote, or every import would see a change.
 */
const roundMotion = (n: number): number => Math.round(n * 10000) / 10000;

type FigmaValue =
  | { r: number; g: number; b: number; a?: number } // COLOR
  | ComposedColor // COLOR: a colour at an opacity
  | number // FLOAT, TIMING (seconds)
  | string // STRING
  | boolean // BOOLEAN
  | FigmaEasingValue // EASING
  | VariableAlias;

interface VariableAlias {
  type: "VARIABLE_ALIAS";
  id: string;
}

/** A composed colour: each part is a literal or a variable alias. */
type ComposedColor = { color: unknown; opacity: unknown };

/** A composed colour's parts, as written in `$extensions["figma-console-mcp"].composed`. */
type ComposedParts = NonNullable<FigmaMcpExtensions["composed"]>[string];

export interface FigmaVariablesPayload {
  collections: FigmaCollection[];
  variables: FigmaVariable[];
}

export interface ConvertOptions {
  /** Figma file key. Stored in document metadata. */
  figmaFileKey?: string;
  /** ISO timestamp to stamp the exportedAt field. Defaults to now. */
  exportedAt?: string;
  /** MCP version string. */
  mcpVersion?: string;
  /** Filter to specific collection IDs. Undefined or empty means all. */
  collectionIds?: string[];
  /** Filter to specific mode names. Undefined means all. */
  modes?: string[] | "all";
  /** Optional prefix that gets stripped from variable names on conversion. */
  stripPrefix?: string;
}

export interface ConvertResult {
  document: TokenDocument;
  warnings: string[];
}

/**
 * Convert a Figma variables payload to our canonical TokenDocument.
 */
export function convertFigmaVariablesToDocument(
  payload: FigmaVariablesPayload,
  opts: ConvertOptions = {},
): ConvertResult {
  const warnings: string[] = [];

  // Build a variable index for alias resolution: variableId → variable
  const variableById = new Map<string, FigmaVariable>();
  for (const v of payload.variables) variableById.set(v.id, v);

  // Collection name lookup — alias references must carry the owning set so
  // same-path tokens across collections don't misresolve (and so emitted
  // DTCG references point at the actual set group in the output tree).
  // Built over ALL collections (not just the filtered ones) because an
  // alias can target a variable in a collection outside the export scope.
  const collectionNameById = new Map<string, string>();
  for (const c of payload.collections) collectionNameById.set(c.id, c.name);

  // Composed colours export the colour Figma draws, resolved over the whole
  // file (an alias can leave the export scope) with no pinned modes.
  const resolveCtx = buildResolveContext(payload.variables, payload.collections);

  // Over every variable in the file, so a colour in a collection the export
  // leaves out still makes its opacity part a number.
  const composedOpacityIds = composedOpacityVariableIds(payload.variables);

  // Filter collections per scope.
  const wantedCollections = opts.collectionIds?.length
    ? payload.collections.filter((c) => opts.collectionIds!.includes(c.id))
    : payload.collections;

  const sets: TokenSet[] = wantedCollections.map((collection) =>
    convertCollection(
      collection,
      payload.variables,
      variableById,
      collectionNameById,
      resolveCtx,
      composedOpacityIds,
      opts,
      warnings,
    ),
  );

  return {
    document: {
      sets,
      meta: {
        figmaFileKey: opts.figmaFileKey,
        exportedAt: opts.exportedAt ?? new Date().toISOString(),
        mcpVersion: opts.mcpVersion,
      },
    },
    warnings,
  };
}

function convertCollection(
  collection: FigmaCollection,
  allVariables: FigmaVariable[],
  variableById: Map<string, FigmaVariable>,
  collectionNameById: Map<string, string>,
  resolveCtx: ResolveContext,
  composedOpacityIds: ReadonlySet<string>,
  opts: ConvertOptions,
  warnings: string[],
): TokenSet {
  // Mode filter: keep only modes the caller wants, intersected with what
  // the collection actually has.
  const wantedModes =
    !opts.modes || opts.modes === "all"
      ? collection.modes
      : collection.modes.filter((m) => (opts.modes as string[]).includes(m.name));

  // Variables in this collection.
  const collectionVars = allVariables.filter(
    (v) => v.variableCollectionId === collection.id,
  );

  const tokens: Token[] = collectionVars.map((variable) =>
    convertVariable(
      variable,
      wantedModes,
      variableById,
      collectionNameById,
      resolveCtx,
      composedOpacityIds,
      opts,
      warnings,
    ),
  );

  return {
    name: collection.name,
    modes: wantedModes.map((m) => m.name),
    tokens,
    meta: {
      figmaCollectionId: collection.id,
    },
  };
}

/**
 * Derive a variable's token path from its Figma name. Strips the configured
 * prefix, splits on "/", and for TIMING/EASING variables drops the trailing
 * type segment Figma appends to Config-2026 motion variables (e.g.
 * "motion/duration/quick/Timing" → ["motion", "duration", "quick"]).
 */
function variableTokenPath(
  variable: FigmaVariable,
  opts: ConvertOptions,
): { path: string[]; strippedTypeSuffix: boolean } {
  let name = variable.name;
  if (opts.stripPrefix && name.startsWith(opts.stripPrefix)) {
    name = name.slice(opts.stripPrefix.length);
  }
  const segments = name.split("/").filter(Boolean);
  let strippedTypeSuffix = false;
  if (
    (variable.resolvedType === "TIMING" || variable.resolvedType === "EASING") &&
    segments.length > 1 &&
    /^(timing|easing)$/i.test(segments[segments.length - 1])
  ) {
    segments.pop();
    strippedTypeSuffix = true;
  }
  return { path: segments, strippedTypeSuffix };
}

function convertVariable(
  variable: FigmaVariable,
  wantedModes: Array<{ modeId: string; name: string }>,
  variableById: Map<string, FigmaVariable>,
  collectionNameById: Map<string, string>,
  resolveCtx: ResolveContext,
  composedOpacityIds: ReadonlySet<string>,
  opts: ConvertOptions,
  warnings: string[],
): Token {
  // Derive the hierarchical path from the Figma variable name. Figma uses
  // slashes to indicate grouping: "color/brand/primary" → ["color", "brand", "primary"].
  const { path, strippedTypeSuffix } = variableTokenPath(variable, opts);

  // Map resolvedType to TokenType.
  const isOpacity = isOpacityVariable({
    resolvedType: variable.resolvedType,
    name: variable.name,
    scopes: variable.scopes,
    composedOpacityPart: composedOpacityIds.has(variable.id),
  });
  const type = mapResolvedType(variable.resolvedType, variable.name, isOpacity, warnings);

  // Convert each (mode → value) pair to our TokenValue shape, filtered by
  // the wanted modes. Spring easings and composed colours can't be expressed
  // in DTCG — their parameters get stashed per-mode in the token's extensions.
  const values: Record<string, TokenValue> = {};
  const springByMode: Record<string, unknown> = {};
  const composedByMode: Record<string, ComposedParts> = {};
  for (const mode of wantedModes) {
    const rawValue = variable.valuesByMode[mode.modeId];
    if (rawValue === undefined) {
      warnings.push(
        `Variable "${variable.name}" has no value for mode "${mode.name}" (${mode.modeId}); skipping that mode.`,
      );
      continue;
    }
    values[mode.name] = convertValue(
      rawValue,
      variable,
      mode,
      variableById,
      collectionNameById,
      resolveCtx,
      opts,
      warnings,
      (spring) => {
        springByMode[mode.name] = spring;
      },
      (composed) => {
        composedByMode[mode.name] = composed;
      },
    );
  }

  const scopes = exportedScopes(variable.scopes);
  return {
    path,
    type,
    description: variable.description || undefined,
    values,
    extensions: {
      "figma-console-mcp": {
        variableId: variable.id,
        collectionId: variable.variableCollectionId,
        // The Figma-native type is what import needs to decide writability
        // — TIMING/EASING variables cannot be written via the Plugin API,
        // and FLOAT variables whose token type is "duration" (name-inferred)
        // must NOT be mistaken for TIMING.
        figmaResolvedType: variable.resolvedType,
        // Preserve the original variable name when the token path dropped
        // the trailing "Timing"/"Easing" segment, so round-trip can
        // reconstruct it.
        ...(strippedTypeSuffix ? { figmaName: variable.name } : {}),
        ...(Object.keys(springByMode).length > 0 ? { spring: springByMode } : {}),
        ...(Object.keys(composedByMode).length > 0 ? { composed: composedByMode } : {}),
        // Scopes: stash only when NON-default. ["ALL_SCOPES"] (Figma's
        // default) and an absent field are omitted so pre-existing exports
        // stay byte-identical. [] isn't the default: it shows the variable
        // in no picker, so it's written as [] (#72). codeSyntax: stash only
        // when non-empty, same reasoning.
        ...(scopes !== undefined ? { scopes } : {}),
        ...(variable.codeSyntax && Object.keys(variable.codeSyntax).length > 0
          ? { codeSyntax: { ...variable.codeSyntax } }
          : {}),
        lastSyncedAt: new Date().toISOString(),
        // We snapshot the synced value so future merge calls can detect
        // two-sided conflicts. rawColor is transient render-time data and
        // must not leak into serialized extensions (legacy output stays
        // byte-identical).
        lastSyncedValue: stripRawColorFromValues({ ...values }),
      },
    },
  };
}

/**
 * The scopes export writes: undefined for absent and ["ALL_SCOPES"]; otherwise a copy, [] included.
 * `[]` shows the variable in no picker, so it isn't the default (#72).
 */
function exportedScopes(scopes: string[] | undefined): string[] | undefined {
  if (!Array.isArray(scopes)) return undefined;
  if (scopes.length === 1 && scopes[0] === "ALL_SCOPES") return undefined;
  return [...scopes];
}

function mapResolvedType(
  resolvedType: FigmaVariable["resolvedType"],
  variableName: string,
  isOpacity: boolean,
  warnings: string[],
): TokenType {
  switch (resolvedType) {
    case "COLOR":
      return "color";
    case "FLOAT":
      // Figma FLOAT covers numbers and dimensions. The opacity rule says
      // which are opacities; the name decides among the rest.
      return inferFloatType(variableName, isOpacity);
    case "STRING":
      return inferStringType(variableName);
    case "BOOLEAN":
      return "boolean";
    case "TIMING":
      // Config-2026 motion duration variables — plain numbers in SECONDS.
      return "duration";
    case "EASING":
      // Config-2026 easing variables — bezier (or spring) curve objects.
      return "cubicBezier";
    default: {
      const _exhaustive: never = resolvedType;
      warnings.push(
        `Unknown resolvedType "${_exhaustive}" for variable "${variableName}"; treating as string.`,
      );
      return "string";
    }
  }
}

function inferFloatType(variableName: string, isOpacity: boolean): TokenType {
  // An opacity keeps Figma's percent as a plain number, never px.
  if (isOpacity) return "number";
  // A name that says opacity, but whose scopes make it no opacity: a dimension.
  if (nameSaysOpacity(variableName)) return "dimension";
  const lower = variableName.toLowerCase();
  if (lower.includes("font-weight") || lower.includes("weight"))
    return "fontWeight";
  if (lower.includes("duration") || lower.includes("delay"))
    return "duration";
  // Default: treat numeric variables as dimensions (px values).
  return "dimension";
}

function inferStringType(variableName: string): TokenType {
  const lower = variableName.toLowerCase();
  if (lower.includes("font-family") || lower.includes("font/family"))
    return "fontFamily";
  return "string";
}

function convertValue(
  rawValue: FigmaValue,
  variable: FigmaVariable,
  mode: { modeId: string; name: string },
  variableById: Map<string, FigmaVariable>,
  collectionNameById: Map<string, string>,
  resolveCtx: ResolveContext,
  opts: ConvertOptions,
  warnings: string[],
  onSpring: (spring: Record<string, unknown>) => void,
  onComposed: (composed: ComposedParts) => void,
): TokenValue {
  const resolvedType = variable.resolvedType;
  const modeName = mode.name;

  // Alias references: convert variable ID → path-based reference for DTCG.
  const referenceTo = (aliasId: string): string => {
    const target = variableById.get(aliasId);
    if (!target) {
      // Cross-library alias — target is in a published library this file
      // consumes, not in the local variable set. Preserve the original
      // Figma variable ID in the reference syntax so round-trip can
      // recover it AND formatters can detect this is unresolvable (vs a
      // genuine local-path alias).
      warnings.push(
        `Alias to unknown variable ID ${aliasId} (likely a cross-library reference). Original ID preserved in reference for round-trip.`,
      );
      return `{__library:${aliasId}}`;
    }
    // The DTCG alias path uses dots, QUALIFIED by the target's set group
    // (`{<set-slug>.color.brand.primary}`). The set qualifier does two
    // jobs: (1) same-path tokens in different collections resolve to the
    // right target instead of "whichever set was indexed last", and
    // (2) the emitted DTCG reference points at the actual location in the
    // output tree (tokens nest under the slugified set group), so
    // external DTCG tools like Style Dictionary v4 can resolve it.
    const targetPath = variableTokenPath(target, opts).path;
    const dotPath = targetPath.join(".");
    const targetCollectionName = collectionNameById.get(
      target.variableCollectionId,
    );
    if (!targetCollectionName) {
      warnings.push(
        `Alias target "${target.name}" belongs to unknown collection ${target.variableCollectionId} — emitting an unqualified reference.`,
      );
      return `{${dotPath}}`;
    }
    return `{${slugifySetName(targetCollectionName)}.${dotPath}}`;
  };
  if (isVariableAlias(rawValue)) {
    return { reference: referenceTo(rawValue.id) };
  }

  // Literal values per type.
  if (resolvedType === "COLOR") {
    const literal = colorLiteral(rawValue);
    if (literal) return literal;
    if (isComposedColor(rawValue)) {
      // DTCG can't reference a colour at an opacity, so $value is the colour
      // Figma draws in this mode, and the parts go in the extension. Each part
      // is formatted once: a library alias's reference warns as it's built.
      const color: TokenValue = isVariableAlias(rawValue.color)
        ? { reference: referenceTo(rawValue.color.id) }
        : (colorLiteral(rawValue.color) ?? { literal: String(rawValue.color) });
      const opacity = isVariableAlias(rawValue.opacity)
        ? referenceTo(rawValue.opacity.id)
        : Number(rawValue.opacity);
      onComposed({ color: color.reference ?? String(color.literal), opacity });

      const resolved = resolveVariableValue(variable, mode.modeId, resolveCtx);
      const flat: TokenValue | null =
        typeof resolved.value === "string" && resolved.rgba
          ? { literal: resolved.value, rawColor: resolved.rgba }
          : null;
      const where = `Composed colour "${variable.name}" (mode "${modeName}")`;
      const composition = `The composition is in $extensions["figma-console-mcp"].composed.`;
      warnings.push(
        flat
          ? `${where} exported as a flat colour; DTCG can't reference a colour at an opacity. ${composition}` +
              (resolved.defaulted ? " A part was read in another collection's default mode." : "")
          : `${where} couldn't be resolved to a flat colour${resolved.reason ? ` (${resolved.reason})` : ""}, so $value is its colour part. ${composition} The opacity isn't part of $value.`,
      );
      // With no flat colour (a part that isn't in the file), $value is the
      // colour part as formatted above.
      return flat ?? color;
    }
    warnings.push(`COLOR value isn't an RGB object: ${JSON.stringify(rawValue)}`);
    return { literal: String(rawValue) };
  }
  if (resolvedType === "FLOAT") {
    return { literal: typeof rawValue === "number" ? rawValue : Number(rawValue) };
  }
  if (resolvedType === "BOOLEAN") {
    return { literal: Boolean(rawValue) };
  }
  if (resolvedType === "TIMING") {
    // Figma TIMING values are plain numbers in SECONDS. DTCG duration uses
    // the structured `{ value, unit }` form — emit milliseconds.
    if (typeof rawValue === "number") {
      return { literal: { value: Math.round(rawValue * 1000 * 1000) / 1000, unit: "ms" } };
    }
    warnings.push(
      `TIMING value for "${variable.name}" (mode "${modeName}") isn't a number: ${JSON.stringify(rawValue)} — emitting as string.`,
    );
    return { literal: String(rawValue) };
  }
  if (resolvedType === "EASING") {
    const easing = rawValue as FigmaEasingValue;
    const cb = easing?.easingFunctionCubicBezier;
    if (cb && [cb.x1, cb.y1, cb.x2, cb.y2].every((n) => typeof n === "number" && Number.isFinite(n))) {
      // DTCG cubicBezier: [x1, y1, x2, y2]. Named bezier types (EASE_OUT…) carry their curve too.
      return { literal: [cb.x1, cb.y1, cb.x2, cb.y2].map(roundMotion) };
    }
    if (easing && typeof easing === "object" && (easing.easingFunctionSpring || easing.type === "HOLD")) {
      // Springs and HOLD have no cubic-bezier form. Emit a standard "ease" curve as an
      // approximation and keep the exact easing in $extensions.
      const kind = easing.type === "HOLD" ? "a hold (step)" : `a spring (${easing.type})`;
      warnings.push(
        `EASING variable "${variable.name}" (mode "${modeName}") is ${kind} — DTCG cubicBezier cannot represent it. Emitted a fallback cubicBezier; the exact easing is preserved in $extensions["figma-console-mcp"].spring.`,
      );
      onSpring({
        easingType: easing.type,
        ...(typeof easing.easingFunctionSpring?.bounce === "number" && Number.isFinite(easing.easingFunctionSpring.bounce)
          ? { bounce: roundMotion(easing.easingFunctionSpring.bounce) }
          : {}),
      });
      return { literal: easing.type === "HOLD" ? [0, 0, 1, 1] : [0.25, 0.1, 0.25, 1.0] };
    }
    const b = easing?.bezierValues;
    if (
      b &&
      typeof b.p1x === "number" &&
      typeof b.p1y === "number" &&
      typeof b.p2x === "number" &&
      typeof b.p2y === "number"
    ) {
      // DTCG cubicBezier: [p1x, p1y, p2x, p2y].
      return { literal: [b.p1x, b.p1y, b.p2x, b.p2y] };
    }
    if (easing && typeof easing === "object" && easing.springValues) {
      // Spring easings have no bezier representation — DTCG cannot express
      // springs. Emit a standard "ease" bezier as a usable approximation
      // and preserve the spring parameters in the token's
      // figma-console-mcp extensions for round-trip.
      warnings.push(
        `EASING variable "${variable.name}" (mode "${modeName}") is a spring (${easing.easingType ?? "unknown type"}) — DTCG cannot represent springs. Emitted a fallback cubicBezier; spring parameters preserved in $extensions["figma-console-mcp"].spring.`,
      );
      onSpring({
        easingType: easing.easingType,
        springValues: easing.springValues,
      });
      return { literal: [0.25, 0.1, 0.25, 1.0] };
    }
    warnings.push(
      `EASING value for "${variable.name}" (mode "${modeName}") has no usable easingFunctionCubicBezier, bezierValues or springValues: ${JSON.stringify(rawValue)} — emitting as string.`,
    );
    return { literal: String(rawValue) };
  }
  // STRING and fallthrough.
  return { literal: typeof rawValue === "string" ? rawValue : String(rawValue) };
}

/**
 * A literal colour, or null when `value` isn't an RGB object. The hex string
 * stays the literal (legacy dialect + back-compat), but we also carry the raw
 * full-precision floats so the 2025.10 dialect can emit `components` without
 * round-tripping through 8-bit hex. `rawColor` is transient — see
 * TokenValue.rawColor in types.ts.
 */
function colorLiteral(value: unknown): TokenValue | null {
  if (typeof value !== "object" || value === null || !("r" in value)) return null;
  const c = value as { r: number; g: number; b: number; a?: number };
  return {
    literal: rgbaToHex(c),
    rawColor: { r: c.r, g: c.g, b: c.b, a: c.a ?? 1 },
  };
}

function isVariableAlias(value: unknown): value is VariableAlias {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    (value as { type: string }).type === "VARIABLE_ALIAS"
  );
}

/**
 * Convert Figma's `{r, g, b, a}` floats (0–1 range) to a hex string. Returns
 * `#RRGGBB` when alpha is 1 (or absent), `#RRGGBBAA` when alpha < 1.
 */
function rgbaToHex(rgba: { r: number; g: number; b: number; a?: number }): string {
  const r = clampByte(rgba.r);
  const g = clampByte(rgba.g);
  const b = clampByte(rgba.b);
  const a = rgba.a ?? 1;

  const hex = `#${byteToHex(r)}${byteToHex(g)}${byteToHex(b)}`;
  if (a >= 1) return hex;
  return `${hex}${byteToHex(clampByte(a))}`;
}

function clampByte(f: number): number {
  return Math.max(0, Math.min(255, Math.round(f * 255)));
}

function byteToHex(byte: number): string {
  return byte.toString(16).padStart(2, "0").toUpperCase();
}
