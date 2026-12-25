/**
 * Calls figma_rename_node on a real LocalFigmaConsoleMCP in each way an app can
 * reach it, over a fake bridge, and prints the app name each command was sent
 * under (null: none).
 *
 * The HTTP rows go to the real MCP_HTTP_PORT endpoint, as raw requests, so each
 * says exactly what the client sent about itself.
 *
 * Executed via `tsx` from Jest, like write-invalidation.ts.
 */
import { createServer, type AddressInfo } from "node:net";
import {
	CLIENT_CAPABILITIES_META_KEY,
	CLIENT_INFO_META_KEY,
	InMemoryTransport,
	PROTOCOL_VERSION_META_KEY,
	type McpServer,
} from "@modelcontextprotocol/server";
import { LocalFigmaConsoleMCP } from "../../src/local.js";
import { currentCallApp } from "../../src/core/call-context.js";

type Registered = { executor: (args: unknown, ctx: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }> };
type Internals = {
	wsServer: unknown;
	mcpHttpPort: number | null;
	startHttpServer(): Promise<void>;
	createRequestServer(transport: "stdio" | "http"): McpServer & { _registeredTools: Record<string, Registered> };
};

const MODERN = "2026-07-28";

/** The app name each command was sent under, by its newName. */
const seen: Record<string, string | null> = {};
/** Runs before a command is answered. */
let hold: (name: string) => Promise<void> = async () => {};

const fakeWsServer = {
	isClientConnected: () => true,
	isStarted: () => true,
	getActiveFileKey: () => "A",
	getConnectedFileInfo: () => ({ fileKey: "A", fileName: "A" }),
	getFileEditorType: () => "figma",
	shareRead: (_key: string, read: () => Promise<unknown>) => read(),
	forgetSharedReads: () => {},
	sendCommand: async (_method: string, params: { newName: string }) => {
		await hold(params.newName);
		// Read after the wait, so a name another call left behind would show.
		seen[params.newName] = currentCallApp() ?? null;
		return { success: true, node: { id: "1:2", name: params.newName, oldName: "Old" } };
	},
};

const freePort = () =>
	new Promise<number>((resolve, reject) => {
		const s = createServer();
		s.once("error", reject);
		s.listen(0, "127.0.0.1", () => {
			const { port } = s.address() as AddressInfo;
			s.close(() => resolve(port));
		});
	});

const callParams = (newName: string) => ({ name: "figma_rename_node", arguments: { nodeId: "1:2", newName } });

async function main(): Promise<void> {
	process.env.MCP_HTTP_PORT = String(await freePort());
	const instance = new LocalFigmaConsoleMCP() as unknown as Internals;
	instance.wsServer = fakeWsServer;
	await instance.startHttpServer();

	let id = 0;
	async function post(method: string, params: object, headers: Record<string, string>): Promise<void> {
		const res = await fetch(`http://127.0.0.1:${instance.mcpHttpPort}/mcp`, {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
			body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
		});
		const text = await res.text();
		if (!res.ok || !text.includes('"result"')) throw new Error(`${method} ${JSON.stringify(params)}: ${res.status} ${text}`);
	}
	const modern = (newName: string, clientInfo?: object) =>
		post(
			"tools/call",
			{
				...callParams(newName),
				_meta: {
					[PROTOCOL_VERSION_META_KEY]: MODERN,
					[CLIENT_CAPABILITIES_META_KEY]: {},
					...(clientInfo ? { [CLIENT_INFO_META_KEY]: { version: "0", ...clientInfo } } : {}),
				},
			},
			{ "mcp-protocol-version": MODERN, "mcp-method": "tools/call", "mcp-name": "figma_rename_node" },
		);

	await post(
		"initialize",
		{ protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old-http", version: "0" } },
		{},
	);
	await post("tools/call", callParams("http-2025"), { "mcp-protocol-version": "2025-06-18" });
	await modern("http-title", { name: "codex-mcp-client", title: "Codex" });
	await modern("http-name", { name: "claude-ai" });
	await modern("http-none");
	await modern("http-blank-title", { name: "cursor", title: "   " });

	// Two at once: the first waits in the bridge until the second is answered.
	let release = () => {};
	const second = new Promise<void>((resolve) => {
		release = resolve;
	});
	hold = async (name) => {
		if (name === "at-once-first") await second;
	};
	const first = modern("at-once-first", { name: "first" });
	await modern("at-once-second", { name: "second" });
	release();
	await first;

	// One stdio connection, from its own initialize.
	const server = instance.createRequestServer("stdio");
	const [client, serverSide] = InMemoryTransport.createLinkedPair();
	const waiting = new Map<number, (message: any) => void>();
	client.onmessage = (message: any) => waiting.get(message.id)?.(message);
	await server.connect(serverSide);
	await client.start();
	const ask = (method: string, params: object) => {
		const mine = ++id;
		const answer = new Promise<any>((resolve) => waiting.set(mine, resolve));
		void client.send({ jsonrpc: "2.0", id: mine, method, params } as never);
		return answer.then((m) => {
			if (!m.result) throw new Error(`stdio ${method}: ${JSON.stringify(m)}`);
		});
	};
	await ask("initialize", {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "claude-code", title: "Claude Code", version: "0" },
	});
	await client.send({ jsonrpc: "2.0", method: "notifications/initialized" } as never);
	await ask("tools/call", callParams("stdio"));
	// On the same server, a request with an identity of its own that gives no name.
	const envelope = { [PROTOCOL_VERSION_META_KEY]: MODERN, [CLIENT_CAPABILITIES_META_KEY]: {} };
	await server._registeredTools.figma_rename_node.executor(callParams("stdio-nameless-request").arguments, {
		mcpReq: { envelope },
	});
	// And called as older hosts and tests call it, with no context at all.
	await server._registeredTools.figma_rename_node.executor(callParams("stdio-no-context").arguments, undefined);

	process.stdout.write(JSON.stringify(seen) + "\n", () => process.exit(0));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
