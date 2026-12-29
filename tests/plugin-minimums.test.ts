/**
 * A command the running plugin is too old for is refused before it's sent
 * (#126): the table and its message, sendCommand's check, and figma_lint_design,
 * which has to say whether the caller gave any word lists.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { newToolCallRecord, runInToolCall } from "../src/core/call-context";
import { isPluginTooOldMessage, pluginTooOldMessage } from "../src/core/plugin-minimums";
import { OLD_PLUGIN_NAME, PLUGIN_NAME, pluginUpdateHint } from "../src/core/plugin-name";
import { attachReplyExplanations } from "../src/core/reply-explanations";
import { WebSocketConnector } from "../src/core/websocket-connector";
import { FigmaWebSocketServer } from "../src/core/websocket-server";
import { registerSlotTools } from "../src/core/slot-tools";
import { registerWriteTools } from "../src/core/write-tools";

const MANIFEST = "/x/manifest.json";
const OWN_LISTS = { tokenRoles: {}, tokenRolesGiven: true };

type Revision = number | null;
interface FakeFile {
	revision?: Revision;
	fileName?: string;
}

const servers: FigmaWebSocketServer[] = [];

/** A server with a fake plugin per file; the first file is the active one. `sent` lists what each file got. */
function serverWith(files: Record<string, FakeFile>, options: object = { getManifestPath: () => MANIFEST }) {
	const server = new FigmaWebSocketServer({ port: 0, ...options });
	servers.push(server);
	const sent: Array<{ fileKey: string; method: string; params: Record<string, unknown> }> = [];
	const clients = Object.entries(files).map(([fileKey, { revision, fileName = "Design" }]) => {
		const send = (text: string) => void sent.push({ fileKey, ...JSON.parse(text) });
		const fileInfo = { fileName, fileKey, forkPluginRevision: revision };
		return [fileKey, { ws: { readyState: 1, send }, fileInfo, lastActivity: 0 }] as const;
	});
	(server as any).clients = new Map(clients);
	(server as any)._activeFileKey = Object.keys(files)[0];
	const pending = (server as any).pendingRequests as Map<string, { resolve(v: unknown): void; timeoutId: NodeJS.Timeout }>;
	/** Answers every command that was sent. */
	const answer = (value: unknown) => {
		for (const { resolve, timeoutId } of pending.values()) {
			clearTimeout(timeoutId);
			resolve(value);
		}
		pending.clear();
	};
	return { server, sent, pending, answer };
}

afterEach(() => {
	for (const server of servers.splice(0)) {
		const pending = (server as any).pendingRequests as Map<string, { timeoutId: NodeJS.Timeout }>;
		for (const { timeoutId } of pending.values()) clearTimeout(timeoutId);
		pending.clear();
	}
});

