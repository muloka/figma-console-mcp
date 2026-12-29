/**
 * The plugin's isDeletedNode (figma-desktop-bridge/code.js, the live-node
 * section), as source text for the scripts the server builds and runs through
 * the plugin. tests/deleted-node-script.test.ts keeps the two equal.
 *
 * It reads `removed` first on the node and on each ancestor, because Figma
 * throws on most other reads of a removed node, `type` and `parent` included.
 * A library component (`remote`) counts as present although it has no parent.
 */
export const IS_DELETED_NODE_SOURCE = `
function isDeletedNode(node) {
  try {
    var n = node;
    while (n) {
      if (n.removed) return true;
      if (n.remote === true) return false;
      if (n.type === 'DOCUMENT') return false;
      n = n.parent;
    }
    return true;
  } catch (e) {
    return false;
  }
}
`;

/**
 * `lookUpNode(id)`, for a script that works on a layer the caller named.
 *
 * After some resets of a slot, until the plugin is closed, Figma's look-up gives a
 * removed node for a layer that's on the canvas, and its search the live one. The
 * plugin's own look-up (lookUpNodeAsync in code.js) keeps the live ones, but a script
 * can't see it: in Figma, a script gets none of the names in code.js. So this asks
 * for each live layer by its ID: the one that gives the same removed node is it.
 */
export const LOOK_UP_NODE_SOURCE = `
async function lookUpNode(id) {
  const node = await figma.getNodeByIdAsync(id);
  const inInstance = node && node.removed && /^I([^;]+);/.exec(id);
  if (!inInstance) return node;
  try {
    const instance = await figma.getNodeByIdAsync(inInstance[1]);
    const types = ['SLICE', 'FRAME', 'GROUP', 'INSTANCE', 'BOOLEAN_OPERATION', 'VECTOR', 'RECTANGLE', 'LINE', 'ELLIPSE', 'POLYGON', 'STAR', 'TEXT', 'SLOT'];
    for (const layer of instance.findAllWithCriteria({ types })) {
      const seen = await figma.getNodeByIdAsync(layer.id);
      if (seen && seen.removed && seen.id === node.id) return layer;
    }
  } catch (error) {}
  return node;
}
`;
