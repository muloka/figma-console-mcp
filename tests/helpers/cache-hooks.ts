/**
 * Checks that each LocalFigmaConsoleMCP's own caches reach that server's own
 * bridge (`forgetSharedReads`), and not another instance's. Prints
 * `{ first, second }`: the keys each instance's bridge was told to forget.
 *
 * Executed via `tsx` from Jest, like dump-tools-list.ts.
 */
import { LocalFigmaConsoleMCP } from "../../src/local.js";

type Internals = {
	wsServer: { forgetSharedReads: (k?: string) => void };
	variablesCache: { invalidateFile(k: string): void; clear(): void };
	manifestCache: { invalidate(k: string): void; invalidateAll(): void };
};

function build(log: Array<string | null>): Internals {
	const instance = new LocalFigmaConsoleMCP() as unknown as Internals;
	instance.wsServer = { forgetSharedReads: (k?: string) => { log.push(k ?? null); } };
	return instance;
}

const first: Array<string | null> = [];
const second: Array<string | null> = [];
const a = build(first);
build(second);

a.variablesCache.invalidateFile("A");
a.manifestCache.invalidate("B");
a.variablesCache.clear();
a.manifestCache.invalidateAll();

process.stdout.write(JSON.stringify({ first, second }) + "\n", () => process.exit(0));
