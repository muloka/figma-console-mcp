/**
 * Fake node trees and a `lint()` runner for LINT_DESIGN tests.
 * `lint` runs the real handler from code.js against a fake `figma`.
 */
import { DEFAULT_TOKEN_ROLES } from "../../src/core/token-roles";
import { runHandler } from "./plugin-handlers";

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
	componentProperties?: Record<string, unknown>;
	children?: any[];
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
	if (o.description !== undefined) n.description = o.description;
	if (o.componentProperties !== undefined) n.componentProperties = o.componentProperties;
	for (const c of o.children ?? []) {
		c.parent = n;
		n.children.push(c);
	}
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
		...figmaExtra,
	};
	const { tokenRoles, ...rest } = msg;
	const fullMsg: Record<string, unknown> = { nodeId: root.id, rules: ["wcag"], ...rest };
	if (tokenRoles !== null) fullMsg.tokenRoles = tokenRoles === undefined ? DEFAULT_TOKEN_ROLES : tokenRoles;
	const sent = await runHandler("LINT_DESIGN", { msg: fullMsg, figma, sections: ["token-roles", "live-node", "slot-nodes", "component-sets"] });
	const reply = sent[sent.length - 1];
	if (!reply?.success) throw new Error(reply?.error ?? "lint failed");
	const by: Record<string, any[]> = {};
	for (const c of reply.data.categories) by[c.rule] = c.nodes;
	return { data: reply.data, by, figma };
}
