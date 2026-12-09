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
