import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { attachWriteInvalidation, isWriteInvalidationWrapped } from "../src/core/cache-invalidation";
import { recordCommandTarget } from "../src/core/call-context";
import { VariablesCache, cacheGeneration, setCacheIfCurrent } from "../src/core/variables-cache";
import { DesignSystemManifestCache, createEmptyManifest } from "../src/core/design-system-manifest";
import { logger } from "../src/core/logger";

jest.mock("../src/core/logger", () => {
	const quiet = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
	return { createChildLogger: () => quiet, logger: quiet };
});

type Handler = (...args: unknown[]) => unknown;

const TOOLS = [
	"figma_delete_node",
	"figma_create_child",
	"figma_rename_node",
	"figma_get_status",
	"figma_navigate",
	"figma_export_tokens",
	"not_classified",
] as const;

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => (resolve = r));
	return { promise, resolve };
}

function setup(handlers: Partial<Record<(typeof TOOLS)[number], Handler>> = {}) {
	const server = new McpServer({ name: "t", version: "0" });
	for (const name of TOOLS) {
		const h = handlers[name] ?? (async () => ({ content: [] }));
		// The input schema is on one tool only, to cover both call shapes.
		if (name === "figma_rename_node") {
			server.registerTool(name, { description: "d", inputSchema: z.object({ id: z.string() }) }, h as never);
		} else {
			server.registerTool(name, { description: "d" }, h as never);
		}
	}
	const variablesCache = new VariablesCache();
	const manifestCache = new DesignSystemManifestCache();
	for (const k of ["A", "B"]) {
		variablesCache.set(k, { data: k, timestamp: Date.now() });
		variablesCache.set(`vars:${k}`, { data: k, timestamp: Date.now() });
		manifestCache.setIfCurrent(k, createEmptyManifest(k), undefined, manifestCache.generation(k));
	}
	attachWriteInvalidation(server, { variablesCache, manifestCache });
	const call = (name: string, ...args: unknown[]) =>
		((server as any)._registeredTools[name].handler as Handler)(...args);
	const gens = (k: string) => [variablesCache.generation(k), manifestCache.generation(k)];
	const present = (k: string) => [variablesCache.has(k), variablesCache.has(`vars:${k}`), manifestCache.get(k) !== null];
	return { server, call, variablesCache, manifestCache, gens, present };
}

