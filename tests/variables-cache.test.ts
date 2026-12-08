/**
 * VariablesCache: a Map whose per-file generation moves on every invalidation, so a
 * live read that started before a write or edit never stores its result.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
	VariablesCache,
	cacheGeneration,
	evictCacheEntry,
	fileKeyOfCacheKey,
	isVariablesCacheData,
	setCacheIfCurrent,
} from "../src/core/variables-cache";
import { desktopVariablesCacheData, restVariablesCacheData } from "../src/core/figma-api";

const entry = (data: any = { variables: [] }) => ({ data, timestamp: Date.now() });

describe("VariablesCache", () => {
	it("invalidateFile drops the plain and vars: entries, bumps once, and calls onInvalidate with the file key", () => {
		const onInvalidate = jest.fn();
		const cache = new VariablesCache(onInvalidate);
		cache.set("A", entry());
		cache.set("vars:A", entry());
		cache.set("B", entry());
		const before = cache.generation("A");

		cache.invalidateFile("A");

		expect(cache.has("A")).toBe(false);
		expect(cache.has("vars:A")).toBe(false);
		expect(cache.has("B")).toBe(true);
		expect(cache.generation("A")).toBeGreaterThan(before);
		expect(cache.generation("A")).toBe(before + 1);
		expect(onInvalidate).toHaveBeenCalledTimes(1);
		expect(onInvalidate).toHaveBeenCalledWith("A");
	});

	it("invalidateFile(vars:A) invalidates file A, as invalidateFile(A) does", () => {
		const onInvalidate = jest.fn();
		const cache = new VariablesCache(onInvalidate);
		cache.set("A", entry());
		cache.set("vars:A", entry());
		const before = cache.generation("A");

		cache.invalidateFile("vars:A");

		expect(cache.has("A")).toBe(false);
		expect(cache.has("vars:A")).toBe(false);
		expect(cache.generation("A")).toBe(before + 1);
		expect(onInvalidate).toHaveBeenCalledTimes(1);
		expect(onInvalidate).toHaveBeenCalledWith("A");
	});

	it("generation(vars:A) equals generation(A)", () => {
		const cache = new VariablesCache();
		expect(cache.generation("vars:A")).toBe(cache.generation("A"));
		cache.invalidateFile("A");
		expect(cache.generation("vars:A")).toBe(cache.generation("A"));
		expect(fileKeyOfCacheKey("vars:A")).toBe("A");
		expect(fileKeyOfCacheKey("A")).toBe("A");
	});

	it("delete(vars:A) moves A's generation and calls onInvalidate(A)", () => {
		const onInvalidate = jest.fn();
		const cache = new VariablesCache(onInvalidate);
		cache.set("vars:A", entry());
		const before = cache.generation("A");
		expect(cache.delete("vars:A")).toBe(true);
		expect(cache.generation("A")).not.toBe(before);
		expect(onInvalidate).toHaveBeenCalledWith("A");
	});

	it("delete of a missing key still moves its file's generation", () => {
		const onInvalidate = jest.fn();
		const cache = new VariablesCache(onInvalidate);
		const before = cache.generation("B");
		expect(cache.delete("B")).toBe(false);
		expect(cache.generation("B")).not.toBe(before);
		expect(onInvalidate).toHaveBeenCalledWith("B");
	});

	it("an invalidation of B leaves a read of A storable", () => {
		const cache = new VariablesCache();
		const startedAt = cacheGeneration(cache, "A");
		cache.invalidateFile("B");
		expect(setCacheIfCurrent(cache, "A", entry("a"), startedAt)).toBe(true);
		expect(cache.get("A")?.data).toBe("a");
	});

	it.each([
		["invalidateFile", (c: VariablesCache) => c.invalidateFile("A")],
		["delete(A)", (c: VariablesCache) => c.delete("A")],
		["delete(vars:A)", (c: VariablesCache) => c.delete("vars:A")],
	])("a vars: read is refused after %s", (_name, invalidate) => {
		const cache = new VariablesCache();
		const startedAt = cacheGeneration(cache, "vars:A");
		invalidate(cache);
		expect(setCacheIfCurrent(cache, "vars:A", entry(), startedAt)).toBe(false);
		expect(cache.has("vars:A")).toBe(false);
	});

	it("clear moves every file and calls onInvalidate with no key", () => {
		const onInvalidate = jest.fn();
		const cache = new VariablesCache(onInvalidate);
		const a = cache.generation("A");
		const b = cache.generation("B");
		cache.set("A", entry());
		cache.clear();
		expect(cache.size).toBe(0);
		expect(cache.generation("A")).not.toBe(a);
		expect(cache.generation("B")).not.toBe(b);
		expect(onInvalidate).toHaveBeenCalledTimes(1);
		expect(onInvalidate).toHaveBeenCalledWith();
	});

	it("setIfCurrent stores only when nothing was invalidated since startedAt", () => {
		const cache = new VariablesCache();
		const stale = cache.generation("A");
		cache.clear();
		expect(cache.setIfCurrent("A", entry("old"), stale)).toBe(false);
		expect(cache.has("A")).toBe(false);

		const fresh = cache.generation("A");
		expect(cache.setIfCurrent("A", entry("new"), fresh)).toBe(true);
		expect(cache.get("A")?.data).toBe("new");
	});

	it("makeRoom runs before an accepted store and not for a refused one", () => {
		const cache = new VariablesCache();
		const makeRoom = jest.fn(() => {
			expect(cache.has("A")).toBe(false);
		});
		const startedAt = cache.generation("A");
		expect(cache.setIfCurrent("A", entry(), startedAt, makeRoom)).toBe(true);
		expect(makeRoom).toHaveBeenCalledTimes(1);

		const stale = cache.generation("A");
		cache.invalidateFile("A");
		makeRoom.mockClear();
		expect(cache.setIfCurrent("A", entry(), stale, makeRoom)).toBe(false);
		expect(makeRoom).not.toHaveBeenCalled();
	});

	it("plain Map helpers", () => {
		const plain = new Map();
		const makeRoom = jest.fn();
		expect(cacheGeneration(plain, "A")).toBe(0);
		expect(setCacheIfCurrent(plain, "A", entry("x"), 0, makeRoom)).toBe(true);
		expect(makeRoom).toHaveBeenCalledTimes(1);
		expect(plain.get("A")?.data).toBe("x");
		expect(cacheGeneration(undefined, "A")).toBe(0);
		expect(setCacheIfCurrent(undefined, "A", entry(), 0)).toBe(false);
	});

	it("evicting to make room is not an invalidation", () => {
		const onInvalidate = jest.fn();
		const cache = new VariablesCache(onInvalidate);
		cache.set("old", entry());
		const startedAt = cache.generation("old");

		expect(evictCacheEntry(cache, "old")).toBe(true);
		expect(cache.has("old")).toBe(false);
		expect(cache.generation("old")).toBe(startedAt);
		expect(onInvalidate).not.toHaveBeenCalled();
		expect(cache.setIfCurrent("old", entry(), startedAt)).toBe(true);

		const plain = new Map([["old", entry()]]);
		expect(evictCacheEntry(plain, "old")).toBe(true);
		expect(plain.size).toBe(0);
	});
});

describe("variablesCache stores", () => {
	const SRC = join(__dirname, "..", "src");
	function sourceFiles(dir: string): string[] {
		return readdirSync(dir).flatMap((name) => {
			const path = join(dir, name);
			if (statSync(path).isDirectory()) return sourceFiles(path);
			return path.endsWith(".ts") ? [path] : [];
		});
	}

	it("no source file stores into variablesCache without the generation check", () => {
		const offenders = sourceFiles(SRC).flatMap((file) =>
			readFileSync(file, "utf-8")
				.split("\n")
				.map((line, i) => ({ line, at: `${file.slice(SRC.length + 1)}:${i + 1}` }))
				.filter(({ line }) => /variablesCache\??\.set\(/.test(line))
				.map(({ at, line }) => `${at}: ${line.trim()}`),
		);
		expect(offenders).toEqual([]);
	});
});

describe("VariablesCacheData (CacheData)", () => {
	it("desktopVariablesCacheData builds the desktop_connection shape", () => {
		const v = { id: "v1" };
		const c = { id: "c1" };
		expect(desktopVariablesCacheData("K", [v], [c], 5)).toEqual({
			fileKey: "K",
			source: "desktop_connection",
			timestamp: 5,
			variables: [v],
			variableCollections: [c],
		});
	});

	it("desktopVariablesCacheData defaults the timestamp to a number", () => {
		expect(typeof desktopVariablesCacheData("K", [], []).timestamp).toBe("number");
	});

	it("isVariablesCacheData is true for both helpers' output and false for a ResolvedVariables", () => {
		expect(isVariablesCacheData(desktopVariablesCacheData("K", [], []))).toBe(true);
		expect(isVariablesCacheData(restVariablesCacheData("K", { variables: {}, variableCollections: {} }))).toBe(true);
		expect(isVariablesCacheData({ collections: [], variables: [], summary: {} } as any)).toBe(false);
	});
});
