import { EventEmitter } from "node:events";
import { attachCacheInvalidation } from "../src/core/cache-invalidation";
import { VariablesCache } from "../src/core/variables-cache";
import { DesignSystemManifestCache, createEmptyManifest } from "../src/core/design-system-manifest";

jest.mock("../src/core/logger", () => {
	const quiet = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
	return { createChildLogger: () => quiet, logger: quiet };
});

function setup() {
	const events = new EventEmitter();
	const varsHook = jest.fn();
	const manifestHook = jest.fn();
	const variablesCache = new VariablesCache(varsHook);
	const manifestCache = new DesignSystemManifestCache(manifestHook);
	for (const k of ["A", "B"]) {
		variablesCache.set(k, { data: k, timestamp: Date.now() });
		variablesCache.set(`vars:${k}`, { data: k, timestamp: Date.now() });
		manifestCache.setIfCurrent(k, createEmptyManifest(k), undefined, manifestCache.generation(k));
	}
	varsHook.mockClear();
	manifestHook.mockClear();
	attachCacheInvalidation(events, { variablesCache, manifestCache });
	const gens = (k: string) => [variablesCache.generation(k), manifestCache.generation(k)];
	const present = (k: string) => [variablesCache.has(k), variablesCache.has(`vars:${k}`), manifestCache.get(k) !== null];
	return { events, varsHook, manifestHook, gens, present };
}

describe("attachCacheInvalidation", () => {
	for (const [name, flags] of [
		["node changes", { hasNodeChanges: true }],
		["style changes", { hasStyleChanges: true }],
	] as const) {
		it(`documentChange with ${name} for A invalidates A in both caches, synchronously`, () => {
			const s = setup();
			const gA = s.gens("A");
			const gB = s.gens("B");
			s.events.emit("documentChange", { fileKey: "A", ...flags });
			expect(s.present("A")).toEqual([false, false, false]);
			expect(s.gens("A")[0]).toBeGreaterThan(gA[0]);
			expect(s.gens("A")[1]).toBeGreaterThan(gA[1]);
			expect(s.varsHook).toHaveBeenCalledWith("A");
			expect(s.manifestHook).toHaveBeenCalledWith("A");
			expect(s.present("B")).toEqual([true, true, true]);
			expect(s.gens("B")).toEqual(gB);
		});
	}

	it("documentChange for A with neither style nor node changes invalidates nothing", () => {
		const s = setup();
		const gA = s.gens("A");
		s.events.emit("documentChange", { fileKey: "A", hasStyleChanges: false, hasNodeChanges: false });
		expect(s.present("A")).toEqual([true, true, true]);
		expect(s.gens("A")).toEqual(gA);
		expect(s.varsHook).not.toHaveBeenCalled();
		expect(s.manifestHook).not.toHaveBeenCalled();
	});

	it("documentChange without a fileKey invalidates nothing", () => {
		const s = setup();
		s.events.emit("documentChange", { hasNodeChanges: true });
		expect(s.present("A")).toEqual([true, true, true]);
		expect(s.present("B")).toEqual([true, true, true]);
		expect(s.varsHook).not.toHaveBeenCalled();
		expect(s.manifestHook).not.toHaveBeenCalled();
	});

	it.each(["fileDisconnected", "fileConnected", "writeEnded"])("%s for A behaves like documentChange", (event) => {
		const s = setup();
		const gA = s.gens("A");
		const gB = s.gens("B");
		s.events.emit(event, { fileKey: "A", fileName: "x" });
		expect(s.present("A")).toEqual([false, false, false]);
		expect(s.gens("A")[0]).toBeGreaterThan(gA[0]);
		expect(s.gens("A")[1]).toBeGreaterThan(gA[1]);
		expect(s.varsHook).toHaveBeenCalledWith("A");
		expect(s.manifestHook).toHaveBeenCalledWith("A");
		expect(s.present("B")).toEqual([true, true, true]);
		expect(s.gens("B")).toEqual(gB);
	});
});
