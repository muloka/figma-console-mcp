/**
 * Slot Tools Tests
 *
 * Unit tests for Figma Slots MCP tools.
 */

import { asRegisterTool } from "./helpers/as-register-tool";
import { registerSlotTools } from "../src/core/slot-tools";

interface RegisteredTool {
	name: string;
	description: string;
	schema: Record<string, unknown>;
	handler: (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }>;
}

function createMockServer() {
	const tools: Record<string, RegisteredTool> = {};
	return {
		registerTool: jest.fn(
			asRegisterTool((name: string, description: string, schema: Record<string, unknown>, handler: RegisteredTool["handler"]) => {
				tools[name] = { name, description, schema, handler };
			}),
		),
		_tools: tools,
		_getTool(name: string): RegisteredTool {
			return tools[name];
		},
	};
}

function createMockConnector(overrides: Record<string, jest.Mock> = {}) {
	return {
		createSlot: jest.fn().mockResolvedValue({
			success: true,
			slot: {
				id: "1:10",
				name: "Content",
				type: "SLOT",
				propertyKey: "Content#1:10",
				width: 320,
				height: 200,
				layoutMode: "VERTICAL",
			},
		}),
		getSlots: jest.fn().mockResolvedValue({
			success: true,
			data: {
				nodeId: "1:2",
				nodeType: "INSTANCE",
				count: 1,
				slots: [
					{
						id: "1:10",
						name: "Content",
						type: "SLOT",
						propertyKey: "Content#1:10",
						children: [],
					},
				],
			},
		}),
		appendToSlot: jest.fn().mockResolvedValue({
			success: true,
			slot: { id: "1:10", name: "Content" },
			appendedNode: { id: "1:11", name: "Button", type: "FRAME" },
		}),
		resetSlot: jest.fn().mockResolvedValue({
			success: true,
			slot: { id: "1:10", name: "Content", childCount: 0 },
		}),
		executeCodeViaUI: jest.fn().mockResolvedValue({
			success: true,
			result: { propertyKey: "Content#1:10", frameId: "1:5", frameName: "Content" },
		}),
		...overrides,
	};
}

describe("registerSlotTools", () => {
	test("registers all five slot tools", () => {
		const server = createMockServer();
		registerSlotTools(server as never, async () => createMockConnector());

		expect(Object.keys(server._tools).sort()).toEqual([
			"figma_add_slot_property",
			"figma_append_to_slot",
			"figma_create_slot",
			"figma_get_slots",
			"figma_reset_slot",
		]);
	});

	test("figma_create_slot calls connector.createSlot", async () => {
		const server = createMockServer();
		const connector = createMockConnector();
		registerSlotTools(server as never, async () => connector);

		const result = await server._getTool("figma_create_slot").handler({
			nodeId: "1:2",
			name: "Content",
			width: 320,
			height: 200,
			layoutMode: "VERTICAL",
		});

		expect(connector.createSlot).toHaveBeenCalledWith("1:2", {
			name: "Content",
			width: 320,
			height: 200,
			layoutMode: "VERTICAL",
		});
		expect(result.isError).toBeUndefined();
		const payload = JSON.parse(result.content[0].text);
		expect(payload.success).toBe(true);
		expect(payload.slot.name).toBe("Content");
	});

	test("figma_get_slots returns slot list", async () => {
		const server = createMockServer();
		const connector = createMockConnector();
		registerSlotTools(server as never, async () => connector);

		const result = await server._getTool("figma_get_slots").handler({ nodeId: "1:2" });
		expect(connector.getSlots).toHaveBeenCalledWith("1:2");
		const payload = JSON.parse(result.content[0].text);
		expect(payload.count).toBe(1);
		expect(payload.slots[0].name).toBe("Content");
	});

	test("figma_append_to_slot requires slot target and content source", async () => {
		const server = createMockServer();
		registerSlotTools(server as never, async () => createMockConnector());

		const missingTarget = await server._getTool("figma_append_to_slot").handler({
			sourceNodeId: "1:99",
		});
		expect(missingTarget.isError).toBe(true);

		const missingSource = await server._getTool("figma_append_to_slot").handler({
			slotId: "1:10",
		});
		expect(missingSource.isError).toBe(true);
	});

	test("figma_append_to_slot clones into slot by slotId", async () => {
		const server = createMockServer();
		const connector = createMockConnector();
		registerSlotTools(server as never, async () => connector);

		const result = await server._getTool("figma_append_to_slot").handler({
			slotId: "1:10",
			sourceNodeId: "1:99",
			clearExisting: true,
		});

		expect(connector.appendToSlot).toHaveBeenCalledWith(
			expect.objectContaining({
				slotId: "1:10",
				sourceNodeId: "1:99",
				clearExisting: true,
			}),
		);
		expect(result.isError).toBeUndefined();
	});

	test("figma_reset_slot resolves by instanceId + slotName", async () => {
		const server = createMockServer();
		const connector = createMockConnector();
		registerSlotTools(server as never, async () => connector);

		await server._getTool("figma_reset_slot").handler({
			instanceId: "1:2",
			slotName: "Content",
		});

		expect(connector.resetSlot).toHaveBeenCalledWith({
			instanceId: "1:2",
			slotName: "Content",
		});
	});

	test("figma_add_slot_property executes binding code", async () => {
		const server = createMockServer();
		const connector = createMockConnector();
		registerSlotTools(server as never, async () => connector);

		const result = await server._getTool("figma_add_slot_property").handler({
			nodeId: "1:2",
			propertyName: "Content",
			frameNodeId: "1:5",
			description: "Main content area",
		});

		expect(connector.executeCodeViaUI).toHaveBeenCalled();
		const payload = JSON.parse(result.content[0].text);
		expect(payload.success).toBe(true);
		expect(payload.result.propertyKey).toBe("Content#1:10");
	});
});

