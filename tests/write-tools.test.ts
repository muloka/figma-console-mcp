/**
 * Write Tools Tests
 *
 * Unit tests for registerWriteTools() — testing actual behavior,
 * response shapes, edge cases, and code generation logic.
 */

import { PLUGIN_NAME } from "../src/core/plugin-name";
import { asRegisterTool } from "./helpers/as-register-tool";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { registerWriteTools, sandboxSafeJson } from "../src/core/write-tools";
import { COMMAND_MAY_HAVE_RUN, CancelledCommandError } from "../src/core/cancelled-command";
import { FigmaWebSocketServer } from "../src/core/websocket-server";
import { handlerSource } from "./helpers/plugin-handlers";
import { sliceSection } from "./helpers/plugin-sections";
import {
	componentSetTimeoutMs,
	componentSetVariantCount,
} from "../src/core/websocket-connector";

// ============================================================================
// Mock infrastructure
// ============================================================================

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
			})
		),
		_tools: tools,
		_getTool(name: string): RegisteredTool {
			return tools[name];
		},
	};
}

function createMockConnector(overrides: Record<string, jest.Mock> = {}) {
	return {
		executeCodeViaUI: jest.fn().mockResolvedValue({
			success: true,
			result: { id: "1:1" },
			error: null,
			resultAnalysis: { type: "object", warning: null },
			fileContext: { fileName: "Test", fileKey: "abc" },
		}),
		updateVariable: jest.fn().mockResolvedValue({ success: true, variable: { id: "v1", name: "color" } }),
		createVariable: jest.fn().mockResolvedValue({ success: true, variable: { id: "v2", name: "newVar" } }),
		createVariableCollection: jest.fn().mockResolvedValue({ success: true, collection: { id: "c1", name: "Colors" } }),
		deleteVariable: jest.fn().mockResolvedValue({ success: true, deleted: { id: "v1" } }),
		deleteVariableCollection: jest.fn().mockResolvedValue({ success: true, deleted: { id: "c1" } }),
		renameVariable: jest.fn().mockResolvedValue({ success: true, variable: { id: "v1", name: "renamed" }, oldName: "old" }),
		addMode: jest.fn().mockResolvedValue({ success: true, collection: { id: "c1", modes: [] } }),
		renameMode: jest.fn().mockResolvedValue({ success: true, collection: { id: "c1" }, oldName: "old" }),
		instantiateComponent: jest.fn().mockResolvedValue({ success: true, instance: { id: "i1" } }),
		setNodeDescription: jest.fn().mockResolvedValue({ success: true }),
		addComponentProperty: jest.fn().mockResolvedValue({ success: true, property: { name: "prop1" } }),
		editComponentProperty: jest.fn().mockResolvedValue({ success: true, property: { name: "prop1" } }),
		deleteComponentProperty: jest.fn().mockResolvedValue({ success: true, deleted: true }),
		resizeNode: jest.fn().mockResolvedValue({ success: true, node: { id: "n1", width: 200, height: 100 } }),
		moveNode: jest.fn().mockResolvedValue({ success: true, node: { id: "n1", x: 10, y: 20 } }),
		setImageFill: jest.fn().mockResolvedValue({ success: true, imageHash: "hash123" }),
		cloneNode: jest.fn().mockResolvedValue({ success: true, node: { id: "n2" } }),
		deleteNode: jest.fn().mockResolvedValue({ success: true, deleted: { id: "n1" } }),
		renameNode: jest.fn().mockResolvedValue({ success: true, node: { id: "n1", name: "new" } }),
		setTextContent: jest.fn().mockResolvedValue({ success: true, node: { id: "n1" } }),
		createChildNode: jest.fn().mockResolvedValue({ success: true, child: { id: "n3" } }),
		createComponentSet: jest.fn().mockResolvedValue({
			success: true,
			data: {
				componentSet: { id: "99:1", name: "Button", key: "setkey", x: 0, y: 0, width: 400, height: 300, parentId: "0:1" },
				variantCount: 2,
				variants: [
					{ id: "99:2", name: "State=default", key: "vkey1" },
					{ id: "99:3", name: "State=hover", key: "vkey2" },
				],
				propertyDefinitions: {
					State: { type: "VARIANT", defaultValue: "default", variantOptions: ["default", "hover"] },
				},
			},
		}),
		lintDesign: jest.fn().mockResolvedValue({
			success: true,
			data: { rootNodeId: "0:1", nodesScanned: 10, categories: [], summary: { total: 0 } },
		}),
		...overrides,
	};
}

function parseResult(result: any): any {
	return JSON.parse(result.content[0].text);
}

// ============================================================================
// Tests
// ============================================================================

