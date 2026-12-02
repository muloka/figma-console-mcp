/**
 * Starts the real stdio entry path (LocalFigmaConsoleMCP.start) with one
 * test-only tool, `test_huge_result`, registered on every server the process
 * builds (the primary one and any server/discover -> initialize fallback one),
 * so the stdio response cap is observable without a Figma connection.
 *
 * Run via tsx: src/local.ts is native ESM (import.meta.url).
 */
import { LocalFigmaConsoleMCP } from "../../src/local.js";
import { MAX_TOOL_RESPONSE_BYTES } from "../../src/core/identity.js";

type Registrar = {
	registerTool: (name: string, config: { description: string }, cb: () => Promise<unknown>) => unknown;
};

const instance = new LocalFigmaConsoleMCP() as unknown as {
	server: Registrar;
	registerTools: (target?: Registrar) => void;
	start: () => Promise<void>;
	shutdown: () => Promise<void>;
};

const registerReal = instance.registerTools.bind(instance);
instance.registerTools = (target?: Registrar) => {
	registerReal(target);
	const server = target ?? instance.server;
	server.registerTool("test_huge_result", { description: "test-only: result above the stdio cap" }, async () => ({
		content: [{ type: "text", text: "x".repeat(MAX_TOOL_RESPONSE_BYTES + 1) }],
	}));
};

// Mirror main() in src/local.ts: start() registers a SIGTERM listener that
// suppresses Node's default terminate, so exit explicitly after shutdown.
for (const sig of ["SIGINT", "SIGTERM"] as const) {
	process.on(sig, () => {
		void instance.shutdown().finally(() => process.exit(0));
	});
}

await instance.start();
