/**
 * A counter per file that moves on every invalidation of that file.
 *
 * A read takes `get(fileKey)` before it starts and stores only if it is still
 * the same afterwards. One sequence serves every file, so a value is never
 * reused: `bump` stamps the file with the next number, and `bumpAll` raises a
 * floor that every file, including ones never bumped, is at least at.
 */
export class FileGenerations {
	#seq = 0;
	#allFiles = 0;
	readonly #perFile = new Map<string, number>();

	/** The file's generation: the later of the last bumpAll and its own last bump. */
	get(fileKey: string): number {
		return Math.max(this.#allFiles, this.#perFile.get(fileKey) ?? 0);
	}

	/** Moves one file's generation past every value it has had. */
	bump(fileKey: string): void {
		this.#perFile.set(fileKey, ++this.#seq);
	}

	/** Moves every file's generation past every value it has had. */
	bumpAll(): void {
		this.#allFiles = ++this.#seq;
		this.#perFile.clear();
	}
}
