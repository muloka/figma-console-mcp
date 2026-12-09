import { explainFigmaTimeoutError, explainShortTimeout, isFigmaTimeoutError, nodeLookupOf } from "../src/core/figma-timeout-error";
import { FigmaWebSocketServer } from "../src/core/websocket-server";

// What Figma throws, after about 10 s, when getNodeByIdAsync is given a node id
// that isn't in the file (seen live under documentAccess "dynamic-page").
const FIGMA_10S = "Unable to establish connection to Figma after 10 seconds. Please check your internet connection.";

const meaning = (where: string) =>
	` This usually isn't the connection: Figma gives this error when a node id isn't in the file the command ran in${where}.` +
	" Check the ids the command used, and that it went to the file they're in (figma_list_open_files lists the connected files; pass a fileKey where the tool takes one, or use figma_navigate to switch).";

describe("isFigmaTimeoutError", () => {
	it("matches Figma's 10 s connection error", () => {
		expect(isFigmaTimeoutError(FIGMA_10S)).toBe(true);
	});

	it("does not match the plugin's Node not found or the server's own timeout", () => {
		expect(isFigmaTimeoutError("Node not found: 1:2")).toBe(false);
		expect(isFigmaTimeoutError("WebSocket command PING timed out after 50ms")).toBe(false);
	});
});

describe("explainFigmaTimeoutError", () => {
	it("keeps Figma's text and says what it usually means, naming the file", () => {
		expect(explainFigmaTimeoutError(FIGMA_10S, { fileName: "Deck", fileKey: "K" })).toBe(
			FIGMA_10S + meaning(` ("Deck", K)`),
		);
	});

	it("names the file by its key when the name is unknown", () => {
		expect(explainFigmaTimeoutError(FIGMA_10S, { fileKey: "K" })).toBe(FIGMA_10S + meaning(" (K)"));
	});

	it("adds the note only once", () => {
		const once = explainFigmaTimeoutError(FIGMA_10S, { fileName: "Deck", fileKey: "K" });
		expect(explainFigmaTimeoutError(once, { fileName: "Deck", fileKey: "K" })).toBe(once);
	});

	it("leaves every other error as it is", () => {
		expect(explainFigmaTimeoutError("Node not found: 1:2", { fileName: "Deck", fileKey: "K" })).toBe(
			"Node not found: 1:2",
		);
	});
});

