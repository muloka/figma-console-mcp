/**
 * Rewrites three kinds of failure reply whose own words would send an agent the
 * wrong way (#79, #87, #126).
 *
 * - Figma's read-only error (`Can't set "name" in read-only mode`, `Can't call
 *   "createRectangle" in read-only mode`) is Figma's own report that the plugin
 *   is read-only in that file: it's open in Dev Mode. The editor guards refuse
 *   most write tools there before anything is sent, but figma_execute and the
 *   annotation tools run, and a failure's own advice was written for other
 *   causes. So the reply says what to do (DEV_MODE_EXPLANATION), keeps Figma's
 *   text in `figmaError`, and drops that advice (`hint`, `hints`,
 *   `suggestions`), whatever editor type the server recorded for the file.
 * - A command cancelled by a replaced, switched or closed connection
 *   (cancelled-command.ts) was sent, and its message says what to do. A hint to
 *   make sure the plugin is running is dropped: it was running. Other hints stay.
 * - A command refused because the running plugin is too old for it
 *   (plugin-minimums.ts) says how to re-import, and loses the same hint for the
 *   same reason.
 *
 * Only failures are read: an `isError` reply, or a text item that is a JSON
 * object with top-level `success: false`, which is how figma_execute's failed
 * scripts and the FigJam tools that pass a script's envelope through answer,
 * without `isError`. A success reply's data can hold the same words, such as a
 * node named after the error or a script's `result`, and comes back as it was.
 * Only the top-level `error` and `message` fields are read, not errors a reply
 * nests, and every other key keeps its place and value.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { isCancelledCommandMessage } from "./cancelled-command.js";
import { DEV_MODE_EXPLANATION } from "./editor-guards.js";
import { ERROR_PREFIX } from "./identity.js";
import { isPluginTooOldMessage } from "./plugin-minimums.js";

/** Figma's error for a plugin that creates a node or sets a property where it's read-only. */
export const READ_ONLY_ERROR = /Can[’']t (?:call|set) "[^"]*" in read-only mode/;

/** The top-level fields that carry a failure's cause, in the order they're read. */
const CAUSE_FIELDS = ["error", "message"];

/** Advice for some other cause, dropped from an explained reply. */
const ADVICE_FIELDS = ["hint", "hints", "suggestions"];

/** A hint that says to make sure the plugin is running. */
const RUNNING_HINT = /\b(?:is|be) running\b/;

const EXPLAINED = Symbol.for("figma-console-mcp.replyExplanations");

type Handler = (...args: unknown[]) => unknown;

/** Figma's read-only error, explained in plain text. */
function explainedText(figmaError: string): string {
	return `${DEV_MODE_EXPLANATION} Figma's error: ${figmaError}`;
}

/** A failure's JSON body, explained; undefined when it needs no change. */
function explainBody(body: Record<string, unknown>): Record<string, unknown> | undefined {
	const causes = CAUSE_FIELDS.filter((field) => typeof body[field] === "string");
	const readOnly = causes.filter((field) => READ_ONLY_ERROR.test(body[field] as string));
	if (readOnly.length > 0) {
		const out: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(body)) {
			if (ADVICE_FIELDS.includes(key)) continue;
			if (!readOnly.includes(key)) {
				out[key] = value;
				continue;
			}
			out[key] = DEV_MODE_EXPLANATION;
			// `error`'s text when both carry it.
			if (key === readOnly[0]) out.figmaError = value;
		}
		return out;
	}
	const wasRunning = causes.some((field) => {
		const text = body[field] as string;
		return isCancelledCommandMessage(text) || isPluginTooOldMessage(text);
	});
	if (wasRunning && typeof body.hint === "string" && RUNNING_HINT.test(body.hint)) {
		const out = { ...body };
		delete out.hint;
		return out;
	}
	return undefined;
}

/** One content item, explained when it is a failure's; the same item when it needs no change. */
function explainItem(item: unknown, isError: boolean): unknown {
	if (item === null || typeof item !== "object") return item;
	const { type, text } = item as { type?: unknown; text?: unknown };
	if (type !== "text" || typeof text !== "string") return item;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		// Plain text is read only in an isError reply: there's no success: false to find.
		return isError && READ_ONLY_ERROR.test(text) ? { ...item, text: explainedText(text) } : item;
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return item;
	const body = parsed as Record<string, unknown>;
	if (!isError && body.success !== false) return item;
	const explained = explainBody(body);
	return explained ? { ...item, text: JSON.stringify(explained) } : item;
}

/** A tool's result, explained; the same result when it needs no change. */
function explainResult(result: unknown): unknown {
	if (result === null || typeof result !== "object") return result;
	const r = result as { content?: unknown; isError?: unknown };
	if (!Array.isArray(r.content)) return result;
	const isError = r.isError === true;
	let changed = false;
	const content = r.content.map((item) => {
		const next = explainItem(item, isError);
		if (next !== item) changed = true;
		return next;
	});
	return changed ? { ...r, content } : result;
}

/**
 * Wraps every registered tool, once, so its failure replies are explained as
 * the header says, and a thrown Error carrying Figma's read-only error is
 * rethrown with the explanation and one `[figma-console-mcp]` prefix.
 * Install it inside the editor guards, so a refusal passes through nothing.
 */
export function attachReplyExplanations(server: McpServer): void {
	const registered = (
		server as unknown as {
			_registeredTools: Record<string, { handler: Handler; update(u: { callback: Handler }): void }>;
		}
	)._registeredTools;
	for (const tool of Object.values(registered ?? {})) {
		if ((tool.handler as unknown as Record<symbol, unknown>)[EXPLAINED] === true) continue;
		const prev = tool.handler;
		const wrapped = async (...args: unknown[]): Promise<unknown> => {
			let result: unknown;
			try {
				result = await prev(...args);
			} catch (err) {
				// Explained once: a rejection shared by concurrent calls reaches this wrapper once per call.
				if (
					err instanceof Error &&
					READ_ONLY_ERROR.test(err.message) &&
					!err.message.includes(DEV_MODE_EXPLANATION)
				) {
					const figmaError = err.message.startsWith(`${ERROR_PREFIX} `)
						? err.message.slice(ERROR_PREFIX.length + 1)
						: err.message;
					err.message = `${ERROR_PREFIX} ${explainedText(figmaError)}`;
				}
				throw err;
			}
			return explainResult(result);
		};
		// Keep the inner wrappers' markers (write invalidation, identity), as the guard does.
		for (const sym of Object.getOwnPropertySymbols(prev)) {
			(wrapped as unknown as Record<symbol, unknown>)[sym] = (prev as unknown as Record<symbol, unknown>)[sym];
		}
		(wrapped as unknown as Record<symbol, unknown>)[EXPLAINED] = true;
		tool.update({ callback: wrapped });
	}
}
