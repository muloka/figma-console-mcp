/**
 * Cache invalidation for the server's caches, outside local.ts so tests can
 * drive it without a server: wires the bridge's file events (document
 * changes, ended writes, connects and disconnects) to the caches, and wraps write tools
 * (`attachWriteInvalidation`) so each clears its own files' caches once the
 * call settles.
 */
import type { VariablesCache } from "./variables-cache.js";
import type { DesignSystemManifestCache } from "./design-system-manifest.js";
import { createChildLogger } from "./logger.js";
import { newToolCallRecord, runInToolCall } from "./call-context.js";
import { clientAppName } from "./client-app.js";
import { TOOL_KINDS, type ToolKind } from "./tool-annotations.js";

const logger = createChildLogger({ component: "cache-invalidation" });

export interface CacheInvalidationEvents {
	on(event: "documentChange" | "fileConnected" | "fileDisconnected" | "writeEnded", listener: (data: any) => void): unknown;
}

export function attachCacheInvalidation(
	events: CacheInvalidationEvents,
	caches: { variablesCache: VariablesCache; manifestCache: DesignSystemManifestCache },
): void {
	// Both caches are invalidated in the same tick as the event: a read that
	// started before it must not be able to store what it read afterwards.
	const invalidate = (fileKey: string): void => {
		// invalidateFile covers the plain and design-system-tools `vars:` keys;
		// the manifest goes too, so searches see new components.
		caches.variablesCache.invalidateFile(fileKey);
		caches.manifestCache.invalidate(fileKey);
	};

	// While a plugin is disconnected nothing it sends arrives, so the file may
	// have edits we missed. fileDisconnected fires 5 s after a drop, so a plugin
	// that comes back sooner never causes one; the connect is what counts then.
	//
	// writeEnded is the plugin saying that a command that can write has ended:
	// this server's or another's, perhaps after its time limit (#132). A plugin
	// before revision 5 never says it.
	for (const event of ["fileConnected", "fileDisconnected", "writeEnded"] as const) {
		events.on(event, (data: { fileKey?: string }) => {
			if (data.fileKey) invalidate(data.fileKey);
		});
	}

	// Edits made through the Plugin API (creating collections and variables, setting
	// values, renaming, describing) fired no documentchange event within 90 s when
	// measured, so attachWriteInvalidation and onVariableWrite clear the cache after
	// the server's own writes. Hand edits in the Variables panel fire none either, so
	// only the cache TTL or refreshCache: true picks those up. This listener still
	// invalidates on any style or node change, which covers node edits.
	events.on("documentChange", (data: any) => {
		if (!(data.hasStyleChanges || data.hasNodeChanges)) return;
		if (data.fileKey) {
			// Per-file only: other files' caches are untouched.
			invalidate(data.fileKey);
			logger.debug(
				{ fileKey: data.fileKey, changeCount: data.changeCount, hasStyleChanges: data.hasStyleChanges, hasNodeChanges: data.hasNodeChanges },
				"Variable cache invalidated due to document changes"
			);
		} else {
			// Unidentified file (event arrived before FILE_INFO handshake completed).
			// We don't know which cache entry to invalidate; do nothing rather than
			// blanket-clear other files' caches. FILE_INFO will arrive shortly and
			// any subsequent document changes will route correctly.
			logger.debug(
				{ changeCount: data.changeCount },
				"Document change received before file identification — cache untouched"
			);
		}
	});
}

const WRAPPED = Symbol.for("figma-console-mcp.writeInvalidation");

/** True for a handler attachWriteInvalidation installed. */
export function isWriteInvalidationWrapped(handler: unknown): boolean {
	return typeof handler === "function" && (handler as unknown as Record<symbol, unknown>)[WRAPPED] === true;
}

/**
 * Wraps every registered tool so that, once its call settles (returns,
 * returns isError, or throws), the caches of each file the call sent bridge
 * commands to are cleared. Read, session and file tools never clear; a tool
 * with no kind does, since it might write.
 *
 * The call's record is made here, so this is also where the app's name goes
 * into it (#56).
 */
export function attachWriteInvalidation(
	server: object,
	caches: { variablesCache: VariablesCache; manifestCache: DesignSystemManifestCache },
	kindOf: (toolName: string) => ToolKind | undefined = (n) => TOOL_KINDS[n],
): void {
	const registered = (
		server as unknown as {
			_registeredTools: Record<
				string,
				{ handler: (...args: unknown[]) => unknown; update(u: { callback: (...args: unknown[]) => unknown }): void }
			>;
		}
	)._registeredTools;
	for (const [name, tool] of Object.entries(registered ?? {})) {
		if (isWriteInvalidationWrapped(tool.handler)) continue;
		const kind = kindOf(name);
		const clears = kind !== "read" && kind !== "session" && kind !== "file";
		const prev = tool.handler;
		const wrapped = async (...args: unknown[]): Promise<unknown> => {
			// Created before the try, so a synchronous throw can't lose it. The SDK
			// passes the request's context last, with an input and without.
			const record = newToolCallRecord(clientAppName(args[args.length - 1], server));
			try {
				return await runInToolCall(record, () => prev(...args));
			} finally {
				if (clears) {
					for (const fileKey of [...record.files]) {
						// Separate tries: a failing clear must not leave the other cache warm.
						try {
							caches.variablesCache.invalidateFile(fileKey);
						} catch (err) {
							logger.warn({ err, tool: name, fileKey }, "Clearing the variables cache after a write failed");
						}
						try {
							caches.manifestCache.invalidate(fileKey);
						} catch (err) {
							logger.warn({ err, tool: name, fileKey }, "Clearing the manifest cache after a write failed");
						}
					}
				}
			}
		};
		(wrapped as unknown as Record<symbol, unknown>)[WRAPPED] = true;
		tool.update({ callback: wrapped });
	}
}
