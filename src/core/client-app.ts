/**
 * The name of the AI app behind one tool call, for the label Activity shows
 * when more than one app is connected (#56).
 *
 * It comes from outside, so whoever shows it treats it as text and cuts it to
 * fit: see the activity-apps section of figma-desktop-bridge/ui.html.
 */

import { CLIENT_INFO_META_KEY } from "@modelcontextprotocol/server";

/** It travels with every command, so a longer name is cut, between characters. */
const MAX_NAME_LENGTH = 200;

/** The first of `title` and `name` with something in it. MCP says the title is the one to show. */
function nameOf(info: unknown): string | undefined {
	if (info === null || typeof info !== "object") return undefined;
	const { title, name } = info as { title?: unknown; name?: unknown };
	for (const candidate of [title, name]) {
		const trimmed = typeof candidate === "string" ? candidate.trim() : "";
		if (trimmed) return Array.from(trimmed).slice(0, MAX_NAME_LENGTH).join("");
	}
	return undefined;
}

/**
 * The app that sent the request `ctx` belongs to, or undefined when it didn't
 * say. Never throws: tests and older hosts call handlers with no context.
 *
 * - A request that carries its own identity (2026-07-28) is believed as it
 *   stands. When it gives no name there is none, even if an earlier request on
 *   the connection gave one: that may have been another app's.
 * - Otherwise the name is the one `initialize` gave on this connection. An HTTP
 *   request from a 2025-era client gets a server of its own, which saw no
 *   `initialize`, so it has none.
 */
export function clientAppName(ctx: unknown, server: unknown): string | undefined {
	try {
		const envelope = (ctx as { mcpReq?: { envelope?: Record<string, unknown> } } | undefined)?.mcpReq?.envelope;
		if (envelope) return nameOf(envelope[CLIENT_INFO_META_KEY]);
		return nameOf((server as { server?: { getClientVersion?(): unknown } } | undefined)?.server?.getClientVersion?.());
	} catch {
		return undefined;
	}
}
