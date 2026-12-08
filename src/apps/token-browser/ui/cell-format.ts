/**
 * How the Token Browser shows and copies a variable's value in a table cell.
 * Pure functions, kept apart from mcp-app.ts so they can be tested without a DOM.
 */
import { isComposedColor } from "../../../core/variable-resolution.js";

/** Format a single table cell value (with optional color swatch). */
export function fmtCell(type: string, value: any, allVars: any[]): string {
	// Handle alias references
	if (isAlias(value)) {
		const target = resolveAlias(value.id, allVars);
		if (target) {
			const name = target.name.split("/").pop() || target.name;
			return `<span class="alias-ref" title="${escAttr(target.name)}">→ ${esc(name)}</span>`;
		}
		return `<span class="alias-ref alias-unresolved" title="Unresolved reference: ${escAttr(String(value.id))}">→ ref</span>`;
	}

	// Composed color ("grey/900 at 50%"): { color, opacity }, opacity a percent.
	// Ported from upstream 7f0d8bfe63; the title names each part in full.
	if (isComposedColor(value)) {
		const part = (p: any, literal: string): { short: string; full: string } => {
			if (!isAlias(p)) return { short: literal, full: literal };
			const target = resolveAlias(p.id, allVars);
			if (!target) return { short: "ref", full: `unresolved ${String(p.id)}` };
			return { short: target.name.split("/").pop() || target.name, full: target.name };
		};
		const color = part(value.color, typeof value.color === "object" && value.color ? colorToHex(value.color) : "?");
		const opacity = part(value.opacity, `${value.opacity}%`);
		return `<span class="alias-ref" title="${escAttr(`Color at an opacity: ${color.full} at ${opacity.full}`)}">→ ${esc(color.short)} · ${esc(opacity.short)}</span>`;
	}

	if (type === "COLOR" && typeof value === "object" && value !== null) {
		const hex = colorToHex(value);
		const rgba = colorToRgba(value);
		return `<span class="swatch" style="background:${rgba}"></span>${esc(hex)}`;
	}

	if (type === "FLOAT") {
		if (typeof value === "number") {
			return esc(Number.isInteger(value) ? String(value) : value.toFixed(2));
		}
		if (typeof value === "object" && value !== null) {
			return esc(JSON.stringify(value));
		}
		return esc(String(value ?? ""));
	}

	if (type === "BOOLEAN") {
		return esc(value ? "true" : "false");
	}

	if (type === "STRING") {
		return esc(String(value ?? ""));
	}

	// Fallback: try to show something useful
	if (typeof value === "object" && value !== null) {
		return esc(JSON.stringify(value));
	}
	return esc(String(value ?? ""));
}

/** Build data-copy and title attributes for click-to-copy on value cells. */
export function copyAttr(type: string, value: any): string {
	if (isAlias(value) || isComposedColor(value)) return "";
	let text: string;
	if (type === "COLOR" && typeof value === "object" && value !== null) {
		text = colorToHex(value);
	} else if (type === "FLOAT" && typeof value === "number") {
		text = Number.isInteger(value) ? String(value) : value.toFixed(2);
	} else if (type === "BOOLEAN") {
		text = value ? "true" : "false";
	} else {
		text = String(value ?? "");
	}
	return `data-copy="${escAttr(text)}" title="Click to copy: ${escAttr(text)}"`;
}

/** Try multiple strategies to resolve an alias ID to a variable object. */
export function resolveAlias(aliasId: string, allVars: any[]): any | null {
	// Strategy 1: exact match on id
	const exact = allVars.find((v: any) => v.id === aliasId);
	if (exact) return exact;

	// Strategy 2: match on key (REST API uses key as id)
	const byKey = allVars.find((v: any) => v.key === aliasId);
	if (byKey) return byKey;

	// Strategy 3: strip "VariableID:" prefix and match numeric suffix
	const numericPart = aliasId.replace(/^VariableID:/, "");
	if (numericPart !== aliasId) {
		const bySuffix = allVars.find(
			(v: any) => v.id?.endsWith(numericPart) || v.key?.endsWith(numericPart),
		);
		if (bySuffix) return bySuffix;
	}

	return null;
}

export function isAlias(value: any): boolean {
	return (
		typeof value === "object" &&
		value !== null &&
		value.type === "VARIABLE_ALIAS" &&
		typeof value.id === "string"
	);
}

export function colorToHex(c: any): string {
	const r = Math.round((c.r || 0) * 255);
	const g = Math.round((c.g || 0) * 255);
	const b = Math.round((c.b || 0) * 255);
	const a = c.a ?? 1;
	if (a < 1) return `rgba(${r},${g},${b},${a.toFixed(2)})`;
	return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`.toUpperCase();
}

export function colorToRgba(c: any): string {
	const r = Math.round((c.r || 0) * 255);
	const g = Math.round((c.g || 0) * 255);
	const b = Math.round((c.b || 0) * 255);
	return `rgba(${r},${g},${b},${c.a ?? 1})`;
}

/** Escape text for an element's content. A missing value is "", as it was with the DOM helper this replaces. */
export function esc(s: string | null | undefined): string {
	return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Escape text for a double- or single-quoted attribute value. */
export function escAttr(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}
