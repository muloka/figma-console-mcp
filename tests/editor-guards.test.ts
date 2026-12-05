import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { VARIABLE_TOOLS, attachEditorGuards } from "../src/core/editor-guards";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

type Handler = (...args: unknown[]) => Promise<any>;

const REFUSAL = (tool: string) =>
	`[figma-console-mcp] ${tool} works on variables, and FigJam files have none. Open a Figma design or Slides file, or pass its fileKey.`;
const REFUSAL_NO_FILEKEY = (tool: string) =>
	`[figma-console-mcp] ${tool} works on variables, and FigJam files have none. It runs in the active file: switch to a Figma design or Slides file with figma_navigate, then try again.`;
// The two guarded tools whose input has no fileKey parameter.
const NO_FILEKEY = ["figma_import_tokens", "figma_import_library_variable"];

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
		expect(VARIABLE_TOOLS).not.toContain("figma_get_library_variables");
		const out = execFileSync(
			process.execPath,
			["--import", "tsx", "tests/helpers/editor-guards.ts", testRunMarker()],
			{ cwd: join(__dirname, ".."), env: childEnv(), encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
		);
		const result = JSON.parse(out);
		expect(result.missing).toEqual({ stdio: [], http: [] });
		for (const transport of ["stdio", "http"]) {
			expect(result.refusals[transport]).toEqual(
				VARIABLE_TOOLS.map((t) => ({ tool: t, isError: true, error: NO_FILEKEY.includes(t) ? REFUSAL_NO_FILEKEY(t) : REFUSAL(t) })),
			);
			expect(result.unguardedRan[transport]).toBe(true);
		}
	});
});