describe("Write Tools", () => {
	let server: ReturnType<typeof createMockServer>;
	let mockConnector: ReturnType<typeof createMockConnector>;

	beforeEach(() => {
		server = createMockServer();
		mockConnector = createMockConnector();
		registerWriteTools(server as any, async () => mockConnector as any);
	});

	// ========================================================================
	// Registration
	// ========================================================================

	it("registers all 31 write tools", () => {
		expect(server.registerTool).toHaveBeenCalledTimes(31);
	});

	// ========================================================================
	// figma_execute — behavioral tests
	// ========================================================================

	describe("figma_execute", () => {
		it("says what one undo takes back, and that a script awaits its own work (#90)", () => {
			const { description } = server._getTool("figma_execute");
			const undo = description.split("\n").find((line) => line.startsWith("**UNDO:**"));
			expect(undo).toContain("plugin revision 5");
			expect(undo).toMatch(/\bawait\b/i);
			for (const call of ["createSlot()", "addComponentProperty()", "deleteComponentProperty()", "resetSlot()"]) {
				expect(undo).toContain(call);
			}
		});

		it("caps timeout at 30000ms even when higher value requested", async () => {
			const tool = server._getTool("figma_execute");
			await tool.handler({ code: "return 1", timeout: 99999 });

			expect(mockConnector.executeCodeViaUI).toHaveBeenCalledWith("return 1", 30000);
		});

		it("passes through smaller timeouts unchanged", async () => {
			const tool = server._getTool("figma_execute");
			await tool.handler({ code: "return 1", timeout: 3000 });

			expect(mockConnector.executeCodeViaUI).toHaveBeenCalledWith("return 1", 3000);
		});

		it("reports a returned node as { id } only, and a postMessage unwrap failure as a script that ran", async () => {
			const tool = server._getTool("figma_execute");
			const stripped = parseResult(await tool.handler({ code: "return n", timeout: 5000 }));
			expect(stripped.resultAnalysis.strippedValues).toEqual({ count: 1, paths: ["result"] });

			mockConnector.executeCodeViaUI.mockResolvedValueOnce({
				success: false,
				error: "Error: in postMessage: Cannot unwrap symbol",
			});
			const failed = parseResult(await tool.handler({ code: "return figma.mixed", timeout: 5000 }));
			expect(failed.scriptRan).toBe(true);
			expect(failed.hint).toMatch(/^The script ran to completion/);
			expect(failed).not.toHaveProperty("outcomeUnknown");
		});

		it("marks the outcome unknown when the command was cancelled (#87)", async () => {
			const cancelled = new CancelledCommandError("replaced");
			mockConnector.executeCodeViaUI.mockRejectedValueOnce(cancelled);
			const tool = server._getTool("figma_execute");
			const result = await tool.handler({ code: "figma.saveVersionHistoryAsync('x')", timeout: 5000 });

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.error).toBe(cancelled.message);
			expect(parsed.outcomeUnknown).toBe(true);
		});

		it.each([
			["a time-out", new Error("Request timed out")],
			[
				"a not-connected refusal for a file key that is the marker's words",
				new Error(new FigmaWebSocketServer({ port: 0 }).targetNotConnectedMessage(COMMAND_MAY_HAVE_RUN)),
			],
		])("doesn't mark the outcome unknown for %s", async (_name, error) => {
			mockConnector.executeCodeViaUI.mockRejectedValueOnce(error);
			const tool = server._getTool("figma_execute");
			const result = await tool.handler({ code: "return 1", timeout: 5000 });

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.error).toBe(error.message);
			expect(parsed).not.toHaveProperty("outcomeUnknown");
		});

		it("returns resultAnalysis and fileContext in response", async () => {
			mockConnector.executeCodeViaUI.mockResolvedValueOnce({
				success: true,
				result: { id: "1:1", name: "Frame" },
				error: null,
				resultAnalysis: { type: "object", warning: null },
				fileContext: { fileName: "Test", fileKey: "abc" },
			});
			const tool = server._getTool("figma_execute");
			const result = await tool.handler({ code: "return 42", timeout: 5000 });
			const parsed = parseResult(result);

			expect(parsed.resultAnalysis).toEqual({ type: "object", warning: null });
			expect(parsed.fileContext).toEqual({ fileName: "Test", fileKey: "abc" });
			expect(parsed.timestamp).toBeDefined();
		});

		it("includes a hint in error responses", async () => {
			mockConnector.executeCodeViaUI.mockRejectedValue(new Error("Timeout"));
			const tool = server._getTool("figma_execute");
			const result = await tool.handler({ code: "slow()", timeout: 5000 });

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.hint).toContain(PLUGIN_NAME);
		});
	});

	describe("figma_batch_update_variables script behavior", () => {
		it("resolves VariableID: aliases and rejects invalid hex colors instead of writing NaN", async () => {
			let capturedScript = "";
			mockConnector.executeCodeViaUI.mockImplementation(async (script: string) => {
				capturedScript = script;
				return { success: true, result: { updated: 0, failed: 0, results: [] } };
			});

			const tool = server._getTool("figma_batch_update_variables");
			await tool.handler({
				updates: [
					{ variableId: "VariableID:1:1", modeId: "1:0", value: "VariableID:2:2" },
					{ variableId: "VariableID:1:2", modeId: "1:0", value: "#336699" },
					{ variableId: "VariableID:1:3", modeId: "1:0", value: "#F088" },
					{ variableId: "VariableID:1:4", modeId: "1:0", value: "not-a-hex" },
				],
			});

			const setCalls: Array<{ id: string; modeId: string; value: unknown }> = [];
			const fakeFigma = {
				variables: {
					getVariableByIdAsync: async (id: string) => ({
						id,
						name: `var-${id}`,
						resolvedType: "COLOR",
						setValueForMode: (modeId: string, value: unknown) => {
							setCalls.push({ id, modeId, value });
						},
					}),
				},
			};

			const fn = new Function("figma", `return (async () => {\n${capturedScript}\n})();`);
			const out = await fn(fakeFigma);

			expect(out.updated).toBe(3);
			expect(out.failed).toBe(1);
			expect(setCalls[0]).toEqual({
				id: "VariableID:1:1",
				modeId: "1:0",
				value: { type: "VARIABLE_ALIAS", id: "VariableID:2:2" },
			});
			expect(setCalls[1].id).toBe("VariableID:1:2");
			expect(setCalls[1].value).toEqual({
				r: 0x33 / 255,
				g: 0x66 / 255,
				b: 0x99 / 255,
				a: 1,
			});
			expect(setCalls[2]).toEqual({
				id: "VariableID:1:3",
				modeId: "1:0",
				value: {
					r: 1,
					g: 0,
					b: 0x88 / 255,
					a: 0x88 / 255,
				},
			});
			expect(out.results[3].success).toBe(false);
			expect(out.results[3].error).toContain("Invalid hex color");
		});
	});

	describe("a batch where every item failed is an error (#57)", () => {
		// Runs the tool's real script against a fake figma and hands its return value back.
		async function runAgainst(toolName: string, args: any, figma: any) {
			mockConnector.executeCodeViaUI.mockImplementation(async (script: string) => {
				const fn = new Function("figma", `return (async () => {\n${script}\n})();`);
				return { success: true, result: await fn(figma) };
			});
			return server._getTool(toolName).handler(args);
		}

		function fakeVariable(id: string, opts: { failValues?: boolean; failModes?: string[] } = {}) {
			return {
				id,
				name: `var-${id}`,
				resolvedType: "FLOAT",
				description: "",
				setValueForMode: (modeId?: string) => {
					if (opts.failValues || (modeId !== undefined && opts.failModes?.includes(modeId))) throw new Error("Invalid mode");
				},
			};
		}

		const CREATE_ARGS = {
			collectionId: "VariableCollectionId:1:1",
			variables: [
				{ name: "a", resolvedType: "FLOAT", valuesByMode: { "1:0": 1 } },
				{ name: "b", resolvedType: "FLOAT", valuesByMode: { "1:0": 2 } },
			],
		};

		it("figma_batch_create_variables: a collection that isn't in the file", async () => {
			const result = await runAgainst("figma_batch_create_variables", CREATE_ARGS, {
				variables: { getVariableCollectionByIdAsync: async () => null },
			});
			expect(result.isError).toBe(true);
			const out = parseResult(result);
			expect(out.success).toBe(false);
			expect(out.created).toBe(0);
			expect(out.failed).toBe(2);
			expect(out.results.map((r: any) => r.error)).toEqual([
				"Collection not found: VariableCollectionId:1:1",
				"Collection not found: VariableCollectionId:1:1",
			]);
			expect(out.message).toBe("Batch created 0 variables (2 failed).");
		});

		it("figma_batch_create_variables: every value failed, and the variables that exist stay listed", async () => {
			let n = 0;
			const result = await runAgainst("figma_batch_create_variables", CREATE_ARGS, {
				variables: {
					getVariableCollectionByIdAsync: async (id: string) => ({ id }),
					createVariable: () => fakeVariable(`VariableID:2:${++n}`, { failValues: true }),
				},
			});
			expect(result.isError).toBe(true);
			const out = parseResult(result);
			expect(out.success).toBe(false);
			expect(out.created).toBe(0);
			expect(out.results).toEqual([
				expect.objectContaining({ success: false, name: "a", created: true, id: "VariableID:2:1", valueSet: false, valueErrors: ['mode "1:0": Error: Invalid mode'], error: 'No value was set: mode "1:0": Error: Invalid mode' }),
				expect.objectContaining({ success: false, name: "b", created: true, id: "VariableID:2:2", valueSet: false }),
			]);
			expect(out.message).toContain("2 of them exist without their values");
		});

		it("figma_batch_create_variables: a partial batch still succeeds", async () => {
			const result = await runAgainst("figma_batch_create_variables", CREATE_ARGS, {
				variables: {
					getVariableCollectionByIdAsync: async (id: string) => ({ id }),
					createVariable: (name: string) => {
						if (name === "b") throw new Error("Duplicate variable name");
						return fakeVariable("VariableID:2:1");
					},
				},
			});
			expect(result.isError).toBeUndefined();
			const out = parseResult(result);
			expect(out.success).toBe(true);
			expect(out.created).toBe(1);
			expect(out.failed).toBe(1);
		});

		const UPDATE_ARGS = {
			updates: [
				{ variableId: "VariableID:1:1", modeId: "1:0", value: 1 },
				{ variableId: "VariableID:1:2", modeId: "1:0", value: 2 },
			],
		};

		it("figma_batch_update_variables: every variable ID is wrong", async () => {
			const result = await runAgainst("figma_batch_update_variables", UPDATE_ARGS, {
				variables: { getVariableByIdAsync: async () => null },
			});
			expect(result.isError).toBe(true);
			const out = parseResult(result);
			expect(out.success).toBe(false);
			expect(out.updated).toBe(0);
			expect(out.failed).toBe(2);
			expect(out.results.map((r: any) => r.error)).toEqual([
				"Error: Variable not found: VariableID:1:1",
				"Error: Variable not found: VariableID:1:2",
			]);
		});

		it("figma_batch_update_variables: a partial batch still succeeds", async () => {
			const result = await runAgainst("figma_batch_update_variables", UPDATE_ARGS, {
				variables: {
					getVariableByIdAsync: async (id: string) => (id === "VariableID:1:1" ? fakeVariable(id) : null),
				},
			});
			expect(result.isError).toBeUndefined();
			const out = parseResult(result);
			expect(out.success).toBe(true);
			expect(out.updated).toBe(1);
			expect(out.failed).toBe(1);
		});

		const SETUP_ARGS = {
			collectionName: "Brand",
			modes: ["Light"],
			tokens: [
				{ name: "a", resolvedType: "FLOAT", values: { Light: 1 } },
				{ name: "b", resolvedType: "FLOAT", values: { Light: 2 } },
			],
		};

		function setupFigma(createVariable: (name: string) => unknown) {
			return {
				variables: {
					createVariableCollection: () => ({
						id: "VariableCollectionId:9:1",
						modes: [{ modeId: "9:0" }],
						renameMode: () => {},
						addMode: () => "9:1",
						remove: () => {},
					}),
					createVariable,
					getLocalVariablesAsync: async () => [],
					getLocalVariableCollectionsAsync: async () => [],
				},
			};
		}

		it("figma_setup_design_tokens: every token failed, and the reply says the collection is still there", async () => {
			const result = await runAgainst(
				"figma_setup_design_tokens",
				SETUP_ARGS,
				setupFigma(() => {
					throw new Error("Duplicate variable name");
				}),
			);
			expect(result.isError).toBe(true);
			const out = parseResult(result);
			expect(out.success).toBe(false);
			expect(out.collectionId).toBe("VariableCollectionId:9:1");
			expect(out.created).toBe(0);
			expect(out.failed).toBe(2);
			expect(out.results).toHaveLength(2);
			expect(out.message).toContain("still in the file");
		});

		it("figma_setup_design_tokens: a partial setup still succeeds", async () => {
			const result = await runAgainst(
				"figma_setup_design_tokens",
				SETUP_ARGS,
				setupFigma((name: string) => {
					if (name === "b") throw new Error("Duplicate variable name");
					return fakeVariable("VariableID:9:2");
				}),
			);
			expect(result.isError).toBeUndefined();
			const out = parseResult(result);
			expect(out.success).toBe(true);
			expect(out.created).toBe(1);
			expect(out.failed).toBe(1);
		});

		describe("a token with no value set (#59)", () => {
			it("batch create: one mode set and one rejected, so the variable is created with valueErrors", async () => {
				let n = 0;
				const result = await runAgainst(
					"figma_batch_create_variables",
					{
						collectionId: "VariableCollectionId:1:1",
						variables: [
							{ name: "a", resolvedType: "FLOAT", valuesByMode: { "1:0": 1, "1:1": 2 } },
							{ name: "b", resolvedType: "FLOAT", valuesByMode: { "1:0": 1, "1:1": 2 } },
						],
					},
					{
						variables: {
							getVariableCollectionByIdAsync: async (id: string) => ({ id }),
							createVariable: () => fakeVariable(`VariableID:2:${++n}`, { failModes: ["1:1"] }),
						},
					},
				);
				expect(result.isError).toBeUndefined();
				const out = parseResult(result);
				expect(out.success).toBe(true);
				expect(out.created).toBe(2);
				expect(out.failed).toBe(0);
				expect(out.message).toBe(
					"Batch created 2 variables (0 failed). 2 of them have modes that weren't set: see valueErrors in results.",
				);
				expect(out.results[0]).toMatchObject({
					success: true,
					name: "a",
					id: "VariableID:2:1",
					valueErrors: ['mode "1:1": Error: Invalid mode'],
				});
			});

			it("batch create: a variable with no valuesByMode is created", async () => {
				const result = await runAgainst(
					"figma_batch_create_variables",
					{ collectionId: "VariableCollectionId:1:1", variables: [{ name: "a", resolvedType: "FLOAT" }] },
					{
						variables: {
							getVariableCollectionByIdAsync: async (id: string) => ({ id }),
							createVariable: () => fakeVariable("VariableID:2:1"),
						},
					},
				);
				expect(result.isError).toBeUndefined();
				const out = parseResult(result);
				expect(out.success).toBe(true);
				expect(out.created).toBe(1);
				expect(out.results[0].valueErrors).toBeUndefined();
				expect(out.message).toBe("Batch created 1 variables (0 failed)");
			});

			const run = (tokens: any[], opts: { failValues?: boolean } = {}) => {
				let n = 0;
				return runAgainst(
					"figma_setup_design_tokens",
					{ ...SETUP_ARGS, tokens },
					setupFigma(() => fakeVariable(`VariableID:9:${++n}`, opts)),
				);
			};
			const withValues = (values: any) => SETUP_ARGS.tokens.map((t) => ({ ...t, values }));

			it("every value keyed by a mode that isn't there: the setup is an error, and its variables are listed", async () => {
				const result = await run(withValues({ light: 1 }));
				expect(result.isError).toBe(true);
				const out = parseResult(result);
				expect(out.success).toBe(false);
				expect(out.created).toBe(0);
				expect(out.failed).toBe(2);
				expect(out.collectionId).toBe("VariableCollectionId:9:1");
				expect(out.results[0]).toMatchObject({
					success: false,
					name: "a",
					created: true,
					id: "VariableID:9:1",
					valueSet: false,
					valueErrors: ["Unknown mode: light — value skipped."],
					error: "No value was set: Unknown mode: light — value skipped.",
				});
				expect(out.message).toContain("2 of them exist without their values");
			});

			it("every value rejected by Figma", async () => {
				const result = await run(withValues({ Light: 1 }), { failValues: true });
				expect(result.isError).toBe(true);
				expect(parseResult(result).results[0].valueErrors).toEqual(['mode "Light": Error: Invalid mode']);
			});

			it("every value an unresolvable reference", async () => {
				const result = await run(withValues({ Light: "{no.such.token}" }));
				expect(result.isError).toBe(true);
				const out = parseResult(result);
				expect(out.results[0].valueErrors).toEqual([
					'mode "Light": unresolvable reference {no.such.token} — value skipped.',
				]);
				expect(out.warnings).toContain(
					'Unresolvable reference {no.such.token} for token "a" (mode "Light") — no matching variable in this call or the local file. Value skipped.',
				);
			});

			it("a token with no values is created", async () => {
				const result = await run([{ name: "a", resolvedType: "FLOAT", values: {} }]);
				expect(result.isError).toBeUndefined();
				const out = parseResult(result);
				expect(out.success).toBe(true);
				expect(out.created).toBe(1);
				expect(out.failed).toBe(0);
			});
		});
	});

	describe("VARIABLE_ALIAS object values", () => {
		const ALIAS = { type: "VARIABLE_ALIAS", id: "VariableID:2:2" };
		const STR = "VariableID:2:2";

		// Minimal valid input for each of the five value-setting tools.
		const inputs: Record<string, (v: unknown) => Record<string, unknown>> = {
			figma_update_variable: (v) => ({ variableId: "VariableID:1:1", modeId: "1:0", value: v }),
			figma_create_variable: (v) => ({
				name: "n",
				collectionId: "VariableCollectionId:1:0",
				resolvedType: "COLOR",
				valuesByMode: { "1:0": v },
			}),
			figma_batch_create_variables: (v) => ({
				collectionId: "VariableCollectionId:1:0",
				variables: [{ name: "n", resolvedType: "COLOR", valuesByMode: { "1:0": v } }],
			}),
			figma_batch_update_variables: (v) => ({
				updates: [{ variableId: "VariableID:1:1", modeId: "1:0", value: v }],
			}),
			figma_setup_design_tokens: (v) => ({
				collectionName: "C",
				modes: ["Light"],
				tokens: [{ name: "t", resolvedType: "COLOR", values: { Light: v } }],
			}),
		};

		it("each value schema accepts the alias object and rejects malformed ones", () => {
			for (const [name, make] of Object.entries(inputs)) {
				const schema = z.object(server._getTool(name).schema);
				expect(schema.safeParse(make(ALIAS)).success).toBe(true);
				expect(schema.safeParse(make({ type: "ALIAS", id: "VariableID:2:2" })).success).toBe(false);
				expect(schema.safeParse(make({ type: "VARIABLE_ALIAS" })).success).toBe(false);
			}
		});

		it("alias notes: create_variable says a VariableID string never aliases; the other four say it still does", () => {
			const text = (name: string) =>
				JSON.stringify(z.toJSONSchema(z.object(server._getTool(name).schema)));
			expect(text("figma_create_variable")).toContain("never treats a 'VariableID:' string as an alias");
			expect(text("figma_create_variable")).not.toContain("still aliases today");
			for (const name of [
				"figma_update_variable",
				"figma_batch_create_variables",
				"figma_batch_update_variables",
				"figma_setup_design_tokens",
			]) {
				expect(text(name)).toContain("still aliases today");
			}
		});

		async function capture(tool: string, value: unknown): Promise<string> {
			let script = "";
			mockConnector.executeCodeViaUI.mockImplementation(async (s: string) => {
				script = s;
				return { success: true, result: {} };
			});
			await server._getTool(tool).handler(inputs[tool](value));
			return script;
		}

		function fakeFigma(setCalls: Array<{ modeId: string; value: unknown }>, resolvedType = "COLOR") {
			const variable = () => ({
				id: "VariableID:9:9",
				name: "n",
				resolvedType,
				setValueForMode: (modeId: string, value: unknown) => {
					setCalls.push({ modeId, value });
				},
			});
			const collection = {
				id: "VariableCollectionId:1:0",
				modes: [{ modeId: "1:0", name: "Mode 1" }],
				renameMode: () => {},
				addMode: () => "1:1",
				remove: () => {},
			};
			return {
				variables: {
					getVariableByIdAsync: async () => variable(),
					getVariableCollectionByIdAsync: async () => collection,
					createVariableCollection: () => collection,
					createVariable: () => variable(),
					getLocalVariablesAsync: async () => [],
					getLocalVariableCollectionsAsync: async () => [],
				},
			};
		}

		it("batch update, batch create and setup pass the object to setValueForMode exactly as the string form", async () => {
			for (const tool of [
				"figma_batch_update_variables",
				"figma_batch_create_variables",
				"figma_setup_design_tokens",
			]) {
				const run = async (value: unknown) => {
					const script = await capture(tool, value);
					const calls: Array<{ modeId: string; value: unknown }> = [];
					const fn = new Function("figma", `return (async () => {\n${script}\n})();`);
					await fn(fakeFigma(calls));
					return calls;
				};
				const fromObject = await run(ALIAS);
				const fromString = await run(STR);
				expect(fromObject).toHaveLength(1);
				expect(fromObject[0].value).toEqual({ type: "VARIABLE_ALIAS", id: "VariableID:2:2" });
				expect(fromObject).toEqual(fromString);
			}
		});

		it("figma_update_variable and figma_create_variable forward the object unchanged", async () => {
			await server._getTool("figma_update_variable").handler(inputs.figma_update_variable(ALIAS));
			expect(mockConnector.updateVariable).toHaveBeenCalledWith("VariableID:1:1", "1:0", ALIAS);

			await server._getTool("figma_create_variable").handler(inputs.figma_create_variable(ALIAS));
			expect(mockConnector.createVariable).toHaveBeenCalledWith(
				"n",
				"VariableCollectionId:1:0",
				"COLOR",
				expect.objectContaining({ valuesByMode: { "1:0": ALIAS } }),
			);
		});

		it("plain values are unchanged", async () => {
			const run = async (value: unknown) => {
				const script = await capture("figma_batch_update_variables", value);
				const calls: Array<{ modeId: string; value: unknown }> = [];
				const fn = new Function("figma", `return (async () => {\n${script}\n})();`);
				await fn(fakeFigma(calls));
				return calls[0].value;
			};
			expect(await run("#336699")).toEqual({ r: 0x33 / 255, g: 0x66 / 255, b: 0x99 / 255, a: 1 });
			// fake variable is COLOR; a number is not a string, so it passes through
			expect(await run(42)).toBe(42);
		});

		describe("composed colours (#44)", () => {
			const COMPOSED = { color: "#3366FF", opacity: { type: "VARIABLE_ALIAS", id: "VariableID:5:5" } };
			const RGBA_3366FF = { r: 0x33 / 255, g: 0x66 / 255, b: 1, a: 1 };
			const ALIAS_AT_50 = { color: ALIAS, opacity: 50 };
			const BOTH_ALIASES = { color: ALIAS, opacity: { type: "VARIABLE_ALIAS", id: "VariableID:5:5" } };
			const TRANSLUCENT = { color: "#3366FF80", opacity: { type: "VARIABLE_ALIAS", id: "VariableID:5:5" } };
			const TOOLS = Object.keys(inputs);
			const BATCH_TOOLS = ["figma_batch_update_variables", "figma_batch_create_variables", "figma_setup_design_tokens"];

			/** Runs the tool with a connector that runs its script against fakeFigma. */
			async function runScript(tool: string, input: Record<string, unknown>, resolvedType = "COLOR") {
				const calls: Array<{ modeId: string; value: unknown }> = [];
				const figma = fakeFigma(calls, resolvedType);
				mockConnector.executeCodeViaUI.mockImplementation(async (script: string) => {
					const fn = new Function("figma", `"use strict"; return (async () => {\n${script}\n})();`);
					return { success: true, result: await fn(figma) };
				});
				const res = await server._getTool(tool).handler(input);
				return { res, out: parseResult(res), calls };
			}

			function nothingSent() {
				expect(mockConnector.updateVariable).not.toHaveBeenCalled();
				expect(mockConnector.createVariable).not.toHaveBeenCalled();
				expect(mockConnector.executeCodeViaUI).not.toHaveBeenCalled();
			}

			it("every value schema accepts a composed colour; only setup takes brace references", () => {
				for (const name of TOOLS) {
					const schema = z.object(server._getTool(name).schema);
					for (const value of [COMPOSED, ALIAS_AT_50, BOTH_ALIASES, TRANSLUCENT]) {
						expect(schema.safeParse(inputs[name](value)).success).toBe(true);
					}
					expect(schema.safeParse(inputs[name]({ color: 255, opacity: 50 })).success).toBe(false);
					expect(schema.safeParse(inputs[name]({ color: "#3366FF" })).success).toBe(false);
					const refs = schema.safeParse(inputs[name]({ color: "{p.red}", opacity: "{p.pct}" })).success;
					expect({ name, refs }).toEqual({ name, refs: name === "figma_setup_design_tokens" });
				}
			});

			it("figma_update_variable and figma_create_variable send a hex colour part as rgba", async () => {
				await server._getTool("figma_update_variable").handler(inputs.figma_update_variable(COMPOSED));
				expect(mockConnector.updateVariable).toHaveBeenCalledWith("VariableID:1:1", "1:0", {
					color: RGBA_3366FF,
					opacity: COMPOSED.opacity,
				});

				await server._getTool("figma_create_variable").handler(inputs.figma_create_variable(COMPOSED));
				expect(mockConnector.createVariable).toHaveBeenCalledWith(
					"n",
					"VariableCollectionId:1:0",
					"COLOR",
					expect.objectContaining({ valuesByMode: { "1:0": { color: RGBA_3366FF, opacity: COMPOSED.opacity } } }),
				);
			});

			it("figma_update_variable and figma_create_variable pass alias parts and #RGBA unchanged or converted", async () => {
				await server._getTool("figma_update_variable").handler(inputs.figma_update_variable(BOTH_ALIASES));
				expect(mockConnector.updateVariable).toHaveBeenLastCalledWith("VariableID:1:1", "1:0", BOTH_ALIASES);

				await server._getTool("figma_create_variable").handler(inputs.figma_create_variable(ALIAS_AT_50));
				expect(mockConnector.createVariable).toHaveBeenLastCalledWith(
					"n",
					"VariableCollectionId:1:0",
					"COLOR",
					expect.objectContaining({ valuesByMode: { "1:0": ALIAS_AT_50 } }),
				);

				await server._getTool("figma_update_variable").handler(
					inputs.figma_update_variable({ color: "#F00", opacity: ALIAS }),
				);
				expect(mockConnector.updateVariable).toHaveBeenLastCalledWith("VariableID:1:1", "1:0", {
					color: { r: 1, g: 0, b: 0, a: 1 },
					opacity: ALIAS,
				});
			});

			it("the three batch tools pass the composed value to setValueForMode", async () => {
				for (const tool of BATCH_TOOLS) {
					const hex = await runScript(tool, inputs[tool](COMPOSED));
					expect({ tool, calls: hex.calls }).toEqual({
						tool,
						calls: [{ modeId: "1:0", value: { color: RGBA_3366FF, opacity: COMPOSED.opacity } }],
					});
					const aliases = await runScript(tool, inputs[tool](ALIAS_AT_50));
					expect({ tool, calls: aliases.calls }).toEqual({ tool, calls: [{ modeId: "1:0", value: ALIAS_AT_50 }] });
				}
			});

			const REFUSALS: Array<[unknown, RegExp]> = [
				[{ color: "#3366FF", opacity: 50 }, /eight-digit hex such as #3366FF80/i],
				[{ color: ALIAS, opacity: 150 }, /0–100/],
				[{ color: ALIAS, opacity: -1 }, /0–100/],
				[{ color: "VariableID:2:2", opacity: 50 }, /isn't a hex colour/],
				[{ color: "red", opacity: ALIAS }, /isn't a hex colour/],
			];
			for (const tool of TOOLS) {
				it.each(REFUSALS)(`${tool} refuses %j before anything is sent`, async (value, re) => {
					const res = await server._getTool(tool).handler(inputs[tool](value));
					expect(res.isError).toBe(true);
					expect(parseResult(res).error).toMatch(re);
					nothingSent();
				});
			}

			it("the create tools refuse a composed value for a variable that isn't COLOR", async () => {
				const floatInputs: Record<string, Record<string, unknown>> = {
					figma_create_variable: {
						name: "n",
						collectionId: "VariableCollectionId:1:0",
						resolvedType: "FLOAT",
						valuesByMode: { "1:0": ALIAS_AT_50 },
					},
					figma_batch_create_variables: {
						collectionId: "VariableCollectionId:1:0",
						variables: [{ name: "n", resolvedType: "FLOAT", valuesByMode: { "1:0": ALIAS_AT_50 } }],
					},
					figma_setup_design_tokens: {
						collectionName: "C",
						modes: ["Light"],
						tokens: [{ name: "t", resolvedType: "FLOAT", values: { Light: ALIAS_AT_50 } }],
					},
				};
				for (const [tool, input] of Object.entries(floatInputs)) {
					const res = await server._getTool(tool).handler(input);
					expect({ tool, isError: res.isError }).toEqual({ tool, isError: true });
					expect(parseResult(res).error).toMatch(/needs a COLOR variable.*FLOAT/);
					nothingSent();
				}
			});

			it("figma_batch_update_variables refuses a composed value for a FLOAT variable after the lookup", async () => {
				const { out, calls } = await runScript("figma_batch_update_variables", inputs.figma_batch_update_variables(ALIAS_AT_50), "FLOAT");
				expect(calls).toEqual([]);
				expect(out.updated).toBe(0);
				expect(out.failed).toBe(1);
				expect(out.results[0].error).toMatch(/needs a COLOR variable.*FLOAT/);
			});

			it("warns when a translucent colour part makes the opacity do nothing", async () => {
				const res = await server._getTool("figma_update_variable").handler(inputs.figma_update_variable(TRANSLUCENT));
				expect(res.isError).toBeFalsy();
				expect(parseResult(res).warning).toMatch(/opacity has no effect/i);
				expect(mockConnector.updateVariable).toHaveBeenCalledWith("VariableID:1:1", "1:0", {
					color: { ...RGBA_3366FF, a: 0x80 / 255 },
					opacity: TRANSLUCENT.opacity,
				});

				const created = parseResult(
					await server._getTool("figma_create_variable").handler(inputs.figma_create_variable(TRANSLUCENT)),
				);
				expect(created.warning).toMatch(/^Mode "1:0": .*opacity has no effect/i);

				const named: Record<string, string> = {
					figma_batch_update_variables: 'Variable "n" (mode "1:0")',
					figma_batch_create_variables: 'Variable "n" (mode "1:0")',
					figma_setup_design_tokens: 'Token "t" (mode "Light")',
				};
				for (const tool of BATCH_TOOLS) {
					const { out, calls } = await runScript(tool, inputs[tool](TRANSLUCENT));
					expect(calls).toHaveLength(1);
					expect({ tool, warnings: out.warnings }).toEqual({
						tool,
						warnings: [`${named[tool]}: The colour part is translucent, so Figma ignores the opacity: the opacity has no effect.`],
					});
				}
			});

			it("doesn't warn about an opaque colour part, or a #RGBA one at full alpha", async () => {
				for (const value of [COMPOSED, { color: "#36FF", opacity: ALIAS }, ALIAS_AT_50]) {
					expect(parseResult(await server._getTool("figma_update_variable").handler(inputs.figma_update_variable(value))).warning).toBeUndefined();
					for (const tool of ["figma_batch_update_variables", "figma_batch_create_variables"]) {
						expect((await runScript(tool, inputs[tool](value))).out.warnings).toBeUndefined();
					}
					expect((await runScript("figma_setup_design_tokens", inputs.figma_setup_design_tokens(value))).out.warnings).toEqual([]);
				}
			});

			it("doesn't warn about an opaque colour part when figma_create_variable creates it", async () => {
				for (const value of [COMPOSED, { color: "#36FF", opacity: ALIAS }, ALIAS_AT_50, BOTH_ALIASES]) {
					const out = parseResult(await server._getTool("figma_create_variable").handler(inputs.figma_create_variable(value)));
					expect(out.success).toBe(true);
					expect(out).not.toHaveProperty("warning");
				}
			});

			const TRANSLUCENT_WARNING = "The colour part is translucent, so Figma ignores the opacity: the opacity has no effect.";
			const RGBA_36F8 = { r: 0x33 / 255, g: 0x66 / 255, b: 1, a: 0x88 / 255 };

			it("a translucent #RGBA colour part (#36F8) is converted, and warned about", async () => {
				const value = { color: "#36F8", opacity: COMPOSED.opacity };
				const updated = parseResult(await server._getTool("figma_update_variable").handler(inputs.figma_update_variable(value)));
				expect(mockConnector.updateVariable).toHaveBeenLastCalledWith("VariableID:1:1", "1:0", { color: RGBA_36F8, opacity: COMPOSED.opacity });
				expect(updated.warning).toBe(TRANSLUCENT_WARNING);

				const created = parseResult(await server._getTool("figma_create_variable").handler(inputs.figma_create_variable(value)));
				expect(mockConnector.createVariable).toHaveBeenLastCalledWith(
					"n",
					"VariableCollectionId:1:0",
					"COLOR",
					expect.objectContaining({ valuesByMode: { "1:0": { color: RGBA_36F8, opacity: COMPOSED.opacity } } }),
				);
				expect(created.warning).toBe(`Mode "1:0": ${TRANSLUCENT_WARNING}`);

				const named: Record<string, string> = {
					figma_batch_update_variables: 'Variable "n" (mode "1:0")',
					figma_batch_create_variables: 'Variable "n" (mode "1:0")',
					figma_setup_design_tokens: 'Token "t" (mode "Light")',
				};
				for (const tool of BATCH_TOOLS) {
					const { out, calls } = await runScript(tool, inputs[tool](value));
					expect({ tool, calls, warnings: out.warnings }).toEqual({
						tool,
						calls: [{ modeId: "1:0", value: { color: RGBA_36F8, opacity: COMPOSED.opacity } }],
						warnings: [`${named[tool]}: ${TRANSLUCENT_WARNING}`],
					});
				}
			});

			it("figma_create_variable warns once per translucent mode, in mode order", async () => {
				const out = parseResult(
					await server._getTool("figma_create_variable").handler({
						name: "n",
						collectionId: "VariableCollectionId:1:0",
						resolvedType: "COLOR",
						valuesByMode: {
							"1:0": TRANSLUCENT, // #3366FF80
							"1:1": COMPOSED, // opaque: no warning
							"1:2": { color: "#36F8", opacity: ALIAS },
							"1:3": ALIAS_AT_50,
						},
					}),
				);
				expect(out.warning).toBe(`Mode "1:0": ${TRANSLUCENT_WARNING} Mode "1:2": ${TRANSLUCENT_WARNING}`);
			});

			it.each([0, 100])("accepts an opacity of %i, the ends of the range", async (opacity) => {
				const value = { color: ALIAS, opacity };
				const updated = await server._getTool("figma_update_variable").handler(inputs.figma_update_variable(value));
				expect(updated.isError).toBeFalsy();
				expect(mockConnector.updateVariable).toHaveBeenLastCalledWith("VariableID:1:1", "1:0", value);
				const created = await server._getTool("figma_create_variable").handler(inputs.figma_create_variable(value));
				expect(created.isError).toBeFalsy();
				expect(mockConnector.createVariable).toHaveBeenLastCalledWith(
					"n",
					"VariableCollectionId:1:0",
					"COLOR",
					expect.objectContaining({ valuesByMode: { "1:0": value } }),
				);
				for (const tool of BATCH_TOOLS) {
					const { calls, out } = await runScript(tool, inputs[tool](value));
					expect({ tool, calls }).toEqual({ tool, calls: [{ modeId: "1:0", value }] });
					expect(out.error).toBeUndefined();
				}
			});

			it.each([NaN, Infinity, -Infinity])("refuses an opacity of %p before anything is sent", async (opacity) => {
				for (const tool of TOOLS) {
					const res = await server._getTool(tool).handler(inputs[tool]({ color: ALIAS, opacity }));
					expect({ tool, isError: res.isError }).toEqual({ tool, isError: true });
					expect(parseResult(res).error).toMatch(/outside 0–100/);
					nothingSent();
				}
			});

			it("figma_batch_update_variables names the variable by ID in a warning when its update failed", async () => {
				mockConnector.executeCodeViaUI.mockResolvedValue({
					success: true,
					result: { updated: 0, failed: 1, results: [{ success: false, variableId: "VariableID:1:1", error: "x" }] },
				});
				const out = parseResult(
					await server._getTool("figma_batch_update_variables").handler(inputs.figma_batch_update_variables(TRANSLUCENT)),
				);
				expect(out.warnings).toEqual([
					'Variable VariableID:1:1 (mode "1:0"): The colour part is translucent, so Figma ignores the opacity: the opacity has no effect.',
				]);
			});
		});
	});

	describe("onVariableWrite cache invalidation callback", () => {
		it("invokes onVariableWrite on successful variable writes and skips it on failure", async () => {
			const onVariableWrite = jest.fn();
			const localServer = createMockServer();
			const connector = createMockConnector();
			registerWriteTools(localServer as any, async () => connector as any, { onVariableWrite });

			await localServer._getTool("figma_update_variable").handler({
				variableId: "v1",
				modeId: "1:0",
				value: "#FF0000",
			});
			await localServer._getTool("figma_batch_update_variables").handler({
				updates: [{ variableId: "v1", modeId: "1:0", value: "#00FF00" }],
			});
			expect(onVariableWrite).toHaveBeenCalledTimes(2);

			connector.deleteVariable.mockResolvedValue({ success: false, error: "not found" });
			await localServer._getTool("figma_delete_variable").handler({ variableId: "v1" });
			expect(onVariableWrite).toHaveBeenCalledTimes(2);
		});
	});

	describe("figma_execute clears the variables cache", () => {
		function setup(getConnector?: () => Promise<any>) {
			const onVariableWrite = jest.fn();
			const localServer = createMockServer();
			const connector = createMockConnector();
			registerWriteTools(localServer as any, getConnector ?? (async () => connector as any), {
				onVariableWrite,
			});
			return { tool: localServer._getTool("figma_execute"), connector, onVariableWrite };
		}

		it("calls onVariableWrite once after a successful script", async () => {
			const { tool, connector, onVariableWrite } = setup();
			connector.executeCodeViaUI.mockResolvedValue({ success: true, result: 1 });
			const result = await tool.handler({ code: "return 1", timeout: 5000 });
			expect(result.isError).toBeUndefined();
			expect(onVariableWrite).toHaveBeenCalledTimes(1);
		});

		it("calls onVariableWrite once when the script fails, and still returns the failure", async () => {
			const { tool, connector, onVariableWrite } = setup();
			connector.executeCodeViaUI.mockResolvedValue({ success: false, error: "boom" });
			const result = await tool.handler({ code: "throw 1", timeout: 5000 });
			expect(JSON.parse(result.content[0].text).error).toBe("boom");
			expect(onVariableWrite).toHaveBeenCalledTimes(1);
		});

		it("calls onVariableWrite once when executeCodeViaUI rejects", async () => {
			const { tool, connector, onVariableWrite } = setup();
			connector.executeCodeViaUI.mockRejectedValue(new Error("Execution timed out"));
			const result = await tool.handler({ code: "slow()", timeout: 5000 });
			expect(result.isError).toBe(true);
			expect(onVariableWrite).toHaveBeenCalledTimes(1);
		});

		it("does not call onVariableWrite when the connector can't be obtained", async () => {
			const { tool, onVariableWrite } = setup(async () => {
				throw new Error("no connector");
			});
			const result = await tool.handler({ code: "return 1", timeout: 5000 });
			expect(result.isError).toBe(true);
			expect(onVariableWrite).not.toHaveBeenCalled();
		});
	});

	// ========================================================================
	// fileKey targeting (TECH-32) — all 31 write tools
	// ========================================================================

	describe("fileKey targeting", () => {
		// Minimal valid arguments for EVERY tool registered by registerWriteTools.
		const TARGETABLE: [string, Record<string, unknown>][] = [
			["figma_execute", { code: "return 1", timeout: 5000 }],
			["figma_update_variable", { variableId: "VariableID:1:1", modeId: "1:0", value: "#FF0000" }],
			["figma_create_variable", { name: "a", collectionId: "VariableCollectionId:1:1", resolvedType: "FLOAT" }],
			["figma_create_variable_collection", { name: "C" }],
			["figma_delete_variable", { variableId: "VariableID:1:1" }],
			["figma_delete_variable_collection", { collectionId: "VariableCollectionId:1:1" }],
			["figma_rename_variable", { variableId: "VariableID:1:1", newName: "renamed" }],
			["figma_add_mode", { collectionId: "VariableCollectionId:1:1", modeName: "Dark" }],
			["figma_rename_mode", { collectionId: "VariableCollectionId:1:1", modeId: "1:0", newName: "Light" }],
			["figma_batch_create_variables", { collectionId: "VariableCollectionId:1:1", variables: [{ name: "a", resolvedType: "FLOAT" }] }],
			["figma_batch_update_variables", { updates: [{ variableId: "VariableID:1:1", modeId: "1:0", value: 1 }] }],
			["figma_setup_design_tokens", { collectionName: "C", modes: ["Light"], tokens: [{ name: "a", resolvedType: "FLOAT", values: { Light: 1 } }] }],
			["figma_instantiate_component", { componentKey: "key-1" }],
			["figma_set_description", { nodeId: "1:1", description: "desc" }],
			["figma_add_component_property", { nodeId: "1:1", propertyName: "Show", type: "BOOLEAN" }],
			["figma_edit_component_property", { nodeId: "1:1", propertyName: "Show#1:1", newValue: { name: "Visible" } }],
			["figma_delete_component_property", { nodeId: "1:1", propertyName: "Show#1:1" }],
			["figma_resize_node", { nodeId: "1:1", width: 100, height: 50 }],
			["figma_move_node", { nodeId: "1:1", x: 10, y: 20 }],
			["figma_set_fills", { nodeId: "1:1", fills: [{ type: "SOLID", color: "#FF0000" }] }],
			["figma_set_image_fill", { nodeIds: ["1:1"], imageData: "AAAA" }],
			["figma_set_strokes", { nodeId: "1:1", strokes: [{ type: "SOLID", color: "#000000" }] }],
			["figma_clone_node", { nodeId: "1:1" }],
			["figma_delete_node", { nodeId: "1:1" }],
			["figma_rename_node", { nodeId: "1:1", newName: "renamed" }],
			["figma_set_text", { nodeId: "1:1", text: "hi" }],
			["figma_create_child", { parentId: "1:1", nodeType: "RECTANGLE" }],
			["figma_arrange_component_set", { componentSetId: "1:1" }],
			["figma_create_component_set", { componentIds: ["1:1", "1:2"] }],
			["figma_lint_design", {}],
			["figma_audit_component_accessibility", {}],
		];

		let factory: jest.Mock;

		beforeEach(() => {
			server = createMockServer();
			factory = jest.fn(async (_fileKey?: string) => mockConnector);
			registerWriteTools(server as any, factory as any);
		});

		it("covers every single tool registered by registerWriteTools", () => {
			expect(TARGETABLE.map(([n]) => n).sort()).toEqual(
				Object.keys(server._tools).sort(),
			);
		});

		it.each(TARGETABLE)("%s keeps fileKey through schema validation", (name, args) => {
			// An argument missing from the schema is stripped, and the call
			// silently runs in the active file (seen on the 0.5.0 sidecar).
			const parsed = z.object(server._getTool(name).schema).parse({ ...args, fileKey: "file-a" });
			expect(parsed.fileKey).toBe("file-a");
		});

		it.each(TARGETABLE)("%s still validates without fileKey", (name, args) => {
			expect(() => z.object(server._getTool(name).schema).parse(args)).not.toThrow();
		});

		it.each(TARGETABLE)("%s asks for a connector bound to the named file", async (name, args) => {
			await server._getTool(name).handler({ ...args, fileKey: "file-a" });

			expect(factory).toHaveBeenCalled();
			expect(factory.mock.calls.map((c) => c[0])).toEqual(factory.mock.calls.map(() => "file-a"));
		});

		it.each(TARGETABLE)("%s without fileKey asks for the active-file connector", async (name, args) => {
			await server._getTool(name).handler(args);

			expect(factory).toHaveBeenCalled();
			expect(factory.mock.calls.map((c) => c[0])).toEqual(factory.mock.calls.map(() => undefined));
		});
	});

	// ========================================================================
	// Node operations — test success:false handling
	// ========================================================================

	describe("success:false from connector", () => {
		it("figma_resize_node throws when connector returns success:false", async () => {
			mockConnector.resizeNode.mockResolvedValue({
				success: false,
				error: "Node is locked",
			});
			const tool = server._getTool("figma_resize_node");
			const result = await tool.handler({ nodeId: "1:1", width: 200, height: 100 });

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.error).toContain("Node is locked");
		});

		it("figma_clone_node throws when connector returns success:false", async () => {
			mockConnector.cloneNode.mockResolvedValue({
				success: false,
				error: "Cannot clone page node",
			});
			const tool = server._getTool("figma_clone_node");
			const result = await tool.handler({ nodeId: "0:1" });

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.error).toContain("Cannot clone page node");
		});

		it("figma_delete_node throws when connector returns success:false", async () => {
			mockConnector.deleteNode.mockResolvedValue({
				success: false,
				error: "Node not found",
			});
			const tool = server._getTool("figma_delete_node");
			const result = await tool.handler({ nodeId: "99:99" });

			expect(result.isError).toBe(true);
		});
	});

	// ========================================================================
	// Response shape verification
	// ========================================================================

	describe("response shapes", () => {
		it("figma_resize_node's message has the size the node ended up with, not the one asked for", async () => {
			const tool = server._getTool("figma_resize_node");
			const result = await tool.handler({ nodeId: "1:1", width: 300, height: 150 });
			const parsed = parseResult(result);

			expect(parsed.success).toBe(true);
			expect(parsed.message).toBe("Node resized to 200x100");
		});

		it("figma_move_node includes coordinates in success message", async () => {
			const tool = server._getTool("figma_move_node");
			const result = await tool.handler({ nodeId: "1:1", x: 50, y: 75 });
			const parsed = parseResult(result);

			expect(parsed.success).toBe(true);
			expect(parsed.message).toContain("50");
			expect(parsed.message).toContain("75");
		});

		it("figma_rename_variable includes oldName in response", async () => {
			const tool = server._getTool("figma_rename_variable");
			const result = await tool.handler({ variableId: "v1", newName: "accent" });
			const parsed = parseResult(result);

			expect(parsed.oldName).toBe("old");
			expect(parsed.variable.name).toBe("renamed");
		});

		it("figma_rename_mode includes oldName in response", async () => {
			const tool = server._getTool("figma_rename_mode");
			const result = await tool.handler({ collectionId: "c1", modeId: "m1", newName: "Light" });
			const parsed = parseResult(result);

			expect(parsed.oldName).toBe("old");
		});

		it("figma_lint_design passes through lint data structure", async () => {
			const tool = server._getTool("figma_lint_design");
			const result = await tool.handler({});
			const parsed = parseResult(result);

			expect(parsed.rootNodeId).toBe("0:1");
			expect(parsed.nodesScanned).toBe(10);
			expect(parsed.summary.total).toBe(0);
		});
	});

	// ========================================================================
	// Parameter forwarding — verify correct args reach connector
	// ========================================================================

	describe("parameter forwarding", () => {
		it("figma_update_variable passes all three parameters", async () => {
			const tool = server._getTool("figma_update_variable");
			await tool.handler({ variableId: "v1", modeId: "m1", value: "#FF0000" });

			expect(mockConnector.updateVariable).toHaveBeenCalledWith("v1", "m1", "#FF0000");
		});

		it("figma_resize_node passes withConstraints default", async () => {
			const tool = server._getTool("figma_resize_node");
			await tool.handler({ nodeId: "1:1", width: 100, height: 50, withConstraints: true });

			expect(mockConnector.resizeNode).toHaveBeenCalledWith("1:1", 100, 50, true);
		});

		it("figma_set_fills sends one script that clears the fills first, with a 15 s limit (#43)", async () => {
			mockConnector.executeCodeViaUI.mockResolvedValueOnce({
				success: true,
				result: { success: true, node: { id: "1:1", name: "Rect" } },
			});
			const fills = [
				{ type: "SOLID", color: "#FF0000" },
				{ type: "SOLID", color: "#00FF00", opacity: 0.5 },
			];
			const tool = server._getTool("figma_set_fills");
			const result = await tool.handler({ nodeId: "1:1", fills });

			expect(mockConnector.executeCodeViaUI).toHaveBeenCalledTimes(1);
			const [script, timeout] = mockConnector.executeCodeViaUI.mock.calls[0];
			expect(script).toContain("node.fills = [];");
			expect(timeout).toBe(15000);
			expect(parseResult(result)).toEqual({
				success: true,
				message: "Fills updated",
				node: { id: "1:1", name: "Rect" },
			});
		});

		it("figma_set_strokes sends one script that clears the strokes first and carries strokeWeight (#43)", async () => {
			mockConnector.executeCodeViaUI.mockResolvedValueOnce({
				success: true,
				result: { success: true, node: { id: "1:1", name: "Rect" } },
			});
			const tool = server._getTool("figma_set_strokes");
			const result = await tool.handler({
				nodeId: "1:1",
				strokes: [{ type: "SOLID", color: "#000" }],
				strokeWeight: 2,
			});

			expect(mockConnector.executeCodeViaUI).toHaveBeenCalledTimes(1);
			const [script, timeout] = mockConnector.executeCodeViaUI.mock.calls[0];
			expect(script).toContain("node.strokes = [];");
			expect(script).toContain("const strokeWeight = 2;");
			expect(timeout).toBe(15000);
			expect(parseResult(result)).toEqual({
				success: true,
				message: "Strokes updated",
				node: { id: "1:1", name: "Rect" },
			});
		});

		it.each([
			["figma_set_fills", "fills", "fill"],
			["figma_set_strokes", "strokes", "stroke"],
		])("%s warns when an opacity comes with a variableId, which Figma ignores", async (name, key, noun) => {
			const ok = { success: true, result: { success: true, node: { id: "1:1", name: "Rect" } } };
			const call = async (paints: object[]) => {
				mockConnector.executeCodeViaUI.mockResolvedValueOnce(ok);
				return parseResult(await server._getTool(name).handler({ nodeId: "1:1", [key]: paints }));
			};

			const warned = await call([
				{ type: "SOLID", color: "#FF0000", opacity: 0.5 },
				{ type: "SOLID", variableId: "VariableID:2:2", opacity: 0.5 },
			]);
			expect(warned.success).toBe(true);
			expect(warned.warning).toBe(
				`The opacity was ignored on a ${noun} bound to a variable: Figma draws a variable's colour at the variable's own alpha. For a translucent variable colour, bind a variable whose colour has an alpha, or a composed colour.`,
			);

			for (const paints of [
				[{ type: "SOLID", variableId: "VariableID:2:2" }],
				[{ type: "SOLID", variableId: "VariableID:2:2", opacity: 1 }],
				[{ type: "SOLID", color: "#FF0000", opacity: 0.5 }],
			]) {
				expect(await call(paints)).not.toHaveProperty("warning");
			}
		});

		it.each([
			["figma_set_fills", { nodeId: "1:1", fills: [{ type: "SOLID", color: "#FF0000" }] }],
			["figma_set_strokes", { nodeId: "1:1", strokes: [{ type: "SOLID", color: "#FF0000" }] }],
		])("%s returns the script's error", async (name, args) => {
			mockConnector.executeCodeViaUI.mockResolvedValueOnce({
				success: false,
				error: 'Error: Fill variable not found: "VariableID:404".',
			});
			const result = await server._getTool(name).handler(args);

			expect(result.isError).toBe(true);
			expect(parseResult(result).error).toBe('Error: Fill variable not found: "VariableID:404".');
		});

		it.each(["figma_set_fills", "figma_set_strokes"])("%s says the plugin's name and what binding again does", (name) => {
			const tool = server._getTool(name);
			expect(tool.description).toContain(PLUGIN_NAME);
			expect(tool.description).not.toMatch(/the bridge/);
			expect(tool.description).toContain("Binding again to the variable a paint already uses keeps the variable's colour.");
			const item = tool.schema[name === "figma_set_fills" ? "fills" : "strokes"].element.shape;
			expect(item.color.description).toContain("Ignored when variableId is set.");
			expect(item.opacity.description).toContain(
				"Ignored when variableId is set: Figma draws a variable's colour at the variable's own alpha, so a variable with an opaque colour draws fully opaque. For a translucent variable colour, bind a variable whose colour has an alpha, or a composed colour.",
			);
			expect(item.opacity.description).not.toMatch(/composed colour \(a colour at an opacity\), Figma replaces/);
		});

		it("figma_set_text passes text and optional fontSize", async () => {
			const tool = server._getTool("figma_set_text");
			await tool.handler({ nodeId: "1:1", text: "Hello", fontSize: 24 });

			const callArgs = mockConnector.setTextContent.mock.calls[0];
			expect(callArgs[0]).toBe("1:1");
			expect(callArgs[1]).toBe("Hello");
		});

		it("figma_create_child passes nodeType and properties", async () => {
			const tool = server._getTool("figma_create_child");
			await tool.handler({
				parentId: "1:1",
				nodeType: "RECTANGLE",
				properties: { width: 100, height: 50 },
			});

			expect(mockConnector.createChildNode).toHaveBeenCalledWith(
				"1:1",
				"RECTANGLE",
				{ width: 100, height: 50 }
			);
		});
	});

	// ========================================================================
	// Error response consistency
	// ========================================================================

	describe("error response consistency", () => {
		it("all tools return JSON with error field on connector failure", async () => {
			const failConnector = createMockConnector();
			for (const key of Object.keys(failConnector)) {
				(failConnector as any)[key] = jest.fn().mockRejectedValue(
					new Error("Connection lost")
				);
			}

			const failServer = createMockServer();
			registerWriteTools(failServer as any, async () => failConnector as any);

			const toolsToTest = [
				{ name: "figma_execute", args: { code: "x", timeout: 1000 } },
				{ name: "figma_update_variable", args: { variableId: "v", modeId: "m", value: "x" } },
				{ name: "figma_clone_node", args: { nodeId: "1:1" } },
				{ name: "figma_set_text", args: { nodeId: "1:1", text: "hi" } },
				{ name: "figma_rename_node", args: { nodeId: "1:1", newName: "x" } },
			];

			for (const { name, args } of toolsToTest) {
				const tool = failServer._getTool(name);
				const result = await tool.handler(args);
				expect(result.isError).toBe(true);
				const parsed = parseResult(result);
				expect(parsed.error).toBeDefined();
				expect(typeof parsed.error).toBe("string");
			}
		});
	});

	// ========================================================================
	// Create component set
	// ========================================================================

	describe("figma_create_component_set", () => {
		it("forwards base-component mode params to the connector", async () => {
			const tool = server._getTool("figma_create_component_set");
			await tool.handler({
				baseComponentId: "1:1",
				properties: { State: ["default", "hover"], Size: ["sm", "lg"] },
				name: "Button",
				parentId: "0:5",
				position: { x: 100, y: 200 },
			});

			expect(mockConnector.createComponentSet).toHaveBeenCalledWith({
				baseComponentId: "1:1",
				properties: { State: ["default", "hover"], Size: ["sm", "lg"] },
				componentIds: undefined,
				variantProperties: undefined,
				name: "Button",
				parentId: "0:5",
				position: { x: 100, y: 200 },
			});
		});

		it("forwards combine-existing mode params to the connector", async () => {
			const tool = server._getTool("figma_create_component_set");
			await tool.handler({
				componentIds: ["1:1", "1:2"],
				variantProperties: [{ State: "default" }, { State: "hover" }],
			});

			const params = mockConnector.createComponentSet.mock.calls[0][0];
			expect(params.componentIds).toEqual(["1:1", "1:2"]);
			expect(params.variantProperties).toEqual([
				{ State: "default" },
				{ State: "hover" },
			]);
		});

		it("errors when neither baseComponentId nor componentIds is provided", async () => {
			const tool = server._getTool("figma_create_component_set");
			const result = await tool.handler({});

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.error).toContain("baseComponentId");
			expect(mockConnector.createComponentSet).not.toHaveBeenCalled();
		});

		it("errors when both modes are passed at once", async () => {
			const tool = server._getTool("figma_create_component_set");
			const result = await tool.handler({
				baseComponentId: "1:1",
				properties: { State: ["default"] },
				componentIds: ["1:2"],
			});

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.error).toContain("mutually exclusive");
		});

		it("errors when baseComponentId is passed without properties", async () => {
			const tool = server._getTool("figma_create_component_set");
			const result = await tool.handler({ baseComponentId: "1:1" });

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.error).toContain("properties");
		});

		it("returns variant keys and property definitions from the bridge", async () => {
			const tool = server._getTool("figma_create_component_set");
			const result = await tool.handler({
				baseComponentId: "1:1",
				properties: { State: ["default", "hover"] },
			});
			const parsed = parseResult(result);

			expect(parsed.success).toBe(true);
			expect(parsed.componentSet.id).toBe("99:1");
			expect(parsed.variants).toHaveLength(2);
			expect(parsed.variants[0].key).toBe("vkey1");
			expect(parsed.propertyDefinitions.State.variantOptions).toEqual([
				"default",
				"hover",
			]);
			expect(parsed.hint).toContain("VARIANT");
		});

		it("throws when connector returns success:false", async () => {
			mockConnector.createComponentSet.mockResolvedValue({
				success: false,
				error: "Base component is already a variant inside component set",
			});
			const tool = server._getTool("figma_create_component_set");
			const result = await tool.handler({
				baseComponentId: "1:1",
				properties: { State: ["default"] },
			});

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.error).toContain("already a variant");
		});

		it("does not run arrange code by default", async () => {
			const tool = server._getTool("figma_create_component_set");
			await tool.handler({
				baseComponentId: "1:1",
				properties: { State: ["default"] },
			});

			expect(mockConnector.executeCodeViaUI).not.toHaveBeenCalled();
		});

		it("runs the arrange script against the new set when autoArrange is true", async () => {
			mockConnector.executeCodeViaUI.mockResolvedValue({
				success: true,
				result: { success: true, containerId: "77:1", grid: { rows: 1, columns: 2 } },
			});
			const tool = server._getTool("figma_create_component_set");
			const result = await tool.handler({
				baseComponentId: "1:1",
				properties: { State: ["default", "hover"] },
				autoArrange: true,
			});

			expect(mockConnector.executeCodeViaUI).toHaveBeenCalledTimes(1);
			const script = mockConnector.executeCodeViaUI.mock.calls[0][0];
			expect(script).toContain("99:1"); // arranges the set the bridge just created

			const parsed = parseResult(result);
			expect(parsed.arrange.arranged).toBe(true);
			expect(parsed.arrange.containerId).toBe("77:1");
		});

		it("reports arrange failure as a warning while creation still succeeds", async () => {
			mockConnector.executeCodeViaUI.mockResolvedValue({
				success: true,
				result: { error: "Component set not found" },
			});
			const tool = server._getTool("figma_create_component_set");
			const result = await tool.handler({
				baseComponentId: "1:1",
				properties: { State: ["default"] },
				autoArrange: true,
			});

			expect(result.isError).toBeUndefined();
			const parsed = parseResult(result);
			expect(parsed.success).toBe(true);
			expect(parsed.arrange.arranged).toBe(false);
			expect(parsed.arrange.error).toContain("not found");
		});
	});

	// ========================================================================
	// Arrange component set — code generation
	// ========================================================================

	describe("figma_arrange_component_set", () => {
		it("generates code that references the componentSetId", async () => {
			const tool = server._getTool("figma_arrange_component_set");
			await tool.handler({ componentSetId: "42:123" });

			const script = mockConnector.executeCodeViaUI.mock.calls[0][0];
			expect(script).toContain("42:123");
		});

		it("passes custom gap and padding when provided", async () => {
			const tool = server._getTool("figma_arrange_component_set");
			await tool.handler({ componentSetId: "1:1", gap: 20, padding: 40 });

			const script = mockConnector.executeCodeViaUI.mock.calls[0][0];
			// The generated code should use the custom values
			expect(script).toBeDefined();
		});
	});

	// ========================================================================
	// figma_setup_design_tokens — alias reference values
	//
	// The generated bridge script is executed for real against a fake
	// `figma.variables` sandbox, so reference resolution (same-call, existing
	// local, set-qualified, unresolvable) is tested behaviorally rather than
	// by string-matching the script.
	// ========================================================================

	describe("figma_setup_design_tokens alias references", () => {
		interface FakeVariable {
			id: string;
			name: string;
			resolvedType: string;
			variableCollectionId: string;
			description: string;
			valuesByMode: Record<string, unknown>;
			setValueForMode(modeId: string, value: unknown): void;
		}

		function makeSandbox(env: {
			existingVars?: Array<Partial<FakeVariable>>;
			existingCollections?: Array<{ id: string; name: string }>;
		} = {}) {
			let varCounter = 0;
			const createdVariables: FakeVariable[] = [];
			const existingVars: FakeVariable[] = (env.existingVars ?? []).map(
				(v) =>
					({
						description: "",
						valuesByMode: {},
						setValueForMode(modeId: string, value: unknown) {
							this.valuesByMode[modeId] = value;
						},
						...v,
					}) as FakeVariable,
			);
			const figma = {
				variables: {
					createVariableCollection: (name: string) => {
						const collection = {
							id: "VariableCollectionId:fake:1",
							name,
							modes: [{ modeId: "m0", name: "Mode 1" }],
							renameMode(modeId: string, newName: string) {
								const m = collection.modes.find((x) => x.modeId === modeId);
								if (m) m.name = newName;
							},
							addMode(newName: string) {
								const modeId = `m${collection.modes.length}`;
								collection.modes.push({ modeId, name: newName });
								return modeId;
							},
						};
						return collection;
					},
					createVariable: (name: string, _collection: any, type: string) => {
						const variable: FakeVariable = {
							id: `VariableID:fake:${++varCounter}`,
							name,
							resolvedType: type,
							variableCollectionId: "VariableCollectionId:fake:1",
							description: "",
							valuesByMode: {},
							setValueForMode(modeId: string, value: unknown) {
								this.valuesByMode[modeId] = value;
							},
						};
						createdVariables.push(variable);
						return variable;
					},
					createVariableAlias: (variable: { id: string }) => ({
						type: "VARIABLE_ALIAS",
						id: variable.id,
					}),
					getLocalVariablesAsync: async () => [
						...existingVars,
						...createdVariables,
					],
					getLocalVariableCollectionsAsync: async () =>
						env.existingCollections ?? [],
				},
			};
			return { figma, createdVariables };
		}

		/** Register the tool with a connector that ACTUALLY runs the script. */
		function setupWithSandbox(sandbox: ReturnType<typeof makeSandbox>) {
			const localServer = createMockServer();
			const connector = {
				executeCodeViaUI: jest.fn(async (script: string) => {
					const fn = new Function(
						"figma",
						`"use strict"; return (async () => {\n${script}\n})();`,
					);
					return { success: true, result: await fn(sandbox.figma) };
				}),
			};
			registerWriteTools(localServer as any, async () => connector as any);
			return { tool: localServer._getTool("figma_setup_design_tokens") };
		}

		function findVar(sandbox: ReturnType<typeof makeSandbox>, name: string) {
			const v = sandbox.createdVariables.find((x) => x.name === name);
			expect(v).toBeDefined();
			return v!;
		}

		it("resolves a reference to a variable created in the SAME call (forward reference)", async () => {
			const sandbox = makeSandbox();
			const { tool } = setupWithSandbox(sandbox);
			const result = await tool.handler({
				collectionName: "Semantic",
				modes: ["Default"],
				tokens: [
					// Alias declared BEFORE its target — proves the two-pass apply.
					{
						name: "color/primary",
						resolvedType: "COLOR",
						values: { Default: "{color.blue.600}" },
					},
					{
						name: "color/blue/600",
						resolvedType: "COLOR",
						values: { Default: "#2563EB" },
					},
				],
			});

			const parsed = parseResult(result);
			expect(parsed.success).toBe(true);
			expect(parsed.created).toBe(2);
			expect(parsed.warnings).toEqual([]);

			const target = findVar(sandbox, "color/blue/600");
			expect(findVar(sandbox, "color/primary").valuesByMode.m0).toEqual({
				type: "VARIABLE_ALIAS",
				id: target.id,
			});
		});

		it("resolves references to EXISTING local variables, including set-qualified form", async () => {
			const sandbox = makeSandbox({
				existingVars: [
					{
						id: "VariableID:existing:1",
						name: "color/base",
						resolvedType: "COLOR",
						variableCollectionId: "VC:prims",
					},
				],
				existingCollections: [{ id: "VC:prims", name: "Primitives" }],
			});
			const { tool } = setupWithSandbox(sandbox);
			const result = await tool.handler({
				collectionName: "Semantic",
				modes: ["Default"],
				tokens: [
					{
						name: "color/bg",
						resolvedType: "COLOR",
						values: { Default: "{color.base}" },
					},
					{
						// Set-qualified: leading "primitives" segment names the
						// existing collection (case-insensitively).
						name: "color/fg",
						resolvedType: "COLOR",
						values: { Default: "{primitives.color.base}" },
					},
				],
			});

			const parsed = parseResult(result);
			expect(parsed.warnings).toEqual([]);
			expect(findVar(sandbox, "color/bg").valuesByMode.m0).toEqual({
				type: "VARIABLE_ALIAS",
				id: "VariableID:existing:1",
			});
			expect(findVar(sandbox, "color/fg").valuesByMode.m0).toEqual({
				type: "VARIABLE_ALIAS",
				id: "VariableID:existing:1",
			});
		});

		it("skips unresolvable references with a per-item warning without failing the batch", async () => {
			const sandbox = makeSandbox();
			const { tool } = setupWithSandbox(sandbox);
			const result = await tool.handler({
				collectionName: "Semantic",
				modes: ["Default"],
				tokens: [
					{
						name: "color/ghost",
						resolvedType: "COLOR",
						values: { Default: "{nowhere.to.be.found}" },
					},
					{
						name: "color/solid",
						resolvedType: "COLOR",
						values: { Default: "#FF0000" },
					},
				],
			});

			const parsed = parseResult(result);
			expect(parsed.success).toBe(true);
			// The ghost variable exists with no value, so it counts as failed.
			expect(parsed.created).toBe(1);
			expect(parsed.failed).toBe(1);
			expect(parsed.results.find((r: any) => r.name === "color/ghost")).toMatchObject({
				success: false,
				created: true,
				valueSet: false,
				valueErrors: ['mode "Default": unresolvable reference {nowhere.to.be.found} — value skipped.'],
			});
			expect(parsed.warnings).toHaveLength(1);
			expect(parsed.warnings[0]).toContain("{nowhere.to.be.found}");
			expect(parsed.warnings[0]).toContain("color/ghost");

			expect(findVar(sandbox, "color/ghost").valuesByMode).toEqual({});
			expect(findVar(sandbox, "color/solid").valuesByMode.m0).toEqual({
				r: 1,
				g: 0,
				b: 0,
				a: 1,
			});
		});

		it("handles mixed literal + alias values across multiple modes", async () => {
			const sandbox = makeSandbox();
			const { tool } = setupWithSandbox(sandbox);
			const result = await tool.handler({
				collectionName: "Theme",
				modes: ["Light", "Dark"],
				tokens: [
					{
						name: "color/white",
						resolvedType: "COLOR",
						values: { Light: "#FFFFFF", Dark: "#FFFFFF" },
					},
					{
						name: "color/surface",
						resolvedType: "COLOR",
						// Light literal, Dark alias — mixed within ONE token.
						values: { Light: "#F5F5F5", Dark: "{color.white}" },
					},
					{
						name: "spacing/md",
						resolvedType: "FLOAT",
						values: { Light: 16, Dark: 16 },
					},
				],
			});

			const parsed = parseResult(result);
			expect(parsed.created).toBe(3);
			expect(parsed.failed).toBe(0);
			expect(parsed.warnings).toEqual([]);

			const white = findVar(sandbox, "color/white");
			const surface = findVar(sandbox, "color/surface");
			// Light = m0 (renamed default), Dark = m1 (added).
			expect(surface.valuesByMode.m0).toEqual({
				r: 0xf5 / 255,
				g: 0xf5 / 255,
				b: 0xf5 / 255,
				a: 1,
			});
			expect(surface.valuesByMode.m1).toEqual({
				type: "VARIABLE_ALIAS",
				id: white.id,
			});
			expect(findVar(sandbox, "spacing/md").valuesByMode.m0).toBe(16);
		});

		it("resolves brace references in either part of a composed colour (#44)", async () => {
			const sandbox = makeSandbox();
			const { tool } = setupWithSandbox(sandbox);
			const parsed = parseResult(
				await tool.handler({
					collectionName: "Theme",
					modes: ["Default"],
					tokens: [
						{ name: "t/both", resolvedType: "COLOR", values: { Default: { color: "{p.red}", opacity: "{p.pct}" } } },
						{ name: "t/hex", resolvedType: "COLOR", values: { Default: { color: "#3366FF", opacity: "{p.pct}" } } },
						{ name: "t/ref-at-50", resolvedType: "COLOR", values: { Default: { color: "{p.red}", opacity: 50 } } },
						{ name: "t/translucent", resolvedType: "COLOR", values: { Default: { color: "#3366FF80", opacity: "{p.pct}" } } },
						{ name: "p/red", resolvedType: "COLOR", values: { Default: "#FF0000" } },
						{ name: "p/pct", resolvedType: "FLOAT", values: { Default: 40 } },
					],
				}),
			);

			expect(parsed.success).toBe(true);
			expect(parsed.warnings).toEqual([
				'Token "t/translucent" (mode "Default"): The colour part is translucent, so Figma ignores the opacity: the opacity has no effect.',
			]);
			const red = { type: "VARIABLE_ALIAS", id: findVar(sandbox, "p/red").id };
			const pct = { type: "VARIABLE_ALIAS", id: findVar(sandbox, "p/pct").id };
			expect(findVar(sandbox, "t/both").valuesByMode.m0).toEqual({ color: red, opacity: pct });
			expect(findVar(sandbox, "t/hex").valuesByMode.m0).toEqual({
				color: { r: 0x33 / 255, g: 0x66 / 255, b: 1, a: 1 },
				opacity: pct,
			});
			expect(findVar(sandbox, "t/ref-at-50").valuesByMode.m0).toEqual({ color: red, opacity: 50 });
			expect(findVar(sandbox, "t/translucent").valuesByMode.m0).toEqual({
				color: { r: 0x33 / 255, g: 0x66 / 255, b: 1, a: 0x80 / 255 },
				opacity: pct,
			});
		});

		it("skips a composed colour whose brace reference doesn't resolve, with the usual warning (#44)", async () => {
			const sandbox = makeSandbox();
			const { tool } = setupWithSandbox(sandbox);
			const parsed = parseResult(
				await tool.handler({
					collectionName: "Theme",
					modes: ["Default"],
					tokens: [
						{ name: "p/red", resolvedType: "COLOR", values: { Default: "#FF0000" } },
						{ name: "t/ghost", resolvedType: "COLOR", values: { Default: { color: "{p.red}", opacity: "{nowhere.pct}" } } },
					],
				}),
			);

			expect(parsed.success).toBe(true);
			expect(parsed.created).toBe(1);
			expect(parsed.failed).toBe(1);
			expect(parsed.results.find((r: any) => r.name === "t/ghost").valueErrors).toEqual([
				'mode "Default": unresolvable reference {nowhere.pct} — value skipped.',
			]);
			expect(parsed.warnings).toEqual([
				'Unresolvable reference {nowhere.pct} for token "t/ghost" (mode "Default") — no matching variable in this call or the local file. Value skipped.',
			]);
			expect(findVar(sandbox, "t/ghost").valuesByMode).toEqual({});
		});

		it("refuses a composed colour with a brace reference that isn't one (#44)", async () => {
			const sandbox = makeSandbox();
			const { tool } = setupWithSandbox(sandbox);
			const res = await tool.handler({
				collectionName: "Theme",
				modes: ["Default"],
				tokens: [{ name: "t/x", resolvedType: "COLOR", values: { Default: { color: "{p.red}", opacity: "40" } } }],
			});
			expect(res.isError).toBe(true);
			expect(parseResult(res).error).toMatch(/^Token "t\/x" \(mode "Default"\): The opacity/);
			expect(sandbox.createdVariables).toEqual([]);
		});

		it("keeps ONE results entry per token — value-phase problems attach as valueErrors instead of inflating created+failed", async () => {
			const sandbox = makeSandbox();
			const { tool } = setupWithSandbox(sandbox);
			const result = await tool.handler({
				collectionName: "Brand",
				modes: ["Default"],
				tokens: [
					{
						name: "color/x",
						resolvedType: "COLOR",
						// "Ghost" is not a declared mode — previously this pushed a
						// SECOND results entry for color/x, so created + failed
						// exceeded the token count.
						values: { Default: "#FFFFFF", Ghost: "#000000" },
					},
				],
			});

			const parsed = parseResult(result);
			expect(parsed.results).toHaveLength(1);
			expect(parsed.created).toBe(1);
			expect(parsed.failed).toBe(0);
			expect(parsed.created + parsed.failed).toBe(1);
			expect(parsed.results[0].success).toBe(true);
			expect(parsed.results[0].valueErrors).toEqual([
				"Unknown mode: Ghost — value skipped.",
			]);
			expect(parsed.warnings).toHaveLength(1);
			expect(parsed.warnings[0]).toContain("Unknown mode: Ghost");
			// The Default value still applied.
			expect(findVar(sandbox, "color/x").valuesByMode.m0).toEqual({
				r: 1,
				g: 1,
				b: 1,
				a: 1,
			});
		});
	});
});