describe("pluginTooOldMessage", () => {
	it("names both revisions, the file and how to re-import", () => {
		expect(pluginTooOldMessage("LINT_DESIGN", { tokenRolesGiven: true }, { fileName: "Design", forkPluginRevision: 3 }, MANIFEST)).toBe(
			`Your own word lists (tokenRoles) need revision 4 of the ${PLUGIN_NAME} plugin, and the one running in "Design" is revision 3, so nothing was sent. ${pluginUpdateHint(3, MANIFEST)}`,
		);
	});

	it("says what the command was for: a variable's scopes", () => {
		const text = pluginTooOldMessage("UPDATE_VARIABLE", { scopes: ["OPACITY"] }, { fileName: "Design", forkPluginRevision: 3 }, MANIFEST);
		expect(text).toMatch(/^Setting a variable's scopes needs revision 4 of the /);
	});

	it("names the lint rules an older plugin would skip, before the word lists it does know", () => {
		const text = pluginTooOldMessage("LINT_DESIGN", { rules: ["unbound-dimension"], tokenRolesGiven: true }, { fileName: "Design", forkPluginRevision: 3 }, MANIFEST);
		expect(text).toMatch(/^The lint rules hardcoded-stroke-color and unbound-dimension need revision 5 of the /);
	});

	it.each([null, undefined])("a plugin that reports no revision (%s) counts as 0, and is told to remove the old entry", (revision) => {
		const text = pluginTooOldMessage("LINT_DESIGN", { tokenRolesGiven: true }, { fileName: "Design", forkPluginRevision: revision }, MANIFEST);
		expect(text).toContain('the one running in "Design" is revision 0 (it reports none), so nothing was sent.');
		expect(text).toContain(`remove the old "${OLD_PLUGIN_NAME}" entry`);
		expect(text!.endsWith(pluginUpdateHint(null, MANIFEST))).toBe(true);
	});

	it("no known path: the hint says how to print it", () => {
		const text = pluginTooOldMessage("LINT_DESIGN", { tokenRolesGiven: true }, { fileName: "Design", forkPluginRevision: 3 }, null);
		expect(text!.endsWith(pluginUpdateHint(3, null))).toBe(true);
	});

	it("is recognised whatever the file is called and whatever a tool puts around it", () => {
		for (const fileName of ["Design", 'A "quoted" name', "two\nlines", ""]) {
			const text = pluginTooOldMessage("LINT_DESIGN", { tokenRolesGiven: true }, { fileName, forkPluginRevision: 3 }, MANIFEST)!;
			expect(isPluginTooOldMessage(text)).toBe(true);
			expect(isPluginTooOldMessage(`[figma-console-mcp] Lint failed: ${text}`)).toBe(true);
		}
		expect(isPluginTooOldMessage(`Make sure the ${PLUGIN_NAME} plugin is running`)).toBe(false);
		expect(isPluginTooOldMessage(pluginUpdateHint(3, MANIFEST))).toBe(false);
	});
});

const REVISIONS: Revision[] = [null, 3, 4, 5];

/** A name, the command, and the first revision that carries it out. */
const HAS_MINIMUM: Array<[string, string, Record<string, unknown>, number]> = [
	["LINT_DESIGN with the caller's own lists", "LINT_DESIGN", OWN_LISTS, 4],
	["LINT_DESIGN with hardcoded-stroke-color", "LINT_DESIGN", { rules: ["wcag", "hardcoded-stroke-color"] }, 5],
	["LINT_DESIGN with unbound-dimension and the caller's own lists", "LINT_DESIGN", { rules: ["unbound-dimension"], ...OWN_LISTS }, 5],
	["UPDATE_VARIABLE with scopes", "UPDATE_VARIABLE", { variableId: "V:1", scopes: ["OPACITY"] }, 4],
	["UPDATE_VARIABLE with scopes: []", "UPDATE_VARIABLE", { variableId: "V:1", scopes: [] }, 4],
	["CREATE_SLOT", "CREATE_SLOT", { nodeId: "1:2" }, 5],
	["CREATE_SLOT with shareWith", "CREATE_SLOT", { nodeId: "1:2", shareWith: "Content#1:3" }, 5],
	["APPEND_TO_SLOT", "APPEND_TO_SLOT", { slotId: "1:2", nodeType: "RECTANGLE" }, 5],
	["APPEND_TO_SLOT with clearExisting", "APPEND_TO_SLOT", { slotId: "1:2", nodeType: "RECTANGLE", clearExisting: true }, 5],
	["RESET_SLOT by name", "RESET_SLOT", { instanceId: "1:2", slotName: "Content" }, 5],
	["CREATE_COMPONENT_SET", "CREATE_COMPONENT_SET", { componentIds: ["1:2", "1:3"] }, 5],
	["DELETE_NODE", "DELETE_NODE", { nodeId: "1:2" }, 5],
	["DELETE_NODE with deleteComponents", "DELETE_NODE", { nodeId: "1:2", deleteComponents: true }, 5],
	["CLONE_NODE with variantName", "CLONE_NODE", { nodeId: "1:2", variantName: "State=a" }, 5],
	["CLONE_NODE with an empty variantName", "CLONE_NODE", { nodeId: "1:2", variantName: "" }, 5],
	["SET_TEXT_CONTENT with fontStyle", "SET_TEXT_CONTENT", { nodeId: "1:2", text: "x", fontStyle: "Bold" }, 5],
	["SET_TEXT_CONTENT with fontFamily", "SET_TEXT_CONTENT", { nodeId: "1:2", text: "x", fontFamily: "Inter" }, 5],
	["SET_TEXT_CONTENT with fontSize", "SET_TEXT_CONTENT", { nodeId: "1:2", text: "x", fontSize: 12 }, 5],
	["RESIZE_NODE without a height", "RESIZE_NODE", { nodeId: "1:2", width: 10, withConstraints: true }, 5],
];
const ALWAYS_SENT: Array<[string, string, Record<string, unknown>]> = [
	["LINT_DESIGN with the default lists", "LINT_DESIGN", { tokenRoles: { background: ["bg"], foreground: [], neither: [] } }],
	["LINT_DESIGN with all", "LINT_DESIGN", { rules: ["all"] }],
	["UPDATE_VARIABLE without scopes", "UPDATE_VARIABLE", { variableId: "V:1", modeId: "1:0", value: 1 }],
	["RENAME_NODE", "RENAME_NODE", { nodeId: "1:2", newName: "x" }],
	["EXECUTE_CODE", "EXECUTE_CODE", { code: "return 1" }],
	["GET_SLOTS", "GET_SLOTS", { nodeId: "1:2" }],
	["RESET_SLOT by ID", "RESET_SLOT", { slotId: "1:2" }],
	["RESET_SLOT by ID, with a name beside it", "RESET_SLOT", { slotId: "1:2", instanceId: "1:3", slotName: "Content" }],
	["DELETE_COMPONENT_PROPERTY", "DELETE_COMPONENT_PROPERTY", { nodeId: "1:2", propertyName: "Content#1:3" }],
	["CLONE_NODE", "CLONE_NODE", { nodeId: "1:2" }],
	["SET_TEXT_CONTENT", "SET_TEXT_CONTENT", { nodeId: "1:2", text: "x" }],
	["RESIZE_NODE", "RESIZE_NODE", { nodeId: "1:2", width: 10, height: 0, withConstraints: true }],
	["INSTANTIATE_COMPONENT", "INSTANTIATE_COMPONENT", { nodeId: "1:2", variant: { State: "a" } }],
];

/** Sends one command inside a tool call; tells whether it was refused, and what the call recorded. */
async function sendOne(s: ReturnType<typeof serverWith>, method: string, params: Record<string, unknown>, fileKey?: string) {
	const record = newToolCallRecord();
	const outcome = runInToolCall(record, () => s.server.sendCommand(method, params, 5000, fileKey)).then(
		() => "answered",
		(error: Error) => error,
	);
	s.answer({ success: true });
	return { outcome: await outcome, files: [...record.files] };
}

describe("sendCommand refuses what the running plugin can't carry out", () => {
	const cases = [...HAS_MINIMUM, ...ALWAYS_SENT.map((row) => [...row, 0] as const)].flatMap(([name, method, params, needs]) =>
		REVISIONS.map((revision) => ({ name, method, params, revision, tooOld: (revision ?? 0) < needs })),
	);
	const refused = cases.filter((c) => c.tooOld);
	const sent = cases.filter((c) => !c.tooOld);

	it.each(refused)("$name on revision $revision is refused, and nothing is sent", async ({ method, params, revision }) => {
		for (const fileKey of [undefined, "A"]) {
			const s = serverWith({ A: { revision } });
			const timers = jest.spyOn(global, "setTimeout");
			const record = newToolCallRecord();
			const call = runInToolCall(record, () => s.server.sendCommand(method, params, 5000, fileKey));
			expect(timers).not.toHaveBeenCalled();
			timers.mockRestore();
			expect(s.pending.size).toBe(0);
			const error = await call.catch((e) => e);
			expect(error).toBeInstanceOf(Error);
			expect(error.message).toBe(pluginTooOldMessage(method, params, { fileName: "Design", forkPluginRevision: revision }, MANIFEST));
			expect(s.sent).toEqual([]);
			expect([...record.files]).toEqual([]);
		}
	});

	it.each(sent)("$name on revision $revision is sent", async ({ method, params, revision }) => {
		for (const fileKey of [undefined, "A"]) {
			const s = serverWith({ A: { revision } });
			expect(await sendOne(s, method, params, fileKey)).toEqual({ outcome: "answered", files: ["A"] });
			expect(s.sent).toMatchObject([{ fileKey: "A", method, params }]);
		}
	});

	it("only the file the command goes to counts, not the active one", async () => {
		const oldActive = serverWith({ OLD: { revision: 3 }, NEW: { revision: 5 } });
		expect(await sendOne(oldActive, "LINT_DESIGN", OWN_LISTS, "NEW")).toEqual({ outcome: "answered", files: ["NEW"] });
		expect((await sendOne(oldActive, "LINT_DESIGN", OWN_LISTS)).outcome).toBeInstanceOf(Error);

		const newActive = serverWith({ NEW: { revision: 5 }, OLD: { revision: 3, fileName: "Older" } });
		const { outcome, files } = await sendOne(newActive, "LINT_DESIGN", OWN_LISTS, "OLD");
		expect((outcome as Error).message).toContain('the one running in "Older" is revision 3');
		expect(files).toEqual([]);
		expect((await sendOne(newActive, "LINT_DESIGN", OWN_LISTS)).outcome).toBe("answered");
	});
});

describe("the real path", () => {
	it("the refusal names what getManifestPath returns when the command is sent", async () => {
		let path: string | null = "/first/manifest.json";
		const s = serverWith({ A: { revision: 3 } }, { getManifestPath: () => path });
		const refusal = async () => ((await sendOne(s, "LINT_DESIGN", OWN_LISTS)).outcome as Error).message;
		expect(await refusal()).toContain("then choose /first/manifest.json.");
		path = null;
		expect(await refusal()).toContain(pluginUpdateHint(3, null));
	});

	it("a server given no getManifestPath says how to print it", async () => {
		const s = serverWith({ A: { revision: 3 } }, {});
		expect(((await sendOne(s, "LINT_DESIGN", OWN_LISTS)).outcome as Error).message).toContain(pluginUpdateHint(3, null));
	});

	it("local.ts passes it wherever it makes a server", () => {
		const source = readFileSync(join(__dirname, "../src/local.ts"), "utf8");
		const calls = source.match(/new FigmaWebSocketServer\([^;]*\);/g) ?? [];
		expect(calls).toHaveLength(2);
		for (const call of calls) expect(call).toContain("getManifestPath: () => this.getPluginPath()");
	});
});

describe("the component, text and resize tools on revision 4", () => {
	it.each([
		["figma_create_component_set", { componentIds: ["1:2", "1:3"] }, /^Making a component set needs revision 5 of the /],
		["figma_delete_node", { nodeId: "1:2" }, /^Deleting a node needs revision 5 of the /],
		["figma_clone_node", { nodeId: "1:2", variantName: "State=a" }, /^Copying a variant into its set \(variantName\) needs revision 5 of the /],
		["figma_set_text", { nodeId: "1:2", text: "x", fontStyle: "Bold" }, /^Setting a font or a size needs revision 5 of the /],
		["figma_resize_node", { nodeId: "1:2", width: 10 }, /^Resizing without a height needs revision 5 of the /],
	])("%s says so, and gives no other advice", async (tool, args, start) => {
		const s = serverWith({ A: { revision: 4 } });
		const server = new McpServer({ name: "t", version: "0" });
		registerWriteTools(server, async (fileKey?: string) => new WebSocketConnector(s.server, fileKey));
		const reply = await (server as any)._registeredTools[tool].handler(args);
		expect(reply.isError).toBe(true);
		expect(JSON.parse(reply.content[0].text)).toEqual({ error: expect.stringMatching(start) });
		expect(s.sent).toEqual([]);
	});

	it("setting only the text is sent on revision 4, without the options it doesn't have", async () => {
		const s = serverWith({ A: { revision: 4 } });
		const server = new McpServer({ name: "t", version: "0" });
		registerWriteTools(server, async (fileKey?: string) => new WebSocketConnector(s.server, fileKey));
		const call = (server as any)._registeredTools.figma_set_text.handler({ nodeId: "1:2", text: "x" });
		await new Promise((r) => setImmediate(r));
		s.answer({ success: true, node: { id: "1:2" } });
		expect(JSON.parse((await call).content[0].text)).toEqual({ success: true, message: "Text content updated", node: { id: "1:2" } });
		expect(s.sent[0].params).toEqual({ nodeId: "1:2", text: "x" });
	});

	it("a plain copy is sent on revision 4", async () => {
		const s = serverWith({ A: { revision: 4 } });
		const copy = new WebSocketConnector(s.server).cloneNode("1:2");
		s.answer({ success: true });
		await copy;
		expect(s.sent).toMatchObject([{ method: "CLONE_NODE", params: { nodeId: "1:2" } }]);
	});
});

describe("the slot tools on revision 4", () => {
	it.each([
		["figma_create_slot", { nodeId: "1:2", name: "Content" }, "CREATE_SLOT", /^Making a slot needs revision 5 of the /],
		["figma_append_to_slot", { slotId: "1:2", nodeType: "RECTANGLE" }, "APPEND_TO_SLOT", /^Putting content in a slot needs revision 5 of the /],
		["figma_reset_slot", { instanceId: "1:2", slotName: "Content" }, "RESET_SLOT", /^Resetting a slot by its name, not its slotId, needs revision 5 of the /],
	])("%s says so, and gives no advice about the node", async (tool, args, method, start) => {
		const s = serverWith({ A: { revision: 4 } });
		const server = new McpServer({ name: "t", version: "0" });
		registerSlotTools(server, async (fileKey?: string) => new WebSocketConnector(s.server, fileKey));
		const reply = await (server as any)._registeredTools[tool].handler(args);
		expect(reply.isError).toBe(true);
		const text = pluginTooOldMessage(method, args, { fileName: "Design", forkPluginRevision: 4 }, MANIFEST);
		expect(text).toMatch(start);
		expect(JSON.parse(reply.content[0].text)).toEqual({ error: text });
		expect(s.sent).toEqual([]);
	});
});

describe("figma_lint_design on revision 3", () => {
	/** The tool through the real connector, with its replies explained as every server's are. */
	function lintOn(revision: Revision) {
		const s = serverWith({ A: { revision } });
		const server = new McpServer({ name: "t", version: "0" });
		registerWriteTools(server, async (fileKey?: string) => new WebSocketConnector(s.server, fileKey));
		attachReplyExplanations(server);
		const lint = async (args: object) => {
			const call = (server as any)._registeredTools.figma_lint_design.handler(args, {}) as Promise<any>;
			await new Promise((r) => setImmediate(r));
			s.answer({ success: true, data: { findings: [] } });
			const reply = await call;
			return { isError: reply.isError, body: JSON.parse(reply.content[0].text) };
		};
		return { ...s, lint };
	}

	it.each([
		["no tokenRoles", {}],
		["an empty tokenRoles", { tokenRoles: {} }],
	])("%s: the lint is sent", async (_name, args) => {
		const { lint, sent } = lintOn(3);
		const { isError, body } = await lint(args);
		expect(isError).toBeUndefined();
		expect(body).toEqual({ findings: [] });
		expect(sent).toHaveLength(1);
		expect(sent[0].params).not.toHaveProperty("tokenRolesGiven");
	});

	it.each([
		["a list", { tokenRoles: { background: ["canvas"] } }],
		["an empty list", { tokenRoles: { background: [] } }],
	])("%s: refused, with no advice to start the plugin", async (_name, args) => {
		const { lint, sent } = lintOn(3);
		const { isError, body } = await lint(args);
		expect(isError).toBe(true);
		expect(body.error).toBe(pluginTooOldMessage("LINT_DESIGN", { tokenRolesGiven: true }, { fileName: "Design", forkPluginRevision: 3 }, MANIFEST));
		expect(body).not.toHaveProperty("hint");
		expect(sent).toEqual([]);
	});

	it("revision 4 carries out the same call", async () => {
		const { lint, sent } = lintOn(4);
		expect((await lint({ tokenRoles: { background: ["canvas"] } })).isError).toBeUndefined();
		expect(sent[0].params).toMatchObject({ tokenRoles: { background: ["canvas"] }, tokenRolesGiven: true });
	});
});
