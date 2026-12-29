import { LOOK_UP_NODE_SOURCE } from "./deleted-node-script.js";

/**
 * The script figma_get_selection sends for verbose details. It uses only
 * async lookups and never returns figma.mixed (a symbol the bridge cannot send).
 */
export function buildSelectionDetailsScript(nodeIds: string[]): string {
	return `${LOOK_UP_NODE_SOURCE}var ids = ${JSON.stringify(nodeIds)};
var results = [];
function clean(v) { return v === figma.mixed ? "MIXED" : v; }
for (var i = 0; i < ids.length; i++) {
	var node = await lookUpNode(ids[i]);
	if (!node || isDeletedNode(node)) continue;
	// One that can't be read doesn't hide the others
	try {
		var info = { id: node.id, name: node.name, type: node.type };
		if ('fills' in node) info.fills = clean(node.fills);
		if ('strokes' in node) info.strokes = clean(node.strokes);
		if ('effects' in node) info.effects = clean(node.effects);
		if ('characters' in node) info.characters = clean(node.characters);
		if ('fontSize' in node) info.fontSize = clean(node.fontSize);
		if ('fontName' in node) info.fontName = clean(node.fontName);
		if ('opacity' in node) info.opacity = clean(node.opacity);
		if ('cornerRadius' in node) info.cornerRadius = clean(node.cornerRadius);
		if ('componentProperties' in node) info.componentProperties = clean(node.componentProperties);
		if ('annotations' in node && node.annotations && node.annotations.length > 0) info.annotations = clean(node.annotations);
		results.push(info);
	} catch (error) {}
}
return results;`;
}

/** Maps the EXECUTE_CODE reply to the fields added to the selection reply. */
export function selectionDetailsFields(reply: {
	success?: boolean;
	result?: unknown;
	error?: string;
}): { details: unknown } | { detailsError: string } | {} {
	if (reply.success && reply.result) return { details: reply.result };
	if (reply.success === false) {
		return { detailsError: "Could not fetch detailed properties: " + reply.error };
	}
	return {};
}
