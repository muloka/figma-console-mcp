/**
 * Runs start()/shutdown() on two LocalFigmaConsoleMCP instances in sequence in
 * one process and reports the SIGTERM/SIGINT/exit listener counts around each
 * cycle, then the port file state, as one JSON line `{"id":0,...}` on stdout.
 */
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalFigmaConsoleMCP } from "../../src/local.js";

const counts = () => [process.listenerCount("SIGTERM"), process.listenerCount("SIGINT"), process.listenerCount("exit")];
const portFile = join(tmpdir(), `figma-console-mcp-${process.env.FIGMA_WS_PORT}.json`);

const cycles: { before: number[]; during: number[]; after: number[]; portFileAfter: boolean }[] = [];
for (let i = 0; i < 2; i++) {
	const before = counts();
	const instance = new LocalFigmaConsoleMCP();
	await instance.start();
	const during = counts();
	await instance.shutdown();
	cycles.push({ before, during, after: counts(), portFileAfter: existsSync(portFile) });
}

process.stdout.write(`${JSON.stringify({ id: 0, cycles })}\n`);
setInterval(() => {}, 1 << 30);