// ============================================================================
// CREATE_COMPONENT_SET timeout scaling (Finding 5)
// ============================================================================

describe("createComponentSet timeout scaling", () => {
	it("computes variant count from the axes matrix (Mode A)", () => {
		expect(
			componentSetVariantCount({
				properties: { State: ["default", "hover", "disabled"], Size: ["sm", "lg"] },
			}),
		).toBe(6);
	});

	it("uses componentIds length for Mode B", () => {
		expect(
			componentSetVariantCount({
				componentIds: Array.from({ length: 48 }, (_, i) => `c${i}`),
			}),
		).toBe(48);
	});

	it("keeps the 30s floor (+5s server buffer) for small sets", () => {
		expect(
			componentSetTimeoutMs({ properties: { State: ["a", "b"] } }),
		).toBe(35000);
	});

	it("scales past 30s for large matrices (48 variants no longer double-timeouts)", () => {
		// 48 * 1200 = 57600ms base + 5000 buffer — comfortably past the old
		// fixed 30s that fired while the plugin kept building the set.
		expect(
			componentSetTimeoutMs({
				componentIds: Array.from({ length: 48 }, (_, i) => `c${i}`),
			}),
		).toBe(62600);
	});

	it("caps at 120s (+5s buffer) at the 100-variant hard limit", () => {
		expect(
			componentSetTimeoutMs({
				componentIds: Array.from({ length: 100 }, (_, i) => `c${i}`),
			}),
		).toBe(125000);
	});
});

