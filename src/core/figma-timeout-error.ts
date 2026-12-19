/**
 * Figma's Plugin API reports a node id that isn't in the file by waiting about
 * 10 s and then throwing "Unable to establish connection to Figma after 10
 * seconds. Please check your internet connection." (seen live from
 * getNodeByIdAsync under documentAccess "dynamic-page"; once, the same lookup
 * resolved null at once instead). Nothing is wrong with the connection, so the
 * server says what the error usually means wherever a plugin reply carries it.
 */

/**
 * The shortest budget, in the plugin, for any command that looks up a node. It
 * sits above Figma's 10.3-10.8 s missing-node wait (FIGMA_MISSING_NODE_WAIT_MS),
 * so Figma's own answer arrives before the time-out does.
 */
export const NODE_LOOKUP_TIMEOUT_MS = 15000;

const FIGMA_TIMEOUT = "Unable to establish connection to Figma after";
const NOTE_START = " This usually isn't the connection:";

/** True for Figma's 10 s "Unable to establish connection" error. */
export function isFigmaTimeoutError(message: string): boolean {
	return message.includes(FIGMA_TIMEOUT);
}

/**
 * Figma's error, followed by what it usually means and the file the command
 * ran in. Other errors, and one that already has the note, are returned as
 * they are.
 */
export function explainFigmaTimeoutError(message: string, file: { fileName?: string; fileKey?: string }): string {
	if (!isFigmaTimeoutError(message) || message.includes(NOTE_START)) return message;
	const where = whereText(file);
	return (
		`${message}${NOTE_START} Figma gives this error when a node id isn't in the file the command ran in${where}.` +
		" Check the ids the command used, and that it went to the file they're in (figma_list_open_files lists the connected files; pass a fileKey where the tool takes one, or use figma_navigate to switch)."
	);
}

/**
 * What a command looks up, when that's known: the node id it names, or, for
 * figma_execute, that its script calls getNodeByIdAsync.
 */
export type NodeLookup = { nodeId: string } | { script: true };

export function nodeLookupOf(method: string, params: Record<string, any>): NodeLookup | undefined {
	for (const key of ["nodeId", "slideId"]) {
		const id = params[key];
		if (typeof id === "string" && id) return { nodeId: id };
	}
	if (method === "EXECUTE_CODE" && typeof params.code === "string" && /getNodeByIdAsync\s*\(/.test(params.code)) {
		return { script: true };
	}
	return undefined;
}

// Figma took 10.3-10.8 s to report a missing node in live checks; a time limit
// shorter than this can run out first, so the command times out instead.
const FIGMA_MISSING_NODE_WAIT_MS = 12000;
// The time-outs the server and the plugin produce: "WebSocket command X timed
// out after Nms", "X request timed out after Nms", "Execution timed out after
// Nms" and "Component request timed out". A script's own "timed out" text
// doesn't match.
const TIMED_OUT = /(?:WebSocket command \S+|request|Execution) timed out(?: after (\d+)ms)?/;
const TIMEOUT_NOTE_MARK = "Figma takes about 10 s to say so";

/** True for a time-out the server or the plugin gave a command (TIMED_OUT). */
export function isCommandTimeout(message: string): boolean {
	return TIMED_OUT.test(message);
}

/**
 * A time-out of a command that looks up a node, when its limit is shorter than
 * Figma's wait, followed by the note that a missing node may be why. Other
 * errors, longer limits, and a message that already has the note are returned
 * as they are.
 */
export function explainShortTimeout(
	message: string,
	lookup: NodeLookup | undefined,
	file: { fileName?: string; fileKey?: string },
): string {
	if (!lookup || message.includes(TIMEOUT_NOTE_MARK)) return message;
	const timedOut = TIMED_OUT.exec(message);
	if (!timedOut || (timedOut[1] && Number(timedOut[1]) >= FIGMA_MISSING_NODE_WAIT_MS)) return message;
	const where = whereText(file);
	// The time-out texts end without a full stop.
	const stop = /[.!?]$/.test(message) ? "" : ".";
	if ("script" in lookup) {
		return (
			`${message}${stop} If the script looks up a node id that isn't in the file it ran in${where}, ${TIMEOUT_NOTE_MARK}, longer than this limit.` +
			` Check the ids the script uses, or run it through figma_execute with a timeout of ${NODE_LOOKUP_TIMEOUT_MS} or more to get Figma's own answer.`
		);
	}
	return (
		`${message}${stop} If node ${lookup.nodeId} isn't in the file the command ran in${where}, ${TIMEOUT_NOTE_MARK}, longer than this command waits.` +
		" Check the node id, and that the command went to the file the node is in (figma_list_open_files lists the connected files; pass a fileKey where the tool takes one, or use figma_navigate to switch)."
	);
}

function whereText(file: { fileName?: string; fileKey?: string }): string {
	const named = [file.fileName && `"${file.fileName}"`, file.fileKey].filter(Boolean).join(", ");
	return named ? ` (${named})` : "";
}
