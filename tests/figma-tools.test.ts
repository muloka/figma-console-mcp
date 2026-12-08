/**
 * Figma API Tools Tests
 *
 * Tests actual behavior: connector vs REST API fallback,
 * response formats, file URL resolution, error handling patterns.
 */

import { PLUGIN_NAME, PLUGIN_NAME_WITH_OLD } from "../src/core/plugin-name";
import { asRegisterTool } from "./helpers/as-register-tool";
import { registerFigmaAPITools } from "../src/core/figma-tools";
import { explainFigmaTimeoutError } from "../src/core/figma-timeout-error";
import { VariablesCache, setCacheIfCurrent, cacheGeneration } from "../src/core/variables-cache";
import { restVariablesCacheData } from "../src/core/figma-api";
import { fixtureVariables, fixtureCollections } from "./fixtures/variable-resolution-fixture";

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

function createMockFigmaAPI() {
	return {
		getFile: jest.fn().mockResolvedValue({
			name: "Test File",
			document: {
				id: "0:0",
				name: "Document",
				type: "DOCUMENT",
				children: [
					{
						id: "0:1",
						name: "Page 1",
						type: "CANVAS",
						children: [],
					},
				],
			},
			components: {},
			styles: {},
		}),
		getAllVariables: jest.fn().mockResolvedValue({
			variables: {},
			variableCollections: {},
		}),
		getStyles: jest.fn().mockResolvedValue({ styles: [] }),
		getNodes: jest.fn().mockResolvedValue({
			nodes: { "1:1": { document: { id: "1:1", name: "Component", type: "COMPONENT" } } },
		}),
		getImages: jest.fn().mockResolvedValue({
			images: { "1:1": "https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/abc" },
		}),
		getComponentData: jest.fn().mockResolvedValue({
			id: "1:1",
			name: "Button",
			type: "COMPONENT",
			description: "A button",
		}),
	};
}

function createMockDesktopConnector() {
	return {
		captureScreenshot: jest.fn().mockResolvedValue({
			success: true,
			image: {
				data: "base64data",
				format: "PNG",
				scale: 2,
				byteLength: 1024,
				width: 100,
				height: 100,
			},
		}),
		setInstanceProperties: jest.fn().mockResolvedValue({
			success: true,
			instance: { id: "1:1", name: "Button" },
		}),
		readVariables: jest.fn().mockResolvedValue({
			success: true,
			timestamp: 1,
			fileKey: "abc123",
			variables: [{ id: "v1", name: "primary", resolvedType: "COLOR" }],
			variableCollections: [{ id: "c1", name: "Colors" }],
		}),
		getTransportType: jest.fn().mockReturnValue("websocket"),
	};
}

function parseResult(result: any): any {
	return JSON.parse(result.content[0].text);
}

const MOCK_FILE_URL = "https://www.figma.com/design/abc123/Test-File";

// ============================================================================
// Tests
// ============================================================================

