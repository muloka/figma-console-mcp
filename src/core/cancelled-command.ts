/**
 * The error a command rejects with when its connection to the plugin is
 * replaced, switched to another file or closed while it waits for a reply
 * (#87).
 *
 * Such a command was already sent, so the plugin may have run it: the reply
 * is all that was lost. Running a command that writes again can then apply
 * its changes twice, so each message says the command may have run and to
 * check the file first. None says "so nothing was sent": the not-connected
 * refusal keeps those words for a command that never left the server.
 *
 * Each message starts with the bare reason it replaced, so a client that
 * matched those words still does. Imports only plugin-name.ts, so the tool
 * wrappers can use it without the WebSocket server.
 */

import { PLUGIN_MENU_PATH, PLUGIN_NAME } from "./plugin-name.js";

/** Why a pending command was cancelled: its file's connection was replaced, moved to another file, or closed. */
export type CancelReason = "replaced" | "switched" | "closed";

const CANCEL_REASONS: readonly CancelReason[] = ["replaced", "switched", "closed"];

/** Every cancellation message contains this. */
export const COMMAND_MAY_HAVE_RUN = "while the command was running, so the command may have run.";

/** What a command cancelled for `reason` rejects with. */
export function cancelledCommandMessage(reason: CancelReason): string {
	switch (reason) {
		case "replaced":
			return `Connection replaced by same file reconnection: ${PLUGIN_NAME} connected again from this file while the command was running, so the command may have run. If ${PLUGIN_NAME} is open in more than one window of this file, close it in all but one: two copies take the connection from each other every few seconds. Check the file before running a command that writes again.`;
		case "switched":
			return `Plugin switched files: the ${PLUGIN_NAME} connection moved to another file while the command was running, so the command may have run. Check the file before running a command that writes again.`;
		case "closed":
			return `WebSocket client disconnected: ${PLUGIN_NAME} closed while the command was running, so the command may have run. It didn't reconnect within 5 s: run it again from ${PLUGIN_MENU_PATH}. Check the file before running a command that writes again.`;
	}
}

/** A command cancelled because its connection was replaced, switched or closed: it may have run. */
export class CancelledCommandError extends Error {
	readonly reason: CancelReason;

	constructor(reason: CancelReason) {
		super(cancelledCommandMessage(reason));
		this.name = "CancelledCommandError";
		this.reason = reason;
	}
}

/**
 * True when `text` contains one of the three whole messages, as a tool's
 * error text does when it wraps one. Not the marker alone: the not-connected
 * refusal quotes file names and the fileKey asked for, and either could
 * contain the marker's words.
 */
export function isCancelledCommandMessage(text: string): boolean {
	return CANCEL_REASONS.some((reason) => text.includes(cancelledCommandMessage(reason)));
}
