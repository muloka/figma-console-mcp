import { AsyncLocalStorage } from 'node:async_hooks';

/** The files one tool call sent bridge commands to. */
export interface ToolCallRecord {
	readonly files: ReadonlySet<string>;
}

interface MutableRecord {
	files: Set<string>;
	/** The file the call's commands go to when it names none (see callFileKey). */
	fileKey?: string;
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

/**
 * The file a call without a fileKey sends every command to. Every command of
 * one call goes to one file: a call that followed the active file command by
 * command would send its later commands to whichever file was clicked into, or
 * opened, in between (#112). Inside a call, it returns the key bound earlier in
 * that call; otherwise it calls `resolve` once, and binds and returns the key it
 * gives, if any. Outside a call it returns undefined without calling `resolve`.
 */
export function callFileKey(resolve: () => string | undefined): string | undefined {
	const record = storage.getStore();
	if (!record) return undefined;
	if (record.fileKey === undefined) record.fileKey = resolve() || undefined;
	return record.fileKey;
}
