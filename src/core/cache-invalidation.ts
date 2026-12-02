/**
 * Wires the bridge's file events to the server's caches. Lives outside
 * local.ts so tests can drive it with a plain EventEmitter.
 */
import type { VariablesCache } from "./variables-cache.js";
import type { DesignSystemManifestCache } from "./design-system-manifest.js";
import { createChildLogger } from "./logger.js";

const logger = createChildLogger({ component: "cache-invalidation" });

export interface CacheInvalidationEvents {
	on(event: "documentChange" | "fileDisconnected", listener: (data: any) => void): unknown;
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

	// Plugin disconnect leaves cached data stale — when the plugin reconnects
	// after a sleep/wake or network blip, the file may have edits we missed
	// (no DOCUMENT_CHANGE event was delivered while we were disconnected).
	events.on("fileDisconnected", (data: { fileKey?: string }) => {
		if (data.fileKey) invalidate(data.fileKey);
	});

	// Figma's documentchange API doesn't expose a specific variable change type —
	// variable operations manifest as node PROPERTY_CHANGE events, so we invalidate
	// on any style or node change to be safe.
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
