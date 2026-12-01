/**
 * In MCP stdio mode stdout carries JSON-RPC, so the logger must never write
 * there. Before Cloud Mode was removed, a CacheStorage global (as Cloudflare
 * Workers, Deno and browsers expose) switched the logger to a console-style
 * setup that, under Node, writes to stdout (fd 1).
 */
import pino from "pino";

describe("createLogger in MCP stdio mode", () => {
	const isTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");

	beforeEach(() => {
		// stdout piped to an MCP client, not a terminal.
		Object.defineProperty(process.stdout, "isTTY", { value: undefined, configurable: true });
	});

	afterEach(() => {
		delete (globalThis as Record<string, unknown>).caches;
		if (isTTY) Object.defineProperty(process.stdout, "isTTY", isTTY);
		else delete (process.stdout as unknown as Record<string, unknown>).isTTY;
	});

	function streamFd(): unknown {
		let fd: unknown;
		jest.isolateModules(() => {
			// pino's symbols are per module instance, so read them from the same
			// isolated registry the logger module loads pino from.
			const isolatedPino: typeof pino = require("pino");
			const { createLogger } = require("../src/core/logger");
			const logger = createLogger("info");
			fd = (logger as any)[isolatedPino.symbols.streamSym]?.fd;
		});
		return fd;
	}

	it("writes to stderr (fd 2)", () => {
		expect(streamFd()).toBe(2);
	});

	it("still writes to stderr when the runtime exposes a CacheStorage global", () => {
		(globalThis as Record<string, unknown>).caches = {};
		expect(streamFd()).toBe(2);
	});
});
