import { asRegisterTool } from "./helpers/as-register-tool";
import { createFakeFigma, runScript, type FakeCall } from "./helpers/fake-figma";
import { registerWriteTools } from "../src/core/write-tools";

interface RegisteredTool {
	name: string;
	description: string;
	schema: any;
	handler: (args: any) => Promise<any>;
}

function createMockServer() {
	const tools: Record<string, RegisteredTool> = {};
	return {
		registerTool: jest.fn(
			asRegisterTool((name: string, description: string, schema: any, handler: any) => {
				tools[name] = { name, description, schema, handler };
			}),
		),
		_getTool(name: string): RegisteredTool {
			return tools[name];
		},
	};
}

function body(result: any): any {
	return JSON.parse(result.content[0].text);
}

const SETUP_ARGS = {
	collectionName: "c",
	modes: ["A", "B"],
	tokens: [{ name: "t", resolvedType: "COLOR", values: { A: "#000000" } }],
};

describe("figma_setup_design_tokens structured script errors", () => {
	it("forwards a script-returned error object as isError with its fields", async () => {
		const executeCodeViaUI = jest.fn().mockResolvedValue({
			success: true,
			result: {
				error:
					'Mode "B" could not be added: in addMode: Limited to 10 modes only — collection rolled back, nothing was created.',
				planModeLimit: 10,
				requested: 12,
				rolledBack: true,
			},
		});
		const server = createMockServer();
		registerWriteTools(server as any, async () => ({ executeCodeViaUI }));
		const result = await server
			._getTool("figma_setup_design_tokens")
			.handler(SETUP_ARGS);
		expect(result.isError).toBe(true);
		const b = body(result);
		expect(b.error).toContain("Limited to 10 modes only");
		expect(b.planModeLimit).toBe(10);
		expect(b.requested).toBe(12);
		expect(b.rolledBack).toBe(true);
		expect(b.hint).toContain("plan");
		expect(b.success).toBeUndefined();
	});

	it("success path is unchanged", async () => {
		const executeCodeViaUI = jest.fn().mockResolvedValue({
			success: true,
			result: {
				collectionId: "VariableCollectionId:1:2",
				collectionName: "c",
				modes: { A: "1:0", B: "1:1" },
				created: 1,
				failed: 0,
				results: [{ success: true, name: "t", id: "VariableID:1:3" }],
				warnings: [],
			},
		});
		const server = createMockServer();
		registerWriteTools(server as any, async () => ({ executeCodeViaUI }));
		const result = await server
			._getTool("figma_setup_design_tokens")
			.handler(SETUP_ARGS);
		expect(result.isError).toBeUndefined();
		expect(body(result).success).toBe(true);
	});

	it("the embedded script rolls back the collection and parses the plan limit", async () => {
		const executeCodeViaUI = jest
			.fn()
			.mockResolvedValue({ success: true, result: { created: 0, failed: 0, results: [], warnings: [] } });
		const server = createMockServer();
		registerWriteTools(server as any, async () => ({ executeCodeViaUI }));
		await server._getTool("figma_setup_design_tokens").handler(SETUP_ARGS);
		const script: string = executeCodeViaUI.mock.calls[0][0];
		expect(script).toContain("collection.remove()");
		expect(script).toContain("planModeLimit");
		expect(script).toContain("Limited to (\\d+) modes");
	});

	it("modes schema allows up to 40 and rejects 41", () => {
		const server = createMockServer();
		registerWriteTools(server as any, async () => ({}));
		const modesSchema = server._getTool("figma_setup_design_tokens").schema
			.modes;
		expect(modesSchema.safeParse(Array(10).fill("m")).success).toBe(true);
		expect(modesSchema.safeParse(Array(40).fill("m")).success).toBe(true);
		expect(modesSchema.safeParse(Array(41).fill("m")).success).toBe(false);
	});

	it("modes schema refuses an empty mode name", () => {
		const server = createMockServer();
		registerWriteTools(server as any, async () => ({}));
		const modesSchema = server._getTool("figma_setup_design_tokens").schema
			.modes;
		expect(modesSchema.safeParse(["Light", ""]).success).toBe(false);
		expect(modesSchema.safeParse(["Light"]).success).toBe(true);
	});

	it("batch-create failure rows identify already-created variables", async () => {
		const executeCodeViaUI = jest
			.fn()
			.mockResolvedValue({ success: true, result: { created: 0, failed: 0, results: [] } });
		const server = createMockServer();
		registerWriteTools(server as any, async () => ({ executeCodeViaUI }));
		await server._getTool("figma_batch_create_variables").handler({
			collectionId: "VariableCollectionId:1:2",
			variables: [{ name: "t", resolvedType: "COLOR" }],
		});
		const script: string = executeCodeViaUI.mock.calls[0][0];
		expect(script).toContain("created: true");
		expect(script).toContain("valueSet: false");
	});
});