describe("a plugin reply carrying Figma's 10 s error", () => {
	let server: FigmaWebSocketServer | undefined;

	function setup() {
		server = new FigmaWebSocketServer({} as any);
		const send = jest.fn();
		const ws = { readyState: 1, send };
		(server as any).clients = new Map([["K", { ws, fileInfo: { fileName: "Deck" }, lastActivity: 0 }]]);
		(server as any)._activeFileKey = "K";
		const reply = (body: Record<string, unknown>) => {
			const { id } = JSON.parse(send.mock.calls[0][0]);
			(server as any).handleMessage({ id, ...body }, ws);
		};
		return { server, reply };
	}

	afterEach(() => {
		if (server) {
			const pending = (server as any).pendingRequests as Map<string, { timeoutId: ReturnType<typeof setTimeout> }>;
			for (const { timeoutId } of pending.values()) clearTimeout(timeoutId);
			pending.clear();
			server = undefined;
		}
	});

	it("a rejected command says what the error usually means", async () => {
		const { server, reply } = setup();
		const p = server.sendCommand("GET_NODE", { nodeId: "1:2" }, 1000);
		reply({ error: FIGMA_10S });
		await expect(p).rejects.toMatchObject({ message: FIGMA_10S + meaning(` ("Deck", K)`) });
	});

	it("a failed result says it too", async () => {
		const { server, reply } = setup();
		const p = server.sendCommand("EXECUTE_CODE", { code: "" }, 1000);
		reply({ result: { success: false, error: FIGMA_10S, fileContext: { fileKey: "K" } } });
		await expect(p).resolves.toEqual({
			success: false,
			error: FIGMA_10S + meaning(` ("Deck", K)`),
			fileContext: { fileKey: "K" },
		});
	});

	it("a successful result is left alone, even with an error field", async () => {
		const { server, reply } = setup();
		const p = server.sendCommand("BATCH", {}, 1000);
		reply({ result: { success: true, error: FIGMA_10S } });
		await expect(p).resolves.toEqual({ success: true, error: FIGMA_10S });
	});

	it("a batch reply's per-item errors get the note too", async () => {
		const { server, reply } = setup();
		const p = server.sendCommand("CREATE_STICKIES", {}, 1000);
		reply({
			result: {
				success: false,
				error: "Unknown error",
				data: { errors: [{ index: 0, id: null, error: FIGMA_10S }, { index: 1, id: null, error: "Node not found: 1:2" }, { index: 2 }, "plain"] },
			},
		});
		await expect(p).resolves.toEqual({
			success: false,
			error: "Unknown error",
			data: {
				errors: [
					{ index: 0, id: null, error: FIGMA_10S + meaning(` ("Deck", K)`) },
					{ index: 1, id: null, error: "Node not found: 1:2" },
					{ index: 2 },
					"plain",
				],
			},
		});
	});

	it("a null entry and a non-string .error in data.errors pass through, and the other items are still explained", async () => {
		const { server, reply } = setup();
		const p = server.sendCommand("CREATE_STICKIES", {}, 1000);
		const detail = { code: 7, text: FIGMA_10S };
		reply({
			result: {
				success: true,
				data: {
					errors: [
						null,
						{ index: 1, error: 42 },
						{ index: 2, error: null },
						{ index: 3, error: detail },
						{ index: 4, error: FIGMA_10S },
					],
				},
			},
		});
		await expect(p).resolves.toEqual({
			success: true,
			data: {
				errors: [
					null,
					{ index: 1, error: 42 },
					{ index: 2, error: null },
					{ index: 3, error: { code: 7, text: FIGMA_10S } }, // an object isn't a message: untouched
					{ index: 4, error: FIGMA_10S + meaning(` ("Deck", K)`) },
				],
			},
		});
	});

	it("per-item errors are explained even when the batch reports success", async () => {
		const { server, reply } = setup();
		const p = server.sendCommand("CREATE_STICKIES", {}, 1000);
		reply({ result: { success: true, data: { created: 1, errors: [{ index: 1, error: FIGMA_10S }] } } });
		await expect(p).resolves.toEqual({
			success: true,
			data: { created: 1, errors: [{ index: 1, error: FIGMA_10S + meaning(` ("Deck", K)`) }] },
		});
	});

	it("a fully successful batch (data.errors empty) arrives unchanged", async () => {
		const { server, reply } = setup();
		const p = server.sendCommand("CREATE_STICKIES", {}, 1000);
		reply({ result: { success: true, data: { created: 2, failed: 0, errors: [] } } });
		await expect(p).resolves.toEqual({ success: true, data: { created: 2, failed: 0, errors: [] } });
	});

	it("a reply whose data.errors isn't an array arrives unchanged", async () => {
		const { server, reply } = setup();
		const p = server.sendCommand("CREATE_STICKIES", {}, 1000);
		reply({ result: { success: true, data: { errors: FIGMA_10S } } });
		await expect(p).resolves.toEqual({ success: true, data: { errors: FIGMA_10S } });
	});

	it("any other error arrives unchanged", async () => {
		const { server, reply } = setup();
		const p = server.sendCommand("GET_NODE", { nodeId: "1:2" }, 1000);
		reply({ error: "Node not found: 1:2" });
		await expect(p).rejects.toMatchObject({ message: "Node not found: 1:2" });
	});
});

const nodeNote = (id: string, where: string) =>
	`. If node ${id} isn't in the file the command ran in${where}, Figma takes about 10 s to say so, longer than this command waits.` +
	" Check the node id, and that the command went to the file the node is in (figma_list_open_files lists the connected files; pass a fileKey where the tool takes one, or use figma_navigate to switch).";
