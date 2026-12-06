/**
 * In MCP stdio mode stdout carries JSON-RPC, so the logger must never write
 * there. Before Cloud Mode was removed, a CacheStorage global (as Cloudflare
 * Workers, Deno and browsers expose) switched the logger to a console-style
 * setup that, under Node, writes to stdout (fd 1).
 */
import pino from "pino";
import { LOG_SERIALIZERS, resolveLogLevel } from "../src/core/logger";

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

	function stdioStream(): { fd: number; sync: boolean } | undefined {
		let stream: { fd: number; sync: boolean } | undefined;
		jest.isolateModules(() => {
			// pino's symbols are per module instance, so read them from the same
			// isolated registry the logger module loads pino from.
			const isolatedPino: typeof pino = require("pino");
			const { createLogger } = require("../src/core/logger");
			const logger = createLogger("info");
			stream = (logger as any)[isolatedPino.symbols.streamSym];
		});
		return stream;
	}

	function streamFd(): unknown {
		return stdioStream()?.fd;
	}

	it("writes to stderr (fd 2)", () => {
		expect(streamFd()).toBe(2);
	});

	it("still writes to stderr when the runtime exposes a CacheStorage global", () => {
		(globalThis as Record<string, unknown>).caches = {};
		expect(streamFd()).toBe(2);
	});

	// With sync: false pino flushes leftover lines on exit, and once the client
	// is gone that flush retries EPIPE forever (sonic-boom 4.x): the process
	// never exits.
	it("writes to stderr synchronously", () => {
		expect(stdioStream()?.sync).toBe(true);
	});
});

describe("resolveLogLevel", () => {
	it("defaults to warn in a terminal and the fallback elsewhere; LOG_LEVEL wins", () => {
		expect(resolveLogLevel(undefined, true, "info")).toBe("warn");
		expect(resolveLogLevel(undefined, false, "info")).toBe("info");
		expect(resolveLogLevel("", true, "info")).toBe("warn");
		expect(resolveLogLevel("info", true, "info")).toBe("info");
		expect(resolveLogLevel("debug", false, "info")).toBe("debug");
	});
});

describe("logged errors", () => {
	function collect(): { lines: Array<Record<string, any>>; stream: { write(chunk: string): void } } {
		const lines: Array<Record<string, any>> = [];
		return { lines, stream: { write: (chunk: string) => void lines.push(JSON.parse(chunk)) } };
	}

	function logOne(key: string, value: unknown): Record<string, any> {
		const { lines, stream } = collect();
		pino({ serializers: LOG_SERIALIZERS }, stream).error({ [key]: value }, "msg");
		return lines[0];
	}

	it("an Error under error keeps its message and stack", () => {
		const line = logOne("error", new Error("boom"));
		expect(line.error.message).toBe("boom");
		expect(line.error.stack).toContain("boom");
		expect(line.error.type).toBe("Error");
	});

	it("an Error under err keeps its message and stack", () => {
		const line = logOne("err", new Error("boom"));
		expect(line.err.message).toBe("boom");
		expect(line.err.stack).toContain("boom");
		expect(line.err.type).toBe("Error");
	});

	it("a string under error comes out unchanged", () => {
		expect(logOne("error", "plain text").error).toBe("plain text");
	});

	it("a plain object under error comes out unchanged", () => {
		expect(logOne("error", { code: "E1", detail: "d" }).error).toEqual({ code: "E1", detail: "d" });
	});

	it("a plain object with a message under error keeps its code and message", () => {
		expect(logOne("error", { code: "E1", message: "m" }).error).toMatchObject({ code: "E1", message: "m" });
	});

	describe("createLogger wiring", () => {
		const isTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
		const nodeEnv = process.env.NODE_ENV;

		afterEach(() => {
			if (isTTY) Object.defineProperty(process.stdout, "isTTY", isTTY);
			else delete (process.stdout as unknown as Record<string, unknown>).isTTY;
			if (nodeEnv === undefined) delete process.env.NODE_ENV;
			else process.env.NODE_ENV = nodeEnv;
		});

		function serializers(): Record<string, unknown> & { std: unknown } {
			let result: any;
			jest.isolateModules(() => {
				const isolatedPino: typeof pino = require("pino");
				const { createLogger } = require("../src/core/logger");
				result = {
					...(createLogger("info") as any)[isolatedPino.symbols.serializersSym],
					std: isolatedPino.stdSerializers.err,
				};
			});
			return result;
		}

		it("createLogger serializes error in stdio mode", () => {
			Object.defineProperty(process.stdout, "isTTY", { value: undefined, configurable: true });
			const s = serializers();
			expect(s.error).toBe(s.std);
			expect(s.err).toBe(s.std);
		});

		it("createLogger defaults to warn in a terminal and honours LOG_LEVEL", () => {
			Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
			process.env.NODE_ENV = "production";
			const saved = process.env.LOG_LEVEL;
			const levelOf = (): string => {
				let level = "";
				jest.isolateModules(() => {
					const { createLogger } = require("../src/core/logger");
					level = createLogger("info").level;
				});
				return level;
			};
			try {
				delete process.env.LOG_LEVEL;
				expect(levelOf()).toBe("warn");
				process.env.LOG_LEVEL = "info";
				expect(levelOf()).toBe("info");
			} finally {
				if (saved === undefined) delete process.env.LOG_LEVEL;
				else process.env.LOG_LEVEL = saved;
			}
		});

		it("createLogger serializes error in terminal mode", () => {
			Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
			process.env.NODE_ENV = "production";
			const s = serializers();
			expect(s.error).toBe(s.std);
			expect(s.err).toBe(s.std);
		});
	});
});
