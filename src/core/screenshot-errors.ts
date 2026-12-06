import { isFigmaTimeoutError } from "./figma-timeout-error.js";

/**
 * Errors from the screenshot tools when the node isn't in the file the call
 * went to. Figma usually reports a missing node as a connection error after
 * 10 s, and the plugin throws "Node not found" when the lookup resolves null;
 * neither points at the real cause.
 */

/** True for the two errors that mean "this node isn't in the file the call went to". */
export function isNodeNotInFileError(message: string): boolean {
	return isFigmaTimeoutError(message) || message.includes("Node not found:");
}

/** The message to return instead, naming the file the call went to and how to reach another one. */
export function nodeNotInFileMessage(args: {
	nodeId: string;
	fileName?: string;
	fileKey?: string;
	fileKeyGiven: boolean;
	/** Figma gave its 10 s connection error, not a quick "Node not found". */
	figmaTimedOut: boolean;
}): string {
	const { nodeId, fileName, fileKey, fileKeyGiven, figmaTimedOut } = args;
	const which = fileKeyGiven ? "the file you passed" : "the active file";
	const parts: string[] = [];
	if (fileName) parts.push(`"${fileName}"`);
	if (fileKey) parts.push(`(${fileKey})`);
	const where = parts.length ? `${parts.join(" ")}, ${which}` : which;
	if (fileKeyGiven) {
		return `Node ${nodeId} isn't in ${where}. Check the node id, or the fileKey (figma_list_open_files lists the connected files).`;
	}
	const message = `Node ${nodeId} isn't in ${where}. Check the node id, or if it's in another connected file, pass that file's fileKey (figma_list_open_files lists them).`;
	return figmaTimedOut
		? `${message} Figma reports a missing node as a connection error after 10 seconds, so this is the likely cause.`
		: message;
}
