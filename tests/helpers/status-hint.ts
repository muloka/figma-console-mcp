/**
 * Calls the real figma_get_status handler on a real LocalFigmaConsoleMCP over a
 * fake bridge that reports two files, and prints each connected file's
 * pluginUpdateHint (or null) as JSON.
 *
 * Executed via `tsx` from Jest, like write-invalidation.ts.
 */
import { LocalFigmaConsoleMCP } from "../../src/local.js";

type Registered = { executor: (args: unknown, ctx: unknown) => Promise<{ content: Array<{ text: string }> }> };
type Internals = {
	wsServer: unknown;
	server: { _registeredTools: Record<string, Registered> };
	registerTools(): void;
};

const base = {
	fileName: "f",
	currentPage: "p",
	editorType: "figma",
	connectedAt: Date.now(),
	pluginVersion: "1.35.0",
};
const A = { ...base, fileKey: "A", forkPluginRevision: 1, pluginUpdateAvailable: true, isActive: false };
const B = { ...base, fileKey: "B", forkPluginRevision: 2, pluginUpdateAvailable: false, isActive: true };

const fakeWsServer = {
	isClientConnected: () => true,
	isStarted: () => true,
	getActiveFileKey: () => "B",
	getConnectedFileInfo: () => B,
	getConnectedFiles: () => [A, B],
	getFileEditorType: () => "figma",
	getEditorType: () => "figma",
	getCurrentSelection: () => null,
	getActiveClientLastPongAt: () => null,
	loopbackFallback: undefined,
	sendCommand: async () => ({}),
};

async function main(): Promise<void> {
	const instance = new LocalFigmaConsoleMCP() as unknown as Internals;
	instance.wsServer = fakeWsServer;
	instance.registerTools();
	const reply = await instance.server._registeredTools["figma_get_status"].executor({}, {});
	const status = JSON.parse(reply.content[0].text);
	const ws = status.transport.websocket;
	const out = {
		files: Object.fromEntries(
			(ws.connectedFiles as Array<{ fileKey: string; pluginUpdateHint?: string }>).map((f) => [
				f.fileKey,
				f.pluginUpdateHint ?? null,
			]),
		),
		connectedFile: ws.connectedFile?.pluginUpdateHint ?? null,
	};
	process.stdout.write(JSON.stringify(out) + "\n", () => process.exit(0));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
