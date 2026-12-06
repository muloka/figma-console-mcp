/**
 * Starts a LocalFigmaConsoleMCP, emits a file connect and disconnect on its
 * WebSocket server, shuts it down and prints `{"id":0,"done":true}` on stdout.
 * `--tty` makes stdout look like a terminal before the logger is loaded.
 */
if (process.argv.includes("--tty")) {
	Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
}

const { LocalFigmaConsoleMCP } = await import("../../src/local.js");

const { getBundledPluginVersion, getBundledForkPluginRevision } = await import("../../src/core/websocket-server.js");

const instance = new LocalFigmaConsoleMCP();
await instance.start();
const file = { fileKey: "K1", fileName: "Brand Library" };
const ws = (instance as unknown as { wsServer: { emit(event: string, data: unknown): boolean } }).wsServer;
ws.emit("fileConnected", { ...file, pluginVersion: getBundledPluginVersion(), forkPluginRevision: getBundledForkPluginRevision(), pluginUpdateAvailable: false });
ws.emit("fileDisconnected", file);
await instance.shutdown();
process.stdout.write(`${JSON.stringify({ id: 0, done: true })}\n`, () => process.exit(0));
