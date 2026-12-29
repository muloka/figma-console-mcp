/**
 * Notes for `figma_execute` replies: say what the result lost on its way out of
 * the plugin, and say when a "failed" script had in fact run to the end.
 */

/** The plugin's EXECUTE_CODE reply, as executeCodeViaUI returns it. */
export interface ExecuteReply {
	success?: boolean;
	result?: unknown;
	error?: string;
	resultAnalysis?: { warning?: string | null; [k: string]: unknown };
	[k: string]: unknown;
}

const MAX_VISITS = 5000;
const MAX_DEPTH = 64;
const MAX_PATHS = 5;

const FIGMA_ID =
	/^(?:I?\d+:\d+(?:;\d+:\d+)*|VariableID:\S+|VariableCollectionId:\S+|S:\S+)$/;

const EMPTY_OBJECT_WARNING =
	"Code returned an empty object. The operation may not have found what it was looking for.";
const MAP_NOTE =
	" A Map, Set or Date also arrives as {}: convert it first, e.g. Object.fromEntries(map) or date.toISOString().";

const UNWRAP_ERROR = /in postMessage: Cannot unwrap (symbol|function)/;
const SCRIPT_RAN_HINT =
	"The script ran to completion, so any changes it made are already in the file. Only sending its return value failed: it contains figma.mixed (a symbol) or a function. Don't run the script again. Return plain values instead, and compare a property with figma.mixed before returning it.";

function isPlainObject(v: unknown): v is Record<string, unknown> {
	if (typeof v !== "object" || v === null) return false;
	const proto = Object.getPrototypeOf(v);
	return proto === Object.prototype || proto === null;
}

function isStripped(v: unknown): boolean {
	if (!isPlainObject(v)) return false;
	const keys = Object.keys(v);
	return (
		keys.length === 1 &&
		keys[0] === "id" &&
		typeof v.id === "string" &&
		FIGMA_ID.test(v.id)
	);
}

/** Depth-first, bounded by visit count and depth; never recurses. */
function findStripped(root: unknown): {
	count: number;
	paths: string[];
	truncated: boolean;
} {
	let count = 0;
	let truncated = false;
	const paths: string[] = [];
	const stack: Array<{ value: unknown; path: string; depth: number }> = [
		{ value: root, path: "result", depth: 0 },
	];
	let visits = 0;
	while (stack.length > 0 && visits < MAX_VISITS) {
		const { value, path, depth } = stack.pop()!;
		visits++;
		if (typeof value !== "object" || value === null) continue;
		if (isStripped(value)) {
			count++;
			if (paths.length < MAX_PATHS) paths.push(path);
			continue;
		}
		if (depth >= MAX_DEPTH) continue;
		if (Array.isArray(value)) {
			// Push in reverse so children pop in order; stop early once the visit budget can't reach them.
			const n = Math.min(value.length, MAX_VISITS - visits);
			if (n < value.length) truncated = true;
			for (let i = n - 1; i >= 0; i--) {
				stack.push({ value: value[i], path: `${path}[${i}]`, depth: depth + 1 });
			}
		} else if (isPlainObject(value)) {
			const keys = Object.keys(value);
			const n = Math.min(keys.length, MAX_VISITS - visits);
			if (n < keys.length) truncated = true;
			for (let i = n - 1; i >= 0; i--) {
				stack.push({
					value: value[keys[i]],
					path: `${path}.${keys[i]}`,
					depth: depth + 1,
				});
			}
		}
	}
	if (stack.length > 0) truncated = true;
	return { count, paths, truncated };
}

interface Found {
	count: number;
	paths: string[];
	truncated: boolean;
}

/** Where the plugin saw a node, page, style or variable (plugin revision 5). Older ones don't say. */
function figmaValues(analysis: ExecuteReply["resultAnalysis"]): Found | undefined {
	const marks = analysis?.figmaValues as Partial<Found> | undefined;
	return typeof marks?.count === "number" && Array.isArray(marks.paths) ? { count: marks.count, paths: marks.paths, truncated: marks.truncated === true } : undefined;
}

/** Returns a copy with notes added, and without the plugin's own marks (`figmaValues`). Nothing else is removed or rewritten. */
export function reviewExecuteReply(reply: ExecuteReply): ExecuteReply & {
	scriptRan?: true;
	hint?: string;
} {
	const out: ExecuteReply & { scriptRan?: true; hint?: string } = { ...reply };

	if (reply.success === true) {
		const analysis = reply.resultAnalysis;
		if (analysis && analysis.warning === EMPTY_OBJECT_WARNING) {
			out.resultAnalysis = { ...analysis, warning: analysis.warning + MAP_NOTE };
		}
		const marks = figmaValues(analysis);
		const { count, paths, truncated } = marks ?? findStripped(reply.result);
		if (marks) {
			const { figmaValues: _, ...rest } = (out.resultAnalysis ?? {}) as Record<string, unknown>;
			out.resultAnalysis = rest;
		}
		if (count > 0) {
			const base = out.resultAnalysis ?? analysis ?? {};
			const lead = truncated ? `At least ${count}` : `${count}`;
			const sentence = `${lead} value(s) came back as { id } only (at ${paths.join(", ")}). Figma nodes, pages, variables and styles can't be returned whole, so if you returned one, return the fields you need instead, e.g. { id: n.id, name: n.name, type: n.type }. The script has already run, so don't run it again to get them: look the id up instead, e.g. await figma.getNodeByIdAsync(id).`;
			out.resultAnalysis = {
				...base,
				warning: base.warning ? `${base.warning} ${sentence}` : sentence,
				strippedValues: { count, paths },
			};
		}
	} else if (reply.success === false && typeof reply.error === "string") {
		if (UNWRAP_ERROR.test(reply.error)) {
			out.scriptRan = true;
			out.hint = SCRIPT_RAN_HINT;
		}
	}
	return out;
}
