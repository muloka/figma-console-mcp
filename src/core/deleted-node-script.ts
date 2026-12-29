/**
 * The plugin's isDeletedNode (figma-desktop-bridge/code.js, the live-node
 * section), as source text for the scripts the server builds and runs through
 * the plugin. tests/deleted-node-script.test.ts keeps the two equal.
 *
 * It reads `removed` first on the node and on each ancestor, because Figma
 * throws on most other reads of a removed node, `type` and `parent` included.
 * A library component (`remote`) counts as present although it has no parent.
 * The plugin's own asks `parentOf(n)`, which a script can't see, for `n.parent`.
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
 *
 * Such a layer can't always say what it's in, and neither can one inside it that
 * doesn't read as removed. So whether a layer was deleted along with its component is
 * asked of the instance, and a deleted instance is given for it: the caller checks
 * what it gets with `isDeletedNode`, which comes with it.
 */
export const LOOK_UP_NODE_SOURCE = `${IS_DELETED_NODE_SOURCE}
async function lookUpNode(id) {
  const node = await figma.getNodeByIdAsync(id);
  const inInstance = node && /^I([^;]+);/.exec(id);
  if (!inInstance) return node;
  try {
    const instance = await figma.getNodeByIdAsync(inInstance[1]);
    if (instance && isDeletedNode(instance)) return instance;
    if (!node.removed) return node;
    const types = ['SLICE', 'FRAME', 'GROUP', 'INSTANCE', 'BOOLEAN_OPERATION', 'VECTOR', 'RECTANGLE', 'LINE', 'ELLIPSE', 'POLYGON', 'STAR', 'TEXT', 'SLOT'];
    const layers = instance.findAllWithCriteria({ types });
    const same = layers.find((layer) => layer.id === id);
    if (same) return same;
    const seen = await Promise.all(layers.map((layer) => figma.getNodeByIdAsync(layer.id)));
    const at = seen.findIndex((other) => other && other.removed && other.id === node.id);
    if (at !== -1) return layers[at];
  } catch (error) {}
  return node;
}
`;
