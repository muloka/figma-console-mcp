import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { DEV_MODE_ALLOWED, DEV_MODE_EXPLANATION, VARIABLE_TOOLS, attachEditorGuards } from "../src/core/editor-guards";
import { extractFileKey } from "../src/core/figma-api";
import { PLUGIN_NAME_WITH_OLD } from "../src/core/plugin-name";
import { TOOL_KINDS } from "../src/core/tool-annotations";
import { tokenToolFileKey } from "../src/core/tokens/target";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

type Handler = (...args: unknown[]) => Promise<any>;

const REFUSAL = (tool: string) =>
	`[figma-console-mcp] ${tool} works on variables, and FigJam files have none. Open a Figma design or Slides file, or pass its fileKey.`;
const REFUSAL_NO_FILEKEY = (tool: string) =>
	`[figma-console-mcp] ${tool} works on variables, and FigJam files have none. It runs in the active file: switch to a Figma design or Slides file with figma_navigate, then try again.`;
const DEV_REFUSAL = (tool: string) =>
	"[figma-console-mcp] " + tool + " changes the file, so nothing was sent. " + DEV_MODE_EXPLANATION;

/** The kinds Dev Mode refuses. */
const WRITE_KINDS = ["create", "update", "destructive"];

/**
 * A server with each named tool registered as a spy, guarded. The FigJam
 * tools have no fileKey parameter, as in local.ts: they work in the active board.
 */
function setup(
	types: Record<string, string>,
	active: string | undefined,
	names: readonly string[] = ["figma_create_variable", "figma_get_variables"],
) {
	const spies: Record<string, jest.Mock> = {};
	const server = new McpServer({ name: "t", version: "0" });
	for (const name of names) {
		spies[name] = jest.fn(async () => ({ content: [{ type: "text" as const, text: "ran" }] }));
		const shape = name.startsWith("figjam_") ? { text: z.string().optional() } : { fileKey: z.string().optional() };
		server.registerTool(name, { description: "d", inputSchema: z.object(shape) }, spies[name] as never);
	}
	const lookups = jest.fn((k?: string) => types[k ?? active ?? ""]);
	attachEditorGuards(server, { getFileEditorType: lookups });
	const call = (name: string, args: unknown = {}) =>
		((server as any)._registeredTools[name].handler as Handler)(args, {});
	return { call, spies, server, lookups };
}

