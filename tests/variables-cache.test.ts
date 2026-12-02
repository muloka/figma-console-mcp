/**
 * VariablesCache: a Map whose generation moves on every invalidation, so a
 * live read that started before a write or edit never stores its result.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
	VariablesCache,
	cacheGeneration,
	evictCacheEntry,
	setCacheIfCurrent,
} from "../src/core/variables-cache";

const entry = (data: any = { variables: [] }) => ({ data, timestamp: Date.now() });

describe("VariablesCache", () => {
	it("clear and delete bump the generation and call onInvalidate", () => {
		const onInvalidate = jest.fn();
		const cache = new VariablesCache(onInvalidate);
		expect(cache.generation).toBe(0);

		cache.set("A", entry());
		cache.clear();
		expect(cache.generation).toBe(1);
		expect(cache.size).toBe(0);

		cache.set("A", entry());
		expect(cache.delete("A")).toBe(true);
		expect(cache.generation).toBe(2);

		// A key with no entry still invalidates: a read of that file may be in flight.
		expect(cache.delete("B")).toBe(false);
		expect(cache.generation).toBe(3);

		expect(onInvalidate).toHaveBeenCalledTimes(3);
	});

	it("setIfCurrent stores only when nothing was invalidated since startedAt", () => {
		const cache = new VariablesCache();
		const stale = cache.generation;
		cache.clear();
		expect(cache.setIfCurrent("A", entry("old"), stale)).toBe(false);
		expect(cache.has("A")).toBe(false);

		const fresh = cache.generation;
		expect(cache.setIfCurrent("A", entry("new"), fresh)).toBe(true);
		expect(cache.get("A")?.data).toBe("new");
	});

	it("helpers accept a plain Map", () => {
		const plain = new Map();
		expect(cacheGeneration(plain)).toBe(0);
		expect(setCacheIfCurrent(plain, "A", entry("x"), 0)).toBe(true);
		expect(plain.get("A")?.data).toBe("x");
		expect(cacheGeneration(undefined)).toBe(0);
		expect(setCacheIfCurrent(undefined, "A", entry(), 0)).toBe(false);
	});

	it("the helpers read and honour a VariablesCache's generation", () => {
		const cache = new VariablesCache();
		const startedAt = cacheGeneration(cache);
		cache.delete("A");
		expect(cacheGeneration(cache)).toBe(1);
		expect(setCacheIfCurrent(cache, "A", entry(), startedAt)).toBe(false);
		expect(cache.has("A")).toBe(false);
	});

	it("evicting to make room is not an invalidation", () => {
		const onInvalidate = jest.fn();
		const cache = new VariablesCache(onInvalidate);
		cache.set("old", entry());
		const startedAt = cache.generation;

		expect(evictCacheEntry(cache, "old")).toBe(true);
		expect(cache.has("old")).toBe(false);
		expect(cache.generation).toBe(startedAt);
		expect(onInvalidate).not.toHaveBeenCalled();
		expect(cache.setIfCurrent("new", entry(), startedAt)).toBe(true);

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
