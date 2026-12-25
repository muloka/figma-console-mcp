import { isPluginTooOldMessage } from "./plugin-minimums.js";

/**
 * The plugin refuses a node that is gone with one of two messages:
 * "Node <id> isn't on a page: it was deleted, or it's inside a component that
 * was deleted." and "Component <id> was deleted, or it's inside a component
 * set that was deleted. ...". Both contain the phrase below. A tool's usual
 * hint ("make sure the node is a TEXT node") would send the person to check a
 * node that no longer exists, so those replies carry no hint.
 */
const DELETED_NODE_PHRASE = "was deleted, or it's inside a component";

export function isDeletedNodeError(message: string): boolean {
	return message.includes(DELETED_NODE_PHRASE);
}

/**
 * The hint, or undefined (which JSON.stringify drops) for a deleted node, and
 * for a command that wasn't sent because the running plugin is too old: that
 * refusal says what to do, and nobody looked at the node.
 */
export function hintUnlessDeleted<T>(message: string, hint: T): T | undefined {
	return isDeletedNodeError(message) || isPluginTooOldMessage(message) ? undefined : hint;
}