describe("figma_add_slot_property's inputs", () => {
	const ONE_OF = "Give propertyName to make a new slot property, or propertyKey to join one the component already has. Give one of them.";
	const NEW_ONLY = 'description and preferredValues belong to a new property. "Content#1:3" already exists, so leave them out.';
	test.each([
		["both a name and a key", { propertyName: "Content", propertyKey: "Content#1:3" }, ONE_OF],
		["neither", {}, ONE_OF],
		["a key with a description", { propertyKey: "Content#1:3", description: "Main content" }, NEW_ONLY],
		["a key with preferred values", { propertyKey: "Content#1:3", preferredValues: [] }, NEW_ONLY],
	])("%s is refused, and nothing is sent", async (_, args, error) => {
		const server = createMockServer();
		const connector = createMockConnector();
		const connect = jest.fn(async () => connector);
		registerSlotTools(server as never, connect);
		const result = await server._getTool("figma_add_slot_property").handler({ nodeId: "1:2", frameNodeId: "1:5", ...args });
		expect(result.isError).toBe(true);
		expect(JSON.parse(result.content[0].text).error).toBe(error);
		expect(connect).not.toHaveBeenCalled();
	});
});

describe("WebSocket slot commands", () => {
	test("connector exposes slot methods", async () => {
		const { WebSocketConnector } = await import("../src/core/websocket-connector");
		const mockServer = {
			isClientConnected: () => false,
			sendCommand: jest.fn().mockResolvedValue({ success: true }),
		};
		const connector = new WebSocketConnector(mockServer as never);

		await connector.createSlot("1:2", { name: "Content" });
		expect(mockServer.sendCommand).toHaveBeenCalledWith("CREATE_SLOT", {
			nodeId: "1:2",
			name: "Content",
		});

		await connector.getSlots("1:2");
		expect(mockServer.sendCommand).toHaveBeenCalledWith("GET_SLOTS", { nodeId: "1:2" });

		await connector.appendToSlot({ slotId: "1:10", sourceNodeId: "1:99" });
		expect(mockServer.sendCommand).toHaveBeenCalledWith("APPEND_TO_SLOT", {
			slotId: "1:10",
			sourceNodeId: "1:99",
		});

		await connector.resetSlot({ slotId: "1:10" });
		expect(mockServer.sendCommand).toHaveBeenCalledWith("RESET_SLOT", { slotId: "1:10" });
	});
});

describe("figma_add_slot_property's script and a deleted node", () => {
	const DOC = { type: "DOCUMENT", removed: false, parent: null };
	const PAGE = { type: "PAGE", removed: false, parent: DOC };
	/** A removed node: answers removed, id and then; every other read throws. */
	const removedNode = (id: string) =>
		new Proxy({}, {
			get(_t, prop) {
				if (prop === "removed") return true;
				if (prop === "id") return id;
				if (prop === "then") return undefined;
				throw new Error(`The node with id ${id} does not exist`);
			},
		});

	async function run(nodes: Record<string, unknown>) {
		const server = createMockServer();
		const connector = createMockConnector();
		registerSlotTools(server as never, async () => connector);
		await server._getTool("figma_add_slot_property").handler({
			nodeId: "1:2",
			propertyName: "Content",
			frameNodeId: "1:5",
		});
		const script: string = connector.executeCodeViaUI.mock.calls[0][0];
		const figma = { getNodeByIdAsync: async (id: string) => nodes[id] ?? null };
		return new Function("figma", "return (async () => {\n" + script + "\n})();")(figma);
	}

	it("refuses a deleted component", async () => {
		const addComponentProperty = jest.fn();
		const component = { id: "1:2", type: "COMPONENT", removed: false, remote: false, parent: null, addComponentProperty };
		const frame = { id: "1:5", type: "FRAME", removed: false, parent: component };
		await expect(run({ "1:2": component, "1:5": frame })).rejects.toThrow(/isn't on a page/);
		expect(addComponentProperty).not.toHaveBeenCalled();
	});

	it("refuses a removed frame", async () => {
		const addComponentProperty = jest.fn();
		const component = { id: "1:2", type: "COMPONENT", removed: false, remote: false, parent: PAGE, addComponentProperty };
		await expect(run({ "1:2": component, "1:5": removedNode("1:5") })).rejects.toThrow(/isn't on a page/);
		expect(addComponentProperty).not.toHaveBeenCalled();
	});

	it("still adds the property to a live component and frame", async () => {
		const addComponentProperty = jest.fn().mockReturnValue("Content#1:9");
		const component = { id: "1:2", type: "COMPONENT", removed: false, remote: false, parent: PAGE, addComponentProperty };
		const frame = { id: "1:5", type: "FRAME", name: "F", removed: false, parent: component, componentPropertyReferences: {} };
		await expect(run({ "1:2": component, "1:5": frame })).resolves.toMatchObject({ propertyKey: "Content#1:9" });
	});
});