describe("attachWriteInvalidation", () => {
	it("a write that sent to A clears A in both caches and leaves B", async () => {
		const s = setup({ figma_delete_node: async () => { recordCommandTarget("A"); return { content: [] }; } });
		const gA = s.gens("A");
		const gB = s.gens("B");
		await s.call("figma_delete_node", {}, {});
		expect(s.present("A")).toEqual([false, false, false]);
		expect(s.gens("A")[0]).toBeGreaterThan(gA[0]);
		expect(s.gens("A")[1]).toBeGreaterThan(gA[1]);
		expect(s.present("B")).toEqual([true, true, true]);
		expect(s.gens("B")).toEqual(gB);
	});

	it("clears when the handler returns isError, and returns that result unchanged", async () => {
		const result = { isError: true, content: [] };
		const s = setup({ figma_delete_node: async () => { recordCommandTarget("A"); return result; } });
		await expect(s.call("figma_delete_node", {}, {})).resolves.toBe(result);
		expect(s.present("A")).toEqual([false, false, false]);
	});

	it("clears when the handler throws, and rethrows the same error", async () => {
		const err = new Error("nope");
		const s = setup({ figma_delete_node: async () => { recordCommandTarget("A"); throw err; } });
		await expect(s.call("figma_delete_node", {}, {})).rejects.toBe(err);
		expect(s.present("A")).toEqual([false, false, false]);
	});

	it("clears when the handler throws synchronously", async () => {
		const err = new Error("sync");
		const s = setup({ figma_delete_node: () => { recordCommandTarget("A"); throw err; } });
		await expect(s.call("figma_delete_node", {}, {})).rejects.toBe(err);
		expect(s.present("A")).toEqual([false, false, false]);
	});

	it("a call that sent to A and B clears both", async () => {
		const s = setup({ figma_delete_node: async () => { recordCommandTarget("A"); recordCommandTarget("B"); return {}; } });
		await s.call("figma_delete_node", {}, {});
		expect(s.present("A")).toEqual([false, false, false]);
		expect(s.present("B")).toEqual([false, false, false]);
	});

	it("parallel writes to A and B each clear only their own file", async () => {
		const dA = deferred();
		const dB = deferred();
		const s = setup({
			figma_delete_node: async () => { recordCommandTarget("A"); await dA.promise; return {}; },
			figma_create_child: async () => { recordCommandTarget("B"); await dB.promise; return {}; },
		});
		const pA = s.call("figma_delete_node", {}, {}) as Promise<unknown>;
		const pB = s.call("figma_create_child", {}, {}) as Promise<unknown>;
		dA.resolve();
		await pA;
		expect(s.present("A")).toEqual([false, false, false]);
		expect(s.present("B")).toEqual([true, true, true]);
		dB.resolve();
		await pB;
		expect(s.present("B")).toEqual([false, false, false]);
	});

	it("a store that started before the write settled is refused", async () => {
		const d = deferred();
		let during: (() => void) | undefined;
		const s = setup({
			figma_delete_node: async () => {
				recordCommandTarget("A");
				during?.();
				await d.promise;
				return {};
			},
		});
		const startedVars = cacheGeneration(s.variablesCache, "A");
		const startedManifest = s.manifestCache.generation("A");
		during = () => {
			// A store made during the call, before it settles.
			s.variablesCache.set("vars:A", { data: "during", timestamp: Date.now() });
		};
		const p = s.call("figma_delete_node", {}, {}) as Promise<unknown>;
		d.resolve();
		await p;
		expect(s.variablesCache.has("vars:A")).toBe(false);
		expect(
			s.manifestCache.setIfCurrent("A", createEmptyManifest("A"), undefined, startedManifest),
		).toBe(false);
		expect(
			setCacheIfCurrent(s.variablesCache, "A", { data: "late", timestamp: Date.now() }, startedVars),
		).toBe(false);
	});

	it("read, session and file tools clear nothing even when they sent to A", async () => {
		const send = async () => { recordCommandTarget("A"); return {}; };
		const s = setup({ figma_get_status: send, figma_navigate: send, figma_export_tokens: send });
		const gA = s.gens("A");
		for (const name of ["figma_get_status", "figma_navigate", "figma_export_tokens"]) {
			await s.call(name, {}, {});
		}
		expect(s.present("A")).toEqual([true, true, true]);
		expect(s.gens("A")).toEqual(gA);
	});

	it("an unclassified tool that sent to A clears A", async () => {
		const s = setup({ not_classified: async () => { recordCommandTarget("A"); return {}; } });
		await s.call("not_classified", {});
		expect(s.present("A")).toEqual([false, false, false]);
		expect(s.present("B")).toEqual([true, true, true]);
	});

	it("a write that sent nothing clears nothing", async () => {
		const s = setup();
		const gA = s.gens("A");
		await s.call("figma_delete_node", {}, {});
		expect(s.present("A")).toEqual([true, true, true]);
		expect(s.gens("A")).toEqual(gA);
	});

	it("an error while clearing doesn't change the result, and the other cache is still cleared", async () => {
		const result = { content: [] };
		for (const failing of ["variables", "manifest"] as const) {
			(logger.warn as jest.Mock).mockClear();
			const s = setup({ figma_delete_node: async () => { recordCommandTarget("A"); return result; } });
			const gA = s.gens("A");
			const spy =
				failing === "variables"
					? jest.spyOn(s.variablesCache, "invalidateFile")
					: jest.spyOn(s.manifestCache, "invalidate");
			spy.mockImplementation(() => { throw new Error("boom"); });
			await expect(s.call("figma_delete_node", {}, {})).resolves.toBe(result);
			spy.mockRestore();
			if (failing === "variables") {
				expect(s.manifestCache.get("A")).toBeNull();
				expect(s.manifestCache.generation("A")).not.toBe(gA[1]);
			} else {
				expect(s.variablesCache.has("A")).toBe(false);
				expect(s.variablesCache.has("vars:A")).toBe(false);
				expect(s.variablesCache.generation("A")).not.toBe(gA[0]);
			}
			expect(logger.warn).toHaveBeenCalledWith(
				expect.objectContaining({ fileKey: "A", tool: "figma_delete_node" }),
				expect.any(String),
			);
			expect(s.present("B")).toEqual([true, true, true]);
		}
	});

	it("arguments reach the handler unchanged", async () => {
		const withSchema = jest.fn(async () => ({}));
		const without = jest.fn(async () => ({}));
		const s = setup({ figma_rename_node: withSchema as Handler, figma_delete_node: without as Handler });
		const args = { id: "1" };
		const ctx = { c: 1 };
		await s.call("figma_rename_node", args, ctx);
		expect(withSchema).toHaveBeenCalledTimes(1);
		expect(withSchema.mock.calls[0]).toHaveLength(2);
		expect((withSchema.mock.calls[0] as unknown[])[0]).toBe(args);
		expect((withSchema.mock.calls[0] as unknown[])[1]).toBe(ctx);
		await s.call("figma_delete_node", ctx);
		expect(without.mock.calls[0]).toHaveLength(1);
		expect((without.mock.calls[0] as unknown[])[0]).toBe(ctx);
	});

	it("every registered tool is wrapped, and applying twice doesn't wrap again", () => {
		const s = setup();
		const before = TOOLS.map((n) => (s.server as any)._registeredTools[n].handler);
		for (const h of before) expect(isWriteInvalidationWrapped(h)).toBe(true);
		attachWriteInvalidation(s.server, { variablesCache: s.variablesCache, manifestCache: s.manifestCache });
		TOOLS.forEach((n, i) => expect((s.server as any)._registeredTools[n].handler).toBe(before[i]));
	});
});
