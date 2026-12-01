/**
 * Dumps the live `tools/list` JSON-RPC response from LocalFigmaConsoleMCP
 * using an in-memory transport (no sockets, no port files, no filesystem writes).
 *
 * Executed via `tsx` from Jest tests so `src/local.ts` runs in native ESM mode
 * across both MCP SDK v1 and v2.
 */
import { writeFileSync } from "node:fs";
import { LocalFigmaConsoleMCP } from "../../src/local.js";

interface JsonRpcMessage {
	jsonrpc: "2.0";
	id?: number | string;
	method?: string;
	params?: Record<string, unknown>;
	result?: Record<string, unknown>;
	error?: { code: number; message: string; data?: unknown };
}

async function main(): Promise<void> {
	const instance = new LocalFigmaConsoleMCP() as unknown as {
		registerTools: () => void;
		server: {
			connect: (transport: unknown) => Promise<void>;
			close: () => Promise<void>;
		};
	};

	instance.registerTools();

	let resolveList!: (msg: JsonRpcMessage) => void;
	let rejectList!: (err: Error) => void;
	const listPromise = new Promise<JsonRpcMessage>((resolve, reject) => {
		resolveList = resolve;
		rejectList = reject;
	});

	let resolveInit!: (msg: JsonRpcMessage) => void;
	const initPromise = new Promise<JsonRpcMessage>((resolve) => {
		resolveInit = resolve;
	});

	const transport: {
		start: () => Promise<void>;
		close: () => Promise<void>;
		send: (msg: JsonRpcMessage) => Promise<void>;
		onmessage?: (msg: JsonRpcMessage) => void;
		onerror?: (err: Error) => void;
		onclose?: () => void;
	} = {
		async start() {},
		async close() {},
		async send(msg: JsonRpcMessage) {
			if (msg.id === 1) {
				resolveInit(msg);
			} else if (msg.id === 2) {
				resolveList(msg);
			}
		},
	};

	const timer = setTimeout(() => {
		rejectList(new Error("Timed out waiting for tools/list response"));
	}, 10_000);
	timer.unref();

	await instance.server.connect(transport);

	transport.onmessage?.({
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "tools-list-snapshot", version: "1.0.0" },
		},
	});

	const initReply = await initPromise;
	if (initReply.error) {
		throw new Error(`initialize failed: ${JSON.stringify(initReply.error)}`);
	}

	transport.onmessage?.({
		jsonrpc: "2.0",
		method: "notifications/initialized",
	});

	transport.onmessage?.({
		jsonrpc: "2.0",
		id: 2,
		method: "tools/list",
		params: {},
	});

	const listReply = await listPromise;
	clearTimeout(timer);

	if (listReply.error) {
		throw new Error(`tools/list failed: ${JSON.stringify(listReply.error)}`);
	}

	const tools = listReply.result?.tools;
	if (!Array.isArray(tools)) {
		throw new Error(`Unexpected tools/list result: ${JSON.stringify(listReply.result)}`);
	}

	const serialized = `${JSON.stringify(tools, null, 2)}\n`;
	const outPath = process.argv[2];
	if (outPath) {
		writeFileSync(outPath, serialized, "utf-8");
	} else {
		await new Promise<void>((resolve, reject) => {
			process.stdout.write(serialized, (err) => (err ? reject(err) : resolve()));
		});
	}
	await instance.server.close().catch(() => {});
	process.exit(0);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
