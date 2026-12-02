/**
 * `start()` and nothing else: no signal handlers of its own (unlike main() in
 * src/local.ts), so SIGTERM is handled only by what start() itself registers.
 */
import { LocalFigmaConsoleMCP } from "../../src/local.js";

await new LocalFigmaConsoleMCP().start();
