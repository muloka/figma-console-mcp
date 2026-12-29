/**
 * Fake node trees and a `lint()` runner for LINT_DESIGN tests.
 * `lint` runs the command through the whole of code.js, against a fake `figma`.
 */
import { DEFAULT_TOKEN_ROLES } from "../../src/core/token-roles";
import { loadWholePlugin } from "./whole-plugin";

export const hex = (h: string) => {
	const n = parseInt(h.slice(1), 16);
	return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
};

export const solid = (h: string, opacity = 1): any[] => [{ type: "SOLID", visible: true, opacity, color: hex(h) }];

export const bound = (variableId: string, h = "#000000"): any[] => [
	{
		type: "SOLID",
		visible: true,
		opacity: 1,
		color: hex(h),
		boundVariables: { color: { type: "VARIABLE_ALIAS", id: variableId } },
	},
];

let ids = 0;

export interface NodeOptions {
	id?: string;
	type?: string;
	x?: number;
	y?: number;
	w?: number;
	h?: number;
	fills?: any[];
	strokes?: any[];
	strokeWeight?: number;
	effects?: any[];
	visible?: boolean;
	description?: string;
	fontSize?: number;
	fontWeight?: number | symbol;
	componentProperties?: Record<string, unknown>;
	children?: any[];
	/** Any other property, such as `layoutMode`. */
	more?: Record<string, unknown>;
}

export function node(name: string, o: NodeOptions = {}): any {
	const x = o.x ?? 0;
	const y = o.y ?? 0;
	const w = o.w ?? 100;
	const h = o.h ?? 40;
	const n: any = {
		id: o.id ?? `n${++ids}`,
		name,
		type: o.type ?? "FRAME",
		x,
		y,
		width: w,
		height: h,
		absoluteBoundingBox: { x, y, width: w, height: h },
		visible: o.visible ?? true,
		fills: o.fills ?? [],
		strokes: o.strokes ?? [],
		effects: o.effects ?? [],
		children: [],
	};
	if (o.strokeWeight !== undefined) n.strokeWeight = o.strokeWeight;
	for (const field of ["description", "fontSize", "fontWeight"] as const) if (o[field] !== undefined) n[field] = o[field];
	if (o.componentProperties !== undefined) n.componentProperties = o.componentProperties;
	Object.assign(n, o.more);
	for (const c of o.children ?? []) {
		c.parent = n;
		n.children.push(c);
	}
	// Figma's own is the top-left one. A test that needs another sets it.
	if (n.type === "COMPONENT_SET") n.defaultVariant ??= n.children[0];
	if (n.type !== "TEXT") {
		const find = (from: any, cb: (m: any) => boolean): any => {
			for (const c of from.children ?? []) {
				if (cb(c)) return c;
				const deeper = find(c, cb);
				if (deeper) return deeper;
			}
			return null;
		};
		n.findOne = (cb: (m: any) => boolean) => find(n, cb);
	}
	return n;
}

export interface LintMessage {
	rules?: string[];
	maxFindings?: number;
	maxDepth?: number;
	tokenRoles?: unknown;
}

export async function lint(
	root: any,
	msg: LintMessage = {},
	figmaExtra: Record<string, unknown> = {},
): Promise<{ data: any; by: Record<string, any[]>; figma: any }> {
	if (!root.parent) root.parent = { type: "PAGE" };
	const figma: any = {
		currentPage: root,
		getNodeByIdAsync: async () => root,
		getLocalPaintStylesAsync: async () => [],
		getLocalTextStylesAsync: async () => [],
		variables: {
			getLocalVariablesAsync: async () => [],
			getVariableByIdAsync: async () => null,
		},
	};
	const { tokenRoles, ...rest } = msg;
	const fullMsg: Record<string, unknown> = { nodeId: root.id, rules: ["wcag"], ...rest };
	if (tokenRoles !== null) fullMsg.tokenRoles = tokenRoles === undefined ? DEFAULT_TOKEN_ROLES : tokenRoles;
	const plugin = await loadWholePlugin({ figma });
	// The plugin reads the variables once as it starts. What a test passes counts the lint's own reads.
	Object.assign(plugin.figma, figmaExtra);
	await plugin.send({ type: "LINT_DESIGN", requestId: "r1", ...fullMsg });
	const reply = plugin.posted.at(-1);
	if (!reply?.success) throw new Error(reply?.error ?? "lint failed");
	const by: Record<string, any[]> = {};
	for (const c of reply.data.categories) by[c.rule] = c.nodes;
	return { data: reply.data, by, figma: plugin.figma };
}
