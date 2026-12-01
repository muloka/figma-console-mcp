/**
 * Server identity helpers.
 *
 * When a user has multiple Figma-related MCP servers configured at once
 * (e.g. figma-console-mcp alongside Figma's native codegen MCP), an LLM can
 * conflate errors from one server with the troubleshooting copy of another —
 * producing remediation advice that points at the wrong tool. Tagging our
 * responses with an explicit `[figma-console-mcp]` prefix and an `_mcp`
 * field makes attribution unambiguous.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export const MCP_NAME = "figma-console-mcp";

export const ERROR_PREFIX = `[${MCP_NAME}]`;

/**
 * Prefix a thrown-error message with our MCP identity so cross-tool errors
 * can't be mistakenly attributed to this server.
 */
export function identifiedError(message: string): Error {
	return new Error(`${ERROR_PREFIX} ${message}`);
}

/**
 * Tag a response payload with our MCP identity at the top level.
 * The `_mcp` field is read by LLMs alongside the rest of the response and
 * gives them a reliable signal for "which server produced this output".
 */
export function withIdentity<T extends Record<string, unknown>>(
	data: T,
): T & { _mcp: string } {
	return { _mcp: MCP_NAME, ...data };
}

/**
 * Tag every text/JSON content block in a tool response with our MCP identity.
 * Idempotent — already-tagged content (from adaptiveResponse or explicit
 * withIdentity calls) is left alone. Non-JSON text content is left alone.
 */
function tagToolResponse(result: unknown): unknown {
	if (
		!result ||
		typeof result !== "object" ||
		!("content" in result) ||
		!Array.isArray((result as { content: unknown[] }).content)
	) {
		return result;
	}

	const r = result as { content: Array<{ type: string; text?: string; [k: string]: unknown }>; [k: string]: unknown };

	const newContent = r.content.map((item) => {
		if (item.type !== "text" || typeof item.text !== "string") return item;

		try {
			const parsed = JSON.parse(item.text);
			if (
				parsed &&
				typeof parsed === "object" &&
				!Array.isArray(parsed) &&
				!("_mcp" in parsed)
			) {
				return { ...item, text: JSON.stringify({ _mcp: MCP_NAME, ...parsed }) };
			}
		} catch {
			// Not JSON — leave the text untouched (e.g. AI instruction blocks
			// emitted by adaptiveResponse, or plain-text error messages).
		}
		return item;
	});

	return { ...r, content: newContent };
}

/**
 * Monkey-patch an MCP server instance so every tool registered on it gets
 * identity tagging applied to its responses and an identity prefix on any
 * Error it throws, and its schemas drop `propertyNames: {type:"string"}`
 * (see quietStringRecordKeys) — without modifying the ~97 individual tool
 * handlers.
 *
 * Call this once, immediately after constructing the McpServer, BEFORE any
 * tool registration calls run. The wrap is idempotent at the response level
 * (tools that already tag themselves via withIdentity or adaptiveResponse
 * won't get double-tagged).
 *
 * Adds attribution coverage to every response path uniformly — see
 * project_lauren_cross_mcp_confusion for why this matters.
 */
export function wrapServerForIdentity(server: McpServer): void {
	// We have to bypass the McpServer.tool overload types because we're
	// composing over arbitrary call signatures. The runtime behavior is
	// the same regardless of which overload the caller invokes.
	type AnyTool = (...args: unknown[]) => unknown;
	const target = server as unknown as { tool: AnyTool };
	const originalTool = target.tool.bind(target);

	target.tool = function (...args: unknown[]): unknown {
		if (args.length === 0 || typeof args[args.length - 1] !== "function") {
			return originalTool(...args);
		}

		const seen = new WeakSet<object>();
		for (const arg of args.slice(1, -1)) quietStringRecordKeys(arg, seen);

		const handler = args[args.length - 1] as (...a: unknown[]) => unknown;

		const wrappedHandler = async (...handlerArgs: unknown[]): Promise<unknown> => {
			try {
				const result = await handler(...handlerArgs);
				return tagToolResponse(result);
			} catch (err) {
				if (err instanceof Error && !err.message.startsWith(ERROR_PREFIX)) {
					err.message = `${ERROR_PREFIX} ${err.message}`;
				}
				throw err;
			}
		};

		return originalTool(...args.slice(0, -1), wrappedHandler);
	};
}

interface ZodLike {
	_zod: { def: Record<string, unknown> };
}

function isZodSchema(value: unknown): value is ZodLike {
	return (
		value !== null &&
		typeof value === "object" &&
		typeof (value as { _zod?: { def?: unknown } })._zod?.def === "object"
	);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== "object") return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/** A bare z.string() key: converts to exactly `propertyNames: {type:"string"}`. */
function isBareStringKey(key: unknown): boolean {
	if (!isZodSchema(key)) return false;
	const def = key._zod.def;
	return (
		def.type === "string" &&
		def.format === undefined &&
		!(Array.isArray(def.checks) && def.checks.length > 0) &&
		!z.globalRegistry.has(key as unknown as z.ZodType)
	);
}

/**
 * zod 4 converts every z.record(z.string(), …) to JSON Schema with
 * `propertyNames: {type:"string"}`. It says nothing (JSON object keys are
 * always strings), and Gemini rejects the keyword with a 400, so tools/list
 * must not carry it.
 *
 * The SDK builds tools/list JSON Schema with zod's own converter, and zod
 * merges registry metadata into each schema's output — so registering
 * `propertyNames: undefined` for a string-keyed record drops the keyword.
 * Records whose keys actually constrain (patterns, enums, formats) keep their
 * propertyNames.
 *
 * Walks zod schemas and plain objects (raw shapes, registration configs);
 * anything else is ignored.
 *
 * Ported from upstream southleft/figma-console-mcp 2.3.3 src/core/identity.ts.
 */
export function quietStringRecordKeys(
	value: unknown,
	seen: WeakSet<object> = new WeakSet(),
): void {
	if (value === null || typeof value !== "object" || seen.has(value)) return;
	seen.add(value);
	if (Array.isArray(value)) {
		for (const item of value) quietStringRecordKeys(item, seen);
		return;
	}
	if (isZodSchema(value)) {
		const def = value._zod.def;
		if (def.type === "record" && isBareStringKey(def.keyType)) {
			const schema = value as unknown as z.ZodType;
			z.globalRegistry.add(schema, {
				...(z.globalRegistry.get(schema) ?? {}),
				propertyNames: undefined,
			});
		}
		for (const child of Object.values(def)) quietStringRecordKeys(child, seen);
		return;
	}
	if (isPlainObject(value)) {
		for (const child of Object.values(value)) quietStringRecordKeys(child, seen);
	}
}
