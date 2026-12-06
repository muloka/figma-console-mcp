/**
 * A record of the Toko Relay version that last connected, kept in
 * ~/.figma-console-mcp/toko-relay-seen.json. The start screen reads it to tell
 * a first run from an update from a plugin that is already current.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { computePluginUpdateAvailable } from "./websocket-server.js";

export interface RelayRecord {
	pluginVersion: string;
	forkPluginRevision: number | null;
}

export type StartState = "first" | "update" | "current";

export function relayRecordPath(home?: string): string {
	return join(home ?? homedir(), ".figma-console-mcp", "toko-relay-seen.json");
}

function isRevision(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** The saved record, or null when it is missing, unreadable or malformed. */
export function readRelayRecord(home?: string): RelayRecord | null {
	try {
		const data: unknown = JSON.parse(readFileSync(relayRecordPath(home), "utf8"));
		if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
		const { pluginVersion, forkPluginRevision } = data as Record<string, unknown>;
		if (typeof pluginVersion !== "string" || pluginVersion === "") return null;
		if (forkPluginRevision !== null && !isRevision(forkPluginRevision)) return null;
		return { pluginVersion, forkPluginRevision };
	} catch {
		return null;
	}
}

/**
 * Saves the version a connection reported. Does nothing for a connection
 * without one, rewrites nothing that hasn't changed, and ignores any failure.
 * The write goes to a temp file and is renamed into place, so two servers
 * never leave a half-written record.
 */
export function rememberConnectedRelay(
	info: { pluginVersion?: string | null; forkPluginRevision?: number | null },
	home?: string,
): void {
	try {
		if (typeof info.pluginVersion !== "string" || info.pluginVersion === "") return;
		const record: RelayRecord = {
			pluginVersion: info.pluginVersion,
			forkPluginRevision: isRevision(info.forkPluginRevision) ? info.forkPluginRevision : null,
		};
		const existing = readRelayRecord(home);
		if (
			existing &&
			existing.pluginVersion === record.pluginVersion &&
			existing.forkPluginRevision === record.forkPluginRevision
		) {
			return;
		}
		const path = relayRecordPath(home);
		mkdirSync(dirname(path), { recursive: true });
		const tmp = `${path}.${process.pid}.tmp`;
		writeFileSync(tmp, JSON.stringify(record));
		renameSync(tmp, path);
	} catch {
		// Non-critical: the record only shapes the start screen.
	}
}

export function startState(record: RelayRecord | null, bundledVersion: string, bundledRevision: number): StartState {
	if (!record) return "first";
	return computePluginUpdateAvailable(record.pluginVersion, bundledVersion, record.forkPluginRevision, bundledRevision)
		? "update"
		: "current";
}
