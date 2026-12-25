/** All of ui.html's script, alone and with all of code.js behind it. */
import { WebSocketConnector } from "../src/core/websocket-connector";
import { registerLibraryVariableTools } from "../src/core/library-tools";
import { branchNames } from "./helpers/plugin-handlers";
import { loadJoined, loadWholeWindow } from "./helpers/whole-window";

describe("the whole window", () => {
	it("sends a command to the plugin, and its answer to the server that asked", async () => {
		const window = await loadWholeWindow({
			ports: [9223, 9224],
			plugin: (message) =>
				message.type === "RENAME_NODE"
					? { type: "RENAME_NODE_RESULT", requestId: message.requestId, success: true, node: { id: "1:2" }, oldName: "Old" }
					: undefined,
		});
		const answer = await window.command(9224, "RENAME_NODE", { nodeId: "1:2", newName: "Card" });
		expect(answer).toEqual({ result: { success: true, node: { id: "1:2" }, oldName: "Old" } });
		expect(window.toPlugin.filter((m) => m.type === "RENAME_NODE")).toEqual([
			{ type: "RENAME_NODE", requestId: expect.any(String), nodeId: "1:2", newName: "Card" },
		]);
		expect(window.socket(9224).sent.filter((m) => m.id)).toHaveLength(1);
		expect(window.socket(9223).sent.filter((m) => m.id)).toEqual([]);
		expect(window.rows().at(-1)?.textContent).toContain("Rename node");
	});

	it("answers a command whose handler throws at once", async () => {
		const window = await loadWholeWindow({ ports: [9223] });
		const answer = await window.command(9223, "SET_IMAGE_FILL", { nodeIds: ["1:2"], imageData: "not base64!" });
		expect(answer).toEqual({ error: expect.stringMatching(/\S/) });
		expect(window.toPlugin.filter((m) => m.type === "SET_IMAGE_FILL")).toEqual([]);
	});

	it("lists its commands: code.js's, less the window's own, plus two it answers itself", async () => {
		const window = await loadWholeWindow({ ports: [9223] });
		const own = ["RESIZE_UI", "GET_UI_PREFS", "SET_UI_PREFS"];
		expect(window.methods()).toHaveLength(56);
		expect([...window.methods()].sort()).toEqual(
			[...branchNames().filter((type) => !own.includes(type)), "CLEAR_CONSOLE", "GET_VARIABLES_DATA"].sort(),
		);
	});

	it.each([
		["true", { readOnly: true }, { readOnly: true }],
		["left out", {}, {}],
		['"yes", which isn\'t true', { readOnly: "yes" }, {}],
	])("a script with readOnly %s", async (_how, given, passed) => {
		const window = await loadWholeWindow({
			ports: [9223],
			plugin: (m) => (m.type === "EXECUTE_CODE" ? { type: "EXECUTE_CODE_RESULT", requestId: m.requestId, success: true } : undefined),
		});
		await window.command(9223, "EXECUTE_CODE", { code: "return 1;", timeout: 1000, ...given });
		expect(window.toPlugin.filter((m) => m.type === "EXECUTE_CODE")).toEqual([
			{ type: "EXECUTE_CODE", requestId: expect.any(String), code: "return 1;", timeout: 1000, ...passed },
		]);
	});
});

describe("both plugin files, from a tool to Figma and back", () => {
	/** figma_get_library_variables and figma_import_library_variable over the joined plugin. */
	async function libraryTools(figma: Record<string, unknown>) {
		const { window, plugin } = await loadJoined({ ports: [9223], figma });
		const server = {
			sendCommand: async (method: string, params: Record<string, unknown>) => {
				const { result, error } = await window.command(9223, method, params);
				if (error) throw new Error(error);
				return result;
			},
		};
		const handlers = new Map<string, (args: unknown) => Promise<any>>();
		registerLibraryVariableTools(
			{ registerTool: (name: string, _config: unknown, handler: any) => handlers.set(name, handler) } as any,
			async () => new WebSocketConnector(server as any),
		);
		const call = async (tool: string, args: unknown) => {
			const reply = await handlers.get(tool)!(args);
			return { isError: reply.isError === true, body: JSON.parse(reply.content[0].text) };
		};
		const count = (event: string) => plugin.events.filter((e) => e === event).length;
		return { call, count };
	}
	const primary = { key: "k1", name: "primary", resolvedType: "COLOR" };

	it("listing a library's variables makes no undo step", async () => {
		const { call, count } = await libraryTools({
			teamLibrary: {
				getAvailableLibraryVariableCollectionsAsync: async () => [{ key: "c1", name: "Colors", libraryName: "Base" }],
				getVariablesInLibraryCollectionAsync: async () => [primary],
			},
		});
		const reply = await call("figma_get_library_variables", {});
		expect(reply.isError).toBe(false);
		expect(reply.body.collections[0].variables).toEqual([expect.objectContaining(primary)]);
		expect(count("EXECUTE_CODE_RESULT")).toBe(1);
		expect(count("commitUndo")).toBe(0);
	});

	it("nor does a listing that fails", async () => {
		const { call, count } = await libraryTools({
			teamLibrary: {
				getAvailableLibraryVariableCollectionsAsync: async () => {
					throw new Error("the library is locked");
				},
			},
		});
		const reply = await call("figma_get_library_variables", {});
		expect(reply.isError).toBe(true);
		expect(reply.body.error).toContain("the library is locked");
		expect(count("EXECUTE_CODE_RESULT")).toBe(1);
		expect(count("commitUndo")).toBe(0);
	});
});