const scriptNote = (where: string) =>
	`. If the script looks up a node id that isn't in the file it ran in${where}, Figma takes about 10 s to say so, longer than this limit.` +
	" Check the ids the script uses, or run it through figma_execute with a timeout of 15000 or more to get Figma's own answer.";

describe("nodeLookupOf", () => {
	it("takes the node id a command names", () => {
		expect(nodeLookupOf("GET_ANNOTATIONS", { nodeId: "1:2" })).toEqual({ nodeId: "1:2" });
		expect(nodeLookupOf("DELETE_SLIDE", { slideId: "3:4" })).toEqual({ nodeId: "3:4" });
	});

	it("notes a script that looks up nodes", () => {
		expect(nodeLookupOf("EXECUTE_CODE", { code: "const n = await figma.getNodeByIdAsync(id);" })).toEqual({ script: true });
	});

	it("is undefined for anything else", () => {
		expect(nodeLookupOf("EXECUTE_CODE", { code: "return figma.currentPage.name;" })).toBeUndefined();
		expect(nodeLookupOf("GET_FILE_INFO", {})).toBeUndefined();
		expect(nodeLookupOf("GET_ANNOTATIONS", { nodeId: "" })).toBeUndefined();
	});
});

describe("explainShortTimeout", () => {
	const deck = { fileName: "Deck", fileKey: "K" };

	it("says a missing node may be why a node command ran out of time", () => {
		const msg = "WebSocket command GET_ANNOTATIONS timed out after 10000ms";
		expect(explainShortTimeout(msg, { nodeId: "1:2" }, deck)).toBe(msg + nodeNote("1:2", ` ("Deck", K)`));
	});

	it("also when the plugin's own limit ran out, with or without a number", () => {
		const msg = "GET_SLIDE_CONTENT request timed out after 10000ms";
		expect(explainShortTimeout(msg, { nodeId: "3:4" }, deck)).toBe(msg + nodeNote("3:4", ` ("Deck", K)`));
		expect(explainShortTimeout("Component request timed out", { nodeId: "1:2" }, { fileKey: "K" })).toBe(
			"Component request timed out" + nodeNote("1:2", " (K)"),
		);
	});

	it("GET_COMPONENT's time-out gets no missing-node hint", () => {
		const msg = "Component request timed out after 15000ms";
		expect(explainShortTimeout(msg, { nodeId: "1:2" }, {})).toBe(msg);
		expect(explainShortTimeout("Component request timed out", { nodeId: "1:2" }, {})).toContain(
			"Figma takes about 10 s to say so",
		);
	});

	it("tells a script that looks up nodes how to get Figma's answer", () => {
		const msg = "Error: Execution timed out after 5000ms";
		expect(explainShortTimeout(msg, { script: true }, deck)).toBe(msg + scriptNote(` ("Deck", K)`));
	});

	it("leaves a limit long enough for Figma's answer alone", () => {
		const msg = "WebSocket command CAPTURE_SCREENSHOT timed out after 30000ms";
		expect(explainShortTimeout(msg, { nodeId: "1:2" }, deck)).toBe(msg);
	});

	it("notes a limit under 12 s, and not one of 12 s", () => {
		const under = "WebSocket command GET_COMPONENT timed out after 11999ms";
		expect(explainShortTimeout(under, { nodeId: "1:2" }, deck)).toBe(under + nodeNote("1:2", ` ("Deck", K)`));
		const at = "WebSocket command GET_COMPONENT timed out after 12000ms";
		expect(explainShortTimeout(at, { nodeId: "1:2" }, deck)).toBe(at);
	});

	it("leaves a script's own 'timed out' error alone", () => {
		expect(explainShortTimeout("Error: fetch timed out", { script: true }, deck)).toBe("Error: fetch timed out");
		expect(explainShortTimeout("Import timed out after 15s", { nodeId: "1:2" }, deck)).toBe("Import timed out after 15s");
	});

	it("leaves commands that look nothing up, and other errors, alone", () => {
		expect(explainShortTimeout("WebSocket command PING timed out after 50ms", undefined, deck)).toBe(
			"WebSocket command PING timed out after 50ms",
		);
		expect(explainShortTimeout("Node not found: 1:2", { nodeId: "1:2" }, deck)).toBe("Node not found: 1:2");
	});

	it("adds the note only once", () => {
		const once = explainShortTimeout("Component request timed out", { nodeId: "1:2" }, deck);
		expect(explainShortTimeout(once, { nodeId: "1:2" }, deck)).toBe(once);
	});
});

