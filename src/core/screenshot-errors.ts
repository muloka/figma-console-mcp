/**
 * Errors from the screenshot tools when the node isn't in the file the call
 * went to. Figma reports a missing node as a connection error after 10 s, and
 * the plugin throws "Node not found" when the lookup resolves null; neither
 * points at the real cause.
 */

/** True for the two errors that mean "this node isn't in the file the call went to". */
export function isNodeNotInFileError(message: string): boolean {
	return (
		message.includes("Unable to establish connection to Figma after") ||
		message.includes("Node not found:")
	);
}

/** The message to return instead, naming the file the call went to and how to reach another one. */
export function nodeNotInFileMessage(args: {
	nodeId: string;
	fileName?: string;
	fileKey?: string;
	fileKeyGiven: boolean;
}): string {
	const { nodeId, fileName, fileKey, fileKeyGiven } = args;
	const which = fileKeyGiven ? "the file you passed" : "the active file";
	const parts: string[] = [];
	if (fileName) parts.push(`"${fileName}"`);
	if (fileKey) parts.push(`(${fileKey})`);
	const where = parts.length ? `${parts.join(" ")}, ${which}` : which;
	if (fileKeyGiven) {
		return `Node ${nodeId} isn't in ${where}. Check the node id, or the fileKey (figma_list_open_files lists the connected files).`;
	}
	return `Node ${nodeId} isn't in ${where}. If it's in another connected file, pass that file's fileKey (figma_list_open_files lists them). Figma reports a missing node as a connection error after 10 seconds, so this is the likely cause.`;
}
