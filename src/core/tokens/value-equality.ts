/**
 * Value equality for the import's diff and its three-way compare (#86).
 * The diff, the update payload and the conflict check all use
 * `tokenValueEqual`, so they never disagree about whether a value changed.
 */

import { canonicalizeTokenValueForComparison } from "./dialect.js";

/** Structural equality: order-independent for object keys, ordered for arrays. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return a === b;
  if (typeof a !== "object") return a === b;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, (b as unknown[])[i]));
  }
  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  const aKeys = Object.keys(aObj).sort();
  const bKeys = Object.keys(bObj).sort();
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i++) {
    if (aKeys[i] !== bKeys[i]) return false;
    if (!deepEqual(aObj[aKeys[i]], bObj[bKeys[i]])) return false;
  }
  return true;
}

/**
 * Two token values (`{ literal }` or `{ reference }`) are equal once each is
 * canonicalized (canonicalizeTokenValueForComparison): a DTCG 2025.10 colour
 * object equals its hex string, `{ value: 16, unit: "px" }` equals 16, and
 * the transient rawColor is ignored. An alias equals only the same
 * reference, never a literal.
 */
export function tokenValueEqual(a: unknown, b: unknown): boolean {
  return deepEqual(canonicalizeTokenValueForComparison(a), canonicalizeTokenValueForComparison(b));
}

/** A token's value for `mode`: its own entry only, never one inherited from Object.prototype. */
export function modeValue(values: Record<string, unknown> | undefined, mode: string): unknown {
  return values && Object.prototype.hasOwnProperty.call(values, mode) ? values[mode] : undefined;
}
