import { AsyncLocalStorage } from 'node:async_hooks';

/** The files one tool call sent bridge commands to. */
export interface ToolCallRecord {
	readonly files: ReadonlySet<string>;
}

interface MutableRecord {
	files: Set<string>;
}

const storage = new AsyncLocalStorage<MutableRecord>();

/** A new, empty record. The caller holds it before anything runs, so a synchronous throw can't lose it. */
export function newToolCallRecord(): ToolCallRecord {
	const record: MutableRecord = { files: new Set<string>() };
	return record;
}

/** Runs fn with `record` as the current call's record; returns (or throws) exactly what fn does. */
export function runInToolCall<T>(record: ToolCallRecord, fn: () => T): T {
	return storage.run(record as MutableRecord, fn);
}

/** Adds fileKey to the current call's record; does nothing outside a call. */
export function recordCommandTarget(fileKey: string): void {
	storage.getStore()?.files.add(fileKey);
}

/** The current call's files, or undefined outside a call. */
export function currentCallFiles(): ReadonlySet<string> | undefined {
	return storage.getStore()?.files;
}
