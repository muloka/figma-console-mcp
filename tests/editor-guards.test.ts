import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { VARIABLE_TOOLS, attachEditorGuards } from "../src/core/editor-guards";
import { extractFileKey } from "../src/core/figma-api";
import { tokenToolFileKey } from "../src/core/tokens/target";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

type Handler = (...args: unknown[]) => Promise<any>;

const REFUSAL = (tool: string) =>
	`[figma-console-mcp] ${tool} works on variables, and FigJam files have none. Open a Figma design or Slides file, or pass its fileKey.`;
const REFUSAL_NO_FILEKEY = (tool: string) =>
	`[figma-console-mcp] ${tool} works on variables, and FigJam files have none. It runs in the active file: switch to a Figma design or Slides file with figma_navigate, then try again.`;

function setup(types: Record<string, string>, active: string | undefined) {
	const spies: Record<string, jest.Mock> = {};
	const server = new McpServer({ name: "t", version: "0" });
	for (const name of ["figma_create_variable", "figma_get_variables"]) {
		spies[name] = jest.fn(async () => ({ content: [{ type: "text" as const, text: "ran" }] }));
		server.registerTool(name, { description: "d", inputSchema: z.object({ fileKey: z.string().optional() }) }, spies[name] as never);
	}
	attachEditorGuards(server, { getFileEditorType: (k) => types[k ?? active ?? ""] });
	const call = (name: string, args: unknown = {}) =>
		((server as any)._registeredTools[name].handler as Handler)(args, {});
	return { call, spies, server };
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

describe("local.ts editor guards", () => {
	it("every VARIABLE_TOOLS name is registered, on stdio and HTTP servers, and refuses FigJam", () => {
		expect(VARIABLE_TOOLS).toContain("figma_import_library_variable");
		expect(VARIABLE_TOOLS).toContain("figma_get_library_variables");
		expect(VARIABLE_TOOLS).toHaveLength(14);
		const out = execFileSync(
			process.execPath,
			["--import", "tsx", "tests/helpers/editor-guards.ts", testRunMarker()],
			{ cwd: join(__dirname, ".."), env: childEnv(), encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
		);
		const result = JSON.parse(out);
		expect(result.missing).toEqual({ stdio: [], http: [] });
		for (const transport of ["stdio", "http"]) {
			expect(result.refusals[transport]).toEqual(
				VARIABLE_TOOLS.map((t) => ({ tool: t, isError: true, error: REFUSAL(t) })),
			);
			expect(result.unguardedRan[transport]).toBe(true);
		}
	});

	it("checks figma_import_tokens against the file its config names, not the active FigJam board", () => {
		const out = execFileSync(
			process.execPath,
			["--import", "tsx", "tests/helpers/editor-guards.ts", testRunMarker()],
			{ cwd: join(__dirname, ".."), env: childEnv(), encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
		);
		const { configTarget } = JSON.parse(out);
		for (const transport of ["stdio", "http"]) {
			// tokens.config.json names design file D while FigJam B is active: not refused, and the read went to D.
			expect(configTarget[transport].error).not.toBe(REFUSAL("figma_import_tokens"));
			expect(configTarget[transport].sentTo).toEqual(["D"]);
		}
	});

	it("figma_import_library_variable runs for a design fileKey while a FigJam board is active", () => {
		const out = execFileSync(
			process.execPath,
			["--import", "tsx", "tests/helpers/editor-guards.ts", testRunMarker()],
			{ cwd: join(__dirname, ".."), env: childEnv(), encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
		);
		const { libraryTarget } = JSON.parse(out);
		for (const transport of ["stdio", "http"]) {
			expect(libraryTarget[transport].error).not.toBe(REFUSAL("figma_import_library_variable"));
			expect(libraryTarget[transport].sentTo).toEqual(["D"]);
		}
	});

	it("figma_get_library_variables runs for a design fileKey while a FigJam board is active", () => {
		const out = execFileSync(
			process.execPath,
			["--import", "tsx", "tests/helpers/editor-guards.ts", testRunMarker()],
			{ cwd: join(__dirname, ".."), env: childEnv(), encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
		);
		const { libraryOnDesign } = JSON.parse(out);
		expect(libraryOnDesign).toEqual({ isError: false, sentTo: ["D"] });
	});

	it("figma_list_open_files and the active file's URL report each file's editor", () => {
		const out = execFileSync(
			process.execPath,
			["--import", "tsx", "tests/helpers/editor-guards.ts", testRunMarker()],
			{ cwd: join(__dirname, ".."), env: childEnv(), encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
		);
		const { openFiles, currentUrl } = JSON.parse(out);
		for (const transport of ["stdio", "http"]) {
			const byKey = (key: string) => openFiles[transport].find((f: { fileKey: string }) => f.fileKey === key);
			expect(byKey("B")).toMatchObject({ editorType: "figjam", url: "https://www.figma.com/board/B/B" });
			expect(byKey("D")).toMatchObject({ editorType: "figma", url: "https://www.figma.com/design/D/D" });
			expect(byKey("S")).toMatchObject({ editorType: "slides", url: "https://www.figma.com/slides/S/S" });
		}
		// The active board's URL is a /board/ URL, with its page, and its key reads back.
		expect(currentUrl).toBe("https://www.figma.com/board/B/B?node-id=0-1");
		expect(extractFileKey(currentUrl)).toBe("B");
	});
});
