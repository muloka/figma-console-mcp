/**
 * The Plugin API script figma_set_fills and figma_set_strokes send through
 * executeCodeViaUI (#43), in place of the plugin's SET_NODE_FILLS and
 * SET_NODE_STROKES commands.
 *
 * Binding a paint again to the variable it's already bound to keeps the colour
 * in the paint passed in, not the variable's (field-notes: "Binding a stroke or
 * fill again to the same variable keeps the colour passed in"), so the script
 * clears the paints before it assigns the new ones. Clearing the strokes also
 * drops the variable bindings on the stroke weights ("`strokes = []` drops the
 * variable bindings on the stroke weights"), so the script reads them first and
 * binds them again after.
 *
 * It runs under documentAccess "dynamic-page": only the async lookups, and
 * Variable objects, never ids, go to setBoundVariable.
 */
import { HEX_TO_RGBA_HELPER, sandboxSafeJson } from "./plugin-script-helpers.js";

export interface PaintInput {
	type: "SOLID";
	color?: string;
	opacity?: number;
	variableId?: string;
}

/** The weight fields a stroke can bind, strokeWeight first so a per-side binding is bound last. */
const STROKE_WEIGHT_FIELDS = ["strokeWeight", "strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight"];

/**
 * Builds the script that replaces a node's fills or strokes. It returns
 * `{ success: true, node: { id, name } }`, and throws an Error with a clear
 * message when it refuses. On an error after it starts changing the node, it
 * puts the old paints back (and, for strokes, the weight bindings) and rethrows.
 */
export function buildSetPaintsScript(args: {
	nodeId: string;
	target: "fills" | "strokes";
	paints: PaintInput[];
	strokeWeight?: number;
}): string {
	const { nodeId, target, paints, strokeWeight } = args;
	const json = (value: unknown) => sandboxSafeJson(JSON.stringify(value));
	const isStrokes = target === "strokes";
	const label = isStrokes ? "Stroke" : "Fill";

	const readWeightBindings = isStrokes
		? `
// Clearing the strokes drops the variable bindings on their weights: read them
// now, as Variable objects, to bind them again after.
const weightBindings = [];
const bound = node.boundVariables || {};
for (const field of ${JSON.stringify(STROKE_WEIGHT_FIELDS)}) {
  const entry = bound[field];
  const alias = Array.isArray(entry) ? entry[0] : entry;
  if (!alias || typeof alias.id !== 'string') continue;
  const variable = await figma.variables.getVariableByIdAsync(alias.id);
  if (variable) weightBindings.push({ field, variable });
}
`
		: "";
	const bindWeights = isStrokes
		? `
  for (const binding of weightBindings) node.setBoundVariable(binding.field, binding.variable);
  if (strokeWeight !== null) node.strokeWeight = strokeWeight;`
		: "";
	const restoreWeights = isStrokes
		? `
  for (const binding of weightBindings) {
    try { node.setBoundVariable(binding.field, binding.variable); } catch (restoreError) {}
  }`
		: "";

	return `const nodeId = ${json(nodeId)};
const inputs = ${json(paints)};
${isStrokes ? `const strokeWeight = ${strokeWeight === undefined ? "null" : json(strokeWeight)};\n` : ""}${HEX_TO_RGBA_HELPER}

const node = await figma.getNodeByIdAsync(nodeId);
if (!node) throw new Error('Node not found: ' + nodeId);
// A deleted node, or one inside a deleted component, still resolves by id.
let ancestor = node.removed ? null : node;
while (ancestor && ancestor.type !== 'DOCUMENT') ancestor = ancestor.parent;
if (!ancestor) throw new Error('Node ' + nodeId + " isn't on a page: it was deleted, or it's inside a component that was deleted.");
if (!(${JSON.stringify(target)} in node)) throw new Error('Node type ' + node.type + ' does not support ${target}');

// Every paint, before anything on the node changes.
const paints = [];
for (const input of inputs) {
  if (input.variableId) {
    const variable = await figma.variables.getVariableByIdAsync(input.variableId);
    if (!variable) {
      throw new Error('${label} variable not found: "' + input.variableId + '". Pass a local variable id from figma_get_variables (e.g. "VariableID:1:23"). Library variables must be imported first via figma_import_library_variable.');
    }
    // color and opacity are ignored: once the paints are cleared, Figma draws the variable's colour at the variable's own alpha.
    const base = { type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: input.opacity ?? 1 };
    paints.push(figma.variables.setBoundVariableForPaint(base, 'color', variable));
  } else {
    const hex = typeof input.color === 'string' ? input.color : '#000000';
    const rgba = hexToRgba(hex);
    const digits = hex.trim().replace(/^#/, '').length;
    // Only a four- or eight-digit hex carries its own alpha, and then it wins.
    const opacity = digits === 4 || digits === 8 ? rgba.a : (input.opacity ?? 1);
    paints.push({ type: 'SOLID', color: { r: rgba.r, g: rgba.g, b: rgba.b }, opacity });
  }
}

const current = node.${target};
const saved = Array.isArray(current) ? current.slice() : current;
${readWeightBindings}
try {
  // Clear first: binding a paint again to the variable it already uses keeps
  // the colour passed in, not the variable's.
  node.${target} = [];
  node.${target} = paints;${bindWeights}
} catch (error) {
  // Put the old paints back. A mixed value (figma.mixed) can't be assigned back.
  try {
    if (Array.isArray(saved)) node.${target} = saved;
  } catch (restoreError) {}${restoreWeights}
  throw error;
}

return { success: true, node: { id: node.id, name: node.name } };`;
}
