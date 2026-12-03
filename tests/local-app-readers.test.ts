import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

const REPO_ROOT = join(__dirname, "..");

describe("local.ts MCP Apps readers", () => {
	it("each MCP Apps reader serves variables and collections from the bridge and from REST", () => {
		const out = execFileSync(
			process.execPath,
			["--import", "tsx", "tests/helpers/app-readers.ts", testRunMarker()],
			{ cwd: REPO_ROOT, env: childEnv(), encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
		);
		const counts = { variables: 2, collections: 1 };
		expect(JSON.parse(out.trim().split("\n").pop() as string)).toEqual({
			tokens: { bridge: counts, rest: counts },
			audit: { bridge: counts, rest: counts },
		});
	});
});
