import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

const REPO_ROOT = join(__dirname, "..");

describe("local.ts write invalidation", () => {
	it("a write tool clears the file it sent commands to, and nothing else", () => {
		const out = execFileSync(
			process.execPath,
			["--import", "tsx", "tests/helpers/write-invalidation.ts", testRunMarker()],
			{ cwd: REPO_ROOT, env: childEnv(), encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
		);
		// kept = still cached for that file. A call that reached no file clears
		// nothing; a variable-write hook outside any call clears every file.
		expect(JSON.parse(out)).toEqual({
			unwrapped: { stdio: [], http: [] },
			deleteNode: { A: false, B: true },
			createVariable: { A: false, B: true },
			noBridge: { A: true, B: true },
			hookOutsideCall: { A: false, B: false },
			// Both replies succeed, so figma_create_variable ran its onVariableWrite hook.
			errors: { deleteNode: false, createVariable: false },
		});
	});
});