// ============================================================================
// code.js CREATE_COMPONENT_SET handler — Mode B hardening (Finding 6)
//
// The handler block is extracted from figma-desktop-bridge/code.js and
// executed against a fake `figma` sandbox, so validation and rename-rollback
// behavior is tested for real rather than by string-matching the source.
// ============================================================================

describe("code.js CREATE_COMPONENT_SET Mode B hardening", () => {
	const codeJsSource = readFileSync(
		join(__dirname, "../figma-desktop-bridge/code.js"),
		"utf-8",
	);

	function extractHandler() {
		// The handler looks its nodes up through the live-node section.
		return new Function(
			"figma",
			"msg",
			"console",
			`"use strict";\n${["live-node", "component-sets"].map((name) => sliceSection(codeJsSource, name)).join("\n")}\nreturn (async () => { ${handlerSource("CREATE_COMPONENT_SET")} })();`,
		);
	}

	function makeComponent(id: string, name: string) {
		return {
			id,
			name,
			key: `key-${id}`,
			type: "COMPONENT",
			x: 0,
			y: 0,
			height: 40,
			parent: { type: "PAGE", parent: { type: "DOCUMENT", parent: null } },
		};
	}

	function makeComponentSetSandbox(
		nodes: Array<ReturnType<typeof makeComponent>>,
		opts: { combineThrows?: string } = {},
	) {
		const posted: any[] = [];
		const byId = new Map(nodes.map((n) => [n.id, n]));
		const figma = {
			getNodeByIdAsync: async (id: string) => byId.get(id) ?? null,
			combineAsVariants: (variants: any[], parent: any) => {
				if (opts.combineThrows) throw new Error(opts.combineThrows);
				return {
					id: "SET:1",
					name: "Set",
					key: "setkey",
					x: 0,
					y: 0,
					width: 100,
					height: 100,
					parent,
					children: variants,
					componentPropertyDefinitions: {},
				};
			},
			currentPage: { id: "0:1", selection: [] as any[] },
			viewport: { scrollAndZoomIntoView: () => {} },
			ui: { postMessage: (m: any) => posted.push(m) },
		};
		return { figma, posted };
	}

	async function runHandler(
		sandbox: ReturnType<typeof makeComponentSetSandbox>,
		msg: Record<string, unknown>,
	) {
		const silentConsole = { log: () => {}, warn: () => {}, error: () => {} };
		await extractHandler()(
			sandbox.figma,
			{
				type: "CREATE_COMPONENT_SET",
				requestId: "req-1",
				...msg,
			},
			silentConsole,
		);
		expect(sandbox.posted).toHaveLength(1);
		return sandbox.posted[0];
	}

	it("sanity: valid Mode B combine renames components and succeeds", async () => {
		const c1 = makeComponent("c1", "Btn A");
		const c2 = makeComponent("c2", "Btn B");
		const sandbox = makeComponentSetSandbox([c1, c2]);
		const result = await runHandler(sandbox, {
			componentIds: ["c1", "c2"],
			variantProperties: [{ State: "default" }, { State: "hover" }],
		});

		expect(result.success).toBe(true);
		expect(c1.name).toBe("State=default");
		expect(c2.name).toBe("State=hover");
		expect(result.data.variantCount).toBe(2);
	});

	/** Mode B calls that fail after at least one component was renamed. */
	const FAILURES = {
		// c1 renames fine; c2's value would silently create a bogus axis.
		"a bad value": { variantProperties: [{ State: "default" }, { State: "hover,Size=lg" }] },
		// Identical combos: throws after both components were renamed.
		"the same combination twice": { variantProperties: [{ State: "hover" }, { State: "hover" }] },
		"combineAsVariants throwing": {
			variantProperties: [{ State: "default" }, { State: "hover" }],
			combineThrows: "boom-combine",
		},
	} satisfies Record<string, { variantProperties: Array<Record<string, string>>; combineThrows?: string }>;

	/** Runs one of FAILURES on "Btn A" and "Btn B"; returns the reply and both names after it. */
	async function runFailure(name: keyof typeof FAILURES) {
		const { variantProperties, ...opts } = FAILURES[name];
		const components = [makeComponent("c1", "Btn A"), makeComponent("c2", "Btn B")];
		const result = await runHandler(makeComponentSetSandbox(components, opts), {
			componentIds: ["c1", "c2"],
			variantProperties,
		});
		return { result, names: components.map((c) => c.name) };
	}

	it("rejects variantProperties VALUES containing '=' or ','", async () => {
		const { result, names } = await runFailure("a bad value");

		expect(result.success).toBe(false);
		expect(result.error).toContain('must not contain "=" or ","');
		expect(result.error).toContain("hover,Size=lg");
		// c2 was never renamed.
		expect(names[1]).toBe("Btn B");
	});

	it.each(Object.keys(FAILURES) as Array<keyof typeof FAILURES>)(
		"restores Mode B renames after %s (#129)",
		async (name) => {
			const { names } = await runFailure(name);
			expect(names).toEqual(["Btn A", "Btn B"]);
		},
	);

	it("rejects variantProperties KEYS containing '=' or ','", async () => {
		const c1 = makeComponent("c1", "Btn A");
		const sandbox = makeComponentSetSandbox([c1]);
		const result = await runHandler(sandbox, {
			componentIds: ["c1"],
			variantProperties: [{ "State=weird": "hover" }],
		});

		expect(result.success).toBe(false);
		expect(result.error).toContain('Property name "State=weird"');
		expect(c1.name).toBe("Btn A");
	});

	it("rejects two components with the same combination", async () => {
		const { result } = await runFailure("the same combination twice");

		expect(result.success).toBe(false);
		expect(result.error).toContain("identical properties");
	});

	it("a deleted base component is refused", async () => {
		// A deleted local component still resolves, with no parent.
		const base: any = makeComponent("b1", "Base");
		base.parent = null;
		const sandbox = makeComponentSetSandbox([base]);
		const result = await runHandler(sandbox, {
			baseComponentId: "b1",
			properties: { State: ["default", "hover"] },
		});

		expect(result.success).toBe(false);
		expect(result.error).toMatch(/was deleted/);
		expect(base.name).toBe("Base");
	});

	it("reports the error combineAsVariants throws", async () => {
		const { result } = await runFailure("combineAsVariants throwing");

		expect(result.success).toBe(false);
		expect(result.error).toBe("boom-combine");
	});
});

