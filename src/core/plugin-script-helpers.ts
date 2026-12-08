/**
 * Pieces shared by the Plugin API scripts the server builds as strings
 * (write-tools.ts, paint-scripts.ts). Kept apart so neither module imports
 * the other's helpers.
 */

/**
 * Shared inline JS helper embedded in batch variable scripts.
 * Validates 3/4/6/8-digit hex strings instead of silently producing NaN channels.
 */
export const HEX_TO_RGBA_HELPER = `function hexToRgba(hex) {
  if (typeof hex !== 'string') throw new Error('Invalid color value: expected hex string, got ' + typeof hex);
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3 || h.length === 4) h = h.split('').map(c => c + c).join('');
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(h)) {
    throw new Error('Invalid hex color: "' + hex + '" (expected #RGB, #RGBA, #RRGGBB, or #RRGGBBAA)');
  }
  return {
    r: parseInt(h.substring(0, 2), 16) / 255,
    g: parseInt(h.substring(2, 4), 16) / 255,
    b: parseInt(h.substring(4, 6), 16) / 255,
    a: h.length === 8 ? parseInt(h.substring(6, 8), 16) / 255 : 1
  };
}`;

/**
 * Rewrite serialized JSON before interpolating it into a Figma plugin script.
 *
 * Figma's plugin sandbox refuses a whole script whose source text matches its
 * import-expression scanner (`/^(.*)\bimport\s*(\(|\/\/|\/\*|<!--|-->)/m`),
 * even inside string literals, and older JS parsers reject raw U+2028/U+2029
 * inside string literals. In JSON, `(` and `import` only ever appear inside
 * string literals and neither is part of an escape sequence, so replacing
 * them with unicode escapes is lossless on parse.
 *
 * Adapted from upstream `sandboxSafeJson` (`src/core/assets/plugin-scripts.ts`).
 */
export function sandboxSafeJson(json: string): string {
	return json
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029")
		.replace(/\(/g, "\\u0028")
		.replace(/import/gi, (m) => (m[0] === "i" ? "\\u0069" : "\\u0049") + m.slice(1));
}
