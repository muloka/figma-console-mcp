/**
 * The server's variables cache, with a generation that moves on every
 * invalidation.
 *
 * Read-only tools can run concurrently with writes, so a live read can still be
 * in flight when a write or a document edit invalidates the cache. Its result
 * then describes the file as it was before that change. A read takes the
 * generation before it starts (`cacheGeneration`) and stores through
 * `setCacheIfCurrent`, which refuses once the generation has moved: the caller
 * still returns what it read, but it never becomes the cached state.
 */

export interface VariablesCacheEntry {
	data: any;
	timestamp: number;
}

export class VariablesCache extends Map<string, VariablesCacheEntry> {
	#generation = 0;
	readonly #onInvalidate?: () => void;

	/** `onInvalidate` runs on every clear() and delete(). */
	constructor(onInvalidate?: () => void) {
		super();
		this.#onInvalidate = onInvalidate;
	}

	/** Moves on every clear() and delete(). */
	get generation(): number {
		return this.#generation;
	}

	override clear(): void {
		super.clear();
		this.#invalidated();
	}

	/**
	 * Invalidates even when `key` has no entry: a read of that file may be in
	 * flight, and it must not store what it read.
	 */
	override delete(key: string): boolean {
		const had = super.delete(key);
		this.#invalidated();
		return had;
	}

	/**
	 * Removes an entry to make room. Not an invalidation: the data isn't stale,
	 * so the generation stays and reads in flight can still store.
	 */
	evict(key: string): boolean {
		return super.delete(key);
	}

	/** Stores only if nothing was invalidated since `startedAt` was taken. */
	setIfCurrent(key: string, entry: VariablesCacheEntry, startedAt: number): boolean {
		if (this.#generation !== startedAt) return false;
		this.set(key, entry);
		return true;
	}

	#invalidated(): void {
		this.#generation++;
		this.#onInvalidate?.();
	}
}

/** The generation to take before a live read starts. A plain Map is always generation 0. */
export function cacheGeneration(cache: Map<string, VariablesCacheEntry> | undefined): number {
	return cache instanceof VariablesCache ? cache.generation : 0;
}

/**
 * Stores a live read unless the cache was invalidated since `startedAt`.
 * A plain Map has no generation and always stores. Returns whether it stored.
 */
export function setCacheIfCurrent(
	cache: Map<string, VariablesCacheEntry> | undefined,
	key: string,
	entry: VariablesCacheEntry,
	startedAt: number,
): boolean {
	if (!cache) return false;
	if (cache instanceof VariablesCache) return cache.setIfCurrent(key, entry, startedAt);
	cache.set(key, entry);
	return true;
}

/** Removes an entry to make room, without invalidating (see VariablesCache.evict). */
export function evictCacheEntry(cache: Map<string, VariablesCacheEntry>, key: string): boolean {
	return cache instanceof VariablesCache ? cache.evict(key) : cache.delete(key);
}