// ============================================================================
// sandboxSafeJson — Figma sandbox import-expression scanner & U+2028/U+2029
// ============================================================================

describe("sandboxSafeJson in batch/setup variable scripts", () => {
	// Exact scanner regex from Figma's bundle (see tests/plugin-assets-parse.test.ts).
	const FIGMA_IMPORT_SCANNER = /^(.*)\bimport\s*(\(|\/\/|\/\*|<!--|-->)/m;
	const FIGMA_IMPORT_SCANNER_CI = /^(.*)\bimport\s*(\(|\/\/|\/\*|<!--|-->)/im;

	const ADVERSARIAL_STRINGS = [
		"Before import (Figma Console MCP)",
		"url import // comment",
		"css import /* block */",
		"multiline import\n// next line",
		"html import <!-- open",
		"html import --> close",
		"UPPER IMPORT(foo)",
		"Mixed Import /* bar */",
		"line\u2028sep and para\u2029sep",
		'quotes "and" \\backslashes\\ (parens) import(x)',
	];

	it("round-trips adversarial strings losslessly via JSON.parse and JS literal evaluation", () => {
		const payload = {
			samples: ADVERSARIAL_STRINGS,
			nested: { "import (key)": "import // val", num: 42, ok: true },
		};
		const safe = sandboxSafeJson(JSON.stringify(payload));

		expect(FIGMA_IMPORT_SCANNER.test(safe)).toBe(false);
		expect(FIGMA_IMPORT_SCANNER_CI.test(safe)).toBe(false);
		expect(safe).not.toContain("\u2028");
		expect(safe).not.toContain("\u2029");
		expect(JSON.parse(safe)).toEqual(payload);
		// Evaluate as a real JS literal (the way batch scripts interpolate it)
		expect(new Function(`return (${safe});`)()).toEqual(payload);
	});

	it("protects figma_batch_create_variables scripts and preserves values losslessly", async () => {
		const created: Array<{ name: string; description: string; values: Record<string, unknown> }> = [];
		const figma = {
			variables: {
				getVariableCollectionByIdAsync: async (id: string) => ({ id }),
				createVariable: (name: string) => {
					const rec = {
						id: `VariableID:1:${created.length + 1}`,
						name,
						description: "",
						values: {} as Record<string, unknown>,
						setValueForMode(modeId: string, val: unknown) {
							this.values[modeId] = val;
						},
					};
					created.push(rec);
					return rec;
				},
			},
		};
		const capturedScripts: string[] = [];
		const localServer = createMockServer();
		const connector = {
			executeCodeViaUI: jest.fn(async (script: string) => {
				capturedScripts.push(script);
				const fn = new Function(
					"figma",
					`"use strict"; return (async () => {\n${script}\n})();`,
				);
				return { success: true, result: await fn(figma) };
			}),
		};
		registerWriteTools(localServer as any, async () => connector as any);

		const tool = localServer._getTool("figma_batch_create_variables");
		const result = await tool.handler({
			collectionId: "VariableCollectionId:import (1)",
			variables: [
				{
					name: "copy/import // label",
					resolvedType: "STRING",
					description: "desc import /* block */\u2028line2",
					valuesByMode: { "1:0": "IMPORT(x) and import --> y\u2029end" },
				},
			],
		});

		expect(capturedScripts).toHaveLength(1);
		expect(FIGMA_IMPORT_SCANNER.test(capturedScripts[0])).toBe(false);
		expect(FIGMA_IMPORT_SCANNER_CI.test(capturedScripts[0])).toBe(false);
		expect(capturedScripts[0]).not.toContain("\u2028");
		expect(capturedScripts[0]).not.toContain("\u2029");

		const parsed = parseResult(result);
		expect(parsed.success).toBe(true);
		expect(parsed.created).toBe(1);
		expect(created[0].name).toBe("copy/import // label");
		expect(created[0].description).toBe("desc import /* block */\u2028line2");
		expect(created[0].values["1:0"]).toBe("IMPORT(x) and import --> y\u2029end");
	});

	it("protects figma_batch_update_variables scripts and preserves values losslessly", async () => {
		const updated: Record<string, unknown> = {};
		const figma = {
			variables: {
				getVariableByIdAsync: async (id: string) => ({
					id,
					name: "label",
					resolvedType: "STRING",
					setValueForMode(modeId: string, val: unknown) {
						updated[modeId] = val;
					},
				}),
			},
		};
		const capturedScripts: string[] = [];
		const localServer = createMockServer();
		const connector = {
			executeCodeViaUI: jest.fn(async (script: string) => {
				capturedScripts.push(script);
				const fn = new Function(
					"figma",
					`"use strict"; return (async () => {\n${script}\n})();`,
				);
				return { success: true, result: await fn(figma) };
			}),
		};
		registerWriteTools(localServer as any, async () => connector as any);

		const tool = localServer._getTool("figma_batch_update_variables");
		const adversarialValue = "import (a) import // b import /* c */ import\n// d import --> e\u2028\u2029";
		const result = await tool.handler({
			updates: [
				{
					variableId: "VariableID:1:2",
					modeId: "1:0",
					value: adversarialValue,
				},
			],
		});

		expect(capturedScripts).toHaveLength(1);
		expect(FIGMA_IMPORT_SCANNER.test(capturedScripts[0])).toBe(false);
		expect(FIGMA_IMPORT_SCANNER_CI.test(capturedScripts[0])).toBe(false);
		expect(capturedScripts[0]).not.toContain("\u2028");
		expect(capturedScripts[0]).not.toContain("\u2029");

		const parsed = parseResult(result);
		expect(parsed.success).toBe(true);
		expect(parsed.updated).toBe(1);
		expect(updated["1:0"]).toBe(adversarialValue);
	});

	it("protects figma_setup_design_tokens scripts and preserves collection, modes, names, descriptions, and values", async () => {
		let createdCollectionName = "";
		const renamedModes: string[] = [];
		const createdVars: Array<{ name: string; description: string; values: Record<string, unknown> }> = [];
		const figma = {
			variables: {
				createVariableCollection: (name: string) => {
					createdCollectionName = name;
					return {
						id: "VariableCollectionId:1:1",
						name,
						modes: [{ modeId: "m0", name: "Mode 1" }],
						renameMode(_id: string, newName: string) {
							renamedModes.push(newName);
						},
						addMode(newName: string) {
							renamedModes.push(newName);
							return `m${renamedModes.length}`;
						},
					};
				},
				createVariable: (name: string) => {
					const rec = {
						id: `VariableID:1:${createdVars.length + 1}`,
						name,
						description: "",
						values: {} as Record<string, unknown>,
						setValueForMode(modeId: string, val: unknown) {
							this.values[modeId] = val;
						},
					};
					createdVars.push(rec);
					return rec;
				},
				createVariableAlias: (v: { id: string }) => ({ type: "VARIABLE_ALIAS", id: v.id }),
				getLocalVariablesAsync: async () => [],
				getLocalVariableCollectionsAsync: async () => [],
			},
		};
		const capturedScripts: string[] = [];
		const localServer = createMockServer();
		const connector = {
			executeCodeViaUI: jest.fn(async (script: string) => {
				capturedScripts.push(script);
				const fn = new Function(
					"figma",
					`"use strict"; return (async () => {\n${script}\n})();`,
				);
				return { success: true, result: await fn(figma) };
			}),
		};
		registerWriteTools(localServer as any, async () => connector as any);

		const tool = localServer._getTool("figma_setup_design_tokens");
		const colName = "Tokens import (2026)";
		const mode0 = "Mode import // light";
		const mode1 = "Mode IMPORT(/* dark */)";
		const tokName = "text/import <!-- greeting";
		const tokDesc = "note import --> end\u2028line";
		const tokVal = "import\n// value\u2029ok";
		const result = await tool.handler({
			collectionName: colName,
			modes: [mode0, mode1],
			tokens: [
				{
					name: tokName,
					resolvedType: "STRING",
					description: tokDesc,
					values: { [mode0]: tokVal, [mode1]: "plain" },
				},
			],
		});

		expect(capturedScripts).toHaveLength(1);
		expect(FIGMA_IMPORT_SCANNER.test(capturedScripts[0])).toBe(false);
		expect(FIGMA_IMPORT_SCANNER_CI.test(capturedScripts[0])).toBe(false);
		expect(capturedScripts[0]).not.toContain("\u2028");
		expect(capturedScripts[0]).not.toContain("\u2029");

		const parsed = parseResult(result);
		expect(parsed.success).toBe(true);
		expect(parsed.created).toBe(1);
		expect(createdCollectionName).toBe(colName);
		expect(renamedModes).toEqual([mode0, mode1]);
		expect(createdVars[0].name).toBe(tokName);
		expect(createdVars[0].description).toBe(tokDesc);
		expect(createdVars[0].values.m0).toBe(tokVal);
	});
});