describe("figma_setup_design_tokens rollback, run against the fake figma (#83)", () => {
	// Runs setup's real script against a fake figma over an empty file, as
	// runAgainst does in tests/write-tools.test.ts.
	async function runSetup(throwOn: (call: FakeCall) => string | undefined) {
		const fake = createFakeFigma({ variableCollections: [], variables: [] }, { throwOn });
		const onVariableWrite = jest.fn();
		const server = createMockServer();
		registerWriteTools(
			server as any,
			async () => ({
				executeCodeViaUI: async (script: string) => ({ success: true, result: await runScript(fake, script) }),
			}),
			{ onVariableWrite },
		);
		const result = await server._getTool("figma_setup_design_tokens").handler(SETUP_ARGS);
		const createdId = fake.calls.find((c) => c.method === "createVariableCollection")?.collectionId;
		return { result, b: body(result), fake, onVariableWrite, createdId };
	}

	it("a throwing rename removes the collection, reports rolledBack, and gives no plan-limit hint", async () => {
		const { result, b, fake, onVariableWrite } = await runSetup((call) =>
			call.method === "renameMode" ? "in renameMode: boom" : undefined,
		);
		expect(result.isError).toBe(true);
		expect(b.rolledBack).toBe(true);
		expect(b.error).toContain('The first mode could not be named "A": in renameMode: boom');
		expect(b.error).toContain("collection rolled back, nothing was created.");
		expect(b.planModeLimit).toBeNull();
		expect(b.hint).toBeUndefined();
		expect(b.collectionId).toBeUndefined();
		expect(onVariableWrite).not.toHaveBeenCalled();
		expect(fake.snapshot().variableCollections).toEqual([]);
	});

	it("a throwing remove() reports rolledBack: false, the collection id, and how to remove it", async () => {
		const { result, b, fake, onVariableWrite, createdId } = await runSetup((call) => {
			if (call.method === "addMode") return "in addMode: Limited to 4 modes only";
			if (call.method === "removeCollection") return "in remove: boom";
			return undefined;
		});
		expect(result.isError).toBe(true);
		expect(createdId).toBeDefined();
		expect(b.rolledBack).toBe(false);
		expect(b.collectionId).toBe(createdId);
		expect(b.error).toContain('Mode "B" could not be added: in addMode: Limited to 4 modes only');
		expect(b.error).toContain('removing the collection failed (in remove: boom), so collection "c" may still be in the file');
		expect(b.hint).toContain(`Collection ${createdId} may still be in the file`);
		expect(b.hint).toContain("figma_delete_variable_collection");
		expect(b.hint).not.toContain("plan limits");
		expect(b.planModeLimit).toBe(4);
		expect(b.requested).toBe(2);
		expect(onVariableWrite).toHaveBeenCalledTimes(1);
		expect(fake.snapshot().variableCollections.map((c) => c.id)).toEqual([createdId]);
	});

	it("a throwing remove() after a failed rename reports rolledBack: false too", async () => {
		const { b, fake, createdId } = await runSetup((call) => {
			if (call.method === "renameMode") return "in renameMode: boom";
			if (call.method === "removeCollection") return "in remove: boom";
			return undefined;
		});
		expect(b.rolledBack).toBe(false);
		expect(b.collectionId).toBe(createdId);
		expect(b.error).toContain('The first mode could not be named "A": in renameMode: boom');
		expect(b.error).toContain("may still be in the file");
		expect(b.planModeLimit).toBeNull();
		expect(b.hint).toContain("figma_delete_variable_collection");
		expect(fake.snapshot().variableCollections.map((c) => c.id)).toEqual([createdId]);
	});

	it("gives the plan-limit hint only with planModeLimit", async () => {
		const { result, b, fake } = await runSetup((call) =>
			call.method === "addMode" ? "in addMode: boom" : undefined,
		);
		expect(result.isError).toBe(true);
		expect(b.error).toContain('Mode "B" could not be added: in addMode: boom');
		expect(b.rolledBack).toBe(true);
		expect(b.planModeLimit).toBeNull();
		expect(b.hint).toBeUndefined();
		expect(fake.snapshot().variableCollections).toEqual([]);
	});
});
