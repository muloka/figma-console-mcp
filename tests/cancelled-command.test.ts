/**
 * The messages a command cancelled by a replaced, switched or closed
 * connection rejects with (#87): each keeps its old reason as its first
 * words, says the command may have run, and says what to do.
 */

import {
	COMMAND_MAY_HAVE_RUN,
	CancelledCommandError,
	cancelledCommandMessage,
	isCancelledCommandMessage,
	type CancelReason,
} from "../src/core/cancelled-command";
import { PLUGIN_MENU_PATH } from "../src/core/plugin-name";
import { FigmaWebSocketServer } from "../src/core/websocket-server";

const BARE_REASONS = [
	"Connection replaced by same file reconnection",
	"Plugin switched files",
	"WebSocket client disconnected",
];

const REASONS: Array<[CancelReason, string]> = [
	["replaced", "Connection replaced by same file reconnection: "],
	["switched", "Plugin switched files: "],
	["closed", "WebSocket client disconnected: "],
];

// Built, never started: it only words the not-connected refusal.
const notConnected = (fileKey: string) =>
	new FigmaWebSocketServer({ port: 0 }).targetNotConnectedMessage(fileKey);

describe.each(REASONS)("cancelledCommandMessage(%p)", (reason, prefix) => {
	const message = cancelledCommandMessage(reason);

	it("starts with the old reason", () => {
		expect(message.startsWith(prefix)).toBe(true);
	});

	it("says the command may have run, and what to do", () => {
		expect(message).toContain(COMMAND_MAY_HAVE_RUN);
		expect(message.endsWith("Check the file before running a command that writes again.")).toBe(true);
	});

	it("doesn't read as a command that wasn't sent, or as a plugin that isn't running", () => {
		expect(message).not.toContain("so nothing was sent");
		expect(message).not.toContain("is running");
	});

	it("is recognised, on its own and behind a tool's prefix", () => {
		expect(isCancelledCommandMessage(message)).toBe(true);
		expect(isCancelledCommandMessage("Failed to update variable: " + message)).toBe(true);
	});

	it("is carried by CancelledCommandError", () => {
		const error = new CancelledCommandError(reason);
		expect(error).toBeInstanceOf(Error);
		expect(error).toBeInstanceOf(CancelledCommandError);
		expect(error.reason).toBe(reason);
		expect(error.message).toBe(message);
		expect(error.name).toBe("CancelledCommandError");
	});
});

describe("cancelledCommandMessage's advice", () => {
	it("names the two-window mistake for a replaced connection", () => {
		expect(cancelledCommandMessage("replaced")).toContain("more than one window");
	});

	it("says how to run the plugin again for a closed connection", () => {
		expect(cancelledCommandMessage("closed")).toContain(PLUGIN_MENU_PATH);
	});
});

describe("isCancelledCommandMessage", () => {
	it("is false for the not-connected refusal", () => {
		expect(isCancelledCommandMessage(notConnected("aBcD1234"))).toBe(false);
	});

	it("is false for a not-connected refusal whose file key is the marker's words", () => {
		expect(isCancelledCommandMessage(notConnected(COMMAND_MAY_HAVE_RUN))).toBe(false);
	});

	it("is false for the marker alone", () => {
		expect(isCancelledCommandMessage(COMMAND_MAY_HAVE_RUN)).toBe(false);
	});

	it.each(BARE_REASONS)("is false for the bare old reason %p", (bare) => {
		expect(isCancelledCommandMessage(bare)).toBe(false);
	});
});
