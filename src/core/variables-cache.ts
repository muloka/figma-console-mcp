/**
 * The server's variables cache, with a generation per file that moves on every
 * invalidation of that file.
 *
 * Read-only tools can run concurrently with writes, so a live read can still be
 * in flight when a write or a document edit invalidates the cache. Its result
 * then describes the file as it was before that change. A read takes its file's
 * generation before it starts (`cacheGeneration`) and stores through
 * `setCacheIfCurrent`, which refuses once that file's generation has moved: the
 * caller still returns what it read, but it never becomes the cached state.
 * Generations are per file, so an edit in one file doesn't refuse a read of
 * another. A `vars:<fileKey>` key counts as part of `<fileKey>`.
 */
import { FileGenerations } from "./file-generations.js";
import type { ResolvedVariables } from "./variable-resolver.js";

/**
 * What every plain `<fileKey>` entry holds: the Desktop Bridge shape, with
 * variables and collections as arrays. Build one with `desktopVariablesCacheData`
 * or `restVariablesCacheData` (src/core/figma-api.ts).
 */
export interface VariablesCacheData {
	fileKey: string;
	source: "rest_api" | "desktop_connection";
	timestamp: number;
	variables: any[];
	variableCollections: any[];
}

/** A `<fileKey>` key holds a `VariablesCacheData`; a `vars:<fileKey>` key holds a `ResolvedVariables`. */
export interface VariablesCacheEntry {
	data: VariablesCacheData | ResolvedVariables;
	timestamp: number;
}

/** Whether `d` is a `VariablesCacheData` rather than a `ResolvedVariables`: only it carries `fileKey`. */
export function isVariablesCacheData(d: VariablesCacheEntry["data"]): d is VariablesCacheData {
	return "fileKey" in d;
}

const VARS_PREFIX = "vars:";

/** The file a cache key belongs to: "vars:A" and "A" are both file "A". The only place the prefix is stripped. */
export function fileKeyOfCacheKey(key: string): string {
	return key.startsWith(VARS_PREFIX) ? key.slice(VARS_PREFIX.length) : key;
}

export class VariablesCache extends Map<string, VariablesCacheEntry> {
	readonly #generations = new FileGenerations();
	readonly #onInvalidate?: (fileKey?: string) => void;

	/**
	 * `onInvalidate` runs on every invalidation: with the file key for
	 * invalidateFile() and delete(), with none for clear().
	 */
	constructor(onInvalidate?: (fileKey?: string) => void) {
		super();
		this.#onInvalidate = onInvalidate;
	}

	/** The generation of `key`'s file; moves on every invalidation of that file. */
	generation(key: string): number {
		return this.#generations.get(fileKeyOfCacheKey(key));
	}

	/**
	 * Drops a file's entries (plain and `vars:`) and invalidates it once.
	 * Takes a file key or either cache key: "vars:A" invalidates file "A".
	 */
	invalidateFile(key: string): void {
		const fileKey = fileKeyOfCacheKey(key);
		super.delete(fileKey);
		super.delete(VARS_PREFIX + fileKey);
		this.#invalidated(fileKey);
	}

	override clear(): void {
		super.clear();
		this.#generations.bumpAll();
		this.#onInvalidate?.();
	}

	/**
	 * Invalidates the key's file even when `key` has no entry: a read of that
	 * file may be in flight, and it must not store what it read.
	 */
	override delete(key: string): boolean {
		const had = super.delete(key);
		this.#invalidated(fileKeyOfCacheKey(key));
		return had;
	}

	/**
	 * Removes an entry to make room. Not an invalidation: the data isn't stale,
	 * so the generation stays and reads in flight can still store.
	 */
	evict(key: string): boolean {
		return super.delete(key);
	}

	/**
	 * Stores only if nothing was invalidated in the key's file since `startedAt`
	 * was taken. `makeRoom` runs just before an accepted store and never for a
	 * refused one, so a refused store evicts nothing.
	 */
	setIfCurrent(key: string, entry: VariablesCacheEntry, startedAt: number, makeRoom?: () => void): boolean {
		if (this.generation(key) !== startedAt) return false;
		makeRoom?.();
		this.set(key, entry);
		return true;
	}

	#invalidated(fileKey: string): void {
		this.#generations.bump(fileKey);
		this.#onInvalidate?.(fileKey);
	}
}

/** The generation to take before a live read starts, for the key it will store under. A plain Map is always generation 0. */
export function cacheGeneration(cache: Map<string, VariablesCacheEntry> | undefined, key: string): number {
	return cache instanceof VariablesCache ? cache.generation(key) : 0;
}

/**
 * Stores a live read unless its file was invalidated since `startedAt`.
 * A plain Map has no generation and always stores (after `makeRoom`).
 * Returns whether it stored.
 */
export function setCacheIfCurrent(
	cache: Map<string, VariablesCacheEntry> | undefined,
	key: string,
	entry: VariablesCacheEntry,
	startedAt: number,
	makeRoom?: () => void,
): boolean {
	if (!cache) return false;
	if (cache instanceof VariablesCache) return cache.setIfCurrent(key, entry, startedAt, makeRoom);
	makeRoom?.();
	cache.set(key, entry);
	return true;
}

/** Removes an entry to make room, without invalidating (see VariablesCache.evict). */
export function evictCacheEntry(cache: Map<string, VariablesCacheEntry>, key: string): boolean {
	return cache instanceof VariablesCache ? cache.evict(key) : cache.delete(key);
}