describe("attachEditorGuards", () => {
	it("a guarded tool refuses a FigJam target before its handler runs", async () => {
		const s = setup({ B: "figjam" }, "B");
		const r = await s.call("figma_create_variable");
		expect(r.isError).toBe(true);
		expect(JSON.parse(r.content[0].text)).toEqual({ _mcp: "figma-console-mcp", error: REFUSAL("figma_create_variable") });
		expect(s.spies.figma_create_variable).not.toHaveBeenCalled();
	});

	it("a tool without a fileKey parameter is told to switch with figma_navigate", async () => {
		const server = new McpServer({ name: "t", version: "0" });
		const spy = jest.fn(async () => ({ content: [{ type: "text" as const, text: "ran" }] }));
		server.registerTool("figma_import_tokens", { description: "d", inputSchema: z.object({ data: z.string() }) }, spy as never);
		attachEditorGuards(server, { getFileEditorType: () => "figjam" });
		const r = await ((server as any)._registeredTools.figma_import_tokens.handler as Handler)({}, {});
		expect(JSON.parse(r.content[0].text).error).toBe(REFUSAL_NO_FILEKEY("figma_import_tokens"));
		expect(spy).not.toHaveBeenCalled();
	});

	it("fileKey wins over the active file", async () => {
		const board = setup({ B: "figjam", D: "figma" }, "D");
		expect((await board.call("figma_create_variable", { fileKey: "B" })).isError).toBe(true);
		const design = setup({ B: "figjam", D: "figma" }, "B");
		const r = await design.call("figma_create_variable", { fileKey: "D" });
		expect(r.isError).toBeUndefined();
		expect(design.spies.figma_create_variable).toHaveBeenCalledTimes(1);
	});

	it("Slides, design and unknown targets pass through", async () => {
		for (const [types, active] of [[{ S: "slides" }, "S"], [{ D: "figma" }, "D"], [{}, undefined]] as const) {
			const s = setup(types, active);
			await s.call("figma_create_variable");
			expect(s.spies.figma_create_variable).toHaveBeenCalledTimes(1);
		}
	});

	it("unguarded tools are untouched", async () => {
		const s = setup({ B: "figjam" }, "B");
		await s.call("figma_get_variables");
		expect(s.spies.figma_get_variables).toHaveBeenCalledTimes(1);
	});

	it("the guard checks the file the token resolver names", async () => {
		const dir = mkdtempSync(join(tmpdir(), "editor-guards-"));
		try {
			const types: Record<string, string> = { B: "figjam", D: "figma" };
			const guarded = (active: string) => {
				const server = new McpServer({ name: "t", version: "0" });
				const spy = jest.fn(async () => ({ content: [{ type: "text" as const, text: "ran" }] }));
				server.registerTool(
					"figma_import_tokens",
					{ description: "d", inputSchema: z.object({ configPath: z.string().optional(), fileKey: z.string().optional() }) },
					spy as never,
				);
				attachEditorGuards(server, {
					getFileEditorType: (k) => types[k ?? active],
					targetFileKey: (_tool, input) => tokenToolFileKey(input),
				});
				const call = (args: unknown) => ((server as any)._registeredTools.figma_import_tokens.handler as Handler)(args, {});
				return { call, spy };
			};
			const config = (name: string, body: string) => {
				const path = join(dir, `${name}.json`);
				writeFileSync(path, body, "utf-8");
				return path;
			};

			// The config names design file D while FigJam B is active: the import runs.
			const toDesign = guarded("B");
			const ran = await toDesign.call({ configPath: config("design", JSON.stringify({ figmaFile: "D" })) });
			expect(ran.isError).toBeUndefined();
			expect(toDesign.spy).toHaveBeenCalledTimes(1);

			// The config names FigJam B while design file D is active: refused.
			const toBoard = guarded("D");
			const refused = await toBoard.call({ configPath: config("board", JSON.stringify({ figmaFile: "B" })) });
			expect(refused.isError).toBe(true);
			expect(JSON.parse(refused.content[0].text).error).toBe(REFUSAL("figma_import_tokens"));
			expect(toBoard.spy).not.toHaveBeenCalled();

			// A config that can't be read, with FigJam B active: the handler runs and reports it.
			const broken = guarded("B");
			const reported = await broken.call({ configPath: config("broken", "{ not json") });
			expect(reported.isError).toBeUndefined();
			expect(broken.spy).toHaveBeenCalledTimes(1);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("without targetFileKey, the guard reads input.fileKey", async () => {
		const s = setup({ B: "figjam", D: "figma" }, "B");
		expect((await s.call("figma_create_variable", { fileKey: "D" })).isError).toBeUndefined();
		expect((await s.call("figma_create_variable", { fileKey: "" })).isError).toBe(true);
	});

	it("a second attach does not wrap twice", async () => {
		const s = setup({ B: "figjam" }, "B");
		const before = (s.server as any)._registeredTools.figma_create_variable.handler;
		attachEditorGuards(s.server, { getFileEditorType: () => "figjam" });
		expect((s.server as any)._registeredTools.figma_create_variable.handler).toBe(before);
	});
});

describe("Dev Mode", () => {
	it("DEV_MODE_EXPLANATION names the plugin, Dev Mode, read-only and Design mode", () => {
		expect(DEV_MODE_EXPLANATION).toContain(PLUGIN_NAME_WITH_OLD);
		expect(DEV_MODE_EXPLANATION).toContain("Dev Mode");
		expect(DEV_MODE_EXPLANATION).toContain("read-only");
		expect(DEV_MODE_EXPLANATION).toContain("Design mode");
	});

	it("an update, create or destructive tool is refused before its handler runs, with or without a fileKey parameter", async () => {
		const tools = ["figma_rename_node", "figma_create_child", "figma_delete_node", "figjam_create_sticky"];
		expect(tools.map((t) => TOOL_KINDS[t])).toEqual(["update", "create", "destructive", "create"]);
		const s = setup({ V: "dev" }, "V", tools);
		for (const tool of tools) {
			const r = await s.call(tool);
			expect(r.isError).toBe(true);
			expect(JSON.parse(r.content[0].text)).toEqual({ _mcp: "figma-console-mcp", error: DEV_REFUSAL(tool) });
			expect(s.spies[tool]).not.toHaveBeenCalled();
		}
	});

	it("read, session and file tools, annotations, comments and figma_execute run", async () => {
		const tools = [
			"figma_get_variables",
			"figma_navigate",
			"figma_export_tokens",
			"figma_set_annotations",
			"figma_post_comment",
			"figma_delete_comment",
			"figma_execute",
		];
		expect(tools.map((t) => TOOL_KINDS[t])).toEqual(["read", "session", "file", "update", "create", "destructive", "destructive"]);
		const s = setup({ V: "dev" }, "V", tools);
		for (const tool of tools) {
			const r = await s.call(tool);
			expect(r.isError).toBeUndefined();
			expect(s.spies[tool]).toHaveBeenCalledTimes(1);
		}
	});

	it("figma_import_tokens runs as a dry run and is refused otherwise", async () => {
		const s = setup({ V: "dev" }, "V", ["figma_import_tokens"]);
		for (const args of [{ dryRun: true }, { strategy: "dry-run" }]) {
			expect((await s.call("figma_import_tokens", args)).isError).toBeUndefined();
		}
		expect(s.spies.figma_import_tokens).toHaveBeenCalledTimes(2);
		for (const args of [{}, { strategy: "merge" }]) {
			const r = await s.call("figma_import_tokens", args);
			expect(r.isError).toBe(true);
			expect(JSON.parse(r.content[0].text).error).toBe(DEV_REFUSAL("figma_import_tokens"));
		}
		expect(s.spies.figma_import_tokens).toHaveBeenCalledTimes(2);
	});

	it("fileKey wins over the active file", async () => {
		const toDesign = setup({ V: "dev", D: "figma" }, "V", ["figma_rename_node"]);
		expect((await toDesign.call("figma_rename_node", { fileKey: "D" })).isError).toBeUndefined();
		expect(toDesign.spies.figma_rename_node).toHaveBeenCalledTimes(1);
		const toDev = setup({ V: "dev", D: "figma" }, "D", ["figma_rename_node"]);
		const r = await toDev.call("figma_rename_node", { fileKey: "V" });
		expect(JSON.parse(r.content[0].text).error).toBe(DEV_REFUSAL("figma_rename_node"));
		expect(toDev.spies.figma_rename_node).not.toHaveBeenCalled();
	});

	it("a tool with no TOOL_KINDS entry runs", async () => {
		expect(TOOL_KINDS.figma_not_classified).toBeUndefined();
		const s = setup({ V: "dev" }, "V", ["figma_not_classified"]);
		expect((await s.call("figma_not_classified")).isError).toBeUndefined();
		expect(s.spies.figma_not_classified).toHaveBeenCalledTimes(1);
	});

	it("a dev target doesn't trip the FigJam check, and a FigJam target doesn't trip the Dev Mode check", async () => {
		const tools = ["figma_create_variable", "figma_get_library_variables", "figma_rename_node", "figjam_create_sticky"];
		const dev = setup({ V: "dev" }, "V", tools);
		// A write tool gets the Dev Mode refusal, not the FigJam one; a variable read runs.
		expect(JSON.parse((await dev.call("figma_create_variable")).content[0].text).error).toBe(DEV_REFUSAL("figma_create_variable"));
		expect((await dev.call("figma_get_library_variables")).isError).toBeUndefined();
		expect(dev.spies.figma_get_library_variables).toHaveBeenCalledTimes(1);
		const board = setup({ B: "figjam" }, "B", tools);
		// A variable tool still gets the FigJam refusal; other write tools run.
		expect(JSON.parse((await board.call("figma_create_variable")).content[0].text).error).toBe(REFUSAL("figma_create_variable"));
		for (const tool of ["figma_rename_node", "figjam_create_sticky"]) {
			expect((await board.call(tool)).isError).toBeUndefined();
			expect(board.spies[tool]).toHaveBeenCalledTimes(1);
		}
	});

	it("a tool guarded for FigJam and for Dev Mode is wrapped once, and looks its target up once", async () => {
		expect(VARIABLE_TOOLS).toContain("figma_create_variable");
		expect(WRITE_KINDS).toContain(TOOL_KINDS.figma_create_variable);
		expect(DEV_MODE_ALLOWED).not.toContain("figma_create_variable");
		const s = setup({ D: "figma" }, "D", ["figma_create_variable"]);
		const before = (s.server as any)._registeredTools.figma_create_variable.handler;
		attachEditorGuards(s.server, { getFileEditorType: () => "dev" });
		expect((s.server as any)._registeredTools.figma_create_variable.handler).toBe(before);
		expect((await s.call("figma_create_variable")).isError).toBeUndefined();
		expect(s.lookups).toHaveBeenCalledTimes(1);
	});
});

describe("local.ts editor guards", () => {
	// The helper builds both transports' servers over one fake bridge; every test reads its one run.
	let result: any;
	beforeAll(() => {
		const out = execFileSync(
			process.execPath,
			["--import", "tsx", "tests/helpers/editor-guards.ts", testRunMarker()],
			{ cwd: join(__dirname, ".."), env: childEnv(), encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
		);
		result = JSON.parse(out);
	});

	it("every VARIABLE_TOOLS name is registered, on stdio and HTTP servers, and refuses FigJam", () => {
		expect(VARIABLE_TOOLS).toContain("figma_import_library_variable");
		expect(VARIABLE_TOOLS).toContain("figma_get_library_variables");
		expect(VARIABLE_TOOLS).toHaveLength(14);
		expect(result.missing).toEqual({ stdio: [], http: [] });
		for (const transport of ["stdio", "http"]) {
			expect(result.refusals[transport]).toEqual(
				VARIABLE_TOOLS.map((t) => ({ tool: t, isError: true, error: REFUSAL(t) })),
			);
			expect(result.unguardedRan[transport]).toBe(true);
		}
	});

	it("checks figma_import_tokens against the file its config names, not the active FigJam board", () => {
		const { configTarget } = result;
		for (const transport of ["stdio", "http"]) {
			// tokens.config.json names design file D while FigJam B is active: not refused, and the read went to D.
			expect(configTarget[transport].error).not.toBe(REFUSAL("figma_import_tokens"));
			expect(configTarget[transport].sentTo).toEqual(["D"]);
		}
	});

	it("figma_import_library_variable runs for a design fileKey while a FigJam board is active", () => {
		const { libraryTarget } = result;
		for (const transport of ["stdio", "http"]) {
			expect(libraryTarget[transport].error).not.toBe(REFUSAL("figma_import_library_variable"));
			expect(libraryTarget[transport].sentTo).toEqual(["D"]);
		}
	});

	it("figma_get_library_variables runs for a design fileKey while a FigJam board is active", () => {
		expect(result.libraryOnDesign).toEqual({ isError: false, sentTo: ["D"] });
	});

	it("figma_list_open_files and the active file's URL report each file's editor", () => {
		const { openFiles, currentUrl } = result;
		for (const transport of ["stdio", "http"]) {
			expect(openFiles[transport].isError).toBe(false);
			const byKey = (key: string) => openFiles[transport].files.find((f: { fileKey: string }) => f.fileKey === key);
			expect(byKey("B")).toMatchObject({ editorType: "figjam", url: "https://www.figma.com/board/B/B" });
			expect(byKey("D")).toMatchObject({ editorType: "figma", url: "https://www.figma.com/design/D/D" });
			expect(byKey("S")).toMatchObject({ editorType: "slides", url: "https://www.figma.com/slides/S/S" });
		}
		// The active board's URL is a /board/ URL, with its page, and its key reads back.
		expect(currentUrl).toBe("https://www.figma.com/board/B/B?node-id=0-1");
		expect(extractFileKey(currentUrl)).toBe("B");
	});

	it("in Dev Mode, every create, update and destructive tool but the exempt ones is refused, and sends nothing", () => {
		const expected = Object.keys(TOOL_KINDS)
			.filter((t) => WRITE_KINDS.includes(TOOL_KINDS[t]) && !DEV_MODE_ALLOWED.includes(t))
			.sort();
		// Decision 7: the 56 create, update and destructive tools less the four exempt.
		expect(expected).toHaveLength(52);
		for (const transport of ["stdio", "http"]) {
			expect([...result.devRefused[transport]].sort()).toEqual(expected);
			expect(result.devSent[transport]).toEqual([]);
			expect(result.devThrew[transport]).toEqual([]);
		}
	});

	it("in Dev Mode, annotations, comments, a dry-run import, figma_execute and a variable read run", () => {
		for (const transport of ["stdio", "http"]) {
			const exempt = result.devExempt[transport];
			for (const [name, call] of Object.entries<any>(exempt)) {
				expect({ name, explained: call.explained, threw: call.threw }).toEqual({ name, explained: false, threw: null });
			}
			for (const name of ["figma_get_variables", "dryRun", "strategyDryRun"]) {
				expect({ name, isError: exempt[name].isError, error: exempt[name].error }).toEqual({ name, isError: false, error: null });
				expect(exempt[name].sends.length).toBeGreaterThan(0);
				expect(exempt[name].sends.every((s: { to?: string }) => s.to === "V")).toBe(true);
			}
			for (const name of ["figma_execute", "figma_set_annotations"]) {
				expect(exempt[name].sends.length).toBeGreaterThan(0);
			}
			expect(exempt.figma_post_comment).toMatchObject({ isError: false, sends: [], rest: [{ method: "postComment", fileKey: "V" }] });
			expect(exempt.figma_delete_comment).toMatchObject({ isError: false, sends: [], rest: [{ method: "deleteComment", fileKey: "V" }] });
		}
	});

	it("checks figma_import_tokens against the Dev Mode file its config names, while a design file is active", () => {
		for (const transport of ["stdio", "http"]) {
			const { apply, dryRun } = result.devConfig[transport];
			expect(apply).toMatchObject({ isError: true, error: DEV_REFUSAL("figma_import_tokens"), sends: [] });
			expect(dryRun).toMatchObject({ isError: false, explained: false, threw: null });
			expect(dryRun.sends.length).toBeGreaterThan(0);
			expect(dryRun.sends.every((s: { to?: string }) => s.to === "V")).toBe(true);
		}
	});

	it("fileKey wins over the active file: a design fileKey runs in Dev Mode, and a Dev Mode fileKey is refused", () => {
		for (const transport of ["stdio", "http"]) {
			const { toDesign, toDev } = result.devFileKey[transport];
			expect(toDesign).toMatchObject({ explained: false, threw: null });
			expect(toDesign.sends.length).toBeGreaterThan(0);
			expect(toDesign.sends.every((s: { to?: string }) => s.to === "D")).toBe(true);
			expect(toDev).toMatchObject({ isError: true, error: DEV_REFUSAL("figma_rename_node"), sends: [] });
		}
	});

	it("a reply carrying Figma's read-only error explains Dev Mode and keeps Figma's text in figmaError", () => {
		for (const transport of ["stdio", "http"]) {
			const execute = result.explanations[transport]["execute:read-only"];
			expect({ isError: execute.isError, threw: execute.threw }).toEqual({ isError: false, threw: null });
			expect(execute.body.error).toBe(DEV_MODE_EXPLANATION);
			expect(execute.body.figmaError).toBe('Error: in createRectangle: Can\'t call "createRectangle" in read-only mode');
			expect(execute.body).not.toHaveProperty("hint");
			const rename = result.explanations[transport]["rename:read-only"];
			expect({ isError: rename.isError, threw: rename.threw }).toEqual({ isError: true, threw: null });
			expect(rename.body.error).toBe(DEV_MODE_EXPLANATION);
			expect(rename.body.figmaError).toBe('in set_name: Can\'t set "name" in read-only mode');
		}
	});

	it("a cancelled command's reply keeps its cause and drops the 'is running' hint, through every wrapper (Review Focus 1)", () => {
		for (const transport of ["stdio", "http"]) {
			for (const name of ["update:replaced", "execute:replaced"]) {
				const call = result.explanations[transport][name];
				expect({ name, isError: call.isError, threw: call.threw }).toEqual({ name, isError: true, threw: null });
				expect(call.body.error.startsWith("Connection replaced by same file reconnection: ")).toBe(true);
				expect(call.body).not.toHaveProperty("hint");
			}
			expect(result.explanations[transport]["execute:replaced"].body.outcomeUnknown).toBe(true);
		}
	});
});
