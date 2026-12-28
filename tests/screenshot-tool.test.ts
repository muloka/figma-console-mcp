import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";
import { loadJoined } from "./helpers/whole-window";

/** What both plugin files answer when a hidden layer is captured. */
async function blankAnswer(): Promise<unknown> {
	const badge = { id: "5:6", type: "FRAME", name: "Badge", visible: false, absoluteRenderBounds: null, children: [], fills: [], exportAsync: async () => new Uint8Array(149) };
	const { window } = await loadJoined({ ports: [9223], figma: { getNodeByIdAsync: async () => badge, base64Encode: () => "aGk=" } });
	return (await window.command(9223, "CAPTURE_SCREENSHOT", { nodeId: "5:6" })).result;
}

describe("figma_take_screenshot over a fake bridge with two connected files", () => {
	let out: any;
	beforeAll(async () => {
		const run = execFileSync(process.execPath, ["--import", "tsx", "tests/helpers/screenshot-tool.ts", testRunMarker()], {
			cwd: join(__dirname, ".."),
			env: childEnv({ FIGMA_ACCESS_TOKEN: "", BLANK_ANSWER: JSON.stringify(await blankAnswer()) }),
			encoding: "utf8",
			timeout: 30_000,
			stdio: ["ignore", "pipe", "pipe"],
		});
		out = JSON.parse(run);
	}, 35_000);

	it("fileKey of the non-active file sends CAPTURE_SCREENSHOT to that file only and returns the image", () => {
		expect(out.nonActive).toEqual({
			isError: false,
			hasImage: true,
			sent: [{ method: "CAPTURE_SCREENSHOT", targetFileKey: "B", nodeId: "5:6" }],
			restCalls: 0,
		});
	});

	it("a blank image keeps the plugin's warning, and doesn't go on to REST (#78)", () => {
		expect(out.blank).toEqual({ warnings: ['"Badge" (5:6) is hidden, so the image is blank.'], hasImage: true, restCalls: 0 });
	});

	it("fileKey of a file that isn't connected is refused and nothing reaches any file", () => {
		expect(out.notConnected.isError).toBe(true);
		expect(out.notConnected.sent).toEqual([]);
		expect(out.notConnected.text).toContain("File Z is not connected");
		expect(out.notConnected.text).toContain("FIGMA_ACCESS_TOKEN not configured");
		// The bridge's reason leads and the REST error follows.
		expect(out.notConnected.text.indexOf("File Z is not connected")).toBeLessThan(
			out.notConnected.text.indexOf("FIGMA_ACCESS_TOKEN not configured"),
		);
		expect(out.notConnected.text).toContain("REST fallback also failed");
		expect(out.notConnected.text).not.toContain("figma_navigate");
		expect(out.notConnected.text).toContain("figma_list_open_files");
	});

	it("the REST fallback renders the file asked for, never the active file", () => {
		expect(out.restKeyed.bridgeFailure).toEqual({ isError: false, imageRequests: [{ fileKey: "B", nodeId: "5:6" }] });
		expect(out.restKeyed.pdf).toEqual({ isError: false, imageRequests: [{ fileKey: "B", nodeId: "5:6" }], sent: [] });
	});

	it("the active file's URL node-id is used only when the active file is the target", () => {
		expect(out.urlGuard.otherFile).toEqual([{ method: "CAPTURE_SCREENSHOT", targetFileKey: "B", nodeId: "" }]);
		expect(out.urlGuard.activeFile).toEqual([{ method: "CAPTURE_SCREENSHOT", targetFileKey: "A", nodeId: "9:9" }]);
	});

	it("without fileKey, a switch during a failed capture doesn't move the REST fallback off the file captured (#112)", () => {
		expect(out.implicitSwitch).toEqual({
			isError: false,
			sent: [{ method: "CAPTURE_SCREENSHOT", targetFileKey: "A", nodeId: "5:6" }],
			imageRequests: [{ fileKey: "A", nodeId: "5:6" }],
		});
		expect(out.implicitSwitchNoNode).toEqual({
			isError: false,
			sent: [{ method: "CAPTURE_SCREENSHOT", targetFileKey: "A", nodeId: "9:9" }],
			imageRequests: [{ fileKey: "A", nodeId: "9:9" }],
		});
	});

	it("fileKey without a nodeId and without that file's URL is a clear error, not a TypeError", () => {
		expect(out.noNodeId.isError).toBe(true);
		expect(out.noNodeId.text).toContain("Provide a nodeId parameter");
		expect(out.noNodeId.text).not.toContain("Invalid URL");
		expect(out.noNodeId.imageRequests).toEqual([]);
	});

	it("a node error without fileKey is explained and never reaches REST", () => {
		expect(out.nodeError.isError).toBe(true);
		expect(out.nodeError.restCalls).toBe(0);
		const parsed = JSON.parse(out.nodeError.text);
		expect(parsed.error).toContain(`Node 5:6 isn't in "Active deck" (A), the active file.`);
		expect(parsed.error).not.toContain("Unable to establish");
		expect(parsed.error).toContain("connection error after 10 seconds");
	});

	it("a quick Node not found is explained without the 10-second sentence", () => {
		expect(out.nodeNotFound.isError).toBe(true);
		expect(out.nodeNotFound.restCalls).toBe(0);
		const parsed = JSON.parse(out.nodeNotFound.text);
		expect(parsed.error).toContain(`Node 5:6 isn't in "Active deck" (A), the active file.`);
		expect(parsed.error).not.toContain("10 seconds");
	});
});