describe("a node command that runs out of time", () => {
	let server: FigmaWebSocketServer | undefined;

	function setup() {
		server = new FigmaWebSocketServer({} as any);
		const send = jest.fn();
		const ws = { readyState: 1, send };
		(server as any).clients = new Map([["K", { ws, fileInfo: { fileName: "Deck" }, lastActivity: 0 }]]);
		(server as any)._activeFileKey = "K";
		const reply = (body: Record<string, unknown>) => {
			const { id } = JSON.parse(send.mock.calls[0][0]);
			(server as any).handleMessage({ id, ...body }, ws);
		};
		return { server, reply };
	}

	afterEach(() => {
		if (server) {
			const pending = (server as any).pendingRequests as Map<string, { timeoutId: ReturnType<typeof setTimeout> }>;
			for (const { timeoutId } of pending.values()) clearTimeout(timeoutId);
			pending.clear();
			server = undefined;
		}
	});

	it("the server's own limit: the note names the node and the file", async () => {
		const { server } = setup();
		await expect(server.sendCommand("GET_ANNOTATIONS", { nodeId: "1:2" }, 20)).rejects.toMatchObject({
			message: "WebSocket command GET_ANNOTATIONS timed out after 20ms" + nodeNote("1:2", ` ("Deck", K)`),
		});
	});

	it("the plugin's limit, sent back as an error", async () => {
		const { server, reply } = setup();
		const p = server.sendCommand("GET_SLIDE_CONTENT", { slideId: "3:4" }, 1000);
		reply({ error: "GET_SLIDE_CONTENT request timed out after 10000ms" });
		await expect(p).rejects.toMatchObject({
			message: "GET_SLIDE_CONTENT request timed out after 10000ms" + nodeNote("3:4", ` ("Deck", K)`),
		});
	});

	it("a script's limit, sent back as a failed result", async () => {
		const { server, reply } = setup();
		const p = server.sendCommand("EXECUTE_CODE", { code: "await figma.getNodeByIdAsync('1:2')", timeout: 5000 }, 1000);
		reply({ result: { success: false, error: "Error: Execution timed out after 5000ms" } });
		await expect(p).resolves.toEqual({
			success: false,
			error: "Error: Execution timed out after 5000ms" + scriptNote(` ("Deck", K)`),
		});
	});

	it("a script's server-side limit gets the script note", async () => {
		const { server } = setup();
		await expect(
			server.sendCommand("EXECUTE_CODE", { code: "await figma.getNodeByIdAsync('1:2')", timeout: 5 }, 20),
		).rejects.toMatchObject({
			message: "WebSocket command EXECUTE_CODE timed out after 20ms" + scriptNote(` ("Deck", K)`),
		});
	});

	it("Figma's 10 s error on a node command gets its own note only", async () => {
		const { server, reply } = setup();
		const p = server.sendCommand("GET_ANNOTATIONS", { nodeId: "1:2" }, 1000);
		reply({ error: FIGMA_10S });
		await expect(p).rejects.toMatchObject({ message: FIGMA_10S + meaning(` ("Deck", K)`) });
	});

	it("a command that looks nothing up times out as before", async () => {
		const { server } = setup();
		await expect(server.sendCommand("PING", {}, 20)).rejects.toMatchObject({
			message: "WebSocket command PING timed out after 20ms",
		});
	});
});
