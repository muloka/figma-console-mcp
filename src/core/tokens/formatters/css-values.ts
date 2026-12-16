/**
 * Value rules the CSS-family formatters (css-vars, scss, tailwind-v4) share.
 */

/**
 * Decision 10: a whole, balanced `name(…)` on the trimmed string, with no `;`, `{` or `}`
 * outside quotes. Nested functions and a leading `-` are allowed.
 */
export function isFunctionalExpression(s: string): boolean {
  const t = s.trim();
  const head = /^-?[a-zA-Z][a-zA-Z0-9-]*\(/.exec(t);
  if (!head) return false;
  let depth = 0;
  let quote: string | null = null;
  let closedAt = -1;
  for (let i = head[0].length - 1; i < t.length; i++) {
    const c = t[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === ";" || c === "{" || c === "}") return false;
    else if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0 && closedAt < 0) closedAt = i;
    }
  }
  // Balanced, and the first parenthesis' match is the last character.
  return depth === 0 && quote === null && closedAt === t.length - 1;
}

/**
 * Whether a string value needs CSS quotes: not when it's already quoted, a number with an
 * optional unit, a single identifier, or a functional expression (isFunctionalExpression).
 */
export function needsQuoting(s: string): boolean {
  if (/^["']/.test(s)) return false;
  if (/^[\d.]+([a-z%]+)?$/.test(s)) return false;
  if (/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(s)) return false;
  if (isFunctionalExpression(s)) return false;
  return true;
}

/**
 * CSS for the token values that aren't strings or numbers, or null when there's none:
 *   - type "cubicBezier" with an array of 4 finite numbers → "cubic-bezier(x1, y1, x2, y2)";
 *   - type "duration" with { value: finite number, unit: "ms" | "s" } → `${value}${unit}`.
 */
export function cssValueFor(value: unknown, type: string): string | null {
  if (type === "cubicBezier") {
    if (Array.isArray(value) && value.length === 4 && value.every((n) => typeof n === "number" && Number.isFinite(n))) {
      return `cubic-bezier(${value.join(", ")})`;
    }
    return null;
  }
  if (type === "duration" && value && typeof value === "object" && !Array.isArray(value)) {
    const { value: n, unit } = value as { value?: unknown; unit?: unknown };
    if (typeof n === "number" && Number.isFinite(n) && (unit === "ms" || unit === "s")) return `${n}${unit}`;
  }
  return null;
}
