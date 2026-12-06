import { isNodeNotInFileError, nodeNotInFileMessage } from "../src/core/screenshot-errors";

describe("isNodeNotInFileError", () => {
	it("matches Figma's 10 s connection error and the plugin's Node not found", () => {
		expect(
			isNodeNotInFileError(
				"Unable to establish connection to Figma after 10 seconds. Please check your internet connection.",
			),
		).toBe(true);
		expect(isNodeNotInFileError("Node not found: 1:2")).toBe(true);
	});

	it("does not match other errors", () => {
		expect(isNodeNotInFileError("Node type PAGE does not support export")).toBe(false);
		expect(isNodeNotInFileError("File X is not connected")).toBe(false);
	});
});

describe("nodeNotInFileMessage", () => {
	const tail =
		" Check the node id, or if it's in another connected file, pass that file's fileKey (figma_list_open_files lists them). Figma reports a missing node as a connection error after 10 seconds, so this is the likely cause.";
	const given = " Check the node id, or the fileKey (figma_list_open_files lists the connected files).";

	it("active file, name and key known", () => {
		expect(nodeNotInFileMessage({ nodeId: "1:2", fileName: "Deck", fileKey: "K", fileKeyGiven: false, figmaTimedOut: true })).toBe(
			`Node 1:2 isn't in "Deck" (K), the active file.` + tail,
		);
	});
	it("file you passed, name and key known", () => {
		expect(nodeNotInFileMessage({ nodeId: "1:2", fileName: "Deck", fileKey: "K", fileKeyGiven: true, figmaTimedOut: true })).toBe(
			`Node 1:2 isn't in "Deck" (K), the file you passed.` + given,
		);
	});
	it("unknown name keeps the key", () => {
		expect(nodeNotInFileMessage({ nodeId: "1:2", fileKey: "K", fileKeyGiven: false, figmaTimedOut: true })).toBe(
			`Node 1:2 isn't in (K), the active file.` + tail,
		);
		expect(nodeNotInFileMessage({ nodeId: "1:2", fileKey: "K", fileKeyGiven: true, figmaTimedOut: true })).toBe(
			`Node 1:2 isn't in (K), the file you passed.` + given,
		);
	});
	it("a quick Node not found leaves out the 10-second sentence", () => {
		expect(nodeNotInFileMessage({ nodeId: "1:2", fileName: "Deck", fileKey: "K", fileKeyGiven: false, figmaTimedOut: false })).toBe(
			`Node 1:2 isn't in "Deck" (K), the active file. Check the node id, or if it's in another connected file, pass that file's fileKey (figma_list_open_files lists them).`,
		);
	});
	it("unknown name and key", () => {
		expect(nodeNotInFileMessage({ nodeId: "1:2", fileKeyGiven: false, figmaTimedOut: true })).toBe(
			`Node 1:2 isn't in the active file.` + tail,
		);
		expect(nodeNotInFileMessage({ nodeId: "1:2", fileKeyGiven: true, figmaTimedOut: true })).toBe(
			`Node 1:2 isn't in the file you passed.` + given,
		);
	});
});