describe("Figma API Tools", () => {
	let server: ReturnType<typeof createMockServer>;
	let mockApi: ReturnType<typeof createMockFigmaAPI>;
	let mockConnector: ReturnType<typeof createMockDesktopConnector>;

	beforeEach(() => {
		server = createMockServer();
		mockApi = createMockFigmaAPI();
		mockConnector = createMockDesktopConnector();

		registerFigmaAPITools(
			server as any,
			async () => mockApi as any,
			() => MOCK_FILE_URL,
			new Map(),
			undefined,
			async () => mockConnector as any,
		);
	});

	// ========================================================================
	// File URL resolution
	// ========================================================================

	describe("file URL resolution", () => {
		it("figma_get_file_data uses auto-detected URL when none provided", async () => {
			const tool = server._getTool("figma_get_file_data");
			await tool.handler({ depth: 1, verbosity: "summary" });

			// Should have called getFile with the fileKey extracted from MOCK_FILE_URL
			expect(mockApi.getFile).toHaveBeenCalled();
			const callArgs = mockApi.getFile.mock.calls[0];
			expect(callArgs[0]).toBe("abc123"); // extracted from the URL
		});

		it("figma_get_file_data uses explicit URL when provided", async () => {
			const tool = server._getTool("figma_get_file_data");
			await tool.handler({
				fileUrl: "https://www.figma.com/design/xyz789/Other-File",
				depth: 1,
				verbosity: "summary",
			});

			expect(mockApi.getFile).toHaveBeenCalled();
			const callArgs = mockApi.getFile.mock.calls[0];
			expect(callArgs[0]).toBe("xyz789");
		});

		it("returns error when no URL available", async () => {
			const noUrlServer = createMockServer();
			registerFigmaAPITools(
				noUrlServer as any,
				async () => mockApi as any,
				() => null, // no URL
				new Map(),
				undefined,
				async () => mockConnector as any,
			);

			const tool = noUrlServer._getTool("figma_get_file_data");
			const result = await tool.handler({ depth: 1, verbosity: "summary" });

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.error).toBeDefined();
		});
	});

	// ========================================================================
	// figma_get_variables — connector preference
	// ========================================================================

	describe("figma_get_variables", () => {
		it("prefers desktop connector over REST API", async () => {
			const tool = server._getTool("figma_get_variables");
			const result = await tool.handler({
				includePublished: false,
				verbosity: "summary",
				enrich: false,
			});

			const parsed = parseResult(result);
			// Should use connector data, not REST API
			expect(parsed.source).toBe("desktop_connection");
		});

		// Regression guard for southleft/figma-console-mcp#98. This patch is
		// fork-only — upstream still ignores page/pageSize under format='full'.
		// If a sync silently reverts it, these fail rather than going unnoticed.
		describe("format='full' pagination (fork patch, southleft#98)", () => {
			const PAGE_SIZE = 10;
			const TOTAL = 25;

			function serverWithManyVariables() {
				const connector = createMockDesktopConnector();
				connector.readVariables = jest.fn().mockResolvedValue({
					success: true,
					timestamp: 1,
					fileKey: "abc123",
					variables: Array.from({ length: TOTAL }, (_, i) => ({
						id: `v${i + 1}`,
						name: `token-${String(i + 1).padStart(2, "0")}`,
						resolvedType: "COLOR",
						variableCollectionId: "c1",
					})),
					variableCollections: [{ id: "c1", name: "Colors" }],
				});
				const s = createMockServer();
				registerFigmaAPITools(
					s as any,
					async () => createMockFigmaAPI() as any,
					() => MOCK_FILE_URL,
					new Map(),
					undefined,
					async () => connector as any,
				);
				return s;
			}

			const baseArgs = { includePublished: false, verbosity: "standard", enrich: false };

			it("slices to pageSize instead of returning everything", async () => {
				const tool = serverWithManyVariables()._getTool("figma_get_variables");
				const parsed = parseResult(
					await tool.handler({ ...baseArgs, format: "full", page: 1, pageSize: PAGE_SIZE }),
				);
				expect(parsed.data.variables).toHaveLength(PAGE_SIZE);
			});

			it("reports pagination metadata so callers can iterate", async () => {
				const tool = serverWithManyVariables()._getTool("figma_get_variables");
				const parsed = parseResult(
					await tool.handler({ ...baseArgs, format: "full", page: 1, pageSize: PAGE_SIZE }),
				);
				expect(parsed.pagination).toMatchObject({
					currentPage: 1,
					pageSize: PAGE_SIZE,
					totalVariables: TOTAL,
					totalPages: Math.ceil(TOTAL / PAGE_SIZE),
					hasNextPage: true,
					hasPrevPage: false,
				});
			});

			it("returns different variables for page 2 than page 1", async () => {
				const tool = serverWithManyVariables()._getTool("figma_get_variables");
				const p1 = parseResult(
					await tool.handler({ ...baseArgs, format: "full", page: 1, pageSize: PAGE_SIZE }),
				);
				const p2 = parseResult(
					await tool.handler({ ...baseArgs, format: "full", page: 2, pageSize: PAGE_SIZE }),
				);
				const ids = (r: any) => r.data.variables.map((v: any) => v.id);
				expect(ids(p2)).not.toEqual(ids(p1));
				expect(p2.pagination.hasPrevPage).toBe(true);
			});

			// Upstream behavior (paginateVariables clamps with Math.min), not part of
			// the fork patch — but the pageSize/page descriptions now document it, so
			// this guards the documentation rather than the fix. Safe to keep even if
			// the fork patch is dropped.
			it("clamps an out-of-range page to the last page instead of erroring", async () => {
				const tool = serverWithManyVariables()._getTool("figma_get_variables");
				const lastPage = Math.ceil(TOTAL / PAGE_SIZE);
				const parsed = parseResult(
					await tool.handler({ ...baseArgs, format: "full", page: 999, pageSize: PAGE_SIZE }),
				);
				// Not an error, not empty — the final page, re-served.
				expect(parsed.pagination.currentPage).toBe(lastPage);
				expect(parsed.pagination.hasNextPage).toBe(false);
				expect(parsed.data.variables.length).toBe(TOTAL - (lastPage - 1) * PAGE_SIZE);
			});

			// The whole reason page/pageSize carry no zod .default(): without an
			// "explicitly passed" signal, honoring them would truncate every
			// unpaginated full response to 50.
			it("does NOT paginate when neither page nor pageSize is passed", async () => {
				const tool = serverWithManyVariables()._getTool("figma_get_variables");
				const parsed = parseResult(await tool.handler({ ...baseArgs, format: "full" }));
				expect(parsed.data.variables).toHaveLength(TOTAL);
				expect(parsed.pagination).toBeUndefined();
			});
		});

		it("returns variable data from connector in response", async () => {
			const tool = server._getTool("figma_get_variables");
			const result = await tool.handler({
				includePublished: false,
				verbosity: "summary",
				enrich: false,
				format: "full",
			});

			const parsed = parseResult(result);
			expect(parsed.data).toBeDefined();
			expect(parsed.data.variables).toBeDefined();
			expect(parsed.data.variableCollections).toBeDefined();
		});

		it("defaults to summary format when no format or intent params are passed", async () => {
			const tool = server._getTool("figma_get_variables");
			const result = await tool.handler({
				includePublished: false,
				verbosity: "standard",
				enrich: false,
			});

			const parsed = parseResult(result);
			expect(parsed.format).toBe("summary");
			// Summary shape: overview + names, not the full variable objects
			expect(parsed.data.overview).toBeDefined();
			expect(parsed.data.variable_names).toBeDefined();
			expect(parsed.data.variables).toBeUndefined();
		});

		it("infers format='full' when enrichment-style params are passed without format", async () => {
			const tool = server._getTool("figma_get_variables");
			const result = await tool.handler({
				includePublished: false,
				verbosity: "standard",
				resolveAliases: true,
			});

			const parsed = parseResult(result);
			expect(parsed.format).toBe("full");
			expect(parsed.data.variables).toBeDefined();
		});

		it("infers format='filtered' when filter params are passed without format", async () => {
			const tool = server._getTool("figma_get_variables");
			const result = await tool.handler({
				includePublished: false,
				verbosity: "standard",
				namePattern: "primary",
			});

			const parsed = parseResult(result);
			expect(parsed.format).toBe("filtered");
		});

		// 0.6.9 (#42): each row resolves in its own mode, through the shared
		// resolver, with resolveModes for the other collections.
		describe("alias resolution", () => {
			let tool: RegisteredTool; // desktop connector first, then the server cache
			let restTool: RegisteredTool; // no desktop connector: the REST path
			let savedToken: string | undefined;

			const keyedById = <T extends { id: string }>(rows: T[]) => Object.fromEntries(rows.map((r) => [r.id, r]));
			// t/cross first, so a page of one holds it and none of its alias targets.
			const restVariables = [
				...fixtureVariables.filter((v) => v.name === "t/cross"),
				...fixtureVariables.filter((v) => v.name !== "t/cross"),
			];
			const restResponse = (published: any = { variables: {}, variableCollections: {} }) => ({
				local: { variables: keyedById(restVariables), variableCollections: keyedById(fixtureCollections) },
				published,
			});

			beforeEach(() => {
				savedToken = process.env.FIGMA_ACCESS_TOKEN;
				process.env.FIGMA_ACCESS_TOKEN = "test-token";
				mockConnector.readVariables.mockResolvedValue({
					success: true,
					timestamp: 1,
					fileKey: "abc123",
					variables: fixtureVariables,
					variableCollections: fixtureCollections,
				});
				mockApi.getAllVariables.mockResolvedValue(restResponse());
				tool = server._getTool("figma_get_variables");

				const restServer = createMockServer();
				registerFigmaAPITools(restServer as any, async () => mockApi as any, () => MOCK_FILE_URL, new Map(), undefined, undefined);
				restTool = restServer._getTool("figma_get_variables");
			});
			afterEach(() => {
				if (savedToken === undefined) delete process.env.FIGMA_ACCESS_TOKEN;
				else process.env.FIGMA_ACCESS_TOKEN = savedToken;
			});

			it("resolves each row in its own mode (desktop path)", async () => {
				const parsed = parseResult(await tool.handler({ format: "full", verbosity: "standard", resolveAliases: true }));
				const same = parsed.data.variables.find((x: any) => x.name === "t/same");
				expect(same.resolvedValuesByMode.dark.value).toBe("#000000");
				expect(parsed.data.aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-a", source: "default" } });
			});

			it("resolveModes pins another collection and implies resolveAliases", async () => {
				const parsed = parseResult(await tool.handler({ format: "full", resolveModes: { "zz-probe-brands": "brand-b" } }));
				const cross = parsed.data.variables.find((x: any) => x.name === "t/cross");
				expect(cross.resolvedValuesByMode.light).toEqual({ value: "#0000FF", aliasTo: "b/accent" });
			});

			it("resolveModes alone selects format 'full'", async () => {
				const parsed = parseResult(await tool.handler({ resolveModes: { "zz-probe-brands": "brand-b" } }));
				expect(parsed.format).toBe("full");
				expect(parsed.data.aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-b", source: "resolveModes" } });
			});

			it("an unknown resolveModes collection is an error result, not a REST fallback", async () => {
				const result = await tool.handler({ format: "full", resolveModes: { nope: "x" } });
				expect(result.isError).toBe(true);
				expect(parseResult(result).error).toMatch(/zz-probe-themes \(light, dark\)/);
				expect(parseResult(result).hint).toBe("Fix resolveModes, or leave it out to use each collection's default mode.");
				expect(mockApi.getAllVariables).not.toHaveBeenCalled();
			});

			it("aliasChain appears only with verbosity full", async () => {
				const std = parseResult(await tool.handler({ format: "full", verbosity: "standard", resolveAliases: true }));
				const full = parseResult(await tool.handler({ format: "full", verbosity: "full", resolveAliases: true }));
				const chainOf = (p: any) => p.data.variables.find((x: any) => x.name === "t/chain").resolvedValuesByMode.dark.aliasChain;
				expect(chainOf(std)).toBeUndefined();
				expect(chainOf(full)).toHaveLength(2);
			});

			it("REST: resolves an alias whose target is on another page", async () => {
				const parsed = parseResult(await restTool.handler({ format: "full", page: 1, pageSize: 1, resolveAliases: true }));
				expect(parsed.local.variables.map((x: any) => x.name)).toEqual(["t/cross"]);
				expect(parsed.local.variables[0].resolvedValuesByMode.light.value).toBe("#FF0000"); // 0.6.8: null
				expect(parsed.local.aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-a", source: "default" } });
			});

			it("REST: a collection's defaultModeId is its default mode", async () => {
				const collections = fixtureCollections.map((c) => (c.id === "C:brand" ? { ...c, defaultModeId: "m:b" } : c));
				mockApi.getAllVariables.mockResolvedValue({
					local: { variables: keyedById(restVariables), variableCollections: keyedById(collections) },
					published: { variables: {}, variableCollections: {} },
				});
				const parsed = parseResult(await restTool.handler({ format: "full", resolveAliases: true }));
				const cross = parsed.local.variables.find((x: any) => x.name === "t/cross");
				expect(cross.resolvedValuesByMode.light).toEqual({ value: "#0000FF", aliasTo: "b/accent", defaulted: true });
				expect(parsed.local.aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-b", source: "default" } });
			});

			it("refuses an ambiguous collection name", async () => {
				// A published collection named "zz-probe-brands" with its own ID.
				mockApi.getAllVariables.mockResolvedValue(
					restResponse({
						variables: {},
						variableCollections: { "C:brand-lib": { id: "C:brand-lib", name: "zz-probe-brands" } },
					}),
				);
				const result = await restTool.handler({ format: "full", includePublished: true, resolveModes: { "zz-probe-brands": "brand-b" } });
				expect(result.isError).toBe(true);
				expect(parseResult(result).error).toMatch(/C:brand/);
			});

			it("a bad resolveModes is refused even when nothing would be resolved", async () => {
				for (const extra of [{ format: "summary" }, { format: "filtered", namePattern: "^no-such-variable$" }]) {
					const result = await tool.handler({ ...extra, resolveModes: { nope: "x" } });
					expect(result.isError).toBe(true);
				}
			});

			it("a bad resolveModes is refused on the REST paths too", async () => {
				for (const extra of [{ format: "summary" }, { format: "filtered", namePattern: "^no-such-variable$" }]) {
					// refreshCache: the second pass would otherwise read the cache the first one filled.
					mockApi.getAllVariables.mockClear();
					const result = await restTool.handler({ ...extra, refreshCache: true, resolveModes: { nope: "x" } });
					expect(mockApi.getAllVariables).toHaveBeenCalledTimes(1);
					expect(result.isError).toBe(true);
					expect(parseResult(result).error).toMatch(/no collection named "nope"/);
				}
				// The REST fallback after a failed desktop read.
				mockConnector.readVariables.mockRejectedValue(new Error("plugin refresh failed"));
				mockApi.getAllVariables.mockClear();
				const result = await tool.handler({ format: "summary", resolveModes: { nope: "x" } });
				expect(result.isError).toBe(true);
				expect(parseResult(result).error).toMatch(/no collection named "nope"/);
				expect(mockApi.getAllVariables).toHaveBeenCalledTimes(1);
			});

			it("REST: published rows resolve too, with an aliasModes of their own", async () => {
				// A library collection with two modes, and a published variable that aliases into it.
				const lib = { id: "C:lib", name: "zz-lib-sizes", defaultModeId: "m:s", modes: [{ modeId: "m:s", name: "small" }, { modeId: "m:g", name: "large" }] };
				const pubTheme = { id: "C:pub", name: "zz-pub-themes", defaultModeId: "m:x", modes: [{ modeId: "m:x", name: "Mode 1" }] };
				const libSize = { id: "V:lib-size", name: "lib/size", resolvedType: "FLOAT", variableCollectionId: "C:lib", valuesByMode: { "m:s": 10, "m:g": 20 } };
				const pubGap = {
					id: "V:pub-gap",
					name: "pub/gap",
					resolvedType: "FLOAT",
					variableCollectionId: "C:pub",
					valuesByMode: { "m:x": { type: "VARIABLE_ALIAS", id: "V:lib-size" } },
				};
				mockApi.getAllVariables.mockResolvedValue(
					restResponse({
						variables: keyedById([libSize, pubGap]),
						variableCollections: keyedById([lib, pubTheme]),
					}),
				);
				const parsed = parseResult(await restTool.handler({ format: "full", includePublished: true, resolveAliases: true }));
				expect(parsed.local.aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-a", source: "default" } });
				expect(parsed.published.aliasModes).toEqual({ "zz-lib-sizes": { mode: "small", source: "default" } });
				const gap = parsed.published.variables.find((x: any) => x.name === "pub/gap");
				expect(gap.resolvedValuesByMode).toEqual({ "Mode 1": { value: 10, aliasTo: "lib/size", defaulted: true } });

				// Pinned, the published rows read the pinned mode and report it as resolveModes.
				const pinned = parseResult(
					await restTool.handler({ format: "full", includePublished: true, refreshCache: true, resolveModes: { "zz-lib-sizes": "large" } }),
				);
				expect(pinned.published.aliasModes).toEqual({ "zz-lib-sizes": { mode: "large", source: "resolveModes" } });
				expect(pinned.published.variables.find((x: any) => x.name === "pub/gap").resolvedValuesByMode).toEqual({
					"Mode 1": { value: 20, aliasTo: "lib/size" },
				});
			});

			it("resolving never changes what the cache holds", async () => {
				await tool.handler({ format: "full", resolveModes: { "zz-probe-brands": "brand-b" } }); // fills the cache, resolved
				const plain = parseResult(await tool.handler({ format: "full" })); // cache hit, no resolveAliases
				expect(plain.source).toBe("cache");
				expect(plain.data.variables[0].resolvedValuesByMode).toBeUndefined();
				expect(plain.data.aliasModes).toBeUndefined();
				const pinnedA = parseResult(await tool.handler({ format: "full", resolveModes: { "zz-probe-brands": "brand-a" } }));
				expect(pinnedA.data.variables.find((x: any) => x.name === "t/cross").resolvedValuesByMode.light.value).toBe("#FF0000");
				const plainAgain = parseResult(await tool.handler({ format: "full" }));
				expect(plainAgain.data.variables[0].resolvedValuesByMode).toBeUndefined();
				expect(plainAgain.data.aliasModes).toBeUndefined();
			});

			it("the cached filtered path and the REST fallback resolve from the full list", async () => {
				await tool.handler({ format: "summary" }); // fills the cache
				const cached = parseResult(await tool.handler({ format: "filtered", namePattern: "^t/cross$", resolveAliases: true }));
				expect(cached.source).toBe("cache");
				expect(cached.data.variables.map((x: any) => x.name)).toEqual(["t/cross"]);
				expect(cached.data.variables[0].resolvedValuesByMode.light.value).toBe("#FF0000");

				// The desktop read fails and a token is set: the REST fallback answers.
				mockConnector.readVariables.mockRejectedValue(new Error("plugin refresh failed"));
				const fallback = parseResult(
					await tool.handler({ format: "filtered", namePattern: "^t/cross$", resolveAliases: true, refreshCache: true }),
				);
				expect(mockApi.getAllVariables).toHaveBeenCalledTimes(1);
				expect(fallback.local.variables.map((x: any) => x.name)).toEqual(["t/cross"]);
				expect(fallback.local.variables[0].resolvedValuesByMode.light.value).toBe("#FF0000");
				expect(fallback.local.aliasModes).toEqual({ "zz-probe-brands": { mode: "brand-a", source: "default" } });
			});
		});
	});

	// ========================================================================
	// figma_capture_screenshot — response format
	// ========================================================================

	describe("figma_capture_screenshot", () => {
		it("returns image metadata in response", async () => {
			const tool = server._getTool("figma_capture_screenshot");
			const result = await tool.handler({ format: "PNG", scale: 2 });
			const parsed = parseResult(result);

			expect(parsed.success).toBe(true);
			expect(parsed.image).toBeDefined();
			expect(parsed.image.format).toBe("PNG");
			expect(parsed.image.byteLength).toBe(1024);
		});

		it("passes nodeId and options to connector", async () => {
			const tool = server._getTool("figma_capture_screenshot");
			await tool.handler({ nodeId: "42:10", format: "JPG", scale: 3 });

			expect(mockConnector.captureScreenshot).toHaveBeenCalledWith(
				"42:10",
				{ format: "JPG", scale: 3 }
			);
		});

		it("uses empty string for nodeId when not provided", async () => {
			const tool = server._getTool("figma_capture_screenshot");
			await tool.handler({ format: "PNG", scale: 2 });

			expect(mockConnector.captureScreenshot).toHaveBeenCalledWith(
				"",
				{ format: "PNG", scale: 2 }
			);
		});

		it("returns error with guidance when connector fails", async () => {
			mockConnector.captureScreenshot.mockRejectedValue(
				new Error("Plugin not running")
			);
			const tool = server._getTool("figma_capture_screenshot");
			const result = await tool.handler({ format: "PNG", scale: 2 });

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.error).toContain("Plugin not running");
		});

		describe("fileKey and node-not-in-file", () => {
			const FIGMA_10S =
				"Unable to establish connection to Figma after 10 seconds. Please check your internet connection.";

			it("passes fileKey to getDesktopConnector", async () => {
				const spy = jest.fn(async () => mockConnector as any);
				const s = createMockServer();
				registerFigmaAPITools(s as any, async () => createMockFigmaAPI() as any, () => null, undefined, undefined, spy);
				await s._getTool("figma_capture_screenshot").handler({ fileKey: "abc", format: "PNG", scale: 1 });
				expect(spy).toHaveBeenCalledWith("abc");
			});

			it("calls getDesktopConnector with undefined without fileKey", async () => {
				const spy = jest.fn(async () => mockConnector as any);
				const s = createMockServer();
				registerFigmaAPITools(s as any, async () => createMockFigmaAPI() as any, () => null, undefined, undefined, spy);
				await s._getTool("figma_capture_screenshot").handler({ format: "PNG", scale: 1 });
				expect(spy).toHaveBeenCalledWith(undefined);
			});

			it("explains Figma's 10 s error when a nodeId was given", async () => {
				(mockConnector as any).getTargetFile = jest.fn(() => ({ fileKey: "K1", fileName: "Deck" }));
				mockConnector.captureScreenshot.mockRejectedValue(new Error(FIGMA_10S));
				const result = await server._getTool("figma_capture_screenshot").handler({ nodeId: "1:2", format: "PNG", scale: 1 });
				expect(result.isError).toBe(true);
				const parsed = parseResult(result);
				expect(parsed.error).toContain(`Node 1:2 isn't in "Deck" (K1), the active file.`);
				expect(parsed.error).not.toContain("Unable to establish");
				expect(parsed.error).toContain("connection error after 10 seconds");
				expect(parsed.suggestion).toBe("Pass the fileKey of the file the node is in.");
				expect(parsed.message).toBeDefined();
			});

			it("explains the error as the server delivers it, with its note already added", async () => {
				(mockConnector as any).getTargetFile = jest.fn(() => ({ fileKey: "K1", fileName: "Deck" }));
				mockConnector.captureScreenshot.mockRejectedValue(
					new Error(explainFigmaTimeoutError(FIGMA_10S, { fileName: "Deck", fileKey: "K1" })),
				);
				const result = await server._getTool("figma_capture_screenshot").handler({ nodeId: "1:2", format: "PNG", scale: 1 });
				const parsed = parseResult(result);
				expect(parsed.error).toContain(`Node 1:2 isn't in "Deck" (K1), the active file.`);
				expect(parsed.error).toContain("connection error after 10 seconds");
				expect(parsed.error).not.toContain("Unable to establish");
			});

			it("leaves out the 10-second sentence after a quick Node not found", async () => {
				(mockConnector as any).getTargetFile = jest.fn(() => ({ fileKey: "K1", fileName: "Deck" }));
				mockConnector.captureScreenshot.mockRejectedValue(new Error("Node not found: 1:2"));
				const result = await server._getTool("figma_capture_screenshot").handler({ nodeId: "1:2", format: "PNG", scale: 1 });
				const parsed = parseResult(result);
				expect(parsed.error).toContain(`Node 1:2 isn't in "Deck" (K1), the active file.`);
				expect(parsed.error).not.toContain("10 seconds");
			});

			it("says 'the file you passed' with a fileKey", async () => {
				mockConnector.captureScreenshot.mockRejectedValue(new Error("Node not found: 1:2"));
				const result = await server._getTool("figma_capture_screenshot").handler({ nodeId: "1:2", fileKey: "K9", format: "PNG", scale: 1 });
				expect(parseResult(result).error).toContain("(K9), the file you passed.");
			});

			it("passes the same error through unchanged without a nodeId", async () => {
				mockConnector.captureScreenshot.mockRejectedValue(new Error(FIGMA_10S));
				const result = await server._getTool("figma_capture_screenshot").handler({ format: "PNG", scale: 1 });
				const parsed = parseResult(result);
				expect(parsed.error).toBe(FIGMA_10S);
				expect(parsed.suggestion).toBe("Ensure Figma Desktop is open with the plugin running");
			});
		});
	});

	// ========================================================================
	// figma_set_instance_properties — behavior
	// ========================================================================

	describe("figma_set_instance_properties", () => {
		it("forwards properties to connector with correct nodeId", async () => {
			const tool = server._getTool("figma_set_instance_properties");
			await tool.handler({
				nodeId: "99:42",
				properties: { "Label": "Click Me", "Show Icon": true },
			});

			expect(mockConnector.setInstanceProperties).toHaveBeenCalledWith(
				"99:42",
				{ "Label": "Click Me", "Show Icon": true }
			);
		});

		it("returns error when node is not an instance", async () => {
			mockConnector.setInstanceProperties.mockRejectedValue(
				new Error("Node 1:1 is not an instance")
			);
			const tool = server._getTool("figma_set_instance_properties");
			const result = await tool.handler({ nodeId: "1:1", properties: {} });

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.error).toContain("not an instance");
		});
	});

	// ========================================================================
	// figma_get_component_image — URL in response
	// ========================================================================

	describe("figma_get_component_image", () => {
		it("returns image URL from Figma API", async () => {
			const tool = server._getTool("figma_get_component_image");
			const result = await tool.handler({ nodeId: "1:1", scale: 2, format: "png" });
			const parsed = parseResult(result);

			expect(parsed.imageUrl || parsed.url || parsed.images).toBeDefined();
		});
	});

	// ========================================================================
	// Error pattern — all tools return structured error JSON
	// ========================================================================

	describe("error response structure", () => {
		it("figma_get_file_data error includes error string", async () => {
			mockApi.getFile.mockRejectedValue(new Error("403 Forbidden"));
			const tool = server._getTool("figma_get_file_data");
			const result = await tool.handler({ depth: 1, verbosity: "summary" });

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.error).toContain("403 Forbidden");
		});

		it("figma_set_instance_properties error includes error string", async () => {
			mockConnector.setInstanceProperties.mockRejectedValue(new Error("Node locked"));
			const tool = server._getTool("figma_set_instance_properties");
			const result = await tool.handler({ nodeId: "1:1", properties: {} });

			expect(result.isError).toBe(true);
			const parsed = parseResult(result);
			expect(parsed.error).toContain("Node locked");
		});
	});
});

// ============================================================================
// #14: figma_get_variables reads live on a cache miss
// ============================================================================

describe("figma_get_variables live reads (#14)", () => {
	const baseArgs = { includePublished: false, verbosity: "standard", enrich: false };

	let savedToken: string | undefined;
	beforeEach(() => {
		savedToken = process.env.FIGMA_ACCESS_TOKEN;
		delete process.env.FIGMA_ACCESS_TOKEN;
	});
	afterEach(() => {
		if (savedToken === undefined) delete process.env.FIGMA_ACCESS_TOKEN;
		else process.env.FIGMA_ACCESS_TOKEN = savedToken;
	});

	function setup(
		readVariables: jest.Mock,
		api = createMockFigmaAPI(),
		cache: Map<string, { data: any; timestamp: number }> = new Map(),
	) {
		const connector = { ...createMockDesktopConnector(), readVariables };
		const s = createMockServer();
		registerFigmaAPITools(
			s as any,
			async () => api as any,
			() => MOCK_FILE_URL,
			cache,
			undefined,
			async () => connector as any,
		);
		return s._getTool("figma_get_variables");
	}

	const snapshot = (variables: any[], variableCollections: any[]) => ({
		success: true,
		timestamp: 1,
		fileKey: "abc123",
		variables,
		variableCollections,
	});

	const withCodeSyntax = () =>
		jest.fn().mockResolvedValue(
			snapshot(
				[
					{
						id: "v1",
						name: "primary",
						resolvedType: "COLOR",
						variableCollectionId: "c1",
						codeSyntax: { WEB: "--primary" },
					},
				],
				[{ id: "c1", name: "Colors" }],
			),
		);

	it("figma_get_variables reads live on a cache miss", async () => {
		const readVariables = withCodeSyntax();
		const tool = setup(readVariables);
		const parsed = parseResult(await tool.handler({ ...baseArgs, format: "full" }));
		expect(readVariables).toHaveBeenCalledTimes(1);
		expect(readVariables).toHaveBeenCalledWith("abc123");
		expect(parsed.data.variables[0].codeSyntax).toEqual({ WEB: "--primary" });
	});

	it("figma_get_variables serves a second read from the server cache", async () => {
		const readVariables = withCodeSyntax();
		const tool = setup(readVariables);
		await tool.handler({ ...baseArgs, format: "summary" });
		await tool.handler({ ...baseArgs, format: "summary" });
		expect(readVariables).toHaveBeenCalledTimes(1);
	});

	it("figma_get_variables with refreshCache: true reads live again", async () => {
		const readVariables = withCodeSyntax();
		const tool = setup(readVariables);
		await tool.handler({ ...baseArgs, format: "summary", refreshCache: true });
		await tool.handler({ ...baseArgs, format: "summary", refreshCache: true });
		expect(readVariables).toHaveBeenCalledTimes(2);
	});

	it("figma_get_variables reports 0 variables for an empty file", async () => {
		const tool = setup(jest.fn().mockResolvedValue(snapshot([], [])));
		const result = await tool.handler({ ...baseArgs, format: "summary" });
		expect(result.isError).toBeFalsy();
		expect(JSON.stringify(parseResult(result))).toContain('"total_variables":0');
	});

	it("figma_get_variables does not throw when the live read fails", async () => {
		const tool = setup(jest.fn().mockRejectedValue(new Error("plugin refresh failed")));
		const result = await tool.handler({ ...baseArgs, format: "summary" });
		expect(result.isError).toBe(true);
		expect(parseResult(result).error).toContain(`${PLUGIN_NAME} plugin: plugin refresh failed`);
	});

	it("figma_get_variables returns a bridge refusal that mentions 403 instead of falling back to styles", async () => {
		const api = createMockFigmaAPI();
		const tool = setup(
			jest
				.fn()
				.mockRejectedValue(
					new Error(
						'File abc123 is not connected to the Desktop Bridge, so nothing was sent. Connected files: "Q4 403 tokens" (xyz789). Open the Desktop Bridge plugin in that file, or pass the fileKey of a connected file.',
					),
				),
			api,
		);
		const result = await tool.handler({ ...baseArgs, format: "summary" });
		expect(result.isError).toBe(true);
		const parsed = parseResult(result);
		expect(parsed.error).toContain("Q4 403 tokens");
		expect(parsed.causes.desktopBridge).toContain("is not connected");
		expect(parsed.hint).toBe(
			`Open the ${PLUGIN_NAME_WITH_OLD} plugin in the file (variables work on any plan without a REST token). On an Enterprise plan, setting FIGMA_ACCESS_TOKEN also enables the REST API fallback.`,
		);
		expect(api.getStyles).not.toHaveBeenCalled();
	});

	it("figma_get_variables with a token reports both causes on a REST 403 and never calls the Styles API", async () => {
		process.env.FIGMA_ACCESS_TOKEN = "test-token";
		const api = createMockFigmaAPI();
		api.getAllVariables.mockResolvedValue({
			local: null,
			published: null,
			localError: "Request failed with status 403: Forbidden",
		});
		const tool = setup(jest.fn().mockRejectedValue(new Error("plugin refresh failed")), api);
		const result = await tool.handler({ ...baseArgs, format: "summary" });
		expect(result.isError).toBe(true);
		const parsed = parseResult(result);
		expect(parsed.causes).toEqual({
			desktopBridge: "plugin refresh failed",
			restApi: "Request failed with status 403: Forbidden",
		});
		expect(parsed.error).toContain("REST API: Request failed with status 403");
		expect(parsed.hint).toBe(
			`Both reads failed; see causes for each. Open the ${PLUGIN_NAME_WITH_OLD} plugin in the file (variables work on any plan without a REST token). The REST API read needs a FIGMA_ACCESS_TOKEN on an Enterprise plan; causes.restApi says why it failed.`,
		);
		expect(api.getStyles).not.toHaveBeenCalled();
	});

	it("a read overtaken by a write is returned but not cached", async () => {
		let settleRead!: (value: any) => void;
		const readVariables = jest.fn(
			() => new Promise((resolve) => (settleRead = resolve)),
		);
		const cache = new VariablesCache();
		const tool = setup(readVariables, createMockFigmaAPI(), cache);

		const call = tool.handler({ ...baseArgs, format: "full" });
		for (let i = 0; i < 50 && readVariables.mock.calls.length === 0; i++) {
			await new Promise((resolve) => setImmediate(resolve));
		}
		expect(readVariables).toHaveBeenCalledTimes(1);

		cache.clear(); // a variable write lands while the read is in flight
		settleRead(
			snapshot(
				[{ id: "v1", name: "pre-write", resolvedType: "COLOR", variableCollectionId: "c1" }],
				[{ id: "c1", name: "Colors" }],
			),
		);
		const result = await call;
		expect(result.isError).toBeFalsy();
		expect(parseResult(result).data.variables[0].name).toBe("pre-write");
		expect(cache.has("abc123")).toBe(false);

		// The next read fetches fresh, and that one is cached.
		readVariables.mockResolvedValueOnce(
			snapshot(
				[{ id: "v1", name: "post-write", resolvedType: "COLOR", variableCollectionId: "c1" }],
				[{ id: "c1", name: "Colors" }],
			),
		);
		const next = await tool.handler({ ...baseArgs, format: "full" });
		expect(readVariables).toHaveBeenCalledTimes(2);
		expect(parseResult(next).data.variables[0].name).toBe("post-write");
		expect(cache.get("abc123")?.data.variables[0].name).toBe("post-write");
	});

	it("a refused store evicts nothing", async () => {
		let settleRead!: (value: any) => void;
		const readVariables = jest.fn(
			() => new Promise((resolve) => (settleRead = resolve)),
		);
		const cache = new VariablesCache();
		for (let i = 0; i < 10; i++) cache.set(`F${i}`, { data: {}, timestamp: i });
		const tool = setup(readVariables, createMockFigmaAPI(), cache);

		const call = tool.handler({ ...baseArgs, fileUrl: "https://www.figma.com/design/X/File", format: "full" });
		for (let i = 0; i < 50 && readVariables.mock.calls.length === 0; i++) {
			await new Promise((resolve) => setImmediate(resolve));
		}
		expect(readVariables).toHaveBeenCalledTimes(1);

		cache.invalidateFile("X");
		settleRead(snapshot([], []));
		const result = await call;

		expect(result.isError).toBeFalsy();
		expect(cache.has("X")).toBe(false);
		expect(cache.size).toBe(10);
		for (let i = 0; i < 10; i++) expect(cache.has(`F${i}`)).toBe(true);
	});

	const RAW_REST = {
		variables: {
			v1: { id: "v1", name: "brand", resolvedType: "COLOR", variableCollectionId: "c1", valuesByMode: {} },
		},
		variableCollections: { c1: { id: "c1", name: "Colors", modes: [] } },
	};

	it("restVariablesCacheData turns a raw REST response into arrays", () => {
		const data = restVariablesCacheData("abc123", RAW_REST);
		expect(data.source).toBe("rest_api");
		expect(data.fileKey).toBe("abc123");
		expect(Array.isArray(data.variables)).toBe(true);
		expect(Array.isArray(data.variableCollections)).toBe(true);
		expect(data.variables[0].name).toBe("brand");
	});

	it("figma_get_variables serves a REST-fallback entry from cache", async () => {
		const cache = new VariablesCache();
		const readVariables = jest.fn();
		setCacheIfCurrent(
			cache,
			"abc123",
			{ data: restVariablesCacheData("abc123", RAW_REST), timestamp: Date.now() },
			cacheGeneration(cache, "abc123"),
		);
		const tool = setup(readVariables, createMockFigmaAPI(), cache);
		const result = await tool.handler({ ...baseArgs, format: "full" });
		expect(readVariables).not.toHaveBeenCalled();
		expect(parseResult(result).data.variables[0].name).toBe("brand");
	});

	it("a live read is cached even when the cache is full", async () => {
		const cache = new VariablesCache();
		for (let i = 0; i < 10; i++) cache.set(`other-${i}`, { data: {}, timestamp: i });
		const tool = setup(withCodeSyntax(), createMockFigmaAPI(), cache);

		await tool.handler({ ...baseArgs, format: "summary" });

		expect(cache.has("abc123")).toBe(true);
		expect(cache.has("other-0")).toBe(false); // the oldest made room
		expect(cache.size).toBe(10);
	});
});
